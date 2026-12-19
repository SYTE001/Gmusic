#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Mode {
    Strip,
    Preview,
    Compact,
    Expanded,
}
use Mode::*;
impl Mode {
    pub fn after_passive_change(self) -> Self {
        if self == Preview { Strip } else { self }
    }
    pub fn transition(self, inside: bool) -> Option<(u64, Self)> {
        match (self, inside) {
            (Strip, true) => Some((250, Preview)),
            (Preview, true) | (Compact, true) => Some((120, Expanded)),
            (Preview, false) => Some((0, Strip)),
            (Expanded, false) => Some((350, Compact)),
            (Compact, false) => Some((3000, Strip)),
            _ => None,
        }
    }
    pub fn bounds(self) -> (i32, i32, i32, i32) {
        match self {
            Strip => (60, 6, 2, 2),
            Expanded => (340, 126, 20, -40),
            _ => (145, 34, 13, -26),
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn dwell_must_survive_both_stages() {
        assert_eq!(Strip.transition(false), None);
        assert_eq!(Strip.transition(true), Some((250, Preview)));
        assert_eq!(Preview.transition(false), Some((0, Strip)));
        assert_eq!(Preview.transition(true), Some((120, Expanded)));
    }
    #[test]
    fn new_passive_visit_requires_a_full_dwell_even_during_preview() {
        let current = Preview.after_passive_change();
        assert_eq!(current.transition(true), Some((250, Preview)));
        assert_eq!(current.transition(false), None);
        assert_eq!(Strip.after_passive_change(), Strip);
    }
    #[test]
    fn hover_cancels_collapse_and_idle() {
        assert_eq!(Expanded.transition(true), None);
        assert_eq!(Expanded.transition(false), Some((350, Compact)));
        assert_eq!(Compact.transition(false), Some((3000, Strip)));
        assert_eq!(Compact.transition(true), Some((120, Expanded)));
    }
}
