//! The app lifecycle (PLAN W6): quit, the end of the OS session, renderer crash and hang. Port of index.ts:716-741 (quit
//! question), 980-1090 (renderer gone / unresponsive), 1982-2265 (second instance while quitting, exitNow, before-quit and its
//! wind-down, window-all-closed) and quitConfirm.ts / quitWait.ts / stability.ts.
//!
//! How a quit runs:
//! - The close button, Alt+F4 or the taskbar's "Close window" (CloseRequested on the main window), `app.exit` from anywhere
//!   (ExitRequested), Cmd+Q / Dock Quit / log-out on macOS (`applicationShouldTerminate:`) all end in [`request_quit`]; Tauri
//!   never closes the main window or exits by itself.
//! - [`request_quit`] is 1.1.4's `before-quit`: the quit question may hold it ([`quit_confirm`]); otherwise the wind-down runs
//!   ([`wind_down`]: every service registered its steps) within the 20 s hard limit, and [`exit_now`] ends the process (with a
//!   relaunch when another start arrived meanwhile: started from [`after_exit`], after the last save, and the new process
//!   waits for this one to end before it takes the data dir, like Electron's relauncher).
//! - Windows session end: WM_QUERYENDSESSION marks the session as ending (no quit is held for a minute, an open question lets
//!   the quit go on), tells the renderers to push their last edits and starts the save at once; WM_ENDSESSION waits for that
//!   save (3 s at most) before Windows ends the process. macOS: NSWorkspaceWillPowerOff does the same, the quit follows through
//!   `applicationShouldTerminate:`, answered NSTerminateLater (never Cancel, which would abort the log-out) and replied to
//!   when the app exits (YES) or the user keeps it at the quit question (NO).
//! - Whether a close ends unimux, asks, or only hides the window is a table of its own ([`closing`]); the hiding is
//!   [`crate::background`]. While the window is in the background no dialog comes up: what would ask waits for its opening.
//! - Renderer: WebView2's ProcessFailed (macOS: the web content process terminated) reloads the page, 3 times a minute, then
//!   asks Reload / Quit; a renderer that stops running scripts (heartbeat, [`renderer`]) is asked about after the grace period
//!   (Wait / Reload in a small window of our own, [`hang`]; Reload ends the hung renderer process and the crash path reloads
//!   it), in every window with a page of the app. crash.log gets what was going on ([`activity`]). Detached windows always
//!   reload after a crash.
//!   A dead browser process takes every page with it: the windows are built again ([`rebuild`]).
//!
//! The other dialogs are native message boxes parented to the window. In an unattended run (MC_OFFSCREEN, the real-app harness) they
//! are recorded instead and answered through the test bridge: no test ever shows a dialog on the desktop.

pub mod activity;
pub mod closing;
pub mod hang;
pub mod quit_confirm;
pub mod rebuild;
pub mod renderer;
pub mod webview;
pub mod wind_down;

use std::collections::HashMap;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::{Duration, Instant};

use parking_lot::{Condvar, Mutex, MutexGuard, RwLock};
use serde_json::Value;
use serde_json::json;
use tauri::{Manager, WebviewWindow, WindowEvent};

use unimux_core::crash_log::RollingLog;
use unimux_core::i18n::{is_language, translate};
use unimux_core::time::now_ms;
use unimux_ipc::guard::DESK_CHAT;
use unimux_ipc::{Events, Scope};
use unimux_platform::lifecycle::{DialogKind, MessageDialog};
use unimux_state::broadcast::StateBroadcaster;
use unimux_state::store::Saver;

use crate::context::AppContext;
use crate::windows::MAIN;
use closing::{Facts, Question, Source, Verdict};
use quit_confirm::{Effect, QuitAnswer, QuitConfirm, SESSION_END_WINDOW_MS, session_ending_now};
use renderer::{Heartbeat, ReloadLimiter, Tick, UNRESPONSIVE_GRACE};
use wind_down::{SHUTDOWN_HARD_LIMIT, WindDown, phase};

/// Where a quit request came from.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum QuitSource {
    /// The main window's close (button, Alt+F4, taskbar): it may hide the window. When unimux ends, the window goes away at
    /// once, like 1.1.4's closed window.
    WindowClose,
    /// The window of the event loop was closed, which only another program can (`taskkill`, an installer).
    #[cfg_attr(not(windows), allow(dead_code, reason = "the window of the event loop is Windows only"))]
    Outside,
    /// `app.exit`, Cmd+Q, Dock Quit, the test bridge.
    Request,
    /// [`restart`]: unimux comes back.
    Restart,
    /// The quit question was answered "quit" or ran out.
    Confirmed,
    /// "Quit" in the renderer crash dialog.
    Dialog,
}

impl QuitSource {
    fn of_close(self) -> Source {
        match self {
            QuitSource::WindowClose => Source::Close,
            QuitSource::Outside => Source::Outside,
            QuitSource::Request | QuitSource::Restart | QuitSource::Confirmed | QuitSource::Dialog => Source::Quit,
        }
    }
}

/// The longest WM_ENDSESSION waits for the save that WM_QUERYENDSESSION started.
#[cfg_attr(not(windows), allow(dead_code, reason = "WM_ENDSESSION is Windows only"))]
pub const SESSION_END_SAVE_WAIT: Duration = Duration::from_secs(3);
/// After [`exit_now`] asked the event loop to end: the process ends anyway after this (a stuck loop must not keep it).
const EXIT_BACKSTOP: Duration = Duration::from_secs(5);
/// A page in the background that keeps dying is loaded again after this long, or when the window is opened.
const HIDDEN_RETRY: Duration = Duration::from_secs(5 * 60);

/// The wall clock in ms (the session-end window and the reload limiter count real time, like Date.now()).
fn wall_ms() -> u64 {
    now_ms().max(0) as u64
}

#[derive(Default)]
struct RendererState {
    limiter: ReloadLimiter,
    /// The user chose to reload a hung renderer: the crash that ends it is reloaded without counting or asking.
    hung_reload_requested: bool,
    heartbeat: Heartbeat,
    /// The grace period of an unresponsive renderer that is running (its id).
    hung_timer: Option<u64>,
    next_timer: u64,
    /// The main page's renderer process ended and the page has not loaded again (Electron's `isCrashed()`).
    dead: bool,
    crash_dialog_open: bool,
    /// It hung in the background, where nobody was asked.
    hung_unasked: bool,
}

/// The page of one window: how its renderer does, and the heartbeat that finds out.
#[derive(Default)]
struct Page {
    state: Mutex<RendererState>,
    /// Which window the heartbeat belongs to: every build of the window starts one of its own.
    heartbeat_of: AtomicU64,
    /// Wakes the heartbeat loop (with `state`) when its next deadline changes: an answer, a navigation.
    heartbeat_wake: Condvar,
}

impl Page {
    fn lock(&self) -> MutexGuard<'_, RendererState> {
        self.state.lock()
    }

    /// The page starts over: what it did not answer is lost with it.
    fn start_over(&self) {
        let mut st = self.lock();
        st.heartbeat.reset();
        st.hung_timer = None;
        self.heartbeat_wake.notify_all();
    }
}

/// A dialog of an unattended run, kept for the test bridge.
#[cfg_attr(not(feature = "test-bridge"), allow(dead_code, reason = "read by the test bridge only"))]
struct RecordedDialog {
    id: u64,
    window: String,
    dialog: MessageDialog,
    answer: Option<usize>,
    reply: Option<Box<dyn FnOnce(usize) + Send>>,
}

#[derive(Default)]
struct SessionFlush {
    running: bool,
}

