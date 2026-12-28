//! When a window on the desktop is built, shown, hidden and destroyed, without any call of the system: [`Life::round`] gets
//! what is true now and answers with orders and the time it wants to be asked again.
//!
//! The rules (plan, section 4): no window before the main one has been shown with the app in it for 3 s and nobody typed or
//! clicked for 3 s; one build at a time; nothing over a full screen or a locked computer; 60 s out of sight and the window is gone; a page that
//! dies is built again at most 3 times a minute.
//!
//! The pill of the control ([`IslandKind::Control`]) is stricter with itself: nobody uses the computer without it, so it waits
//! for no quiet moment, and a page that keeps dying gets another try every time it may. A full screen hides it like the others:
//! nobody could tell whether it shows over a game. [`Life::is_control_up`] says whether the user can see it.

use serde_json::{Value, json};
use unimux_platform::screen::{Monitor, Rect};

use super::cuts::BACK_MS;
use super::joined::{self, Stage};
use super::outline::{self, Outline};
use super::place::{self, Place, Seen};
use super::store::{Behaviour, DockChoice, Edge};
use super::view::{DockView, IslandKind, IslandView, TERMINALS};
use crate::lifecycle::renderer::ReloadLimiter;

/// Out of sight this long, a window goes.
pub const KEPT_MS: i64 = 60_000;
/// After the main window showed up and its page has booted, and after the last key or click.
const QUIET_MS: i64 = 3_000;
/// Somebody who never stops typing gets the first window after this time all the same, and so does one whose page does not boot.
const LATEST_MS: i64 = 30_000;
/// A page that says nothing for so long after the build is a dead one.
const BUILD_MS: i64 = 10_000;
/// While something shows, or a window is in its way: what lies there now? The rest comes by events.
pub const LOOK_MS: i64 = 2_000;
/// The free time of a place before what was covered there comes back.
pub const FREE_MS: i64 = 2_000;
/// A page that did not draw a new view of the control for so long shows nothing one can count on.
const DRAW_MS: i64 = 3_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Kind {
    Dock,
    Island,
}

impl Kind {
    pub const ALL: [Kind; 2] = [Kind::Dock, Kind::Island];

    pub fn label(self) -> &'static str {
        match self {
            Kind::Dock => "desk-dock",
            Kind::Island => "desk-island",
        }
    }
    fn event(self) -> &'static str {
        match self {
            Kind::Dock => "desk:dock",
            Kind::Island => "desk:island",
        }
    }
}

/// The sizes of the shapes in DIP, the same as in dock.css and island.css of the pages.
const DOCK_WIDTH: f64 = 56.0;
const DOCK_CORNER: f64 = 16.0;
const DOCK_EAR: f64 = 16.0;
/// A face with the space to the next one, and the space above the first and below the last: the free part it is dragged by.
const SEAT: f64 = 48.0;
const DOCK_PAD: f64 = 12.0;
/// The space for the line between the pinned faces and the visitors.
const LINE: f64 = 12.0;
const HANDLE: (f64, f64) = (4.0, 40.0);
/// How far the panel stands out of the edge while one face looks out, and the space above and below that face.
const PEEK: f64 = 32.0;
const PEEK_PAD: f64 = 4.0;
/// The line beside the dock and the space between them.
const NOTE: (f64, f64) = (216.0, 76.0);
const NOTE_GAP: f64 = 8.0;
const NOTE_CORNER: f64 = 11.0;
/// The window of the island: room for the largest card and for a chat. The rest of it is no part of the window for the mouse.
const ISLAND: (f64, f64) = (440.0, 576.0);
const ISLAND_TOP: f64 = 8.0;
const PILL: (f64, f64) = (120.0, 32.0);
const CARD: (f64, f64) = (400.0, 172.0);
const CARD_CORNER: f64 = 20.0;
/// The line above a chat on the island while a program is used: who uses it, and the way to stop that.
const HEAD: f64 = 40.0;

/// The panel in its window: `x, y, width, height` in DIP.
pub type Spot = [f64; 4];

