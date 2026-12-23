//! Playback and queue ownership stay off the UI and database threads.
use gmusic_probe::{
    audio::{Event, Failure, Input, Playback, State},
    library::Session,
    queue::Repeat,
};
use std::{
    collections::HashMap,
    sync::mpsc::{self, Receiver, RecvTimeoutError, Sender, SyncSender},
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};

pub enum Cmd {
    Sources(HashMap<String, Input>),
    Restore(Session),
    Start(Vec<String>, usize),
    Jump(usize),
    Toggle,
    Next,
    Previous,
    Seek(u64),
    Gain(f32),
    Mute,
    Shuffle,
    Repeat,
    Sleep(i32),
    PlayNext(String),
    Append(String),
    AppendAll(Vec<String>),
    Move(usize, usize),
    Remove(usize),
    ClearUpcoming,
    Stop,
}

pub enum Update {
    Restored,
    Tick(Tick),
    Queue(Vec<String>, usize),
    Save(Session),
    Played(String),
    Error(String, Failure),
}

#[derive(Debug, Clone, PartialEq)]
pub struct Tick {
    pub id: String,
    pub state: State,
    pub position: u64,
    pub media: Option<gmusic_probe::audio::MediaPosition>,
    pub discontinuity: u64,
    pub duration: u64,
    pub playing: bool,
    pub volume: f32,
    pub muted: bool,
    pub shuffle: bool,
    pub repeat: Repeat,
    pub sleep: i32,
}

pub struct Transport {
    commands: SyncSender<Cmd>,
    pub updates: Receiver<Update>,
    worker: Option<JoinHandle<Session>>,
}

impl Transport {
    pub fn new() -> Self {
        let (commands, rx) = mpsc::sync_channel(128);
        let (tx, updates) = mpsc::channel();
        let worker = thread::spawn(move || Controller::default().run(rx, tx));
        Self {
            commands,
            updates,
            worker: Some(worker),
        }
    }
    pub fn send(&self, cmd: Cmd) -> Result<(), String> {
        self.commands.try_send(cmd).map_err(|e| match e {
            mpsc::TrySendError::Full(_) => "Playback busy. Try again.".into(),
            mpsc::TrySendError::Disconnected(_) => "Playback controller stopped.".into(),
        })
    }
    pub fn finish(&mut self) -> Option<Session> {
        let worker = self.worker.take()?;
        let _ = self.commands.send(Cmd::Stop);
        worker.join().ok()
    }
}

#[derive(Default)]
struct Controller {
    discontinuity: u64,
    player: Playback,
    // Restoring a session does not open a device, file or network connection.
    parked: Option<Duration>,
    counted: bool,
    offset: Duration,
    save_due: Option<Instant>,
}

fn ms(time: Duration) -> u64 {
    time.as_millis().min(u64::MAX as u128) as u64
}

impl Controller {
    fn position(&self) -> Duration {
        self.parked.unwrap_or_else(|| self.player.position())
    }
    fn session(&self) -> Session {
        let p = &self.player;
        Session {
            ids: p.queue.ids.clone(),
            index: p.queue.index,
            position_ms: ms(self.position()),
            repeat: match p.queue.repeat {
                Repeat::Off => "off",
                Repeat::All => "all",
                Repeat::One => "one",
            }
            .into(),
            shuffle: p.queue.shuffled,
            volume: Some(p.volume),
            muted: p.muted,
        }
    }
    fn tick(&self) -> Tick {
        let p = &self.player;
        let sleep = if p.sleep_after_track {
            -1
        } else {
            p.sleep_until.map_or(0, |until| {
                until
                    .saturating_duration_since(Instant::now())
                    .as_millis()
                    .div_ceil(60000) as i32
            })
        };
        Tick {
            id: p.queue.current().unwrap_or_default().to_owned(),
            state: if self.parked.is_some() {
                State::Paused
            } else {
                p.state()
            },
            position: ms(self.position()),
            media: p.media_position(),
            discontinuity: self.discontinuity,
            duration: p.duration.map_or(0, ms),
            playing: p.wants_play(),
            volume: p.volume,
            muted: p.muted,
            shuffle: p.queue.shuffled,
            repeat: p.queue.repeat,
            sleep,
        }
    }
    // An offset can jump on seek. Only the audio engine consuming PCM
    // beyond the requested offset counts as playing this queue occurrence.
    fn consumed_frames(&mut self, position: Duration) -> bool {
        if self.counted || position <= self.offset {
            return false;
        }
        self.counted = true;
        true
    }

