//! The questions of the trial, one run each.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::{Value, json};
use tauri::AppHandle;
use windows::Win32::Foundation::{HWND, LPARAM, POINT, WPARAM};
use windows::Win32::UI::WindowsAndMessaging::*;
use windows::core::PCWSTR;

use crate::app::{Guarded, Look, OUT, close, eval, on_main, open, open_from, picture, until};
use crate::outline::{Outline, dock, island};
use crate::{front, win};

const SCALES: [f64; 3] = [1.0, 1.25, 1.5];

pub fn run(app: &AppHandle, scenario: &str) -> Value {
    assert!(
        !far() || matches!(scenario, "cost" | "cpu" | "dots" | "shared" | "build" | "look"),
        "{scenario} clicks and comes to the front"
    );
    let mut result = match scenario {
        "focus" => focus(app),
        "tip" => tip(app),
        "hit" => hit(app),
        "top" => top(app),
        "cost" => cost(app),
        "cpu" => cpu(app),
        "dots" => dots(app),
        "shared" => shared(app),
        "build" => build(app),
        "look" => look(app),
        _ => panic!("no such scenario: {scenario}"),
    };
    result["desktop"] = json!(if far() { "the user's, far outside" } else { "its own" });
    result["way"] = if scenario == "focus" { json!("all") } else { json!(format!("{:?}", way())) };
    result
}

/// The way the windows are built in every run but `focus`, which tries them all: `DESK_WAY=covered` for the one of Tauri.
fn way() -> Guarded {
    match std::env::var("DESK_WAY").as_deref() {
        Ok("covered") => Guarded::Covered,
        _ => Guarded::ComposedCovered,
    }
}

/// Where a window goes; `DESK_FAR=1`: on the desktop of the user, but far left of every screen.
fn place(x: i32) -> (i32, i32) {
    (if far() { x - 6000 } else { x }, 60)
}
pub fn far() -> bool {
    std::env::var_os("DESK_FAR").is_some()
}

/// Four faces and the plus.
fn dock_shape() -> Outline {
    dock(56.0, 276.0, 16.0, 16.0)
}
fn pill_shape() -> Outline {
    island(440.0, 380.0, 8.0, 120.0, 32.0, 16.0)
}
fn card_shape() -> Outline {
    island(440.0, 380.0, 8.0, 400.0, 172.0, 20.0)
}

fn dock_look(scale: f64, guarded: Guarded) -> Look {
    let view = json!(["asks", "works", "", "unread"]);
    Look {
        label: "desk-dock",
        page: "desk-dock.html",
        shape: dock_shape(),
        view,
        motion: "smooth",
        scale,
        at: place(700),
        guarded,
    }
}
fn island_look(view: &str, scale: f64, guarded: Guarded) -> Look {
    let shape = if view == "card" { card_shape() } else { pill_shape() };
    Look {
        label: "desk-island",
        page: "desk-island.html",
        shape,
        view: json!(view),
        motion: "smooth",
        scale,
        at: place(40),
        guarded,
    }
}

fn sleep(ms: u64) {
    std::thread::sleep(Duration::from_millis(ms));
}
fn round(v: f64) -> f64 {
    (v * 100.0).round() / 100.0
}

// ---- the program in front

struct Front {
    child: std::process::Child,
    top: isize,
}

impl Front {
    fn start() -> Front {
        let child = std::process::Command::new(std::env::current_exe().unwrap()).arg("front").spawn().expect("front");
        let mut top = 0;
        until(Duration::from_secs(5), "the program in front", || {
            let mut at = None;
            while let Ok(h) = unsafe { FindWindowExW(None, at, front::CLASS, PCWSTR::null()) } {
                if win::owner(h).0 == child.id() {
                    top = win::raw(h);
                }
                at = Some(h);
            }
            top != 0
        });
        Front { child, top }
    }
    fn hwnd(&self) -> HWND {
        win::hwnd(self.top)
    }
    fn come(&self, full: bool) {
        unsafe {
            SendMessageTimeoutW(self.hwnd(), front::COME, WPARAM(full as usize), LPARAM(0), SMTO_ABORTIFHUNG, 2000, None);
        }
        sleep(200);
    }
    fn state(&self) -> Value {
        json!({ "window": win::gui(win::owner(self.hwnd()).1), "foreground": win::foreground(), "lost": front::lost(self.hwnd()) })
    }
}

