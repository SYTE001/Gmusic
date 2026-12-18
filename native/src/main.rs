#![windows_subsystem = "windows"]
slint::slint! {
 #[edition = "1.19"]
 export { Island } from "../ui/island.slint";
 export { Main, Song, Verse } from "../ui/main.slint";
}
mod dialog;
mod dropfiles;
mod island;
mod mode;
mod transport;
mod visual;
mod windows_media;

mod actions;
mod migration;
mod model;
mod operations;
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
fn image(p: Picture) -> Image {
    Image::from_rgba8(
        slint::SharedPixelBuffer::<slint::Rgba8Pixel>::clone_from_slice(
            &p.bytes, p.width, p.height,
        ),
    )
}
enum Reply {
    ImportAborted,
    History(Box<gmusic_probe::persistence::models::TrackDto>),
    Library(Catalog, Vec<PlaylistDto>, HashMap<String, Input>),
    Init(Session, serde_json::Value),
    Details(String, Option<TrackLyricsDto>, Option<Picture>),
    Thumb(u64, usize, Picture),
    Done(String, Result<String, String>),
    Pick(String, String, Result<Vec<PathBuf>, String>),
}
struct App {
    catalog: Rc<Catalog>,
    rows: Rc<Rows>,
    playlists: Vec<PlaylistDto>,
    lyrics: Option<TrackLyricsDto>,
    group: Option<(String, String)>,
    transport: Transport,
    // The DB can be ahead of the controller during startup or import.
    // Only acknowledgements in transport FIFO order can enable writes.
    pending_restores: std::cell::Cell<usize>,
    queue: Vec<String>,
    db: Worker,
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
        let db = Worker::start(root)?;
        let (tx, rx) = mpsc::channel();
        let catalog = Rc::new(Catalog::new(vec![]));
        let rows = catalog.view("Home", "", "", &[], None);
        let ops = Arc::new(Mutex::new(Ops::default()));
        let (send, worker) = (tx.clone(), ops.clone());
        db.submit(move |lib| {
            if !files.is_empty() {
                let result = gmusic_probe::import::import(&mut lib.db, &lib.art, &files);
                let _ = send.send(Reply::Done("audio".into(), result));
            }
            snapshot(lib, &worker.lock().unwrap(), &send)?;
            send.send(Reply::Init(
                lib.session()?,
                repo::get_pref_json(&lib.db, "nativeAppearance")?.unwrap_or_default(),
            ))
            .map_err(|e| e.to_string())
        })?;
        Ok(Self {
            db,
            catalog,
            rows,
            tx,
            rx,
            ops,
            art: Default::default(),
            epoch: Default::default(),
            playlists: vec![],
            lyrics: None,
            group: None,
            transport: Transport::new(),
            pending_restores: std::cell::Cell::new(1),
            queue: vec![],
        })
    }
    fn prefs(&self, u: &Main) -> Result<(), String> {
        let p = serde_json::json!({"sort":u.get_sort().as_str(),"light":u.get_light(),"ambient":u.get_ambient(),"reduced":u.get_reduced(),"centered":u.get_centered(),"size":u.get_lyric_size()});
        self.db
            .submit(move |l| repo::put_pref_json(&mut l.db, "nativeAppearance", &p))
    }
    fn navigate(&mut self, u: &Main, page: &str) {
        self.group = None;
        u.set_query("".into());
        u.set_page(page.into());
        self.view(u)
    }
    fn view(&mut self, u: &Main) {
        u.set_selection_count(0);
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
        if let Some((_, s)) = &self.group {
            name = s.as_str().into()
        }
        u.set_heading(name);
        self.rows = self.catalog.view(
            &page,
            &u.get_sort(),
            &u.get_query(),
            ids,
            self.group.as_ref().map(|(a, b)| (a.as_str(), b.as_str())),
        );
        u.set_rows(self.rows.clone().into())
    }
    fn thumb(&self, i: usize) {
        let Some(t) = self.rows.at(i) else { return };
        let (id, art, tx, epoch) = (
            t.id.clone(),
            self.art.clone(),
            self.tx.clone(),
            self.epoch.clone(),
        );
        let n = epoch.load(std::sync::atomic::Ordering::Relaxed);
        let _ = self.db.submit(move |l| {
            if n == epoch.load(std::sync::atomic::Ordering::Relaxed) {
                if let Some(p) = art.lock().unwrap().load(l, &id, 84)? {
                    let _ = tx.send(Reply::Thumb(n, i, p));
                }
            }
            Ok(())
        });
    }
    fn details(&mut self, u: &Main, id: String) -> Result<(), String> {
        let t = self.catalog.track(&id);
        u.set_title_text(t.map_or("Nothing playing", |t| t.title.as_str()).into());
        u.set_artist(t.map_or("", |t| t.artist.as_str()).into());
        u.set_album(t.map_or("", |t| t.album.as_str()).into());
        u.set_liked(t.is_some_and(|t| t.is_liked));
        if id != u.get_track().as_str() {
            u.set_track(id.as_str().into());
            u.set_cover(Image::default());
            u.set_tint(slint::Color::from_rgb_u8(82, 104, 141));
            u.set_word("".into());
            u.set_lines(Default::default());
            u.set_offset(0);
            u.set_active_line(-1);
            self.lyrics = None;
        }
        if t.is_none() {
            return Ok(());
        }
        let (tx, art) = (self.tx.clone(), self.art.clone());
        self.db.submit(move |l| {
            let lyrics = repo::get_lyrics(&l.db, &id)?;
            let pic = art.lock().unwrap().load(l, &id, 600);
            let error = pic.as_ref().err().cloned();
            let _ = tx.send(Reply::Details(id, lyrics, pic.ok().flatten()));
            error.map_or(Ok(()), Err)
        })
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
                        if !matches!(a.as_str(), "lookup" | "backup" | "export") {
                            art.lock().unwrap().invalidate(&id);
                            snapshot(l, &ops, &tx)?;
                            if a == "import-confirm" {
                                let _ = tx.send(Reply::Init(
                                    l.session()?,
                                    repo::get_pref_json(&l.db, "nativeAppearance")?
                                        .unwrap_or_default(),
                                ));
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
            Reply::ImportAborted => self.pending_restores.update(|n| n.saturating_sub(1)),
            Reply::History(t) => {
                if let Some(&i) = self.catalog.by_id.get(&t.id) {
                    self.catalog
                        .history
                        .borrow_mut()
                        .insert(i, (t.last_played_at, t.availability == "missing"));
                    if matches!(u.get_page().as_str(), "Broken" | "Recent") {
                        self.view(u)
                    }
                }
            }
            Reply::Init(s, p) => {
                u.set_sort(p["sort"].as_str().unwrap_or("Added").into());
                u.set_light(p["light"] == true);
                u.set_ambient(p["ambient"] == true);
                u.set_reduced(p["reduced"] == true);
                u.set_centered(p["centered"] == true);
                u.set_lyric_size(p["size"].as_i64().unwrap_or(24).clamp(18, 32) as i32);
                self.transport.send(Cmd::Restore(s))?
            }
            Reply::Library(c, ps, inputs) => {
                self.transport.send(Cmd::Sources(inputs))?;
                self.catalog = Rc::new(c);
                if let Some(old) = self.playlists.get(u.get_playlist() as usize) {
                    u.set_playlist(
                        ps.iter()
                            .position(|p| p.id == old.id)
                            .map_or(-1, |i| i as i32),
                    )
                }
                u.set_playlists(list(ps.iter().map(|p| p.name.as_str().into()).collect()));
                self.playlists = ps;
                self.view(u);
                self.details(u, u.get_track().to_string())?;
            }
            Reply::Thumb(n, i, p) if n == self.epoch.load(std::sync::atomic::Ordering::Relaxed) => {
                self.rows.show_image(i, image(p))
            }
            Reply::Details(id, lyrics, pic) if id == u.get_track().as_str() => {
                if let Some(p) = pic {
                    let [r, g, b] = p.tint;
                    u.set_tint(slint::Color::from_rgb_u8(r, g, b));
                    u.set_cover(image(p))
                }
                u.set_lines(list(
                    lyrics
                        .iter()
                        .flat_map(|l| &l.lines)
                        .map(|l| Verse {
                            text: l.text.as_str().into(),
                            timed: l.time_ms.is_some(),
                        })
                        .collect(),
                ));
                u.set_offset(lyrics.as_ref().map_or(0, |l| l.offset_ms as i32));
                self.lyrics = lyrics;
                self.sync(u, u.get_position() as u64);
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
                if a == "backup" {
                    u.set_message("".into());
                    u.set_field(msg.into());
                    u.set_modal("Import library".into());
                } else if a == "lookup" {
                    u.set_message("".into());
                    u.set_choices(list(msg.lines().map(SharedString::from).collect()));
                    u.set_modal("Lyrics matches".into());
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
    fn sync(&self, u: &Main, pos: u64) {
        let pair = self.lyrics.as_ref().and_then(|l| visual::active(l, pos));
        u.set_active_line(pair.map_or(-1, |(i, _)| i as i32));
        u.set_word(match (pair, &self.lyrics) {
            (Some((i, Some(j))), Some(l)) => l.lines[i].words[j].text.as_str().into(),
            _ => "".into(),
        });
    }
    fn update(&mut self, u: &Main, r: Update) -> Result<(), String> {
        match r {
            Update::Queue(ids, index) => {
                u.set_queue_index(if ids.is_empty() { -1 } else { index as i32 });
                self.queue = ids;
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
                u.set_state(format!("{:?}", t.state).into());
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
                u.set_position(t.position as f32);
                u.set_duration(t.duration as f32);
                u.set_elapsed(clock(t.position).into());
                u.set_length_text(clock(t.duration).into());
                self.sync(u, t.position);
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
        while let Ok(r) = self.transport.updates.try_recv() {
            if let Err(e) = self.update(u, r) {
                u.set_message(e.into())
            }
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
    let mut gpu = false;
    let mut files = vec![];
    let mut args = std::env::args_os().skip(1);
    while let Some(a) = args.next() {
        if a == "--profile" {
            profile = PathBuf::from(args.next().ok_or("Missing profile root")?)
        } else if a == "--review-import" {
            review = Some(PathBuf::from(args.next().ok_or("Missing backup file")?));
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
        selector
            .renderer_name("femtovg".into())
            .require_opengl()
            .select()?
    } else {
        selector.renderer_name("software".into()).select()?
    }
    let u = Main::new()?;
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
    u.on_thumbnail(move |i| {
        if let Ok(a) = c.try_borrow() {
            a.thumb(i as usize)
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
            dialog::chrome(hwnd(&w.unwrap()), &a)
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
                c.borrow_mut().pump(&u);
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
