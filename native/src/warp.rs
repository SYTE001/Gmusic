//! FemtoVG underlay. Slint clears the window before BeforeRendering, then paints its controls.
use crate::{Main, Theme};
use glow::{self as gl, HasContext};
use slint::{ComponentHandle, GraphicsAPI, Image, RenderingState};
use std::time::Instant;

// Diagnostic intervals are measured between successful visible playback draws.
// This includes UI scheduling and driver submission, not GPU completion time.
struct FrameTiming {
    previous: Option<Instant>,
    intervals: Vec<u64>,
}

impl FrameTiming {
    fn sample(&mut self, now: Instant, playing: bool) {
        if !playing {
            self.previous = None;
            self.intervals.clear();
            return;
        }
        if let Some(last) = self.previous.replace(now) {
            self.intervals.push((now - last).as_micros() as u64);
            if self.intervals.len() == 60 {
                self.intervals.sort_unstable();
                let median = (self.intervals[29] + self.intervals[30]) as f64 / 2000.;
                let p95 = self.intervals[56] as f64 / 1000.;
                eprintln!(
                    "Soft Ambient: 60 visible playing intervals, median {median:.2} ms, p95 {p95:.2} ms"
                );
                self.intervals.clear();
            }
        }
    }
}

struct Warp {
    gl: gl::Context,
    program: gl::Program,
    vao: gl::VertexArray,
    textures: [gl::Texture; 2],
    // The underlay must be composited on every foreground redraw, but
    // resampling the warp is independent of the UI's presentation rate.
    field: gl::Framebuffer,
    color: gl::Texture,
    size: (i32, i32),
    light: bool,
    source: Image,
    changed: Instant,
    previous_frame: Option<Instant>,
    time: f32,
    timing: Option<FrameTiming>,
    locations: [Option<gl::UniformLocation>; 6],
}

