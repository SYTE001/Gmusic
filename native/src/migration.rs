//! Copy-only import on the serialized library worker. Never open the source with SQLite.
use gmusic_probe::{
    artwork::{
        process::{MAX_RAW_IMAGE_BYTES, validate_and_inspect_image},
        validate_safe_audio_path,
    },
    library::{Library, Session},
    normalize_fs_path,
    persistence::{
        models::{MAX_AUDIO_BLOB_BYTES, ReplaceLibraryRequest},
        repository as repo, schema,
    },
};
use rusqlite::{Connection, DatabaseName, TransactionBehavior};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{collections::HashSet, fs, io, os::windows::fs::OpenOptionsExt, path::Path};
type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
const TABLES: [&str; 7] = [
    "tracks",
    "playlists",
    "playlist_tracks",
    "lyrics",
    "audio_blobs",
    "artwork_refs",
    "lyrics_meta",
];
// Previous native previews and their portable exports stored a Boolean.
pub fn motion_mode(value: &Value) -> &'static str {
    match value {
        Value::Bool(true) => "on",
        Value::Bool(false) => "off",
        Value::String(mode) if mode == "on" => "on",
        Value::String(mode) if mode == "off" => "off",
        _ => "system",
    }
}

pub fn visual_mode(value: &Value) -> &'static str {
    match value.as_str() {
        Some("lite") => "lite",
        Some("balanced") => "balanced",
        _ => "full",
    }
}

