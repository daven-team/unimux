//! An agent uses a program of this computer: what the app adds to `unimux_control`, which asks, acts and stops.
//!
//! The service is there only with the switch `computerControl`. It keeps one [`Control`] for the whole app, takes the key that
//! stops it ([`keys`]) for as long as somebody uses a program, tells the desktop what the pill says, and writes down what an
//! agent in a terminal cell did ([`log`]). It hears when a turn begins or ends, when a chat or a cell goes, when the user pauses
//! the agents, and when the setting changes. The questions and the words are in `mcp_app/computer.rs`.
//!
//! Three things have to be there before a program is touched, and while it is used: a turn the user watches ([`turns`]), a key
//! that stops it, and the pill, drawn on the screen ([`ControlService::pill_is`]). Without one of them nothing starts.

pub mod codes;
pub mod keys;
pub mod log;
pub mod turns;

use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering::SeqCst};
use std::sync::{Arc, Weak};
use std::time::{Duration, Instant, SystemTime};

use parking_lot::{Mutex, MutexGuard};
use serde_json::{Value, json};
use tokio::sync::watch;
use tokio_util::sync::CancellationToken;
use unimux_agents::hooks::HookSignal;
use unimux_chat::{AutomationOrigin, ChatService, ChatThread, NoticeLevel, ThreadId, ThreadObserver, TurnEnd, TurnOrigin};
use unimux_control::{
    Action, Actor, Ask, Control, ControlError, ControlOptions, ControlState, Outcome, Phase, Picture, Scope, Step, StepKind,
    Ticket,
};
use unimux_core::features::FeatureId;
use unimux_mcp::approval::{thread_key, thread_of};
use unimux_mcp::service::{PAUSED, model};

pub use self::codes::Codes;
use self::keys::{Held, Keys};
use self::log::StepLog;
use self::turns::{Cells, Turn};
use crate::cells::CellReport;
use crate::commands::pty::CellEvent;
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
/// So many agents may stand between the user and the one that uses a program.
const MAX_CHAIN: usize = 8;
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

/// Whether the user is there for what an agent does.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Watched {
    Yes,
    /// Nobody, or nobody can tell.
    No,
    /// No turn runs.
    NoTurn,
    /// The user stopped an agent that this one works for.
    Stopped,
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
    /// The chats whose turn runs.
    turns: HashMap<String, Turn>,
    /// The number of the turn that began last in any chat.
    last_turn: u64,
    /// The turns that made the user be there for each agent when it did something last ([`ControlService::watched`]): what it
    /// was allowed holds as long as every one of them runs.
    basis: HashMap<String, Basis>,
    /// The chats whose next turn unimux begins by itself.
    alone: HashSet<String>,
    /// What the user had stopped and refused in a chat when they wrote to it last ([`Control::nos`]).
    written: HashMap<String, u64>,
    cells: Cells,
    runs: HashMap<String, Run>,
    /// The ones that are over and get their entry in the activity right now.
    telling: HashSet<String>,
}

/// The turns between an agent and the user, its own first, each by its chat or cell and its number.
type Basis = Vec<(String, u64)>;

impl Now {
    /// Whether all of these turns still run.
    fn runs(&self, basis: &Basis) -> bool {
        basis.iter().all(|(actor, number)| match thread_of(actor) {
            Some(_) => self.turns.get(actor).is_some_and(|turn| turn.number == *number),
            None => self.cells.number(actor) == *number,
        })
    }

    /// Whether a call of `actor` about a program runs.
    fn is_busy(&self, actor: &str) -> bool {
        self.busy.iter().any(|(at, _)| at == actor)
    }

    /// The agents that work for `actor` in the turn that runs there.
    fn helpers_of(&self, actor: &str) -> Vec<String> {
        let leans = |basis: &Basis| basis.iter().skip(1).any(|(at, _)| at == actor);
        self.basis.iter().filter(|(_, basis)| leans(basis)).map(|(helper, _)| helper.clone()).collect()
    }

    /// The control of a cell is over: its entry in the activity comes next ([`ControlService::tell_activity`]).
    fn end_run(&mut self, cell: &str) -> Option<Run> {
        let run = self.runs.remove(cell)?;
        self.telling.insert(run.id.clone());
        Some(run)
    }

