//! The browser beside a chat (1.3.1): what the app adds to `unimux_browser`, which has the pages, the gate and the rules.
//!
//! The service is there only with the switch `agentBrowser`. It stands on [`crate::attended`], like the control: before each act a
//! turn that the user watches, and whatever was allowed goes with it. It ends everything when the agents are paused or the setting
//! goes off, tells the panel what changed, and lets tabs rest that nobody uses. The questions and the words for the agent are in
//! `mcp_app/browser.rs`, the channels of the panel in `commands/browser.rs`.

#[cfg(windows)]
mod ports;

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering::SeqCst};
use std::sync::{Arc, Weak};
use std::time::{Duration, Instant, SystemTime};

use parking_lot::Mutex;
use serde_json::{Value, json};
#[cfg(windows)]
use tauri::Manager;
use tokio_util::sync::CancellationToken;
use unimux_browser::storage::Folders;
use unimux_browser::{
    Action, Actor, Ask, BrowserError, Browsers, Call, Engine, Files, Heard, Keys, Level, Options, Outcome, Over, Ticket,
};
use unimux_core::features::FeatureId;
use unimux_ipc::{Events, Scope};
use unimux_mcp::approval::thread_of;
use unimux_mcp::service::{PAUSED, model};

use crate::attended::{Attended, Follower, Watched};
use crate::context::AppContext;

/// The panel hears of a chat at most ten times a second.
const NEWS: Duration = Duration::from_millis(100);
/// How often it is looked whether a tab rests, while there are tabs.
const TICK: Duration = Duration::from_secs(30);

pub struct BrowserService {
    me: Weak<Self>,
    ctx: Weak<AppContext>,
    /// `None`: this build has no pages.
    browsers: Option<Arc<Browsers>>,
    events: Arc<Events>,
    attended: Arc<Attended>,
    /// What the browsers were told last.
    is_on: Mutex<bool>,
    /// The shortcuts of the window that also work while a page has the keyboard.
    shortcuts: Mutex<Vec<Keys>>,
    /// When the panel heard of each chat last, and whether it will once more.
    told: Mutex<HashMap<String, (Instant, bool)>>,
    is_ticking: AtomicBool,
}

/// What a test puts in place of the system.
pub struct Parts {
    /// `None`: this build has no pages.
    pub engine: Option<Arc<dyn Engine>>,
    pub is_locked: Arc<dyn Fn() -> bool + Send + Sync>,
    pub events: Arc<Events>,
}

impl Parts {
    fn of(ctx: &Arc<AppContext>) -> Self {
        // No test starts a real browser.
        let engine = if cfg!(test) { None } else { engine(ctx) };
        Self { engine, is_locked: Arc::new(is_locked), events: ctx.events.clone() }
    }
}

/// The dev server of the window (tauri.conf.json), a process beside ours.
#[cfg(windows)]
const DEV_SERVER: u16 = 5174;

/// The real pages. Nothing of a browser runs before the first one opens.
#[cfg(windows)]
fn engine(ctx: &Arc<AppContext>) -> Option<Arc<dyn Engine>> {
    use unimux_browser::win::{Options, WinEngine};

    let app = {
        let ctx = Arc::downgrade(ctx);
        move || ctx.upgrade()?.app().cloned()
    };
    let window = {
        let app = app.clone();
        // Asked for each page: the main window may be another one than before.
        move || Some(app()?.get_webview_window("main")?.hwnd().ok()?.0 as isize)
    };
    let ui = queued(move |work| {
        // Without a window nobody waits for it: the work goes, and whoever wants its answer hears that.
        if let Some(app) = app() {
            _ = app.run_on_main_thread(work);
        }
    });
    let dev_server = tauri::is_dev().then_some(DEV_SERVER);
    let ports = ports::OwnPorts { others: ctx.overrides.debug_port.into_iter().chain(dev_server).collect() };
    let options = Options::new(
        Folders::of(&ctx.data_dir),
        ui,
        Arc::new(move || window().unwrap_or(0)),
        Arc::new(ports),
        Arc::new({
            let ctx = Arc::downgrade(ctx);
            move |keys| ctx.upgrade().and_then(|ctx| of(&ctx)).is_some_and(|service| service.shortcuts.lock().contains(&keys))
        }),
    );
    Some(WinEngine::new(options))
}

