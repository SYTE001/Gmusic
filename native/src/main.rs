use gmusic_probe::audio::{Input, Playback, State};
use raw_window_handle::{HasWindowHandle, RawWindowHandle};
use slint::{ComponentHandle, Timer, TimerMode};
use std::{
    error::Error,
    sync::mpsc::sync_channel,
    time::{Duration, Instant},
};
use windows_sys::Win32::{
    Foundation::{HWND, RECT},
    UI::WindowsAndMessaging::*,
};

slint::slint! {
    #[edition = "1.19"]
    import { Button, ListView, VerticalBox, HorizontalBox } from "std-widgets.slint";
    export component Panel inherits Window {
        title: "GMusic • Phase 1";
        preferred-width: 540px;
        preferred-height: 400px;
        in property <string> status: "Preparing MP3";
        in property <bool> paused: true;
        in property <bool> ended;
        callback toggle();
        callback seek();
        VerticalBox {
            Text { text: "Uji pemutaran musik"; font-size: 22px; }
            Text { text: "東京の夜   •   안녕하세요   •   Привет   •   مرحبا"; font-size: 18px; }
            Text { text: root.status; }
            HorizontalBox {
                Button { text: root.paused ? "Play" : "Pause"; enabled: !root.ended; clicked => { root.toggle(); } }
                Button { text: "Seek to 5 s"; enabled: !root.ended; clicked => { root.seek(); } }
                Button { text: "Show probe"; clicked => { root.probe(); } }
            }
            ListView {
                for index in 1000 : Text {
                    height: 32px;
                    text: "Lagu " + (index + 1) + "    ·    夜空    /    Музыка";
                    vertical-alignment: center;
                }
            }
        }
        callback probe();
    }
    export component Probe inherits Window {
        title: "GMusic HWND";
        no-frame: true;
        always-on-top: true;
        width: 220px;
        height: 48px;
        in-out property <int> hits;
        Button { text: "Input  " + root.hits; clicked => { root.hits += 1; debug("hit", root.hits); } }
    }
}

type Result<T> = std::result::Result<T, Box<dyn Error>>;

fn hwnd(window: &slint::Window) -> Result<HWND> {
    match window.window_handle().window_handle()?.as_raw() {
        RawWindowHandle::Win32(handle) => Ok(handle.hwnd.get() as HWND),
        _ => Err("Expected Win32".into()),
    }
}

fn show_probe(probe: &Probe) -> Result<()> {
    // SAFETY: both calls and the handle borrow stay on the owning window thread.
    unsafe {
        let before = GetForegroundWindow();
        probe.show()?;
        let handle = hwnd(probe.window())?;
        let mut bounds = RECT::default();
        let mut area = RECT::default();
        if GetWindowRect(handle, &mut bounds) == 0
            || SystemParametersInfoW(SPI_GETWORKAREA, 0, (&raw mut area).cast(), 0) == 0
        {
            return Err(std::io::Error::last_os_error().into());
        }
        let x = area.left + (area.right - area.left - (bounds.right - bounds.left)) / 2;
        if SetWindowPos(
            handle,
            HWND_TOPMOST,
            x,
            area.top,
            0,
            0,
            SWP_NOSIZE | SWP_NOACTIVATE,
        ) == 0
        {
            return Err(std::io::Error::last_os_error().into());
        }
        println!(
            "hwnd={handle:p} x={x} y={} focus_preserved={}",
            area.top,
            before == GetForegroundWindow()
        );
    }
    Ok(())
}

fn main() -> Result<()> {
    let start = Instant::now();
    let mut args = std::env::args_os().skip(1);
    let path = args
        .next()
        .ok_or("Usage: gmusic-probe FILE.mp3 [femtovg|software]")?;
    let renderer = args.next().unwrap_or_else(|| "software".into());
    let selector = slint::BackendSelector::new().backend_name("winit".into());
    match renderer.to_str() {
        Some("femtovg") => selector.require_opengl().renderer_name("femtovg".into()),
        Some("software") => selector.renderer_name("software".into()),
        _ => return Err("Unknown renderer".into()),
    }
    .select()?;

    let panel = Panel::new()?;
    let probe = Probe::new()?;
    let main_window = panel.as_weak();
    panel.on_probe(move || {
        if let Some(main) = main_window.upgrade() {
            println!("main HWND={:?}", hwnd(main.window()));
        }
        if let Err(err) = show_probe(&probe) {
            eprintln!("Probe: {err}");
        }
    });
    let (commands, rx) = sync_channel(8);
    let toggle = commands.clone();
    panel.on_toggle(move || {
        if let Err(e) = toggle.try_send(false) {
            eprintln!("{e}")
        }
    });
    panel.on_seek(move || {
        if let Err(e) = commands.try_send(true) {
            eprintln!("{e}")
        }
    });
    let (tx, display) = sync_channel(2);
    std::thread::spawn(move || {
        let mut audio = Playback::default();
        audio
            .sources
            .insert("probe".into(), Input::local(path.into()));
        audio.start(vec!["probe".into()], 0, false);
        let mut error = None;
        loop {
            match rx.recv_timeout(Duration::from_millis(50)) {
                Ok(seek) => {
                    error = None;
                    if seek {
                        audio.seek(Duration::from_secs(5))
                    } else if audio.wants_play() {
                        audio.pause()
                    } else {
                        audio.play()
                    }
                }
                Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
                _ => {}
            }
            if let Some(e) = audio.poll() {
                error = Some(format!("{e:?}"))
            }
            let status = error.clone().unwrap_or_else(|| {
                format!(
                    "{:?} {:.2} / {} s",
                    audio.state(),
                    audio.position().as_secs_f64(),
                    audio
                        .duration
                        .map_or("?".into(), |d| format!("{:.2}", d.as_secs_f64()))
                )
            });
            if let Err(std::sync::mpsc::TrySendError::Disconnected(_)) =
                tx.try_send((!audio.wants_play(), audio.state() == State::Ended, status))
            {
                break;
            }
        }
    });
    panel.show()?;
    println!(
        "requested={renderer:?} shown_ms={}",
        start.elapsed().as_millis()
    );
    let weak = panel.as_weak();
    let timer = Timer::default();
    timer.start(TimerMode::Repeated, Duration::from_millis(100), move || {
        if let Some(panel) = weak.upgrade() {
            if let Some((paused, ended, status)) = display.try_iter().last() {
                panel.set_paused(paused);
                panel.set_ended(ended);
                panel.set_status(status.into());
            }
        }
    });
    panel.window().on_close_requested(|| {
        if let Err(e) = slint::quit_event_loop() {
            eprintln!("{e}");
        }
        slint::CloseRequestResponse::HideWindow
    });
    slint::run_event_loop()?;
    Ok(())
}
