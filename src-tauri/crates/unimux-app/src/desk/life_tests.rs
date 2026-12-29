use serde_json::json;
use unimux_platform::screen::{Monitor, Rect};

use super::super::view::{Face, IslandKind, Mood};
use super::*;

fn sky() -> Sky {
    let bounds = Rect::new(0.0, 0.0, 1920.0, 1080.0);
    let work_area = Rect::new(0.0, 0.0, 1920.0, 1032.0);
    Sky { monitors: vec![Monitor { name: "A".into(), bounds, work_area, scale: 1.0, primary: true }], ..Sky::default() }
}
fn over(mut sky: Sky, rect: [f64; 4], is_front: bool) -> Sky {
    let window = Seen { rect: Rect::new(rect[0], rect[1], rect[2], rect[3]), maximized: false };
    sky.windows.push(window);
    sky.front = is_front.then_some(window);
    sky
}
const EVERYWHERE: [f64; 4] = [0.0, 0.0, 1920.0, 1080.0];

fn dock_view(more: u32) -> DockView {
    let view = json!({ "edge": "right", "tucked": false, "seats": [], "more": more, "terminals": null, "labels": { "plus": "", "menu": "" } });
    serde_json::from_value(view).unwrap()
}
fn seat(key: usize, pinned: bool) -> super::super::view::Seat {
    let look = json!({ "key": key.to_string(), "face": "cat", "color": "#a9a4f0", "mood": "idle", "name": format!("n{key}"), "pinned": pinned, "state": "rest", "label": "" });
    serde_json::from_value(look).unwrap()
}
fn pill(kind: IslandKind, title: &str) -> IslandView {
    let faces = vec![Face { face: "cat".into(), color: "#a9a4f0".into(), mood: Mood::Idle, sign: None }];
    IslandView { kind, faces, title: title.into(), ..IslandView::default() }
}

/// A `Life` with a clock; nobody touches the computer.
struct Lab {
    life: Life,
    now: i64,
    last_input: i64,
    behaviour: Behaviour,
    sky: Sky,
    views: Views,
    next: Option<i64>,
}

impl Lab {
    fn new() -> Self {
        Lab {
            life: Life::default(),
            now: 1_000,
            last_input: 0,
            behaviour: Behaviour::default(),
            sky: sky(),
            views: Views::default(),
            next: None,
        }
    }
    /// The first window may be built.
    fn open() -> Self {
        let mut lab = Self::new();
        lab.life.main_shown(0);
        lab.life.main_booted(0);
        lab.now = 10_000;
        lab
    }
    fn with_island() -> Self {
        let mut lab = Self::open();
        lab.views.island = Some(pill(IslandKind::Rest, ""));
        assert_eq!(lab.say(), ["build desk-island", "watch true"]);
        lab.life.ready(Kind::Island, lab.now);
        assert_eq!(lab.say(), ["show desk-island"]);
        lab
    }
    fn orders(&mut self) -> Vec<Order> {
        let views = self.views.clone();
        let (orders, next) = self.life.round(self.now, self.last_input, &self.behaviour, &self.sky, |_, _| views);
        self.next = next;
        orders
    }
    fn say(&mut self) -> Vec<String> {
        let words = self.orders().into_iter().map(|order| match order {
            Order::Build(kind, _) => format!("build {}", kind.label()),
            Order::Show(kind, _) => format!("show {}", kind.label()),
            Order::Hide(kind) => format!("hide {}", kind.label()),
            Order::Destroy(kind) => format!("destroy {}", kind.label()),
            Order::Watch(on) => format!("watch {on}"),
        });
        words.collect()
    }
    /// Goes on to the time that was asked for.
    fn wait(&mut self) -> Vec<String> {
        self.now = self.next.expect("a time to go on at");
        self.say()
    }
}

#[test]
fn nothing_is_built_before_the_main_window_was_there_for_three_quiet_seconds() {
    let mut lab = Lab::new();
    lab.views.dock = Some(dock_view(1));
    assert_eq!(lab.say(), ["watch true"]);
    assert_eq!(lab.next, Some(lab.now + FREE_MS), "nothing but its place to wait for");
    lab.life.main_shown(5_000);
    lab.life.main_booted(5_000);
    (lab.now, lab.last_input) = (6_000, 4_000);
    assert!(lab.say().is_empty());
    lab.last_input = 7_500;
    lab.now = 8_000;
    assert!(lab.say().is_empty(), "somebody types");
    lab.now = 10_499;
    assert!(lab.say().is_empty());
    lab.now = 10_500;
    assert_eq!(lab.say(), ["build desk-dock"]);
}