type LabelHook = Arc<dyn Fn(&str) + Send + Sync>;

pub struct Lifecycle {
    started: Instant,
    quitting: AtomicBool,
    gating: AtomicBool,
    superseded: AtomicBool,
    handoff_started: AtomicBool,
    exit_allowed: AtomicBool,
    exiting: AtomicBool,
    relaunch_requested: AtomicBool,
    /// The user asked for a restart; keeping unimux at its question takes that back, and so does an end asked for otherwise.
    restart_requested: AtomicBool,
    relaunched: AtomicBool,
    after_exit_done: AtomicBool,
    session_ending_at: Mutex<Option<u64>>,
    confirm: Mutex<QuitConfirm>,
    /// The wind-down steps; every service registers its own (see [`wind_down::phase`]).
    pub wind_down: WindDown,
    /// The page of the main window.
    renderer: Arc<Page>,
    /// The pages of the detached windows and of the small chat, by label, as long as their windows are there.
    other_pages: Mutex<HashMap<String, Arc<Page>>>,
    /// The windows that ask about a hung page, by the label of its window.
    hung_windows: hang::HungWindows,
    /// What goes on, for the line in crash.log when a page hangs.
    activity: Arc<activity::Activity>,
    pub rebuild: rebuild::Rebuild,
    /// The crashes of the small chat's page.
    small_chat: Mutex<ReloadLimiter>,
    page_gone_hooks: RwLock<Vec<LabelHook>>,
    exit_hooks: Mutex<Vec<Box<dyn FnOnce() + Send>>>,
    instance: Mutex<Option<Box<dyn Send>>>,
    dialogs: Mutex<(u64, Vec<RecordedDialog>)>,
    session_flush: Arc<(Mutex<SessionFlush>, Condvar)>,
}

impl Default for Lifecycle {
    fn default() -> Self {
        Self::new()
    }
}

impl Lifecycle {
    pub fn new() -> Self {
        Self {
            started: Instant::now(),
            quitting: AtomicBool::new(false),
            gating: AtomicBool::new(false),
            superseded: AtomicBool::new(false),
            handoff_started: AtomicBool::new(false),
            exit_allowed: AtomicBool::new(false),
            exiting: AtomicBool::new(false),
            relaunch_requested: AtomicBool::new(false),
            restart_requested: AtomicBool::new(false),
            relaunched: AtomicBool::new(false),
            after_exit_done: AtomicBool::new(false),
            session_ending_at: Mutex::new(None),
            confirm: Mutex::new(QuitConfirm::default()),
            wind_down: WindDown::new(),
            renderer: Arc::default(),
            other_pages: Mutex::default(),
            hung_windows: hang::HungWindows::default(),
            activity: Arc::default(),
            rebuild: rebuild::Rebuild::default(),
            small_chat: Mutex::default(),
            page_gone_hooks: RwLock::new(Vec::new()),
            exit_hooks: Mutex::new(Vec::new()),
            instance: Mutex::new(None),
            dialogs: Mutex::new((0, Vec::new())),
            session_flush: Arc::new((Mutex::new(SessionFlush::default()), Condvar::new())),
        }
    }

    /// The app winds down (no new account work, no dialogs, no SSH resume flags).
    pub fn is_quitting(&self) -> bool {
        self.quitting.load(Ordering::SeqCst)
    }

    #[cfg(test)]
    pub fn set_quitting(&self) {
        self.quitting.store(true, Ordering::SeqCst);
    }

    pub fn is_gating(&self) -> bool {
        self.gating.load(Ordering::SeqCst)
    }

    /// Another instance owns the data dir (S3: no SSH resume flags are written then).
    pub fn is_superseded(&self) -> bool {
        self.superseded.load(Ordering::SeqCst)
    }

    /// The OS announced a session end less than a minute ago (`sessionEndingNow`).
    pub fn session_ending(&self) -> bool {
        session_ending_now(*self.session_ending_at.lock(), wall_ms(), SESSION_END_WINDOW_MS)
    }

    /// The single-instance guard: released before a relaunch so the new process can take the data dir.
    pub fn keep_instance(&self, guard: impl Send + 'static) {
        *self.instance.lock() = Some(Box::new(guard));
    }

    /// A command of a page with an answer; it runs as long as what this gives back is kept.
    pub fn note_command(&self, name: &str) -> activity::Running<'_> {
        self.activity.runs(name, self.mono_ms())
    }

    pub fn note_send(&self, name: &str) {
        self.activity.came(name, self.mono_ms());
    }

    /// Once, before the first event.
    pub fn note_events(&self, events: &Events) {
        let activity = self.activity.clone();
        events.on_event(move |name| activity.event(name));
    }

    /// The page of a window, `None` for one that is not followed (or not any more).
    fn page(&self, label: &str) -> Option<Arc<Page>> {
        if label == MAIN { Some(self.renderer.clone()) } else { self.other_pages.lock().get(label).cloned() }
    }

    /// Whether the dead page of a window other than the main one is loaded again: always, but a small chat that keeps dying
    /// is built anew when it is asked for the next time.
    fn may_reload(&self, label: &str, now: u64) -> bool {
        label != DESK_CHAT || self.small_chat.lock().allow(now)
    }

    /// Who asks for the end says whether unimux comes back: only [`restart`] does, and the answer to its question, or a close
    /// that leaves that question open, changes nothing.
    fn heard(&self, source: QuitSource) {
        match source {
            QuitSource::Restart => self.restart_requested.store(true, Ordering::SeqCst),
            QuitSource::Confirmed | QuitSource::WindowClose => {}
            QuitSource::Outside | QuitSource::Request | QuitSource::Dialog => self.forget_restart(),
        }
    }

    fn forget_restart(&self) {
        self.restart_requested.store(false, Ordering::SeqCst);
    }

    /// Whether another unimux starts once this one is gone.
    fn comes_back(&self) -> bool {
        should_relaunch_after_quit(
            self.relaunch_requested.load(Ordering::SeqCst) || self.restart_requested.load(Ordering::SeqCst),
            self.handoff_started.load(Ordering::SeqCst),
        )
    }

    fn mono_ms(&self) -> u64 {
        self.started.elapsed().as_millis() as u64
    }
}

/// The hooks of the packages that land after W6 (the gate and hand-over U1, the page-bound services H6 / T1 / D1 / G5 / W7,
/// the secret clipboard W4). W6 only provides them.
#[allow(dead_code, reason = "called by the packages that own these services")]
impl Lifecycle {
    /// The startup gate decides (U1): a closed gate window does not end the app, an explicit quit ends it at once.
    pub fn set_gating(&self, value: bool) {
        self.gating.store(value, Ordering::SeqCst);
    }

    /// The update hand-over started (U1): no quit is held, no relaunch after the exit.
    pub fn set_handoff_started(&self) {
        self.handoff_started.store(true, Ordering::SeqCst);
    }

    /// Another instance owns the data dir: nothing is wound down, the exit is immediate.
    pub fn set_superseded(&self) {
        self.superseded.store(true, Ordering::SeqCst);
    }

    /// A page started loading or its renderer died (Electron's `did-start-loading` / `render-process-gone`): the hooks of the
    /// services that pin something to a page (install window H6, SFTP / DB sessions T1 / D1, local files G5, taskbar W7).
    pub fn on_page_gone(&self, hook: impl Fn(&str) + Send + Sync + 'static) {
        self.page_gone_hooks.write().push(Arc::new(hook));
    }

    /// Runs right before the process ends, also after a hand-over or an overrun wind-down (W4: the secret clipboard).
    pub fn on_exit(&self, hook: impl FnOnce() + Send + 'static) {
        self.exit_hooks.lock().push(Box::new(hook));
    }
}

