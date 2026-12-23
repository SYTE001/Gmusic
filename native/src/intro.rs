//! One-shot playback. Only compressed bytes live in the executable. The MTA
//! owns the source readers, mixer and presentation context until the final PTS.
use crate::{Main, hwnd};
use slint::ComponentHandle;
use std::{
    ffi::c_void,
    io::Write,
    os::windows::ffi::OsStrExt,
    sync::mpsc,
    thread,
    time::{Duration, Instant},
};
use windows::{
    Win32::{
        Media::MediaFoundation::*,
        System::Com::{COINIT_MULTITHREADED, CoInitializeEx, CoUninitialize},
    },
    core::{GUID, HRESULT, Interface, PCWSTR},
};
use windows_sys::Win32::{
    Foundation::{FreeLibrary, RECT},
    System::LibraryLoader::*,
    UI::WindowsAndMessaging::*,
};
mod video;
const MOVIE: &[u8] = include_bytes!("../ui/startup.mp4");
const AUDIO: u32 = MF_SOURCE_READER_FIRST_AUDIO_STREAM.0 as u32;
const VIDEO: u32 = MF_SOURCE_READER_FIRST_VIDEO_STREAM.0 as u32;
const END: Duration = Duration::from_secs(5);
type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

// Optional on Windows N. Resolve only the four factory/lifetime functions
// dynamically so a missing media pack cannot prevent process startup.
struct Library(*mut c_void);
impl Library {
    fn load(name: *const u16) -> Result<Self> {
        let module =
            unsafe { LoadLibraryExW(name, std::ptr::null_mut(), LOAD_LIBRARY_SEARCH_SYSTEM32) };
        if module.is_null() {
            return Err(std::io::Error::last_os_error().into());
        }
        Ok(Self(module))
    }
    fn symbol(&self, name: &std::ffi::CStr) -> Result<unsafe extern "system" fn() -> isize> {
        unsafe { GetProcAddress(self.0, name.as_ptr().cast()) }.ok_or("Missing media API".into())
    }
}
impl Drop for Library {
    fn drop(&mut self) {
        unsafe {
            FreeLibrary(self.0);
        }
    }
}
type Shutdown = unsafe extern "system" fn() -> HRESULT;
type Reader =
    unsafe extern "system" fn(PCWSTR, *mut c_void, *mut Option<IMFSourceReader>) -> HRESULT;
