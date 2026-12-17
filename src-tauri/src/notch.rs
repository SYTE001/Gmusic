mod idle;

use std::ptr::null_mut;
use tauri::ipc::JavaScriptChannelId;
use tauri::{ipc::Channel, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent};
use windows_sys::Win32::{
    Foundation::HWND,
    Graphics::Gdi::{
        CreateRoundRectRgn, DeleteObject, GetMonitorInfoW, MonitorFromWindow, SetWindowRgn,
        MONITORINFO, MONITOR_DEFAULTTONEAREST,
    },
    UI::{
        HiDpi::GetDpiForWindow,
        Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass},
        WindowsAndMessaging::{
            IsWindowVisible, PostMessageW, SetWindowPos, ShowWindow, SWP_NOACTIVATE, SWP_NOZORDER,
            SW_SHOWNOACTIVATE, WM_DISPLAYCHANGE, WM_DPICHANGED, WM_NCACTIVATE, WM_NCDESTROY,
            WM_NCPAINT, WM_SETTINGCHANGE,
        },
    },
};

const LABEL: &str = "notch";
const SUBCLASS: usize = 1;

#[tauri::command]
pub async fn open_notch(
    window: WebviewWindow,
    session: String,
    closed: Channel<()>,
) -> Result<(), String> {
    if window.label() != "main" || window.get_webview_window(LABEL).is_some() {
        return Err("Mini player already active".into());
    }
    if session.len() != 36 || !session.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-') {
        return Err("Invalid mini player session".into());
    }
    let monitor = window
        .current_monitor()
        .map_err(|e| e.to_string())?
        .or_else(|| window.primary_monitor().ok().flatten())
        .ok_or("Display unavailable")?;
    let area = monitor.work_area();
    let notch = WebviewWindowBuilder::new(
        window.app_handle(),
        LABEL,
        WebviewUrl::App("notch.html".into()),
    )
    .title("GMusic Mini Player")
    .initialization_script(format!("window.__GMUSIC_NOTCH__ = '{session}';"))
    .on_navigation(|url| url.path() == "/notch.html")
    .inner_size(340., 126.)
    .position(
        (area.position.x as f64 + area.size.width as f64 / 2.) / monitor.scale_factor() - 170.,
        area.position.y as f64 / monitor.scale_factor(),
    )
    .visible(false)
    .focused(false)
    .decorations(false)
    .transparent(true)
    .shadow(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .resizable(false)
    .maximizable(false)
    .minimizable(false)
    .disable_drag_drop_handler()
    .build()
    .map_err(|e| e.to_string())?;
    // Dropping a Channel evaluates its final callback in the owner WebView.
    // Wry drops window listeners while mutably borrowing its window table,
    // so move both the notification and the final drop off the event thread.
    let closed = std::sync::Mutex::new(Some(closed));
    notch.on_window_event(move |event| {
        if matches!(event, WindowEvent::Destroyed) {
            if let Some(channel) = closed.lock().unwrap_or_else(|e| e.into_inner()).take() {
                tauri::async_runtime::spawn(async move {
                    let _ = channel.send(());
                });
            }
        }
    });
    // Logical builder coordinates can be scaled using the primary display's DPI.
    // Seed the hidden window with an absolute point inside the selected display.
    let center = tauri::PhysicalPosition::new(
        area.position.x + (area.size.width / 2) as i32 - (170. * monitor.scale_factor()) as i32,
        area.position.y,
    );
    if let Err(error) = notch.set_position(center) {
        let _ = notch.destroy();
        return Err(error.to_string());
    }
    if window.get_webview_window("main").is_none() {
        let _ = notch.destroy();
        return Err("Playback window closed".into());
    }
    Ok(())
}

#[tauri::command]
pub fn close_notch(window: WebviewWindow) -> Result<bool, String> {
    if window.label() != "main" {
        return Err("Only the playback owner can close the mini player".into());
    }
    if let Some(notch) = window.get_webview_window(LABEL) {
        notch.destroy().map_err(|e| e.to_string())?;
        return Ok(true);
    }
    Ok(false)
}

#[tauri::command]
pub fn notch_dismiss(window: WebviewWindow) -> Result<(), String> {
    if window.label() != LABEL {
        return Err("Invalid window".into());
    }
    window.destroy().map_err(|e| e.to_string())
}

#[derive(Clone, Copy, serde::Deserialize)]
#[repr(usize)]
#[serde(rename_all = "kebab-case")]
pub enum IslandMode {
    Compact,
    Expanded,
    SuperCompact,
    Preview,
}