/// W6's own wind-down steps: `app:before-quit` to every window, the renderers' 150 ms, the save, the last save.
pub fn register_own_steps(
    lifecycle: &Lifecycle,
    events: Arc<Events>,
    broadcaster: Arc<StateBroadcaster>,
    saver: Arc<Saver>,
    crash: Arc<RollingLog>,
) {
    let wd = &lifecycle.wind_down;
    wd.register(phase::BEFORE_QUIT, "app:before-quit", Duration::from_secs(1), move || async move {
        events.emit(Scope::Broadcast, "app:before-quit", vec![]);
    });
    wd.register(phase::RENDERER_GRACE, "renderer grace", Duration::from_secs(1), || async {
        tokio::time::sleep(wind_down::RENDERER_GRACE).await;
    });
    let (b, s) = (broadcaster.clone(), saver.clone());
    wd.register(phase::SAVE, "state save", Duration::from_secs(2), move || async move {
        b.flush();
        let _ = tokio::task::spawn_blocking(move || s.flush()).await;
    });
    // A save that hit a lock gets a few more seconds (well inside the hard limit) instead of being lost.
    wd.register(phase::FINAL_SAVE, "last state save", wind_down::FINAL_SAVE + Duration::from_millis(500), move || async move {
        broadcaster.flush();
        if !saver.has_pending() {
            return;
        }
        let s = saver.clone();
        let saved = tokio::task::spawn_blocking(move || s.flush_until_saved(wind_down::FINAL_SAVE, Duration::from_millis(250)))
            .await
            .unwrap_or(false);
        if !saved {
            crash.error("the last state changes could not be saved");
        }
    });
}

fn main_window(ctx: &AppContext) -> Option<WebviewWindow> {
    ctx.app().and_then(|app| app.get_webview_window(MAIN))
}

/// The language of the app's own dialogs: the user's setting, else the OS language (index.ts `tr`).
pub(crate) fn language(ctx: &AppContext) -> String {
    let state = ctx.state.get();
    match state.pointer("/settings/language").and_then(Value::as_str) {
        Some(l) if is_language(l) => l.to_string(),
        _ => crate::startup::os_language(),
    }
}

/// Nothing holds this end: unimux winds down already or the user confirmed it, the gate decides, superseded, the session ends,
/// an update took over.
fn is_ending(ctx: &AppContext) -> bool {
    let lc = &ctx.lifecycle;
    lc.is_quitting()
        || lc.is_gating()
        || lc.superseded.load(Ordering::SeqCst)
        || lc.session_ending()
        || lc.handoff_started.load(Ordering::SeqCst)
        || lc.confirm.lock().is_confirmed()
}

/// What [`closing::decide`] reads.
fn facts(ctx: &AppContext, source: QuitSource) -> Facts {
    let lc = &ctx.lifecycle;
    let is_ending = is_ending(ctx);
    let (guard, open) = {
        let confirm = lc.confirm.lock();
        (confirm.guard(), confirm.pending())
    };
    Facts {
        source: source.of_close(),
        is_ending,
        is_page_dead: main_window(ctx).is_none() || lc.renderer.lock().dead,
        background: ctx.desk.store.behaviour().background,
        alive: if is_ending { Default::default() } else { crate::background::alive(ctx) },
        asks_when_working: crate::agent_work::asks_when_working(ctx),
        guard,
        open,
    }
}

fn run_effects(ctx: &Arc<AppContext>, effects: Vec<Effect>) {
    for effect in effects {
        match effect {
            Effect::Ask(question) => ask_renderer(ctx, question),
            Effect::Remember(stays) => {
                let ctx = ctx.clone();
                std::thread::spawn(move || {
                    if let Err(e) = ctx.desk.store.set(&json!({ "background": stays })) {
                        ctx.crash.warn(&e);
                    }
                });
            }
            Effect::Hide => {
                question_is_over(ctx);
                crate::background::hide(ctx);
            }
            Effect::Quit => request_quit(ctx, QuitSource::Confirmed),
            Effect::Arm { timer, id, ms } => {
                let c = ctx.clone();
                tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(Duration::from_millis(ms)).await;
                    let effects = c.lifecycle.confirm.lock().fire(timer, id);
                    run_effects(&c, effects);
                });
            }
        }
    }
}

/// A minimized or hidden window (the menu of the icon, taskbar "Close window", Dock Quit after Cmd+H) is brought up first: the
/// question must be seen. Then the renderer asks (`app:confirm-quit`, with what works outside the cells it knows).
fn ask_renderer(ctx: &Arc<AppContext>, question: Question) {
    crate::background::show(ctx);
    let work = serde_json::to_value(crate::agent_work::collect(ctx)).unwrap_or_default();
    ctx.events.emit(Scope::Main, "app:confirm-quit", vec![work, about(ctx, question)]);
}

/// Why it asks (`CloseQuestion` of src/shared/agentWork.ts).
fn about(ctx: &AppContext, question: Question) -> Value {
    let alive = crate::background::alive(ctx);
    let kind = if question == Question::Quit { "quit" } else { "close" };
    let restart = question == Question::Quit && ctx.lifecycle.restart_requested.load(Ordering::SeqCst);
    let resume = crate::background::next_resume(ctx);
    json!({ "kind": kind, "dock": alive.dock, "schedule": alive.schedule, "resume": resume, "restart": restart })
}

/// Decided without the page: it takes its question away.
fn question_is_over(ctx: &AppContext) {
    ctx.events.emit(Scope::Main, "app:confirm-quit", vec![Value::Null, Value::Null]);
}

/// `app:quitGuard`: whether quitting must ask first (an agent works, transfers run, unsaved database work).
pub fn set_quit_guard(ctx: &AppContext, ask: bool) {
    ctx.lifecycle.confirm.lock().set_guard(ask);
}

/// `app:quitAnswer`: 'asking' at once, then 'quit' or 'cancel'.
pub fn quit_answer(ctx: &Arc<AppContext>, answer: QuitAnswer) {
    let (kept, effects) = {
        let mut confirm = ctx.lifecycle.confirm.lock();
        let was_pending = confirm.pending().is_some();
        let effects = confirm.answer(answer);
        (was_pending && answer == QuitAnswer::Cancel, effects)
    };
    if kept {
        ctx.lifecycle.forget_restart();
        // The user keeps the app: a Cmd+Q / Dock Quit that is still waiting for its answer is cancelled now.
        reply_terminate(ctx, false);
    }
    run_effects(ctx, effects);
}

/// macOS: answers an `applicationShouldTerminate:` that got NSTerminateLater (`allow` true: AppKit terminates now, which ends
/// the event loop with RunEvent::Exit; false: the app stays). Returns whether a reply was sent. No-op elsewhere.
fn reply_terminate(ctx: &AppContext, allow: bool) -> bool {
    #[cfg(target_os = "macos")]
    {
        // A NO while the app already winds down would only drop the reply: the exit answers YES itself.
        if !unimux_platform::lifecycle::terminate_reply_owed() || (!allow && ctx.lifecycle.is_quitting()) {
            return false;
        }
        let Some(app) = ctx.app() else { return false };
        app.run_on_main_thread(move || {
            unimux_platform::lifecycle::reply_to_terminate(allow);
        })
        .is_ok()
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (ctx, allow);
        false
    }
}

/// "Quit" in one of the app's own questions (the pty service's fatal crash, P3): confirmed, so nothing asks again
/// (`quitConfirm.confirm(); app.quit()`).
pub fn quit_confirmed(ctx: &Arc<AppContext>) {
    ctx.lifecycle.confirm.lock().confirm();
    request_quit(ctx, QuitSource::Dialog);
}

