//! Translate Slint callbacks into transport commands and DB jobs. Keep the
//! dialog target independent of the playing track and the visible row order.
use crate::{App, Main, transport::Cmd, visual};
use slint::{Model, ModelRc, SharedString};

const SLEEP: &[(&str, i32)] = &[
    ("End of this song", -1),
    ("15 minutes", 15),
    ("30 minutes", 30),
    ("45 minutes", 45),
    ("1 hour", 60),
    ("90 minutes", 90),
    ("Cancel sleep timer", 0),
];

fn menu(u: &Main, title: &str, items: impl IntoIterator<Item = impl Into<SharedString>>) {
    u.set_choices(ModelRc::from(
        items
            .into_iter()
            .map(Into::into)
            .collect::<Vec<SharedString>>()
            .as_slice(),
    ));
    u.set_modal(title.into());
}

fn one(value: impl Into<String>) -> [String; 3] {
    [value.into(), String::new(), String::new()]
}

// Move between visible slots while preserving hidden members at their original positions.
fn reordered(all: &[String], visible: &[String], from: usize, to: usize) -> Result<String, String> {
    if from >= visible.len() || to >= visible.len() {
        return Err("Playlist changed. Reopen it.".into());
    }
    let mut reordered = visible.to_vec();
    let moved = reordered.remove(from);
    reordered.insert(to, moved);
    let mut visible_slots = visible.iter().zip(&reordered).peekable();
    let ordered: Vec<_> = all
        .iter()
        .map(|id| {
            if visible_slots
                .peek()
                .is_some_and(|(original, _)| *original == id)
            {
                visible_slots.next().unwrap().1
            } else {
                id
            }
        })
        .collect();
    if visible_slots.next().is_some() {
        return Err("Playlist changed. Reopen it.".into());
    }
    serde_json::to_string(&ordered).map_err(|e| e.to_string())
}

impl App {
    fn move_playlist_item(
        &self,
        u: &Main,
        playlist_id: &str,
        from: usize,
        to: usize,
    ) -> Result<(), String> {
        let playlist = self
            .playlists
            .get(u.get_playlist() as usize)
            .filter(|p| p.id == playlist_id && u.get_page() == "Playlist")
            .ok_or("Playlist no longer available.")?;
        if from == to {
            return Ok(());
        }
        let order = reordered(&playlist.track_ids, &self.rows.ids(), from, to)?;
        let expected = serde_json::to_string(&playlist.track_ids).map_err(|e| e.to_string())?;
        self.job(
            u,
            "order",
            playlist.id.clone(),
            [order, expected, String::new()],
        )
    }
    fn selected_batch(&self, u: &Main) -> Result<Vec<String>, String> {
        let selected = self.rows.selected_ids();
        if selected.is_empty()
            || serde_json::to_string(&selected).map_err(|e| e.to_string())?
                != u.get_field().as_str()
        {
            return Err("Selection changed. Select the songs again.".into());
        }
        Ok(selected)
    }

