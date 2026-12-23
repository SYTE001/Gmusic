//! Slint event bindings and Windows window placement.
use super::*;

// Set the initial Winit position while the window is still hidden. Otherwise
// DWM can present one frame at the Windows cascade position before fit_window.
pub(super) fn place_before_show(u: &Main) {
    use windows_sys::Win32::{Foundation::POINT, Graphics::Gdi::*};
    let mut monitor = MONITORINFO {
        cbSize: std::mem::size_of::<MONITORINFO>() as u32,
        ..Default::default()
    };
    unsafe {
        let primary = MonitorFromPoint(POINT { x: 0, y: 0 }, MONITOR_DEFAULTTOPRIMARY);
        if GetMonitorInfoW(primary, &mut monitor) == 0 {
            return;
        }
        let dc = GetDC(std::ptr::null_mut());
        if dc.is_null() {
            return;
        }
        let scale = GetDeviceCaps(dc, LOGPIXELSX as i32) as f32 / 96.;
        ReleaseDC(std::ptr::null_mut(), dc);
        let r = monitor.rcWork;
        let dx = (r.right - r.left - (u.get_launch_width() * scale).round() as i32).max(0);
        let dy = (r.bottom - r.top - (u.get_launch_height() * scale).round() as i32).max(0);
        u.window().set_position(slint::PhysicalPosition::new(
            r.left + dx / 2,
            r.top + dy / 2,
        ));
    }
}

// Wait for the mapped window. Apply size and position together so the
// initial platform resize cannot restore the Windows cascade coordinates.
pub(super) fn fit_window(u: &Main) -> bool {
    use windows_sys::Win32::{Foundation::RECT, Graphics::Gdi::*, UI::WindowsAndMessaging::*};
    let h = hwnd(u) as *mut std::ffi::c_void;
    let mut m = MONITORINFO {
        cbSize: std::mem::size_of::<MONITORINFO>() as u32,
        ..Default::default()
    };
    let mut frame = RECT::default();
    // SAFETY: live main window on its event-loop thread, stack-local output buffers.
    unsafe {
        if h.is_null()
            || GetWindowRect(h, &mut frame) == 0
            || GetMonitorInfoW(MonitorFromWindow(h, MONITOR_DEFAULTTONEAREST), &mut m) == 0
        {
            return false;
        }
        let r = m.rcWork;
        let (w, hgt) = (r.right - r.left, r.bottom - r.top);
        let x = w.min(frame.right - frame.left);
        let y = hgt.min(frame.bottom - frame.top);
        SetWindowPos(
            h,
            std::ptr::null_mut(),
            r.left + (w - x) / 2,
            r.top + (hgt - y) / 2,
            x,
            y,
            SWP_NOZORDER | SWP_NOACTIVATE,
        ) != 0
    }
}

