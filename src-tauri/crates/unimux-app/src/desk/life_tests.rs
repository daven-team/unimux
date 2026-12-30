use std::collections::HashMap;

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
    let window = Seen { rect: Rect::new(rect[0], rect[1], rect[2], rect[3]), maximized: false, is_ours: false, is_glass: false };
    sky.windows.push(window);
    sky.front = is_front.then_some(window);
    sky
}
/// How long an island takes to come, and to go with its way out.
const IN_MS: i64 = 1_000;
const OUT_MS: i64 = 150 + BACK_MS;
/// The same before a full screen and before the line at the edge.
const WHOLE_MS: i64 = 500 + BACK_MS;
const LINE_MS: i64 = 1_000;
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
    /// Nothing on the desktop asks to be looked at again and again: whoever waits here waits for the island itself.
    fn go(&mut self, ms: i64) -> Vec<String> {
        let (end, mut all) = (self.now + ms, self.say());
        while let Some(next) = self.next.filter(|next| *next <= end) {
            self.now = next.max(self.now + 1);
            all.extend(self.say());
        }
        self.now = end;
        all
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
        lab.views.islands[0] = Some(pill(IslandKind::Rest, ""));
        assert_eq!(lab.say(), ["build desk-island", "watch true"]);
        lab.life.ready(Kind::Island(0), lab.now);
        assert_eq!(lab.go(IN_MS), ["show desk-island"]);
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
            Order::Leave(kind) => format!("leave {}", kind.label()),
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
    lab.views = Views { dock: Some(dock_view(1)), islands: [Some(pill(IslandKind::Rest, "")), None, None], ..Views::default() };
    assert_eq!(lab.say(), ["build desk-dock", "watch true"]);
    assert!(lab.say().is_empty());
    lab.life.ready(Kind::Dock, lab.now);
    assert_eq!(lab.say(), ["show desk-dock", "build desk-island"]);
}

#[test]
fn a_view_is_sent_once_and_again_only_when_it_says_something_else() {
    let mut lab = Lab::with_island();
    assert!(lab.say().is_empty());
    let first = lab.life.islands[0].v;
    lab.views.islands[0] = Some(pill(IslandKind::Working, "Claude Code"));
    let orders = lab.orders();
    let [Order::Show(Kind::Island(0), sight)] = &orders[..] else { panic!("{orders:?}") };
    assert_eq!((&sight.post["event"], &sight.post["view"]["title"]), (&json!("desk:island"), &json!("Claude Code")));
    assert_eq!(sight.post["view"]["v"], json!(first + 1));
    assert_eq!(sight.post["box"], json!({ "x": 180.0, "y": 8.0, "width": 80.0, "height": 32.0 }));
    assert!(sight.post["path"].as_str().unwrap().starts_with('M'));
    assert!(lab.say().is_empty());
}

#[test]
fn a_page_hears_that_faces_stand_still_as_soon_as_the_user_says_so() {
    let mut lab = Lab::with_island();
    lab.views.are_faces_still = true;
    assert_eq!(lab.sight().post["movingFaces"], json!(false));
    assert!(lab.say().is_empty());
    lab.views.are_faces_still = false;
    assert!(lab.sight().post.get("movingFaces").is_none());
}

#[test]
fn the_island_takes_the_size_its_page_asks_for() {
    let mut lab = Lab::with_island();
    lab.views.islands[0] = Some(pill(IslandKind::Ask, "Codex"));
    lab.say();
    let v = lab.life.islands[0].v;
    assert!(!lab.life.sized(Kind::Island(0), v - 1, (300.0, 100.0)), "of the view before");
    assert!(!lab.life.sized(Kind::Island(0), v, (f64::NAN, 100.0)));
    assert!(lab.life.sized(Kind::Island(0), v, (331.0, 100.4)));
    assert!(!lab.life.sized(Kind::Island(0), v, (331.0, 100.4)), "nothing new");
    let orders = lab.orders();
    let [Order::Show(Kind::Island(0), sight)] = &orders[..] else { panic!("{orders:?}") };
    assert_eq!(sight.shape.spot, [54.0, 8.0, 332.0, 101.0]);
    assert!(lab.life.sized(Kind::Island(0), v, (9_000.0, 9_000.0)));
    let Some(Order::Show(_, sight)) = lab.orders().pop() else { panic!() };
    assert_eq!(sight.shape.spot, [8.0, 8.0, 424.0, 560.0], "never more than its window");
}

#[test]
fn out_of_sight_for_a_minute_and_the_window_is_gone() {
    let mut lab = Lab::with_island();
    lab.views.islands[0] = None;
    assert_eq!(lab.say(), ["watch false"], "it goes when that holds for a moment");
    assert_eq!(lab.wait(), ["leave desk-island"], "the page draws its way out");
    assert_eq!(lab.wait(), ["hide desk-island"]);
    assert_eq!(lab.now, 11_000 + OUT_MS);
    lab.now += 30_000;
    assert!(lab.say().is_empty());
    assert_eq!(lab.wait(), ["destroy desk-island"]);
    assert_eq!((lab.now, lab.next), (11_000 + OUT_MS + KEPT_MS, None), "and nothing wakes up any more");
    // Back within the minute there is nothing to build.
    let mut lab = Lab::with_island();
    let view = lab.views.islands[0].take();
    lab.go(OUT_MS);
    lab.now += 50_000;
    lab.views.islands[0] = view;
    assert_eq!(lab.go(IN_MS), ["watch true", "show desk-island"]);
}

