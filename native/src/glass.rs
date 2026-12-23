//! Current-frame compositor. Installed and released by the main window GL notifier.
use crate::{
    Main,
    regular_glass::{GlassPass, Panel, SceneCopy},
};
use glow::{Context, HasContext};
use slint::{ComponentHandle, Image, Rgba8Pixel, SharedPixelBuffer};
use std::{cell::RefCell, rc::Rc};

pub struct Glass {
    gl: Context,
    pass: GlassPass,
    scene: SceneCopy,
}

impl Glass {
    unsafe fn paint(&mut self, u: &Main) -> Result<(), String> {
        let size = u.window().size();
        if size.width == 0 || size.height == 0 {
            return Ok(());
        }
        let screen = (size.width as i32, size.height as i32);
        let pill = |y, height| Panel {
            x: u.get_rail_x(),
            y,
            width: 48.,
            height,
        };
        let panels = [
            pill(u.get_nav_y(), u.get_nav_height()),
            pill(u.get_favorites_y(), u.get_favorites_height()),
            pill(u.get_utility_y(), u.get_utility_height()),
            Panel {
                x: u.get_dock_x(),
                y: u.get_dock_y(),
                width: u.get_dock_width(),
                height: u.get_dock_body(),
            },
        ];
        unsafe {
            let target = self
                .gl
                .get_parameter_framebuffer(glow::DRAW_FRAMEBUFFER_BINDING);
            let texture = self.scene.capture(&self.gl, target, screen)?;
            self.pass.draw(
                &self.gl,
                texture,
                target,
                screen,
                u.window().scale_factor(),
                &panels,
            )
        }
    }

    pub unsafe fn release(self) {
        unsafe {
            self.scene.destroy(&self.gl);
            self.pass.destroy(&self.gl);
        }
    }
}

pub unsafe fn install(u: &Main, gl: Context) -> Result<Rc<RefCell<Glass>>, String> {
    let pass = unsafe { GlassPass::new(&gl)? };
    let scene = unsafe { SceneCopy::new(&gl) };
    let scene = match scene {
        Ok(scene) => scene,
        Err(e) => {
            unsafe { pass.destroy(&gl) };
            return Err(e);
        }
    };
    let glass = Rc::new(RefCell::new(Glass { gl, pass, scene }));
    let weak = u.as_weak();
    let resources = Rc::downgrade(&glass);
    let marker = Image::from_rgba8(SharedPixelBuffer::<Rgba8Pixel>::new(1, 1));
    u.set_glass_marker(marker.clone());
    i_slint_renderer_femtovg::opengl::set_paint_boundary(Some((
        marker,
        Box::new(move || {
            let (Some(u), Some(resources)) = (weak.upgrade(), resources.upgrade()) else {
                return;
            };
            if let Err(e) = unsafe { resources.borrow_mut().paint(&u) } {
                eprintln!("Regular glass fallback ({e})");
                u.set_glass_ready(false);
                u.window().request_redraw();
            }
        }),
    )));
    u.set_glass_ready(true);
    Ok(glass)
}
