//! Recording identity is a search hint only. Never write inferred tags.
pub mod metadata;
use super::{
    matching::{
        ArtworkQuery, compute_string_similarity, has_meaningful_album, is_placeholder_artist,
        normalize_for_matching,
    },
    providers::sanitize_artwork_url,
};
use crate::persistence::models::TrackDto;
use regex::Regex;
use serde_json::Value;
use std::{path::Path, sync::LazyLock};

static NOISE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\s*[\[(](?:official\s+)?(?:audio|music video|video|lyrics?(?: video)?|visualizer|hd|hq|4k)[\])]").unwrap()
});
static VERSION: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\b(?:remix(?:es)?|mix|live|acoustic|slowed|sped[ -]?up|instrumental|karaoke|cover|reverb|nightcore|edit|version|remaster(?:ed)?|demo|unplugged)\b").unwrap()
});
static FEATURE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\s+(?:[\[(]?(?:feat(?:uring)?|ft)\.?|[\[(]with)\s+([^\])]+)[\])]?").unwrap()
});
static JOINT: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\s*[,;&]\s*|\s+(?:x|feat(?:uring)?\.?|ft\.?|with|and)\s+").unwrap()
});
static FROM: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)\s*[\[(]from\s+([^\])]+)[\])]").unwrap());
static SIZE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"/\d+x\d+bb\.").unwrap());

fn key(s: &str) -> String {
    normalize_for_matching(&s.replace('$', "s"))
}
fn missing(s: &str) -> bool {
    is_placeholder_artist(s)
        || matches!(
            key(s).as_str(),
            "n a"
                | "no artist"
                | "artist unknown"
                | "unknown author"
                | "unknown performers"
                | "not available"
        )
}
pub(crate) fn clean(s: &str) -> String {
    static TRAILING: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
            r"(?i)\s+(?:[-|–—]\s*)?(?:official (?:music )?(?:audio|video)|lyrics?(?: video)?)$",
        )
        .unwrap()
    });
    let stripped = TRAILING.replace(s.trim(), "");
    NOISE
        .replace_all(&stripped, " ")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}
fn split(s: &str) -> Option<(&str, &str)> {
    for sep in [" - ", " – ", " — ", " | ", " ~ "] {
        if let Some((l, r)) = s.split_once(sep) {
            return Some((l.trim(), r.trim()));
        }
    }
    None
}
pub fn queries(t: &TrackDto) -> Vec<ArtworkQuery> {
    let stem = clean(
        Path::new(&t.file_name)
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or_default(),
    );
    let tagged = clean(&t.title);
    let title = if tagged.is_empty() || key(&tagged) == "unknown title" {
        &stem
    } else {
        &tagged
    };
    let mut result = Vec::new();
    let mut add = |title: &str, artist: &str| {
        if key(title).is_empty() || missing(artist) {
            return;
        }
        let q = ArtworkQuery {
            id: t.id.clone(),
            title: title.into(),
            artist: artist.into(),
            album: t.album.clone(),
            duration_ms: t.duration_ms,
        };
        if !result.contains(&q) {
            result.push(q)
        }
    };
    if !missing(&t.artist) {
        let artist = clean(&t.artist);
        let mut name = title.as_str();
        if let Some((l, r)) = split(name) {
            if key(l) == key(&artist) {
                name = r
            } else if key(r) == key(&artist) {
                name = l
            }
        }
        add(name, &artist);
    } else {
        for text in [title, &stem] {
            let accept = |part: &str| text == title || key(part) == key(title);
            if let Some((l, r)) = split(text) {
                if accept(r) {
                    add(r, l)
                }
                if accept(l) {
                    add(l, r)
                }
            } else if let Some((name, artist)) =
                text.strip_suffix(')').and_then(|s| s.rsplit_once(" ("))
                && !VERSION.is_match(artist)
                && !FROM.is_match(text)
                && !FEATURE.is_match(text)
                && accept(name)
            {
                add(name, artist)
            }
        }
    }
    // With no credit, a title plus duration can populate the manual picker
    // but cannot establish a recording identity automatically.
    if result.is_empty() && !key(title).is_empty() && t.duration_ms.is_some_and(|ms| ms > 0) {
        result.push(ArtworkQuery {
            id: t.id.clone(),
            title: title.clone(),
            artist: String::new(),
            album: t.album.clone(),
            duration_ms: t.duration_ms,
        });
    }
    result
}