    pub fn action(&mut self, u: &Main, a: &str, i: i32) -> Result<(), String> {
        let index = i as usize;
        let page = u.get_page();
        if page.as_str() == "Queue"
            && matches!(a, "up" | "down" | "dequeue" | "play")
            && self.rows.row_count() != self.queue.len()
        {
            return Err("The queue is changing. Try again.".into());
        }
        let current = u.get_track().to_string();
        let send = |cmd| self.transport.send(cmd);
        match a {
            "play" | "toggle" | "next" | "previous" if u.get_intro_visible() => return Ok(()),
            "palette-search" => {
                self.palette = crate::palette::search(u, &self.catalog.songs, &self.playlists);
                u.set_choices(crate::list(
                    self.palette
                        .iter()
                        .map(|entry| entry.label.as_str().into())
                        .collect(),
                ));
                u.set_palette_track_count(
                    self.palette
                        .iter()
                        .filter(|e| matches!(e.target, crate::palette::Target::Track(_)))
                        .count() as i32,
                );
                u.set_palette_index(0);
            }
            "palette-pick" if u.get_modal() == "Search" && !u.get_busy() => {
                use crate::palette::Target;
                let Some(item) = self.palette.get(index).map(|v| v.target.clone()) else {
                    return Ok(());
                };
                let filtered = !u.get_field().trim().is_empty();
                u.invoke_dismiss();
                match item {
                    Target::Track(id) => {
                        let ids: Vec<_> = if filtered {
                            self.palette
                                .iter()
                                .filter_map(|entry| match &entry.target {
                                    Target::Track(id) if self.catalog.track(id).is_some() => {
                                        Some(id.clone())
                                    }
                                    _ => None,
                                })
                                .collect()
                        } else {
                            self.catalog.songs.iter().map(|t| t.id.clone()).collect()
                        };
                        let index = ids
                            .iter()
                            .position(|s| s == &id)
                            .ok_or("Song no longer available.")?;
                        return self.transport.send(Cmd::Start(ids, index));
                    }
                    Target::Playlist(id) => {
                        let index = self
                            .playlists
                            .iter()
                            .position(|p| p.id == id)
                            .ok_or("Playlist no longer available.")?;
                        return self.action(u, "playlist", index as i32);
                    }
                }
            }
            "select" => u.set_selection_count(self.rows.toggle_selected(index)? as i32),
            "batch" => {
                let ids = self.rows.selected_ids();
                if ids.is_empty() {
                    return Err("Select songs first.".into());
                }
                u.invoke_dismiss();
                // An empty target distinguishes a batch from any valid track.
                u.set_target(Default::default());
                u.set_field(
                    serde_json::to_string(&ids)
                        .map_err(|e| e.to_string())?
                        .into(),
                );
                menu(
                    u,
                    "Track options",
                    [
                        "Play selection",
                        "Add to playlist",
                        "Clear selection",
                        "Remove selected songs",
                    ],
                );
            }
            "random" => {
                let songs = self.catalog.random_pool();
                if songs.is_empty() {
                    return Err("Add music to your library first.".into());
                }
                let start = (uuid::Uuid::new_v4().as_u128() % songs.len() as u128) as usize;
                return send(Cmd::Start(songs, start));
            }
            "toggle" => return send(Cmd::Toggle),
            "next" => return send(Cmd::Next),
            "previous" => return send(Cmd::Previous),
            "mute" => return send(Cmd::Mute),
            "shuffle" => return send(Cmd::Shuffle),
            "repeat" => return send(Cmd::Repeat),
            "clear" => return send(Cmd::ClearUpcoming),
            "up" | "down" | "dequeue" => {
                if page.as_str() != "Queue"
                    || !u.get_query().is_empty()
                    || self.rows.at(index).is_none()
                {
                    return Err("Reopen the queue to change its order.".into());
                }
                match a {
                    "up" if index > 0 => return send(Cmd::Move(index, index - 1)),
                    "down" if index + 1 < self.rows.row_count() => {
                        return send(Cmd::Move(index, index + 1));
                    }
                    "dequeue" => return send(Cmd::Remove(index)),
                    _ => {}
                }
            }
            "enqueue-album" if page == "Albums" => {
                let ids = self.rows.collection(index).ok_or("Album changed.")?;
                return send(Cmd::AppendAll(ids));
            }
            "play" => {
                let row = self
                    .rows
                    .row_data(index)
                    .ok_or("Song is no longer available.")?;
                if row.group {
                    let ids = self.rows.collection(index).ok_or("Collection changed.")?;
                    return send(Cmd::Start(ids, 0));
                } else if page.as_str() == "Queue" {
                    return send(Cmd::Jump(index));
                } else {
                    return send(Cmd::Start(self.rows.ids(), index));
                }
            }
            "artwork-matches" => {
                let found = self
                    .artwork_matches
                    .get(&current)
                    .ok_or("Artwork matches expired.")?;
                u.set_target(current.into());
                menu(u, "Artwork matches", found.labels());
            }
            "statistics" => return self.statistics(),
            "recover-covers" if self.auto_art => {
                if self.recovering {
                    return Err("Artwork search already in progress.".into());
                }
                self.recovering = true;
                u.set_message("Checking missing artwork…".into());
                self.recover_next(
                    u,
                    Box::new(crate::operations::Recovery::new(&self.catalog.songs)),
                )?;
            }
            "sort" => {
                self.view(u);
                u.set_list_offset(0.0);
                return self.prefs(u);
            }
            "search" => {
                let filter_changed = page == "Songs" && self.songs_query != u.get_query();
                if filter_changed {
                    self.songs_query = u.get_query();
                }
                if matches!(
                    page.as_str(),
                    "Settings" | "Queue" | "Lyrics" | "Now Playing" | "Home"
                ) {
                    u.set_page("Songs".into());
                }
                self.view(u);
                if filter_changed {
                    u.set_list_offset(0.0);
                }
            }
            "playlist-drop" => {
                let playlist = self
                    .playlists
                    .get(u.get_playlist() as usize)
                    .ok_or("Playlist missing.")?;
                return self.move_playlist_item(
                    u,
                    &playlist.id,
                    u.get_playlist_drag() as usize,
                    index,
                );
            }
            "all-songs" => {
                let ids = self.catalog.songs.iter().map(|t| t.id.clone()).collect();
                return send(Cmd::Start(ids, 0));
            }
            "playlist" => {
                self.playlists
                    .get(index)
                    .ok_or("Playlist no longer available.")?;
                u.set_playlist(i);
                self.navigate(u, "Playlist");
            }
            "rename-playlist" | "delete-playlist" => {
                let p = self
                    .playlists
                    .get(u.get_playlist() as usize)
                    .ok_or("Playlist no longer available.")?;
                u.invoke_dismiss();
                u.set_target(p.id.as_str().into());
                u.set_field(p.name.as_str().into());
                u.set_modal(
                    if a == "rename-playlist" {
                        "Rename playlist"
                    } else {
                        "Delete playlist"
                    }
                    .into(),
                );
            }
            "prefs" | "discovery-prefs" => {
                if !u.get_auto_lyrics() && self.manual_search.is_none() {
                    self.pending_matches = None;
                    u.set_match_count(0);
                    self.discovery.lyrics.reset();
                    u.set_discovery_status(Default::default());
                }
                if self.auto_art != u.get_auto_art() {
                    self.auto_art = u.get_auto_art();
                    self.discovery.art_enabled.send_replace(self.auto_art);
                    if self.auto_art {
                        self.enrich_metadata(vec![])?;
                    }
                    self.cover_attempts.borrow_mut().clear();
                }
                self.prefs(u)?;
                if a == "discovery-prefs" && !current.is_empty() {
                    self.details(u, current)?;
                }
            }
            "recent" if index < self.recent.row_count() => {
                return send(Cmd::Start(self.recent.ids(), index));
            }
            "queue-drop" => {
                let from = u.get_queue_drag();
                if self.queue.len() == self.upcoming.row_count()
                    && from > u.get_queue_index()
                    && i > u.get_queue_index()
                    && from != i
                    && index < self.queue.len()
                    && (from as usize) < self.queue.len()
                {
                    return send(Cmd::Move(from as usize, index));
                }
            }
            "queue-play" | "queue-up" | "queue-down" | "queue-remove" => {
                if self.queue.len() != self.upcoming.row_count() || index >= self.queue.len() {
                    return Err("Queue changed.".into());
                }
                return match a {
                    "queue-play" => send(Cmd::Jump(index)),
                    "queue-up" if index > 0 => send(Cmd::Move(index, index - 1)),
                    "queue-down" if index + 1 < self.queue.len() => {
                        send(Cmd::Move(index, index + 1))
                    }
                    "queue-remove" => send(Cmd::Remove(index)),
                    _ => Ok(()),
                };
            }
            "backup" | "export" | "audio" | "folder" | "sync" | "logout" => {
                return self.job(u, a, String::new(), Default::default());
            }
            "sleep-menu" => menu(u, "Sleep timer", SLEEP.iter().map(|s| s.0)),
            "like" | "options" | "current-like" | "current-options" => {
                let track = if a.starts_with("current-") {
                    self.catalog.track(&current)
                } else {
                    self.rows.at(index)
                }
                .ok_or("Select a song first.")?;
                if a.ends_with("like") {
                    return self.job(u, "like", track.id.clone(), Default::default());
                }
                let mut items = vec!["Play next", "Add to queue", "Add to playlist"];
                if a == "current-options" {
                    items.extend(["Open queue", "Open floating player", "Sleep timer"]);
                }
                if page.as_str() == "Playlist" {
                    if index > 0 {
                        items.push("Move up");
                    }
                    if index + 1 < self.rows.row_count() {
                        items.push("Move down");
                    }
                    items.push("Remove from playlist");
                }
                items.extend(["Edit track", "Choose cover"]);
                if track.custom_artwork != Some(true) {
                    if self.artwork_matches.contains_key(&track.id) {
                        items.push("View artwork matches")
                    }
                    items.push("Refresh cover online");
                }
                if track.desktop_path.is_some() {
                    items.push("Show in Explorer");
                }
                items.push("Relink audio");
                if u.get_signed_in() {
                    items.push("Upload audio");
                }
                items.push("Remove song");
                u.invoke_dismiss();
                u.set_target(track.id.as_str().into());
                if page.as_str() == "Playlist" {
                    let p = self
                        .playlists
                        .get(u.get_playlist() as usize)
                        .ok_or("Playlist no longer available.")?;
                    u.set_third(p.id.as_str().into());
                }
                menu(u, "Track options", items);
            }
            "swap-lyrics-query" if u.get_modal() == "Search lyrics" && !u.get_busy() => {
                let title = u.get_field();
                u.set_field(u.get_second());
                u.set_second(title);
            }
            "line" | "offset" | "edit-lyrics" | "lookup" | "lyrics" => {
                self.catalog.track(&current).ok_or("Select a song first.")?;
                let lyrics = self.lyrics.as_ref().filter(|l| l.track_id == current);
                match a {
                    "line" => {
                        let ms = lyrics
                            .and_then(|l| visual::seek_line(l, index))
                            .ok_or("Line has no timing.")?;
                        return send(Cmd::Seek(ms));
                    }
                    "offset" => {
                        let l = lyrics.ok_or("Attach lyrics first.")?;
                        let ms = l.offset_ms.saturating_add(i.into()).clamp(-10000, 10000);
                        return self.job(u, a, current, one(ms.to_string()));
                    }
                    "lookup" if self.pending_matches.is_some() && !u.get_busy() => {
                        // Keep a single result set until selection, edit or track change.
                        // select() verifies both the track and the previous lyric document.
                        let mut ops = self
                            .ops
                            .try_lock()
                            .map_err(|_| "Library busy. Retry search.")?;
                        let found = self.pending_matches.take().unwrap();
                        u.set_previews(crate::list(
                            found
                                .previews()
                                .into_iter()
                                .map(SharedString::from)
                                .collect(),
                        ));
                        u.set_match_count(0);
                        let labels = ops.offer_matches(&current, *found)?;
                        let track = self.catalog.track(&current).ok_or("Select a song first.")?;
                        let (title, artist) = gmusic_probe::media::discovery_identity(track)
                            .unwrap_or_else(|| (track.title.clone(), String::new()));
                        u.set_field(title.into());
                        u.set_second(artist.into());
                        u.set_target(current.into());
                        u.set_discovery_status(Default::default());
                        u.set_choices(crate::list(
                            labels.into_iter().map(SharedString::from).collect(),
                        ));
                        u.set_modal("Lyrics matches".into());
                    }
                    "lookup" => {
                        let t = self.catalog.track(&current).ok_or("Select a song first.")?;
                        let (title, artist) = gmusic_probe::media::discovery_identity(t)
                            .unwrap_or_else(|| (t.title.clone(), String::new()));
                        u.invoke_dismiss();
                        u.set_target(current.into());
                        u.set_field(title.into());
                        u.set_second(artist.into());
                        u.set_modal("Search lyrics".into());
                    }
                    "edit-lyrics" => {
                        if lyrics.is_some_and(|l| {
                            l.lines.iter().any(|line| line.time_ms.is_none())
                                && l.lines.iter().any(|line| line.time_ms.is_some())
                        }) {
                            return Err("This song mixes timed and plain lines. Import a complete replacement to avoid losing plain lines.".into());
                        }
                        let contents = lyrics.map(visual::lyrics_text).unwrap_or_default();
                        u.invoke_dismiss();
                        u.set_target(current.into());
                        u.set_field(contents.into());
                        u.set_modal("Edit lyrics".into());
                    }
                    _ => {
                        u.set_target(current.as_str().into());
                        return self.job(u, a, current, Default::default());
                    }
                }
            }
            "choose" if !u.get_busy() => return self.choose_option(u, index),
            "confirm" if !u.get_busy() => return self.confirm_dialog(u),
            "choose" | "confirm" => {}
            _ => return Err(format!("Unknown action: {a}")),
        }
        Ok(())
    }

