//! Native-only metadata history. Audio and artwork remain owned by their
//! existing stores. No connection or mutable catalog crosses the network await.
use super::*;
use crate::{import, persistence::repository as db};
use rusqlite::{Connection, params};
use serde_json::json;

pub fn initialize(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS native_metadata(
        track_id TEXT PRIMARY KEY REFERENCES tracks(id) ON DELETE CASCADE,
        original_json TEXT, evidence_json TEXT, album_artist TEXT, release_year INTEGER,
        retry_at INTEGER DEFAULT 0);
        CREATE INDEX IF NOT EXISTS native_metadata_pending ON native_metadata(retry_at);
        CREATE TRIGGER IF NOT EXISTS native_metadata_new AFTER INSERT ON tracks BEGIN
          INSERT OR IGNORE INTO native_metadata(track_id) VALUES(new.id);
        END;",
    )
    .map_err(|e| e.to_string())?;
    if db::get_pref_json(conn, "nativeMetadataSeeded")?.is_none() {
        conn.execute_batch("INSERT OR IGNORE INTO native_metadata(track_id) SELECT id FROM tracks;
            INSERT OR IGNORE INTO prefs(name,payload_json,updated_at) VALUES('nativeMetadataSeeded','true',0);")
            .map_err(|e|e.to_string())?;
    }
    Ok(())
}

pub fn pending(conn: &Connection) -> Result<Vec<TrackDto>, String> {
    let mut stmt=conn.prepare("SELECT m.track_id FROM native_metadata m JOIN tracks t ON t.id=m.track_id
        WHERE m.retry_at<=?1 AND (t.metadata_edited=0 OR (t.metadata_edited IS NULL AND t.metadata_from_filename=1))
        ORDER BY m.retry_at LIMIT 4").map_err(|e|e.to_string())?;
    let ids = stmt
        .query_map([db::now_ms()], |r| r.get::<_, String>(0))
        .map_err(|e| e.to_string())?;
    let mut tracks = Vec::new();
    for id in ids {
        if let Some(t) = db::get_track(conn, &id.map_err(|e| e.to_string())?)? {
            tracks.push(t)
        }
    }
    Ok(tracks)
}

pub fn resume(conn: &Connection) -> Result<(), String> {
    conn.execute(
        "UPDATE native_metadata SET retry_at=0 WHERE retry_at=?1",
        [i64::MAX],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

fn eligible(t: &TrackDto) -> bool {
    t.metadata_edited == Some(false) || (t.metadata_edited.is_none() && t.metadata_from_filename)
}

pub struct Change {
    before: TrackDto,
    after: TrackDto,
    album_artist: Option<String>,
    year: Option<i64>,
    evidence: Value,
    retry: Option<i64>,
}

fn field<'a>(item: &'a Value, name: &str) -> Option<&'a str> {
    item[name]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.len() <= 512 && !s.chars().any(char::is_control))
}

// Artwork confidence alone is insufficient. Require an exact version, all
// supplied credits and a measured duration. A matching cover may distinguish
// releases only after establishing recording identity.
fn verified(c: &Candidate) -> bool {
    let q = &c.query;
    let (title, artists) = identity(&q.title, &q.artist);
    let Some(ms) = q.duration_ms.filter(|ms| *ms > 0) else {
        return false;
    };
    let Some(remote) = c.item["trackTimeMillis"].as_i64().filter(|n| *n > 0) else {
        return false;
    };
    let delta = ms.abs_diff(remote);
    if FEATURE
        .captures(&q.title)
        .is_some_and(|m| VERSION.is_match(&m[1]))
        || title != c.recording.0
        || delta > 5000
        || c.item["trackId"].as_u64().is_none()
    {
        return false;
    }
    if q.artist.is_empty() {
        return delta <= 1000
            && !artists.is_empty()
            && FEATURE.is_match(&q.title)
            && c.recording.1.len() > artists.len();
    }
    c.confident
        && (artists == c.recording.1
            || delta <= 1000
            || FROM.captures(&q.title).is_some_and(|m| {
                field(&c.item, "collectionName").is_some_and(|album| key(album) == key(&m[1]))
            }))
}

