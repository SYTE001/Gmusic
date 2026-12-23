//! Screen-space liquid-glass material for GMusic's existing glow/FemtoVG pipeline.
//! Call on the current renderer GL context after drawing the background and
//! scrolled page, before drawing glass and foreground controls. See README.md.
//! No Slint internals assumed, no CPU readback, dependency, timer or I/O.
use glow::{self as gl, HasContext};

pub const VERTEX: &str = include_str!("regular-glass.vert");
pub const FRAGMENT: &str = include_str!("regular-glass.frag");

/// Image 1 settings, lengths in logical pixels.
#[derive(Clone, Copy, Debug)]
pub struct Preset {
    pub blur_amount: f32,
    pub refraction: f32,
    pub chrom_aberration: f32,
    pub edge_highlight: f32,
    pub specular: f32,
    pub fresnel: f32,
    pub distortion: f32,
    pub corner_radius: f32,
    pub z_radius: f32,
    pub opacity: f32,
    pub saturation: f32,
    pub brightness: f32,
    pub shadow_opacity: f32,
    pub shadow_spread: f32,
    pub bevel_mode: u8,
}
pub const REGULAR_GLASS: Preset = Preset {
    blur_amount: 0.12,
    refraction: 1.34,
    chrom_aberration: 0.0,
    edge_highlight: 0.07,
    specular: 0.0,
    fresnel: 2.0,
    distortion: 0.0,
    corner_radius: 74.0,
    z_radius: 40.0,
    opacity: 1.0,
    saturation: 0.0,
    brightness: 0.0,
    shadow_opacity: 0.3,
    shadow_spread: 10.0,
    bevel_mode: 0,
};
// Image 1 does not show shadow Y or tint strength. Retain the old kit's
// regular defaults (1px downward, no tint).
pub const SHADOW_OFFSET_Y: f32 = 1.0;
pub const BLUR_MAP_PX: f32 = 28.0;

/// Actual panel geometry from the live layout (top-left coordinates).
/// Not a hitbox; existing interactive controls remain foreground items.
#[derive(Copy, Clone, Debug)]
pub struct Panel {
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
}
impl Panel {
    fn physical(self, scale: f32) -> Option<[f32; 4]> {
        let p = [
            self.x * scale,
            self.y * scale,
            self.width * scale,
            self.height * scale,
        ];
        (p.iter().all(|v| v.is_finite()) && p[2] > 0.0 && p[3] > 0.0).then_some(p)
    }
}

/// GL state changed by this pass; restore before returning to FemtoVG.
/// Host must call at a flushed render boundary, not in a queued draw.
struct SavedState {
    read: Option<gl::Framebuffer>,
    draw: Option<gl::Framebuffer>,
    program: Option<gl::Program>,
    vao: Option<gl::VertexArray>,
    viewport: [i32; 4],
    texture_unit: u32,
    unit0_texture: Option<gl::Texture>,
    caps: [(u32, bool); 5],
    color_mask: [i32; 4],
}
impl SavedState {
    unsafe fn capture(g: &gl::Context) -> Self {
        unsafe {
            let mut viewport = [0; 4];
            g.get_parameter_i32_slice(gl::VIEWPORT, &mut viewport);
            let mut color_mask = [0; 4];
            g.get_parameter_i32_slice(gl::COLOR_WRITEMASK, &mut color_mask);
            let texture_unit = g.get_parameter_i32(gl::ACTIVE_TEXTURE) as u32;
            g.active_texture(gl::TEXTURE0);
            Self {
                read: g.get_parameter_framebuffer(gl::READ_FRAMEBUFFER_BINDING),
                draw: g.get_parameter_framebuffer(gl::DRAW_FRAMEBUFFER_BINDING),
                program: g.get_parameter_program(gl::CURRENT_PROGRAM),
                vao: g.get_parameter_vertex_array(gl::VERTEX_ARRAY_BINDING),
                viewport,
                texture_unit,
                unit0_texture: g.get_parameter_texture(gl::TEXTURE_BINDING_2D),
                caps: [
                    gl::BLEND,
                    gl::SCISSOR_TEST,
                    gl::DEPTH_TEST,
                    gl::CULL_FACE,
                    gl::STENCIL_TEST,
                ]
                .map(|cap| (cap, g.is_enabled(cap))),
                color_mask,
            }
        }
    }
    unsafe fn restore(self, g: &gl::Context) {
        unsafe {
            g.bind_framebuffer(gl::READ_FRAMEBUFFER, self.read);
            g.bind_framebuffer(gl::DRAW_FRAMEBUFFER, self.draw);
            g.use_program(self.program);
            g.bind_vertex_array(self.vao);
            let [x, y, w, h] = self.viewport;
            g.viewport(x, y, w, h);
            g.active_texture(gl::TEXTURE0);
            g.bind_texture(gl::TEXTURE_2D, self.unit0_texture);
            g.active_texture(self.texture_unit);
            for (cap, enabled) in self.caps {
                if enabled {
                    g.enable(cap);
                } else {
                    g.disable(cap);
                }
            }
            let [r, gc, b, a] = self.color_mask;
            g.color_mask(r != 0, gc != 0, b != 0, a != 0);
        }
    }
    unsafe fn prepare(&self, g: &gl::Context) {
        unsafe {
            for (cap, _) in self.caps {
                g.disable(cap);
            }
            g.color_mask(true, true, true, true);
        }
    }
}

