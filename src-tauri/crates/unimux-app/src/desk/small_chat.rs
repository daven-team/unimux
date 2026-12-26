//! The small chat as the user has it: what opens in it and what in the main window, where it stands, when it goes, and what it
//! hands to the main window. The window itself is [`super::chat_window`].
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
use unimux_platform::screen::{Monitor, Rect};

use crate::chat_wiring::chat_if_running;
use crate::commands::os::NoticeTarget;
use crate::context::AppContext;

/// How long a closed one is kept.
const KEPT: Duration = Duration::from_secs(5 * 60);
/// How long the main window may take to fetch what it is handed.
const HAND_OVER: Duration = Duration::from_secs(10);
/// Between the small chat and what it was opened from, and to the ends of the screen, in DIP.
const GAP: f64 = 12.0;
/// Its size as long as the user did not change it, in DIP.
const SIZE: (f64, f64) = (380.0, 560.0);

/// What the page says of itself.
#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Says {
    /// The chat or the empty chat it shows now.
    pub shows: Option<NoticeTarget>,
    pub pinned: bool,
    /// Something typed was not sent, or a message is on its way.
    pub busy: bool,
}

#[derive(Default)]
struct State {
    /// What it was opened with, or shows since: the page asks for it when it starts.
    target: Option<NoticeTarget>,
    is_open: bool,
    is_pinned: bool,
    is_busy: bool,
    has_keys: bool,
    /// The chat the user has in front of them there, as the main window knows it.
    told: Option<String>,
    /// Grows with every opening and closing.
    round: u64,
    /// The size the user gave it, in DIP.
    size: Option<(f64, f64)>,
    /// The window that had the keyboard before, as a number.
    before: isize,
    /// The last click on a face and when what it asked for was done, while nothing else opened or closed the window.
    clicked: Option<(NoticeTarget, Instant)>,
}

/// Who asks for a chat.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Ask {
    /// Whoever says that something waits (the island, a notification, the tray): the chat is there afterwards, always.
    Show,
    /// A face of the dock: a click on the one whose chat is in front closes it.
    Face,
}

/// What such a wish does.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Click {
    Open,
    /// It is open and shows something else, or lies behind other windows; a pinned one stays where it is.
    Change,
    Close,
    /// The second click of a double click: the first one did it.
    Nothing,
}

/// The same chat, or an empty one with the same agent.
fn is_same(a: &NoticeTarget, b: &NoticeTarget) -> bool {
    match (a, b) {
        (NoticeTarget::NewChat { agent_ref: a, .. }, NoticeTarget::NewChat { agent_ref: b, .. }) => a == b,
        _ => a == b,
    }
}

impl State {
    /// `at`: when the user clicked. `twice`: within this time two clicks are a double click.
    fn click(&self, target: &NoticeTarget, ask: Ask, at: Instant, twice: Duration) -> Click {
        // Counted from the end of the first one, which may have built the window: the user saw nothing before.
        let is_second = |(clicked, done): &(NoticeTarget, Instant)| is_same(clicked, target) && at < *done + twice;
        if ask == Ask::Face && self.clicked.as_ref().is_some_and(is_second) {
            return Click::Nothing;
        }
        if !self.is_open {
            return Click::Open;
        }
        let is_shown = self.target.as_ref().is_some_and(|shown| is_same(shown, target));
        if ask == Ask::Face && is_shown && self.has_keys { Click::Close } else { Click::Change }
    }

    /// The size to open with. `live`: that of the window while it is open, which the user may have changed just now.
    #[cfg_attr(not(windows), allow(dead_code))]
    fn size(&self, live: Option<(f64, f64)>) -> (f64, f64) {
        live.or(self.size).unwrap_or(SIZE)
    }

    /// Whether a click elsewhere closes it. While it is built and shown the keyboard may go and come back within a moment: that
    /// is no click.
    fn goes(&self) -> bool {
        self.is_open && !self.has_keys && !self.is_pinned && !self.is_busy
    }

