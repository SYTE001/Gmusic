//! File/folder import runs on the database worker. Commit each source and its
//! embedded artwork together, preserving successful files in a partial import.
use crate::{
    artwork::{
        extract,
        matching::{extract_primary_artist, is_placeholder_artist},
        process, validate_safe_audio_path,
    },
    decode::Reader,
    persistence::{
        models::{ArtworkMigrationEntryDto, TrackDto},
        repository,
    },
};
use lofty::{config::ParseOptions, prelude::*, probe::Probe};
use regex::Regex;
use rusqlite::Connection;
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    fs::{self, File},
    io::{Read, Seek, SeekFrom},
    path::{Path, PathBuf},
    sync::LazyLock,
    time::Duration,
};
use unicode_normalization::{UnicodeNormalization, char::is_combining_mark};

static NUMBER: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^([0-9]{1,3})\s*[-._)]\s*(.+)$").unwrap());
static SEPARATOR: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\s+[-–—]\s+").unwrap());
static VERSION: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\b(live|acoustic|remix|mix|radio\s+edit|instrumental|acapella|orchestral|unplugged|demo|cover|extended|deluxe|version|take|remaster|edit)\b").unwrap()
});
static GENERIC: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^(?:track\s*\d+|audio\s*\d+|untitled|song\s*\d+|unknown track)$").unwrap()
});

fn key(s: &str) -> String {
    s.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
        .nfd()
        .filter(|c| !is_combining_mark(*c))
        .collect()
}

fn valid(s: &str) -> bool {
    !s.trim().is_empty()
        && !s.contains("ÿþ")
        && !s.contains("þÿ")
        && !s.contains(['\u{feff}', '\u{fffe}', '\u{fffd}'])
        && !s.chars().any(|c| c.is_control() && !c.is_whitespace())
}

#[derive(Default)]
pub(crate) struct Tags {
    pub album_artist: Option<String>,
    pub year: Option<i64>,
    lyrics: Option<String>,
    pub title: Option<String>,
    pub artist: Option<String>,
    pub album: Option<String>,
    pub number: Option<i64>,
    total: Option<i64>,
}

pub(crate) fn tags(path: &Path) -> Tags {
    // Decoder support is broader than Lofty's formats. Unreadable tags
    // must not prevent playback of a successfully probed audio stream.
    let Ok(file) = Probe::open(path).and_then(|probe| {
        probe
            .options(
                ParseOptions::new()
                    .read_properties(false)
                    .read_cover_art(false),
            )
            .read()
    }) else {
        return Tags::default();
    };
    let Some(tag) = file.primary_tag().or_else(|| file.first_tag()) else {
        return Tags::default();
    };
    let text = |s: std::borrow::Cow<'_, str>| s.trim().to_owned();
    Tags {
        album_artist: tag
            .get_string(ItemKey::AlbumArtist)
            .filter(|s| valid(s) && !is_placeholder_artist(s))
            .map(|s| s.trim().to_owned()),
        year: tag
            .date()
            .map(|d| i64::from(d.year))
            .filter(|y| (1000..=2100).contains(y)),
        lyrics: tag
            .get_string(ItemKey::Lyrics)
            .or_else(|| tag.get_string(ItemKey::UnsyncLyrics))
            .map(str::trim)
            .filter(|s| valid(s) && s.len() <= 2 * 1024 * 1024)
            .map(str::to_owned),
        title: tag.title().map(text).filter(|s| {
            valid(s)
                && !matches!(
                    key(s).as_str(),
                    "unknown" | "unknown track" | "unknown title" | "untitled"
                )
        }),
        artist: tag
            .artist()
            .map(text)
            .filter(|s| valid(s) && !is_placeholder_artist(s)),
        album: tag.album().map(text).filter(|s| valid(s)),
        number: tag.track().map(i64::from),
        total: tag.track_total().map(i64::from),
    }
}

