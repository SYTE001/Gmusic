//! FemtoVG underlay. Slint clears the window before BeforeRendering, then paints its controls.
use crate::{Main, Theme};
use glow::{self as gl, HasContext};
use slint::{ComponentHandle, GraphicsAPI, Image, RenderingState};
use std::time::Instant;

struct Warp {
    gl: gl::Context,
    program: gl::Program,
    vao: gl::VertexArray,
    textures: [gl::Texture; 2],
    source: Image,
    changed: Instant,
    previous_frame: Option<Instant>,
    time: f32,
    locations: [Option<gl::UniformLocation>; 6],
}

impl Warp {
    // All GL operations run in the main window's current rendering context.
    unsafe fn new(gl: gl::Context) -> Result<Self, String> {
        unsafe {
            let program = gl.create_program()?;
            for (kind, src) in [
                (gl::VERTEX_SHADER, include_str!("warp.vert")),
                (gl::FRAGMENT_SHADER, include_str!("warp.frag")),
            ] {
                let shader = gl.create_shader(kind)?;
                gl.shader_source(shader, src);
                gl.compile_shader(shader);
                if !gl.get_shader_compile_status(shader) {
                    let log = gl.get_shader_info_log(shader);
                    gl.delete_shader(shader);
                    gl.delete_program(program);
                    return Err(log);
                }
                gl.attach_shader(program, shader);
                gl.delete_shader(shader);
            }
            gl.link_program(program);
            if !gl.get_program_link_status(program) {
                let log = gl.get_program_info_log(program);
                gl.delete_program(program);
                return Err(log);
            }
            let locations = [
                "previous_cover",
                "current_cover",
                "paper",
                "opacity",
                "blend",
                "u_time",
            ]
            .map(|name| gl.get_uniform_location(program, name));
            let vao = gl.create_vertex_array()?;
            let textures = [gl.create_texture()?, gl.create_texture()?];
            Ok(Self {
                gl,
                program,
                vao,
                textures,
                locations,
                source: Image::default(),
                changed: Instant::now(),
                previous_frame: None,
                time: 0.,
            })
        }
    }

    unsafe fn draw(&mut self, u: &Main) {
        if !u.get_warp_active() || u.window().is_minimized() {
            self.previous_frame = None;
            return;
        }
        let now = Instant::now();
        if let Some(last) = self.previous_frame.replace(now) {
            if u.get_playing() {
                self.time += (now - last).as_secs_f32().min(0.1);
            }
        }
        let image = u.get_stage();
        let first = self.source.size().width == 0;
        let upload = if self.source != image {
            image.to_rgba8()
        } else {
            None
        };
        let g = &self.gl;
        unsafe {
            let program = g.get_parameter_program(gl::CURRENT_PROGRAM);
            let vao = g.get_parameter_vertex_array(gl::VERTEX_ARRAY_BINDING);
            let active = g.get_parameter_i32(gl::ACTIVE_TEXTURE) as u32;
            let states = [
                gl::BLEND,
                gl::SCISSOR_TEST,
                gl::DEPTH_TEST,
                gl::CULL_FACE,
                gl::STENCIL_TEST,
            ]
            .map(|cap| {
                let enabled = g.is_enabled(cap);
                g.disable(cap);
                (cap, enabled)
            });
            let bindings = [gl::TEXTURE0, gl::TEXTURE1].map(|unit| {
                g.active_texture(unit);
                g.get_parameter_texture(gl::TEXTURE_BINDING_2D)
            });
            if let Some(pixels) = upload {
                self.textures.swap(0, 1);
                g.bind_texture(gl::TEXTURE_2D, Some(self.textures[1]));
                g.tex_image_2d(
                    gl::TEXTURE_2D,
                    0,
                    gl::RGBA8 as i32,
                    pixels.width() as i32,
                    pixels.height() as i32,
                    0,
                    gl::RGBA,
                    gl::UNSIGNED_BYTE,
                    gl::PixelUnpackData::Slice(Some(pixels.as_bytes())),
                );
                for param in [gl::TEXTURE_MIN_FILTER, gl::TEXTURE_MAG_FILTER] {
                    g.tex_parameter_i32(gl::TEXTURE_2D, param, gl::LINEAR as i32);
                }
                for param in [gl::TEXTURE_WRAP_S, gl::TEXTURE_WRAP_T] {
                    g.tex_parameter_i32(gl::TEXTURE_2D, param, gl::CLAMP_TO_EDGE as i32);
                }
                self.source = image;
                self.changed = if first || !u.get_playing() {
                    now - std::time::Duration::from_secs(1)
                } else {
                    now
                };
            }
            if !u.get_playing() {
                self.changed = now - std::time::Duration::from_secs(1);
            }
            let blend = (now - self.changed).as_secs_f32().min(1.);
            g.active_texture(gl::TEXTURE0);
            g.bind_texture(
                gl::TEXTURE_2D,
                Some(self.textures[usize::from(blend >= 1.)]),
            );
            g.active_texture(gl::TEXTURE1);
            g.bind_texture(gl::TEXTURE_2D, Some(self.textures[1]));
            g.use_program(Some(self.program));
            g.bind_vertex_array(Some(self.vao));
            let [prev, curr, paper, opacity, factor, time] = &self.locations;
            g.uniform_1_i32(prev.as_ref(), 0);
            g.uniform_1_i32(curr.as_ref(), 1);
            let base = u.global::<Theme>().get_canvas();
            g.uniform_3_f32(
                paper.as_ref(),
                base.red() as f32 / 255.,
                base.green() as f32 / 255.,
                base.blue() as f32 / 255.,
            );
            g.uniform_1_f32(
                opacity.as_ref(),
                if u.global::<Theme>().get_light() {
                    0.22
                } else {
                    0.92
                },
            );
            g.uniform_1_f32(factor.as_ref(), blend);
            g.uniform_1_f32(time.as_ref(), self.time);
            g.draw_arrays(gl::TRIANGLES, 0, 48 * 32 * 6);
            for (i, binding) in bindings.into_iter().enumerate() {
                g.active_texture(gl::TEXTURE0 + i as u32);
                g.bind_texture(gl::TEXTURE_2D, binding);
            }
            g.active_texture(active);
            g.use_program(program);
            g.bind_vertex_array(vao);
            for (cap, enabled) in states {
                if enabled {
                    g.enable(cap);
                }
            }
        }
    }
}

impl Drop for Warp {
    fn drop(&mut self) {
        unsafe {
            for tex in self.textures {
                self.gl.delete_texture(tex);
            }
            self.gl.delete_vertex_array(self.vao);
            self.gl.delete_program(self.program);
        }
    }
}

pub fn install(u: &Main) {
    let weak = u.as_weak();
    let mut warp = None;
    let _ = u.window().set_rendering_notifier(move |state, api| {
        if matches!(state, RenderingState::RenderingTeardown) {
            warp.take();
            if let Some(u) = weak.upgrade() {
                u.set_warp_ready(false);
            }
            return;
        }
        let Some(u) = weak.upgrade() else { return };
        match state {
            RenderingState::RenderingSetup => {
                if let GraphicsAPI::NativeOpenGL { get_proc_address } = api {
                    let context =
                        unsafe { gl::Context::from_loader_function_cstr(|s| get_proc_address(s)) };
                    warp = unsafe { Warp::new(context) }.ok();
                    u.set_warp_ready(warp.is_some());
                }
            }
            RenderingState::BeforeRendering => {
                if let Some(warp) = &mut warp {
                    unsafe {
                        warp.draw(&u);
                    }
                }
            }
            _ => {}
        }
    });
}
