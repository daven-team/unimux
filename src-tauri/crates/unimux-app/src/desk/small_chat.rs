//! The small chat as the user has it: what opens in it and what in the main window, in which window of the desktop it lies, when
//! it goes, and what it hands to the main window. The window itself is [`super::chat_window`]; the dock or the island draws the
//! shape around it, and [`super::lay`] says when it shows and where.
//!
//! It closes by a click elsewhere as long as nobody pinned it and nothing in it would be lost; its page says both
//! (`desk:chatSays`). Closed it is only hidden, so the next opening shows at once; after [`KEPT`] it is gone.

use std::sync::Arc;
use std::time::{Duration, Instant};

use parking_lot::Mutex;
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::sync::oneshot;
use unimux_chat::{ApprovalKind, ChatThread, FailKind};
use unimux_ipc::Scope;
use unimux_ipc::guard::DESK_CHAT;

use super::life::Kind;
use super::place::ISLANDS;
use crate::chat_wiring::chat_if_running;
use crate::commands::os::NoticeTarget;
use crate::context::AppContext;
use crate::voice::session::{Ended, window_gone};

/// How long a closed one is kept.
const KEPT: Duration = Duration::from_secs(5 * 60);
/// The page of a quick question before it says how high it is: one line in its field.
const FIELD: u32 = 102;
/// How long the main window may take to fetch what it is handed.
const HAND_OVER: Duration = Duration::from_secs(10);

/// What the page says of itself.
#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Says {
    /// The chat or the empty chat it shows now.
    pub shows: Option<NoticeTarget>,
    /// Which opening it says that of ([`OpenChat::asked`]).
    pub asked: u64,
    pub pinned: bool,
    /// Something typed was not sent, or a message is on its way.
    pub busy: bool,
    /// How high the page is while only the field of a quick question stands there.
    pub tall: Option<u32>,
}

/// The chat that is open, for whoever draws the shape around it.
#[derive(Debug, Clone, PartialEq)]
pub struct OpenChat {
    /// The window it lies in.
    pub host: Kind,
    pub target: NoticeTarget,
    /// Grows with every opening and every other chat that is asked for.
    pub asked: u64,
    /// The key for a quick question opened it.
    pub is_quick: bool,
    /// How high its page is, in DIP, until something is asked there.
    pub low: Option<u32>,
}

#[derive(Default)]
struct State {
    host: Option<Kind>,
    /// What it was opened with, or shows since: the page asks for it when it starts.
    target: Option<NoticeTarget>,
    is_open: bool,
    is_pinned: bool,
    /// The chat that is pinned in the dock while another one is open in the island: it comes back after that.
    pinned: Option<NoticeTarget>,
    is_busy: bool,
    is_quick: bool,
    /// See [`OpenChat::low`].
    low: Option<u32>,
    /// A picture of the screen is taken for it: the windows of that have the keyboard meanwhile.
    is_held: bool,
    has_keys: bool,
    /// The chat the user has in front of them there, as the main window knows it.
    told: Option<String>,
    /// Grows with every opening and closing.
    round: u64,
    /// The window that had the keyboard before, as a number.
    before: isize,
    /// Somebody asked for it just now: it gets the keyboard when it shows.
    wants_keys: bool,
    /// The seat of the last click on the dock and when what it asked for was done, while nothing else opened or closed it.
    clicked: Option<(String, Instant)>,
}

/// Who asks for a chat.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Ask {
    /// A notification, the tray or the window: the chat is there afterwards, always.
    Show,
    /// The island of this display.
    Island(u8),
    /// A row of a menu of the dock.
    Dock,
    /// The key for a quick question. It comes over whatever is in front, and the next press closes it.
    Quick,
    /// A seat of the dock; a click on the one that is marked as open closes it.
    Seat { key: String, is_open: bool },
}

/// What is on the screen now.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
struct Scene {
    is_main_in_front: bool,
    has_dock: bool,
    /// The islands with room for a chat, by their numbers.
    has_island: [bool; ISLANDS],
    /// The one of them that is nearest to the user.
    near: Option<u8>,
    /// The display with the pointer, by the number of its island, whether that is there or not.
    here: Option<u8>,
}

impl Scene {
    #[cfg_attr(not(windows), allow(dead_code))]
    fn now(ctx: &Arc<AppContext>, is_main_in_front: bool) -> Self {
        let (desk, chosen) = (&ctx.desk, ctx.desk.store.behaviour());
        let is_controlled = || {
            let now = unimux_core::time::now_ms();
            crate::control::of(ctx).is_some_and(|control| control.pill(now).is_some())
        };
        // One that was switched off only says where it went, and has no room for a chat.
        let has_dock = desk.is_dock_shown() && chosen.dock.on;
        #[cfg(windows)]
        let pointer = Some(super::native_win::pointer());
        #[cfg(not(windows))]
        let pointer = None;
        let shown = desk.islands_shown(pointer);
        let shown = if chosen.island.on || is_controlled() { shown } else { Vec::new() };
        let has_island = [0, 1, 2].map(|n| shown.contains(&n));
        Self { is_main_in_front, has_dock, has_island, near: shown.first().copied(), here: desk.display_near(pointer) }
    }
}

/// The window that gets the chat; `None`: the main one. Whoever works there reads it there, but a click on the dock always
/// opens it from the dock.
fn host_of(ask: &Ask, scene: Scene) -> Option<Kind> {
    let Scene { is_main_in_front, has_dock, has_island, near, here } = scene;
    let dock = has_dock.then_some(Kind::Dock);
    let island = near.map(Kind::Island);
    match ask {
        Ask::Seat { .. } | Ask::Dock => Some(Kind::Dock),
        Ask::Quick => here.map(Kind::Island),
        _ if is_main_in_front => None,
        Ask::Island(n) if has_island[usize::from(*n)] => Some(Kind::Island(*n)),
        Ask::Island(_) => island.or(dock),
        Ask::Show => dock.or(island),
    }
}

/// What such a wish does.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Click {
    Open,
    /// It is open and shows something else, or has lost the keyboard.
    Change,
    Close,
    /// The second click of a double click: the first one did it.
    Nothing,
}

