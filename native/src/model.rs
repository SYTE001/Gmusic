use crate::{PlaylistTile, Song};
use gmusic_probe::persistence::models::{PlaylistDto, TrackDto};
use slint::{Model, ModelNotify, ModelTracker};
use std::{
    collections::{BTreeSet, HashMap},
    rc::Rc,
};

pub fn clock(ms: u64) -> String {
    format!("{}:{:02}", ms / 60000, (ms / 1000) % 60)
}
fn played_date(ms: Option<i64>) -> String {
    use windows::{Foundation::DateTime, Globalization::DateTimeFormatting::*};
    thread_local! {
        static FORMAT: Option<DateTimeFormatter> = DateTimeFormatter::CreateDateTimeFormatterDate(
            YearFormat::Full, MonthFormat::Abbreviated, DayFormat::Default, DayOfWeekFormat::None,
        ).ok();
    }
    // WinRT counts 100 ns intervals from 1601; library records use Unix milliseconds.
    let ticks = ms
        .filter(|&ms| ms != 0)
        .and_then(|ms| ms.checked_add(11_644_473_600_000))
        .and_then(|ms| ms.checked_mul(10_000));
    ticks
        .and_then(|ticks| {
            FORMAT.with(|formatter| {
                formatter
                    .as_ref()?
                    .Format(DateTime {
                        UniversalTime: ticks,
                    })
                    .ok()
            })
        })
        .map_or_else(|| "\u{2014}".into(), |date| date.to_string())
}

// V1 uses Intl.Collator with base sensitivity and numeric ordering.
// Compute each key once per sort, without keeping a second copy of the library.
fn text_key(text: &str) -> Vec<u8> {
    use std::ptr::null;
    use windows_sys::Win32::Globalization::{
        LCMAP_SORTKEY, LCMapStringEx, NORM_IGNORECASE, NORM_IGNORENONSPACE, SORT_DIGITSASNUMBERS,
    };
    if text.is_empty() {
        return Vec::new();
    }
    let wide: Vec<_> = text.encode_utf16().collect();
    // SAFETY: wide is live for both calls. With LCMAP_SORTKEY the destination
    // and its capacity are in bytes. Zero capacity queries the required size.
    let map = |dest: &mut [u8]| unsafe {
        LCMapStringEx(
            null(),
            LCMAP_SORTKEY | NORM_IGNORECASE | NORM_IGNORENONSPACE | SORT_DIGITSASNUMBERS,
            wide.as_ptr(),
            wide.len() as i32,
            dest.as_mut_ptr().cast(),
            dest.len() as i32,
            null(),
            null(),
            0,
        )
    };
    let mut key = vec![0; map(&mut []) as usize];
    if key.is_empty() || map(&mut key) == 0 {
        return text.to_lowercase().into_bytes();
    }
    key
}

pub struct Catalog {
    pub history: std::cell::RefCell<HashMap<usize, (Option<i64>, bool)>>,
    pub songs: Vec<TrackDto>,
    pub by_id: HashMap<String, usize>,
    search: Vec<String>,
}
impl Catalog {
    pub fn new(songs: Vec<TrackDto>) -> Self {
        let by_id = songs
            .iter()
            .enumerate()
            .map(|(i, t)| (t.id.clone(), i))
            .collect();
        let search = songs
            .iter()
            .map(|t| format!("{} {} {}", t.title, t.artist, t.album).to_lowercase())
            .collect();
        Self {
            history: Default::default(),
            songs,
            by_id,
            search,
        }
    }
    fn is_broken(&self, i: usize) -> bool {
        let t = &self.songs[i];
        self.history
            .borrow()
            .get(&i)
            .map(|x| x.1)
            .unwrap_or_else(|| {
                t.broken.as_ref().is_some_and(|b| b.is_broken)
                    || matches!(
                        t.availability.as_str(),
                        "broken" | "missing" | "unsupported" | "permission-required"
                    )
            })
    }

    pub fn unavailable_count(&self) -> i32 {
        (0..self.songs.len()).filter(|&i| self.is_broken(i)).count() as i32
    }

