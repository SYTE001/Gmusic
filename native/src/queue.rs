use std::hash::{BuildHasher, RandomState};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Repeat {
    #[default]
    Off,
    All,
    One,
}

#[derive(Clone, Debug, Default)]
pub struct Queue {
    pub ids: Vec<String>,
    pub index: usize,
    pub repeat: Repeat,
    pub shuffled: bool,
    // While shuffled, each slot retains its position in the unshuffled context.
    // Positions distinguish repeated occurrences of the same track.
    original: Vec<usize>,
}

impl Queue {
    pub fn start(&mut self, ids: Vec<String>, index: usize) {
        self.index = index.min(ids.len().saturating_sub(1));
        self.ids = ids;
        self.original.clear();
        if self.shuffled {
            self.shuffle();
        }
    }

    pub fn current(&self) -> Option<&str> {
        self.ids.get(self.index).map(String::as_str)
    }

    /// True means load or restart the selected track. False means stop.
    pub fn advance(&mut self, automatic: bool) -> bool {
        if self.current().is_none() {
            return false;
        }
        if automatic && self.repeat == Repeat::One {
            return true;
        }
        if self.index + 1 < self.ids.len() {
            self.index += 1;
        } else if self.shuffled && self.repeat == Repeat::All {
            let last = self.ids[self.index].clone();
            self.set_shuffle(false);
            self.index = 0;
            self.set_shuffle(true);
            let mut eligible = self.ids.iter().enumerate().filter(|(_, id)| **id != last);
            let count = eligible.clone().count();
            if count > 0 {
                let n = RandomState::new().hash_one(self.ids.len()) as usize % count;
                if let Some((slot, _)) = eligible.nth(n) {
                    self.ids.swap(0, slot);
                    self.original.swap(0, slot);
                }
            }
        } else if self.repeat != Repeat::Off {
            self.index = 0;
        } else {
            return false;
        }
        true
    }

    /// The playback owner handles the elapsed-time threshold before calling this.
    pub fn previous(&mut self) -> bool {
        if self.current().is_none() {
            return false;
        }
        if self.index > 0 {
            self.index -= 1;
        } else if self.repeat == Repeat::All {
            self.index = self.ids.len() - 1;
        }
        true
    }

    /// Exclude the failed slot and examine each other slot at most once.
    /// Keep the failed selection available for retry when exhausted.
    pub fn advance_past_broken(&mut self, mut is_broken: impl FnMut(&str) -> bool) -> bool {
        if self.current().is_none() {
            return false;
        }
        let wrap = if self.repeat == Repeat::All {
            self.index
        } else {
            0
        };
        for i in (self.index + 1..self.ids.len()).chain(0..wrap) {
            if !is_broken(&self.ids[i]) {
                self.index = i;
                return true;
            }
        }
        false
    }

    pub fn set_shuffle(&mut self, enabled: bool) {
        if self.shuffled == enabled {
            return;
        }
        self.shuffled = enabled;
        if enabled {
            self.shuffle();
        } else if !self.ids.is_empty() {
            self.index = self.original[self.index];
            // Invert the permutation in place by putting each slot back home.
            for i in 0..self.ids.len() {
                while self.original[i] != i {
                    let target = self.original[i];
                    self.ids.swap(i, target);
                    self.original.swap(i, target);
                }
            }
            self.original.clear();
        }
    }

    fn shuffle(&mut self) {
        if self.ids.is_empty() {
            return;
        }
        self.original = (0..self.ids.len()).collect();
        self.original.swap(0, self.index);
        self.ids.swap(0, self.index);
        self.index = 0;
        // Fisher-Yates over the tail only. A fresh keyed hash supplies draws
        // without tying this module to the audio service or an external RNG.
        let random = RandomState::new();
        for i in (2..self.ids.len()).rev() {
            let j = 1 + random.hash_one(i) as usize % i;
            self.ids.swap(i, j);
            self.original.swap(i, j);
        }
    }

    pub fn append(&mut self, id: String) {
        if self.shuffled {
            self.original.push(self.ids.len());
        }
        self.ids.push(id);
    }

    pub fn play_next(&mut self, id: String) {
        if self.ids.is_empty() {
            self.append(id);
            return;
        }
        if self.shuffled {
            let next = self.original[self.index] + 1;
            for slot in &mut self.original {
                if *slot >= next {
                    *slot += 1;
                }
            }
            self.original.insert(self.index + 1, next);
        }
        self.ids.insert(self.index + 1, id);
    }

    pub fn remove(&mut self, index: usize) {
        if index >= self.ids.len() {
            return;
        }
        self.ids.remove(index);
        if self.shuffled {
            let removed = self.original.remove(index);
            for slot in &mut self.original {
                if *slot > removed {
                    *slot -= 1;
                }
            }
        }
        if index < self.index || self.index == self.ids.len() {
            self.index = self.index.saturating_sub(1);
        }
    }

