use super::{Cloud, INVALID, Session, owned, read_json, valid_id};
use crate::persistence::{
    models::{PlaylistDto, TrackDto, TrackLyricsDto},
    repository,
};
use reqwest::Method;
use rusqlite::Connection;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};

fn bind_owner(conn: &mut Connection, project: &str, user: &str) -> Result<(), String> {
    let identity = json!({"project":project,"owner":user});
    match repository::get_pref_json(conn, "native.cloud.owner")? {
        Some(v) if v != identity => Err(
            "This library is linked to another cloud account. Sign in with the original account."
                .into(),
        ),
        Some(_) => Ok(()),
        None => repository::put_pref_json(conn, "native.cloud.owner", &identity),
    }
}

fn timestamp(conn: &Connection, value: &str) -> Result<i64, String> {
    conn.query_row(
        "SELECT CAST(round(unixepoch(?1,'subsec')*1000) AS INTEGER)",
        [value],
        |r| r.get(0),
    )
    .map_err(|_| INVALID.into())
}
fn iso(conn: &Connection, value: i64) -> Result<String, String> {
    conn.query_row(
        "SELECT strftime('%Y-%m-%dT%H:%M:%fZ', ?1/1000.0,'unixepoch')",
        [value],
        |r| r.get(0),
    )
    .map_err(|_| "Invalid date.".into())
}
fn string<'a>(row: &'a Value, key: &str) -> Result<&'a str, String> {
    row[key].as_str().ok_or_else(|| INVALID.into())
}
fn id<'a>(row: &'a Value, key: &str) -> Result<&'a str, String> {
    string(row, key).and_then(|v| {
        if valid_id(v) {
            Ok(v)
        } else {
            Err(INVALID.into())
        }
    })
}

fn decode_track(conn: &Connection, user: &str, row: &Value) -> Result<TrackDto, String> {
    let track_id = id(row, "id")?;
    if row["user_id"] != user {
        return Err(INVALID.into());
    }
    for (field, kind) in [("object_key", "audio"), ("artwork_object_key", "artwork")] {
        if !row[field].is_null() && !owned(user, track_id, string(row, field)?, kind) {
            return Err(INVALID.into());
        }
    }
    let has_audio = !row["object_key"].is_null();
    // Explicit projection prevents remote fields becoming desktop file paths.
    let t:TrackDto=serde_json::from_value(json!({
        "id":track_id,"title":row["title"],"artist":row["artist"],"album":row["album"],
        "trackNumber":row["track_number"],"albumTrackCount":row["album_track_count"],
        "durationMs":row["duration_ms"],"fileName":row["file_name"],"fileSize":row["file_size"],
        "mimeType":row["mime_type"],"addedAt":timestamp(conn,string(row,"added_at")?)?,
        "lastPlayedAt":row["last_played_at"].as_str().map(|v|timestamp(conn,v)).transpose()?,
        "playCount":row["play_count"],"isLiked":row["is_liked"],"availability":if has_audio{"offline"}else{"missing"},
        "accessMode":"cloud","fingerprint":row["fingerprint"],"metadataFromFilename":row["metadata_from_filename"],
        "description":row["description"],"updatedAt":timestamp(conn,string(row,"updated_at")?)?,
        "objectKey":row["object_key"],"artworkObjectKey":row["artwork_object_key"],
        "storageProvider":has_audio.then_some("r2"),"cloudStatus":if has_audio{"ready"}else{"local"},
        "lastSyncedAt":row["last_synced_at"].as_str().map(|v|timestamp(conn,v)).transpose()?
    })).map_err(|_|INVALID)?;
    t.validate()?;
    Ok(t)
}