type Format = unsafe extern "system" fn(*mut Option<IMFMediaType>) -> HRESULT;
struct Media {
    shutdown: Shutdown,
    reader: Reader,
    format: Format,
    platform: Library,
    _readwrite: Library,
}
impl Drop for Media {
    fn drop(&mut self) {
        unsafe {
            let _ = (self.shutdown)();
        }
    }
}
impl Media {
    fn open() -> Result<Self> {
        let platform = Library::load(windows_sys::w!("mfplat.dll"))?;
        let readwrite = Library::load(windows_sys::w!("mfreadwrite.dll"))?;
        // SAFETY: system DLL exports with the SDK signatures, retained until
        // all readers and samples on this worker have been dropped.
        unsafe {
            let startup: unsafe extern "system" fn(u32, u32) -> HRESULT =
                std::mem::transmute(platform.symbol(c"MFStartup")?);
            let shutdown: Shutdown = std::mem::transmute(platform.symbol(c"MFShutdown")?);
            let format: Format = std::mem::transmute(platform.symbol(c"MFCreateMediaType")?);
            let reader: Reader =
                std::mem::transmute(readwrite.symbol(c"MFCreateSourceReaderFromURL")?);
            startup(MF_VERSION, MFSTARTUP_FULL).ok()?;
            Ok(Self {
                shutdown,
                reader,
                format,
                platform,
                _readwrite: readwrite,
            })
        }
    }
    // Request hardware H.264 decode without invoking the driver's
    // enhanced video presenter. Slint keeps its own OpenGL context.
    fn acceleration(&self) -> Result<IMFMediaType> {
        use windows::Win32::Graphics::{Direct3D::D3D_DRIVER_TYPE_HARDWARE, Direct3D11::*};
        unsafe {
            let mut device = None;
            D3D11CreateDevice(
                None,
                D3D_DRIVER_TYPE_HARDWARE,
                Default::default(),
                D3D11_CREATE_DEVICE_VIDEO_SUPPORT,
                None,
                D3D11_SDK_VERSION,
                Some(&mut device),
                None,
                None,
            )?;
            let create: unsafe extern "system" fn(
                *mut u32,
                *mut Option<IMFDXGIDeviceManager>,
            ) -> HRESULT = std::mem::transmute(self.platform.symbol(c"MFCreateDXGIDeviceManager")?);
            let (mut token, mut manager) = (0, None);
            create(&mut token, &mut manager).ok()?;
            let manager = manager.ok_or("Missing DXGI manager")?;
            let device = device.ok_or("No D3D11 device")?;
            // MF dispatches decode work across multiple D3D threads.
            let _ = device
                .cast::<ID3D11Multithread>()?
                .SetMultithreadProtected(true);
            manager.ResetDevice(&device, token)?;
            let mut attributes = None;
            (self.format)(&mut attributes).ok()?;
            let attributes = attributes.ok_or("No reader attributes")?;
            attributes.SetUnknown(&MF_SOURCE_READER_D3D_MANAGER, &manager)?;
            Ok(attributes)
        }
    }
    fn stream(
        &self,
        path: &[u16],
        index: u32,
        major: GUID,
        subtype: GUID,
        attributes: Option<&IMFMediaType>,
    ) -> Result<IMFSourceReader> {
        unsafe {
            let mut reader = None;
            (self.reader)(
                PCWSTR(path.as_ptr()),
                attributes.map_or(std::ptr::null_mut(), Interface::as_raw),
                &mut reader,
            )
            .ok()?;
            let r = reader.ok_or("No source reader")?;
            r.SetStreamSelection(MF_SOURCE_READER_ALL_STREAMS.0 as u32, false)?;
            r.SetStreamSelection(index, true)?;
            let mut format = None;
            (self.format)(&mut format).ok()?;
            let f = format.ok_or("Invalid output format")?;
            f.SetGUID(&MF_MT_MAJOR_TYPE, &major)?;
            f.SetGUID(&MF_MT_SUBTYPE, &subtype)?;
            r.SetCurrentMediaType(index, None, &f)?;
            Ok(r)
        }
    }
}

fn sample(reader: &IMFSourceReader, index: u32) -> Result<Option<(Duration, IMFSample)>> {
    unsafe {
        for _ in 0..16 {
            let (mut flags, mut pts, mut sample) = (0, 0, None);
            reader.ReadSample(
                index,
                0,
                None,
                Some(&mut flags),
                Some(&mut pts),
                Some(&mut sample),
            )?;
            if let Some(s) = sample {
                let time = Duration::from_nanos((pts.max(0) as u64).saturating_mul(100));
                return Ok(Some((time, s)));
            }
            if flags & MF_SOURCE_READERF_ENDOFSTREAM.0 as u32 != 0 {
                return Ok(None);
            }
        }
    }
    Err("Missing media samples".into())
}

// Lock only while copying PCM or uploading the two NV12 planes.
fn with_bytes(s: &IMFSample, consume: impl FnOnce(&[u8]) -> Result<()>) -> Result<()> {
    unsafe {
        let buffer = s.ConvertToContiguousBuffer()?;
        let (mut data, mut len) = (std::ptr::null_mut(), 0);
        buffer.Lock(&mut data, None, Some(&mut len))?;
        let result = if data.is_null() {
            Err("Empty sample".into())
        } else {
            consume(std::slice::from_raw_parts(data, len as usize))
        };
        buffer.Unlock()?;
        result?;
        Ok(())
    }
}