    /// The chat the user has in front of them there; `None` also while nothing changed.
    fn news(&mut self) -> Option<Option<String>> {
        let watched = match &self.target {
            Some(NoticeTarget::Thread { thread_id }) if self.is_open && self.has_keys => Some(thread_id.clone()),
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
    #[cfg_attr(not(windows), allow(dead_code))]
    opening: Mutex<()>,
}

/// Whether `target` opens in the small chat, as long as nobody works in the main window.
pub fn is_for_it(ctx: &AppContext, target: &NoticeTarget) -> bool {
    super::service::is_available(ctx) && belongs_here(ctx, target)
}

/// Opens what waits: a chat in the small chat when it fits there, everything else in the main window. Not on the UI thread: it
/// may build the window.
pub fn open_attention(ctx: &Arc<AppContext>, target: &NoticeTarget) {
    ask(ctx, target, Ask::Show);
}

/// The same for a click on a face of the dock, which also closes the chat it opened.
pub fn click_face(ctx: &Arc<AppContext>, target: &NoticeTarget) {
    ask(ctx, target, Ask::Face);
}

fn ask(ctx: &Arc<AppContext>, target: &NoticeTarget, ask: Ask) {
    if is_for_it(ctx, target) && open(ctx, target, ask) {
        return;
    }
    if let Some(os) = ctx.os.get() {
        os.open(target);
    }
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

/// What stands on the screen, in pixels: the dock with the height the pointer has on it, or else the island.
#[derive(Debug, Clone, Copy, Default)]
struct Beside {
    dock: Option<(Rect, f64)>,
    island: Option<Rect>,
}

fn screen_of(monitors: &[Monitor], (x, y): (f64, f64)) -> Option<&Monitor> {
    let holds = |r: &Rect| x >= r.x && x < r.right() && y >= r.y && y < r.bottom();
    monitors.iter().find(|m| holds(&m.bounds)).or_else(|| monitors.iter().find(|m| m.primary)).or_else(|| monitors.first())
}

/// Where the window goes: beside the dock with its middle at the face that was clicked, else under the island, else at the top
/// of the main screen; always whole on the screen. `x, y, width, height` in pixels and the scale of that screen.
fn spot(monitors: &[Monitor], beside: Beside, size: (f64, f64)) -> Option<([i32; 4], f64)> {
    let at = match (beside.dock, beside.island) {
        (Some((dock, y)), _) => (dock.x + dock.width / 2.0, y),
        (None, Some(island)) => (island.x + island.width / 2.0, island.y),
        (None, None) => (f64::NAN, f64::NAN),
    };
    let screen = screen_of(monitors, at)?;
    let (work, scale) = (screen.work_area, screen.scale);
    let gap = GAP * scale;
    let width = (size.0 * scale).min(work.width);
    let height = (size.1 * scale).min(work.height - 2.0 * gap);
    let (x, y) = match (beside.dock, beside.island) {
        (Some((dock, y)), _) => {
            let is_right = dock.x + dock.width / 2.0 > work.x + work.width / 2.0;
            (if is_right { dock.x - gap - width } else { dock.right() + gap }, y - height / 2.0)
        }
        (None, Some(island)) => (island.x + (island.width - width) / 2.0, island.bottom() + gap),
        (None, None) => (work.x + (work.width - width) / 2.0, work.y + gap),
    };
    let x = x.min(work.right() - width).max(work.x);
    let y = y.min(work.bottom() - gap - height).max(work.y + gap);
    Some(([x, y, width, height].map(|v| v.round() as i32), scale))
}

/// The page of the small chat hears `event`; nothing without one.
#[cfg_attr(not(windows), allow(dead_code))]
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
    /// What it is to show.
    pub fn target(&self) -> Option<NoticeTarget> {
        self.state.lock().target.clone()
    }

    fn opened(&self, target: &NoticeTarget) {
        let mut state = self.state.lock();
        state.round += 1;
        if !state.is_open {
            state.is_pinned = false;
        }
        state.is_open = true;
        // Until its page says more: what was typed for another chat is kept there.
        state.is_busy = false;
        state.target = Some(target.clone());
        state.clicked = None;
    }

    /// The round that begins with this closing; `None`: it was closed already.
    fn closed(&self) -> Option<u64> {
        let mut state = self.state.lock();
        if !std::mem::take(&mut state.is_open) {
            return None;
        }
        (state.is_pinned, state.is_busy, state.has_keys) = (false, false, false);
        state.clicked = None;
        state.round += 1;
        Some(state.round)
    }

    /// What a click on a face asked for is done: from now on the next one is another one after a while.
    #[cfg_attr(not(windows), allow(dead_code))]
    fn clicked(&self, target: &NoticeTarget) {
        self.state.lock().clicked = Some((target.clone(), Instant::now()));
    }

    /// Whether nobody opened it since `round`.
    fn is_spent(&self, round: u64) -> bool {
        let state = self.state.lock();
        !state.is_open && state.round == round
    }
}

/// What the page says of itself.
pub fn says(ctx: &AppContext, says: Says) {
    let news = {
        let mut state = ctx.desk.chat.state.lock();
        (state.is_pinned, state.is_busy) = (says.pinned, says.busy);
        if says.shows.is_some() {
            state.target = says.shows;
        }
        state.news()
    };
    tell_watched(ctx, news);
}

/// Hides it. `gives_back`: the program that had the keyboard before gets it again.
pub fn close(ctx: &Arc<AppContext>, gives_back: bool) {
    let Some(round) = ctx.desk.chat.closed() else { return };
    let news = ctx.desk.chat.state.lock().news();
    tell_watched(ctx, news);
    #[cfg(windows)]
    os::hide(ctx, gives_back);
    #[cfg(not(windows))]
    let _ = gives_back;
    tell(ctx, "window:shown", &json!([false]));
    let weak = Arc::downgrade(ctx);
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(KEPT).await;
        if let Some(ctx) = weak.upgrade().filter(|ctx| ctx.desk.chat.is_spent(round)) {
            super::chat_window::discard(&ctx);
        }
    });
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
    let mut threads = chat_if_running(ctx).map(|chat| chat.list(&Default::default())).unwrap_or_default();
    threads.retain(|thread| thread.automation.is_none() && thread.spawn.is_none());
    threads.sort_by_key(|thread| std::cmp::Reverse(thread.updated_at));
    let mut used: Vec<String> = Vec::new();
    for thread in threads {
        if used.len() < 3 && !used.contains(&thread.agent_ref) {
            used.push(thread.agent_ref);
        }
    }
    used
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
fn open(_ctx: &Arc<AppContext>, _target: &NoticeTarget, _ask: Ask) -> bool {
    false
}

#[cfg(windows)]
use os::open;
#[cfg(windows)]
pub use os::{drag, follow};

#[cfg(windows)]
mod os {
    use tauri::{Manager, WebviewWindow, WindowEvent};
    use windows::Win32::Foundation::{HWND, POINT, RECT};
    use windows::Win32::Graphics::Gdi::GetWindowRgnBox;
    use windows::Win32::UI::HiDpi::GetDpiForWindow;
    use windows::Win32::UI::Input::KeyboardAndMouse::GetDoubleClickTime;
    use windows::Win32::UI::WindowsAndMessaging::{
        GA_ROOTOWNER, GetAncestor, GetCursorPos, GetForegroundWindow, GetWindowRect, HWND_TOPMOST, IsWindow, IsWindowVisible,
        SW_HIDE, SWP_NOACTIVATE, SWP_NOSIZE, SWP_NOZORDER, SetForegroundWindow, SetWindowPos, ShowWindow,
    };