/// The window comes up with the logo of the start screen, before the app has loaded.
#[test]
fn nothing_is_built_while_the_main_window_shows_only_its_logo() {
    let mut lab = Lab::new();
    lab.views.dock = Some(dock_view(1));
    lab.life.main_shown(1_000);
    lab.now = 9_000;
    assert_eq!(lab.say(), ["watch true"]);
    lab.life.main_booted(9_000);
    lab.now = 11_999;
    assert!(lab.say().is_empty());
    lab.now = 12_000;
    assert_eq!(lab.say(), ["build desk-dock"]);

    let mut failed = Lab::new();
    failed.views.dock = Some(dock_view(1));
    failed.life.main_shown(1_000);
    failed.now = 30_999;
    assert_eq!(failed.say(), ["watch true"]);
    failed.now = 31_000;
    assert_eq!(failed.say(), ["build desk-dock"], "a page that never boots");
}

#[test]
fn somebody_who_never_stops_typing_gets_it_after_half_a_minute() {
    let mut lab = Lab::new();
    lab.views.dock = Some(dock_view(1));
    lab.life.main_shown(1_000);
    lab.life.main_booted(1_000);
    let mut at = 0;
    while at == 0 {
        lab.now += 500;
        lab.last_input = lab.now;
        at = if lab.say().contains(&"build desk-dock".to_string()) { lab.now } else { 0 };
    }
    assert_eq!(at, 31_000);
}

#[test]
fn a_start_without_a_window_waits_for_the_main_page() {
    let mut lab = Lab::new();
    lab.views.dock = Some(dock_view(1));
    lab.now = 60_000;
    assert_eq!(lab.say(), ["watch true"]);
    lab.life.main_booted(60_000);
    assert!(lab.say().is_empty());
    lab.now = 63_000;
    assert_eq!(lab.say(), ["build desk-dock"]);
}

#[test]
fn one_window_is_built_at_a_time() {
    let mut lab = Lab::open();
    lab.views = Views { dock: Some(dock_view(1)), island: Some(pill(IslandKind::Rest, "")), waits: false };
    assert_eq!(lab.say(), ["build desk-dock", "watch true"]);
    assert!(lab.say().is_empty());
    lab.life.ready(Kind::Dock, lab.now);
    assert_eq!(lab.say(), ["show desk-dock", "build desk-island"]);
}

#[test]
fn a_view_is_sent_once_and_again_only_when_it_says_something_else() {
    let mut lab = Lab::with_island();
    assert!(lab.say().is_empty());
    let first = lab.life.v;
    lab.views.island = Some(pill(IslandKind::Working, "Claude Code"));
    let orders = lab.orders();
    let [Order::Show(Kind::Island, sight)] = &orders[..] else { panic!("{orders:?}") };
    assert_eq!((&sight.post["event"], &sight.post["view"]["title"]), (&json!("desk:island"), &json!("Claude Code")));
    assert_eq!(sight.post["view"]["v"], json!(first + 1));
    assert_eq!(sight.post["box"], json!({ "x": 160.0, "y": 8.0, "width": 120.0, "height": 32.0 }));
    assert!(sight.post["path"].as_str().unwrap().starts_with('M'));
    assert!(lab.say().is_empty());
}

#[test]
fn the_island_takes_the_size_its_page_asks_for() {
    let mut lab = Lab::with_island();
    lab.views.island = Some(pill(IslandKind::Ask, "Codex"));
    lab.say();
    let v = lab.life.v;
    assert!(!lab.life.sized(v - 1, (300.0, 100.0)), "of the view before");
    assert!(!lab.life.sized(v, (f64::NAN, 100.0)));
    assert!(lab.life.sized(v, (331.0, 100.4)));
    assert!(!lab.life.sized(v, (331.0, 100.4)), "nothing new");
    let orders = lab.orders();
    let [Order::Show(Kind::Island, sight)] = &orders[..] else { panic!("{orders:?}") };
    assert_eq!(sight.shape.spot, [54.0, 8.0, 332.0, 101.0]);
    assert!(lab.life.sized(v, (9_000.0, 9_000.0)));
    let Some(Order::Show(_, sight)) = lab.orders().pop() else { panic!() };
    assert_eq!(sight.shape.spot, [8.0, 8.0, 424.0, 560.0], "never more than its window");
}

#[test]
fn out_of_sight_for_a_minute_and_the_window_is_gone() {
    let mut lab = Lab::with_island();
    lab.views.island = None;
    assert_eq!(lab.say(), ["hide desk-island", "watch false"]);
    lab.now += 30_000;
    assert!(lab.say().is_empty());
    assert_eq!(lab.wait(), ["destroy desk-island"]);
    assert_eq!((lab.now, lab.next), (10_000 + KEPT_MS, None), "and nothing wakes up any more");
    // Back within the minute there is nothing to build.
    let mut lab = Lab::with_island();
    let view = lab.views.island.take();
    lab.say();
    lab.now += 59_000;
    lab.views.island = view;
    assert_eq!(lab.say(), ["show desk-island", "watch true"]);
}