impl State {
    /// `at`: when the user clicked. `twice`: within this time two clicks are a double click. The seat counts and not the chat:
    /// a click on it may lead to another chat of its agent by now.
    fn click(&self, ask: &Ask, at: Instant, twice: Duration) -> Click {
        if let Ask::Seat { key, is_open } = ask {
            // Counted from the end of the first one, which may have built the window: the user saw nothing before.
            if self.clicked.as_ref().is_some_and(|(clicked, done)| clicked == key && at < *done + twice) {
                return Click::Nothing;
            }
            if self.is_open && *is_open {
                return Click::Close;
            }
        }
        if *ask == Ask::Quick && self.is_open {
            if self.is_held {
                return Click::Nothing;
            }
            // Without the keyboard it gets that first.
            if self.is_quick && self.has_keys {
                return Click::Close;
            }
        }
        if self.is_open { Click::Change } else { Click::Open }
    }

    /// Whether a click elsewhere closes it. One that was asked for and is not on the screen yet had no keyboard to lose, and
    /// while it is shown that may go and come back within a moment.
    fn goes(&self) -> bool {
        self.is_open && !self.wants_keys && !self.has_keys && !self.is_pinned && !self.is_busy && !self.is_held
    }

    /// The chat the user has in front of them there; `None` also while nothing changed.
    fn news(&mut self) -> Option<Option<String>> {
        let watched = match &self.target {
            // Under the field of a quick question nobody sees the messages.
            Some(NoticeTarget::Thread { thread_id }) if self.is_open && self.has_keys && self.low.is_none() => {
                Some(thread_id.clone())
            }
            _ => None,
        };
        (watched != self.told).then(|| {
            self.told = watched.clone();
            watched
        })
    }
}

struct Handed {
    what: Value,
    took: oneshot::Sender<()>,
}

#[derive(Default)]
pub struct SmallChat {
    state: Mutex<State>,
    /// What the main window is to open, until it fetches it.
    handed: Mutex<Vec<Handed>>,
    /// One opening at a time: building the window takes a while.
    opening: Mutex<()>,
}

/// Whether `target` opens in the small chat, as long as nobody works in the main window.
pub fn is_for_it(ctx: &AppContext, target: &NoticeTarget) -> bool {
    super::service::is_available(ctx) && belongs_here(ctx, target)
}

/// Opens what waits: a chat in the small chat when it fits there, everything else in the main window. Not on the UI thread: it
/// may build the window.
pub fn open_attention(ctx: &Arc<AppContext>, target: &NoticeTarget) {
    ask(ctx, target, &Ask::Show);
}

pub fn ask(ctx: &Arc<AppContext>, target: &NoticeTarget, ask: &Ask) {
    if open(ctx, target, ask) {
        return;
    }
    if let Some(os) = ctx.os.get() {
        os.open(target);
    }
}

/// The key for a quick question was pressed: a field over whatever is in front, or that one goes. The page knows the agent the
/// user asks and shows its main chat, or an empty one (`placeToAsk` of smallChat.ts).
pub fn ask_quickly(ctx: &Arc<AppContext>) {
    ask(ctx, &NoticeTarget::NewChat { agent_ref: None, project_id: None }, &Ask::Quick);
}

fn belongs_here(ctx: &AppContext, target: &NoticeTarget) -> bool {
    match target {
        NoticeTarget::NewChat { .. } => true,
        NoticeTarget::Thread { thread_id } => {
            let (Some(chat), Ok(id)) = (chat_if_running(ctx), serde_json::from_value(json!(thread_id))) else { return false };
            let Some(thread) = chat.thread(&id) else { return false };
            let asks: Vec<ApprovalKind> =
                chat.pending_all().into_iter().filter(|open| open.thread == id).map(|open| open.request.kind).collect();
            let state = ctx.state.get();
            let has_project = state["projects"].as_array().is_some_and(|all| all.iter().any(|p| p["id"] == *thread.project_id));
            has_project && fits(&thread, &asks)
        }
        _ => false,
    }
}

/// Not here: a plan (it needs room), a provider that wants a sign-in or an update, the work of an automation, the
/// talk of a group, and what is put away.
fn fits(thread: &ChatThread, asks: &[ApprovalKind]) -> bool {
    let failure = thread.failure.or(thread.unseen_failure);
    !thread.archived
        && thread.automation.is_none()
        && thread.channel_id.is_none()
        && !matches!(failure, Some(FailKind::Auth | FailKind::Version))
        && !asks.contains(&ApprovalKind::Plan)
}

/// The page of the small chat hears `event`; nothing without one.
fn tell(ctx: &AppContext, event: &str, args: &Value) {
    ctx.events.emit_raw(&Scope::Window(DESK_CHAT.into()), event, args);
}

/// The main window hears which chat the user has in front of them here: it alerts to none that they read.
fn tell_watched(ctx: &AppContext, news: Option<Option<String>>) {
    if let Some(watched) = news {
        ctx.events.emit(Scope::Main, "desk:watching", vec![json!(watched)]);
    }
}

impl SmallChat {
    /// What is open now, for the dock and the island.
    pub fn now(&self) -> Option<OpenChat> {
        let state = self.state.lock();
        let (host, target) = (state.host?, state.target.clone()?);
        let (is_quick, low) = (state.is_quick, state.low);
        state.is_open.then_some(OpenChat { host, target, asked: state.round, is_quick, low })
    }

    /// What the page hears when it shows, or starts: what to show, in which window, whether it is pinned, which opening that is,
    /// and whether it is for a quick question.
    fn words(&self) -> Option<[Value; 5]> {
        let state = self.state.lock();
        let at = if state.host.is_some_and(Kind::is_island) { "island" } else { "dock" };
        Some([json!(state.target.as_ref()?), json!(at), json!(state.is_pinned), json!(state.round), json!(state.is_quick)])
    }

    /// The same as one value, for a page that starts.
    pub fn told(&self) -> Value {
        let as_one = |[target, at, pinned, asked, quick]: [Value; 5]| json!({ "target": target, "at": at, "pinned": pinned, "asked": asked, "quick": quick });
        self.words().map_or(Value::Null, as_one)
    }

    #[cfg(test)]
    fn opened(&self, target: &NoticeTarget, host: Kind) {
        self.opens(target, host, false);
    }