impl Drop for Front {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

// ---- 1: the focus

fn focus(app: &AppHandle) -> Value {
    let front = Front::start();
    let mut runs = Vec::new();
    for guarded in [Guarded::No, Guarded::Style, Guarded::Full, Guarded::Covered, Guarded::Composed, Guarded::ComposedCovered] {
        for island in [false, true] {
            let look = if island { island_look("card", 1.0, guarded) } else { dock_look(1.0, guarded) };
            let desk = open(app, &look);
            sleep(300);
            front.come(false);
            let tree: Vec<Value> =
                std::iter::once(win::hwnd(desk.top)).chain(win::children(win::hwnd(desk.top))).map(win::describe).collect();
            win::take_log();
            let before = front.state();
            let mut asked = std::collections::BTreeMap::new();
            for n in 0..20 {
                // The faces one after the other, or the buttons of the card.
                let (x, y) = if island { ([70, 330, 410][n % 3], 152) } else { (28, 44 + 48 * (n as i32 % 4)) };
                *asked.entry(win::click(look.at.0 + x, look.at.1 + y, win::hwnd(desk.top))).or_insert(0) += 1;
                sleep(60);
            }
            sleep(300);
            let heard = eval(app, look.label, "window.trial.heard");
            let ui = win::gui(win::owner(win::hwnd(desk.top)).1);
            runs.push(json!({
                "guarded": format!("{guarded:?}"), "page": look.page, "windows": tree,
                "asked": asked.iter().map(|((class, mouse, touch), n)| json!({
                    "window": class, "mouseActivate": mouse_answer(*mouse), "pointerActivate": mouse_answer(*touch), "times": n
                })).collect::<Vec<_>>(),
                "heard": heard, "ours": ui, "before": before, "after": front.state(), "log": win::take_log(),
            }));
            close(app, desk);
        }
    }
    json!({ "runs": runs })
}

fn mouse_answer(v: usize) -> String {
    match v as u32 {
        MA_ACTIVATE => "activate".into(),
        MA_ACTIVATEANDEAT => "activate and eat".into(),
        MA_NOACTIVATE => "no activation".into(),
        MA_NOACTIVATEANDEAT => "no activation, eat".into(),
        n => format!("{n}"),
    }
}

/// The label of a face (`title`): the browser shows it in a window of its own. Does that one take anything?
fn tip(app: &AppHandle) -> Value {
    let front = Front::start();
    let desk = open(app, &dock_look(1.0, way()));
    front.come(false);
    STAY.store(true, Ordering::SeqCst);
    let before = win::visible();
    win::take_log();
    win::rest_at(win::hwnd(desk.top), 28, 44);
    sleep(1500);
    let new: Vec<Value> = win::visible()
        .into_iter()
        .filter(|h| !before.contains(h))
        .map(|h| {
            let (r, mut w) = (win::rect(win::hwnd(h)), win::describe(win::hwnd(h)));
            w["at"] = json!([r.left, r.top, r.right, r.bottom]);
            w
        })
        .collect();
    let out = json!({ "label": new, "log": win::take_log(), "front": front.state(), "ours": win::gui(win::owner(win::hwnd(desk.top)).1) });
    STAY.store(false, Ordering::SeqCst);
    close(app, desk);
    out
}

/// The pointer of this desktop is somewhere else, so Windows says at once that it left; not while this is set.
pub static STAY: AtomicBool = AtomicBool::new(false);

// ---- 2: the clicks beside it

fn hit(app: &AppHandle) -> Value {
    let front = Front::start();
    let mut runs = Vec::new();
    for scale in SCALES {
        for look in [dock_look(scale, way()), island_look("rest", scale, way()), island_look("card", scale, way())] {
            let desk = open(app, &look);
            front.come(false);
            let touched = look.shape.touched(scale);
            let (mut ours, mut inside, mut lost_inside, mut swallowed, mut farthest) = (0, 0, 0, 0, 0.0f64);
            let mut strangers = std::collections::BTreeSet::new();
            for y in -4..desk.size.1 + 4 {
                for x in -4..desk.size.0 + 4 {
                    let under = unsafe { WindowFromPoint(POINT { x: look.at.0 + x, y: look.at.1 + y }) };
                    let root = unsafe { GetAncestor(under, GA_ROOT) };
                    let hit = win::raw(root) == desk.top;
                    let shape = touched.has(x, y);
                    ours += hit as i32;
                    inside += shape as i32;
                    lost_inside += (shape && !hit) as i32;
                    if hit && !shape {
                        let d = touched.distance(x, y, 4);
                        farthest = farthest.max(d);
                        swallowed += (d > 2.0) as i32;
                    }
                    if !hit && win::raw(root) != front.top {
                        strangers.insert(win::class_of(root));
                    }
                }
            }
            runs.push(json!({
                "page": look.page, "view": look.view, "scale": scale, "size": [desk.size.0, desk.size.1],
                "pixelsOfTheShape": inside, "pixelsOfTheWindow": ours, "shapePixelsNotHit": lost_inside,
                "farthestHitBesideTheShape": round(farthest), "hitsMoreThan2pxBeside": swallowed, "others": strangers,
            }));
            close(app, desk);
        }
    }
    json!({ "runs": runs })
}

// ---- 3: above everything

static KEEP_ON_TOP: AtomicBool = AtomicBool::new(false);
static ON_TOP: Mutex<Option<isize>> = Mutex::new(None);

/// Called on every change of the foreground window: puts the window of the desk above the others again, without a timer.
pub fn foreground_changed() {
    if !KEEP_ON_TOP.load(Ordering::SeqCst) {
        return;
    }
    if let Some(top) = *ON_TOP.lock().unwrap() {
        raise(top);
    }
}

fn raise(top: isize) {
    unsafe {
        let _ = SetWindowPos(
            win::hwnd(top),
            Some(HWND_TOPMOST),
            0,
            0,
            0,
            0,
            SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_NOOWNERZORDER,
        );
    }
}

/// Whether window `a` lies above window `b`.
fn above(a: isize, b: isize) -> bool {
    let mut at = unsafe { GetTopWindow(None) }.unwrap_or_default();
    while !at.is_invalid() {
        if win::raw(at) == a || win::raw(at) == b {
            return win::raw(at) == a;
        }
        at = unsafe { GetWindow(at, GW_HWNDNEXT) }.unwrap_or_default();
    }
    false
}

fn top(app: &AppHandle) -> Value {
    let editor = Front::start();
    let desk = open(app, &dock_look(1.0, way()));
    *ON_TOP.lock().unwrap() = Some(desk.top);
    editor.come(false);
    let normal = above(desk.top, editor.top);

    // A program that covers the screen and is topmost itself comes later than the dock.
    let film = Front::start();
    film.come(true);
    let under = !above(desk.top, film.top);
    editor.come(false);

    // The same with the watch on the foreground window: the dock is above it again by itself.
    KEEP_ON_TOP.store(true, Ordering::SeqCst);
    win::take_log();
    film.come(true);
    let _ = unsafe { PostMessageW(Some(film.hwnd()), front::SAY, WPARAM(0), LPARAM(0)) };
    sleep(200);
    let again = above(desk.top, film.top);
    let events = win::take_log();
    let state = film.state();
    drop(film);
    sleep(300);
    editor.come(false);
    let after = above(desk.top, editor.top);
    KEEP_ON_TOP.store(false, Ordering::SeqCst);
    let window = win::describe(win::hwnd(desk.top));
    close(app, desk);
    json!({
        "aboveANormalWindow": normal, "underANewTopmostFullScreenWindow": under, "aboveItAfterTheForegroundEvent": again,
        "aboveTheProgramAfterwards": after, "events": events, "fullScreenProgram": state, "desk": window,
    })
}

// ---- 4: memory, processor, time

fn settled(name: &str) -> Value {
    sleep(2500);
    let c = win::cost(0);
    json!({ "when": name, "privateMiB": round(c.private_mib), "privateInRamMiB": round(c.working_mib), "processes": c.processes })
}

fn cost(app: &AppHandle) -> Value {
    let mut out = Vec::new();
    // The first page of a kind warms the browser up; what counts is what the second time costs.
    out.push(settled("main page alone, first"));
    let d = open(app, &dock_look(1.0, way()));
    close(app, d);
    out.push(settled("main page alone"));
    let d = open(app, &dock_look(1.0, way()));
    out.push(settled("+ dock"));
    let i = open(app, &island_look("rest", 1.0, way()));
    out.push(settled("+ dock + island"));
    close(app, d);
    out.push(settled("+ island"));
    close(app, i);
    out.push(settled("main page alone, after"));
    let mut look = dock_look(1.0, way());
    look.view = json!([]);
    let d = open(app, &look);
    out.push(settled("+ dock without a face"));
    close(app, d);
    let names: Vec<Value> = win::tree(0).into_iter().map(|(_, n)| json!(n)).collect();
    json!({ "memory": out, "processes": names })
}

/// What a quiet sign of work may cost: every way starts from a new page.
fn dots(app: &AppHandle) -> Value {
    let core = win::cycles_per_second();
    let mut out = Vec::new();
    for (motion, layer) in [("0", false), ("4", false), ("4", true), ("1", true), ("0.5", true)] {
        let mut look = dock_look(1.0, way());
        look.view = json!(["works", "works", "works", ""]);
        look.motion = "still";
        let desk = open(app, &look);
        eval(app, "desk-dock", &format!("window.trial.breathe({motion}, {layer}), 0"));
        sleep(3000);
        let (from, start) = (win::cost(0).cycles, Instant::now());
        sleep(5000);
        let used = (win::cost(0).cycles - from) as f64 / core / start.elapsed().as_secs_f64();
        out.push(json!({ "movesASecond": motion, "ownLayer": layer, "percentOfOneCore": round(used * 100.0) }));
        close(app, desk);
    }
    json!({ "cpu": out })
}

/// Only for information: what dock and island cost when one page opens the other.
fn shared(app: &AppHandle) -> Value {
    let mut out = Vec::new();
    for opener in [true, false] {
        let desk = open(app, &dock_look(1.0, Guarded::ComposedCovered));
        let mut isle = island_look("rest", 1.0, Guarded::ComposedCovered);
        isle.label = if opener { "with-opener" } else { "without-opener" };
        out.push(settled("+ dock"));
        open_from(app, &desk, &isle, opener);
        out.push(settled(if opener { "+ island opened by the dock" } else { "+ island opened by the dock, noopener" }));
        let reach = eval(app, isle.label, "String(window.opener && typeof window.opener.show)");
        out.push(json!({ "whatTheIslandSeesOfTheDock": reach }));
        // Both windows go with the app; the next round starts a new pair, so its numbers are the difference of its two lines.
        close(app, desk);
    }
    json!({ "memory": out })
}

fn cpu(app: &AppHandle) -> Value {
    const MS: u64 = 4000;
    let core = win::cycles_per_second();
    let mut out = Vec::new();
    let mut step = |name: &str| {
        sleep(2500);
        let (from, start) = (win::cost(0).cycles, Instant::now());
        sleep(MS);
        let used = (win::cost(0).cycles - from) as f64 / core / start.elapsed().as_secs_f64();
        out.push(json!({ "when": name, "percentOfOneCore": round(used * 100.0) }));
    };
    let breathe = |label, motion: &str| eval(app, label, &format!("window.trial.breathe({motion}), 0"));
    sleep(1500);
    step("main page alone");
    let mut look = dock_look(1.0, way());
    look.view = json!(["", "", "", ""]);
    let desk = open(app, &look);
    let rate = eval_async(app, "desk-dock", "window.trial.rate()");
    step("+ dock at rest");
    eval(app, "desk-dock", "window.trial.show(['works','works','works','']), 0");
    step("+ dock, three dots, smooth fade");
    breathe("desk-dock", "'steps'");
    step("+ dock, three dots, fade in 12 steps of the style sheet");
    breathe("desk-dock", "4");
    step("+ dock, three dots, fade moved 4 times a second");
    breathe("desk-dock", "1");
    step("+ dock, three dots, fade moved once a second");
    eval(app, "desk-dock", "window.trial.show(['','','','']), 0");
    let isle = open(app, &island_look("rest", 1.0, way()));
    step("+ dock and island at rest");
    let path = pill_shape().svg();
    eval(app, "desk-island", &format!("window.trial.show('works', '{path}'), 0"));
    breathe("desk-island", "4");
    step("+ dock at rest, island works, 4 times a second");
    close(app, desk);
    close(app, isle);
    json!({ "cpu": out, "framesASecondWhenAsked": rate })
}

fn eval_async(app: &AppHandle, label: &'static str, js: &str) -> Value {
    eval(app, label, &format!("window.trial.answer = null, {js}.then((v) => {{ window.trial.answer = v; }}), 0"));
    let mut v = Value::Null;
    until(Duration::from_secs(5), js, || {
        v = eval(app, label, "window.trial.answer");
        !v.is_null()
    });
    v
}

/// Asks the UI thread for an empty job all the time while `f` runs: the longest wait for an answer in ms.
fn longest_wait<T>(app: &AppHandle, f: impl FnOnce() -> T) -> (T, f64) {
    let stop = Arc::new(AtomicBool::new(false));
    let probe = std::thread::spawn({
        let (stop, app) = (stop.clone(), app.clone());
        move || {
            let mut worst = 0.0f64;
            while !stop.load(Ordering::SeqCst) {
                let start = Instant::now();
                on_main(&app, |_| ());
                worst = worst.max(start.elapsed().as_secs_f64() * 1000.0);
                sleep(1);
            }
            worst
        }
    });
    let out = f();
    stop.store(true, Ordering::SeqCst);
    (out, probe.join().expect("probe"))
}

fn build(app: &AppHandle) -> Value {
    eval(app, "main", "window.trial.start(), 0");
    sleep(1000);
    let quiet = eval(app, "main", "window.trial.take()");
    let mut runs = Vec::new();
    for n in 0..8 {
        let look = if n % 2 == 0 { dock_look(1.0, way()) } else { island_look("rest", 1.0, way()) };
        eval(app, "main", "window.trial.take()");
        let (desk, wait) = longest_wait(app, || {
            let desk = open(app, &look);
            sleep(200);
            desk
        });
        let silence = eval(app, "main", "window.trial.take()");
        runs.push(json!({
            "page": look.page, "inTheBuilderMs": round(desk.build_ms), "untilDrawnMs": round(desk.ready_ms),
            "uiThreadBusyMs": round(wait), "terminalSilentMs": silence["worst"],
        }));
        close(app, desk);
        sleep(800);
    }
    json!({ "silenceWithoutABuildMs": quiet["worst"], "runs": runs })
}

// ---- 5: the outline

const LIGHT: [u8; 3] = [0xf3, 0xf3, 0xf3];
const DARK: [u8; 3] = [0x20, 0x20, 0x20];

struct Canvas {
    w: usize,
    h: usize,
    px: Vec<u8>,
}

impl Canvas {
    fn new(w: usize, h: usize, c: [u8; 3]) -> Canvas {
        Canvas { w, h, px: c.repeat(w * h) }
    }
    fn fill(&mut self, x: usize, y: usize, w: usize, h: usize, c: [u8; 3]) {
        for yy in y..(y + h).min(self.h) {
            for xx in x..(x + w).min(self.w) {
                self.px[(yy * self.w + xx) * 3..][..3].copy_from_slice(&c);
            }
        }
    }
    fn save(&self, name: &str) {
        let file = std::fs::File::create(OUT.get().unwrap().join(name)).expect("picture");
        let mut e = png::Encoder::new(std::io::BufWriter::new(file), self.w as u32, self.h as u32);
        e.set_color(png::ColorType::Rgb);
        e.write_header().and_then(|mut w| w.write_image_data(&self.px)).expect("picture");
    }
}

type Picture = (usize, usize, Vec<u8>);

/// A pixel of the page as the desktop shows it: what the region leaves of it, over the background.
fn shown_at(p: &Picture, region: &crate::outline::Mask, x: usize, y: usize, back: [u8; 3]) -> [u8; 3] {
    if x >= p.0 || y >= p.1 || !region.has(x as i32, y as i32) {
        return back;
    }
    let px = &p.2[(y * p.0 + x) * 4..][..4];
    let a = f64::from(px[3]) / 255.0;
    std::array::from_fn(|i| (f64::from(px[i]) * a + f64::from(back[i]) * (1.0 - a)).round() as u8)
}

fn look(app: &AppHandle) -> Value {
    let mut runs = Vec::new();
    for (name, make) in [
        ("dock", (&|s| dock_look(s, way())) as &dyn Fn(f64) -> Look),
        ("pill", &|s| island_look("works", s, way())),
        ("card", &|s| island_look("card", s, way())),
    ] {
        let mut shots = Vec::new();
        for scale in SCALES {
            let look = make(scale);
            let desk = open(app, &look);
            sleep(400);
            let shot = picture(app, &desk);
            let region = look.shape.region(scale);
            // What the page paints outside the region would be cut to steps.
            let cut = (0..shot.0 * shot.1)
                .filter(|i| shot.2[i * 4 + 3] > 0 && !region.has((i % shot.0) as i32, (i / shot.0) as i32))
                .count();
            let printed = win::print(win::hwnd(desk.top), desk.size);
            // The compositor gives its picture without transparency, on black.
            let differ = (0..shot.0 * shot.1)
                .filter(|i| {
                    let page = shown_at(&shot, &region, i % shot.0, i / shot.0, [0; 3]);
                    (0..3).any(|c| page[c].abs_diff(printed[i * 4 + 2 - c]) > 8)
                })
                .count();
            let half = (0..shot.0 * shot.1).filter(|i| (1..255).contains(&shot.2[i * 4 + 3])).count();
            runs.push(json!({
                "page": name, "scale": scale, "picture": [shot.0, shot.1], "window": [desk.size.0, desk.size.1],
                "paintedPixelsCutByTheRegion": cut, "softEdgePixels": half,
                "pixelsDifferentInTheCompositor": differ,
            }));
            close(app, desk);
            shots.push((scale, shot, region));
        }
        sheet(name, &shots);
        zoom(name, &shots);
    }
    json!({ "runs": runs })
}

/// All scales in their real size, light above dark.
fn sheet(name: &str, shots: &[(f64, Picture, crate::outline::Mask)]) {
    const GAP: usize = 40;
    // The window of the island is taller than what it shows.
    let used = |p: &Picture| (0..p.1).rev().find(|y| (0..p.0).any(|x| p.2[(y * p.0 + x) * 4 + 3] > 0)).map_or(1, |y| y + 1);
    let row = shots.iter().map(|(_, p, _)| used(p)).max().unwrap_or(0) + 2 * GAP;
    let width: usize = shots.iter().map(|(_, p, _)| p.0 + 2 * GAP).sum();
    let mut c = Canvas::new(width, row * 2, LIGHT);
    c.fill(0, row, width, row, DARK);
    for (r, back) in [LIGHT, DARK].into_iter().enumerate() {
        let mut left = 0;
        for (_, p, region) in shots {
            // The dock stands at the edge of "its screen", which is a thin line here.
            let x0 = left + GAP;
            for y in 0..used(p) {
                for x in 0..p.0 {
                    let v = shown_at(p, region, x, y, back);
                    c.fill(x0 + x, r * row + GAP + y, 1, 1, v);
                }
            }
            if name == "dock" {
                let line = if r == 0 { [0xb0; 3] } else { [0x50; 3] };
                c.fill(x0 + p.0, r * row, 1, row, line);
            }
            left += p.0 + 2 * GAP;
        }
    }
    c.save(&format!("desk-trial-{name}.png"));
}

/// The upper corners eight times larger: 100, 125, 150 percent from left to right, light above dark.
fn zoom(name: &str, shots: &[(f64, Picture, crate::outline::Mask)]) {
    const TIMES: usize = 8;
    let (cut_w, cut_h) = (60usize, 60usize);
    let cell = (cut_w * TIMES + 16, cut_h * TIMES + 16);
    let mut c = Canvas::new(cell.0 * shots.len(), cell.1 * 2, [0x80; 3]);
    for (r, back) in [LIGHT, DARK].into_iter().enumerate() {
        for (n, (scale, p, region)) in shots.iter().enumerate() {
            let shape_left = match name {
                "dock" => 0.0,
                "pill" => 160.0,
                _ => 20.0,
            };
            // The dock shows its ear at the edge of the screen, the island its left corner.
            let x0 = if name == "dock" { p.0.saturating_sub(cut_w - 4) } else { ((shape_left - 4.0) * scale) as usize };
            let y0 = if name == "dock" { 0 } else { (4.0 * scale) as usize };
            for y in 0..cut_h {
                for x in 0..cut_w {
                    c.fill(
                        n * cell.0 + 8 + x * TIMES,
                        r * cell.1 + 8 + y * TIMES,
                        TIMES,
                        TIMES,
                        shown_at(p, region, x0 + x, y0 + y, back),
                    );
                }
            }
        }
    }
    c.save(&format!("desk-trial-{name}-x8.png"));
}