    pub fn move_item(&mut self, from: usize, to: usize) {
        if from == to || from >= self.ids.len() || to >= self.ids.len() {
            return;
        }
        let id = self.ids.remove(from);
        self.ids.insert(to, id);
        if self.shuffled {
            let slot = self.original.remove(from);
            self.original.insert(to, slot);
        }
        if self.index == from {
            self.index = to;
        } else if from < self.index && self.index <= to {
            self.index -= 1;
        } else if to <= self.index && self.index < from {
            self.index += 1;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn queue(index: usize) -> Queue {
        let mut q = Queue::default();
        q.start(["a", "b", "c"].map(String::from).to_vec(), index);
        q
    }

    #[test]
    fn empty_queue_is_inert_until_seeded() {
        let mut q = Queue::default();
        q.set_shuffle(true);
        assert!(!q.advance(true));
        assert!(!q.previous());
        q.play_next("a".into());
        assert_eq!(q.current(), Some("a"));
        q.remove(0);
        q.append("b".into());
        assert_eq!(q.current(), Some("b"));
        assert!(q.shuffled);
    }

    #[test]
    fn off_stops_at_end_and_clamps_at_start() {
        let mut q = queue(0);
        assert!(q.previous());
        assert_eq!(q.current(), Some("a"));
        assert!(q.advance(true));
        assert!(q.advance(false));
        assert!(!q.advance(true));
        assert_eq!(q.current(), Some("c"));
    }

    #[test]
    fn repeat_one_only_replays_automatic_completion() {
        let mut q = queue(2);
        q.repeat = Repeat::One;
        assert!(q.advance(true));
        assert_eq!(q.current(), Some("c"));
        assert!(q.advance(false));
        assert!(q.previous());
        assert_eq!(q.current(), Some("a"));
    }

    #[test]
    fn shuffle_pins_current_and_restores_context() {
        let mut q = queue(1);
        q.repeat = Repeat::All;
        q.set_shuffle(true);
        assert_eq!(q.index, 0);
        assert_eq!(q.current(), Some("b"));
        let mut order = q.ids.clone();
        order.sort();
        assert_eq!(order, ["a", "b", "c"]);
        assert!(q.previous());
        assert_eq!(q.index, 2);
        let last = q.current().unwrap().to_owned();
        assert!(q.advance(true));
        assert_ne!(q.current(), Some(last.as_str()));
        let selected = q.current().unwrap().to_owned();
        q.set_shuffle(false);
        assert_eq!(q.ids, ["a", "b", "c"]);
        assert_eq!(q.current(), Some(selected.as_str()));
    }

    #[test]
    fn shuffled_start_retains_duplicate_occurrences() {
        let mut q = Queue::default();
        q.set_shuffle(true);
        q.start(["x", "y", "x"].map(String::from).to_vec(), 2);
        assert_eq!(q.current(), Some("x"));
        assert_eq!(q.ids.len(), 3);
        assert_eq!(q.index, 0);
        q.set_shuffle(false);
        assert_eq!(q.index, 2);
    }

    #[test]
    fn queue_edits_track_the_playing_occurrence() {
        let mut q = queue(1);
        q.play_next("b".into());
        q.append("d".into());
        assert_eq!(q.ids, ["a", "b", "b", "c", "d"]);
        q.move_item(0, 3);
        assert_eq!(q.index, 0);
        q.move_item(1, 0);
        assert_eq!(q.index, 1);
        q.move_item(1, 4);
        assert_eq!(q.index, 4);
        q.remove(0);
        assert_eq!(q.index, 3);
        q.remove(3);
        assert_eq!(q.current(), Some("d"));
        q.remove(99);
        q.move_item(0, 99);
        assert_eq!(q.ids, ["c", "a", "d"]);
    }

    #[test]
    fn deleting_current_selects_its_successor() {
        let mut q = queue(1);
        q.remove(1);
        assert_eq!(q.current(), Some("c"));
    }

    #[test]
    fn failed_track_recovery_is_bounded_even_when_all_are_broken() {
        let mut q = queue(1);
        q.repeat = Repeat::All;
        let mut seen = Vec::new();
        assert!(!q.advance_past_broken(|id| {
            seen.push(id.to_owned());
            true
        }));
        assert_eq!(seen, ["c", "a"]);
        assert_eq!(q.current(), Some("b"));
        assert!(q.advance_past_broken(|id| id == "c"));
        assert_eq!(q.current(), Some("a"));
        q.repeat = Repeat::One;
        assert!(q.advance_past_broken(|_| false));
        assert_eq!(q.current(), Some("b"));
    }
}

#[test]
fn next_cycle_avoids_repeating_last_track() {
    let mut q = Queue::default();
    q.start(vec!["a".into(), "b".into(), "a".into()], 2);
    q.repeat = Repeat::All;
    q.set_shuffle(true);
    let last = q.ids.iter().rposition(|x| x == "a").unwrap();
    let n = q.ids.len();
    q.move_item(last, n - 1);
    q.index = n - 1;
    assert!(q.advance(true));
    assert_ne!(q.current(), Some("a"));
}
