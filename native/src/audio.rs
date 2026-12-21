//! Called by the application controller, never the Slint thread. A single decoder
//! worker feeds bounded PCM to the system mixer. Each load owns a fresh pipe.
use crate::{decode::Reader, queue::Queue};
use crossbeam_queue::ArrayQueue;
use rodio::{DeviceSinkBuilder, MixerDeviceSink, Source};
use std::{
    collections::{HashMap, HashSet},
    path::PathBuf,
    sync::{
        Arc,
        atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering::*},
        mpsc::{Receiver, SyncSender, sync_channel},
    },
    thread,
    time::{Duration, Instant},
};
use symphonia::core::io::MediaSource;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Failure {
    Device,
    Missing,
    Network,
    Decode(String),
}
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Event {
    Ended(String),
    Error(Failure),
}
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum State {
    Idle,
    Loading,
    Playing,
    Paused,
    Buffering,
    Ended,
    Failed,
}
pub type Open = dyn Fn() -> Result<Box<dyn MediaSource>, Failure> + Send + Sync;
#[derive(Clone)]
pub struct Input {
    pub extension: String,
    pub open: Arc<Open>,
}
impl Input {
    pub fn local(path: PathBuf) -> Self {
        Self {
            extension: path
                .extension()
                .unwrap_or_default()
                .to_string_lossy()
                .into_owned(),
            open: Arc::new(move || {
                let file = std::fs::File::open(&path).map_err(|_| Failure::Missing)?;
                Ok(Box::new(file))
            }),
        }
    }
}
struct Pipe {
    pcm: ArrayQueue<[f32; 8]>,
    frames: AtomicU64,
    play: AtomicBool,
    cancel: AtomicBool,
    eof: AtomicBool,
    waiting: AtomicBool,
    gain: AtomicU32,
}
impl Pipe {
    fn new() -> Self {
        Self {
            pcm: ArrayQueue::new(16384),
            frames: AtomicU64::new(0),
            play: AtomicBool::new(false),
            cancel: AtomicBool::new(false),
            eof: AtomicBool::new(false),
            waiting: AtomicBool::new(true),
            gain: AtomicU32::new(1f32.to_bits()),
        }
    }
}
/// A read-only view of the mixer counter. Holding a view never keeps an
/// obsolete stream or its PCM queue alive.
#[derive(Debug, Clone)]
pub struct MediaPosition {
    pipe: std::sync::Weak<Pipe>,
    offset: Duration,
    rate: u32,
}
impl PartialEq for MediaPosition {
    fn eq(&self, other: &Self) -> bool {
        self.pipe.ptr_eq(&other.pipe) && self.offset == other.offset && self.rate == other.rate
    }
}
impl MediaPosition {
    pub fn read(&self) -> Option<Duration> {
        let pipe = self.pipe.upgrade()?;
        (!pipe.cancel.load(Acquire)).then(|| self.offset + elapsed(&pipe, self.rate))
    }
}
fn elapsed(pipe: &Pipe, rate: u32) -> Duration {
    Duration::from_secs_f64(pipe.frames.load(Relaxed) as f64 / rate.max(1) as f64)
}