/// Everything in the order it was given, and never from inside of the call that gives it. Tauri runs what comes from the thread of the
/// window at once, and a page must not be closed in the middle of its own event: so `run` is called from another thread.
#[cfg(windows)]
fn queued(run: impl Fn(Box<dyn FnOnce() + Send>) + Send + 'static) -> unimux_browser::win::Ui {
    let (queue, mut works) = tokio::sync::mpsc::unbounded_channel();
    tauri::async_runtime::spawn(async move {
        while let Some(work) = works.recv().await {
            run(work);
        }
    });
    Arc::new(move |work| _ = queue.send(work))
}

#[cfg(all(test, windows))]
#[test]
fn work_for_the_window_is_never_done_inside_of_the_call_that_gives_it() {
    // As Tauri does it on the thread of the window.
    let ui = queued(|work| work());
    let (tell, done) = std::sync::mpsc::channel();
    let me = std::thread::current().id();
    for nth in 0..200 {
        let tell = tell.clone();
        ui(Box::new(move || _ = tell.send((nth, std::thread::current().id()))));
    }
    drop(tell);
    let done: Vec<_> = (0..200).map(|_| done.recv_timeout(Duration::from_secs(20)).unwrap()).collect();
    assert!(done.iter().enumerate().all(|(at, (nth, thread))| at == *nth && *thread != me));
}

#[cfg(not(windows))]
fn engine(_: &Arc<AppContext>) -> Option<Arc<dyn Engine>> {
    None
}

/// Nobody can be at the computer.
fn is_locked() -> bool {
    #[cfg(windows)]
    return unimux_control::is_locked();
    #[cfg(not(windows))]
    true
}

/// The service of this run; `None` while the feature is switched off.
pub fn of(ctx: &AppContext) -> Option<Arc<BrowserService>> {
    ctx.browser.get().cloned()
}

/// Makes the service of this run, when the feature is switched on.
pub fn start(ctx: &Arc<AppContext>) {
    if ctx.features.on(FeatureId::AgentBrowser) {
        let service = BrowserService::install(ctx, Parts::of(ctx));
        service.prune();
    }
}

/// `settings.agentBrowser`: absent means on.
fn is_allowed(state: &Value) -> bool {
    state["settings"]["agentBrowser"] != false
}

/// One action of an agent, with what its chat may do.
pub struct Asked<'a> {
    pub actor: &'a Actor,
    pub action: Action,
    pub level: Level,
    pub files: &'a Files,
    pub ask: &'a dyn Ask,
    pub cancel: &'a CancellationToken,
}

impl BrowserService {
    pub fn install(ctx: &Arc<AppContext>, parts: Parts) -> Arc<Self> {
        ctx.browser.get_or_init(|| Self::new(ctx, parts)).clone()
    }

    fn new(ctx: &Arc<AppContext>, Parts { engine, is_locked, events }: Parts) -> Arc<Self> {
        let service = Arc::new_cyclic(|me: &Weak<Self>| {
            let hears = me.clone();
            let heard = move |heard| _ = hears.upgrade().map(|me| me.heard(heard));
            let options = |engine| Options { engine, folders: Folders::of(&ctx.data_dir), heard: Arc::new(heard), is_locked };
            Self {
                me: me.clone(),
                ctx: Arc::downgrade(ctx),
                browsers: engine.map(|engine| Browsers::new(options(engine))),
                events,
                attended: crate::attended::start(ctx),
                is_on: Mutex::new(true),
                shortcuts: Mutex::default(),
                told: Mutex::default(),
                is_ticking: AtomicBool::new(false),
            }
        });
        service.follow_state(&ctx.state.get());
        let me = Arc::downgrade(&service);
        ctx.state.on_change(move |change| {
            if let Some(me) = me.upgrade() {
                me.follow_state(&change.snapshot.state);
            }
        });
        let follower: Weak<dyn Follower> = service.me.clone();
        service.attended.follow(follower);
        let me = service.clone();
        let phase = crate::lifecycle::wind_down::phase::STOP_SERVICES;
        ctx.lifecycle.wind_down.register(phase, "browser", Duration::from_secs(1), move || async move {
            if let Some(browsers) = &me.browsers {
                browsers.close_all(Over::Off);
            }
        });
        service
    }