fn enrich(t: TrackDto, tags: import::Tags, items: &[Value], cover: Option<&str>) -> Change {
    let mut after = t.clone();
    let mut year = tags.year;
    let mut album_artist = tags.album_artist;
    let mut evidence = json!({"source":"local","embeddedTitle":tags.title.is_some(),"embeddedArtist":tags.artist.is_some()});
    if eligible(&t) {
        if (t.metadata_from_filename || missing(&t.artist)) && tags.title.is_none() {
            let cleaned = clean(&t.title);
            if !cleaned.is_empty() {
                after.title = cleaned
            }
        }
        if missing(&t.artist)
            && let Some(a) = tags.artist.as_ref()
        {
            after.artist = a.clone()
        }
        if !has_meaningful_album(&t.album)
            && let Some(a) = tags.album
        {
            after.album = a
        }
        after.track_number = after.track_number.or(tags.number);
        let queries = queries(&after);
        let ranked = rank(&queries, items);
        let valid = ranked.iter().filter(|c| verified(c)).collect::<Vec<_>>();
        if let Some(best) = valid.first()
            && valid.iter().all(|v| v.recording == best.recording)
            && let Some(name) = field(&best.item, "trackName")
            && let Some(artist) = field(&best.item, "artistName")
        {
            let mut credits = artist.to_owned();
            let mut known = identity("", artist).1;
            for extra in FEATURE
                .captures_iter(name)
                .chain(FEATURE.captures_iter(&best.query.title))
            {
                for part in JOINT.split(&extra[1]) {
                    if !known.contains(&key(part)) && !missing(part) {
                        credits.push_str(", ");
                        credits.push_str(part.trim());
                        known.push(key(part));
                    }
                }
            }
            if missing(&after.artist) || (t.metadata_from_filename && tags.artist.is_none()) {
                after.artist = credits
            }
            if tags.title.is_none() && (t.metadata_from_filename || missing(&t.artist)) {
                after.title = FEATURE.replace_all(name, "").trim().to_owned();
            } else if let Some(title) = &tags.title
                && t.metadata_from_filename
                && key(title) == key(name)
            {
                after.title = title.clone()
            }
            evidence["source"] = json!("itunes");
            evidence["trackId"] = best.item["trackId"].clone();
            // Do not assign a track number from an arbitrary compilation.
            let selected = valid
                .iter()
                .find(|v| Some(v.url.as_str()) == cover)
                .copied()
                .or_else(|| {
                    valid
                        .iter()
                        .all(|v| v.item["collectionId"] == best.item["collectionId"])
                        .then_some(*best)
                });
            if let Some(release) = selected
                && let Some(album) = field(&release.item, "collectionName")
                && (!has_meaningful_album(&after.album) || key(&after.album) == key(album))
            {
                if !has_meaningful_album(&after.album) {
                    after.album = album.into()
                }
                let item = &release.item;
                after.track_number = after.track_number.or_else(|| {
                    item["trackNumber"]
                        .as_i64()
                        .filter(|n| (1..=9999).contains(n))
                });
                year = year.or_else(|| {
                    field(item, "releaseDate")?
                        .get(..4)?
                        .parse()
                        .ok()
                        .filter(|y| (1000..=2100).contains(y))
                });
                album_artist = album_artist.or_else(|| {
                    field(item, "collectionArtistName")
                        .filter(|s| !missing(s))
                        .map(str::to_owned)
                });
                evidence["collectionId"] = item["collectionId"].clone();
                evidence["trackId"] = item["trackId"].clone();
            }
        } else if !ranked.is_empty() {
            evidence["review"] = json!(ranked.iter().take(5).map(|c| &c.label).collect::<Vec<_>>());
        }
    }
    Change {
        before: t,
        after,
        year,
        album_artist,
        evidence,
        retry: None,
    }
}

pub async fn discover(engine: Option<&ArtworkEngine>, root: &Path, t: TrackDto) -> Change {
    let path = t.desktop_path.clone();
    let dir = root.join("artwork");
    let id = t.id.clone();
    let (tags, cover) = tokio::task::spawn_blocking(move || {
        let tags = path
            .and_then(|s| super::super::validate_safe_audio_path(Path::new(&s)).ok())
            .map(|p| import::tags(&p))
            .unwrap_or_default();
        let url = cache::read_index_record(&dir, &format!("track::{id}")).and_then(|r| r.url);
        (tags, url)
    })
    .await
    .unwrap_or_default();
    let mut retry = None;
    let mut items = Vec::new();
    if (t.metadata_from_filename
        || missing(&t.artist)
        || !has_meaningful_album(&t.album)
        || t.track_number.is_none())
        && let Some(q) = queries(&t).first()
        && q.validate().is_ok()
        && t.duration_ms.is_some_and(|ms| ms > 0)
        && (!q.artist.is_empty() || FEATURE.is_match(&q.title))
    {
        if let Some(engine) = engine {
            match tokio::time::timeout(std::time::Duration::from_secs(18), engine.songs(q, false))
                .await
            {
                Ok(Ok(results)) => items = results,
                _ => retry = Some(db::now_ms() + 86400000),
            }
        } else {
            retry = Some(i64::MAX)
        }
    }
    let mut change = enrich(t, tags, &items, cover.as_deref());
    change.retry = retry;
    change
}