    /// See [`Now::written`]. Of a message from before this start nobody knows, and then nothing is stopped yet.
    fn written_to(&self, actor: &str) -> u64 {
        self.written.get(actor).copied().unwrap_or_default()
    }
}

pub struct ControlService {
    me: Weak<Self>,
    ctx: Weak<AppContext>,
    pub control: Control,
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

    fn follow_cells(self: &Arc<Self>, ctx: &AppContext) {
        let me = Arc::downgrade(self);
        let told = |tell: fn(&Self, &str)| {
            let me = me.clone();
            move |cell: &str| _ = me.upgrade().map(|me| tell(&me, cell))
        };
        ctx.cells.on_revoke("control", told(Self::cell_over));
        ctx.cells.on_forget(
            "control",
            told(|me, cell| {
                me.cell_over(cell);
                me.closed(cell);
            }),
        );
        // Only the process itself is gone when a cell is killed or started again: no CLI says so any more.
        let of_process = told(Self::cell_over);
        crate::commands::pty::host().on_cell("control", move |event| match event {
            CellEvent::Spawning { cell }
            | CellEvent::Exited { cell, .. }
            | CellEvent::SpawnFailed { cell }
            | CellEvent::Killed { cell }
            | CellEvent::Lost { cell } => of_process(cell),
            CellEvent::Started { .. } => {}
        });
        // That turn is nobody's, whatever its CLI tells later.
        ctx.cells.on_prompted("control", told(|me, cell| me.entered(cell, false)));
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
        let now = Instant::now();
        match signal {
            HookSignal::Hook { cell, event, .. } if event == "prompt" => {
                let written = self.now.lock().cells.prompted(cell, now);
                // The turn before may have been broken off: of that one nothing holds.
                self.turn_over(cell);
                // Only the user takes back a stop or a no, with what they wrote after it.
                if let Some(written) = written {
                    self.control.turn_began(cell, written);
                }
            }
            // What goes on in the background after it (`stopbg`) has nobody who watches it.
            HookSignal::Hook { cell, event, .. } if matches!(event.as_str(), "stop" | "stopbg" | "fail") => {
                self.cell_rests(cell, true);
            }
            HookSignal::Codex { cell, .. } => self.cell_rests(cell, false),
            HookSignal::CliExit { cell, .. } => self.cell_over(cell),
            _ => {}
        }
    }

    /// Something was sent to the terminal of a cell: the user wrote it and pressed Enter (`is_users`), or unimux did.
    pub fn entered(&self, cell: &str, is_users: bool) {
        if is_users {
            let nos = self.control.nos();
            let written = self.now.lock().cells.entered(cell, nos, Instant::now());
            if let Some(written) = written {
                self.control.turn_began(cell, written);
            }
            return;
        }
        let is_users = {
            let mut now = self.now.lock();
            now.cells.delivered(cell);
            now.cells.turn(cell) == Some(true)
        };
        if !is_users {
            self.turn_over(cell);
        }
    }

    /// The user pressed Esc or Ctrl+C in the terminal of a cell, or stopped the agents of a grid: the same as the stop of a chat.
    /// Where it only closed a menu, the next word of the user makes up for it.
    pub fn broken_off(&self, cell: &str) {
        if self.now.lock().cells.broken_off(cell) {
            self.control.stop_actor(cell);
            self.helpers_rest(cell);
        }
    }

    /// The CLI says that its turn is over, and `all` that it tells every prompt too.
    fn cell_rests(&self, cell: &str, all: bool) {
        self.now.lock().cells.ended(cell, all, Instant::now());
        self.turn_over(cell);
    }

    /// The CLI of a cell ended, or the cell is closed: what the user stopped stays stopped until they write.
    fn cell_over(&self, cell: &str) {
        self.now.lock().cells.gone(cell);
        self.turn_over(cell);
    }

