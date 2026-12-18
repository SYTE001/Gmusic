//! Run prepare/apply on the serialized DB worker. Network futures own no
//! connection, can be dropped on cancellation, and never persist a selection.
use crate::{
    artwork::{self, ArtworkEngine, NativeArtworkResolveRequest, matching::ArtworkQuery},
    lyrics::{self, DiscoveryRequest, DiscoveryResult, LyricsEngine, TrackQuery, parser},
    persistence::{
        models::{
            ArtworkMigrationEntryDto, ArtworkWriteCondition, LyricOriginDto, TrackDto,
            TrackLyricsDto,
        },
        repository as db,
    },
};
use rusqlite::Connection;
use std::path::Path;

fn track(conn: &Connection, id: &str) -> Result<TrackDto, String> {
    db::get_track(conn, id)?.ok_or_else(|| "Track no longer exists.".to_owned())
}

fn save(conn: &mut Connection, mut lyrics: TrackLyricsDto) -> Result<TrackLyricsDto, String> {
    lyrics.updated_at = db::now_ms();
    db::put_lyrics(conn, &lyrics)?;
    Ok(lyrics)
}

/// Import UTF-8 text or replace lyrics explicitly. The editor supplies a
/// display name, not a file path. File offsets apply separately from user sync.
pub fn edit_lyrics(
    conn: &mut Connection,
    id: &str,
    name: &str,
    text: &str,
) -> Result<TrackLyricsDto, String> {
    track(conn, id)?;
    // Each leading timestamp can duplicate the entire line in an LRC.
    if text.len() > 2 * 1024 * 1024
        || text.contains('\0')
        || text
            .split(['\n', '\r'])
            .map(|s| s.len() * s.matches('[').count().max(1))
            .sum::<usize>()
            > 8 * 1024 * 1024
    {
        return Err("Invalid or oversized lyrics.".into());
    }
    let parsed = parser::parse(text);
    if !parsed.lines.iter().any(|line| !line.text.trim().is_empty()) {
        return Err("Lyrics are empty.".into());
    }
    let record = lyrics::Record {
        has_word_sync: parsed.lines.iter().any(|line| !line.words.is_empty()),
        lines: parsed.lines,
        ..Default::default()
    };
    let capability = parser::capability(&record);
    let offset_ms = db::get_lyrics(conn, id)?.map_or(0, |old| old.offset_ms);
    save(
        conn,
        TrackLyricsDto {
            track_id: id.into(),
            source_name: name.into(),
            offset_ms,
            format: parsed.format,
            lines: record.lines,
            skipped_lines: parsed.skipped_lines as i64,
            origin: Some(LyricOriginDto {
                kind: "manual".into(),
                capability: capability.into(),
                fetched_at: db::now_ms(),
                ..Default::default()
            }),
            ..Default::default()
        },
    )
}

pub fn set_offset(conn: &mut Connection, id: &str, ms: i64) -> Result<TrackLyricsDto, String> {
    track(conn, id)?;
    let mut current = db::get_lyrics(conn, id)?.ok_or("No lyrics attached.")?;
    current.offset_ms = ms.clamp(-10_000, 10_000);
    save(conn, current)
}

#[derive(PartialEq)]
pub struct LyricsLookup {
    query: TrackQuery,
    added_at: i64,
    previous: Option<TrackLyricsDto>,
}

pub fn prepare_lyrics(conn: &Connection, id: &str) -> Result<LyricsLookup, String> {
    let t = track(conn, id)?;
    Ok(LyricsLookup {
        query: TrackQuery {
            id: t.id,
            title: t.title,
            artist: t.artist,
            album: t.album,
            duration_ms: t.duration_ms,
        },
        added_at: t.added_at,
        previous: db::get_lyrics(conn, id)?,
    })
}

pub struct LyricsMatches {
    lookup: LyricsLookup,
    result: DiscoveryResult,
}

impl LyricsLookup {
    pub async fn discover(
        self,
        engine: &LyricsEngine,
        cache: &Path,
        providers: Vec<String>,
        offline: bool,
        force: bool,
    ) -> Result<LyricsMatches, String> {
        let result = engine
            .discover(
                cache.join("lyrics"),
                DiscoveryRequest {
                    track: self.query.clone(),
                    providers,
                    offline,
                    force,
                },
            )
            .await?;
        Ok(LyricsMatches {
            lookup: self,
            result,
        })
    }
}

impl LyricsMatches {
    pub fn result(&self) -> &DiscoveryResult {
        &self.result
    }

