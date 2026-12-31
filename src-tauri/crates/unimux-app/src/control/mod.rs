//! An agent uses a program of this computer: what the app adds to `unimux_control`, which asks, acts and stops.
//!
//! The service is there only with the switch `computerControl`. It keeps one [`Control`] for the whole app, takes the key that
//! stops it ([`keys`]) for as long as somebody uses a program, tells the desktop what the pill says, and writes down what an
//! agent in a terminal cell did ([`log`]). It hears when a turn begins or ends and when a chat or a cell goes
//! ([`crate::attended`]), when the user pauses the agents, and when the setting changes. The questions and the words are in
//! `mcp_app/computer.rs`.
//!
//! Three things have to be there before a program is touched, and while it is used: a turn the user watches
//! ([`crate::attended`]), a key that stops it, and the pill, drawn on the screen ([`ControlService::pill_is`]). Without one of
//! them nothing starts.

pub mod codes;
pub mod keys;
pub mod log;

use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering::SeqCst};
use std::sync::{Arc, Weak};
use std::time::{Duration, Instant, SystemTime};

use parking_lot::{Mutex, MutexGuard};
use serde_json::{Value, json};
use tokio::sync::watch;
use tokio_util::sync::CancellationToken;
use unimux_chat::{NoticeLevel, ThreadId};
use unimux_control::{
    Action, Actor, Ask, Control, ControlError, ControlOptions, ControlState, Outcome, Phase, Picture, Scope, Step, StepKind,
    Ticket,
};
use unimux_core::features::FeatureId;
use unimux_mcp::approval::thread_of;
use unimux_mcp::service::{PAUSED, model};

pub use self::codes::Codes;
use self::keys::{Held, Keys};
use self::log::StepLog;
use crate::attended::{Attended, Basis, Follower, Watched};
use crate::context::AppContext;

/// The entry of Activity about a control in a terminal cell; its id is the name of its steps in [`StepLog`].
pub const ACTIVITY: &str = "control";
/// How long the pill says that the control was stopped.
const GOODBYE_MS: i64 = 4_000;
/// How long a call waits for the pill: its window is built on the first use.
const PILL_WAIT: Duration = Duration::from_secs(12);
/// The control goes on for so long without its pill, and then it ends.
const PILL_GONE: Duration = Duration::from_secs(3);
/// The desktop says at least every two seconds what it shows; without a word for so long it shows nothing.
const PILL_NEWS: Duration = Duration::from_secs(10);
/// How often old steps go while unimux runs.
const PRUNE_EVERY: Duration = Duration::from_secs(24 * 60 * 60);

const NO_KEY: &str = "Nothing was done: other programs use every key that would stop the control (Ctrl+Alt+Esc, Ctrl+Alt+Shift+Esc, \
Ctrl+Alt+End), so it does not start. Tell the user.";
const NO_TURN: &str = "Nothing was done: programs of the computer are used only in a turn that the user began. Ask the user to write \
to you here, in this chat or terminal.";
const NO_PILL: &str = "Nothing was done: the sign on the desktop that says who uses the computer, and stops it, cannot be shown now (a \
game or a presentation may have the screen), so the control does not start. Tell the user.";

/// Why an action did not happen.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Refused {
    Control(ControlError),
    /// The user paused the agents; whether the act was on its way by then.
    Paused {
        was_sent: bool,
    },
    /// Nothing could stop it.
    NoKey,
    /// The user would not see that the computer is used.
    NoPill,
    /// The turn is over: nobody sees what still runs of it.
    NoTurn,
}

impl Refused {
    pub fn for_agent(&self) -> String {
        match self {
            Self::Control(why) => why.for_agent(),
            Self::Paused { was_sent: true } => format!("{PAUSED} {}", ControlError::WAS_SENT),
            Self::Paused { was_sent: false } => PAUSED.into(),
            Self::NoKey => NO_KEY.into(),
            Self::NoPill => NO_PILL.into(),
            Self::NoTurn => NO_TURN.into(),
        }
    }
}

/// What the pill on the desktop says.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Pill {
    /// `actor` is about to: nothing happens before the user can see this.
    Begins {
        actor: String,
        name: String,
        key: Option<&'static str>,
    },
    /// `actor` waits for the user: the question is in its chat, or in the dialog of its cell.
    Asks {
        actor: String,
        name: String,
    },
    Uses {
        actor: String,
        name: String,
        program: String,
        key: Option<&'static str>,
    },
    /// The user stopped it a moment ago; until then.
    Stopped {
        until: i64,
    },
}

