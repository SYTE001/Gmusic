//! The DB worker prepares immutable queries. Only the UI can accept a
//! completion, and the DB rechecks the snapshot before attaching anything.
use crate::Reply;
use gmusic_probe::{
    artwork::{ArtworkEngine, recording::metadata},
    lyrics::LyricsEngine,
    media::{CoverLookup, LyricsLookup},
    persistence::models::TrackDto,
};
use std::{path::PathBuf, sync::mpsc::Sender, time::Duration};
use tokio::sync::{mpsc, watch};

pub enum CoverKind {
    Automatic,
    Recovery(Box<crate::operations::Recovery>),
    Refresh,
    Selected,
}
impl CoverKind {
    pub fn explicit(&self) -> bool {
        matches!(self, Self::Refresh | Self::Selected)
    }
}
pub type CoverJob = (
    String,
    CoverLookup,
    CoverKind,
    Option<gmusic_probe::artwork::recording::Candidate>,
);
pub type CoverJobs = mpsc::Sender<CoverJob>;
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
    resume: Option<tokio::sync::oneshot::Sender<()>>,
    stop: Option<tokio::sync::oneshot::Sender<()>>,
    worker: Option<std::thread::JoinHandle<()>>,
    pub covers: CoverJobs,
    pub metadata: mpsc::Sender<Vec<TrackDto>>,
    pub lyrics: LyricJobs,
    pub art_enabled: watch::Sender<bool>,
}

impl Discovery {
    pub fn resume(&mut self) {
        if let Some(tx) = self.resume.take() {
            let _ = tx.send(());
        }
    }
    pub fn start(root: PathBuf, replies: Sender<Reply>) -> Result<Self, String> {
        let (metadata, batches) = mpsc::channel(1);
        let (covers, jobs) = mpsc::channel(24);
        let (lyrics, current) = watch::channel((0, None));
        let (art_enabled, enabled) = watch::channel(false);
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .map_err(|e| e.to_string())?;
        let (resume, resuming) = tokio::sync::oneshot::channel();
        let (stop, stopped) = tokio::sync::oneshot::channel();
        let worker = std::thread::Builder::new()
            .name("media discovery".into())
            .spawn(move || {
                runtime.block_on(async {
                    let work = async {
                        // Local database reads and cover decoding continue behind
                        // the intro. Provider work waits until the first reveal.
                        if resuming.await.is_err() {
                            return;
                        }
                        tokio::join!(
                            covers_loop(&root, &replies, jobs, enabled, batches),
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
            resume: Some(resume),
            stop: Some(stop),
            worker: Some(worker),
            covers,
            metadata,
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
    mut jobs: mpsc::Receiver<CoverJob>,
    mut enabled: watch::Receiver<bool>,
    mut batches: mpsc::Receiver<Vec<TrackDto>>,
) {
    let mut engine = None;
    let mut pending = Vec::new();
    let mut changes = Vec::new();
    loop {
        // Give visible artwork priority. Yield between recordings and share
        // the same rate limits and recent search results with artwork jobs.
        let (id, query, kind, choice) = tokio::select! {
            biased;
            job=jobs.recv()=>match job{Some(job)=>job,None=>break},
            batch=batches.recv(),if pending.is_empty()=>{
                let Some(batch)=batch else{break};
                pending=batch;
                continue;
            }
            _=tokio::time::sleep(Duration::from_millis(250)),if !pending.is_empty()=>{
                let t=pending.pop().unwrap();
                let client=if *enabled.borrow_and_update(){
                    engine.get_or_insert_with(ArtworkEngine::new).as_ref().ok()
                }else{None};
                let change=tokio::select!{
                    result=metadata::discover(client,root,t.clone())=>result,
                    _=enabled.changed()=>{pending.push(t);continue}
                };
                changes.push(change);
                if pending.is_empty() && replies.send(Reply::Metadata(std::mem::take(&mut changes))).is_err(){break}
                continue;
            }
        };
        let explicit = kind.explicit();
        let refresh = matches!(kind, CoverKind::Refresh);
        let retry = matches!(kind, CoverKind::Recovery(_));
        let lookup = async {
            let client = engine
                .get_or_insert_with(ArtworkEngine::new)
                .as_ref()
                .map_err(Clone::clone)?;
            tokio::time::timeout(
                Duration::from_secs(30),
                query.resolve(client, root, retry, refresh, choice),
            )
            .await
            .unwrap_or_else(|_| Err("Cover lookup timed out.".into()))
        };
        let result = if explicit {
            lookup.await
        } else if !*enabled.borrow_and_update() {
            Err("Artwork lookup disabled.".into())
        } else {
            tokio::select! {
                result=lookup=>result,
                _=enabled.changed()=>Err("Artwork lookup stopped.".into()),
            }
        };
        if replies
            .send(Reply::Cover(id, kind, result.map(Box::new)))
            .is_err()
        {
            break;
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
