//! What the windows of the dock and the island are cut to. A window that gets smaller keeps its old region for the way back, so
//! that the page can be seen to draw it; every other shape is there at once. Pure, with the clock of the caller.

use std::collections::HashMap;
use std::sync::Arc;

use super::life::{Kind, Shape, Sight};
use super::place::Place;

/// As long as the pages take to draw the way back (`--dur-base`), and a moment.
pub const BACK_MS: i64 = 200;

/// The rectangles of a region (left, top, right, bottom) in pixels.
pub type Rects = Arc<Vec<[i32; 4]>>;

/// The region of a window, kept because it takes some milliseconds to make.
#[derive(Clone)]
struct Region {
    place: Place,
    shape: Shape,
    has_chat: bool,
    rects: Rects,
}

struct Cut {
    at: i64,
    /// What one sees until then.
    from: Region,
    to: Rects,
}

#[derive(Default)]
pub struct Cuts {
    /// What was asked for last.
    asked: HashMap<Kind, Region>,
    waiting: HashMap<Kind, Cut>,
}

/// Whether the page draws the way from the one to the other inside the region of the first: a chat goes back into it, or a card
/// of the island. The dock is there at once when it only has fewer seats.
fn shrinks(kind: Kind, from: &Region, to: &Region) -> bool {
    if from.place != to.place || to.has_chat {
        return false;
    }
    match kind {
        Kind::Dock => from.has_chat,
        Kind::Island(_) => {
            let ([_, _, width, height], [.., wide, high]) = (to.shape.spot, from.shape.spot);
            from.shape.spot != to.shape.spot && width <= wide && height <= high
        }
    }
}

impl Cuts {
    /// The region for the window now. A smaller one may follow by itself ([`Cuts::take`]).
    pub fn show(&mut self, kind: Kind, sight: &Sight, now: i64) -> Rects {
        let scale = sight.place.scale;
        let before = self.asked.remove(&kind);
        let known = before.as_ref().filter(|old| old.shape == sight.shape && old.place.scale == scale);
        let rects = known.map_or_else(|| Arc::new(sight.shape.outline.region(scale).rects()), |old| old.rects.clone());
        let next = Region { place: sight.place.clone(), shape: sight.shape.clone(), has_chat: sight.chat.is_some(), rects };
        self.asked.insert(kind, next.clone());
        // On its way back the page may say how large it is: what one sees counts then, not what was asked for a moment ago.
        let (from, at) = match self.waiting.remove(&kind) {
            Some(cut) => (Some(cut.from), cut.at),
            None => (before, now + BACK_MS),
        };
        let Some(from) = from.filter(|from| shrinks(kind, from, &next)) else { return next.rects };
        // The line at the edge lies over the pill it was, and is there from the beginning.
        let is_beside = kind.is_island() && next.shape.spot[1] < from.shape.spot[1];
        let seen = if is_beside { Arc::new([&from.rects[..], &next.rects[..]].concat()) } else { from.rects.clone() };
        self.waiting.insert(kind, Cut { at, from, to: next.rects });
        seen
    }

    /// The window is out of sight or gone: the next time it comes with its own shape.
    pub fn gone(&mut self, kind: Kind) {
        self.asked.remove(&kind);
        self.waiting.remove(&kind);
    }

    pub fn due(&self) -> Option<i64> {
        self.waiting.values().map(|cut| cut.at).min()
    }

    /// The windows whose way back is over, and their regions.
    pub fn take(&mut self, now: i64) -> Vec<(Kind, Rects)> {
        let is_over = |kind: &Kind| self.waiting.get(kind).is_some_and(|cut| cut.at <= now);
        let over: Vec<Kind> = Kind::ALL.into_iter().filter(is_over).collect();
        over.into_iter().filter_map(|kind| Some((kind, self.waiting.remove(&kind)?.to))).collect()
    }
}

#[cfg(test)]
mod tests {
    use serde_json::Value;
    use unimux_platform::screen::{Monitor, Rect};

    use super::super::life::Spot;
    use super::super::{outline, place};
    use super::*;

