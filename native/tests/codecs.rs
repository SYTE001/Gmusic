//! Requires ffmpeg on PATH for fixture generation only. No audio device is used.
use gmusic_probe::decode::Reader;
use std::{
    fs::{self, File},
    io::Cursor,
    path::PathBuf,
    process::Command,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use symphonia::core::io::ReadOnlySource;

struct Fixture(PathBuf);

impl Fixture {
    fn generate(name: &str, source: &str, options: &[&str]) -> Self {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir =
            std::env::temp_dir().join(format!("gmusic-{}-{stamp}-{name}", std::process::id()));
        fs::create_dir(&dir).unwrap();
        let file = Self(dir.join(name));
        let output = Command::new("ffmpeg")
            .args(["-nostdin", "-v", "error", "-f", "lavfi", "-i", source])
            .args(options)
            .arg(&file.0)
            .output()
            .expect("install ffmpeg with libmp3lame, libvorbis and libopus to run codec tests");
        assert!(
            output.status.success(),
            "{name}: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        file
    }

    fn open(&self, ext: &str, offset: Duration) -> Result<Reader, String> {
        Reader::open(Box::new(File::open(&self.0).unwrap()), ext, offset)
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
        let _ = fs::remove_dir(self.0.parent().unwrap());
    }
}

// Inspect the first half second after decoder priming. The second half of the
// source is one octave higher, so restarting at zero cannot satisfy the seek.
fn check_audio(mut reader: Reader, ext: &str, seconds: f64, hz: usize) {
    let channels = usize::from(reader.channels);
    let rate = reader.rate as usize;
    let mut frames = 0;
    let mut crossings: usize = 0;
    let mut previous = 0.0;
    let mut peak = 0.0_f32;
    while let Some(packet) = reader.packet().unwrap_or_else(|e| panic!("{ext}: {e}")) {
        assert!(!packet.is_empty() && packet.len() % channels == 0, "{ext}");
        assert!(packet.iter().all(|sample| sample.is_finite()), "{ext}");
        for frame in packet.chunks_exact(channels) {
            if (rate / 8..rate * 5 / 8).contains(&frames) {
                peak = peak.max(frame[0].abs());
                if previous <= 0.0 && frame[0] > 0.0 {
                    crossings += 1;
                }
                previous = frame[0];
            }
            frames += 1;
        }
        assert!(frames < rate * 3, "{ext}: exceeded expected tail");
    }
    let elapsed = frames as f64 / rate as f64;
    assert!(
        (elapsed - seconds).abs() < 0.08,
        "{ext}: {elapsed}s, expected {seconds}s"
    );
    assert!(peak > 0.02, "{ext}: silent");
    assert!(
        (crossings * 2).abs_diff(hz) <= 10,
        "{ext}: {} Hz, expected {hz}",
        crossings * 2
    );
}

const TONES: &str = "aevalsrc=0.2*sin(2*PI*(440+440*gte(t\\,1))*t):s=48000:d=2";

fn exercise(name: &str, options: &[&str], extensions: &[&str]) {
    let fixture = Fixture::generate(name, TONES, &[&["-ac", "2", "-c:a"][..], options].concat());
    for &ext in extensions {
        for offset in [0, 1000, 1250] {
            let reader = fixture
                .open(ext, Duration::from_millis(offset))
                .unwrap_or_else(|e| panic!("{ext} at {offset}s: {e}"));
            assert_eq!((reader.rate, reader.channels), (48000, 2), "{ext}");
            if let Some(duration) = reader.duration {
                assert!(
                    (duration.as_secs_f64() - 2.0).abs() < 0.1,
                    "{ext}: {duration:?}"
                );
            }
            check_audio(
                reader,
                ext,
                2.0 - offset as f64 / 1000.,
                if offset == 0 { 440 } else { 880 },
            );
        }
    }
}

#[test]
fn vbr_mp3() {
    exercise("vbr.mp3", &["libmp3lame", "-q:a", "3"], &["mp3"]);
}

#[test]
fn aac_in_mp4() {
    exercise("song.m4a", &["aac"], &["m4a", "m4b", "mp4"]);
}

#[test]
fn raw_adts() {
    exercise("song.aac", &["aac"], &["aac"]);
}

#[test]
fn wave_pcm() {
    exercise("song.wav", &["pcm_s16le"], &["wav", "wave"]);
}

#[test]
fn flac() {
    exercise("song.flac", &["flac"], &["flac"]);
}

#[test]
fn ogg_vorbis() {
    exercise("song.ogg", &["libvorbis"], &["ogg", "oga"]);
}

#[test]
fn ogg_opus() {
    exercise("song.opus", &["libopus"], &["opus", "ogg"]);
}

#[test]
fn webm_opus() {
    exercise("song.webm", &["libopus"], &["webm", "weba"]);
}

#[test]
fn webm_vorbis() {
    exercise("vorbis.webm", &["libvorbis"], &["webm", "weba"]);
}

#[test]
fn unknown_duration_plays_to_eof() {
    let fixture = Fixture::generate(
        "stream.mp3",
        TONES,
        &["-c:a", "libmp3lame", "-write_xing", "0"],
    );
    let stream = ReadOnlySource::new(File::open(&fixture.0).unwrap());
    let reader = Reader::open(Box::new(stream), "mp3", Duration::ZERO).unwrap();
    assert_eq!(reader.duration, None);
    check_audio(reader, "stream.mp3", 2.0, 440);
}

#[test]
fn seek_to_last_second_of_an_hour() {
    let fixture = Fixture::generate(
        "hour.flac",
        "sine=frequency=440:sample_rate=8000:duration=1",
        &["-af", "adelay=3599000", "-compression_level", "0"],
    );
    let reader = fixture.open("flac", Duration::from_secs(3599)).unwrap();
    assert_eq!(reader.duration, Some(Duration::from_secs(3600)));
    assert_eq!((reader.rate, reader.channels), (8000, 1));
    check_audio(reader, "hour.flac", 1.0, 440);
}

fn assert_rejected(result: Result<Reader, String>) {
    let error = match result {
        Err(error) => error,
        Ok(mut reader) => reader
            .packet()
            .expect_err("invalid input must produce a decode error"),
    };
    assert!(!error.trim().is_empty());
}

#[test]
fn unsupported_ac3_inside_mp4() {
    let fixture = Fixture::generate("unsupported.mp4", TONES, &["-c:a", "ac3"]);
    assert_rejected(fixture.open("mp4", Duration::ZERO));
}

#[test]
fn malformed_header() {
    let input = Cursor::new(b"RIFF\xff\xff\xff\xffWAVEfmt ".to_vec());
    assert_rejected(Reader::open(Box::new(input), "wav", Duration::ZERO));
}
