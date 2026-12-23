//! Private WGL context. The OS video presenter applies driver-specific
//! enhancements on some Intel devices, so upload NV12 without that stage.
use super::{Result, client};
use glow::{self as gl, HasContext};
use std::{
    ffi::{CString, c_void},
    ptr::null_mut,
};
use windows_sys::Win32::{
    Graphics::{Gdi::*, OpenGL::*},
    System::LibraryLoader::*,
};
const W: i32 = 1920;
const H: i32 = 1080;
const Y: usize = (W * H) as usize;
const PLANES: [(u32, i32, i32, u32, u32); 2] = [
    (gl::TEXTURE0, W, H, gl::R8, gl::RED),
    (gl::TEXTURE1, W / 2, H / 2, gl::RG8, gl::RG),
];
const VERTEX: &str = r#"#version 330 core
out vec2 uv;
void main(){
 vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);
 uv=vec2(p.x,1.0-p.y);
 gl_Position=vec4(2.0*p-1.0,0.0,1.0);
}"#;
// Untagged studio-range YUV420, matching the supplied source's RGB decode.
const FRAGMENT: &str = r#"#version 330 core
uniform sampler2D luma;
uniform sampler2D chroma;
in vec2 uv;
out vec4 color;
void main(){
 float y=(texture(luma,uv).r-16./255.)*(255./219.);
 vec2 c=(texture(chroma,uv).rg-128./255.)*(255./224.);
 color=vec4(y+1.402*c.y,y-0.344136*c.x-0.714136*c.y,y+1.772*c.x,1.0);
}"#;

