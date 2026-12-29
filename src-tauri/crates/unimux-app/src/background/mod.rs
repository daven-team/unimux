//! unimux without its window (1.3.0): the one place that hides and shows the main window, the icon next to the clock, the start
//! with the system and the computer that stays awake while agents work.
//!
//! Hiding is more than a call of the system: the page stops drawing, the terminals bundle their output and the limits are not
//! asked for, and Tauri has no event for a window that is hidden without having the focus. So [`hide`], [`show`] and
//! [`look`] tell them all the same way, and nothing else hides or shows the main window.
//!
//! Everything about the window and the icon runs on the main thread ([`on_main`]). What the icon says and whether the computer
//! stays awake is worked out by a thread of its own, which sleeps until something happened.

pub mod awake;
pub mod graphics;
pub mod system;
#[cfg_attr(not(windows), allow(dead_code, reason = "the icon is Windows only"))]
pub mod tray;

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use parking_lot::{Condvar, Mutex};
use serde_json::{Value, json};
use tauri::{Manager, WebviewWindow};
use unimux_core::i18n::translate;
use unimux_core::time::now_ms;
use unimux_ipc::Scope;
use unimux_platform::autostart::{BACKGROUND_ARG, Start};

use crate::commands::os::NoticeTarget;
use crate::context::AppContext;
use crate::lifecycle::QuitSource;
use crate::lifecycle::closing::Alive;
use crate::lifecycle::rebuild::Stance;
use crate::windows::MAIN;
use awake::{Awake, Need};
use system::{Look, RealSystem, Recorder, System};
use tray::Model;

/// Between two looks at the app.
const PACE: Duration = Duration::from_millis(500);
/// How long a start with the system waits for a taskbar that is not there yet.
const WAITS_FOR_TASKBAR: Duration = Duration::from_secs(20);

/// Whether a command line asks for a start without a window. One that also has files to open wants the window.
pub fn is_quiet_start(args: &[String], files: &[String]) -> bool {
    files.is_empty() && args.iter().skip(1).any(|arg| arg == BACKGROUND_ARG)
}

/// Where the main window is.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Presence {
    /// It was put away, or it was never opened after a start without a window. A minimized one is not away.
    is_away: bool,
    /// What the page, the terminals and the limits were told last.
    is_shown: bool,
    /// The user has had it on the screen in this run.
    was_seen: bool,
    /// It was just built and waits for its page.
    is_new: bool,
    /// Since when it is away and the taskbar has no place for the icon.
    lost_since: Option<Instant>,
}

impl Default for Presence {
    fn default() -> Self {
        Self { is_away: false, is_shown: true, was_seen: false, is_new: false, lost_since: None }
    }
}

impl Presence {
    /// The window as the system shows it; answers what has to be told, if anything.
    fn looked(&mut self, is_visible: bool, is_minimized: bool) -> Option<bool> {
        let is_shown = is_visible && !is_minimized;
        (std::mem::replace(&mut self.is_shown, is_shown) != is_shown).then_some(is_shown)
    }

    /// The user sees it: true for the first time in this run.
    fn seen(&mut self) -> bool {
        self.is_shown && !std::mem::replace(&mut self.was_seen, true)
    }

    /// Whether the icon has its place at `now`; true when the window has to stand on the taskbar instead.
    fn is_lost(&mut self, has_place: bool, now: Instant) -> bool {
        if has_place || !self.is_away {
            self.lost_since = None;
            return false;
        }
        now.saturating_duration_since(*self.lost_since.get_or_insert(now)) >= WAITS_FOR_TASKBAR
    }

    /// The page of the window is there: whether the window comes up now.
    fn page_ready(&mut self) -> bool {
        std::mem::take(&mut self.is_new) && !self.is_away
    }
}

type Later = Box<dyn FnOnce(&Arc<AppContext>) + Send>;

pub struct Background {
    pub system: Arc<dyn System>,
    /// The same in a run where nothing of it happens.
    #[cfg_attr(not(any(test, feature = "test-bridge")), allow(dead_code))]
    pub recorder: Option<Arc<Recorder>>,
    presence: Mutex<Presence>,
    /// The system started this run, without a window.
    starts_hidden: AtomicBool,
    /// What waits until the user opens the window: no question comes up out of nowhere.
    later: Mutex<Vec<Later>>,
    /// The ends of the graphics process.
    pub exits: Mutex<graphics::Exits>,
    /// What the icon said last.
    model: Mutex<Model>,
    is_stale: Mutex<bool>,
    bell: Condvar,
}

