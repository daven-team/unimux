//! The dock and the chat of an agent as one shape: the panel of the chat grows out of the inner side of the dock and goes back
//! into it. The page of the dock draws all of it and its window is as wide as both, open or not, so that nothing jumps; the
//! small chat is a window of its own that only lies inside. Pure, in DIP and multiples of 4, which are whole pixels at every
//! scale that is a multiple of 25 percent.

use super::life::{Shape, Spot};
use super::outline::{Outline, Seg, arc};
use super::place::Place;
use super::store::Edge;

/// The panel of the chat, and the window of the dock: the dock, the panel and room for the hairline.
pub const PANEL: (f64, f64) = (380.0, 560.0);
pub const STAGE: f64 = DOCK + PANEL.0 + RIM;
const DOCK: f64 = 56.0;
/// The corners of the dock and its curves into the edge of the screen, and those of the panel.
const CORNER: f64 = 16.0;
const PANEL_CORNER: f64 = 20.0;
const RIM: f64 = 4.0;
/// Between the panel and the ends of the free area.
pub const MARGIN: f64 = 8.0;
/// An end of a panel that opens this near to an end of the dock runs into it in one line: a smaller step has less room for its
/// curves.
const FLUSH: f64 = 32.0;
/// The window of the chat lies so far inside the panel, so its square corners are inside the round ones.
const INSET: f64 = 6.0;

/// The window of the dock around the dock itself.
#[derive(Debug, Clone, PartialEq)]
pub struct Stage {
    pub place: Place,
    /// How far down the window the dock begins, and how high it is, its curves into the edge included.
    pub strip: (f64, f64),
    /// The top and the bottom of the panel in the window.
    pub panel: (f64, f64),
}

fn down(value: f64) -> f64 {
    (value / 4.0).floor() * 4.0
}

/// The height of the panel on a screen with so much free height.
pub fn panel_height(free: f64) -> f64 {
    down((free - 2.0 * MARGIN).min(PANEL.1)).max(0.0)
}

/// The height of a panel around a page that is so high itself, at every scale: [`inside`] rounds against the page.
pub fn panel_around(page: f64) -> f64 {
    ((page + 2.0 * INSET + 2.0) / 4.0).ceil() * 4.0
}

/// The top and the bottom of a panel that opens now, from the top of the dock. `strip`: the place of the dock alone, `height`
/// high and `base` of it standing still: the panel has its middle at the middle of that part.
pub fn panel(strip: &Place, height: f64, base: f64) -> (f64, f64) {
    let scale = strip.scale;
    let top = (f64::from(strip.y) - strip.work.y) / scale;
    let free = strip.work.height / scale;
    let tall = panel_height(free);
    let wanted = down((base - tall) / 2.0);
    // From the top of the dock.
    let from = wanted.min(down(free - MARGIN - tall - top)).max(-down(top - MARGIN));
    let mut panel = (from, from + tall);
    let (st, sb) = (CORNER, height - CORNER);
    if (panel.0 - st).abs() < FLUSH {
        panel.0 = st;
    }
    if (panel.1 - sb).abs() < FLUSH {
        panel.1 = sb;
    }
    panel
}

/// The window around a dock `height` high and a [`panel`] of it. An end of the panel that lies near an end of the dock has
/// smaller curves there: a panel that is open never moves because the dock gets longer or shorter.
pub fn stage(strip: &Place, height: f64, panel: (f64, f64)) -> Stage {
    let above = (RIM - panel.0).max(0.0);
    let stage = Stage { place: strip.clone(), strip: (above, height), panel: (panel.0 + above, panel.1 + above) };
    stage.moved(strip)
}

impl Stage {
    pub fn height(&self) -> f64 {
        (self.strip.0 + self.strip.1).max(self.panel.1 + RIM)
    }

    /// The same around the dock at another place.
    pub fn moved(&self, strip: &Place) -> Stage {
        let pixels = |v: f64| (v * strip.scale).round() as i32;
        let place = Place { y: strip.y - pixels(self.strip.0), height: pixels(self.height()), ..strip.clone() };
        Stage { place, ..self.clone() }
    }

    /// The panel of the dock at its edge, or with the panel of the chat beside it.
    fn outline(&self, is_open: bool, edge: Edge) -> Outline {
        let (top, height) = self.strip;
        outline((STAGE, self.height()), (top, top + height), is_open.then_some(self.panel), edge)
    }