    fn opens(&self, target: &NoticeTarget, host: Kind, is_quick: bool) {
        let mut state = self.state.lock();
        state.round += 1;
        // A pin belongs to the dock, and the chat with it waits there while another one is open in the island.
        if !state.is_open {
            (state.is_pinned, state.pinned) = (false, None);
        } else if state.host.is_none_or(|old| old.is_island() != host.is_island()) {
            let old = state.target.clone().filter(|_| state.is_pinned);
            state.is_pinned = state.pinned.take().is_some();
            state.pinned = old;
        }
        (state.is_open, state.host, state.wants_keys) = (true, Some(host), true);
        // Until its page says more: what was typed for another chat is kept there.
        state.is_busy = false;
        (state.is_quick, state.low) = (is_quick, is_quick.then_some(FIELD));
        state.target = Some(target.clone());
        state.clicked = None;
    }

    /// The window it lies in is gone, and `host` has it from now on. Its page stays as it is, with what was typed there.
    #[cfg_attr(not(windows), allow(dead_code))]
    pub(super) fn moves(&self, host: Kind) {
        self.state.lock().host = Some(host);
    }

    /// The round that begins with this closing; `None`: it was closed already. The chat that is pinned in the dock is open again
    /// then, without the keyboard.
    fn closed(&self) -> Option<u64> {
        let mut state = self.state.lock();
        if !std::mem::take(&mut state.is_open) {
            return None;
        }
        (state.is_pinned, state.is_busy, state.has_keys, state.wants_keys) = (false, false, false, false);
        (state.is_quick, state.low) = (false, None);
        state.clicked = None;
        state.round += 1;
        if let Some(pinned) = state.pinned.take() {
            (state.is_open, state.is_pinned, state.host, state.target) = (true, true, Some(Kind::Dock), Some(pinned));
        }
        Some(state.round)
    }

    /// What a click on a seat asked for is done: from now on the next one is another one after a while.
    fn clicked(&self, ask: &Ask) {
        if let Ask::Seat { key, .. } = ask {
            self.state.lock().clicked = Some((key.clone(), Instant::now()));
        }
    }

    /// Whether nobody opened it since `round`.
    fn is_spent(&self, round: u64) -> bool {
        let state = self.state.lock();
        !state.is_open && state.round == round
    }
}

/// What the page says of itself.
pub fn says(ctx: &AppContext, says: Says) {
    let (is_other, news) = {
        let mut state = ctx.desk.chat.state.lock();
        // Of a chat before, or on its way while another one was asked for.
        if says.asked != state.round {
            return;
        }
        (state.is_pinned, state.is_busy) = (says.pinned, says.busy);
        let is_other = says.shows.is_some() && says.shows != state.target;
        if is_other {
            state.target = says.shows;
        }
        let low = says.tall.filter(|_| state.is_quick);
        let is_other = std::mem::replace(&mut state.low, low) != low || is_other;
        (is_other, state.news())
    };
    tell_watched(ctx, news);
    if is_other {
        ctx.desk.chat_changed();
    }
}

/// Keeps it open while a picture of the screen is taken for it. Afterwards it is as before: gone when the user went elsewhere.
pub fn hold(ctx: &Arc<AppContext>, on: bool) {
    ctx.desk.chat.state.lock().is_held = on;
    #[cfg(windows)]
    if !on {
        look_again(ctx);
    }
}

/// Closes it: its page is empty and the keyboard is back at once, the window goes with the shape around it ([`super::lay`]).
/// `gives_back`: the program that had the keyboard before gets it again. Only when the user closed it: else what they are typing
/// would go on there.
pub fn close(ctx: &Arc<AppContext>, gives_back: bool) {
    let Some(round) = ctx.desk.chat.closed() else { return };
    window_gone(ctx, DESK_CHAT, Ended::Hidden);
    let news = ctx.desk.chat.state.lock().news();
    tell_watched(ctx, news);
    #[cfg(windows)]
    os::give_back(ctx, gives_back);
    #[cfg(not(windows))]
    let _ = gives_back;
    tell(ctx, "window:shown", &json!([false]));
    ctx.desk.chat_changed();
    let weak = Arc::downgrade(ctx);
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(KEPT).await;
        if let Some(ctx) = weak.upgrade().filter(|ctx| ctx.desk.chat.is_spent(round)) {
            super::chat_window::discard(&ctx);
        }
    });
}

/// Its page or its window is gone: there is nothing to show the pinned chat in either.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn lost(ctx: &Arc<AppContext>) {
    ctx.desk.chat.state.lock().pinned = None;
    close(ctx, false);
}

/// Gives the main window something to open, brings it up and closes the small chat. False when it did not fetch it in time:
/// the small chat still has what was typed then.
pub async fn open_in_main(ctx: &Arc<AppContext>, what: Value) -> bool {
    let (took, taken) = oneshot::channel();
    ctx.desk.chat.handed.lock().push(Handed { what, took });
    if let Some(os) = ctx.os.get() {
        os.show_cell(None);
    }
    ctx.events.emit(Scope::Main, "desk:handover", Vec::new());
    let is_taken = matches!(tokio::time::timeout(HAND_OVER, taken).await, Ok(Ok(())));
    ctx.desk.chat.handed.lock().retain(|handed| !handed.took.is_closed());
    if is_taken {
        close(ctx, false);
    }
    is_taken
}

/// What the main window is to open now.
pub fn take_handover(ctx: &AppContext) -> Vec<Value> {
    let handed = std::mem::take(&mut *ctx.desk.chat.handed.lock());
    // Who gave up waiting kept it.
    handed.into_iter().filter_map(|Handed { what, took }| took.send(()).is_ok().then_some(what)).collect()
}