#[derive(Debug, Clone, PartialEq)]
pub struct Shape {
    pub outline: Outline,
    pub spot: Spot,
}

/// The dock: a place for every seat, one for those without, one for the terminals and the plus. Its window is as wide as with a
/// chat beside it all the time ([`joined`]), so the picture in it never jumps when one comes or goes.
fn dock_size(view: Option<&DockView>) -> (f64, f64) {
    let line = if view.is_some_and(|view| view.line().is_some()) { LINE } else { 0.0 };
    let height = 2.0 * (DOCK_EAR + DOCK_PAD) + SEAT * view.map_or(1, places) as f64 + line;
    (joined::STAGE, height)
}

/// The height of the pinned faces and the plus alone, by which the dock has its place.
fn dock_base(view: Option<&DockView>) -> f64 {
    let pinned = |view: &DockView| view.seats.iter().filter(|seat| seat.pinned).count().max(view.pins).min(view.seats.len());
    2.0 * (DOCK_EAR + DOCK_PAD) + SEAT * (view.map_or(0, pinned) + 1) as f64
}

fn places(view: &DockView) -> usize {
    view.seats.len() + usize::from(view.more > 0) + usize::from(view.terminals.is_some()) + 1
}

/// The places of a dock that is this high; the plus is always there.
fn room_in(height: f64) -> usize {
    (((height - 2.0 * (DOCK_EAR + DOCK_PAD) - LINE) / SEAT).floor() as usize).max(1)
}

/// A dock that is no higher than its screen, whatever the model made: the last seats go to those without one, then the
/// terminals and the number go.
fn fitted(mut view: DockView, room: usize) -> DockView {
    while places(&view) > room {
        if let Some(seat) = view.seats.pop() {
            view.more += 1;
            view.labels.more = Some(view.labels.more.map_or(seat.name.clone(), |names| format!("{}, {names}", seat.name)));
        } else if view.terminals.take().is_none() {
            view.more = 0;
        }
    }
    view
}

/// The panel of a dock in a window of this size: at the edge of the screen, the inner curves left out.
fn dock_panel((width, height): (f64, f64), edge: Edge) -> Spot {
    [at_edge(width, DOCK_WIDTH, edge), DOCK_EAR, DOCK_WIDTH, height - 2.0 * DOCK_EAR]
}

/// The left side of something `wide` that lies at the edge.
fn at_edge(width: f64, wide: f64, edge: Edge) -> f64 {
    if edge == Edge::Left { 0.0 } else { width - wide }
}

/// The top of a seat.
fn seat_top(view: &DockView, at: usize) -> f64 {
    let line = if view.line().is_some_and(|line| at >= line) { LINE } else { 0.0 };
    DOCK_EAR + DOCK_PAD + SEAT * at as f64 + line
}

/// The shape of the dock alone, and whether all of it is out.
fn dock_shape(view: &DockView) -> (Shape, bool) {
    let size = dock_size(Some(view));
    let (width, height) = size;
    let grown = |depth, ends| outline::dock(size, depth, ends, DOCK_CORNER, DOCK_EAR, view.edge);
    if view.tucked && !view.leaving {
        let terminals = || view.terminals.as_ref().map(|_| view.seats.len() + usize::from(view.more > 0));
        let peek = view.peek.as_ref().and_then(|key| match key.as_str() {
            TERMINALS => terminals(),
            key => view.seats.iter().position(|seat| seat.key == key),
        });
        if let Some(at) = peek {
            let top = seat_top(view, at) - PEEK_PAD;
            let tall = SEAT + 2.0 * PEEK_PAD;
            let outline = grown(PEEK, (top - DOCK_EAR, top + tall + DOCK_EAR));
            return (Shape { outline, spot: [at_edge(width, PEEK, view.edge), top, PEEK, tall] }, false);
        }
        // Beside the pinned faces, so it stays where it is when others come and go behind it.
        let spot = [at_edge(width, HANDLE.0, view.edge), (dock_base(Some(view)) - HANDLE.1) / 2.0, HANDLE.0, HANDLE.1];
        return (Shape { outline: outline::boxed(size, spot, HANDLE.0 / 2.0), spot }, false);
    }
    let beside = |from_edge: f64| {
        let x = if view.edge == Edge::Left { from_edge } else { width - from_edge - NOTE.0 };
        [x, (height - NOTE.1) / 2.0, NOTE.0, NOTE.1]
    };
    let boxed = |spot| outline::boxed(size, spot, NOTE_CORNER);
    let whole = || grown(DOCK_WIDTH, (0.0, height));
    match &view.note {
        Some(note) if note.alone => {
            let spot = beside(NOTE_GAP);
            (Shape { outline: boxed(spot), spot }, false)
        }
        Some(_) => {
            let outline = whole().with(boxed(beside(DOCK_WIDTH + NOTE_GAP)));
            (Shape { outline, spot: dock_panel(size, view.edge) }, true)
        }
        None => (Shape { outline: whole(), spot: dock_panel(size, view.edge) }, true),
    }
}