/// The control of one cell in the log.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Run {
    pub id: String,
    pub cell: String,
    /// Where the cell was when it began: it may be closed before the end.
    pub project: Option<String>,
    /// The programs in the order of their first use, and the steps in each.
    pub programs: Vec<(String, u32)>,
    steps: u32,
    /// The control is over, and only its last call is not yet.
    is_over: bool,
}

/// What the desktop said last about the pill.
#[derive(Debug, Clone, Copy)]
struct PillNews {
    is_up: bool,
    at: Instant,
}

#[derive(Default)]
struct Now {
    stopped_until: i64,
    /// The name of the stop key while it is ours.
    key: Option<&'static str>,
    /// The calls about a program that run, the oldest first: the chat or cell of each, and the name of its agent.
    busy: Vec<(String, String)>,
    runs: HashMap<String, Run>,
    /// The ones that are over and get their entry in the activity right now.
    telling: HashSet<String>,
}

impl Now {
    /// Whether a call of `actor` about a program runs.
    fn is_busy(&self, actor: &str) -> bool {
        self.busy.iter().any(|(at, _)| at == actor)
    }

    /// The control of a cell is over: its entry in the activity comes next ([`ControlService::tell_activity`]).
    fn end_run(&mut self, cell: &str) -> Option<Run> {
        let run = self.runs.remove(cell)?;
        self.telling.insert(run.id.clone());
        Some(run)
    }
}

pub struct ControlService {
    me: Weak<Self>,
    ctx: Weak<AppContext>,
    pub control: Control,
    attended: Arc<Attended>,
    /// What agents typed that may be a code: a window may show it anywhere from then on.
    pub codes: Arc<Codes>,
    keys: Arc<dyn Keys>,
    /// The stop key while it is ours.
    held: Mutex<Option<Held>>,
    /// Somebody wants the key back while another one has the lock: who has it looks again.
    is_free_asked: AtomicBool,
    /// What the control was told last; `None` before that and once unimux ends.
    is_on: Mutex<Option<bool>>,
    now: Mutex<Now>,
    /// How long a call waits for the pill; `None`: a test without a desktop.
    pill_wait: Option<Duration>,
    pill: watch::Sender<PillNews>,
    /// Whether somebody looks after the pill, and how often a control ended without it.
    is_pill_watched: AtomicBool,
    lost_pills: AtomicU64,
    log: Arc<StepLog>,
    /// Steps on their way to the log, in their order.
    to_write: Mutex<VecDeque<Written>>,
    /// The entries of the activity that lead to steps, as they were last.
    entries: Mutex<HashSet<String>>,
    /// Steps and entries are written one after the other: an older state of a control never comes after its last one.
    telling: Mutex<()>,
}

/// One step for the log.
struct Written {
    /// Its control as it is with this step: the entry counts no step that is not in the log yet.
    run: Run,
    at: i64,
    step: Step,
    picture: Option<Picture>,
}

/// What a test puts in place of the system.
pub struct Parts {
    pub options: ControlOptions,
    pub keys: Arc<dyn Keys>,
    pub pill_wait: Option<Duration>,
}

impl Parts {
    fn of(ctx: &AppContext) -> Self {
        let program = std::env::current_exe().unwrap_or_default();
        let options = ControlOptions::new(program, Scope::of(&ctx.overrides), |_| {});
        // A run off the screen shares the keyboard with the person at the computer.
        #[cfg(windows)]
        if !ctx.overrides.offscreen && !cfg!(test) {
            return Self { options, keys: Arc::new(keys::SystemKeys::default()), pill_wait: Some(PILL_WAIT) };
        }
        Self { options, keys: Arc::new(keys::NoKeys), pill_wait: Some(PILL_WAIT) }
    }
}

/// The service of this run; `None` while the feature is switched off.
pub fn of(ctx: &AppContext) -> Option<Arc<ControlService>> {
    ctx.control.get().cloned()
}