    fn choose_option(&mut self, u: &Main, index: usize) -> Result<(), String> {
        let choice = u
            .get_choices()
            .row_data(index)
            .ok_or("Selection no longer available.")?;
        let id = u.get_target().to_string();
        match u.get_modal().as_str() {
            "Sleep timer" => {
                let &(_, minutes) = SLEEP.get(index).ok_or("Invalid sleep timer.")?;
                self.transport.send(Cmd::Sleep(minutes))?;
                u.invoke_dismiss();
                return Ok(());
            }
            "Artwork matches" => {
                let found = self
                    .artwork_matches
                    .remove(&id)
                    .ok_or("Artwork matches expired.")?;
                if id == u.get_track().as_str() {
                    u.set_artwork_pending(false)
                }
                let (query, candidate) = found.select(index)?;
                self.discovery
                    .covers
                    .try_send((
                        id,
                        query,
                        crate::discovery::CoverKind::Selected,
                        Some(candidate),
                    ))
                    .map_err(|_| "Artwork queue busy.")?;
                u.invoke_dismiss();
                u.set_message("Saving artwork…".into());
                return Ok(());
            }
            "Lyrics matches" => return self.job(u, "select", id, one(index.to_string())),
            "Add to playlist" => {
                // IDs were captured when this list opened, before any reload.
                let ids: Vec<String> = serde_json::from_str(u.get_third().as_str())
                    .map_err(|_| "Reopen the playlist picker.")?;
                let playlist = ids.get(index).ok_or("Playlist no longer available.")?;
                if id.is_empty() {
                    self.selected_batch(u)?;
                    return self.job(
                        u,
                        "add-batch",
                        playlist.clone(),
                        one(u.get_field().to_string()),
                    );
                }
                return self.job(u, "add-member", id, one(playlist.clone()));
            }
            "Track options" => {}
            _ => return Err("Reopen the menu.".into()),
        }
        if id.is_empty() {
            let selected = self.selected_batch(u)?;
            match choice.as_str() {
                "Play selection" => {
                    self.transport.send(Cmd::Start(selected, 0))?;
                    u.invoke_dismiss();
                    return Ok(());
                }
                "Clear selection" => {
                    self.rows.clear_selection();
                    u.set_selection_count(0);
                    u.invoke_dismiss();
                    return Ok(());
                }
                "Remove selected songs" => {
                    u.set_modal(choice);
                    return Ok(());
                }
                "Add to playlist" => {}
                _ => return Err("Reopen the selection menu.".into()),
            }
        }
        let track = self.catalog.track(&id);
        if !id.is_empty() && track.is_none() {
            return Err("Song no longer available.".into());
        }
        match choice.as_str() {
            "Open queue" => {
                u.invoke_dismiss();
                u.set_queue_open(true);
            }
            "Open floating player" => {
                u.invoke_dismiss();
                u.set_island_open(true);
            }
            "Sleep timer" => {
                u.invoke_dismiss();
                return self.action(u, "sleep-menu", 0);
            }
            "Play next" | "Add to queue" => {
                self.transport.send(if choice.as_str() == "Play next" {
                    Cmd::PlayNext(id)
                } else {
                    Cmd::Append(id)
                })?;
                u.invoke_dismiss();
            }
            "Edit track" => {
                let track = track.ok_or("Song no longer available.")?;
                u.set_field(track.title.as_str().into());
                u.set_second(track.artist.as_str().into());
                u.set_third(track.album.as_str().into());
                let tx = self.tx.clone();
                self.db.submit(move |l| {
                    let suggestions =
                        gmusic_probe::artwork::recording::metadata::review(&l.db, &id)?;
                    tx.send(crate::Reply::MetadataReview(id, suggestions))
                        .map_err(|e| e.to_string())
                })?;
                u.set_modal(choice);
            }
            "Add to playlist" => {
                if self.playlists.is_empty() {
                    return Err("Create a playlist first.".into());
                }
                let ids = self.playlists.iter().map(|p| &p.id).collect::<Vec<_>>();
                u.set_third(
                    serde_json::to_string(&ids)
                        .map_err(|e| e.to_string())?
                        .into(),
                );
                menu(
                    u,
                    "Add to playlist",
                    self.playlists.iter().map(|p| p.name.as_str()),
                );
            }
            "Move up" | "Move down" => {
                let playlist = self
                    .playlists
                    .iter()
                    .find(|p| p.id == u.get_third().as_str())
                    .ok_or("Playlist no longer available.")?;
                let index = (0..self.rows.row_count())
                    .find(|&n| self.rows.at(n).is_some_and(|item| item.id == id))
                    .ok_or("Song no longer in this playlist.")?;
                let next = if choice.as_str() == "Move up" {
                    index.checked_sub(1)
                } else {
                    Some(index + 1)
                };
                let to = next.ok_or("Song is already at the edge of the playlist.")?;
                return self.move_playlist_item(u, &playlist.id, index, to);
            }
            "Remove from playlist" => {
                return self.job(u, "remove-member", id, one(u.get_third().to_string()));
            }
            "View artwork matches" => {
                let found = self
                    .artwork_matches
                    .get(&id)
                    .ok_or("Artwork matches expired.")?;
                menu(u, "Artwork matches", found.labels());
            }
            "Refresh cover online" => {
                let sender = self.discovery.covers.clone();
                self.db.submit(move |l| {
                    let q = gmusic_probe::media::prepare_cover(&l.db, &l.art, &id)?;
                    sender
                        .try_send((id, q, crate::discovery::CoverKind::Refresh, None))
                        .map_err(|_| "Artwork queue busy.".into())
                })?;
                u.invoke_dismiss();
                u.set_message("Finding artwork…".into());
            }
            "Upload audio" | "Remove song" => u.set_modal(choice),
            other => {
                let job = match other {
                    "Choose cover" => "cover",

                    "Relink audio" => "relink",
                    "Show in Explorer" => "reveal",
                    _ => return Err("Reopen track options.".into()),
                };
                return self.job(u, job, id, Default::default());
            }
        }
        Ok(())
    }