/// The end and another start: for a setting that counts from the next one, and after trouble with the window.
pub fn restart(ctx: &Arc<AppContext>) {
    request_quit(ctx, QuitSource::Restart);
}

/// The window opens: what waited for the user in the background goes on.
pub fn opened(ctx: &Arc<AppContext>) {
    rebuild::opened(ctx);
    let (is_dead, is_hung) = {
        let mut st = ctx.lifecycle.renderer.lock();
        (st.dead && !st.crash_dialog_open, std::mem::take(&mut st.hung_unasked))
    };
    if is_dead {
        reload(ctx, MAIN);
    } else if is_hung {
        unresponsive(ctx, MAIN, UNRESPONSIVE_GRACE);
    }
}

/// 1.1.4's `before-quit`: asks first when agents work, else winds down and exits; the close of the window may only hide it
/// ([`closing`]). Never blocks.
pub fn request_quit(ctx: &Arc<AppContext>, source: QuitSource) {
    let lc = &ctx.lifecycle;
    if lc.exit_allowed.load(Ordering::SeqCst) {
        return;
    }
    lc.heard(source);
    let facts = facts(ctx, source);
    match closing::decide(&facts) {
        Verdict::Ask(question) => {
            let effects = lc.confirm.lock().ask(question);
            return run_effects(ctx, effects);
        }
        Verdict::Hide => {
            lc.forget_restart();
            lc.confirm.lock().drop_question();
            if facts.open.is_some() {
                question_is_over(ctx);
            }
            return crate::background::hide(ctx);
        }
        Verdict::End => lc.confirm.lock().drop_question(),
    }
    // The installer took over before anything was started, or another instance owns the dir: nothing to wind down.
    if lc.is_gating() || lc.superseded.load(Ordering::SeqCst) {
        exit_now(ctx);
        return;
    }
    if lc.quitting.swap(true, Ordering::SeqCst) {
        return;
    }
    crate::startup::set_shutting_down();
    // The icon goes, and the computer may sleep.
    ctx.background.changed();
    if matches!(source, QuitSource::WindowClose | QuitSource::Outside)
        && let Some(window) = main_window(ctx)
    {
        crate::windows::hide(&window);
    }
    // However the wind-down goes, the process must end: a running installer waits for it. The tokio limit covers a slow
    // step; this thread covers a runtime that no longer runs at all.
    std::thread::Builder::new()
        .name("quit-backstop".into())
        .spawn(|| {
            std::thread::sleep(SHUTDOWN_HARD_LIMIT + EXIT_BACKSTOP);
            std::process::exit(0);
        })
        .ok();
    let c = ctx.clone();
    tauri::async_runtime::spawn(async move {
        let crash = c.crash.clone();
        let log = move |m: &str| crash.warn(m);
        if c.lifecycle.wind_down.run_bounded(SHUTDOWN_HARD_LIMIT, &log).await.is_err() {
            c.crash.warn("shutdown overran its limit, exiting");
            c.lifecycle.wind_down.force_exit();
        }
        exit_now(&c);
    });
}

/// Ends the process; a launch that was swallowed during the wind-down is repeated, unless an update took over.
pub fn exit_now(ctx: &Arc<AppContext>) {
    let lc = &ctx.lifecycle;
    if lc.exiting.swap(true, Ordering::SeqCst) {
        return;
    }
    lc.exit_allowed.store(true, Ordering::SeqCst);
    let hooks = std::mem::take(&mut *lc.exit_hooks.lock());
    for hook in hooks {
        let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(hook));
    }
    // The relaunch is not started here: the last save runs in RunEvent::Exit ([`after_exit`]), and the new process must
    // only read state.json after it. A stuck event loop still gets its relaunch from the backstop.
    let c = ctx.clone();
    std::thread::Builder::new()
        .name("exit-backstop".into())
        .spawn(move || {
            std::thread::sleep(EXIT_BACKSTOP);
            relaunch_if_requested(&c);
            std::process::exit(0);
        })
        .ok();
    // macOS: a Cmd+Q / Dock Quit / log-out answered NSTerminateLater ends through AppKit's own terminate (the system's
    // log-out waits for exactly this reply).
    if reply_terminate(ctx, true) {
        return;
    }
    match ctx.app() {
        Some(app) => app.exit(0),
        None => {
            after_exit(ctx);
            std::process::exit(0)
        }
    }
}

/// RunEvent::Exit (the event loop ended, also through AppKit's terminate): the last save of whatever came in after the
/// wind-down's, the saver stops, and only then a start that arrived during the wind-down is repeated. Runs once.
pub fn after_exit(ctx: &Arc<AppContext>) {
    if ctx.lifecycle.after_exit_done.swap(true, Ordering::SeqCst) {
        return;
    }
    if !ctx.flush_state() {
        ctx.crash.error("state could not be saved before exit");
    }
    ctx.saver.stop();
    relaunch_if_requested(ctx);
}

fn relaunch_if_requested(ctx: &AppContext) {
    let lc = &ctx.lifecycle;
    if lc.exiting.load(Ordering::SeqCst) && lc.comes_back() && !lc.relaunched.swap(true, Ordering::SeqCst) {
        relaunch(ctx);
    }
}

/// The exit was decided by [`exit_now`]: Tauri may end the event loop.
pub fn exit_allowed(ctx: &AppContext) -> bool {
    ctx.lifecycle.exit_allowed.load(Ordering::SeqCst)
}

/// A launch that arrived while the app was winding down is repeated afterwards, unless an update took over.
pub fn should_relaunch_after_quit(launch_requested: bool, update_started: bool) -> bool {
    launch_requested && !update_started
}

/// The environment variable that tells a relaunched process which process it waits for (Electron's relauncher waits for
/// the parent to end before it starts the app again).
pub const RELAUNCH_AFTER_PID: &str = "UNIMUX_RELAUNCH_AFTER_PID";
/// The longest a relaunched process waits for the old one (its own backstops end it within seconds).
const RELAUNCH_WAIT: Duration = Duration::from_secs(30);

/// What a relaunched process waited for (the test bridge reports it).
#[derive(Debug, Clone, Copy)]
#[cfg_attr(not(feature = "test-bridge"), allow(dead_code, reason = "read by the test bridge only"))]
pub struct RelaunchWait {
    pub pid: u32,
    /// The old process had ended when this one went on.
    pub gone: bool,
    /// Wall clock (ms) when this one went on to take the data dir.
    pub at: i64,
}

static RELAUNCH_WAITED: std::sync::OnceLock<RelaunchWait> = std::sync::OnceLock::new();

/// Called first thing in a new process, before the data dir is taken: a relaunch waits until the process that started it
/// has ended, so it never reads state.json before the old one's last save. The variable is not passed on.
pub fn wait_for_relaunching_process() {
    let Some(value) = std::env::var_os(RELAUNCH_AFTER_PID) else { return };
    // SAFETY: called at the start of main, before this process starts any other thread.
    unsafe { std::env::remove_var(RELAUNCH_AFTER_PID) };
    let Some(pid) = value.to_str().and_then(|v| v.parse::<u32>().ok()) else { return };
    let deadline = Instant::now() + RELAUNCH_WAIT;
    let mut gone = !unimux_exec::process_alive(pid);
    while !gone && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(25));
        gone = !unimux_exec::process_alive(pid);
    }
    let _ = RELAUNCH_WAITED.set(RelaunchWait { pid, gone, at: now_ms() });
}

