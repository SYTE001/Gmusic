//! Worker-side pixel data and playback-clock helpers. Slint images are built
//! only on the UI thread from the requested thumbnails.
use gmusic_probe::{
    artwork::process,
    library::Library,
    persistence::{models::TrackLyricsDto, repository},
};
use image::{ImageReader, Limits};
use std::{collections::VecDeque, fmt::Write, io::Cursor, sync::Arc};

#[derive(Debug)]
pub struct Picture {
    pub bytes: Vec<u8>,
    pub width: u32,
    pub height: u32,
    pub tint: [u8; 3],
    pub stage: Option<image::RgbaImage>,
    pub accent: [u8; 3],
    pub backdrop: Option<image::RgbaImage>,
}

/// The Windows page backdrop crops the center of a cover to a wide
/// strip, blurs it, and fades the lower edge into the page. Work on
/// premultiplied pixels so hidden RGB cannot bleed into the result.
fn backdrop(src: &image::RgbaImage) -> image::RgbaImage {
    use image::imageops::{FilterType, blur, crop_imm, resize};
    const W: u32 = 160;
    const H: u32 = 48;
    let (w, h) = src.dimensions();
    let cw = w.min((h * W / H).max(1));
    let ch = h.min((w * H / W).max(1));
    let mut crop = crop_imm(src, (w - cw) / 2, (h - ch) / 2, cw, ch).to_image();
    for p in crop.pixels_mut() {
        let a = u16::from(p[3]);
        for channel in &mut p.0[..3] {
            *channel = (u16::from(*channel) * a / 255) as u8;
        }
    }
    let mut layer = blur(&resize(&crop, W, H, FilterType::Triangle), 7.5);
    for (_, y, p) in layer.enumerate_pixels_mut() {
        let a = f32::from(p[3]);
        if a == 0. {
            continue;
        }
        let grey = (f32::from(p[0]) + f32::from(p[1]) + f32::from(p[2])) / 3.;
        for channel in &mut p.0[..3] {
            *channel =
                ((grey + (f32::from(*channel) - grey) * 1.3) * 255. / a).clamp(0., 255.) as u8;
        }
        let t = y as f32 / (H - 1) as f32;
        let fade = if t < 0.45 {
            1. - t * 0.1 / 0.45
        } else {
            0.9 * (1. - t) / 0.55
        };
        p[3] = (a * fade) as u8;
    }
    layer
}

/// Approximate the fullscreen cover field on the decode worker. Sample the
/// whole cover so the page strip's transparent bottom never reaches lyrics.
fn ambient_stage(src: &image::RgbaImage) -> (image::RgbaImage, [u8; 3]) {
    use image::imageops::{FilterType, resize};
    let mut sample = src.clone();
    for p in sample.pixels_mut() {
        let a = u16::from(p[3]);
        for v in &mut p.0[..3] {
            *v = (u16::from(*v) * a / 255) as u8;
        }
    }
    let small = resize(&sample, 32, 32, FilterType::Triangle);
    // Prefer a repeated chromatic tone over white type or dark borders.
    let mut bins = [[0u32; 4]; 512];
    for p in small.pixels() {
        let [r, g, b, a] = p.0;
        if a < 128 {
            continue;
        }
        let key = usize::from(r >> 5) * 64 + usize::from(g >> 5) * 8 + usize::from(b >> 5);
        let weight = 1 + u32::from(r.max(g).max(b) - r.min(g).min(b));
        bins[key][3] += weight;
        for (sum, v) in bins[key][..3].iter_mut().zip(p.0) {
            *sum += u32::from(v) * weight;
        }
    }
    let [r, g, b, count] = bins.into_iter().max_by_key(|v| v[3]).unwrap();
    let accent = [r, g, b].map(|v| (v / count.max(1)) as u8);
    // Prepare V1's square tint and eight Kawase passes once per album.
    let mut field = resize(&sample, 160, 160, FilterType::Triangle);
    for pixel in field.pixels_mut() {
        let luma =
            (0.299 * pixel[0] as f32 + 0.587 * pixel[1] as f32 + 0.114 * pixel[2] as f32) / 255.;
        let t = (luma * 2.).clamp(0., 1.);
        let mask = (1. - t * t * (3. - 2. * t)) * 0.15;
        for (channel, tint) in pixel.0[..3].iter_mut().zip([40., 40., 60.]) {
            *channel = ((*channel as f32) * (1. - mask) + tint * mask).round() as u8;
        }
        pixel[3] = 255;
    }
    let mut scratch = image::RgbaImage::new(160, 160);
    for pass in 0..8i32 {
        // Four diagonal bilinear samples factor into two four-tap passes.
        for vertical in [false, true] {
            for (x, y, dst) in scratch.enumerate_pixels_mut() {
                let mut sum = [0u16; 3];
                for offset in [-pass - 1, -pass, pass, pass + 1] {
                    let shift = |n: u32| (n as i32 + offset).clamp(0, 159) as u32;
                    let (sx, sy) = if vertical {
                        (x, shift(y))
                    } else {
                        (shift(x), y)
                    };
                    for (total, v) in sum.iter_mut().zip(field.get_pixel(sx, sy).0) {
                        *total += u16::from(v);
                    }
                }
                let [r, g, b] = sum.map(|v| ((v + 2) / 4) as u8);
                *dst = image::Rgba([r, g, b, 255]);
            }
            std::mem::swap(&mut field, &mut scratch);
        }
    }
    (field, accent)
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
        let (stage, accent) = if size >= 600 && alpha > 0 {
            let (field, tone) = ambient_stage(&image);
            (Some(field), tone)
        } else {
            (None, [0; 3])
        };
        Ok(Self {
            stage,
            accent,
            width,
            height,
            backdrop: (size >= 600 && alpha > 0).then(|| backdrop(&image)),
            bytes: image.into_raw(),
            tint: total.map(|sum| (sum / alpha.max(1)) as u8),
        })
    }
}

