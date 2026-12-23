use crate::{
    audio::{Failure, Input},
    persistence::{
        models::{PlaylistDto, TrackDto},
        repository as repo,
    },
};
use rusqlite::{Connection, OpenFlags};
use serde::{Deserialize, Serialize};
use std::{
    fs::File,
    io::{self, Read, Seek, SeekFrom},
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        mpsc::{self, Receiver, SyncSender},
    },
    thread,
};

type Result<T> = std::result::Result<T, String>;

#[derive(Clone, Serialize, Deserialize, Default, Debug)]
#[serde(default)]
pub struct Session {
    pub ids: Vec<String>,
    pub index: usize,
    pub position_ms: u64,
    pub repeat: String,
    pub shuffle: bool,
    pub volume: Option<f32>,
    pub muted: bool,
}
pub struct Library {
    pub db: Connection,
    pub art: PathBuf,
    pub root: PathBuf,
}
impl Library {
    pub fn open(root: &Path) -> Result<Self> {
        std::fs::create_dir_all(root).map_err(|e| e.to_string())?;
        let root = crate::normalize_fs_path(root)?;
        let db_path = root.join("native.sqlite3");
        if db_path.exists() {
            crate::normalize_fs_path(&db_path)?;
        }
        let db = repo::open_and_initialize_db(&db_path)?;
        crate::artwork::recording::metadata::initialize(&db)?;
        // v1 did not constrain playlist_tracks.track_id. Maintain membership in
        // the same transaction even when the repository deletes multiple rows.
        db.execute_batch(
            "CREATE TRIGGER IF NOT EXISTS native_playlist_cleanup AFTER DELETE ON tracks BEGIN
        DELETE FROM playlist_tracks WHERE track_id=OLD.id;
        END;
        CREATE INDEX IF NOT EXISTS native_history ON tracks(last_played_at DESC);
        UPDATE migration_state SET authority='sqlite' WHERE authority='indexeddb';",
        )
        .map_err(|e| e.to_string())?;
        Ok(Self {
            db,
            art: root.join("artwork-v1"),
            root,
        })
    }
    pub fn track(&self, id: &str) -> Result<TrackDto> {
        repo::get_track(&self.db, id)?.ok_or_else(|| "Track is no longer in the library".into())
    }
    fn update(&mut self, id: &str, f: impl FnOnce(&mut TrackDto)) -> Result<()> {
        let mut t = self.track(id)?;
        f(&mut t);
        t.updated_at = Some(repo::now_ms());
        repo::put_tracks(&mut self.db, &[t])
    }
    pub fn edit(&mut self, id: &str, title: &str, artist: &str, album: &str) -> Result<()> {
        self.update(id, |t| {
            t.title = title.trim().into();
            t.artist = artist.trim().into();
            t.album = album.trim().into();
            t.metadata_edited = Some(true)
        })
    }
    pub fn like(&mut self, id: &str) -> Result<()> {
        self.update(id, |t| t.is_liked = !t.is_liked)
    }
    pub fn played(&mut self, id: &str) -> Result<()> {
        self.update(id, |t| {
            t.play_count = t.play_count.saturating_add(1);
            t.last_played_at = Some(repo::now_ms());
            t.availability = "available".into();
            t.broken = None
        })
    }
    pub fn missing(&mut self, id: &str) -> Result<()> {
        self.update(id, |t| t.availability = "missing".into())
    }
    pub fn remove(&mut self, ids: &[String]) -> Result<()> {
        repo::delete_tracks(&mut self.db, &self.art, ids)
    }
    pub fn create_playlist(&mut self, name: &str) -> Result<String> {
        let now = repo::now_ms();
        let p = PlaylistDto {
            id: uuid::Uuid::new_v4().to_string(),
            name: name.trim().into(),
            created_at: now,
            updated_at: now,
            ..Default::default()
        };
        repo::put_playlist(&mut self.db, &p)?;
        Ok(p.id)
    }
    pub fn members(&mut self, id: &str, ids: Vec<String>) -> Result<()> {
        let mut p = repo::get_playlist(&self.db, id)?.ok_or("Playlist missing")?;
        let mut stmt = self
            .db
            .prepare_cached("SELECT 1 FROM tracks WHERE id=?")
            .map_err(|e| e.to_string())?;
        for key in &ids {
            if !stmt.exists([key]).map_err(|e| e.to_string())? {
                return Err("Playlist includes a removed track".into());
            }
        }
        drop(stmt);
        p.track_ids = ids;
        p.updated_at = repo::now_ms();
        repo::put_playlist(&mut self.db, &p)
    }
    pub fn save_session(&mut self, s: &Session) -> Result<()> {
        repo::put_pref_json(
            &mut self.db,
            "native-session",
            &serde_json::to_value(s).map_err(|e| e.to_string())?,
        )
    }
    pub fn session(&self) -> Result<Session> {
        let Some(value) = repo::get_pref_json(&self.db, "native-session")? else {
            return Ok(Session::default());
        };
        let mut s: Session = serde_json::from_value(value).map_err(|e| e.to_string())?;
        let mut stmt = self
            .db
            .prepare_cached("SELECT 1 FROM tracks WHERE id=?")
            .map_err(|e| e.to_string())?;
        let mut current = None;
        let ids = std::mem::take(&mut s.ids);
        for (i, id) in ids.into_iter().enumerate() {
            if stmt.exists([&id]).map_err(|e| e.to_string())? {
                if i == s.index {
                    current = Some(s.ids.len())
                }
                s.ids.push(id)
            }
        }
        if current.is_none() {
            s.position_ms = 0
        }
        s.index = current.unwrap_or(0);
        Ok(s)
    }
    // Source factories are cheap. Only the decoder worker touches media paths.
    pub fn input(&self, t: &TrackDto, remote: Option<Input>) -> Input {
        let extension = Path::new(&t.file_name)
            .extension()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned();
        let path = t.desktop_path.clone();
        let db = self.root.join("native.sqlite3");
        let id = t.id.clone();
        Input {
            extension,
            open: Arc::new(move || {
                if let Some(path) = &path {
                    if let Ok(file) = crate::artwork::validate_safe_audio_path(Path::new(path))
                        .and_then(|p| File::open(p).map_err(|e| e.to_string()))
                    {
                        return Ok(Box::new(file));
                    }
                }
                if let Some(blob) = Managed::open(&db, &id)? {
                    return Ok(Box::new(blob));
                }
                if let Some(r) = &remote {
                    return (r.open)();
                }
                Err(Failure::Missing)
            }),
        }
    }
}

