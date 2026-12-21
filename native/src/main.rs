#![windows_subsystem = "windows"]
slint::slint! {
 #[edition = "1.19"]
 export { Island } from "../ui/island.slint";
 export { Main, Song, PlaylistTile, Verse, Placement, Theme } from "../ui/main.slint";
}
mod dialog;
mod discovery;
mod dropfiles;
mod intro;
mod island;
mod lyric_motion;
mod mode;
mod transport;
mod visual;
mod windows_media;
mod windows_motion;

mod actions;
mod migration;
mod model;
mod operations;
mod palette;
mod warp;
use gmusic_probe::{
    audio::{Failure, Input},
    library::{Library, Session, Worker},
    persistence::{
        models::{PlaylistDto, TrackLyricsDto},
        repository as repo,
    },
};
use model::{Catalog, Rows, clock};
use operations::Ops;
use slint::{ComponentHandle, Image, ModelRc, SharedString, VecModel};
use std::{
    cell::RefCell,
    collections::HashMap,
    path::PathBuf,
    rc::Rc,
    sync::{
        Arc, Mutex,
        mpsc::{self, Receiver, Sender},
    },
    time::Duration,
};
use transport::{Cmd, Transport, Update};
use visual::{ArtCache, Picture};
fn list<T: Clone + 'static>(v: Vec<T>) -> ModelRc<T> {
    Rc::new(VecModel::from(v)).into()
}
fn hwnd(u: &impl ComponentHandle) -> isize {
    use raw_window_handle::{HasWindowHandle, RawWindowHandle};
    let h = u.window().window_handle();
    match h.window_handle().map(|x| x.as_raw()) {
        Ok(RawWindowHandle::Win32(w)) => w.hwnd.get(),
        _ => 0,
    }
}
// A fixed-size alpha mask scales with the cover. Blurring the changing
// bounds in the renderer allocated intermediate surfaces during playback.
fn cover_shadow() -> Image {
    let mut mask = slint::SharedPixelBuffer::<slint::Rgba8Pixel>::new(96, 96);
    for (i, pixel) in mask.make_mut_bytes().chunks_exact_mut(4).enumerate() {
        // 80px rounded square, 5px corners and 8px of falloff on each side.
        let dx = ((i % 96) as f32 - 47.5).abs() - 35.;
        let dy = ((i / 96) as f32 - 47.5).abs() - 35.;
        let distance = dx.max(0.).hypot(dy.max(0.)) - 5.;
        let t = (0.5 - distance / 16.).clamp(0., 1.);
        pixel[3] = (t * t * (3. - 2. * t) * 64.).round() as u8;
    }
    Image::from_rgba8(mask)
}

fn image(p: Arc<Picture>) -> Image {
    Image::from_rgba8(
        slint::SharedPixelBuffer::<slint::Rgba8Pixel>::clone_from_slice(
            &p.bytes, p.width, p.height,
        ),
    )
}
enum Reply {
    Startup {
        show: bool,
        reduced: &'static str,
    },
    Statistics(String),
    ImportAborted,
    Cover(
        String,
        Result<Box<gmusic_probe::media::CoverUpdate>, String>,
    ),
    LyricsProgress(u64, String),
    Lyrics(
        u64,
        String,
        Result<Box<gmusic_probe::media::LyricsMatches>, String>,
    ),
    Attached(u64, String),
    Updated(String, bool),
    History(Box<gmusic_probe::persistence::models::TrackDto>),
    Library(Catalog, Vec<PlaylistDto>, HashMap<String, Input>),
    Appearance(serde_json::Value),
    Init(Session),
    SavedLyrics(String, TrackLyricsDto),
    Details(u64, String, Option<TrackLyricsDto>, Option<Arc<Picture>>),
    Thumb(u64, i32, usize, String, Arc<Picture>),
    Done(String, Result<String, String>),
    Pick(String, String, Result<Vec<PathBuf>, String>),
}
impl Reply {
    fn attachment(generation: u64, id: String, result: Result<bool, String>) -> Self {
        let reason = match result {
            Ok(true) => return Self::Attached(generation, id),
            Ok(false) => "Track or lyrics changed.".to_owned(),
            Err(error) => format!("Could not save lyrics. {error}"),
        };
        Self::Lyrics(generation, id, Err(format!("{reason} Retry search.")))
    }
}

#[test]
fn automatic_search_reports_storage_failure_to_the_original_request() {
    for result in [Ok(false), Err("Storage full".into())] {
        let reply = Reply::attachment(7, "a".into(), result);
        assert!(
            matches!(reply, Reply::Lyrics(7, id, Err(message)) if id == "a" && message.contains("Retry"))
        );
    }
    assert!(
        matches!(Reply::attachment(7, "a".into(), Ok(true)), Reply::Attached(7,id) if id == "a")
    );
}