    /// Call only for an explicit picker selection, never on search completion.
    pub fn select(&self, conn: &mut Connection, index: usize) -> Result<TrackLyricsDto, String> {
        let id = &self.lookup.query.id;
        if prepare_lyrics(conn, id)? != self.lookup {
            return Err("Track or lyrics changed. Reopen the picker.".into());
        }
        let mut record = self
            .result
            .candidates
            .get(index)
            .ok_or("Invalid selection.")?
            .record
            .clone();
        parser::normalize_record(&mut record);
        let capability = parser::capability(&record);
        if capability == "none" || !lyrics::providers::PROVIDERS.contains(&record.provider.as_str())
        {
            return Err("Invalid provider lyrics.".into());
        }
        let format = if record.lines.iter().any(|l| l.time_ms.is_some()) {
            "lrc"
        } else {
            "txt"
        };
        let offset_ms = self.lookup.previous.as_ref().map_or(0, |old| old.offset_ms);
        save(
            conn,
            TrackLyricsDto {
                track_id: id.clone(),
                format: format.into(),
                offset_ms,
                lines: record.lines,
                source_name: record.provider.clone(),
                origin: Some(LyricOriginDto {
                    kind: record.provider,
                    record_id: record.id,
                    fetched_at: db::now_ms(),
                    matched_title: record.track_name,
                    matched_artist: record.artist_name,
                    matched_album: record.album_name,
                    capability: capability.into(),
                }),
                ..Default::default()
            },
        )
    }
}

pub fn set_cover(
    conn: &mut Connection,
    art: &Path,
    id: &str,
    bytes: Vec<u8>,
) -> Result<(), String> {
    let mut current = track(conn, id)?;
    let (mime_type, _, _) = artwork::process::inspect_image_header(&bytes)?;
    current.custom_artwork = Some(true);
    current.updated_at = Some(db::now_ms());
    let entry = ArtworkMigrationEntryDto {
        track_id: id.into(),
        bytes,
        mime_type,
        sha256: None,
    };
    // The repository fully decodes, validates and stores the image in the
    // same transaction as the override flag.
    db::put_track_with_files(conn, art, &current, Some(&entry), None, false)
}

pub struct CoverLookup(ArtworkWriteCondition);

pub fn prepare_cover(conn: &Connection, art: &Path, id: &str) -> Result<CoverLookup, String> {
    let current = track(conn, id)?;
    if current.custom_artwork == Some(true) {
        return Err("Custom artwork is protected.".into());
    }
    Ok(CoverLookup(ArtworkWriteCondition {
        only_if_missing: false,
        expected_track: Some(current),
        expected_version: db::get_artwork(conn, art, id)?.map(|a| a.version),
    }))
}

pub struct CoverUpdate {
    condition: ArtworkWriteCondition,
    bytes: Vec<u8>,
}

impl CoverLookup {
    /// Explicit online refresh. The engine's disposable cache is separate
    /// from the library's persistent cover directory.
    pub async fn refresh(
        self,
        engine: &ArtworkEngine,
        cache: &Path,
    ) -> Result<CoverUpdate, String> {
        let t = self
            .0
            .expected_track
            .as_ref()
            .ok_or("Missing artwork target.")?;
        let cache = cache.join("artwork");
        let result = engine
            .resolve(
                cache.clone(),
                NativeArtworkResolveRequest {
                    track: ArtworkQuery {
                        id: t.id.clone(),
                        title: t.title.clone(),
                        artist: t.artist.clone(),
                        album: t.album.clone(),
                        duration_ms: t.duration_ms,
                    },
                    force_refresh: true,
                    download_and_cache: true,
                    size: Some("full".into()),
                    ..Default::default()
                },
            )
            .await?;
        if result.transient_failure {
            return Err("Cover lookup temporarily unavailable.".into());
        }
        let path = result
            .original_path
            .or(result.cached_path)
            .ok_or("No matching cover.")?;
        let bytes = tokio::task::spawn_blocking(move || {
            artwork::read_cached_blob_bytes_restricted(&cache, Path::new(&path))
        })
        .await
        .map_err(|e| e.to_string())??;
        Ok(CoverUpdate {
            condition: self.0,
            bytes,
        })
    }
}