pub fn apply(conn: &mut Connection, changes: Vec<Change>) -> Result<bool, String> {
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    let mut changed = false;
    for change in changes {
        let Change {
            before: t,
            after,
            year,
            album_artist,
            evidence,
            retry,
        } = change;
        let Some(current) = db::get_track(&tx, &t.id)? else {
            continue;
        };
        if !eligible(&current)
            || current.added_at != t.added_at
            || current.title != t.title
            || current.artist != t.artist
            || current.album != t.album
            || current.desktop_path != t.desktop_path
            || current.duration_ms != t.duration_ms
            || current.track_number != t.track_number
            || current.fingerprint != t.fingerprint
        {
            continue;
        }
        let original = json!({"title":t.title,"artist":t.artist,"album":t.album,"trackNumber":t.track_number,"fromFilename":t.metadata_from_filename});
        tx.execute(
            "UPDATE native_metadata SET original_json=coalesce(original_json,?2),
            evidence_json=?3,album_artist=?4,release_year=?5,retry_at=?6 WHERE track_id=?1",
            params![
                t.id,
                original.to_string(),
                evidence.to_string(),
                album_artist,
                year,
                retry
            ],
        )
        .map_err(|e| e.to_string())?;
        if after != t && after.validate().is_ok() {
            tx.execute(
                "UPDATE tracks SET title=?2,artist=?3,album=?4,track_number=?5 WHERE id=?1",
                params![
                    t.id,
                    after.title,
                    after.artist,
                    after.album,
                    after.track_number
                ],
            )
            .map_err(|e| e.to_string())?;
            changed = true;
        }
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(changed)
}

// A later online cover can supply fresh recording evidence after a failed
// initial pass. The worker will reuse its search, then revalidate the identity.
pub fn cover_ready(conn: &Connection, id: &str) -> Result<(), String> {
    conn.execute(
        "UPDATE native_metadata SET retry_at=0 WHERE track_id=?1
        AND (retry_at IS NOT NULL OR json_extract(evidence_json,'$.source')='local')",
        [id],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}
pub fn review(conn: &Connection, id: &str) -> Result<Vec<String>, String> {
    use rusqlite::OptionalExtension;
    let raw:Option<String>=conn.query_row("SELECT json_extract(m.evidence_json,'$.review') FROM native_metadata m JOIN tracks t ON m.track_id=t.id
        WHERE t.id=?1 AND coalesce(t.metadata_edited,0)=0",[id],|r|r.get(0)).optional().map_err(|e|e.to_string())?.flatten();
    Ok(raw
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn song(title: &str) -> TrackDto {
        TrackDto {
            id: "one".into(),
            title: title.into(),
            artist: "Unknown Artist".into(),
            metadata_edited: Some(false),
            metadata_from_filename: true,
            duration_ms: Some(180000),
            file_name: "file.mp3".into(),
            access_mode: "desktop-path".into(),
            availability: "missing".into(),
            ..Default::default()
        }
    }
    fn hit() -> Value {
        json!({"trackName":"Été","artistName":"A, B","collectionName":"Album","trackId":42,"collectionId":12,"trackTimeMillis":180001,"releaseDate":"2015-05-02","trackNumber":2,"artworkUrl100":"https://is1.mzstatic.com/100x100bb.jpg"})
    }
    #[test]
    fn metadata_requires_duration_versions_and_agreeing_credits() {
        for name in [
            "Été (A, B)",
            "A & B - Été [Official Video]",
            "Été - A, B",
            "Été feat. B",
        ] {
            let c = enrich(song(name), Default::default(), &[hit()], None);
            assert_eq!(
                (
                    &*c.after.title,
                    &*c.after.artist,
                    &*c.after.album,
                    c.year,
                    c.after.track_number
                ),
                ("Été", "A, B", "Album", Some(2015), Some(2))
            );
        }
        for name in [
            "Été (Slowed) - A, B",
            "Été - C",
            "Été (Instrumental) - A, B",
            "Été - A, D",
        ] {
            let t = song(name);
            assert_eq!(
                enrich(t.clone(), Default::default(), &[hit()], None).after,
                t
            )
        }
        let mut t = song("Été - A, B");
        t.duration_ms = None;
        assert_eq!(
            enrich(t.clone(), Default::default(), &[hit()], None).after,
            t
        );
    }
    #[test]
    fn manual_edits_win_and_originals_survive_reopen() {
        let tmp = tempfile::tempdir().unwrap();
        let mut l = crate::library::Library::open(tmp.path()).unwrap();
        let t = song("Été - A, B");
        db::put_tracks(&mut l.db, &[t.clone()]).unwrap();
        assert_eq!(pending(&l.db).unwrap().len(), 1);
        let c = enrich(t.clone(), Default::default(), &[hit()], None);
        assert!(apply(&mut l.db, vec![c]).unwrap());
        let current = l.track("one").unwrap();
        let late = enrich(current, Default::default(), &[hit()], None);
        l.edit("one", "User", "Custom", "Manual").unwrap();
        assert!(!apply(&mut l.db, vec![late]).unwrap());
        drop(l);
        let l = crate::library::Library::open(tmp.path()).unwrap();
        assert_eq!(l.track("one").unwrap().title, "User");
        assert!(pending(&l.db).unwrap().is_empty());
        let old: String =
            l.db.query_row("SELECT original_json FROM native_metadata", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(
            serde_json::from_str::<Value>(&old).unwrap()["title"],
            t.title
        );
    }
}
