//! An agent uses a program of this computer: what the app adds to `unimux_control`, which asks, acts and stops.
//!
//! The service is there only with the switch `computerControl`. It keeps one [`Control`] for the whole app, takes the key that
//! stops it ([`keys`]) for as long as somebody uses a program, tells the desktop what the pill says, and writes down what an
//! agent in a terminal cell did ([`log`]). It hears when a turn begins or ends, when a chat or a cell goes, when the user pauses
//! the agents, and when the setting changes. The questions and the words are in `mcp_app/computer.rs`.

pub mod keys;
pub mod log;

use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering::SeqCst};
use std::sync::{Arc, Weak};
use std::time::Duration;

use parking_lot::Mutex;
use serde_json::{Value, json};
use tokio_util::sync::CancellationToken;
use unimux_agents::hooks::HookSignal;
use unimux_chat::{ChatService, ChatThread, ThreadId, ThreadObserver, TurnEnd, TurnOrigin};
use unimux_control::{Action, Actor, Ask, Control, ControlError, ControlOptions, ControlState, Outcome, Phase, Scope, StepKind};
use unimux_core::features::FeatureId;
use unimux_mcp::approval::thread_key;
use unimux_mcp::apptools::THREAD_ACTOR_PREFIX;
use unimux_mcp::service::{PAUSED, model};

use self::keys::{Held, Keys};
use self::log::StepLog;
use crate::cells::CellReport;
use crate::context::AppContext;

/// The entry of Activity about a control in a terminal cell; its id is the name of its steps in [`StepLog`].
pub const ACTIVITY: &str = "control";
/// How long the pill says that the control was stopped.
const GOODBYE_MS: i64 = 4_000;

const NO_KEY: &str = "Nothing was done: other programs use every key that would stop the control (Ctrl+Alt+Esc, Ctrl+Alt+Shift+Esc, \
Ctrl+Alt+End), so it does not start. Tell the user.";
const NO_TURN: &str = "Nothing was done: programs of the computer are used only while a turn of this chat runs.";

/// Why an action did not happen.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Refused {
    Control(ControlError),
    /// The user paused the agents.
    Paused,
    /// Nothing could stop it.
    NoKey,
    /// The turn of the chat is over: nobody sees what still runs of it.
    NoTurn,
}

impl Refused {
    pub fn for_agent(&self) -> String {
        match self {
            Self::Control(why) => why.for_agent(),
            Self::Paused => PAUSED.into(),
            Self::NoKey => NO_KEY.into(),
            Self::NoTurn => NO_TURN.into(),
        }
    }
}

/// What the pill on the desktop says.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Pill {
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
struct Run {
    id: String,
    steps: u32,
}

#[derive(Default)]
struct Now {
    /// What was said last of a control that is not over.
    state: Option<ControlState>,
    stopped_until: i64,
    /// The name of the stop key while it is ours.
    key: Option<&'static str>,
    /// Calls about a program that run, by chat or cell.
    busy: HashMap<String, u32>,
    /// The chats whose turn runs, and who began it.
    turns: HashMap<String, TurnOrigin>,
    runs: HashMap<String, Run>,
    /// The cells that work, as their windows say.
    working: HashSet<String>,
}

pub struct ControlService {
    me: Weak<Self>,
    ctx: Weak<AppContext>,
    pub control: Control,
    keys: Arc<dyn Keys>,
    /// The stop key while it is ours.
    held: Mutex<Option<Held>>,
    /// Somebody wants the key back while another one has the lock: who has it looks again.
    is_free_asked: AtomicBool,
    /// What the control was told last; `None` before that and once unimux ends.
    is_on: Mutex<Option<bool>>,
    now: Mutex<Now>,
    log: StepLog,
}

/// What a test puts in place of the system.
pub struct Parts {
    pub options: ControlOptions,
    pub keys: Arc<dyn Keys>,
}