impl Background {
    /// `is_recorded`: nothing of it reaches the system.
    pub fn new(is_recorded: bool) -> Self {
        let recorder = is_recorded.then(Arc::<Recorder>::default);
        let system: Arc<dyn System> = match &recorder {
            Some(recorder) => recorder.clone(),
            None => Arc::new(RealSystem::default()),
        };
        Self {
            system,
            recorder,
            presence: Mutex::default(),
            starts_hidden: AtomicBool::new(false),
            later: Mutex::default(),
            exits: Mutex::default(),
            model: Mutex::default(),
            is_stale: Mutex::new(true),
            bell: Condvar::new(),
        }
    }

    /// Before the main window is built.
    pub fn start_hidden(&self) {
        self.starts_hidden.store(true, Ordering::SeqCst);
        self.presence.lock().is_away = true;
        crate::startup::set_away(true);
    }

    pub fn starts_hidden(&self) -> bool {
        self.starts_hidden.load(Ordering::SeqCst)
    }

    /// The main window is in the background: nobody sees it, and nothing may ask in front of the user.
    pub fn is_away(&self) -> bool {
        self.presence.lock().is_away
    }

    /// Whether the user sees the main window: `window:shown`, for a page that asks.
    pub fn is_shown(&self) -> bool {
        self.presence.lock().is_shown
    }

    /// Whether the user has had the main window on the screen in this run.
    pub fn was_seen(&self) -> bool {
        self.presence.lock().was_seen
    }

    /// Something the icon or the computer that stays awake depends on may have changed.
    pub fn changed(&self) {
        *self.is_stale.lock() = true;
        self.bell.notify_one();
    }

    /// Keeps `f` until the window is opened, or runs it now when it is not away.
    pub fn when_open(&self, ctx: &Arc<AppContext>, f: impl FnOnce(&Arc<AppContext>) + Send + 'static) {
        if self.is_away() { self.later.lock().push(Box::new(f)) } else { f(ctx) }
    }

    /// Sleeps until something changed, at least `PACE` after the last round, or until `until`.
    fn wait(&self, last: Instant, until: Option<Instant>) {
        let mut is_stale = self.is_stale.lock();
        loop {
            let now = Instant::now();
            let due = [is_stale.then(|| last + PACE), until].into_iter().flatten().min();
            match due {
                Some(due) if due <= now => break,
                Some(due) => {
                    self.bell.wait_until(&mut is_stale, due);
                }
                None => self.bell.wait(&mut is_stale),
            }
        }
        *is_stale = false;
    }
}

/// Runs `f` on the main thread, at once when this is it, or when there is no app yet and so no window.
pub fn on_main(ctx: &Arc<AppContext>, f: impl FnOnce(&Arc<AppContext>) + Send + 'static) {
    let Some(app) = ctx.app() else { return f(ctx) };
    let ctx = ctx.clone();
    let _ = app.run_on_main_thread(move || f(&ctx));
}

fn main_window(ctx: &AppContext) -> Option<WebviewWindow> {
    ctx.app().and_then(|app| app.get_webview_window(MAIN))
}

// ── the window ───────────────────────────────────────────────────────────────

/// The main window goes to the background. Without a place for the icon it is minimized: there is always a way back.
pub fn hide(ctx: &Arc<AppContext>) {
    on_main(ctx, |ctx| {
        let Some(window) = main_window(ctx).filter(|_| !ctx.lifecycle.is_quitting()) else { return };
        ctx.background.presence.lock().is_away = true;
        if update_icon(ctx) {
            crate::windows::hide(&window);
            crate::voice::session::window_gone(ctx, crate::windows::MAIN, crate::voice::session::Ended::Hidden);
        } else {
            ctx.background.presence.lock().is_away = false;
            let _ = window.minimize();
        }
        look(ctx, &window);
        ctx.background.changed();
        if ctx.background.is_away() {
            crate::startup::set_away(true);
            say_once(ctx);
        }
    });
}

/// The main window comes up: from the background, minimized or behind others.
pub fn show(ctx: &Arc<AppContext>) {
    on_main(ctx, |ctx| appear(ctx, true));
}

/// [`show`] for what leads the user to the window. A check run has it off every screen already and only brings it back from
/// the background.
pub fn bring_up(ctx: &Arc<AppContext>) {
    if !ctx.overrides.offscreen || ctx.background.is_away() {
        show(ctx);
    }
}

/// `is_asked`: somebody wants the window now. One that was built again by itself does not come in front of others.
fn appear(ctx: &Arc<AppContext>, is_asked: bool) {
    ctx.background.presence.lock().is_away = false;
    crate::startup::set_away(false);
    let Some(window) = main_window(ctx) else {
        // It is being built again and comes up with its page, or it could not be built: then this is the next try.
        ctx.lifecycle.rebuild.wanted();
        crate::lifecycle::rebuild::opened(ctx);
        return ctx.background.changed();
    };
    ctx.background.presence.lock().is_new = false;
    let place = ctx.lifecycle.rebuild.take_place();
    if let Some(place) = &place {
        place.put(&window);
    }
    match place.map(|place| place.stance).filter(|_| !is_asked).unwrap_or(Stance::Front) {
        Stance::Minimized => stand_on_taskbar(&window),
        Stance::Behind => crate::windows::show_without_focus(&window),
        Stance::Front => {
            if window.is_minimized().unwrap_or(false) {
                let _ = window.unminimize();
            }
            if ctx.overrides.offscreen {
                // It never takes the focus.
                crate::windows::show_offscreen(&window);
            } else {
                let _ = window.show();
                let _ = window.set_focus();
            }
        }
    }
    if !look(ctx, &window) {
        came_up(ctx);
    }
    reapply_taskbar(ctx);
    ctx.background.changed();
}

