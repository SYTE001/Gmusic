//! Submit library work and apply results in the order received.
use super::*;
use crate::{discovery::CoverKind, operations::Recovery};
use gmusic_probe::artwork::recording::metadata;
use gmusic_probe::media::CoverResult;

pub(super) enum Reply {
    Startup {
        show: bool,
        volume: f32,
        reduced: &'static str,
    },
    Statistics(String),
    ImportAborted,
    Metadata(Vec<metadata::Change>),
    MetadataIdle(Result<(), String>),
    MetadataReview(String, Vec<String>),
    Recover(Box<Recovery>),
    Cover(String, CoverKind, Result<Box<CoverResult>, String>),
    CoverSaved(String, CoverKind, Result<(), String>),
    LyricsProgress(u64, String),
    Lyrics(
        u64,
        String,
        Result<Box<gmusic_probe::media::LyricsMatches>, String>,
    ),
    Attached(u64, String),
    Updated(String, bool),
    History(Box<gmusic_probe::persistence::models::TrackDto>),
    Library(Catalog, Vec<PlaylistDto>, HashMap<String, Input>),
    Appearance(serde_json::Value),
    Init(Session),
    SavedLyrics(String, TrackLyricsDto),
    Details(u64, String, Option<TrackLyricsDto>, Option<Arc<Picture>>),
    Thumb(u64, i32, usize, String, Arc<Picture>),
    Done(String, Result<String, String>),
    Pick(String, String, Result<Vec<PathBuf>, String>),
}
impl Reply {
    pub(super) fn attachment(generation: u64, id: String, result: Result<bool, String>) -> Self {
        let reason = match result {
            Ok(true) => return Self::Attached(generation, id),
            Ok(false) => "Track or lyrics changed.".to_owned(),
            Err(error) => format!("Could not save lyrics. {error}"),
        };
        Self::Lyrics(generation, id, Err(format!("{reason} Retry search.")))
    }
}

#[test]
fn automatic_search_reports_storage_failure_to_the_original_request() {
    for result in [Ok(false), Err("Storage full".into())] {
        let reply = Reply::attachment(7, "a".into(), result);
        assert!(
            matches!(reply, Reply::Lyrics(7, id, Err(message)) if id == "a" && message.contains("Retry"))
        );
    }
    assert!(
        matches!(Reply::attachment(7, "a".into(), Ok(true)), Reply::Attached(7,id) if id == "a")
    );
}

