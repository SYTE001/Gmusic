//! The packed frames come from the shipped SVG painter, evaluated on its original 60 Hz timeline.
use crate::Main;
use slint::Image;
use std::time::Instant;

pub struct Intro {
    frames: Vec<u8>,
    starts: Vec<usize>,
    start: Instant,
    last: Option<usize>,
}

impl Intro {
    pub fn start() -> Result<Self, String> {
        let frames = miniz_oxide::inflate::decompress_to_vec_zlib_with_limit(
            include_bytes!("../ui/intro.svgzpack"),
            4 * 1024 * 1024,
        )
        .map_err(|_| "Cannot decode startup artwork.")?;
        let mut starts = vec![0];
        starts.extend(
            frames
                .iter()
                .enumerate()
                .filter(|(_, b)| **b == 0)
                .map(|(i, _)| i + 1),
        );
        if starts.len() != 241 {
            return Err("Invalid startup frames.".into());
        }
        Ok(Self {
            frames,
            starts,
            start: Instant::now(),
            last: None,
        })
    }

    pub fn advance(&mut self, u: &Main) -> Result<bool, String> {
        let elapsed = self.start.elapsed().as_millis();
        let reduced = u.get_reduced();
        if !u.get_intro_visible() || elapsed >= if reduced { 350 } else { 5000 } {
            return Ok(false);
        }
        let index = if reduced {
            240
        } else {
            ((elapsed * 60 / 1000) as usize).min(240)
        };
        if self.last != Some(index) {
            let end = self
                .starts
                .get(index + 1)
                .map_or(self.frames.len(), |next| next - 1);
            let image = Image::load_from_svg_data(&self.frames[self.starts[index]..end])
                .map_err(|_| "Cannot draw startup artwork.")?;
            u.set_intro_art(image);
            self.last = Some(index);
        }
        Ok(true)
    }
}
