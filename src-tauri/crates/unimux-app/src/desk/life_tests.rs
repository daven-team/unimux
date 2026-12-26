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
    DockView { edge: Edge::Right, tucked: false, seats: vec![], more, terminals: None, labels: Default::default() }
}
fn pill(kind: IslandKind, title: &str) -> IslandView {
    let faces = vec![Face { face: "cat".into(), color: "#a9a4f0".into(), mood: Mood::Idle }];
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

#[test]
fn somebody_who_never_stops_typing_gets_it_after_half_a_minute() {
    let mut lab = Lab::new();
    lab.views.dock = Some(dock_view(1));
    lab.life.main_shown(1_000);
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
    let first = lab.life.island_v();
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
    let v = lab.life.island_v();
    assert!(!lab.life.sized(v - 1, (300.0, 100.0)), "of the view before");
    assert!(!lab.life.sized(v, (f64::NAN, 100.0)));
    assert!(lab.life.sized(v, (331.0, 100.4)));
    assert!(!lab.life.sized(v, (331.0, 100.4)), "nothing new");
    let orders = lab.orders();
    let [Order::Show(Kind::Island, sight)] = &orders[..] else { panic!("{orders:?}") };
    assert_eq!(sight.shape.spot, [54.0, 8.0, 332.0, 101.0]);
    assert!(lab.life.sized(v, (9_000.0, 9_000.0)));
    let Some(Order::Show(_, sight)) = lab.orders().pop() else { panic!() };
    assert_eq!(sight.shape.spot, [8.0, 8.0, 424.0, 364.0], "never more than its window");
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
    let shape = dock_shape(&dock_view(4));
    assert_eq!((shape.outline.width, shape.outline.height, shape.spot), (56.0, 132.0, [0.0, 16.0, 56.0, 100.0]));
    let tucked = |edge| dock_shape(&DockView { tucked: true, edge, ..dock_view(4) }).spot;
    assert_eq!((tucked(Edge::Right), tucked(Edge::Left)), ([52.0, 46.0, 4.0, 40.0], [0.0, 46.0, 4.0, 40.0]));
}

/// The outline, the panel and the window of a dock are always of one size, on the smallest screen too.
#[test]
fn a_dock_has_as_many_seats_as_its_screen_has_room_for() {
    let seat = |key: usize| -> super::super::view::Seat {
        let look = json!({ "key": key.to_string(), "face": "cat", "color": "#a9a4f0", "mood": "idle", "name": "", "state": "rest", "label": "" });
        serde_json::from_value(look).unwrap()
    };
    let terminals = super::super::view::Terminals { waiting: 0, working: 1, label: String::new() };
    let full = DockView { seats: (0..8).map(seat).collect(), terminals: Some(terminals), ..dock_view(2) };
    // Height of the free area, scale, room, seats and those without one.
    for (height, scale, room, seats, more) in
        [(1032.0, 1.0, 20, 8, 2), (1032.0, 2.0, 10, 7, 3), (672.0, 2.0, 6, 3, 7), (672.0, 4.0, 2, 0, 10), (300.0, 3.0, 1, 0, 0)]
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