    use super::super::life::Kind;
    use super::super::service::PARKED;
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

    /// Runs `f` on the UI thread and waits for it, unless this is that thread.
    fn on_ui(ctx: &AppContext, f: impl FnOnce() + Send + 'static) {
        let Some(app) = ctx.app() else { return };
        let (done, wait) = std::sync::mpsc::channel();
        let run = move || {
            f();
            let _ = done.send(());
        };
        if app.run_on_main_thread(run).is_ok() {
            let _ = wait.recv_timeout(Duration::from_secs(5));
        }
    }

    fn rect_of(window: HWND) -> Option<Rect> {
        let mut rect = RECT::default();
        // SAFETY: a query with a buffer of this function.
        unsafe { GetWindowRect(window, &mut rect) }.ok()?;
        let [x, y, right, bottom] = [rect.left, rect.top, rect.right, rect.bottom].map(f64::from);
        Some(Rect::new(x, y, right - x, bottom - y))
    }

    /// The size of the small chat as it is now, in DIP. On the UI thread.
    fn size_of(window: HWND) -> Option<(f64, f64)> {
        let rect = rect_of(window)?;
        // SAFETY: a plain query.
        let scale = f64::from(unsafe { GetDpiForWindow(window) }.max(1)) / 96.0;
        Some((rect.width / scale, rect.height / scale))
    }