#[test]
fn switched_off_it_goes_at_once() {
    let mut lab = Lab::with_island();
    lab.behaviour.island.on = false;
    assert_eq!(lab.say(), ["destroy desk-island", "watch false"]);
    assert_eq!(lab.next, None);
}

#[test]
fn a_full_screen_and_a_locked_computer_hide_it() {
    let mut lab = Lab::with_island();
    lab.sky = over(sky(), EVERYWHERE, true);
    assert_eq!(lab.say(), ["hide desk-island"]);
    lab.sky = sky();
    assert_eq!(lab.say(), ["show desk-island"]);
    lab.sky.away = true;
    let hidden = lab.now;
    assert_eq!(lab.say(), ["hide desk-island"]);
    while lab.now < hidden + KEPT_MS - LOOK_MS {
        assert!(lab.wait().is_empty());
    }
    assert_eq!(lab.wait(), ["destroy desk-island"]);
    // The end of the film changes no window in front: it has to be looked for.
    assert_eq!(lab.wait(), Vec::<String>::new());
    assert_eq!(lab.next, Some(lab.now + LOOK_MS));
    lab.sky.away = false;
    assert_eq!(lab.wait(), ["build desk-island"]);
}

/// The film fills the main screen, the user types on the other one.
#[test]
fn a_film_hides_them_also_while_the_user_works_on_another_screen() {
    let mut lab = Lab::with_island();
    lab.views.dock = Some(dock_view(1));
    let (free, film) = (sky(), Seen { rect: Rect::new(0.0, 0.0, 1920.0, 1080.0), maximized: false });
    let editor = Seen { rect: Rect::new(2_000.0, 100.0, 900.0, 700.0), maximized: false };
    let area = Rect::new(1920.0, 0.0, 1920.0, 1080.0);
    let other = Monitor { name: "B".into(), bounds: area, work_area: area, scale: 1.0, primary: false };
    let monitors = vec![free.monitors[0].clone(), other];
    lab.sky = Sky { monitors: monitors.clone(), windows: vec![editor, film], front: Some(editor), ..Sky::default() };
    assert_eq!(lab.say(), ["hide desk-island"], "and no dock is built");
    assert_eq!(lab.next, Some(lab.now + LOOK_MS));
    lab.sky = Sky { monitors, windows: vec![editor], front: Some(editor), ..Sky::default() };
    assert_eq!(lab.say(), ["build desk-dock", "show desk-island"]);
}

#[test]
fn a_covered_place_is_told_and_is_free_again_after_two_seconds() {
    let mut lab = Lab::open();
    let ask = |lab: &mut Lab| {
        let mut told = Spotted::default();
        let (.., next) = lab.life.round(lab.now, 0, &lab.behaviour.clone(), &lab.sky.clone(), |_, island| {
            told = island;
            Views { waits: true, ..Views::default() }
        });
        (told, next)
    };
    lab.sky = over(sky(), [0.0, 0.0, 1920.0, 700.0], true);
    let (told, next) = ask(&mut lab);
    assert_eq!(told, Spotted { covered: true, ..Spotted::default() });
    assert_eq!(next, Some(lab.now + LOOK_MS), "no event says that the window got smaller with its button");
    lab.now += 1;
    lab.sky = sky();
    let (told, next) = ask(&mut lab);
    assert_eq!(told, Spotted::default());
    lab.now = next.unwrap();
    assert_eq!(ask(&mut lab), (Spotted { free: true, ..Spotted::default() }, None));
    assert_eq!(lab.now, 12_001);
    // Switched off, nobody waits for its place.
    lab.sky = over(sky(), [0.0, 0.0, 1920.0, 60.0], true);
    lab.behaviour.island.on = false;
    assert_eq!(ask(&mut lab).1, None);
}

#[test]
fn a_page_that_dies_comes_back_three_times_a_minute_and_no_more() {
    let mut lab = Lab::with_island();
    for _ in 0..3 {
        lab.now += 1_000;
        lab.life.died(Kind::Island);
        assert_eq!(lab.say(), ["build desk-island"]);
        lab.life.ready(Kind::Island, lab.now);
        assert_eq!(lab.say(), ["show desk-island"]);
    }
    lab.life.died(Kind::Island);
    assert!(lab.say().is_empty());
    lab.now += 600_000;
    assert!(lab.say().is_empty(), "it gave up");
    let mut asked = Lab { life: std::mem::take(&mut lab.life), sky: sky(), ..Lab::open() };
    asked.views.island = lab.views.island.clone();
    asked.life.try_again(Kind::Island);
    assert_eq!(asked.say(), ["build desk-island"], "somebody who asks for it gets another try");
    lab = Lab::with_island();
    // The switch is the way back.
    lab.behaviour.island.on = false;
    lab.say();
    lab.behaviour.island.on = true;
    assert_eq!(lab.say(), ["build desk-island", "watch true"]);
}