const ART: &str = "persistent-artwork-v1";
pub struct Preview {
    pub summary: String,
    dir: tempfile::TempDir,
    session: Session,
    appearance: Value,
}
fn empty(db: &Connection) -> Result<()> {
    for table in TABLES {
        if db
            .prepare(&format!("SELECT 1 FROM main.{table} LIMIT 1"))?
            .exists([])?
        {
            return Err("Import needs an empty preview library. Use a new --profile folder. No existing data was replaced.".into());
        }
    }
    if repo::get_pref_json(db, "native-import")?.is_some() {
        return Err("This profile has already been imported.".into());
    }
    Ok(())
}
fn check(db: &Connection) -> Result<()> {
    if !schema::run_integrity_checks(db)?.is_empty()
        || db.query_row("PRAGMA integrity_check", [], |r| r.get::<_, String>(0))? != "ok"
    {
        return Err("Snapshot integrity check failed".into());
    }
    for table in &TABLES[2..] {
        if db
            .prepare(&format!(
                "SELECT 1 FROM main.{table} WHERE track_id NOT IN (SELECT id FROM main.tracks)"
            ))?
            .exists([])?
        {
            return Err(format!("Orphan record in {table}").into());
        }
    }
    Ok(())
}
fn digest(db: &Connection, name: DatabaseName<'_>, row: i64) -> Result<[u8; 32]> {
    let mut blob = db.blob_open(name, "audio_blobs", "bytes", row, true)?;
    if blob.is_empty() || blob.len() > MAX_AUDIO_BLOB_BYTES {
        return Err("Invalid managed audio size".into());
    }
    let mut hash = Sha256::new();
    io::copy(&mut blob, &mut hash)?;
    Ok(hash.finalize().into())
}
fn snapshot(path: &Path, to: &Path) -> Result<Connection> {
    // Reject open writers and incomplete copies. Sharing allows only readers.
    let mut file = fs::File::options().read(true).share_mode(1).open(path)?;
    for suffix in ["-wal", "-shm", "-journal"] {
        let mut side = path.as_os_str().to_owned();
        side.push(suffix);
        if Path::new(&side).try_exists()? {
            return Err(
                "Close v1 and select a consistent offline copy. Do not delete journal files."
                    .into(),
            );
        }
    }
    let mut out = fs::File::create_new(to)?;
    if io::copy(&mut file, &mut out)? != file.metadata()?.len() {
        return Err("Incomplete database copy".into());
    }
    out.sync_all()?;
    drop(out);
    let mut db = Connection::open(to)?;
    db.execute_batch("PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON;")?;
    if db.prepare("SELECT 1 FROM sqlite_master WHERE type IN ('trigger','view') OR upper(sql) LIKE '%VIRTUAL TABLE%'")?.exists([])?
 || !(1..=schema::CURRENT_SCHEMA_VERSION).contains(&schema::read_user_version(&db)?)
 || db.query_row("SELECT authority FROM migration_state WHERE id=1",[],|r|r.get::<_,String>(0))?!="sqlite"{
 return Err("Unsupported or non-authoritative database. Export portable JSON from the original player.".into())
 }
    schema::apply_migrations(&mut db)?;
    Ok(db)
}
fn portable(path: &Path, to: &Path) -> Result<Connection> {
    if path.metadata()?.len() > 64 * 1024 * 1024 {
        return Err("Portable backup exceeds 64 MiB".into());
    }
    let mut value: Value = serde_json::from_reader(io::BufReader::new(fs::File::open(path)?))?;
    if value["app"] != "local-music" || value["schemaVersion"] != 1 {
        return Err("Expected a local-music schema 1 export".into());
    }
    for track in value["tracks"].as_array_mut().ok_or("Missing tracks")? {
        track
            .as_object_mut()
            .ok_or("Invalid track")?
            .remove("desktopPath");
    }
    let request: ReplaceLibraryRequest = serde_json::from_value(value)?;
    request.validate()?;
    let mut ids = HashSet::new();
    for p in &request.playlists {
        if !ids.insert(&p.id)
            || p.track_ids.iter().collect::<HashSet<_>>().len() != p.track_ids.len()
        {
            return Err("Duplicate playlist or membership".into());
        }
    }
    if request
        .lyrics
        .iter()
        .map(|l| &l.track_id)
        .collect::<HashSet<_>>()
        .len()
        != request.lyrics.len()
    {
        return Err("Duplicate lyric entry".into());
    }
    let mut db = repo::open_and_initialize_db(to)?;
    repo::replace_library(&mut db, &to.with_file_name("cache"), &request)?;
    Ok(db)
}
fn covers(db: &Connection, path: &Path, dir: &Path) -> Result<u64> {
    let mut total = 0;
    let mut stmt = db.prepare("SELECT DISTINCT content_hash FROM artwork_refs")?;
    for row in stmt.query_map([], |r| r.get::<_, String>(0))? {
        let hash = row?;
        if hash.len() != 64 || !hash.bytes().all(|c| c.is_ascii_hexdigit()) {
            return Err("Invalid artwork digest".into());
        }
        let source = path.with_file_name(ART).join("blobs");
        let name = ["jpg", "png", "webp", "gif", "bmp"]
            .into_iter()
            .map(|ext| format!("{hash}_orig.{ext}"))
            .find(|file| source.join(file).is_file())
            .ok_or("Include persistent-artwork-v1 beside the database copy")?;
        let file = normalize_fs_path(&source.join(&name))?;
        if file.metadata()?.len() > MAX_RAW_IMAGE_BYTES as u64 {
            return Err("Oversize cover".into());
        }
        let bytes = fs::read(file)?;
        if format!("{:x}", Sha256::digest(&bytes)) != hash {
            return Err("Artwork checksum mismatch".into());
        }
        validate_and_inspect_image(&bytes)?;
        let dest = dir.join(ART).join("blobs");
        fs::create_dir_all(&dest)?;
        fs::write(dest.join(name), &bytes)?;
        total += bytes.len() as u64;
    }
    Ok(total)
}
fn local(path: &Path) -> bool {
    use std::path::{Component, Prefix};
    matches!(path.components().next(),Some(Component::Prefix(p)) if matches!(p.kind(),Prefix::Disk(_)|Prefix::VerbatimDisk(_)))
        && path.is_absolute()
}
impl Preview {
    pub fn read(l: &Library, source: &Path) -> std::result::Result<Self, String> {
        Self::prepare(l, source).map_err(|e| e.to_string())
    }
    fn prepare(l: &Library, source: &Path) -> Result<Self> {
        empty(&l.db)?;
        if !local(source) {
            return Err("Choose a local backup copy".into());
        }
        let path = normalize_fs_path(source)?;
        if path.starts_with(&l.root)
            || path
                .components()
                .any(|c| c.as_os_str().eq_ignore_ascii_case("com.gmusic.desktop"))
        {
            return Err("Choose a separate copy outside live application data".into());
        }
        let dir = tempfile::Builder::new()
            .prefix("import-")
            .tempdir_in(&l.root)?;
        let to = dir.path().join("stage.db");
        let json = path
            .extension()
            .is_some_and(|x| x.eq_ignore_ascii_case("json"));
        let mut db = if json {
            portable(&path, &to)?
        } else {
            snapshot(&path, &to)?
        };
        check(&db)?;
        let mut tracks = repo::list_tracks(&db)?;
        let audio = repo::list_audio_track_ids(&db)?
            .into_iter()
            .collect::<HashSet<_>>();
        let artwork = repo::list_artwork_track_ids(&db)?
            .into_iter()
            .collect::<HashSet<_>>();
        let mut missing = 0;
        for t in &mut tracks {
            t.validate()?;
            for key in [&t.object_key, &t.artwork_object_key].into_iter().flatten() {
                if key.contains(['?', '#', ':']) || key.contains("..") {
                    return Err("Invalid cloud reference".into());
                }
            }
            if !json && t.custom_artwork == Some(true) && !artwork.contains(&t.id) {
                return Err("Missing manual artwork reference".into());
            }
            if json {
                t.custom_artwork = None
            }
            let linked = t
                .desktop_path
                .as_deref()
                .map(Path::new)
                .filter(|p| local(p))
                .and_then(|p| validate_safe_audio_path(p).ok())
                .is_some_and(|p| {
                    p.metadata()
                        .is_ok_and(|m| t.file_size == 0 || m.len() == t.file_size as u64)
                });
            if !linked {
                t.desktop_path = None
            }
            let (state, mode) = if linked {
                ("available", "desktop-path")
            } else if audio.contains(&t.id) {
                ("available", "stored-copy")
            } else if t.object_key.is_some() {
                ("offline", "cloud")
            } else {
                missing += 1;
                ("missing", "session-only")
            };
            t.availability = if t.broken.as_ref().is_some_and(|b| b.is_broken) {
                "broken"
            } else {
                state
            }
            .into();
            t.access_mode = mode.into();
        }
        for batch in tracks.chunks(500) {
            repo::put_tracks(&mut db, batch)?
        }
        let playlists = repo::list_playlists(&db)?;
        for p in &playlists {
            p.validate()?
        }
        let mut lyrics = 0;
        for id in db
            .prepare("SELECT track_id FROM lyrics")?
            .query_map([], |r| r.get::<_, String>(0))?
        {
            repo::get_lyrics(&db, &id?)?
                .ok_or("Unreadable lyrics")?
                .validate()?;
            lyrics += 1;
        }
        let art_size = covers(&db, &path, dir.path())?;
        let prefs = repo::get_pref_json(&db, "app")?.unwrap_or_default();
        let playback = repo::get_pref_json(&db, "playback")?.unwrap_or_default();
        let ids: Vec<String> =
            serde_json::from_value(playback["queueTrackIds"].clone()).unwrap_or_default();
        let mut session = Session {
            ids,
            index: playback["queueIndex"].as_u64().unwrap_or(0) as usize,
            position_ms: playback["positionMs"].as_u64().unwrap_or(0).min(604800000),
            repeat: match prefs["repeatMode"].as_str() {
                Some("one") => "one",
                Some("all") => "all",
                _ => "off",
            }
            .into(),
            shuffle: prefs["shuffle"] == true,
            volume: prefs["volume"].as_f64().map(|v| v.clamp(0., 1.) as f32),
            muted: false,
        };
        if session.index >= session.ids.len() {
            session.index = 0;
            session.position_ms = 0
        }
        // V1 uses named font sizes. Native exports also support exact pixel values.
        let size = match prefs["lyricFontSize"].as_str() {
            Some("sm") => 26,
            Some("md") => 32,
            Some("lg") => 36,
            _ => prefs["lyricFontSize"].as_i64().unwrap_or(24).clamp(18, 36),
        };
        let appearance = json!({
            "light": prefs["theme"] == "light",
            "systemTheme": prefs["theme"] == "system",
            "ambient": prefs["appearancePreset"] == "soft-ambient",
            "reduced": motion_mode(&prefs["reducedMotion"]),
            "visualMode": visual_mode(&prefs["visualMode"]),
            "artTint": prefs["artworkTint"] != false,
            "startupAnimation": prefs["showStartupAnimation"] != false,
            "autoArt": prefs["autoArt"] != false,
            "autoLyrics": prefs["autoFetchLyrics"] != false,
            "dockMode": match prefs["miniPlayerMode"].as_str() {
                Some("expanded") => "Expanded",
                Some("standard") => "Standard",
                Some("compact") => "Compact",
                _ => "Auto",
            },
            "lineByLine": prefs["lyricsStyle"] != "word",
            "centered": prefs["lyricAlignment"] == "center",
            "lyricSpacing": prefs["lyricLineSpacing"].as_f64().unwrap_or(1.5).clamp(1.1,2.2),
            "size": size,
        });
        drop(db);
        let size = to
            .metadata()?
            .len()
            .saturating_mul(3)
            .saturating_add(art_size);
        let summary = format!(
            "From {}\nTo {}\n{} tracks, {} playlists, {} lyrics, {} covers, {} managed audio copies, {} need relinking. Allow about {} MiB.\n{}",
            source.display(),
            l.root.display(),
            tracks.len(),
            playlists.len(),
            lyrics,
            artwork.len(),
            audio.len(),
            missing,
            size.div_ceil(1048576),
            if json {
                "Metadata only. Relink originals or sign in again."
            } else {
                "Copy managed audio and artwork. Keep verified original paths. Sign in again for cloud."
            }
        );
        Ok(Self {
            summary,
            dir,
            appearance,
            session,
        })
    }
    pub fn apply(self, l: &mut Library) -> std::result::Result<(), String> {
        self.commit(l).map_err(|e| e.to_string())
    }
    fn commit(self, l: &mut Library) -> Result<()> {
        let path = self.dir.path().join("stage.db");
        let art = self.dir.path().join(ART);
        let dest = l.root.join(ART);
        let db = &mut l.db;
        db.execute(
            "ATTACH DATABASE ? AS staged",
            [path.to_str().ok_or("Invalid staging path")?],
        )?;
        let mut moved = false;
        let result = (|| -> Result<()> {
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            empty(&tx)?;
            for table in TABLES {
                // Project only the columns in our own schema. Do not import source SQL or credentials.
                let cols: String = tx.query_row(
                    "SELECT group_concat(name) FROM pragma_table_info(?,'main')",
                    [table],
                    |r| r.get(0),
                )?;
                let count: i64 =
                    tx.query_row(&format!("SELECT count(*) FROM staged.{table}"), [], |r| {
                        r.get(0)
                    })?;
                if tx.execute(
                    &format!("INSERT INTO main.{table} ({cols}) SELECT {cols} FROM staged.{table}"),
                    [],
                )? as i64
                    != count
                {
                    return Err("Row count mismatch".into());
                }
            }
            {
                let mut rows=tx.prepare("SELECT a.rowid,b.rowid FROM staged.audio_blobs a JOIN main.audio_blobs b ON a.track_id=b.track_id")?;
                for pair in rows.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))? {
                    let (a, b) = pair?;
                    if digest(&tx, DatabaseName::Attached("staged"), a)?
                        != digest(&tx, DatabaseName::Main, b)?
                    {
                        return Err("Audio checksum mismatch".into());
                    }
                }
            }
            // A backup can disable discovery, but never undo a local opt-out.
            // Read at confirmation so changes made since preview also win.
            let local = repo::get_pref_json(&tx, "nativeAppearance")?.unwrap_or_default();
            let mut appearance = self.appearance;
            for key in ["autoArt", "autoLyrics"] {
                if local[key] == false {
                    appearance[key] = json!(false);
                }
            }
            for (key, value) in [
                ("native-session", serde_json::to_value(self.session)?),
                ("nativeAppearance", appearance),
                ("native-import", json!(true)),
            ] {
                tx.execute("INSERT OR REPLACE INTO main.prefs(name,payload_json,updated_at) VALUES (?,?,?)",rusqlite::params![key,value.to_string(),repo::now_ms()])?;
            }
            check(&tx)?;
            if art.try_exists()? {
                if dest.try_exists()? {
                    return Err("Artwork directory exists. Use a fresh profile.".into());
                }
                fs::rename(&art, &dest)?;
                moved = true;
            }
            tx.commit()?;
            Ok(())
        })();
        let detached = db.execute_batch("DETACH DATABASE staged");
        if result.is_err() && moved {
            fs::rename(dest, art)?
        }
        result?;
        detached.map_err(|e| {
            format!("Import committed. Restart to close the staging connection: {e}")
        })?;
        Ok(())
    }
}