pub(super) fn connect(u: &Main, app: &Rc<RefCell<App>>) {
    let (w, c) = (u.as_weak(), app.clone());
    u.on_lyric_frame(move || {
        if let Some(u) = w.upgrade()
            && let Ok(mut app) = c.try_borrow_mut()
        {
            app.sync(&u);
        }
    });
    let (w, c) = (u.as_weak(), app.clone());
    u.on_wheel(move |delta| {
        if let Some(u) = w.upgrade() {
            let mut app = c.borrow_mut();
            let App { motion, lyrics, .. } = &mut *app;
            if let Some(l) = lyrics {
                motion.wheel(&u, l, delta);
            }
        }
    });
    let (w, c) = (u.as_weak(), app.clone());
    u.on_action(move |a, i| {
        if let Some(u) = w.upgrade() {
            if let Err(e) = c.borrow_mut().action(&u, &a, i) {
                u.set_message(e.into())
            }
        }
    });
    let (w, c) = (u.as_weak(), app.clone());
    u.on_navigate(move |p| {
        if let Some(u) = w.upgrade() {
            c.borrow_mut().navigate(&u, &p)
        }
    });
    let c = app.clone();
    u.on_thumbnail(move |source, i| {
        // Delegate recreation can reuse the row image. Explicit artwork
        // updates in the reply handler still reload it unconditionally.
        if let Ok(a) = c.try_borrow()
            && !a.thumbnail_rows(source).has_image(i as usize)
        {
            a.thumb(source, i as usize)
        }
    });
    let (w, c) = (u.as_weak(), app.clone());
    u.on_seek(move |v| {
        if let Err(e) = c.borrow().transport.send(Cmd::Seek(v as u64)) {
            w.unwrap().set_message(e.into())
        }
    });
    let (w, c) = (u.as_weak(), app.clone());
    let cancel = app.clone();
    u.on_discard_preview(move || {
        if let Ok(app) = cancel.try_borrow() {
            let ops = app.ops.clone();
            if let Err(e) = app.db.submit(move |_| {
                ops.lock().unwrap().preview = None;
                Ok(())
            }) {
                eprintln!("{e}")
            }
        }
    });
    u.on_gain(move |v| {
        if let Err(e) = c.borrow().transport.send(Cmd::Gain(v)) {
            w.unwrap().set_message(e.into())
        }
    });
    let w = u.as_weak();
    u.on_chrome(move |a| {
        if a == "close" {
            let _ = slint::quit_event_loop();
        } else {
            let ui = w.unwrap();
            if a == "fullscreen" {
                ui.set_fullscreen_active(!ui.get_fullscreen_active());
                ui.window().set_fullscreen(ui.get_fullscreen_active());
            } else {
                dialog::chrome(hwnd(&ui), &a)
            }
        }
    });
}
pub(super) fn start_timer(
    u: &Main,
    app: &Rc<RefCell<App>>,
    panel: &Rc<RefCell<Option<Rc<island::Panel>>>>,
) -> slint::Timer {
    let timer = slint::Timer::default();
    let (w, c) = (u.as_weak(), app.clone());
    let current = panel.clone();
    let mut media = None;
    let mut last = None;
    let mut placed = false;
    timer.start(
        slint::TimerMode::Repeated,
        Duration::from_millis(40),
        move || {
            if let Some(u) = w.upgrade() {
                if !placed {
                    placed = true;
                    windows_motion::listen(&u);
                    match windows_media::Media::connect(&u) {
                        Ok(m) => media = Some(m),
                        Err(_) => u.set_message(
                            "Windows media controls unavailable. Use the player.".into(),
                        ),
                    }
                    if !fit_window(&u) {
                        u.set_message("Window placement unavailable".into());
                    }
                }
                windows_motion::refresh_if_changed(&u);
                let foreground = u.window().is_visible() && !u.window().is_minimized();
                if foreground != u.get_foreground() {
                    u.set_foreground(foreground);
                }
                c.borrow_mut().pump(&u);
                if !u.get_live_lyrics()
                    || !foreground
                    || u.get_page() != "Lyrics"
                    || !u.get_playing()
                {
                    c.borrow_mut().sync(&u);
                }
                if u.get_warp_moving() && !u.get_live_lyrics() && foreground {
                    u.window().request_redraw();
                }
                if let Some(m) = &media {
                    let key = (
                        u.get_track(),
                        u.get_title_text(),
                        u.get_artist(),
                        u.get_playing(),
                    );
                    if last.as_ref() != Some(&key) {
                        if m.update(&u).is_err() {
                            u.set_message("Could not update Windows media controls.".into())
                        }
                        last = Some(key);
                    }
                }
                if u.get_island_open() && current.borrow().is_none() {
                    match island::Panel::open(&u) {
                        Ok(p) => *current.borrow_mut() = Some(p),
                        Err(e) => {
                            u.set_island_open(false);
                            u.set_message(e.into())
                        }
                    }
                } else if !u.get_island_open() && current.borrow().is_some() {
                    current.borrow_mut().take();
                }
                if let Some(p) = current.borrow().as_ref() {
                    p.sync(&u)
                }
            }
        },
    );
    timer
}