// Read managed copies with SQLite incremental I/O. A source never owns the
// complete audio blob or a write connection to the library.
pub fn managed(
    path: &Path,
    id: &str,
) -> std::result::Result<Box<dyn symphonia::core::io::MediaSource>, Failure> {
    Ok(Box::new(Managed::open(path, id)?.ok_or(Failure::Missing)?))
}
struct Managed {
    db: Mutex<Connection>,
    row: i64,
    len: u64,
    pos: u64,
}
impl Managed {
    fn open(path: &Path, id: &str) -> std::result::Result<Option<Self>, Failure> {
        use rusqlite::OptionalExtension;
        let db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)
            .map_err(|_| Failure::Missing)?;
        db.execute_batch("BEGIN").map_err(|_| Failure::Missing)?;
        let row: Option<(i64, u64)> = db
            .query_row(
                "SELECT rowid,length(bytes) FROM audio_blobs WHERE track_id=?",
                [id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .map_err(|_| Failure::Missing)?;
        Ok(row.map(|(row, len)| Self {
            db: Mutex::new(db),
            row,
            len,
            pos: 0,
        }))
    }
}
impl Read for Managed {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if self.pos >= self.len {
            return Ok(0);
        }
        let db = self
            .db
            .get_mut()
            .map_err(|_| io::Error::other("Audio reader unavailable"))?;
        let mut reader = db
            .blob_open(
                rusqlite::DatabaseName::Main,
                "audio_blobs",
                "bytes",
                self.row,
                true,
            )
            .map_err(io::Error::other)?;
        reader.seek(SeekFrom::Start(self.pos))?;
        let n = reader.read(buf)?;
        self.pos += n as u64;
        Ok(n)
    }
}
impl Seek for Managed {
    fn seek(&mut self, from: SeekFrom) -> io::Result<u64> {
        self.pos = match from {
            SeekFrom::Start(p) => Some(p),
            SeekFrom::End(n) => self.len.checked_add_signed(n),
            SeekFrom::Current(n) => self.pos.checked_add_signed(n),
        }
        .ok_or(io::ErrorKind::InvalidInput)?;
        Ok(self.pos)
    }
}
impl symphonia::core::io::MediaSource for Managed {
    fn is_seekable(&self) -> bool {
        true
    }
    fn byte_len(&self) -> Option<u64> {
        Some(self.len)
    }
}

type Task = Box<dyn FnOnce(&mut Library) -> Result<()> + Send>;
pub struct Worker {
    tx: Option<SyncSender<Task>>,
    pub errors: Receiver<String>,
    thread: Option<thread::JoinHandle<()>>,
}
impl Worker {
    pub fn start(root: PathBuf) -> Result<Self> {
        let (tx, rx) = mpsc::sync_channel::<Task>(32);
        let (send, errors) = mpsc::sync_channel(16);
        let (ready, opened) = mpsc::sync_channel(1);
        let thread = thread::spawn(move || {
            let mut lib = match Library::open(&root) {
                Ok(lib) => lib,
                Err(e) => {
                    let _ = ready.send(Err(e));
                    return;
                }
            };
            if ready.send(Ok(())).is_err() {
                return;
            }
            for job in rx {
                if let Err(e) = job(&mut lib) {
                    if let Err(e) = send.try_send(e) {
                        eprintln!("Library worker: {}", e)
                    }
                }
            }
        });
        opened.recv().map_err(|e| e.to_string())??;
        Ok(Self {
            tx: Some(tx),
            errors,
            thread: Some(thread),
        })
    }
    /// Only after the UI loop stops. Queue behind pending writes and report
    /// the actual SQLite result even when nobody is polling worker errors.
    pub fn save_on_shutdown(&self, session: Session) -> Result<()> {
        let (done, result) = mpsc::sync_channel(1);
        self.tx
            .as_ref()
            .ok_or("Library closed")?
            .send(Box::new(move |lib| {
                let _ = done.send(lib.save_session(&session));
                Ok(())
            }))
            .map_err(|_| "Library closed before final save")?;
        result
            .recv()
            .map_err(|_| "Library stopped during final save")?
    }

