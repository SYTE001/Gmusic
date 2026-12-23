//! Run independently on Windows to check the preview renderer for custom GPU access.
use slint::ComponentHandle;
slint::slint! {
    #[edition = "1.19"]
    export component Probe inherits Window {
        width: 64px;
        height: 64px;
    }
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let gpu = std::env::args().any(|arg| arg == "--gpu");
    let renderer = if gpu { "femtovg" } else { "software" };
    let selector = slint::BackendSelector::new()
        .backend_name("winit".into())
        .renderer_name(renderer.into());
    if gpu {
        selector.require_opengl().select()?;
    } else {
        selector.select()?;
    }
    let probe = Probe::new()?;
    let window = probe.as_weak();
    let setup = probe.window().set_rendering_notifier(move |state, api| {
        if matches!(state, slint::RenderingState::RenderingSetup) {
            println!("{renderer}: {api:?}");
            if let slint::GraphicsAPI::NativeOpenGL { get_proc_address } = api {
                let address = get_proc_address(c"glGetString");
                if !address.is_null() {
                    // Called during setup on the thread with the current GL context.
                    let get_string: unsafe extern "system" fn(u32) -> *const std::ffi::c_char =
                        unsafe { std::mem::transmute(address) };
                    for (name, token) in [("renderer", 0x1F01), ("version", 0x1F02)] {
                        let value = unsafe { get_string(token) };
                        if !value.is_null() {
                            println!(
                                "{name}: {}",
                                unsafe { std::ffi::CStr::from_ptr(value) }.to_string_lossy()
                            );
                        }
                    }
                }
            }
        }
        if matches!(state, slint::RenderingState::AfterRendering) && window.upgrade().is_some() {
            let _ = slint::quit_event_loop();
        }
    });
    println!("Rendering notifier on {renderer}: {setup:?}");
    if setup.is_ok() {
        probe.run()?;
    }
    Ok(())
}