    fn confirm_dialog(&mut self, u: &Main) -> Result<(), String> {
        let target = u.get_target().to_string();
        let field = u.get_field().to_string();
        let (job, id, fields) = match u.get_modal().as_str() {
            "Import library" => ("import-confirm", String::new(), Default::default()),
            "Search lyrics" => {
                if field.trim().is_empty() {
                    return Err("Enter a song title.".into());
                }
                if target != u.get_track().as_str() {
                    return Err("Track changed. Reopen search.".into());
                }
                return self.search_lyrics(
                    u,
                    target,
                    field.trim().into(),
                    u.get_second().trim().into(),
                );
            }
            "Edit lyrics" => ("edit-lyrics", target, one(field)),
            "Edit track" => (
                "edit",
                target,
                [field, u.get_second().to_string(), u.get_third().to_string()],
            ),
            "Remove selected songs" => {
                self.selected_batch(u)?;
                ("remove-batch", String::new(), one(field))
            }
            "Remove song" => ("remove", target, Default::default()),
            "Upload audio" => ("upload", target, Default::default()),
            "New playlist" => ("create", String::new(), one(field)),
            "Rename playlist" | "Delete playlist" => {
                let p = self
                    .playlists
                    .get(u.get_playlist() as usize)
                    .ok_or("Playlist no longer available.")?;
                if target != p.id {
                    return Err("Playlist changed. Reopen this dialog.".into());
                }
                if u.get_modal().as_str() == "Rename playlist" {
                    ("rename", p.id.clone(), one(field))
                } else {
                    ("delete", p.id.clone(), Default::default())
                }
            }
            "Sign in" | "Create account" => {
                let job = if u.get_modal().as_str() == "Sign in" {
                    "login"
                } else {
                    "signup"
                };
                (
                    job,
                    String::new(),
                    [
                        field.trim().into(),
                        u.get_second().to_string(),
                        String::new(),
                    ],
                )
            }
            _ => return Err("Reopen the dialog.".into()),
        };
        self.job(u, job, id, fields)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn move_in_filtered_playlist_preserves_hidden_members() {
        let all = ["a", "hidden", "b", "c"].map(String::from);
        let visible = ["a", "b", "c"].map(String::from);
        assert_eq!(
            reordered(&all, &visible, 1, 0).unwrap(),
            r#"["b","hidden","a","c"]"#
        );
        assert_eq!(
            reordered(&all, &visible, 0, 2).unwrap(),
            r#"["b","hidden","c","a"]"#
        );
        assert_eq!(
            reordered(&all, &visible, 2, 0).unwrap(),
            r#"["c","hidden","a","b"]"#
        );
        assert!(reordered(&all, &visible, 3, 0).is_err());
        assert!(reordered(&all, &["missing".into(), "a".into()], 0, 1).is_err());
    }
}
