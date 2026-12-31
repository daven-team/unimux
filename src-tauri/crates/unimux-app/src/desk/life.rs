//! When a window on the desktop is built, shown, hidden and destroyed, without any call of the system: [`Life::round`] gets
//! what is true now and answers with orders and the time it wants to be asked again.
//!
//! The rules (plan, section 4): no window before the main one has been shown with the app in it for 3 s and nobody typed or
//! clicked for 3 s; one build at a time; nothing on a locked computer; 60 s out of sight and the window is gone; a page that
//! dies is built again at most 3 times a minute.
//!
//! Every display the user chose has an island of its own, at most three, and each is there or not by itself
//! ([`super::presence`]). The dock is one, where the user put it. Both are always there, over every program and over unimux;
//! where a full screen has the display they are away.
//!
//! The pill of the control ([`IslandKind::Control`]) is stricter with itself: nobody uses the computer without it, so it waits
//! for no quiet moment, and a page that keeps dying gets another try every time it may. It is on the main display alone,
//! wherever the user wants the island. A full screen hides it like the others: nobody could tell whether it shows over a game. [`Life::is_control_up`] says whether the user can see it.

use serde_json::{Value, json};
use unimux_platform::screen::{Monitor, Rect};

use super::cuts::BACK_MS;
use super::island_model::Display;
use super::joined::{self, Stage};
use super::outline::{self, Outline};
use super::place::{self, ISLANDS, Place, Seen};
use super::presence::{self, Calm, Why};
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
/// While a film or the lock keeps something away, or the dock hides from windows: what lies there now? The rest comes by events.
pub const LOOK_MS: i64 = 2_000;
/// The free time of a place before what was covered there comes back.
pub const FREE_MS: i64 = 2_000;
/// A page that did not draw a new view of the control for so long shows nothing one can count on.
const DRAW_MS: i64 = 3_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Kind {
    Dock,
    /// The island of one display, by its number here ([`Life::follow`]), below [`ISLANDS`].
    Island(u8),
}

impl Kind {
    pub const ALL: [Kind; 1 + ISLANDS] = [Kind::Dock, Kind::Island(0), Kind::Island(1), Kind::Island(2)];

    pub fn is_island(self) -> bool {
        matches!(self, Kind::Island(_))
    }

