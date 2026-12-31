//! Where the windows on the desktop go, without any call of the system: screens, the taskbar, scale factors, the edge of the
//! dock, and whether another window lies on their place. All values are physical pixels unless they say DIP.

use unimux_platform::screen::{Monitor, Rect};

use super::store::{DockChoice, Edge, MAIN};

/// A window on the desktop: its place and the scale of its screen.
#[derive(Debug, Clone, PartialEq)]
pub struct Place {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
    pub scale: f64,
    /// The whole screen it is on, and its free area.
    pub screen: Rect,
    pub work: Rect,
}

impl Place {
    /// A part of it (`x, y, width, height` in DIP) on the screen: the panel, not the whole window around it.
    fn part(&self, spot: [f64; 4]) -> Rect {
        let [x, y, width, height] = spot.map(|v| v * self.scale);
        Rect::new(f64::from(self.x) + x, f64::from(self.y) + y, width, height)
    }
}

/// Without a screen (a locked remote session) there is no place.
fn primary(monitors: &[Monitor]) -> Option<&Monitor> {
    monitors.iter().find(|m| m.primary).or_else(|| monitors.first())
}

fn pixels(dip: f64, scale: f64) -> i32 {
    (dip * scale).round() as i32
}

/// The screen of the dock. The one the user chose may be unplugged: until it is back the dock is on the main one.
pub fn dock_screen<'a>(monitors: &'a [Monitor], choice: &DockChoice) -> Option<&'a Monitor> {
    let chosen = choice.screen.as_deref().and_then(|name| monitors.iter().find(|m| m.name == name));
    chosen.or_else(|| primary(monitors))
}

/// The height of the free area of the dock's screen, in DIP.
pub fn dock_height(monitors: &[Monitor], choice: &DockChoice) -> Option<f64> {
    dock_screen(monitors, choice).map(|monitor| monitor.work_area.height / monitor.scale)
}

/// The dock at the edge of the free area of its screen. It is placed as if it were only `base` high, the part of the pinned
/// faces: the others come and go below them, and the faces above stand still. Only at the end of the screen it moves up.
pub fn dock(monitors: &[Monitor], choice: &DockChoice, (width, height): (f64, f64), base: f64) -> Option<Place> {
    let monitor = dock_screen(monitors, choice)?;
    let (work, scale) = (monitor.work_area, monitor.scale);
    let (width, height) = (pixels(width, scale), pixels(height, scale).min(work.height as i32));
    let x = match choice.edge {
        Edge::Left => work.x as i32,
        Edge::Right => work.right() as i32 - width,
    };
    let free = (work.height - f64::from(pixels(base, scale))).max(0.0);
    let y = (work.y + (free * choice.offset.clamp(0.0, 1.0)).round()).min(work.bottom() - f64::from(height)) as i32;
    Some(Place { x, y, width, height, scale, screen: monitor.bounds, work })
}

/// Where a dock that follows the pointer goes: the screen under it and the nearer side edge of that screen, so it is always at
/// an edge. `at` in pixels; `grab`: how far down the dock it was taken, 0 to 1; its height and its `base` ([`dock`]) in DIP.
pub fn dragged(
    monitors: &[Monitor],
    at: (f64, f64),
    grab: f64,
    (height, base): (f64, f64),
    choice: &DockChoice,
) -> Option<DockChoice> {
    let away = |monitor: &&Monitor| {
        let b = &monitor.bounds;
        let beside = |v: f64, from: f64, to: f64| (from - v).max(v - to).max(0.0);
        beside(at.0, b.x, b.right() - 1.0) + beside(at.1, b.y, b.bottom() - 1.0)
    };
    let monitor = monitors.iter().min_by(|a, b| away(a).total_cmp(&away(b)))?;
    let work = monitor.work_area;
    let edge = if at.0 < work.x + work.width / 2.0 { Edge::Left } else { Edge::Right };
    let height = height * monitor.scale;
    let free = work.height - base * monitor.scale;
    let offset = if free > 0.0 { ((at.1 - grab * height - work.y) / free).clamp(0.0, 1.0) } else { 0.5 };
    // On the main screen it stays with the main screen, whichever that is.
    let screen = (!monitor.primary).then(|| monitor.name.clone());
    Some(DockChoice { screen, edge, offset, ..choice.clone() })
}