struct App {
    catalog: Rc<Catalog>,
    intro: Option<intro::Intro>,
    palette: Vec<palette::Entry>,
    rows: Rc<Rows>,
    library_tab: String,
    songs_query: SharedString,
    library_offsets: HashMap<String, f32>,
    playlists: Vec<PlaylistDto>,
    lyrics: Option<TrackLyricsDto>,
    transport: Transport,
    motion: lyric_motion::View,
    media: Option<gmusic_probe::audio::MediaPosition>,
    discontinuity: u64,
    visible_lyrics: bool,
    details_generation: u64,
    picture: Option<std::sync::Weak<Picture>>,
    // The DB can be ahead of the controller during startup or import.
    // Only acknowledgements in transport FIFO order can enable writes.
    pending_restores: std::cell::Cell<usize>,
    queue: Vec<String>,
    db: Worker,
    discovery: discovery::Discovery,
    cover_attempts: RefCell<HashMap<String, std::time::Instant>>,
    auto_art: bool,
    pending_matches: Option<Box<gmusic_probe::media::LyricsMatches>>,
    manual_search: Option<(String, String, String)>,
    recent: Rc<Rows>,
    playlist_covers: Rc<Rows>,
    upcoming: Rc<Rows>,
    ops: Arc<Mutex<Ops>>,
    art: Arc<Mutex<ArtCache>>,
    tx: Sender<Reply>,
    rx: Receiver<Reply>,
    epoch: Arc<std::sync::atomic::AtomicU64>,
}
fn snapshot(lib: &Library, ops: &Ops, tx: &Sender<Reply>) -> Result<(), String> {
    let songs = repo::list_tracks(&lib.db)?;
    let inputs = songs
        .iter()
        .map(|t| (t.id.clone(), ops.input(lib, t)))
        .collect();
    tx.send(Reply::Library(
        Catalog::new(songs),
        repo::list_playlists(&lib.db)?,
        inputs,
    ))
    .map_err(|e| e.to_string())
}
impl App {
    fn new(root: PathBuf, files: Vec<PathBuf>) -> Result<Self, String> {
        let db = Worker::start(root.clone())?;
        let (tx, rx) = mpsc::channel();
        let catalog = Rc::new(Catalog::new(vec![]));
        let rows = catalog.view("Home", "", "", &[]);
        let ops = Arc::new(Mutex::new(Ops::default()));
        let (send, worker) = (tx.clone(), ops.clone());
        db.submit(move |lib| {
            let appearance = repo::get_pref_json(&lib.db, "nativeAppearance")?.unwrap_or_default();
            send.send(Reply::Startup {
                show: appearance["startupAnimation"] != false,
                reduced: migration::motion_mode(&appearance["reduced"]),
            })
            .map_err(|e| e.to_string())?;
            if !files.is_empty() {
                let result = gmusic_probe::import::import(&mut lib.db, &lib.art, &files);
                let _ = send.send(Reply::Done("audio".into(), result));
            }
            // Apply discovery opt-outs before any visible row asks for art.
            send.send(Reply::Appearance(appearance))
                .map_err(|e| e.to_string())?;
            snapshot(lib, &worker.lock().unwrap(), &send)?;
            send.send(Reply::Init(lib.session()?))
                .map_err(|e| e.to_string())
        })?;
        Ok(Self {
            db,
            discovery: discovery::Discovery::start(root, tx.clone())?,
            auto_art: false,
            pending_matches: None,
            manual_search: None,
            cover_attempts: Default::default(),
            recent: rows.clone(),
            playlist_covers: rows.clone(),
            upcoming: rows.clone(),
            library_tab: "Songs".into(),
            songs_query: Default::default(),
            library_offsets: HashMap::new(),
            catalog,
            rows,
            tx,
            rx,
            ops,
            art: Default::default(),
            epoch: Default::default(),
            intro: None,
            palette: vec![],
            playlists: vec![],
            lyrics: None,
            transport: Transport::new(),
            motion: Default::default(),
            media: None,
            discontinuity: 0,
            visible_lyrics: false,
            details_generation: 0,
            picture: None,
            pending_restores: std::cell::Cell::new(1),
            queue: vec![],
        })
    }
    fn prefs(&self, u: &Main) -> Result<(), String> {
        let p = serde_json::json!({
            "dockMode":u.get_dock_mode().as_str(), "systemTheme":u.get_system_theme(), "artTint":u.get_art_tint(),
            "startupAnimation":u.get_startup_animation(), "autoArt":u.get_auto_art(), "autoLyrics":u.get_auto_lyrics(),
            "collapsed":u.get_collapsed(), "sort":u.get_sort().as_str(),
            "light":u.get_light(), "ambient":u.get_ambient(), "visualMode":u.get_visual_mode().as_str(),
            "reduced":u.get_motion_mode().as_str(), "centered":u.get_centered(), "size":u.get_lyric_size(), "lineByLine":u.get_line_by_line(), "lyricSpacing":u.get_lyric_spacing()
        });
        self.db
            .submit(move |l| repo::put_pref_json(&mut l.db, "nativeAppearance", &p))
    }
    fn navigate(&mut self, u: &Main, page: &str) {
        if page == "Queue" {
            u.set_queue_open(!u.get_queue_open());
            return;
        }
        let in_player = matches!(u.get_page().as_str(), "Lyrics" | "Now Playing");
        if !in_player {
            u.set_return_page(u.get_page());
        }
        u.set_queue_open(false);
        u.set_selecting(false);
        let previous = u.get_page();
        if !in_player && previous != "Playlist" {
            self.library_offsets
                .insert(previous.to_string(), u.get_list_offset());
        }
        if previous == "Songs" {
            self.songs_query = u.get_query();
        }
        let page = if page == "Library" {
            self.library_tab.clone()
        } else {
            page.to_owned()
        };
        // Broken has its own sidebar destination and no library tabs.
        if matches!(page.as_str(), "Songs" | "Albums" | "Artists") {
            self.library_tab.clone_from(&page);
        }
        u.set_query(if page == "Songs" {
            self.songs_query.clone()
        } else {
            Default::default()
        });
        if page == "Settings" {
            u.set_storage("Reading library…".into());
            if let Err(e) = self.statistics() {
                u.set_storage(e.into());
            }
        }
        // Neither player stage owns the underlying page's scroll offset.
        let offset = if matches!(page.as_str(), "Lyrics" | "Now Playing")
            || (in_player && page == u.get_return_page().as_str())
        {
            u.get_list_offset()
        } else {
            self.library_offsets.get(&page).copied().unwrap_or_default()
        };
        let player = matches!(page.as_str(), "Lyrics" | "Now Playing");
        u.set_page(page.into());
        if !player {
            if in_player {
                self.sync(u);
            }
            self.view(u);
        } else {
            // The player only reads transport/track details, never the catalog view.
            self.sync(u);
        }
        u.set_list_offset(offset);
    }
    fn statistics(&self) -> Result<(), String> {
        let tx = self.tx.clone();
        self.db.submit(move |l| {
            let text = operations::statistics(l)
                .unwrap_or_else(|e| format!("Cannot read library statistics: {e}"));
            tx.send(Reply::Statistics(text)).map_err(|e| e.to_string())
        })
    }
    fn view(&mut self, u: &Main) {
        u.set_selection_count(0);
        u.set_playlist_drag(-1);
        u.set_playlist_drop(-1);
        self.epoch
            .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let mut page = u.get_page();
        let mut ids = &self.queue;
        let mut name = page.clone();
        if page == "Playlist" {
            if let Some(p) = self.playlists.get(u.get_playlist() as usize) {
                ids = &p.track_ids;
                name = p.name.as_str().into()
            } else {
                page = "Songs".into();
                u.set_page(page.clone());
                name = page.clone()
            }
        }
        if matches!(page.as_str(), "Songs" | "Artists" | "Albums") {
            name = "Library".into();
        } else if page == "Broken" {
            name = "Broken Tracks".into();
        } else if page == "Recent" {
            name = "Recently Played".into();
        }
        u.set_heading(name);
        self.rows = self.catalog.view(&page, &u.get_sort(), &u.get_query(), ids);
        if page == "Home" {
            self.recent = self.catalog.view("HomeRecent", "", "", &[]);
            u.set_recent(self.recent.clone().into());
            u.set_greeting(visual::greeting().into());
        }
        u.set_rows(self.rows.clone().into())
    }
    fn thumbnail_rows(&self, source: i32) -> &Rows {
        match source {
            1 => &self.recent,
            2 => &self.upcoming,
            3 => &self.playlist_covers,
            _ => &self.rows,
        }
    }
    fn thumb(&self, source: i32, i: usize) {
        let rows = self.thumbnail_rows(source);
        let Some(t) = rows.at(i) else { return };
        let size = if matches!(source, 1 | 3) || matches!(rows.page.as_str(), "Albums" | "Home") {
            360
        } else {
            84
        };
        let online = self.cover_request(t);
        let (id, art, tx, epoch) = (
            t.id.clone(),
            self.art.clone(),
            self.tx.clone(),
            self.epoch.clone(),
        );
        let n = epoch.load(std::sync::atomic::Ordering::Relaxed);
        let key = id.clone();
        let scheduled = self.db.submit(move |l| {
            if n == epoch.load(std::sync::atomic::Ordering::Relaxed) {
                if let Some(p) = art.lock().unwrap().load(l, &id, size)? {
                    let _ = tx.send(Reply::Thumb(n, source, i, id, p));
                } else if let Some(sender) = online {
                    let query = gmusic_probe::media::prepare_cover(&l.db, &l.art, &id)?;
                    if sender.try_send((id.clone(), query)).is_err() {
                        let _ = tx.send(Reply::Updated(id, false));
                    }
                }
            } else if online.is_some() {
                let _ = tx.send(Reply::Updated(id, false));
            }
            Ok(())
        });
        if scheduled.is_err() {
            self.cover_attempts.borrow_mut().remove(&key);
        }
    }
    fn cover_request(
        &self,
        t: &gmusic_probe::persistence::models::TrackDto,
    ) -> Option<discovery::CoverJobs> {
        if !self.auto_art || t.custom_artwork == Some(true) {
            return None;
        }
        if gmusic_probe::media::discovery_identity(t).is_none() {
            return None;
        }
        let mut attempts = self.cover_attempts.borrow_mut();
        if attempts
            .get(&t.id)
            .is_some_and(|at| at.elapsed() < Duration::from_secs(300))
        {
            return None;
        }
        if attempts.len() >= 1024 {
            attempts.retain(|_, at| at.elapsed() < Duration::from_secs(300));
        }
        if attempts.len() >= 1024 {
            return None;
        }
        attempts.insert(t.id.clone(), std::time::Instant::now());
        Some(self.discovery.covers.clone())
    }
    fn details(&mut self, u: &Main, id: String) -> Result<(), String> {
        self.details_generation = self.details_generation.wrapping_add(1);
        let generation = self.details_generation;
        let changed = id != u.get_track().as_str();
        if changed {
            self.cancel_lookup(u);
        }
        let t = self.catalog.track(&id);
        u.set_title_text(t.map_or("Nothing playing", |t| t.title.as_str()).into());
        u.set_artist(t.map_or("", |t| t.artist.as_str()).into());
        u.set_album(t.map_or("", |t| t.album.as_str()).into());
        u.set_liked(t.is_some_and(|t| t.is_liked));
        if changed {
            if matches!(u.get_modal().as_str(), "Search lyrics" | "Lyrics matches") {
                u.invoke_dismiss();
            }
            self.pending_matches = None;
            u.set_match_count(0);
            u.set_discovery_status(Default::default());
            u.set_cover_status(Default::default());
            u.set_track(id.as_str().into());
            if t.is_none() {
                self.picture = None;
                u.set_stage(Image::default());
                u.set_backdrop(Image::default());
                u.set_cover(Image::default());
                u.set_tint(slint::Color::default());
            }
            self.motion.reset();
            u.set_placements(Default::default());
            u.set_lines(Default::default());
            u.set_offset(0);
            u.set_active_line(-1);
            self.lyrics = None;
        }
        let Some(t) = t else { return Ok(()) };
        if gmusic_probe::media::discovery_identity(t).is_none() {
            u.set_cover_status("Add an artist to find artwork automatically.".into());
        } else {
            u.set_cover_status(Default::default());
        }
        let online = self.cover_request(t);
        let words = (u.get_auto_lyrics()
            && (changed || u.get_discovery_status().is_empty())
            && self.manual_search.is_none()
            && self.lyrics.is_none())
        .then(|| (self.discovery.lyrics.clone(), self.discovery.lyrics.reset()));
        let discovering = words.is_some();
        if discovering {
            u.set_discovery_status("Finding lyrics…".into());
        }
        let (tx, art) = (self.tx.clone(), self.art.clone());
        self.db
            .submit(move |l| {
                let lyrics = match repo::get_lyrics(&l.db, &id) {
                    Ok(lyrics) => lyrics,
                    Err(error) => {
                        if let Some((_, generation)) = words {
                            let message = format!("Could not read lyrics. {error} Retry search.");
                            let _ = tx.send(Reply::Lyrics(generation, id, Err(message)));
                            return Ok(());
                        }
                        return Err(error);
                    }
                };
                let pic = art.lock().unwrap().load(l, &id, 600);
                if lyrics.is_none()
                    && let Some((sender, generation)) = words
                {
                    let query = gmusic_probe::media::prepare_lyrics(&l.db, &id);
                    sender.submit(generation, id.clone(), query, None);
                }
                let missing_cover = matches!(pic, Ok(None));
                let error = pic.as_ref().err().cloned();
                let _ = tx.send(Reply::Details(
                    generation,
                    id.clone(),
                    lyrics,
                    pic.ok().flatten(),
                ));
                if missing_cover && let Some(sender) = online {
                    let query = gmusic_probe::media::prepare_cover(&l.db, &l.art, &id)?;
                    if sender.try_send((id.clone(), query)).is_err() {
                        let _ = tx.send(Reply::Updated(id.clone(), false));
                    }
                }

                error.map_or(Ok(()), Err)
            })
            .inspect_err(|_| {
                if discovering {
                    u.set_discovery_status("Library busy. Retry search.".into());
                }
            })
    }
    fn cancel_lookup(&mut self, u: &Main) {
        self.discovery.lyrics.reset();
        if self.manual_search.take().is_some() {
            u.set_busy(false);
            u.set_message(Default::default());
            u.set_discovery_status(Default::default());
        }
    }

