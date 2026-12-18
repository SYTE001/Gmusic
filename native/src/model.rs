use crate::Song;
use gmusic_probe::persistence::models::TrackDto;
use slint::{Model, ModelNotify, ModelTracker};
use std::{
    collections::{BTreeSet, HashMap},
    rc::Rc,
};

pub fn clock(ms: u64) -> String {
    format!("{}:{:02}", ms / 60000, (ms / 1000) % 60)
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
    pub fn track(&self, id: &str) -> Option<&TrackDto> {
        self.by_id.get(id).map(|&n| &self.songs[n])
    }
    pub fn view(
        self: &Rc<Self>,
        page: &str,
        sort: &str,
        query: &str,
        context: &[String],
        group: Option<(&str, &str)>,
    ) -> Rc<Rows> {
        let mut indices = if matches!(page, "Playlist" | "Queue") {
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
            (query.is_empty() || self.search[i].contains(&query))
                && match page {
                    "Liked Songs" => t.is_liked,
                    "Recent" => last(i).is_some(),
                    "Broken" => history.get(&i).map(|x| x.1).unwrap_or(
                        t.broken.is_some()
                            || matches!(
                                t.availability.as_str(),
                                "broken" | "missing" | "unsupported" | "permission-required"
                            ),
                    ),
                    _ => group.is_none_or(|(kind, name)| group_name(t, kind) == name),
                }
        });
        if !matches!(page, "Playlist" | "Queue") {
            indices.sort_by(|&a, &b| {
                let (x, y) = (&self.songs[a], &self.songs[b]);
                if page == "Recent" {
                    last(b).cmp(&last(a))
                } else if page == "Home" {
                    y.added_at.cmp(&x.added_at)
                } else {
                    match sort {
                        "Title" => x.title.cmp(&y.title),
                        "Artist" => x.artist.cmp(&y.artist),
                        "Album" => x
                            .album
                            .cmp(&y.album)
                            .then(x.track_number.cmp(&y.track_number)),
                        _ => y.added_at.cmp(&x.added_at),
                    }
                }
            });
        }
        let mut groups = HashMap::new();
        if matches!(page, "Albums" | "Artists") {
            indices.retain(|&i| {
                let name = group_name(&self.songs[i], page);
                let count = groups.entry(name.to_string()).or_insert(0usize);
                *count += 1;
                *count == 1
            });
            indices.sort_by_key(|&i| group_name(&self.songs[i], page));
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
    if s.trim().is_empty() { "Unknown" } else { s }
}
pub struct Rows {
    catalog: Rc<Catalog>,
    indices: Vec<usize>,
    groups: HashMap<String, usize>,
    page: String,
    notify: ModelNotify,
    // A Rows instance has immutable ordering. Keys therefore stay valid
    // until the view changes and keep the playback order of visible rows.
    selected: std::cell::RefCell<BTreeSet<usize>>,
    pictures: std::cell::RefCell<std::collections::VecDeque<(usize, slint::Image)>>,
}
impl Rows {
    pub fn at(&self, i: usize) -> Option<&TrackDto> {
        self.indices.get(i).map(|&i| &self.catalog.songs[i])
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

    pub fn show_image(&self, i: usize, pic: slint::Image) {
        let mut pictures = self.pictures.borrow_mut();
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
            return Some(Song {
                title: name.into(),
                artist: format!("{} songs", self.groups[name]).into(),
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
        let rows = catalog.view("Songs", "Title", "song", &[], None);
        assert_eq!(rows.toggle_selected(2), Ok(1));
        assert_eq!(rows.toggle_selected(0), Ok(2));
        assert!(rows.row_data(0).unwrap().selected);
        assert_eq!(rows.selected_ids(), ["2", "0"]);
        assert_eq!(rows.toggle_selected(2), Ok(1));
        assert!(!rows.row_data(2).unwrap().selected);
        assert!(rows.toggle_selected(3).is_err());
        assert!(
            catalog
                .view("Songs", "", "", &[], None)
                .selected_ids()
                .is_empty()
        );
        rows.clear_selection();
        assert!(rows.selected_ids().is_empty());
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
        assert_eq!(c.view("Albums", "", "", &[], None).row_count(), 100);
        assert_eq!(c.view("Songs", "", "SONG 9999", &[], None).ids(), ["9999"]);
        assert_eq!(
            c.view("Songs", "", "", &[], Some(("Albums", "Album 33")))
                .row_count(),
            100
        );
        assert_eq!(
            c.view("Queue", "", "", &["21".into(), "21".into()], None)
                .ids(),
            ["21", "21"]
        );
    }
}
