//! The outlines of the dock and the island, once, for both users of them: the page gets the path as SVG, the window gets the
//! region cut from the same path. All sizes are in DIP and multiples of 4, so they are whole pixels at 100, 125 and 150
//! percent.

use super::store::Edge;

/// How much of a quarter circle a cubic curve has to reach out to follow it.
const ROUND: f64 = 0.552_284_75;
/// Lines of samples per pixel row. The covered part of a row is exact along x.
const ROWS_PER_PIXEL: usize = 16;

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
}

/// The dock: `corner` rounds the two corners towards the desktop, `ear` is the inner curve at both ends that lets the shape
/// grow out of the edge.
pub fn dock(width: f64, height: f64, corner: f64, ear: f64, edge: Edge) -> Outline {
    let (w, h, c, e) = (width, height, corner, ear);
    let (kc, ke) = (c * (1.0 - ROUND), e * ROUND);
    let right = Outline {
        width,
        height,
        start: (w, 0.0),
        segs: vec![
            Seg::Curve([w, ke, w - e + ke, e, w - e, e]),
            Seg::Line(c, e),
            Seg::Curve([kc, e, 0.0, e + kc, 0.0, e + c]),
            Seg::Line(0.0, h - e - c),
            Seg::Curve([0.0, h - e - kc, kc, h - e, c, h - e]),
            Seg::Line(w - e, h - e),
            Seg::Curve([w - e + ke, h - e, w, h - ke, w, h]),
        ],
        open_end: true,
    };
    match edge {
        Edge::Right => right,
        Edge::Left => right.mirrored(),
    }
}

/// A rounded box `x, y, width, height` in a window of this size: the island, and the handle of a dock behind the edge.
pub fn boxed((width, height): (f64, f64), [x, y, w, h]: [f64; 4], corner: f64) -> Outline {
    let (l, r, t, b) = (x, x + w, y, y + h);
    let k = corner * (1.0 - ROUND);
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
    }
}

impl Outline {
    fn mirrored(self) -> Outline {
        let turn = |x: f64| self.width - x;
        let segs = self.segs.iter().map(|seg| match *seg {
            Seg::Line(x, y) => Seg::Line(turn(x), y),
            Seg::Curve([x1, y1, x2, y2, x, y]) => Seg::Curve([turn(x1), y1, turn(x2), y2, turn(x), y]),
        });
        Outline { segs: segs.collect(), start: (turn(self.start.0), self.start.1), ..self }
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
        let mut mask = Mask::new(w, h);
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
    fn has(&self, x: i32, y: i32) -> bool {
        x >= 0 && y >= 0 && (x as usize) < self.w && (y as usize) < self.h && self.bits[y as usize * self.w + x as usize]
    }
    #[cfg(test)]
    fn count(&self) -> usize {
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
mod tests {
    use super::*;

    impl Mask {
        /// How far the middle of a pixel is from the nearest touched pixel, in pixels (0 inside).
        fn distance(&self, x: i32, y: i32, limit: i32) -> f64 {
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

    const SCALES: [f64; 5] = [1.0, 1.25, 1.5, 1.75, 2.0];

    #[test]
    fn the_region_covers_the_shape_and_at_most_two_pixels_more() {
        for scale in SCALES {
            for shape in [
                dock(56.0, 304.0, 16.0, 16.0, Edge::Right),
                dock(56.0, 304.0, 16.0, 16.0, Edge::Left),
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
        let region = dock(56.0, 304.0, 16.0, 16.0, Edge::Right).region(1.25);
        let area: i32 = region.rects().iter().map(|r| (r[2] - r[0]) * (r[3] - r[1])).sum();
        assert_eq!(area as usize, region.count());
        assert!(region.rects().iter().all(|r| region.has(r[0], r[1]) && region.has(r[2] - 1, r[3] - 1)));
    }

    #[test]
    fn the_dock_leaves_the_corners_of_its_window_to_the_desktop() {
        let shape = dock(56.0, 304.0, 16.0, 16.0, Edge::Right);
        let region = shape.region(1.0);
        assert!(!region.has(0, 0) && !region.has(30, 5) && !region.has(0, 303));
        assert!(region.has(55, 0) && region.has(0, 150) && region.has(55, 303));
    }

    #[test]
    fn at_the_left_edge_it_is_the_mirror_of_the_right_one() {
        let of = |edge| dock(56.0, 304.0, 16.0, 16.0, edge).region(1.25);
        let (left, right) = (of(Edge::Left), of(Edge::Right));
        assert_eq!(left.count(), right.count());
        assert!(left.has(0, 0) && !left.has(left.w as i32 - 1, 0) && left.has(left.w as i32 - 1, left.h as i32 / 2));
    }
}