    /// What the window of a cell sees. Work after rest is no word of the user: a CLI goes on by itself too.
    fn cell_is(&self, report: &CellReport) {
        if report.status == "exited" || report.cli_ended {
            self.cell_over(&report.cell);
        }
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
                if !self.now.lock().runs(&basis) {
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
        let mut basis = Basis::new();
        match self.watched_by(actor, &mut basis) {
            Watched::Yes => {}
            Watched::No => return Err(Refused::Control(ControlError::Unattended)),
            Watched::Stopped => return Err(Refused::Control(ControlError::Stopped)),
            Watched::NoTurn => return Err(Refused::NoTurn),
        }
        let before = self.now.lock().basis.insert(actor.to_string(), basis.clone());
        if before.is_some_and(|before| before != basis) {
            self.control.withdraw(actor);
        }
        self.control.stands_on(actor, basis.iter().map(|(at, _)| at.clone()).collect());
        let ticket = self.control.ticket(actor);
        // Whatever of them ended before the ticket is seen here, and everything later voids it.
        if self.now.lock().runs(&basis) { Ok((basis, ticket)) } else { Err(Refused::NoTurn) }
    }

    #[cfg(test)]
    #[cfg_attr(not(windows), allow(dead_code, reason = "its tests are Windows only"))]
    fn watched(&self, actor: &str) -> Watched {
        self.watched_by(actor, &mut Basis::new())
    }

    /// Whether the user is there for what `actor` does now. A helper has the turn of the agent that made it, up to the one the
    /// user talks to; nobody is there for a routine, a workflow, or an agent whose maker is gone. `basis` gets the turns that
    /// make it so.
    fn watched_by(&self, actor: &str, basis: &mut Basis) -> Watched {
        let Some(ctx) = self.ctx.upgrade() else { return Watched::No };
        let (mut at, mut seen, mut is_there) = (actor.to_string(), HashSet::new(), false);
        while seen.len() < MAX_CHAIN && seen.insert(at.clone()) {
            let is_first = at == actor;
            if !is_first && !is_there && self.control.is_stopped(&at) {
                return Watched::Stopped;
            }
            let Some(thread) = thread_of(&at) else {
                let (turn, number) = {
                    let now = self.now.lock();
                    (now.cells.turn(&at), now.cells.number(&at))
                };
                if !is_there {
                    basis.push((at.clone(), number));
                }
                return match turn {
                    _ if model::find(&ctx.state.get(), &at).is_none() => Watched::No,
                    _ if is_there => Watched::Yes,
                    Some(true) => Watched::Yes,
                    None if is_first => Watched::NoTurn,
                    _ => Watched::No,
                };
            };
            let chat = crate::chat_wiring::chat_if_running(&ctx);
            let thread = chat.and_then(|chat| chat.thread(&ThreadId(thread.to_string()))).filter(|thread| !thread.archived);
            let Some(thread) = thread else { return Watched::No };
            if matches!(thread.automation, Some(AutomationOrigin::Routine { .. } | AutomationOrigin::Workflow { .. })) {
                return Watched::No;
            }
            let turn = self.now.lock().turns.get(&at).copied();
            if let Some(turn) = turn.filter(|_| !is_there) {
                basis.push((at.clone(), turn.number));
            }
            is_there |= turn.is_some_and(|turn| turn.is_users);
            if !is_there {
                match turn.map(|turn| turn.origin) {
                    None if is_first => return Watched::NoTurn,
                    // Of the agent that made it, or of its own CLI.
                    Some(TurnOrigin::Agent) => {}
                    _ => return Watched::No,
                }
            }
            at = match thread.spawn {
                Some(spawn) => match (spawn.by_thread_id, spawn.by_cell_id) {
                    (Some(thread), _) => thread_key(&thread),
                    (None, Some(cell)) => cell,
                    (None, None) => return Watched::No,
                },
                None if is_there => return Watched::Yes,
                None => return Watched::No,
            };
        }
        Watched::No
    }

    /// The agent of a chat has a word of the user, who had said no `written` times when they wrote it. Whom it works for is told
    /// first: what the user said to one of those meanwhile is for it too.
    fn user_said(&self, actor: &str, written: u64) {
        let chat = self.ctx.upgrade().and_then(|ctx| crate::chat_wiring::chat_if_running(&ctx));
        let mut chain = vec![actor.to_string()];
        while let Some(thread) = chain.last().filter(|_| chain.len() < MAX_CHAIN).and_then(|at| thread_of(at)) {
            let spawn = chat.as_ref().and_then(|chat| chat.thread(&ThreadId(thread.to_string()))).and_then(|thread| thread.spawn);
            let maker = spawn.and_then(|spawn| spawn.by_thread_id.map(|id| thread_key(&id)).or(spawn.by_cell_id));
            let Some(maker) = maker.filter(|maker| !chain.contains(maker)) else { break };
            chain.push(maker);
        }
        self.control.stands_on(actor, chain);
        self.control.turn_began(actor, written);
    }

    /// The turn of `actor` is over, also when the next one began already: what the user allowed in it is gone, for the agent and
    /// for the ones that work for it.
    fn turn_over(&self, actor: &str) {
        self.control.withdraw(actor);
        self.helpers_rest(actor);
    }

    /// The agents that work for `actor` have nobody any more.
    fn helpers_rest(&self, actor: &str) {
        let helpers = self.now.lock().helpers_of(actor);
        helpers.iter().for_each(|helper| self.control.withdraw(helper));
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

    /// The chat or the cell is gone for good, with all there is about it.
    fn closed(&self, actor: &str) {
        {
            let mut now = self.now.lock();
            now.written.remove(actor);
            now.alone.remove(actor);
            now.basis.remove(actor);
            now.cells.forget(actor);
        }
        self.control.closed(actor);
    }

    /// The session of a chat ended, or it is archived: nothing that runs of it counts. What the user stopped stays stopped.
    pub fn chat_rests(&self, actor: &str) {
        self.now.lock().turns.remove(actor);
        self.turn_over(actor);
    }

    /// Hears the turns of the chats.
    pub fn follow_chats(self: &Arc<Self>, chat: &Arc<ChatService>) {
        chat.observe(Arc::new(Turns(Arc::downgrade(self))));
        let me = Arc::downgrade(self);
        chat.on_threads(Arc::new(move |upserts, removed| {
            let Some(me) = me.upgrade() else { return };
            for thread in upserts.iter().filter(|thread| thread.archived) {
                me.chat_rests(&thread_key(&thread.id.0));
            }
            for thread in removed {
                let actor = thread_key(thread);
                me.chat_rests(&actor);
                me.closed(&actor);
            }
        }));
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

struct Turns(Weak<ControlService>);

impl ThreadObserver for Turns {
    fn begins_alone(&self, thread: &ThreadId) {
        if let Some(me) = self.0.upgrade() {
            me.now.lock().alone.insert(thread_key(&thread.0));
        }
    }

    fn turn_started(&self, thread: &ThreadId, origin: TurnOrigin, _text: &str) {
        let Some(me) = self.0.upgrade() else { return };
        let actor = thread_key(&thread.0);
        let written = {
            let mut now = me.now.lock();
            let is_users = !now.alone.remove(&actor) && matches!(origin, TurnOrigin::User | TurnOrigin::Queue);
            now.last_turn += 1;
            let number = now.last_turn;
            now.turns.insert(actor.clone(), Turn { origin, is_users, number });
            is_users.then(|| now.written_to(&actor))
        };
        // Only the user takes back a stop or a no, and what they allowed is for the one turn.
        me.turn_over(&actor);
        if let Some(written) = written {
            me.user_said(&actor, written);
        }
    }

    fn user_wrote(&self, thread: &ThreadId) {
        if let Some(me) = self.0.upgrade() {
            let actor = thread_key(&thread.0);
            let nos = me.control.nos();
            me.now.lock().written.insert(actor, nos);
        }
    }

    fn message_joined(&self, thread: &ThreadId, _text: &str) {
        if let Some(me) = self.0.upgrade() {
            let actor = thread_key(&thread.0);
            let written = {
                let mut now = me.now.lock();
                if let Some(turn) = now.turns.get_mut(&actor) {
                    turn.is_users = true;
                }
                now.written_to(&actor)
            };
            me.user_said(&actor, written);
        }
    }

    fn turn_ended(&self, end: &TurnEnd) {
        let Some(me) = self.0.upgrade() else { return };
        let actor = thread_key(&end.thread.id.0);
        me.now.lock().turns.remove(&actor);
        me.control.turn_ended(&actor);
        me.helpers_rest(&actor);
    }

    /// The provider may take its time to end the turn; what the agent does with a program ends now.
    fn stop_ordered(&self, thread: &ThreadId) {
        if let Some(me) = self.0.upgrade() {
            let actor = thread_key(&thread.0);
            // Maybe an agent stops the one it made.
            me.control.stop_chat(&actor);
            me.helpers_rest(&actor);
        }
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