struct Context {
    window: *mut c_void,
    dc: HDC,
    rc: HGLRC,
}
impl Drop for Context {
    fn drop(&mut self) {
        // All textures, shaders and buffers belong solely to this context.
        unsafe {
            if !self.rc.is_null() {
                wglMakeCurrent(null_mut(), null_mut());
                wglDeleteContext(self.rc);
            }
            ReleaseDC(self.window, self.dc);
        }
    }
}
pub(super) struct Screen {
    gl: gl::Context,
    context: Context,
}
impl Screen {
    pub(super) fn new(window: *mut c_void) -> Result<Self> {
        // SAFETY: dedicated CS_OWNDC child. Only the startup thread makes
        // this context current. Slint continues to own the parent's context.
        unsafe {
            let mut context = Context {
                window,
                dc: GetDC(window),
                rc: null_mut(),
            };
            let dc = context.dc;
            let descriptor = PIXELFORMATDESCRIPTOR {
                nSize: std::mem::size_of::<PIXELFORMATDESCRIPTOR>() as u16,
                nVersion: 1,
                dwFlags: PFD_DRAW_TO_WINDOW | PFD_SUPPORT_OPENGL | PFD_DOUBLEBUFFER,
                iPixelType: PFD_TYPE_RGBA,
                cColorBits: 24,
                ..Default::default()
            };
            let format = ChoosePixelFormat(dc, &descriptor);
            if format == 0 || SetPixelFormat(dc, format, &descriptor) == 0 {
                return Err("No video pixel format".into());
            }
            context.rc = wglCreateContext(dc);
            if context.rc.is_null() || wglMakeCurrent(dc, context.rc) == 0 {
                return Err("No video GL context".into());
            }
            // The MP4 timestamps already pace submissions. Waiting for another
            // vertical blank here compounds delays after a missed refresh.
            // Only this child uses interval zero. DWM composes the result.
            if let Some(address) = wglGetProcAddress(c"wglSwapIntervalEXT".as_ptr().cast()) {
                let set_interval: unsafe extern "system" fn(i32) -> i32 =
                    std::mem::transmute(address);
                set_interval(0);
            }
            let module = GetModuleHandleW(windows_sys::w!("opengl32.dll"));
            let g = gl::Context::from_loader_function(|name| {
                let name = CString::new(name).unwrap();
                wglGetProcAddress(name.as_ptr().cast())
                    .or_else(|| GetProcAddress(module, name.as_ptr().cast()))
                    .map_or(std::ptr::null(), |f| f as *const _)
            });
            let program = g.create_program()?;
            for (stage, source) in [(gl::VERTEX_SHADER, VERTEX), (gl::FRAGMENT_SHADER, FRAGMENT)] {
                let shader = g.create_shader(stage)?;
                g.shader_source(shader, source);
                g.compile_shader(shader);
                if !g.get_shader_compile_status(shader) {
                    return Err(g.get_shader_info_log(shader).into());
                }
                g.attach_shader(program, shader);
                g.delete_shader(shader);
            }
            g.link_program(program);
            if !g.get_program_link_status(program) {
                return Err(g.get_program_info_log(program).into());
            }
            g.use_program(Some(program));
            g.bind_vertex_array(Some(g.create_vertex_array()?));
            for ((unit, w, h, internal, format), name) in PLANES.into_iter().zip(["luma", "chroma"])
            {
                g.uniform_1_i32(
                    g.get_uniform_location(program, name).as_ref(),
                    (unit - gl::TEXTURE0) as i32,
                );
                g.active_texture(unit);
                g.bind_texture(gl::TEXTURE_2D, Some(g.create_texture()?));
                g.tex_image_2d(
                    gl::TEXTURE_2D,
                    0,
                    internal as i32,
                    w,
                    h,
                    0,
                    format,
                    gl::UNSIGNED_BYTE,
                    gl::PixelUnpackData::Slice(None),
                );
                for param in [gl::TEXTURE_MIN_FILTER, gl::TEXTURE_MAG_FILTER] {
                    g.tex_parameter_i32(gl::TEXTURE_2D, param, gl::LINEAR as i32);
                }
            }
            g.clear_color(9. / 255., 9. / 255., 11. / 255., 1.);
            // Allocate the swap chain against the same matte as the parent
            // before the first decoded frame starts the audio clock.
            g.clear(gl::COLOR_BUFFER_BIT);
            if SwapBuffers(dc) == 0 {
                return Err(std::io::Error::last_os_error().into());
            }
            Ok(Self { gl: g, context })
        }
    }
    pub(super) fn upload(&mut self, data: &[u8]) -> Result<()> {
        let uv = chroma_offset(data.len())?;
        let g = &self.gl;
        unsafe {
            for ((unit, w, h, _, format), plane) in
                PLANES.into_iter().zip([&data[..Y], &data[uv..uv + Y / 2]])
            {
                g.active_texture(unit);
                g.tex_sub_image_2d(
                    gl::TEXTURE_2D,
                    0,
                    0,
                    0,
                    w,
                    h,
                    format,
                    gl::UNSIGNED_BYTE,
                    gl::PixelUnpackData::Slice(Some(plane)),
                );
            }
        }
        Ok(())
    }
    pub(super) fn draw(&self) -> Result<()> {
        let (w, h) = client(self.context.window)?;
        let (x, y) = (w.min(h * 16 / 9), h.min(w * 9 / 16));
        unsafe {
            self.gl.clear(gl::COLOR_BUFFER_BIT);
            self.gl.viewport((w - x) / 2, (h - y) / 2, x, y);
            self.gl.draw_arrays(gl::TRIANGLES, 0, 3);
        }
        Ok(())
    }
    pub(super) fn present(&self) -> Result<()> {
        unsafe {
            if SwapBuffers(self.context.dc) == 0 {
                return Err(std::io::Error::last_os_error().into());
            }
        }
        Ok(())
    }
}

fn chroma_offset(len: usize) -> Result<usize> {
    // The Microsoft H.264 transform can pad luma to 68 macroblock rows.
    // Chroma follows the allocation, not the visible bottom scanline.
    match len {
        len if len == Y * 3 / 2 => Ok(Y),
        len if len == 1920 * 1088 * 3 / 2 => Ok(1920 * 1088),
        _ => Err(format!("Unexpected NV12 sample size {len}").into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn nv12_padding_is_not_visible_chroma() {
        assert_eq!(chroma_offset(3_110_400).unwrap(), 1920 * 1080);
        assert_eq!(chroma_offset(3_133_440).unwrap(), 1920 * 1088);
        assert!(chroma_offset(Y).is_err());
    }
}
