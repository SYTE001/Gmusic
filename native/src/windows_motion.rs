use crate::Main;
use std::cell::Cell;
use windows::Win32::{
    Foundation::{HWND, LPARAM, LRESULT, WPARAM},
    UI::Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass},
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    SPI_GETCLIENTAREAANIMATION, SystemParametersInfoW, WM_NCDESTROY, WM_SETTINGCHANGE,
};

thread_local! { static CHANGED: Cell<bool> = const { Cell::new(false) }; }

pub fn refresh(u: &Main) {
    let mut enabled = 0i32;
    // Windows writes a BOOL into the caller's buffer.
    if unsafe { SystemParametersInfoW(SPI_GETCLIENTAREAANIMATION, 0, (&raw mut enabled).cast(), 0) }
        != 0
    {
        u.set_system_reduced(enabled == 0);
    } else {
        eprintln!(
            "Could not read Windows animation setting: {}",
            std::io::Error::last_os_error()
        );
    }
}

pub fn refresh_if_changed(u: &Main) {
    if CHANGED.replace(false) {
        refresh(u);
    }
}

pub fn listen(u: &Main) {
    // Install on the window's owning thread after its HWND becomes available.
    let hwnd = HWND(crate::hwnd(u) as _);
    if !unsafe { SetWindowSubclass(hwnd, Some(on_message), 1, 0) }.as_bool() {
        eprintln!("Could not subscribe to Windows animation settings");
    }
    refresh(u);
}

unsafe extern "system" fn on_message(
    hwnd: HWND,
    msg: u32,
    w: WPARAM,
    l: LPARAM,
    id: usize,
    _: usize,
) -> LRESULT {
    // Defer Slint property updates until the normal UI tick to avoid reentry.
    if msg == WM_SETTINGCHANGE {
        CHANGED.set(true);
    } else if msg == WM_NCDESTROY {
        let _ = unsafe { RemoveWindowSubclass(hwnd, Some(on_message), id) };
    }
    unsafe { DefSubclassProc(hwnd, msg, w, l) }
}