    pub fn label(self) -> &'static str {
        match self {
            Kind::Dock => "desk-dock",
            Kind::Island(0) => "desk-island",
            Kind::Island(1) => "desk-island-1",
            Kind::Island(_) => "desk-island-2",
        }
    }

    /// The page in it: one for all islands.
    #[cfg_attr(not(windows), allow(dead_code))]
    pub fn page(self) -> &'static str {
        if self.is_island() { "desk-island" } else { "desk-dock" }
    }
    fn event(self) -> &'static str {
        match self {
            Kind::Dock => "desk:dock",
            Kind::Island(_) => "desk:island",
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
/// The largest name beside the dock.
const TIP: (f64, f64) = (280.0, 120.0);
const TIP_CORNER: f64 = 6.0;
/// The window of the island: room for the largest card and for a chat. The rest of it is no part of the window for the mouse.
/// The island hangs from the edge of the screen, so it covers as little as it can and the pointer finds it without aiming.
const ISLAND: (f64, f64) = (440.0, 576.0);
/// Between the largest card and the end of its window.
const ISLAND_END: f64 = 8.0;
/// A display that is not named any more is gone after this time. One that wakes up or changes its mode is back sooner.
const LOST_MS: i64 = 2_000;
/// The pill of the control was seen on top of all others so short a time ago, or the user may not see it.
const TOP_MS: i64 = 1_000;
const PILL: (f64, f64) = (80.0, 28.0);
const CARD: (f64, f64) = (400.0, 172.0);
/// The same for the pill and the card: the page only moves its corners apart (`CORNER_PX` of island.ts).
const ISLAND_CORNER: f64 = 14.0;
/// The line above a chat on the island while a program is used: who uses it, and the way to stop that.
const HEAD: f64 = 40.0;
/// No page of a chat is lower than its field.
const LOWEST: u32 = 60;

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

/// The island with a chat in it is as wide as a card, and as high as the panel of the dock, or as what stands in it (`low`).
fn grown_island(place: &Place, low: Option<f64>) -> (f64, f64) {
    let all = joined::panel_height(place.work.height / place.scale);
    (CARD.0, low.map_or(all, |low| low.min(all)))
}

fn island_shape((width, height): (f64, f64)) -> Shape {
    // Whole and even, so the middle of the window is a whole pixel at every scale.
    let width = 2.0 * (width.clamp(PILL.0, ISLAND.0 - 16.0) / 2.0).ceil();
    let height = height.clamp(PILL.1, ISLAND.1 - ISLAND_END).ceil();
    let spot = [(ISLAND.0 - width) / 2.0, 0.0, width, height];
    // Its upper corners are above the window.
    let whole = [spot[0], -ISLAND_CORNER, width, height + ISLAND_CORNER];
    Shape { outline: outline::boxed(ISLAND, whole, ISLAND_CORNER), spot }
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
    /// The system says that nobody is there: the computer is locked, or shows its screen saver.
    pub is_locked: bool,
    /// It says that something is being shown to others.
    pub is_presenting: bool,
    /// It says that a game has the display of the window in front.
    pub is_game: bool,
}

impl Sky {
    /// Nobody is there, or others look at the screens too.
    fn out(&self) -> Option<Why> {
        let is = |is: bool, why| is.then_some(why);
        is(self.is_locked, Why::Locked).or(is(self.is_presenting, Why::Presentation))
    }

    /// The game has this display. It is the one of the window in front. While that is a part of the system, as the switcher of
    /// the windows, it is the one a window covers, and the main one when none does.
    fn has_game(&self, place: &Place) -> bool {
        if !self.is_game {
            return false;
        }
        if let Some(front) = &self.front {
            return place::share(place, front) >= 0.5;
        }
        let screens = place::islands(&self.monitors, None, false);
        let is_covered = |screen: &&Monitor| {
            let place = place::island(screen, ISLAND);
            self.windows.iter().any(|window| place::covers(&place, window))
        };
        let has = screens.iter().find(|screen| is_covered(screen)).or(screens.first());
        has.is_some_and(|screen| screen.bounds == place.screen)
    }

    /// A film, a game or a presentation has this display.
    fn is_full(&self, place: &Place) -> bool {
        self.has_game(place) || presence::is_full(place, &self.windows)
    }

    /// Nobody would see anything: whatever happens is for a notification.
    pub fn is_alone(&self, since_input: i64) -> bool {
        self.is_locked || since_input >= super::popups::IDLE_MS
    }
}

/// What the windows should show.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Views {
    pub dock: Option<DockView>,
    /// By the numbers of the displays ([`Kind::Island`]).
    pub islands: [Option<IslandView>; ISLANDS],
    /// The user looks for the dock: it comes at once.
    pub keeps_dock: bool,
    /// There is something new to tell.
    pub is_news: bool,
    /// Something would show if its display had room for it.
    pub waits: bool,
    /// The user wants faces that stand still.
    pub are_faces_still: bool,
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
    /// Its page draws the way out; [`Order::Hide`] follows when that is over.
    Leave(Kind),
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
    /// It is on its way out until then.
    leaves: Option<i64>,
    /// Why it was ended, when no window of others is the reason.
    ended: Option<Why>,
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
            leaves: None,
            ended: None,
        }
    }
    /// On the screen.
    fn is_up(&self) -> bool {
        self.phase == Phase::Open { hidden_since: None } && self.leaves.is_none()
    }
    fn end(&mut self) {
        self.phase = Phase::Gone;
        self.leaves = None;
        self.shown = None;
    }
    fn end_for(&mut self, why: Why) {
        if self.is_up() {
            self.ended = Some(why);
        }
        self.end();
    }
}

/// One of the windows came or went.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Change {
    pub kind: Kind,
    pub is_there: bool,
    pub why: Why,
}

impl Change {
    /// For the log. No title of a window and no name of a program is in it.
    #[cfg_attr(not(windows), allow(dead_code, reason = "written by the thread of the desktop"))]
    pub fn line(&self) -> String {
        let is = if self.is_there { "on the screen" } else { "away" };
        format!("{}: {is} ({})", self.kind.label(), self.why.words())
    }
}

/// The island of one display.
struct Isle {
    /// The name of the display; `None`: there is none for it.
    screen: Option<String>,
    /// Where that is or was.
    bounds: Option<Rect>,
    /// Since when Windows does not name the display any more, or the user wants no island there.
    lost_since: Option<i64>,
    /// The user wants none there: it goes at once, and as ever.
    is_unwanted: bool,
    surface: Surface,
    calm: Calm,
    /// What was sent last, its number and the size its page asked for.
    view: Option<IslandView>,
    v: u64,
    size: Option<(f64, f64)>,
    /// The size the last pill asked for. The next one begins with it: a smaller one would be cut until the page answers.
    closed: Option<(f64, f64)>,
    /// When it was seen last with nothing above it.
    on_top: Option<i64>,
    /// How often it came to another place, or stopped to be about something. Who looked before that saw another one.
    stands: u64,
    /// What its page drew last is a view of the control.
    drew_control: bool,
    /// Since when the page has a view that it did not draw yet.
    undrawn_since: Option<i64>,
    /// The page shows nothing: also a view it had before gets a new number.
    is_blank: bool,
}