/// The user has the window before them: what waited for it goes on.
fn came_up(ctx: &Arc<AppContext>) {
    crate::lifecycle::opened(ctx);
    // Not under the lock: what waited may look at the window too.
    let waited = std::mem::take(&mut *ctx.background.later.lock());
    for later in waited {
        later(ctx);
    }
}

fn stand_on_taskbar(window: &WebviewWindow) {
    let _ = window.minimize();
    let _ = window.show();
}

/// A window that was just built waits for its page. Its page starts with the same: [`Background::is_away`].
pub fn built(ctx: &Arc<AppContext>) {
    let is_shown = {
        let mut presence = ctx.background.presence.lock();
        presence.is_new = true;
        presence.is_shown = !presence.is_away;
        presence.is_shown
    };
    tell(ctx, is_shown);
}

/// The page of the main window is there, or takes too long: a new window comes up, unless it is in the background.
pub fn page_ready(ctx: &Arc<AppContext>) {
    on_main(ctx, |ctx| {
        if main_window(ctx).is_some() && ctx.background.presence.lock().page_ready() {
            appear(ctx, false);
        }
    });
}

/// Compares the main window with what was told about it, and tells what is new. True when it came up just now, also by a click
/// on the taskbar, which passes nothing else here.
pub fn look(ctx: &Arc<AppContext>, window: &WebviewWindow) -> bool {
    looks(ctx, window.is_visible().unwrap_or(true), window.is_minimized().unwrap_or(false))
}

fn looks(ctx: &Arc<AppContext>, is_visible: bool, is_minimized: bool) -> bool {
    let (news, is_first) = {
        let mut presence = ctx.background.presence.lock();
        (presence.looked(is_visible, is_minimized), presence.seen())
    };
    if let Some(is_shown) = news {
        tell(ctx, is_shown);
    }
    if is_first {
        ctx.mark("window-shown");
        ctx.desk.main_shown();
        // A start without a window left the windows of their own closed too.
        if ctx.background.starts_hidden() {
            ctx.detached.start();
        }
    }
    // Not away: a check run may show the window of a start without one for a moment.
    let is_up = news == Some(true) && !ctx.background.is_away();
    if is_up {
        came_up(ctx);
    }
    is_up
}

/// Whether the main window is on the screen: to its page, to the terminals and to the limits. No limits are asked for while
/// nobody sees them, unless a warning or the switch of accounts wants them.
fn tell(ctx: &Arc<AppContext>, is_shown: bool) {
    ctx.events.emit(Scope::Main, "window:shown", vec![Value::Bool(is_shown)]);
    crate::commands::pty::engine().set_window_hidden(MAIN, !is_shown);
    crate::commands::accounts::usage::main_shown(is_shown);
    if is_shown {
        reapply_taskbar(ctx);
    }
}

/// The Dock tile was made anew with the window.
fn reapply_taskbar(ctx: &AppContext) {
    if let Some(os) = ctx.os.get() {
        os.taskbar.reapply();
    }
}

// ── what goes on without the window ──────────────────────────────────────────

/// What of unimux is alive when its window closes.
pub fn alive(ctx: &AppContext) -> Alive {
    Alive {
        works: works(ctx),
        dock: ctx.desk.is_dock_shown(),
        schedule: next_routine(ctx).is_some(),
        resumes: !resumes(ctx).is_empty(),
    }
}

/// A turn, a run or a cell works.
fn works(ctx: &AppContext) -> bool {
    ctx.os.get().is_some_and(|os| os.taskbar.counts().working > 0) || crate::agent_work::works(ctx)
}

/// When the next automation starts, in epoch ms. While the user has them paused none does: its time comes and is skipped.
fn next_routine(ctx: &AppContext) -> Option<i64> {
    let service = ctx.routines.get().filter(|_| !unimux_mcp::service::model::paused(&ctx.state.get()))?;
    service.engine.next_wake()
}