#[test]
fn switched_off_it_goes_as_ever() {
    let mut lab = Lab::with_island();
    lab.behaviour.island.on = false;
    assert_eq!(lab.say(), ["leave desk-island", "watch false"], "the same way as ever");
    assert_eq!(lab.go(BACK_MS), ["destroy desk-island"]);
    assert_eq!(lab.next, None);
    // On again before it is gone, it finds its window.
    let mut lab = Lab::with_island();
    lab.behaviour.island.on = false;
    lab.say();
    lab.now += BACK_MS / 2;
    lab.behaviour.island.on = true;
    assert_eq!(lab.go(5_000), ["watch true", "hide desk-island", "show desk-island"]);
    // One that nobody sees goes at once.
    lab.views.islands[0] = None;
    lab.go(OUT_MS);
    lab.behaviour.island.on = false;
    assert_eq!(lab.say(), ["destroy desk-island"]);
}

const GONE: [&str; 2] = ["leave desk-island", "hide desk-island"];

#[test]
fn a_full_screen_a_presentation_and_a_locked_computer_hide_it() {
    let away: [fn(&mut Sky); 4] = [
        |sky| *sky = over(sky.clone(), EVERYWHERE, true),
        |sky| sky.is_game = true,
        |sky| sky.is_locked = true,
        |sky| sky.is_presenting = true,
    ];
    for change in away {
        let mut lab = Lab::with_island();
        lab.views.is_awake = true;
        change(&mut lab.sky);
        let was_locked = lab.sky.is_locked;
        assert!(lab.go(490).is_empty(), "many a window does so for a blink");
        assert_eq!(lab.go(10 + BACK_MS), GONE);
        lab.sky = sky();
        assert_eq!(lab.go(if was_locked { 0 } else { IN_MS }), ["show desk-island"]);
    }
    let mut lab = Lab::with_island();
    lab.sky.is_game = true;
    assert_eq!(lab.go(WHOLE_MS + KEPT_MS), [GONE[0], GONE[1], "destroy desk-island"]);
    // The end of the film changes no window in front: it has to be looked for.
    assert!(lab.say().is_empty());
    assert_eq!(lab.next, Some(lab.now + LOOK_MS));
    lab.sky.is_game = false;
    assert_eq!(lab.wait(), ["build desk-island"]);
}

// ── several displays ─────────────────────────────────────────────────────────

fn window(rect: [f64; 4]) -> Seen {
    Seen { rect: Rect::new(rect[0], rect[1], rect[2], rect[3]), maximized: false, is_ours: false, is_glass: false }
}
fn unimux(rect: [f64; 4]) -> Seen {
    Seen { is_ours: true, ..window(rect) }
}
fn display(name: &str, x: f64, scale: f64) -> Monitor {
    let bounds = Rect::new(x, 0.0, 1920.0, 1080.0);
    Monitor { name: name.into(), bounds, work_area: Rect { height: 1032.0, ..bounds }, scale, primary: x == 0.0 }
}
/// The whole of the second display.
const BESIDE: [f64; 4] = [1920.0, 0.0, 1920.0, 1080.0];
/// Without the taskbar.
const LARGE_THERE: [f64; 4] = [1920.0, 0.0, 1920.0, 1032.0];

impl Lab {
    /// Two displays with their islands on the screen.
    fn with_two() -> Self {
        let mut lab = Self::open();
        lab.sky.monitors = vec![display("A", 0.0, 1.0), display("B", 1920.0, 1.5)];
        lab.views.islands = [Some(pill(IslandKind::Rest, "")), Some(pill(IslandKind::Rest, "")), None];
        lab.views.is_awake = true;
        let mut orders = lab.say();
        lab.life.ready(Kind::Island(0), lab.now);
        orders.extend(lab.say());
        lab.life.ready(Kind::Island(1), lab.now);
        orders.extend(lab.go(IN_MS));
        assert_eq!(orders.iter().filter(|order| order.starts_with("show")).count(), 2, "{orders:?}");
        lab
    }
    fn has_pill(&self, n: usize) -> bool {
        self.life.pills()[n]
    }
}

#[test]
fn every_display_has_its_island_at_the_top_in_the_middle() {
    let mut lab = Lab::with_two();
    let views = lab.views.clone();
    lab.views.islands.iter_mut().flatten().for_each(|view| view.title = "x".into());
    let place = |order: Order| {
        let Order::Show(kind, sight) = order else { panic!("{order:?}") };
        let [x, y, width, _] = sight.shape.spot;
        let middle = f64::from(sight.place.x) + (x + width / 2.0) * sight.place.scale;
        (kind, middle, f64::from(sight.place.y) + y * sight.place.scale)
    };
    let places: Vec<_> = lab.orders().into_iter().map(place).collect();
    assert_eq!(places, [(Kind::Island(0), 960.0, 8.0), (Kind::Island(1), 2880.0, 12.0)]);
    lab.views = views;
    let shown = lab.life.islands_shown(&lab.sky);
    assert_eq!(shown.iter().map(|(n, screen)| (*n, screen.x)).collect::<Vec<_>>(), [(0, 0.0), (1, 1920.0)]);
}

/// What the user asked for: there where unimux is not.
#[test]
fn unimux_takes_only_the_island_of_its_own_display() {
    for rect in [EVERYWHERE, [0.0, 0.0, 1920.0, 1032.0], [600.0, 0.0, 800.0, 500.0]] {
        let mut lab = Lab::with_two();
        lab.sky.windows = vec![unimux(rect)];
        lab.sky.front = lab.sky.windows.first().copied();
        assert_eq!(lab.go(5_000), GONE, "{rect:?}");
        assert!(!lab.has_pill(0) && lab.has_pill(1) && lab.life.may_tell());
        // On the other one.
        lab.sky.windows = vec![unimux([rect[0] + 1920.0, rect[1], rect[2], rect[3]])];
        let orders = lab.go(5_000);
        assert_eq!(orders.len(), 3, "{orders:?}");
        assert!(lab.has_pill(0) && !lab.has_pill(1));
    }
}