impl CoverUpdate {
    pub fn apply(self, conn: &mut Connection, art: &Path) -> Result<(), String> {
        let t = self
            .condition
            .expected_track
            .as_ref()
            .ok_or("Missing artwork target.")?;
        if !db::put_artwork(conn, art, &t.id, &self.bytes, Some(&self.condition))? {
            return Err("Track or artwork changed during lookup.".into());
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use lyrics::cache;

    fn library(root: &Path) -> Connection {
        let mut conn = db::open_and_initialize_db(&root.join("test.sqlite")).unwrap();
        db::put_tracks(
            &mut conn,
            &[TrackDto {
                id: "a".into(),
                title: "Test Song".into(),
                artist: "Test Artist".into(),
                album: "Test Album".into(),
                duration_ms: Some(180_000),
                file_name: "song.mp3".into(),
                access_mode: "desktop-path".into(),
                availability: "missing".into(),
                ..Default::default()
            }],
        )
        .unwrap();
        conn
    }

    #[test]
    fn manual_timing_and_sync_survive_edit_and_reopen() {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = library(dir.path());
        let plain = edit_lyrics(&mut conn, "a", "text.txt", "plain").unwrap();
        assert!(plain.lines[0].time_ms.is_none());
        assert_eq!(
            set_offset(&mut conn, "a", i64::MAX).unwrap().offset_ms,
            10_000
        );
        set_offset(&mut conn, "a", -250).unwrap();
        let saved = edit_lyrics(
            &mut conn,
            "a",
            "edit.lrc",
            "[00:01]<00:01>one <00:01.50>two\n[00:03]line\n[offset:100]",
        )
        .unwrap();
        assert_eq!(saved.offset_ms, -250);
        assert_eq!(saved.lines[0].words[1].start_ms, 1400);
        assert!(saved.lines[1].words.is_empty());
        assert_eq!(saved.origin.as_ref().unwrap().kind, "manual");
        assert!(edit_lyrics(&mut conn, "a", "empty", " ").is_err());
        assert!(edit_lyrics(&mut conn, "missing", "text", "hello").is_err());
        drop(conn);
        let reopened = db::open_and_initialize_db(&dir.path().join("test.sqlite")).unwrap();
        assert_eq!(db::get_lyrics(&reopened, "a").unwrap(), Some(saved));
    }

    #[tokio::test]
    async fn offline_discovery_needs_selection_and_rejects_late_results() {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = library(dir.path());
        let engine = LyricsEngine::new().unwrap();
        let providers = vec!["lrclib".into()];
        let lookup = prepare_lyrics(&conn, "a").unwrap();
        let record = lyrics::Record {
            id: 1.into(),
            provider: "lrclib".into(),
            track_name: Some("Test Song".into()),
            artist_name: Some("Test Artist".into()),
            album_name: Some("Test Album".into()),
            duration: Some(180.0),
            synced_lyrics: Some("[00:01]one\n[00:02]two".into()),
            ..Default::default()
        };
        let matches = lyrics::matching::rank(&lookup.query, vec![record]);
        cache::write(
            &dir.path().join("lyrics"),
            &cache::identity(&lookup.query, &providers),
            &cache::fingerprint(&lookup.query, &providers),
            DiscoveryResult {
                candidates: matches,
                ..Default::default()
            },
        )
        .unwrap();
        let found = lookup
            .discover(&engine, dir.path(), providers.clone(), true, false)
            .await
            .unwrap();
        assert!(found.result().from_cache && found.result().offline);
        assert!(db::get_lyrics(&conn, "a").unwrap().is_none());
        assert!(found.select(&mut conn, 1).is_err());
        let song = found.select(&mut conn, 0).unwrap();
        assert!(song.lines[0].words.is_empty());
        set_offset(&mut conn, "a", 123).unwrap();
        let late = prepare_lyrics(&conn, "a")
            .unwrap()
            .discover(&engine, dir.path(), providers, true, false)
            .await
            .unwrap();
        let manual = edit_lyrics(&mut conn, "a", "edit", "mine").unwrap();
        assert!(late.select(&mut conn, 0).is_err());
        assert_eq!(manual.offset_ms, 123);
        assert_eq!(db::get_lyrics(&conn, "a").unwrap(), Some(manual));
    }

    #[test]
    fn custom_cover_survives_late_refresh_invalid_image_and_cache_eviction() {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = library(dir.path());
        let art = &dir.path().join("art");
        let mut png = std::io::Cursor::new(Vec::new());
        image::DynamicImage::new_rgb8(64, 64)
            .write_to(&mut png, image::ImageFormat::Png)
            .unwrap();
        let bytes = png.into_inner();
        let update = CoverUpdate {
            condition: prepare_cover(&conn, art, "a").unwrap().0,
            bytes: bytes.clone(),
        };
        update.apply(&mut conn, art).unwrap();
        let late = CoverUpdate {
            condition: prepare_cover(&conn, art, "a").unwrap().0,
            bytes: bytes.clone(),
        };
        set_cover(&mut conn, art, "a", bytes).unwrap();
        assert!(prepare_cover(&conn, art, "a").is_err());
        assert!(late.apply(&mut conn, art).is_err());
        let expected = db::get_artwork(&conn, art, "a").unwrap().unwrap();
        assert!(set_cover(&mut conn, art, "a", vec![0; 256]).is_err());
        artwork::cache::prune_cache(art, 0).unwrap();
        drop(conn);
        let reopened = db::open_and_initialize_db(&dir.path().join("test.sqlite")).unwrap();
        assert_eq!(track(&reopened, "a").unwrap().custom_artwork, Some(true));
        assert_eq!(
            db::get_artwork(&reopened, art, "a")
                .unwrap()
                .unwrap()
                .version,
            expected.version
        );
    }
}