impl Warp {
    // All GL operations run in the main window's current rendering context.
    unsafe fn new(gl: gl::Context) -> Result<Self, String> {
        unsafe {
            let version = gl.version();
            if (version.is_embedded && version.major < 3)
                || (!version.is_embedded && (version.major, version.minor) < (3, 3))
            {
                return Err("OpenGL 3.3 or OpenGL ES 3.0 is required".into());
            }
            let program = gl.create_program()?;
            for (kind, src) in [
                (gl::VERTEX_SHADER, include_str!("warp.vert")),
                (gl::FRAGMENT_SHADER, include_str!("warp.frag")),
            ] {
                let shader = gl
                    .create_shader(kind)
                    .inspect_err(|_| gl.delete_program(program))?;
                if version.is_embedded {
                    let es = src.replacen(
                        "#version 330 core",
                        "#version 300 es\nprecision highp float;",
                        1,
                    );
                    gl.shader_source(shader, &es);
                } else {
                    gl.shader_source(shader, src);
                }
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
            let vao = gl
                .create_vertex_array()
                .inspect_err(|_| gl.delete_program(program))?;
            let release_pipeline = || {
                gl.delete_vertex_array(vao);
                gl.delete_program(program);
            };
            let prev = gl.create_texture().inspect_err(|_| release_pipeline())?;
            let curr = gl.create_texture().inspect_err(|_| {
                gl.delete_texture(prev);
                release_pipeline();
            })?;
            let textures = [prev, curr];
            let field = gl.create_framebuffer().inspect_err(|_| {
                for tex in textures {
                    gl.delete_texture(tex);
                }
                release_pipeline();
            })?;
            let color = gl.create_texture().inspect_err(|_| {
                gl.delete_framebuffer(field);
                for tex in textures {
                    gl.delete_texture(tex);
                }
                release_pipeline();
            })?;
            Ok(Self {
                field,
                color,
                size: (0, 0),
                light: false,
                gl,
                program,
                vao,
                textures,
                locations,
                source: Image::default(),
                changed: Instant::now(),
                previous_frame: None,
                time: 0.,
                timing: (std::env::var("GMUSIC_WARP_TIMING").as_deref() == Ok("1")).then(|| {
                    FrameTiming {
                        previous: None,
                        intervals: Vec::with_capacity(60),
                    }
                }),
            })
        }
    }

    unsafe fn draw(&mut self, u: &Main) -> Result<(), String> {
        if !u.get_warp_active() || u.window().is_minimized() || !u.window().is_visible() {
            self.previous_frame = None;
            if let Some(timing) = &mut self.timing {
                timing.sample(Instant::now(), false);
            }
            return Ok(());
        }
        let now = Instant::now();
        if let Some(timing) = &mut self.timing {
            timing.sample(now, u.get_playing());
        }
        let full = u.get_visual_mode() == "full";
        let light = u.global::<Theme>().get_light();
        let screen = u.window().size();
        let divisor = if full { 2 } else { 4 };
        let size = (
            (screen.width as i32 / divisor).max(1),
            (screen.height as i32 / divisor).max(1),
        );
        let image = u.get_stage();
        let first = self.source.size().width == 0;
        let upload = if self.source != image {
            Some(image.to_rgba8().ok_or("Cover pixels unavailable")?)
        } else {
            None
        };
        let g = &self.gl;
        unsafe {
            let read = g.get_parameter_framebuffer(gl::READ_FRAMEBUFFER_BINDING);
            let draw = g.get_parameter_framebuffer(gl::DRAW_FRAMEBUFFER_BINDING);
            let scissor = g.is_enabled(gl::SCISSOR_TEST);
            g.disable(gl::SCISSOR_TEST);
            let present = || {
                g.bind_framebuffer(gl::READ_FRAMEBUFFER, Some(self.field));
                g.bind_framebuffer(gl::DRAW_FRAMEBUFFER, draw);
                g.blit_framebuffer(
                    0,
                    0,
                    size.0,
                    size.1,
                    0,
                    0,
                    screen.width as i32,
                    screen.height as i32,
                    gl::COLOR_BUFFER_BIT,
                    gl::LINEAR,
                );
                g.bind_framebuffer(gl::READ_FRAMEBUFFER, read);
                if scissor {
                    g.enable(gl::SCISSOR_TEST);
                }
            };
            let elapsed = self.previous_frame.map(|last| now - last);
            if upload.is_none()
                && size == self.size
                && light == self.light
                && elapsed.is_some_and(|dt| {
                    dt.as_millis() < if full { 33 } else { 66 }
                        || (!u.get_playing()
                            && now - self.changed > std::time::Duration::from_millis(1100))
                })
            {
                present();
                return Ok(());
            }
            self.previous_frame = Some(now);
            self.light = light;
            if u.get_playing()
                && let Some(dt) = elapsed
            {
                self.time += dt.as_secs_f32().min(0.1);
            }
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
            let mut viewport = [0; 4];
            g.get_parameter_i32_slice(gl::VIEWPORT, &mut viewport);
            g.bind_framebuffer(gl::DRAW_FRAMEBUFFER, Some(self.field));
            if self.size != size {
                self.size = size;
                g.bind_texture(gl::TEXTURE_2D, Some(self.color));
                g.tex_image_2d(
                    gl::TEXTURE_2D,
                    0,
                    gl::RGBA8 as i32,
                    size.0,
                    size.1,
                    0,
                    gl::RGBA,
                    gl::UNSIGNED_BYTE,
                    gl::PixelUnpackData::Slice(None),
                );
                g.framebuffer_texture_2d(
                    gl::DRAW_FRAMEBUFFER,
                    gl::COLOR_ATTACHMENT0,
                    gl::TEXTURE_2D,
                    Some(self.color),
                    0,
                );
            }
            g.viewport(0, 0, size.0, size.1);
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
                self.changed = if first {
                    now - std::time::Duration::from_secs(1)
                } else {
                    now
                };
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
            g.viewport(viewport[0], viewport[1], viewport[2], viewport[3]);
            present();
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
            let error = g.get_error();
            if error != gl::NO_ERROR {
                return Err(format!("GL error 0x{error:04x}"));
            }
            if first {
                eprintln!("Soft Ambient: drawing GPU warp");
            }
        }
        Ok(())
    }

    // Only release names in a callback with the owning GL context current.
    unsafe fn release(self) {
        unsafe {
            self.gl.delete_framebuffer(self.field);
            self.gl.delete_texture(self.color);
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
    let mut warp: Option<Warp> = None;
    let mut glass: Option<std::rc::Rc<std::cell::RefCell<crate::glass::Glass>>> = None;
    let notifier = u.window().set_rendering_notifier(move |state, api| {
        if matches!(state, RenderingState::RenderingTeardown) {
            i_slint_renderer_femtovg::opengl::set_paint_boundary(None);
            if let Some(pass) = glass.take().and_then(std::rc::Rc::into_inner) {
                unsafe { pass.into_inner().release() };
            }
            if let Some(w) = warp.take() {
                unsafe { w.release() };
            }
            if let Some(u) = weak.upgrade() {
                u.set_glass_ready(false);
                u.set_warp_ready(false);
            }
            return;
        }
        let Some(u) = weak.upgrade() else { return };
        match state {
            RenderingState::AfterRendering if !u.get_intro_ready() => u.set_intro_ready(true),
            RenderingState::RenderingSetup => {
                warp = if let GraphicsAPI::NativeOpenGL { get_proc_address } = api {
                    // A second function table for the same current window context.
                    let glass_gl =
                        unsafe { gl::Context::from_loader_function_cstr(|s| get_proc_address(s)) };
                    glass = unsafe { crate::glass::install(&u, glass_gl) }
                        .inspect_err(|error| eprintln!("Regular glass unavailable ({error})"))
                        .ok();
                    let context =
                        unsafe { gl::Context::from_loader_function_cstr(|s| get_proc_address(s)) };
                    unsafe {
                        eprintln!(
                            "Soft Ambient: {} ({})",
                            context.get_parameter_string(gl::RENDERER),
                            context.get_parameter_string(gl::VERSION)
                        );
                        Warp::new(context)
                            .inspect_err(|e| eprintln!("Soft Ambient: static fallback ({e})"))
                            .ok()
                    }
                } else {
                    eprintln!("Soft Ambient: static fallback (no native GL context)");
                    None
                };
                u.set_warp_ready(warp.is_some());
            }
            RenderingState::BeforeRendering => {
                if let Some(w) = &mut warp
                    && let Err(e) = unsafe { w.draw(&u) }
                {
                    eprintln!("Soft Ambient: static fallback ({e})");
                    if let Some(w) = warp.take() {
                        unsafe { w.release() };
                    }
                    u.set_warp_ready(false);
                    u.window().request_redraw();
                }
            }
            _ => {}
        }
    });
    if let Err(e) = notifier {
        u.set_intro_ready(true);
        eprintln!("Soft Ambient: static fallback ({e:?})");
    }
}