#[test]
fn a_page_that_never_answers_is_a_dead_one() {
    let mut lab = Lab::open();
    lab.views.island = Some(pill(IslandKind::Rest, ""));
    lab.say();
    lab.now += FREE_MS;
    assert!(lab.say().is_empty());
    assert_eq!(lab.wait(), ["destroy desk-island"]);
    assert_eq!(lab.now, 10_000 + BUILD_MS);
    assert_eq!(lab.wait(), ["build desk-island"]);
}

#[test]
fn after_the_end_of_the_browser_the_main_page_comes_first() {
    let mut lab = Lab::with_island();
    lab.life.browser_gone();
    assert!(lab.say().is_empty());
    lab.now += 50_000;
    assert!(lab.say().is_empty());
    lab.life.main_booted(lab.now);
    assert_eq!(lab.say(), ["build desk-island"]);
}

#[test]
fn another_scale_or_screen_shows_it_at_its_new_place() {
    let mut lab = Lab::with_island();
    lab.sky.monitors[0].scale = 1.5;
    let orders = lab.orders();
    let [Order::Show(Kind::Island, sight)] = &orders[..] else { panic!("{orders:?}") };
    assert_eq!((sight.place.width, sight.place.scale), (660, 1.5));
}

#[test]
fn the_dock_grows_with_its_seats_and_is_a_handle_behind_the_edge() {
    let shape = dock_shape(&dock_view(4)).0;
    assert_eq!((shape.outline.width, shape.outline.height, shape.spot), (440.0, 152.0, [384.0, 16.0, 56.0, 120.0]));
    let tucked = |edge| dock_shape(&DockView { tucked: true, edge, ..dock_view(4) }).0.spot;
    assert_eq!((tucked(Edge::Right), tucked(Edge::Left)), ([436.0, 32.0, 4.0, 40.0], [0.0, 32.0, 4.0, 40.0]));
    // While it slides out its window is still the whole one.
    let leaving = DockView { tucked: true, leaving: true, ..dock_view(4) };
    assert_eq!(dock_shape(&leaving), (shape, true));
}

#[test]
fn between_the_pinned_faces_and_the_visitors_is_room_for_a_line() {
    let of = |pins: &[bool]| DockView { seats: pins.iter().enumerate().map(|(i, pin)| seat(i, *pin)).collect(), ..dock_view(0) };
    let height = |pins: &[bool]| dock_size(Some(&of(pins))).1;
    assert_eq!((height(&[true, true]), height(&[true, false]), height(&[false, false])), (200.0, 212.0, 200.0));
    assert_eq!([0, 1, 2].map(|at| seat_top(&of(&[true, false, false]), at)), [28.0, 88.0, 136.0]);
}

#[test]
fn who_waits_looks_out_where_its_seat_is() {
    let view = DockView {
        tucked: true,
        peek: Some("2".into()),
        seats: vec![seat(1, true), seat(2, false), seat(3, false)],
        ..dock_view(0)
    };
    let (shape, is_whole) = dock_shape(&view);
    assert!(!is_whole);
    let top = seat_top(&view, 1);
    assert_eq!((shape.spot, shape.outline.height), ([408.0, top - 4.0, 32.0, 56.0], dock_size(Some(&view)).1));
    assert_eq!(dock_shape(&DockView { edge: Edge::Left, ..view }).0.spot, [0.0, top - 4.0, 32.0, 56.0]);
}

/// Agents and terminals begin and end their work many times an hour: nobody is to aim at a face that moves away.
#[test]
fn the_pinned_faces_stand_still_while_visitors_come_and_go() {
    let terminals = super::super::view::Terminals { waiting: 0, working: 1, label: String::new() };
    let of = |visitors: usize, tucked: bool| DockView {
        seats: (0..3 + visitors).map(|key| seat(key, key < 3)).collect(),
        terminals: (visitors > 1).then(|| terminals.clone()),
        tucked,
        ..dock_view(0)
    };
    let mut lab = Lab::open();
    lab.views.dock = Some(of(0, false));
    lab.say();
    lab.life.ready(Kind::Dock, lab.now);
    let place = |lab: &mut Lab, visitors, tucked| {
        lab.views.dock = Some(of(visitors, tucked));
        let Some(Order::Show(_, sight)) = lab.orders().pop() else { panic!() };
        let top = if tucked { sight.shape.spot[1] } else { sight.strip.0 + seat_top(&of(visitors, false), 0) };
        let end = f64::from(sight.place.y) + sight.strip.0 + sight.strip.1;
        (f64::from(sight.place.y) + top, end)
    };
    let (first, _) = place(&mut lab, 0, false);
    assert_eq!([1, 2, 0].map(|visitors| place(&mut lab, visitors, false).0), [first; 3]);
    // The grey handle behind a window too.
    let handle = place(&mut lab, 0, true).0;
    assert_eq!(place(&mut lab, 2, true).0, handle);
    // At the bottom of the screen there is only the way up.
    lab.behaviour.dock.offset = 1.0;
    let (low, end) = place(&mut lab, 0, false);
    assert_eq!(end, 1032.0);
    assert_eq!(place(&mut lab, 1, false), (low - 60.0, 1032.0));
    // More pins than seats, and one of them gives its seat to somebody who waits: the part that stands still is as high.
    let crowd = |pinned: usize| DockView { seats: (0..8).map(|key| seat(key, key < pinned)).collect(), pins: 9, ..dock_view(2) };
    assert_eq!(dock_base(Some(&crowd(8))), dock_base(Some(&crowd(7))));
}