#[cfg_attr(not(feature = "test-bridge"), allow(dead_code, reason = "read by the test bridge only"))]
pub fn relaunch_waited() -> Option<RelaunchWait> {
    RELAUNCH_WAITED.get().copied()
}

/// Starts this exe again (Electron's `app.relaunch()` at exit) once the single-instance guard is gone. The new process waits
/// for this one to end ([`wait_for_relaunching_process`]).
fn relaunch(ctx: &AppContext) {
    drop(ctx.lifecycle.instance.lock().take());
    unimux_platform::instance::wait_released(&ctx.data_dir, Duration::from_secs(2));
    let Ok(exe) = std::env::current_exe() else { return };
    // Our own arguments without the files this run opened, plus the files a second start asked for during the wind-down.
    let own: Vec<String> = std::env::args_os().map(|a| a.to_string_lossy().into_owned()).collect();
    let cwd = std::env::current_dir().unwrap_or_default();
    let args: Vec<std::ffi::OsString> =
        crate::open_files::relaunch_args(&own, &cwd, ctx.open_files.take()).into_iter().map(Into::into).collect();
    let program = unimux_exec::Program::Args { program: exe, args };
    let mut env: std::collections::HashMap<std::ffi::OsString, std::ffi::OsString> = std::env::vars_os().collect();
    env.insert(RELAUNCH_AFTER_PID.into(), std::process::id().to_string().into());
    if let Err(e) = unimux_exec::spawn_detached(&program, Some(env), std::env::current_dir().ok()) {
        ctx.crash.warn(&format!("relaunch failed: {e}"));
    }
}

/// Another start of unimux (or a 1.1.x on the same dir): focus the window and open the files it was given, or, while winding
/// down, start again afterwards (the files wait for that start).
pub fn second_instance(ctx: &Arc<AppContext>, files: Vec<String>) {
    if ctx.lifecycle.is_quitting() {
        ctx.lifecycle.relaunch_requested.store(true, Ordering::SeqCst);
        ctx.open_files.push(files);
        return;
    }
    crate::open_files::deliver(ctx, files);
    crate::background::bring_up(ctx);
}

/// The OS ends the session (WM_QUERYENDSESSION, NSWorkspaceWillPowerOff): quits within the next minute are never held, an
/// open question lets the quit go on, the renderers push their last edits and the save starts now.
pub fn mark_session_ending(ctx: &Arc<AppContext>) {
    *ctx.lifecycle.session_ending_at.lock() = Some(wall_ms());
    // Its end lets a question go on that a restart opened, and nothing starts in a session that ends.
    ctx.lifecycle.forget_restart();
    start_session_flush(ctx);
    // Off the window procedure: the quit (window calls) and the emit must not run inside it.
    let c = ctx.clone();
    std::thread::spawn(move || {
        let effects = c.lifecycle.confirm.lock().release();
        run_effects(&c, effects);
        c.events.emit(Scope::Broadcast, "app:before-quit", vec![]);
    });
}

fn start_session_flush(ctx: &Arc<AppContext>) {
    let pair = ctx.lifecycle.session_flush.clone();
    {
        let mut st = pair.0.lock();
        if st.running {
            return;
        }
        st.running = true;
    }
    let c = ctx.clone();
    std::thread::spawn(move || {
        if !c.flush_state() {
            c.crash.error("state could not be saved at the end of the session");
        }
        pair.0.lock().running = false;
        pair.1.notify_all();
    });
}

/// WM_ENDSESSION: `ending` false = the shutdown was cancelled (nothing to do; quits stay unheld for the rest of the minute).
/// Otherwise waits for the save started at the query (at most [`SESSION_END_SAVE_WAIT`]) and writes what came after it.
#[cfg_attr(not(windows), allow(dead_code, reason = "WM_ENDSESSION is Windows only"))]
pub fn session_end(ctx: &Arc<AppContext>, ending: bool) {
    if !ending {
        return;
    }
    let deadline = Instant::now() + SESSION_END_SAVE_WAIT;
    {
        let (lock, cvar) = &*ctx.lifecycle.session_flush;
        let mut st = lock.lock();
        while st.running {
            if cvar.wait_until(&mut st, deadline).timed_out() {
                break;
            }
        }
    }
    ctx.broadcaster.flush();
    let left = deadline.saturating_duration_since(Instant::now());
    if ctx.saver.has_pending() && !ctx.saver.flush_until_saved(left, Duration::from_millis(100)) {
        ctx.crash.error("the last state changes could not be saved before the session ended");
    }
}

/// A close from outside (WM_CLOSE to tao's event loop window, Process.CloseMainWindow, taskkill without /F) quits like the main
/// a menu entry: question, wind-down, exit, and never the background. On the main thread; the quit itself starts off the window procedure.
#[cfg(windows)]
pub fn guard_event_loop_window(ctx: &Arc<AppContext>) {
    let c = ctx.clone();
    let hook = Arc::new(unimux_platform::lifecycle::OutsideClose(Box::new(move || {
        let c = c.clone();
        tauri::async_runtime::spawn(async move { request_quit(&c, QuitSource::Outside) });
    })));
    match unimux_platform::lifecycle::guard_event_loop_window(hook) {
        Ok(0) => ctx.crash.warn("event loop window not found: an outside close would not be guarded"),
        Ok(_) => {}
        Err(err) => ctx.crash.warn(&format!("event loop window guard: {err}")),
    }
}

/// Everything the lifecycle watches on the main window: the close, the renderer process, the heartbeat, the session end.
pub fn attach_main(window: &WebviewWindow, ctx: &Arc<AppContext>) {
    let c = ctx.clone();
    window.on_window_event(move |event| {
        if let WindowEvent::CloseRequested { api, .. } = event {
            if c.lifecycle.exit_allowed.load(Ordering::SeqCst) {
                return;
            }
            api.prevent_close();
            request_quit(&c, QuitSource::WindowClose);
        }
    });
    watch_renderer(window, ctx);

    #[cfg(windows)]
    if let (Some(hwnd), Some(app)) = (webview::window_handle(window), ctx.app()) {
        let (q, e) = (ctx.clone(), ctx.clone());
        let hooks = Arc::new(unimux_platform::lifecycle::SessionEndHooks {
            query: Box::new(move || mark_session_ending(&q)),
            end: Box::new(move |ending| session_end(&e, ending)),
        });
        let crash = ctx.crash.clone();
        let _ = app.run_on_main_thread(move || {
            if let Err(err) = unimux_platform::lifecycle::watch_session_end(hwnd, hooks) {
                crash.warn(&format!("session end hook: {err}"));
            }
        });
    }

    #[cfg(target_os = "macos")]
    if let Some(app) = ctx.app() {
        let c = ctx.clone();
        unimux_platform::lifecycle::watch_power_off(Arc::new(move || mark_session_ending(&c)));
        let c = ctx.clone();
        let _ = app.run_on_main_thread(move || {
            let decide = Arc::new(move || {
                if c.lifecycle.exit_allowed.load(Ordering::SeqCst) {
                    return true;
                }
                let c = c.clone();
                tauri::async_runtime::spawn(async move { request_quit(&c, QuitSource::Request) });
                false
            });
            unimux_platform::lifecycle::intercept_terminate(decide);
        });
    }
}

