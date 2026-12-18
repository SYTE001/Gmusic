use raw_window_handle::{HasWindowHandle, RawWindowHandle};
use rodio::{Decoder, Player, Source, buffer::SamplesBuffer};
use slint::{ComponentHandle, Timer, TimerMode};
use std::{
    error::Error,
    fs::File,
    sync::{Arc, mpsc::sync_channel},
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
        title: "GMusic • Phase 0";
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

// Phase 0 only. Bound memory and keep the decoder and filesystem out of WASAPI.
fn sample(file: File) -> Result<SamplesBuffer> {
    let decoder = Decoder::try_from(file)?;
    let rate = decoder.sample_rate();
    let channels = decoder.channels();
    let limit = (rate.get() as usize * channels.get() as usize * 100).min(10_000_000);
    let pcm: Vec<_> = decoder.take(limit).collect();
    if pcm.is_empty() {
        return Err("No decodable samples".into());
    }
    Ok(SamplesBuffer::new(channels, rate, pcm))
}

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

    let source = sample(File::open(path)?)?;
    let length = source.total_duration().ok_or("Missing sample duration")?;
    let output = rodio::DeviceSinkBuilder::open_default_sink()?;
    println!("output={:?} sample={length:?}", output.config());
    let player = Arc::new(Player::connect_new(output.mixer()));
    player.pause();
    player.append(source);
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
    let audio = player.clone();
    panel.on_toggle(move || {
        if audio.is_paused() {
            audio.play();
        } else {
            audio.pause();
        }
        println!(
            "paused={} position={:?}",
            audio.is_paused(),
            audio.get_pos()
        );
    });
    // Rodio waits for seek feedback. Never wait on the UI thread.
    let (tx, rx) = sync_channel(1);
    let audio = player.clone();
    std::thread::spawn(move || {
        while rx.recv().is_ok() {
            match audio.try_seek(Duration::from_secs(5)) {
                Ok(()) => println!("seek position={:?}", audio.get_pos()),
                Err(e) => eprintln!("Seek failed: {e}"),
            }
        }
    });
    let audio_for_display = player.clone();
    panel.on_seek(move || {
        if length > Duration::from_secs(5) && !player.empty() {
            if let Err(e) = tx.try_send(()) {
                eprintln!("Seek unavailable: {e}");
            }
        } else {
            eprintln!("Seek outside sample");
        }
    });
    panel.show()?;
    println!(
        "requested={renderer:?} scale={} shown_ms={}",
        panel.window().scale_factor(),
        start.elapsed().as_millis()
    );
    let weak = panel.as_weak();
    let timer = Timer::default();
    let audio = audio_for_display;
    timer.start(TimerMode::Repeated, Duration::from_millis(150), move || {
        if let Some(panel) = weak.upgrade() {
            panel.set_paused(audio.is_paused());
            panel.set_ended(audio.empty());
            panel.set_status(if audio.empty() {
                "Sample ended".into()
            } else {
                format!(
                    "{:.2} / {:.2} s",
                    audio.get_pos().as_secs_f64(),
                    length.as_secs_f64()
                )
                .into()
            });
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

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reject_non_audio() {
        assert!(sample(File::open("Cargo.toml").unwrap()).is_err());
    }
    #[test]
    #[ignore = "requires the generated 90 s MP3"]
    fn fixture_seek() {
        let mut src = sample(
            File::open(std::env::var_os("PROBE_MP3").expect("set PROBE_MP3 to a 90 s MP3"))
                .unwrap(),
        )
        .unwrap();
        let hz = src.sample_rate().get() as usize * src.channels().get() as usize;
        assert!((src.total_duration().unwrap().as_secs_f32() - 90.).abs() < 0.2);
        src.try_seek(Duration::from_secs(5)).unwrap();
        assert!(src.by_ref().take(hz).map(f32::abs).fold(0.0, f32::max) > 0.001);
        assert!((src.count() as f64 / hz as f64 - 84.).abs() < 0.2);
    }
}