fn source_for_context(g: &gl::Context, source: &str) -> String {
    if g.version().is_embedded {
        source.replacen(
            "#version 330 core",
            "#version 300 es\nprecision highp float;\nprecision highp int;",
            1,
        )
    } else {
        source.to_owned()
    }
}
unsafe fn make_program(g: &gl::Context) -> Result<gl::Program, String> {
    unsafe {
        let program = g.create_program()?;
        for (kind, src) in [(gl::VERTEX_SHADER, VERTEX), (gl::FRAGMENT_SHADER, FRAGMENT)] {
            let shader = match g.create_shader(kind) {
                Ok(s) => s,
                Err(e) => {
                    g.delete_program(program);
                    return Err(e);
                }
            };
            g.shader_source(shader, &source_for_context(g, src));
            g.compile_shader(shader);
            if !g.get_shader_compile_status(shader) {
                let error = g.get_shader_info_log(shader);
                g.delete_shader(shader);
                g.delete_program(program);
                return Err(error);
            }
            g.attach_shader(program, shader);
            g.delete_shader(shader);
        }
        g.link_program(program);
        if !g.get_program_link_status(program) {
            let error = g.get_program_info_log(program);
            g.delete_program(program);
            return Err(error);
        }
        Ok(program)
    }
}

/// One program and VAO reused across every panel for this window.
/// Explicitly destroy during rendering teardown with GL context current.
pub struct GlassPass {
    program: gl::Program,
    vao: gl::VertexArray,
    uniform: [Option<gl::UniformLocation>; 7],
}
impl GlassPass {
    /// # Safety
    /// Renderer context is current and valid on this thread (GL 3.3 / GLES 3.0).
    pub unsafe fn new(g: &gl::Context) -> Result<Self, String> {
        unsafe {
            let version = g.version();
            if (version.is_embedded && version.major < 3)
                || (!version.is_embedded && (version.major, version.minor) < (3, 3))
            {
                return Err("Regular glass requires GL 3.3 or GLES 3.0".into());
            }
            let program = make_program(g)?;
            let vao = match g.create_vertex_array() {
                Ok(v) => v,
                Err(error) => {
                    g.delete_program(program);
                    return Err(error);
                }
            };
            let uniform = [
                "u_scene",
                "u_screen",
                "u_rect",
                "u_shape",
                "u_material",
                "u_shadow",
                "u_pass",
            ]
            .map(|name| g.get_uniform_location(program, name));
            if uniform.iter().any(Option::is_none) {
                g.delete_vertex_array(vao);
                g.delete_program(program);
                return Err("Regular glass uniform missing".into());
            }
            Ok(Self {
                program,
                vao,
                uniform,
            })
        }
    }
    /// Composite into target, which already contains the same opaque scene
    /// as scene_texture. Input is RGBA8, matching screen dimensions, bottom-left
    /// texture orientation, LINEAR / CLAMP_TO_EDGE sampling. It must NOT be
    /// attached to target. Draw controls only AFTER this pass.
    ///
    /// # Safety
    /// GL objects belong to current context. Texture is resolved (not MSAA)
    /// and contains current-frame pre-glass pixels. Host manages color space.
    pub unsafe fn draw(
        &self,
        g: &gl::Context,
        scene_texture: gl::Texture,
        target: Option<gl::Framebuffer>,
        screen: (i32, i32),
        scale: f32,
        panels: &[Panel],
    ) -> Result<(), String> {
        let (sw, sh) = screen;
        if sw <= 0 || sh <= 0 || !scale.is_finite() || scale <= 0.0 {
            return Err("Invalid regular glass pixel size or scale".into());
        }
        if panels.is_empty() {
            return Ok(());
        }
        let preset = REGULAR_GLASS;
        unsafe {
            let saved = SavedState::capture(g);
            saved.prepare(g);
            g.bind_framebuffer(gl::DRAW_FRAMEBUFFER, target);
            if g.check_framebuffer_status(gl::DRAW_FRAMEBUFFER) != gl::FRAMEBUFFER_COMPLETE {
                saved.restore(g);
                return Err("Regular glass target framebuffer incomplete".into());
            }
            g.use_program(Some(self.program));
            g.bind_vertex_array(Some(self.vao));
            g.active_texture(gl::TEXTURE0);
            g.bind_texture(gl::TEXTURE_2D, Some(scene_texture));
            let [scene, size, rect, shape, material, shadow, pass] = &self.uniform;
            g.uniform_1_i32(scene.as_ref(), 0);
            g.uniform_2_f32(size.as_ref(), sw as f32, sh as f32);
            g.uniform_4_f32(
                shape.as_ref(),
                preset.corner_radius * scale,
                preset.z_radius * scale,
                preset.blur_amount * BLUR_MAP_PX * scale,
                preset.refraction,
            );
            g.uniform_4_f32(
                material.as_ref(),
                preset.edge_highlight,
                preset.fresnel,
                preset.opacity,
                scale,
            );
            g.uniform_3_f32(
                shadow.as_ref(),
                preset.shadow_opacity,
                preset.shadow_spread * scale,
                SHADOW_OFFSET_Y * scale,
            );
            // All shadows first; glass bodies second. Only shade panel bounds.
            for phase in [0, 1] {
                g.uniform_1_i32(pass.as_ref(), phase);
                for panel in panels.iter().copied() {
                    let Some([x, y, w, h]) = panel.physical(scale) else {
                        continue;
                    };
                    let margin = if phase == 0 {
                        (preset.shadow_spread + SHADOW_OFFSET_Y + 2.0) * scale
                    } else {
                        2.0 * scale
                    };
                    let left = ((x - margin).floor() as i32).clamp(0, sw);
                    let right = ((x + w + margin).ceil() as i32).clamp(0, sw);
                    let top = ((y - margin).floor() as i32).clamp(0, sh);
                    let bottom = ((y + h + margin).ceil() as i32).clamp(0, sh);
                    if right <= left || bottom <= top {
                        continue;
                    }
                    g.viewport(left, sh - bottom, right - left, bottom - top);
                    g.uniform_4_f32(rect.as_ref(), x, y, w, h);
                    g.draw_arrays(gl::TRIANGLES, 0, 3);
                }
            }
            saved.restore(g);
        }
        Ok(())
    }
    /// # Safety
    /// Run once on the owning current rendering context during teardown.
    pub unsafe fn destroy(self, g: &gl::Context) {
        unsafe {
            g.delete_vertex_array(self.vao);
            g.delete_program(self.program);
        }
    }
}