/// More displays than this get no island of their own: each is a page of the browser.
pub const ISLANDS: usize = 3;

/// The displays with an island, the main one first. `chosen` as in [`super::store::IslandChoice::screens`]; one that is
/// unplugged counts as the main one until it is back. `needs_main`: the main one too, whatever the user chose.
pub fn islands<'a>(monitors: &'a [Monitor], chosen: Option<&str>, needs_main: bool) -> Vec<&'a Monitor> {
    let main = primary(monitors);
    let is_main = |monitor: &Monitor| main.is_some_and(|main| main.name == monitor.name);
    let own = chosen.filter(|chosen| *chosen != MAIN).and_then(|chosen| monitors.iter().find(|m| m.name == chosen));
    let has_main = needs_main || own.is_none_or(is_main);
    let others = monitors.iter().filter(|m| !is_main(m) && own.map_or(chosen.is_none(), |own| own.name == m.name));
    main.filter(|_| has_main).into_iter().chain(others).take(ISLANDS).collect()
}

/// The island at the top of the free area of a display.
pub fn island(monitor: &Monitor, (width, height): (f64, f64)) -> Place {
    let (work, scale) = (monitor.work_area, monitor.scale);
    let (width, height) = (pixels(width, scale).min(work.width as i32), pixels(height, scale).min(work.height as i32));
    let x = work.x as i32 + ((work.width - f64::from(width)) / 2.0).round() as i32;
    Place { x, y: work.y as i32, width, height, scale, screen: monitor.bounds, work }
}

/// A window of any program that the user could see: visible, not minimized, not on another virtual desktop.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Seen {
    pub rect: Rect,
    /// It has a caption that takes part in maximizing, and is maximized now.
    pub maximized: bool,
    /// The main window of unimux, a detached one or a dialog of theirs.
    pub is_ours: bool,
    /// One may look through it, as with the tools that take pictures of the screen: it is no full screen.
    pub is_glass: bool,
}

/// What the system says about a window that is not hidden.
#[cfg_attr(not(windows), allow(dead_code, reason = "asked for the windows of Windows"))]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Traits<'a> {
    pub class: &'a str,
    /// It belongs to a program of the system ([`is_shell`]); asked only for a class that needs it ([`needs_shell`]).
    pub is_of_shell: bool,
    /// The mouse goes through it, it is a tool, or it never comes to the front.
    pub is_aside: bool,
    /// The system draws it nowhere: it is on another virtual desktop, or waits for its next use.
    pub is_cloaked: bool,
    /// How much of it can be seen, 0 to 255; `None`: every point of it has its own.
    pub alpha: Option<u8>,
}

/// Small windows any program has for a moment: menus, tips, lists and what is dragged.
const PASSING: [&str; 7] = ["#32768", "#32771", "tooltips_class32", "ComboLBox", "SysDragImage", "SysShadow", "IME"];

/// Windows of the system, some of them as large as the display: Start and the search, the notifications and quick settings, the
/// panels for emoji and the clipboard, the switchers of Alt+Tab and of the virtual desktops, the desktop and the taskbars.
const SHELL: [&str; 14] = [
    "Windows.UI.Core.CoreWindow",
    "XamlExplorerHostIslandWindow",
    "TopLevelWindowForOverflowXamlIsland",
    "Xaml_WindowedPopupClass",
    "ForegroundStaging",
    "MultitaskingViewFrame",
    "TaskSwitcherWnd",
    "TaskListThumbnailWnd",
    "NotifyIconOverflowWindow",
    "ControlCenterWindow",
    "Progman",
    "WorkerW",
    "Shell_TrayWnd",
    "Shell_SecondaryTrayWnd",
];

/// The taskbar of the main display and those of the others.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn is_taskbar(class: &str) -> bool {
    matches!(class, "Shell_TrayWnd" | "Shell_SecondaryTrayWnd")
}