    fn reset_history(&mut self) {
        self.counted = false;
        self.offset = Duration::ZERO;
        self.parked = None;
    }

    // A saved queue is already in playback order. Appending it in order
    // also rebuilds the occurrence map used by the queue's shuffle edits.
    fn restore_order(&mut self, ids: Vec<String>, index: usize, shuffle: bool) {
        let q = &mut self.player.queue;
        q.start(Vec::new(), 0);
        q.set_shuffle(shuffle);
        for id in ids {
            q.append(id);
        }
        q.index = index.min(q.ids.len().saturating_sub(1));
    }

    fn replace_current(&mut self) {
        self.reset_history();
        if self.player.wants_play() && self.player.queue.current().is_some() {
            self.player.seek(Duration::ZERO);
        } else {
            self.player.unload();
            self.parked = self.player.queue.current().map(|_| Duration::ZERO);
        }
    }

    fn purge_missing(&mut self) -> bool {
        let p = &mut self.player;
        let q = &mut p.queue;
        if q.ids.iter().all(|id| p.sources.contains_key(id)) {
            return false;
        }
        let removed = q.current().is_some_and(|id| !p.sources.contains_key(id));
        let index = q.ids[..q.index]
            .iter()
            .filter(|id| p.sources.contains_key(*id))
            .count();
        let mut ids = std::mem::take(&mut q.ids);
        ids.retain(|id| p.sources.contains_key(id));
        let shuffle = q.shuffled;
        self.restore_order(ids, index, shuffle);
        if removed {
            self.replace_current();
        }
        true
    }