    pub fn submit(
        &self,
        task: impl FnOnce(&mut Library) -> Result<()> + Send + 'static,
    ) -> Result<()> {
        self.tx
            .as_ref()
            .ok_or("Library closed")?
            .try_send(Box::new(task))
            .map_err(|e| e.to_string())
    }
}
impl Drop for Worker {
    fn drop(&mut self) {
        self.tx.take();
        if let Some(handle) = self.thread.take() {
            if handle.join().is_err() {
                eprintln!("Library thread stopped unexpectedly")
            }
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use crate::persistence::models::AudioMigrationEntryDto;
    use std::io::{Read, Seek, SeekFrom};
    #[test]
    fn edited_library_and_checkpoint_survive_reopen() {
        let root = tempfile::tempdir().unwrap();
        let mut lib = Library::open(root.path()).unwrap();
        let track = TrackDto {
            id: "a".into(),
            title: "name".into(),
            file_name: "a.mp3".into(),
            availability: "available".into(),
            access_mode: "stored-copy".into(),
            ..Default::default()
        };
        repo::put_track_with_files(
            &mut lib.db,
            &lib.art,
            &track,
            None,
            Some(&AudioMigrationEntryDto {
                track_id: "a".into(),
                mime_type: "audio/mpeg".into(),
                bytes: vec![42; 70001],
                sha256: None,
            }),
            false,
        )
        .unwrap();
        lib.edit("a", "Revised", "東京", "2026").unwrap();
        lib.like("a").unwrap();
        lib.played("a").unwrap();
        let p = lib.create_playlist("Morning").unwrap();
        lib.members(&p, vec!["a".into()]).unwrap();
        assert!(lib.members(&p, vec!["gone".into()]).is_err());
        lib.save_session(&Session {
            ids: vec!["gone".into(), "a".into()],
            index: 1,
            position_ms: 9876,
            ..Default::default()
        })
        .unwrap();
        drop(lib);
        let mut lib = Library::open(root.path()).unwrap();
        let t = lib.track("a").unwrap();
        assert!(t.is_liked && t.play_count == 1 && t.title == "Revised");
        let s = lib.session().unwrap();
        assert_eq!(
            (s.index, s.position_ms, s.ids),
            (0, 9876, vec!["a".to_owned()])
        );
        let input = lib.input(&t, None);
        let mut reader = (input.open)().unwrap();
        reader.seek(SeekFrom::End(-4)).unwrap();
        let mut b = [0; 10];
        assert_eq!(reader.read(&mut b).unwrap(), 4);
        assert_eq!(b[0], 42);
        drop(reader);
        lib.remove(&["a".into()]).unwrap();
        assert!(
            repo::get_playlist(&lib.db, &p)
                .unwrap()
                .unwrap()
                .track_ids
                .is_empty()
        );
        assert_eq!(lib.session().unwrap().position_ms, 0);
    }
    #[test]
    fn final_save_observes_prior_writes_and_reports_storage_errors() {
        let root = tempfile::tempdir().unwrap();
        let worker = Worker::start(root.path().into()).unwrap();
        worker
            .submit(|lib| lib.save_session(&Session::default()))
            .unwrap();
        worker
            .save_on_shutdown(Session {
                volume: Some(0.25),
                ..Session::default()
            })
            .unwrap();
        let lib = Library::open(root.path()).unwrap();
        assert_eq!(lib.session().unwrap().volume, Some(0.25));
        worker
            .submit(|lib| {
                lib.db
                    .execute_batch("PRAGMA query_only=ON")
                    .map_err(|e| e.to_string())
            })
            .unwrap();
        assert!(worker.save_on_shutdown(Session::default()).is_err());
        assert_eq!(lib.session().unwrap().volume, Some(0.25));
    }

    #[test]
    fn bounded_worker_flushes_before_close() {
        let root = tempfile::tempdir().unwrap();
        let worker = Worker::start(root.path().into()).unwrap();
        worker
            .submit(|lib| {
                lib.create_playlist("one")?;
                Ok(())
            })
            .unwrap();
        drop(worker);
        let lib = Library::open(root.path()).unwrap();
        assert_eq!(repo::list_playlists(&lib.db).unwrap().len(), 1);
    }
}