impl Parts {
    fn of(ctx: &AppContext) -> Self {
        let program = std::env::current_exe().unwrap_or_default();
        let options = ControlOptions::new(program, Scope::of(&ctx.overrides), |_| {});
        // A run off the screen shares the keyboard with the person at the computer.
        #[cfg(windows)]
        if !ctx.overrides.offscreen && !cfg!(test) {
            return Self { options, keys: Arc::new(keys::SystemKeys::default()) };
        }
        Self { options, keys: Arc::new(keys::NoKeys) }
    }
}

/// The service of this run; `None` while the feature is switched off.
pub fn of(ctx: &AppContext) -> Option<Arc<ControlService>> {
    ctx.control.get().cloned()
}

/// Makes the service of this run, when the feature is switched on.
pub fn start(ctx: &Arc<AppContext>) {
    if ctx.features.on(FeatureId::ComputerControl) {
        ControlService::install(ctx, Parts::of(ctx));
    }
}

impl ControlService {
    pub fn install(ctx: &Arc<AppContext>, parts: Parts) -> Arc<Self> {
        ctx.control.get_or_init(|| Self::new(ctx, parts)).clone()
    }

    fn new(ctx: &Arc<AppContext>, Parts { options, keys }: Parts) -> Arc<Self> {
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
                control: Control::new(ControlOptions { on_state: Arc::new(on_state), ..options }),
                keys,
                held: Mutex::default(),
                is_free_asked: AtomicBool::new(false),
                is_on: Mutex::new(Some(true)),
                now: Mutex::default(),
                log: StepLog::new(&ctx.data_dir),
            }
        });
        service.follow_state(&ctx.state.get());
        let me = Arc::downgrade(&service);
        ctx.state.on_change(move |change| {
            if let Some(me) = me.upgrade() {
                me.follow_state(&change.snapshot.state);
            }
        });
        service.follow_cells(ctx);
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
    }

    fn follow_cells(self: &Arc<Self>, ctx: &AppContext) {
        let closed = |me: &Weak<Self>| {
            let me = me.clone();
            move |cell: &str| {
                if let Some(me) = me.upgrade() {
                    me.closed(cell);
                }
            }
        };
        let me = Arc::downgrade(self);
        ctx.cells.on_revoke("control", closed(&me));
        ctx.cells.on_forget("control", closed(&me));
        let of_cell = me.clone();
        ctx.cells.on_runtime("control", move |report| {
            if let Some(me) = of_cell.upgrade() {
                me.cell_is(report);
            }
        });
        ctx.hooks.observe(move |signal| {
            if let Some(me) = me.upgrade() {
                me.hears(signal);
            }
        });
    }

    /// What the CLI of a cell says itself.
    fn hears(&self, signal: &HookSignal) {
        match signal {
            HookSignal::Hook { cell, event, .. } if event == "prompt" => self.control.turn_began(cell),
            HookSignal::Hook { cell, event, .. } if event == "stop" || event == "fail" => self.control.turn_ended(cell),
            // Codex tells only the end: what comes next is another turn.
            HookSignal::Codex { cell, .. } => {
                self.control.turn_ended(cell);
                self.control.turn_began(cell);
            }
            HookSignal::CliExit { cell, .. } => self.closed(cell),
            _ => {}
        }
    }

    /// What the window of a cell sees: the only sign of a turn in a CLI without hooks. A cell that asks or waits is still in
    /// its turn, so only work after rest begins one.
    fn cell_is(&self, report: &CellReport) {
        if report.status == "exited" || report.cli_ended {
            self.now.lock().working.remove(&report.cell);
            return self.closed(&report.cell);
        }
        let is_new = {
            let mut now = self.now.lock();
            match report.status.as_str() {
                "idle" => {
                    now.working.remove(&report.cell);
                    false
                }
                "working" => now.working.insert(report.cell.clone()),
                _ => false,
            }
        };
        if is_new && !report.hooked {
            self.control.turn_began(&report.cell);
        }
    }

    /// One action of an agent. While one about a program runs the stop key is ours, or nothing happens at all.
    pub async fn run(
        &self,
        actor: &Actor,
        action: Action,
        ask: &dyn Ask,
        cancel: &CancellationToken,
    ) -> Result<Outcome, Refused> {
        let is_paused = || self.ctx.upgrade().is_none_or(|ctx| model::paused(&ctx.state.get()));
        if is_paused() {
            return Err(Refused::Paused);
        }
        let _busy = match action.target() {
            Some(_) if cfg!(windows) => {
                // Asked before the key: what is refused anyway takes none.
                if !actor.attended {
                    return Err(Refused::Control(ControlError::Unattended));
                }
                if !self.is_in_turn(&actor.id) {
                    return Err(Refused::NoTurn);
                }
                Some(self.hold(&actor.id).ok_or(Refused::NoKey)?)
            }
            _ => None,
        };
        match self.control.run(actor, action, ask, cancel).await {
            Ok(outcome) => {
                self.write_down(&actor.id, &outcome);
                Ok(outcome)
            }
            Err(ControlError::Off) if is_paused() => Err(Refused::Paused),
            Err(why) => Err(Refused::Control(why)),
        }
    }

    /// Of a cell only its CLI knows, and not every one tells.
    fn is_in_turn(&self, actor: &str) -> bool {
        !actor.starts_with(THREAD_ACTOR_PREFIX) || self.now.lock().turns.contains_key(actor)
    }

    /// Who began the turn that runs in a chat.
    pub fn origin_of(&self, thread: &str) -> Option<TurnOrigin> {
        self.now.lock().turns.get(&thread_key(thread)).copied()
    }

    fn hold(&self, actor: &str) -> Option<Busy<'_>> {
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
                *now.busy.entry(actor.to_string()).or_default() += 1;
            }
            held.is_some()
        };
        self.free_key_if_asked();
        is_held.then(|| Busy { service: self, actor: actor.to_string() })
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
        let mut actors: HashSet<String> = self.control.state().into_iter().map(|state| state.actor).collect();
        {
            let mut now = self.now.lock();
            actors.extend(now.busy.keys().cloned());
            actors.extend(now.state.take().map(|state| state.actor));
            if actors.is_empty() {
                return;
            }
            now.stopped_until = unimux_core::time::now_ms() + GOODBYE_MS;
        }
        for actor in &actors {
            self.control.stop_actor(actor);
        }
        self.tell_desk();
    }

    fn heard(&self, state: ControlState) {
        let is_over = state.phase == Phase::Ended;
        let ended = {
            let mut now = self.now.lock();
            if !is_over {
                now.state = Some(state.clone());
                now.stopped_until = 0;
                None
            } else {
                now.state.take_if(|last| last.actor == state.actor);
                now.runs.remove(&state.actor)
            }
        };
        if is_over {
            // Another one may still use a program.
            if let Some(other) = self.control.state() {
                self.now.lock().state.get_or_insert(other);
            }
            self.free_key();
        }
        if let Some(run) = ended {
            self.tell_activity(&state, run);
        }
        self.tell_desk();
    }

    fn tell_desk(&self) {
        if let Some(ctx) = self.ctx.upgrade() {
            ctx.desk.control_changed();
        }
    }

    pub fn pill(&self, at: i64) -> Option<Pill> {
        let now = self.now.lock();
        match &now.state {
            Some(ControlState { phase: Phase::Asks, actor, actor_name, .. }) => {
                Some(Pill::Asks { actor: actor.clone(), name: actor_name.clone() })
            }
            Some(ControlState { actor, actor_name, program, .. }) => {
                Some(Pill::Uses { actor: actor.clone(), name: actor_name.clone(), program: program.clone(), key: now.key })
            }
            None => (at < now.stopped_until).then_some(Pill::Stopped { until: now.stopped_until }),
        }
    }

    /// A chat keeps its own steps; those of a cell are written here.
    fn write_down(&self, actor: &str, outcome: &Outcome) {
        if actor.starts_with(THREAD_ACTOR_PREFIX) || matches!(outcome.step.kind, StepKind::Programs | StepKind::Done) {
            return;
        }
        let (id, count) = {
            let mut now = self.now.lock();
            let run = now.runs.entry(actor.to_string()).or_insert_with(|| Run { id: uuid::Uuid::new_v4().to_string(), steps: 0 });
            run.steps += 1;
            (run.id.clone(), run.steps)
        };
        let (me, step, picture) = (self.me.clone(), outcome.step.clone(), outcome.picture.clone());
        tauri::async_runtime::spawn_blocking(move || {
            let Some(me) = me.upgrade() else { return };
            if let Err(e) = me.log.add(&id, count, unimux_core::time::now_ms(), &step, picture.as_ref())
                && let Some(ctx) = me.ctx.upgrade()
            {
                ctx.crash.warn(&format!("control: a step was not written down: {e}"));
            }
        });
    }

    fn tell_activity(&self, state: &ControlState, run: Run) {
        let (me, cell, program) = (self.me.clone(), state.actor.clone(), state.program.clone());
        // Who ended the control must not wait for the state or the disk.
        tauri::async_runtime::spawn_blocking(move || {
            let Some(me) = me.upgrade() else { return };
            if let Some(ctx) = me.ctx.upgrade() {
                crate::mcp_app::activity::record_control(&ctx.state, &cell, &run.id, &program, run.steps);
            }
            me.log.prune(std::time::SystemTime::now());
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

    /// The chat or the cell is gone, or its agent: its consents too.
    pub fn closed(&self, actor: &str) {
        self.control.closed(actor);
    }

    /// Hears the turns of the chats.
    pub fn follow_chats(self: &Arc<Self>, chat: &Arc<ChatService>) {
        chat.observe(Arc::new(Turns(Arc::downgrade(self))));
        let me = Arc::downgrade(self);
        chat.on_threads(Arc::new(move |upserts, removed| {
            let Some(me) = me.upgrade() else { return };
            let archived = upserts.iter().filter(|thread| thread.archived).map(|thread| &thread.id.0);
            for thread in archived.chain(removed) {
                let actor = thread_key(thread);
                me.now.lock().turns.remove(&actor);
                me.closed(&actor);
            }
        }));
    }
}

/// `settings.computerControl`: absent means on.
pub fn is_on(state: &Value) -> bool {
    state["settings"]["computerControl"] != false
}

/// A call about a program, until it is over or dropped.
struct Busy<'a> {
    service: &'a ControlService,
    actor: String,
}

impl Drop for Busy<'_> {
    fn drop(&mut self) {
        {
            let mut now = self.service.now.lock();
            if let Some(count) = now.busy.get_mut(&self.actor) {
                *count -= 1;
                if *count == 0 {
                    now.busy.remove(&self.actor);
                }
            }
        }
        self.service.free_key();
    }
}

struct Turns(Weak<ControlService>);

impl ThreadObserver for Turns {
    fn turn_started(&self, thread: &ThreadId, origin: TurnOrigin, _text: &str) {
        let Some(me) = self.0.upgrade() else { return };
        let actor = thread_key(&thread.0);
        me.now.lock().turns.insert(actor.clone(), origin);
        // Only the user takes back a stop or a no.
        if matches!(origin, TurnOrigin::User | TurnOrigin::Queue) {
            me.control.turn_began(&actor);
        }
    }

    fn message_joined(&self, thread: &ThreadId, _text: &str) {
        if let Some(me) = self.0.upgrade() {
            me.control.turn_began(&thread_key(&thread.0));
        }
    }

    fn turn_ended(&self, end: &TurnEnd) {
        let Some(me) = self.0.upgrade() else { return };
        let actor = thread_key(&end.thread.id.0);
        me.now.lock().turns.remove(&actor);
        me.control.turn_ended(&actor);
    }

    fn status_changed(&self, _thread: &ChatThread) {}
}

/// What `control:status` answers.
pub fn status(ctx: &AppContext) -> Value {
    json!(of(ctx).map(|service| service.status()))
}

#[cfg(test)]
#[path = "tests.rs"]
mod tests;