#[test]
fn the_terminals_look_out_where_their_seat_is() {
    let terminals = Some(super::super::view::Terminals { waiting: 1, working: 0, label: String::new() });
    let peek = Some(TERMINALS.to_string());
    let view = DockView { tucked: true, peek, seats: vec![seat(1, true), seat(2, true)], terminals, ..dock_view(1) };
    assert_eq!(dock_shape(&view).0.spot, [408.0, seat_top(&view, 3) - 4.0, 32.0, 56.0]);
}

#[test]
fn a_note_lies_beside_the_dock_and_later_in_its_place() {
    let note = |alone| Some(super::super::view::Note { text: "x".into(), hide: None, alone });
    for (edge, panel, alone) in [(Edge::Right, 384.0, 216.0), (Edge::Left, 0.0, 8.0)] {
        let (shape, _) = dock_shape(&DockView { note: note(false), edge, ..dock_view(4) });
        assert_eq!((shape.outline.width, shape.spot[0], shape.spot[2]), (440.0, panel, 56.0));
        assert!(shape.outline.also.is_some());
        let (shape, _) = dock_shape(&DockView { note: note(true), edge, ..dock_view(4) });
        assert_eq!((shape.spot, shape.outline.also), ([alone, 38.0, 216.0, 76.0], None));
    }
}

/// The model counts the seconds of its first note from the moment the dock is on the screen.
#[test]
fn the_dock_is_asked_again_as_soon_as_it_is_there() {
    let mut lab = Lab::open();
    lab.views.dock = Some(dock_view(1));
    lab.say();
    lab.life.ready(Kind::Dock, lab.now);
    let ask = |lab: &mut Lab| {
        let (views, mut told) = (lab.views.clone(), Spotted::default());
        let (_, next) = lab.life.round(lab.now, 0, &lab.behaviour.clone(), &lab.sky.clone(), |dock, _| {
            told = dock;
            views
        });
        (told.shown, next)
    };
    assert_eq!(ask(&mut lab), (false, Some(lab.now)));
    let (shown, next) = ask(&mut lab);
    assert!(shown && next > Some(lab.now));
}

/// The outline, the panel and the window of a dock are always of one size, on the smallest screen too.
#[test]
fn a_dock_has_as_many_seats_as_its_screen_has_room_for() {
    let terminals = super::super::view::Terminals { waiting: 0, working: 1, label: String::new() };
    let full = DockView { seats: (0..8).map(|key| seat(key, key < 2)).collect(), terminals: Some(terminals), ..dock_view(2) };
    // Height of the free area, scale, room, seats and those without one.
    for (height, scale, room, seats, more) in
        [(1032.0, 1.0, 20, 8, 2), (1032.0, 2.0, 9, 6, 4), (672.0, 2.0, 5, 2, 8), (672.0, 4.0, 2, 0, 10), (330.0, 3.0, 1, 0, 0)]
    {
        let mut lab = Lab::open();
        lab.sky.monitors[0].work_area.height = height;
        lab.sky.monitors[0].scale = scale;
        lab.views.dock = Some(full.clone());
        lab.say();
        lab.life.ready(Kind::Dock, lab.now);
        let mut told = 0;
        let views = lab.views.clone();
        let look = |dock: Spotted, _| {
            told = dock.room;
            views
        };
        let (orders, _) = lab.life.round(lab.now, 0, &lab.behaviour, &lab.sky, look);
        let [Order::Show(Kind::Dock, sight)] = &orders[..] else { panic!("{orders:?}") };
        let view = &sight.post["view"];
        assert_eq!((told, view["seats"].as_array().unwrap().len()), (room, seats), "{height} at {scale}");
        assert_eq!(view["more"], json!(more), "nobody is lost without a word");
        if (1..8).contains(&seats) {
            let names: Vec<String> = (seats..8).map(|key| format!("n{key}")).collect();
            assert_eq!(view["labels"]["more"], json!(names.join(", ")), "and the number says who they are");
        }
        let [_, y, _, tall] = sight.shape.spot;
        let window = f64::from(sight.place.height) / scale;
        assert!(y + tall <= window && sight.shape.outline.height <= window, "{height} at {scale}: {tall} in {window}");
    }
}