fn metadata(t: &TrackDto) -> Value {
    json!({"title":t.title,"artist":t.artist,"album":t.album,"description":t.description.as_deref().unwrap_or(""),
        "track_number":t.track_number,"album_track_count":t.album_track_count,"is_liked":t.is_liked,
        "play_count":t.play_count,"last_played_at":t.last_played_at,"metadata_from_filename":t.metadata_from_filename})
}
fn track_body(conn: &Connection, t: &TrackDto) -> Result<Value, String> {
    let mut body = metadata(t);
    body["last_played_at"] = json!(t.last_played_at.map(|ms| iso(conn, ms)).transpose()?);
    body["last_synced_at"] = json!(iso(conn, repository::now_ms())?);
    Ok(body)
}

impl Session {
    fn rows<'a>(
        &'a self,
        table: &str,
        order: &'a str,
        limit: usize,
    ) -> impl Iterator<Item = Result<Value, String>> + 'a {
        let mut offset = 0usize;
        let mut finished = false;
        let mut pending = Vec::new().into_iter();
        let url = format!("{}/rest/v1/{table}", self.cfg.base);
        std::iter::from_fn(move || {
            if let Some(row) = pending.next() {
                return Some(Ok(row));
            }
            if finished {
                return None;
            }
            let response = self.send(|| {
                self.cfg
                    .client
                    .get(&url)
                    .header("apikey", &self.cfg.key)
                    .query(&[
                        ("user_id", format!("eq.{}", self.owner)),
                        ("order", order.to_owned()),
                        ("offset", offset.to_string()),
                        ("limit", limit.to_string()),
                    ])
            });
            let page: Vec<Value> = match response.and_then(read_json) {
                Ok(page) => page,
                Err(error) => {
                    finished = true;
                    return Some(Err(error));
                }
            };
            if page.len() > limit || page.iter().any(|r| r["user_id"] != self.owner) {
                finished = true;
                return Some(Err(INVALID.into()));
            }
            finished = page.len() < limit;
            offset += page.len();
            pending = page.into_iter();
            pending.next().map(Ok)
        })
    }
    fn write(
        &self,
        table: &str,
        mut body: Value,
        guard: Option<(&str, &str, &str)>,
    ) -> Result<(), String> {
        let mut params = Vec::new();
        let method = if let Some((field, key, version)) = guard {
            params.push(("user_id", format!("eq.{}", self.owner)));
            params.push((field, format!("eq.{key}")));
            params.push(("updated_at", format!("eq.{version}")));
            Method::PATCH
        } else {
            body["user_id"] = json!(self.owner);
            Method::POST
        };
        let response = self.send(|| {
            self.cfg
                .client
                .request(method.clone(), format!("{}/rest/v1/{table}", self.cfg.base))
                .header("apikey", &self.cfg.key)
                .header("Prefer", "return=representation")
                .query(&params)
                .json(&body)
        })?;
        let rows: Vec<Value> = read_json(response)?;
        if rows.len() != 1 || rows[0]["user_id"] != self.owner {
            return Err("Cloud record changed. Sync again.".into());
        }
        Ok(())
    }
}

#[derive(PartialEq, Debug)]
enum Direction {
    Same,
    Push,
    Pull,
    Conflict,
}
fn direction(base: Option<&str>, local: &str, remote: &str) -> Direction {
    if local == remote {
        Direction::Same
    } else if base == Some(local) {
        Direction::Pull
    } else if base == Some(remote) {
        Direction::Push
    } else {
        Direction::Conflict
    }
}
fn digest(v: &Value) -> String {
    format!("{:x}", Sha256::digest(v.to_string().as_bytes()))
}

// Store only digests of agreed metadata. A failed sync never replaces an
// unresolved local edit and retries can recognize already-applied changes.
#[derive(Default)]
struct SyncState {
    hashes: HashMap<String, String>,
    conflicts: usize,
}
impl SyncState {
    fn compare(&self, key: &str, local: &Value, remote: &Value) -> Direction {
        direction(
            self.hashes.get(key).map(String::as_str),
            &digest(local),
            &digest(remote),
        )
    }
    fn remember(&mut self, key: String, value: &Value) {
        self.hashes.insert(key, digest(value));
    }
    fn load(conn: &Connection) -> Result<Self, String> {
        let hashes = serde_json::from_value(
            repository::get_pref_json(conn, "native.cloud.hashes")?.unwrap_or(json!({})),
        )
        .map_err(|_| "Invalid cloud sync state.")?;
        Ok(Self {
            hashes,
            ..Self::default()
        })
    }
    fn save(&self, conn: &mut Connection) -> Result<(), String> {
        repository::put_pref_json(conn, "native.cloud.hashes", &json!(self.hashes))
    }
}