/// The programs these belong to. Any other may give a window of its own such a class.
const SHELL_PROGRAMS: [&str; 9] = [
    "explorer.exe",
    "textinputhost.exe",
    "startmenuexperiencehost.exe",
    "searchhost.exe",
    "searchapp.exe",
    "shellexperiencehost.exe",
    "shellhost.exe",
    "screenclippinghost.exe",
    "lockapp.exe",
];

/// Whether a window of this class passes by only when it belongs to the system.
#[cfg_attr(not(windows), allow(dead_code, reason = "asked for the windows of Windows"))]
pub fn needs_shell(class: &str) -> bool {
    SHELL.contains(&class)
}

/// `program`: the name of its file.
#[cfg_attr(not(windows), allow(dead_code, reason = "asked for the windows of Windows"))]
pub fn is_shell(program: &str) -> bool {
    SHELL_PROGRAMS.iter().any(|one| one.eq_ignore_ascii_case(program))
}

/// Whether a window takes room on the desktop. What only passes by does not: the island would go and come with it.
#[cfg_attr(not(windows), allow(dead_code, reason = "asked for the windows of Windows"))]
pub fn takes_room(window: &Traits) -> bool {
    let passes = PASSING.contains(&window.class) || window.is_of_shell && needs_shell(window.class);
    !window.is_aside && !window.is_cloaked && window.alpha != Some(0) && !passes
}

pub fn touch(a: &Rect, b: &Rect) -> bool {
    a.x < b.right() && b.x < a.right() && a.y < b.bottom() && b.y < a.bottom()
}

/// Whether this window lies on `spot` of the place.
pub fn touches(place: &Place, spot: [f64; 4], window: &Seen) -> bool {
    touch(&window.rect, &place.part(spot))
}

/// Whether any window lies on `spot` of the place.
pub fn covered(place: &Place, spot: [f64; 4], windows: &[Seen]) -> bool {
    windows.iter().any(|window| touches(place, spot, window) && !is_veil(place, window))
}

/// How much of the free area of the display a window takes, 0 to 1.
pub fn share(place: &Place, window: &Seen) -> f64 {
    let (a, b) = (&place.work, &window.rect);
    let along = |from: f64, to: f64| (to - from).max(0.0);
    let common = along(a.x.max(b.x), a.right().min(b.right())) * along(a.y.max(b.y), a.bottom().min(b.bottom()));
    common / (a.width * a.height).max(1.0)
}

/// A window without a frame over the whole display, the taskbar too.
fn fills(place: &Place, window: &Seen) -> bool {
    let (is, screen) = (&window.rect, &place.screen);
    !window.maximized && is.x <= screen.x && is.y <= screen.y && is.right() >= screen.right() && is.bottom() >= screen.bottom()
}

/// Whether a window has the whole display. A maximized one leaves the taskbar free, or covers a display without one, and is no
/// full screen.
pub fn covers(place: &Place, window: &Seen) -> bool {
    !window.is_glass && fills(place, window)
}

