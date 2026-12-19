//! Windows shell operations. Pickers run on a dedicated worker, never inside
//! a Slint callback. Only owned paths cross back to the UI.
use std::{
    ffi::OsString,
    os::windows::ffi::OsStringExt,
    path::{Component, Path, PathBuf, Prefix},
};
use windows::{
    Win32::{
        Foundation::{ERROR_CANCELLED, HWND, LPARAM, POINT, WPARAM},
        System::Com::{
            CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, CoCreateInstance, CoInitializeEx,
            CoTaskMemFree, CoUninitialize,
        },
        UI::{
            Input::KeyboardAndMouse::ReleaseCapture,
            Shell::{
                Common::COMDLG_FILTERSPEC, FOS_ALLOWMULTISELECT, FOS_DONTADDTORECENT,
                FOS_FILEMUSTEXIST, FOS_FORCEFILESYSTEM, FOS_NOCHANGEDIR, FOS_NODEREFERENCELINKS,
                FOS_OVERWRITEPROMPT, FOS_PATHMUSTEXIST, FOS_PICKFOLDERS, FOS_STRICTFILETYPES,
                FileOpenDialog, FileSaveDialog, IFileOpenDialog, IFileSaveDialog, ILFree,
                IShellItem, SHOpenFolderAndSelectItems, SHParseDisplayName, SIGDN_FILESYSPATH,
            },
            WindowsAndMessaging::{
                GetCursorPos, GetWindowThreadProcessId, HTCAPTION, IsZoomed, PostMessageW,
                SW_MAXIMIZE, SW_MINIMIZE, SW_RESTORE, ShowWindow, WM_NCLBUTTONDOWN,
            },
        },
    },
    core::{HRESULT, HSTRING, PCWSTR, Result as WinResult, w},
};

fn apartment<T>(run: impl FnOnce() -> WinResult<T>) -> Result<T, String> {
    struct Guard;
    impl Drop for Guard {
        fn drop(&mut self) {
            // SAFETY: balanced on this thread, including S_FALSE initializations.
            unsafe { CoUninitialize() };
        }
    }
    unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) }
        .ok()
        .map_err(|e| format!("Could not initialize Windows Shell: {e}"))?;
    let _guard = Guard;
    run().map_err(|e| e.to_string())
}

fn owner_window(raw: isize) -> Option<HWND> {
    let hwnd = HWND(raw as *mut _);
    let mut pid = 0;
    // An asynchronous request may have outlived its owner.
    unsafe { GetWindowThreadProcessId(hwnd, Some(&mut pid)) };
    (pid == std::process::id()).then_some(hwnd)
}

fn selected_path(item: &IShellItem) -> WinResult<PathBuf> {
    // SAFETY: SIGDN_FILESYSPATH returns a null-terminated CoTaskMem string.
    // Copy the original UTF-16 units before freeing the shell allocation.
    unsafe {
        let name = item.GetDisplayName(SIGDN_FILESYSPATH)?;
        let path = OsString::from_wide(name.as_wide());
        CoTaskMemFree(Some(name.0.cast()));
        Ok(path.into())
    }
}

fn filter(kind: &str) -> Result<Option<COMDLG_FILTERSPEC>, String> {
    let (label, spec): (PCWSTR, PCWSTR) = match kind {
        "audio" | "relink" => (
            w!("Audio files"),
            w!(
                "*.mp3;*.m4a;*.m4b;*.aac;*.wav;*.wave;*.ogg;*.oga;*.opus;*.flac;*.weba;*.webm;*.mp4"
            ),
        ),
        "lyrics" => (w!("Lyrics"), w!("*.lrc;*.txt")),
        "cover" => (
            w!("Cover images"),
            w!("*.jpg;*.jpeg;*.png;*.webp;*.gif;*.bmp"),
        ),
        "backup" => (
            w!("GMusic offline copy or portable export"),
            w!("*.sqlite3;*.db;*.json"),
        ),
        "export" => (w!("GMusic backup"), w!("*.json")),
        "folder" | "profile" => return Ok(None),
        _ => return Err("Unknown file picker".into()),
    };
    Ok(Some(COMDLG_FILTERSPEC {
        pszName: label,
        pszSpec: spec,
    }))
}

fn accepted(result: WinResult<()>) -> WinResult<bool> {
    match result {
        Err(e) if e.code() == HRESULT::from_win32(ERROR_CANCELLED.0) => Ok(false),
        other => other.map(|_| true),
    }
}