impl Cloud {
    pub(super) fn bind(&self, conn: &mut Connection) -> Result<(), String> {
        bind_owner(conn, &self.session.cfg.base, &self.session.owner)
    }
    fn insert_track(&self, conn: &Connection, t: &TrackDto) -> Result<(), String> {
        let mut body = track_body(conn, t)?;
        let filename = std::path::Path::new(&t.file_name)
            .file_name()
            .and_then(|s| s.to_str())
            .ok_or("Invalid track filename.")?;
        let extra = json!({"id":t.id,"object_key":t.object_key,"duration_ms":t.duration_ms,"file_name":filename,
            "file_size":t.file_size,"mime_type":t.mime_type,"fingerprint":t.fingerprint,"added_at":iso(conn,t.added_at)?});
        body.as_object_mut()
            .ok_or(INVALID)?
            .extend(extra.as_object().ok_or(INVALID)?.clone());
        self.session.write("tracks", body, None)
    }

    pub(super) fn upload_version(
        &self,
        conn: &Connection,
        t: &TrackDto,
    ) -> Result<Option<String>, String> {
        let s = &self.session;
        let rows: Vec<Value> = read_json(s.send(|| {
            s.cfg
                .client
                .get(format!("{}/rest/v1/tracks", s.cfg.base))
                .header("apikey", &s.cfg.key)
                .query(&[
                    ("user_id", format!("eq.{}", s.owner)),
                    ("id", format!("eq.{}", t.id)),
                ])
        })?)?;
        if rows.is_empty() {
            return Ok(None);
        }
        let remote = decode_track(conn, &s.owner, &rows[0])?;
        if rows.len() != 1
            || remote.id != t.id
            || remote.object_key.is_some()
            || remote.file_size != t.file_size
            || remote.fingerprint != t.fingerprint
        {
            return Err("Track already linked or changed remotely. Sync before uploading.".into());
        }
        Ok(Some(string(&rows[0], "updated_at")?.to_owned()))
    }

    pub(super) fn link_upload(
        &self,
        conn: &mut Connection,
        t: &TrackDto,
        version: Option<&str>,
    ) -> Result<(), String> {
        if let Some(version) = version {
            let body = json!({"object_key":t.object_key,"mime_type":t.mime_type,"last_synced_at":iso(conn,repository::now_ms())?});
            return self
                .session
                .write("tracks", body, Some(("id", &t.id, version)));
        }
        self.insert_track(conn, t)?;
        let mut state = SyncState::load(conn)?;
        state.remember(format!("track/{}", t.id), &metadata(t));
        state.save(conn)
    }