// A dash alone provides no evidence of title/artist ordering.
fn infer(stem: &str, tags: &Tags, known: &HashSet<String>) -> (String, String, Option<i64>) {
    let stem = stem.trim();
    let numbered = NUMBER.captures(stem);
    let number = tags
        .number
        .or_else(|| numbered.as_ref()?.get(1)?.as_str().parse().ok());
    let base = numbered
        .as_ref()
        .map_or(stem, |c| c.get(2).unwrap().as_str().trim());
    let mut matches = Vec::new();
    let mut versions = Vec::new();
    if tags.title.is_none() || tags.artist.is_none() {
        let separators = SEPARATOR.find_iter(base).collect::<Vec<_>>();
        for sep in &separators {
            let (a, b) = (&base[..sep.start()], &base[sep.end()..]);
            for (raw, artist) in [(a, b), (b, a)] {
                let title = crate::artwork::recording::clean(raw);
                if !valid(&title)
                    || !valid(artist)
                    || is_placeholder_artist(artist)
                    || key(&title) == key(artist)
                {
                    continue;
                }
                let primary = key(&extract_primary_artist(artist));
                let supported = if let Some(t) = &tags.title {
                    key(t) == key(&title) || key(t) == key(raw)
                } else if let Some(a) = &tags.artist {
                    key(a) == key(artist) || key(a) == primary
                } else {
                    known.contains(&primary) || known.contains(&key(artist))
                };
                if supported {
                    matches.push((title, artist))
                } else if tags.title.is_none()
                    && tags.artist.is_none()
                    && separators.len() == 1
                    && raw.ends_with([')', ']'])
                    && raw.rsplit_once(['(', '[']).is_some_and(|(prefix, suffix)| {
                        prefix.ends_with(' ') && VERSION.is_match(suffix)
                    })
                {
                    versions.push((title, artist))
                }
            }
        }
    }
    let (title, artist) = match (matches.len(), versions.len()) {
        (1, _) => matches.pop().unwrap(),
        (0, 1) => versions.pop().unwrap(),
        _ => (
            if valid(base) { base } else { "Unknown Track" }.to_owned(),
            "Unknown Artist",
        ),
    };
    (
        tags.title.clone().unwrap_or(title),
        tags.artist.clone().unwrap_or_else(|| artist.to_owned()),
        number,
    )
}

// Same bounded fingerprint as v1 importService.computeFingerprint.
fn fingerprint(file: &mut File, size: u64, ms: Option<i64>) -> std::io::Result<String> {
    let mut buf = vec![0u8; size.min(32768) as usize];
    file.read_exact(&mut buf)?;
    let head = format!("{:x}", Sha256::digest(&buf));
    file.seek(SeekFrom::Start(size.saturating_sub(32768)))?;
    file.read_exact(&mut buf)?;
    let tail = format!("{:x}", Sha256::digest(&buf));
    file.rewind()?;
    Ok(format!(
        "{}{}:{size}:{}",
        &head[..16],
        &tail[..16],
        ms.unwrap_or_default()
    ))
}

fn probe(path: &Path) -> Result<TrackDto, String> {
    let path = validate_safe_audio_path(path)?;
    let mut file = File::open(&path).map_err(|e| e.to_string())?;
    let size = file.metadata().map_err(|e| e.to_string())?.len();
    let mut reader = Reader::open(
        Box::new(file.try_clone().map_err(|e| e.to_string())?),
        path.extension()
            .and_then(|e| e.to_str())
            .unwrap_or_default(),
        Duration::ZERO,
    )?;
    reader.packet()?.ok_or("No playable audio frames")?;
    let ms = reader.duration.map(|d| d.as_millis() as i64);
    drop(reader);
    file.rewind().map_err(|e| e.to_string())?;
    let fp = fingerprint(&mut file, size, ms).map_err(|e| e.to_string())?;
    Ok(TrackDto {
        file_name: path
            .file_name()
            .and_then(|s| s.to_str())
            .ok_or("Invalid file name")?
            .into(),
        desktop_path: Some(path.to_str().ok_or("Invalid path")?.into()),
        mime_type: crate::mime_type_for_path(&path).into(),
        file_size: size as i64,
        fingerprint: Some(fp),
        duration_ms: ms,
        access_mode: "desktop-path".into(),
        availability: "available".into(),
        ..Default::default()
    })
}

fn attach(track: &mut TrackDto, source: TrackDto) {
    track.file_name = source.file_name;
    track.file_size = source.file_size;
    track.desktop_path = source.desktop_path;
    track.fingerprint = source.fingerprint;
    track.duration_ms = source.duration_ms.or(track.duration_ms);
    track.mime_type = source.mime_type;
    track.access_mode = source.access_mode;
    track.availability = source.availability;
    track.broken = None;
}

pub fn relink(conn: &mut Connection, id: &str, path: &Path) -> Result<(), String> {
    let mut track = repository::get_track(conn, id)?.ok_or("Track no longer exists")?;
    attach(&mut track, probe(path)?);
    track.updated_at = Some(repository::now_ms());
    repository::put_tracks(conn, &[track])
}