struct Entry {
    id: String,
    size: u32,
    picture: Option<Arc<Picture>>,
}

impl Entry {
    fn bytes(&self) -> usize {
        self.picture.as_ref().map_or(0, |p| {
            p.bytes.capacity()
                + p.stage.as_ref().map_or(0, |b| b.as_raw().capacity())
                + p.backdrop.as_ref().map_or(0, |b| b.as_raw().capacity())
        })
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
    pub fn load(
        &mut self,
        lib: &Library,
        id: &str,
        size: u32,
    ) -> Result<Option<Arc<Picture>>, String> {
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
            .transpose()?
            .map(Arc::new);
        // Only the current player needs a large decoded cover. The UI owns
        // its transition images, so evict old player pixels before caching.
        if size >= 600 {
            self.entries.retain(|e| e.size < 600);
            self.bytes = self.entries.iter().map(Entry::bytes).sum();
        }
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

pub fn greeting() -> &'static str {
    // Read local civil time only when opening Home.
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetLocalTime(time: *mut windows_sys::Win32::Foundation::SYSTEMTIME);
    }
    let mut time = windows_sys::Win32::Foundation::SYSTEMTIME::default();
    // SAFETY: GetLocalTime initializes one caller-owned SYSTEMTIME.
    unsafe {
        GetLocalTime(&mut time);
    }
    match time.wHour {
        0..5 => "Late night listening",
        5..12 => "Good morning",
        12..18 => "Good afternoon",
        _ => "Good evening",
    }
}

/// Map the original word index to the exact UTF-8 span, including repeats.
pub fn word_parts(line: &gmusic_probe::lyrics::Line, index: usize) -> Option<(&str, &str, &str)> {
    let (_, start, end) = word_spans(line).find(|&(i, _, _)| i == index)?;
    Some((
        &line.text[..start],
        &line.text[start..end],
        &line.text[end..],
    ))
}

pub fn word_spans(
    line: &gmusic_probe::lyrics::Line,
) -> impl Iterator<Item = (usize, usize, usize)> + '_ {
    let mut cursor = 0;
    line.words.iter().enumerate().filter_map(move |(i, word)| {
        let token = word.text.trim();
        if token.is_empty() {
            return None;
        }
        let rest = &line.text[cursor..];
        // Cached single-quoted lyricsfile tokens can retain doubled apostrophes.
        let (offset, displayed) = rest.match_indices(token).next().or_else(|| {
            if !token.contains("''") {
                return None;
            }
            rest.match_indices(&token.replace("''", "'")).next()
        })?;
        let start = cursor + offset;
        cursor = start + displayed.len();
        Some((i, start, cursor))
    })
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
    fn repeated_words_highlight_the_correct_occurrence() {
        let l = parse("[00:01]Intro <00:01>été <00:02>été<00:03>");
        assert_eq!(word_parts(&l.lines[0], 1), Some(("Intro été ", "été", "")));
        assert_eq!(word_parts(&l.lines[0], 2), None);
        assert_eq!(word_parts(&parse("[00:01]plain").lines[0], 0), None);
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
    fn page_backdrop_uses_only_visible_art_and_fades_to_neutral() {
        let mut art = image::RgbaImage::from_pixel(100, 100, image::Rgba([255, 0, 0, 0]));
        assert!(backdrop(&art).pixels().all(|p| p[3] == 0));
        for y in 0..100 {
            for x in 20..80 {
                art.put_pixel(x, y, image::Rgba([0, 0, 255, 255]));
            }
        }
        let (stage, color) = ambient_stage(&art);
        assert_eq!(color, [0, 0, 255]);
        assert!(stage.get_pixel(80, 48)[2] > stage.get_pixel(0, 0)[2]);
        // Dark samples acquire at most the V1 dark tint, regardless of hidden RGB.
        assert!(stage.pixels().all(|p| p[0] <= 6));
        let strip = backdrop(&art);
        assert_eq!(strip.dimensions(), (160, 48));
        assert!(strip.get_pixel(80, 0)[3] > 220);
        assert!(strip.pixels().all(|p| p[0] == 0));
        assert!(strip.rows().last().unwrap().all(|p| p[3] == 0));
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
        let player = cache.load(&lib, "test", 600).unwrap().unwrap();
        let hit = cache.load(&lib, "test", 600).unwrap().unwrap();
        assert_eq!(
            player.bytes.as_ptr(),
            hit.bytes.as_ptr(),
            "cache hit copied player pixels"
        );
        cache.load(&lib, "test", 640).unwrap();
        assert_eq!(cache.entries.iter().filter(|e| e.size >= 600).count(), 1);
        assert_eq!(player.bytes.len(), 80 * 40 * 4);
    }
}
