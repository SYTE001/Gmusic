//! Worker-side pixel data and playback-clock helpers. Slint images are built
//! only on the UI thread from the requested thumbnails.
use gmusic_probe::{
    artwork::process,
    library::Library,
    persistence::{models::TrackLyricsDto, repository},
};
use image::{ImageReader, Limits};
use std::{collections::VecDeque, fmt::Write, io::Cursor};

#[derive(Clone, Debug)]
pub struct Picture {
    pub bytes: Vec<u8>,
    pub width: u32,
    pub height: u32,
    pub tint: [u8; 3],
}

impl Picture {
    fn decode(bytes: &[u8], size: u32) -> Result<Self, String> {
        let (_, width, height) = process::inspect_image_header(bytes)?;
        let mut reader = ImageReader::new(Cursor::new(bytes))
            .with_guessed_format()
            .map_err(|e| e.to_string())?;
        let mut limits = Limits::default();
        limits.max_image_width = Some(process::MAX_IMAGE_DIMENSION);
        limits.max_image_height = Some(process::MAX_IMAGE_DIMENSION);
        limits.max_alloc = Some(192 * 1024 * 1024);
        reader.limits(limits);
        let image = reader.decode().map_err(|e| e.to_string())?;
        let image = if width.max(height) > size {
            image.thumbnail(size, size)
        } else {
            image
        }
        .into_rgba8();
        let (width, height) = image.dimensions();
        // Hidden RGB values in transparent pixels must not influence the tint.
        let mut total = [0_u64; 3];
        let mut alpha = 0;
        for pixel in image.pixels() {
            let weight = u64::from(pixel[3]);
            alpha += weight;
            for (sum, channel) in total.iter_mut().zip(pixel.0) {
                *sum += weight * u64::from(channel);
            }
        }
        Ok(Self {
            width,
            height,
            bytes: image.into_raw(),
            tint: total.map(|sum| (sum / alpha.max(1)) as u8),
        })
    }
}

struct Entry {
    id: String,
    size: u32,
    picture: Option<Picture>,
}

impl Entry {
    fn bytes(&self) -> usize {
        self.picture.as_ref().map_or(0, |p| p.bytes.capacity())
    }
}

const MAX_ENTRIES: usize = 128;
const MAX_BYTES: usize = 16 * 1024 * 1024;

#[derive(Default)]
pub struct ArtCache {
    // Front = oldest. Include negative results to avoid repeatedly querying
    // absent artwork, but propagate I/O/decoding errors without caching them.
    entries: VecDeque<Entry>,
    bytes: usize,
}

impl ArtCache {
    pub fn load(&mut self, lib: &Library, id: &str, size: u32) -> Result<Option<Picture>, String> {
        let size = size.clamp(1, 1024);
        if let Some(i) = self
            .entries
            .iter()
            .position(|e| e.id == id && e.size == size)
        {
            let hit = self.entries.remove(i).unwrap();
            let result = hit.picture.clone();
            self.entries.push_back(hit);
            return Ok(result);
        }
        let picture = repository::get_artwork(&lib.db, &lib.art, id)?
            .map(|a| Picture::decode(&a.bytes, size))
            .transpose()?;
        let entry = Entry {
            id: id.to_owned(),
            size,
            picture: picture.clone(),
        };
        self.bytes += entry.bytes();
        self.entries.push_back(entry);
        while self.entries.len() > MAX_ENTRIES || self.bytes > MAX_BYTES {
            self.bytes -= self.entries.pop_front().unwrap().bytes();
        }
        Ok(picture)
    }

    pub fn invalidate(&mut self, id: &str) {
        self.entries.retain(|e| e.id != id);
        self.bytes = self.entries.iter().map(Entry::bytes).sum();
    }
}

/// The parser and provider normalizer sort timed lines stably before static
/// rows. At equal times v1 uses the final matching index (upper bound).
pub fn active(l: &TrackLyricsDto, position_ms: u64) -> Option<(usize, Option<usize>)> {
    let clock = i128::from(position_ms) - i128::from(l.offset_ms);
    let index = l
        .lines
        .partition_point(|line| line.time_ms.is_some_and(|ms| i128::from(ms) <= clock))
        .checked_sub(1)?;
    let words = &l.lines[index].words;
    // Enhanced LRC can have an empty closing timestamp. It ends the highlight
    // without creating an extra visible word.
    let word = words
        .partition_point(|word| i128::from(word.start_ms) <= clock)
        .checked_sub(1)
        .filter(|&i| {
            !words[i].text.trim().is_empty()
                && words[i].end_ms.is_none_or(|end| clock < i128::from(end))
        });
    Some((index, word))
}

pub fn seek_line(l: &TrackLyricsDto, index: usize) -> Option<u64> {
    let ms = l.lines.get(index)?.time_ms?;
    Some((i128::from(ms) + i128::from(l.offset_ms)).max(0) as u64)
}

fn timestamp(ms: i64) -> String {
    format!("{:02}:{:02}.{:03}", ms / 60_000, ms / 1000 % 60, ms % 1000)
}