    /// Returns true only for changes that require publishing the queue model.
    fn command(&mut self, cmd: Cmd) -> bool {
        if matches!(
            cmd,
            Cmd::Seek(_)
                | Cmd::Restore(_)
                | Cmd::Start(..)
                | Cmd::Jump(_)
                | Cmd::Next
                | Cmd::Previous
        ) {
            self.discontinuity = self.discontinuity.wrapping_add(1);
        }
        let publish = !matches!(
            cmd,
            Cmd::Gain(_) | Cmd::Mute | Cmd::Toggle | Cmd::Seek(_) | Cmd::Repeat
        );
        match cmd {
            Cmd::Sources(sources) => {
                self.player.sources = sources;
                if !self.purge_missing() {
                    return false;
                }
            }
            Cmd::Restore(s) => {
                self.player.unload();
                self.reset_history();
                self.player.set_gain(s.volume.unwrap_or(0.9), s.muted);
                self.player.queue.repeat = match s.repeat.as_str() {
                    "all" => Repeat::All,
                    "one" => Repeat::One,
                    _ => Repeat::Off,
                };
                self.restore_order(s.ids, s.index, s.shuffle);
                self.parked = self
                    .player
                    .queue
                    .current()
                    .map(|_| Duration::from_millis(s.position_ms));
                if !self.player.sources.is_empty() {
                    self.purge_missing();
                }
                return true;
            }
            Cmd::Start(ids, index) => {
                self.reset_history();
                self.player.start(ids, index, true);
            }
            Cmd::Jump(index) => {
                if index >= self.player.queue.ids.len() {
                    return false;
                }
                self.reset_history();
                self.player.unload();
                self.player.queue.index = index;
                self.player.play();
            }
            Cmd::Toggle => {
                if self.player.wants_play() {
                    self.player.pause();
                } else if self.player.queue.current().is_some() {
                    if let Some(pos) = self.parked.take() {
                        self.player.seek(pos);
                        self.offset = self.player.position();
                    } else if self.player.state() == State::Ended {
                        self.reset_history();
                    }
                    self.player.play();
                }
            }
            Cmd::Next => {
                self.reset_history();
                self.player.next_track();
            }
            Cmd::Previous => {
                if self.position() > Duration::from_secs(3)
                    || (self.player.queue.index == 0
                        && (self.player.queue.repeat != Repeat::All
                            || self.player.queue.ids.len() == 1))
                {
                    return self.command(Cmd::Seek(0));
                }
                self.reset_history();
                self.player.previous();
            }
            Cmd::Seek(value) => {
                if self.player.queue.current().is_none() {
                    return false;
                }
                let pos = Duration::from_millis(value);
                if self.parked.is_some() {
                    self.parked = Some(pos);
                } else {
                    self.player.seek(pos);
                    self.offset = self.player.position();
                }
            }
            Cmd::Gain(value) => self
                .player
                .set_gain(value, self.player.muted && value <= 0.),
            Cmd::Mute => self.player.toggle_mute(),
            Cmd::Shuffle => self.player.queue.set_shuffle(!self.player.queue.shuffled),
            Cmd::Repeat => {
                self.player.queue.repeat = match self.player.queue.repeat {
                    Repeat::Off => Repeat::All,
                    Repeat::All => Repeat::One,
                    Repeat::One => Repeat::Off,
                };
            }
            Cmd::Sleep(minutes) => {
                self.player.sleep_after_track = minutes == -1;
                self.player.sleep_until = (minutes > 0)
                    .then(|| Instant::now().checked_add(Duration::from_secs(minutes as u64 * 60)))
                    .flatten();
                return false;
            }
            Cmd::PlayNext(id) | Cmd::Append(id) if self.player.queue.current().is_none() => {
                return self.command(Cmd::Start(vec![id], 0));
            }
            Cmd::PlayNext(id) => self.player.queue.play_next(id),
            Cmd::Append(id) => self.player.queue.append(id),
            Cmd::AppendAll(ids) => {
                if self.player.queue.current().is_none() {
                    return self.command(Cmd::Start(ids, 0));
                }
                for id in ids {
                    self.player.queue.append(id)
                }
            }
            Cmd::Move(from, to) => self.player.queue.move_item(from, to),
            Cmd::Remove(index) => {
                if index >= self.player.queue.ids.len() {
                    return false;
                }
                let current = self.player.queue.index == index;
                self.player.queue.remove(index);
                if current {
                    self.replace_current();
                }
            }
            Cmd::ClearUpcoming => {
                let q = &mut self.player.queue;
                if q.index + 1 >= q.ids.len() {
                    return false;
                }
                q.ids.truncate(q.index + 1);
                let (ids, index, shuffle) = (std::mem::take(&mut q.ids), q.index, q.shuffled);
                self.restore_order(ids, index, shuffle);
            }
            Cmd::Stop => return false,
        }
        self.save_due = Some(Instant::now() + Duration::from_millis(400));
        publish
    }

    fn wait(&self) -> Option<Duration> {
        let now = Instant::now();
        let mut wait = self.save_due.map(|d| d.saturating_duration_since(now));
        if self.player.wants_play() || self.player.state() == State::Loading {
            let frame = Duration::from_millis(40);
            wait = Some(wait.map_or(frame, |w| w.min(frame)));
        }
        if let Some(end) = self.player.sleep_until {
            let remaining = end.saturating_duration_since(now);
            let next = remaining.saturating_sub(Duration::from_secs(
                remaining.as_secs().saturating_sub(1) / 60 * 60,
            ));
            wait = Some(wait.map_or(next, |w| w.min(next)));
        }
        wait
    }

