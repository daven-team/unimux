//! Where the windows on the desktop go, without any call of the system: screens, the taskbar, scale factors, the edge of the
//! dock, and whether another window lies on their place. All values are physical pixels unless they say DIP.

use unimux_platform::screen::{Monitor, Rect};

use super::store::{DockChoice, Edge};

/// A window on the desktop: its place and the scale of its screen.
#[derive(Debug, Clone, PartialEq)]
pub struct Place {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
    pub scale: f64,
    /// The whole screen it is on.
    pub screen: Rect,
}

impl Place {
    fn rect(&self) -> Rect {
        Rect::new(f64::from(self.x), f64::from(self.y), f64::from(self.width), f64::from(self.height))
    }
}

/// Without a screen (a locked remote session) there is no place.
fn primary(monitors: &[Monitor]) -> Option<&Monitor> {
    monitors.iter().find(|m| m.primary).or_else(|| monitors.first())
}

fn pixels(dip: f64, scale: f64) -> i32 {
    (dip * scale).round() as i32
}

/// The dock at the edge of the free area of its screen. The screen the user chose may be unplugged: until it is back the
/// dock is on the main one.
pub fn dock(monitors: &[Monitor], choice: &DockChoice, (width, height): (f64, f64)) -> Option<Place> {
    let chosen = choice.screen.as_deref().and_then(|name| monitors.iter().find(|m| m.name == name));
    let monitor = chosen.or_else(|| primary(monitors))?;
    let (work, scale) = (monitor.work_area, monitor.scale);
    let (width, height) = (pixels(width, scale), pixels(height, scale).min(work.height as i32));
    let x = match choice.edge {
        Edge::Left => work.x as i32,
        Edge::Right => work.right() as i32 - width,
    };
    let y = work.y as i32 + ((work.height - f64::from(height)) * choice.offset.clamp(0.0, 1.0)).round() as i32;
    Some(Place { x, y, width, height, scale, screen: monitor.bounds })
}

/// The island at the top of the free area of the main screen.
pub fn island(monitors: &[Monitor], (width, height): (f64, f64)) -> Option<Place> {
    let monitor = primary(monitors)?;
    let (work, scale) = (monitor.work_area, monitor.scale);
    let (width, height) = (pixels(width, scale).min(work.width as i32), pixels(height, scale).min(work.height as i32));
    let x = work.x as i32 + ((work.width - f64::from(width)) / 2.0).round() as i32;
    Some(Place { x, y: work.y as i32, width, height, scale, screen: monitor.bounds })
}

/// A window of any program that the user could see: visible, not minimized, not on another virtual desktop.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Seen {
    pub rect: Rect,
    /// It has a caption that takes part in maximizing, and is maximized now.
    pub maximized: bool,
}

fn touch(a: &Rect, b: &Rect) -> bool {
    a.x < b.right() && b.x < a.right() && a.y < b.bottom() && b.y < a.bottom()
}

/// Whether a window lies on `spot` of the place (`x, y, width, height` in it: the panel, not the whole window around it).
pub fn covered(place: &Place, spot: [f64; 4], windows: &[Seen]) -> bool {
    let [x, y, width, height] = spot.map(|v| v * place.scale);
    let at = Rect::new(f64::from(place.x) + x, f64::from(place.y) + y, width, height);
    windows.iter().any(|w| touch(&w.rect, &at))
}

