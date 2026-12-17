use std::{cell::RefCell, ptr::null_mut};
use tauri::ipc::Channel;
use windows_sys::Win32::{
    Foundation::{HWND, POINT, RECT},
    UI::{
        HiDpi::GetDpiForWindow,
        WindowsAndMessaging::{
            CallNextHookEx, GetCursorPos, GetWindowLongPtrW, GetWindowLongW, GetWindowRect,
            SetWindowLongW, SetWindowPos, SetWindowsHookExW, UnhookWindowsHookEx, GWLP_HINSTANCE,
            GWL_EXSTYLE, HHOOK, MSLLHOOKSTRUCT, SWP_FRAMECHANGED, SWP_NOACTIVATE, SWP_NOMOVE,
            SWP_NOSIZE, SWP_NOZORDER, WH_MOUSE_LL, WM_MOUSEMOVE, WS_EX_LAYERED, WS_EX_TRANSPARENT,
        },
    },
};

fn strip(window: RECT, dpi: u32) -> RECT {
    let px = |dip: u32| ((dip * dpi + 48) / 96) as i32;
    let center = window.left + (window.right - window.left) / 2;
    RECT {
        left: center - px(32),
        right: center + px(32),
        top: window.top,
        bottom: window.top + px(8),
    }
}

struct Watch {
    hook: HHOOK,
    bounds: RECT,
    inside: bool,
    blocked: bool,
    changes: tokio::sync::mpsc::UnboundedSender<bool>,
}

impl Watch {
    fn update(&mut self, point: POINT, moved: bool) {
        let r = self.bounds;
        let over = (r.left..r.right).contains(&point.x) && (r.top..r.bottom).contains(&point.y);
        // A click/scroll belongs to the app underneath. Require a fresh visit.
        self.blocked = over && (self.blocked || !moved);
        let inside = over && !self.blocked;
        if inside != self.inside {
            self.inside = inside;
            let _ = self.changes.send(inside);
        }
    }
}

// The single Island and its mouse callback both run on the Windows event thread.
thread_local! {
    static WATCH: RefCell<Option<Watch>> = const { RefCell::new(None) };
}

unsafe extern "system" fn mouse(code: i32, message: usize, data: isize) -> isize {
    if code >= 0 {
        WATCH.with_borrow_mut(|watch| {
            if let Some(watch) = watch {
                watch.update(
                    (*(data as *const MSLLHOOKSTRUCT)).pt,
                    message == WM_MOUSEMOVE as usize,
                );
            }
        });
    }
    CallNextHookEx(null_mut(), code, message, data)
}

unsafe fn click_through(hwnd: HWND, enabled: bool) -> bool {
    let flags = GetWindowLongW(hwnd, GWL_EXSTYLE) as u32;
    let mask = WS_EX_LAYERED | WS_EX_TRANSPARENT;
    let next = if enabled { flags | mask } else { flags & !mask };
    if next != flags && SetWindowLongW(hwnd, GWL_EXSTYLE, next as i32) == 0 {
        return false;
    }
    // Re-arm WebView2 pointer tracking without moving, activating or resizing.
    SetWindowPos(
        hwnd,
        null_mut(),
        0,
        0,
        0,
        0,
        SWP_FRAMECHANGED | SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER,
    ) != 0
}

pub(super) unsafe fn refresh(hwnd: HWND) -> bool {
    let mut rect = RECT::default();
    let mut point = POINT::default();
    if GetWindowRect(hwnd, &mut rect) == 0 || GetCursorPos(&mut point) == 0 {
        return false;
    }
    let bounds = strip(rect, GetDpiForWindow(hwnd));
    WATCH.with_borrow_mut(|watch| {
        if let Some(watch) = watch {
            watch.bounds = bounds;
            watch.update(point, true);
            watch.inside
        } else {
            false
        }
    })
}

pub(super) unsafe fn start(hwnd: HWND, hover: Channel<bool>) -> Result<(), String> {
    stop();
    if !click_through(hwnd, true) {
        return Err("Cannot enable Island click-through".into());
    }
    // A transparent window receives no pointer events. Only forward strip crossings,
    // never cursor coordinates, and keep WebView IPC out of the input callback.
    let module = GetWindowLongPtrW(hwnd, GWLP_HINSTANCE) as _;
    let hook = SetWindowsHookExW(WH_MOUSE_LL, Some(mouse), module, 0);
    if hook.is_null() {
        click_through(hwnd, false);
        return Err("Cannot watch the Island activation strip".into());
    }
    let (changes, mut events) = tokio::sync::mpsc::unbounded_channel();
    WATCH.set(Some(Watch {
        hook,
        changes,
        bounds: RECT::default(),
        inside: false,
        blocked: false,
    }));
    tauri::async_runtime::spawn(async move {
        while let Some(inside) = events.recv().await {
            if hover.send(inside).is_err() {
                break;
            }
        }
    });
    refresh(hwnd);
    Ok(())
}

pub(super) unsafe fn wake(hwnd: HWND) -> Result<bool, String> {
    if !WATCH.with_borrow(Option::is_some) {
        return Ok(true);
    }
    if !refresh(hwnd) {
        return Ok(false);
    }
    stop();
    if !click_through(hwnd, false) {
        return Err("Cannot restore Island input".into());
    }
    Ok(true)
}

pub(super) unsafe fn stop() {
    if let Some(watch) = WATCH.take() {
        UnhookWindowsHookEx(watch.hook);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strip_tracks_the_work_area_and_dpi() {
        for (dpi, width, half, height) in [(96, 340, 32, 8), (120, 425, 40, 10), (144, 510, 48, 12)]
        {
            let window = RECT {
                left: -800,
                right: -800 + width,
                top: 30,
                bottom: 240,
            };
            let r = strip(window, dpi);
            let center = window.left + width / 2;
            assert_eq!((r.left, r.right), (center - half, center + half));
            assert_eq!((r.top, r.bottom), (30, 30 + height));
        }
    }

    #[test]
    fn only_sends_crossings_and_blocks_clicks_until_exit() {
        let (changes, mut events) = tokio::sync::mpsc::unbounded_channel();
        let mut watch = Watch {
            hook: null_mut(),
            bounds: RECT {
                left: 0,
                top: 0,
                right: 64,
                bottom: 8,
            },
            inside: false,
            blocked: false,
            changes,
        };
        for (x, y, moved) in [
            (64, 0, true),
            (0, 8, true),
            (32, 4, true),
            (33, 5, true),
            (33, 5, false),
            (33, 5, true),
            (34, 9, true),
            (63, 7, true),
        ] {
            watch.update(POINT { x, y }, moved);
        }
        assert_eq!(events.try_recv(), Ok(true));
        assert_eq!(events.try_recv(), Ok(false));
        assert_eq!(events.try_recv(), Ok(true));
        assert!(events.try_recv().is_err());
    }
}