#[tauri::command]
pub async fn notch_bounds(
    window: WebviewWindow,
    mode: IslandMode,
    hover: Option<JavaScriptChannelId>,
) -> Result<bool, String> {
    if window.label() != LABEL {
        return Err("Invalid window".into());
    }
    let hover = hover.map(|id| id.channel_on(window.as_ref().clone()));
    let (tx, rx) = tokio::sync::oneshot::channel();
    let handle = window.clone();
    window
        .run_on_main_thread(move || {
            let result = handle.hwnd().map_err(|e| e.to_string()).and_then(|hwnd| {
                // The subclass and all region operations must run on the owning thread.
                unsafe {
                    if matches!(mode, IslandMode::Preview | IslandMode::SuperCompact) {
                        if let Some(channel) = hover {
                            idle::start(hwnd.0, channel)?;
                        }
                    } else if !idle::wake(hwnd.0)? {
                        return Ok(false);
                    }
                    if SetWindowSubclass(hwnd.0, Some(display_event), SUBCLASS, mode as usize) == 0
                        || !place(hwnd.0, mode as usize, IsWindowVisible(hwnd.0) == 0)
                    {
                        return Err("Cannot position mini player".into());
                    }
                    if IsWindowVisible(hwnd.0) == 0 {
                        ShowWindow(hwnd.0, SW_SHOWNOACTIVATE);
                    }
                }
                Ok(true)
            });
            let _ = tx.send(result);
        })
        .map_err(|e| e.to_string())?;
    rx.await.map_err(|e| e.to_string())?
}

// A region also clips hit testing, unlike transparent pixels in a WebView.
// Extending its top above the client area leaves only the bottom corners rounded.
unsafe fn place(hwnd: HWND, mode: usize, reposition: bool) -> bool {
    let mut info = MONITORINFO {
        cbSize: std::mem::size_of::<MONITORINFO>() as u32,
        ..Default::default()
    };
    if GetMonitorInfoW(MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST), &mut info) == 0 {
        return false;
    }
    let area = info.rcWork;
    let dpi = GetDpiForWindow(hwnd);
    let px = |dip: u32| ((dip * dpi + 48) / 96) as i32;
    let (w, h, r, top) = if mode == IslandMode::Expanded as usize {
        (340, 126, 20, -px(40))
    } else if mode == IslandMode::SuperCompact as usize {
        (60, 6, 2, px(2))
    } else {
        (145, 34, 13, -px(26))
    };
    let width = px(340).min(area.right - area.left);
    let height = px(126).min(area.bottom - area.top);
    let x = area.left + (area.right - area.left - width) / 2;
    if width <= 0
        || height <= 0
        || (reposition
            && SetWindowPos(
                hwnd,
                null_mut(),
                x,
                area.top,
                width,
                height,
                SWP_NOACTIVATE | SWP_NOZORDER,
            ) == 0)
    {
        return false;
    }
    // Keep the WebView swap chain fixed. Only the input/paint region changes on hover.
    let visible = px(w).min(width);
    let left = (width - visible) / 2;
    let diameter = px(2 * r);
    let region = CreateRoundRectRgn(
        left,
        top,
        left + visible + 1,
        px(h).min(height) + 1,
        diameter,
        diameter,
    );
    if region.is_null() {
        return false;
    }
    if SetWindowRgn(hwnd, region, 1) == 0 {
        DeleteObject(region);
        return false;
    }
    true
}

unsafe extern "system" fn display_event(
    hwnd: HWND,
    msg: u32,
    w: usize,
    l: isize,
    id: usize,
    mode: usize,
) -> isize {
    // Tao keeps WS_CAPTION on frameless windows. Preserve activation without
    // letting DefWindowProc draw the title through the transparent WebView.
    if msg == WM_NCACTIVATE {
        return DefSubclassProc(hwnd, msg, w, -1);
    }
    if msg == WM_NCPAINT {
        return 0;
    }
    if msg == WM_NCDESTROY {
        idle::stop();
        RemoveWindowSubclass(hwnd, Some(display_event), id);
    }
    let result = DefSubclassProc(hwnd, msg, w, l);
    if matches!(msg, WM_DISPLAYCHANGE | WM_DPICHANGED | WM_SETTINGCHANGE) {
        if place(hwnd, mode, true) {
            idle::refresh(hwnd);
            return result;
        }
        PostMessageW(
            hwnd,
            windows_sys::Win32::UI::WindowsAndMessaging::WM_CLOSE,
            0,
            0,
        );
    }
    result
}