    pub fn random_pool(&self) -> Vec<String> {
        let mut ids: Vec<_> = self
            .songs
            .iter()
            .enumerate()
            .filter(|(i, _)| !self.is_broken(*i))
            .map(|(_, t)| t.id.clone())
            .collect();
        if ids.is_empty() {
            ids.extend(self.songs.iter().map(|t| t.id.clone()));
        }
        ids
    }

    pub fn track(&self, id: &str) -> Option<&TrackDto> {
        self.by_id.get(id).map(|&n| &self.songs[n])
    }
    pub fn playlist_tiles(
        self: &Rc<Self>,
        playlists: &[PlaylistDto],
    ) -> (Vec<PlaylistTile>, Rc<Rows>) {
        let mut covers = Vec::new();
        let mut positions = HashMap::new();
        let tiles = playlists
            .iter()
            .map(|p| {
                let cover_index = p
                    .track_ids
                    .first()
                    .filter(|id| self.by_id.contains_key(*id))
                    .map(|id| {
                        *positions.entry(id).or_insert_with(|| {
                            covers.push(id.clone());
                            (covers.len() - 1) as i32
                        })
                    })
                    .unwrap_or(-1);
                PlaylistTile {
                    title: p.name.as_str().into(),
                    count: p.track_ids.len() as i32,
                    cover_index,
                }
            })
            .collect();
        (tiles, self.view("Playlist", "", "", &covers))
    }

    pub fn view(
        self: &Rc<Self>,
        page: &str,
        sort: &str,
        query: &str,
        context: &[String],
    ) -> Rc<Rows> {
        let mut indices = if page == "Playlists" {
            Vec::new()
        } else if matches!(page, "Playlist" | "Queue") {
            context
                .iter()
                .filter_map(|id| self.by_id.get(id).copied())
                .collect::<Vec<_>>()
        } else {
            (0..self.songs.len()).collect()
        };
        let query = query.trim().to_lowercase();
        let history = self.history.borrow();
        let last = |i: usize| {
            history
                .get(&i)
                .map(|v| v.0)
                .unwrap_or(self.songs[i].last_played_at)
        };
        indices.retain(|&i| {
            let t = &self.songs[i];
            (query.is_empty()
                || match page {
                    "Albums" => {
                        group_name(t, page).to_lowercase().contains(&query)
                            || t.artist.to_lowercase().contains(&query)
                    }
                    "Artists" => group_name(t, page).to_lowercase().contains(&query),
                    _ => self.search[i].contains(&query),
                })
                && match page {
                    "Liked Songs" => t.is_liked,
                    "Recent" | "HomeRecent" => last(i).is_some(),
                    "Broken" => self.is_broken(i),
                    _ => true,
                }
        });
        let order = match page {
            "Playlist" | "Queue" => None,
            "Recent" | "HomeRecent" => Some("Recently played"),
            "Home" => Some("Added"),
            _ => Some(sort),
        };
        use std::cmp::Reverse;
        match order {
            None => {}
            Some("Title") => indices.sort_by_cached_key(|&i| text_key(&self.songs[i].title)),
            Some("Artist") => indices.sort_by_cached_key(|&i| {
                let t = &self.songs[i];
                (text_key(group_name(t, "Artists")), text_key(&t.title))
            }),
            Some("Album") => indices.sort_by_cached_key(|&i| {
                let t = &self.songs[i];
                (
                    text_key(group_name(t, "Albums")),
                    t.track_number.unwrap_or(0),
                )
            }),
            Some("Duration") => {
                indices.sort_by_key(|&i| self.songs[i].duration_ms.unwrap_or(i64::MAX))
            }
            Some("Recently played") => indices.sort_by_key(|&i| Reverse(last(i))),
            Some(_) => indices.sort_by_key(|&i| Reverse(self.songs[i].added_at)),
        }
        let mut groups = HashMap::new();
        if matches!(page, "Albums" | "Artists") {
            let mut first = HashMap::new();
            indices.retain(|&i| {
                let track = &self.songs[i];
                let key = (
                    group_name(track, page),
                    if page == "Albums" {
                        track.artist.as_str()
                    } else {
                        ""
                    },
                );
                let representative = *first.entry(key).or_insert(i);
                groups
                    .entry(representative)
                    .or_insert_with(Vec::new)
                    .push(i);
                representative == i
            });
            indices.sort_by_key(|&i| group_name(&self.songs[i], page).to_lowercase());
            if page == "Albums" {
                for members in groups.values_mut() {
                    members.sort_by_key(|&i| self.songs[i].track_number.unwrap_or(i64::MAX));
                }
            }
        }
        if matches!(page, "Home" | "HomeRecent") {
            indices.truncate(8);
        }
        Rc::new(Rows {
            catalog: self.clone(),
            indices,
            groups,
            page: page.into(),
            notify: ModelNotify::default(),
            pictures: Default::default(),
            selected: Default::default(),
        })
    }
}
fn group_name<'a>(t: &'a TrackDto, kind: &str) -> &'a str {
    let s = if kind == "Albums" {
        &t.album
    } else {
        &t.artist
    };
    if !s.trim().is_empty() {
        s
    } else if kind == "Albums" {
        "Unknown album"
    } else {
        "Unknown artist"
    }
}
pub struct Rows {
    catalog: Rc<Catalog>,
    indices: Vec<usize>,
    groups: HashMap<usize, Vec<usize>>,
    pub page: String,
    notify: ModelNotify,
    // A Rows instance has immutable ordering. Keys therefore stay valid
    // until the view changes and keep the playback order of visible rows.
    selected: std::cell::RefCell<BTreeSet<usize>>,
    pictures: std::cell::RefCell<std::collections::VecDeque<(usize, slint::Image)>>,
}
impl Rows {
    pub fn index_of(&self, id: &str) -> Option<usize> {
        let song = self.catalog.by_id.get(id)?;
        self.indices.iter().position(|i| i == song)
    }
    pub fn at(&self, i: usize) -> Option<&TrackDto> {
        self.indices.get(i).map(|&i| &self.catalog.songs[i])
    }
    pub fn collection(&self, index: usize) -> Option<Vec<String>> {
        Some(
            self.groups
                .get(self.indices.get(index)?)?
                .iter()
                .map(|&i| self.catalog.songs[i].id.clone())
                .collect(),
        )
    }
    pub fn ids(&self) -> Vec<String> {
        self.indices
            .iter()
            .map(|&i| self.catalog.songs[i].id.clone())
            .collect()
    }
    pub fn toggle_selected(&self, index: usize) -> Result<usize, String> {
        if self.page != "Songs" || index >= self.indices.len() {
            return Err("Song is no longer available.".into());
        }
        let count = {
            let mut selected = self.selected.borrow_mut();
            if !selected.insert(index) {
                selected.remove(&index);
            }
            selected.len()
        };
        self.notify.row_changed(index);
        Ok(count)
    }

