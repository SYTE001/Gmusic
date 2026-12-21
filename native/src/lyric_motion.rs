//! Virtual lyric viewport. Only the bounded window around the anchor is
//! measured. The immutable line indices also identify each moving hit target.
use crate::{Main, Placement, visual};
use gmusic_probe::{lyrics::Line, persistence::models::TrackLyricsDto};
use slint::{ComponentHandle, Model, VecModel};
use std::{rc::Rc, time::Instant};

pub fn gap(lines: &[Line], i: usize) -> Option<(i64, i64)> {
    let line = lines.get(i)?;
    let start = line.time_ms?;
    let end = lines.get(i + 1)?.time_ms?;
    let marker = line.text.trim().eq_ignore_ascii_case("[instrumental]");
    (end > start && (marker || (line.text.is_empty() && end.saturating_sub(start) >= 3000)))
        .then_some((start, end))
}

fn anchor(l: &TrackLyricsDto, pos: u64, active: usize, anticipate: bool) -> usize {
    if anticipate
        && let Some(next) = visual::seek_line(l, active + 1)
        && let Some(start) = visual::seek_line(l, active)
        && next.saturating_sub(start) >= 900
        && next.saturating_sub(pos) <= 500
    {
        return active + 1;
    }
    active
}

// Invert the x component of cubic-bezier(.86,0,.2,1) by bisection.
// The steep midpoint is poorly conditioned for unconstrained Newton steps.
fn ease(x: f32) -> f32 {
    if x <= 0. || x >= 1. {
        return x.clamp(0., 1.);
    }
    let (mut lo, mut hi) = (0., 1.);
    for _ in 0..14 {
        let t = (lo + hi) * 0.5;
        let v = 1. - t;
        if 3. * v * t * (0.86 * v + 0.2 * t) + t * t * t < x {
            lo = t;
        } else {
            hi = t;
        }
    }
    lo * lo * (3. - 2. * lo)
}
fn progress(clock: i64, start: i64, end: Option<i64>) -> f32 {
    let duration = end.map_or(0, |end| end.saturating_sub(start));
    if duration <= 0 {
        return 1.;
    }
    let t = clock.saturating_sub(start) as f32 / duration as f32;
    t.clamp(0., 1.)
}

// Only the current cue needs widths. Byte offsets still address the shaped paragraph.
#[derive(Default)]
struct Sweep {
    start: i64,
    end: Option<i64>,
    tokens: Vec<(i32, i32, f32)>,
}

impl Sweep {
    fn prepare(
        &mut self,
        line: &Line,
        index: usize,
        boundary: Option<i64>,
        clock: i64,
        width: impl FnMut(&str) -> f32,
    ) -> Option<()> {
        self.tokens.clear();
        let words = &line.words;
        // An empty marker or a gap holds the completed prefix until the next cue.
        let last = words[..=index]
            .iter()
            .rposition(|w| !w.text.trim().is_empty())?;
        self.start = words[last].start_ms;
        let first = words[..last].partition_point(|w| w.start_ms < self.start);
        let group = &words[first..=last];
        let next = words.get(last + 1).map(|w| w.start_ms).or(boundary);
        self.end = group
            .iter()
            .filter_map(|w| w.end_ms)
            .filter(|&t| t > self.start)
            .max()
            .into_iter()
            .chain(next)
            .min();

        let Some((before, word, after)) = visual::word_parts(line, last) else {
            // An unmapped run can use only the space and time between surviving anchors.
            let mut offset = 0;
            let mut end = line.text.len();
            self.start = words[0].start_ms;
            self.end = boundary;
            for (i, left, right) in visual::word_spans(line) {
                if i > last {
                    end = left;
                    self.end = Some(words[i].start_ms);
                    break;
                }
                offset = right;
                self.start = words[i + 1].start_ms;
            }
            return self.measure(&line.text, offset, end, width);
        };
        let mut end = before.len() + word.len();
        let mut offset = if first == last {
            before.len()
        } else {
            let begin = first + group.iter().position(|w| !w.text.trim().is_empty())?;
            visual::word_parts(line, begin)?.0.len()
        };
        if last + 1 == words.len()
            && after.chars().any(char::is_alphanumeric)
            && let Some(limit) = boundary.filter(|&t| t > self.start)
        {
            // Keep an explicit final word end. Otherwise share its open interval with the suffix.
            let cutoff = self.end.unwrap_or(limit);
            if cutoff == limit || clock >= cutoff {
                if cutoff < limit {
                    self.start = cutoff;
                    self.end = Some(limit);
                    offset = end;
                }
                end = line.text.len();
            }
        }
        self.measure(&line.text, offset, end, width)
    }