    fn tracks(
        &self,
        conn: &mut Connection,
        state: &mut SyncState,
    ) -> Result<HashSet<String>, String> {
        let s = &self.session;
        let mut linked = HashSet::new();
        let mut pending: HashMap<_, _> = repository::list_tracks(conn)?
            .into_iter()
            .map(|t| (t.id.clone(), t))
            .collect();
        let mut changes = Vec::new();
        for row in s.rows("tracks", "id", 200) {
            let row = row?;
            let mut remote = decode_track(conn, &s.owner, &row)?;
            let key = format!("track/{}", remote.id);
            let mut agreed = metadata(&remote);
            if let Some(local) = pending.remove(&remote.id) {
                if local.object_key.is_some() && local.object_key != remote.object_key
                    || (local.access_mode != "cloud"
                        && (local.file_size != remote.file_size
                            || local.fingerprint != remote.fingerprint))
                {
                    state.conflicts += 1;
                    continue;
                }
                let attach = local.object_key.is_none() && remote.object_key.is_some();
                match state.compare(&key, &metadata(&local), &agreed) {
                    Direction::Same if !attach => {}
                    Direction::Conflict => {
                        state.conflicts += 1;
                        continue;
                    }
                    Direction::Same | Direction::Pull => {
                        if local.metadata_edited == Some(true)
                            && (local.title != remote.title
                                || local.artist != remote.artist
                                || local.album != remote.album
                                || local.description != remote.description)
                        {
                            state.conflicts += 1;
                            continue;
                        }
                        remote.access_mode = local.access_mode;
                        if remote.access_mode != "cloud" {
                            remote.availability = local.availability;
                        }
                        remote.desktop_path = local.desktop_path;
                        remote.file_name = local.file_name;
                        remote.broken = local.broken;
                        remote.custom_artwork = local.custom_artwork;
                        remote.metadata_edited = local.metadata_edited;
                        remote.fingerprint = local.fingerprint;
                        changes.push(remote.clone());
                    }
                    Direction::Push => {
                        s.write(
                            "tracks",
                            track_body(conn, &local)?,
                            Some(("id", &local.id, string(&row, "updated_at")?)),
                        )?;
                        agreed = metadata(&local);
                        if attach {
                            let mut attached = local;
                            attached.object_key = remote.object_key.clone();
                            attached.storage_provider = Some("r2".into());
                            attached.cloud_status = Some("ready".into());
                            changes.push(attached);
                        }
                    }
                }
            } else {
                changes.push(remote.clone());
            }
            linked.insert(remote.id);
            state.remember(key, &agreed);
        }
        for group in changes.chunks(500) {
            repository::put_tracks(conn, group)?;
        }
        for local in pending.into_values() {
            let key = format!("track/{}", local.id);
            if !valid_id(&local.id)
                || local.object_key.is_some()
                || local.access_mode == "cloud"
                || state.hashes.contains_key(&key)
            {
                state.conflicts += 1;
                continue;
            }
            self.insert_track(conn, &local)?;
            state.remember(key, &metadata(&local));
            linked.insert(local.id);
        }
        Ok(linked)
    }

    fn playlists(
        &self,
        conn: &mut Connection,
        state: &mut SyncState,
        linked: &HashSet<String>,
    ) -> Result<(), String> {
        let s = &self.session;
        let mut members: HashMap<String, Vec<String>> = HashMap::new();
        for row in s.rows("playlist_tracks", "playlist_id,position,track_id", 500) {
            let row = row?;
            if row["position"].as_u64().is_none() {
                return Err(INVALID.into());
            }
            members
                .entry(id(&row, "playlist_id")?.to_owned())
                .or_default()
                .push(id(&row, "track_id")?.to_owned());
        }
        let mut local: HashMap<_, _> = repository::list_playlists(conn)?
            .into_iter()
            .map(|p| (p.id.clone(), p))
            .collect();
        for row in s.rows("playlists", "id", 200) {
            let row = row?;
            let pid = id(&row, "id")?;
            let key = format!("playlist/{pid}");
            let list = local.remove(pid);
            let remote = PlaylistDto {
                id: pid.to_owned(),
                name: string(&row, "name")?.to_owned(),
                description: string(&row, "description")?.to_owned(),
                track_ids: members.remove(pid).unwrap_or_default(),
                created_at: timestamp(conn, string(&row, "created_at")?)?,
                updated_at: timestamp(conn, string(&row, "updated_at")?)?,
            };
            remote.validate()?;
            if !remote.track_ids.iter().all(|t| linked.contains(t)) {
                state.conflicts += 1;
                continue;
            }
            let agreed = playlist_value(&remote);
            if let Some(p) = list {
                let value = playlist_value(&p);
                match state.compare(&key, &value, &agreed) {
                    Direction::Same => {}
                    Direction::Conflict => {
                        state.conflicts += 1;
                        continue;
                    }
                    Direction::Push => {
                        // Never delete-then-replace memberships over separate
                        // requests. Only write a complete, non-destructive set.
                        if !can_push(&p, linked)
                            || !remote.track_ids.iter().all(|t| p.track_ids.contains(t))
                        {
                            state.conflicts += 1;
                            continue;
                        }
                        self.push_playlist(conn, &p, Some(string(&row, "updated_at")?))?;
                        state.remember(key, &value);
                        continue;
                    }
                    Direction::Pull => repository::put_playlist(conn, &remote)?,
                }
            } else {
                repository::put_playlist(conn, &remote)?;
            }
            state.remember(key, &agreed);
        }
        for p in local.into_values() {
            let key = format!("playlist/{}", p.id);
            if !can_push(&p, linked) || state.hashes.contains_key(&key) {
                state.conflicts += 1;
                continue;
            }
            self.push_playlist(conn, &p, None)?;
            state.remember(key, &playlist_value(&p));
        }
        Ok(())
    }