    /// A shape of the dock alone, `whole` when all of it is out, in this window.
    pub fn widen(&self, shape: Shape, is_whole: bool, is_open: bool, edge: Edge) -> Shape {
        let Shape { outline, spot: [x, y, width, height] } = shape;
        let also = outline.also.clone().map(|also| Box::new(also.moved(self.strip.0, self.height())));
        let outline = match is_whole {
            true => Outline { also: also.filter(|_| !is_open), ..self.outline(is_open, edge) },
            false => outline.moved(self.strip.0, self.height()),
        };
        Shape { outline, spot: [x, y + self.strip.0, width, height] }
    }

    /// The whole panel of the chat in the window.
    pub fn chat(&self, edge: Edge) -> Spot {
        let x = if edge == Edge::Left { DOCK } else { STAGE - DOCK - PANEL.0 };
        [x, self.panel.0, PANEL.0, self.panel.1 - self.panel.0]
    }
}

/// The window of a chat inside its panel `spot` of the window at `place`: `x, y, width, height` in pixels.
pub fn inside(place: &Place, [x, y, width, height]: Spot) -> [i32; 4] {
    let inset = (INSET * place.scale).ceil();
    let from = |at: i32, v: f64| at + (v * place.scale + inset).ceil() as i32;
    let long = |v: f64| ((v * place.scale).floor() - 2.0 * inset).max(1.0) as i32;
    [from(place.x, x), from(place.y, y), long(width), long(height)]
}

/// The outline of a dock from `top` to `bottom`, with a panel or without one: always eight corners in the same order, so the
/// page can go from one to the other.
fn outline((width, height): (f64, f64), (top, bottom): (f64, f64), panel: Option<(f64, f64)>, edge: Edge) -> Outline {
    let (r, l) = (width, width - DOCK);
    let (st, sb) = (top + CORNER, bottom - CORNER);
    let (pl, pt, pb, round) = match panel {
        Some((pt, pb)) => (l - PANEL.0, pt, pb, PANEL_CORNER),
        None => (l, st + CORNER, sb - CORNER, 0.0),
    };
    let corners = [
        (r, st, CORNER),
        (l, st, CORNER),
        (l, pt, round),
        (pl, pt, round),
        (pl, pb, round),
        (l, pb, round),
        (l, sb, CORNER),
        (r, sb, CORNER),
    ];
    let right =
        Outline { width, height, start: (r, top), segs: rounded((r, top), &corners, (r, bottom)), open_end: true, also: None };
    match edge {
        Edge::Right => right,
        Edge::Left => right.mirrored(),
    }
}

/// A line around `corners`, each with its radius: for every corner one line to it and one curve around it, also where they are
/// of no length. A side too short for both of its curves is divided between them as their radii are.
fn rounded(start: (f64, f64), corners: &[(f64, f64, f64)], end: (f64, f64)) -> Vec<Seg> {
    let mut points = vec![(start.0, start.1, 0.0)];
    points.extend_from_slice(corners);
    points.push((end.0, end.1, 0.0));
    let mut segs = Vec::new();
    for three in points.windows(3) {
        let [before, (x, y, wanted), after] = [three[0], three[1], three[2]];
        // How long the side is, and which way it goes from the corner.
        let side = |(sx, sy, _): (f64, f64, f64)| {
            let long = (sx - x).hypot(sy - y);
            (long, if long > 0.0 { ((sx - x) / long, (sy - y) / long) } else { (0.0, 0.0) })
        };
        let (into, out) = (side(before), side(after));
        let share = |(long, _): (f64, _), other: f64| if wanted > 0.0 { long * wanted / (wanted + other) } else { 0.0 };
        let radius = wanted.min(share(into, before.2)).min(share(out, after.2));
        let on = |(_, (ux, uy)): (f64, (f64, f64)), far: f64| (x + ux * far, y + uy * far);
        let near = arc(radius);
        let (from, a, b, to) = (on(into, radius), on(into, near), on(out, near), on(out, radius));
        segs.push(Seg::Line(from.0, from.1));
        segs.push(Seg::Curve([a.0, a.1, b.0, b.1, to.0, to.1]));
    }
    segs.push(Seg::Line(end.0, end.1));
    segs
}

#[cfg(test)]
#[path = "joined_tests.rs"]
mod tests;