/// The chats that go on by themselves, with their times and names, the next one first. The user set each timer in its chat, so
/// the pause of the automations does not hold them. Nothing is started to find out.
fn resumes(ctx: &AppContext) -> Vec<(i64, String)> {
    let threads = crate::chat_wiring::chat_if_running(ctx).map(|chat| chat.list(&Default::default())).unwrap_or_default();
    let mut found: Vec<_> = threads
        .into_iter()
        .filter_map(|thread| Some((thread.resume_at?, unimux_chat::thread_rules::shown_title(&thread).to_string())))
        .collect();
    found.sort_by_key(|(at, _)| *at);
    found
}

/// The next chat that goes on by itself, for the question of the close (`CloseQuestion` of src/shared/agentWork.ts).
pub fn next_resume(ctx: &AppContext) -> Option<Value> {
    let (at, name) = resumes(ctx).into_iter().next()?;
    Some(json!({ "name": crate::agent_work::named(ctx, name), "at": at }))
}

/// The next time at which something starts by itself. One that has passed and started nothing hides no later one.
fn next_due(ctx: &AppContext, now: i64) -> Option<i64> {
    awake::next(resumes(ctx).into_iter().map(|(at, _)| at).chain(next_routine(ctx)), now)
}

fn language(ctx: &AppContext) -> String {
    crate::lifecycle::language(ctx)
}

/// The one notification that says where unimux went; in quiet hours it waits for the next time.
fn say_once(ctx: &Arc<AppContext>) {
    let Some(os) = ctx.os.get() else { return };
    if ctx.desk.store.behaviour().background_notice_seen || os.is_quiet() {
        return;
    }
    let language = language(ctx);
    let body = if cfg!(target_os = "macos") {
        "Otworzysz go ikoną w Docku."
    } else {
        "Otworzysz go ikoną przy zegarze, czasem ukrytą pod strzałką. Tam też go zakończysz."
    };
    os.notice_with(
        &translate(&language, "unimux działa w tle", &[]),
        &translate(&language, body, &[]),
        Vec::new(),
        None,
        None,
        None,
    );
    let ctx = ctx.clone();
    std::thread::spawn(move || {
        if let Err(e) = ctx.desk.store.set(&json!({ "backgroundNoticeSeen": true })) {
            ctx.crash.warn(&e);
        }
    });
}

/// One notification with a button that starts unimux anew. A click elsewhere on it opens the window.
pub fn offer_restart(ctx: &Arc<AppContext>, text: &str) {
    offer(ctx, text, "Uruchom ponownie", crate::lifecycle::restart);
}

/// One notification that leads to the window, wherever it is clicked.
pub fn offer_window(ctx: &Arc<AppContext>, text: &str) {
    offer(ctx, text, "Otwórz unimux", show);
}

fn offer(ctx: &Arc<AppContext>, text: &str, button: &str, act: fn(&Arc<AppContext>)) {
    let Some(os) = ctx.os.get() else { return };
    let language = language(ctx);
    let (on_click, on_button) = (ctx.clone(), ctx.clone());
    os.notice_with(
        "unimux",
        &translate(&language, text, &[]),
        vec![translate(&language, button, &[])],
        None,
        Some(Arc::new(move |_| show(&on_click))),
        Some(Arc::new(move |_| act(&on_button))),
    );
}

// ── the icon ─────────────────────────────────────────────────────────────────

/// What the icon counts and offers now.
fn model(ctx: &AppContext) -> Model {
    let counts = ctx.os.get().map(|os| os.taskbar.counts()).unwrap_or_default();
    let chats = crate::agent_work::collect(ctx).threads.iter().filter(|thread| thread.asking_since.is_none()).count();
    let behaviour = ctx.desk.store.behaviour();
    let has_desk = ctx.features.on(unimux_core::features::FeatureId::Desk);
    let part = |name: &str, is_on: bool| (has_desk && tray::has_part(name)).then_some(is_on);
    Model {
        waiting: counts.attention,
        working: counts.working.saturating_add(u32::try_from(chats).unwrap_or(u32::MAX)),
        dock: part("dock", behaviour.dock.on),
        island: part("island", behaviour.island.on),
        update: ctx.update.get().and_then(|update| update.downloaded()),
    }
}

/// Only while the window is in the background or could not be built again, or when the user wants unimux there. Windows only:
/// elsewhere there is a Dock.
fn wants_icon(ctx: &AppContext) -> bool {
    let is_without_window = ctx.background.is_away() || ctx.lifecycle.rebuild.gave_up();
    cfg!(windows) && (is_without_window || ctx.desk.store.behaviour().background == Some(true))
}

/// Brings the icon up to date, on the main thread. False when it should be there and has no place.
fn update_icon(ctx: &Arc<AppContext>) -> bool {
    let look = wants_icon(ctx).then(|| {
        let (model, language) = (ctx.background.model.lock().clone(), language(ctx));
        let entries = tray::entries(&model).into_iter().map(|entry| (entry.clone(), entry.text(&language))).collect();
        Look { entries, tooltip: tray::tooltip(&model, &language), is_marked: model.waiting > 0 }
    });
    ctx.background.system.tray(ctx, look.as_ref())
}