    /// The pause of the agents ends what they do. The setting closes the pages too.
    fn follow_state(&self, state: &Value) {
        let Some(browsers) = &self.browsers else { return };
        let is_on = is_allowed(state) && !model::paused(state);
        // Held until it is told, so that an older state never comes after a newer one.
        let mut told = self.is_on.lock();
        if std::mem::replace(&mut *told, is_on) != is_on && !is_on {
            match is_allowed(state) {
                true => browsers.end_all(Over::Off),
                false => browsers.close_all(Over::Off),
            }
        }
    }

    fn why_off(&self) -> Option<BrowserError> {
        let Some(state) = self.ctx.upgrade().map(|ctx| ctx.state.get()) else { return Some(BrowserError::Off) };
        match is_allowed(&state) {
            false => Some(BrowserError::Off),
            true => model::paused(&state).then(|| BrowserError::Wrong(PAUSED.into())),
        }
    }

    /// One action of an agent. It ends with `cancel`, and nothing of it happens after that.
    pub async fn run(&self, asked: Asked<'_>) -> Result<Outcome, BrowserError> {
        let Asked { actor, action, level, files, ask, cancel } = asked;
        if thread_of(&actor.id).is_none() {
            return Err(BrowserError::ChatsOnly);
        }
        if !actor.attended {
            return Err(BrowserError::Unattended);
        }
        action.check()?;
        if let Some(why) = self.why_off() {
            return Err(why);
        }
        let browsers = self.browsers()?;
        let ticket = self.stand(browsers, &actor.id)?;
        // Switched off or paused before the ticket was there: nothing would void it.
        if let Some(why) = self.why_off() {
            return Err(why);
        }
        let done = browsers.run(Call { actor, ticket, level, files, action, ask, cancel }).await;
        done.map_err(|why| if why == BrowserError::Off { self.why_off().unwrap_or(why) } else { why })
    }

    /// What a call of `actor` stands on: the turns that make the user be there. A turn that ends from here on takes the call with
    /// it.
    fn stand(&self, browsers: &Browsers, actor: &str) -> Result<Ticket, BrowserError> {
        let basis = self.attended.stand(self, actor).map_err(|why| match why {
            Watched::Yes | Watched::No => BrowserError::Unattended,
            Watched::Stopped => BrowserError::Stopped,
            Watched::NoTurn => BrowserError::NoTurn,
        })?;
        // `stand` says that only of those it works for.
        if browsers.is_stopped(actor) {
            return Err(BrowserError::Stopped);
        }
        let ticket = browsers.ticket(actor);
        // Whatever of them ended before the ticket is seen here, and everything later voids it.
        if self.attended.runs(&basis) { Ok(ticket) } else { Err(BrowserError::NoTurn) }
    }

    /// The browsers of the chats; an error says why there are none.
    pub fn browsers(&self) -> Result<&Arc<Browsers>, BrowserError> {
        let none = if cfg!(windows) { BrowserError::Off } else { BrowserError::WindowsOnly };
        self.browsers.as_ref().ok_or(none)
    }

    /// The same for the user, who has pages also while the agents are paused.
    pub fn for_user(&self) -> Result<&Arc<Browsers>, BrowserError> {
        match self.ctx.upgrade() {
            Some(ctx) if is_allowed(&ctx.state.get()) => self.browsers(),
            _ => Err(BrowserError::Off),
        }
    }

    // ---- news ----

    fn heard(&self, heard: Heard) {
        match heard {
            Heard::Changed(thread) => {
                self.tell(thread);
                self.tick();
            }
            Heard::FocusOut { thread, back } => {
                self.keyboard_to_window();
                self.emit("browser:focusOut", vec![json!(thread), json!(back)]);
            }
            Heard::Shortcut { thread, keys } => {
                self.keyboard_to_window();
                let Keys { key, ctrl, alt, shift } = keys;
                self.emit(
                    "browser:shortcut",
                    vec![json!(thread), json!({ "key": key, "ctrl": ctrl, "alt": alt, "shift": shift })],
                );
            }
            Heard::NotLogged(why) => {
                if let Some(ctx) = self.ctx.upgrade() {
                    ctx.crash.warn(&format!("browser: a step was not written down: {why}"));
                }
            }
        }
    }