#[test]
fn a_film_or_a_game_takes_only_its_own_display() {
    // The user types on the first one while the film goes on beside it.
    let film = |sky: &mut Sky| (sky.windows, sky.front) = (vec![window([100.0, 200.0, 900.0, 700.0]), window(BESIDE)], None);
    // The game is in front.
    let game = |sky: &mut Sky| (sky.is_game, sky.front) = (true, Some(window(BESIDE)));
    for change in [film as fn(&mut Sky), game] {
        let mut lab = Lab::with_two();
        change(&mut lab.sky);
        assert_eq!(lab.go(5_000), ["leave desk-island-1", "hide desk-island-1"]);
        assert!(lab.has_pill(0) && lab.life.may_tell());
        // On both: nothing here can tell anything.
        lab.sky.windows.push(window(EVERYWHERE));
        lab.go(5_000);
        assert!(!lab.has_pill(0) && !lab.life.may_tell());
    }
}

/// The remark was that it vanishes and appears. A program that comes to the front changes nothing for who works.
#[test]
fn a_window_over_the_island_of_who_works_changes_nothing() {
    let mut lab = Lab::with_two();
    for rect in [LARGE_THERE, [2_400.0, 0.0, 900.0, 600.0], [0.0; 4], LARGE_THERE] {
        lab.sky.windows = vec![window(rect)];
        assert!(lab.go(60_000).is_empty(), "{rect:?}");
    }
    // Asleep it is a line at the edge, once.
    lab.views.is_awake = false;
    assert_eq!(lab.go(5_000), ["show desk-island-1"]);
    assert!(!lab.has_pill(1) && lab.life.is_island_shown(1));
    for rect in [[0.0; 4], LARGE_THERE, [0.0; 4]] {
        lab.sky.windows = vec![window(rect)];
        assert!(lab.go(60_000).is_empty(), "{rect:?}");
    }
    lab.views.is_awake = true;
    assert_eq!(lab.go(5_000), ["show desk-island-1"], "work brings it back");
}

#[test]
fn the_line_at_the_edge_becomes_the_pill_under_the_pointer() {
    let mut lab = Lab::with_two();
    lab.views.is_awake = false;
    lab.sky.windows = vec![window(EVERYWHERE), window(LARGE_THERE)];
    lab.sky.windows[0].rect.height = 1032.0;
    let line = |lab: &mut Lab| {
        lab.now += 1_000;
        lab.say();
        lab.now += LINE_MS;
        let orders = lab.orders();
        orders.into_iter().find_map(|order| match order {
            Order::Show(Kind::Island(1), sight) => Some(*sight),
            _ => None,
        })
    };
    let handle = line(&mut lab).unwrap();
    assert_eq!((handle.shape.spot, &handle.post["view"]["tucked"]), ([200.0, 0.0, 40.0, 4.0], &json!(true)));
    let holds = |sight: &Sight, x: f64, y: f64| {
        let [left, top, width, height] = sight.shape.spot;
        x >= left && x < left + width && y >= top && y < top + height
            || sight.shape.outline.also.is_some() && y < 9.0 && x >= left && x < left + width
    };
    assert!(holds(&handle, 220.0, 1.0));
    lab.views.touched = Some(1);
    let pill = line(&mut lab).unwrap();
    assert!(pill.shape.spot[1] == 8.0 && pill.post["view"].get("tucked").is_none());
    assert!(holds(&pill, 220.0, 1.0), "the pointer at the edge is still on it");
    lab.views.touched = None;
    assert_eq!(line(&mut lab).unwrap().shape, handle.shape);
}

#[test]
fn a_third_display_gets_one_a_fourth_does_not_and_each_keeps_its_own() {
    let mut lab = Lab::with_two();
    let all = ["A", "B", "C", "D"].into_iter().enumerate().map(|(n, name)| display(name, n as f64 * 1920.0, 1.0));
    let all: Vec<Monitor> = all.collect();
    lab.sky.monitors = all.clone();
    lab.life.follow(lab.now, &lab.sky);
    let names = |lab: &Lab| lab.life.islands.each_ref().map(|isle| isle.screen.clone().unwrap_or_default());
    assert_eq!(names(&lab), ["A", "B", "C"]);
    // B goes: only its island does.
    lab.sky.monitors = vec![all[0].clone(), all[2].clone()];
    assert_eq!(names(&lab), ["A", "B", "C"]);
    let orders = lab.go(LOST_MS);
    assert!(orders.contains(&"destroy desk-island-1".to_string()), "{orders:?}");
    assert_eq!(names(&lab), ["A", "", "C"]);
    // While the computer is locked Windows may name none at all.
    lab.sky.monitors.clear();
    lab.life.follow(lab.now, &lab.sky);
    assert_eq!(names(&lab), ["A", "", "C"]);
    lab.sky.monitors = all;
    lab.life.follow(lab.now, &lab.sky);
    assert_eq!(names(&lab), ["A", "B", "C"]);
}

#[test]
fn the_chat_of_an_unplugged_display_goes_to_the_main_one() {
    let mut lab = Lab::with_two();
    lab.views.islands[1].as_mut().unwrap().chat = true;
    lab.say();
    assert_eq!(lab.life.chat_place().unwrap().0, Kind::Island(1));
    assert_eq!(lab.life.refuge(Kind::Island(1), &lab.sky), None);
    lab.sky.monitors.pop();
    assert_eq!(lab.go(LOST_MS - 1), ["leave desk-island-1", "hide desk-island-1"]);
    assert_eq!(lab.life.refuge(Kind::Island(1), &lab.sky), None, "it may be back in a moment");
    lab.now += 1;
    lab.life.follow(lab.now, &lab.sky);
    assert_eq!(lab.life.refuge(Kind::Island(1), &lab.sky), Some(Kind::Island(0)));
    assert_eq!([Kind::Dock, Kind::Island(0)].map(|kind| lab.life.refuge(kind, &lab.sky)), [None, None]);
    // The service gives it to that island before the round: there is no moment without a place.
    lab.views.islands = [lab.views.islands[1].take(), None, None];
    assert_eq!(lab.say(), ["destroy desk-island-1", "show desk-island"]);
    assert_eq!(lab.life.chat_place().unwrap().0, Kind::Island(0));
}