/// Whether the window in front has the whole screen of the place: a film, a game, a presentation. A maximized window leaves
/// the taskbar free, or covers a screen without one, and is no full screen.
pub fn full_screen(place: &Place, front: Option<&Seen>) -> bool {
    front.is_some_and(|front| {
        let (window, screen) = (&front.rect, &place.screen);
        !front.maximized
            && window.x <= screen.x
            && window.y <= screen.y
            && window.right() >= screen.right()
            && window.bottom() >= screen.bottom()
            && touch(window, &place.rect())
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const SIZE: (f64, f64) = (56.0, 276.0);

    fn monitor(name: &str, bounds: [f64; 4], work: [f64; 4], scale: f64) -> Monitor {
        let rect = |[x, y, w, h]: [f64; 4]| Rect::new(x, y, w, h);
        Monitor { name: name.into(), bounds: rect(bounds), work_area: rect(work), scale, primary: name == "A" }
    }
    /// The main one with the taskbar at the bottom, a second one to its left with another scale.
    fn two(scale: f64) -> Vec<Monitor> {
        vec![
            monitor("B", [-2560.0, -200.0, 2560.0, 1440.0], [-2560.0, -200.0, 2560.0, 1440.0], 1.0),
            monitor("A", [0.0, 0.0, 1920.0, 1080.0], [0.0, 0.0, 1920.0, 1032.0], scale),
        ]
    }
    fn chosen(screen: Option<&str>, edge: Edge, offset: f64) -> DockChoice {
        DockChoice { screen: screen.map(str::to_string), edge, offset, ..DockChoice::default() }
    }
    fn at(place: Option<Place>) -> [i32; 4] {
        let p = place.unwrap();
        [p.x, p.y, p.width, p.height]
    }

    #[test]
    fn the_dock_is_in_the_middle_of_the_right_edge_at_every_scale() {
        let choice = DockChoice::default();
        for (scale, want) in [(1.0, [1864, 378, 56, 276]), (1.25, [1850, 344, 70, 345]), (2.0, [1808, 240, 112, 552])] {
            assert_eq!(at(dock(&two(scale), &choice, SIZE)), want, "{scale}");
        }
    }

    #[test]
    fn a_taskbar_at_the_side_or_on_top_moves_it_in() {
        let left = [monitor("A", [0.0, 0.0, 1920.0, 1080.0], [62.0, 0.0, 1858.0, 1080.0], 1.0)];
        assert_eq!(at(dock(&left, &chosen(None, Edge::Left, 0.0), SIZE)), [62, 0, 56, 276]);
        assert_eq!(at(island(&left, (440.0, 380.0))), [771, 0, 440, 380]);
        let top = [monitor("A", [0.0, 0.0, 1920.0, 1080.0], [0.0, 48.0, 1920.0, 1032.0], 1.0)];
        assert_eq!(at(dock(&top, &chosen(None, Edge::Right, 0.0), SIZE)), [1864, 48, 56, 276]);
        assert_eq!(at(island(&top, (440.0, 380.0))), [740, 48, 440, 380]);
    }

    #[test]
    fn the_chosen_screen_counts_and_an_unplugged_one_is_the_main_one() {
        let choice = chosen(Some("B"), Edge::Left, 1.0);
        assert_eq!(at(dock(&two(1.5), &choice, SIZE)), [-2560, 964, 56, 276]);
        assert_eq!(at(dock(&two(1.5)[1..], &choice, SIZE)), [0, 618, 84, 414]);
        assert!(dock(&[], &choice, SIZE).is_none() && island(&[], SIZE).is_none());
    }

    #[test]
    fn a_dock_higher_than_the_screen_ends_with_it() {
        let small = [monitor("A", [0.0, 0.0, 1280.0, 720.0], [0.0, 0.0, 1280.0, 672.0], 2.0)];
        assert_eq!(at(dock(&small, &DockChoice::default(), (56.0, 436.0))), [1168, 0, 112, 672]);
    }

    fn seen(rect: [f64; 4], maximized: bool) -> Seen {
        Seen { rect: Rect::new(rect[0], rect[1], rect[2], rect[3]), maximized }
    }

    #[test]
    fn only_a_window_on_the_panel_covers_it() {
        let place = island(&two(1.25), (440.0, 380.0)).unwrap();
        // The pill in the middle of the top of its window: 160 DIP from the left, 8 from the top.
        let pill = [160.0, 8.0, 120.0, 32.0];
        assert!(!covered(&place, pill, &[]));
        assert!(!covered(&place, pill, &[seen([0.0, 60.0, 1920.0, 900.0], false)]), "below the pill");
        assert!(covered(&place, pill, &[seen([0.0, 40.0, 1920.0, 900.0], false)]));
        assert!(!covered(&place, pill, &[seen([1040.0, 0.0, 400.0, 900.0], false)]), "it ends where the window begins");
        assert!(covered(&place, pill, &[seen([-8.0, -8.0, 1936.0, 1048.0], true)]));
    }

    #[test]
    fn a_film_is_full_screen_a_maximized_window_is_not_and_the_other_screen_is_free() {
        let screens = two(1.0);
        let place = dock(&screens, &DockChoice::default(), SIZE).unwrap();
        let film = seen([0.0, 0.0, 1920.0, 1080.0], false);
        assert!(full_screen(&place, Some(&film)));
        assert!(!full_screen(&place, Some(&seen([-8.0, -8.0, 1936.0, 1096.0], true))));
        assert!(!full_screen(&place, Some(&seen([0.0, 0.0, 1920.0, 1000.0], false))));
        assert!(!full_screen(&place, None));
        let other = dock(&screens, &chosen(Some("B"), Edge::Left, 0.5), SIZE).unwrap();
        assert!(!full_screen(&other, Some(&film)));
    }
}