    fn emit(&self, event: &str, args: Vec<Value>) {
        self.events.emit(Scope::Main, event, args);
    }

    /// The page has a window of its own, and the panel only thinks that it has the keyboard until this one gives it back.
    fn keyboard_to_window(&self) {
        let window = self.ctx.upgrade().and_then(|ctx| ctx.app()?.get_webview_window("main"));
        if let Some(window) = window {
            let webview: &tauri::Webview = window.as_ref();
            _ = webview.set_focus();
        }
    }

    /// The keys that pages do not get ([`Heard::Shortcut`]).
    pub fn keep_shortcuts(&self, keys: Vec<Keys>) {
        *self.shortcuts.lock() = keys;
    }

    /// The panel gets the last state in any case, and not every one between.
    fn tell(&self, thread: String) {
        let wait = {
            let mut told = self.told.lock();
            let now = Instant::now();
            let (last, is_coming) = told.entry(thread.clone()).or_insert((now.checked_sub(NEWS).unwrap_or(now), false));
            if std::mem::replace(is_coming, true) {
                return;
            }
            NEWS.saturating_sub(last.elapsed())
        };
        let me = self.me.clone();
        // Never here: whoever says it may be in the middle of something.
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(wait).await;
            let Some(me) = me.upgrade() else { return };
            let Some(browsers) = &me.browsers else { return };
            me.told.lock().insert(thread.clone(), (Instant::now(), false));
            me.emit("browser:changed", vec![json!(browsers.view_or_empty(&thread))]);
        });
    }

    /// As long as there are tabs somebody looks whether one of them rests.
    fn tick(&self) {
        let has_tabs = || self.browsers.as_ref().is_some_and(|browsers| browsers.has_tabs());
        if !has_tabs() || self.is_ticking.swap(true, SeqCst) {
            return;
        }
        let me = self.me.clone();
        tauri::async_runtime::spawn(async move {
            loop {
                tokio::time::sleep(TICK).await;
                let Some(me) = me.upgrade() else { return };
                let Some(browsers) = &me.browsers else { return };
                browsers.tick();
                if !browsers.has_tabs() {
                    me.is_ticking.store(false, SeqCst);
                    me.told.lock().clear();
                    // One may have come between the two.
                    if !browsers.has_tabs() || me.is_ticking.swap(true, SeqCst) {
                        me.prune();
                        return;
                    }
                }
            }
        });
    }

    fn prune(&self) {
        if let Some(browsers) = &self.browsers {
            let log = browsers.log().clone();
            tauri::async_runtime::spawn_blocking(move || log.prune(SystemTime::now()));
        }
    }
}

impl Follower for BrowserService {
    fn nos(&self) -> u64 {
        self.browsers.as_ref().map_or(0, |browsers| browsers.nos())
    }
    fn is_stopped(&self, actor: &str) -> bool {
        self.browsers.as_ref().is_some_and(|browsers| browsers.is_stopped(actor))
    }
    fn stands_on(&self, actor: &str, chain: Vec<String>) {
        if let Some(browsers) = &self.browsers {
            browsers.stands_on(actor, chain);
        }
    }
    fn turn_began(&self, actor: &str, written: u64) {
        if let Some(browsers) = &self.browsers {
            browsers.turn_began(actor, written);
        }
    }
    fn withdraw(&self, actor: &str) {
        if let Some(browsers) = &self.browsers {
            browsers.withdraw(actor);
        }
    }
    fn turn_ended(&self, actor: &str) {
        self.withdraw(actor);
    }
    fn stop_actor(&self, actor: &str) {
        if let Some(browsers) = &self.browsers {
            browsers.stop(actor);
        }
    }
    fn stop_chat(&self, actor: &str) {
        if let Some(browsers) = &self.browsers {
            browsers.stop_chat(actor);
        }
    }
    fn closed(&self, actor: &str) {
        if let Some(browsers) = &self.browsers {
            browsers.closed(actor);
        }
    }
}

#[cfg(test)]
#[path = "tests.rs"]
pub(crate) mod tests;