/// An entry of the menu was chosen.
#[cfg_attr(not(windows), allow(dead_code, reason = "the icon is Windows only"))]
pub fn chosen(ctx: &Arc<AppContext>, id: &str) {
    let switch = |part: &str, is_on: bool| {
        let (ctx, patch) = (ctx.clone(), json!({ part: { "on": if is_on { json!(false) } else { Value::Null } } }));
        std::thread::spawn(move || {
            if let Err(e) = ctx.desk.store.set(&patch) {
                ctx.crash.warn(&e);
            }
        });
    };
    match id {
        "tray-open" => show(ctx),
        "tray-waiting" => {
            let ctx = ctx.clone();
            // It asks the windows, so not on their thread.
            std::thread::spawn(move || {
                crate::desk::service::open_attention(&ctx, &longest_waiting(&ctx).unwrap_or(NoticeTarget::Window))
            });
        }
        "tray-dock" => switch("dock", ctx.desk.store.behaviour().dock.on),
        "tray-island" => switch("island", ctx.desk.store.behaviour().island.on),
        "tray-install" => {
            show(ctx);
            crate::update::open_install_window(ctx);
        }
        "tray-quit" => {
            // Off the thread of the menu: the quit waits for things of the windows.
            let ctx = ctx.clone();
            tauri::async_runtime::spawn(async move { crate::lifecycle::request_quit(&ctx, QuitSource::Request) });
        }
        _ => {}
    }
}

/// Who waits for the user longest: a chat, a run at an approval or a cell. A question of the app's tools counts too and is none
/// of them: it stands in the window already.
#[cfg_attr(not(windows), allow(dead_code, reason = "the icon is Windows only"))]
pub(crate) fn longest_waiting(ctx: &AppContext) -> Option<NoticeTarget> {
    use unimux_chat::attention::{Seen, ThreadState, of_thread};
    let threads = crate::chat_wiring::chat_if_running(ctx).map(|chat| chat.list(&Default::default())).unwrap_or_default();
    let waits = |thread: &unimux_chat::ChatThread| of_thread(&ThreadState::from(thread), Seen::default()).counts;
    let chats = threads.into_iter().filter(waits);
    let chats = chats.map(|thread| (thread.updated_at, NoticeTarget::Thread { thread_id: thread.id.0 }));
    let runs = ctx.routines.get().map(|service| service.workflows.waiting_approvals()).unwrap_or_default();
    let runs = runs.into_iter().map(|run| {
        let since = run.log.last().map_or(run.started_at, |step| step.started_at);
        let (project_id, workflow_id) = (run.project_id, run.workflow_id);
        (since, NoticeTarget::Workflow { project_id, workflow_id, run_id: Some(run.run_id) })
    });
    let cells = ctx.os.get().map(|os| os.taskbar.waiting_cells()).unwrap_or_default();
    let cells = cells.into_iter().map(|(cell_id, since)| (since, NoticeTarget::Cell { cell_id }));
    chats.chain(runs).chain(cells).min_by_key(|(since, _)| *since).map(|(_, target)| target)
}

/// What a check run reads.
#[cfg(any(test, feature = "test-bridge"))]
pub fn report(ctx: &AppContext) -> Value {
    let now = ctx.background.recorder.as_ref().map(|recorder| recorder.now()).unwrap_or_default();
    let icon = now.look.map(|look| {
        let entries: Vec<Value> = look.entries.iter().map(|(entry, text)| json!({ "id": entry.id(), "text": text })).collect();
        json!({ "entries": entries, "tooltip": look.tooltip, "isMarked": look.is_marked })
    });
    let (is_away, is_shown) = (ctx.background.is_away(), ctx.background.is_shown());
    json!({ "isAway": is_away, "isShown": is_shown, "icon": icon, "awake": now.awake, "startsWithSystem": now.start == Start::On })
}

// ── the start with the system ────────────────────────────────────────────────

/// `computer:get`: what the system says now.
pub fn computer(ctx: &AppContext) -> Value {
    let system = &ctx.background.system;
    let start = if system.may_start() { Some(system.start()) } else { None };
    let mut now = json!({
        "startWithSystem": start == Some(Start::On),
        "hasBattery": system.power().has_battery,
        "graphicsAtStart": crate::windows::graphics_at_start(),
    });
    if let Some(why) = match start {
        None => Some("unavailable"),
        Some(Start::TurnedOff) => Some("taskManager"),
        Some(Start::On | Start::Off) => None,
    } {
        now["startBlocked"] = json!(why);
    }
    now
}