// Five seconds of mono float PCM are under 1 MiB. Preparing them before
// starting either clock avoids starving the mixer during graphics startup.
fn audio(
    m: &Media,
    path: &[u16],
    gain: f32,
) -> Result<(rodio::MixerDeviceSink, rodio::buffer::SamplesBuffer)> {
    let r = m.stream(path, AUDIO, MFMediaType_Audio, MFAudioFormat_Float, None)?;
    let format = unsafe { r.GetCurrentMediaType(AUDIO)? };
    let rate = unsafe { format.GetUINT32(&MF_MT_AUDIO_SAMPLES_PER_SECOND)? };
    if rate != 44100 || unsafe { format.GetUINT32(&MF_MT_AUDIO_NUM_CHANNELS)? } != 1 {
        return Err("Unexpected intro audio format".into());
    }
    // The MP4 edit list skips one 1024-sample AAC encoder delay. The
    // Windows source reader returns all 217 packets, including priming.
    const PRIMING: usize = 1024;
    let length = rate as usize * END.as_secs() as usize;
    let mut pcm = vec![0f32; length + PRIMING];
    let mut count = 0;
    while let Some((pts, packet)) = sample(&r, AUDIO)? {
        with_bytes(&packet, |data| {
            let start = (pts.as_secs_f64() * rate as f64).round() as usize;
            for (s, b) in pcm.iter_mut().skip(start).zip(data.as_chunks::<4>().0) {
                *s = f32::from_le_bytes(*b) * gain;
            }
            Ok(())
        })?;
        count += 1;
        if count > 256 {
            return Err("Invalid intro audio duration".into());
        }
    }
    if count == 217 {
        pcm.copy_within(PRIMING.., 0);
    }
    pcm.truncate(length);
    let mut sink = rodio::DeviceSinkBuilder::from_default_device()?.open_sink_or_fallback()?;
    sink.log_on_drop(false);
    Ok((
        sink,
        rodio::buffer::SamplesBuffer::new(1.try_into()?, rate.try_into()?, pcm),
    ))
}