/// Whoever locks the computer is gone at once, not two minutes later.
#[test]
fn nobody_is_at_a_locked_computer() {
    assert!(!sky().is_alone(0));
    assert!(sky().is_alone(super::super::popups::IDLE_MS));
    assert!(Sky { away: true, locked: true, ..sky() }.is_alone(0));
    assert!(!Sky { away: true, ..sky() }.is_alone(0), "a film or a game");
}

// ── a chat in the dock and in the island ─────────────────────────────────────

impl Lab {
    /// A dock with two faces that is on the screen.
    fn with_dock() -> Self {
        let mut lab = Lab::open();
        lab.views.dock = Some(DockView { seats: vec![seat(1, true), seat(2, true)], ..dock_view(0) });
        lab.say();
        lab.life.ready(Kind::Dock, lab.now);
        lab
    }
    fn sight(&mut self) -> Sight {
        match self.orders().pop() {
            Some(Order::Show(_, sight)) => *sight,
            other => panic!("{other:?}"),
        }
    }
    fn open_chat(&mut self) -> Sight {
        self.views.dock.as_mut().unwrap().open = Some("1".into());
        self.sight()
    }
}

#[test]
fn a_chat_grows_out_of_a_dock_that_stands_still() {
    for edge in [Edge::Right, Edge::Left] {
        let mut lab = Lab::with_dock();
        lab.behaviour.dock.edge = edge;
        lab.views.dock.as_mut().unwrap().edge = edge;
        let closed = lab.sight();
        assert_eq!((closed.chat, lab.life.chat_place(), closed.post.get("from")), (None, None, None));
        let open = lab.open_chat();
        assert_eq!((&open.place, open.strip, open.shape.spot), (&closed.place, closed.strip, closed.shape.spot));
        assert_eq!(open.post["from"], closed.post["path"], "it grows out of what is there");
        assert_ne!(open.post["path"], closed.post["path"]);
        assert_eq!(open.post["strip"], json!({ "top": closed.strip.0, "height": closed.strip.1 }));
        let Some((Kind::Dock, [x, y, width, height])) = lab.life.chat_place() else { panic!() };
        let place = &open.place;
        assert!(x > place.x && y > place.y && x + width < place.x + place.width && y + height < place.y + place.height);
        lab.views.dock.as_mut().unwrap().open = None;
        assert_eq!(lab.sight(), closed);
        assert_eq!(lab.life.chat_place(), None);
    }
}

#[test]
fn a_dock_that_is_pulled_takes_its_chat_along() {
    let mut lab = Lab::with_dock();
    let before = lab.open_chat();
    let height = lab.life.dock_height().unwrap();
    assert_eq!(height.0, before.strip.1, "the dock alone, however high its window is");
    let (_, [x, y, ..]) = lab.life.chat_place().unwrap();
    lab.behaviour.dock.offset = 0.45;
    let after = lab.sight();
    let (_, [to_x, to_y, ..]) = lab.life.chat_place().unwrap();
    let top = |sight: &Sight| f64::from(sight.place.y) + sight.strip.0;
    assert!(top(&after) < top(&before));
    assert_eq!((to_x, f64::from(to_y - y)), (x, top(&after) - top(&before)));
}

/// Another shape is another region, another size of the page and a message it has to draw first: the faces would jump.
#[test]
fn a_dock_that_is_pulled_without_a_chat_keeps_its_shape() {
    let mut lab = Lab::with_dock();
    let first = lab.sight();
    lab.life.is_pulled = true;
    let mut tops = Vec::new();
    for step in (0..=100).chain((0..100).rev()) {
        lab.behaviour.dock.offset = f64::from(step) / 100.0;
        for order in lab.orders() {
            let Order::Show(Kind::Dock, sight) = order else { panic!() };
            assert_eq!(
                (&sight.shape, &sight.post, sight.place.height),
                (&first.shape, &first.post, first.place.height),
                "{step}"
            );
            tops.push(f64::from(sight.place.y) + sight.strip.0);
        }
    }
    let ends = tops.iter().fold((f64::MAX, f64::MIN), |(low, high), top| (low.min(*top), high.max(*top)));
    assert_eq!(ends, (0.0, 1032.0 - first.strip.1), "and it went from one end to the other");
    // Let go at the top it has room for a chat below it.
    lab.life.is_pulled = false;
    let rests = lab.sight();
    assert_eq!((rests.place.y, rests.strip.0), (0, 0.0));
}