    fn search_lyrics(
        &mut self,
        u: &Main,
        id: String,
        title: String,
        artist: String,
    ) -> Result<(), String> {
        let jobs = self.discovery.lyrics.clone();
        let generation = jobs.reset();
        let request = (id.clone(), title.clone(), artist.clone());
        self.db.submit(move |l| {
            let query = gmusic_probe::media::prepare_lyrics(&l.db, &id);
            jobs.submit(generation, id, query, Some((title, artist)));
            Ok(())
        })?;
        self.pending_matches = None;
        u.set_match_count(0);
        self.manual_search = Some(request);
        u.set_discovery_status("Finding lyrics...".into());
        u.set_message("Searching lyrics providers...".into());
        u.set_busy(true);
        Ok(())
    }

    fn job(&self, u: &Main, a: &str, id: String, f: [String; 3]) -> Result<(), String> {
        if u.get_busy() {
            return Err("Please wait for the current operation.".into());
        }
        u.set_message("Working…".into());
        u.set_busy(true);
        if matches!(
            a,
            "backup" | "export" | "audio" | "folder" | "relink" | "lyrics" | "cover"
        ) {
            let (owner, tx, a) = (hwnd(u), self.tx.clone(), a.to_owned());
            std::thread::spawn(move || {
                let paths = dialog::pick(owner, &a);
                let _ = tx.send(Reply::Pick(a, id, paths));
            });
            return Ok(());
        }
        self.dispatch(a.to_owned(), id, f, vec![])
            .inspect_err(|_| u.set_busy(false))
    }
    fn dispatch(
        &self,
        a: String,
        id: String,
        f: [String; 3],
        paths: Vec<PathBuf>,
    ) -> Result<(), String> {
        let importing = a == "import-confirm";
        let (ops, tx, art) = (self.ops.clone(), self.tx.clone(), self.art.clone());
        self.db.submit(move |l| {
            let mut ops = ops.lock().unwrap();
            let result = (|| {
                match a.as_str() {
                    "remove-batch" | "add-batch" | "order" => {
                        let mut ids: Vec<String> =
                            serde_json::from_str(&f[0]).map_err(|e| e.to_string())?;
                        if a == "remove-batch" {
                            l.remove(&ids)?
                        } else {
                            let mut old = repo::get_playlist(&l.db, &id)?
                                .ok_or("Playlist missing")?
                                .track_ids;
                            if a == "order" {
                                let expected: Vec<String> =
                                    serde_json::from_str(&f[1]).map_err(|e| e.to_string())?;
                                if old != expected {
                                    return Err("Playlist changed. Reopen it.".into());
                                }
                                let mut sorted = ids.clone();
                                sorted.sort();
                                old.sort();
                                if sorted != old {
                                    return Err("Playlist changed. Reopen it.".into());
                                }
                            } else {
                                let mut existing: std::collections::HashSet<_> =
                                    old.iter().cloned().collect();
                                old.extend(ids.into_iter().filter(|s| existing.insert(s.clone())));
                                ids = old
                            }
                            l.members(&id, ids)?
                        }
                    }
                    "like" => l.like(&id)?,
                    "remove" => l.remove(&[id])?,
                    "edit" => l.edit(&id, &f[0], &f[1], &f[2])?,
                    "create" => {
                        l.create_playlist(&f[0])?;
                    }
                    "delete" => repo::delete_playlist(&mut l.db, &id)?,
                    "rename" | "add-member" | "remove-member" => {
                        let target = if a == "rename" { &id } else { &f[0] };
                        let mut p = repo::list_playlists(&l.db)?
                            .into_iter()
                            .find(|p| &p.id == target)
                            .ok_or("Playlist unavailable")?;
                        if a == "rename" {
                            p.name = f[0].trim().into();
                            repo::put_playlist(&mut l.db, &p)?
                        } else {
                            if a == "add-member" {
                                if !p.track_ids.contains(&id) {
                                    p.track_ids.push(id.clone())
                                }
                            } else {
                                p.track_ids.retain(|x| x != &id)
                            }
                            l.members(target, p.track_ids)?
                        }
                    }
                    "reveal" => {
                        return dialog::reveal(std::path::Path::new(
                            &l.track(&id)?
                                .desktop_path
                                .ok_or("No original path available")?,
                        ))
                        .map(|_| String::new());
                    }
                    _ => {
                        let outcome = ops.run(l, &a, &id, f, paths);
                        if a == "logout" && outcome.is_err() {
                            snapshot(l, &ops, &tx)?;
                        }
                        if importing && outcome.is_err() {
                            let _ = tx.send(Reply::ImportAborted);
                        }
                        let msg = outcome?;
                        // Lyrics writes do not change the catalog or artwork. Deliver
                        // the committed offset before Done re-enables the controls.
                        if matches!(a.as_str(), "offset" | "edit-lyrics" | "lyrics" | "select") {
                            let saved =
                                repo::get_lyrics(&l.db, &id)?.ok_or("Saved lyrics unavailable.")?;
                            tx.send(Reply::SavedLyrics(id, saved))
                                .map_err(|e| e.to_string())?;
                            return Ok(msg);
                        }
                        if !matches!(a.as_str(), "backup" | "export") {
                            art.lock().unwrap().invalidate(&id);
                            if importing {
                                let appearance = repo::get_pref_json(&l.db, "nativeAppearance")?
                                    .unwrap_or_default();
                                tx.send(Reply::Appearance(appearance))
                                    .map_err(|e| e.to_string())?;
                            }
                            snapshot(l, &ops, &tx)?;
                            if importing {
                                let _ = tx.send(Reply::Init(l.session()?));
                            }
                        }
                        return Ok(msg);
                    }
                };
                snapshot(l, &ops, &tx)?;
                Ok(String::new())
            })();
            let _ = tx.send(Reply::Done(a, result));
            Ok(())
        })?;
        if importing {
            self.pending_restores.update(|n| n + 1);
        }
        Ok(())
    }