/// `computer:setStartWithSystem`; `Err` when the system did not take it.
pub fn set_start_with_system(ctx: &AppContext, on: bool) -> Result<Value, String> {
    let system = &ctx.background.system;
    if system.may_start() {
        system.set_start(on).inspect_err(|e| ctx.crash.warn(&format!("start with the system: {e}")))?;
    }
    Ok(computer(ctx))
}

// ── the thread that follows the app ──────────────────────────────────────────

/// Before the main window: a start without one has its icon at once.
pub fn start(ctx: &Arc<AppContext>) {
    if ctx.background.starts_hidden() {
        on_main(ctx, |ctx| {
            update_icon(ctx);
        });
    }
    let weak = Arc::downgrade(ctx);
    ctx.events.on_event(move |event| {
        let matters = matches!(
            event,
            "chat:threads" | "state:changed" | "behaviour:changed" | "update:state" | "routines:changed" | "workflows:changed"
        );
        if let Some(ctx) = weak.upgrade().filter(|_| matters) {
            ctx.background.changed();
        }
    });
    let weak = Arc::downgrade(ctx);
    ctx.cells.on_runtime("background", move |_| {
        if let Some(ctx) = weak.upgrade() {
            ctx.background.changed();
        }
    });
    let followed = ctx.clone();
    let spawned = std::thread::Builder::new().name("background".into()).spawn(move || follow(&followed));
    if let Err(e) = spawned {
        ctx.crash.warn(&format!("background: no thread ({e})"));
    }
}

fn follow(ctx: &Arc<AppContext>) {
    let system = &ctx.background.system;
    if system.may_start() {
        match system.correct_start() {
            Ok(true) => ctx.crash.info("start with the system: points at this app again"),
            Ok(false) => {}
            Err(e) => ctx.crash.warn(&format!("start with the system: {e}")),
        }
    }
    let mut awake = Awake::default();
    let mut next = None;
    let mut last = Instant::now();
    loop {
        ctx.background.wait(last, next);
        last = Instant::now();
        if ctx.lifecycle.is_quitting() {
            let _ = system.keep_awake(None);
            on_main(ctx, |ctx| {
                ctx.background.system.tray(ctx, None);
            });
            return;
        }
        next = round(ctx, &mut awake);
    }
}

/// One look at the app; answers when to look again although nothing changed.
fn round(ctx: &Arc<AppContext>, awake: &mut Awake) -> Option<Instant> {
    if wants_icon(ctx) {
        *ctx.background.model.lock() = model(ctx);
    }
    on_main(ctx, |ctx| {
        if ctx.lifecycle.is_quitting() {
            return;
        }
        let has_place = update_icon(ctx);
        let (is_lost, is_waiting) = {
            let mut presence = ctx.background.presence.lock();
            let is_lost = presence.is_lost(has_place, Instant::now());
            (is_lost, presence.lost_since.is_some() && !is_lost)
        };
        if let Some(window) = main_window(ctx).filter(|_| is_lost) {
            ctx.background.presence.lock().is_away = false;
            crate::startup::set_away(false);
            stand_on_taskbar(&window);
            look(ctx, &window);
        } else if is_waiting {
            // No event tells that the taskbar is there, and only here it is known that the icon waits for it.
            ctx.background.changed();
        }
    });
    let now = now_ms();
    let need = Need {
        mode: ctx.desk.store.behaviour().keep_awake,
        works: works(ctx),
        due: next_due(ctx, now),
        on_mains: ctx.background.system.power().on_mains,
    };
    let step = awake.step(now, &need);
    let reason = step.holds.then(|| translate(&language(ctx), "Agenci pracują", &[]));
    if let Err(e) = ctx.background.system.keep_awake(reason.as_deref()) {
        ctx.crash.warn(&format!("the computer is not kept awake: {e}"));
    }
    step.next.map(|at| Instant::now() + Duration::from_millis(at.saturating_sub(now).max(0) as u64))
}

#[cfg(test)]
mod tests {
    use super::*;
    use unimux_core::dev_overrides::DevOverrides;
    use unimux_platform::taskbar::CellRuntime;

    fn app(state: Value) -> (tempfile::TempDir, Arc<AppContext>) {
        let overrides = DevOverrides { offscreen: true, ..DevOverrides::default() };
        let (dir, ctx, _router) = crate::cells::test_ctx_with(overrides, state);
        (dir, ctx)
    }

    fn plain() -> (tempfile::TempDir, Arc<AppContext>) {
        app(json!({ "projects": [], "settings": { "language": "pl" } }))
    }

    #[test]
    fn a_start_with_the_system_is_quiet_unless_it_has_files_to_open() {
        let args =
            |args: &[&str]| std::iter::once("unimux.exe").chain(args.iter().copied()).map(String::from).collect::<Vec<_>>();
        assert!(is_quiet_start(&args(&["--background"]), &[]));
        assert!(!is_quiet_start(&args(&[]), &[]));
        assert!(!is_quiet_start(&args(&["--background", "a.txt"]), &["a.txt".into()]));
        assert!(!is_quiet_start(&["--background".into()], &[]), "the program itself is no argument");
    }