/// Agents begin and end their work while the user writes: nothing moves under their hands.
#[test]
fn an_open_chat_keeps_its_place_and_its_height_whoever_comes_and_goes() {
    for (screen, scale, offset, pins) in [
        ([1920.0, 1032.0], 1.0, 0.5, 3),
        ([1920.0, 1032.0], 1.0, 0.75, 3),
        ([1920.0, 1032.0], 1.0, 1.0, 2),
        ([1920.0, 1032.0], 1.0, 0.0, 3),
        ([800.0, 452.0], 1.0, 0.5, 2),
        ([1280.0, 672.0], 1.0, 0.5, 3),
        ([2400.0, 1290.0], 1.25, 0.62, 3),
        ([3840.0, 2064.0], 2.0, 0.9, 1),
    ] {
        let mut lab = Lab::with_dock();
        let area = Rect::new(0.0, 0.0, screen[0], screen[1]);
        (lab.sky.monitors[0].bounds, lab.sky.monitors[0].work_area, lab.sky.monitors[0].scale) = (area, area, scale);
        lab.behaviour.dock.offset = offset;
        let of = |visitors: usize| DockView {
            seats: (0..pins + visitors).map(|key| seat(key, key < pins)).collect(),
            open: Some("0".into()),
            ..dock_view(0)
        };
        let mut edges = Vec::new();
        for visitors in [0, 1, 2, 3, 4, 5, 2, 0] {
            lab.views.dock = Some(of(visitors));
            let sight = lab.sight();
            edges.push(lab.life.chat_place().unwrap());
            assert!(sight.place.y >= 0 && f64::from(sight.place.y + sight.place.height) <= screen[1], "{screen:?} {visitors}");
            // The page gets the shape in whole pixels.
            let (region, touched) = (sight.shape.outline.region(scale), sight.shape.outline.touched(scale));
            assert_eq!(region.beyond(&touched, 2.0), 0, "{screen:?} {visitors}");
        }
        assert!(edges.iter().all(|place| *place == edges[0]), "{screen:?} at {offset}: {edges:?}");
        // Closed, it goes back into the dock where it was, and only then the window is laid out for the next one.
        lab.views.dock = Some(of(3));
        let open = lab.sight();
        lab.views.dock.as_mut().unwrap().open = None;
        let closed = lab.sight();
        assert_eq!((&closed.place, closed.strip), (&open.place, open.strip));
        assert_eq!(lab.next, Some(lab.now + BACK_MS));
        lab.wait();
        assert!(lab.life.panel.is_none() && lab.next.is_none_or(|next| next > lab.now));
    }
}

#[test]
fn a_chat_whose_dock_died_stands_alone_until_the_next_one_is_there() {
    let mut lab = Lab::with_dock();
    lab.open_chat();
    let place = lab.life.chat_place();
    lab.life.died(Kind::Dock);
    assert!(lab.life.is_chat_alone(Kind::Dock) && !lab.life.is_chat_alone(Kind::Island));
    assert_eq!(lab.say(), ["build desk-dock"]);
    assert!(lab.life.is_chat_alone(Kind::Dock));
    // Never over a film.
    lab.sky = over(sky(), EVERYWHERE, true);
    lab.say();
    assert!(!lab.life.is_chat_alone(Kind::Dock));
    lab.sky = sky();
    lab.say();
    lab.life.ready(Kind::Dock, lab.now);
    assert_eq!(lab.say(), ["show desk-dock"]);
    assert_eq!((lab.life.is_chat_alone(Kind::Dock), lab.life.chat_place()), (false, place));
}

#[test]
fn a_chat_is_out_of_sight_with_its_dock_and_comes_back_with_it() {
    let mut lab = Lab::with_dock();
    lab.open_chat();
    let place = lab.life.chat_place();
    lab.sky = over(sky(), EVERYWHERE, true);
    assert_eq!((lab.say(), lab.life.chat_place()), (vec!["hide desk-dock".to_string()], None));
    lab.sky = sky();
    assert_eq!((lab.say(), lab.life.chat_place()), (vec!["show desk-dock".to_string()], place));
    lab.life.died(Kind::Dock);
    assert_eq!(lab.life.chat_place(), None);
}

/// As wide as a card, so what was asked grows down and does not jump.
#[test]
fn the_island_grows_into_the_chat_and_back() {
    let mut lab = Lab::with_island();
    lab.views.island = Some(IslandView { chat: true, ..pill(IslandKind::Rest, "") });
    let sight = lab.sight();
    assert_eq!((sight.shape.spot, sight.chat), ([20.0, 8.0, 400.0, 560.0], Some([20.0, 8.0, 400.0, 560.0])));
    let Some((Kind::Island, [_, y, width, height])) = lab.life.chat_place() else { panic!() };
    assert_eq!((y, width, height), (sight.place.y + 14, 388, 548));
    // The size of a view before counts for nothing, and neither does one its page says now.
    lab.life.sized(lab.life.v, (200.0, 40.0));
    assert!(lab.say().is_empty());
    lab.views.island = Some(pill(IslandKind::Rest, ""));
    assert_eq!((lab.sight().shape.spot, lab.life.chat_place()), ([160.0, 8.0, 120.0, 32.0], None));
    // While a program is used there is a line above the chat, and the field below stays where it is.
    lab.views.island = Some(IslandView { chat: true, ..pill(IslandKind::Control, "Claude używa: Notatnik") });
    let used = lab.sight();
    assert_eq!((used.shape, used.chat), (sight.shape, Some([20.0, 48.0, 400.0, 520.0])));
    // A low screen.
    lab.sky.monitors[0].work_area.height = 400.0;
    lab.views.island = Some(IslandView { chat: true, ..pill(IslandKind::Rest, "") });
    assert_eq!(lab.sight().shape.spot[3], 384.0);
}