enum Command {
    Stop,
}
fn play(window: isize, volume: f32, commands: mpsc::Receiver<Command>) -> Result<()> {
    let opening = Instant::now();
    let mut file = tempfile::Builder::new()
        .prefix("gmusic-")
        .suffix(".mp4")
        .tempfile()?;
    file.write_all(MOVIE)?;
    let path = file.into_temp_path();
    let wide: Vec<_> = path.as_os_str().encode_wide().chain([0]).collect();
    let media = Media::open()?;
    let reader = media
        .acceleration()
        .and_then(|attrs| {
            media.stream(
                &wide,
                VIDEO,
                MFMediaType_Video,
                MFVideoFormat_NV12,
                Some(&attrs),
            )
        })
        .or_else(|e| {
            eprintln!("Video acceleration unavailable: {e}");
            media.stream(&wide, VIDEO, MFMediaType_Video, MFVideoFormat_NV12, None)
        })?;
    let format = unsafe { reader.GetCurrentMediaType(VIDEO)? };
    if unsafe { format.GetUINT64(&MF_MT_FRAME_SIZE)? } != (1920u64 << 32 | 1080) {
        return Err("Invalid intro dimensions".into());
    }
    let mut screen = video::Screen::new(window as _)?;
    let stopped = || !matches!(commands.try_recv(), Err(mpsc::TryRecvError::Empty));
    if stopped() {
        return Ok(());
    }
    let sound = if volume > 0. {
        audio(&media, &wide, volume)
            .map_err(|e| eprintln!("Intro audio unavailable: {e}"))
            .ok()
    } else {
        None
    };
    if stopped() {
        return Ok(());
    }
    let (sink, mut samples) = sound.unzip();
    let mut origin = None;
    let mut start: Option<Instant> = None;
    let (mut frames, mut late, mut missed) = (0, 0, 0);
    // Retain at most three decoder-owned surfaces, with no extra pixel copies.
    // Warm up decoding and the first upload before starting either stream.
    let mut pending = std::collections::VecDeque::with_capacity(3);
    let mut eos = false;
    loop {
        while !eos && pending.len() < 3 {
            if stopped() {
                return Ok(());
            }
            if let Some(frame) = sample(&reader, VIDEO)? {
                pending.push_back(frame)
            } else {
                eos = true
            }
        }
        let Some((pts, frame)) = pending.pop_front() else {
            break;
        };
        // The H.264 decoder reports presentation timestamps relative to
        // decode time. Frame zero, not the first DTS, starts the movie.
        let zero = *origin.get_or_insert(pts);
        let pts = pts.saturating_sub(zero);
        if pts >= END || frames >= 300 {
            return Err("Invalid movie timeline".into());
        }
        // If a refresh was lost, never let a stale surface push all later
        // frames out of sync. Keep both ends and use the next real PTS.
        let next = pending.front().map(|(t, _)| t.saturating_sub(zero));
        if let (Some(clock), Some(next)) = (start, next)
            && clock.elapsed() >= next
        {
            missed += 1;
            frames += 1;
            continue;
        }
        with_bytes(&frame, |data| screen.upload(data))?;
        screen.draw()?;
        let clock = *start.get_or_insert_with(|| {
            eprintln!("Startup preroll {:.3}s", opening.elapsed().as_secs_f64());
            let now = Instant::now();
            if let (Some(sink), Some(buf)) = (&sink, samples.take()) {
                sink.mixer().add(buf)
            }
            now
        });
        if let Some(wait) = pts.checked_sub(clock.elapsed()) {
            thread::sleep(wait)
        }
        if clock.elapsed() > pts + Duration::from_millis(17) {
            late += 1
        }
        screen.present()?;
        frames += 1;
    }
    if frames != 300 {
        return Err("Incomplete intro stream".into());
    }
    if let Some(clock) = start {
        if let Some(wait) = END.checked_sub(clock.elapsed()) {
            let _ = commands.recv_timeout(wait);
        }
        eprintln!(
            "Startup movie: {frames} frames in {:.3}s, {missed} expired, {late} submitted >17 ms late",
            clock.elapsed().as_secs_f64()
        );
    }
    Ok(())
}

struct Surface {
    opened: Instant,
    child: *mut c_void,
    size: (i32, i32),
    commands: mpsc::Sender<Command>,
    worker: thread::JoinHandle<()>,
}
impl Surface {
    fn begin(u: &Main, volume: f32) -> Result<Self> {
        let parent = hwnd(u) as *mut c_void;
        let size = client(parent)?;
        // The window class has no erase brush. Its first pixels come from
        // the already black parent, never a system-colored static control.
        let class = windows_sys::w!("GMusicStartupVideo");
        let instance = unsafe { GetModuleHandleW(std::ptr::null()) };
        let wc = WNDCLASSW {
            style: CS_OWNDC,
            lpfnWndProc: Some(DefWindowProcW),
            hInstance: instance,
            lpszClassName: class,
            ..Default::default()
        };
        if unsafe { RegisterClassW(&wc) } == 0 {
            return Err(std::io::Error::last_os_error().into());
        }
        // A disabled child never steals keyboard focus or pointer capture.
        let child = unsafe {
            CreateWindowExW(
                0,
                class,
                std::ptr::null(),
                WS_CHILD | WS_VISIBLE | WS_DISABLED,
                0,
                0,
                size.0,
                size.1,
                parent,
                std::ptr::null_mut(),
                instance,
                std::ptr::null(),
            )
        };
        if child.is_null() {
            unsafe {
                UnregisterClassW(class, instance);
            }
            return Err(std::io::Error::last_os_error().into());
        }
        let window = child as isize;
        let (commands, rx) = mpsc::channel();
        let worker = thread::Builder::new()
            .name("startup media".into())
            .spawn(move || {
                if unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) }.is_ok() {
                    if let Err(e) = play(window, volume, rx) {
                        eprintln!("Startup movie skipped: {e}")
                    }
                    unsafe { CoUninitialize() }
                }
            })
            .inspect_err(|_| unsafe {
                DestroyWindow(child);
                UnregisterClassW(class, instance);
            })?;
        Ok(Self {
            opened: Instant::now(),
            child,
            size,
            commands,
            worker,
        })
    }
    fn resize(&mut self, u: &Main) {
        if let Ok(size) = client(hwnd(u) as _)
            && size != self.size
        {
            self.size = size;
            unsafe {
                SetWindowPos(
                    self.child,
                    std::ptr::null_mut(),
                    0,
                    0,
                    size.0,
                    size.1,
                    SWP_NOACTIVATE | SWP_NOZORDER,
                );
            }
        }
    }
}
fn client(parent: *mut c_void) -> Result<(i32, i32)> {
    let mut r = RECT::default();
    if unsafe { GetClientRect(parent, &mut r) } == 0 || r.right <= 0 || r.bottom <= 0 {
        return Err("Window unavailable".into());
    }
    Ok((r.right, r.bottom))
}
impl Drop for Surface {
    fn drop(&mut self) {
        let _ = self.commands.send(Command::Stop);
        unsafe {
            DestroyWindow(self.child);
            UnregisterClassW(
                windows_sys::w!("GMusicStartupVideo"),
                GetModuleHandleW(std::ptr::null()),
            );
        }
    }
}