    fn measure(
        &mut self,
        text: &str,
        mut offset: usize,
        end: usize,
        mut width: impl FnMut(&str) -> f32,
    ) -> Option<()> {
        let span = text.get(offset..end)?;
        if span.trim().is_empty() {
            self.tokens.push((offset as i32, offset as i32, 1.));
            return Some(());
        }
        if !span.contains(char::is_whitespace) {
            self.tokens.push((offset as i32, end as i32, 1.));
            return Some(());
        }
        let mut total = 0.;
        for part in span.split_inclusive(char::is_whitespace) {
            let token = part.trim_end();
            if !token.is_empty() {
                total += width(token).max(1.);
                self.tokens
                    .push((offset as i32, (offset + token.len()) as i32, total));
            }
            offset += part.len();
        }
        Some(())
    }

    fn sample(&self, fraction: f32) -> (i32, i32, f32) {
        // Keep the original soft-edge lead for individually timed words.
        if let &[(start, end, _)] = self.tokens.as_slice() {
            return (start, end, (1.1 * fraction - 0.1).clamp(0., 1.));
        }
        let distance = fraction * self.tokens.last().unwrap().2;
        let index = self.tokens.partition_point(|&(_, _, edge)| edge < distance);
        let (start, end, edge) = self.tokens[index];
        let left = if index == 0 {
            0.
        } else {
            self.tokens[index - 1].2
        };
        (start, end, (distance - left) / (edge - left))
    }
}

fn duration(distance: usize) -> f32 {
    let d = distance as f32;
    (750. + 80. * d.ln_1p() + 20. * d).min(1900.)
}

#[derive(Clone, Copy)]
struct Row {
    index: usize,
    height: f32,
    from: f32,
    target: f32,
    ms: f32,
    y: f32,
}

#[derive(Default)]
pub struct View {
    geometry: Option<(f32, f32, i32, f32, bool, f32)>,
    rows: Vec<Row>,
    model: Rc<VecModel<Placement>>,
    anchor: Option<usize>,
    started: Option<Instant>,
    browsing: bool,
    last: Option<u64>,
    word: Option<(usize, usize, bool)>,
    sweep: Sweep,
    snap: bool,
    // Discontinuities within the lead window must still land on the sung line.
    skip_lead: Option<usize>,
    reduced: bool,
    paused: bool,
}