/// Optional reusable resolved scene buffer. Skip the copy if the renderer
/// already provides a safe sampleable texture.
pub struct SceneCopy {
    texture: gl::Texture,
    framebuffer: gl::Framebuffer,
    size: (i32, i32),
}
impl SceneCopy {
    /// # Safety
    /// Must run on the owning current GL context.
    pub unsafe fn new(g: &gl::Context) -> Result<Self, String> {
        unsafe {
            let texture = g.create_texture()?;
            let framebuffer = match g.create_framebuffer() {
                Ok(f) => f,
                Err(error) => {
                    g.delete_texture(texture);
                    return Err(error);
                }
            };
            Ok(Self {
                texture,
                framebuffer,
                size: (0, 0),
            })
        }
    }
    /// GPU-to-GPU copy/resolve from current-frame background FBO.
    /// Source must be the actual rendered page, without foreground controls.
    ///
    /// # Safety
    /// Source has a compatible opaque RGBA8 color buffer and selected read
    /// attachment. The framebuffer and context are valid. Source physical
    /// size/sample count/format support equal-size color blit to RGBA8.
    /// Otherwise use the host's resolved scene texture.
    pub unsafe fn capture(
        &mut self,
        g: &gl::Context,
        source: Option<gl::Framebuffer>,
        size: (i32, i32),
    ) -> Result<gl::Texture, String> {
        let (w, h) = size;
        if w <= 0 || h <= 0 {
            return Err("Invalid scene size".into());
        }
        if source == Some(self.framebuffer) {
            return Err("Scene copy cannot read itself".into());
        }
        unsafe {
            let saved = SavedState::capture(g);
            saved.prepare(g);
            g.active_texture(gl::TEXTURE0);
            g.bind_texture(gl::TEXTURE_2D, Some(self.texture));
            g.bind_framebuffer(gl::DRAW_FRAMEBUFFER, Some(self.framebuffer));
            if self.size != size {
                g.tex_image_2d(
                    gl::TEXTURE_2D,
                    0,
                    gl::RGBA8 as i32,
                    w,
                    h,
                    0,
                    gl::RGBA,
                    gl::UNSIGNED_BYTE,
                    gl::PixelUnpackData::Slice(None),
                );
                for p in [gl::TEXTURE_MIN_FILTER, gl::TEXTURE_MAG_FILTER] {
                    g.tex_parameter_i32(gl::TEXTURE_2D, p, gl::LINEAR as i32);
                }
                for p in [gl::TEXTURE_WRAP_S, gl::TEXTURE_WRAP_T] {
                    g.tex_parameter_i32(gl::TEXTURE_2D, p, gl::CLAMP_TO_EDGE as i32);
                }
                g.framebuffer_texture_2d(
                    gl::DRAW_FRAMEBUFFER,
                    gl::COLOR_ATTACHMENT0,
                    gl::TEXTURE_2D,
                    Some(self.texture),
                    0,
                );
            }
            g.bind_framebuffer(gl::READ_FRAMEBUFFER, source);
            if g.check_framebuffer_status(gl::DRAW_FRAMEBUFFER) != gl::FRAMEBUFFER_COMPLETE
                || g.check_framebuffer_status(gl::READ_FRAMEBUFFER) != gl::FRAMEBUFFER_COMPLETE
            {
                saved.restore(g);
                return Err("Scene capture framebuffer incomplete".into());
            }
            // Equal dimensions, NEAREST supports compatible multisample resolve.
            g.blit_framebuffer(0, 0, w, h, 0, 0, w, h, gl::COLOR_BUFFER_BIT, gl::NEAREST);
            self.size = size;
            saved.restore(g);
        }
        Ok(self.texture)
    }
    /// # Safety
    /// Run once on the owning current rendering context during teardown.
    pub unsafe fn destroy(self, g: &gl::Context) {
        unsafe {
            g.delete_framebuffer(self.framebuffer);
            g.delete_texture(self.texture);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reference_values_preserved() {
        assert_eq!(REGULAR_GLASS.blur_amount, 0.12);
        assert_eq!(REGULAR_GLASS.refraction, 1.34);
        assert_eq!(REGULAR_GLASS.edge_highlight, 0.07);
        assert_eq!(REGULAR_GLASS.fresnel, 2.0);
        assert_eq!(REGULAR_GLASS.corner_radius, 74.0);
        assert_eq!(REGULAR_GLASS.z_radius, 40.0);
        assert!((REGULAR_GLASS.blur_amount * BLUR_MAP_PX - 3.36).abs() < 0.0001);
        assert_eq!(REGULAR_GLASS.opacity, 1.0);
    }
    #[test]
    fn logical_to_physical_scale_once() {
        assert_eq!(
            Panel {
                x: 8.0,
                y: 20.0,
                width: 48.0,
                height: 180.0
            }
            .physical(1.5),
            Some([12.0, 30.0, 72.0, 270.0])
        );
        assert!(
            Panel {
                x: 0.0,
                y: 0.0,
                width: 0.0,
                height: 1.0
            }
            .physical(1.0)
            .is_none()
        );
    }
}