// ── the pill of the control ──────────────────────────────────────────────────

fn control() -> IslandView {
    pill(IslandKind::Control, "Claude używa: Notatnik")
}

impl Lab {
    /// The page drew what it was sent last.
    fn draws(&mut self) {
        assert!(self.life.drawn(self.life.v));
    }
    fn is_up(&self) -> bool {
        self.life.is_control_up(self.now)
    }
    /// The pill of the control is drawn.
    fn with_control() -> Self {
        let mut lab = Lab::with_island();
        lab.draws();
        assert!(!lab.is_up(), "another view is no pill of the control");
        lab.views.island = Some(control());
        assert_eq!(lab.say(), ["show desk-island"]);
        assert!(!lab.is_up(), "sent, and not drawn");
        lab.draws();
        assert!(lab.is_up());
        lab
    }
}

#[test]
fn the_pill_of_the_control_is_up_while_the_user_can_see_it() {
    let mut lab = Lab::with_control();
    // The next step says something else: a moment without the picture of it is none without the pill.
    lab.views.island = Some(pill(IslandKind::Control, "Claude używa: Paint"));
    lab.say();
    assert!(lab.is_up());
    assert!(!lab.life.drawn(0), "an older one");
    lab.now += DRAW_MS + 1;
    assert!(!lab.is_up(), "the page draws nothing any more");
    lab.draws();
    assert!(lab.is_up());
    // Hidden, and shown again: what the page drew before is not there any more.
    lab.sky.away = true;
    assert_eq!(lab.say(), ["hide desk-island"]);
    assert!(!lab.is_up());
    lab.sky.away = false;
    assert_eq!(lab.say(), ["show desk-island"]);
    assert!(!lab.is_up());
    lab.draws();
    assert!(lab.is_up());
    for dies in [|life: &mut Life| life.died(Kind::Island), Life::browser_gone, |life: &mut Life| _ = life.all_gone()] {
        let mut lab = Lab::with_control();
        dies(&mut lab.life);
        assert!(!lab.is_up());
    }
}

/// With the island switched off its window is there for the control alone, and goes with it. The next one has to be drawn again.
#[test]
fn the_pill_of_the_next_control_is_drawn_before_it_counts() {
    for is_on in [false, true] {
        let mut lab = Lab::with_control();
        lab.behaviour.island.on = is_on;
        lab.views.island = None;
        lab.say();
        // Long enough for a window without use to go.
        lab.now += KEPT_MS + 1;
        lab.say();
        lab.behaviour.island.on = true;
        lab.views.island = Some(control());
        assert!(lab.say().contains(&"build desk-island".to_string()), "{is_on}");
        lab.life.ready(Kind::Island, lab.now);
        assert_eq!(lab.say(), ["show desk-island"], "{is_on}");
        assert!(!lab.is_up(), "{is_on}: sent, and not drawn");
        lab.draws();
        assert!(lab.is_up(), "{is_on}");
    }
}

/// So nobody uses the computer behind a film or a game.
#[test]
fn over_a_full_screen_the_pill_of_the_control_is_not_up() {
    let mut lab = Lab::with_control();
    lab.sky = over(sky(), EVERYWHERE, true);
    assert_eq!(lab.say(), ["hide desk-island"]);
    assert!(!lab.is_up());
    lab.sky = sky();
    assert_eq!(lab.say(), ["show desk-island"]);
    lab.draws();
    assert!(lab.is_up());
}

#[test]
fn the_control_waits_for_no_quiet_moment() {
    let mut lab = Lab::new();
    lab.views.island = Some(control());
    assert_eq!(lab.say(), ["watch true"], "nothing before the main window");
    lab.life.main_shown(lab.now);
    lab.last_input = lab.now;
    assert_eq!(lab.say(), ["build desk-island"]);
    // The dock still does.
    lab.life.ready(Kind::Island, lab.now);
    lab.views.dock = Some(dock_view(1));
    assert_eq!(lab.say(), ["show desk-island"]);
}

/// A page that died too often is no reason to go without the pill: it is tried again as often as it may be.
#[test]
fn the_control_gets_its_window_also_after_the_island_gave_up() {
    let mut lab = Lab::with_island();
    for _ in 0..10 {
        lab.life.died(Kind::Island);
        lab.say();
        lab.life.ready(Kind::Island, lab.now);
        lab.say();
    }
    assert!(lab.life.island.gave_up);
    lab.views.island = Some(control());
    let mut orders = lab.say();
    for _ in 0..60 {
        if !orders.is_empty() {
            break;
        }
        orders = lab.wait();
    }
    assert_eq!(orders, ["build desk-island"]);
}