pub(super) fn snapshot(lib: &Library, ops: &Ops, tx: &Sender<Reply>) -> Result<(), String> {
    let songs = repo::list_tracks(&lib.db)?;
    let inputs = songs
        .iter()
        .map(|t| (t.id.clone(), ops.input(lib, t)))
        .collect();
    tx.send(Reply::Library(
        Catalog::new(songs),
        repo::list_playlists(&lib.db)?,
        inputs,
    ))
    .map_err(|e| e.to_string())
}
impl App {
    pub(super) fn job(&self, u: &Main, a: &str, id: String, f: [String; 3]) -> Result<(), String> {
        if u.get_busy() {
            return Err("Please wait for the current operation.".into());
        }
        u.set_message("Working…".into());
        u.set_busy(true);
        if matches!(
            a,
            "backup" | "export" | "audio" | "folder" | "relink" | "lyrics" | "cover"
        ) {
            let (owner, tx, a) = (hwnd(u), self.tx.clone(), a.to_owned());
            std::thread::spawn(move || {
                let paths = dialog::pick(owner, &a);
                let _ = tx.send(Reply::Pick(a, id, paths));
            });
            return Ok(());
        }
        self.dispatch(a.to_owned(), id, f, vec![])
            .inspect_err(|_| u.set_busy(false))
    }
    pub(super) fn dispatch(
        &self,
        a: String,
        id: String,
        f: [String; 3],
        paths: Vec<PathBuf>,
    ) -> Result<(), String> {
        let importing = a == "import-confirm";
        let (ops, tx, art) = (self.ops.clone(), self.tx.clone(), self.art.clone());
        self.db.submit(move |l| {
            let mut ops = ops.lock().unwrap();
            let result = (|| {
                match a.as_str() {
                    "remove-batch" | "add-batch" | "order" => {
                        let mut ids: Vec<String> =
                            serde_json::from_str(&f[0]).map_err(|e| e.to_string())?;
                        if a == "remove-batch" {
                            l.remove(&ids)?
                        } else {
                            let mut old = repo::get_playlist(&l.db, &id)?
                                .ok_or("Playlist missing")?
                                .track_ids;
                            if a == "order" {
                                let expected: Vec<String> =
                                    serde_json::from_str(&f[1]).map_err(|e| e.to_string())?;
                                if old != expected {
                                    return Err("Playlist changed. Reopen it.".into());
                                }
                                let mut sorted = ids.clone();
                                sorted.sort();
                                old.sort();
                                if sorted != old {
                                    return Err("Playlist changed. Reopen it.".into());
                                }
                            } else {
                                let mut existing: std::collections::HashSet<_> =
                                    old.iter().cloned().collect();
                                old.extend(ids.into_iter().filter(|s| existing.insert(s.clone())));
                                ids = old
                            }
                            l.members(&id, ids)?
                        }
                    }
                    "like" => l.like(&id)?,
                    "remove" => l.remove(&[id])?,
                    "edit" => l.edit(&id, &f[0], &f[1], &f[2])?,
                    "create" => {
                        l.create_playlist(&f[0])?;
                    }
                    "delete" => repo::delete_playlist(&mut l.db, &id)?,
                    "rename" | "add-member" | "remove-member" => {
                        let target = if a == "rename" { &id } else { &f[0] };
                        let mut p = repo::list_playlists(&l.db)?
                            .into_iter()
                            .find(|p| &p.id == target)
                            .ok_or("Playlist unavailable")?;
                        if a == "rename" {
                            p.name = f[0].trim().into();
                            repo::put_playlist(&mut l.db, &p)?
                        } else {
                            if a == "add-member" {
                                if !p.track_ids.contains(&id) {
                                    p.track_ids.push(id.clone())
                                }
                            } else {
                                p.track_ids.retain(|x| x != &id)
                            }
                            l.members(target, p.track_ids)?
                        }
                    }
                    "reveal" => {
                        return dialog::reveal(std::path::Path::new(
                            &l.track(&id)?
                                .desktop_path
                                .ok_or("No original path available")?,
                        ))
                        .map(|_| String::new());
                    }
                    _ => {
                        let outcome = ops.run(l, &a, &id, f, paths);
                        if a == "logout" && outcome.is_err() {
                            snapshot(l, &ops, &tx)?;
                        }
                        if importing && outcome.is_err() {
                            let _ = tx.send(Reply::ImportAborted);
                        }
                        let msg = outcome?;
                        // Lyrics writes do not change the catalog or artwork. Deliver
                        // the committed offset before Done re-enables the controls.
                        if matches!(a.as_str(), "offset" | "edit-lyrics" | "lyrics" | "select") {
                            let saved =
                                repo::get_lyrics(&l.db, &id)?.ok_or("Saved lyrics unavailable.")?;
                            tx.send(Reply::SavedLyrics(id, saved))
                                .map_err(|e| e.to_string())?;
                            return Ok(msg);
                        }
                        if !matches!(a.as_str(), "backup" | "export") {
                            art.lock().unwrap().invalidate(&id);
                            if importing {
                                let appearance = repo::get_pref_json(&l.db, "nativeAppearance")?
                                    .unwrap_or_default();
                                tx.send(Reply::Appearance(appearance))
                                    .map_err(|e| e.to_string())?;
                            }
                            snapshot(l, &ops, &tx)?;
                            if importing {
                                let _ = tx.send(Reply::Init(l.session()?));
                            }
                        }
                        return Ok(msg);
                    }
                };
                snapshot(l, &ops, &tx)?;
                Ok(String::new())
            })();
            let _ = tx.send(Reply::Done(a, result));
            Ok(())
        })?;
        if importing {
            self.pending_restores.update(|n| n + 1);
        }
        Ok(())
    }