impl Isle {
    fn moves_to(&mut self, screen: &Monitor) {
        (self.screen, self.bounds, self.lost_since) = (Some(screen.name.clone()), Some(screen.bounds), None);
    }

    fn new() -> Self {
        Self {
            screen: None,
            bounds: None,
            lost_since: None,
            is_unwanted: false,
            surface: Surface::new(),
            calm: Calm::default(),
            view: None,
            v: 0,
            size: None,
            closed: None,
            on_top: None,
            stands: 0,
            drew_control: false,
            undrawn_since: None,
            is_blank: false,
        }
    }

    fn place(&self, sky: &Sky) -> Option<Place> {
        let own = self.screen.as_ref()?;
        sky.monitors.iter().find(|monitor| monitor.name == *own).map(|monitor| place::island(monitor, ISLAND))
    }

    /// It shows nothing any more; what comes next has to be drawn again.
    fn blank(&mut self) {
        self.is_blank = true;
        self.drew_control = false;
        self.undrawn_since = None;
        self.stands_anew();
    }

    fn stands_anew(&mut self) {
        self.on_top = None;
        self.stands += 1;
    }

    /// It is about the control now.
    fn is_control(&self) -> bool {
        self.view.as_ref().is_some_and(|view| view.kind == IslandKind::Control)
    }

    /// A view that says something else gets the next number, and the size its page asks for then. Without a new one the last
    /// stands there until the island is out of sight.
    fn count_view(&mut self, view: Option<IslandView>, now: i64) {
        let Some(mut view) = view else { return };
        view.v = self.v;
        if !std::mem::take(&mut self.is_blank) && self.view.as_ref() == Some(&view) {
            return;
        }
        if self.view.as_ref().is_none_or(|old| (old.open, old.chat) != (view.open, view.chat)) {
            self.size = self.closed.filter(|_| !view.open && !view.chat);
        }
        self.v += 1;
        self.undrawn_since.get_or_insert(now);
        view.v = self.v;
        self.view = Some(view);
    }