fn identity(title: &str, artist: &str) -> (String, Vec<String>) {
    let mut artists = JOINT.split(artist).map(key).collect::<Vec<_>>();
    for feature in FEATURE.captures_iter(title) {
        artists.extend(JOINT.split(&feature[1]).map(key))
    }
    artists.retain(|a| !a.is_empty());
    artists.sort();
    artists.dedup();
    (
        key(&FEATURE.replace_all(&FROM.replace_all(title, ""), "")),
        artists,
    )
}

#[derive(Clone, Debug)]
pub struct Candidate {
    pub label: String,
    item: Value,
    pub url: String,
    pub(super) query: ArtworkQuery,
    score: i32,
    recording: (String, Vec<String>),
    pub(super) confident: bool,
}

pub(super) fn rank(queries: &[ArtworkQuery], items: &[Value]) -> Vec<Candidate> {
    let mut results = Vec::new();
    for q in queries {
        let (title, artists) = identity(&q.title, &q.artist);
        let hint = FROM.captures(&q.title).map(|m| key(&m[1]));
        let album = has_meaningful_album(&q.album).then(|| key(&q.album));
        for item in items.iter().take(10) {
            let (Some(name), Some(artist), Some(raw)) = (
                item["trackName"].as_str(),
                item["artistName"].as_str(),
                item["artworkUrl100"].as_str(),
            ) else {
                continue;
            };
            let Some(url) = sanitize_artwork_url(&SIZE.replace(raw, "/600x600bb.")) else {
                continue;
            };
            let record = identity(name, artist);
            let exact = record.0 == title;
            if title.is_empty()
                || record.1.is_empty()
                || (artists.is_empty() && !exact)
                || !artists.iter().all(|a| record.1.contains(a))
                || (!exact
                    && (VERSION.is_match(&title)
                        || VERSION.is_match(&record.0)
                        || compute_string_similarity(&title, &record.0) < 0.80))
            {
                continue;
            }
            let collection = item["collectionName"].as_str().unwrap_or_default();
            let release = key(collection);
            if VERSION.is_match(&release)
                && !VERSION.is_match(&title)
                && album.as_ref() != Some(&release)
            {
                continue;
            }
            let duration = item["trackTimeMillis"].as_i64().filter(|v| *v > 0);
            let delta = q
                .duration_ms
                .filter(|v| *v > 0)
                .zip(duration)
                .map(|(a, b)| a.abs_diff(b));
            if delta.is_some_and(|v| v > 15000) {
                continue;
            }
            let same_album = album.as_ref() == Some(&release);
            let same_artist = artists == record.1;
            let hint_match = hint.as_ref().is_some_and(|h| h == &release);
            let close = delta.is_some_and(|v| v <= 5000);
            let confident = !artists.is_empty()
                && exact
                && (album.is_none() || same_album)
                && (same_artist
                    && (close
                        || same_album
                        || delta.is_none() && q.duration_ms.is_none() && queries.len() == 1)
                    || close && (hint_match || same_album || delta.is_some_and(|v| v <= 1000)));
            let mut score = if exact { 60 } else { 40 };
            if same_artist {
                score += 12
            }
            if same_album || hint_match {
                score += 25
            }
            if let Some(ms) = delta {
                score += 15 - (ms / 1000) as i32
            }
            if item["isCompilation"] == true
                || release.contains("soundtrack")
                || release.contains("anniversary")
                || release.ends_with(" ep")
            {
                score -= 8
            }
            if release.contains("deluxe") || release.contains("expanded") {
                score -= 2
            }
            let time = duration
                .map(|ms| format!(" {}:{:02}", ms / 60000, ms / 1000 % 60))
                .unwrap_or_default();
            results.push(Candidate {
                item: item.clone(),
                label: format!("{name} — {artist} · {collection}{time}"),
                url,
                query: q.clone(),
                score,
                recording: record,
                confident,
            });
        }
    }
    results.sort_by_key(|c| std::cmp::Reverse((c.confident, c.score)));
    // Different releases of the same recording may share a cover. A second
    // plausible recording (including the reverse parse) needs a human choice.
    let ambiguous = results.first().is_some_and(|top| {
        results.iter().skip(1).any(|other| {
            other.recording != top.recording && (other.confident || other.score + 5 >= top.score)
        })
    });
    if ambiguous {
        for c in &mut results {
            c.confident = false
        }
    }
    let mut urls = std::collections::HashSet::new();
    results.retain(|c| urls.insert(c.url.clone()));
    results
}

use super::{
    ArtworkEngine,
    cache::{self, CachedArtworkRecord},
    process, read_cached_blob_bytes_restricted,
};
use std::path::PathBuf;

pub(crate) enum Match {
    Found(Vec<u8>),
    Review(Vec<Candidate>),
}

