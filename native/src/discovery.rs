//! The DB worker prepares immutable queries. Only the UI can accept a
//! completion, and the DB rechecks the snapshot before attaching anything.
use crate::Reply;
use gmusic_probe::{
    artwork::ArtworkEngine,
    lyrics::LyricsEngine,
    media::{CoverLookup, LyricsLookup},
};
use std::{path::PathBuf, sync::mpsc::Sender, time::Duration};
use tokio::sync::{mpsc, watch};

pub type CoverJobs = mpsc::Sender<(String, CoverLookup)>;
#[derive(Clone)]
struct LyricJob {
    id: String,
    lookup: Result<LyricsLookup, String>,
    search: Option<(String, String)>,
}

#[derive(Clone)]
pub struct LyricJobs(watch::Sender<(u64, Option<LyricJob>)>);

impl LyricJobs {
    pub fn reset(&self) -> u64 {
        self.0.send_modify(|(generation, job)| {
            *generation += 1;
            *job = None;
        });
        self.generation()
    }

    pub fn generation(&self) -> u64 {
        self.0.borrow().0
    }

    pub fn submit(
        &self,
        generation: u64,
        id: String,
        lookup: Result<LyricsLookup, String>,
        search: Option<(String, String)>,
    ) {
        self.0.send_if_modified(move |slot| {
            if slot.0 != generation {
                return false;
            }
            slot.1 = Some(LyricJob { id, lookup, search });
            true
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn superseded_database_preparation_cannot_replace_the_new_request() {
        let (sender, current) = watch::channel((0, None));
        let jobs = LyricJobs(sender);
        let automatic = jobs.reset();
        let edited = jobs.reset();
        let fields = Some(("Edited title".into(), "Artist".into()));
        jobs.submit(edited, "a".into(), Err("test".into()), fields.clone());
        jobs.submit(automatic, "a".into(), Err("late".into()), None);
        assert_eq!(current.borrow().1.as_ref().unwrap().search, fields);
        jobs.reset();
        jobs.submit(edited, "a".into(), Err("late".into()), None);
        assert!(current.borrow().1.is_none());
    }
}

pub struct Discovery {
    stop: Option<tokio::sync::oneshot::Sender<()>>,
    worker: Option<std::thread::JoinHandle<()>>,
    pub covers: CoverJobs,
    pub lyrics: LyricJobs,
    pub art_enabled: watch::Sender<bool>,
}

impl Discovery {
    pub fn start(root: PathBuf, replies: Sender<Reply>) -> Result<Self, String> {
        let (covers, jobs) = mpsc::channel(24);
        let (lyrics, current) = watch::channel((0, None));
        let (art_enabled, enabled) = watch::channel(false);
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .map_err(|e| e.to_string())?;
        let (stop, stopped) = tokio::sync::oneshot::channel();
        let worker = std::thread::Builder::new()
            .name("media discovery".into())
            .spawn(move || {
                runtime.block_on(async {
                    let work = async {
                        tokio::join!(
                            covers_loop(&root, &replies, jobs, enabled),
                            lyrics_loop(&root, &replies, current)
                        );
                    };
                    tokio::select! {
                        _ = stopped => {},
                        _ = work => {},
                    }
                });
                runtime.shutdown_background();
            })
            .map_err(|e| e.to_string())?;
        Ok(Self {
            stop: Some(stop),
            worker: Some(worker),
            covers,
            lyrics: LyricJobs(lyrics),
            art_enabled,
        })
    }
}

impl Drop for Discovery {
    fn drop(&mut self) {
        // Database jobs can still hold senders, so channel closure alone
        // cannot cancel an in-flight provider lookup during shutdown.
        self.stop.take();
        if let Some(worker) = self.worker.take()
            && worker.join().is_err()
        {
            eprintln!("Media discovery stopped unexpectedly");
        }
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
    mut current: watch::Receiver<(u64, Option<LyricJob>)>,
) {
    let mut engine = None;
    while current.changed().await.is_ok() {
        let (generation, job) = current.borrow_and_update().clone();
        let Some(LyricJob {
            id,
            lookup: prepared,
            search,
        }) = job
        else {
            continue;
        };
        let lookup = async {
            let query = prepared?;
            let client = engine
                .get_or_insert_with(LyricsEngine::new)
                .as_ref()
                .map_err(Clone::clone)?;
            if search.is_none() {
                tokio::time::sleep(Duration::from_millis(250)).await;
            }
            query
                .find(client, root, search, &|message| {
                    let _ = replies.send(Reply::LyricsProgress(generation, message));
                })
                .await
        };
        tokio::select! {
            result = lookup => {
                if replies.send(Reply::Lyrics(generation, id, result.map(Box::new))).is_err() { break; }
            }
            changed = current.changed() => {
                if changed.is_err() { break; }
                current.mark_changed();
            }
        }
    }
}