/// A chat that is begun here runs what the user chose last with the agent, as one begun in the main window does (`choiceFor` of
/// models/choice.ts): as long as the file of the agent says what it said then.
pub fn add_choice(ctx: &Arc<AppContext>, request: &mut Value) {
    let state = ctx.state.get();
    let Some(agent_ref) = request["agentRef"].as_str().map(str::to_string) else { return };
    let last = &state["settings"]["agentMode"]["lastChoice"][&agent_ref];
    if last.is_null() {
        return;
    }
    let (provider, file) = match agent_ref.strip_prefix("builtin:") {
        Some(id) => (id.to_string(), (None, None)),
        None => {
            let all = crate::catalog_wiring::ensure_catalog(ctx).list_every_agent();
            let Some(def) = all.into_iter().find(|entry| entry.agent_ref == agent_ref).map(|entry| entry.def) else { return };
            let fields = def.unimux.unwrap_or_default();
            let provider = fields.provider.unwrap_or_else(|| "claude".into());
            let named = |model: Option<String>| model.filter(|m| !m.is_empty() && m != "inherit");
            let own = named(def.model).filter(|_| provider == "claude");
            (provider, (own.or(named(fields.model)), fields.effort))
        }
    };
    let said = |key: &str| last["base"][key].as_str().map(str::to_string);
    if last["provider"] != provider.as_str() || (said("model"), said("effort")) != file {
        return;
    }
    for key in ["model", "effort"] {
        if last[key].is_string() {
            request[key] = last[key].clone();
        }
    }
}

/// The agents the dock has a place for: what the user pinned, until then the three used last.
pub fn pins(ctx: &AppContext) -> Vec<String> {
    let chosen = ctx.desk.store.chosen();
    if let Some(pins) = chosen["dock"]["pins"].as_array() {
        return pins.iter().filter_map(|pin| pin.as_str().map(str::to_string)).collect();
    }
    let threads = chat_if_running(ctx).map(|chat| chat.list(&Default::default())).unwrap_or_default();
    super::dock_model::used_last(threads.iter())
}

pub fn pin(ctx: &AppContext, agent_ref: &str, on: bool) -> Result<(), String> {
    let mut pins = pins(ctx);
    pins.retain(|pin| pin != agent_ref);
    if on {
        pins.push(agent_ref.to_string());
    }
    ctx.desk.store.set(&json!({ "dock": { "pins": pins } })).map(|_| ())
}

#[cfg(not(windows))]
fn open(_ctx: &Arc<AppContext>, _target: &NoticeTarget, _ask: &Ask) -> bool {
    false
}

#[cfg(windows)]
use os::open;
#[cfg(windows)]
pub use os::{follow, look_again, run_step};

#[cfg(windows)]
mod os {
    use tauri::{Manager, WebviewWindow, WindowEvent};
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::Input::KeyboardAndMouse::GetDoubleClickTime;
    use windows::Win32::UI::WindowsAndMessaging::{
        GA_ROOTOWNER, GetAncestor, GetForegroundWindow, IsWindow, IsWindowVisible, SWP_NOACTIVATE, SWP_NOSIZE, SWP_NOZORDER,
        SetForegroundWindow, SetWindowPos,
    };

    use super::super::lay::Step;
    use super::super::{chat_window, native_win, window};
    use super::*;

    /// A click elsewhere: the next window has the keyboard only a moment after this one lost it.
    const SETTLES: Duration = Duration::from_millis(120);

    fn handle(window: &WebviewWindow) -> Option<HWND> {
        window.hwnd().ok().map(|hwnd| HWND(hwnd.0))
    }

    fn small_chat(ctx: &AppContext) -> Option<WebviewWindow> {
        ctx.app()?.get_webview_window(DESK_CHAT)
    }

    /// The window or a dialog of it has the keyboard.
    fn is_in_front(window: &WebviewWindow) -> bool {
        // SAFETY: plain queries.
        handle(window).is_some_and(|hwnd| unsafe { GetAncestor(GetForegroundWindow(), GA_ROOTOWNER) } == hwnd)
    }

    pub(super) fn open(ctx: &Arc<AppContext>, target: &NoticeTarget, ask: &Ask) -> bool {
        let at = Instant::now();
        let Some(app) = ctx.app().cloned() else { return false };
        let chat = &ctx.desk.chat;
        let _one = chat.opening.lock();
        // SAFETY: a plain query.
        let twice = Duration::from_millis(unsafe { GetDoubleClickTime() }.into());
        let click = chat.state.lock().click(ask, at, twice);
        match click {
            Click::Nothing => return true,
            Click::Close => {
                close(ctx, true);
                chat.clicked(ask);
                return true;
            }
            Click::Open | Click::Change => {}
        }
        if !is_for_it(ctx, target) {
            return false;
        }
        let main = app.get_webview_window(crate::windows::MAIN).filter(|_| !ctx.overrides.offscreen);
        let scene = Scene::now(ctx, main.is_some_and(|main| is_in_front(&main)));
        let Some(host) = host_of(ask, scene) else { return false };
        // SAFETY: a plain query.
        let before = unsafe { GetForegroundWindow() };
        if small_chat(ctx).and_then(|window| handle(&window)) != Some(before) {
            chat.state.lock().before = before.0 as isize;
        }
        chat.opens(target, host, *ask == Ask::Quick);
        // The shape grows at once, also while the window is still being built.
        ctx.desk.chat_changed();
        if let Err(why) = chat_window::ensure(&app, ctx) {
            ctx.crash.warn(&format!("small chat: {why}"));
            close(ctx, false);
            return false;
        }
        ctx.desk.chat_changed();
        chat.clicked(ask);
        true
    }

    /// The program that had the keyboard before the chat gets it again.
    pub(super) fn give_back(ctx: &Arc<AppContext>, gives_back: bool) {
        let before = std::mem::take(&mut ctx.desk.chat.state.lock().before);
        let Some(window) = small_chat(ctx).filter(|_| gives_back && !ctx.overrides.offscreen) else { return };
        let Some(app) = ctx.app() else { return };
        let _ = app.run_on_main_thread(move || {
            let before = HWND(before as *mut _);
            // While this one is in front it may say who is next.
            // SAFETY: queries, and a window that is gone answers with an error.
            unsafe {
                if is_in_front(&window) && IsWindow(Some(before)).as_bool() && IsWindowVisible(before).as_bool() {
                    let _ = SetForegroundWindow(before);
                }
            }
        });
    }