/// The renderer-process events of a window (main: counted reloads and questions; detached: always reloaded; the small chat:
/// counted reloads, then it goes). W5 calls it for its windows.
pub fn watch_renderer(window: &WebviewWindow, ctx: &Arc<AppContext>) {
    let c = ctx.clone();
    let label = window.label().to_string();
    if label != MAIN {
        ctx.lifecycle.other_pages.lock().entry(label.clone()).or_default();
    }
    start_heartbeat(window.clone(), ctx.clone());
    webview::watch_process_failed(
        window,
        Arc::new(move |event| match event {
            webview::ProcessEvent::RendererExited { reason, exit_code } => {
                renderer_gone(&c, &label, renderer::gone_reason(reason), exit_code)
            }
            webview::ProcessEvent::RendererUnresponsive => {
                let is_new = c.lifecycle.page(&label).is_some_and(|page| page.lock().heartbeat.mark_unresponsive());
                if is_new {
                    unresponsive(&c, &label, UNRESPONSIVE_GRACE);
                }
            }
            webview::ProcessEvent::BrowserExited { exit_code } => {
                c.crash.error(&format!("webview browser process gone (exit code {exit_code})"));
                c.desk.browser_gone();
                if label == DESK_CHAT {
                    crate::desk::chat_window::discard(&c);
                }
                if label == MAIN {
                    page_gone(&c, MAIN);
                    c.lifecycle.renderer.lock().dead = true;
                    rebuild::browser_ended(&c);
                }
            }
            // Every window reports the same process.
            webview::ProcessEvent::GraphicsExited { exit_code } => {
                if label == MAIN {
                    crate::background::graphics::exited(&c, exit_code);
                }
            }
        }),
    );
}

/// The page of a window starts loading (Electron's `did-start-loading`, also a reload after a crash) or finished it.
pub fn page_load(ctx: &Arc<AppContext>, label: &str, finished: bool) {
    if !finished {
        page_gone(ctx, label);
        return;
    }
    if let Some(page) = ctx.lifecycle.page(label) {
        {
            let mut st = page.lock();
            st.dead = false;
            st.hung_unasked = false;
            st.hung_reload_requested = false;
        }
        page.start_over();
    }
}

fn page_gone(ctx: &Arc<AppContext>, label: &str) {
    if label == MAIN {
        let was_pending = {
            let mut confirm = ctx.lifecycle.confirm.lock();
            let pending = confirm.pending().is_some();
            confirm.renderer_gone();
            pending
        };
        // The question is gone with the page: the app stays (1.1.4 dropped the held quit), so a waiting Cmd+Q is cancelled.
        if was_pending {
            ctx.lifecycle.forget_restart();
            reply_terminate(ctx, false);
        }
    }
    if let Some(page) = ctx.lifecycle.page(label) {
        page.start_over();
    }
    // Whatever is asked about it is over.
    hang::close(ctx, label);
    let hooks: Vec<LabelHook> = ctx.lifecycle.page_gone_hooks.read().clone();
    for hook in hooks {
        let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| hook(label)));
    }
}

fn reload(ctx: &AppContext, label: &str) {
    // The windows are on their way out, or nothing is left that could load.
    if ctx.lifecycle.rebuild.runs() {
        return;
    }
    let Some(window) = ctx.app().and_then(|a| a.get_webview_window(label)) else { return };
    if let Err(e) = window.reload() {
        ctx.crash.error(&format!("reload failed: {e}"));
    }
}

fn tr(language: &str, key: &str) -> String {
    translate(language, key, &[])
}

/// The renderer of a window died (out of memory in a busy grid, a GPU or renderer crash): the terminals live on, and a reload
/// adopts them and replays their output, so the window is reloaded instead of staying blank.
pub fn renderer_gone(ctx: &Arc<AppContext>, label: &str, reason: &str, exit_code: i32) {
    page_gone(ctx, label);
    let lc = &ctx.lifecycle;
    if label != MAIN {
        if let Some(page) = lc.page(label) {
            page.lock().dead = true;
        }
        if reason == "clean-exit" || lc.is_quitting() {
            return;
        }
        let window = if label == DESK_CHAT { "small chat" } else { "detached window" };
        ctx.crash.warn(&format!("{window} renderer gone ({reason})"));
        if lc.may_reload(label, wall_ms()) {
            reload(ctx, label);
        } else {
            crate::desk::chat_window::discard(ctx);
        }
        return;
    }
    enum Next {
        Nothing,
        Reload,
        Ask,
        /// The question of an earlier crash is still open.
        Asking,
        /// Nobody sees the window: it is loaded again later.
        Wait,
    }
    let next = {
        let mut st = lc.renderer.lock();
        st.dead = true;
        // The user's reload covers this one crash only: any later one is counted again.
        let asked = std::mem::take(&mut st.hung_reload_requested);
        if reason == "clean-exit" || lc.is_quitting() || lc.is_gating() {
            Next::Nothing
        } else if asked || st.limiter.allow(wall_ms()) {
            Next::Reload
        } else if ctx.background.is_away() {
            Next::Wait
        } else if std::mem::replace(&mut st.crash_dialog_open, true) {
            Next::Asking
        } else {
            Next::Ask
        }
    };
    if matches!(next, Next::Nothing) {
        return;
    }
    ctx.crash.error(&format!("renderer gone ({reason}, exit code {exit_code})"));
    match next {
        Next::Reload => {
            reload(ctx, MAIN);
            return;
        }
        Next::Wait => {
            let c = ctx.clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(HIDDEN_RETRY).await;
                if c.background.is_away() && c.lifecycle.renderer.lock().dead {
                    reload(&c, MAIN);
                }
            });
            return;
        }
        Next::Asking | Next::Nothing => return,
        Next::Ask => {}
    }
    let language = language(ctx);
    let dialog = MessageDialog {
        kind: DialogKind::Error,
        title: "unimux".into(),
        message: tr(&language, "Okno aplikacji kilka razy przestało działać."),
        detail: tr(&language, "Terminale działają dalej. Możesz wczytać okno ponownie albo zakończyć unimux."),
        buttons: vec![tr(&language, "Wczytaj ponownie"), tr(&language, "Zakończ unimux")],
        default_id: 0,
        cancel_id: 0,
    };
    let c = ctx.clone();
    show_dialog(ctx, MAIN, dialog, move |response| {
        c.lifecycle.renderer.lock().crash_dialog_open = false;
        if c.lifecycle.is_quitting() || main_window(&c).is_none() {
            return;
        }
        if response == 1 {
            c.lifecycle.confirm.lock().confirm();
            request_quit(&c, QuitSource::Dialog);
        } else {
            reload(&c, MAIN);
        }
    });
}

/// Electron's `unresponsive`: after `wait` the user may reload (the terminals keep running).
fn unresponsive(ctx: &Arc<AppContext>, label: &str, wait: Duration) {
    let Some(page) = ctx.lifecycle.page(label).filter(|_| !ctx.lifecycle.is_quitting()) else { return };
    let id = {
        let mut st = page.lock();
        if st.hung_timer.is_some() {
            return;
        }
        st.next_timer += 1;
        st.hung_timer = Some(st.next_timer);
        st.next_timer
    };
    let (c, label) = (ctx.clone(), label.to_string());
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(wait).await;
        let is_due = {
            let mut st = page.lock();
            st.hung_timer.take_if(|timer| *timer == id).is_some()
        };
        if is_due {
            ask_about_hung_renderer(&c, &label);
        }
    });
}

/// Electron's `responsive`: the page was silent for `silent_ms`. The question about it goes by itself.
fn responsive(ctx: &AppContext, label: &str, silent_ms: u64) {
    if let Some(page) = ctx.lifecycle.page(label) {
        let mut st = page.lock();
        st.hung_timer = None;
        st.hung_unasked = false;
    }
    ctx.crash.warn(&format!("renderer answers again ({label}) after {} s", silent_ms / 1000));
    hang::close(ctx, label);
}

