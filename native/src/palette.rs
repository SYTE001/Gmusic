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
    let primary = normalized(primary);
    if primary == query {
        return Some(100);
    }
    if primary.starts_with(query) {
        let extra = primary.encode_utf16().count() - query.encode_utf16().count();
        return Some(90 - extra.min(20) as u8);
    }
    let secondary: Vec<_> = fields.iter().map(|s| normalized(s)).collect();
    for field in &secondary {
        if field == query {
            return Some(70);
        }
        if field.starts_with(query) {
            return Some(65);
        }
    }
    let combined = std::iter::once(primary.as_str())
        .chain(secondary.iter().map(String::as_str))
        .collect::<Vec<_>>()
        .join(" ");
    let boundaries_match = |field: &str| {
        query.split_whitespace().all(|q| {
            field
                .split(|c: char| c.is_whitespace() || "-_./".contains(c))
                .any(|token| token.starts_with(q))
        })
    };
    if boundaries_match(&primary) {
        return Some(60);
    }
    if boundaries_match(&combined) {
        return Some(50);
    }
    if primary.contains(query) {
        return Some(40);
    }
    if secondary.iter().any(|s| s.contains(query)) {
        return Some(30);
    }
    (query.contains(' ') && query.split_whitespace().all(|q| combined.contains(q))).then_some(20)
}

pub fn search(u: &Main, tracks: &[TrackDto], playlists: &[PlaylistDto]) -> Vec<Entry> {
    use Target::*;
    let q = normalized(u.get_field().as_str());
    if q.is_empty() {
        return vec![];
    }
    let mut results = vec![];
    let mut group = |mut entries: Vec<(u8, Entry)>, limit: usize| {
        entries.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.label.cmp(&b.1.label)));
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
        assert_eq!(rank("adela", "AD\u{c9}LA", &[]), Some(100));
        assert_eq!(rank("adela", "AD\u{c9}LA Live", &[]), Some(85));
        assert_eq!(
            rank("rain pac", "After Rain", &["Pacific Ensemble"]),
            Some(50)
        );
        assert_eq!(rank("ter", "After Rain", &[]), Some(40));
        assert!(rank("rain", "Rainfall", &[]) > rank("rain", "Rain on the water", &[]));
        assert!(rank("rain", "Morning Rain", &[]) < rank("rain", "Song", &["Rain Band"]));
        assert_eq!(rank("rain storm", "After Rain", &[]), None);
    }
}