    #[test]
    fn the_window_is_told_about_once_and_seen_once() {
        let mut window = Presence::default();
        assert_eq!(window.looked(true, false), None, "it counts as shown from the start");
        assert!(window.seen());
        assert_eq!(window.looked(true, true), Some(false));
        assert_eq!(window.looked(false, false), None);
        assert_eq!(window.looked(true, false), Some(true));
        assert!(!window.seen(), "only the first time");
        assert!(!window.is_away, "a minimized window is not in the background");
    }

    #[test]
    fn a_new_window_comes_up_with_its_page_unless_it_is_in_the_background() {
        let mut window = Presence { is_new: true, ..Presence::default() };
        assert!(window.page_ready());
        assert!(!window.page_ready(), "a page that loads again does not take the focus");
        let mut hidden = Presence { is_new: true, is_away: true, ..Presence::default() };
        assert!(!hidden.page_ready());
        hidden.looked(false, false);
        assert!(!hidden.seen(), "the page runs, and nobody saw the window");
    }

    #[test]
    fn a_window_without_a_place_for_its_icon_stands_on_the_taskbar_in_the_end() {
        let start = Instant::now();
        let mut window = Presence { is_away: true, ..Presence::default() };
        assert!(!window.is_lost(false, start), "the taskbar may come a moment after the start");
        assert!(!window.is_lost(true, start + WAITS_FOR_TASKBAR));
        assert!(!window.is_lost(false, start + WAITS_FOR_TASKBAR), "it is counted anew");
        assert!(window.is_lost(false, start + WAITS_FOR_TASKBAR * 2));
        window.is_away = false;
        assert!(!window.is_lost(false, start + WAITS_FOR_TASKBAR * 3));
    }

    #[test]
    fn the_computer_stays_awake_on_mains_power_only_and_lets_go() {
        let (_dir, ctx) = plain();
        let system = ctx.background.recorder.clone().unwrap();
        let mut awake = Awake::default();
        round(&ctx, &mut awake);
        assert_eq!(system.now().awake, None, "nobody works");
        ctx.desk.store.set(&json!({ "keepAwake": "always" })).unwrap();
        let next = round(&ctx, &mut awake);
        assert_eq!(system.now().awake.as_deref(), Some("Agenci pracują"));
        assert!(next.is_some(), "the plug may be pulled");
        assert_eq!(
            report(&ctx),
            json!({ "isAway": false, "isShown": true, "icon": null, "awake": "Agenci pracują", "startsWithSystem": false })
        );
        system.change(|now| now.power.on_mains = false);
        round(&ctx, &mut awake);
        assert_eq!(system.now().awake, None);
        ctx.saver.stop();
    }

    #[test]
    fn a_cell_that_works_keeps_the_computer_awake_and_unimux_alive() {
        let cell = json!({ "id": "c1", "profileId": "claude" });
        let (_dir, ctx) = app(json!({
            "projects": [{ "id": "p", "path": "C:/p", "tabs": [{ "id": "t", "cells": [cell] }] }],
            "profiles": [{ "id": "claude", "cli": "claude" }], "settings": { "language": "pl" }
        }));
        assert_eq!(alive(&ctx), Alive::default());
        ctx.cells.set_alive("c1", true);
        ctx.os.get().unwrap().taskbar.status("c1", CellRuntime::new("working", None), None);
        assert!(alive(&ctx).works);
        round(&ctx, &mut Awake::default());
        assert!(ctx.background.recorder.as_ref().unwrap().now().awake.is_some());
        ctx.saver.stop();
    }

    #[test]
    fn where_unimux_went_is_said_once_and_not_in_the_quiet_hours() {
        let quiet = |enabled: bool| json!({ "enabled": enabled, "start": "00:00", "end": "23:59" });
        let state = |enabled| json!({ "projects": [], "settings": { "language": "pl", "alerts": { "enabled": false, "quietHours": quiet(enabled) } } });
        let (_dir, ctx) = app(state(true));
        say_once(&ctx);
        assert!(ctx.os.get().unwrap().told().is_empty());
        ctx.saver.stop();
        let (_dir, ctx) = app(state(false));
        say_once(&ctx);
        let told = ctx.os.get().unwrap().told();
        assert_eq!(
            told.iter().map(|(title, _)| title.as_str()).collect::<Vec<_>>(),
            ["unimux działa w tle"],
            "the switch of the events does not count"
        );
        while !ctx.desk.store.behaviour().background_notice_seen {
            std::thread::yield_now();
        }
        say_once(&ctx);
        assert_eq!(ctx.os.get().unwrap().told().len(), 1);
        ctx.saver.stop();
    }