// Scope hits and misses to all credits, versions and the actual duration.
// In particular a legacy artist-first miss is not a miss for the reverse parse.
fn fingerprint(q: &ArtworkQuery) -> String {
    format!(
        "recording-v2::{}::{}::{}::{:?}",
        key(&q.artist),
        key(&q.title),
        key(&q.album),
        q.duration_ms
    )
}

fn cached(dir: &Path, queries: &[ArtworkQuery]) -> Option<Vec<u8>> {
    for q in queries {
        for k in [fingerprint(q), format!("track::{}", q.id)] {
            let Ok(Some(rec)) = cache::read_cached_artwork(dir, &k, true) else {
                continue;
            };
            let verified =
                !q.artist.is_empty() && rec.query_fingerprint.as_deref() == Some(&fingerprint(q));
            let legacy = !q.artist.is_empty()
                && rec.confidence >= 85
                && rec
                    .artist
                    .as_deref()
                    .is_some_and(|a| key(a) == key(&q.artist))
                && rec.query_fingerprint.as_deref() == Some(&super::compute_query_fingerprint(q));
            if (verified || legacy)
                && let Some(path) = rec.original_path
                && let Ok(bytes) = read_cached_blob_bytes_restricted(dir, Path::new(&path))
                && process::validate_and_inspect_image(&bytes).is_ok()
            {
                return Some(bytes);
            }
        }
    }
    None
}

// The cover and metadata passes run on the same worker. Retain only recent
// song searches, never failures, and bypass the memo on explicit retries.
pub(super) type Searches = std::collections::VecDeque<(String, std::time::Instant, Vec<Value>)>;
impl ArtworkEngine {
    async fn songs(&self, q: &ArtworkQuery, force: bool) -> Result<Vec<Value>, String> {
        let term = format!("{} {}", q.artist, q.title).trim().to_owned();
        let mut recent = self.searches.lock().await;
        recent.retain(|(_, at, _)| at.elapsed().as_secs() < 120);
        if !force && let Some((_, _, v)) = recent.iter().find(|(k, _, _)| k == &term) {
            return Ok(v.clone());
        }
        let items = self.providers.recordings(&term).await?;
        recent.retain(|(k, _, _)| k != &term);
        if recent.len() >= 24 {
            recent.pop_front();
        }
        if serde_json::to_vec(&items).is_ok_and(|b| b.len() <= 65536) {
            recent.push_back((term, std::time::Instant::now(), items.clone()));
        }
        Ok(items)
    }

    pub(crate) async fn chosen(&self, c: &Candidate) -> Result<Vec<u8>, String> {
        let data = self
            .providers
            .download_image(&c.url)
            .await
            .map_err(|_| "Artwork download failed.")?;
        tokio::task::spawn_blocking(move || {
            process::validate_and_inspect_image(&data).map(|v| v.bytes)
        })
        .await
        .map_err(|e| e.to_string())?
    }

    async fn store_recording(
        &self,
        dir: PathBuf,
        q: &ArtworkQuery,
        url: String,
        source: &'static str,
    ) -> Result<Match, String> {
        let data = self
            .providers
            .download_image(&url)
            .await
            .map_err(|_| "Artwork download failed.")?;
        let q = q.clone();
        tokio::task::spawn_blocking(move || {
            let image = process::validate_and_inspect_image(&data)?;
            let fp = fingerprint(&q);
            let keys = [format!("track::{}", q.id), fp.clone()];
            // A disposable cache write failure must not prevent a durable save.
            let _ = cache::store_artwork_blob(
                &dir,
                &keys,
                Some(&q.id),
                &image,
                source,
                CachedArtworkRecord {
                    confidence: 95,
                    url: Some(url),
                    artist: Some(q.artist),
                    album: Some(q.album),
                    query_fingerprint: Some(fp),
                    ..Default::default()
                },
            );
            Ok(Match::Found(image.bytes))
        })
        .await
        .map_err(|e| e.to_string())?
    }

