use crate::Main;
use gmusic_probe::persistence::models::{PlaylistDto, TrackDto};
use unicode_normalization::{UnicodeNormalization, char::is_combining_mark};

#[derive(Clone)]
pub enum Target {
    Track(String),
    Playlist(String),
}
pub struct Entry {
    pub label: String,
    pub target: Target,
}

fn normalized(s: &str) -> String {
    s.nfd()
        .filter(|&c| !is_combining_mark(c))
        .collect::<String>()
        .to_lowercase()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}
fn rank(query: &str, primary: &str, fields: &[&str]) -> Option<u8> {
    if query.is_empty() {
        return Some(4);
    }
    let primary = normalized(primary);
    if primary == query {
        return Some(0);
    }
    if primary.starts_with(query) {
        return Some(1);
    }
    let secondary: Vec<_> = fields.iter().map(|s| normalized(s)).collect();
    if secondary.iter().any(|s| s == query) {
        return Some(1);
    }
    let text = std::iter::once(primary.as_str())
        .chain(secondary.iter().map(String::as_str))
        .collect::<Vec<_>>()
        .join(" ");
    if query.split_whitespace().all(|q| {
        text.split(|c: char| !c.is_alphanumeric())
            .any(|t| t.starts_with(q))
    }) {
        return Some(2);
    }
    query
        .split_whitespace()
        .all(|q| text.contains(q))
        .then_some(3)
}

pub fn search(u: &Main, tracks: &[TrackDto], playlists: &[PlaylistDto]) -> Vec<Entry> {
    use Target::*;
    let q = normalized(u.get_field().as_str());
    if q.is_empty() {
        return vec![];
    }
    let mut results = vec![];
    let mut group = |mut entries: Vec<(u8, Entry)>, limit: usize| {
        entries.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.label.cmp(&b.1.label)));
        results.extend(entries.into_iter().take(limit).map(|e| e.1));
    };
    group(
        tracks
            .iter()
            .filter_map(|t| {
                Some((
                    rank(&q, &t.title, &[&t.artist, &t.album])?,
                    Entry {
                        label: format!("{} - {}", t.title, t.artist),
                        target: Track(t.id.clone()),
                    },
                ))
            })
            .collect(),
        8,
    );
    group(
        playlists
            .iter()
            .filter_map(|p| {
                Some((
                    rank(&q, &p.name, &[])?,
                    Entry {
                        label: p.name.clone(),
                        target: Playlist(p.id.clone()),
                    },
                ))
            })
            .collect(),
        5,
    );
    results
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn matching_orders_exact_prefix_token_and_substring() {
        assert_eq!(rank("adela", "AD\u{c9}LA", &[]), Some(0));
        assert_eq!(rank("adela", "AD\u{c9}LA Live", &[]), Some(1));
        assert_eq!(
            rank("rain pac", "After Rain", &["Pacific Ensemble"]),
            Some(2)
        );
        assert_eq!(rank("ter", "After Rain", &[]), Some(3));
        assert_eq!(rank("rain storm", "After Rain", &[]), None);
    }
}