    /// What of a window on the desktop can be seen: its shape is smaller than the window. On the UI thread.
    fn panel(kind: Kind) -> Option<Rect> {
        let window = window::handle(kind)?;
        // SAFETY: plain queries about our window.
        let (is_visible, shape) = unsafe {
            let mut shape = RECT::default();
            let kind = GetWindowRgnBox(window, &mut shape);
            (IsWindowVisible(window).as_bool(), (kind.0 > 1).then_some(shape))
        };
        let rect = rect_of(window).filter(|_| is_visible)?;
        Some(match shape {
            Some(s) => {
                let [x, y, right, bottom] = [s.left, s.top, s.right, s.bottom].map(f64::from);
                Rect::new(rect.x + x, rect.y + y, right - x, bottom - y)
            }
            None => rect,
        })
    }

    fn beside() -> Beside {
        let mut pointer = POINT::default();
        // SAFETY: a query with a buffer of this function.
        let _ = unsafe { GetCursorPos(&mut pointer) };
        let (x, y) = (f64::from(pointer.x), f64::from(pointer.y));
        let dock = panel(Kind::Dock).map(|dock| {
            let is_on = x >= dock.x && x < dock.right() && y >= dock.y && y < dock.bottom();
            (dock, if is_on { y } else { dock.y + dock.height / 2.0 })
        });
        Beside { dock, island: panel(Kind::Island) }
    }

    /// Puts the window at its place. On the UI thread.
    fn place(window: HWND, size: (f64, f64), is_parked: bool) {
        let mut monitors = native_win::sky().monitors;
        if is_parked {
            for monitor in &mut monitors {
                monitor.bounds.x += PARKED;
                monitor.work_area.x += PARKED;
            }
        }
        let Some(([x, y, width, height], _)) = spot(&monitors, beside(), size) else { return };
        // SAFETY: the live window, on its thread.
        unsafe {
            // First only there: on a screen of another scale Windows makes the window another size.
            let _ = SetWindowPos(window, None, x, y, 0, 0, SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE);
            let _ = SetWindowPos(window, Some(HWND_TOPMOST), x, y, width, height, SWP_NOACTIVATE);
        }
    }

