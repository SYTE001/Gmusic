//! Pull one packet at a time on the decoding worker.
use opus_decoder::OpusDecoder;
use std::{io::ErrorKind, time::Duration};
use symphonia::{
    core::{
        audio::SampleBuffer,
        codecs::{CODEC_TYPE_OPUS, Decoder},
        errors::{Error, SeekErrorKind},
        formats::{FormatOptions, FormatReader, Packet, SeekMode, SeekTo},
        io::{MediaSource, MediaSourceStream},
        probe::Hint,
    },
    default::{get_codecs, get_probe},
};

enum Codec {
    Symphonia(Box<dyn Decoder>),
    Opus(Box<OpusDecoder>, usize),
}

impl Codec {
    fn decode(&mut self, packet: &Packet) -> Result<(u32, u16, Vec<f32>), String> {
        match self {
            Self::Symphonia(codec) => {
                let pcm = codec.decode(packet).map_err(|e| e.to_string())?;
                let spec = *pcm.spec();
                // Vorbis can have a priming packet with no decoded frames.
                if spec.rate == 0 || spec.channels.is_empty() {
                    return Err("Invalid audio signal format".into());
                }
                if pcm.frames() == 0 {
                    return Ok((spec.rate, spec.channels.count() as u16, Vec::new()));
                }
                let mut samples = SampleBuffer::<f32>::new(pcm.frames() as u64, spec);
                samples.copy_interleaved_ref(pcm);
                Ok((
                    spec.rate,
                    spec.channels.count() as u16,
                    samples.samples().to_vec(),
                ))
            }
            Self::Opus(codec, channels) => {
                // Empty input requests loss concealment in opus-decoder.
                if packet.data.is_empty() {
                    return Err("Empty Opus packet".into());
                }
                let mut pcm = vec![0.0; codec.max_frame_size_per_channel() * *channels];
                let frames = codec
                    .decode_float(&packet.data, &mut pcm, false)
                    .map_err(|e| e.to_string())?;
                let start = packet.trim_start() as usize;
                let end = frames.saturating_sub(packet.trim_end() as usize);
                pcm.truncate(end * *channels);
                pcm.drain(..(start * *channels).min(pcm.len()));
                Ok((48000, *channels as u16, pcm))
            }
        }
    }
}

pub struct Reader {
    pub rate: u32,
    pub channels: u16,
    pub duration: Option<Duration>,
    format: Box<dyn FormatReader>,
    track: u32,
    codec: Codec,
    first: Option<Vec<f32>>,
    skip: u128,
}

fn next(format: &mut dyn FormatReader, track: u32) -> Result<Option<Packet>, String> {
    loop {
        match format.next_packet() {
            Ok(packet) if packet.track_id() == track => return Ok(Some(packet)),
            Ok(_) => continue,
            Err(Error::IoError(e)) if e.kind() == ErrorKind::UnexpectedEof => return Ok(None),
            Err(e) => return Err(e.to_string()),
        }
    }
}