/// The island with a chat in it is as wide as a card, and as high as the panel of the dock.
fn grown_island(place: &Place) -> (f64, f64) {
    (CARD.0, joined::panel_height(place.work.height / place.scale))
}

fn island_shape((width, height): (f64, f64)) -> Shape {
    // Whole and even, so the middle of the window is a whole pixel at every scale.
    let width = 2.0 * (width.clamp(PILL.0, ISLAND.0 - 16.0) / 2.0).ceil();
    let height = height.clamp(PILL.1, ISLAND.1 - 2.0 * ISLAND_TOP).ceil();
    let spot = [(ISLAND.0 - width) / 2.0, ISLAND_TOP, width, height];
    Shape { outline: outline::boxed(ISLAND, spot, (height / 2.0).min(CARD_CORNER)), spot }
}

/// Whether a place is free, as the models see it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Spotted {
    /// Another window lies on it.
    pub covered: bool,
    /// Nothing but the desktop for [`FREE_MS`].
    pub free: bool,
    /// The window is on the screen.
    pub shown: bool,
    /// The dock: how many places its screen has room for, the plus and the one for those without a seat among them.
    pub room: usize,
}

/// What is on the screens now.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Sky {
    pub monitors: Vec<Monitor>,
    /// The windows of all programs from the highest to the lowest, ours on the desktop left out.
    pub windows: Vec<Seen>,
    pub front: Option<Seen>,
    /// The system says that a game or a presentation has the screen, or that nobody is there.
    pub away: bool,
    /// Of these, that nobody is there: the computer is locked, or shows its screen saver.
    pub locked: bool,
}

impl Sky {
    /// Nobody would see anything: whatever happens is for a notification.
    pub fn is_alone(&self, since_input: i64) -> bool {
        self.locked || since_input >= super::popups::IDLE_MS
    }
}

/// What the windows should show.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Views {
    pub dock: Option<DockView>,
    pub island: Option<IslandView>,
    /// Something would show if its place were free, or if no window of unimux were in front.
    pub waits: bool,
}

/// What a window is to show, where and in which shape.
#[derive(Debug, Clone, PartialEq)]
pub struct Sight {
    pub place: Place,
    pub shape: Shape,
    /// The part of the window that is the dock itself, from its top on, in DIP; of the island all of it.
    pub strip: (f64, f64),
    /// The panel that a chat is open in.
    pub chat: Option<Spot>,
    /// The message for the page (`DeskPost`).
    pub post: Value,
}