    fn reply(&mut self, u: &Main, r: Reply) -> Result<(), String> {
        match r {
            Reply::Statistics(text) => u.set_storage(text.into()),
            Reply::ImportAborted => self.pending_restores.update(|n| n.saturating_sub(1)),
            Reply::History(t) => {
                if let Some(&i) = self.catalog.by_id.get(&t.id) {
                    self.catalog
                        .history
                        .borrow_mut()
                        .insert(i, (t.last_played_at, t.availability == "missing"));
                    if matches!(u.get_page().as_str(), "Broken" | "Recent" | "Home") {
                        self.view(u)
                    }
                }
            }
            Reply::Startup { show, reduced } => {
                u.set_motion_mode(reduced.into());
                if show {
                    match intro::Intro::start() {
                        Ok(intro) => {
                            self.intro = Some(intro);
                            u.set_intro_visible(true);
                        }
                        Err(e) => u.set_message(e.into()),
                    }
                }
            }
            Reply::Appearance(p) => {
                u.set_sort(p["sort"].as_str().unwrap_or("Added").into());
                u.set_light(p["light"] == true);
                u.set_system_theme(p["systemTheme"] == true);
                let mode = p["dockMode"]
                    .as_str()
                    .filter(|s| matches!(*s, "Standard" | "Compact" | "Expanded"))
                    .unwrap_or("Auto");
                u.set_dock_mode(mode.into());
                u.set_art_tint(p["artTint"] != false);
                u.set_ambient(p["ambient"] == true);
                u.set_visual_mode(migration::visual_mode(&p["visualMode"]).into());
                u.set_motion_mode(migration::motion_mode(&p["reduced"]).into());
                u.set_startup_animation(p["startupAnimation"] != false);
                u.set_centered(p["centered"] == true);
                u.set_line_by_line(p["lineByLine"] == true);
                u.set_lyric_spacing(
                    p["lyricSpacing"].as_f64().unwrap_or(1.5).clamp(1.1, 2.2) as f32
                );
                u.set_collapsed(p["collapsed"] == true);
                self.auto_art = p["autoArt"] != false;
                self.discovery.art_enabled.send_replace(self.auto_art);
                u.set_auto_art(self.auto_art);
                u.set_auto_lyrics(p["autoLyrics"] != false);
                u.set_lyric_size(p["size"].as_i64().unwrap_or(32).clamp(18, 36) as i32);
            }
            Reply::Init(s) => self.transport.send(Cmd::Restore(s))?,
            Reply::Library(c, ps, inputs) => {
                self.transport.send(Cmd::Sources(inputs))?;
                self.catalog = Rc::new(c);
                if self.catalog.songs.is_empty() {
                    self.library_offsets.clear();
                    self.library_tab = "Songs".into();
                    self.songs_query = Default::default();
                    u.set_query(Default::default());
                    u.set_list_offset(0.0);
                }
                if let Some(old) = self.playlists.get(u.get_playlist() as usize) {
                    u.set_playlist(
                        ps.iter()
                            .position(|p| p.id == old.id)
                            .map_or(-1, |i| i as i32),
                    )
                }
                u.set_total(self.catalog.songs.len() as i32);
                u.set_liked_count(self.catalog.songs.iter().filter(|t| t.is_liked).count() as i32);
                u.set_playlists(list(ps.iter().map(|p| p.name.as_str().into()).collect()));
                let (tiles, covers) = self.catalog.playlist_tiles(&ps);
                self.playlist_covers = covers;
                u.set_playlist_covers(self.playlist_covers.clone().into());
                u.set_playlist_tiles(list(tiles));
                self.playlists = ps;
                self.queue_view(u);
                self.view(u);
                self.details(u, u.get_track().to_string())?;
            }
            Reply::Thumb(n, source, i, id, p)
                if n == self.epoch.load(std::sync::atomic::Ordering::Relaxed) =>
            {
                let rows = self.thumbnail_rows(source);
                if rows.at(i).is_some_and(|t| t.id == id) {
                    rows.show_image(i, image(p))
                }
            }
            Reply::Cover(id, result) if self.auto_art => match result {
                Ok(update) => {
                    let tx = self.tx.clone();
                    let art = self.art.clone();
                    self.db.submit(move |l| {
                        update.apply(&mut l.db, &l.art)?;
                        art.lock().unwrap().invalidate(&id);
                        let _ = tx.send(Reply::Updated(id, true));
                        Ok(())
                    })?;
                }
                Err(e) if id == u.get_track().as_str() => u.set_cover_status(e.into()),
                _ => {}
            },
            Reply::Updated(id, false) => {
                self.cover_attempts.borrow_mut().remove(&id);
            }
            Reply::Attached(generation, id)
                if generation == self.discovery.lyrics.generation()
                    && id == u.get_track().as_str() =>
            {
                u.set_message("Lyrics matched and saved".into());
                self.details(u, id)?;
            }
            Reply::Updated(id, true) => {
                for (source, rows) in [
                    (0, &self.rows),
                    (1, &self.recent),
                    (2, &self.upcoming),
                    (3, &self.playlist_covers),
                ] {
                    if let Some(index) = rows.index_of(&id) {
                        self.thumb(source, index);
                    }
                }
                if id == u.get_track().as_str() {
                    self.details(u, id)?;
                }
            }
            Reply::LyricsProgress(generation, message)
                if generation == self.discovery.lyrics.generation() =>
            {
                if self.manual_search.is_some() {
                    u.set_message(message.as_str().into());
                }
                u.set_discovery_status(message.into());
            }
            Reply::Lyrics(generation, id, result)
                if generation == self.discovery.lyrics.generation()
                    && id == u.get_track().as_str()
                    && self.manual_search.is_some() =>
            {
                self.manual_search = None;
                u.set_busy(false);
                u.set_message(Default::default());
                u.set_discovery_status(Default::default());
                let found = result?;
                u.set_previews(list(
                    found
                        .previews()
                        .into_iter()
                        .map(SharedString::from)
                        .collect(),
                ));
                let labels = self
                    .ops
                    .try_lock()
                    .map_err(|_| "Library busy. Retry search.")?
                    .offer_matches(&id, *found)?;
                u.set_choices(list(labels.into_iter().map(SharedString::from).collect()));
                u.set_modal("Lyrics matches".into());
            }
            Reply::Lyrics(generation, id, result)
                if generation == self.discovery.lyrics.generation()
                    && u.get_auto_lyrics()
                    && id == u.get_track().as_str()
                    && self.lyrics.is_none() =>
            {
                match result {
                    Ok(found)
                        if found
                            .result()
                            .candidates
                            .first()
                            .is_some_and(|c| c.auto_acceptable) =>
                    {
                        let tx = self.tx.clone();
                        let jobs = self.discovery.lyrics.clone();
                        self.db
                            .submit(move |l| {
                                if jobs.generation() != generation {
                                    return Ok(());
                                }
                                let result = found.attach_missing(&mut l.db);
                                let _ = tx.send(Reply::attachment(generation, id, result));
                                Ok(())
                            })
                            .inspect_err(|_| {
                                u.set_discovery_status("Library busy. Retry search.".into())
                            })?;
                    }
                    Ok(found) if !found.result().candidates.is_empty() => {
                        let n = found.result().candidates.len();
                        self.pending_matches = Some(found);
                        u.set_match_count(n as i32);
                        u.set_discovery_status(
                            format!(
                                "{n} close {} found",
                                if n == 1 { "match" } else { "matches" }
                            )
                            .into(),
                        )
                    }
                    Ok(found) => u.set_discovery_status(found.empty_status().into()),
                    Err(message) => u.set_discovery_status(message.into()),
                }
            }
            Reply::SavedLyrics(id, lyrics) if id == u.get_track().as_str() => {
                self.pending_matches = None;
                u.set_match_count(0);
                u.set_discovery_status(Default::default());
                self.install_lyrics(u, Some(lyrics));
            }
            Reply::Details(generation, id, lyrics, pic)
                if generation == self.details_generation && id == u.get_track().as_str() =>
            {
                if lyrics.is_some() {
                    self.pending_matches = None;
                    u.set_match_count(0);
                    u.set_discovery_status(Default::default());
                }
                let same_picture = self
                    .picture
                    .as_ref()
                    .and_then(std::sync::Weak::upgrade)
                    .zip(pic.as_ref())
                    .is_some_and(|(a, b)| Arc::ptr_eq(&a, b));
                if !same_picture {
                    self.picture = pic.as_ref().map(Arc::downgrade);
                    if let Some(p) = pic {
                        u.set_cover_status(Default::default());
                        let [r, g, b] = p.tint;
                        if let Some(layer) = &p.backdrop {
                            u.set_tint(slint::Color::from_rgb_u8(r, g, b));
                            let [r, g, b] = p.accent;
                            u.set_cover_accent(slint::Color::from_rgb_u8(r, g, b));
                            if let Some(field) = &p.stage {
                                u.set_stage(Image::from_rgba8(slint::SharedPixelBuffer::<
                                    slint::Rgba8Pixel,
                                >::clone_from_slice(
                                    field.as_raw(),
                                    field.width(),
                                    field.height(),
                                )));
                            }
                            u.set_backdrop(Image::from_rgba8(slint::SharedPixelBuffer::<
                                slint::Rgba8Pixel,
                            >::clone_from_slice(
                                layer.as_raw(),
                                layer.width(),
                                layer.height(),
                            )));
                        } else {
                            u.set_stage(Image::default());
                            u.set_backdrop(Image::default());
                            u.set_tint(slint::Color::default());
                        }
                        u.set_cover(image(p))
                    } else {
                        u.set_stage(Image::default());
                        u.set_backdrop(Image::default());
                        u.set_cover(Image::default());
                        u.set_tint(slint::Color::default());
                    }
                }
                self.install_lyrics(u, lyrics);
            }
            Reply::Pick(a, id, paths) => {
                u.set_busy(false);
                u.set_message("".into());
                let paths = paths?;
                if !paths.is_empty() {
                    self.dispatch(a, id, Default::default(), paths)?;
                    u.set_busy(true);
                    u.set_message("Working…".into())
                }
            }
            Reply::Done(a, result) => {
                u.set_busy(false);
                if a == "logout" {
                    u.set_signed_in(false)
                }
                let msg = result?;
                if a == "edit" || a == "relink" || a == "import-confirm" {
                    self.pending_matches = None;
                    u.set_match_count(0);
                    self.cover_attempts.borrow_mut().clear();
                    u.set_discovery_status(Default::default());
                    self.details(u, u.get_track().to_string())?;
                }
                if a == "recover-covers" {
                    u.set_message(msg.into());
                    return Ok(());
                }
                if a == "backup" {
                    u.set_message("".into());
                    u.set_field(msg.into());
                    u.set_modal("Import library".into());
                } else {
                    if a == "login" || a == "logout" {
                        u.set_signed_in(a == "login")
                    }
                    u.invoke_dismiss();
                    u.set_message(msg.into());
                }
            }
            _ => {}
        }
        Ok(())
    }
    fn install_lyrics(&mut self, u: &Main, lyrics: Option<TrackLyricsDto>) {
        if self.lyrics != lyrics {
            if self.lyrics.as_ref().map(|l| &l.lines) != lyrics.as_ref().map(|l| &l.lines) {
                let lines = lyrics.as_ref().map_or(&[][..], |l| l.lines.as_slice());
                u.set_lines(list(
                    lines
                        .iter()
                        .enumerate()
                        .map(|(i, l)| Verse {
                            gap: lyric_motion::gap(lines, i).is_some(),
                            text: l.text.as_str().into(),
                            timed: l.time_ms.is_some(),
                        })
                        .collect(),
                ));
            }
            u.set_offset(lyrics.as_ref().map_or(0, |l| l.offset_ms as i32));
            self.lyrics = lyrics;
            self.motion.reset();
            u.set_active_line(
                self.lyrics
                    .as_ref()
                    .and_then(|l| visual::active(l, u.get_position() as u64))
                    .map_or(-1, |(i, _)| i as i32),
            );
            u.invoke_reset_follow();
            self.sync(u);
        }
    }
    fn sync(&mut self, u: &Main) {
        let visible =
            u.get_page() == "Lyrics" && u.window().is_visible() && !u.window().is_minimized();
        if visible != self.visible_lyrics {
            self.visible_lyrics = visible;
            self.motion.seek(u);
        }
        if !visible || self.lyrics.is_none() {
            if u.get_live_lyrics() {
                u.set_live_lyrics(false);
            }
            return;
        }
        let pos = self
            .media
            .as_ref()
            .and_then(|m| m.read())
            .map_or(u.get_position() as u64, |p| p.as_millis() as u64);
        if let Some(l) = &self.lyrics {
            self.motion.update(u, l, pos);
        }
    }
    fn queue_view(&mut self, u: &Main) {
        u.set_queue_drag(-1);
        u.set_queue_drop(-1);
        self.upcoming = self.catalog.view("Queue", "", "", &self.queue);
        u.set_upcoming(self.upcoming.clone().into());
    }
    fn update(&mut self, u: &Main, r: Update) -> Result<(), String> {
        match r {
            Update::Queue(ids, index) => {
                u.set_queue_index(if ids.is_empty() { -1 } else { index as i32 });
                self.queue = ids;
                self.queue_view(u);
                if u.get_page() == "Queue" {
                    self.view(u)
                }
            }
            Update::Restored => self.pending_restores.update(|n| n.saturating_sub(1)),
            Update::Save(s) => self.save_if_restored(s)?,
            Update::Played(id) => self.history(id, true)?,
            Update::Error(id, f) => {
                if matches!(f, Failure::Missing) {
                    self.history(id, false)?
                }
                u.set_message(format!("Playback error • {f:?}").into())
            }
            Update::Tick(t) => {
                if t.id != u.get_track().as_str() {
                    self.details(u, t.id)?
                }
                let state = match t.state {
                    gmusic_probe::audio::State::Idle => "Idle",
                    gmusic_probe::audio::State::Loading => "Loading",
                    gmusic_probe::audio::State::Playing => "Playing",
                    gmusic_probe::audio::State::Paused => "Paused",
                    gmusic_probe::audio::State::Buffering => "Buffering",
                    gmusic_probe::audio::State::Ended => "Ended",
                    gmusic_probe::audio::State::Failed => "Failed",
                };
                if u.get_state() != state {
                    u.set_state(state.into());
                }
                u.set_playing(t.playing);
                u.set_muted(t.muted);
                u.set_volume(t.volume);
                u.set_shuffle(t.shuffle);
                u.set_repeat_mode(t.repeat as i32);
                u.set_sleep(match t.sleep {
                    0 => "".into(),
                    -1 => "After track".into(),
                    s => format!("Sleep {s} min").into(),
                });
                if u.get_position() as u64 / 1000 != t.position / 1000 {
                    u.set_elapsed(clock(t.position).into());
                }
                u.set_position(t.position as f32);
                // A paused restored queue has no decoder yet. Use the imported
                // duration for this track until the engine reports its own.
                let duration = if t.duration == 0 {
                    self.catalog
                        .track(&u.get_track())
                        .and_then(|song| song.duration_ms)
                        .and_then(|ms| u64::try_from(ms).ok())
                        .unwrap_or_default()
                } else {
                    t.duration
                };
                if u.get_duration() != duration as f32 {
                    u.set_duration(duration as f32);
                    u.set_length_text(clock(duration).into());
                }
                self.media = t.media;
                if self.discontinuity != t.discontinuity {
                    self.discontinuity = t.discontinuity;
                    self.motion.seek(u);
                }
                if u.get_page() != "Lyrics" {
                    let line = self
                        .lyrics
                        .as_ref()
                        .and_then(|l| visual::active(l, t.position))
                        .map_or(-1, |(i, _)| i as i32);
                    if line != u.get_active_line() {
                        u.set_active_line(line);
                    }
                }
            }
        }
        Ok(())
    }
    fn history(&self, id: String, played: bool) -> Result<(), String> {
        let tx = self.tx.clone();
        self.db.submit(move |l| {
            if played {
                l.played(&id)?
            } else {
                l.missing(&id)?
            }
            let _ = tx.send(Reply::History(Box::new(l.track(&id)?)));
            Ok(())
        })
    }
    fn save_if_restored(&self, session: Session) -> Result<(), String> {
        if self.pending_restores.get() == 0 {
            self.db.submit(move |l| l.save_session(&session))?;
        }
        Ok(())
    }
    fn shutdown(&mut self) -> Result<(), String> {
        if let Some(s) = self.transport.finish() {
            self.save_if_restored(s)?
        }
        Ok(())
    }
    fn pump(&mut self, u: &Main) {
        if let Some(intro) = &mut self.intro {
            match intro.advance(u) {
                Ok(true) => {}
                outcome => {
                    if let Err(e) = outcome {
                        u.set_message(e.into());
                    }
                    self.intro = None;
                    u.set_intro_visible(false);
                }
            }
        }
        while let Ok(r) = self.transport.updates.try_recv() {
            if let Err(e) = self.update(u, r) {
                u.set_message(e.into())
            }
        }
        if self
            .manual_search
            .as_ref()
            .is_some_and(|(id, title, artist)| {
                u.get_modal() != "Search lyrics"
                    || u.get_target().as_str() != id
                    || u.get_field().trim() != title
                    || u.get_second().trim() != artist
            })
        {
            self.cancel_lookup(u);
        }
        while let Ok(r) = self.rx.try_recv() {
            if let Err(e) = self.reply(u, r) {
                u.set_message(e.into())
            }
        }
        while let Ok(e) = self.db.errors.try_recv() {
            u.set_message(e.into())
        }
    }
}
// Wait for the mapped window. Apply size and position together so the
// initial platform resize cannot restore the Windows cascade coordinates.
fn fit_window(u: &Main) -> bool {
    use windows_sys::Win32::{Foundation::RECT, Graphics::Gdi::*, UI::WindowsAndMessaging::*};
    let h = hwnd(u) as *mut std::ffi::c_void;
    let mut m = MONITORINFO {
        cbSize: std::mem::size_of::<MONITORINFO>() as u32,
        ..Default::default()
    };
    let mut frame = RECT::default();
    // SAFETY: live main window on its event-loop thread, stack-local output buffers.
    unsafe {
        if h.is_null()
            || GetWindowRect(h, &mut frame) == 0
            || GetMonitorInfoW(MonitorFromWindow(h, MONITOR_DEFAULTTONEAREST), &mut m) == 0
        {
            return false;
        }
        let r = m.rcWork;
        let (w, hgt) = (r.right - r.left, r.bottom - r.top);
        let x = w.min(frame.right - frame.left);
        let y = hgt.min(frame.bottom - frame.top);
        SetWindowPos(
            h,
            std::ptr::null_mut(),
            r.left + (w - x) / 2,
            r.top + (hgt - y) / 2,
            x,
            y,
            SWP_NOZORDER | SWP_NOACTIVATE,
        ) != 0
    }
}
fn run() -> Result<(), Box<dyn std::error::Error>> {
    let mut profile =
        PathBuf::from(std::env::var_os("LOCALAPPDATA").ok_or("No local data directory")?);
    let mut review = None;
    let mut gpu = true;
    let mut files = vec![];
    let mut args = std::env::args_os().skip(1);
    while let Some(a) = args.next() {
        if a == "--profile" {
            profile = PathBuf::from(args.next().ok_or("Missing profile root")?)
        } else if a == "--review-import" {
            review = Some(PathBuf::from(args.next().ok_or("Missing backup file")?));
        } else if a == "--software" {
            gpu = false
        } else if a == "--gpu" {
            gpu = true
        } else {
            files.push(PathBuf::from(a))
        }
    }
    profile.push("com.gmusic.native.preview");
    let selector = slint::BackendSelector::new()
        .backend_name("winit".into())
        .with_winit_window_attributes_hook(island::attributes);
    if gpu {
        // Slint defaults to GLES 2 on Windows. The warp mesh uses gl_VertexID.
        selector.require_opengl_with_version(3, 3).select()?
    } else {
        selector.renderer_name("software".into()).select()?
    }
    let u = Main::new()?;
    u.set_cover_shadow(cover_shadow());
    windows_motion::refresh(&u);
    if gpu {
        warp::install(&u);
    }
    let app = Rc::new(RefCell::new(App::new(profile, files)?));
    if let Some(source) = review {
        app.borrow().dispatch(
            "backup".into(),
            String::new(),
            Default::default(),
            vec![source],
        )?;
        u.set_busy(true);
    }
    let (w, c) = (u.as_weak(), app.clone());
    u.on_lyric_frame(move || {
        if let Some(u) = w.upgrade()
            && let Ok(mut app) = c.try_borrow_mut()
        {
            app.sync(&u);
        }
    });
    let (w, c) = (u.as_weak(), app.clone());
    u.on_wheel(move |delta| {
        if let Some(u) = w.upgrade() {
            let mut app = c.borrow_mut();
            let App { motion, lyrics, .. } = &mut *app;
            if let Some(l) = lyrics {
                motion.wheel(&u, l, delta);
            }
        }
    });
    let (w, c) = (u.as_weak(), app.clone());
    u.on_action(move |a, i| {
        if let Some(u) = w.upgrade() {
            if let Err(e) = c.borrow_mut().action(&u, &a, i) {
                u.set_message(e.into())
            }
        }
    });
    let (w, c) = (u.as_weak(), app.clone());
    u.on_navigate(move |p| {
        if let Some(u) = w.upgrade() {
            c.borrow_mut().navigate(&u, &p)
        }
    });
    let c = app.clone();
    u.on_thumbnail(move |source, i| {
        if let Ok(a) = c.try_borrow() {
            a.thumb(source, i as usize)
        }
    });
    let (w, c) = (u.as_weak(), app.clone());
    u.on_seek(move |v| {
        if let Err(e) = c.borrow().transport.send(Cmd::Seek(v as u64)) {
            w.unwrap().set_message(e.into())
        }
    });
    let (w, c) = (u.as_weak(), app.clone());
    let cancel = app.clone();
    u.on_discard_preview(move || {
        if let Ok(app) = cancel.try_borrow() {
            let ops = app.ops.clone();
            if let Err(e) = app.db.submit(move |_| {
                ops.lock().unwrap().preview = None;
                Ok(())
            }) {
                eprintln!("{e}")
            }
        }
    });
    u.on_gain(move |v| {
        if let Err(e) = c.borrow().transport.send(Cmd::Gain(v)) {
            w.unwrap().set_message(e.into())
        }
    });
    let w = u.as_weak();
    u.on_chrome(move |a| {
        if a == "close" {
            let _ = slint::quit_event_loop();
        } else {
            let ui = w.unwrap();
            if a == "fullscreen" {
                ui.set_fullscreen_active(!ui.get_fullscreen_active());
                ui.window().set_fullscreen(ui.get_fullscreen_active());
            } else {
                dialog::chrome(hwnd(&ui), &a)
            }
        }
    });
    let timer = slint::Timer::default();
    let (w, c) = (u.as_weak(), app.clone());
    let panel: Rc<RefCell<Option<Rc<island::Panel>>>> = Rc::default();
    let current = panel.clone();
    let mut media = None;
    let mut last = None;
    let mut placed = false;
    timer.start(
        slint::TimerMode::Repeated,
        Duration::from_millis(40),
        move || {
            if let Some(u) = w.upgrade() {
                if !placed {
                    placed = true;
                    windows_motion::listen(&u);
                    match windows_media::Media::connect(&u) {
                        Ok(m) => media = Some(m),
                        Err(_) => u.set_message(
                            "Windows media controls unavailable. Use the player.".into(),
                        ),
                    }
                    if !fit_window(&u) {
                        u.set_message("Window placement unavailable".into());
                    }
                }
                windows_motion::refresh_if_changed(&u);
                let foreground = u.window().is_visible() && !u.window().is_minimized();
                if foreground != u.get_foreground() {
                    u.set_foreground(foreground);
                }
                c.borrow_mut().pump(&u);
                if !u.get_live_lyrics()
                    || !foreground
                    || u.get_page() != "Lyrics"
                    || !u.get_playing()
                {
                    c.borrow_mut().sync(&u);
                }
                if u.get_warp_moving()
                    && !u.get_live_lyrics()
                    && !u.window().is_minimized()
                    && u.window().is_visible()
                {
                    u.window().request_redraw();
                }
                if let Some(m) = &media {
                    let key = (
                        u.get_track(),
                        u.get_title_text(),
                        u.get_artist(),
                        u.get_playing(),
                    );
                    if last.as_ref() != Some(&key) {
                        if m.update(&u).is_err() {
                            u.set_message("Could not update Windows media controls.".into())
                        }
                        last = Some(key);
                    }
                }
                if u.get_island_open() && current.borrow().is_none() {
                    match island::Panel::open(&u) {
                        Ok(p) => *current.borrow_mut() = Some(p),
                        Err(e) => {
                            u.set_island_open(false);
                            u.set_message(e.into())
                        }
                    }
                } else if !u.get_island_open() && current.borrow().is_some() {
                    current.borrow_mut().take();
                }
                if let Some(p) = current.borrow().as_ref() {
                    p.sync(&u)
                }
            }
        },
    );
    u.show()?;
    let (w, c) = (u.as_weak(), app.clone());
    u.window().on_close_requested(|| {
        let _ = slint::quit_event_loop();
        slint::CloseRequestResponse::HideWindow
    });
    dropfiles::listen(&u, panel.clone(), move |paths| {
        let Some(u) = w.upgrade() else { return };
        if u.get_busy() || !u.get_modal().is_empty() {
            u.set_message("Finish this operation before dropping files.".into());
            return;
        }
        match c
            .borrow()
            .dispatch("audio".into(), String::new(), Default::default(), paths)
        {
            Ok(()) => {
                u.set_busy(true);
                u.set_message("Importing…".into())
            }
            Err(e) => u.set_message(e.into()),
        }
    });
    slint::run_event_loop()?;
    timer.stop();
    panel.borrow_mut().take();
    app.borrow_mut().shutdown()?;
    Ok(())
}
fn main() {
    if let Err(e) = run() {
        use windows_sys::Win32::UI::WindowsAndMessaging::*;
        let msg: Vec<_> = format!("GMusic could not continue. {e}\0")
            .encode_utf16()
            .collect();
        unsafe {
            MessageBoxW(
                std::ptr::null_mut(),
                msg.as_ptr(),
                windows_sys::core::w!("GMusic"),
                MB_ICONERROR,
            );
        }
    }
}
#[cfg(test)]
mod shutdown_tests {
    use super::*;
    #[test]
    fn discovery_preferences_precede_the_first_catalog() {
        let temp = tempfile::tempdir().unwrap();
        let mut lib = Library::open(temp.path()).unwrap();
        repo::put_pref_json(
            &mut lib.db,
            "nativeAppearance",
            &serde_json::json!({"autoArt":false, "autoLyrics":false}),
        )
        .unwrap();
        drop(lib);
        let mut app = App::new(temp.path().to_owned(), vec![]).unwrap();
        let receive = || app.rx.recv_timeout(Duration::from_secs(5)).unwrap();
        assert!(matches!(receive(), Reply::Startup { .. }));
        assert!(
            matches!(receive(), Reply::Appearance(p) if p["autoArt"] == false && p["autoLyrics"] == false)
        );
        assert!(matches!(receive(), Reply::Library(..)));
        assert!(matches!(receive(), Reply::Init(..)));
        app.shutdown().unwrap();
    }
    #[test]
    fn close_during_confirm_does_not_erase_imported_volume() {
        let temp = tempfile::tempdir().unwrap();
        let folder = temp.path().join("preview");
        let source = temp.path().join("backup.json");
        std::fs::write(&source,r#"{"app":"local-music","schemaVersion":1,"tracks":[],"lyrics":[],"playlists":[],"preferences":{"volume":0.25}}"#).unwrap();
        let mut app = App::new(folder.clone(), vec![]).unwrap();
        while !matches!(
            app.rx.recv_timeout(Duration::from_secs(3)).unwrap(),
            Reply::Init(..)
        ) {}
        app.pending_restores.set(0); // Startup restore already acknowledged.
        app.dispatch(
            "backup".into(),
            String::new(),
            Default::default(),
            vec![source],
        )
        .unwrap();
        app.dispatch(
            "import-confirm".into(),
            String::new(),
            Default::default(),
            vec![],
        )
        .unwrap();
        app.shutdown().unwrap();
        drop(app);
        let l = Library::open(&folder).unwrap();
        assert_eq!(l.session().unwrap().volume, Some(0.25));
    }
    #[test]
    fn exit_before_initial_reply_preserves_checkpoint() {
        let temp = tempfile::tempdir().unwrap();
        let l = Library::open(temp.path()).unwrap();
        let prior = serde_json::json!({"ids":["saved"],"index":0,"position_ms":4567,"volume":0.2});
        let mut l = l;
        repo::put_pref_json(&mut l.db, "native-session", &prior).unwrap();
        drop(l);
        let mut app = App::new(temp.path().to_owned(), vec![]).unwrap();
        app.shutdown().unwrap();
        drop(app);
        let l = Library::open(temp.path()).unwrap();
        assert_eq!(
            repo::get_pref_json(&l.db, "native-session").unwrap(),
            Some(prior)
        );
    }
}