    pub(super) fn enrich_metadata(&mut self, changes: Vec<metadata::Change>) -> Result<(), String> {
        if changes.is_empty() && self.enriching {
            return Ok(());
        }
        let (tx, ops, queue, online) = (
            self.tx.clone(),
            self.ops.clone(),
            self.discovery.metadata.clone(),
            self.auto_art,
        );
        self.db
            .submit(move |lib| {
                let result = (|| -> Result<bool, String> {
                    if !changes.is_empty() && metadata::apply(&mut lib.db, changes)? {
                        snapshot(lib, &ops.lock().unwrap(), &tx)?;
                    }
                    if online {
                        metadata::resume(&lib.db)?
                    }
                    let pending = metadata::pending(&lib.db)?;
                    if pending.is_empty() {
                        return Ok(false);
                    }
                    queue
                        .try_send(pending)
                        .map_err(|_| "Metadata worker unavailable.")?;
                    Ok(true)
                })();
                if !matches!(result, Ok(true)) {
                    let _ = tx.send(Reply::MetadataIdle(result.map(|_| ())));
                }
                Ok(())
            })
            .inspect_err(|_| self.enriching = false)?;
        self.enriching = true;
        Ok(())
    }

    pub(super) fn recover_next(&mut self, u: &Main, mut scan: Box<Recovery>) -> Result<(), String> {
        if !self.auto_art || scan.ids.is_empty() {
            self.recovering = false;
            let msg = if self.auto_art {
                format!(
                    "Artwork saved for {}. {} unresolved. {}",
                    scan.saved, scan.unresolved, scan.reason
                )
            } else {
                "Artwork search stopped.".into()
            };
            u.set_message(msg.trim().into());
            if scan.saved > 0 {
                self.statistics()?;
            }
            return Ok(());
        }
        let sender = self.discovery.covers.clone();
        let tx = self.tx.clone();
        self.db
            .submit(move |l| {
                if let Some((id, q)) = scan.check(l) {
                    let job = (id, q, CoverKind::Recovery(scan), None);
                    match sender.try_send(job) {
                        Ok(()) => return Ok(()),
                        Err(e) => {
                            let (_, _, CoverKind::Recovery(mut pending), _) = e.into_inner() else {
                                unreachable!()
                            };
                            pending.failed("Artwork queue unavailable.".into());
                            scan = pending;
                        }
                    }
                }
                tx.send(Reply::Recover(scan)).map_err(|e| e.to_string())
            })
            .inspect_err(|_| self.recovering = false)
    }

    fn cover_finished(
        &mut self,
        u: &Main,
        id: &str,
        kind: CoverKind,
        status: Result<(), String>,
    ) -> Result<(), String> {
        if let Err(msg) = &status
            && id == u.get_track().as_str()
        {
            u.set_cover_status(msg.as_str().into())
        }
        match kind {
            CoverKind::Recovery(mut scan) => {
                match status {
                    Ok(()) => scan.saved += 1,
                    Err(msg) => scan.failed(msg),
                }
                self.recover_next(u, scan)?
            }
            CoverKind::Automatic => (),
            _ => u.set_message(
                status
                    .map(|_| "Artwork saved.".to_owned())
                    .unwrap_or_else(|e| e)
                    .into(),
            ),
        }
        Ok(())
    }