    #[test]
    fn what_waits_for_the_window_runs_at_once_only_when_it_is_open() {
        let (_dir, ctx) = plain();
        let ran = Arc::new(Mutex::new(Vec::new()));
        let say = |text: &'static str| {
            let ran = ran.clone();
            move |_: &Arc<AppContext>| ran.lock().push(text)
        };
        ctx.background.when_open(&ctx, say("open"));
        ctx.background.start_hidden();
        ctx.background.when_open(&ctx, say("hidden"));
        assert_eq!(*ran.lock(), ["open"]);
        assert_eq!(ctx.background.later.lock().len(), 1);
        crate::startup::set_away(false);
        ctx.saver.stop();
    }

    /// The window stood minimized, as one does whose icon found no place, and a click on the taskbar passes no `show`.
    #[test]
    fn what_waits_for_the_window_runs_also_when_the_taskbar_brings_it_back() {
        let (_dir, ctx) = plain();
        let ran = Arc::new(Mutex::new(0));
        let count = ran.clone();
        ctx.background.presence.lock().is_away = true;
        ctx.background.when_open(&ctx, move |_| *count.lock() += 1);
        assert!(!looks(&ctx, false, false));
        ctx.background.presence.lock().is_away = false;
        assert!(!looks(&ctx, true, true));
        assert_eq!(*ran.lock(), 0, "it is still minimized");
        assert!(looks(&ctx, true, false));
        assert_eq!(*ran.lock(), 1);
        assert!(!looks(&ctx, true, false));
        ctx.saver.stop();
    }

    /// Nothing tells that the taskbar came, so it looks again by itself until the icon has its place.
    #[cfg(windows)]
    #[test]
    fn an_icon_without_a_place_is_tried_again() {
        let (_dir, ctx) = plain();
        let is_rung_after = |has_place: bool| {
            ctx.background.recorder.as_ref().unwrap().change(|now| now.has_place = has_place);
            *ctx.background.is_stale.lock() = false;
            round(&ctx, &mut Awake::default());
            *ctx.background.is_stale.lock()
        };
        ctx.background.presence.lock().is_away = true;
        assert!(is_rung_after(false));
        assert!(!is_rung_after(true));
        ctx.saver.stop();
    }

    /// The notification ends no work: its button tries once more, and so does every other way to the window.
    #[test]
    fn a_window_that_could_not_be_built_again_is_tried_again_when_the_user_opens_it() {
        let (_dir, ctx) = plain();
        let os = ctx.os.get().unwrap().clone();
        let recorder = os.recorder.clone().unwrap();
        let wait_for_notice = |count: usize| {
            let limit = Instant::now() + Duration::from_secs(30);
            while recorder.toasts().len() < count || ctx.lifecycle.rebuild.runs() {
                assert!(Instant::now() < limit, "nothing tried to build the window ({count})");
                std::thread::yield_now();
            }
            assert!(ctx.lifecycle.rebuild.gave_up());
        };
        ctx.background.presence.lock().is_away = true;
        // There is no app here, so no window can be built.
        crate::lifecycle::rebuild::browser_ended(&ctx);
        wait_for_notice(1);
        assert_eq!(recorder.toasts()[0]["actions"], json!(["Otwórz unimux"]));
        assert!(ctx.background.is_away());
        assert!(recorder.activate(0, unimux_platform::notify::ToastEvent::Button(0)));
        wait_for_notice(2);
        assert!(!ctx.background.is_away(), "the new window comes up");
        assert_eq!(wants_icon(&ctx), cfg!(windows), "the icon stays the way back");
        show(&ctx);
        wait_for_notice(3);
        assert!(!ctx.lifecycle.is_quitting());
        ctx.saver.stop();
    }

    #[test]
    fn the_thread_sleeps_until_something_changes_or_is_due() {
        let background = Background::new(true);
        let start = Instant::now();
        background.wait(start - PACE, None);
        assert!(!*background.is_stale.lock(), "the first look is due at once");
        background.wait(start, Some(start));
        background.changed();
        background.wait(start - PACE, None);
    }

    #[test]
    fn the_words_of_the_background_exist_in_every_language() {
        for key in [
            "unimux działa w tle",
            "Otworzysz go ikoną przy zegarze, czasem ukrytą pod strzałką. Tam też go zakończysz.",
            "Otworzysz go ikoną w Docku.",
            "Agenci pracują",
            "Uruchom ponownie",
            "Otwórz unimux",
            "Okno unimux przestało działać. Agenci pracują dalej.",
            "Karta graficzna sprawia kłopoty. Po ponownym uruchomieniu unimux obejdzie się bez niej.",
        ] {
            assert_eq!(translate("pl", key, &[]), key);
            for language in ["en", "de", "es", "fr", "pt"] {
                assert_ne!(translate(language, key, &[]), key, "{language}");
            }
        }
    }
}
