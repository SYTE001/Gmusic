//! Apply transport events and checkpoint the session on the UI thread.
use super::*;

impl App {
    pub(super) fn queue_view(&mut self, u: &Main) {
        u.set_queue_drag(-1);
        u.set_queue_drop(-1);
        self.upcoming = self.catalog.view("Queue", "", "", &self.queue);
        u.set_upcoming(self.upcoming.clone().into());
    }
    pub(super) fn update(&mut self, u: &Main, r: Update) -> Result<(), String> {
        match r {
            Update::Queue(ids, index) => {
                u.set_queue_index(if ids.is_empty() { -1 } else { index as i32 });
                self.queue = ids;
                self.queue_view(u);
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
                let state = match t.state {
                    gmusic_probe::audio::State::Idle => "Idle",
                    gmusic_probe::audio::State::Loading => "Loading",
                    gmusic_probe::audio::State::Playing => "Playing",
                    gmusic_probe::audio::State::Paused => "Paused",
                    gmusic_probe::audio::State::Buffering => "Buffering",
                    gmusic_probe::audio::State::Ended => "Ended",
                    gmusic_probe::audio::State::Failed => "Failed",
                };
                if u.get_state() != state {
                    u.set_state(state.into());
                }
                u.set_playing(t.playing);
                u.set_muted(t.muted);
                u.set_volume(t.volume);
                u.set_shuffle(t.shuffle);
                u.set_repeat_mode(t.repeat as i32);
                u.set_sleep_minutes(t.sleep);
                if u.get_position() as u64 / 1000 != t.position / 1000 {
                    u.set_elapsed(clock(t.position).into());
                }
                u.set_position(t.position as f32);
                // A paused restored queue has no decoder yet. Use the imported
                // duration for this track until the engine reports its own.
                let duration = if t.duration == 0 {
                    self.catalog
                        .track(&u.get_track())
                        .and_then(|song| song.duration_ms)
                        .and_then(|ms| u64::try_from(ms).ok())
                        .unwrap_or_default()
                } else {
                    t.duration
                };
                if u.get_duration() != duration as f32 {
                    u.set_duration(duration as f32);
                    u.set_length_text(clock(duration).into());
                }
                self.media = t.media;
                if self.discontinuity != t.discontinuity {
                    self.discontinuity = t.discontinuity;
                    self.motion.seek(u);
                }
                if u.get_page() != "Lyrics" {
                    let line = self
                        .lyrics
                        .as_ref()
                        .and_then(|l| visual::active(l, t.position))
                        .map_or(-1, |(i, _)| i as i32);
                    if line != u.get_active_line() {
                        u.set_active_line(line);
                    }
                }
            }
        }
        Ok(())
    }
    pub(super) fn history(&self, id: String, played: bool) -> Result<(), String> {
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
    pub(super) fn save_if_restored(&self, session: Session) -> Result<(), String> {
        if self.pending_restores.get() == 0 {
            self.db.submit(move |l| l.save_session(&session))?;
        }
        Ok(())
    }
    pub(super) fn shutdown(&mut self) -> Result<(), String> {
        if let Some(s) = self.transport.finish()
            && self.pending_restores.get() == 0
        {
            self.db.save_on_shutdown(s)?
        }
        Ok(())
    }
}
