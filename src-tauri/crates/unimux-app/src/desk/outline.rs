//! The outlines of the dock and the island, once, for both users of them: the page gets the path as SVG, the window gets the
//! region cut from the same path. All sizes are in DIP and multiples of 4, so they are whole pixels at 100, 125 and 150
//! percent.

use super::store::Edge;

/// How much of a quarter circle a cubic curve has to reach out to follow it.
const ROUND: f64 = 0.552_284_75;
/// Lines of samples per pixel row. The covered part of a row is exact along x.
const ROWS_PER_PIXEL: usize = 16;

/// How far the handles of the curve around a corner of this radius are from the corner.
pub fn arc(radius: f64) -> f64 {
    radius * (1.0 - ROUND)
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Seg {
    Line(f64, f64),
    Curve([f64; 6]),
}

/// A closed shape: it starts at `start` and ends there again.
#[derive(Clone, Debug, PartialEq)]
pub struct Outline {
    pub width: f64,
    pub height: f64,
    pub start: (f64, f64),
    pub segs: Vec<Seg>,
    /// The last line runs along the edge of the screen and gets no hairline.
    pub open_end: bool,
    /// A second shape in the same window that does not touch this one. The page draws it itself.
    pub also: Option<Box<Outline>>,
}

/// A panel that grows out of the edge of the screen, in a window of `size`: `depth` wide and from `top` to `bottom`, the inner
/// curves (`ear`) at both ends included. `corner` rounds the two corners towards the desktop.
pub fn dock(size: (f64, f64), depth: f64, (top, bottom): (f64, f64), corner: f64, ear: f64, edge: Edge) -> Outline {
    let (r, l, c, e) = (size.0, size.0 - depth, corner, ear);
    let (kc, ke) = (arc(c), e * ROUND);
    let right = Outline {
        width: size.0,
        height: size.1,
        start: (r, top),
        segs: vec![
            Seg::Curve([r, top + ke, r - e + ke, top + e, r - e, top + e]),
            Seg::Line(l + c, top + e),
            Seg::Curve([l + kc, top + e, l, top + e + kc, l, top + e + c]),
            Seg::Line(l, bottom - e - c),
            Seg::Curve([l, bottom - e - kc, l + kc, bottom - e, l + c, bottom - e]),
            Seg::Line(r - e, bottom - e),
            Seg::Curve([r - e + ke, bottom - e, r, bottom - ke, r, bottom]),
        ],
        open_end: true,
        also: None,
    };
    match edge {
        Edge::Right => right,
        Edge::Left => right.mirrored(),
    }
}

/// A rounded box `x, y, width, height` in a window of this size: the island, and the handle of a dock behind the edge.
pub fn boxed((width, height): (f64, f64), [x, y, w, h]: [f64; 4], corner: f64) -> Outline {
    let (l, r, t, b) = (x, x + w, y, y + h);
    let k = arc(corner);
    Outline {
        width,
        height,
        start: (l + corner, t),
        segs: vec![
            Seg::Line(r - corner, t),
            Seg::Curve([r - k, t, r, t + k, r, t + corner]),
            Seg::Line(r, b - corner),
            Seg::Curve([r, b - k, r - k, b, r - corner, b]),
            Seg::Line(l + corner, b),
            Seg::Curve([l + k, b, l, b - k, l, b - corner]),
            Seg::Line(l, t + corner),
            Seg::Curve([l, t + k, l + k, t, l + corner, t]),
        ],
        open_end: false,
        also: None,
    }
}

impl Outline {
    pub fn with(self, other: Outline) -> Outline {
        Outline { also: Some(Box::new(other)), ..self }
    }

    fn turned(self, turn: impl Fn(f64, f64) -> (f64, f64)) -> Outline {
        let segs = self.segs.iter().map(|seg| match *seg {
            Seg::Line(x, y) => {
                let (x, y) = turn(x, y);
                Seg::Line(x, y)
            }
            Seg::Curve([x1, y1, x2, y2, x, y]) => {
                let ((x1, y1), (x2, y2), (x, y)) = (turn(x1, y1), turn(x2, y2), turn(x, y));
                Seg::Curve([x1, y1, x2, y2, x, y])
            }
        });
        Outline { segs: segs.collect(), start: turn(self.start.0, self.start.1), ..self }
    }

    /// At the other edge of its window.
    pub fn mirrored(self) -> Outline {
        let width = self.width;
        self.turned(|x, y| (width - x, y))
    }

    /// The same lower in a window of another height.
    pub fn moved(self, down: f64, height: f64) -> Outline {
        Outline { height, ..self.turned(|x, y| (x, y + down)) }
    }

    pub fn svg(&self) -> String {
        let mut d = format!("M{} {}", self.start.0, self.start.1);
        for s in &self.segs {
            match s {
                Seg::Line(x, y) => d.push_str(&format!("L{x} {y}")),
                Seg::Curve(c) => d.push_str(&format!("C{} {} {} {} {} {}", c[0], c[1], c[2], c[3], c[4], c[5])),
            }
        }
        if !self.open_end {
            d.push('Z');
        }
        d
    }

    /// The outline in pixels as a polygon whose sides miss the curve by far less than a pixel.
    pub fn polygon(&self, scale: f64) -> Vec<(f64, f64)> {
        const STEPS: usize = 48;
        let mut at = self.start;
        let mut out = vec![at];
        for s in &self.segs {
            match *s {
                Seg::Line(x, y) => at = (x, y),
                Seg::Curve([x1, y1, x2, y2, x, y]) => {
                    for i in 1..STEPS {
                        let t = i as f64 / STEPS as f64;
                        let u = 1.0 - t;
                        let mix = |a: f64, b: f64, c: f64, d: f64| {
                            u * u * u * a + 3.0 * u * u * t * b + 3.0 * u * t * t * c + t * t * t * d
                        };
                        out.push((mix(at.0, x1, x2, x), mix(at.1, y1, y2, y)));
                    }
                    at = (x, y);
                }
            }
            out.push(at);
        }
        out.into_iter().map(|(x, y)| (x * scale, y * scale)).collect()
    }

    pub fn pixels(&self, scale: f64) -> (usize, usize) {
        ((self.width * scale).round() as usize, (self.height * scale).round() as usize)
    }

    /// The pixels the shape touches at all.
    pub fn touched(&self, scale: f64) -> Mask {
        let (w, h) = self.pixels(scale);
        let poly = self.polygon(scale);
        let mut mask = self.also.as_ref().map_or_else(|| Mask::new(w, h), |also| also.touched(scale));
        for row in 0..h * ROWS_PER_PIXEL {
            let y = (row as f64 + 0.5) / ROWS_PER_PIXEL as f64;
            let mut xs: Vec<f64> = (0..poly.len())
                .filter_map(|i| {
                    let (a, b) = (poly[i], poly[(i + 1) % poly.len()]);
                    ((a.1 <= y) != (b.1 <= y)).then(|| a.0 + (y - a.1) / (b.1 - a.1) * (b.0 - a.0))
                })
                .collect();
            xs.sort_by(f64::total_cmp);
            for pair in xs.as_chunks::<2>().0 {
                if pair[1] - pair[0] < 1e-6 {
                    continue;
                }
                let from = (pair[0] + 1e-6).floor().max(0.0) as usize;
                let to = ((pair[1] - 1e-6).ceil().max(0.0) as usize).min(w);
                for x in from..to {
                    mask.set(x, row / ROWS_PER_PIXEL);
                }
            }
        }
        mask
    }

    /// The region of the window: what the shape touches and one pixel around it, so the smooth edge of the page is never cut.
    pub fn region(&self, scale: f64) -> Mask {
        self.touched(scale).grown()
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Mask {
    pub w: usize,
    pub h: usize,
    bits: Vec<bool>,
}

impl Mask {
    fn new(w: usize, h: usize) -> Mask {
        Mask { w, h, bits: vec![false; w * h] }
    }
    fn set(&mut self, x: usize, y: usize) {
        self.bits[y * self.w + x] = true;
    }
    pub fn has(&self, x: i32, y: i32) -> bool {
        x >= 0 && y >= 0 && (x as usize) < self.w && (y as usize) < self.h && self.bits[y as usize * self.w + x as usize]
    }
    #[cfg(test)]
    pub fn count(&self) -> usize {
        self.bits.iter().filter(|b| **b).count()
    }
    fn grown(&self) -> Mask {
        let mut out = Mask::new(self.w, self.h);
        for y in 0..self.h {
            for x in 0..self.w {
                let (px, py) = (x as i32, y as i32);
                if (-1..=1).any(|dy| (-1..=1).any(|dx| self.has(px + dx, py + dy))) {
                    out.set(x, y);
                }
            }
        }
        out
    }
    /// The mask as rows of rectangles (left, top, right, bottom), equal rows joined.
    pub fn rects(&self) -> Vec<[i32; 4]> {
        let mut out: Vec<[i32; 4]> = Vec::new();
        let mut open: Vec<[i32; 4]> = Vec::new();
        for y in 0..self.h {
            let mut runs = Vec::new();
            let mut x = 0;
            while x < self.w {
                if self.bits[y * self.w + x] {
                    let from = x;
                    while x < self.w && self.bits[y * self.w + x] {
                        x += 1;
                    }
                    runs.push([from as i32, y as i32, x as i32, y as i32 + 1]);
                } else {
                    x += 1;
                }
            }
            let same = open.len() == runs.len() && open.iter().zip(&runs).all(|(a, b)| a[0] == b[0] && a[2] == b[2]);
            if same {
                open.iter_mut().for_each(|r| r[3] += 1);
            } else {
                out.append(&mut open);
                open = runs;
            }
        }
        out.append(&mut open);
        out
    }
}

#[cfg(test)]
impl Mask {
    pub fn beyond(&self, touched: &Mask, limit: f64) -> usize {
        let far = |x: i32, y: i32| self.has(x, y) && touched.distance(x, y, 3) > limit;
        (0..self.h as i32).map(|y| (0..self.w as i32).filter(|x| far(*x, y)).count()).sum()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    impl Mask {
        /// How far the middle of a pixel is from the nearest touched pixel, in pixels (0 inside).
        pub fn distance(&self, x: i32, y: i32, limit: i32) -> f64 {
            let mut best = f64::MAX;
            for dy in -limit..=limit {
                for dx in -limit..=limit {
                    if self.has(x + dx, y + dy) {
                        best = best.min(f64::from(dx * dx + dy * dy).sqrt());
                    }
                }
            }
            best
        }
    }

    fn whole(edge: Edge) -> Outline {
        dock((56.0, 304.0), 56.0, (0.0, 304.0), 16.0, 16.0, edge)
    }
    /// One face that looks out of a dock behind the edge.
    fn tab(edge: Edge) -> Outline {
        dock((56.0, 304.0), 32.0, (72.0, 160.0), 16.0, 16.0, edge)
    }

    const SCALES: [f64; 5] = [1.0, 1.25, 1.5, 1.75, 2.0];

    #[test]
    fn the_region_covers_the_shape_and_at_most_two_pixels_more() {
        for scale in SCALES {
            for shape in [
                whole(Edge::Right),
                whole(Edge::Left),
                tab(Edge::Right),
                dock((280.0, 304.0), 56.0, (0.0, 304.0), 16.0, 16.0, Edge::Right).with(boxed(
                    (280.0, 304.0),
                    [0.0, 114.0, 216.0, 76.0],
                    16.0,
                )),
                boxed((440.0, 380.0), [160.0, 8.0, 120.0, 32.0], 16.0),
            ] {
                let touched = shape.touched(scale);
                let region = shape.region(scale);
                for y in 0..region.h as i32 {
                    for x in 0..region.w as i32 {
                        assert!(!touched.has(x, y) || region.has(x, y));
                        assert!(!region.has(x, y) || touched.distance(x, y, 3) <= 2.0, "{scale} {x},{y}");
                    }
                }
            }
        }
    }

    #[test]
    fn the_rectangles_are_the_mask() {
        let region = whole(Edge::Right).region(1.25);
        let area: i32 = region.rects().iter().map(|r| (r[2] - r[0]) * (r[3] - r[1])).sum();
        assert_eq!(area as usize, region.count());
        assert!(region.rects().iter().all(|r| region.has(r[0], r[1]) && region.has(r[2] - 1, r[3] - 1)));
    }

    #[test]
    fn the_dock_leaves_the_corners_of_its_window_to_the_desktop() {
        let shape = whole(Edge::Right);
        let region = shape.region(1.0);
        assert!(!region.has(0, 0) && !region.has(30, 5) && !region.has(0, 303));
        assert!(region.has(55, 0) && region.has(0, 150) && region.has(55, 303));
    }

    #[test]
    fn a_face_that_looks_out_takes_only_its_own_place() {
        let (right, left) = (tab(Edge::Right).region(1.0), tab(Edge::Left).region(1.0));
        assert!(right.has(30, 116) && right.has(55, 73) && !right.has(20, 116) && !right.has(55, 60) && !right.has(55, 170));
        assert!(left.has(25, 116) && !left.has(36, 116));
        // At its edge the line of the page is as straight as that of the whole dock.
        assert!(tab(Edge::Right).svg().starts_with("M56 72C") && tab(Edge::Left).svg().starts_with("M0 72C"));
    }

    #[test]
    fn a_note_beside_the_dock_is_a_shape_of_its_own() {
        let note = boxed((280.0, 304.0), [0.0, 114.0, 216.0, 76.0], 16.0);
        let both = dock((280.0, 304.0), 56.0, (0.0, 304.0), 16.0, 16.0, Edge::Right).with(note);
        let region = both.region(1.0);
        assert!(region.has(100, 150) && region.has(270, 20) && !region.has(220, 150) && !region.has(100, 20));
        assert_eq!(both.svg().matches('M').count(), 1, "the page draws it, so the dock never changes its shape for it");
    }

    #[test]
    fn at_the_left_edge_it_is_the_mirror_of_the_right_one() {
        let of = |edge| whole(edge).region(1.25);
        let (left, right) = (of(Edge::Left), of(Edge::Right));
        assert_eq!(left.count(), right.count());
        assert!(left.has(0, 0) && !left.has(left.w as i32 - 1, 0) && left.has(left.w as i32 - 1, left.h as i32 / 2));
    }
}