    pub(crate) async fn recording(
        &self,
        dir: PathBuf,
        t: &TrackDto,
        retry: bool,
        refresh: bool,
    ) -> Result<Match, String> {
        let queries = queries(t);
        let lock = self.acquire_flight(&format!("track::{}", t.id)).await;
        let _guard = lock.lock().await;
        if !refresh {
            let path = t.desktop_path.clone();
            let folder = dir.clone();
            let hints = queries.clone();
            let hit = tokio::task::spawn_blocking(move || {
                if let Some(path) =
                    path.and_then(|p| super::validate_safe_audio_path(Path::new(&p)).ok())
                    && let Ok(Some(embedded)) = super::extract::extract_embedded_artwork(&path)
                    && let Ok(image) = process::validate_and_inspect_image(&embedded.bytes)
                {
                    return Some(image.bytes);
                }
                cached(&folder, &hints)
            })
            .await
            .map_err(|e| e.to_string())?;
            if let Some(data) = hit {
                return Ok(Match::Found(data));
            }
        }
        let q = queries
            .first()
            .ok_or("No usable title and artist. Choose a cover or edit the tags.")?;
        for query in &queries {
            query.validate()?
        }
        let miss = format!(
            "miss::{}",
            queries
                .iter()
                .map(fingerprint)
                .collect::<Vec<_>>()
                .join("|")
        );
        if !retry
            && !refresh
            && cache::read_index_record(&dir, &miss)
                .is_some_and(|v| v.negative && v.is_fresh(cache::now_ms()))
        {
            return Err("No verified recording. Find missing artwork to retry.".into());
        }
        // Both filename orders have the same search tokens. Rank the response
        // against both interpretations instead of doubling provider requests.
        let response = self.songs(q, retry || refresh).await;
        let choices = rank(&queries, response.as_deref().unwrap_or_default());
        let mut failed = None;
        for c in choices.iter().take_while(|c| c.confident).take(2) {
            match self
                .store_recording(dir.clone(), &c.query, c.url.clone(), "itunes")
                .await
            {
                Ok(hit) => {
                    cache::remove_index_record(&dir, &miss);
                    return Ok(hit);
                }
                Err(e) => failed = Some(e),
            }
        }
        if !choices.is_empty() && failed.is_none() {
            return Ok(Match::Review(choices));
        }
        if queries.len() == 1
            && let Some(url) = self.providers.album_cover(q).await?
        {
            return self.store_recording(dir, q, url, "musicbrainz-caa").await;
        }
        response?;
        if let Some(e) = failed {
            return Err(e);
        }
        let _ = cache::store_negative_record(&dir, &[miss], CachedArtworkRecord::default());
        Err("No matching title, artist, version and duration.".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    fn song(title: &str) -> TrackDto {
        TrackDto {
            title: title.into(),
            artist: "Unknown Artist".into(),
            file_name: format!("{title}.mp3"),
            duration_ms: Some(180000),
            ..Default::default()
        }
    }
    fn record(name: &str, artist: &str, ms: i64) -> Value {
        json!({"trackName":name,"artistName":artist,"trackTimeMillis":ms,"collectionName":"Album","artworkUrl100":format!("https://is1.mzstatic.com/{ms}/100x100bb.jpg")})
    }
    #[test]
    fn both_orders_noise_and_parentheses() {
        for s in [
            "Band - Tune [Official Audio]",
            "Tune - Band (Lyrics)",
            "Tune (Band)",
        ] {
            let ranked = rank(&queries(&song(s)), &[record("Tune", "Band", 180021)]);
            assert!(ranked[0].confident);
        }
        let title = queries(&song("Tune [Official Audio]"));
        assert!(!rank(&title, &[record("Tune", "Band", 180000)])[0].confident);
        let mut t = song("Tune - Band");
        t.title = "Tune".into();
        t.artist = "N/A".into();
        assert_eq!(queries(&t)[0].artist, "Band");
        t.artist = "Someone Else".into();
        assert!(rank(&queries(&t), &[record("Tune", "Band", 180021)]).is_empty());
    }
    #[test]
    fn collaborations_versions_and_ambiguity() {
        let q = queries(&song("Band - Tune (feat. Guest)"));
        assert!(rank(&q, &[record("Tune", "Guest, Band", 180000)])[0].confident);
        assert!(rank(&q, &[record("Tune", "Band", 180000)]).is_empty());
        let q = queries(&song("Tune (From Album) - Band"));
        assert!(rank(&q, &[record("Tune", "Band & Guest", 183400)])[0].confident);
        let q = queries(&song("Tune - Band"));
        for label in ["Live", "Remix", "Acoustic", "Slowed", "Sped-up"] {
            assert!(rank(&q, &[record(&format!("Tune ({label})"), "Band", 180000)]).is_empty());
            let only = queries(&song(&format!("Tune ({label})")));
            assert!(only[0].artist.is_empty());
            assert!(only[0].title.contains(label));
        }
        assert!(rank(&q, &[record("Tune", "Band", 240000)]).is_empty());
        assert!(
            !rank(
                &q,
                &[
                    record("Tune", "Band", 180001),
                    record("Band", "Tune", 180003)
                ]
            )[0]
            .confident
        );
    }
}