/// Makes the service of this run, when the feature is switched on.
pub fn start(ctx: &Arc<AppContext>) {
    let has_control = ctx.features.on(FeatureId::ComputerControl);
    if has_control {
        ControlService::install(ctx, Parts::of(ctx));
    }
    // What agents typed does not stay because nobody uses the control any more.
    let service = of(ctx);
    let log = service.as_ref().map_or_else(|| Arc::new(StepLog::new(&ctx.data_dir)), |service| service.log.clone());
    let is_kept = has_control && is_on(&ctx.state.get());
    let me = service.clone();
    tauri::async_runtime::spawn_blocking(move || match me.filter(|_| is_kept) {
        Some(me) => {
            log.prune(SystemTime::now());
            me.tidy();
        }
        None => log.clear(),
    });
    let Some(service) = service.map(|service| Arc::downgrade(&service)) else { return };
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(PRUNE_EVERY).await;
            let Some(log) = service.upgrade().map(|service| service.log.clone()) else { return };
            let _ = tauri::async_runtime::spawn_blocking(move || log.prune(SystemTime::now())).await;
        }
    });
}

impl ControlService {
    pub fn install(ctx: &Arc<AppContext>, parts: Parts) -> Arc<Self> {
        ctx.control.get_or_init(|| Self::new(ctx, parts)).clone()
    }