/// The renderer has not answered for a while: waiting is the default, reloading ends whatever blocks it.
fn ask_about_hung_renderer(ctx: &Arc<AppContext>, label: &str) {
    let lc = &ctx.lifecycle;
    let (Some(page), Some(window)) = (lc.page(label), window_of(ctx, label)) else { return };
    if lc.is_quitting() || lc.is_gating() {
        return;
    }
    let (silent_ms, is_app_stuck) = {
        let st = page.lock();
        (st.heartbeat.silent_for(lc.mono_ms()), st.heartbeat.is_app_stuck())
    };
    let app = if is_app_stuck { "the main thread of unimux does not answer either" } else { "the main thread of unimux answers" };
    let terminals = ctx.cells.alive().len();
    let stalls = crate::pty_transport::POST_STALLS.load(Ordering::Relaxed);
    let doing = lc.activity.line(lc.mono_ms());
    ctx.crash.warn(&format!(
        "renderer unresponsive ({label}) for {} s: {app}; {terminals} terminals, {stalls} slow posts; {doing}",
        silent_ms / 1000
    ));
    if ctx.background.is_away() {
        page.lock().hung_unasked = true;
        return;
    }
    // No window can come up, and none could be loaded again: the next look finds out how it went on.
    if is_app_stuck {
        unresponsive(ctx, label, ASK_AGAIN);
        return;
    }
    let (c, of) = (ctx.clone(), label.to_string());
    hang::ask(ctx, &window, move |answer| {
        let Some(window) = window_of(&c, &of).filter(|_| !c.lifecycle.is_quitting()) else { return };
        // It came back, or went, while the answer was on its way.
        if !page.lock().heartbeat.is_unresponsive() {
            return;
        }
        if answer == hang::Answer::Wait {
            unresponsive(&c, &of, ASK_AGAIN);
            return;
        }
        c.crash.warn(&format!("hung renderer reloaded by the user ({of})"));
        // A renderer stuck in a loop does not navigate: it is ended first, and the crash path reloads it.
        page.lock().hung_reload_requested = true;
        let ended = webview::renderer_pid(&window).is_some_and(webview::end_process);
        if !ended {
            page.lock().hung_reload_requested = false;
            reload(&c, &of);
        }
    });
}

/// The user chose to wait, and the page is still silent after so long: the question comes again.
const ASK_AGAIN: Duration = Duration::from_secs(60);

fn window_of(ctx: &AppContext, label: &str) -> Option<WebviewWindow> {
    ctx.app().and_then(|app| app.get_webview_window(label))
}

/// The heartbeat of a window's page ([`renderer`]); ends with the window or the exit. The loop sleeps until the next deadline
/// of the heartbeat (woken early by an answer or a navigation), but at most [`HEARTBEAT_CHECK_MAX`], which also bounds how late
/// it notices the exit, a closed window or a page that loaded again after a crash.
fn start_heartbeat(window: WebviewWindow, ctx: Arc<AppContext>) {
    let label = window.label().to_string();
    let Some(page) = ctx.lifecycle.page(&label) else { return };
    let of = page.heartbeat_of.fetch_add(1, Ordering::SeqCst) + 1;
    let _ = std::thread::Builder::new().name("renderer-heartbeat".into()).spawn(move || {
        std::thread::sleep(Duration::from_millis(500));
        loop {
            let lc = &ctx.lifecycle;
            if lc.exiting.load(Ordering::SeqCst) || page.heartbeat_of.load(Ordering::SeqCst) != of {
                return;
            }
            if window_of(&ctx, &label).is_none() {
                lc.other_pages.lock().remove(&label);
                return;
            }
            // The small chat is only hidden when it closes: nobody waits for it then.
            let is_needed = label != DESK_CHAT || window.is_visible().unwrap_or(false);
            let tick = {
                let mut st = page.lock();
                if st.dead || !is_needed { Tick::Nothing } else { st.heartbeat.tick(lc.mono_ms()) }
            };
            match tick {
                Tick::Nothing => {}
                Tick::Unresponsive => unresponsive(&ctx, &label, UNRESPONSIVE_GRACE),
                Tick::Ping(id) => {
                    let of_page = page.clone();
                    let _ = window.app_handle().run_on_main_thread(move || of_page.lock().heartbeat.reached_app(id));
                    let (c, of_page, label) = (ctx.clone(), page.clone(), label.clone());
                    webview::ping(&window, move || {
                        let lc = &c.lifecycle;
                        let (silent_ms, is_back) = {
                            let mut st = of_page.lock();
                            let silent_ms = st.heartbeat.silent_for(lc.mono_ms());
                            let is_back = st.heartbeat.answered(id);
                            of_page.heartbeat_wake.notify_all();
                            (silent_ms, is_back)
                        };
                        if label == MAIN {
                            lc.activity.page_answered();
                        }
                        if is_back {
                            responsive(&c, &label, silent_ms);
                        }
                    });
                }
            }
            let mut st = page.lock();
            let now = lc.mono_ms();
            let due = if st.dead { None } else { st.heartbeat.next_due(now) };
            let wait = due.map_or(HEARTBEAT_CHECK_MAX, |d| Duration::from_millis(d.saturating_sub(now)).min(HEARTBEAT_CHECK_MAX));
            // What is not asked is due all the time.
            let wait = if is_needed { wait } else { HEARTBEAT_CHECK_MAX };
            if !wait.is_zero() {
                page.heartbeat_wake.wait_for(&mut st, wait);
            }
        }
    });
}

/// The longest sleep of the heartbeat loop between two checks.
const HEARTBEAT_CHECK_MAX: Duration = renderer::HEARTBEAT_INTERVAL;

/// Shows a question about a window (native, parented) and calls `on_answer` with the button index, off the event loop. In an
/// unattended run the question is only recorded (test bridge `dialogs` / `dialogAnswer`). In the background it waits until the
/// window is opened.
pub fn show_dialog(ctx: &Arc<AppContext>, label: &str, dialog: MessageDialog, on_answer: impl FnOnce(usize) + Send + 'static) {
    if ctx.background.is_away() {
        let label = label.to_string();
        return ctx.background.when_open(ctx, move |ctx| show_dialog(ctx, &label, dialog, on_answer));
    }
    if ctx.overrides.offscreen {
        let mut d = ctx.lifecycle.dialogs.lock();
        d.0 += 1;
        let id = d.0;
        d.1.push(RecordedDialog { id, window: label.to_string(), dialog, answer: None, reply: Some(Box::new(on_answer)) });
        return;
    }
    let owner = webview::owner_of(ctx, label);
    std::thread::spawn(move || {
        let response = unimux_platform::lifecycle::message_dialog(owner, &dialog);
        on_answer(response);
    });
}

/// Test bridge: answers a recorded dialog (the reply runs on its own thread, like a native one). False for an unknown or
/// answered id.
#[cfg(feature = "test-bridge")]
pub fn answer_dialog(ctx: &AppContext, id: u64, response: usize) -> bool {
    let reply = {
        let mut d = ctx.lifecycle.dialogs.lock();
        let Some(entry) = d.1.iter_mut().find(|e| e.id == id && e.answer.is_none()) else { return false };
        entry.answer = Some(response);
        entry.reply.take()
    };
    if let Some(reply) = reply {
        std::thread::spawn(move || reply(response));
    }
    true
}