    fn push_playlist(
        &self,
        conn: &Connection,
        p: &PlaylistDto,
        version: Option<&str>,
    ) -> Result<(), String> {
        let mut body = json!({"name":p.name,"description":p.description});
        if version.is_none() {
            body["id"] = json!(p.id);
            body["created_at"] = json!(iso(conn, p.created_at)?);
        }
        let s = &self.session;
        s.write(
            "playlists",
            body,
            version.map(|date| ("id", p.id.as_str(), date)),
        )?;
        if p.track_ids.is_empty() {
            return Ok(());
        }
        let rows:Vec<_>=p.track_ids.iter().enumerate().map(|(pos,tid)|
            json!({"track_id":tid,"playlist_id":p.id,"user_id":s.owner,"position":pos})).collect();
        s.send(|| {
            s.cfg
                .client
                .post(format!("{}/rest/v1/playlist_tracks", s.cfg.base))
                .header("apikey", &s.cfg.key)
                .header("Prefer", "resolution=merge-duplicates,return=minimal")
                .query(&[("on_conflict", "playlist_id,track_id")])
                .json(&rows)
        })?;
        Ok(())
    }

    fn lyrics(
        &self,
        conn: &mut Connection,
        state: &mut SyncState,
        linked: &HashSet<String>,
    ) -> Result<(), String> {
        let s = &self.session;
        let mut remaining = linked.clone();
        for row in s.rows("track_lyrics", "track_id", 20) {
            let row = row?;
            let tid = id(&row, "track_id")?;
            if !remaining.remove(tid) {
                continue;
            }
            let key = format!("lyrics/{tid}");
            let version = string(&row, "updated_at")?;
            let remote:TrackLyricsDto=serde_json::from_value(json!({
                "trackId":tid,"format":row["format"],"lines":row["lines"],"offsetMs":row["offset_ms"],
                "skippedLines":row["skipped_lines"],"sourceName":row["source_name"],"origin":row["origin"],
                "updatedAt":timestamp(conn,version)?
            })).map_err(|_|INVALID)?;
            remote.validate()?;
            let agreed = lyrics_value(&remote);
            if let Some(local) = repository::get_lyrics(conn, tid)? {
                let value = lyrics_value(&local);
                match state.compare(&key, &value, &agreed) {
                    Direction::Same => {}
                    Direction::Pull if local.origin.is_some() => {
                        repository::put_lyrics(conn, &remote)?
                    }
                    Direction::Push => {
                        s.write(
                            "track_lyrics",
                            value.clone(),
                            Some(("track_id", tid, version)),
                        )?;
                        state.remember(key, &value);
                        continue;
                    }
                    _ => {
                        state.conflicts += 1;
                        continue;
                    }
                }
            } else {
                repository::put_lyrics(conn, &remote)?;
            }
            state.remember(key, &agreed);
        }
        for tid in remaining {
            let key = format!("lyrics/{tid}");
            if let Some(local) = repository::get_lyrics(conn, &tid)? {
                if state.hashes.contains_key(&key) {
                    state.conflicts += 1;
                    continue;
                }
                let mut body = lyrics_value(&local);
                body["track_id"] = json!(tid);
                s.write("track_lyrics", body, None)?;
                state.remember(key, &lyrics_value(&local));
            }
        }
        Ok(())
    }

