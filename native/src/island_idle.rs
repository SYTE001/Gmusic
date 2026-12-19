//! The strip and preview pass all clicks through, including clicks directly on the strip.
//! Windows sends no hover events to a click-through window. Retain only crossings of
//! the 64 x 8 DIP activation band while that window is passive, as in the v1 Island.
use std::{cell::Cell, ptr::null_mut};
use windows_sys::Win32::{
    Foundation::{HWND, POINT, RECT},
    UI::WindowsAndMessaging::*,
};

#[derive(Clone, Copy, Default)]
struct Visit {
    bounds: RECT,
    inside: bool,
    blocked: bool,
    changed: bool,
}

impl Visit {
    fn update(&mut self, p: POINT, movement: bool) {
        let over = (self.bounds.left..self.bounds.right).contains(&p.x)
            && (self.bounds.top..self.bounds.bottom).contains(&p.y);
        self.blocked = over && (self.blocked || !movement);
        let inside = over && !self.blocked;
        self.changed |= self.inside != inside;
        self.inside = inside;
    }
}

// There is one Island. The installing thread receives the hook callbacks.
thread_local! { static VISIT: Cell<Visit> = Cell::new(Visit::default()); }

unsafe extern "system" fn mouse(code: i32, message: usize, data: isize) -> isize {
    if code >= 0 {
        let point = unsafe { (*(data as *const MSLLHOOKSTRUCT)).pt };
        let mut visit = VISIT.get();
        visit.update(point, message == WM_MOUSEMOVE as usize);
        VISIT.set(visit);
    }
    unsafe { CallNextHookEx(null_mut(), code, message, data) }
}

#[derive(Default)]
pub struct Watch {
    hook: Cell<HHOOK>,
    added: Cell<u32>,
}
impl Watch {
    pub fn active(&self) -> bool {
        !self.hook.get().is_null()
    }

    pub fn added_styles(&self) -> u32 {
        self.added.get()
    }

    pub unsafe fn watch(&self, hwnd: HWND, bounds: RECT, added: u32) -> Result<(), String> {
        if !self.active() {
            let module = unsafe { GetWindowLongPtrW(hwnd, GWLP_HINSTANCE) } as _;
            let hook = unsafe { SetWindowsHookExW(WH_MOUSE_LL, Some(mouse), module, 0) };
            if hook.is_null() {
                return Err(format!(
                    "Mini Player hover unavailable: {}",
                    std::io::Error::last_os_error()
                ));
            }
            self.hook.set(hook);
            self.added.set(added);
        }
        let mut point = POINT::default();
        if unsafe { GetCursorPos(&mut point) } == 0 {
            return Err(format!(
                "Mini Player pointer unavailable: {}",
                std::io::Error::last_os_error()
            ));
        }
        let mut visit = VISIT.get();
        visit.bounds = bounds;
        visit.update(point, true);
        VISIT.set(visit);
        Ok(())
    }

    pub fn take_change(&self) -> Option<bool> {
        if !self.active() {
            return None;
        }
        let mut visit = VISIT.get();
        if !visit.changed {
            return None;
        }
        visit.changed = false;
        VISIT.set(visit);
        Some(visit.inside)
    }

    pub fn stop(&self) {
        let hook = self.hook.replace(null_mut());
        if !hook.is_null() {
            unsafe { UnhookWindowsHookEx(hook) };
            VISIT.set(Visit::default());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn clicking_or_scrolling_requires_a_fresh_strip_visit() {
        let mut visit = Visit {
            bounds: RECT {
                left: -32,
                right: 32,
                top: 2,
                bottom: 10,
            },
            ..Default::default()
        };
        for (x, y, moved, inside) in [
            (0, 2, true, true),
            (0, 2, false, false),
            (4, 8, true, false),
            (32, 8, true, false),
            (31, 9, true, true),
            (31, 10, true, false),
        ] {
            visit.update(POINT { x, y }, moved);
            assert_eq!(visit.inside, inside);
        }
    }
}
