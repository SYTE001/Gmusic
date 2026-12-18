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
    slint::BackendSelector::new()
        .backend_name("winit".into())
        .renderer_name("software".into())
        .select()?;
    let probe = Probe::new()?;
    println!(
        "Rendering notifier on Winit software: {:?}",
        probe.window().set_rendering_notifier(|_, _| {})
    );
    Ok(())
}
