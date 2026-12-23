//! Track selection, artwork requests and synchronized lyric presentation.
use super::*;

impl App {
    pub(super) fn thumbnail_rows(&self, source: i32) -> &Rows {
        match source {
            1 => &self.recent,
            2 => &self.upcoming,
            3 => &self.playlist_covers,
            _ => &self.rows,
        }
    }
    pub(super) fn thumb(&self, source: i32, i: usize) {
        let rows = self.thumbnail_rows(source);
        let Some(t) = rows.at(i) else { return };
        let size = if matches!(source, 1 | 3) || matches!(rows.page.as_str(), "Albums" | "Home") {
            360
        } else {
            84
        };
        let online = self.cover_request(t);
        let (id, art, tx, epoch) = (
            t.id.clone(),
            self.art.clone(),
            self.tx.clone(),
            self.epoch.clone(),
        );
        let n = epoch.load(std::sync::atomic::Ordering::Relaxed);
        let key = id.clone();
        let scheduled = self.db.submit(move |l| {
            if n == epoch.load(std::sync::atomic::Ordering::Relaxed) {
                if let Some(p) = art.lock().unwrap().load(l, &id, size)? {
                    let _ = tx.send(Reply::Thumb(n, source, i, id, p));
                } else if let Some(sender) = online {
                    let query = gmusic_probe::media::prepare_cover(&l.db, &l.art, &id)?;
                    if sender.capacity() <= 1
                        || sender
                            .try_send((id.clone(), query, discovery::CoverKind::Automatic, None))
                            .is_err()
                    {
                        let _ = tx.send(Reply::Updated(id, false));
                    }
                }
            } else if online.is_some() {
                let _ = tx.send(Reply::Updated(id, false));
            }
            Ok(())
        });
        if scheduled.is_err() {
            self.cover_attempts.borrow_mut().remove(&key);
        }
    }
    pub(super) fn cover_request(
        &self,
        t: &gmusic_probe::persistence::models::TrackDto,
    ) -> Option<discovery::CoverJobs> {
        if !self.auto_art || self.recovering || t.custom_artwork == Some(true) {
            return None;
        }
        let mut attempts = self.cover_attempts.borrow_mut();
        if attempts
            .get(&t.id)
            .is_some_and(|at| at.elapsed() < Duration::from_secs(300))
        {
            return None;
        }
        if attempts.len() >= 1024 {
            attempts.retain(|_, at| at.elapsed() < Duration::from_secs(300));
        }
        if attempts.len() >= 1024 {
            return None;
        }
        attempts.insert(t.id.clone(), std::time::Instant::now());
        Some(self.discovery.covers.clone())
    }
    pub(super) fn details(&mut self, u: &Main, id: String) -> Result<(), String> {
        self.details_generation = self.details_generation.wrapping_add(1);
        let generation = self.details_generation;
        let changed = id != u.get_track().as_str();
        if changed {
            self.cancel_lookup(u);
        }
        u.set_artwork_pending(self.artwork_matches.contains_key(&id));
        let t = self.catalog.track(&id);
        u.set_title_text(t.map_or("Nothing playing", |t| t.title.as_str()).into());
        u.set_artist(t.map_or("", |t| t.artist.as_str()).into());
        u.set_album(t.map_or("", |t| t.album.as_str()).into());
        u.set_liked(t.is_some_and(|t| t.is_liked));
        if changed {
            if matches!(u.get_modal().as_str(), "Search lyrics" | "Lyrics matches") {
                u.invoke_dismiss();
            }
            self.pending_matches = None;
            u.set_match_count(0);
            u.set_discovery_status(Default::default());
            u.set_cover_status(Default::default());
            u.set_track(id.as_str().into());
            if t.is_none() {
                self.picture = None;
                u.set_stage(Image::default());
                u.set_backdrop(Image::default());
                u.set_cover(Image::default());
                u.set_tint(slint::Color::default());
            }
            self.motion.reset();
            u.set_placements(Default::default());
            u.set_lines(Default::default());
            u.set_offset(0);
            u.set_active_line(-1);
            self.lyrics = None;
        }
        let Some(t) = t else { return Ok(()) };
        if gmusic_probe::artwork::recording::queries(t).is_empty() {
            u.set_cover_status("Add an artist to find artwork automatically.".into());
        } else {
            u.set_cover_status(Default::default());
        }
        let online = self.cover_request(t);
        let words = (u.get_auto_lyrics()
            && (changed || u.get_discovery_status().is_empty())
            && self.manual_search.is_none()
            && self.lyrics.is_none())
        .then(|| (self.discovery.lyrics.clone(), self.discovery.lyrics.reset()));
        let discovering = words.is_some();
        if discovering {
            u.set_discovery_status("Finding lyrics…".into());
        }
        let (tx, art) = (self.tx.clone(), self.art.clone());
        self.db
            .submit(move |l| {
                let lyrics = match repo::get_lyrics(&l.db, &id) {
                    Ok(lyrics) => lyrics,
                    Err(error) => {
                        if let Some((_, generation)) = words {
                            let message = format!("Could not read lyrics. {error} Retry search.");
                            let _ = tx.send(Reply::Lyrics(generation, id, Err(message)));
                            return Ok(());
                        }
                        return Err(error);
                    }
                };
                let pic = art.lock().unwrap().load(l, &id, 600);
                if lyrics.is_none()
                    && let Some((sender, generation)) = words
                {
                    let query = gmusic_probe::media::prepare_lyrics(&l.db, &id);
                    sender.submit(generation, id.clone(), query, None);
                }
                let missing_cover = matches!(pic, Ok(None));
                let error = pic.as_ref().err().cloned();
                let _ = tx.send(Reply::Details(
                    generation,
                    id.clone(),
                    lyrics,
                    pic.ok().flatten(),
                ));
                if missing_cover && let Some(sender) = online {
                    let query = gmusic_probe::media::prepare_cover(&l.db, &l.art, &id)?;
                    if sender.capacity() <= 1
                        || sender
                            .try_send((id.clone(), query, discovery::CoverKind::Automatic, None))
                            .is_err()
                    {
                        let _ = tx.send(Reply::Updated(id.clone(), false));
                    }
                }

                error.map_or(Ok(()), Err)
            })
            .inspect_err(|_| {
                if discovering {
                    u.set_discovery_status("Library busy. Retry search.".into());
                }
            })
    }
    pub(super) fn cancel_lookup(&mut self, u: &Main) {
        self.discovery.lyrics.reset();
        if self.manual_search.take().is_some() {
            u.set_busy(false);
            u.set_message(Default::default());
            u.set_discovery_status(Default::default());
        }
    }