pub struct Intro {
    created: Instant,
    request: Option<(bool, f32)>,
    surface: Option<Surface>,
    finished: bool,
    prepared: bool,
    pub details_ready: bool,
}
impl Intro {
    pub fn new() -> Self {
        Self {
            created: Instant::now(),
            request: None,
            surface: None,
            finished: false,
            prepared: false,
            details_ready: false,
        }
    }
    // On process exit allow the MTA to close the source and remove its
    // temporary file. Keep servicing synchronous window messages meanwhile.
    pub fn stop(&mut self) {
        if let Some(surface) = &self.surface {
            let _ = surface.commands.send(Command::Stop);
            let start = Instant::now();
            while !surface.worker.is_finished() && start.elapsed() < Duration::from_secs(2) {
                unsafe {
                    let mut msg = MSG::default();
                    PeekMessageW(&mut msg, std::ptr::null_mut(), 0, 0, PM_NOREMOVE);
                }
                thread::sleep(Duration::from_millis(4));
            }
        }
    }
    pub fn configure(&mut self, show: bool, volume: f32) {
        self.request = Some((show, volume))
    }
    pub fn advance(&mut self, u: &Main, restored: bool) -> bool {
        let elapsed = self.created.elapsed();
        if !u.get_intro_visible() {
            return false;
        }
        // Never let a delayed database open or a minimized window subtract
        // time from the movie. The worker has its own decoder timeout.
        if self.surface.is_none() && !self.finished && elapsed > Duration::from_secs(12) {
            self.finished = true;
        }
        if let Some(surface) = &mut self.surface {
            surface.resize(u);
            if !surface.worker.is_finished() {
                if surface.opened.elapsed() < Duration::from_secs(12) {
                    return true;
                }
                eprintln!("Startup decoder timeout");
            }
            self.surface.take();
            self.finished = true;
        }
        if !self.finished
            && u.get_intro_ready()
            && !u.window().is_minimized()
            && let Some((show, volume)) = self.request.take()
        {
            if show && !u.get_reduced() {
                match Surface::begin(u, volume) {
                    Ok(surface) => {
                        self.surface = Some(surface);
                        return true;
                    }
                    Err(e) => eprintln!("Startup movie skipped: {e}"),
                }
            } else {
                u.set_intro_fade(false);
            }
            self.finished = true;
        }
        if !self.finished {
            return true;
        }
        let ready = restored && (u.get_track().is_empty() || self.details_ready);
        if !ready && elapsed < Duration::from_secs(15) {
            u.set_intro_loading(true);
            return true;
        }
        if !self.prepared {
            self.prepared = true;
            u.set_intro_loading(false);
            u.window().request_redraw();
            return true;
        }
        false
    }
}