/// Only lies over the whole display, as a tool that takes pictures of it: what is below still has the display.
pub fn is_veil(place: &Place, window: &Seen) -> bool {
    window.is_glass && fills(place, window)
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
            assert_eq!(at(dock(&two(scale), &choice, SIZE, SIZE.1)), want, "{scale}");
        }
    }

    #[test]
    fn a_taskbar_at_the_side_or_on_top_moves_it_in() {
        let left = [monitor("A", [0.0, 0.0, 1920.0, 1080.0], [62.0, 0.0, 1858.0, 1080.0], 1.0)];
        assert_eq!(at(dock(&left, &chosen(None, Edge::Left, 0.0), SIZE, SIZE.1)), [62, 0, 56, 276]);
        assert_eq!(at(Some(island(&left[0], (440.0, 380.0)))), [771, 0, 440, 380]);
        let top = [monitor("A", [0.0, 0.0, 1920.0, 1080.0], [0.0, 48.0, 1920.0, 1032.0], 1.0)];
        assert_eq!(at(dock(&top, &chosen(None, Edge::Right, 0.0), SIZE, SIZE.1)), [1864, 48, 56, 276]);
        assert_eq!(at(Some(island(&top[0], (440.0, 380.0)))), [740, 48, 440, 380]);
    }

    #[test]
    fn every_display_has_its_island_the_main_one_first_and_no_more_than_three() {
        let names = |monitors: &[Monitor]| islands(monitors, None, false).iter().map(|m| m.name.clone()).collect::<Vec<_>>();
        let mut screens = two(1.5);
        assert_eq!(names(&screens), ["A", "B"], "the main one lies right of the other");
        // Each by its own scale: 440 DIP are 660 pixels on the main one.
        let places: Vec<_> = islands(&screens, None, false).into_iter().map(|m| at(Some(island(m, (440.0, 576.0))))).collect();
        assert_eq!(places, [[630, 0, 660, 864], [-1500, -200, 440, 576]]);
        for (name, x) in [("C", 1920.0), ("D", 3840.0)] {
            screens.push(monitor(name, [x, 0.0, 1920.0, 1080.0], [x, 0.0, 1920.0, 1032.0], 1.0));
        }
        assert_eq!(names(&screens), ["A", "B", "C"]);
        assert_eq!(names(&screens[2..]), ["C", "D"], "Windows names no main one for a moment");
    }

    #[test]
    fn the_island_is_on_the_display_the_user_chose() {
        let screens = two(1.0);
        let on = |chosen: &str, needs_main| {
            islands(&screens, Some(chosen), needs_main).iter().map(|m| m.name.clone()).collect::<Vec<_>>()
        };
        assert_eq!([on(MAIN, false), on("A", false), on("B", false)], [["A"], ["A"], ["B"]]);
        assert_eq!(on("gone", false), ["A"], "until it is plugged in again");
        assert_eq!(on("B", true), ["A", "B"], "an agent uses the computer: that is told on the main one");
    }

    #[test]
    fn a_dragged_dock_stays_under_the_pointer_at_the_nearer_edge_of_its_screen() {
        let screens = two(1.5);
        let drag = |at, grab| dragged(&screens, at, grab, (SIZE.1, SIZE.1), &DockChoice::default()).unwrap();
        // Taken in its middle on the main screen: the middle of the dock is where the pointer is.
        let choice = drag((1500.0, 400.0), 0.5);
        assert_eq!((choice.screen.as_deref(), choice.edge), (None, Edge::Right));
        let [x, y, width, height] = at(dock(&screens, &choice, SIZE, SIZE.1));
        assert_eq!((x + width, y + height / 2), (1920, 400));
        // Over to the other screen with another scale, to its left edge.
        let choice = drag((-2300.0, 0.0), 0.1);
        assert_eq!((choice.screen.as_deref(), choice.edge), (Some("B"), Edge::Left));
        let [x, y, _, height] = at(dock(&screens, &choice, SIZE, SIZE.1));
        assert_eq!((x, height), (-2560, 276));
        assert!((f64::from(y) + 27.6).abs() < 1.0, "{y}");
        // Pulled out of every screen it stays on the nearest.
        let choice = drag((2500.0, 5000.0), 0.0);
        assert_eq!((choice.screen, choice.edge, choice.offset), (None, Edge::Right, 1.0));
        assert!(dragged(&[], (0.0, 0.0), 0.0, (1.0, 1.0), &DockChoice::default()).is_none());
    }

    #[test]
    fn the_chosen_screen_counts_and_an_unplugged_one_is_the_main_one() {
        let choice = chosen(Some("B"), Edge::Left, 1.0);
        assert_eq!(at(dock(&two(1.5), &choice, SIZE, SIZE.1)), [-2560, 964, 56, 276]);
        assert_eq!(at(dock(&two(1.5)[1..], &choice, SIZE, SIZE.1)), [0, 618, 84, 414]);
        assert!(dock(&[], &choice, SIZE, SIZE.1).is_none() && islands(&[], None, true).is_empty());
    }

    #[test]
    fn a_dock_higher_than_the_screen_ends_with_it() {
        let small = [monitor("A", [0.0, 0.0, 1280.0, 720.0], [0.0, 0.0, 1280.0, 672.0], 2.0)];
        assert_eq!(at(dock(&small, &DockChoice::default(), (56.0, 436.0), 436.0)), [1168, 0, 112, 672]);
    }

    /// Two visitors below the pinned faces: the pointer holds the dock where it took it, and it stays there without them.
    #[test]
    fn a_longer_dock_begins_where_the_short_one_did_and_ends_with_the_screen() {
        let (screens, base) = (two(1.0), SIZE.1);
        let top = |height, offset| at(dock(&screens, &chosen(None, Edge::Right, offset), (56.0, height), base))[1];
        assert_eq!([base, base + 48.0, base + 108.0].map(|height| top(height, 0.5)), [378, 378, 378]);
        assert_eq!([top(base, 1.0), top(base + 108.0, 1.0), top(2_000.0, 0.5)], [756, 648, 0]);
        let long = (base + 108.0, base);
        let choice = dragged(&screens, (1900.0, 500.0), 0.5, long, &DockChoice::default()).unwrap();
        for height in [long.0, base] {
            assert_eq!(top(height, choice.offset), 308, "{height}");
        }
    }

    #[test]
    fn what_only_passes_by_takes_no_room() {
        let window = |class| Traits { class, alpha: Some(255), ..Traits::default() };
        assert!(takes_room(&window("Chrome_WidgetWin_1")));
        // Start, the search and the notifications are one window as large as the display, without a caption, that is only cloaked
        // while nobody uses it. It counted as a film, and the island went whenever somebody pressed the Windows key.
        for class in ["Windows.UI.Core.CoreWindow", "XamlExplorerHostIslandWindow", "Shell_TrayWnd", "WorkerW"] {
            assert!(!takes_room(&Traits { is_of_shell: true, ..window(class) }), "{class}");
            assert!(needs_shell(class) && takes_room(&window(class)), "{class}: any program may call its window so");
        }
        // The panels for emoji and the clipboard are such a window too.
        assert!(is_shell("TextInputHost.exe") && is_shell("StartMenuExperienceHost.exe") && is_shell("Explorer.EXE"));
        assert!(!is_shell("ApplicationFrameHost.exe") && !is_shell("game.exe") && !is_shell(""));
        for class in ["#32768", "tooltips_class32", "SysDragImage"] {
            assert!(!takes_room(&window(class)) && !needs_shell(class), "{class}");
        }
        assert!(takes_room(&Traits { is_of_shell: true, ..window("CabinetWClass") }), "a folder is a window like others");
        let app = window("App");
        assert!(!takes_room(&Traits { is_aside: true, ..app }) && !takes_room(&Traits { is_cloaked: true, ..app }));
        assert!(!takes_room(&Traits { alpha: Some(0), ..app }), "nobody sees it");
        assert!(takes_room(&Traits { alpha: None, ..app }), "a program that draws its own corners");
        let whole = Seen { is_glass: true, ..seen([0.0, 0.0, 1920.0, 1080.0], false) };
        let monitor = Monitor { name: "A".into(), bounds: whole.rect, work_area: whole.rect, scale: 1.0, primary: true };
        let place = island(&monitor, (440.0, 576.0));
        assert!(!covered(&place, [40.0, 8.0, 360.0, 32.0], &[whole]));
        assert!(is_veil(&place, &whole) && !covers(&place, &whole) && covers(&place, &Seen { is_glass: false, ..whole }));
    }

    fn seen(rect: [f64; 4], maximized: bool) -> Seen {
        Seen { rect: Rect::new(rect[0], rect[1], rect[2], rect[3]), maximized, is_ours: false, is_glass: false }
    }

    #[test]
    fn only_a_window_on_the_panel_covers_it() {
        let place = island(&two(1.25)[1], (440.0, 380.0));
        // The pill in the middle of the top of its window: 160 DIP from the left, 8 from the top.
        let pill = [160.0, 8.0, 120.0, 32.0];
        assert!(!covered(&place, pill, &[]));
        assert!(!covered(&place, pill, &[seen([0.0, 60.0, 1920.0, 900.0], false)]), "below the pill");
        assert!(covered(&place, pill, &[seen([0.0, 40.0, 1920.0, 900.0], false)]));
        assert!(!covered(&place, pill, &[seen([1040.0, 0.0, 400.0, 900.0], false)]), "it ends where the window begins");
        assert!(covered(&place, pill, &[seen([-8.0, -8.0, 1936.0, 1048.0], true)]));
    }
}