#[derive(Hash, Eq, PartialEq)]
enum Identity {
    Fingerprint(String),
    Tail(String),
    File(i64, String),
    Metadata(String, String),
}

fn identities(t: &TrackDto) -> Vec<Identity> {
    let mut keys = Vec::new();
    if let Some(fp) = &t.fingerprint {
        keys.push(Identity::Fingerprint(fp.clone()));
        if fp.find(':') == Some(32)
            && let Some(tail) = fp.get(16..32)
        {
            keys.push(Identity::Tail(tail.into()));
        }
    }
    keys.push(Identity::File(t.file_size, t.file_name.clone()));
    let title = key(&t.title);
    if !title.is_empty() && !GENERIC.is_match(&title) && !is_placeholder_artist(&t.artist) {
        keys.push(Identity::Metadata(title, key(&t.artist)));
    }
    keys
}

fn versions(t: &TrackDto) -> HashSet<String> {
    VERSION
        .find_iter(&format!("{} {}", t.title, t.file_name))
        .map(|m| key(m.as_str()))
        .collect()
}

#[derive(Default)]
struct Library {
    tracks: HashMap<String, TrackDto>,
    index: HashMap<Identity, Vec<String>>,
    artists: HashSet<String>,
    artwork: HashSet<String>,
}

impl Library {
    fn insert(&mut self, t: TrackDto) {
        if let Some(old) = self.tracks.get(&t.id) {
            for k in identities(old) {
                if let Some(ids) = self.index.get_mut(&k) {
                    ids.retain(|id| id != &t.id)
                }
            }
        }
        for k in identities(&t) {
            self.index.entry(k).or_default().push(t.id.clone());
        }
        if (!t.metadata_from_filename || t.metadata_edited == Some(true))
            && !is_placeholder_artist(&t.artist)
        {
            self.artists.insert(key(&t.artist));
        }
        self.tracks.insert(t.id.clone(), t);
    }

    fn duplicate(&self, t: &TrackDto) -> Option<&TrackDto> {
        for k in identities(t) {
            for id in self.index.get(&k).into_iter().flatten() {
                let old = &self.tracks[id];
                let close = old
                    .duration_ms
                    .zip(t.duration_ms)
                    .map(|(a, b)| a.abs_diff(b) <= 1500);
                if match k {
                    Identity::Fingerprint(_) => true,
                    Identity::Tail(_) => close == Some(true),
                    Identity::File(..) => close.unwrap_or(true),
                    Identity::Metadata(..) => {
                        close == Some(true)
                            && old.file_size.abs_diff(t.file_size) <= 65536
                            && versions(t) == versions(old)
                    }
                } {
                    return Some(old);
                }
            }
        }
        None
    }

    fn add(
        &mut self,
        conn: &mut Connection,
        art: &Path,
        path: &Path,
    ) -> Result<(Outcome, Option<String>), String> {
        let mut source = probe(path)?;
        let tags = tags(path);
        let (title, artist, number) = infer(
            path.file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or_default(),
            &tags,
            &self.artists,
        );
        source.title = title;
        source.artist = artist;
        source.track_number = number;
        source.album_track_count = tags.total;
        source.album = tags.album.clone().unwrap_or_default();
        source.metadata_from_filename = tags.title.is_none() || tags.artist.is_none();
        let previous = self.duplicate(&source);
        let mut track = if let Some(old) = previous {
            let mut updated = old.clone();
            // Legacy desktop rows may predate the edit flag. Keep their
            // existing identity unless we know it was inferred.
            if old.metadata_edited == Some(false)
                || (old.metadata_edited.is_none() && old.metadata_from_filename)
            {
                if tags.title.is_some() {
                    updated.title = source.title.clone()
                }
                if tags.artist.is_some() {
                    updated.artist = source.artist.clone()
                }
                if !source.metadata_from_filename {
                    updated.metadata_from_filename = false
                }
                if tags.album.is_some() {
                    updated.album = source.album.clone()
                }
                updated.track_number = tags.number.or(old.track_number);
                updated.album_track_count = tags.total.or(old.album_track_count);
            }
            attach(&mut updated, source);
            updated
        } else {
            source.id = uuid::Uuid::new_v4().to_string();
            source.added_at = repository::now_ms();
            source.metadata_edited = Some(false);
            source
        };
        let mut warning = None;
        let mut picture = None;
        if track.custom_artwork != Some(true) && !self.artwork.contains(&track.id) {
            match extract::extract_embedded_artwork(path) {
                Ok(Some(pic)) => match process::validate_and_inspect_image(&pic.bytes) {
                    Ok(_) => {
                        picture = Some(ArtworkMigrationEntryDto {
                            track_id: track.id.clone(),
                            mime_type: pic.mime_type,
                            bytes: pic.bytes,
                            sha256: None,
                        })
                    }
                    Err(e) => warning = Some(e),
                },
                Err(e) => warning = Some(e),
                Ok(None) => {}
            }
        }
        let outcome = if previous == Some(&track) && picture.is_none() {
            Outcome::Skipped
        } else {
            let updated = previous.is_some();
            track.updated_at = Some(repository::now_ms());
            repository::put_track_with_files(conn, art, &track, picture.as_ref(), None, false)?;
            if picture.is_some() {
                self.artwork.insert(track.id.clone());
            }
            if let Some(text) = tags.lyrics.as_deref()
                && let Err(error) = crate::media::import_embedded(conn, &track.id, text)
            {
                warning = Some(format!("{} Lyrics: {error}", warning.unwrap_or_default()));
            }
            self.insert(track);
            if updated {
                Outcome::Updated
            } else {
                Outcome::Added
            }
        };
        if let Some(artist) = tags.artist {
            self.artists.insert(key(&artist));
        }
        Ok((outcome, warning))
    }
}

