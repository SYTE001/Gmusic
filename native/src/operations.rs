//! Synchronous adapter for the background worker. No database references
//! enter the provider futures or leave the worker thread.
use gmusic_probe::{
    artwork::{ArtworkEngine, process::MAX_RAW_IMAGE_BYTES},
    audio::Input,
    cloud::Cloud,
    import,
    library::Library,
    lyrics::providers::MAX_PAYLOAD_BYTES,
    media::{self, LyricsMatches},
    normalize_fs_path,
    persistence::models::TrackDto,
};
use std::{
    fs::File,
    io::Read,
    path::{Path, PathBuf},
    time::Duration,
};
use tokio::runtime::{Builder, Runtime};

#[derive(Default)]
pub struct Ops {
    pub preview: Option<crate::migration::Preview>,
    cloud: Option<Cloud>,
    matches: Option<(String, LyricsMatches)>,
    artwork: Option<ArtworkEngine>,
    runtime: Option<Runtime>,
}

fn single(paths: &[PathBuf]) -> Result<&Path, String> {
    match paths {
        [path] => Ok(path),
        _ => Err("Choose exactly one file.".into()),
    }
}

fn read_file(path: &Path, allowed: &[&str], limit: usize) -> Result<Vec<u8>, String> {
    let path = normalize_fs_path(path)?;
    let extension = path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or_default();
    if !allowed.iter().any(|s| extension.eq_ignore_ascii_case(s)) {
        return Err("Unsupported file extension.".into());
    }
    let file = File::open(path).map_err(|e| e.to_string())?;
    let info = file.metadata().map_err(|e| e.to_string())?;
    if !info.is_file() || info.len() == 0 || info.len() > limit as u64 {
        return Err("Expected a non-empty file within the size limit.".into());
    }
    let mut bytes = Vec::with_capacity(info.len() as usize);
    file.take(limit as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    if bytes.len() as u64 != info.len() {
        return Err("File changed while reading. Try again.".into());
    }
    Ok(bytes)
}

fn label(text: &str) -> String {
    text.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(100)
        .collect()
}

fn online<T>(
    runtime: &mut Option<Runtime>,
    future: impl Future<Output = Result<T, String>>,
) -> Result<T, String> {
    if runtime.is_none() {
        *runtime = Some(
            Builder::new_current_thread()
                .enable_all()
                .build()
                .map_err(|e| e.to_string())?,
        );
    }
    runtime.as_ref().unwrap().block_on(async {
        tokio::time::timeout(Duration::from_secs(30), future)
            .await
            .map_err(|_| "Lookup timed out. Try again.")?
    })
}

impl Ops {
    pub fn input(&self, lib: &Library, t: &TrackDto) -> Input {
        lib.input(t, self.cloud.as_ref().and_then(|cloud| cloud.input(t)))
    }

    fn account(&mut self) -> Result<&mut Cloud, String> {
        self.cloud
            .as_mut()
            .ok_or_else(|| "Sign in to use cloud storage.".into())
    }

    pub fn run(
        &mut self,
        lib: &mut Library,
        action: &str,
        id: &str,
        fields: [String; 3],
        paths: Vec<PathBuf>,
    ) -> Result<String, String> {
        let [first, second, _] = fields;
        match action {
            "backup" => {
                self.preview = None;
                let preview = crate::migration::Preview::read(lib, single(&paths)?)?;
                let summary = preview.summary.clone();
                self.preview = Some(preview);
                Ok(summary)
            }
            "import-confirm" => {
                self.preview
                    .take()
                    .ok_or("Select the backup again.")?
                    .apply(lib)?;
                Ok("Library imported. Relink missing files in Broken.".into())
            }
            "export" => crate::migration::export(lib, single(&paths)?).map_err(|e| e.to_string()),
            "audio" | "folder" => import::import(&mut lib.db, &lib.art, &paths),
            "relink" => {
                import::relink(&mut lib.db, id, single(&paths)?)?;
                Ok("Audio file linked.".into())
            }
            "lyrics" | "edit-lyrics" => {
                let (name, text) = if action == "lyrics" {
                    let path = single(&paths)?;
                    let bytes = read_file(path, &["txt", "lrc"], MAX_PAYLOAD_BYTES)?;
                    let text = String::from_utf8(bytes).map_err(|_| "Choose UTF-8 lyrics.")?;
                    (
                        path.file_name()
                            .and_then(|s| s.to_str())
                            .ok_or("Invalid file name.")?,
                        text,
                    )
                } else {
                    ("Lyrics editor", first)
                };
                media::edit_lyrics(&mut lib.db, id, name, text.trim_start_matches('\u{feff}'))?;
                self.matches = None;
                Ok("Lyrics saved.".into())
            }
            "offset" => {
                let ms = first
                    .trim()
                    .parse::<i64>()
                    .map_err(|_| "Enter a signed offset in milliseconds.")?;
                let saved = media::set_offset(&mut lib.db, id, ms)?;
                self.matches = None;
                Ok(format!("Lyrics offset {:+} ms", saved.offset_ms))
            }
            "select" => {
                let index = first
                    .trim()
                    .parse::<usize>()
                    .map_err(|_| "Choose a lyrics match.")?;
                let (_, found) = self
                    .matches
                    .as_ref()
                    .filter(|(target, _)| target == id)
                    .ok_or("Search for lyrics again.")?;
                // The media layer also checks query metadata and the lyrics
                // snapshot before overwriting any previous manual selection.
                found.select(&mut lib.db, index)?;
                self.matches = None;
                Ok("Lyrics saved.".into())
            }
            "cover" => {
                let bytes = read_file(
                    single(&paths)?,
                    &["png", "jpg", "jpeg", "webp", "gif", "bmp"],
                    MAX_RAW_IMAGE_BYTES,
                )?;
                media::set_cover(&mut lib.db, &lib.art, id, bytes)?;
                Ok("Cover saved.".into())
            }
            "refresh" => {
                let query = media::prepare_cover(&lib.db, &lib.art, id)?;
                if self.artwork.is_none() {
                    self.artwork = Some(ArtworkEngine::new()?);
                }
                let update = online(
                    &mut self.runtime,
                    query.refresh(self.artwork.as_ref().unwrap(), &lib.root),
                )?;
                update.apply(&mut lib.db, &lib.art)?;
                Ok("Cover updated.".into())
            }
            "login" | "signup" => {
                if first.trim().is_empty() || second.is_empty() {
                    return Err("Enter your email and password.".into());
                }
                if action == "signup" {
                    return Cloud::signup(&first, &second);
                }
                self.cloud = Some(Cloud::login(&first, &second)?);
                Ok("Signed in.".into())
            }
            "logout" => {
                let mut cloud = self.cloud.take().ok_or("Already signed out.")?;
                cloud.sign_out().map_err(
                    |_| "Signed out on this device. Server logout could not be confirmed.",
                )?;
                Ok("Signed out.".into())
            }
            "sync" => self.account()?.sync(&mut lib.db),
            "upload" => self.account()?.upload(&mut lib.db, id),
            _ => Err("Unknown library action.".into()),
        }
    }
}

pub fn statistics(lib: &Library) -> rusqlite::Result<String> {
    const SQL: &str = "SELECT (SELECT count(*) FROM tracks),
        (SELECT count(*) FROM audio_blobs), (SELECT count(*) FROM artwork_refs),
        (SELECT count(*) FROM lyrics), (SELECT count(*) FROM tracks WHERE cloud_status='ready'),
        (SELECT page_count FROM pragma_page_count) * (SELECT page_size FROM pragma_page_size)";
    lib.db.query_row(SQL, [], |r| {
        let count = |i: usize| r.get::<_, i64>(i);
        Ok(format!("{} tracks · {} stored audio files · {} artwork references · {} lyric records · {} cloud tracks · {:.1} MiB database",
            count(0)?, count(1)?, count(2)?, count(3)?, count(4)?, count(5)? as f64 / 1048576.0))
    })
}

pub fn recover_covers(
    lib: &mut Library,
    sender: &crate::discovery::CoverJobs,
) -> Result<String, String> {
    // Exclude protected and stored artwork without loading blobs. Backpressure
    // must never make the library wait for the network.
    // Resume after the last submitted row even if it had no online match.
    // The stable tie-breaker matters for tracks imported together.
    const KEY: &str = "nativeArtworkCursor";
    let cursor = gmusic_probe::persistence::repository::get_pref_json(&lib.db, KEY)?
        .and_then(|v| serde_json::from_value::<(i64, String)>(v).ok());
    let mut queued = 0;
    let mut last = cursor;
    let mut more = false;
    {
        let mut stmt = lib
            .db
            .prepare(
                "SELECT t.added_at, t.id FROM tracks t LEFT JOIN artwork_refs a ON t.id=a.track_id
             WHERE a.track_id IS NULL AND coalesce(t.custom_artwork,0)=0
             AND (?1 IS NULL OR (t.added_at,t.id) < (?1,?2))
             ORDER BY t.added_at DESC,t.id DESC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(
                rusqlite::params![last.as_ref().map(|v| v.0), last.as_ref().map(|v| &v.1)],
                |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)),
            )
            .map_err(|e| e.to_string())?;
        for row in rows {
            let (added, id) = row.map_err(|e| e.to_string())?;
            let query = media::prepare_cover(&lib.db, &lib.art, &id)?;
            if !query.searchable() {
                continue;
            }
            if queued == 24 || sender.capacity() == 0 {
                more = true;
                break;
            }
            sender
                .try_send((id.clone(), query))
                .map_err(|_| "Artwork queue unavailable. Try again.")?;
            last = Some((added, id));
            queued += 1;
        }
    }
    let resume = if more { last } else { None };
    gmusic_probe::persistence::repository::put_pref_json(
        &mut lib.db,
        KEY,
        &serde_json::json!(resume),
    )?;
    let suffix = if more { " More tracks remain." } else { "" };
    let noun = if queued == 1 { "search" } else { "searches" };
    Ok(format!("Queued {queued} artwork {noun}.{suffix}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use gmusic_probe::persistence::repository;

    #[test]
    fn recovery_excludes_manual_and_unknown_artists_and_respects_capacity() {
        let dir = tempfile::tempdir().unwrap();
        let mut lib = Library::open(dir.path()).unwrap();
        let tracks = ["Unknown Artist", "Protected", "Eligible", "Another"]
            .into_iter()
            .enumerate()
            .map(|(i, artist)| TrackDto {
                id: i.to_string(),
                artist: artist.into(),
                title: "Song".into(),
                added_at: i as i64,
                file_name: format!("fixture-{i}.wav"),
                access_mode: "desktop-path".into(),
                availability: "missing".into(),
                custom_artwork: Some(i == 1),
                ..Default::default()
            })
            .collect::<Vec<_>>();
        repository::put_tracks(&mut lib.db, &tracks).unwrap();
        assert!(
            statistics(&lib)
                .unwrap()
                .starts_with("4 tracks · 0 stored audio files")
        );
        let (tx, mut rx) = tokio::sync::mpsc::channel(1);
        assert!(
            recover_covers(&mut lib, &tx)
                .unwrap()
                .contains("More tracks")
        );
        assert_eq!(rx.try_recv().unwrap().0, "3");
        // A no-match for the first item must not starve older missing covers.
        assert_eq!(
            recover_covers(&mut lib, &tx).unwrap(),
            "Queued 1 artwork search."
        );
        assert_eq!(rx.try_recv().unwrap().0, "2");
        let (tx, mut rx) = tokio::sync::mpsc::channel(4);
        assert_eq!(
            recover_covers(&mut lib, &tx).unwrap(),
            "Queued 2 artwork searches."
        );
        assert_eq!(rx.try_recv().unwrap().0, "3");
        assert_eq!(rx.try_recv().unwrap().0, "2");
        assert!(rx.try_recv().is_err());
    }

    #[test]
    fn bounded_attachment_reads_require_one_matching_file() {
        let temp = tempfile::tempdir().unwrap();
        let file = temp.path().join("歌.LRC");
        std::fs::write(&file, b"12345").unwrap();
        assert_eq!(read_file(&file, &["lrc"], 5).unwrap(), b"12345");
        assert!(read_file(&file, &["lrc"], 4).is_err());
        assert!(read_file(&file, &["png"], 5).is_err());
        assert!(single(&[]).is_err());
        assert!(single(&[file.clone(), file]).is_err());
    }

    #[test]
    fn local_edits_preserve_offset_and_reject_missing_selection() {
        let root = tempfile::tempdir().unwrap();
        let mut lib = Library::open(root.path()).unwrap();
        let t = TrackDto {
            id: "track".into(),
            title: "Song".into(),
            file_name: "Song.wav".into(),
            access_mode: "desktop-path".into(),
            availability: "missing".into(),
            ..Default::default()
        };
        repository::put_tracks(&mut lib.db, &[t]).unwrap();
        let mut ops = Ops::default();
        let mut run = |action: &str, arg: &str| {
            ops.run(
                &mut lib,
                action,
                "track",
                [arg.into(), String::new(), String::new()],
                Vec::new(),
            )
        };
        run("edit-lyrics", "[00:01.20]Original").unwrap();
        run("offset", "-200").unwrap();
        run("edit-lyrics", "[00:01.20]Revised").unwrap();
        assert!(run("select", "0").is_err());
        assert!(run("offset", "invalid").is_err());
        assert!(run("sync", "").is_err());
        let saved = repository::get_lyrics(&lib.db, "track").unwrap().unwrap();
        assert_eq!(saved.offset_ms, -200);
        assert_eq!(saved.lines[0].text, "Revised");
        assert_eq!(saved.lines[0].time_ms, Some(1200));
        assert!(ops.runtime.is_none());
    }
}

impl Ops {
    pub fn offer_matches(&mut self, id: &str, found: LyricsMatches) -> Result<Vec<String>, String> {
        let result = found.result();
        if result.candidates.is_empty() {
            return Err(found.empty_status().into());
        }
        let labels = result
            .candidates
            .iter()
            .map(|c| {
                let r = &c.record;
                let artist = label(r.artist_name.as_deref().unwrap_or("Unknown artist"));
                let title = label(r.track_name.as_deref().unwrap_or("Unknown title"));
                let album = r
                    .album_name
                    .as_deref()
                    .map(label)
                    .filter(|a| !a.is_empty())
                    .map(|a| format!(" · {a}"))
                    .unwrap_or_default();
                let duration = r
                    .duration
                    .filter(|d| d.is_finite() && *d > 0.0)
                    .map(|d| {
                        let seconds = d.round() as u64;
                        format!(" · {}:{:02}", seconds / 60, seconds % 60)
                    })
                    .unwrap_or_default();
                let difference = match c.quality.duration_delta_seconds {
                    Some(d) if d < 1.0 => " (same length)".to_string(),
                    Some(d) => format!(" ({d:.0}s difference)"),
                    None => String::new(),
                };
                format!(
                    "{artist} — {title}{album}\n{}{duration}{difference} · {}",
                    match c.capability.as_str() {
                        "word" => "Word synced",
                        "line" => "Line synced",
                        "instrumental" => "Instrumental",
                        _ => "Plain",
                    },
                    label(&r.provider)
                )
            })
            .collect();
        self.matches = Some((id.into(), found));
        Ok(labels)
    }
}