struct Output {
    pipe: Arc<Pipe>,
    rate: rodio::SampleRate,
    channels: rodio::ChannelCount,
    channel: usize,
    frame: [f32; 8],
}
impl Output {
    fn new(pipe: Arc<Pipe>, rate: u32, channels: u16) -> Self {
        Self {
            pipe,
            rate: rate.try_into().unwrap(),
            channels: channels.try_into().unwrap(),
            channel: 0,
            frame: [0.; 8],
        }
    }
}
impl Iterator for Output {
    type Item = f32;
    fn next(&mut self) -> Option<f32> {
        let p = &self.pipe;
        if p.cancel.load(Acquire) {
            return None;
        }
        if self.channel == 0 {
            if !p.play.load(Acquire) {
                self.frame = [0.; 8]
            } else if let Some(frame) = p.pcm.pop() {
                self.frame = frame;
                p.frames.fetch_add(1, Relaxed);
                p.waiting.store(false, Relaxed);
            } else {
                if p.eof.load(Acquire) && p.pcm.is_empty() {
                    return None;
                }
                p.waiting.store(true, Relaxed);
                self.frame = [0.; 8];
            }
        }
        let out = self.frame[self.channel] * f32::from_bits(p.gain.load(Relaxed));
        self.channel = (self.channel + 1) % self.channels.get() as usize;
        Some(out)
    }
}
impl Source for Output {
    fn channels(&self) -> rodio::ChannelCount {
        self.channels
    }
    fn sample_rate(&self) -> rodio::SampleRate {
        self.rate
    }
    fn total_duration(&self) -> Option<Duration> {
        None
    }
    fn current_span_len(&self) -> Option<usize> {
        None
    }
}
struct Job {
    input: Input,
    offset: Duration,
    pipe: Arc<Pipe>,
    reply: SyncSender<Result<(u32, u16, Option<Duration>), Failure>>,
}
impl Job {
    fn decode(&self) -> Result<(), Failure> {
        let mut d = Reader::open((self.input.open)()?, &self.input.extension, self.offset)
            .map_err(Failure::Decode)?;
        if !(1..=8).contains(&d.channels) || d.rate == 0 {
            return Err(Failure::Decode("Unsupported audio layout".into()));
        }
        let mut sent = false;
        while !self.pipe.cancel.load(Acquire) {
            let Some(samples) = d.packet().map_err(Failure::Decode)? else {
                break;
            };
            for chunk in samples.chunks_exact(d.channels as usize) {
                if !sent {
                    if self
                        .reply
                        .send(Ok((d.rate, d.channels, d.duration)))
                        .is_err()
                    {
                        return Ok(());
                    }
                    sent = true;
                }
                let mut frame = [0.; 8];
                frame[..chunk.len()].copy_from_slice(chunk);
                while self.pipe.pcm.push(frame).is_err() {
                    if self.pipe.cancel.load(Acquire) {
                        return Ok(());
                    }
                    thread::park_timeout(Duration::from_millis(8));
                }
            }
        }
        if !sent {
            return Err(Failure::Decode(
                "No playable frames at this position".into(),
            ));
        }
        self.pipe.eof.store(true, Release);
        Ok(())
    }
}
struct Stream {
    pipe: Arc<Pipe>,
    offset: Duration,
    rate: u32,
    response: Receiver<Result<(u32, u16, Option<Duration>), Failure>>,
}
impl Drop for Stream {
    fn drop(&mut self) {
        self.pipe.cancel.store(true, Release)
    }
}
pub struct Playback {
    pub sources: HashMap<String, Input>,
    pub queue: Queue,
    pub duration: Option<Duration>,
    pub generation: u64,
    pub sleep_until: Option<Instant>,
    pub sleep_after_track: bool,
    pub volume: f32,
    last_audible: f32,
    pub muted: bool,
    stream: Option<Stream>,
    sink: Option<MixerDeviceSink>,
    device_error: Arc<AtomicBool>,
    jobs: Arc<ArrayQueue<Job>>,
    worker: thread::Thread,
    shutdown: Arc<AtomicBool>,
    broken: HashSet<String>,
    terminal: State,
    resume: Duration,
    progress: (Duration, Instant),
}
impl Default for Playback {
    fn default() -> Self {
        let jobs = Arc::new(ArrayQueue::<Job>::new(1));
        let pending = jobs.clone();
        let shutdown = Arc::new(AtomicBool::new(false));
        let quit = shutdown.clone();
        let worker = thread::spawn(move || {
            while !quit.load(Acquire) {
                if let Some(job) = pending.pop() {
                    let result =
                        std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| job.decode()))
                            .unwrap_or_else(|_| Err(Failure::Decode("Decoder stopped".into())));
                    if let Err(e) = result {
                        let _ = job.reply.try_send(Err(e));
                    }
                } else {
                    thread::park()
                }
            }
        })
        .thread()
        .clone();
        Self {
            sources: HashMap::new(),
            queue: Queue::default(),
            duration: None,
            generation: 0,
            sleep_until: None,
            sleep_after_track: false,
            volume: 1.,
            last_audible: 0.9,
            muted: false,
            stream: None,
            sink: None,
            device_error: Arc::default(),
            jobs,
            worker,
            shutdown,
            broken: HashSet::new(),
            terminal: State::Idle,
            resume: Duration::ZERO,
            progress: (Duration::ZERO, Instant::now()),
        }
    }
}
impl Drop for Playback {
    fn drop(&mut self) {
        self.shutdown.store(true, Release);
        self.unload()
    }
}
impl Playback {
    pub fn state(&self) -> State {
        let Some(s) = &self.stream else {
            return self.terminal;
        };
        if s.rate == 0 {
            State::Loading
        } else if !s.pipe.play.load(Acquire) {
            State::Paused
        } else if s.pipe.waiting.load(Relaxed) {
            State::Buffering
        } else {
            State::Playing
        }
    }
    pub fn position(&self) -> Duration {
        let Some(s) = &self.stream else {
            return self.resume;
        };
        s.offset + elapsed(&s.pipe, s.rate)
    }
    pub fn media_position(&self) -> Option<MediaPosition> {
        let s = self.stream.as_ref()?;
        (s.rate != 0).then(|| MediaPosition {
            pipe: Arc::downgrade(&s.pipe),
            offset: s.offset,
            rate: s.rate,
        })
    }
    pub fn wants_play(&self) -> bool {
        self.stream
            .as_ref()
            .is_some_and(|s| s.pipe.play.load(Acquire))
    }
    pub fn start(&mut self, ids: Vec<String>, index: usize, play: bool) {
        self.queue.start(ids, index);
        self.broken.clear();
        self.load(Duration::ZERO, play)
    }
    pub fn unload(&mut self) {
        self.generation = self.generation.wrapping_add(1);
        self.stream = None;
        self.jobs.pop();
        self.worker.unpark();
        self.duration = None;
        self.resume = Duration::ZERO;
        self.terminal = State::Idle;
    }
    fn load(&mut self, offset: Duration, play: bool) {
        self.unload();
        let Some(id) = self.queue.current() else {
            return;
        };
        let (reply, response) = sync_channel(2);
        let pipe = Arc::new(Pipe::new());
        pipe.play.store(play, Release);
        if let Some(input) = self.sources.get(id) {
            self.jobs.force_push(Job {
                input: input.clone(),
                pipe: pipe.clone(),
                offset,
                reply,
            });
            self.worker.unpark();
        } else {
            let _ = reply.send(Err(Failure::Missing));
        }
        self.stream = Some(Stream {
            pipe,
            offset,
            rate: 0,
            response,
        });
        self.set_gain(self.volume, self.muted);
        self.progress = (offset, Instant::now());
    }
    pub fn toggle_mute(&mut self) {
        if self.volume == 0. {
            self.set_gain(self.last_audible, false);
        } else {
            self.set_gain(self.volume, !self.muted);
        }
    }
    pub fn set_gain(&mut self, volume: f32, muted: bool) {
        self.volume = if volume.is_finite() {
            volume.clamp(0., 1.)
        } else {
            0.
        };
        if self.volume > 0. {
            self.last_audible = self.volume;
        }
        self.muted = muted;
        if let Some(s) = &self.stream {
            s.pipe
                .gain
                .store(if muted { 0 } else { self.volume.to_bits() }, Relaxed)
        }
    }
    pub fn pause(&mut self) {
        if let Some(s) = &self.stream {
            s.pipe.play.store(false, Release)
        }
    }
    pub fn play(&mut self) {
        if let Some(s) = &self.stream {
            s.pipe.play.store(true, Release);
            self.progress = (self.position(), Instant::now())
        } else {
            self.broken.clear();
            self.load(
                if self.terminal == State::Failed {
                    self.resume
                } else {
                    Duration::ZERO
                },
                true,
            )
        }
    }
    pub fn seek(&mut self, offset: Duration) {
        let pos = self.duration.map_or(offset, |d| {
            offset.min(d.saturating_sub(Duration::from_millis(100)))
        });
        self.load(pos, self.wants_play())
    }
    pub fn next_track(&mut self) {
        self.broken.clear();
        if self.queue.advance(false) {
            self.load(Duration::ZERO, true)
        } else {
            self.unload();
            self.terminal = State::Ended
        }
    }
    pub fn previous(&mut self) {
        self.broken.clear();
        if self.position() > Duration::from_secs(3) {
            self.seek(Duration::ZERO)
        } else if self.queue.previous() {
            self.load(Duration::ZERO, true)
        }
    }
    fn fail(&mut self, e: Failure) -> Event {
        let pos = self.position();
        let playing = self.wants_play();
        if let Some(id) = self.queue.current() {
            self.broken.insert(id.to_owned());
        }
        self.unload();
        self.terminal = State::Failed;
        if e == Failure::Device {
            self.sink = None;
            self.resume = pos;
        } else if playing
            && self
                .queue
                .advance_past_broken(|id| self.broken.contains(id))
        {
            self.load(Duration::ZERO, true)
        }
        Event::Error(e)
    }
    fn connect(&mut self) -> Result<(), Failure> {
        if self.sink.is_none() {
            self.device_error = Arc::default();
            let lost = self.device_error.clone();
            let mut sink = DeviceSinkBuilder::from_default_device()
                .and_then(|builder| {
                    builder
                        .with_error_callback(move |_| lost.store(true, Release))
                        .open_sink_or_fallback()
                })
                .map_err(|_| Failure::Device)?;
            sink.log_on_drop(false);
            self.sink = Some(sink);
        }
        Ok(())
    }
    pub fn poll(&mut self) -> Option<Event> {
        if self.device_error.swap(false, AcqRel) {
            return Some(self.fail(Failure::Device));
        }
        if self
            .sleep_until
            .is_some_and(|deadline| Instant::now() >= deadline)
        {
            self.pause();
            self.sleep_until = None;
        }
        let result = self.stream.as_ref()?.response.try_recv();
        match result {
            Ok(Err(e)) => return Some(self.fail(e)),
            Ok(Ok((rate, ch, duration))) => {
                if let Err(e) = self.connect() {
                    return Some(self.fail(e));
                }
                self.duration = duration;
                let s = self.stream.as_mut()?;
                s.rate = rate;
                self.sink
                    .as_ref()?
                    .mixer()
                    .add(Output::new(s.pipe.clone(), rate, ch));
                self.progress = (s.offset, Instant::now());
            }
            _ => {}
        }
        let s = self.stream.as_ref()?;
        if s.pipe.eof.load(Acquire) && s.pipe.pcm.is_empty() {
            let id = self.queue.current()?.to_owned();
            let pos = self.position();
            self.broken.clear();
            if !self.sleep_after_track && self.queue.advance(true) {
                self.load(Duration::ZERO, true)
            } else {
                self.sleep_after_track = false;
                self.unload();
                self.terminal = State::Ended;
                self.resume = pos;
            }
            return Some(Event::Ended(id));
        }
        let pos = self.position();
        if pos != self.progress.0 || !self.wants_play() {
            self.progress = (pos, Instant::now())
        } else if s.rate != 0
            && !s.pipe.pcm.is_empty()
            && self.progress.1.elapsed() > Duration::from_secs(5)
        {
            return Some(self.fail(Failure::Device));
        }
        None
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn speaker_restores_previous_gain_after_zero() {
        let mut p = Playback::default();
        p.set_gain(0.42, false);
        p.set_gain(0., false);
        p.toggle_mute();
        assert_eq!((p.volume, p.muted), (0.42, false));
        p.toggle_mute();
        assert!(p.muted);
        p.toggle_mute();
        assert_eq!((p.volume, p.muted), (0.42, false));
    }
    #[test]
    fn silence_is_not_playback_and_stale_output_stops() {
        let p = Arc::new(Pipe::new());
        let mut source = Output::new(p.clone(), 48000, 2);
        assert_eq!(source.next(), Some(0.));
        assert_eq!(source.next(), Some(0.));
        assert_eq!(p.frames.load(Relaxed), 0);
        p.pcm.push([0.5; 8]).unwrap();
        p.play.store(true, Release);
        assert_eq!(source.next(), Some(0.5));
        assert_eq!(source.next(), Some(0.5));
        assert_eq!(p.frames.load(Relaxed), 1);
        p.cancel.store(true, Release);
        assert_eq!(source.next(), None);
    }
    #[test]
    fn failed_device_does_not_advance_queue() {
        let mut a = Playback::default();
        a.queue.start(vec!["a".into(), "b".into()], 0);
        a.device_error.store(true, Release);
        assert_eq!(a.poll(), Some(Event::Error(Failure::Device)));
        assert_eq!(a.queue.current(), Some("a"));
        assert_eq!(a.poll(), None);
    }
    #[test]
    #[ignore = "requires Windows output and generated MP3"]
    fn windows_playback() {
        let path = std::env::var_os("PROBE_MP3").unwrap();
        let mut a = Playback::default();
        for id in ["one", "two"] {
            a.sources
                .insert(id.into(), Input::local(path.clone().into()));
        }
        a.start(vec!["absent".into(), "one".into(), "two".into()], 0, true);
        let wait = |a: &mut Playback, predicate: fn(&Playback) -> bool| {
            let t = Instant::now();
            while !predicate(a) {
                if let Some(e) = a.poll() {
                    println!("{e:?}");
                }
                assert!(t.elapsed() < Duration::from_secs(10), "{:?}", a.state());
                std::thread::sleep(Duration::from_millis(20));
            }
        };
        wait(&mut a, |a| a.position() > Duration::from_millis(400));
        assert_eq!(a.queue.current(), Some("one"));
        a.pause();
        let before = a.position();
        std::thread::sleep(Duration::from_millis(160));
        assert!(a.position().abs_diff(before) < Duration::from_millis(10));
        a.seek(Duration::from_secs(5));
        a.seek(Duration::from_secs(20));
        wait(&mut a, |a| a.state() == State::Paused);
        assert_eq!(a.position(), Duration::from_secs(20));
        a.play();
        wait(&mut a, |a| a.position() > Duration::from_millis(20200));
        a.next_track();
        wait(&mut a, |a| a.position() > Duration::from_millis(100));
        assert_eq!(a.queue.current(), Some("two"));
        a.queue.repeat = crate::queue::Repeat::One;
        a.seek(Duration::from_millis(89700));
        wait(&mut a, |a| {
            a.position() < Duration::from_secs(1) && a.state() == State::Playing
        });
        a.queue.repeat = crate::queue::Repeat::Off;
        a.seek(Duration::from_millis(89700));
        wait(&mut a, |a| a.state() == State::Ended);
        assert_eq!(a.poll(), None);
    }
}