/// A portable export is metadata only. Never overwrite an existing path.
pub fn export(l: &Library, path: &Path) -> Result<String> {
    if !local(path)
        || !path
            .extension()
            .is_some_and(|s| s.eq_ignore_ascii_case("json"))
    {
        return Err("Choose a new local JSON file".into());
    }
    let parent = normalize_fs_path(path.parent().ok_or("Missing directory")?)?;
    let mut tracks = repo::list_tracks(&l.db)?;
    let mut lyrics = Vec::new();
    for t in &mut tracks {
        t.desktop_path = None;
        t.custom_artwork = None;
        (t.availability, t.access_mode) = if t.object_key.is_some() {
            ("offline".into(), "cloud".into())
        } else {
            ("missing".into(), "session-only".into())
        };
        if let Some(entry) = repo::get_lyrics(&l.db, &t.id)? {
            lyrics.push(entry)
        }
    }
    let p = repo::get_pref_json(&l.db, "nativeAppearance")?.unwrap_or_default();
    let s = l.session()?;
    let exported: String =
        l.db.query_row("SELECT strftime('%Y-%m-%dT%H:%M:%fZ','now')", [], |r| {
            r.get(0)
        })?;
    let theme = if p["systemTheme"] == true {
        "system"
    } else if p["light"] == true {
        "light"
    } else {
        "dark"
    };
    let mut preferences = json!({
        "theme": theme,
        "volume": s.volume.unwrap_or(1.),
        "shuffle": s.shuffle,
        "repeatMode": s.repeat,
        "reducedMotion": motion_mode(&p["reduced"]),
        "visualMode": visual_mode(&p["visualMode"]),
        "showStartupAnimation": p["startupAnimation"] != false,
        "artworkTint": p["artTint"] != false,
        "autoArt": p["autoArt"] != false,
        "autoFetchLyrics": p["autoLyrics"] != false,
        "miniPlayerMode": p["dockMode"].as_str().unwrap_or("Auto").to_ascii_lowercase(),
        "lyricsStyle": if p["lineByLine"] == true { "line" } else { "word" },
        "lyricLineSpacing": p["lyricSpacing"].as_f64().unwrap_or(1.5),
        "lyricFontSize": p["size"].as_u64().unwrap_or(24),
        "lyricAlignment": if p["centered"] == true { "center" } else { "left" }
    });
    if p["ambient"] == true {
        preferences["appearancePreset"] = json!("soft-ambient");
    }
    let data = json!({
        "app": "local-music",
        "schemaVersion": 1,
        "exportedAt": exported,
        "tracks": tracks,
        "playlists": repo::list_playlists(&l.db)?,
        "lyrics": lyrics,
        "preferences": preferences
    });
    let mut temp = tempfile::NamedTempFile::new_in(parent)?;
    serde_json::to_writer(temp.as_file_mut(), &data)?;
    if temp.as_file().metadata()?.len() > 64 * 1024 * 1024 {
        return Err("Export exceeds portable import limit".into());
    }
    temp.as_file().sync_all()?;
    temp.persist_noclobber(path)
        .map_err(|e| format!("Choose a new filename. {}", e.error))?;
    Ok("Metadata exported. Keep originals and artwork separately.".into())
}