    pub(super) fn reply(&mut self, u: &Main, r: Reply) -> Result<(), String> {
        match r {
            Reply::Statistics(text) => u.set_storage(text.into()),
            Reply::ImportAborted => self.pending_restores.update(|n| n.saturating_sub(1)),
            Reply::History(t) => {
                if let Some(&i) = self.catalog.by_id.get(&t.id) {
                    self.catalog
                        .history
                        .borrow_mut()
                        .insert(i, (t.last_played_at, t.availability == "missing"));
                    if u.get_page() == "Settings" {
                        u.set_unavailable(self.catalog.unavailable_count());
                    }
                    if matches!(u.get_page().as_str(), "Broken" | "Recent" | "Home") {
                        self.view(u)
                    }
                }
            }
            Reply::Startup {
                show,
                reduced,
                volume,
            } => {
                u.set_motion_mode(reduced.into());
                if let Some(intro) = &mut self.intro {
                    intro.configure(show, volume)
                }
            }
            Reply::Appearance(p) => {
                u.set_sort(p["sort"].as_str().unwrap_or("Added").into());
                u.set_light(p["light"] == true);
                u.set_system_theme(p["systemTheme"] == true);
                let mode = p["dockMode"]
                    .as_str()
                    .filter(|s| matches!(*s, "Standard" | "Compact" | "Expanded"))
                    .unwrap_or("Auto");
                u.set_dock_mode(mode.into());
                u.set_art_tint(p["artTint"] != false);
                u.set_ambient(p["ambient"] == true);
                u.set_visual_mode(migration::visual_mode(&p["visualMode"]).into());
                u.set_motion_mode(migration::motion_mode(&p["reduced"]).into());
                u.set_startup_animation(p["startupAnimation"] != false);
                u.set_centered(p["centered"] == true);
                u.set_line_by_line(p["lineByLine"] == true);
                u.set_lyric_spacing(
                    p["lyricSpacing"].as_f64().unwrap_or(1.5).clamp(1.1, 2.2) as f32
                );
                u.set_collapsed(p["collapsed"] == true);
                self.auto_art = p["autoArt"] != false;
                self.discovery.art_enabled.send_replace(self.auto_art);
                u.set_auto_art(self.auto_art);
                u.set_auto_lyrics(p["autoLyrics"] != false);
                u.set_lyric_size(p["size"].as_i64().unwrap_or(32).clamp(18, 36) as i32);
            }
            Reply::Init(s) => {
                self.transport.send(Cmd::Restore(s))?;
                self.enrich_metadata(vec![])?;
            }
            Reply::MetadataReview(id, items) => {
                if u.get_modal() == "Edit track"
                    && u.get_target() == id.as_str()
                    && !items.is_empty()
                {
                    let suggestions = items.into_iter().take(3).collect::<Vec<_>>().join("\n");
                    u.set_message(suggestions.chars().take(220).collect::<String>().into());
                }
            }
            Reply::Metadata(changes) => self.enrich_metadata(changes)?,
            Reply::MetadataIdle(result) => {
                self.enriching = false;
                result?;
            }
            Reply::Library(c, ps, inputs) => {
                self.transport.send(Cmd::Sources(inputs))?;
                self.artwork_matches
                    .retain(|id, _| c.track(id).is_some_and(|t| t.custom_artwork != Some(true)));
                self.catalog = Rc::new(c);
                if self.catalog.songs.is_empty() {
                    self.library_offsets.clear();
                    self.library_tab = "Songs".into();
                    u.set_list_offset(0.0);
                }
                if let Some(old) = self.playlists.get(u.get_playlist() as usize) {
                    u.set_playlist(
                        ps.iter()
                            .position(|p| p.id == old.id)
                            .map_or(-1, |i| i as i32),
                    )
                }
                u.set_total(self.catalog.songs.len() as i32);
                if u.get_page() == "Settings" {
                    u.set_unavailable(self.catalog.unavailable_count());
                }
                u.set_liked_count(self.catalog.songs.iter().filter(|t| t.is_liked).count() as i32);
                u.set_playlists(list(ps.iter().map(|p| p.name.as_str().into()).collect()));
                let (tiles, covers) = self.catalog.playlist_tiles(&ps);
                self.playlist_covers = covers;
                u.set_playlist_covers(self.playlist_covers.clone().into());
                u.set_playlist_tiles(list(tiles));
                self.playlists = ps;
                self.queue_view(u);
                self.view(u);
                self.details(u, u.get_track().to_string())?;
            }
            Reply::Thumb(n, source, i, id, p)
                if n == self.epoch.load(std::sync::atomic::Ordering::Relaxed) =>
            {
                let rows = self.thumbnail_rows(source);
                if rows.at(i).is_some_and(|t| t.id == id) {
                    rows.show_image(i, image(p))
                }
            }
            Reply::Recover(scan) => self.recover_next(u, scan)?,
            Reply::Cover(id, kind, result) => {
                if !self.auto_art && !kind.explicit() {
                    self.cover_finished(u, &id, kind, Err("Artwork lookup disabled.".into()))?;
                } else {
                    match result.map(|r| *r) {
                        Ok(CoverResult::Update(update)) => {
                            let tx = self.tx.clone();
                            let art = self.art.clone();
                            let ops = self.ops.clone();
                            self.db
                                .submit(move |l| {
                                    let saved = if matches!(kind, CoverKind::Selected) {
                                        update.select(&mut l.db, &l.art)
                                    } else {
                                        update.apply(&mut l.db, &l.art)
                                    };
                                    if saved.is_ok() {
                                        art.lock().unwrap().invalidate(&id);
                                        metadata::cover_ready(&l.db, &id)?;
                                        if matches!(kind, CoverKind::Selected) {
                                            snapshot(l, &ops.lock().unwrap(), &tx)?;
                                        }
                                    }
                                    tx.send(Reply::CoverSaved(id, kind, saved))
                                        .map_err(|e| e.to_string())
                                })
                                .inspect_err(|_| self.recovering = false)?;
                        }
                        Ok(CoverResult::Matches(found)) => {
                            if id == u.get_track().as_str() {
                                u.set_artwork_pending(true)
                            }
                            self.artwork_matches.insert(id.clone(), found);
                            self.cover_finished(
                                u,
                                &id,
                                kind,
                                Err("View artwork matches in Track options.".into()),
                            )?;
                        }
                        Err(e) => self.cover_finished(u, &id, kind, Err(e))?,
                    }
                }
            }
            Reply::CoverSaved(id, kind, saved) => {
                let success = saved.is_ok();
                if success {
                    self.artwork_matches.remove(&id);
                    if self.auto_art {
                        self.enrich_metadata(vec![])?;
                    }
                }
                self.cover_finished(u, &id, kind, saved)?;
                if success {
                    self.reply(u, Reply::Updated(id, true))?
                }
            }
            Reply::Updated(id, false) => {
                self.cover_attempts.borrow_mut().remove(&id);
            }
            Reply::Attached(generation, id)
                if generation == self.discovery.lyrics.generation()
                    && id == u.get_track().as_str() =>
            {
                u.set_message("Lyrics matched and saved".into());
                self.details(u, id)?;
            }
            Reply::Updated(id, true) => {
                for (source, rows) in [
                    (0, &self.rows),
                    (1, &self.recent),
                    (2, &self.upcoming),
                    (3, &self.playlist_covers),
                ] {
                    if let Some(index) = rows.index_of(&id) {
                        self.thumb(source, index);
                    }
                }
                if id == u.get_track().as_str() {
                    self.details(u, id)?;
                }
            }
            Reply::LyricsProgress(generation, message)
                if generation == self.discovery.lyrics.generation() =>
            {
                if self.manual_search.is_some() {
                    u.set_message(message.as_str().into());
                }
                u.set_discovery_status(message.into());
            }
            Reply::Lyrics(generation, id, result)
                if generation == self.discovery.lyrics.generation()
                    && id == u.get_track().as_str()
                    && self.manual_search.is_some() =>
            {
                self.manual_search = None;
                u.set_busy(false);
                u.set_message(Default::default());
                u.set_discovery_status(Default::default());
                let found = result?;
                u.set_previews(list(
                    found
                        .previews()
                        .into_iter()
                        .map(SharedString::from)
                        .collect(),
                ));
                let labels = self
                    .ops
                    .try_lock()
                    .map_err(|_| "Library busy. Retry search.")?
                    .offer_matches(&id, *found)?;
                u.set_choices(list(labels.into_iter().map(SharedString::from).collect()));
                u.set_modal("Lyrics matches".into());
            }
            Reply::Lyrics(generation, id, result)
                if generation == self.discovery.lyrics.generation()
                    && u.get_auto_lyrics()
                    && id == u.get_track().as_str()
                    && self.lyrics.is_none() =>
            {
                match result {
                    Ok(found)
                        if found
                            .result()
                            .candidates
                            .first()
                            .is_some_and(|c| c.auto_acceptable) =>
                    {
                        let tx = self.tx.clone();
                        let jobs = self.discovery.lyrics.clone();
                        self.db
                            .submit(move |l| {
                                if jobs.generation() != generation {
                                    return Ok(());
                                }
                                let result = found.attach_missing(&mut l.db);
                                let _ = tx.send(Reply::attachment(generation, id, result));
                                Ok(())
                            })
                            .inspect_err(|_| {
                                u.set_discovery_status("Library busy. Retry search.".into())
                            })?;
                    }
                    Ok(found) if !found.result().candidates.is_empty() => {
                        let n = found.result().candidates.len();
                        self.pending_matches = Some(found);
                        u.set_match_count(n as i32);
                        u.set_discovery_status(
                            format!(
                                "{n} lyric {} found",
                                if n == 1 { "match" } else { "matches" }
                            )
                            .into(),
                        )
                    }
                    Ok(found) => u.set_discovery_status(found.empty_status().into()),
                    Err(message) => u.set_discovery_status(message.into()),
                }
            }
            Reply::SavedLyrics(id, lyrics) if id == u.get_track().as_str() => {
                self.pending_matches = None;
                u.set_match_count(0);
                u.set_discovery_status(Default::default());
                self.install_lyrics(u, Some(lyrics));
            }
            Reply::Details(generation, id, lyrics, pic)
                if generation == self.details_generation && id == u.get_track().as_str() =>
            {
                if let Some(intro) = &mut self.intro {
                    intro.details_ready = true;
                }
                if lyrics.is_some() {
                    self.pending_matches = None;
                    u.set_match_count(0);
                    u.set_discovery_status(Default::default());
                }
                let same_picture = self
                    .picture
                    .as_ref()
                    .and_then(std::sync::Weak::upgrade)
                    .zip(pic.as_ref())
                    .is_some_and(|(a, b)| Arc::ptr_eq(&a, b));
                if !same_picture {
                    self.picture = pic.as_ref().map(Arc::downgrade);
                    if let Some(p) = pic {
                        u.set_cover_status(Default::default());
                        let [r, g, b] = p.tint;
                        if let Some(layer) = &p.backdrop {
                            u.set_tint(slint::Color::from_rgb_u8(r, g, b));
                            let [r, g, b] = p.accent;
                            u.set_cover_accent(slint::Color::from_rgb_u8(r, g, b));
                            if let Some(field) = &p.stage {
                                u.set_stage(Image::from_rgba8(slint::SharedPixelBuffer::<
                                    slint::Rgba8Pixel,
                                >::clone_from_slice(
                                    field.as_raw(),
                                    field.width(),
                                    field.height(),
                                )));
                            }
                            u.set_backdrop(Image::from_rgba8(slint::SharedPixelBuffer::<
                                slint::Rgba8Pixel,
                            >::clone_from_slice(
                                layer.as_raw(),
                                layer.width(),
                                layer.height(),
                            )));
                        } else {
                            u.set_stage(Image::default());
                            u.set_backdrop(Image::default());
                            u.set_tint(slint::Color::default());
                        }
                        u.set_cover(image(p))
                    } else {
                        u.set_stage(Image::default());
                        u.set_backdrop(Image::default());
                        u.set_cover(Image::default());
                        u.set_tint(slint::Color::default());
                    }
                }
                self.install_lyrics(u, lyrics);
            }
            Reply::Pick(a, id, paths) => {
                u.set_busy(false);
                u.set_message("".into());
                let paths = paths?;
                if !paths.is_empty() {
                    self.dispatch(a, id, Default::default(), paths)?;
                    u.set_busy(true);
                    u.set_message("Working…".into())
                }
            }
            Reply::Done(a, result) => {
                u.set_busy(false);
                if a == "logout" {
                    u.set_signed_in(false)
                }
                let msg = result?;
                if matches!(a.as_str(), "audio" | "folder" | "relink") {
                    self.enrich_metadata(vec![])?;
                }
                if a == "edit" || a == "relink" || a == "import-confirm" {
                    self.pending_matches = None;
                    u.set_match_count(0);
                    self.cover_attempts.borrow_mut().clear();
                    u.set_discovery_status(Default::default());
                    self.details(u, u.get_track().to_string())?;
                }
                if a == "backup" {
                    u.set_message("".into());
                    u.set_field(msg.into());
                    u.set_modal("Import library".into());
                } else {
                    if a == "login" || a == "logout" {
                        u.set_signed_in(a == "login")
                    }
                    if a == "offset" && u.get_modal() == "Track options" {
                        // The committed value is already visible. Keep both buttons in place.
                        u.set_message(Default::default());
                    } else {
                        u.invoke_dismiss();
                        u.set_message(msg.into());
                    }
                }
            }
            _ => {}
        }
        Ok(())
    }
}
