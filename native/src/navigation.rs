//! Navigation, scroll restoration and library models.
use super::*;

impl App {
    pub(super) fn navigate(&mut self, u: &Main, page: &str) {
        if page == "Queue" {
            u.set_queue_open(!u.get_queue_open());
            return;
        }
        let in_player = matches!(u.get_page().as_str(), "Lyrics" | "Now Playing");
        if !in_player {
            u.set_return_page(u.get_page());
        }
        u.set_queue_open(false);
        u.set_selecting(false);
        let previous = u.get_page();
        if !in_player && previous != "Playlist" {
            self.library_offsets
                .insert(previous.to_string(), u.get_list_offset());
        }
        if previous == "Songs" {
            self.songs_query = u.get_query();
        }
        let page = if page == "Library" {
            self.library_tab.clone()
        } else {
            page.to_owned()
        };
        // Broken has its own sidebar destination and no library tabs.
        if matches!(page.as_str(), "Songs" | "Albums" | "Artists") {
            self.library_tab.clone_from(&page);
        }
        u.set_query(if page == "Songs" {
            self.songs_query.clone()
        } else {
            Default::default()
        });
        if page == "Settings" {
            u.set_storage("Reading library…".into());
            if let Err(e) = self.statistics() {
                u.set_storage(e.into());
            }
        }
        // Neither player stage owns the underlying page's scroll offset.
        let offset = if matches!(page.as_str(), "Lyrics" | "Now Playing")
            || (in_player && page == u.get_return_page().as_str())
        {
            u.get_list_offset()
        } else {
            self.library_offsets.get(&page).copied().unwrap_or_default()
        };
        let player = matches!(page.as_str(), "Lyrics" | "Now Playing");
        u.set_page(page.into());
        if !player {
            if in_player {
                self.sync(u);
            }
            self.view(u);
        } else {
            // The player only reads transport/track details, never the catalog view.
            self.sync(u);
        }
        u.set_list_offset(offset);
    }
    pub(super) fn statistics(&self) -> Result<(), String> {
        let tx = self.tx.clone();
        self.db.submit(move |l| {
            let text = operations::statistics(l)
                .unwrap_or_else(|e| format!("Cannot read library statistics: {e}"));
            tx.send(Reply::Statistics(text)).map_err(|e| e.to_string())
        })
    }
    pub(super) fn view(&mut self, u: &Main) {
        u.set_selection_count(0);
        u.set_playlist_drag(-1);
        u.set_playlist_drop(-1);
        self.epoch
            .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let mut page = u.get_page();
        let mut ids = &self.queue;
        let mut name = page.clone();
        if page == "Playlist" {
            if let Some(p) = self.playlists.get(u.get_playlist() as usize) {
                ids = &p.track_ids;
                name = p.name.as_str().into()
            } else {
                page = "Songs".into();
                u.set_page(page.clone());
                name = page.clone()
            }
        }
        if matches!(page.as_str(), "Songs" | "Artists" | "Albums") {
            name = "Library".into();
        } else if page == "Broken" {
            name = "Broken Tracks".into();
        } else if page == "Recent" {
            name = "Recently Played".into();
        }
        u.set_heading(name);
        self.rows = self.catalog.view(&page, &u.get_sort(), &u.get_query(), ids);
        if page == "Home" {
            self.recent = self.catalog.view("HomeRecent", "", "", &[]);
            u.set_recent(self.recent.clone().into());
            u.set_greeting(visual::greeting().into());
        }
        u.set_rows(self.rows.clone().into())
    }
}