    pub fn selected_ids(&self) -> Vec<String> {
        self.selected
            .borrow()
            .iter()
            .map(|&i| self.catalog.songs[self.indices[i]].id.clone())
            .collect()
    }

    pub fn clear_selection(&self) {
        for i in self.selected.take() {
            self.notify.row_changed(i);
        }
    }

    pub fn has_image(&self, i: usize) -> bool {
        self.pictures.borrow().iter().any(|(row, _)| *row == i)
    }

    pub fn show_image(&self, i: usize, pic: slint::Image) {
        let mut pictures = self.pictures.borrow_mut();
        pictures.retain(|(row, _)| *row != i);
        if pictures.len() >= 80 {
            pictures.pop_front();
        }
        pictures.push_back((i, pic));
        drop(pictures);
        self.notify.row_changed(i)
    }
}
impl Model for Rows {
    type Data = Song;
    fn row_count(&self) -> usize {
        self.indices.len()
    }
    fn model_tracker(&self) -> &dyn ModelTracker {
        &self.notify
    }
    fn row_data(&self, i: usize) -> Option<Song> {
        let t = self.at(i)?;
        let art = self
            .pictures
            .borrow()
            .iter()
            .rev()
            .find(|p| p.0 == i)
            .map(|p| p.1.clone())
            .unwrap_or_default();
        if !self.groups.is_empty() {
            let name = group_name(t, &self.page);
            let members = &self.groups[&self.indices[i]];
            let count = members.len();
            let mut subtitle = format!("{count} song{}", if count == 1 { "" } else { "s" });
            if self.page == "Albums" {
                let total: i64 = members
                    .iter()
                    .filter_map(|&n| self.catalog.songs[n].duration_ms)
                    .sum();
                if total > 0 {
                    subtitle.push_str(&format!(" · {}", clock(total as u64)))
                }
            }
            return Some(Song {
                title: name.into(),
                artist: subtitle.into(),
                album: t.artist.as_str().into(),
                group: true,
                art,
                ..Default::default()
            });
        }
        Some(Song {
            id: t.id.as_str().into(),
            title: t.title.as_str().into(),
            artist: t.artist.as_str().into(),
            album: t.album.as_str().into(),
            liked: t.is_liked,
            selected: self.selected.borrow().contains(&i),
            art,
            group: false,
            played_date: if self.page == "Recent" {
                let history = self.catalog.history.borrow();
                played_date(
                    history
                        .get(&self.indices[i])
                        .map(|entry| entry.0)
                        .unwrap_or(t.last_played_at),
                )
                .into()
            } else {
                Default::default()
            },
            time: t
                .duration_ms
                .map(|x| clock(x.max(0) as u64))
                .unwrap_or_default()
                .into(),
        })
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn random_playback_skips_known_failures_until_every_track_is_unavailable() {
        let catalog = Catalog::new(
            ["missing", "available", "unsupported"]
                .into_iter()
                .map(|state| TrackDto {
                    id: state.into(),
                    availability: state.into(),
                    ..Default::default()
                })
                .collect(),
        );
        assert_eq!(catalog.unavailable_count(), 2);
        assert_eq!(catalog.random_pool(), ["available"]);
        catalog.history.borrow_mut().insert(1, (None, true));
        assert_eq!(catalog.unavailable_count(), 3);
        assert_eq!(
            catalog.random_pool(),
            ["missing", "available", "unsupported"]
        );
        catalog.history.borrow_mut().insert(0, (Some(5), false));
        assert_eq!(catalog.unavailable_count(), 2);
        assert_eq!(catalog.random_pool(), ["missing"]);
    }

    #[test]
    fn playlist_tiles_keep_empty_slots_and_share_first_track_artwork() {
        let catalog = Rc::new(Catalog::new(vec![TrackDto {
            id: "one".into(),
            ..Default::default()
        }]));
        let playlists = [
            vec![],
            vec!["one"],
            vec!["missing", "one"],
            vec!["one", "two"],
        ]
        .into_iter()
        .map(|ids| PlaylistDto {
            track_ids: ids.into_iter().map(String::from).collect(),
            ..Default::default()
        })
        .collect::<Vec<_>>();
        let (tiles, covers) = catalog.playlist_tiles(&playlists);
        assert_eq!(covers.ids(), ["one"]);
        assert_eq!(
            tiles
                .iter()
                .map(|t| (t.count, t.cover_index))
                .collect::<Vec<_>>(),
            [(0, -1), (1, 0), (2, -1), (2, 0)]
        );
    }

    #[test]
    fn recent_rows_use_live_last_played_before_persisted_time() {
        let persisted = 1_700_000_000_000;
        let latest = 1_710_000_000_000;
        let catalog = Rc::new(Catalog::new(vec![TrackDto {
            last_played_at: Some(persisted),
            ..Default::default()
        }]));
        let row_date = || {
            catalog
                .view("Recent", "", "", &[])
                .row_data(0)
                .unwrap()
                .played_date
        };
        let first = row_date();
        catalog
            .history
            .borrow_mut()
            .insert(0, (Some(latest), false));
        assert_ne!(row_date(), first);
        assert_eq!(row_date().as_str(), played_date(Some(latest)));
        assert_eq!(played_date(Some(i64::MAX)), "\u{2014}");
    }

    #[test]
    fn library_text_sort_uses_numeric_labels_and_track_tiebreakers() {
        let catalog = Rc::new(Catalog::new(
            [
                ("Song 10", "Band 2", "Record 2", Some(1)),
                ("song 2", "band 2", "record 2", None),
                ("Song 1", "Band 10", "Record 10", Some(1)),
                ("Song 11", "", "", None),
            ]
            .into_iter()
            .enumerate()
            .map(|(i, (title, artist, album, track_number))| TrackDto {
                id: i.to_string(),
                title: title.into(),
                artist: artist.into(),
                album: album.into(),
                track_number,
                ..Default::default()
            })
            .collect(),
        ));
        let sorted = |key| catalog.view("Songs", key, "", &[]).ids();
        assert_eq!(sorted("Title"), ["2", "1", "0", "3"]);
        assert_eq!(sorted("Artist"), ["1", "0", "2", "3"]);
        assert_eq!(sorted("Album"), ["1", "0", "2", "3"]);
    }

    #[test]
    fn library_sort_matches_duration_and_live_history() {
        let c = Rc::new(Catalog::new(
            [None, Some(30000), Some(60000)]
                .into_iter()
                .enumerate()
                .map(|(i, duration_ms)| TrackDto {
                    id: i.to_string(),
                    duration_ms,
                    added_at: i as i64,
                    ..Default::default()
                })
                .collect(),
        ));
        c.history.borrow_mut().insert(0, (Some(42), true));
        c.history.borrow_mut().insert(2, (Some(41), false));
        assert_eq!(c.view("Songs", "Duration", "", &[]).ids(), ["1", "2", "0"]);
        assert_eq!(
            c.view("Songs", "Recently played", "", &[]).ids(),
            ["0", "2", "1"]
        );
    }

    #[test]
    fn selection_follows_sorted_visible_rows_and_is_local_to_the_view() {
        let catalog = Rc::new(Catalog::new(
            ["song C", "other", "song A", "song B"]
                .into_iter()
                .enumerate()
                .map(|(i, title)| TrackDto {
                    id: i.to_string(),
                    title: title.into(),
                    ..Default::default()
                })
                .collect(),
        ));
        let rows = catalog.view("Songs", "Title", "song", &[]);
        assert_eq!(rows.toggle_selected(2), Ok(1));
        assert_eq!(rows.toggle_selected(0), Ok(2));
        assert!(rows.row_data(0).unwrap().selected);
        assert_eq!(rows.selected_ids(), ["2", "0"]);
        assert_eq!(rows.toggle_selected(2), Ok(1));
        assert!(!rows.row_data(2).unwrap().selected);
        assert!(rows.toggle_selected(3).is_err());
        assert!(catalog.view("Songs", "", "", &[]).selected_ids().is_empty());
        rows.clear_selection();
        assert!(rows.selected_ids().is_empty());
    }
    #[test]
    fn album_identity_includes_artist_and_search_keeps_collections_intact() {
        let c = Rc::new(Catalog::new(
            ["First", "Second", "First"]
                .into_iter()
                .enumerate()
                .map(|(i, artist)| TrackDto {
                    id: i.to_string(),
                    title: format!("Track {i}"),
                    artist: artist.into(),
                    album: "Live".into(),
                    track_number: Some(3 - i as i64),
                    ..Default::default()
                })
                .collect(),
        ));
        assert_eq!(c.view("Albums", "", "", &[]).row_count(), 2);
        assert_eq!(
            c.view("Albums", "", "", &[]).collection(0).unwrap(),
            ["2", "0"]
        );
        assert_eq!(c.view("Albums", "", "Track 1", &[]).row_count(), 0);
        assert_eq!(c.view("Artists", "", "Live", &[]).row_count(), 0);
    }

    #[test]
    fn search_and_group_keep_identity() {
        let c = Rc::new(Catalog::new(
            (0..10000)
                .map(|i| TrackDto {
                    id: i.to_string(),
                    title: format!("Song {i}"),
                    album: format!("Album {}", i % 100),
                    ..Default::default()
                })
                .collect(),
        ));
        assert_eq!(c.view("Albums", "", "", &[]).row_count(), 100);
        assert_eq!(c.view("Songs", "", "SONG 9999", &[]).ids(), ["9999"]);
        assert_eq!(
            c.view("Albums", "", "Album 33", &[])
                .collection(0)
                .unwrap()
                .len(),
            100
        );
        assert_eq!(
            c.view("Queue", "", "", &["21".into(), "21".into()]).ids(),
            ["21", "21"]
        );
    }
}