/// An open chat stays where it is, over unimux too.
#[test]
fn an_open_chat_keeps_the_island_of_its_display() {
    let mut lab = Lab::with_two();
    lab.views.islands[1].as_mut().unwrap().chat = true;
    lab.say();
    lab.sky.windows = vec![unimux(LARGE_THERE)];
    assert!(lab.go(60_000).is_empty());
    // Never over a film. It is still open, and back at once.
    lab.sky.windows = vec![window(BESIDE)];
    assert_eq!(lab.go(WHOLE_MS), ["leave desk-island-1", "hide desk-island-1"]);
    lab.sky.windows = vec![unimux(LARGE_THERE)];
    assert_eq!(lab.say(), ["show desk-island-1"]);
    lab.sky.is_locked = true;
    assert_eq!(lab.go(WHOLE_MS).len(), 4);
}

const AWAY: [&str; 2] = ["leave desk-dock", "hide desk-dock"];

/// The dock stays one. Where unimux has its display it is away, unless its chat is open or the user asks for it.
#[test]
fn the_dock_goes_where_unimux_or_a_film_has_its_display() {
    for rect in [unimux(EVERYWHERE), unimux([600.0, 0.0, 800.0, 500.0]), window(EVERYWHERE)] {
        let mut lab = Lab::with_dock();
        lab.say();
        lab.sky.windows = vec![rect];
        assert_eq!(lab.go(if rect.is_ours { OUT_MS } else { WHOLE_MS }), AWAY);
        assert!(lab.life.is_dock_waiting());
        lab.sky.windows.clear();
        assert_eq!(lab.go(IN_MS), ["show desk-dock"]);
        assert!(!lab.life.is_dock_waiting());
        // On another display it stays.
        lab.sky.monitors.push(display("B", 1920.0, 1.0));
        lab.sky.windows = vec![Seen { rect: Rect { x: rect.rect.x + 1920.0, ..rect.rect }, ..rect }];
        assert!(lab.go(5_000).is_empty());
    }
    let mut lab = Lab::with_dock();
    lab.open_chat();
    lab.sky.windows = vec![unimux(EVERYWHERE)];
    assert!(lab.go(5_000).is_empty(), "its chat is open");
    lab.views.dock.as_mut().unwrap().open = None;
    lab.views.keeps_dock = true;
    assert!(!lab.go(5_000).iter().any(|order| order.contains("hide")), "somebody looks for it");
    lab.views.keeps_dock = false;
    assert_eq!(lab.go(OUT_MS), AWAY);
}

#[test]
fn a_covered_place_of_the_dock_is_told_and_is_free_again_after_two_seconds() {
    let mut lab = Lab::open();
    let ask = |lab: &mut Lab| {
        let mut told = Spotted::default();
        let (_, next) = lab.life.round(lab.now, 0, &lab.behaviour.clone(), &lab.sky.clone(), |dock, _| {
            told = dock;
            Views { waits: true, ..Views::default() }
        });
        ((told.covered, told.free), next)
    };
    lab.sky = over(sky(), [0.0, 0.0, 1920.0, 700.0], true);
    let (told, next) = ask(&mut lab);
    assert_eq!(told, (true, false));
    assert_eq!(next, Some(lab.now + LOOK_MS), "no event says that the window got smaller with its button");
    lab.now += 1;
    lab.sky = sky();
    assert_eq!(ask(&mut lab).0, (false, false));
    lab.now += FREE_MS;
    assert_eq!(ask(&mut lab).0, (false, true));
}

#[test]
fn a_page_that_dies_comes_back_three_times_a_minute_and_no_more() {
    let mut lab = Lab::with_island();
    for _ in 0..3 {
        lab.now += 1_000;
        lab.life.died(Kind::Island(0));
        assert_eq!(lab.say(), ["build desk-island"]);
        lab.life.ready(Kind::Island(0), lab.now);
        assert_eq!(lab.say(), ["show desk-island"]);
    }
    lab.life.died(Kind::Island(0));
    assert!(lab.say().is_empty());
    lab.now += 600_000;
    assert!(lab.say().is_empty(), "it gave up");
    let mut asked = Lab { life: std::mem::take(&mut lab.life), sky: sky(), ..Lab::open() };
    asked.views.islands[0] = lab.views.islands[0].clone();
    asked.life.try_again(Kind::Island(0));
    assert_eq!(asked.say(), ["build desk-island"], "somebody who asks for it gets another try");
    lab = Lab::with_island();
    // The switch is the way back.
    lab.behaviour.island.on = false;
    lab.go(BACK_MS);
    lab.behaviour.island.on = true;
    assert_eq!(lab.say(), ["build desk-island", "watch true"]);
}