impl View {
    pub fn reset(&mut self) {
        self.last = None;
        self.snap = true;
        self.word = None;
        self.geometry = None;
        self.anchor = None;
        self.started = None;
        self.model = Rc::default();
    }
    pub fn seek(&mut self, u: &Main) {
        self.snap = true;
        self.word = None;
        u.invoke_reset_follow();
    }
    fn layout(
        &mut self,
        u: &Main,
        l: &TrackLyricsDto,
        index: usize,
        manual: Option<f32>,
        snap: bool,
    ) {
        let h = u.get_pane_height();
        let measure = |i: usize| {
            if let Some(row) = self
                .rows
                .first()
                .and_then(|r| self.rows.get(i.wrapping_sub(r.index)))
            {
                return row.height;
            }
            u.invoke_measure_line(l.lines[i].text.as_str().into())
                .max(48.)
        };
        let height = measure(index);
        let mut top = manual.unwrap_or((h * 0.37 - height * 0.5).max(0.));
        let mut first = index;
        // Keep one viewport of spare geometry for clamping at either end.
        while first > 0 && top > -h {
            first -= 1;
            top -= measure(first);
        }
        if first == 0 {
            top = top.min(0.);
        }
        let mut rows = Vec::with_capacity((h / 16.) as usize + 3);
        let mut y = top;
        for i in first..l.lines.len() {
            let height = measure(i);
            rows.push(Row {
                index: i,
                height,
                from: y,
                target: y,
                y,
                ms: duration(i.abs_diff(index)),
            });
            y += height;
            if y > h * 2. {
                break;
            }
        }
        let shift = (h - y).max(0.).min(-top);
        u.set_at_start(first == 0 && top + shift >= -1.);
        u.set_at_end(y + shift <= h + 1.);
        let previous = |i: usize| {
            self.rows
                .first()
                .and_then(|r| self.rows.get(i.wrapping_sub(r.index)))
        };
        let delta = previous(index).map_or(0., |r| r.y - rows[index - first].target - shift);
        let glide = !snap && manual.is_none() && delta.abs() > 0.5 && delta.abs() < h * 0.72;
        for r in &mut rows {
            r.target += shift;
            r.from = if glide {
                previous(r.index).map_or(r.target + delta, |old| old.y)
            } else {
                r.target
            };
            r.y = r.from;
            // Compress a very fast succession into a single shorter movement.
            if delta.abs() > height * 1.5 {
                r.ms *= 0.58;
            }
        }
        rows.retain(|r| r.from.min(r.target) < h + 80. && r.from.max(r.target) + r.height > -80.);
        self.started = glide.then(Instant::now);
        self.anchor = Some(index);
        self.rows = rows;
        // Retain the Slint items of rows that stay in range.
        let first = self.rows[0].index as i32;
        while self.model.row_data(0).is_some_and(|r| r.index < first) {
            self.model.remove(0);
        }
        for (slot, r) in self.rows.iter().enumerate() {
            let p = Placement {
                index: r.index as i32,
                top: r.y,
                extent: r.height,
            };
            if self
                .model
                .row_data(slot)
                .is_some_and(|old| old.index == p.index)
            {
                self.model.set_row_data(slot, p);
            } else {
                self.model.insert(slot, p);
            }
        }
        while self.model.row_count() > self.rows.len() {
            self.model.remove(self.rows.len());
        }
    }
    fn move_rows(&mut self) {
        let Some(start) = self.started else { return };
        let elapsed = start.elapsed().as_secs_f32() * 1000.;
        let mut moving = false;
        let mut floor = f32::NEG_INFINITY;
        for (slot, r) in self.rows.iter_mut().enumerate() {
            moving |= elapsed < r.ms;
            let y = (r.from + (r.target - r.from) * ease(elapsed / r.ms)).max(floor);
            // Only consume spare row padding, never glyph height.
            floor = y + r.height - 7.;
            if r.y != y {
                r.y = y;
                self.model.set_row_data(
                    slot,
                    Placement {
                        index: r.index as i32,
                        top: y,
                        extent: r.height,
                    },
                );
            }
        }
        if !moving {
            self.started = None;
        }
    }
    pub fn wheel(&mut self, u: &Main, l: &TrackLyricsDto, delta: f32) {
        let height = u.get_pane_height();
        if let Some(r) = self.rows.iter().find(|r| r.y + r.height > 0.).copied() {
            self.browsing = true;
            self.layout(
                u,
                l,
                r.index,
                Some(r.y + delta.clamp(-height * 0.8, height * 0.8)),
                true,
            );
        }
    }
    pub fn update(&mut self, u: &Main, l: &TrackLyricsDto, pos: u64) {
        let h = u.get_pane_height();
        if h < 1. || u.get_pane_width() < 24. || l.lines.is_empty() {
            return;
        }
        let key = (
            u.get_pane_width(),
            h,
            u.get_lyric_size(),
            u.get_lyric_spacing(),
            u.get_centered(),
            u.window().scale_factor(),
        );
        if self.geometry != Some(key) {
            self.geometry = Some(key);
            self.rows.clear();
            self.snap = true;
            self.word = None;
            u.set_placements(self.model.clone().into());
        }
        if self.last.is_some_and(|p| pos < p || pos - p > 500) {
            self.seek(u);
        }
        if self.reduced != u.get_reduced() {
            self.reduced = u.get_reduced();
            self.snap = true;
        }
        let browsing = u.get_browsing_lyrics();
        // The main pump also checks visibility and the resume deadline when
        // transport is parked. A settled pause needs no word or layout work.
        let paused = !u.get_playing();
        if paused
            && self.paused
            && !self.snap
            && self.last == Some(pos)
            && self.browsing == browsing
            && self.started.is_none()
            && !u.get_live_lyrics()
        {
            return;
        }
        self.paused = paused;
        let playing = !paused && !u.get_reduced();
        let (line, word) = visual::active(l, pos).map_or((-1, None), |(i, w)| (i as i32, w));
        if line != u.get_active_line() {
            u.set_active_line(line);
        }
        let i = line.max(0) as usize;
        let next = anchor(l, pos, i, line >= 0);
        if self.snap {
            self.skip_lead = (next != i).then_some(i);
        }
        let held = paused && !self.snap && !self.reduced && self.anchor == Some(next);
        let follow = if self.skip_lead == Some(i) || (!playing && !held) {
            i
        } else {
            next
        };
        let timed = l.lines[0].time_ms.is_some();
        if self.snap || (!browsing && timed && (self.browsing || self.anchor != Some(follow))) {
            self.layout(
                u,
                l,
                follow,
                None,
                self.snap || u.get_reduced() || self.browsing,
            );
        }
        self.browsing = browsing;
        self.snap = false;
        self.last = Some(pos);
        self.move_rows();
        let clock = (pos as i128 - l.offset_ms as i128).clamp(0, i64::MAX as i128) as i64;
        let mut live = false;
        if line >= 0
            && let Some((a, b)) = gap(&l.lines, i)
        {
            u.set_gap_progress(clock.saturating_sub(a) as f32 / b.saturating_sub(a) as f32);
            u.set_wave(clock.saturating_sub(a).rem_euclid(1250) as f32 / 1250.);
            live = true;
        }
        let words = &l.lines[i].words;
        let current = (line >= 0 && !words.is_empty() && !u.get_line_by_line() && !u.get_reduced())
            .then(|| {
                word.unwrap_or_else(|| {
                    words
                        .partition_point(|w| w.start_ms <= clock)
                        .saturating_sub(1)
                })
            });
        let key = current.map(|w| (i, w, word.is_some()));
        if self.word != key {
            self.word = key;
            let boundary = l.lines.get(i + 1).and_then(|l| l.time_ms).or_else(|| {
                (u.get_duration() > 0.)
                    .then(|| (u.get_duration() as i64).saturating_sub(l.offset_ms))
            });
            let span = current.and_then(|w| {
                self.sweep.prepare(&l.lines[i], w, boundary, clock, |s| {
                    u.invoke_measure_token(s.into())
                })
            });
            u.set_sweep(span.is_some());
        } else if key.is_none() && u.get_sweep() {
            u.set_sweep(false);
        }
        if u.get_sweep() {
            let fraction = progress(clock, self.sweep.start, self.sweep.end);
            let (start, end, sweep) = self.sweep.sample(fraction);
            u.set_token_start(start);
            u.set_token_end(if clock < self.sweep.start { start } else { end });
            u.set_sweep_progress(sweep);
            let duration = self
                .sweep
                .end
                .map_or(0, |end| end.saturating_sub(self.sweep.start));
            u.set_sustain(if duration > 1500 && u.get_visual_mode() == "full" {
                1. - if self.sweep.tokens.len() == 1 {
                    sweep
                } else {
                    fraction
                }
            } else {
                0.
            });
            live = clock >= self.sweep.start && fraction < 1.;
        }
        let demand = self.started.is_some()
            || (playing
                && live
                && (!browsing
                    || self
                        .rows
                        .iter()
                        .any(|r| r.index == i && r.y < h && r.y + r.height > 0.)));
        if demand != u.get_live_lyrics() {
            u.set_live_lyrics(demand);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn parse(s: &str) -> TrackLyricsDto {
        TrackLyricsDto {
            lines: gmusic_probe::lyrics::parser::parse(s).lines,
            offset_ms: 250,
            ..Default::default()
        }
    }
    #[test]
    fn lead_is_visual_only_and_skips_rapid_cues_and_seeks() {
        let l = parse("[00:00]a\n[00:02]b\n[00:02.20]c\n[00:02.40]d");
        assert_eq!(anchor(&l, 1749, 0, true), 0);
        assert_eq!(anchor(&l, 1750, 0, true), 1);
        assert_eq!(visual::active(&l, 1750), Some((0, None)));
        assert_eq!(anchor(&l, 2200, 0, false), 0);
        assert_eq!(anchor(&l, 2250, 1, true), 1);
        assert_eq!(visual::seek_line(&l, 2), Some(2450));
    }
    #[test]
    fn instrumental_requires_a_real_interval() {
        let l = parse(
            "[00:00]a\n\n[00:01]\n[00:01.30]b\n[00:02][INSTRUMENTAL]\n[00:06]c\n[00:07]\n[00:11]d\n[00:12]",
        );
        assert_eq!(gap(&l.lines, 1), None);
        assert_eq!(gap(&l.lines, 3), Some((2000, 6000)));
        assert_eq!(gap(&l.lines, 5), Some((7000, 11000)));
        assert_eq!(gap(&l.lines, 7), None);
        assert_eq!(gap(&parse("[INSTRUMENTAL]\nplain").lines, 0), None);
    }
    #[test]
    fn sweep_follows_the_audio_sample_even_when_paused_or_rewound() {
        assert_eq!(progress(1400, 1500, Some(3500)), 0.);
        let mid = progress(2500, 1500, Some(3500));
        assert!((mid - 0.5).abs() < 0.001);
        assert_eq!(progress(2500, 1500, Some(3500)), mid);
        assert_eq!(progress(3500, 1500, Some(3500)), 1.);
        assert_eq!(progress(2000, 1500, None), 1.);
        assert!(progress(1900, 1500, Some(3500)) < mid);
    }

    #[test]
    fn cached_escaped_apostrophe_keeps_each_cue_through_wrapped_rain() {
        // Cached lyricsfile tokens retain YAML escapes even when the display text does not.
        let line = Line {
            time_ms: Some(12670),
            text: "Uh, Honda Civic doin' donuts in the rain".into(),
            words: [
                ("Uh, ", 12670),
                ("Honda ", 13202),
                ("Civic ", 13596),
                ("doin'' ", 14069),
                ("donuts ", 14483),
                ("in ", 14956),
                ("the ", 15153),
                ("rain", 15370),
            ]
            .into_iter()
            .map(|(text, start_ms)| gmusic_probe::lyrics::Word {
                text: text.into(),
                start_ms,
                end_ms: None,
            })
            .collect(),
        };
        let mut sweep = Sweep::default();
        for (index, start, end, left, right) in [
            (2, 13596, 14069, 10, 15),
            (3, 14069, 14483, 16, 21),
            (4, 14483, 14956, 22, 28),
            (5, 14956, 15153, 29, 31),
            (6, 15153, 15370, 32, 35),
            (7, 15370, 16060, 36, 40),
        ] {
            sweep
                .prepare(&line, index, Some(16060), start, |_| unreachable!())
                .expect("lost word span");
            assert_eq!((sweep.start, sweep.end), (start, Some(end)));
            let (a, b, fill) = sweep.sample(progress((start + end) / 2, sweep.start, sweep.end));
            assert_eq!((a, b), (left, right));
            assert!((0.4..0.5).contains(&fill));
        }
    }

    #[test]
    fn uncovered_suffix_shares_only_the_remaining_interval() {
        let mut l = parse("[00:01]<00:01>one <00:02>two three four\n[00:05]next");
        let line = &mut l.lines[0];
        line.words[1].text = "two".into();
        let mut sweep = Sweep::default();
        sweep
            .prepare(line, 1, Some(5000), 2000, |s| {
                if s == "three" { 20. } else { 10. }
            })
            .unwrap();
        assert_eq!((sweep.start, sweep.end), (2000, Some(5000)));
        assert_eq!(sweep.sample(0.125), (4, 7, 0.5));
        assert_eq!(sweep.sample(0.5), (8, 13, 0.5));
        assert_eq!(sweep.sample(0.875), (14, 18, 0.5));

        line.words[1].end_ms = Some(3000);
        sweep
            .prepare(line, 1, Some(5000), 2500, |_| unreachable!())
            .unwrap();
        assert_eq!((sweep.start, sweep.end), (2000, Some(3000)));
        sweep.prepare(line, 1, Some(5000), 3100, |_| 1.).unwrap();
        assert_eq!((sweep.start, sweep.end), (3000, Some(5000)));
        assert_eq!(sweep.sample(0.25), (8, 13, 0.5));
    }

    #[test]
    fn unmatched_tokens_leave_later_anchors_intact() {
        let mut l = parse("[00:01]<00:01>one <00:02>two three <00:04>four<00:05>");
        let line = &mut l.lines[0];
        line.words[1].text = "unavailable".into();
        let mut sweep = Sweep::default();
        sweep.prepare(line, 1, Some(6000), 2000, |_| 1.).unwrap();
        assert_eq!((sweep.start, sweep.end), (2000, Some(4000)));
        assert_eq!(sweep.sample(0.75), (8, 13, 0.5));
        sweep
            .prepare(line, 2, Some(6000), 4000, |_| unreachable!())
            .unwrap();
        assert_eq!((sweep.start, sweep.end), (4000, Some(5000)));
        assert_eq!(sweep.sample(1.), (14, 18, 1.));
    }

    #[test]
    fn shared_cues_and_phrase_tags_sweep_the_same_measured_spans() {
        for text in [
            "[00:01]<00:01>é <00:02>i <00:02>WWW<00:04>",
            "[00:01]<00:01>é <00:02>i WWW<00:04>",
        ] {
            let l = parse(text);
            let line = &l.lines[0];
            let mut sweep = Sweep::default();
            let (_, Some(index)) = visual::active(&l, 2250).unwrap() else {
                panic!()
            };
            sweep
                .prepare(
                    line,
                    index,
                    None,
                    2000,
                    |s| if s == "i" { 10. } else { 90. },
                )
                .unwrap();
            assert_eq!((sweep.start, sweep.end), (2000, Some(4000)));
            assert_eq!(sweep.sample(0.05), (3, 4, 0.5));
            assert_eq!(sweep.sample(0.55), (5, 8, 0.5));
            assert_eq!(sweep.sample(1.), (5, 8, 1.));
            assert_eq!(sweep.sample(0.05), (3, 4, 0.5));
        }
    }

    #[test]
    fn gaps_hold_the_prefix_and_missing_ends_use_the_next_real_boundary() {
        let mut l = parse("[00:01]<00:01>a <00:01.20> <00:02>b <00:02.15>c d\n[00:03]next");
        let line = &mut l.lines[0];
        let mut sweep = Sweep::default();
        sweep
            .prepare(line, 1, Some(3000), 1500, |_| unreachable!())
            .unwrap();
        assert_eq!(sweep.end, Some(1200));
        assert_eq!(sweep.sample(1.), (0, 1, 1.));
        line.words[2].end_ms = None;
        sweep
            .prepare(line, 2, Some(3000), 2000, |_| unreachable!())
            .unwrap();
        assert_eq!(sweep.end, Some(2150));
        assert!((sweep.sample(0.5).2 - 0.45).abs() < 0.001);
        sweep.prepare(line, 3, Some(3000), 2150, |_| 1.).unwrap();
        assert_eq!(sweep.end, Some(3000));
        assert_eq!(sweep.sample(0.25), (5, 6, 0.5));
    }

    #[test]
    fn stagger_is_bounded_monotone_and_settles_exactly() {
        assert_eq!(duration(0), 750.);
        assert!(duration(1) < duration(6));
        assert_eq!(duration(200), 1900.);
        assert_eq!((ease(-1.), ease(2.)), (0., 1.));
        let mut previous = 0.;
        for tick in 0..=1000 {
            let f = ease(tick as f32 / 1000.);
            assert!((previous..=1.).contains(&f));
            previous = f;
        }
    }
}