enum Outcome {
    Added,
    Updated,
    Skipped,
}

pub fn import(conn: &mut Connection, art: &Path, paths: &[PathBuf]) -> Result<String, String> {
    let mut library = Library {
        artwork: repository::list_artwork_track_ids(conn)?
            .into_iter()
            .collect(),
        ..Default::default()
    };
    for t in repository::list_tracks(conn)? {
        library.insert(t);
    }
    let mut stack = paths.iter().rev().cloned().collect::<Vec<_>>();
    let mut seen = HashSet::new();
    let (mut added, mut updated, mut skipped, mut failed, mut warnings) = (0, 0, 0, 0, 0);
    let mut detail = String::new();
    while let Some(path) = stack.pop() {
        let result = (|| -> Result<Option<Outcome>, String> {
            let normalized = crate::normalize_fs_path(&path)?;
            if !seen.insert(normalized.clone()) {
                return Ok(None);
            }
            if normalized.is_dir() {
                let entries = fs::read_dir(&normalized).map_err(|e| e.to_string())?;
                let mut children = Vec::new();
                for entry in entries {
                    let entry = entry.map_err(|e| e.to_string())?;
                    let child = entry.path();
                    if entry.file_type().map_err(|e| e.to_string())?.is_dir()
                        || crate::is_supported_audio_extension(&child)
                    {
                        children.push(child);
                    }
                }
                children.sort_unstable();
                stack.extend(children.into_iter().rev());
                return Ok(None);
            }
            let (outcome, warning) = library.add(conn, art, &normalized)?;
            if let Some(message) = warning {
                warnings += 1;
                detail = format!(" Artwork: {message}")
            }
            Ok(Some(outcome))
        })();
        match result {
            Ok(Some(Outcome::Added)) => added += 1,
            Ok(Some(Outcome::Updated)) => updated += 1,
            Ok(Some(Outcome::Skipped)) => skipped += 1,
            Ok(None) => {}
            Err(e) => {
                failed += 1;
                detail = format!(" {}: {e}", path.display())
            }
        }
    }
    let summary = format!(
        "{added} imported, {updated} updated, {skipped} duplicates, {warnings} artwork warnings, {failed} failed.{detail}"
    );
    if added + updated + skipped == 0 {
        Err(if failed == 0 {
            "No supported audio files found".into()
        } else {
            summary
        })
    } else {
        Ok(summary)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn infer_only_with_evidence() {
        let known = HashSet::from([key("Doja Cat")]);
        let empty = Tags::default();
        assert_eq!(
            infer("01 - Blue - Green", &empty, &known),
            ("Blue - Green".into(), "Unknown Artist".into(), Some(1))
        );
        assert_eq!(
            infer("Woman – Doja Cat", &empty, &known),
            ("Woman".into(), "Doja Cat".into(), None)
        );
        assert_eq!(
            infer(
                "São Paulo (DJ Edit Remix) - The Weeknd & Anitta",
                &empty,
                &known
            ),
            (
                "São Paulo (DJ Edit Remix)".into(),
                "The Weeknd & Anitta".into(),
                None
            )
        );
        let partial = Tags {
            title: Some("São Paulo".into()),
            ..Default::default()
        };
        assert_eq!(
            infer("The Weeknd - Sao Paulo", &partial, &known),
            ("São Paulo".into(), "The Weeknd".into(), None)
        );
    }

    // ID3v2.3 and silent MPEG-1 Layer III frames, 128 kbps at 44.1 kHz.
    fn tagged_mp3() -> Vec<u8> {
        let mut png = std::io::Cursor::new(Vec::new());
        image::RgbImage::new(64, 64)
            .write_to(&mut png, image::ImageFormat::Png)
            .unwrap();
        let mut art = b"\0image/png\0\x03\0".to_vec();
        art.extend(png.into_inner());
        let mut body = Vec::new();
        for (id, data) in [
            (b"TIT2", b"\0Blue".as_slice()),
            (b"TPE1", b"\0Artist".as_slice()),
            (b"APIC", art.as_slice()),
        ] {
            body.extend_from_slice(id);
            body.extend((data.len() as u32).to_be_bytes());
            body.extend([0, 0]);
            body.extend_from_slice(data);
        }
        let mut file = b"ID3\x03\0\0".to_vec();
        for shift in [21, 14, 7, 0] {
            file.push(((body.len() >> shift) & 127) as u8)
        }
        file.extend(body);
        let mut frame = [0; 417];
        frame[..4].copy_from_slice(&[0xff, 0xfb, 0x90, 0]);
        file.extend(frame.repeat(16));
        file
    }

    #[test]
    fn folder_import_preserves_manual_edits_and_relinks_after_reopen() {
        let temp = tempfile::tempdir().unwrap();
        let db = temp.path().join("library.sqlite");
        let art = temp.path().join("art");
        let dir = temp
            .path()
            .join("音楽".repeat(45))
            .join("音楽".repeat(45))
            .join("音楽".repeat(45));
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("歌.MP3");
        fs::write(&file, tagged_mp3()).unwrap();
        let mut conn = repository::open_and_initialize_db(&db).unwrap();
        import(&mut conn, &art, std::slice::from_ref(&dir)).unwrap();
        import(&mut conn, &art, std::slice::from_ref(&file)).unwrap();
        let rows = repository::list_tracks(&conn).unwrap();
        assert_eq!(rows.len(), 1);
        let mut row = rows[0].clone();
        assert_eq!((&*row.title, &*row.artist), ("Blue", "Artist"));
        assert!(
            repository::get_artwork(&conn, &art, &row.id)
                .unwrap()
                .is_some()
        );
        row.title = "Manual".into();
        row.metadata_edited = Some(true);
        row.custom_artwork = Some(true);
        let mut custom = std::io::Cursor::new(Vec::new());
        image::RgbImage::from_pixel(40, 40, image::Rgb([255, 0, 127]))
            .write_to(&mut custom, image::ImageFormat::Png)
            .unwrap();
        let custom = custom.into_inner();
        assert!(repository::put_artwork(&mut conn, &art, &row.id, &custom, None).unwrap());
        row.is_liked = true;
        row.availability = "missing".into();
        repository::put_tracks(&mut conn, std::slice::from_ref(&row)).unwrap();
        drop(conn);
        let moved = dir.join("別.mp3");
        fs::rename(&file, &moved).unwrap();
        let mut conn = repository::open_and_initialize_db(&db).unwrap();
        fs::write(&file, b"bad").unwrap();
        assert!(relink(&mut conn, &row.id, &file).is_err());
        assert_eq!(repository::get_track(&conn, &row.id).unwrap().unwrap(), row);
        import(&mut conn, &art, std::slice::from_ref(&moved)).unwrap();
        let rows = repository::list_tracks(&conn).unwrap();
        assert_eq!(rows.len(), 1);
        let t = &rows[0];
        assert_eq!(t.id, row.id);
        assert_eq!(
            (&*t.title, &*t.file_name, &*t.availability),
            ("Manual", "別.mp3", "available")
        );
        assert!(t.is_liked && t.custom_artwork == Some(true));
        assert_eq!(
            repository::get_artwork(&conn, &art, &t.id)
                .unwrap()
                .unwrap()
                .bytes,
            custom
        );
        let replacement = dir.join("replacement.mp3");
        fs::rename(&moved, &replacement).unwrap();
        relink(&mut conn, &row.id, &replacement).unwrap();
        assert_eq!(
            repository::get_track(&conn, &row.id)
                .unwrap()
                .unwrap()
                .file_name,
            "replacement.mp3"
        );
        assert!(
            repository::get_artwork(&conn, &art, &t.id)
                .unwrap()
                .is_some()
        );
    }
}