impl Reader {
    pub fn open(
        input: Box<dyn MediaSource>,
        extension: &str,
        offset: Duration,
    ) -> Result<Self, String> {
        let seekable = input.is_seekable();
        let mut hint = Hint::new();
        hint.with_extension(extension);
        let stream = MediaSourceStream::new(input, Default::default());
        let options = FormatOptions {
            enable_gapless: true,
            ..Default::default()
        };
        let mut format = get_probe()
            .format(&hint, stream, &options, &Default::default())
            .map_err(|e| e.to_string())?
            .format;
        let audio = format
            .tracks()
            .iter()
            .find(|t| {
                let codec = t.codec_params.codec;
                codec == CODEC_TYPE_OPUS || get_codecs().get_codec(codec).is_some()
            })
            .ok_or("No supported audio track")?;
        let track = audio.id;
        let params = &audio.codec_params;
        let base = params.time_base;
        let duration = base
            .zip(params.n_frames)
            .filter(|(_, n)| *n > 0)
            .map(|(tb, n)| Duration::from(tb.calc_time(n)));
        let mut codec = if params.codec == CODEC_TYPE_OPUS {
            let channels = params
                .channels
                .or_else(|| params.channel_layout.map(|l| l.into_channels()))
                .ok_or("Missing Opus channel count")?
                .count();
            Codec::Opus(
                Box::new(OpusDecoder::new(48000, channels).map_err(|e| e.to_string())?),
                channels,
            )
        } else {
            Codec::Symphonia(
                get_codecs()
                    .make(params, &Default::default())
                    .map_err(|e| e.to_string())?,
            )
        };

        // Allow decoders to rebuild history (e.g. MP3 bit reservoir).
        // Forward-only inputs discard decoded frames incrementally instead.
        let mut start = Duration::ZERO;
        if let Some(tb) = base.filter(|_| seekable && offset > Duration::from_secs(1)) {
            let to = SeekTo::Time {
                time: (offset - Duration::from_secs(1)).into(),
                track_id: Some(track),
            };
            match format.seek(SeekMode::Accurate, to) {
                Ok(pos) => start = tb.calc_time(pos.actual_ts).into(),
                Err(
                    Error::SeekError(SeekErrorKind::Unseekable | SeekErrorKind::ForwardOnly)
                    | Error::Unsupported(_),
                ) => {}
                Err(e) => return Err(e.to_string()),
            }
        }

        // MP4 metadata may omit the channel count. Use the decoded signal.
        let packet = next(&mut *format, track)?.ok_or("No audio packets")?;
        let (rate, channels, first) = codec.decode(&packet)?;
        if rate == 0 || channels == 0 {
            return Err("Invalid audio signal format".into());
        }
        let skip =
            (offset.saturating_sub(start).as_nanos() * rate as u128 + 500_000_000) / 1_000_000_000;
        Ok(Self {
            rate,
            channels,
            duration,
            format,
            track,
            codec,
            first: Some(first),
            skip,
        })
    }

    pub fn packet(&mut self) -> Result<Option<Vec<f32>>, String> {
        loop {
            let mut samples = if let Some(first) = self.first.take() {
                first
            } else {
                let Some(packet) = next(&mut *self.format, self.track)? else {
                    return Ok(None);
                };
                let (rate, channels, pcm) = self.codec.decode(&packet)?;
                if (rate, channels) != (self.rate, self.channels) {
                    return Err("Audio signal format changed during playback".into());
                }
                pcm
            };
            let frames = (samples.len() / self.channels as usize) as u128;
            if self.skip >= frames {
                self.skip -= frames;
                continue;
            }
            samples.drain(..self.skip as usize * self.channels as usize);
            self.skip = 0;
            return Ok(Some(samples));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[test]
    fn seeks_inside_a_packet_and_preserves_stereo_order() {
        let mut wav = b"RIFF\0\0\0\0WAVEfmt \x10\0\0\0\x01\0\x02\0".to_vec();
        wav.extend(8000u32.to_le_bytes());
        wav.extend(32000u32.to_le_bytes());
        wav.extend(b"\x04\0\x10\0data");
        wav.extend(64000u32.to_le_bytes());
        for i in 0..16000i16 {
            wav.extend(i.to_le_bytes());
            wav.extend((-i).to_le_bytes());
        }
        wav[4..8].copy_from_slice(&64036u32.to_le_bytes());
        let mut reader = Reader::open(
            Box::new(Cursor::new(wav)),
            "wav",
            Duration::from_millis(1125),
        )
        .unwrap();
        assert_eq!((reader.rate, reader.channels), (8000, 2));
        assert_eq!(reader.duration, Some(Duration::from_secs(2)));
        let packet = reader.packet().unwrap().unwrap();
        assert_eq!(&packet[..2], &[9000.0 / 32768.0, -9000.0 / 32768.0]);
        let mut samples = packet.len();
        while let Some(packet) = reader.packet().unwrap() {
            samples += packet.len();
        }
        assert_eq!(samples, 14000);
    }

    #[test]
    fn rejects_invalid_content_despite_a_supported_extension() {
        assert!(
            Reader::open(
                Box::new(Cursor::new(vec![0u8; 4096])),
                "mp3",
                Duration::ZERO
            )
            .is_err()
        );
    }

    #[test]
    fn opus_returns_interleaved_frames_and_rejects_missing_packets() {
        let mut codec = Codec::Opus(Box::new(OpusDecoder::new(48000, 2).unwrap()), 2);
        let packet = Packet::new_from_slice(0, 0, 960, &[0xf8, 0xff, 0xfe]);
        assert_eq!(codec.decode(&packet).unwrap().2.len(), 1920);
        assert!(codec.decode(&Packet::new_from_slice(0, 0, 0, &[])).is_err());
    }
}