    /// Runs a step of [`super::super::lay`]. On the UI thread.
    pub fn run_step(ctx: &Arc<AppContext>, step: Step) {
        let Some(shown) = small_chat(ctx) else { return };
        let Some(hwnd) = handle(&shown) else { return };
        let place = |[x, y, width, height]: [i32; 4]| {
            // SAFETY: the live window, on its thread.
            unsafe {
                let flags = SWP_NOZORDER | SWP_NOACTIVATE;
                // First only there: on a screen of another scale Windows makes the window another size.
                let _ = SetWindowPos(hwnd, None, x, y, 0, 0, SWP_NOSIZE | flags);
                let _ = SetWindowPos(hwnd, None, x, y, width, height, flags);
            }
        };
        match step {
            Step::Move(rect) => place(rect),
            Step::Empty => tell(ctx, "window:shown", &json!([false])),
            Step::Hide => {
                window::above(None);
                crate::windows::hide(&shown);
                // Out of sight with its host it is still open, and nothing in it is read.
                tell(ctx, "window:shown", &json!([false]));
            }
            Step::Show(kind, rect) => {
                let Some(words) = ctx.desk.chat.words() else { return };
                place(rect);
                // Before it comes to the front: no key that is meant for the program there reaches what it showed before.
                tell(ctx, "window:shown", &json!([true]));
                tell(ctx, "desk:chatOpen", &json!(words));
                let wants_keys = std::mem::take(&mut ctx.desk.chat.state.lock().wants_keys);
                let takes_keys = wants_keys && !ctx.overrides.offscreen;
                native_win::plain(hwnd);
                if takes_keys {
                    // The window library gives the keyboard only to a window that it showed itself.
                    let _ = shown.show();
                } else {
                    crate::windows::show_without_focus(&shown);
                }
                // It is a program one can switch to, and the system gives those a button every time they show.
                let _ = shown.set_skip_taskbar(true);
                window::above(Some((kind, hwnd)));
                if takes_keys {
                    let _ = shown.set_focus();
                }
                let news = {
                    let mut state = ctx.desk.chat.state.lock();
                    // Nothing off screen ever has the keyboard: there an open one counts as if it had.
                    state.has_keys = ctx.overrides.offscreen || is_in_front(&shown);
                    state.news()
                };
                tell_watched(ctx, news);
            }
        }
    }