    pub(super) fn open(ctx: &Arc<AppContext>, target: &NoticeTarget, ask: Ask) -> bool {
        let at = Instant::now();
        let Some(app) = ctx.app().cloned() else { return false };
        let chat = &ctx.desk.chat;
        let _one = chat.opening.lock();
        let is_offscreen = ctx.overrides.offscreen;
        // Who works in the main window reads the chat there.
        if !is_offscreen && app.get_webview_window(crate::windows::MAIN).is_some_and(|main| is_in_front(&main)) {
            return false;
        }
        // SAFETY: a plain query.
        let twice = Duration::from_millis(unsafe { GetDoubleClickTime() }.into());
        let click = chat.state.lock().click(target, ask, at, twice);
        match click {
            Click::Nothing => return true,
            Click::Close => {
                close(ctx, true);
                chat.clicked(target);
                return true;
            }
            Click::Open | Click::Change => {}
        }
        let window = match chat_window::ensure(&app, ctx) {
            Ok(window) => window,
            Err(why) => {
                ctx.crash.warn(&format!("small chat: {why}"));
                return false;
            }
        };
        let (was_open, was_pinned) = {
            let state = chat.state.lock();
            (state.is_open, state.is_open && state.is_pinned)
        };
        if click == Click::Open {
            // SAFETY: a plain query.
            chat.state.lock().before = unsafe { GetForegroundWindow() }.0 as isize;
        }
        chat.opened(target);
        // Before it comes to the front: no key that is meant for the program there reaches what it showed before.
        tell(ctx, "window:shown", &json!([true]));
        tell(ctx, "desk:chatOpen", &json!([target]));
        let (shown, me) = (window.clone(), ctx.clone());
        on_ui(ctx, move || {
            let Some(hwnd) = handle(&shown) else { return };
            if !was_pinned {
                let size = me.desk.chat.state.lock().size(size_of(hwnd).filter(|_| was_open));
                place(hwnd, size, is_offscreen);
            }
            if is_offscreen {
                crate::windows::show_without_focus(&shown);
            } else {
                let _ = shown.show();
                let _ = shown.set_focus();
            }
        });
        let news = {
            let mut state = chat.state.lock();
            // Nothing off screen ever has the keyboard: there an open one counts as if it had.
            state.has_keys = is_offscreen || is_in_front(&window);
            state.news()
        };
        tell_watched(ctx, news);
        if ask == Ask::Face {
            chat.clicked(target);
        }
        true
    }

    pub(super) fn hide(ctx: &Arc<AppContext>, gives_back: bool) {
        let Some(window) = small_chat(ctx) else { return };
        let before = std::mem::take(&mut ctx.desk.chat.state.lock().before);
        let gives_back = gives_back && !ctx.overrides.offscreen;
        let Some(app) = ctx.app() else { return };
        let ctx = ctx.clone();
        let _ = app.run_on_main_thread(move || {
            let Some(hwnd) = handle(&window) else { return };
            let before = HWND(before as *mut _);
            // SAFETY: the live window on its thread; another one that is gone answers with an error.
            unsafe {
                if let Some(size) = size_of(hwnd) {
                    ctx.desk.chat.state.lock().size = Some(size);
                }
                // While this one is in front it may say who is next.
                if gives_back && is_in_front(&window) && IsWindow(Some(before)).as_bool() && IsWindowVisible(before).as_bool() {
                    let _ = SetForegroundWindow(before);
                }
                let _ = window.hide();
                // One that was shown without the keyboard is hidden for the window library already.
                let _ = ShowWindow(hwnd, SW_HIDE);
            }
        });
    }

    /// The user pulls the window by its head: it stays from now on, also after a click elsewhere.
    pub fn drag(ctx: &AppContext) {
        ctx.desk.chat.state.lock().is_pinned = true;
        if let Some(window) = small_chat(ctx).filter(|_| !ctx.overrides.offscreen) {
            let _ = window.start_dragging();
        }
    }

