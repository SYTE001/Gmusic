#![windows_subsystem = "windows"]
slint::slint! {
 #[edition = "1.19"]
 export { Island } from "../ui/island.slint";
 export { Main } from "../ui/main.slint";
 export { Song, PlaylistTile, Verse, Placement, Theme } from "../ui/theme.slint";
}
mod bindings;
mod jobs;
mod navigation;
mod playback;
mod track_details;
use jobs::{Reply, snapshot};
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
mod regular_glass;
mod glass;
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
    recovering: bool,
    enriching: bool,
    artwork_matches: HashMap<String, gmusic_probe::media::CoverMatches>,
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
            // Snapshot the startup gain before imports or catalog work. The
            // movie has its own renderer and never touches transport state.
            let saved = repo::get_pref_json(&lib.db, "native-session")?.unwrap_or_default();
            let volume = if saved["muted"] == true {
                0.
            } else {
                saved["volume"].as_f64().unwrap_or(0.9).clamp(0., 1.) as f32
            };
            send.send(Reply::Startup {
                volume,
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
            recovering: false,
            enriching: false,
            artwork_matches: Default::default(),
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
            intro: Some(intro::Intro::new()),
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
    fn pump(&mut self, u: &Main) {
        if let Some(intro) = &mut self.intro
            && !intro.advance(u, self.pending_restores.get() == 0)
        {
            self.intro = None;
            u.set_intro_visible(false);
            self.discovery.resume();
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
    } else {
        // Software backends need not implement rendering notifications.
        u.set_intro_ready(true);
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
    bindings::connect(&u, &app);
    let panel: Rc<RefCell<Option<Rc<island::Panel>>>> = Rc::default();
    let timer = bindings::start_timer(&u, &app, &panel);
    bindings::place_before_show(&u);
    u.show()?;
    bindings::fit_window(&u);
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
    let event_loop = slint::run_event_loop();
    timer.stop();
    if let Some(mut intro) = app.borrow_mut().intro.take() {
        intro.stop()
    }
    panel.borrow_mut().take();
    app.borrow_mut().shutdown()?;
    event_loop?;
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
            &serde_json::json!({"autoArt":false, "autoLyrics":false,"startupAnimation":false}),
        )
        .unwrap();
        repo::put_pref_json(
            &mut lib.db,
            "native-session",
            &serde_json::json!({"muted":true,"volume":0.65}),
        )
        .unwrap();
        drop(lib);
        let mut app = App::new(temp.path().to_owned(), vec![]).unwrap();
        let receive = || app.rx.recv_timeout(Duration::from_secs(5)).unwrap();
        assert!(matches!(receive(), Reply::Startup { show:false, volume, .. } if volume==0.));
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
