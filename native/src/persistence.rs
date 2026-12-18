// Adapted from the v1 Rust engine. The caller supplies paths instead of a Tauri handle.
use rusqlite::Connection;

use std::path::PathBuf;
use std::sync::{Arc, Mutex};


#[rustfmt::skip]
#[path = "../../src-tauri/src/persistence/models.rs"]
pub mod models;
#[rustfmt::skip]
#[path = "../../src-tauri/src/persistence/repository.rs"]
pub mod repository;
#[rustfmt::skip]
#[path = "../../src-tauri/src/persistence/schema.rs"]
pub mod schema;

#[cfg(test)]
#[rustfmt::skip]
#[path = "../../src-tauri/src/persistence/tests.rs"]
mod tests;

#[derive(Clone, Default)]
pub struct PersistenceEngine {
    conn: Arc<Mutex<Option<(PathBuf, Connection)>>>,
}

impl PersistenceEngine {
    pub fn new() -> Result<Self, String> {
        Ok(Self {
            conn: Arc::new(Mutex::new(None)),
        })
    }

    pub async fn with_conn<F, R>(&self, db_path: PathBuf, f: F) -> Result<R, String>
    where
        F: FnOnce(&mut Connection) -> Result<R, String> + Send + 'static,
        R: Send + 'static,
    {
        let conn_arc = self.conn.clone();
        tokio::task::spawn_blocking(move || {
            let mut guard = conn_arc
                .lock()
                .map_err(|_| "SQLite connection lock poisoned.".to_string())?;
            let needs_open = match guard.as_ref() {
                Some((open_path, _)) => open_path != &db_path,
                None => true,
            };
            if needs_open {
                let opened = repository::open_and_initialize_db(&db_path)?;
                *guard = Some((db_path, opened));
            }
            let (_, conn) = guard.as_mut().expect("connection initialized");
            f(conn)
        })
        .await
        .map_err(|e| format!("SQLite task execution error: {e}"))?
    }
}