    fn new(ctx: &Arc<AppContext>, Parts { options, keys, pill_wait }: Parts) -> Arc<Self> {
        let codes = Arc::<Codes>::default();
        let typed = codes.clone();
        let attended = crate::attended::start(ctx);
        let service = Arc::new_cyclic(|me: &Weak<Self>| {
            let hears = me.clone();
            let on_state = move |state| {
                if let Some(me) = hears.upgrade() {
                    me.heard(state);
                }
            };
            Self {
                me: me.clone(),
                ctx: Arc::downgrade(ctx),
                codes,
                control: Control::new(ControlOptions {
                    on_state: Arc::new(on_state),
                    typed: Arc::new(move || typed.all()),
                    ..options
                }),
                attended,
                keys,
                held: Mutex::default(),
                is_free_asked: AtomicBool::new(false),
                is_on: Mutex::new(Some(true)),
                now: Mutex::default(),
                pill_wait,
                pill: watch::Sender::new(PillNews { is_up: false, at: Instant::now() }),
                is_pill_watched: AtomicBool::new(false),
                lost_pills: AtomicU64::new(0),
                log: Arc::new(StepLog::new(&ctx.data_dir)),
                to_write: Mutex::default(),
                entries: Mutex::default(),
                telling: Mutex::default(),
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
        ctx.lifecycle.wind_down.register(
            crate::lifecycle::wind_down::phase::STOP_SERVICES,
            "computer control",
            Duration::from_secs(1),
            move || async move {
                *me.is_on.lock() = None;
                me.control.set_on(false);
            },
        );
        service
    }

    /// The pause of the agents ends the control, and so does the setting.
    fn follow_state(&self, state: &Value) {
        let is_on = is_on(state) && !model::paused(state);
        // Held until it is told, so that an older state never comes after a newer one.
        let mut told = self.is_on.lock();
        if told.as_mut().is_some_and(|told| std::mem::replace(told, is_on) != is_on) {
            self.control.set_on(is_on);
        }
        drop(told);
        if self.log.set_kept(self::is_on(state)) {
            let log = self.log.clone();
            tauri::async_runtime::spawn_blocking(move || log.clear());
        }
        let entries = entries_of(state);
        let is_gone = std::mem::replace(&mut *self.entries.lock(), entries.clone()).iter().any(|id| !entries.contains(id));
        if is_gone && let Some(me) = self.me.upgrade() {
            tauri::async_runtime::spawn_blocking(move || me.tidy());
        }
    }

    /// Takes away the steps that nothing leads to: the project is gone, or newer entries pushed theirs out.
    fn tidy(&self) {
        self.log.keep_only(|| {
            // In this order: a control that is over has its entry before it leaves `telling`.
            let mut ids: HashSet<String> = {
                let now = self.now.lock();
                now.runs.values().map(|run| run.id.clone()).chain(now.telling.iter().cloned()).collect()
            };
            ids.extend(self.ctx.upgrade().map(|ctx| entries_of(&ctx.state.get())).unwrap_or_default());
            ids
        });
    }

    /// One action of an agent. While one about a program runs the stop key is ours and the pill is on the screen, or nothing
    /// happens at all. With it comes whether something that an agent typed is hidden in what came back ([`Codes::out_of`]).
    pub async fn run(
        &self,
        actor: &Actor,
        action: Action,
        ask: &dyn Ask,
        cancel: &CancellationToken,
    ) -> Result<(Outcome, bool), Refused> {
        let is_paused = || self.ctx.upgrade().is_none_or(|ctx| model::paused(&ctx.state.get()));
        if is_paused() {
            return Err(Refused::Paused { was_sent: false });
        }
        if !actor.attended {
            return Err(Refused::Control(ControlError::Unattended));
        }
        let (basis, ticket) = self.stand(&actor.id)?;
        let lost_pills = self.lost_pills.load(SeqCst);
        let busy = match action.target() {
            Some(_) if cfg!(windows) => {
                if self.control.is_stopped(&actor.id) {
                    return Err(Refused::Control(ControlError::Stopped));
                }
                let busy = self.hold(actor).ok_or(Refused::NoKey)?;
                self.wait_for_pill(cancel).await?;
                // That took a while.
                if !self.attended.runs(&basis) {
                    return Err(Refused::NoTurn);
                }
                Some(busy)
            }
            _ => None,
        };
        let done = self.control.run(actor, ticket, action, ask, cancel).await;
        // Before anything of it goes on: to the agent, to the chat, to the log of a cell.
        let done = match done {
            Ok(outcome) => Ok(self.codes.out_of(outcome)),
            Err(ControlError::MayHaveHappened { step, why }) => {
                Err(ControlError::MayHaveHappened { step: Box::new(self.codes.clean(*step)), why })
            }
            Err(why) => Err(why),
        };
        match &done {
            Ok((outcome, _)) => self.write_down(&actor.id, &outcome.step, outcome.picture.as_ref()),
            Err(ControlError::MayHaveHappened { step, .. }) => {
                self.write_down(&actor.id, step, None);
                self.tell_chat(&actor.id, step);
            }
            Err(_) => {}
        }
        drop(busy);
        done.map_err(|why| match why {
            ControlError::Off if is_paused() => Refused::Paused { was_sent: false },
            ControlError::MayHaveHappened { why: Some(why), .. } if *why == ControlError::Off && is_paused() => {
                Refused::Paused { was_sent: true }
            }
            ControlError::Cancelled if self.lost_pills.load(SeqCst) != lost_pills => Refused::NoPill,
            why => Refused::Control(why),
        })
    }

    /// What a call of `actor` stands on: the turns that make the user be there, and its ticket. What was allowed in other turns
    /// is gone, and a turn that ends from here on takes the call with it.
    fn stand(&self, actor: &str) -> Result<(Basis, Ticket), Refused> {
        let basis = self.attended.stand(self, actor).map_err(|why| match why {
            Watched::Yes | Watched::No => Refused::Control(ControlError::Unattended),
            Watched::Stopped => Refused::Control(ControlError::Stopped),
            Watched::NoTurn => Refused::NoTurn,
        })?;
        let ticket = self.control.ticket(actor);
        // Whatever of them ended before the ticket is seen here, and everything later voids it.
        if self.attended.runs(&basis) { Ok((basis, ticket)) } else { Err(Refused::NoTurn) }
    }

    // ---- the pill ----

    /// What the desktop shows right now, told with every look of it: whether the user can see the pill and its button.
    #[cfg_attr(not(windows), allow(dead_code, reason = "the pill of the desktop tells it, Windows only"))]
    pub fn pill_is(&self, is_up: bool) {
        self.pill.send_replace(PillNews { is_up, at: Instant::now() });
    }

    fn is_pill_up(&self) -> bool {
        let news = *self.pill.borrow();
        news.is_up && news.at.elapsed() < PILL_NEWS
    }

    /// Nothing is asked and nothing is done before the user can see it.
    async fn wait_for_pill(&self, cancel: &CancellationToken) -> Result<(), Refused> {
        let Some(wait) = self.pill_wait else { return Ok(()) };
        let mut news = self.pill.subscribe();
        let is_up = async {
            while !self.is_pill_up() {
                if news.changed().await.is_err() {
                    return false;
                }
            }
            true
        };
        let is_up = tokio::select! {
            biased;
            () = cancel.cancelled() => return Err(Refused::Control(ControlError::Cancelled)),
            is_up = tokio::time::timeout(wait, is_up) => is_up == Ok(true),
        };
        if !is_up {
            return Err(Refused::NoPill);
        }
        self.look_after_pill();
        Ok(())
    }

    /// While a program is used or about to be, somebody looks whether the pill is still there; without it the control ends.
    fn look_after_pill(&self) {
        if self.is_pill_watched.swap(true, SeqCst) {
            return;
        }
        let me = self.me.clone();
        tauri::async_runtime::spawn(async move {
            let mut gone_since = None;
            loop {
                tokio::time::sleep(PILL_GONE / 10).await;
                let Some(me) = me.upgrade() else { return };
                let mut actors: HashSet<String> = me.now.lock().busy.iter().map(|(actor, _)| actor.clone()).collect();
                actors.extend(me.control.state().map(|state| state.actor));
                if actors.is_empty() {
                    me.is_pill_watched.store(false, SeqCst);
                    // Somebody may have come between the two.
                    let is_idle = me.now.lock().busy.is_empty();
                    if is_idle || me.is_pill_watched.swap(true, SeqCst) {
                        return;
                    }
                    continue;
                }
                if me.is_pill_up() {
                    gone_since = None;
                } else if gone_since.get_or_insert_with(Instant::now).elapsed() >= PILL_GONE {
                    me.lost_pills.fetch_add(1, SeqCst);
                    actors.iter().for_each(|actor| me.control.withdraw(actor));
                    gone_since = None;
                }
            }
        });
    }

    /// `actor` is at a program from now on, or about to be, and the desktop says so.
    fn hold(&self, actor: &Actor) -> Option<Busy<'_>> {
        let call = (actor.id.clone(), actor.name.clone());
        let is_held = {
            let mut held = self.held.lock();
            if held.is_none() {
                let me = self.me.clone();
                // On the thread of the key: whatever the app does right now, this happens at once.
                *held = self.keys.hold(Arc::new(move || _ = me.upgrade().map(|me| me.stop())));
            }
            let mut now = self.now.lock();
            now.key = held.as_ref().map(|held| held.key);
            if held.is_some() {
                now.busy.push(call.clone());
                now.stopped_until = 0;
            }
            held.is_some()
        };
        self.free_key_if_asked();
        is_held.then(|| {
            self.tell_desk();
            Busy { service: self, call }
        })
    }

    /// The key goes back once nobody uses a program or waits to. Never waits: the thread of the key comes here too, and who
    /// has the lock may wait for that thread.
    fn free_key(&self) {
        self.is_free_asked.store(true, SeqCst);
        self.free_key_if_asked();
    }

    fn free_key_if_asked(&self) {
        while self.is_free_asked.load(SeqCst) {
            let Some(mut held) = self.held.try_lock() else { return };
            self.is_free_asked.store(false, SeqCst);
            let mut now = self.now.lock();
            if now.busy.is_empty() && self.control.state().is_none() {
                now.key = None;
                drop(now);
                *held = None;
            }
        }
    }

    /// The key, and the button of the pill: whoever uses a program or waits to is stopped, and its consents are gone.
    pub fn stop(&self) {
        let busy: HashSet<String> = self.now.lock().busy.iter().map(|(actor, _)| actor.clone()).collect();
        let is_shown = !busy.is_empty() || self.control.state().is_some() || !self.control.asking().is_empty();
        let says_goodbye = || self.now.lock().stopped_until = unimux_core::time::now_ms() + GOODBYE_MS;
        // Before anything ends, or the pill would go for a moment.
        if is_shown {
            says_goodbye();
        }
        // First and always: who has a consent may be next, also when nobody uses a program right now. The user means everybody.
        let was_there = self.control.stop();
        busy.iter().for_each(|actor| self.control.stop_actor(actor));
        if was_there && !is_shown {
            says_goodbye();
        }
        if was_there || is_shown {
            self.tell_desk();
        }
    }

    fn heard(&self, state: ControlState) {
        let is_over = state.phase == Phase::Ended;
        // A chat keeps its own steps; those of a cell are written here, from the moment it has the control.
        if state.phase == Phase::Acts && thread_of(&state.actor).is_none() {
            self.begin_run(&state.actor);
        }
        let ended = is_over.then(|| {
            let mut now = self.now.lock();
            // Its last call may still have something to write down.
            let is_busy = now.is_busy(&state.actor);
            match now.runs.get_mut(&state.actor) {
                Some(run) if is_busy => {
                    run.is_over = true;
                    None
                }
                _ => now.end_run(&state.actor),
            }
        });
        let ended = ended.flatten();
        if is_over {
            self.free_key();
        }
        if let Some(run) = ended {
            self.tell_activity(run);
        }
        self.tell_desk();
    }

    fn tell_desk(&self) {
        if let Some(ctx) = self.ctx.upgrade() {
            ctx.desk.control_changed();
        }
    }

    /// What is true right now, and not what was said last: who uses a program, or else who waits for the user, or else who is about
    /// to use one. While a call about a program runs there is always a pill, as nothing happens without one.
    pub fn pill(&self, at: i64) -> Option<Pill> {
        let now = self.now.lock();
        let (holder, mut asking) = (self.control.state(), self.control.asking());
        asking.retain(|asked| holder.as_ref().is_none_or(|holder| holder.actor == asked.actor));
        if let Some(ControlState { actor, actor_name: name, .. }) = asking.into_iter().next() {
            return Some(Pill::Asks { actor, name });
        }
        if let Some(ControlState { actor, actor_name: name, program, .. }) = holder {
            return Some(Pill::Uses { actor, name, program, key: now.key });
        }
        if at < now.stopped_until {
            return Some(Pill::Stopped { until: now.stopped_until });
        }
        let (actor, name) = now.busy.first().cloned()?;
        Some(Pill::Begins { actor, name, key: now.key })
    }

    fn begin_run(&self, cell: &str) {
        if let Some(run) = self.now.lock().runs.get_mut(cell) {
            run.is_over = false;
            return;
        }
        let state = self.ctx.upgrade().map(|ctx| ctx.state.get());
        let project = state.and_then(|state| Some(model::id(&model::find(&state, cell)?.0).to_string()));
        let run = Run {
            id: uuid::Uuid::new_v4().to_string(),
            cell: cell.to_string(),
            project,
            programs: Vec::new(),
            steps: 0,
            is_over: false,
        };
        self.log.begin(&run.id);
        self.now.lock().runs.entry(cell.to_string()).or_insert(run);
    }

    fn write_down(&self, actor: &str, step: &Step, picture: Option<&Picture>) {
        if thread_of(actor).is_some() || matches!(step.kind, StepKind::Programs | StepKind::Done) {
            return;
        }
        self.begin_run_if_none(actor);
        {
            let mut now = self.now.lock();
            let Some(run) = now.runs.get_mut(actor) else { return };
            run.steps += 1;
            if let Some(program) = &step.program {
                match run.programs.iter_mut().find(|(name, _)| name == program) {
                    Some((_, steps)) => *steps += 1,
                    None => run.programs.push((program.clone(), 1)),
                }
            }
            let written =
                Written { run: run.clone(), at: unimux_core::time::now_ms(), step: step.clone(), picture: picture.cloned() };
            // While the control still runs, so before whoever ends it writes the last entry.
            self.to_write.lock().push_back(written);
        }
        let me = self.me.clone();
        tauri::async_runtime::spawn_blocking(move || {
            if let Some(me) = me.upgrade() {
                me.write_steps(&me.telling.lock());
            }
        });
    }

    /// Writes the steps that wait, each and then its entry.
    fn write_steps(&self, _alone: &MutexGuard<'_, ()>) {
        let Some(ctx) = self.ctx.upgrade() else { return };
        loop {
            let Some(Written { run, at, step, picture }) = self.to_write.lock().pop_front() else { return };
            if let Err(e) = self.log.add(&run.id, run.steps, at, &step, picture.as_ref()) {
                ctx.crash.warn(&format!("control: a step was not written down: {e}"));
            }
            // With every step: unimux may end at any moment, and without an entry nothing leads to the steps.
            crate::mcp_app::activity::record_control(&ctx.state, &run);
        }
    }

    /// An act went out and nobody knows whether it happened. The answer to the agent says so, but a chat that was stopped shows
    /// none: the user hears it by itself.
    fn tell_chat(&self, actor: &str, step: &Step) {
        let chat = self.ctx.upgrade().and_then(|ctx| crate::chat_wiring::chat_if_running(&ctx));
        let (Some(thread), Some(chat)) = (thread_of(actor), chat) else { return };
        // The words of `src/shared/control.ts`.
        let key = match step.kind {
            StepKind::Pressed => "Kliknięto w programie „{program}”, nie wiadomo, czy zadziałało",
            StepKind::Typed => "Wysłano tekst do programu „{program}”, nie wiadomo, czy dotarł",
            _ => "Użyto programu „{program}”, nie wiadomo, czy zadziałało",
        };
        let params = [("program".to_string(), step.program.clone().unwrap_or_default())].into();
        chat.post_notice(&ThreadId(thread.to_string()), NoticeLevel::Warning, key, params);
    }

    fn begin_run_if_none(&self, cell: &str) {
        if !self.now.lock().runs.contains_key(cell) {
            self.begin_run(cell);
        }
    }

    fn tell_activity(&self, run: Run) {
        let me = self.me.clone();
        // Who ended the control must not wait for the state or the disk.
        tauri::async_runtime::spawn_blocking(move || {
            let Some(me) = me.upgrade() else { return };
            let ctx = me.ctx.upgrade();
            {
                let alone = me.telling.lock();
                me.write_steps(&alone);
                if let Some(ctx) = ctx.as_ref().filter(|_| run.steps > 0) {
                    crate::mcp_app::activity::record_control(&ctx.state, &run);
                }
            }
            me.now.lock().telling.remove(&run.id);
            // Without an entry, or when it went again already, nothing leads to its steps.
            if !ctx.is_some_and(|ctx| entries_of(&ctx.state.get()).contains(&run.id)) {
                me.log.forget(&run.id);
            }
            me.log.prune(SystemTime::now());
        });
    }

    /// The steps of a control of a cell ([`ACTIVITY`]).
    pub fn steps(&self, run: &str) -> Vec<Value> {
        self.log.read(run)
    }

    /// What Settings say about it: `ready`, or why not.
    pub fn status(&self) -> &'static str {
        if !cfg!(windows) {
            return "windows";
        }
        if self.ctx.upgrade().is_some_and(|ctx| model::paused(&ctx.state.get())) {
            return "paused";
        }
        let is_free = {
            let held = self.held.lock();
            // Only a try tells whether a key is free; it goes back at once.
            held.is_some() || self.keys.hold(Arc::new(|| {})).is_some()
        };
        self.free_key_if_asked();
        if is_free { "ready" } else { "keys" }
    }
}

/// Its consents, stops and refusals are the ones of [`Control`].
impl Follower for ControlService {
    fn nos(&self) -> u64 {
        self.control.nos()
    }
    fn is_stopped(&self, actor: &str) -> bool {
        self.control.is_stopped(actor)
    }
    fn stands_on(&self, actor: &str, chain: Vec<String>) {
        self.control.stands_on(actor, chain);
    }
    fn turn_began(&self, actor: &str, written: u64) {
        self.control.turn_began(actor, written);
    }
    fn withdraw(&self, actor: &str) {
        self.control.withdraw(actor);
    }
    fn turn_ended(&self, actor: &str) {
        self.control.turn_ended(actor);
    }
    fn stop_actor(&self, actor: &str) {
        self.control.stop_actor(actor);
    }
    fn stop_chat(&self, actor: &str) {
        self.control.stop_chat(actor);
    }
    fn closed(&self, actor: &str) {
        self.control.closed(actor);
    }
}

/// The entries of the activity that lead to the steps of a control. An entry is seen only with its project.
fn entries_of(state: &Value) -> HashSet<String> {
    let projects: HashSet<&str> = model::list(state, "projects").iter().filter_map(|project| project["id"].as_str()).collect();
    let events = model::list(&state["automation"], "events").iter();
    let ours =
        events.filter(|event| event["action"] == ACTIVITY && event["projectId"].as_str().is_some_and(|id| projects.contains(id)));
    ours.filter_map(|event| event["id"].as_str().map(String::from)).collect()
}

/// `settings.computerControl`: absent means on.
pub fn is_on(state: &Value) -> bool {
    state["settings"]["computerControl"] != false
}

/// A call about a program, until it is over or dropped.
struct Busy<'a> {
    service: &'a ControlService,
    call: (String, String),
}

impl Drop for Busy<'_> {
    fn drop(&mut self) {
        let over = {
            let mut now = self.service.now.lock();
            if let Some(at) = now.busy.iter().position(|call| *call == self.call) {
                now.busy.remove(at);
            }
            let actor = &self.call.0;
            let is_over = !now.is_busy(actor) && now.runs.get(actor).is_some_and(|run| run.is_over);
            is_over.then(|| now.end_run(actor)).flatten()
        };
        if let Some(run) = over {
            self.service.tell_activity(run);
        }
        self.service.free_key();
        self.service.tell_desk();
    }
}

/// What `control:status` answers.
pub fn status(ctx: &AppContext) -> Value {
    json!(of(ctx).map(|service| service.status()))
}

#[cfg(test)]
#[path = "tests.rs"]
mod tests;
