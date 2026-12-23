//! Run prepare/apply on the serialized DB worker. Network futures own no
//! connection, can be dropped on cancellation, and never persist a selection.
use crate::{
    artwork::{self, ArtworkEngine, matching::ArtworkQuery, recording},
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
    store_text(conn, id, name, text, "manual")
}

pub(crate) fn import_embedded(conn: &mut Connection, id: &str, text: &str) -> Result<(), String> {
    if db::get_lyrics(conn, id)?.is_none() {
        store_text(conn, id, "Embedded lyrics", text, "embedded")?;
    }
    Ok(())
}

fn store_text(
    conn: &mut Connection,
    id: &str,
    name: &str,
    text: &str,
    kind: &str,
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
                kind: kind.into(),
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

#[derive(Clone, PartialEq)]
pub struct LyricsLookup {
    query: TrackQuery,
    original: (String, String, String),
    added_at: i64,
    previous: Option<TrackLyricsDto>,
}

pub fn prepare_lyrics(conn: &Connection, id: &str) -> Result<LyricsLookup, String> {
    let t = track(conn, id)?;
    let (title, artist) =
        discovery_identity(&t).unwrap_or_else(|| (t.title.clone(), String::new()));
    Ok(LyricsLookup {
        original: (t.title, t.artist, t.file_name),
        query: TrackQuery {
            id: t.id,
            title,
            artist,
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

// The shared ranker strips bracketed qualifiers. Tempo edits can have
// the same title and artist but a different lyric timeline.
fn tempo_version(title: &str) -> (bool, bool) {
    let title = lyrics::matching::normalize(title);
    let words = title
        .split(|c: char| !c.is_alphanumeric())
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>();
    (
        words.contains(&"slowed"),
        words.contains(&"spedup") || words.windows(2).any(|pair| pair == ["sped", "up"]),
    )
}

fn revalidate_candidates(track: &TrackQuery, result: &mut DiscoveryResult) {
    let cached = std::mem::take(&mut result.candidates);
    let records = cached.iter().map(|c| c.record.clone()).collect();
    result.candidates = lyrics::matching::rank(track, records);
    for candidate in &mut result.candidates {
        candidate.auto_acceptable &= cached.iter().any(|prior| {
            prior.auto_acceptable
                && prior.record.provider == candidate.record.provider
                && prior.record.id == candidate.record.id
                && prior.record == candidate.record
        });
    }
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
        let request = DiscoveryRequest {
            track: self.query.clone(),
            providers,
            offline,
            force,
        };
        self.run_lookup(engine, cache, request, true, &|_| {}).await
    }

    pub async fn search(
        self,
        engine: &LyricsEngine,
        cache: &Path,
        title: String,
        artist: String,
    ) -> Result<LyricsMatches, String> {
        self.find(engine, cache, Some((title, artist)), &|_| {})
            .await
    }

    pub async fn find(
        self,
        engine: &LyricsEngine,
        cache: &Path,
        edited: Option<(String, String)>,
        progress: &(dyn Fn(String) + Sync),
    ) -> Result<LyricsMatches, String> {
        let automatic = edited.is_none();
        let mut track = self.query.clone();
        if let Some((title, artist)) = edited {
            track.title = title;
            track.artist = artist;
        }
        let providers = lyrics::providers::PROVIDERS
            .iter()
            .map(|p| p.to_string())
            .collect();
        let request = DiscoveryRequest {
            track,
            providers,
            offline: false,
            force: !automatic,
        };
        self.run_lookup(engine, cache, request, automatic, progress)
            .await
    }

    async fn run_lookup(
        self,
        engine: &LyricsEngine,
        cache: &Path,
        mut request: DiscoveryRequest,
        automatic: bool,
        progress: &(dyn Fn(String) + Sync),
    ) -> Result<LyricsMatches, String> {
        let mut query = request.track.clone();
        // An edited forced query must not evict the verified automatic match for this ID.
        let bucket = if request.track == self.query {
            "lyrics"
        } else {
            "lyrics-search"
        };
        let mut result = engine
            .discover_with_progress(cache.join(bucket), request.clone(), progress)
            .await?;
        // A duration and title agreement in a reversed query is useful to the
        // picker. The filename alone cannot confirm which field names the artist.
        let reversed = automatic
            && result.candidates.is_empty()
            && result.errors.is_empty()
            && !query.artist.trim().is_empty()
            && !query.title.eq_ignore_ascii_case(&query.artist);
        if reversed {
            std::mem::swap(&mut query.title, &mut query.artist);
            request.track = query.clone();
            let alternate = engine
                .discover_with_progress(cache.join("lyrics-reversed"), request, progress)
                .await?;
            if !alternate.candidates.is_empty()
                || !alternate.errors.is_empty()
                || !result.from_cache
            {
                result = alternate;
            }
        }
        if result.from_cache {
            // A provider cache can outlive the ranking policy. Preserve earlier
            // ambiguity decisions even when a fresh ranking is more permissive.
            revalidate_candidates(&query, &mut result);
        }
        let version = tempo_version(&query.title);
        result.candidates.retain(|candidate| {
            version == tempo_version(candidate.record.track_name.as_deref().unwrap_or_default())
        });
        for candidate in &mut result.candidates {
            if reversed || query.artist.is_empty() || candidate.capability == "instrumental" {
                candidate.auto_acceptable = false;
            }
        }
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

    pub fn previews(&self) -> Vec<String> {
        self.result
            .candidates
            .iter()
            .map(|candidate| {
                candidate
                    .record
                    .lines
                    .iter()
                    .map(|line| line.text.trim())
                    .filter(|s| !s.is_empty())
                    .take(3)
                    .map(|s| s.chars().take(96).collect::<String>())
                    .collect::<Vec<_>>()
                    .join("\n")
            })
            .collect()
    }

    pub fn empty_status(&self) -> &'static str {
        if self
            .result
            .errors
            .iter()
            .any(|e| e.contains("rate-limited"))
        {
            "Lyrics provider rate limit reached. Retry later."
        } else if !self.result.errors.is_empty()
            && self
                .result
                .errors
                .iter()
                .all(|e| e.contains("network request failed"))
        {
            "Offline or unreachable. Check your connection and retry."
        } else if !self.result.errors.is_empty() {
            "Lyrics lookup unavailable. Retry with Search online."
        } else if self.result.offline && !self.result.from_cache {
            "No cached lyrics available offline."
        } else {
            "No matching lyrics found."
        }
    }

    /// Only the ranked, unambiguous first result may fill an empty slot.
    /// select rechecks the snapshot on the DB worker before writing.
    pub fn attach_missing(&self, conn: &mut Connection) -> Result<bool, String> {
        if self.lookup.previous.is_some()
            || !self
                .result
                .candidates
                .first()
                .is_some_and(|c| c.auto_acceptable)
        {
            return Ok(false);
        }
        self.select(conn, 0).map(|_| true)
    }

    /// Explicit picker selections may also replace existing lyrics.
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

// A damaged 500px thumbnail can hide a perfectly good original. Only trust
// an original with the expected content hash, including in the disposable store.
fn stored_original(art: &Path, hash: &str) -> Option<Vec<u8>> {
    use sha2::{Digest, Sha256};
    if hash.len() != 64 || !hash.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let durable = art.parent()?.join("persistent-artwork-v1");
    for dir in [durable.as_path(), art] {
        for ext in ["jpg", "png", "webp", "gif", "bmp"] {
            let file = dir.join("blobs").join(format!("{hash}_orig.{ext}"));
            if let Ok(bytes) = artwork::read_cached_blob_bytes_restricted(dir, &file)
                && format!("{:x}", Sha256::digest(&bytes)) == hash
                && artwork::process::validate_and_inspect_image(&bytes).is_ok()
            {
                return Some(bytes);
            }
        }
    }
    None
}

// The shared store deduplicates by filename. Repair a corrupt file at that
// exact hash before asking it to store the same content again.
fn repair_blob(art: &Path, hash: &str, bytes: &[u8]) -> Result<(), String> {
    use sha2::{Digest, Sha256};
    use std::io::Write;
    if format!("{:x}", Sha256::digest(bytes)) != hash {
        return Ok(());
    }
    let image = artwork::process::validate_and_inspect_image(bytes)?;
    let thumb = artwork::process::generate_thumbnail(&image, 500)?;
    let dir = art
        .parent()
        .ok_or("Missing artwork store.")?
        .join("persistent-artwork-v1/blobs");
    for (suffix, v) in [("orig", &image), ("500", &thumb)] {
        let ext = match v.mime_type.as_str() {
            "image/png" => "png",
            "image/webp" => "webp",
            "image/gif" => "gif",
            "image/bmp" => "bmp",
            _ => "jpg",
        };
        let target = dir.join(format!("{hash}_{suffix}.{ext}"));
        if target.is_file()
            && std::fs::read(&target).is_ok_and(|old| {
                old != v.bytes
                    && (suffix == "orig"
                        || artwork::process::validate_and_inspect_image(&old).is_err())
            })
        {
            let mut file = tempfile::NamedTempFile::new_in(&dir).map_err(|e| e.to_string())?;
            file.write_all(&v.bytes).map_err(|e| e.to_string())?;
            file.persist(target).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

/// Provider matching can discard a channel-like artist such as "River
/// Studio" and return a title-only candidate for another recording.
/// Compare to the original identity before promoting a disposable hit.
/// Keep inferred provider metadata separate from displayed tags and DB write guards.
pub fn discovery_identity(t: &TrackDto) -> Option<(String, String)> {
    use artwork::matching::{
        is_placeholder_artist, normalize_for_matching, normalize_metadata_query,
    };
    use unicode_normalization::UnicodeNormalization;
    let clean = |s: &str| {
        s.nfc()
            .collect::<String>()
            .replace('’', "'")
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
    };
    let title = clean(&t.title);
    let missing = is_placeholder_artist(&t.artist);
    let stem = clean(
        Path::new(&t.file_name)
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or(""),
    );
    for (source, filename) in [(&title, false), (&stem, true)] {
        let separators = [" - ", " – ", " — ", " | ", " ~ "]
            .iter()
            .map(|s| source.matches(*s).count())
            .sum::<usize>();
        if separators != 1 {
            continue;
        }
        let q = normalize_metadata_query(&ArtworkQuery {
            title: source.clone(),
            ..Default::default()
        });
        if q.artist.is_empty() || normalize_for_matching(&q.title).is_empty() {
            continue;
        }
        // A tagged title matching the left side of a filename is evidence of
        // Title - Artist order. A combined untagged name alone is ambiguous.
        if filename
            && missing
            && !title.is_empty()
            && normalize_for_matching(&title) == normalize_for_matching(&q.artist)
            && !is_placeholder_artist(&q.title)
        {
            return Some((title.clone(), q.title));
        }
        if filename
            && !title.is_empty()
            && normalize_for_matching(&title) != normalize_for_matching(&q.title)
        {
            continue;
        }
        if missing {
            return Some((q.title, q.artist));
        }
        if cover_identity_matches(&t.artist, Some(&q.artist)) {
            return Some((q.title, t.artist.clone()));
        }
    }
    (!missing).then(|| (title, t.artist.clone()))
}

fn cover_identity_matches(artist: &str, candidate: Option<&str>) -> bool {
    use artwork::matching::{
        extract_primary_artist, is_placeholder_artist, normalize_for_matching,
    };
    let Some(other) = candidate.filter(|s| !is_placeholder_artist(s)) else {
        return false;
    };
    let key = |s: &str| normalize_for_matching(&extract_primary_artist(s));
    let expected = key(artist);
    !is_placeholder_artist(artist) && !expected.is_empty() && expected == key(other)
}

fn cover_version(conn: &Connection, id: &str) -> Result<Option<String>, String> {
    use rusqlite::OptionalExtension;
    conn.query_row(
        "SELECT content_hash FROM artwork_refs WHERE track_id=?1",
        [id],
        |r| r.get(0),
    )
    .optional()
    .map_err(|e| e.to_string())
}

pub fn prepare_cover(conn: &Connection, _art: &Path, id: &str) -> Result<CoverLookup, String> {
    let current = track(conn, id)?;
    if current.custom_artwork == Some(true) {
        return Err("Custom artwork is protected.".into());
    }
    Ok(CoverLookup(ArtworkWriteCondition {
        only_if_missing: false,
        expected_track: Some(current),
        expected_version: cover_version(conn, id)?,
    }))
}

pub struct CoverUpdate {
    condition: ArtworkWriteCondition,
    bytes: Vec<u8>,
}
pub struct CoverMatches(CoverLookup, Vec<recording::Candidate>);
impl CoverMatches {
    pub fn labels(&self) -> Vec<String> {
        self.1.iter().map(|c| c.label.clone()).collect()
    }
    pub fn select(self, index: usize) -> Result<(CoverLookup, recording::Candidate), String> {
        let c = self
            .1
            .into_iter()
            .nth(index)
            .ok_or("Artwork match expired.")?;
        Ok((self.0, c))
    }
}
pub enum CoverResult {
    Update(CoverUpdate),
    Matches(CoverMatches),
}

impl CoverLookup {
    pub fn needed(&self, conn: &Connection, art: &Path) -> Result<bool, String> {
        let t = self
            .0
            .expected_track
            .as_ref()
            .ok_or("Missing artwork target.")?;
        let Some(hash) = &self.0.expected_version else {
            return Ok(true);
        };
        // The common case uses a direct path instead of enumerating every
        // file in the persistent store once per track during a full scan.
        if hash.len() == 64
            && hash.bytes().all(|b| b.is_ascii_hexdigit())
            && let Some(parent) = art.parent()
        {
            let durable = parent.join("persistent-artwork-v1");
            for ext in ["jpg", "png"] {
                let thumb = durable.join("blobs").join(format!("{hash}_500.{ext}"));
                if thumb.is_file() {
                    return Ok(artwork::read_cached_blob_bytes_restricted(&durable, &thumb)
                        .and_then(|v| artwork::process::validate_and_inspect_image(&v))
                        .is_err());
                }
            }
        }
        Ok(db::get_artwork(conn, art, &t.id)?
            .is_none_or(|a| artwork::process::validate_and_inspect_image(&a.bytes).is_err()))
    }
    pub async fn resolve(
        mut self,
        engine: &ArtworkEngine,
        cache: &Path,
        retry: bool,
        refresh: bool,
        chosen: Option<recording::Candidate>,
    ) -> Result<CoverResult, String> {
        let t = self
            .0
            .expected_track
            .as_ref()
            .ok_or("Missing artwork target.")?;
        self.0.only_if_missing = !refresh && self.0.expected_version.is_none();
        let prior = if !refresh
            && chosen.is_none()
            && let Some(hash) = self.0.expected_version.clone()
        {
            let art = cache.join("artwork-v1");
            tokio::task::spawn_blocking(move || stored_original(&art, &hash))
                .await
                .map_err(|e| e.to_string())?
        } else {
            None
        };
        let bytes = if let Some(data) = prior {
            data
        } else if let Some(c) = chosen {
            engine.chosen(&c).await?
        } else {
            match engine
                .recording(cache.join("artwork"), t, retry, refresh)
                .await?
            {
                recording::Match::Found(data) => data,
                recording::Match::Review(list) => {
                    return Ok(CoverResult::Matches(CoverMatches(self, list)));
                }
            }
        };
        Ok(CoverResult::Update(CoverUpdate {
            condition: self.0,
            bytes,
        }))
    }
}

impl CoverUpdate {
    // The selection may have been open while a tag edit or custom cover was saved.
    pub fn select(self, conn: &mut Connection, art: &Path) -> Result<(), String> {
        let t = self
            .condition
            .expected_track
            .ok_or("Missing artwork target.")?;
        let current = track(conn, &t.id)?;
        if current.custom_artwork == Some(true)
            || current.title != t.title
            || current.artist != t.artist
            || current.album != t.album
            || current.added_at != t.added_at
            || current.duration_ms != t.duration_ms
            || current.artwork_object_key != t.artwork_object_key
            || current.desktop_path != t.desktop_path
            || cover_version(conn, &t.id)? != self.condition.expected_version
        {
            return Err("Track or artwork changed. Search again.".into());
        }
        set_cover(conn, art, &t.id, self.bytes)
    }

    pub fn apply(mut self, conn: &mut Connection, art: &Path) -> Result<(), String> {
        // Starting playback updates the history timestamp during a download.
        // Refresh just that revision for a missing cover. The transaction still
        // compares identity, tags, source key, version and custom-art status.
        if self.condition.only_if_missing
            && let Some(expected) = self.condition.expected_track.as_mut()
        {
            let current = track(conn, &expected.id)?;
            if current.play_count > expected.play_count
                && current.last_played_at != expected.last_played_at
                && current.metadata_edited == expected.metadata_edited
            {
                expected.updated_at = current.updated_at;
            }
        }
        let t = self
            .condition
            .expected_track
            .as_ref()
            .ok_or("Missing artwork target.")?;
        if let Some(hash) = self.condition.expected_version.as_deref() {
            repair_blob(art, hash, &self.bytes)?;
        }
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

    #[test]
    fn inferred_lyrics_require_artist_and_duration_agreement() {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = library(dir.path());
        let mut t = track(&conn, "a").unwrap();
        t.title = "ADÉLA - Ain't In LA".into();
        t.artist = "Unknown Artist".into();
        t.album.clear();
        db::put_tracks(&mut conn, &[t]).unwrap();
        let q = prepare_lyrics(&conn, "a").unwrap().query;
        let mut record = lyrics::Record {
            track_name: Some("Ain't In LA".into()),
            artist_name: Some("ADÉLA".into()),
            duration: Some(180.),
            ..Default::default()
        };
        assert!(lyrics::matching::is_safe_match(&q, &record));
        record.duration = Some(209.);
        assert!(!lyrics::matching::is_safe_match(&q, &record));
        record.duration = Some(180.);
        record.artist_name = Some("Another singer".into());
        assert!(!lyrics::matching::is_safe_match(&q, &record));
    }

    #[test]
    fn alternate_recordings_are_not_interchangeable() {
        let regular = tempo_version("After Rain");
        assert_ne!(regular, tempo_version("After Rain (SLOWED + Reverb)"));
        assert_ne!(regular, tempo_version("After Rain [Sped-Up]"));
        let query = TrackQuery {
            id: "a".into(),
            title: "After Rain".into(),
            artist: "".into(),
            album: "".into(),
            duration_ms: Some(65000),
        };
        let mut record = lyrics::Record {
            track_name: Some(query.title.clone()),
            artist_name: Some("Pacific Ensemble".into()),
            duration: Some(65.),
            ..Default::default()
        };
        assert!(!lyrics::matching::is_safe_match(&query, &record));
        let query = TrackQuery {
            artist: "Pacific Ensemble".into(),
            ..query
        };
        for title in ["After Rain (Remix)", "After Rain (Live)"] {
            record.track_name = Some(title.into());
            assert!(!lyrics::matching::is_safe_match(&query, &record));
        }
    }

    #[test]
    fn embedded_text_never_replaces_a_manual_override() {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = library(dir.path());
        import_embedded(&mut conn, "a", "[00:02]from file").unwrap();
        assert_eq!(
            db::get_lyrics(&conn, "a").unwrap().unwrap().lines[0].time_ms,
            Some(2000)
        );
        let saved = edit_lyrics(&mut conn, "a", "editor", "mine").unwrap();
        import_embedded(&mut conn, "a", "second import").unwrap();
        assert_eq!(db::get_lyrics(&conn, "a").unwrap(), Some(saved));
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
        let matches = lyrics::matching::rank(&lookup.query, vec![record.clone(), record]);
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
        assert_eq!(found.previews(), ["one\ntwo"]);
        assert!(db::get_lyrics(&conn, "a").unwrap().is_none());
        assert!(found.select(&mut conn, 1).is_err());
        let mut stale = found.result.clone();
        stale.candidates[0].record.artist_name = Some("Unrelated performer".into());
        revalidate_candidates(&found.lookup.query, &mut stale);
        assert!(stale.candidates.iter().all(|c| !c.auto_acceptable));
        let mut found = found;
        assert!(found.result.candidates[0].auto_acceptable);
        found.result.candidates[0].auto_acceptable = false;
        revalidate_candidates(&found.lookup.query, &mut found.result);
        assert!(!found.attach_missing(&mut conn).unwrap());
        found.result.candidates[0].auto_acceptable = true;
        assert!(found.attach_missing(&mut conn).unwrap());
        let song = db::get_lyrics(&conn, "a").unwrap().unwrap();
        assert!(found.attach_missing(&mut conn).is_err());
        assert!(song.lines[0].words.is_empty());
        set_offset(&mut conn, "a", 123).unwrap();
        let late = prepare_lyrics(&conn, "a")
            .unwrap()
            .discover(&engine, dir.path(), providers, true, false)
            .await
            .unwrap();
        let manual = edit_lyrics(&mut conn, "a", "edit", "mine").unwrap();
        assert!(!late.attach_missing(&mut conn).unwrap());
        assert!(late.select(&mut conn, 0).is_err());
        assert_eq!(manual.offset_ms, 123);
        assert_eq!(db::get_lyrics(&conn, "a").unwrap(), Some(manual));
    }

    #[tokio::test]
    async fn cached_reverse_order_match_requires_selection() {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = library(dir.path());
        let lookup = prepare_lyrics(&conn, "a").unwrap();
        let providers = vec!["lrclib".to_string()];
        let mut alternate = lookup.query.clone();
        std::mem::swap(&mut alternate.title, &mut alternate.artist);
        let record = lyrics::Record {
            provider: "lrclib".into(),
            id: 42.into(),
            track_name: Some(alternate.title.clone()),
            artist_name: Some(alternate.artist.clone()),
            album_name: Some(alternate.album.clone()),
            duration: Some(180.0),
            synced_lyrics: Some("[00:01]one\n[00:02]two".into()),
            ..Default::default()
        };
        let candidates = lyrics::matching::rank(&alternate, vec![record]);
        assert!(candidates[0].auto_acceptable);
        cache::write(
            &dir.path().join("lyrics-reversed"),
            &cache::identity(&alternate, &providers),
            &cache::fingerprint(&alternate, &providers),
            DiscoveryResult {
                candidates,
                ..Default::default()
            },
        )
        .unwrap();
        let engine = LyricsEngine::new().unwrap();
        let found = lookup
            .discover(&engine, dir.path(), providers, true, false)
            .await
            .unwrap();
        assert!(found.result().from_cache);
        assert!(!found.attach_missing(&mut conn).unwrap());
        assert!(found.select(&mut conn, 0).is_ok());
    }

    #[test]
    fn empty_provider_results_preserve_failure_and_retry_information() {
        let dir = tempfile::tempdir().unwrap();
        let conn = library(dir.path());
        let mut found = LyricsMatches {
            lookup: prepare_lyrics(&conn, "a").unwrap(),
            result: DiscoveryResult::default(),
        };
        assert_eq!(found.empty_status(), "No matching lyrics found.");
        found.result.offline = true;
        assert!(found.empty_status().contains("offline"));
        found
            .result
            .errors
            .push("lrclib: network request failed".into());
        assert_eq!(
            found.empty_status(),
            "Offline or unreachable. Check your connection and retry."
        );
        found
            .result
            .errors
            .push("lyricsdb: invalid response".into());
        assert_eq!(
            found.empty_status(),
            "Lyrics lookup unavailable. Retry with Search online."
        );
        found
            .result
            .errors
            .push("lyricsdb: rate-limited; Retry-After cooldown is active".into());
        assert!(found.empty_status().contains("rate limit"));
    }

    #[test]
    fn lookup_separates_display_tags_from_verified_artist() {
        let mut t = TrackDto {
            title: "ADÉLA  –  Ain’t In LA".into(),
            artist: "Unknown Artist".into(),
            ..Default::default()
        };
        let expected = Some(("Ain't In LA".into(), "ADÉLA".into()));
        assert_eq!(discovery_identity(&t), expected);
        t.file_name = "ADÉLA - Ain't In LA.mp3".into();
        t.title = "Ain't In LA".into();
        assert_eq!(discovery_identity(&t), expected);
        t.title = "Different song".into();
        assert_eq!(discovery_identity(&t), None);
        t.title = "A - B - C".into();
        assert_eq!(discovery_identity(&t), None);
        t.artist = "Tagged Artist".into();
        assert_eq!(discovery_identity(&t).unwrap().1, "Tagged Artist");
    }

    #[test]
    fn reverse_filename_order_uses_tagged_title_without_editing_display_metadata() {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = library(dir.path());
        let mut song = track(&conn, "a").unwrap();
        song.title = "TRIGGER (Slowed)".into();
        song.file_name = "TRIGGER (Slowed) - dvspair.mp3".into();
        song.artist = "Unknown Artist".into();
        song.duration_ms = Some(115000);
        db::put_tracks(&mut conn, &[song]).unwrap();
        let query = prepare_lyrics(&conn, "a").unwrap().query;
        assert_eq!(
            (
                query.title.as_str(),
                query.artist.as_str(),
                query.duration_ms
            ),
            ("TRIGGER (Slowed)", "dvspair", Some(115000))
        );
        assert_eq!(track(&conn, "a").unwrap().artist, "Unknown Artist");
    }

    #[tokio::test]
    async fn untagged_cover_download_then_warm_cache() {
        use tokio::{
            io::{AsyncReadExt, AsyncWriteExt},
            net::TcpListener,
        };
        let dir = tempfile::tempdir().unwrap();
        let mut conn = library(dir.path());
        let mut t = track(&conn, "a").unwrap();
        t.artist = "Unknown Artist".into();
        t.title = "ADÉLA - Ain't In LA".into();
        t.album.clear();
        db::put_tracks(&mut conn, &[t.clone()]).unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let engine = ArtworkEngine::with_test_endpoints(base.clone(), base.clone(), base.clone());
        let server = tokio::spawn(async move {
            let mut png = std::io::Cursor::new(Vec::new());
            image::RgbImage::new(600, 600)
                .write_to(&mut png, image::ImageFormat::Png)
                .unwrap();
            let record=serde_json::json!({"resultCount":1,"results":[{"trackName":"Ain't In LA","artistName":"ADÉLA","collectionName":"Synthetic","artworkUrl100":format!("{base}/cover.png"),"trackTimeMillis":180000}]}).to_string();
            loop {
                let (mut socket, _) = listener.accept().await.unwrap();
                let mut buf = [0; 4096];
                let n = socket.read(&mut buf).await.unwrap();
                let (mime, body) = if buf[..n].starts_with(b"GET /cover.png") {
                    ("image/png", png.get_ref().as_slice())
                } else if buf[..n].starts_with(b"GET /search?") {
                    ("application/json", record.as_bytes())
                } else {
                    ("application/json", b"{}".as_slice())
                };
                let header = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: {mime}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                socket.write_all(header.as_bytes()).await.unwrap();
                socket.write_all(body).await.unwrap();
            }
        });
        let lookup = || prepare_cover(&conn, dir.path(), "a").unwrap();
        let CoverResult::Update(fresh) = lookup()
            .resolve(&engine, dir.path(), false, false, None)
            .await
            .unwrap()
        else {
            panic!()
        };
        server.abort();
        let _ = server.await;
        let CoverResult::Update(warm) = lookup()
            .resolve(&engine, dir.path(), false, false, None)
            .await
            .unwrap()
        else {
            panic!()
        };
        assert!(!fresh.bytes.is_empty());
        assert_eq!(fresh.bytes, warm.bytes);
        assert_eq!(track(&conn, "a").unwrap().artist, "Unknown Artist");
    }

    #[test]
    fn title_only_result_for_another_artist_stays_out_of_the_library() {
        assert!(!cover_identity_matches("River Studio", Some("MIKA STUDIO")));
        assert!(!cover_identity_matches("Unknown Artist", Some("Blue")));
        assert!(!cover_identity_matches("Blue", None));
        assert!(cover_identity_matches("Muse", Some("MUSE")));
    }

    #[test]
    fn cover_can_follow_play_history_but_not_a_metadata_edit() {
        let dir = tempfile::tempdir().unwrap();
        let art = &dir.path().join("art");
        let mut png = std::io::Cursor::new(Vec::new());
        image::DynamicImage::new_rgb8(64, 64)
            .write_to(&mut png, image::ImageFormat::Png)
            .unwrap();
        for edited in [true, false] {
            let mut conn = library(dir.path());
            let mut condition = prepare_cover(&conn, art, "a").unwrap().0;
            condition.only_if_missing = true;
            let mut song = track(&conn, "a").unwrap();
            song.play_count += 1;
            song.last_played_at = Some(321);
            song.updated_at = Some(322);
            if edited {
                song.title = "Different song".into();
            }
            db::put_tracks(&mut conn, &[song]).unwrap();
            let update = CoverUpdate {
                condition,
                bytes: png.get_ref().clone(),
            };
            assert_eq!(update.apply(&mut conn, art).is_ok(), !edited);
            assert_eq!(db::get_artwork(&conn, art, "a").unwrap().is_some(), !edited);
        }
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
