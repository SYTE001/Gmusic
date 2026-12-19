use crate::{Island, Main, hwnd, mode::Mode};
use slint::{
    ComponentHandle, Timer, TimerMode,
    winit_030::{
        EventResult, WinitWindowAccessor,
        winit::{
            event::{ElementState, WindowEvent},
            keyboard::{Key, NamedKey},
            platform::windows::WindowAttributesExtWindows,
            window::WindowAttributes,
        },
    },
};
use std::{cell::Cell, rc::Rc, time::Duration};
use windows_sys::Win32::{Graphics::Gdi::*, UI::WindowsAndMessaging::*};
thread_local! {static CREATING:Cell<bool>=const{Cell::new(false)};}
pub fn attributes(a: WindowAttributes) -> WindowAttributes {
    if CREATING.get() {
        a.with_active(false)
            .with_skip_taskbar(true)
            .with_transparent(true)
    } else {
        a
    }
}
pub struct Panel {
    ui: Island,
    main: slint::Weak<Main>,
    timer: Timer,
    mode: Cell<Mode>,
    inside: Cell<bool>,
    pressed: Cell<bool>,
}
impl Panel {
    pub fn open(main: &Main) -> Result<Rc<Self>, String> {
        CREATING.set(true);
        let result = Island::new().and_then(|ui| {
            ui.show()?;
            Ok(ui)
        });
        CREATING.set(false);
        let ui = result.map_err(|e| e.to_string())?;
        let panel = Rc::new(Self {
            ui,
            main: main.as_weak(),
            timer: Timer::default(),
            mode: Cell::new(Mode::Compact),
            inside: Cell::new(false),
            pressed: Cell::new(false),
        });
        let weak = main.as_weak();
        panel.ui.on_command(move |a| {
            if let Some(m) = weak.upgrade() {
                if a == "dismiss" {
                    m.set_island_open(false)
                } else {
                    m.invoke_action(a, 0)
                }
            }
        });
        let weak = main.as_weak();
        panel.ui.on_seek(move |v| {
            if let Some(m) = weak.upgrade() {
                m.invoke_seek(v)
            }
        });
        let weak = Rc::downgrade(&panel);
        panel.ui.window().on_winit_window_event(move |_, event| {
            if let Some(p) = weak.upgrade() {
                match event {
                    WindowEvent::CursorEntered { .. } => {
                        p.inside.set(true);
                        p.schedule()
                    }
                    WindowEvent::CursorLeft { .. } => {
                        p.inside.set(false);
                        p.schedule()
                    }
                    WindowEvent::MouseInput { state, .. } => {
                        p.pressed.set(*state == ElementState::Pressed);
                        p.schedule()
                    }
                    WindowEvent::ScaleFactorChanged { .. } => p.reposition(),
                    WindowEvent::CloseRequested => {
                        p.dismiss();
                        return EventResult::PreventDefault;
                    }
                    _ => {}
                }
            }
            EventResult::Propagate
        });
        // Slint can defer HWND creation until after show returns.
        let weak = Rc::downgrade(&panel);
        let window = panel.ui.as_weak();
        slint::spawn_local(async move {
            let Some(ui) = window.upgrade() else { return };
            let ready = ui.window().winit_window().await;
            if let Some(panel) = weak.upgrade() {
                if ready.is_err() {
                    panel.dismiss();
                    return;
                }
                panel.reposition();
                panel.schedule();
            }
        })
        .map_err(|e| e.to_string())?;
        Ok(panel)
    }
    fn dismiss(&self) {
        if let Some(m) = self.main.upgrade() {
            m.set_island_open(false)
        }
    }
    pub fn reposition(&self) {
        if let Err(e) = self.place() {
            if let Some(m) = self.main.upgrade() {
                m.set_message(e.into());
                m.set_island_open(false)
            }
        }
    }
    fn schedule(self: &Rc<Self>) {
        self.timer.stop();
        if self.pressed.get() {
            return;
        }
        if let Some((delay, next)) = self.mode.get().transition(self.inside.get()) {
            let weak = Rc::downgrade(self);
            self.timer.start(
                TimerMode::SingleShot,
                Duration::from_millis(delay),
                move || {
                    if let Some(p) = weak.upgrade() {
                        p.mode.set(next);
                        p.reposition();
                        p.schedule();
                    }
                },
            );
        }
    }
    fn place(&self) -> Result<(), String> {
        let main = self.main.upgrade().ok_or("Main window closed")?;
        let h = hwnd(&self.ui) as *mut std::ffi::c_void;
        let owner = hwnd(&main) as *mut std::ffi::c_void;
        let mode = self.mode.get();
        self.ui.set_strip(mode == Mode::Strip);
        self.ui.set_expanded(mode == Mode::Expanded);
        let mut info = MONITORINFO {
            cbSize: std::mem::size_of::<MONITORINFO>() as u32,
            ..Default::default()
        };
        let error = "Mini Player unavailable. Use the main player.";
        // SAFETY: both HWNDs belong to this UI thread. Windows owns the
        // region only after SetWindowRgn succeeds. No input hooks or polling.
        unsafe {
            if h.is_null()
                || owner.is_null()
                || GetMonitorInfoW(
                    MonitorFromWindow(owner, MONITOR_DEFAULTTONEAREST),
                    &mut info,
                ) == 0
            {
                return Err(format!(
                    "{error} (monitor: {})",
                    std::io::Error::last_os_error()
                ));
            }
            let style = GetWindowLongW(h, GWL_EXSTYLE) as u32;
            if style & WS_EX_NOACTIVATE == 0
                && SetWindowLongW(
                    h,
                    GWL_EXSTYLE,
                    (style | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW) as i32,
                ) == 0
                && GetWindowLongW(h, GWL_EXSTYLE) as u32 & WS_EX_NOACTIVATE == 0
            {
                return Err(format!(
                    "{error} (activation: {})",
                    std::io::Error::last_os_error()
                ));
            }
            let area = info.rcWork;
            let scale = main.window().scale_factor();
            let px = |x: i32| (x as f32 * scale).round() as i32;
            let width = px(340).min(area.right - area.left);
            let height = px(126).min(area.bottom - area.top);
            if SetWindowPos(
                h,
                HWND_TOPMOST,
                area.left + (area.right - area.left - width) / 2,
                area.top,
                width,
                height,
                SWP_NOACTIVATE,
            ) == 0
            {
                return Err(format!(
                    "{error} (placement: {})",
                    std::io::Error::last_os_error()
                ));
            }
            let (w, b, r, t) = mode.bounds();
            let left = (width - px(w)) / 2;
            let region = CreateRoundRectRgn(
                left,
                px(t),
                left + px(w) + 1,
                px(b) + 1,
                px(r * 2),
                px(r * 2),
            );
            if region.is_null() {
                return Err(format!(
                    "{error} (region creation: {})",
                    std::io::Error::last_os_error()
                ));
            }
            if SetWindowRgn(h, region, 1) == 0 {
                DeleteObject(region);
                return Err(format!(
                    "{error} (region assignment: {})",
                    std::io::Error::last_os_error()
                ));
            }
        }
        Ok(())
    }
    pub fn sync(&self, m: &Main) {
        if self.mode.get() == Mode::Strip {
            return;
        }
        if self.ui.get_artwork() != m.get_cover() {
            self.ui.set_artwork(m.get_cover());
        }
        if self.ui.get_reduced() != m.get_reduced() {
            self.ui.set_reduced(m.get_reduced());
        }
        if self.ui.get_song() != m.get_title_text() {
            self.ui.set_song(m.get_title_text())
        }
        if self.ui.get_playing() != m.get_playing() {
            self.ui.set_playing(m.get_playing())
        }
        if self.mode.get() == Mode::Expanded {
            if self.ui.get_artist() != m.get_artist() {
                self.ui.set_artist(m.get_artist())
            }
            if self.ui.get_elapsed() != m.get_elapsed()
                || self.ui.get_duration() != m.get_duration()
            {
                self.ui.set_elapsed(m.get_elapsed());
                self.ui.set_length_text(m.get_length_text());
            }
            if self.ui.get_duration() != m.get_duration() {
                self.ui.set_duration(m.get_duration())
            }
            if self.ui.get_position() != m.get_position() {
                self.ui.set_position(m.get_position())
            }
        }
    }
}
impl Drop for Panel {
    fn drop(&mut self) {
        self.timer.stop();
        let _ = self.ui.hide();
    }
}
pub fn escape(e: &WindowEvent) -> bool {
    matches!(e,WindowEvent::KeyboardInput{event,..} if event.logical_key==Key::Named(NamedKey::Escape)&&event.state==ElementState::Pressed)
}