pub fn pick(owner: isize, kind: &str) -> Result<Vec<PathBuf>, String> {
    let filter = filter(kind)?;
    let hwnd = owner_window(owner).ok_or("Window no longer available")?;
    // SAFETY: COM objects stay in this thread's apartment and are dropped
    // before uninitialization. All filter strings have static storage.
    apartment(|| unsafe {
        let flags = FOS_FORCEFILESYSTEM
            | FOS_PATHMUSTEXIST
            | FOS_NOCHANGEDIR
            | FOS_DONTADDTORECENT
            | FOS_NODEREFERENCELINKS;
        if kind == "export" {
            let save: IFileSaveDialog =
                CoCreateInstance(&FileSaveDialog, None, CLSCTX_INPROC_SERVER)?;
            save.SetOptions(
                save.GetOptions()? | flags | FOS_OVERWRITEPROMPT | FOS_STRICTFILETYPES,
            )?;
            save.SetFileTypes(filter.as_slice())?;
            save.SetDefaultExtension(w!("json"))?;
            save.SetFileName(w!("GMusic-backup.json"))?;
            if !accepted(save.Show(Some(hwnd)))? {
                return Ok(Vec::new());
            }
            return Ok(vec![selected_path(&save.GetResult()?)?]);
        }
        let open: IFileOpenDialog = CoCreateInstance(&FileOpenDialog, None, CLSCTX_INPROC_SERVER)?;
        let mut options = open.GetOptions()? | flags;
        if let Some(filter) = filter {
            open.SetFileTypes(&[filter])?;
            options |= FOS_FILEMUSTEXIST;
            if kind == "audio" {
                options |= FOS_ALLOWMULTISELECT;
            }
        } else {
            options |= FOS_PICKFOLDERS;
        }
        open.SetOptions(options)?;
        if !accepted(open.Show(Some(hwnd)))? {
            return Ok(Vec::new());
        }
        let items = open.GetResults()?;
        (0..items.GetCount()?)
            .map(|index| selected_path(&items.GetItemAt(index)?))
            .collect()
    })
}

fn cursor_position(point: POINT) -> LPARAM {
    LPARAM((point.x as u16 as isize) | ((point.y as u16 as isize) << 16))
}

/// Called on the window thread. Start dragging on pointer down, before release.
pub fn chrome(hwnd: isize, action: &str) {
    let Some(hwnd) = owner_window(hwnd) else {
        return;
    };
    // SAFETY: the HWND belongs to the application. Posting the caption press
    // defers the native move loop until Slint has returned from the callback.
    unsafe {
        match action {
            "minimize" => {
                let _ = ShowWindow(hwnd, SW_MINIMIZE);
            }
            "maximize" => {
                let state = if IsZoomed(hwnd).as_bool() {
                    SW_RESTORE
                } else {
                    SW_MAXIMIZE
                };
                let _ = ShowWindow(hwnd, state);
            }
            "drag" => {
                let mut point = POINT::default();
                if GetCursorPos(&mut point).is_ok() {
                    let _ = ReleaseCapture();
                    let _ = PostMessageW(
                        Some(hwnd),
                        WM_NCLBUTTONDOWN,
                        WPARAM(HTCAPTION as usize),
                        cursor_position(point),
                    );
                }
            }
            _ => {}
        }
    }
}

fn explorer_path(path: &Path) -> Result<PathBuf, String> {
    if !matches!(path.components().next(), Some(Component::Prefix(prefix))
        if matches!(prefix.kind(), Prefix::Disk(_) | Prefix::VerbatimDisk(_)))
        || !path.is_absolute()
    {
        return Err("Select a local audio file on a drive".into());
    }
    let checked = gmusic_probe::artwork::validate_safe_audio_path(path)?;
    // The Shell parses ordinary drive paths. Canonical Win32 paths can
    // include a verbatim prefix even for short local filenames.
    let text = checked.to_str().ok_or("Invalid audio path")?;
    Ok(PathBuf::from(text.strip_prefix(r"\\?\").unwrap_or(text)))
}

pub fn reveal(path: &Path) -> Result<(), String> {
    let path = explorer_path(path)?;
    // SAFETY: a fully qualified PIDL and no child list selects this exact
    // item in its parent. Windows receives the path without command parsing.
    apartment(|| unsafe {
        let mut item = std::ptr::null_mut();
        SHParseDisplayName(&HSTRING::from(path.as_path()), None, &mut item, 0, None)?;
        let result = SHOpenFolderAndSelectItems(item, None, 0);
        ILFree(Some(item));
        result
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_folder_pickers_omit_file_filters() {
        for kind in ["audio", "relink", "lyrics", "cover", "backup", "export"] {
            assert!(filter(kind).unwrap().is_some());
        }
        for kind in ["folder", "profile"] {
            assert!(filter(kind).unwrap().is_none());
        }
        assert!(filter("unknown").is_err());
    }

    #[test]
    fn cancel_is_distinct_from_failure() {
        use windows::core::Error;
        assert!(accepted(Ok(())).unwrap());
        assert!(
            !accepted(Err(Error::from_hresult(HRESULT::from_win32(
                ERROR_CANCELLED.0
            ))))
            .unwrap()
        );
        assert!(accepted(Err(Error::from_hresult(HRESULT::from_win32(5)))).is_err());
    }

    #[test]
    fn caption_drag_preserves_negative_monitor_coordinates() {
        let pos = cursor_position(POINT { x: -1701, y: -42 }).0;
        assert_eq!((pos as i16, (pos >> 16) as i16), (-1701, -42));
    }

    #[test]
    fn explorer_accepts_only_existing_local_audio_paths() {
        assert!(explorer_path(Path::new("relative.mp3")).is_err());
        assert!(explorer_path(Path::new(r"\\server\share\song.mp3")).is_err());
        let dir = tempfile::tempdir().unwrap();
        let track = dir.path().join("音楽, Live.flac");
        assert!(explorer_path(&track).is_err());
        std::fs::write(&track, []).unwrap();
        assert_eq!(
            explorer_path(&track).unwrap().file_name(),
            track.file_name()
        );
        let other = dir.path().join("notes.txt");
        std::fs::write(&other, []).unwrap();
        assert!(explorer_path(&other).is_err());
    }
}