/// Test bridge: the lifecycle as the app sees it, with every recorded dialog.
#[cfg(feature = "test-bridge")]
pub fn report(ctx: &AppContext) -> Value {
    let lc = &ctx.lifecycle;
    let confirm = lc.confirm.lock();
    let renderer = lc.renderer.lock();
    let dialogs: Vec<Value> = lc
        .dialogs
        .lock()
        .1
        .iter()
        .map(|d| {
            json!({
                "id": d.id,
                "window": d.window,
                "kind": if d.dialog.kind == DialogKind::Error { "error" } else { "warning" },
                "title": d.dialog.title,
                "message": d.dialog.message,
                "detail": d.dialog.detail,
                "buttons": d.dialog.buttons,
                "defaultId": d.dialog.default_id,
                "cancelId": d.dialog.cancel_id,
                "answer": d.answer,
            })
        })
        .collect();
    json!({
        "quitting": lc.is_quitting(),
        "gating": lc.is_gating(),
        "guard": confirm.guard(),
        "pending": confirm.pending().is_some(),
        "question": confirm.pending().map(|question| if question == Question::Quit { "quit" } else { "close" }),
        "sessionEnding": lc.session_ending(),
        "relaunchRequested": lc.relaunch_requested.load(Ordering::SeqCst),
        "relaunchedAfter": relaunch_waited().map(|w| json!({ "pid": w.pid, "gone": w.gone, "at": w.at })),
        "rendererDead": renderer.dead,
        "unresponsive": renderer.heartbeat.is_unresponsive(),
        "hungTimer": renderer.hung_timer.is_some(),
        "windDown": lc.wind_down.plan().into_iter().map(|(p, n)| json!({ "phase": p, "name": n })).collect::<Vec<_>>(),
        "dialogs": dialogs,
        "hwnd": main_window(ctx).as_ref().and_then(webview::window_handle),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn repeats_a_swallowed_launch_after_quitting_unless_an_update_took_over() {
        assert!(should_relaunch_after_quit(true, false));
        assert!(!should_relaunch_after_quit(true, true));
        assert!(!should_relaunch_after_quit(false, false));
    }

    #[test]
    fn what_ends_and_what_closes_is_told_apart_and_a_restart_can_be_taken_back() {
        let (_dir, ctx, _router) = crate::cells::test_ctx(json!({ "version": 1, "projects": [] }));
        assert_eq!(facts(&ctx, QuitSource::WindowClose).source, Source::Close);
        assert_eq!(facts(&ctx, QuitSource::Outside).source, Source::Outside);
        for source in [QuitSource::Request, QuitSource::Restart, QuitSource::Confirmed, QuitSource::Dialog] {
            assert_eq!(facts(&ctx, source).source, Source::Quit);
        }
        ctx.desk.store.set(&json!({ "background": true })).unwrap();
        assert_eq!(closing::decide(&facts(&ctx, QuitSource::WindowClose)), Verdict::Hide);
        assert_eq!(closing::decide(&facts(&ctx, QuitSource::Outside)), Verdict::End);
        // The user is asked, and keeps unimux: the restart does not come back with a later quit.
        ctx.lifecycle.restart_requested.store(true, Ordering::SeqCst);
        ctx.lifecycle.confirm.lock().ask(Question::Quit);
        quit_answer(&ctx, QuitAnswer::Cancel);
        assert!(!ctx.lifecycle.restart_requested.load(Ordering::SeqCst));
        // The end of the session, and one the user confirmed.
        *ctx.lifecycle.session_ending_at.lock() = Some(wall_ms());
        assert_eq!(closing::decide(&facts(&ctx, QuitSource::WindowClose)), Verdict::End);
        *ctx.lifecycle.session_ending_at.lock() = None;
        ctx.lifecycle.confirm.lock().confirm();
        assert_eq!(closing::decide(&facts(&ctx, QuitSource::WindowClose)), Verdict::End);
        ctx.saver.stop();
    }

    /// A restart stands at its question; what ends unimux then is not the restart.
    #[test]
    fn only_a_restart_brings_unimux_back() {
        let (_dir, ctx, _router) = crate::cells::test_ctx(json!({ "version": 1, "projects": [] }));
        let lc = &ctx.lifecycle;
        let comes_back_after = |sources: &[QuitSource]| {
            lc.heard(QuitSource::Restart);
            sources.iter().for_each(|source| lc.heard(*source));
            lc.comes_back()
        };
        assert!(comes_back_after(&[]) && comes_back_after(&[QuitSource::Confirmed]));
        assert!(comes_back_after(&[QuitSource::WindowClose, QuitSource::Confirmed]), "the close leaves the question open");
        assert_eq!(about(&ctx, Question::Quit)["restart"], json!(true), "the page asks about a restart");
        for source in [QuitSource::Request, QuitSource::Outside, QuitSource::Dialog] {
            assert!(!comes_back_after(&[source, QuitSource::Confirmed]), "{source:?}");
        }
        assert_eq!(about(&ctx, Question::Quit)["restart"], json!(false));
        // The end of the session releases the question.
        lc.heard(QuitSource::Restart);
        mark_session_ending(&ctx);
        assert!(!lc.comes_back());
        *lc.session_ending_at.lock() = None;
        // The window goes to the background instead.
        ctx.desk.store.set(&json!({ "background": true })).unwrap();
        lc.heard(QuitSource::Restart);
        request_quit(&ctx, QuitSource::WindowClose);
        assert!(!lc.comes_back() && !lc.is_quitting());
        ctx.saver.stop();
    }

    #[test]
    fn no_dialog_comes_up_while_the_window_is_in_the_background() {
        let on = unimux_core::dev_overrides::DevOverrides { offscreen: true, ..Default::default() };
        let (_dir, ctx, _router) = crate::cells::test_ctx_with(on, json!({ "version": 1, "projects": [] }));
        let dialog = || MessageDialog {
            kind: DialogKind::Warning,
            title: "unimux".into(),
            message: "m".into(),
            detail: String::new(),
            buttons: vec!["OK".into()],
            default_id: 0,
            cancel_id: 0,
        };
        let shown = || ctx.lifecycle.dialogs.lock().1.len();
        show_dialog(&ctx, MAIN, dialog(), |_| {});
        assert_eq!(shown(), 1);
        ctx.background.start_hidden();
        show_dialog(&ctx, MAIN, dialog(), |_| {});
        assert_eq!(shown(), 1);
        // A page that dies too often is no question either: it is loaded again later.
        for _ in 0..5 {
            renderer_gone(&ctx, MAIN, "crashed", 1);
        }
        assert_eq!(shown(), 1);
        assert!(ctx.lifecycle.renderer.lock().dead && !ctx.lifecycle.renderer.lock().crash_dialog_open);
        crate::startup::set_away(false);
        ctx.saver.stop();
    }

    #[test]
    fn a_small_chat_that_keeps_dying_is_not_loaded_for_ever() {
        let lifecycle = Lifecycle::new();
        let four = |label| [0, 1000, 2000, 3000].map(|now| lifecycle.may_reload(label, now));
        assert_eq!(four(DESK_CHAT), [true, true, true, false]);
        assert_eq!(four("detached-1"), [true; 4]);
        assert!(lifecycle.may_reload(DESK_CHAT, 60_000));
    }

    #[test]
    fn the_dialog_texts_exist_in_every_language() {
        for language in ["pl", "en", "de", "es", "fr", "pt"] {
            for key in [
                "Okno aplikacji kilka razy przestało działać.",
                "Terminale działają dalej. Możesz wczytać okno ponownie albo zakończyć unimux.",
                "Wczytaj ponownie",
                "Zakończ unimux",
                "Okno aplikacji nie odpowiada.",
                hang::DETAIL,
                "Czekaj",
            ] {
                let text = tr(language, key);
                assert!(!text.is_empty());
                if language == "pl" {
                    assert_eq!(text, key);
                } else {
                    assert_ne!(text, key, "{language}: {key}");
                }
            }
        }
        assert_eq!(tr("en", "Czekaj"), "Wait");
    }
}
