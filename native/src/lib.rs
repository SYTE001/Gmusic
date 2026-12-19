pub mod audio;
pub mod decode;
pub mod queue;

pub mod artwork;
pub mod lyrics;
pub mod persistence;
use std::path::{Path, PathBuf};
const SUPPORTED_AUDIO_EXTENSIONS: &[&str] = &[
    "mp3", "m4a", "m4b", "aac", "wav", "wave", "ogg", "oga", "opus", "flac", "weba", "webm", "mp4",
];

pub fn is_supported_audio_extension(path: &Path) -> bool {
    path.extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| SUPPORTED_AUDIO_EXTENSIONS.contains(&ext.to_ascii_lowercase().as_str()))
        .unwrap_or(false)
}

pub fn mime_type_for_path(path: &Path) -> &'static str {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .unwrap_or_default();

    match ext.as_str() {
        "mp3" => "audio/mpeg",
        "m4a" | "m4b" | "mp4" => "audio/mp4",
        "aac" => "audio/aac",
        "wav" | "wave" => "audio/wav",
        "ogg" | "oga" => "audio/ogg",
        "opus" => "audio/opus",
        "flac" => "audio/flac",
        "weba" | "webm" => "audio/webm",
        _ => "",
    }
}

pub fn normalize_fs_path(path: &Path) -> Result<PathBuf, String> {
    use std::os::windows::fs::MetadataExt;
    if !path.is_absolute()
        || path
            .components()
            .any(|c| matches!(c, std::path::Component::ParentDir))
    {
        return Err("Select an absolute path without traversal".into());
    }
    for part in path.ancestors().take_while(|p| p.has_root()) {
        if std::fs::symlink_metadata(part)
            .map_err(|e| e.to_string())?
            .file_attributes()
            & 0x400
            != 0
        {
            return Err("Reparse paths are not supported".into());
        }
    }
    std::fs::canonicalize(path).map_err(|e| e.to_string())
}
pub mod cloud;
pub mod import;
pub mod library;
pub mod media;