    const DOCK: Spot = [384.0, 16.0, 56.0, 200.0];
    const PANEL: Spot = [20.0, 8.0, 400.0, 560.0];
    const PILL: Spot = [160.0, 8.0, 120.0, 32.0];
    const WIDE_PILL: Spot = [100.0, 8.0, 240.0, 32.0];

    fn sight(spot: Spot, chat: Option<Spot>) -> Sight {
        let bounds = Rect::new(0.0, 0.0, 1920.0, 1080.0);
        let screen = Monitor { name: "A".into(), bounds, work_area: bounds, scale: 1.0, primary: true };
        // The dock has another outline with a chat, and the spot of the dock alone.
        let drawn = chat.filter(|_| spot == DOCK).unwrap_or(spot);
        Sight {
            place: place::island(&screen, (440.0, 576.0)),
            shape: Shape { outline: outline::boxed((440.0, 576.0), drawn, 16.0), spot },
            strip: (0.0, 576.0),
            chat,
            post: Value::Null,
        }
    }
    fn whole(sight: &Sight) -> Rects {
        Arc::new(sight.shape.outline.region(1.0).rects())
    }

    /// Cut at once, the window would show nothing of the panel on its way back.
    #[test]
    fn a_window_that_gets_smaller_is_cut_when_the_way_back_is_drawn() {
        for (kind, open, closed) in [
            (Kind::Dock, sight(DOCK, Some(PANEL)), sight(DOCK, None)),
            (Kind::Island(0), sight(PANEL, Some(PANEL)), sight(PILL, None)),
            (Kind::Island(0), sight(PANEL, None), sight(PILL, None)),
        ] {
            let mut cuts = Cuts::default();
            assert_eq!((cuts.show(kind, &open, 0), cuts.due()), (whole(&open), None));
            assert_eq!((cuts.show(kind, &closed, 1_000), cuts.due()), (whole(&open), Some(1_200)), "{kind:?}");
            assert!(cuts.take(1_199).is_empty());
            assert_eq!(cuts.take(1_200), [(kind, whole(&closed))]);
            assert_eq!((cuts.show(kind, &closed, 1_300), cuts.due()), (whole(&closed), None));
        }
        // A face that goes is gone at once, and what grows is there at once.
        let fewer = sight([384.0, 16.0, 56.0, 152.0], None);
        for (kind, one, other) in [
            (Kind::Dock, sight(DOCK, None), fewer),
            (Kind::Dock, sight(DOCK, None), sight(DOCK, Some(PANEL))),
            (Kind::Island(0), sight(PILL, None), sight(PANEL, Some(PANEL))),
        ] {
            let mut cuts = Cuts::default();
            cuts.show(kind, &one, 0);
            assert_eq!((cuts.show(kind, &other, 10), cuts.due()), (whole(&other), None));
        }
    }

    /// The page measures its pill as soon as it has it, long before the panel is back.
    #[test]
    fn the_size_of_the_pill_does_not_end_the_way_back() {
        let mut cuts = Cuts::default();
        let (open, wide) = (sight(PANEL, Some(PANEL)), sight(WIDE_PILL, None));
        cuts.show(Kind::Island(0), &open, 0);
        cuts.show(Kind::Island(0), &sight(PILL, None), 1_000);
        assert_eq!((cuts.show(Kind::Island(0), &wide, 1_016), cuts.due()), (whole(&open), Some(1_200)));
        assert_eq!(cuts.take(1_200), [(Kind::Island(0), whole(&wide))]);
        // Opened again on the way, it is whole and stays so.
        cuts.show(Kind::Island(0), &open, 2_000);
        cuts.show(Kind::Island(0), &wide, 3_000);
        assert_eq!((cuts.show(Kind::Island(0), &open, 3_050), cuts.due()), (whole(&open), None));
    }

    #[test]
    fn a_window_that_was_away_comes_back_in_its_own_shape() {
        let mut cuts = Cuts::default();
        cuts.show(Kind::Island(0), &sight(PANEL, Some(PANEL)), 0);
        cuts.show(Kind::Island(0), &sight(PILL, None), 1_000);
        cuts.gone(Kind::Island(0));
        assert_eq!(cuts.due(), None);
        assert_eq!((cuts.show(Kind::Island(0), &sight(PILL, None), 1_050), cuts.due()), (whole(&sight(PILL, None)), None));
    }
}