#[test]
fn a_page_that_never_answers_is_a_dead_one() {
    let mut lab = Lab::open();
    lab.views.islands[0] = Some(pill(IslandKind::Rest, ""));
    lab.say();
    assert!(lab.go(BUILD_MS - 1).is_empty());
    assert_eq!(lab.go(1), ["destroy desk-island", "build desk-island"]);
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
    let [Order::Show(Kind::Island(0), sight)] = &orders[..] else { panic!("{orders:?}") };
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
    assert!(Sky { is_locked: true, ..sky() }.is_alone(0));
    assert!(!Sky { is_game: true, ..sky() }.is_alone(0), "a film or a game");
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

/// Pulled over unimux or a film it went from the hand, and the pull with it.
#[test]
fn a_dock_in_the_hand_stays_wherever_it_is_pulled() {
    for (over, holds) in [(unimux(EVERYWHERE), OUT_MS), (window(EVERYWHERE), WHOLE_MS)] {
        let mut lab = Lab::with_dock();
        lab.say();
        lab.life.is_pulled = true;
        lab.sky.windows = vec![over];
        assert!(lab.go(10_000).is_empty(), "{over:?}");
        // Dropped, it goes the soft way, and only then.
        lab.life.is_pulled = false;
        assert!(lab.go(holds - BACK_MS - 1).is_empty());
        assert_eq!(lab.go(BACK_MS + 1), AWAY);
        assert!(lab.life.is_dock_waiting());
    }
}

/// A view of another kind began with the smallest pill, so its words were cut until the page had answered.
#[test]
fn a_pill_that_says_something_else_begins_as_wide_as_the_last_one() {
    let mut lab = Lab::with_island();
    let wide = |lab: &Lab| lab.life.islands[0].surface.shown.as_ref().unwrap().shape.spot[2];
    let asks = |lab: &mut Lab, width: f64| lab.life.sized(Kind::Island(0), lab.life.islands[0].v, (width, 32.0));
    asks(&mut lab, 232.0);
    lab.say();
    for (kind, width) in [(IslandKind::Ask, 248.0), (IslandKind::Ready, 204.0), (IslandKind::Failed, 310.0)] {
        let before = wide(&lab);
        lab.views.islands[0] = Some(pill(kind, "Claude Code"));
        lab.say();
        assert_eq!(wide(&lab), before, "{kind:?}");
        asks(&mut lab, width);
        lab.say();
        assert_eq!(wide(&lab), width);
    }
    // A card has a size of its own, and the pill after it the one it had.
    let card = IslandView { open: true, ..pill(IslandKind::Failed, "Claude Code") };
    lab.views.islands[0] = Some(card);
    lab.say();
    assert_eq!(wide(&lab), CARD.0);
    asks(&mut lab, 400.0);
    lab.views.islands[0] = Some(pill(IslandKind::Failed, "Claude Code"));
    lab.say();
    assert_eq!(wide(&lab), 310.0);
    // Also when it comes back.
    lab.sky.windows = vec![unimux(EVERYWHERE)];
    lab.go(OUT_MS);
    lab.sky.windows.clear();
    lab.go(IN_MS);
    assert_eq!(wide(&lab), 310.0);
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
    assert!(lab.life.is_chat_alone(Kind::Dock) && !lab.life.is_chat_alone(Kind::Island(0)));
    assert_eq!(lab.say(), ["build desk-dock"]);
    assert!(lab.life.is_chat_alone(Kind::Dock));
    // Never over a film.
    lab.sky = over(sky(), EVERYWHERE, true);
    lab.go(WHOLE_MS);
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
    assert_eq!((lab.go(WHOLE_MS), lab.life.chat_place()), (AWAY.map(str::to_string).to_vec(), None));
    lab.sky = sky();
    assert_eq!((lab.say(), lab.life.chat_place()), (vec!["show desk-dock".to_string()], place));
    lab.life.died(Kind::Dock);
    assert_eq!(lab.life.chat_place(), None);
}

/// As wide as a card, so what was asked grows down and does not jump.
#[test]
fn the_island_grows_into_the_chat_and_back() {
    let mut lab = Lab::with_island();
    lab.views.islands[0] = Some(IslandView { chat: true, ..pill(IslandKind::Rest, "") });
    let sight = lab.sight();
    assert_eq!((sight.shape.spot, sight.chat), ([20.0, 8.0, 400.0, 560.0], Some([20.0, 8.0, 400.0, 560.0])));
    let Some((Kind::Island(0), [_, y, width, height])) = lab.life.chat_place() else { panic!() };
    assert_eq!((y, width, height), (sight.place.y + 14, 388, 548));
    // The size of a view before counts for nothing, and neither does one its page says now.
    lab.life.sized(Kind::Island(0), lab.life.islands[0].v, (200.0, 40.0));
    assert!(lab.say().is_empty());
    lab.views.islands[0] = Some(pill(IslandKind::Rest, ""));
    assert_eq!((lab.sight().shape.spot, lab.life.chat_place()), ([180.0, 8.0, 80.0, 32.0], None));
    // While a program is used there is a line above the chat, and the field below stays where it is.
    lab.views.islands[0] = Some(IslandView { chat: true, ..pill(IslandKind::Control, "Claude używa: Notatnik") });
    let used = lab.sight();
    assert_eq!((used.shape, used.chat), (sight.shape, Some([20.0, 48.0, 400.0, 520.0])));
    // A low screen.
    lab.sky.monitors[0].work_area.height = 400.0;
    lab.views.islands[0] = Some(IslandView { chat: true, ..pill(IslandKind::Rest, "") });
    assert_eq!(lab.sight().shape.spot[3], 384.0);
}

// ── the pill of the control ──────────────────────────────────────────────────

fn control() -> IslandView {
    pill(IslandKind::Control, "Claude używa: Notatnik")
}

impl Lab {
    /// The page drew what it was sent last.
    fn draws(&mut self) {
        assert!(self.life.drawn(Kind::Island(0), self.life.islands[0].v));
    }
    /// And nothing lies above it.
    fn is_up(&mut self) -> bool {
        self.life.controls().into_iter().for_each(|kind| self.life.seen_on_top(kind, true, self.now));
        self.life.is_control_up(self.now)
    }
    /// The pill of the control is drawn.
    fn with_control() -> Self {
        let mut lab = Lab::with_island();
        lab.draws();
        assert!(!lab.is_up(), "another view is no pill of the control");
        lab.views.islands[0] = Some(control());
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
    lab.views.islands[0] = Some(pill(IslandKind::Control, "Claude używa: Paint"));
    lab.say();
    assert!(lab.is_up());
    assert!(!lab.life.drawn(Kind::Island(0), 0), "an older one");
    lab.now += DRAW_MS + 1;
    assert!(!lab.is_up(), "the page draws nothing any more");
    lab.draws();
    assert!(lab.is_up());
    // Hidden, and shown again: what the page drew before is not there any more.
    lab.sky.is_game = true;
    assert_eq!(lab.go(WHOLE_MS), GONE);
    assert!(!lab.is_up());
    lab.sky.is_game = false;
    assert_eq!(lab.say(), ["show desk-island"]);
    assert!(!lab.is_up());
    lab.draws();
    assert!(lab.is_up());
    for dies in [|life: &mut Life| life.died(Kind::Island(0)), Life::browser_gone, |life: &mut Life| _ = life.all_gone(Why::Woke)]
    {
        let mut lab = Lab::with_control();
        dies(&mut lab.life);
        assert!(!lab.is_up());
    }
}

/// The calm of the island looks past what only passes by and past what one may look through. Whoever lets an agent use the
/// computer does not: the pill and its button have to be on top, seen there a moment ago.
#[test]
fn a_covered_pill_of_the_control_is_not_up() {
    let mut lab = Lab::with_control();
    assert!(matches!(lab.life.controls()[..], [(Kind::Island(0), _)]));
    let one = |lab: &Lab| lab.life.controls()[0];
    // A window of glass over the whole display.
    lab.sky.windows = vec![Seen { is_glass: true, ..window(EVERYWHERE) }];
    lab.life.seen_on_top(one(&lab), false, lab.now);
    assert!(lab.go(5_000).is_empty(), "it stays, and is no way to use the computer");
    assert!(!lab.life.is_control_up(lab.now));
    lab.life.seen_on_top(one(&lab), true, lab.now);
    assert!(lab.life.is_control_up(lab.now + TOP_MS) && !lab.life.is_control_up(lab.now + TOP_MS + 1), "nobody looked again");
    // Moved to another place, or shown again, it has to be seen there first.
    let before = one(&lab);
    lab.sky.monitors[0] = display("A", 0.0, 1.5);
    assert_eq!(lab.say(), ["show desk-island"]);
    lab.life.seen_on_top(before, true, lab.now);
    assert!(!lab.life.is_control_up(lab.now), "who looked before says nothing about the new place");
    let before = one(&lab);
    lab.life.seen_on_top(before, true, lab.now);
    assert!(lab.life.is_control_up(lab.now));
    lab.sky.is_locked = true;
    lab.go(WHOLE_MS);
    assert!(lab.life.controls().is_empty());
    lab.life.seen_on_top(before, true, lab.now);
    lab.sky.is_locked = false;
    lab.say();
    lab.draws();
    assert!(!lab.life.is_control_up(lab.now));
    lab.life.seen_on_top(one(&lab), true, lab.now);
    assert!(lab.life.is_control_up(lab.now));
}

/// With the island switched off its window is there for the control alone, and goes with it. The next one has to be drawn again.
#[test]
fn the_pill_of_the_next_control_is_drawn_before_it_counts() {
    for is_on in [false, true] {
        let mut lab = Lab::with_control();
        lab.behaviour.island.on = is_on;
        lab.views.islands[0] = None;
        lab.say();
        // Long enough for a window without use to go.
        lab.go(OUT_MS + KEPT_MS);
        lab.behaviour.island.on = true;
        lab.views.islands[0] = Some(control());
        assert!(lab.say().contains(&"build desk-island".to_string()), "{is_on}");
        lab.life.ready(Kind::Island(0), lab.now);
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
    assert_eq!(lab.go(WHOLE_MS), GONE);
    assert!(!lab.is_up());
    lab.sky = sky();
    assert_eq!(lab.say(), ["show desk-island"]);
    lab.draws();
    assert!(lab.is_up());
}

#[test]
fn the_control_waits_for_no_quiet_moment() {
    let mut lab = Lab::new();
    lab.views.islands[0] = Some(control());
    assert_eq!(lab.say(), ["watch true"], "nothing before the main window");
    lab.life.main_shown(lab.now);
    lab.last_input = lab.now;
    assert_eq!(lab.say(), ["build desk-island"]);
    // The dock still does.
    lab.life.ready(Kind::Island(0), lab.now);
    lab.views.dock = Some(dock_view(1));
    assert_eq!(lab.say(), ["show desk-island"]);
}

/// A page that died too often is no reason to go without the pill: it is tried again as often as it may be.
#[test]
fn the_control_gets_its_window_also_after_the_island_gave_up() {
    let mut lab = Lab::with_island();
    for _ in 0..10 {
        lab.life.died(Kind::Island(0));
        lab.say();
        lab.life.ready(Kind::Island(0), lab.now);
        lab.say();
    }
    assert!(lab.life.islands[0].surface.gave_up);
    lab.views.islands[0] = Some(control());
    let mut orders = lab.say();
    for _ in 0..60 {
        if !orders.is_empty() {
            break;
        }
        orders = lab.wait();
    }
    assert_eq!(orders, ["build desk-island"]);
}

// ── nothing comes or goes without a reason ───────────────────────────────────

/// Displays that wake up go and come back within a moment, some under another name.
#[test]
fn a_display_that_is_back_at_once_keeps_its_island() {
    for name in ["B", "C"] {
        let mut lab = Lab::with_two();
        lab.life.take_changes();
        let both = lab.sky.monitors.clone();
        lab.sky.monitors.pop();
        lab.go(LOST_MS - 500);
        lab.sky.monitors = vec![both[0].clone(), Monitor { name: name.into(), ..both[1].clone() }];
        assert_eq!(lab.go(5_000), ["show desk-island-1"], "{name}: neither built again nor somewhere else");
        let whys: Vec<_> = lab.life.take_changes().into_iter().map(|change| (change.kind, change.is, change.why)).collect();
        let (island, back) = (Kind::Island(1), (Rest::Pill, Why::Awake));
        assert_eq!(whys, [(island, Rest::Away, Why::NoDisplay), (island, back.0, back.1)]);
    }
}

/// The computer leaves its desk: another display is the main one from one moment to the next. Its island is the one that is there.
#[test]
fn another_display_instead_of_one_takes_its_island() {
    let mut lab = Lab::with_two();
    let old = std::mem::replace(&mut lab.sky.monitors, vec![display("C", 0.0, 1.5)]);
    lab.sky.monitors[0].bounds.width = 2560.0;
    let orders = lab.go(LOST_MS);
    assert_eq!(orders, ["show desk-island", "leave desk-island-1", "hide desk-island-1", "destroy desk-island-1"]);
    // Two at once: each finds the one at its place, whatever the order.
    let mut lab = Lab::with_two();
    lab.sky.monitors = vec![Monitor { name: "Y".into(), ..old[1].clone() }, Monitor { name: "X".into(), ..old[0].clone() }];
    assert!(lab.go(5_000).is_empty());
    assert_eq!(lab.life.islands.each_ref().map(|isle| isle.screen.clone().unwrap_or_default()), ["X", "Y", ""]);
    // A fourth display becomes the main one: it is never without, and the third gives its own.
    lab.sky.monitors =
        ["X", "Y", "Z", "W"].into_iter().zip(0..).map(|(name, n)| display(name, f64::from(n) * 1920.0, 1.0)).collect();
    lab.life.follow(lab.now, &lab.sky);
    lab.sky.monitors.iter_mut().for_each(|monitor| monitor.primary = monitor.name == "W");
    lab.life.follow(lab.now, &lab.sky);
    assert_eq!(lab.life.islands.each_ref().map(|isle| isle.screen.clone().unwrap_or_default()), ["X", "Y", "W"]);
}

#[test]
fn the_dock_waits_for_the_display_the_user_chose() {
    let mut lab = Lab::with_dock();
    lab.sky.monitors = vec![display("A", 0.0, 1.0), display("B", 1920.0, 1.0)];
    lab.behaviour.dock.screen = Some("B".into());
    lab.go(1_000);
    let gone = lab.sky.monitors.pop();
    assert_eq!(lab.go(LOST_MS - 100), AWAY);
    lab.sky.monitors.extend(gone.clone());
    assert_eq!(lab.sight().place.screen.x, 1920.0, "it was never on the other one");
    lab.sky.monitors.pop();
    lab.go(LOST_MS - 1);
    lab.now += 1;
    assert_eq!(lab.sight().place.screen.x, 0.0, "unplugged for good");
}

/// Over the switcher of the windows Windows names no window in front. The game is where it was.
#[test]
fn a_game_keeps_its_display_whatever_is_in_front() {
    let mut lab = Lab::with_two();
    lab.sky.is_game = true;
    for front in [Some(window(BESIDE)), None, Some(window(BESIDE))] {
        (lab.sky.windows, lab.sky.front) = (vec![window(BESIDE)], front);
        lab.go(3_000);
        assert_eq!([lab.has_pill(0), lab.has_pill(1)], [true, false], "{front:?}");
    }
    let whys: Vec<_> = lab.life.take_changes().iter().map(|change| (change.kind, change.is)).collect();
    let on = |n| (Kind::Island(n), Rest::Pill);
    assert_eq!(whys, [on(0), on(1), (Kind::Island(1), Rest::Away)]);
}

/// What the log says: which window, how it stands, why, and who has the top of its display. No name of any program.
#[test]
fn every_change_says_why() {
    let mut lab = Lab::with_two();
    let shown = "on the screen (an agent works or has news; at the top: nobody)";
    let lines = |lab: &mut Lab| lab.life.take_changes().iter().map(Change::line).collect::<Vec<_>>();
    assert_eq!(lines(&mut lab), [format!("desk-island: {shown}"), format!("desk-island-1: {shown}")]);
    lab.sky.windows = vec![unimux(EVERYWHERE)];
    lab.go(1_000);
    assert_eq!(lines(&mut lab), ["desk-island: away (unimux has the top of the display; at the top: unimux)"]);
    lab.sky.windows = vec![window(LARGE_THERE)];
    lab.go(IN_MS);
    assert_eq!(lines(&mut lab), [format!("desk-island: {shown}")]);
    lab.views.is_awake = false;
    lab.go(LINE_MS);
    assert_eq!(lines(&mut lab), ["desk-island-1: a line at the edge (asleep, and a program covers it; at the top: a program)"]);
    lab.life.died(Kind::Island(1));
    lab.say();
    assert_eq!(lines(&mut lab), ["desk-island-1: away (its page ended; at the top: a program)"]);
    lab.behaviour.island.on = false;
    lab.say();
    let off = "away (switched off, hidden by the user or nothing to show; at the top: nobody)";
    assert_eq!(lines(&mut lab), [format!("desk-island: {off}")]);
}

/// A quarter of an hour of two displays, made up from a fixed seed, as the thread of the desktop sees it: it looks when Windows
/// says that another window is in front, when something wants to hold, and else every 2 s. The user swaps unimux and a browser on
/// the first display. All the time something passes by on both: Start, Alt+Tab, banners, menus, tips, things that are dragged,
/// windows nobody can see, tools that take pictures of the screen, windows that are there for a blink, the island of another
/// unimux, displays that go and come back, a computer that is locked for a blink. Agents work, ask and are ready.
#[test]
fn a_quarter_of_an_hour_with_everything_that_passes_by() {
    use super::super::place::{Traits, takes_room};
    let mut seed = 7_i64;
    let mut random = move |most: i64| {
        seed = seed * 16_807 % 2_147_483_647;
        seed % most
    };
    let on = |n: f64, [x, y, width, height]: [f64; 4]| [x + 1920.0 * n, y, width, height];
    let place = [700.0, 0.0, 500.0, 300.0];
    let app = Traits { class: "App", alpha: Some(255), ..Traits::default() };
    let named = |class| Traits { class, is_of_shell: true, ..app };
    // What it is, where, for how long at the least and at the most, and whether Windows says that it came to the front.
    let passing: [(Traits, [f64; 4], [i64; 2], bool); 11] = [
        (named("Windows.UI.Core.CoreWindow"), EVERYWHERE, [300, 6_000], true),
        (named("XamlExplorerHostIslandWindow"), EVERYWHERE, [200, 3_000], true),
        (named("Windows.UI.Core.CoreWindow"), [1500.0, 850.0, 400.0, 180.0], [5_000, 5_000], false),
        (named("#32768"), place, [300, 4_000], false),
        (named("tooltips_class32"), [900.0, 10.0, 200.0, 30.0], [500, 3_000], false),
        (named("SysDragImage"), place, [300, 3_000], false),
        (Traits { alpha: Some(0), ..app }, EVERYWHERE, [1_000, 20_000], false),
        (Traits { alpha: None, ..app }, EVERYWHERE, [800, 3_000], true),
        (app, EVERYWHERE, [20, 300], true),
        (Traits { is_aside: true, ..app }, [740.0, 0.0, 440.0, 576.0], [1_000, 20_000], false),
        (app, place, [100, 5_000], true),
    ];
    let mut lab = Lab::with_two();
    lab.life.take_changes();
    let mut truth = lab.sky.clone();
    let browser = Seen { maximized: true, ..window([0.0, 0.0, 1920.0, 1032.0]) };
    let mut first = [Seen { is_ours: true, ..browser }, browser];
    let (mut others, mut seen_at): (Vec<(i64, Seen)>, i64) = (Vec::new(), 0);
    let (mut swap, mut swapped, mut swaps, mut pass, mut passes) = (0, 0, 0, 0, 0);
    let (mut display_at, mut lock_at, mut news_at, mut reason_at) = (20_000, 45_000, 5_000, 0);
    let (mut lost, mut whys): (i64, HashMap<(usize, Rest, Why), u32>) = (0, HashMap::new());
    let mut log = Vec::new();
    let both = truth.monitors.clone();
    let began = lab.now;
    for now in (0..900_000_i64).step_by(10) {
        let mut is_told = false;
        if now >= swap {
            swap = now + if random(2) == 0 { 1_000 + random(5_000) } else { 10_000 + random(40_000) };
            first.reverse();
            (swaps, swapped, is_told) = (swaps + 1, now, true);
        }
        if now >= pass {
            pass = now + 300 + random(4_000);
            let (traits, rect, [least, most], is_front) = passing[random(11) as usize];
            if takes_room(&traits) {
                let is_glass = traits.alpha.is_none();
                others.push((now + least + random(most - least + 1), Seen { is_glass, ..window(on(random(2) as f64, rect)) }));
            }
            (passes, is_told) = (passes + 1, is_told | is_front);
        }
        let before = others.len();
        others.retain(|(until, _)| now < *until);
        is_told |= others.len() < before && random(2) == 0;
        if now >= display_at {
            let is_back = truth.monitors.len() == 2;
            let name = if random(2) == 0 { "B" } else { "C" };
            truth.monitors = if is_back {
                both[..1].to_vec()
            } else {
                vec![both[0].clone(), Monitor { name: name.into(), ..both[1].clone() }]
            };
            display_at = now + if is_back { 100 + random(1_200) } else { 60_000 + random(60_000) };
            (lost, is_told) = (lost + i64::from(is_back), true);
        }
        if now >= lock_at {
            truth.is_locked = !truth.is_locked;
            lock_at = now + if truth.is_locked { 50 + random(300) } else { 60_000 + random(60_000) };
            is_told = true;
        }
        if now >= news_at {
            // Works, asks, is ready, in quick turns.
            news_at = now + 400 + random(9_000);
            let kind = [IslandKind::Working, IslandKind::Ask, IslandKind::Ready][random(3) as usize];
            lab.views.is_news = kind != IslandKind::Working;
            let view = Some(pill(kind, if lab.views.is_news { "Claude Code" } else { "" }));
            lab.views.islands = [view.clone(), view, None];
            is_told = true;
        }
        truth.windows = others.iter().map(|(_, seen)| *seen).chain(first).collect();
        if matches!(truth.top(&place::island(&truth.monitors[0], ISLAND)), Top::Ours | Top::Full) {
            reason_at = now;
        }
        lab.now = began + now;
        if !is_told && lab.next.is_none_or(|next| lab.now < next) {
            continue;
        }
        if is_told || lab.life.is_deciding(lab.now) || now - seen_at >= LOOK_MS - 100 {
            (lab.sky, seen_at) = (truth.clone(), now);
        }
        lab.say();
        for change in lab.life.take_changes() {
            let Kind::Island(n) = change.kind else { panic!("{change:?}") };
            log.push(format!("{now} {}", change.line()));
            *whys.entry((usize::from(n), change.is, change.why)).or_default() += 1;
            // It goes only while there is a reason, and is back soon after the end of the last one.
            let is_answer = n == 1 || now - reason_at <= if change.is == Rest::Away { 0 } else { 3_100 };
            assert!(
                is_answer,
                "{log:#?} {now}, {} ms after a swap, {} ms after a reason: {}",
                now - swapped,
                now - reason_at,
                change.line()
            );
        }
    }
    let mut table: Vec<String> = whys.iter().map(|((n, is, why), count)| format!("{n} {is:?} {why:?}: {count}")).collect();
    table.sort();
    println!("{swaps} swaps, {passes} passed by, {lost} times without the second display: {table:?}");
    let count = |n, is, why| whys.get(&(n, is, why)).copied().unwrap_or(0);
    let all: u32 = whys.values().sum();
    let (away, back) = (count(0, Rest::Away, Why::Ours), count(0, Rest::Pill, Why::Awake));
    let (without, again) = (count(1, Rest::Away, Why::NoDisplay), count(1, Rest::Pill, Why::Awake));
    assert_eq!(away + back + without + again, all, "nothing but what the table names: {table:?}");
    assert!(away.abs_diff(back) <= 1 && away <= swaps / 2 + 1, "{table:?}");
    assert!(without == again && i64::from(without) <= lost, "{table:?}");
}