    /// Explicit metadata, playlist and lyric synchronization. No audio upload.
    pub fn sync(&mut self, conn: &mut Connection) -> Result<String, String> {
        self.bind(conn)?;
        let mut state = SyncState::load(conn)?;
        let linked = self.tracks(conn, &mut state)?;
        state.save(conn)?;
        self.playlists(conn, &mut state, &linked)?;
        state.save(conn)?;
        self.lyrics(conn, &mut state, &linked)?;
        state.save(conn)?;
        Ok(format!(
            "{} linked tracks. {} conflicting or unlinked items skipped.",
            linked.len(),
            state.conflicts
        ))
    }
}

fn can_push(playlist: &PlaylistDto, linked: &HashSet<String>) -> bool {
    valid_id(&playlist.id)
        && playlist.track_ids.iter().all(|t| linked.contains(t))
        && playlist.track_ids.iter().collect::<HashSet<_>>().len() == playlist.track_ids.len()
}
fn playlist_value(p: &PlaylistDto) -> Value {
    json!({"name":p.name,"description":p.description,"track_ids":p.track_ids})
}
fn lyrics_value(lyrics: &TrackLyricsDto) -> Value {
    json!({"format":lyrics.format,"lines":lyrics.lines,"offset_ms":lyrics.offset_ms,
       "skipped_lines":lyrics.skipped_lines,"source_name":lyrics.source_name,"origin":lyrics.origin})
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn timestamps_round_trip_utc_and_offset() {
        let db = Connection::open_in_memory().unwrap();
        let ms = timestamp(&db, "2024-04-01T05:30:00.123+05:30").unwrap();
        assert_eq!(iso(&db, ms).unwrap(), "2024-04-01T00:00:00.123Z");
        assert!(timestamp(&db, "garbage").is_err());
    }
    #[test]
    fn pull_ignores_untrusted_file_paths_and_rejects_foreign_keys() {
        let db = Connection::open_in_memory().unwrap();
        let mut row = json!({"id":"song","user_id":"u","title":"Name","file_name":"a.mp3","file_size":20,"mime_type":"audio/mpeg","artist":"A","album":"B","added_at":"2025-01-01T00:00:00Z","updated_at":"2025-01-02T00:00:00Z","is_liked":true,"play_count":0,"metadata_from_filename":false,"object_key":"users/u/tracks/song/audio.mp3","desktopPath":"C:/test/audio.mp3"});
        let t = decode_track(&db, "u", &row).unwrap();
        assert_eq!(t.access_mode, "cloud");
        assert!(t.desktop_path.is_none());
        assert_ne!(t.availability, "available");
        row["object_key"] = json!("users/other/tracks/song/audio.mp3");
        assert!(decode_track(&db, "u", &row).is_err());
    }
    #[test]
    fn sync_directions_detect_unsynced_conflicts() {
        assert_eq!(direction(None, "local", "remote"), Direction::Conflict);
        assert_eq!(direction(Some("old"), "old", "new"), Direction::Pull);
        assert_eq!(direction(Some("old"), "new", "old"), Direction::Push);
        assert_eq!(direction(Some("old"), "new", "new"), Direction::Same);
        assert_eq!(direction(Some("old"), "new", "other"), Direction::Conflict);
    }
    #[test]
    fn account_binding_rejects_cross_project_and_user_reuse() {
        let dir = tempfile::tempdir().unwrap();
        let mut db = repository::open_and_initialize_db(&dir.path().join("fixture.db")).unwrap();
        bind_owner(&mut db, "https://a.example", "one").unwrap();
        bind_owner(&mut db, "https://a.example", "one").unwrap();
        assert!(bind_owner(&mut db, "https://a.example", "two").is_err());
        assert!(bind_owner(&mut db, "https://b.example", "one").is_err());
    }
}