    pub(super) fn search_lyrics(
        &mut self,
        u: &Main,
        id: String,
        title: String,
        artist: String,
    ) -> Result<(), String> {
        let jobs = self.discovery.lyrics.clone();
        let generation = jobs.reset();
        let request = (id.clone(), title.clone(), artist.clone());
        self.db.submit(move |l| {
            let query = gmusic_probe::media::prepare_lyrics(&l.db, &id);
            jobs.submit(generation, id, query, Some((title, artist)));
            Ok(())
        })?;
        self.pending_matches = None;
        u.set_match_count(0);
        self.manual_search = Some(request);
        u.set_discovery_status("Finding lyrics...".into());
        u.set_message("Searching lyrics providers...".into());
        u.set_busy(true);
        Ok(())
    }

    pub(super) fn install_lyrics(&mut self, u: &Main, lyrics: Option<TrackLyricsDto>) {
        if self.lyrics != lyrics {
            if self.lyrics.as_ref().map(|l| &l.lines) != lyrics.as_ref().map(|l| &l.lines) {
                let lines = lyrics.as_ref().map_or(&[][..], |l| l.lines.as_slice());
                u.set_lines(list(
                    lines
                        .iter()
                        .enumerate()
                        .map(|(i, l)| Verse {
                            gap: lyric_motion::gap(lines, i).is_some(),
                            text: l.text.as_str().into(),
                            timed: l.time_ms.is_some(),
                        })
                        .collect(),
                ));
            }
            u.set_offset(lyrics.as_ref().map_or(0, |l| l.offset_ms as i32));
            self.lyrics = lyrics;
            self.motion.reset();
            u.set_active_line(
                self.lyrics
                    .as_ref()
                    .and_then(|l| visual::active(l, u.get_position() as u64))
                    .map_or(-1, |(i, _)| i as i32),
            );
            u.invoke_reset_follow();
            self.sync(u);
        }
    }
    pub(super) fn sync(&mut self, u: &Main) {
        let visible =
            u.get_page() == "Lyrics" && u.window().is_visible() && !u.window().is_minimized();
        if visible != self.visible_lyrics {
            self.visible_lyrics = visible;
            self.motion.seek(u);
        }
        if !visible || self.lyrics.is_none() {
            if u.get_live_lyrics() {
                u.set_live_lyrics(false);
            }
            return;
        }
        let pos = self
            .media
            .as_ref()
            .and_then(|m| m.read())
            .map_or(u.get_position() as u64, |p| p.as_millis() as u64);
        if let Some(l) = &self.lyrics {
            self.motion.update(u, l, pos);
        }
    }
}
