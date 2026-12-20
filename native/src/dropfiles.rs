use slint::{
    ComponentHandle, Timer, TimerMode,
    winit_030::{EventResult, WinitWindowAccessor, winit::event::WindowEvent},
};
use std::{cell::RefCell, path::PathBuf, rc::Rc, time::Duration};

/// Install after show(), when the main window has its native drop target.
pub fn listen(
    u: &crate::Main,
    panel: Rc<RefCell<Option<Rc<crate::island::Panel>>>>,
    on_files: impl Fn(Vec<PathBuf>) + 'static,
) {
    use slint::winit_030::winit::window::Theme;
    let window = u.window();
    window.with_winit_window(|w| u.set_system_light(w.theme() == Some(Theme::Light)));
    // Windows delivers one DroppedFile per item in a single shell drop.
    // Coalesce the burst before dispatching one import to the worker.
    let pending = Rc::new(RefCell::new(Vec::new()));
    let timer = Timer::default();
    let on_files = Rc::new(on_files);
    let weak = u.as_weak();
    window.on_winit_window_event(move |_, event| {
        if let Some(m) = weak.upgrade() {
            if matches!(
                event,
                WindowEvent::CursorMoved { .. }
                    | WindowEvent::MouseWheel { .. }
                    | WindowEvent::MouseInput { .. }
            ) && m.get_page() == "Lyrics"
            {
                m.invoke_reveal_lyric_tools();
            }
            if let WindowEvent::ThemeChanged(theme) = event {
                m.set_system_light(*theme == Theme::Light);
            }
            if m.get_intro_visible() && crate::island::escape(event) {
                m.set_intro_visible(false);
                return EventResult::PreventDefault;
            }
            if !m.get_modal().is_empty() && crate::island::escape(event) && !m.get_busy() {
                m.invoke_dismiss();
                return EventResult::PreventDefault;
            }
            if m.get_modal() == "Search" {
                use slint::winit_030::winit::{
                    event::ElementState,
                    keyboard::{Key, NamedKey},
                };
                if let WindowEvent::KeyboardInput { event, .. } = event
                    && event.state == ElementState::Pressed
                {
                    let step = match event.logical_key {
                        Key::Named(NamedKey::ArrowDown) => 1,
                        Key::Named(NamedKey::ArrowUp) => -1,
                        _ => 0,
                    };
                    if step != 0 {
                        use slint::Model;
                        let count = m.get_choices().row_count() as i32;
                        if count > 0 {
                            m.set_palette_index((m.get_palette_index() + step).rem_euclid(count));
                        }
                        return EventResult::PreventDefault;
                    }
                }
            }
            if m.get_island_open() && m.get_modal().is_empty() && crate::island::escape(event) {
                m.set_island_open(false);
                return EventResult::PreventDefault;
            }
        }
        if matches!(
            event,
            WindowEvent::Moved(..) | WindowEvent::ScaleFactorChanged { .. }
        ) {
            if let Some(p) = panel.borrow().as_ref() {
                p.reposition()
            }
        }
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
}