impl Sight {
    /// Where the window of the chat lies on the screen, in pixels.
    pub fn chat_place(&self) -> Option<[i32; 4]> {
        self.chat.map(|spot| joined::inside(&self.place, spot))
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum Order {
    Build(Kind, Place),
    Show(Kind, Box<Sight>),
    Hide(Kind),
    Destroy(Kind),
    /// Listen to changes of the windows of other programs, or stop.
    Watch(bool),
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum Phase {
    Gone,
    Building { since: i64 },
    Open { hidden_since: Option<i64> },
}

struct Surface {
    phase: Phase,
    /// Builds after a crash.
    again: ReloadLimiter,
    crashed: bool,
    /// It died too often: not before the user switches it off and on, or the next start.
    gave_up: bool,
    shown: Option<Sight>,
    /// Since when nothing lies on its place.
    free_since: Option<i64>,
    /// It has something to show now, and may.
    is_wanted: bool,
}

impl Surface {
    fn new() -> Self {
        Self {
            phase: Phase::Gone,
            again: ReloadLimiter::default(),
            crashed: false,
            gave_up: false,
            shown: None,
            free_since: None,
            is_wanted: false,
        }
    }
    fn end(&mut self) {
        self.phase = Phase::Gone;
        self.shown = None;
    }
}

/// Until when nothing is built.
#[derive(Debug, Clone, Copy, PartialEq)]
enum Gate {
    /// The main window: shown at, its page booted at.
    Start {
        shown: Option<i64>,
        booted: Option<i64>,
    },
    /// The browser ended: its next process belongs to the main page first.
    Browser,
    Open,
}

/// The panel of the chat that is open in the dock. It keeps its place and its height on the screen until it is closed and back
/// in the dock, whoever comes and goes there; only another place of the dock lays it out anew.
struct Panel {
    /// The place of the dock it opened at.
    at: (Edge, f64, Rect, f64),
    /// Its top in pixels, and its height.
    top: f64,
    tall: f64,
    /// It goes back into the dock until then.
    until: Option<i64>,
}

pub struct Life {
    gate: Gate,
    dock: Surface,
    island: Surface,
    /// The height of the dock without a chat and of its part that never moves ([`dock_base`]), as it was shown last.
    height: f64,
    base: f64,
    panel: Option<Panel>,
    /// The window of the dock around it as it was laid out last.
    stage: Option<Stage>,
    /// The pointer pulls the dock.
    pub is_pulled: bool,
    /// The island as it was sent last, its number and the size its page asked for.
    view: Option<IslandView>,
    v: u64,
    size: Option<(f64, f64)>,
    /// What the page of the island drew last is a view of the control.
    drew_control: bool,
    /// Since when the page has a view that it did not draw yet.
    undrawn_since: Option<i64>,
    /// The page shows nothing: also a view it had before gets a new number.
    is_blank: bool,
    watching: bool,
}

impl Default for Life {
    fn default() -> Self {
        Self {
            gate: Gate::Start { shown: None, booted: None },
            dock: Surface::new(),
            island: Surface::new(),
            height: dock_size(None).1,
            base: dock_base(None),
            panel: None,
            stage: None,
            is_pulled: false,
            view: None,
            v: 0,
            size: None,
            drew_control: false,
            undrawn_since: None,
            is_blank: false,
            watching: false,
        }
    }
}

impl Life {
    fn surface(&mut self, kind: Kind) -> &mut Surface {
        match kind {
            Kind::Dock => &mut self.dock,
            Kind::Island => &mut self.island,
        }
    }

    pub fn main_shown(&mut self, now: i64) {
        if let Gate::Start { shown: shown @ None, .. } = &mut self.gate {
            *shown = Some(now);
        }
    }

    /// The main page runs, at the start and after every load.
    pub fn main_booted(&mut self, now: i64) {
        match &mut self.gate {
            Gate::Start { booted, .. } => {
                booted.get_or_insert(now);
            }
            Gate::Browser => self.gate = Gate::Open,
            Gate::Open => {}
        }
    }

    /// The browser of all pages ended, and the desktop's windows with it.
    pub fn browser_gone(&mut self) {
        self.dock.end();
        self.island.end();
        self.blank();
        if self.gate == Gate::Open {
            self.gate = Gate::Browser;
        }
    }

    /// The page asked for its first view.
    pub fn ready(&mut self, kind: Kind, now: i64) {
        let surface = self.surface(kind);
        if matches!(surface.phase, Phase::Building { .. }) {
            surface.phase = Phase::Open { hidden_since: Some(now) };
            surface.crashed = false;
        }
    }

    /// The window or its page is gone though nobody asked for it.
    pub fn died(&mut self, kind: Kind) {
        let surface = self.surface(kind);
        surface.end();
        surface.crashed = true;
        if kind == Kind::Island {
            self.blank();
        }
    }

    /// The size the content of the island needs; one for an older view does not count. Whether it is another one.
    pub fn sized(&mut self, v: u64, size: (f64, f64)) -> bool {
        let fits = v == self.v && size.0.is_finite() && size.1.is_finite();
        fits && self.size.replace(size) != Some(size)
    }

    /// The page of the island drew the view `v`; one for an older view does not count. Whether it does.
    pub fn drawn(&mut self, v: u64) -> bool {
        let is_last = v == self.v;
        if is_last {
            self.drew_control = self.is_control();
            self.undrawn_since = None;
        }
        is_last
    }

    /// The island shows nothing any more; what comes next has to be drawn again.
    fn blank(&mut self) {
        self.is_blank = true;
        self.drew_control = false;
        self.undrawn_since = None;
    }

    /// The island is about the control now.
    fn is_control(&self) -> bool {
        self.view.as_ref().is_some_and(|view| view.kind == IslandKind::Control)
    }

    /// Whether the user sees that the computer is used, and can stop it: the window is there and its page drew it.
    pub fn is_control_up(&self, now: i64) -> bool {
        let is_late = self.undrawn_since.is_some_and(|since| now - since > DRAW_MS);
        self.is_island_shown() && self.is_control() && self.drew_control && !is_late
    }

    /// The height of the dock that is on the screen and of its part that never moves, in DIP.
    #[cfg_attr(not(windows), allow(dead_code, reason = "read while the dock is dragged"))]
    pub fn dock_height(&self) -> Option<(f64, f64)> {
        self.dock.shown.as_ref().map(|_| (self.height, self.base))
    }

    /// The user asks for the window of something that is switched on: a page that died too often gets another try.
    #[cfg_attr(not(windows), allow(dead_code, reason = "the switch of the dock"))]
    pub fn try_again(&mut self, kind: Kind) {
        let surface = self.surface(kind);
        if surface.gave_up {
            *surface = Surface::new();
        }
    }

    /// The window a chat is open in now, and where on the screen the chat lies.
    pub fn chat_place(&self) -> Option<(Kind, [i32; 4])> {
        let of = |kind, surface: &Surface| Some((kind, surface.shown.as_ref()?.chat_place()?));
        of(Kind::Dock, &self.dock).or_else(|| of(Kind::Island, &self.island))
    }

    /// The window died that the chat lies in, and another one is on its way: until then the chat stands alone.
    pub fn is_chat_alone(&self, kind: Kind) -> bool {
        let surface = if kind == Kind::Dock { &self.dock } else { &self.island };
        surface.is_wanted && surface.crashed && surface.shown.is_none()
    }

    pub fn is_shown(&self) -> bool {
        [&self.dock, &self.island].iter().any(|s| s.phase == Phase::Open { hidden_since: None })
    }

    pub fn is_island_shown(&self) -> bool {
        self.island.phase == Phase::Open { hidden_since: None }
    }

    /// Whether news on the island would be seen now, with a moment for its window to come.
    pub fn may_show_island(&self, behaviour: &Behaviour, sky: &Sky) -> bool {
        let Some(place) = place::island(&sky.monitors, ISLAND) else { return false };
        let spot = island_shape(PILL).spot;
        behaviour.island.on
            && !self.island.gave_up
            && !sky.away
            && !place::full_screen(&place, spot, sky.front.as_ref(), &sky.windows)
    }

    /// `Err`: when to ask again; `None` there: when something happens.
    fn may_build(&mut self, now: i64, last_input: i64, is_control: bool) -> Result<(), Option<i64>> {
        let at = match self.gate {
            Gate::Open => return Ok(()),
            // The others still wait for a quiet moment.
            Gate::Start { shown, booted } if is_control && shown.or(booted).is_some() => return Ok(()),
            Gate::Browser => return Err(None),
            Gate::Start { shown: Some(shown), booted: Some(booted) } => {
                let since = shown.max(booted);
                (since + QUIET_MS).max(last_input + QUIET_MS).min(since + LATEST_MS)
            }
            // The logo of the start screen is up, and the app still loads.
            Gate::Start { shown: Some(shown), booted: None } => shown + LATEST_MS,
            // A start without a window: a page that runs and still no window.
            Gate::Start { booted: Some(booted), .. } => booted + QUIET_MS,
            Gate::Start { .. } => return Err(None),
        };
        if now < at {
            return Err(Some(at));
        }
        self.gate = Gate::Open;
        Ok(())
    }

    /// The place of a surface and what lies on it. The last view counts, so a place that was covered is watched too.
    fn spotted(&mut self, kind: Kind, now: i64, sky: &Sky, behaviour: &Behaviour) -> (Option<Place>, Spotted) {
        let (place, spot) = match kind {
            Kind::Dock => {
                let is_known = self.dock.shown.is_some();
                let size = if is_known { (joined::STAGE, self.height) } else { dock_size(None) };
                let base = if is_known { self.base } else { dock_base(None) };
                (place::dock(&sky.monitors, &behaviour.dock, size, base), dock_panel(size, behaviour.dock.edge))
            }
            Kind::Island => (place::island(&sky.monitors, ISLAND), island_shape(PILL).spot),
        };
        let room = match kind {
            Kind::Dock => place::dock_height(&sky.monitors, &behaviour.dock).map_or(0, room_in),
            Kind::Island => 0,
        };
        let shown = self.surface(kind).phase == Phase::Open { hidden_since: None };
        let covered = place.as_ref().is_some_and(|place| place::covered(place, spot, &sky.windows));
        let free_since = &mut self.surface(kind).free_since;
        if covered {
            *free_since = None;
            return (place, Spotted { covered, free: false, shown, room });
        }
        let free = now - *free_since.get_or_insert(now) >= FREE_MS;
        (place, Spotted { covered, free, shown, room })
    }

    /// The window around the dock at `strip`, which is as high as said last.
    fn lay_out(&mut self, now: i64, strip: &Place, choice: &DockChoice, is_open: bool) -> Stage {
        let (height, base) = (self.height, self.base);
        // Pulled along near an end of the screen the free part of the window would be another one at every step.
        if let Some(stage) = self.stage.as_ref().filter(|old| self.is_pulled && !is_open && old.strip.1 == height) {
            self.panel = None;
            return stage.moved(strip);
        }
        let at = (choice.edge, choice.offset, strip.work, strip.scale);
        if let Some(panel) = &mut self.panel {
            panel.until = if is_open { None } else { panel.until.or(Some(now + BACK_MS)) };
        }
        let kept = self.panel.take().filter(|panel| panel.at == at && panel.until.is_none_or(|until| now < until));
        self.panel = kept.or_else(|| {
            let (top, bottom) = joined::panel(strip, height, base);
            is_open.then(|| Panel { at, top: f64::from(strip.y) + top * strip.scale, tall: bottom - top, until: None })
        });
        let panel = self.panel.as_ref().map(|panel| {
            let top = (panel.top - f64::from(strip.y)) / strip.scale;
            (top, top + panel.tall)
        });
        joined::stage(strip, height, panel.unwrap_or_else(|| joined::panel(strip, height, base)))
    }

    /// What is to be done now, and when to ask again at the latest.
    pub fn round(
        &mut self,
        now: i64,
        last_input: i64,
        behaviour: &Behaviour,
        sky: &Sky,
        views: impl FnOnce(Spotted, Spotted) -> Views,
    ) -> (Vec<Order>, Option<i64>) {
        let mut orders = Vec::new();
        let mut next: Vec<i64> = Vec::new();
        let (_, dock_spot) = self.spotted(Kind::Dock, now, sky, behaviour);
        let (island_place, island_spot) = self.spotted(Kind::Island, now, sky, behaviour);
        let views = views(dock_spot, island_spot);
        self.count_view(views.island, now);
        let dock = views.dock.filter(|_| behaviour.dock.on).and_then(|view| {
            let view = fitted(view, dock_spot.room.max(1));
            let size = dock_size(Some(&view));
            (self.height, self.base) = (size.1, dock_base(Some(&view)));
            let strip = place::dock(&sky.monitors, &behaviour.dock, size, self.base)?;
            let stage = self.lay_out(now, &strip, &behaviour.dock, view.open.is_some());
            self.stage = Some(stage.clone());
            Some(dock_sight(&stage, &view))
        });
        if dock.is_none() {
            (self.panel, self.stage) = (None, None);
        }
        next.extend(self.panel.as_ref().and_then(|panel| panel.until));
        let island = self.view.as_ref().filter(|_| behaviour.island.on).zip(island_place).map(|(view, place)| {
            let size = if view.chat { Some(grown_island(&place)) } else { self.size };
            let shape = island_shape(size.unwrap_or(if view.open { CARD } else { PILL }));
            let [x, y, width, height] = shape.spot;
            let head = if view.kind == IslandKind::Control { HEAD } else { 0.0 };
            let chat = view.chat.then_some([x, y + head, width, height - head]);
            let strip = (0.0, shape.outline.height);
            let post = post(Kind::Island, &shape, json!(view));
            Sight { place, shape, strip, chat, post }
        });
        let wanted = dock.is_some() || island.is_some() || views.waits;
        for (kind, on, sight) in [(Kind::Dock, behaviour.dock.on, dock), (Kind::Island, behaviour.island.on, island)] {
            let had = sight.is_some();
            let sight =
                sight.filter(|s| !sky.away && !place::full_screen(&s.place, s.shape.spot, sky.front.as_ref(), &sky.windows));
            // A program that leaves the full screen stays in front, so nothing says that it did.
            if had && sight.is_none() && on {
                next.push(now + LOOK_MS);
            }
            self.surface(kind).is_wanted = sight.is_some();
            next.extend(self.step(kind, now, last_input, on, sight, &mut orders));
        }
        if self.watching != wanted {
            self.watching = wanted;
            orders.push(Order::Watch(wanted));
        }
        // A window in front that gets smaller without a drag is no event either.
        let is_covered = (behaviour.dock.on && dock_spot.covered) || (behaviour.island.on && island_spot.covered);
        if self.is_shown() || (views.waits && is_covered) {
            next.push(now + LOOK_MS);
        }
        // Somebody waits for a place to be free long enough.
        if wanted {
            for surface in [&self.dock, &self.island] {
                next.extend(surface.free_since.map(|since| since + FREE_MS).filter(|at| *at > now));
            }
        }
        (orders, next.into_iter().min())
    }

    /// A view that says something else gets the next number, and the size its page asks for then.
    fn count_view(&mut self, view: Option<IslandView>, now: i64) {
        let Some(mut view) = view else {
            self.view = None;
            return;
        };
        view.v = self.v;
        if !std::mem::take(&mut self.is_blank) && self.view.as_ref() == Some(&view) {
            return;
        }
        if self.view.as_ref().is_none_or(|old| (old.kind, old.open, old.chat) != (view.kind, view.open, view.chat)) {
            self.size = None;
        }
        self.v += 1;
        self.undrawn_since.get_or_insert(now);
        view.v = self.v;
        self.view = Some(view);
    }

    fn step(
        &mut self,
        kind: Kind,
        now: i64,
        last_input: i64,
        on: bool,
        sight: Option<Sight>,
        orders: &mut Vec<Order>,
    ) -> Option<i64> {
        let is_control = kind == Kind::Island && self.is_control();
        if !on {
            let surface = self.surface(kind);
            if surface.phase != Phase::Gone {
                orders.push(Order::Destroy(kind));
            }
            *surface = Surface::new();
            if kind == Kind::Island {
                self.blank();
            }
            return None;
        }
        match (self.surface(kind).phase, sight) {
            (Phase::Gone, None) => None,
            (Phase::Gone, Some(sight)) => {
                let builds = Kind::ALL.iter().any(|k| matches!(self.surface(*k).phase, Phase::Building { .. }));
                if builds || self.surface(kind).gave_up && !is_control {
                    return None;
                }
                if let Err(at) = self.may_build(now, last_input, is_control) {
                    return at;
                }
                let surface = self.surface(kind);
                if surface.crashed && !surface.again.allow(now.max(0) as u64) {
                    surface.gave_up = !is_control;
                    return is_control.then_some(now + LOOK_MS);
                }
                surface.phase = Phase::Building { since: now };
                orders.push(Order::Build(kind, sight.place));
                Some(now + BUILD_MS)
            }
            (Phase::Building { since }, _) if now - since >= BUILD_MS => {
                orders.push(Order::Destroy(kind));
                self.died(kind);
                Some(now)
            }
            (Phase::Building { since }, _) => Some(since + BUILD_MS),
            (Phase::Open { .. }, Some(sight)) => {
                let surface = self.surface(kind);
                let is_new = surface.phase != Phase::Open { hidden_since: None };
                surface.phase = Phase::Open { hidden_since: None };
                if surface.shown.as_ref() != Some(&sight) {
                    orders.push(Order::Show(kind, Box::new(sight.clone())));
                    surface.shown = Some(sight);
                }
                // The dock counts some seconds from here on.
                (is_new && kind == Kind::Dock).then_some(now)
            }
            (Phase::Open { hidden_since: None }, None) => {
                orders.push(Order::Hide(kind));
                let surface = self.surface(kind);
                surface.phase = Phase::Open { hidden_since: Some(now) };
                surface.shown = None;
                if kind == Kind::Island {
                    self.blank();
                }
                Some(now + KEPT_MS)
            }
            (Phase::Open { hidden_since: Some(since) }, None) if now - since >= KEPT_MS => {
                orders.push(Order::Destroy(kind));
                self.surface(kind).end();
                if kind == Kind::Island {
                    self.blank();
                }
                None
            }
            (Phase::Open { hidden_since: Some(since) }, None) => Some(since + KEPT_MS),
        }
    }

    /// Everything goes: the app ends, or the computer woke up and the pictures of the windows may be lost.
    pub fn all_gone(&mut self) -> Vec<Order> {
        let mut orders = Vec::new();
        for kind in Kind::ALL {
            let surface = self.surface(kind);
            if surface.phase != Phase::Gone {
                orders.push(Order::Destroy(kind));
                surface.end();
            }
        }
        self.blank();
        orders
    }
}

fn dock_sight(stage: &Stage, view: &DockView) -> Sight {
    let (alone, is_whole) = dock_shape(view);
    let is_open = is_whole && view.open.is_some();
    let from = is_open.then(|| stage.widen(alone.clone(), true, false, view.edge).outline.svg());
    let shape = stage.widen(alone, is_whole, is_open, view.edge);
    let mut post = post(Kind::Dock, &shape, json!(view));
    post["strip"] = json!({ "top": stage.strip.0, "height": stage.strip.1 });
    if let Some(from) = from {
        post["from"] = json!(from);
    }
    Sight { place: stage.place.clone(), shape, strip: stage.strip, chat: is_open.then(|| stage.chat(view.edge)), post }
}

fn post(kind: Kind, shape: &Shape, view: Value) -> Value {
    let [x, y, width, height] = shape.spot;
    json!({
        "event": kind.event(),
        "view": view,
        "path": shape.outline.svg(),
        "box": { "x": x, "y": y, "width": width, "height": height },
    })
}

#[cfg(test)]
#[path = "life_tests.rs"]
mod tests;
