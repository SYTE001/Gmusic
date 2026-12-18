use slint::{
    ComponentHandle, Timer, TimerMode,
    winit_030::{EventResult, WinitWindowAccessor, winit::event::WindowEvent},
};
use std::{cell::RefCell, path::PathBuf, rc::Rc, time::Duration};

/// Install after show(), when the main window has its native drop target.
pub fn listen(u: &crate::Main, on_files: impl Fn(Vec<PathBuf>) + 'static) -> Result<(), String> {
    let window = u.window();
    if !window.has_winit_window() {
        return Err("File drop requires a visible winit window.".into());
    }

    // Windows delivers one DroppedFile per item in a single shell drop.
    // Coalesce the burst before dispatching one import to the worker.
    let pending = Rc::new(RefCell::new(Vec::new()));
    let timer = Timer::default();
    let on_files = Rc::new(on_files);
    window.on_winit_window_event(move |_, event| {
        let WindowEvent::DroppedFile(path) = event else {
            return EventResult::Propagate;
        };
        pending.borrow_mut().push(path.clone());
        if timer.running() {
            timer.restart();
        } else {
            let paths = pending.clone();
            let send = on_files.clone();
            timer.start(
                TimerMode::SingleShot,
                Duration::from_millis(30),
                move || {
                    send(paths.take());
                },
            );
        }
        EventResult::PreventDefault
    });
    Ok(())
}