    fn sight(&self, kind: Kind, place: Place) -> Option<Sight> {
        let view = self.view.as_ref()?;
        let head = if view.kind == IslandKind::Control { HEAD } else { 0.0 };
        let low = view.low.map(|page| joined::panel_around(f64::from(page.max(LOWEST))) + head);
        let size = if view.chat { Some(grown_island(&place, low)) } else { self.size };
        let shape = island_shape(size.unwrap_or(if view.open { CARD } else { PILL }));
        let [x, y, width, height] = shape.spot;
        let chat = view.chat.then_some([x, y + head, width, height - head]);
        let strip = (0.0, shape.outline.height);
        let post = post(kind, &shape, json!(view));
        Some(Sight { place, shape, strip, chat, post })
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

/// What a round wants of one window.
struct Wish {
    /// The user's switch.
    on: bool,
    sight: Option<Sight>,
    /// It is on the screen now, not only on its way.
    is_up: bool,
}

pub struct Life {
    gate: Gate,
    dock: Surface,
    islands: [Isle; ISLANDS],
    /// Whether the display of the dock has room for it.
    dock_calm: Calm,
    /// The display the user chose for the dock, while it is there, and since when it is not.
    dock_screen: Option<String>,
    dock_lost_since: Option<i64>,
    is_dock_waiting: bool,
    /// Which windows were there after the last round, by [`Kind::ALL`], and what changed since somebody asked.
    stands: [bool; Kind::ALL.len()],
    changes: Vec<Change>,
    /// What a display that is gone leaves to be done.
    left: Vec<Order>,
    /// Some island tells news, or would as soon as its window is there.
    may_tell: bool,
    /// The height of the dock without a chat and of its part that never moves ([`dock_base`]), as it was shown last.
    height: f64,
    base: f64,
    panel: Option<Panel>,
    /// The window of the dock around it as it was laid out last.
    stage: Option<Stage>,
    /// The pointer pulls the dock.
    pub is_pulled: bool,
    /// The name of a face that the page shows beside the dock.
    tip: Option<Spot>,
    /// An agent uses the computer: that is told on the main display, whatever the user chose for the island.
    pub needs_main: bool,
    watching: bool,
    /// Something would be on the screen now if a film, a game, a presentation or the lock let it.
    is_kept_away: bool,
}

impl Default for Life {
    fn default() -> Self {
        Self {
            gate: Gate::Start { shown: None, booted: None },
            dock: Surface::new(),
            islands: [(); ISLANDS].map(|()| Isle::new()),
            dock_calm: Calm::out(),

            dock_screen: None,
            dock_lost_since: None,
            is_dock_waiting: false,
            stands: [false; Kind::ALL.len()],
            changes: Vec::new(),
            left: Vec::new(),
            may_tell: false,
            height: dock_size(None).1,
            base: dock_base(None),
            panel: None,
            stage: None,
            is_pulled: false,
            tip: None,
            needs_main: false,
            watching: false,
            is_kept_away: false,
        }
    }
}

impl Life {
    fn surface(&mut self, kind: Kind) -> &mut Surface {
        match kind {
            Kind::Dock => &mut self.dock,
            Kind::Island(n) => &mut self.islands[usize::from(n)].surface,
        }
    }

    fn surfaces(&self) -> impl Iterator<Item = &Surface> {
        [&self.dock].into_iter().chain(self.islands.iter().map(|isle| &isle.surface))
    }

    fn blank(&mut self, kind: Kind) {
        if let Kind::Island(n) = kind {
            self.islands[usize::from(n)].blank();
        }
    }

    /// Every display keeps the island it has. One that is unplugged takes its island with it, unless another display came for it,
    /// and a new one gets the first that is free. Without any display, as while the computer is locked, all wait. Displays that
    /// wake up or change their mode go and come back within a moment, some under another name: until then their island waits too.
    /// `chosen`: the displays the user wants one on ([`super::store::IslandChoice::screens`]).
    pub fn follow(&mut self, now: i64, sky: &Sky, chosen: Option<&str>) {
        let screens = place::islands(&sky.monitors, chosen, self.needs_main);
        if screens.is_empty() {
            return;
        }
        for isle in &mut self.islands {
            let is_own = |screen: &&Monitor| isle.screen.as_ref() == Some(&screen.name);
            isle.is_unwanted = sky.monitors.iter().any(|m| is_own(&m)) && !screens.iter().any(is_own);
        }
        let owns = |isle: &Isle, screen: &Monitor| isle.screen.as_ref() == Some(&screen.name);
        let names: Vec<&String> = screens.iter().map(|screen| &screen.name).collect();
        let is_lost = |isle: &Isle| isle.screen.as_ref().is_some_and(|own| !names.contains(&own));
        let mut new: Vec<&Monitor> = Vec::new();
        for screen in screens {
            match self.islands.iter_mut().find(|isle| owns(isle, screen)) {
                Some(isle) => (isle.bounds, isle.lost_since) = (Some(screen.bounds), None),
                None => new.push(screen),
            }
        }
        // The one at the same place is most likely the same display.
        for is_same_place in [true, false] {
            for isle in self.islands.iter_mut().filter(|isle| is_lost(isle)) {
                if let Some(at) = new.iter().position(|screen| !is_same_place || isle.bounds == Some(screen.bounds)) {
                    isle.moves_to(new.remove(at));
                }
            }
        }
        for (n, isle) in self.islands.iter_mut().enumerate() {
            if is_lost(isle) && now - *isle.lost_since.get_or_insert(now) >= LOST_MS {
                if isle.surface.phase != Phase::Gone {
                    self.left.push(Order::Destroy(Kind::Island(n as u8)));
                }
                *isle = Isle::new();
            }
        }
        for screen in new {
            if let Some(free) = self.islands.iter_mut().find(|isle| isle.screen.is_none()) {
                free.moves_to(screen);
            }
        }
    }

    /// Something wants to come or go and has to hold: whoever asks next looks at the windows anew, as one that was there for a
    /// blink would count otherwise until the next look.
    #[cfg_attr(not(windows), allow(dead_code, reason = "read by the thread of the desktop"))]
    pub fn is_deciding(&self, now: i64) -> bool {
        self.islands.iter().any(|isle| isle.calm.is_deciding(now)) || self.dock_calm.is_deciding(now)
    }

    /// What came and went since the last time, for the log.
    #[cfg_attr(not(windows), allow(dead_code, reason = "read by the thread of the desktop"))]
    pub fn take_changes(&mut self) -> Vec<Change> {
        std::mem::take(&mut self.changes)
    }

    fn note_changes(&mut self, behaviour: &Behaviour) {
        for (at, kind) in Kind::ALL.into_iter().enumerate() {
            let (is_up, ended) = (self.surface(kind).is_up(), self.surface(kind).ended.take());
            let (calm, on, is_lost) = match kind {
                Kind::Dock => (&self.dock_calm, behaviour.dock.on, self.dock_lost_since.is_some()),
                Kind::Island(n) => {
                    let isle = &self.islands[usize::from(n)];
                    let is_lost = isle.screen.is_none() || isle.lost_since.is_some();
                    (&isle.calm, behaviour.island.on && !isle.is_unwanted, is_lost)
                }
            };
            let is_there = is_up && calm.is();
            if is_there == self.stands[at] {
                continue;
            }
            self.stands[at] = is_there;
            let why = match ended {
                _ if is_there => calm.why(),
                Some(why) => why,
                None if !on => Why::Off,
                None if is_lost => Why::NoDisplay,
                // Nothing keeps it away: there is nothing to show.
                None if calm.is() => Why::Off,
                None => calm.why(),
            };
            self.changes.push(Change { kind, is_there, why });
        }
    }

    /// The displays by the numbers of their islands.
    pub fn displays(&self, sky: &Sky) -> [Display; ISLANDS] {
        let main = place::islands(&sky.monitors, None, true).first().map(|main| main.name.clone());
        let is_there = |isle: &Isle| isle.screen.is_some() && !isle.is_unwanted;
        self.islands.each_ref().map(|isle| Display { is_there: is_there(isle), is_main: is_there(isle) && isle.screen == main })
    }

    /// The island of the main display, for a chat whose own display is gone.
    pub fn refuge(&self, kind: Kind, sky: &Sky) -> Option<Kind> {
        let Kind::Island(n) = kind else { return None };
        let displays = self.displays(sky);
        let main = (0..).zip(&displays).find(|(_, display)| display.is_main).map(|(n, _)| Kind::Island(n));
        main.filter(|_| !displays[usize::from(n)].is_there)
    }

    /// Every display that can have an island, also while none is on it, the main one first.
    #[cfg_attr(not(windows), allow(dead_code, reason = "read by the thread of the desktop"))]
    pub fn places(&self, sky: &Sky) -> Vec<(u8, Rect)> {
        let displays = self.displays(sky);
        let all = (0..).zip(self.islands.iter().zip(displays)).filter(|(_, (_, display))| display.is_there);
        let mut all: Vec<_> = all.filter_map(|(n, (isle, display))| Some((display, n, isle.place(sky)?.screen))).collect();
        all.sort_by_key(|(display, ..)| !display.is_main);
        all.into_iter().map(|(_, n, screen)| (n, screen)).collect()
    }

    /// Where the islands are that are on the screen as a pill, the main one first.
    pub fn islands_shown(&self, sky: &Sky) -> Vec<(u8, Rect)> {
        let is_out = |isle: &Isle| isle.surface.is_up() && isle.calm.is();
        let all = (0..).zip(&self.islands).filter(|(_, isle)| is_out(isle));
        let mut all: Vec<(u8, Rect)> = all.filter_map(|(n, isle)| Some((n, isle.place(sky)?.screen))).collect();
        let displays = self.displays(sky);
        all.sort_by_key(|(n, _)| !displays[usize::from(*n)].is_main);
        all
    }

    /// Whether the dock comes back by itself: a full screen has its display.
    pub fn is_dock_waiting(&self) -> bool {
        self.is_dock_waiting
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
        for kind in Kind::ALL {
            self.surface(kind).end_for(Why::Died);
            self.blank(kind);
        }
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
        surface.end_for(Why::Died);
        surface.crashed = true;
        self.blank(kind);
    }

    /// The size the content of the island needs; one for an older view does not count. Whether it is another one.
    pub fn sized(&mut self, kind: Kind, v: u64, size: (f64, f64)) -> bool {
        let Kind::Island(n) = kind else { return false };
        let isle = &mut self.islands[usize::from(n)];
        let fits = v == isle.v && size.0.is_finite() && size.1.is_finite();
        if fits && isle.view.as_ref().is_some_and(|view| !view.open && !view.chat) {
            isle.closed = Some(size);
        }
        fits && isle.size.replace(size) != Some(size)
    }

    /// The page of the island drew the view `v`; one for an older view does not count. Whether it does.
    pub fn drawn(&mut self, kind: Kind, v: u64) -> bool {
        let Kind::Island(n) = kind else { return false };
        let isle = &mut self.islands[usize::from(n)];
        let is_last = v == isle.v;
        if is_last {
            isle.drew_control = isle.is_control();
            isle.undrawn_since = None;
        }
        is_last
    }

    /// Whether the user sees that the computer is used, and can stop it: the window is there, its page drew it, and nothing lay
    /// above it a moment ago ([`Life::seen_on_top`]). What the calm of the island looks past counts here.
    pub fn is_control_up(&self, now: i64) -> bool {
        let is_up = |isle: &Isle| {
            let is_late = isle.undrawn_since.is_some_and(|since| now - since > DRAW_MS);
            let is_on_top = isle.on_top.is_some_and(|at| now - at <= TOP_MS);
            isle.surface.is_up() && isle.is_control() && isle.drew_control && !is_late && is_on_top
        };
        self.islands.iter().any(is_up)
    }

    /// The islands on the screen that say that the computer is used, with how often they moved: somebody has to look whether
    /// anything lies above them, and says it with that number.
    #[cfg_attr(not(windows), allow(dead_code, reason = "asked by the thread of the desktop"))]
    pub fn controls(&self) -> Vec<(Kind, u64)> {
        let is = |isle: &Isle| isle.surface.is_up() && isle.is_control();
        (0..).zip(&self.islands).filter(|(_, isle)| is(isle)).map(|(n, isle)| (Kind::Island(n), isle.stands)).collect()
    }

    /// Whether nothing lay above an island, as somebody looked just now.
    pub fn seen_on_top(&mut self, (kind, stands): (Kind, u64), is: bool, now: i64) {
        let Kind::Island(n) = kind else { return };
        let isle = &mut self.islands[usize::from(n)];
        if isle.stands == stands {
            isle.on_top = is.then_some(now);
        }
    }

    /// The height of the dock that is on the screen and of its part that never moves, in DIP.
    #[cfg_attr(not(windows), allow(dead_code, reason = "read while the dock is dragged"))]
    pub fn dock_height(&self) -> Option<(f64, f64)> {
        self.dock.shown.as_ref().map(|_| (self.height, self.base))
    }

    /// The page of the dock shows a name there, or none any more. The window has to have that part too.
    pub fn tip_is(&mut self, at: Option<Spot>) {
        let fits = |at: &Spot| at.iter().all(|v| v.is_finite()) && at[2] <= TIP.0 && at[3] <= TIP.1 && at[2].min(at[3]) > 0.0;
        self.tip = at.filter(fits);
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
        let islands = || (0..).zip(&self.islands).find_map(|(n, isle)| of(Kind::Island(n), &isle.surface));
        of(Kind::Dock, &self.dock).or_else(islands)
    }

    /// The window died that the chat lies in, and another one is on its way: until then the chat stands alone.
    pub fn is_chat_alone(&self, kind: Kind) -> bool {
        let surface = match kind {
            Kind::Dock => &self.dock,
            Kind::Island(n) => &self.islands[usize::from(n)].surface,
        };
        surface.is_wanted && surface.crashed && surface.shown.is_none()
    }

    pub fn is_shown(&self) -> bool {
        self.surfaces().any(Surface::is_up)
    }

    /// The islands that are on the screen.
    pub fn pills(&self) -> [bool; ISLANDS] {
        self.islands.each_ref().map(|isle| isle.surface.is_up() && isle.calm.is())
    }

    /// Whether the pointer may still be on this island.
    pub fn is_island_shown(&self, n: u8) -> bool {
        self.islands[usize::from(n)].surface.is_up()
    }

    /// Whether news on some display would be seen now, with a moment for its window to come.
    pub fn may_tell(&self) -> bool {
        self.may_tell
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

    /// What lies on the place of the dock. The last view counts, so a place that was covered is watched too.
    fn spotted(&mut self, now: i64, sky: &Sky, behaviour: &Behaviour) -> Spotted {
        let is_known = self.dock.shown.is_some();
        let size = if is_known { (joined::STAGE, self.height) } else { dock_size(None) };
        let base = if is_known { self.base } else { dock_base(None) };
        let place = place::dock(&sky.monitors, &behaviour.dock, size, base);
        let spot = dock_panel(size, behaviour.dock.edge);
        let room = place::dock_height(&sky.monitors, &behaviour.dock).map_or(0, room_in);
        let shown = self.dock.is_up();
        if !behaviour.dock.auto_hide {
            self.dock.free_since = None;
            return Spotted { covered: false, free: true, shown, room };
        }
        let covered = place.as_ref().is_some_and(|place| place::covered(place, spot, &sky.windows));
        if covered {
            self.dock.free_since = None;
            return Spotted { covered, free: false, shown, room };
        }
        let free = now - *self.dock.free_since.get_or_insert(now) >= FREE_MS;
        Spotted { covered, free, shown, room }
    }

    /// Whether the dock may be on its display now, and when to ask again.
    fn has_room_for_dock(&mut self, now: i64, sky: &Sky, behaviour: &Behaviour, is_kept: bool) -> (bool, Option<i64>) {
        let Some(screen) = place::dock_screen(&sky.monitors, &behaviour.dock) else { return (false, None) };
        // In the hand it stays, wherever it is pulled. Dropped, it goes as from any other place.
        if self.is_pulled && sky.out().is_none() {
            (self.dock_calm, self.dock_screen, self.dock_lost_since) = (Calm::out(), behaviour.dock.screen.clone(), None);
            return (true, None);
        }
        // The display the user chose may be back in a moment.
        let is_there = behaviour.dock.screen.as_ref().is_none_or(|own| *own == screen.name);
        if is_there {
            (self.dock_screen, self.dock_lost_since) = (behaviour.dock.screen.clone(), None);
        } else if self.dock_screen == behaviour.dock.screen {
            let until = *self.dock_lost_since.get_or_insert(now) + LOST_MS;
            if now < until {
                return (false, Some(until));
            }
            (self.dock_screen, self.dock_lost_since) = (None, None);
        }
        let state = presence::State { out: sky.out(), is_urgent: is_kept, is_called: false };
        let stands = presence::stands(sky.is_full(&place::island(screen, ISLAND)), state);
        let next = self.dock_calm.step(now, stands, state, false);
        (self.dock_calm.is(), next)
    }

    /// The island of one display: what it is to show, and whether it is on the screen now or only on its way.
    fn island(
        &mut self,
        n: usize,
        now: i64,
        sky: &Sky,
        behaviour: &Behaviour,
        views: &mut Views,
        next: &mut Vec<i64>,
    ) -> (Option<Sight>, bool) {
        let kind = Kind::Island(n as u8);
        let isle = &mut self.islands[n];
        if !behaviour.island.on {
            isle.calm.end();
            return (None, false);
        }
        let Some(place) = isle.place(sky) else { return (None, false) };
        let view = views.islands[n].take();
        let is = |what: fn(&IslandView) -> bool| view.as_ref().is_some_and(what);
        let is_urgent = is(|view| view.chat || view.kind == IslandKind::Control);
        let is_called = is(|view| view.is_called);
        // Others may look at the screen too, but whoever pressed the key did.
        let out = if is_called { sky.is_locked.then_some(Why::Locked) } else { sky.out() };
        let state = presence::State { out: if view.is_none() { Some(Why::Off) } else { out }, is_urgent, is_called };
        let is_ordinary = view.is_some() && !is_urgent;
        isle.count_view(view, now);
        let stands = presence::stands(sky.is_full(&place), state);
        self.may_tell |= is_ordinary && !isle.surface.gave_up && stands.0;
        self.is_kept_away |= state.out != Some(Why::Off) && !stands.0;
        next.extend(isle.calm.step(now, stands, state, views.is_news && is_ordinary));
        let is_up = isle.calm.is();
        let sight = if is_up || isle.calm.comes() { isle.sight(kind, place) } else { None };
        (sight, is_up)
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
        views: impl FnOnce(Spotted, [Display; ISLANDS]) -> Views,
    ) -> (Vec<Order>, Option<i64>) {
        self.follow(now, sky, behaviour.island.screens.as_deref());
        let mut orders = std::mem::take(&mut self.left);
        let mut next: Vec<i64> = self.islands.iter().filter_map(|isle| Some(isle.lost_since? + LOST_MS)).collect();
        let dock_spot = self.spotted(now, sky, behaviour);
        let displays = self.displays(sky);
        let mut views = views(dock_spot, displays);
        let has_island = behaviour.island.on && views.islands.iter().any(Option::is_some);
        let wanted = views.waits || has_island || behaviour.dock.on && views.dock.is_some();
        let is_kept = views.keeps_dock || views.dock.as_ref().is_some_and(|view| view.open.is_some());
        let dock = views.dock.take().filter(|_| behaviour.dock.on).and_then(|view| {
            let view = fitted(view, dock_spot.room.max(1));
            let size = dock_size(Some(&view));
            (self.height, self.base) = (size.1, dock_base(Some(&view)));
            let strip = place::dock(&sky.monitors, &behaviour.dock, size, self.base)?;
            let stage = self.lay_out(now, &strip, &behaviour.dock, view.open.is_some());
            self.stage = Some(stage.clone());
            // Pulled it lies elsewhere, and beside a panel or a note there is no place for a name.
            let is_free = !self.is_pulled && !view.tucked && view.open.is_none() && view.note.is_none();
            self.tip = self.tip.filter(|_| is_free);
            Some(dock_sight(&stage, &view, self.tip))
        });
        if dock.is_none() {
            (self.panel, self.stage, self.tip) = (None, None, None);
        }
        next.extend(self.panel.as_ref().and_then(|panel| panel.until));
        let (has_room, again) = self.has_room_for_dock(now, sky, behaviour, is_kept);
        next.extend(again.filter(|_| dock.is_some()));
        self.is_dock_waiting = dock.is_some() && !has_room;
        self.is_kept_away = self.is_dock_waiting;
        let mut sights = vec![(Kind::Dock, Wish { on: behaviour.dock.on, sight: dock.filter(|_| has_room), is_up: has_room })];
        self.may_tell = false;
        let mut order: Vec<usize> = (0..ISLANDS).collect();
        order.sort_by_key(|n| !displays[*n].is_main);
        for n in order {
            let (sight, is_up) = self.island(n, now, sky, behaviour, &mut views, &mut next);
            sights.push((Kind::Island(n as u8), Wish { on: behaviour.island.on, sight, is_up }));
        }
        for (kind, mut wish) in sights {
            if let Some(sight) = wish.sight.as_mut().filter(|_| views.are_faces_still) {
                sight.post["movingFaces"] = json!(false);
            }
            self.surface(kind).is_wanted = wish.is_up && wish.sight.is_some();
            next.extend(self.step(kind, now, last_input, wish, &mut orders));
        }
        self.note_changes(behaviour);
        if self.watching != wanted {
            self.watching = wanted;
            orders.push(Order::Watch(wanted));
        }
        // The end of a film or of the lock may be no event, nor is a window that gets larger or smaller without a drag, which
        // only a dock that hides asks for. Else nothing wakes up by itself.
        let hides = behaviour.dock.on && behaviour.dock.auto_hide;
        if wanted && (hides || self.is_kept_away) {
            next.push(now + LOOK_MS);
        }
        // Such a dock waits for its place to be free long enough.
        next.extend(self.dock.free_since.map(|since| since + FREE_MS).filter(|at| hides && *at > now));
        (orders, next.into_iter().min())
    }

    fn step(&mut self, kind: Kind, now: i64, last_input: i64, wish: Wish, orders: &mut Vec<Order>) -> Option<i64> {
        let Wish { on, sight, is_up } = wish;
        let is_control = matches!(kind, Kind::Island(n) if self.islands[usize::from(n)].is_control());
        if !on {
            let surface = self.surface(kind);
            if surface.is_up() {
                orders.push(Order::Leave(kind));
                (surface.leaves, surface.shown) = (Some(now + BACK_MS), None);
            }
            // It goes the same way as ever.
            let leaves = surface.leaves.filter(|until| now < *until);
            if leaves.is_none() {
                if surface.phase != Phase::Gone {
                    orders.push(Order::Destroy(kind));
                }
                *surface = Surface::new();
            }
            self.blank(kind);
            return leaves;
        }
        // On its way only the window is made.
        let sight = sight.filter(|_| is_up || self.surface(kind).phase == Phase::Gone);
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
                let is_new = !surface.is_up();
                surface.leaves = None;
                surface.phase = Phase::Open { hidden_since: None };
                let is_elsewhere = surface.shown.as_ref().is_none_or(|old| old.place != sight.place);
                if surface.shown.as_ref() != Some(&sight) {
                    orders.push(Order::Show(kind, Box::new(sight.clone())));
                    surface.shown = Some(sight);
                }
                if let Kind::Island(n) = kind
                    && is_elsewhere
                {
                    self.islands[usize::from(n)].stands_anew();
                }
                // The dock counts some seconds from here on.
                (is_new && kind == Kind::Dock).then_some(now)
            }
            (Phase::Open { hidden_since: None }, None) => {
                let surface = self.surface(kind);
                let Some(until) = surface.leaves else {
                    orders.push(Order::Leave(kind));
                    surface.leaves = Some(now + BACK_MS);
                    surface.shown = None;
                    self.blank(kind);
                    return Some(now + BACK_MS);
                };
                if now < until {
                    return Some(until);
                }
                orders.push(Order::Hide(kind));
                surface.phase = Phase::Open { hidden_since: Some(now) };
                surface.leaves = None;
                Some(now + KEPT_MS)
            }
            (Phase::Open { hidden_since: Some(since) }, None) if now - since >= KEPT_MS => {
                orders.push(Order::Destroy(kind));
                self.surface(kind).end();
                self.blank(kind);
                None
            }
            (Phase::Open { hidden_since: Some(since) }, None) => Some(since + KEPT_MS),
        }
    }

    /// Everything goes: the app ends, or the computer woke up and the pictures of the windows may be lost.
    pub fn all_gone(&mut self, why: Why) -> Vec<Order> {
        let mut orders = Vec::new();
        for kind in Kind::ALL {
            let surface = self.surface(kind);
            if surface.phase != Phase::Gone {
                orders.push(Order::Destroy(kind));
                surface.end_for(why);
            }
            self.blank(kind);
        }
        orders
    }
}

fn dock_sight(stage: &Stage, view: &DockView, tip: Option<Spot>) -> Sight {
    let (alone, is_whole) = dock_shape(view);
    let is_open = is_whole && view.open.is_some();
    let mut shape = stage.widen(alone, is_whole, is_open, view.edge);
    if let Some(tip) = tip {
        let size = (shape.outline.width, shape.outline.height);
        shape.outline = shape.outline.with(outline::boxed(size, tip, TIP_CORNER));
    }
    let mut post = post(Kind::Dock, &shape, json!(view));
    post["strip"] = json!({ "top": stage.strip.0, "height": stage.strip.1 });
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