    fn run(mut self, commands: Receiver<Cmd>, tx: Sender<Update>) -> Session {
        let mut last: Option<Tick> = None;
        let mut checkpoint = Instant::now();
        loop {
            let cmd = match self.wait() {
                Some(timeout) => match commands.recv_timeout(timeout) {
                    Ok(cmd) => Some(cmd),
                    Err(RecvTimeoutError::Timeout) => None,
                    Err(RecvTimeoutError::Disconnected) => break,
                },
                None => match commands.recv() {
                    Ok(cmd) => Some(cmd),
                    Err(_) => break,
                },
            };
            // Account for audio played since the previous tick before
            // a manual transition (or shutdown) replaces the stream.
            if self.player.state() != State::Ended && self.consumed_frames(self.player.position()) {
                if let Some(id) = self.player.queue.current() {
                    let _ = tx.send(Update::Played(id.to_owned()));
                }
            }
            if matches!(cmd, Some(Cmd::Stop)) {
                break;
            }
            let restoring = matches!(cmd, Some(Cmd::Restore(_)));
            let mut publish = cmd.is_some_and(|cmd| self.command(cmd));
            if restoring && tx.send(Update::Restored).is_err() {
                break;
            }
            let p = &self.player;
            let index = p.queue.index;
            let playing = p.wants_play();
            if let Some(event) = self.player.poll() {
                match event {
                    Event::Error(error) => {
                        // Failure skips only change the queue index. Read the original
                        // ID here so normal polls need no defensive string copy.
                        let before = self
                            .player
                            .queue
                            .ids
                            .get(index)
                            .cloned()
                            .unwrap_or_default();
                        let _ = tx.send(Update::Error(before, error));
                        if index != self.player.queue.index {
                            self.reset_history();
                            publish = true;
                        }
                    }
                    Event::Ended(_) => {
                        self.reset_history();
                        publish |= index != self.player.queue.index;
                    }
                }
                self.save_due = Some(Instant::now());
            }
            if playing && !self.player.wants_play() {
                self.save_due = Some(Instant::now());
            }
            if publish
                && tx
                    .send(Update::Queue(
                        self.player.queue.ids.clone(),
                        self.player.queue.index,
                    ))
                    .is_err()
            {
                break;
            }
            let mut tick = self.tick();
            if let Some(old) = &last
                && old.id == tick.id
                && tick.duration == 0
                && matches!(tick.state, State::Ended | State::Loading)
            {
                tick.duration = old.duration;
            }
            if last.as_ref() != Some(&tick) {
                if tx.send(Update::Tick(tick.clone())).is_err() {
                    break;
                }
                last = Some(tick);
            }
            if self.save_due.is_some_and(|d| d <= Instant::now())
                || (self.player.wants_play() && checkpoint.elapsed() >= Duration::from_secs(15))
            {
                if tx.send(Update::Save(self.session())).is_err() {
                    break;
                }
                checkpoint = Instant::now();
                self.save_due = None;
            }
        }
        self.player.pause();
        self.session()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn session() -> Session {
        Session {
            ids: ["a", "b", "c", "b"].map(String::from).to_vec(),
            index: 1,
            position_ms: 4321,
            shuffle: true,
            repeat: "all".into(),
            volume: Some(0.35),
            muted: true,
        }
    }
    fn sources(ids: &[&str]) -> HashMap<String, Input> {
        ids.iter()
            .map(|id| {
                (
                    (*id).to_owned(),
                    Input {
                        extension: "wav".into(),
                        open: std::sync::Arc::new(|| Err(Failure::Missing)),
                    },
                )
            })
            .collect()
    }
    #[test]
    fn album_append_preserves_playing_occurrence_and_order() {
        let mut t = Transport::new();
        t.send(Cmd::Restore(session())).unwrap();
        t.send(Cmd::AppendAll(vec!["one".into(), "two".into()]))
            .unwrap();
        let saved = t.finish().unwrap();
        assert_eq!(saved.index, 1);
        assert_eq!(saved.position_ms, 4321);
        assert_eq!(saved.ids, ["a", "b", "c", "b", "one", "two"]);
    }

    #[test]
    fn restoring_never_opens_media_or_scrambles_the_saved_order() {
        let mut t = Transport::new();
        t.send(Cmd::Sources(sources(&["a", "b", "c"]))).unwrap();
        t.send(Cmd::Restore(session())).unwrap();
        let saved = t.finish().unwrap();
        assert_eq!(saved.ids, ["a", "b", "c", "b"]);
        assert_eq!((saved.index, saved.position_ms), (1, 4321));
        assert!(saved.shuffle && saved.muted);
        assert_eq!(saved.volume, Some(0.35));
        assert_eq!(saved.repeat, "all");
        assert!(t.updates.try_iter().any(|u|matches!(u,Update::Tick(t) if t.state==State::Paused && !t.playing && t.position==4321)));
        assert!(t.finish().is_none());
    }
    #[test]
    fn source_refresh_preserves_current_position_but_purges_deleted_ids() {
        let mut t = Transport::new();
        t.send(Cmd::Restore(session())).unwrap();
        t.send(Cmd::Sources(sources(&["b", "c"]))).unwrap();
        let saved = t.finish().unwrap();
        assert_eq!(saved.ids, ["b", "c", "b"]);
        assert_eq!((saved.index, saved.position_ms), (0, 4321));
    }
    #[test]
    fn small_and_repeated_seeks_invalidate_only_the_old_glide() {
        let mut c = Controller::default();
        c.command(Cmd::Restore(session()));
        let original = c.tick().discontinuity;
        c.command(Cmd::Seek(4322));
        let seek = c.tick();
        assert_ne!(original, seek.discontinuity);
        assert_eq!(seek.position, 4322);
        assert!(seek.media.is_none());
        c.command(Cmd::Mute);
        assert_eq!(seek.discontinuity, c.tick().discontinuity);
        c.command(Cmd::Seek(4322));
        assert_ne!(seek.discontinuity, c.tick().discontinuity);
    }

    #[test]
    fn paused_seek_and_preferences_do_not_republish_queue_or_increment_history() {
        let mut t = Transport::new();
        t.send(Cmd::Restore(session())).unwrap();
        for cmd in [Cmd::Seek(8765), Cmd::Gain(0.6), Cmd::Repeat, Cmd::Sleep(-1)] {
            t.send(cmd).unwrap();
        }
        let saved = t.finish().unwrap();
        assert_eq!(
            (saved.position_ms, saved.repeat.as_str(), saved.volume),
            (8765, "one", Some(0.6))
        );
        assert!(!saved.muted);
        let updates: Vec<_> = t.updates.try_iter().collect();
        assert_eq!(
            updates
                .iter()
                .filter(|u| matches!(u, Update::Queue(..)))
                .count(),
            1
        );
        assert!(
            !updates
                .iter()
                .any(|u| matches!(u, Update::Played(_) | Update::Error(..)))
        );
        assert!(
            updates
                .iter()
                .any(|u| matches!(u,Update::Tick(t) if t.sleep==-1))
        );
    }
    #[test]
    fn queue_edits_and_clear_keep_the_selected_occurrence() {
        let mut t = Transport::new();
        t.send(Cmd::Restore(session())).unwrap();
        for cmd in [
            Cmd::Move(1, 3),
            Cmd::Remove(0),
            Cmd::PlayNext("x".into()),
            Cmd::Append("y".into()),
            Cmd::ClearUpcoming,
        ] {
            t.send(cmd).unwrap();
        }
        let saved = t.finish().unwrap();
        assert_eq!(saved.ids, ["c", "b", "b"]);
        assert_eq!((saved.index, saved.position_ms), (2, 4321));
    }
    #[test]
    fn failures_report_the_original_id_before_bounded_skip() {
        let mut t = Transport::new();
        t.send(Cmd::Sources(sources(&["a", "b"]))).unwrap();
        t.send(Cmd::Start(vec!["a".into(), "b".into()], 0)).unwrap();
        let mut errors = Vec::new();
        for _ in 0..20 {
            match t.updates.recv_timeout(Duration::from_secs(2)).unwrap() {
                Update::Played(_) => panic!("failed source entered play history"),
                Update::Error(id, Failure::Missing) => errors.push(id),
                Update::Tick(t) if t.state == State::Failed => break,
                _ => {}
            }
        }
        assert_eq!(errors, ["a", "b"]);
        assert_eq!(t.finish().unwrap().index, 1);
    }

    #[test]
    fn paused_controller_sleeps_until_a_command_or_deadline() {
        let mut c = Controller::default();
        c.command(Cmd::Restore(session()));
        assert_eq!(c.wait(), None);
        c.command(Cmd::Sleep(5));
        assert_eq!(c.tick().sleep, 5);
        assert!(c.wait().unwrap() > Duration::from_secs(50));
        c.command(Cmd::Sleep(-1));
        assert_eq!(c.tick().sleep, -1);
        assert_eq!(c.wait(), None);
        c.command(Cmd::Sleep(0));
        assert_eq!(c.tick().sleep, 0);
        c.command(Cmd::Previous);
        assert_eq!(c.tick().position, 0);
        assert_eq!(c.player.queue.index, 1);
    }
    #[test]
    fn paused_edits_coalesce_to_one_checkpoint() {
        let mut t = Transport::new();
        t.send(Cmd::Restore(session())).unwrap();
        t.send(Cmd::Seek(2345)).unwrap();
        t.send(Cmd::Seek(6789)).unwrap();
        for _ in 0..8 {
            if let Update::Save(s) = t.updates.recv_timeout(Duration::from_secs(2)).unwrap() {
                assert_eq!(s.position_ms, 6789);
                t.finish().unwrap();
                return;
            }
        }
        panic!("checkpoint not received");
    }
    #[test]
    fn deleted_current_discards_stale_resume_position() {
        let mut t = Transport::new();
        t.send(Cmd::Restore(session())).unwrap();
        t.send(Cmd::Sources(sources(&["a", "c"]))).unwrap();
        let saved = t.finish().unwrap();
        assert_eq!(saved.ids, ["a", "c"]);
        assert_eq!((saved.index, saved.position_ms), (1, 0));
    }
    #[test]
    fn seek_before_play_does_not_count_and_repeated_seek_after_first_frame_does_not_recount() {
        let mut c = Controller::default();
        c.command(Cmd::Restore(session()));
        c.command(Cmd::Toggle);
        assert!(!c.consumed_frames(Duration::from_millis(4321)));
        assert!(c.consumed_frames(Duration::from_millis(4322)));
        c.command(Cmd::Seek(5000));
        assert!(!c.consumed_frames(Duration::from_millis(5001)));
        c.command(Cmd::Next);
        assert!(c.consumed_frames(Duration::from_millis(1)));
    }
    #[test]
    fn jump_plays_the_selected_duplicate_without_reshuffling() {
        let mut c = Controller::default();
        c.command(Cmd::Restore(session()));
        assert!(!c.command(Cmd::Jump(99)));
        assert_eq!(c.tick().position, 4321);
        assert!(c.command(Cmd::Jump(3)));
        assert_eq!(c.player.queue.ids, ["a", "b", "c", "b"]);
        assert_eq!(c.player.queue.index, 3);
        let tick = c.tick();
        assert_eq!(tick.id, "b");
        assert_eq!(tick.position, 0);
        assert!(tick.playing && tick.shuffle);
    }
}
