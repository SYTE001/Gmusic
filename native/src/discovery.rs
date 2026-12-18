//! The DB worker prepares immutable queries. Only the UI can accept a
//! completion, and the DB rechecks the snapshot before attaching anything.
use crate::Reply;
use gmusic_probe::{
    artwork::ArtworkEngine,
    lyrics::{LyricsEngine, providers::PROVIDERS},
    media::{CoverLookup, LyricsLookup},
};
use std::{path::PathBuf, sync::mpsc::Sender, time::Duration};
use tokio::sync::{mpsc, watch};

pub type CoverJobs = mpsc::Sender<(String, CoverLookup)>;
type LyricJob = Option<(String, LyricsLookup)>;

pub struct Discovery {
    pub covers: CoverJobs,
    pub lyrics: watch::Sender<LyricJob>,
    pub art_enabled: watch::Sender<bool>,
}

impl Discovery {
    pub fn start(root: PathBuf, replies: Sender<Reply>) -> Result<Self, String> {
        let (covers, jobs) = mpsc::channel(24);
        let (lyrics, current) = watch::channel(None);
        let (art_enabled, enabled) = watch::channel(false);
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .map_err(|e| e.to_string())?;
        std::thread::Builder::new()
            .name("media discovery".into())
            .spawn(move || {
                runtime.block_on(async {
                    tokio::join!(
                        covers_loop(&root, &replies, jobs, enabled),
                        lyrics_loop(&root, &replies, current)
                    );
                });
            })
            .map_err(|e| e.to_string())?;
        Ok(Self {
            covers,
            lyrics,
            art_enabled,
        })
    }
}

async fn covers_loop(
    root: &std::path::Path,
    replies: &Sender<Reply>,
    mut jobs: mpsc::Receiver<(String, CoverLookup)>,
    mut enabled: watch::Receiver<bool>,
) {
    let mut engine = None;
    while let Some((id, query)) = jobs.recv().await {
        if !*enabled.borrow_and_update() {
            continue;
        }
        let lookup = async {
            let client = engine
                .get_or_insert_with(ArtworkEngine::new)
                .as_ref()
                .map_err(Clone::clone)?;
            tokio::time::timeout(Duration::from_secs(25), query.missing(client, root))
                .await
                .unwrap_or_else(|_| Err("Cover lookup timed out.".into()))
        };
        tokio::select! {
            result = lookup => {
                if replies.send(Reply::Cover(id, result.map(Box::new))).is_err() { break; }
            }
            _ = enabled.changed() => continue,
        }
    }
}

async fn lyrics_loop(
    root: &std::path::Path,
    replies: &Sender<Reply>,
    mut current: watch::Receiver<LyricJob>,
) {
    let mut engine = None;
    while current.changed().await.is_ok() {
        let Some((id, query)) = current.borrow_and_update().clone() else {
            continue;
        };
        let lookup = async {
            // Debounce fast skips without holding the library connection.
            tokio::time::sleep(Duration::from_millis(250)).await;
            let client = engine
                .get_or_insert_with(LyricsEngine::new)
                .as_ref()
                .map_err(Clone::clone)?;
            let providers = PROVIDERS.iter().map(|s| s.to_string()).collect();
            query.discover(client, root, providers, false, false).await
        };
        tokio::select! {
            result = lookup => {
                if replies.send(Reply::Lyrics(id, result.map(Box::new))).is_err() { break; }
            }
            changed = current.changed() => {
                if changed.is_err() { break; }
                current.mark_changed();
            }
        }
    }
}