    /// Whether the user went elsewhere. A menu of the dock has the keyboard for its time, and is part of the same shape.
    pub fn look_again(ctx: &Arc<AppContext>) {
        let weak = Arc::downgrade(ctx);
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(SETTLES).await;
            let Some(ctx) = weak.upgrade() else { return };
            // SAFETY: a plain query.
            let is_desk = native_win::is_desk(unsafe { GetForegroundWindow() });
            // A dialog of it is no click elsewhere.
            let is_here = is_desk || small_chat(&ctx).is_some_and(|me| is_in_front(&me));
            if ctx.desk.chat.state.lock().goes() && !is_here {
                close(&ctx, false);
            }
        });
    }

    /// Follows the window from its beginning: Alt+F4 only closes the chat, and a click elsewhere too as long as nothing holds it.
    pub fn follow(window: &WebviewWindow, ctx: &Arc<AppContext>) {
        let weak = Arc::downgrade(ctx);
        window.on_window_event(move |event| {
            let Some(ctx) = weak.upgrade() else { return };
            match event {
                WindowEvent::CloseRequested { api, .. } => {
                    api.prevent_close();
                    close(&ctx, true);
                }
                WindowEvent::Focused(has_keys) => {
                    let news = {
                        let mut state = ctx.desk.chat.state.lock();
                        state.has_keys = *has_keys;
                        state.news()
                    };
                    tell_watched(&ctx, news);
                    if !has_keys {
                        look_again(&ctx);
                    }
                }
                WindowEvent::Destroyed => {
                    native_win::forget_chat();
                    lost(&ctx);
                    ctx.desk.chat_changed();
                }
                _ => {}
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const TWICE: Duration = Duration::from_millis(500);

    fn thread(id: &str) -> NoticeTarget {
        NoticeTarget::Thread { thread_id: id.into() }
    }
    fn new_chat(agent: Option<&str>) -> NoticeTarget {
        NoticeTarget::NewChat { agent_ref: agent.map(str::to_string), project_id: None }
    }
    fn context(state: Value) -> (tempfile::TempDir, Arc<AppContext>) {
        let (dir, ctx, _router) = crate::cells::test_ctx_with(Default::default(), state);
        (dir, ctx)
    }

    fn seat(key: &str, is_open: bool) -> Ask {
        Ask::Seat { key: key.into(), is_open }
    }

    /// Who asks, and what is on the screen: the dock grows only for whoever works on the desktop, except for a click on it.
    #[test]
    fn a_chat_opens_out_of_what_was_clicked() {
        let scene = |main, dock, islands: &[u8]| {
            let has_island = [0, 1, 2].map(|n| islands.contains(&n));
            Scene { is_main_in_front: main, has_dock: dock, has_island, near: islands.first().copied(), here: Some(2) }
        };
        let both: &[u8] = &[1, 0];
        for (ask, main, dock, islands, host) in [
            (seat("a", false), true, true, both, Some(Kind::Dock)),
            (Ask::Dock, true, true, both, Some(Kind::Dock)),
            // On the display it was clicked on.
            (Ask::Island(0), false, true, both, Some(Kind::Island(0))),
            (Ask::Island(1), false, true, both, Some(Kind::Island(1))),
            // That island went in the meantime: the nearest one, the dock, or the main window.
            (Ask::Island(0), false, true, &[2], Some(Kind::Island(2))),
            (Ask::Island(0), false, true, &[], Some(Kind::Dock)),
            (Ask::Island(0), false, false, &[], None),
            (Ask::Island(0), true, true, both, None),
            // The key works everywhere, and with every island switched off.
            (Ask::Quick, true, true, both, Some(Kind::Island(2))),
            (Ask::Quick, false, false, &[], Some(Kind::Island(2))),
            (Ask::Show, true, true, both, None),
            (Ask::Show, false, true, both, Some(Kind::Dock)),
            (Ask::Show, false, false, both, Some(Kind::Island(1))),
            (Ask::Show, false, false, &[], None),
        ] {
            assert_eq!(host_of(&ask, scene(main, dock, islands)), host, "{ask:?} {main} {dock} {islands:?}");
        }
    }

    #[test]
    fn the_key_opens_an_empty_chat_gives_it_the_keyboard_and_closes_it() {
        let chat = SmallChat::default();
        let press = || chat.state.lock().click(&Ask::Quick, Instant::now(), TWICE);
        assert_eq!(press(), Click::Open);
        chat.opens(&new_chat(None), Kind::Island(0), true);
        assert_eq!(press(), Click::Change, "it is not on the screen yet");
        chat.state.lock().has_keys = true;
        chat.state.lock().is_held = true;
        assert_eq!(press(), Click::Nothing, "a picture of the screen is taken");
        chat.state.lock().is_held = false;
        assert_eq!(press(), Click::Close);
        chat.closed();
        chat.opened(&thread("a"), Kind::Island(0));
        chat.state.lock().has_keys = true;
        assert_eq!(press(), Click::Change, "another chat makes way for the question");
    }

    #[test]
    fn a_quick_question_is_as_high_as_its_page_says_until_something_is_asked() {
        let (_dir, ctx) = context(json!({ "projects": [] }));
        let chat = &ctx.desk.chat;
        let now = || chat.now().map(|open| (open.is_quick, open.low)).unwrap();
        let say =
            |shows, tall| says(&ctx, Says { shows: Some(shows), asked: chat.now().unwrap().asked, tall, ..Says::default() });
        chat.opens(&new_chat(None), Kind::Island(0), true);
        assert_eq!((now(), chat.told()["quick"].clone()), ((true, Some(FIELD)), json!(true)));
        say(new_chat(Some("user:a")), Some(180));
        assert_eq!(now(), (true, Some(180)));
        // Its main chat, of which only the field is there.
        chat.state.lock().has_keys = true;
        say(thread("a"), Some(96));
        assert_eq!(chat.state.lock().told, None, "none of its messages is seen");
        say(thread("a"), None);
        assert_eq!(now(), (true, None), "the answer has all the room there is");
        assert_eq!(chat.state.lock().told.as_deref(), Some("a"));
        chat.opened(&thread("b"), Kind::Island(0));
        say(thread("b"), Some(180));
        assert_eq!(now(), (false, None));
    }

    /// The display with the chat is unplugged: the page hears nothing of it, so what was typed there stays.
    #[test]
    fn a_chat_that_moves_to_another_display_is_the_same_opening() {
        let chat = SmallChat::default();
        chat.opened(&thread("a"), Kind::Island(1));
        let (before, told) = (chat.now().unwrap(), chat.told());
        chat.moves(Kind::Island(0));
        assert_eq!(chat.now(), Some(OpenChat { host: Kind::Island(0), ..before }));
        assert_eq!(chat.told(), told);
    }

    #[test]
    fn a_second_click_on_a_face_closes_it_and_another_face_changes_it() {
        let chat = SmallChat::default();
        let click = |key: &str, is_open| chat.state.lock().click(&seat(key, is_open), Instant::now(), TWICE);
        assert_eq!(click("a", false), Click::Open);
        chat.opened(&thread("a"), Kind::Dock);
        // Also when another program has the keyboard: the face is lit, and what is lit goes out.
        assert_eq!(click("a", true), Click::Close);
        assert_eq!(click("b", false), Click::Change);
        assert_eq!(chat.state.lock().click(&Ask::Dock, Instant::now(), TWICE), Click::Change);
        chat.closed();
        assert_eq!(click("a", true), Click::Open, "the dock did not hear yet that it is closed");
    }

    #[test]
    fn a_double_click_on_a_face_is_one_click() {
        let chat = SmallChat::default();
        let face = |key: &str, is_open, after: u64| {
            let at =
                chat.state.lock().clicked.as_ref().map_or_else(Instant::now, |(_, done)| *done + Duration::from_millis(after));
            chat.state.lock().click(&seat(key, is_open), at, TWICE)
        };
        chat.opened(&thread("a"), Kind::Dock);
        chat.clicked(&seat("a", false));
        assert_eq!(face("a", true, 200), Click::Nothing, "it opened a moment ago");
        assert_eq!(face("b", false, 200), Click::Change, "another face is another click");
        assert_eq!(face("a", true, 600), Click::Close);
        chat.closed();
        chat.clicked(&seat("a", true));
        assert_eq!(face("a", false, 200), Click::Nothing, "it closed a moment ago");
        assert_eq!(face("a", false, 600), Click::Open);
    }

    /// A click that came while the first one still built the window is the second one of two.
    #[test]
    fn a_click_during_the_building_of_the_window_does_not_close_it() {
        let chat = SmallChat::default();
        let at = Instant::now();
        chat.opened(&thread("a"), Kind::Dock);
        chat.clicked(&seat("a", false));
        assert_eq!(chat.state.lock().click(&seat("a", true), at, Duration::ZERO), Click::Nothing);
    }

    #[test]
    fn who_says_that_something_waits_never_closes_it() {
        let chat = SmallChat::default();
        chat.opened(&thread("a"), Kind::Dock);
        let show = || chat.state.lock().click(&Ask::Show, Instant::now(), TWICE);
        assert_eq!(show(), Click::Change);
        chat.closed();
        chat.clicked(&seat("a", true));
        assert_eq!(show(), Click::Open, "also right after a click on the face closed it");
    }

    #[test]
    fn whoever_draws_the_shape_hears_what_is_open_and_the_page_where_it_lies() {
        let (_dir, ctx) = context(json!({ "projects": [] }));
        let chat = &ctx.desk.chat;
        assert_eq!((chat.now(), chat.told()), (None, Value::Null));
        chat.opened(&thread("a"), Kind::Dock);
        let first = chat.now().unwrap();
        assert_eq!((first.host, &first.target), (Kind::Dock, &thread("a")));
        chat.state.lock().is_pinned = true;
        let told = json!({ "target": { "kind": "thread", "threadId": "a" }, "at": "dock", "pinned": true, "asked": first.asked, "quick": false });
        assert_eq!(chat.told(), told);
        chat.closed();
        chat.opened(&thread("a"), Kind::Island(0));
        let next = chat.now().unwrap();
        assert!(next.host == Kind::Island(0) && next.asked > first.asked, "asked for once more");
        assert_eq!((&chat.told()["at"], &chat.told()["pinned"]), (&json!("island"), &json!(false)));
        // The first message made a chat of the empty one: the same opening.
        says(&ctx, Says { shows: Some(thread("b")), asked: next.asked, ..Says::default() });
        assert_eq!(chat.now(), Some(OpenChat { target: thread("b"), ..next }));
        chat.closed();
        assert_eq!(chat.now(), None);
    }

    #[test]
    fn a_click_elsewhere_closes_it_unless_something_would_be_lost() {
        let (_dir, ctx) = context(json!({ "projects": [] }));
        let goes = |pinned, busy| {
            ctx.desk.chat.opened(&thread("a"), Kind::Dock);
            let asked = ctx.desk.chat.now().unwrap().asked;
            says(&ctx, Says { asked, pinned, busy, ..Says::default() });
            // It is on the screen now.
            ctx.desk.chat.state.lock().wants_keys = false;
            ctx.desk.chat.state.lock().goes()
        };
        assert!(goes(false, false));
        ctx.desk.chat.state.lock().has_keys = true;
        assert!(!ctx.desk.chat.state.lock().goes(), "it lost the keyboard only while it opened");
        ctx.desk.chat.state.lock().has_keys = false;
        assert!(!goes(true, false), "pinned");
        assert!(!goes(false, true), "typed or on its way");
        ctx.desk.chat.state.lock().is_held = true;
        assert!(!goes(false, false), "a picture of the screen is taken for it");
        ctx.desk.chat.state.lock().is_held = false;
        assert!(goes(false, false));
        ctx.desk.chat.closed();
        assert!(!ctx.desk.chat.state.lock().goes(), "closed already");
    }

    /// The first time its window is built, which takes far longer than a menu of the dock is closed for.
    #[cfg(windows)]
    #[test]
    fn a_chat_that_was_asked_for_does_not_close_before_it_shows() {
        let (_dir, ctx) = context(json!({ "projects": [] }));
        let look = || {
            look_again(&ctx);
            std::thread::sleep(Duration::from_millis(400));
            ctx.desk.chat.now().is_some()
        };
        ctx.desk.chat.opened(&new_chat(None), Kind::Dock);
        assert!(look(), "the menu it was picked from closed a moment ago");
        ctx.desk.chat.state.lock().wants_keys = false;
        assert!(!look(), "shown, and the user is elsewhere");
    }

    /// What the page says crosses the click on another face: the light would go back to the face before.
    #[test]
    fn what_is_said_of_the_chat_before_counts_no_more() {
        let (_dir, ctx) = context(json!({ "projects": [] }));
        let chat = &ctx.desk.chat;
        chat.opened(&thread("a"), Kind::Dock);
        let of_a = Says { shows: Some(thread("a")), asked: chat.now().unwrap().asked, pinned: true, busy: true, tall: None };
        chat.opened(&thread("b"), Kind::Dock);
        says(&ctx, of_a.clone());
        let now = chat.now().unwrap();
        assert_eq!((&now.target, chat.told()["pinned"].clone()), (&thread("b"), json!(false)));
        assert!(!chat.state.lock().is_busy);
        says(&ctx, Says { shows: Some(thread("b")), asked: now.asked, ..of_a });
        assert!(chat.state.lock().is_busy && chat.told()["pinned"] == true);
    }

    #[test]
    fn a_dock_that_says_goodbye_gets_no_chat() {
        let (_dir, ctx) = context(json!({ "projects": [] }));
        let host = || host_of(&Ask::Show, Scene::now(&ctx, false));
        ctx.desk.window_is(Kind::Dock, true);
        assert_eq!(host(), Some(Kind::Dock));
        ctx.desk.store.set(&json!({ "dock": { "on": false } })).unwrap();
        assert_eq!(host(), None, "the main window shows it");
        ctx.desk.islands_are(vec![(0, unimux_platform::screen::Rect::new(0.0, 0.0, 1920.0, 1080.0))]);
        assert_eq!(host(), Some(Kind::Island(0)));
        ctx.desk.store.set(&json!({ "island": { "on": false } })).unwrap();
        assert_eq!(host(), None);
    }

    #[test]
    fn a_pin_stays_for_another_chat_of_the_dock_and_ends_with_the_closing() {
        let chat = SmallChat::default();
        chat.opened(&thread("a"), Kind::Dock);
        chat.state.lock().is_pinned = true;
        chat.opened(&thread("b"), Kind::Dock);
        assert!(chat.state.lock().is_pinned);
        chat.closed();
        assert_eq!(chat.now(), None);
        chat.opened(&thread("b"), Kind::Dock);
        assert!(!chat.state.lock().is_pinned);
    }

    /// Nobody may close what the user pinned: the island only borrows the window.
    #[test]
    fn a_pinned_chat_is_back_in_the_dock_when_the_one_on_the_island_is_closed() {
        let (_dir, ctx) = context(json!({ "projects": [] }));
        let chat = &ctx.desk.chat;
        let open = || chat.now().map(|open| (open.host, open.target));
        let pinned = || {
            chat.opened(&thread("a"), Kind::Dock);
            chat.state.lock().is_pinned = true;
            chat.opened(&thread("b"), Kind::Island(0));
            assert!(!chat.state.lock().is_pinned, "the island has no pin");
            assert_eq!(open(), Some((Kind::Island(0), thread("b"))));
        };
        pinned();
        chat.opened(&thread("c"), Kind::Island(0));
        let round = chat.closed().unwrap();
        assert_eq!(open(), Some((Kind::Dock, thread("a"))));
        assert!(chat.state.lock().is_pinned && !chat.state.lock().wants_keys && !chat.is_spent(round));
        chat.closed();
        assert_eq!(open(), None, "closed itself it stays closed");
        // A click on another face shows that one in the pinned window.
        pinned();
        chat.opened(&thread("c"), Kind::Dock);
        assert!(chat.state.lock().is_pinned);
        chat.closed();
        assert_eq!(open(), None);
        // Without its window there is nothing to come back in.
        pinned();
        lost(&ctx);
        assert_eq!(open(), None);
    }

    #[test]
    fn a_closed_one_is_spent_only_when_nobody_opened_it_since() {
        let chat = SmallChat::default();
        assert_eq!(chat.closed(), None, "nothing to close");
        chat.opened(&thread("a"), Kind::Dock);
        let round = chat.closed().unwrap();
        assert!(chat.is_spent(round));
        chat.opened(&thread("a"), Kind::Dock);
        assert!(!chat.is_spent(round), "it is open");
        chat.closed();
        assert!(!chat.is_spent(round), "its time begins anew");
    }

    #[test]
    fn the_main_window_hears_once_which_chat_is_in_front_of_the_user() {
        let chat = SmallChat::default();
        chat.opened(&thread("a"), Kind::Dock);
        let news = |has_keys: bool| {
            let mut state = chat.state.lock();
            state.has_keys = has_keys;
            state.news()
        };
        assert_eq!(news(true), Some(Some("a".into())));
        assert_eq!(news(true), None);
        assert_eq!(news(false), Some(None), "another program is in front");
        chat.opened(&new_chat(Some("user:a")), Kind::Dock);
        assert_eq!(news(true), None, "an empty chat is no chat");
    }

    fn chat_thread(more: Value) -> ChatThread {
        let mut thread = json!({
            "id": "11111111-1111-4111-8111-111111111111", "agentRef": "builtin:claude", "projectId": "p", "cwd": "C:/p", "title": "", "titleSource": "auto",
            "provider": "claude", "model": null, "permission": "ask", "status": "idle", "createdAt": 1, "updatedAt": 1,
        });
        thread.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        serde_json::from_value(thread).unwrap()
    }

    #[test]
    fn what_needs_room_or_a_sign_in_opens_in_the_main_window() {
        let plain = chat_thread(json!({}));
        assert!(fits(&plain, &[]));
        for kind in [
            ApprovalKind::Command,
            ApprovalKind::FileChange,
            ApprovalKind::Tool,
            ApprovalKind::Question,
            ApprovalKind::Permissions,
        ] {
            assert!(fits(&plain, &[kind]), "{kind:?}");
        }
        assert!(!fits(&plain, &[ApprovalKind::Command, ApprovalKind::Plan]));
        assert!(fits(&chat_thread(json!({ "failure": "limit", "status": "error" })), &[]), "a limit");
        for more in [
            json!({ "failure": "auth" }),
            json!({ "unseenFailure": "version" }),
            json!({ "archived": true }),
            json!({ "channelId": "c" }),
        ] {
            assert!(!fits(&chat_thread(more.clone()), &[]), "{more}");
        }
    }

    #[test]
    fn cells_runs_and_unknown_chats_belong_to_the_main_window() {
        let (_dir, ctx) = context(json!({ "projects": [] }));
        assert!(belongs_here(&ctx, &new_chat(None)));
        let run = NoticeTarget::Workflow { project_id: "p".into(), workflow_id: "w".into(), run_id: None };
        for target in [NoticeTarget::Window, NoticeTarget::Cell { cell_id: "c".into() }, run, thread("a")] {
            assert!(!belongs_here(&ctx, &target), "{target:?}");
        }
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn what_is_handed_over_is_fetched_once_and_closes_the_small_chat() {
        let (_dir, ctx) = context(json!({ "projects": [] }));
        ctx.desk.chat.opened(&thread("a"), Kind::Dock);
        let what = json!({ "kind": "thread", "threadId": "a", "unsent": { "text": "half a word" } });
        let (asked, handed) = (ctx.clone(), what.clone());
        let asking = tokio::spawn(async move { open_in_main(&asked, handed).await });
        let got = loop {
            let got = take_handover(&ctx);
            if !got.is_empty() {
                break got;
            }
            tokio::task::yield_now().await;
        };
        assert_eq!(got, [what]);
        assert!(asking.await.unwrap());
        assert!(take_handover(&ctx).is_empty() && !ctx.desk.chat.state.lock().is_open);
    }

    #[tokio::test(start_paused = true)]
    async fn a_main_window_that_does_not_answer_leaves_the_text_where_it_is() {
        let (_dir, ctx) = context(json!({ "projects": [] }));
        ctx.desk.chat.opened(&thread("a"), Kind::Dock);
        assert!(!open_in_main(&ctx, json!({ "kind": "newAgent" })).await);
        assert!(ctx.desk.chat.state.lock().is_open);
        assert!(take_handover(&ctx).is_empty(), "it would open twice later");
    }

    #[test]
    fn a_new_chat_runs_what_the_user_chose_last_as_long_as_the_file_says_the_same() {
        let last = |base: Value| json!({ "provider": "claude", "model": "opus", "effort": "high", "at": 1, "base": base });
        let ask = |choice: Value, agent: &str| {
            let state = json!({ "projects": [], "settings": { "agentMode": { "lastChoice": { agent: choice } } } });
            let (_dir, ctx) = context(state);
            let mut request = json!({ "agentRef": agent, "projectId": "p" });
            add_choice(&ctx, &mut request);
            (request["model"].clone(), request["effort"].clone())
        };
        let none = json!({ "model": null, "effort": null });
        assert_eq!(ask(last(none.clone()), "builtin:claude"), (json!("opus"), json!("high")));
        assert_eq!(ask(Value::Null, "builtin:claude"), (Value::Null, Value::Null));
        let mut other = last(none.clone());
        other["provider"] = json!("codex");
        assert_eq!(ask(other, "builtin:claude"), (Value::Null, Value::Null), "of another provider");
        assert_eq!(ask(last(json!({ "model": "haiku", "effort": null })), "builtin:claude").0, Value::Null, "the file changed");
        assert_eq!(ask(last(none), "user:gone").0, Value::Null, "no such agent");
    }

    #[test]
    fn an_agent_is_pinned_and_taken_off_without_losing_the_others() {
        let (_dir, ctx) = context(json!({ "projects": [] }));
        assert!(pins(&ctx).is_empty());
        pin(&ctx, "user:a", true).unwrap();
        pin(&ctx, "user:b", true).unwrap();
        pin(&ctx, "user:a", true).unwrap();
        assert_eq!(pins(&ctx), ["user:b", "user:a"]);
        pin(&ctx, "user:b", false).unwrap();
        assert_eq!(pins(&ctx), ["user:a"]);
    }
}