/// Never bake the user's playback offset into the editable source.
pub fn lyrics_text(l: &TrackLyricsDto) -> String {
    let mut text = String::new();
    for (i, line) in l.lines.iter().enumerate() {
        if i != 0 {
            text.push('\n');
        }
        if let Some(ms) = line.time_ms {
            write!(text, "[{}]", timestamp(ms)).unwrap();
        }
        if line.words.is_empty() {
            text.push_str(&line.text);
            continue;
        }
        // Preserve untagged prefixes. The LRC parser retains spaces inside
        // the actual word spans but trims the line as a whole.
        let spans: String = line.words.iter().map(|w| w.text.as_str()).collect();
        let Some(prefix) = line.text.strip_suffix(spans.trim_end()) else {
            return lyricsfile(l);
        };
        text.push_str(prefix);
        for (i, word) in line.words.iter().enumerate() {
            if word.end_ms != line.words.get(i + 1).map(|next| next.start_ms) {
                return lyricsfile(l);
            }
            write!(text, "<{}>{}", timestamp(word.start_ms), word.text).unwrap();
        }
    }
    text
}

// Provider words can have gaps, independent end times or punctuation that
// cannot be expressed by consecutive LRC markers. Use the existing lyricsfile
// parser's editable format for those records instead of changing their timing.
fn lyricsfile(l: &TrackLyricsDto) -> String {
    let mut text = String::from("lines:\n");
    for line in &l.lines {
        writeln!(text, "  - text: \"{}\"", line.text).unwrap();
        if let Some(ms) = line.time_ms {
            writeln!(text, "    start_ms: {ms}").unwrap();
        }
        if !line.words.is_empty() {
            text.push_str("    words:\n");
            for word in &line.words {
                writeln!(
                    text,
                    "      - text: \"{}\"\n        start_ms: {}",
                    word.text, word.start_ms
                )
                .unwrap();
                if let Some(ms) = word.end_ms {
                    writeln!(text, "        end_ms: {ms}").unwrap();
                }
            }
        }
    }
    text
}

#[cfg(test)]
mod tests {
    use super::*;
    use gmusic_probe::{lyrics::parser, media, persistence::models::TrackDto};

    fn parse(source: &str) -> TrackLyricsDto {
        let parsed = parser::parse(source);
        TrackLyricsDto {
            lines: parsed.lines,
            format: parsed.format,
            offset_ms: 250,
            ..Default::default()
        }
    }

    #[test]
    fn editor_round_trips_timing_without_offset_or_synthetic_words() {
        for source in [
            "歌词\nTeks biasa",
            "[00:00.123]A\n[01:05.003]B",
            "[00:01.000]Intro <00:01.200>hello <00:01.700>world<00:02.000>",
            "lines:\n  - text: hello!\n    start_ms: 10\n    words:\n      - text: hello\n        start_ms: 15\n        end_ms: 28",
        ] {
            let l = parse(source);
            assert!(!l.lines.is_empty());
            assert_eq!(parse(&lyrics_text(&l)).lines, l.lines);
        }
        let plain = parse("untimed");
        assert_eq!(active(&plain, 10000), None);
        assert_eq!(seek_line(&plain, 0), None);
    }

    #[test]
    fn offset_duplicate_times_and_word_boundaries_follow_the_audio_clock() {
        let mut l = parse("[00:01]first\n[00:01]<00:01.10>one <00:01.50>two<00:02>\n[00:03]end");
        assert_eq!(active(&l, 1249), None);
        assert_eq!(active(&l, 1250), Some((1, None)));
        assert_eq!(active(&l, 1350), Some((1, Some(0))));
        assert_eq!(active(&l, 1750), Some((1, Some(1))));
        assert_eq!(active(&l, 2250), Some((1, None)));
        assert_eq!(seek_line(&l, 2), Some(3250));
        assert_eq!(seek_line(&l, 3), None);
        l.offset_ms = -1200;
        assert_eq!(seek_line(&l, 0), Some(0));
        assert_eq!(active(&l, 0), Some((1, Some(0))));
        assert_eq!(active(&l, 1800), Some((2, None)));
    }

    #[test]
    fn thumbnails_decode_on_demand_and_invalidate_all_sizes() {
        let dir = tempfile::tempdir().unwrap();
        let mut lib = Library::open(dir.path()).unwrap();
        let track = TrackDto {
            id: "test".into(),
            title: "Test".into(),
            file_name: "test.flac".into(),
            availability: "missing".into(),
            access_mode: "desktop-path".into(),
            ..Default::default()
        };
        repository::put_tracks(&mut lib.db, &[track]).unwrap();
        let mut cache = ArtCache::default();
        assert!(cache.load(&lib, "test", 32).unwrap().is_none());
        let mut png = Cursor::new(Vec::new());
        image::RgbaImage::from_pixel(80, 40, image::Rgba([220, 20, 30, 255]))
            .write_to(&mut png, image::ImageFormat::Png)
            .unwrap();
        media::set_cover(&mut lib.db, &lib.art, "test", png.into_inner()).unwrap();
        cache.invalidate("test");
        let picture = cache.load(&lib, "test", 32).unwrap().unwrap();
        assert_eq!((picture.width, picture.height), (32, 16));
        assert_eq!(picture.bytes.len(), 32 * 16 * 4);
        assert!(picture.tint[0] > 200 && picture.tint[1] < 40);
        cache.load(&lib, "test", 64).unwrap();
        cache.load(&lib, "test", 32).unwrap();
        assert_eq!(cache.entries.len(), 2);
        assert_eq!(cache.entries.front().unwrap().size, 64);
        for i in 0..MAX_ENTRIES - 1 {
            cache.load(&lib, &i.to_string(), 32).unwrap();
        }
        assert_eq!(cache.entries.len(), MAX_ENTRIES);
        assert_eq!(cache.entries.front().unwrap().size, 32);
        cache.invalidate("test");
        assert_eq!(cache.bytes, 0);
        assert!(Picture::decode(&[0; 256], 32).is_err());
    }
}
