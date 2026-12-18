use crate::{Main, hwnd};
use slint::ComponentHandle;
use windows::{
    Foundation::TypedEventHandler,
    Media::{
        MediaPlaybackStatus as Status, MediaPlaybackType, SystemMediaTransportControls as Controls,
        SystemMediaTransportControlsButton as Button,
        SystemMediaTransportControlsButtonPressedEventArgs as Args,
    },
    Win32::{Foundation::HWND, System::WinRT::ISystemMediaTransportControlsInterop},
    core::{Result, factory},
};

pub struct Media(Controls, i64);
impl Media {
    pub fn connect(u: &Main) -> Result<Self> {
        let interop = factory::<Controls, ISystemMediaTransportControlsInterop>()?;
        // SAFETY: attached to the visible main window and disconnected before teardown.
        let controls: Controls = unsafe { interop.GetForWindow(HWND(hwnd(u) as _))? };
        controls.SetIsPlayEnabled(true)?;
        controls.SetIsPauseEnabled(true)?;
        controls.SetIsNextEnabled(true)?;
        controls.SetIsPreviousEnabled(true)?;
        let weak = u.as_weak();
        let token =
            controls.ButtonPressed(&TypedEventHandler::<Controls, Args>::new(move |_, args| {
                let button = args.ok()?.Button()?;
                let _ = weak.upgrade_in_event_loop(move |u| {
                    let command = match button {
                        Button::Play if !u.get_playing() => "toggle",
                        Button::Pause if u.get_playing() => "toggle",
                        Button::Next => "next",
                        Button::Previous => "previous",
                        _ => return,
                    };
                    u.invoke_action(command.into(), 0);
                });
                Ok(())
            }))?;
        Ok(Self(controls, token))
    }
    pub fn update(&self, u: &Main) -> Result<()> {
        let active = !u.get_track().is_empty();
        self.0.SetIsEnabled(active)?;
        if active {
            let display = self.0.DisplayUpdater()?;
            display.SetType(MediaPlaybackType::Music)?;
            let music = display.MusicProperties()?;
            music.SetTitle(&u.get_title_text().as_str().into())?;
            music.SetArtist(&u.get_artist().as_str().into())?;
            display.Update()?;
            self.0.SetPlaybackStatus(if u.get_playing() {
                Status::Playing
            } else {
                Status::Paused
            })?;
        }
        Ok(())
    }
}
impl Drop for Media {
    fn drop(&mut self) {
        let _ = self.0.RemoveButtonPressed(self.1);
        let _ = self.0.SetIsEnabled(false);
    }
}