    /// Follows the window from its beginning: Alt+F4 only hides it, and a click elsewhere too as long as nothing holds it.
    pub fn follow(window: &WebviewWindow, ctx: &Arc<AppContext>) {
        let (weak, me) = (Arc::downgrade(ctx), window.clone());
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
                        let (weak, me) = (weak.clone(), me.clone());
                        tauri::async_runtime::spawn(async move {
                            tokio::time::sleep(SETTLES).await;
                            let Some(ctx) = weak.upgrade() else { return };
                            // A dialog of it is no click elsewhere.
                            if ctx.desk.chat.state.lock().goes() && !is_in_front(&me) {
                                close(&ctx, false);
                            }
                        });
                    }
                }
                WindowEvent::Destroyed => {
                    let _ = ctx.desk.chat.closed();
                    let news = ctx.desk.chat.state.lock().news();
                    tell_watched(&ctx, news);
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

    #[test]
    fn a_second_click_on_a_face_closes_it_and_another_face_changes_it() {
        let chat = SmallChat::default();
        let click = |target: &NoticeTarget| chat.state.lock().click(target, Ask::Face, Instant::now(), TWICE);
        assert_eq!(click(&thread("a")), Click::Open);
        chat.opened(&thread("a"));
        chat.state.lock().has_keys = true;
        assert_eq!(click(&thread("a")), Click::Close);
        assert_eq!(click(&thread("b")), Click::Change);
        assert_eq!(click(&new_chat(None)), Click::Change);
        // Behind another program (a pinned one) it comes to the front.
        chat.state.lock().has_keys = false;
        assert_eq!(click(&thread("a")), Click::Change);
        chat.closed();
        assert_eq!(click(&thread("a")), Click::Open);
    }

    #[test]
    fn a_double_click_on_a_face_is_one_click() {
        let chat = SmallChat::default();
        let face = |target: &NoticeTarget, after: u64| {
            let at =
                chat.state.lock().clicked.as_ref().map_or_else(Instant::now, |(_, done)| *done + Duration::from_millis(after));
            chat.state.lock().click(target, Ask::Face, at, TWICE)
        };
        chat.opened(&thread("a"));
        chat.state.lock().has_keys = true;
        chat.clicked(&thread("a"));
        assert_eq!(face(&thread("a"), 200), Click::Nothing, "it opened a moment ago");
        assert_eq!(face(&thread("b"), 200), Click::Change, "another face is another click");
        assert_eq!(face(&thread("a"), 600), Click::Close);
        chat.closed();
        chat.clicked(&thread("a"));
        assert_eq!(face(&thread("a"), 200), Click::Nothing, "it closed a moment ago");
        assert_eq!(face(&thread("a"), 600), Click::Open);
    }

    /// A click that came while the first one still built the window is the second one of two.
    #[test]
    fn a_click_during_the_building_of_the_window_does_not_close_it() {
        let chat = SmallChat::default();
        let at = Instant::now();
        chat.opened(&thread("a"));
        chat.state.lock().has_keys = true;
        chat.clicked(&thread("a"));
        assert_eq!(chat.state.lock().click(&thread("a"), Ask::Face, at, Duration::ZERO), Click::Nothing);
    }

    #[test]
    fn who_says_that_something_waits_never_closes_it() {
        let chat = SmallChat::default();
        chat.opened(&thread("a"));
        chat.state.lock().has_keys = true;
        let show = || chat.state.lock().click(&thread("a"), Ask::Show, Instant::now(), TWICE);
        assert_eq!(show(), Click::Change);
        chat.closed();
        chat.clicked(&thread("a"));
        assert_eq!(show(), Click::Open, "also right after a click on the face closed it");
    }

    #[test]
    fn it_keeps_the_size_the_user_gave_it() {
        let mut state = State::default();
        assert_eq!(state.size(None), SIZE);
        state.size = Some((400.0, 600.0));
        assert_eq!(state.size(None), (400.0, 600.0), "of the last time");
        assert_eq!(state.size(Some((500.0, 700.0))), (500.0, 700.0), "made larger while it is open");
    }

    #[test]
    fn an_empty_chat_with_an_agent_is_the_same_in_any_project() {
        let mine = NoticeTarget::NewChat { agent_ref: Some("user:a".into()), project_id: Some("p".into()) };
        assert!(is_same(&mine, &new_chat(Some("user:a"))));
        assert!(!is_same(&mine, &new_chat(Some("user:b"))) && !is_same(&mine, &new_chat(None)) && !is_same(&mine, &thread("a")));
    }

    #[test]
    fn a_click_elsewhere_closes_it_unless_something_would_be_lost() {
        let (_dir, ctx) = context(json!({ "projects": [] }));
        let goes = |pinned, busy| {
            ctx.desk.chat.opened(&thread("a"));
            says(&ctx, Says { shows: None, pinned, busy });
            ctx.desk.chat.state.lock().goes()
        };
        assert!(goes(false, false));
        ctx.desk.chat.state.lock().has_keys = true;
        assert!(!ctx.desk.chat.state.lock().goes(), "it lost the keyboard only while it opened");
        ctx.desk.chat.state.lock().has_keys = false;
        assert!(!goes(true, false), "pinned");
        assert!(!goes(false, true), "typed or on its way");
        ctx.desk.chat.closed();
        assert!(!ctx.desk.chat.state.lock().goes(), "closed already");
    }

    #[test]
    fn the_pin_goes_with_the_window_and_stays_for_another_chat() {
        let chat = SmallChat::default();
        chat.opened(&thread("a"));
        chat.state.lock().is_pinned = true;
        chat.opened(&thread("b"));
        assert!(chat.state.lock().is_pinned);
        chat.closed();
        chat.opened(&thread("b"));
        assert!(!chat.state.lock().is_pinned);
    }

    #[test]
    fn a_closed_one_is_spent_only_when_nobody_opened_it_since() {
        let chat = SmallChat::default();
        assert_eq!(chat.closed(), None, "nothing to close");
        chat.opened(&thread("a"));
        let round = chat.closed().unwrap();
        assert!(chat.is_spent(round));
        chat.opened(&thread("a"));
        assert!(!chat.is_spent(round), "it is open");
        chat.closed();
        assert!(!chat.is_spent(round), "its time begins anew");
    }

    #[test]
    fn the_main_window_hears_once_which_chat_is_in_front_of_the_user() {
        let chat = SmallChat::default();
        chat.opened(&thread("a"));
        let news = |has_keys: bool| {
            let mut state = chat.state.lock();
            state.has_keys = has_keys;
            state.news()
        };
        assert_eq!(news(true), Some(Some("a".into())));
        assert_eq!(news(true), None);
        assert_eq!(news(false), Some(None), "another program is in front");
        chat.opened(&new_chat(Some("user:a")));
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

    fn screens() -> Vec<Monitor> {
        let screen = |name: &str, bounds: [f64; 4], work: [f64; 4], scale| Monitor {
            name: name.into(),
            bounds: Rect::new(bounds[0], bounds[1], bounds[2], bounds[3]),
            work_area: Rect::new(work[0], work[1], work[2], work[3]),
            scale,
            primary: name == "A",
        };
        vec![
            screen("B", [-2560.0, 0.0, 2560.0, 1440.0], [-2560.0, 0.0, 2560.0, 1392.0], 1.25),
            screen("A", [0.0, 0.0, 1920.0, 1080.0], [0.0, 0.0, 1920.0, 1032.0], 1.0),
        ]
    }
    fn at(beside: Beside, size: (f64, f64)) -> [i32; 4] {
        spot(&screens(), beside, size).unwrap().0
    }

    #[test]
    fn it_stands_beside_the_dock_at_the_face_and_whole_on_the_screen() {
        let right = Rect::new(1864.0, 378.0, 56.0, 276.0);
        let beside = |dock, y| Beside { dock: Some((dock, y)), island: Some(Rect::new(900.0, 8.0, 120.0, 32.0)) };
        assert_eq!(at(beside(right, 500.0), SIZE), [1472, 220, 380, 560]);
        assert_eq!(at(beside(right, 990.0), SIZE), [1472, 460, 380, 560], "12 px over the taskbar");
        let left = Rect::new(0.0, 0.0, 56.0, 276.0);
        assert_eq!(at(beside(left, 20.0), SIZE), [68, 12, 380, 560]);
        // The other screen has another scale.
        let other = Rect::new(-2560.0, 600.0, 70.0, 200.0);
        assert_eq!(at(beside(other, 700.0), SIZE), [-2475, 350, 475, 700]);
    }

    #[test]
    fn without_the_dock_it_stands_under_the_island_and_never_higher_than_the_screen() {
        let island = Some(Rect::new(900.0, 8.0, 120.0, 32.0));
        assert_eq!(at(Beside { dock: None, island }, SIZE), [770, 52, 380, 560]);
        assert_eq!(at(Beside::default(), SIZE), [770, 12, 380, 560]);
        assert_eq!(at(Beside::default(), (380.0, 3000.0)), [770, 12, 380, 1008]);
        assert!(spot(&[], Beside::default(), SIZE).is_none());
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn what_is_handed_over_is_fetched_once_and_closes_the_small_chat() {
        let (_dir, ctx) = context(json!({ "projects": [] }));
        ctx.desk.chat.opened(&thread("a"));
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
        ctx.desk.chat.opened(&thread("a"));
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
