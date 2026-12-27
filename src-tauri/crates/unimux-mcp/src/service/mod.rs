//! M3: the automation service of 1.1.4 (src/main/automation.ts `AutomationService`) over the StateController: the 27
//! operations with the paused rules and the actor's permissions, the task model and its transitions, create_grid / add_agents
//! (20 per grid, 100 per project for agents, layouts, `after` chains, worktrees with rollback), close_grid, update_agent, the
//! idempotent team calls (5 min), cancelOrphans, the retention on every insert, the runtime statuses ([`StatusMap`]) and
//! wait_for (inbox / tasks / alreadyClosed / exited / stalled / timeout / cancelled).
//!
//! What runs programs or touches the cells' processes is the app's ([`AutomationDeps`]): worktrees (G4), starting and
//! stopping cells, the inbox notice delivery (prompt queue, Codex queue), restarts (P4). The tool layer (M2) reaches the
//! service through [`Automation`]; the renderer through `automation:execute` (no actor: the user).

mod grid;
mod idempotent;
pub mod model;
pub mod spawn_log;
pub mod status;
mod wait;

#[cfg(test)]
mod grid_tests;
#[cfg(test)]
mod lead_tests;
#[cfg(test)]
mod missing_cli_tests;
#[cfg(test)]
mod snippets_tests;
#[cfg(test)]
mod tests;
#[cfg(test)]
mod thread_members_tests;

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Weak};
use std::time::Duration;

use parking_lot::{Mutex, RwLock};
use serde_json::{Map, Value, json};
use tokio_util::sync::CancellationToken;
use unimux_core::utf16;
use unimux_state::StateController;
use unimux_state::normalize::js::{self, truthy};

use crate::automation::{ActorCard, AppScope, Automation, OpError, as_thread, card_in_state, thread_actor};
use crate::catalog::Role;
use crate::js::Obj;
use crate::schemas;
use crate::tools::BoxFuture;
pub use grid::{NO_COORDINATOR_RESTORE, TeamSlots, archived_team, restore_refusal, told_again, told_to, told_without_role};
use model::{Stand, TaskIndex, id, is_closed, list, text};
pub use status::{Report, StatusMap};

/// Milliseconds since the epoch (`Date.now()`), injectable for tests.
pub type Clock = Arc<dyn Fn() -> i64 + Send + Sync>;
/// Runs a background task (the app's async runtime; tests use their tokio runtime).
pub type Spawner = Arc<dyn Fn(BoxFuture<'static, ()>) + Send + Sync>;
/// The MCP server's view of a cell's client: "connected", "waiting" or "off" (mcp.ts connection).
pub type Probe = Arc<dyn Fn(&str) -> &'static str + Send + Sync>;

/// An agent of a watched open task that never connected to MCP this long after its start counts as stalled (wait_for).
pub const STALL_CONNECT_MS: i64 = 90_000;
/// An agent of a watched open task that waits for the user (permission, question) this long counts as stalled.
pub const STALL_ATTENTION_MS: i64 = 120_000;
/// How long after an agent's exit wait_for tells it.
pub const EXIT_GRACE_MS: i64 = 1000;
/// How long an identical create_grid / add_agents / close_grid call of the same agent returns the first call's answer.
pub const IDEMPOTENT_MS: i64 = 5 * 60_000;

/// The answer of a restart or start of an agent's CLI (`{restarted|started, reason?}`).
#[derive(Debug, Clone, PartialEq)]
pub struct Restart {
    pub done: bool,
    pub reason: Option<String>,
}

/// 1.3.0: a headless Agent mode thread that belongs to the AI team (a thread of a conductor channel).
#[derive(Debug, Clone, PartialEq)]
pub struct AgentThreadInfo {
    pub thread_id: String,
    pub project_id: String,
    pub name: String,
    /// [`Role::Coordinator`] for a channel's lead, [`Role::Worker`] for a member.
    pub role: Role,
    pub provider: String,
    pub color: Option<String>,
    /// Its session is live now. A thread without one still takes tasks: a notice starts it.
    pub running: bool,
}

/// What the service needs from the app (automation.ts `AutomationDependencies`). Optional parts answer None while the app
/// has no such runtime (1.1.4's optional members).
pub trait AutomationDeps: Send + Sync + 'static {
    /// `createWorktree(projectPath, name)`: the new worktree as stored in a cell (`{path, branch}`).
    fn create_worktree(&self, project_path: &str, name: &str) -> BoxFuture<'static, Result<Value, String>>;
    /// The rollback of a worktree just created (nothing is in it yet, so the unforced removal goes through).
    fn remove_worktree(&self, project_path: &str, worktree: &Value) -> BoxFuture<'static, Result<(), String>>;
    /// The windows start the new cells (`automation:start-cells`).
    fn start_cells(&self, ids: &[String]);
    /// The CLI a profile needs when it is known not to be installed (cached knowledge only, never blocks).
    fn missing_cli(&self, _profile_id: &str) -> Option<String> {
        None
    }
    /// Stops the cells' processes and waits for them (None: grid shutdown is unavailable).
    fn stop_cells(&self, _ids: Vec<String>) -> Option<BoxFuture<'static, ()>> {
        None
    }
    /// Whether the cell's terminal runs (None: unknown, counts as running).
    fn is_cell_running(&self, _cell: &str) -> Option<bool> {
        None
    }
    /// How full the cell's context window is (`{percent, tokens, window, ...}`), when known.
    fn context_of(&self, _cell: &str) -> Option<Value> {
        None
    }
    /// Restarts a running agent on its confirmed session (None: unavailable). Never types a shell command.
    fn restart_agent(&self, _cell: &str) -> Option<BoxFuture<'static, Result<Restart, String>>> {
        None
    }
    /// Starts an agent whose CLI or terminal ended (None: unavailable).
    fn start_agent(&self, _cell: &str) -> Option<BoxFuture<'static, Result<Restart, String>>> {
        None
    }
    /// Tells a running agent that something waits in its MCP inbox (a short notice).
    fn deliver(&self, cell: &str, notice: &str) -> BoxFuture<'static, Result<(), String>>;
    /// 1.3.0: the team thread of this ID; None for one that is gone or in no channel.
    fn agent_thread(&self, _thread_id: &str) -> Option<AgentThreadInfo> {
        None
    }
    /// 1.3.0: the project's team threads.
    fn agent_threads(&self, _project_id: &str) -> Vec<AgentThreadInfo> {
        Vec::new()
    }
    /// 1.3.0: [`Self::deliver`] for a team thread.
    fn deliver_thread(&self, _thread_id: &str, _notice: &str) -> BoxFuture<'static, Result<(), String>> {
        Box::pin(async { Err(NOT_A_THREAD.to_string()) })
    }
    /// 1.3.0: takes the notice about a task back from a team thread that has not begun with it: the task is closed or
    /// another agent has it now.
    fn take_back_thread(&self, _thread_id: &str, _task: &str) -> BoxFuture<'static, ()> {
        Box::pin(async {})
    }
    /// 1.3.0: whether a team thread may get text that `from` wrote (None: the user). The error is what the sender reads.
    fn thread_takes_text(&self, _thread_id: &str, _from: Option<&str>) -> Result<(), String> {
        Ok(())
    }
    /// 1.3.0: whether a thread may create one more task for the request it works on; the error is what the agent reads. With
    /// `takes` the task counts, so that is asked last, right before it is stored.
    fn thread_task_allowed(&self, _lead_thread_id: &str, _takes: bool) -> Result<(), String> {
        Ok(())
    }
}

/// 1.3.0: the answer to the one who moves a task and may send text to the agent, when the author of the task may not.
const WRITTEN_BY_ANOTHER: &str = "This task was written by another agent, and the agent you chose works without approvals, so \
    it cannot get that text. Nothing was moved. Create a new task for it in your own words with create_task, or choose \
    another agent.";

/// 1.3.0: the answer to a thread that calls a grid operation (grids hold terminal cells).
pub const THREADS_NO_GRID: &str = "Agent-mode threads start helpers with the agents tool (action start), not create_grid.";
const NOT_A_THREAD: &str = "This agent is not an Agent-mode thread that can take messages.";

const DISABLED: &str = "Agent MCP integration is disabled or the cell is no longer available.";
const TARGET: &str = "Target must be an active agent cell with MCP enabled: see list_agents for cell IDs.";
const COORDINATOR_ONLY: &str = "Only the agent that leads a team does this: ask yours with send_message.";
pub(crate) const TEAM_ROLE_ONLY: &str = "You have no agents to work with yet. When the user wants the work split between agents, start them with create_grid and a prompt for each cell: the user is asked once, then you lead them.";
/// 1.3.0: the answer to an agent that another one started and that asks for agents of its own.
pub(crate) const STARTED_NEVER_LEADS: &str = "Another agent started you, so you lead no agents of your own. Tell that agent what is missing, or tell the user, who can ask for them in a cell that no agent started.";
/// 1.3.0: a lead changes nothing of its agents that decides what they may do.
const LEAD_KEEPS_LAUNCH: &str =
    "The profile and the model of an agent are the user's to change. Start an agent with another profile through create_grid.";
const LEAD_KEEPS_ITSELF: &str = "You cannot restart yourself: ask the user to restart the cell.";
pub(crate) const LEAD_SAVES_NO_PRESET: &str =
    "Leading agents does not include saving templates: ask the user to save the grid as a template.";
/// 1.3.0: what the lead of new agents reads once.
const LEADS_NOW: &str = "You lead these agents now. Your team tools run through unimux_more {action:\"call\", name, arguments}: wait_for {taskIds}, create_task, send_message, get_tasks, update_task, list_agents, read_inbox, update_agent. describe shows their fields.";
pub const PAUSED: &str = "Automation is paused by the user.";
/// The pause came while the worktrees were made or the user was asked. Never [`PAUSED`], which says that nothing happened yet.
const PAUSED_MEANWHILE: &str = "Automation was paused by the user meanwhile, so nothing was started.";
const ACCESS_DENIED: &str = "Project access denied.";
const AGENT_NOT_FOUND: &str = "Agent cell not found.";

fn task_limit() -> String {
    format!("Task limit reached ({} open tasks in this project). Complete or cancel some first.", model::PROJECT_ITEM_LIMIT)
}
fn message_limit() -> String {
    format!("Message limit reached ({} unread messages in this project). Read some first.", model::PROJECT_ITEM_LIMIT)
}

const UI_ONLY: [&str; 4] = ["set_paused", "set_role", "mark_pasted", "remove_items"];
/// 1.3.0: what a pause of automation holds: the operations that give an agent something to do. Each refuses with [`PAUSED`]
/// once it knows that it could run and before it does anything, so the MCP host may ask the user and call it again.
/// `update_task` only for another agent, `update_agent` only to restart one, the grids only with agents of the caller.
const HELD: [&str; 9] = [
    "add_agents",
    "apply_snippet",
    "create_grid",
    "create_task",
    "deliver_message",
    "deliver_task",
    "send_message",
    "update_agent",
    "update_task",
];
/// The ones of [`HELD`] that the MCP host asks about before it runs them ([`Automation::look`]).
const LOOKED_AT: [&str; 4] = ["apply_snippet", "create_task", "send_message", "update_task"];
/// What a member (an agent cell without a team role, 1.2.8) may run; team operations need a role.
const MEMBER_OPS: [&str; 5] = ["get_context", "list_library", "get_snippet", "save_snippet", "remove_snippet"];
/// 1.2.8: the grid operations every agent cell may run with the app tools' scope (`app`, set by the MCP host).
const GRID_OPS: [&str; 4] = ["create_grid", "add_agents", "update_grid", "close_grid"];
/// 1.3.0: what works on terminal cells only (see [`grid`]); a thread gets [`THREADS_NO_GRID`].
const CELL_OPS: [&str; 5] = ["create_grid", "add_agents", "update_grid", "close_grid", "update_agent"];
/// 1.3.0: the operations that wait for a yes of the user, which only the MCP host passes on ([`grid::APP_MARK`]).
const ASKED_OPS: [&str; 5] = ["create_grid", "add_agents", "update_grid", "close_grid", "update_agent"];
/// What the service answers a non-coordinator's team cells (role or prompt) the user has not allowed yet: the MCP host asks
/// the user and calls again (see [`grid`]).
pub(crate) const TEAM_NEEDS_CONFIRM: &str =
    "Starting agents (cells with a role or a prompt) needs the user's OK in the unimux window; nothing was created.";
/// 1.3.0: the same when the caller will lead the agents: the question says so, and it is asked whatever the settings say.
pub(crate) const LEAD_NEEDS_CONFIRM: &str =
    "Starting agents that you will lead needs the user's OK in the unimux window; nothing was created. Call it again.";
/// 1.3.0: the same for a lead that restarts one of its agents, which works right now or may ...
pub(crate) const RESTART_STOPS: &str =
    "Restarting an agent that runs needs the user's OK in the unimux window; nothing was restarted.";
/// ... and for one that ended: the user may have ended it.
pub(crate) const RESTART_STARTS: &str = "Starting an agent again needs the user's OK in the unimux window; nothing was started.";
/// Why a running agent cannot restart.
pub const NO_CONFIRMED_SESSION: &str = "Choose a compatible conversation from History before restarting through MCP.";
/// The same for closing a grid whose cells still run (agents, shells, SSH sessions).
pub(crate) const CLOSE_NEEDS_CONFIRM: &str =
    "Closing a grid whose cells still run (agents, terminals, SSH) needs the user's OK in the unimux window; nothing was closed.";
/// An agent's cell folder (`dir` of create_grid / save_preset) must lie inside the project.
pub(crate) const OUTSIDE_DIR: &str = "Cell folders outside the project are not available to agents.";
/// An agent saves and removes only its own project's snippets; a global one is the user's.
pub(crate) const GLOBAL_SNIPPET: &str = "Global snippets can only be removed by the user.";

/// Whether `error` says that only the pause holds the operation `op`, which did nothing yet.
pub(crate) fn is_held(op: &str, error: &OpError) -> bool {
    HELD.contains(&op) && matches!(error, OpError::Message(text) if text == PAUSED)
}

pub(crate) fn fail<T>(text: impl Into<String>) -> Result<T, OpError> {
    Err(OpError::Message(text.into()))
}

/// An agent as findCell answers it, owned. For a thread `tab` is null and `cell` is made up of what the checks read.
#[derive(Clone)]
pub(crate) struct Found {
    pub project: Value,
    pub tab: Value,
    pub cell: Value,
    pub thread: Option<AgentThreadInfo>,
}

impl Found {
    fn project_id(&self) -> &str {
        id(&self.project)
    }
    /// A thread always is one; a cell without a shell profile or SSH.
    fn is_agent(&self, state: &Value) -> bool {
        self.thread.is_some() || model::is_agent_cell(state, &self.cell)
    }
}

/// 1.3.0: where the checks look an agent ID up.
#[derive(Clone, Copy)]
pub(crate) enum Members<'a> {
    /// The cells of the grids only (the grid operations).
    Cells,
    /// The cells and the app's team threads (`thread:<id>`).
    Team(&'a dyn AutomationDeps),
}

impl Members<'_> {
    pub(crate) fn find(self, state: &Value, agent: &str) -> Option<Found> {
        let Some(thread) = as_thread(agent) else {
            let (project, tab, cell) = model::find(state, agent)?;
            return Some(Found { project, tab, cell, thread: None });
        };
        let Members::Team(deps) = self else { return None };
        let info = deps.agent_thread(thread)?;
        let project = list(state, "projects").iter().find(|p| id(p) == info.project_id)?.clone();
        Some(Found { project, tab: Value::Null, cell: thread_cell(&info), thread: Some(info) })
    }

    /// Whether the agent is still there, without copying its project (wait_for asks on every change of the state).
    pub(crate) fn has(self, state: &Value, agent: &str) -> bool {
        match (as_thread(agent), self) {
            (None, _) => model::locate(state, agent).is_some(),
            (Some(thread), Members::Team(deps)) => deps.agent_thread(thread).is_some(),
            (Some(_), Members::Cells) => false,
        }
    }
}

/// The cell a team thread stands for in the checks and listings.
fn thread_cell(info: &AgentThreadInfo) -> Value {
    let mut o = Map::new();
    o.insert("id".into(), json!(thread_actor(&info.thread_id)));
    o.insert("name".into(), json!(info.name));
    // As in the grids, "member" is only ever derived: a stored role is a team role.
    put(&mut o, "role", (info.role != Role::Member).then(|| json!(info.role.as_str())));
    put(&mut o, "color", info.color.clone().map(Value::String));
    o.insert("thread".into(), json!(true));
    Value::Object(o)
}

// ── the checks, over one state ───────────────────────────────────────────────

/// AutomationService.actor: an agent cell (no SSH cell, no shell profile), with a role or without one (a member). Checked on
/// every call: the cell may be gone by now.
pub(crate) fn actor_in(state: &Value, members: Members, actor: &str) -> Result<Found, OpError> {
    let Some(found) = members.find(state, actor) else { return fail(DISABLED) };
    if !crate::automation::mcp_cell(&found.cell) || !found.is_agent(state) {
        return fail(DISABLED);
    }
    Ok(found)
}

/// AutomationService.role: the cell's role, `"member"` without one.
pub(crate) fn role_in(state: &Value, members: Members, actor: &str) -> Result<Value, OpError> {
    let cell = actor_in(state, members, actor)?.cell;
    Ok(cell.get("role").filter(|r| truthy(Some(r))).cloned().unwrap_or_else(|| json!(Role::Member.as_str())))
}

/// AutomationService.coordinator: an agent caller must be a coordinator (the user always may).
pub(crate) fn coordinator_in(state: &Value, members: Members, actor: Option<&str>) -> Result<(), OpError> {
    match actor {
        Some(a) if !js::strict_eq(Some(&role_in(state, members, a)?), Some(&json!("coordinator"))) => fail(COORDINATOR_ONLY),
        _ => Ok(()),
    }
}

/// AutomationService.project: the given project (an agent only its own), else the agent's own.
pub(crate) fn project_in(state: &Value, members: Members, project: Option<&str>, actor: Option<&str>) -> Result<Value, OpError> {
    let own = match actor {
        Some(a) => Some(actor_in(state, members, a)?.project),
        None => None,
    };
    let wanted = project.map(str::to_string).or_else(|| own.as_ref().and_then(|p| text(p, "id")).map(str::to_string));
    let Some(wanted) = wanted.filter(|w| !w.is_empty()) else { return fail(ACCESS_DENIED) };
    if own.as_ref().is_some_and(|o| text(o, "id") != Some(wanted.as_str())) {
        return fail(ACCESS_DENIED);
    }
    match list(state, "projects").iter().find(|p| text(p, "id") == Some(wanted.as_str())) {
        Some(p) => Ok(p.clone()),
        None => fail("Project not found."),
    }
}

/// What a cell without a role hears when it uses a tool of a team.
pub(crate) fn no_team(cell: &Value) -> &'static str {
    if model::stand_of(cell) == Stand::Started { STARTED_NEVER_LEADS } else { TEAM_ROLE_ONLY }
}

/// 1.3.0: whether both belong to the same team, or both to none: the agents that an agent leads with the user's yes and those
/// of the project's coordinators have nothing to do with each other. Whoever started an agent has to do with it. The user
/// reaches everybody.
fn same_team(state: &Value, actor: Option<&str>, cell: &Value) -> bool {
    let team = |act: &str| model::find(state, act).and_then(|(_, _, own)| model::team_of(&own).map(str::to_string));
    let theirs = model::team_of(cell);
    actor.is_none_or(|act| theirs == Some(act) || team(act).as_deref() == theirs)
}

/// 1.3.0: [`coordinator_in`] for what `actor` does to the agent `agent` or its task `task`. A lead has only its own agents, and
/// the tasks it gave when their agent is gone.
fn leads_in(state: &Value, members: Members, actor: Option<&str>, agent: &str, task: Option<&Value>) -> Result<(), OpError> {
    coordinator_in(state, members, actor)?;
    let own = match members.find(state, agent) {
        Some(found) => same_team(state, actor, &found.cell),
        None => actor.is_none_or(|act| {
            model::stand_in(state, act) != Some(Stand::Lead) || task.and_then(|t| text(t, "fromCellId")) == actor
        }),
    };
    if own { Ok(()) } else { fail(TARGET) }
}

/// AutomationService.target: an agent cell with MCP (or a team thread) in the actor's project and of its team.
pub(crate) fn target_in(state: &Value, members: Members, cell: &str, actor: Option<&str>) -> Result<Found, OpError> {
    let Some(found) = members.find(state, cell) else { return fail(TARGET) };
    if !truthy(found.cell.get("role")) || !found.is_agent(state) {
        return fail(TARGET);
    }
    project_in(state, members, Some(found.project_id()), actor)?;
    if !same_team(state, actor, &found.cell) {
        return fail(TARGET);
    }
    Ok(found)
}

/// AutomationService.grid: the grid and its project, within the actor's project.
pub(crate) fn grid_in(state: &Value, members: Members, grid: &str, actor: Option<&str>) -> Result<(Value, Value), OpError> {
    let Some(project) = list(state, "projects").iter().find(|p| list(p, "tabs").iter().any(|t| text(t, "id") == Some(grid)))
    else {
        return fail("Grid not found.");
    };
    project_in(state, members, Some(id(project)), actor)?;
    let tab = list(project, "tabs").iter().find(|t| text(t, "id") == Some(grid)).cloned().unwrap_or(Value::Null);
    Ok((project.clone(), tab))
}

#[derive(Default)]
struct Book {
    pending_restart: HashSet<String>,
    /// When each cell's agent was last started in this run of the app.
    started_at: HashMap<String, i64>,
    exit_codes: HashMap<String, i64>,
    /// Task prompts read_inbox has shown an agent in full during this run of its CLI.
    shown: HashMap<String, Arc<Mutex<HashSet<String>>>>,
    /// Inbox items an agent has already been shown; wait_for reports only new ones.
    seen: HashMap<String, HashSet<String>>,
    delivering: HashSet<String>,
    recent: HashMap<String, idempotent::EntryRef>,
    /// 1.3.0: the closed tasks a team thread knows the end of: its wait_for returned them or it closed them itself.
    heard: HashMap<String, HashSet<String>>,
    /// Stalled agents a waiter was told about (cellId:episode).
    stall_noticed: HashMap<String, HashSet<String>>,
    /// Agents that exited while a waiter watched their tasks, per waiter: told once, until that agent starts again.
    exit_noticed: HashMap<String, HashSet<String>>,
    /// 1.2.8: the team cells (role or prompt) each non-coordinator started with create_grid in this run of the app (its
    /// limit of Settings > Agents counts the ones still running).
    created_by: HashMap<String, HashSet<String>>,
    /// 1.3.0: the agent cells any agent started in this run of the app, a coordinator's too (what they start is a level
    /// deeper).
    agent_started: HashSet<String>,
    /// 1.3.0: those of them whose terminal did not start yet.
    unstarted: HashSet<String>,
    /// 1.2.8: the agent slots calls hold for team cells not started yet ([`grid::TeamSlots`]), by slot id.
    team_slots: HashMap<u64, usize>,
    next_team_slots: u64,
}

#[derive(Clone, Copy, PartialEq)]
enum Kind {
    Task,
    Message,
}

/// The automation service of one app run.
pub struct AutomationService {
    me: Weak<AutomationService>,
    pub state: Arc<StateController>,
    pub statuses: StatusMap,
    deps: Arc<dyn AutomationDeps>,
    book: Mutex<Book>,
    probe: RwLock<Option<Probe>>,
    clock: Clock,
    spawn: Spawner,
}

impl AutomationService {
    /// The service over the app's state; orphans of an earlier version are cancelled at once (1.1.4's constructor).
    pub fn new(state: Arc<StateController>, deps: Arc<dyn AutomationDeps>, clock: Clock, spawn: Spawner) -> Arc<Self> {
        let service = Arc::new_cyclic(|me| Self {
            me: me.clone(),
            state,
            statuses: StatusMap::new(clock.clone()),
            deps,
            book: Mutex::default(),
            probe: RwLock::new(None),
            clock,
            spawn,
        });
        let weak = service.me.clone();
        service.state.on_change(move |change| {
            if model::paused(change.previous)
                && !model::paused(&change.snapshot.state)
                && let Some(me) = weak.upgrade()
            {
                let held = me.clone();
                (me.spawn)(Box::pin(async move { held.deliver_held().await }));
            }
        });
        service.cancel_orphans();
        service
    }

    /// With the wall clock and tokio's spawn (the caller runs inside a tokio runtime).
    pub fn with_defaults(state: Arc<StateController>, deps: Arc<dyn AutomationDeps>) -> Arc<Self> {
        Self::new(
            state,
            deps,
            Arc::new(unimux_core::time::now_ms),
            Arc::new(|f| {
                tokio::spawn(f);
            }),
        )
    }

    fn arc(&self) -> Arc<Self> {
        self.me.upgrade().expect("the service is alive while it is used")
    }

    /// Where the team operations look agents up: the cells and the app's team threads.
    pub(crate) fn members(&self) -> Members<'_> {
        Members::Team(&*self.deps)
    }

    pub(crate) fn now(&self) -> i64 {
        (self.clock)()
    }

    /// The MCP server tells whether a cell's client connected.
    pub fn set_probe(&self, probe: Probe) {
        *self.probe.write() = Some(probe);
    }

    fn connection(&self, cell: &str) -> Option<&'static str> {
        self.probe.read().as_ref().map(|p| p(cell))
    }

    // ── the runtime (the app calls these) ────────────────────────────────────

    /// A confirmed runtime spawn: a user-initiated restart clears deferred launch settings, and what could not be told while
    /// the agent did not run is told a second later (its prompt queue waits until it sits idle at its prompt).
    pub fn runtime_started(&self, cell: &str) {
        {
            let mut book = self.book.lock();
            book.pending_restart.remove(cell);
            book.seen.remove(cell);
            book.exit_noticed.remove(cell);
            book.shown.remove(cell);
            book.started_at.insert(cell.to_string(), self.now());
            book.unstarted.remove(cell);
            book.exit_codes.remove(cell);
            // It runs again: a later exit is news to the agents waiting on its tasks.
            for noticed in book.exit_noticed.values_mut() {
                noticed.remove(cell);
            }
        }
        self.set_held_back(&[cell.to_string()], false);
        let me = self.arc();
        let cell = cell.to_string();
        (self.spawn)(Box::pin(async move {
            tokio::time::sleep(Duration::from_secs(1)).await;
            me.deliver_pending_to(&cell).await;
        }));
    }

    /// The cell's terminal ended with this exit code (list_agents `lastExitCode`).
    pub fn note_exit(&self, cell: &str, code: Option<i64>) {
        if let Some(code) = code {
            self.book.lock().exit_codes.insert(cell.to_string(), code);
        }
    }

    /// The cell left the state for good.
    pub fn forget_cell(&self, cell: &str) {
        {
            let mut book = self.book.lock();
            book.pending_restart.remove(cell);
            book.seen.remove(cell);
            book.exit_noticed.remove(cell);
            book.shown.remove(cell);
            book.started_at.remove(cell);
            book.exit_codes.remove(cell);
            book.unstarted.remove(cell);
        }
        self.statuses.delete(cell);
    }

    /// Cancels open tasks whose cell is in no grid of its project any more ("agent closed"), so nobody waits for them
    /// forever. Answers how many it cancelled. A thread's tasks stay: threads are in no grid, and the app may not know them
    /// yet (this also runs at the start, before the chat service).
    pub fn cancel_orphans(&self) -> usize {
        let state = self.state.get();
        let mut in_tabs = HashSet::new();
        for project in list(&state, "projects") {
            for tab in list(project, "tabs") {
                for cell in list(tab, "cells") {
                    in_tabs.insert(format!("{}/{}", js::to_string(project.get("id")), js::to_string(cell.get("id"))));
                }
            }
        }
        let key = |t: &Value| format!("{}/{}", js::to_string(t.get("projectId")), js::to_string(t.get("cellId")));
        let orphans: Vec<Value> = model::tasks(&state)
            .iter()
            .filter(|t| !is_closed(t) && text(t, "cellId").and_then(as_thread).is_none() && !in_tabs.contains(&key(t)))
            .cloned()
            .collect();
        if orphans.is_empty() {
            return 0;
        }
        let ids: HashSet<String> = orphans.iter().map(|t| id(t).to_string()).collect();
        let now = self.now();
        let _ = self.edit(true, |s| {
            for t in model::items_mut(s, "tasks") {
                if ids.contains(id(t)) && !is_closed(t) && t.is_object() {
                    t["status"] = json!("cancelled");
                    t["cancelReason"] = json!("agent closed");
                    t["updatedAt"] = json!(now);
                }
            }
            for t in &orphans {
                let detail = format!("{} (agent closed)", js::to_string(t.get("title")));
                model::log(s, text(t, "projectId").unwrap_or_default(), "task_cancelled", &detail, text(t, "cellId"), now);
            }
            Ok(())
        });
        orphans.len()
    }

    /// AutomationService.roleOf: the MCP role of a cell (`"member"` without a team role), None while MCP is disabled for it.
    pub fn role(&self, cell: &str) -> Option<String> {
        role_in(&self.state.get(), self.members(), cell).ok().and_then(|r| r.as_str().map(str::to_string))
    }

    /// `state.change(fn, undefined, batch)` over an editable copy.
    fn edit(&self, batch: bool, f: impl FnOnce(&mut Value) -> Result<(), String>) -> Result<(), OpError> {
        self.state
            .change(
                |s| {
                    let mut next = s.clone();
                    f(&mut next)?;
                    Ok(next)
                },
                None,
                batch,
            )
            .map(|_| ())
            .map_err(OpError::Message)
    }

    fn seen_add(&self, cell: &str, ids: impl IntoIterator<Item = String>) {
        self.book.lock().seen.entry(cell.to_string()).or_default().extend(ids);
    }

    fn hear(&self, agent: &str, closed: impl IntoIterator<Item = String>) {
        if as_thread(agent).is_some() {
            self.book.lock().heard.entry(agent.to_string()).or_default().extend(closed);
        }
    }

    /// 1.3.0: whether a team thread knows how a task ended, as far as this run of the app can tell.
    pub fn has_heard(&self, agent: &str, task: &str) -> bool {
        self.book.lock().heard.get(agent).is_some_and(|tasks| tasks.contains(task))
    }

    // ── execute ───────────────────────────────────────────────────────────────

    /// AutomationService.execute(operation, input, actorId, signal). `actor` None is the user (the renderer).
    pub fn execute_op(
        &self,
        op: &str,
        input: Value,
        actor: Option<&str>,
        cancel: Option<CancellationToken>,
    ) -> BoxFuture<'static, Result<Value, OpError>> {
        let me = self.arc();
        let (op, actor) = (op.to_string(), actor.map(str::to_string));
        Box::pin(async move { me.run(op, input, actor, cancel, None, false).await })
    }

    /// 1.2.8: [`Self::execute_op`] of an agent's grid operation with the app tools' scope ([`Automation::execute_app`]).
    pub fn execute_scoped(
        &self,
        op: &str,
        input: Value,
        actor: &str,
        scope: AppScope,
    ) -> BoxFuture<'static, Result<Value, OpError>> {
        let me = self.arc();
        let (op, actor) = (op.to_string(), actor.to_string());
        Box::pin(async move { me.run(op, input, Some(actor), None, Some(scope), false).await })
    }

    /// `looks`: see [`Automation::look`], for the [`LOOKED_AT`].
    async fn run(
        self: Arc<Self>,
        op: String,
        input: Value,
        actor: Option<String>,
        cancel: Option<CancellationToken>,
        scope: Option<AppScope>,
        looks: bool,
    ) -> Result<Value, OpError> {
        let Some(schema) = schemas::operation(&op) else { return fail("Unknown operation.") };
        let mut a = schema.parse(&input).map_err(OpError::Invalid)?;
        // The app tools' scope comes only from the MCP host's own call ([`Self::execute_scoped`]): the schemas refuse an
        // `app` key in the input, so the marker below is never an agent's.
        if let Some(scope) = scope.filter(|_| actor.is_some() && ASKED_OPS.contains(&op.as_str()))
            && let Some(m) = a.as_object_mut()
        {
            m.insert(grid::APP_MARK.into(), json!(scope.mark()));
        }
        let actor = actor.as_deref();
        let state = self.state.get();
        if let Some(act) = actor {
            if as_thread(act).is_some() && CELL_OPS.contains(&op.as_str()) {
                return fail(THREADS_NO_GRID);
            }
            let found = actor_in(&state, self.members(), act)?;
            if UI_ONLY.contains(&op.as_str()) {
                return fail("This operation is controlled by the user.");
            }
            let app_grid = GRID_OPS.contains(&op.as_str()) && a.get(grid::APP_MARK).is_some();
            if !truthy(found.cell.get("role")) && !MEMBER_OPS.contains(&op.as_str()) && !app_grid {
                return fail(no_team(&found.cell));
            }
        }
        let str_arg = |k: &str| a.get(k).and_then(Value::as_str).map(str::to_string);
        let num_arg = |k: &str, d: usize| a.get(k).and_then(Value::as_u64).map_or(d, |n| n as usize);
        let now = self.now();
        let batch = actor.is_some();
        let is_held = looks || model::paused(&state);
        match op.as_str() {
            "get_context" => {
                let Some(act) = actor else { return Ok(json!({ "paused": model::paused(&state) })) };
                let f = actor_in(&state, self.members(), act)?;
                let profiles: Vec<Value> = list(&state, "profiles")
                    .iter()
                    .map(|p| {
                        let mut o = Map::new();
                        for k in ["id", "name", "cli"] {
                            if let Some(v) = p.get(k) {
                                o.insert(k.into(), v.clone());
                            }
                        }
                        Value::Object(o)
                    })
                    .collect();
                let mut o = Map::new();
                o.insert("cellId".into(), f.cell["id"].clone());
                o.insert("role".into(), role_in(&state, self.members(), act)?);
                o.insert("projectId".into(), f.project["id"].clone());
                put(&mut o, "projectName", f.project.get("name").cloned());
                put(&mut o, "cwd", model::cell_cwd(&f.project, &f.cell));
                put(&mut o, "gridId", f.tab.get("id").cloned());
                put(&mut o, "profileId", f.cell.get("profileId").cloned());
                put(&mut o, "model", f.cell.get("model").cloned());
                o.insert("paused".into(), json!(model::paused(&state)));
                o.insert("profiles".into(), Value::Array(profiles));
                Ok(Value::Object(o))
            }
            "read_inbox" => {
                let Some(act) = actor else { return fail("Inbox requires an authenticated agent.") };
                let project = actor_in(&state, self.members(), act)?.project;
                let pid = id(&project);
                let (offset, limit) = (num_arg("offset", 0), num_arg("limit", 50));
                let open_only = a["openOnly"] == json!(true);
                let all = model::tasks(&state);
                let index = TaskIndex::new(all);
                let own: Vec<&Value> = all
                    .iter()
                    .filter(|t| {
                        text(t, "projectId") == Some(pid) && text(t, "cellId") == Some(act) && (!open_only || !is_closed(t))
                    })
                    .collect();
                let tasks: Vec<Value> = own.iter().skip(offset).take(limit).map(|t| index.listed(t)).collect();
                let unread: Vec<&Value> = model::messages(&state)
                    .iter()
                    .filter(|m| text(m, "projectId") == Some(pid) && text(m, "toCellId") == Some(act) && !has(m, "readAt"))
                    .collect();
                let page: Vec<&Value> = unread.iter().skip(offset).take(limit).copied().collect();
                // A message longer than ackMaxChars was only shown clipped by the caller: it stays unread until fetched in full.
                let max = a.get("ackMaxChars").and_then(Value::as_u64).map(|n| n as usize);
                let acked: Vec<String> = if a["acknowledge"] == json!(true) {
                    page.iter()
                        .filter(|m| max.is_none_or(|max| utf16::len(text(m, "text").unwrap_or_default()) <= max))
                        .map(|m| id(m).to_string())
                        .collect()
                } else {
                    Vec::new()
                };
                if !acked.is_empty() {
                    let ids: HashSet<&str> = acked.iter().map(String::as_str).collect();
                    self.edit(batch, |s| {
                        for m in model::items_mut(s, "messages") {
                            if ids.contains(id(m)) && text(m, "toCellId") == Some(act) && m.is_object() {
                                m["readAt"] = json!(now);
                            }
                        }
                        Ok(())
                    })?;
                }
                self.seen_add(
                    act,
                    page.iter()
                        .map(|m| id(m).to_string())
                        .chain(tasks.iter().filter(|t| t["ready"] == json!(true)).map(|t| id(t).to_string())),
                );
                let messages: Vec<Value> = page
                    .iter()
                    .map(|m| {
                        let mut m = (*m).clone();
                        if acked.iter().any(|x| x == id(&m)) && m.is_object() {
                            m["readAt"] = json!(now);
                        }
                        m
                    })
                    .collect();
                Ok(json!({ "tasks": tasks, "messages": messages, "acknowledgedMessageIds": acked,
                    "hasMoreTasks": own.len() > offset + limit, "hasMoreMessages": unread.len() > offset + limit }))
            }
            "list_agents" => {
                let project = project_in(&state, self.members(), str_arg("projectId").as_deref(), actor)?;
                Ok(Value::Array(self.list_agents(&state, &project, actor, now)))
            }
            "list_library" => {
                let project = project_in(&state, self.members(), str_arg("projectId").as_deref(), actor)?;
                let pid = id(&project);
                let scoped = |x: &Value| !truthy(x.get("projectId")) || text(x, "projectId") == Some(pid);
                let snippets: Vec<Value> = list(&state, "snippets")
                    .iter()
                    .filter(|s| scoped(s))
                    .map(|s| {
                        let mut o = Map::new();
                        for k in ["id", "name", "autoSend", "projectId"] {
                            put(&mut o, k, s.get(k).cloned());
                        }
                        Value::Object(o)
                    })
                    .collect();
                // SSH hosts never reach MCP (R4, spec 11): preset cells lose their host reference.
                let presets: Vec<Value> = list(&state, "presets")
                    .iter()
                    .filter(|p| scoped(p))
                    .map(|p| {
                        let mut p = p.clone();
                        if let Some(cells) = p.get_mut("cells").and_then(Value::as_array_mut) {
                            for c in cells.iter_mut().filter_map(Value::as_object_mut) {
                                c.shift_remove("sshHostId");
                            }
                        }
                        p
                    })
                    .collect();
                Ok(json!({ "snippets": snippets, "presets": presets }))
            }
            "get_snippet" => {
                let wanted = str_arg("snippetId").unwrap_or_default();
                let Some(snippet) = list(&state, "snippets").iter().find(|s| id(s) == wanted) else {
                    return fail("Snippet not found.");
                };
                if actor.is_some() && truthy(snippet.get("projectId")) {
                    project_in(&state, self.members(), text(snippet, "projectId"), actor)?;
                }
                Ok(snippet.clone())
            }
            "apply_snippet" => {
                let (snippet_id, cell) = (str_arg("snippetId").unwrap_or_default(), str_arg("cellId").unwrap_or_default());
                let found = target_in(&state, self.members(), &cell, actor)?;
                let snippet = list(&state, "snippets").iter().find(|s| id(s) == snippet_id);
                let Some(snippet) =
                    snippet.filter(|s| !truthy(s.get("projectId")) || text(s, "projectId") == Some(found.project_id()))
                else {
                    return fail("Snippet not found in this project.");
                };
                let input = json!({ "cellId": cell, "title": snippet.get("name"), "prompt": snippet.get("text") });
                self.create_or_look(input, actor, looks).await
            }
            "close_grid" => {
                // Not cancelled by a disconnect: stopped agents are archived either way; a retry gets the first answer.
                let me = self.clone();
                let (args, act) = (a.clone(), actor.map(str::to_string));
                // The host's `app` marker is not part of the call: a retry the user already allowed gets the first answer.
                let key = Obj::spread(Some(&a)).without(&[grid::APP_MARK]).value();
                self.idempotent(&op, &key, actor, None, move |_| Box::pin(async move { me.close_grid(args, act).await })).await
            }
            "add_agents" | "create_grid" => {
                let me = self.clone();
                let mut args = a.clone();
                if op == "add_agents" {
                    args["name"] = json!("");
                }
                let act = actor.map(str::to_string);
                let key = Obj::spread(Some(&a)).without(&[grid::APP_MARK]).value();
                self.idempotent(&op, &key, actor, cancel, move |token| {
                    Box::pin(async move { me.create_grid(args, act, Some(token)).await })
                })
                .await
            }
            "update_grid" => {
                let scope = grid::app_scope(&a, actor);
                grid::grid_caller_in(&state, actor, scope)?;
                let grid_id = str_arg("gridId").unwrap_or_default();
                let (project, tab) = grid::scope_grid_in(&state, &grid_id, actor, scope, str_arg("projectId").as_deref())?;
                let mut patch: Vec<(&str, Option<Value>)> = Vec::new();
                if let Some(name) = a.get("name") {
                    patch.push(("name", Some(name.clone())));
                }
                if let Some(color) = a.get("color") {
                    patch.push(("color", (!color.is_null()).then(|| color.clone())));
                }
                let (pid, tid) = (id(&project).to_string(), id(&tab).to_string());
                let detail = js::to_string(a.get("name").or(tab.get("name")));
                self.edit(false, |s| {
                    if let Some(t) = s
                        .get_mut("projects")
                        .and_then(Value::as_array_mut)
                        .and_then(|ps| ps.iter_mut().find(|p| id(p) == pid))
                        .and_then(|p| p.get_mut("tabs"))
                        .and_then(Value::as_array_mut)
                        .and_then(|ts| ts.iter_mut().find(|t| id(t) == tid))
                        .and_then(Value::as_object_mut)
                    {
                        for (k, v) in &patch {
                            match v {
                                Some(v) => {
                                    t.insert((*k).to_string(), v.clone());
                                }
                                None => {
                                    t.shift_remove(*k);
                                }
                            }
                        }
                    }
                    model::log(s, &pid, "grid_updated", &detail, actor, now);
                    Ok(())
                })?;
                let mut out = Map::new();
                out.insert("gridId".into(), json!(tid));
                for (k, v) in patch {
                    put(&mut out, k, v);
                }
                Ok(Value::Object(out))
            }
            "update_agent" => self.update_agent(a, actor).await,
            "save_snippet" => {
                let project = project_in(&state, self.members(), str_arg("projectId").as_deref(), actor)?;
                let pid = id(&project).to_string();
                let existing =
                    a.get("id").and_then(|wanted| list(&state, "snippets").iter().find(|s| s.get("id") == Some(wanted)));
                if existing.is_some_and(|e| text(e, "projectId") != Some(pid.as_str())) {
                    return fail("Snippet belongs to another scope.");
                }
                let mut snippet = a.as_object().cloned().unwrap_or_default();
                let new_id = str_arg("id").unwrap_or_else(model::uid);
                snippet.insert("id".into(), json!(new_id));
                snippet.insert("projectId".into(), json!(pid));
                let snippet = Value::Object(snippet);
                let name = js::to_string(snippet.get("name"));
                let item = snippet.clone();
                self.edit(false, |s| {
                    model::upsert(s, "snippets", item);
                    model::log(s, &pid, "snippet", &name, actor, now);
                    Ok(())
                })?;
                Ok(snippet)
            }
            // 1.2.8 (`snippets remove`): the panel's delete; an agent only in its own project (the MCP host asks the user first).
            "remove_snippet" => {
                let wanted = str_arg("snippetId").unwrap_or_default();
                let Some(snippet) = list(&state, "snippets").iter().find(|s| id(s) == wanted).cloned() else {
                    return fail("Snippet not found.");
                };
                if actor.is_some() {
                    if !truthy(snippet.get("projectId")) {
                        return fail(GLOBAL_SNIPPET);
                    }
                    project_in(&state, self.members(), text(&snippet, "projectId"), actor)?;
                }
                self.edit(false, |s| {
                    if let Some(items) = s.get_mut("snippets").and_then(Value::as_array_mut) {
                        items.retain(|x| x.get("id").and_then(Value::as_str) != Some(wanted.as_str()));
                    }
                    Ok(())
                })?;
                Ok(json!({ "id": wanted, "name": snippet.get("name").cloned().unwrap_or(Value::Null) }))
            }
            "save_preset" => {
                coordinator_in(&state, self.members(), actor)?;
                if actor.and_then(|act| model::stand_in(&state, act)) == Some(Stand::Lead) {
                    return fail(LEAD_SAVES_NO_PRESET);
                }
                let project = project_in(&state, self.members(), str_arg("projectId").as_deref(), actor)?;
                let pid = id(&project).to_string();
                let existing =
                    a.get("id").and_then(|wanted| list(&state, "presets").iter().find(|p| p.get("id") == Some(wanted)));
                if existing.is_some_and(|e| text(e, "projectId") != Some(pid.as_str())) {
                    return fail("Preset belongs to another scope.");
                }
                let mut cells = list(&a, "cells").to_vec();
                // 1.2.8: an agent's preset keeps SSH hosts and folders inside the project (stored relative, like the UI's).
                if actor.is_some() {
                    cells = grid::preset_cells(&state, &project, cells)?;
                }
                grid::validate_cells(&state, &cells)?;
                let layout = grid::layout(cells.len(), a.get("rows"))?;
                let preset = json!({ "id": str_arg("id").unwrap_or_else(model::uid), "name": a["name"], "projectId": pid,
                    "layout": layout, "cells": cells });
                let name = js::to_string(a.get("name"));
                let item = preset.clone();
                self.edit(false, |s| {
                    model::upsert(s, "presets", item);
                    model::log(s, &pid, "preset", &name, actor, now);
                    Ok(())
                })?;
                Ok(preset)
            }
            "create_task" => {
                let cell = str_arg("cellId").unwrap_or_default();
                let found = target_in(&state, self.members(), &cell, actor)?;
                if actor.is_some_and(|act| act != cell) {
                    coordinator_in(&state, self.members(), actor)?;
                }
                self.takes_text(&cell, actor)?;
                let pid = found.project_id().to_string();
                for dependency in list(&a, "dependsOn") {
                    let ok = model::tasks(&state)
                        .iter()
                        .find(|t| t.get("id") == Some(dependency))
                        .is_some_and(|t| text(t, "projectId") == Some(pid.as_str()));
                    if !ok {
                        return fail(format!(
                            "Task dependency not found in this project: {}. Task IDs come from get_tasks.",
                            js::to_string(Some(dependency))
                        ));
                    }
                }
                if let Some(act) = actor.filter(|act| *act != cell)
                    && let Some(refusal) = model::delegation_refusal(&state, act, 0, Some(&cell))
                {
                    return fail(refusal);
                }
                let thread = actor.and_then(as_thread);
                if let Some(thread) = thread {
                    self.deps.thread_task_allowed(thread, !is_held).map_err(OpError::Message)?;
                }
                if is_held {
                    has_room(&state, now, Kind::Task, &pid).map_err(OpError::Message)?;
                    return fail(PAUSED);
                }
                let mut task = a.as_object().cloned().unwrap_or_default();
                if let Some(deps) = a.get("dependsOn").and_then(Value::as_array) {
                    let mut unique: Vec<Value> = Vec::new();
                    for d in deps {
                        if !unique.contains(d) {
                            unique.push(d.clone());
                        }
                    }
                    task.insert("dependsOn".into(), Value::Array(unique));
                }
                let task_id = model::uid();
                task.insert("id".into(), json!(task_id));
                task.insert("projectId".into(), json!(pid));
                set_opt(&mut task, "fromCellId", actor.map(|x| json!(x)));
                task.insert("status".into(), json!("queued"));
                task.insert("delivery".into(), json!("pending"));
                task.insert("createdAt".into(), json!(now));
                task.insert("updatedAt".into(), json!(now));
                let task = Value::Object(task);
                let title = js::to_string(task.get("title"));
                self.edit(batch, |s| {
                    make_room_for(s, now, Kind::Task, &pid)?;
                    model::items_mut(s, "tasks").push(task);
                    model::log(s, &pid, "task_created", &title, actor, now);
                    Ok(())
                })?;
                self.deliver(Kind::Task, &task_id, actor).await?;
                Ok(model::tasks(&self.state.get()).iter().find(|t| id(t) == task_id).cloned().unwrap_or(Value::Null))
            }
            "get_tasks" => {
                let project = project_in(&state, self.members(), str_arg("projectId").as_deref(), actor)?;
                let pid = id(&project);
                let all = model::tasks(&state);
                let index = TaskIndex::new(all);
                let ids = a.get("ids").and_then(Value::as_array);
                if let Some(act) = actor {
                    actor_in(&state, self.members(), act)?;
                }
                let sees = |t: &Value| actor.is_none_or(|act| self.sees_task(&state, act, t));
                let rows: Vec<Value> = all
                    .iter()
                    .filter(|t| {
                        text(t, "projectId") == Some(pid)
                            && a.get("cellId").is_none_or(|c| t.get("cellId") == Some(c))
                            && ids.is_none_or(|ids| t.get("id").is_some_and(|i| ids.contains(i)))
                            && a.get("status").is_none_or(|st| t.get("status") == Some(st))
                            && sees(t)
                    })
                    .map(|t| index.listed(t))
                    .filter(|t| a["readyOnly"] != json!(true) || t["ready"] == json!(true))
                    .skip(num_arg("offset", 0))
                    .take(num_arg("limit", 50))
                    .collect();
                Ok(Value::Array(rows))
            }
            "update_task" => self.update_task(a, actor, looks).await,
            "send_message" => {
                let to = str_arg("toCellId").unwrap_or_default();
                let found = target_in(&state, self.members(), &to, actor)?;
                self.takes_text(&to, actor)?;
                let pid = found.project_id().to_string();
                if is_held {
                    has_room(&state, now, Kind::Message, &pid).map_err(OpError::Message)?;
                    return fail(PAUSED);
                }
                let mut message = a.as_object().cloned().unwrap_or_default();
                let message_id = model::uid();
                message.insert("id".into(), json!(message_id));
                message.insert("projectId".into(), json!(pid));
                set_opt(&mut message, "fromCellId", actor.map(|x| json!(x)));
                message.insert("delivery".into(), json!("pending"));
                message.insert("createdAt".into(), json!(now));
                let message = Value::Object(message);
                let detail = utf16::slice(text(&message, "text").unwrap_or_default(), 0, 140);
                self.edit(batch, |s| {
                    make_room_for(s, now, Kind::Message, &pid)?;
                    model::items_mut(s, "messages").push(message);
                    model::log(s, &pid, "message", &detail, actor, now);
                    Ok(())
                })?;
                self.deliver(Kind::Message, &message_id, actor).await?;
                Ok(model::messages(&self.state.get()).iter().find(|m| id(m) == message_id).cloned().unwrap_or(Value::Null))
            }
            "get_messages" => {
                let project = project_in(&state, self.members(), str_arg("projectId").as_deref(), actor)?;
                let pid = id(&project);
                let unread_only = a["unreadOnly"] != json!(false);
                Ok(Value::Array(
                    model::messages(&state)
                        .iter()
                        .filter(|m| {
                            text(m, "projectId") == Some(pid)
                                && actor.is_none_or(|act| text(m, "toCellId") == Some(act))
                                && (!unread_only || !has(m, "readAt"))
                        })
                        .skip(num_arg("offset", 0))
                        .take(num_arg("limit", 50))
                        .cloned()
                        .collect(),
                ))
            }
            "wait_for" => {
                let told = self.wait_for(a, actor, cancel).await?;
                if let Some(act) = actor {
                    self.hear(act, list(&told, "tasks").iter().filter(|t| is_closed(t)).map(|t| id(t).to_string()));
                }
                Ok(told)
            }
            "acknowledge_message" => {
                let wanted = str_arg("messageId").unwrap_or_default();
                let Some(message) = model::messages(&state).iter().find(|m| id(m) == wanted) else {
                    return fail("Message not found.");
                };
                project_in(&state, self.members(), text(message, "projectId"), actor)?;
                if actor.is_some_and(|act| text(message, "toCellId") != Some(act)) {
                    return fail("Only the recipient can acknowledge a message.");
                }
                self.edit(batch, |s| {
                    for m in model::items_mut(s, "messages") {
                        if id(m) == wanted && m.is_object() {
                            m["readAt"] = json!(now);
                        }
                    }
                    Ok(())
                })?;
                Ok(json!({ "acknowledged": true }))
            }
            "set_paused" => {
                let paused = a["paused"] == json!(true);
                self.edit(false, |s| {
                    match paused {
                        true => drop(model::automation_mut(s).insert("paused".into(), json!(true))),
                        false => model::end_pause(s),
                    }
                    Ok(())
                })?;
                Ok(json!({ "paused": paused }))
            }
            "set_role" => {
                let cell = str_arg("cellId").unwrap_or_default();
                let role = a.get("role").cloned().unwrap_or(Value::Null);
                let Some((project, _, c)) = model::find(&state, &cell) else { return fail(AGENT_NOT_FOUND) };
                if !model::is_agent_cell(&state, &c) {
                    return fail(AGENT_NOT_FOUND);
                }
                let detail = role.as_str().unwrap_or("disabled").to_string();
                self.edit(false, |s| {
                    let had = model::find(s, &cell).and_then(|(_, _, c)| c.get("role").filter(|r| truthy(Some(r))).cloned());
                    let role = (!role.is_null()).then(|| role.clone());
                    // What the user chooses replaces what an agent was allowed once. The role it has is no choice: that is the
                    // button that starts an agent of a team again.
                    if had != role {
                        model::update_cell(s, &cell, &[("role", role), (model::TEAM, None)]);
                    }
                    model::log(s, id(&project), "role", &detail, Some(&cell), now);
                    Ok(())
                })?;
                Ok(json!({ "cellId": cell, "role": role }))
            }
            "deliver_task" => self.deliver_as(Kind::Task, &str_arg("taskId").unwrap_or_default(), actor, true).await,
            "deliver_message" => self.deliver_as(Kind::Message, &str_arg("messageId").unwrap_or_default(), actor, true).await,
            "remove_items" => {
                let project = project_in(&state, self.members(), str_arg("projectId").as_deref(), actor)?;
                let pid = id(&project).to_string();
                let ids: Option<HashSet<String>> =
                    a.get("ids").and_then(Value::as_array).map(|l| l.iter().map(|v| js::to_string(Some(v))).collect());
                let kind = str_arg("kind").unwrap_or_default();
                let mut removed = 0usize;
                self.edit(false, |s| {
                    // A closed task an open task still depends on stays (its result is what unblocks the other one).
                    let needed: HashSet<String> = model::tasks(s)
                        .iter()
                        .filter(|t| !is_closed(t))
                        .flat_map(|t| list(t, "dependsOn").iter().map(|d| js::to_string(Some(d))))
                        .collect();
                    let gone = |item: &Value, finished: bool| {
                        text(item, "projectId") == Some(pid.as_str())
                            && finished
                            && ids.as_ref().is_none_or(|ids| ids.contains(id(item)))
                            && !needed.contains(id(item))
                    };
                    let key = if kind == "task" { "tasks" } else { "messages" };
                    let before = model::items_mut(s, key).len();
                    model::items_mut(s, key).retain(|item| {
                        let finished = if key == "tasks" { is_closed(item) } else { has(item, "readAt") };
                        !gone(item, finished)
                    });
                    removed = before - model::items_mut(s, key).len();
                    Ok(())
                })?;
                Ok(json!({ "removed": removed }))
            }
            "mark_pasted" => {
                let (kind, wanted) = (str_arg("kind").unwrap_or_default(), str_arg("id").unwrap_or_default());
                self.edit(false, |s| {
                    let key = if kind == "task" { "tasks" } else { "messages" };
                    for item in model::items_mut(s, key) {
                        if id(item) == wanted
                            && let Some(o) = item.as_object_mut()
                        {
                            o.insert("delivery".into(), json!("pasted"));
                            o.shift_remove("deliveryError");
                        }
                    }
                    Ok(())
                })?;
                Ok(json!({ "pasted": true }))
            }
            _ => fail("Unknown operation."),
        }
    }

    /// Whether `actor` may read the task: its own, a coordinator every one of the project, a lead those of its team.
    pub(super) fn sees_task(&self, state: &Value, actor: &str, task: &Value) -> bool {
        let agent = text(task, "cellId").unwrap_or_default();
        agent == actor || leads_in(state, self.members(), Some(actor), agent, Some(task)).is_ok()
    }

    /// The project's agents. An agent does not see those of a team it has nothing to do with, and in a team only its own.
    fn list_agents(&self, state: &Value, project: &Value, actor: Option<&str>, now: i64) -> Vec<Value> {
        let in_team = actor.and_then(|act| model::find(state, act)).is_some_and(|(_, _, cell)| model::team_of(&cell).is_some());
        let mut rows = Vec::new();
        for tab in list(project, "tabs") {
            for cell in list(tab, "cells") {
                if !model::is_agent_cell(state, cell) {
                    continue;
                }
                if (in_team || truthy(cell.get("role"))) && !same_team(state, actor, cell) {
                    continue;
                }
                let cid = id(cell);
                let profile = crate::automation::profile(state, cell.get("profileId"));
                let mut o = Map::new();
                o.insert("cellId".into(), json!(cid));
                put(&mut o, "name", cell.get("name").filter(|n| !n.is_null()).or(profile.and_then(|p| p.get("name"))).cloned());
                put(&mut o, "gridId", tab.get("id").cloned());
                put(&mut o, "gridName", tab.get("name").cloned());
                put(&mut o, "gridColor", tab.get("color").cloned());
                put(&mut o, "profileId", cell.get("profileId").cloned());
                put(&mut o, "model", cell.get("model").cloned());
                put(&mut o, "color", cell.get("color").cloned());
                o.insert("role".into(), cell.get("role").cloned().unwrap_or(Value::Null));
                o.insert("status".into(), json!(self.statuses.get(cid).unwrap_or_else(|| "unknown".into())));
                put(&mut o, "cwd", model::cell_cwd(project, cell));
                o.insert("kind".into(), json!("cell"));
                let mcp = if truthy(cell.get("role")) { self.connection(cid).unwrap_or("off") } else { "off" };
                o.insert("mcp".into(), json!(mcp));
                if let Some(since) = self.statuses.since(cid) {
                    o.insert("since".into(), js::num(js::round(((now - since) as f64 / 1000.0).max(0.0))));
                }
                if let Some(code) = self.book.lock().exit_codes.get(cid) {
                    o.insert("lastExitCode".into(), json!(code));
                }
                if let Some(usage) = self.deps.context_of(cid) {
                    let mut c = Map::new();
                    for k in ["percent", "tokens", "window"] {
                        put(&mut c, k, usage.get(k).cloned());
                    }
                    o.insert("context".into(), Value::Object(c));
                }
                o.insert("tasks".into(), open_tasks(state, cid));
                rows.push(Value::Object(o));
            }
        }
        if !in_team {
            rows.extend(self.deps.agent_threads(id(project)).iter().map(|info| self.thread_row(state, project, info, now)));
        }
        rows
    }

    /// A team thread in list_agents: a cell's row without a grid, a profile and a terminal.
    fn thread_row(&self, state: &Value, project: &Value, info: &AgentThreadInfo, now: i64) -> Value {
        let cid = thread_actor(&info.thread_id);
        let mut o = Map::new();
        o.insert("cellId".into(), json!(cid));
        o.insert("name".into(), json!(info.name));
        o.insert("provider".into(), json!(info.provider));
        put(&mut o, "color", info.color.clone().map(Value::String));
        o.insert("role".into(), json!(info.role.as_str()));
        o.insert("status".into(), json!(self.statuses.get(&cid).unwrap_or_else(|| "unknown".into())));
        put(&mut o, "cwd", project.get("path").cloned());
        o.insert("kind".into(), json!("thread"));
        o.insert("running".into(), json!(info.running));
        o.insert("mcp".into(), json!(self.connection(&cid).unwrap_or("off")));
        if let Some(since) = self.statuses.since(&cid) {
            o.insert("since".into(), js::num(js::round(((now - since) as f64 / 1000.0).max(0.0))));
        }
        o.insert("tasks".into(), open_tasks(state, &cid));
        Value::Object(o)
    }

    /// `create_task`, or only the look at it.
    fn create_or_look(&self, input: Value, actor: Option<&str>, looks: bool) -> BoxFuture<'static, Result<Value, OpError>> {
        let (me, actor) = (self.arc(), actor.map(str::to_string));
        Box::pin(async move { me.run("create_task".into(), input, actor, None, None, looks).await })
    }

    async fn update_task(self: &Arc<Self>, a: Value, actor: Option<&str>, looks: bool) -> Result<Value, OpError> {
        let state = self.state.get();
        let task_id = js::to_string(a.get("taskId"));
        let Some(task) = model::tasks(&state).iter().find(|t| id(t) == task_id).cloned() else {
            return fail("Task not found.");
        };
        project_in(&state, self.members(), text(&task, "projectId"), actor)?;
        let task_cell = text(&task, "cellId").unwrap_or_default().to_string();
        if actor.is_some_and(|act| act != task_cell) {
            leads_in(&state, self.members(), actor, &task_cell, Some(&task))?;
        }
        if let Some(cell) = a.get("cellId").and_then(Value::as_str) {
            return self.reassign(&task, cell, actor, looks).await;
        }
        if looks {
            return fail(PAUSED);
        }
        let Some(status) = a.get("status").and_then(Value::as_str).map(str::to_string) else {
            return fail("Pass status (in_progress, blocked, completed, cancelled), or cellId to reassign the task.");
        };
        if is_closed(&task) {
            return fail(format!(
                "Task is already closed ({}) and cannot be reopened; update_task {{taskId, cellId}} makes a new task of a cancelled one.",
                js::to_string(task.get("status"))
            ));
        }
        let blocked = TaskIndex::new(model::tasks(&state)).blocked_by(&task);
        if status == "in_progress" && !blocked.is_empty() {
            return fail(format!("Task dependencies have not completed: blockedBy [{}]; wait_for them.", blocked.join(", ")));
        }
        if status == "completed" && !truthy(a.get("result")) {
            return fail("Completed tasks require a result: pass result {summary, files, tests}.");
        }
        if status == "blocked" && !truthy(a.get("blockedReason")) {
            return fail("Blocked tasks require a reason: pass blockedReason.");
        }
        let now = self.now();
        let mut next = task.as_object().cloned().unwrap_or_default();
        next.insert("status".into(), json!(status));
        set_opt(&mut next, "result", a.get("result").cloned());
        set_opt(&mut next, "blockedReason", a.get("blockedReason").cloned());
        next.insert("updatedAt".into(), json!(now));
        let next = Value::Object(next);
        let (pid, title) = (js::to_string(task.get("projectId")), js::to_string(task.get("title")));
        let item = next.clone();
        self.edit(actor.is_some(), |s| {
            for t in model::items_mut(s, "tasks") {
                if id(t) == task_id {
                    *t = item.clone();
                }
            }
            // The conductor of a channel says it too once the turn of the task began.
            if status != "in_progress" || text(&task, "status") != Some("in_progress") {
                model::log(s, &pid, &format!("task_{status}"), &title, actor, now);
            }
            Ok(())
        })?;
        // Only the agent's own report says what it does now; a coordinator closing a dead worker's task must not hide "exited".
        // A thread has no terminal; its own call shows that it runs.
        let alive = (as_thread(&task_cell).is_some() || self.deps.is_cell_running(&task_cell).unwrap_or(true))
            && self.statuses.get(&task_cell).as_deref() != Some("exited");
        if status != "cancelled" && actor == Some(task_cell.as_str()) && alive {
            let s = match status.as_str() {
                "in_progress" => "working",
                "blocked" => "needs_attention",
                _ => "ready",
            };
            self.statuses.set_told(&task_cell, s);
        }
        if is_closed(&next) {
            if let Some(act) = actor.filter(|act| *act != task_cell) {
                self.hear(act, [task_id.clone()]);
            }
            self.take_back(&task_cell, &task_id).await;
        }
        if status == "completed" {
            self.deliver_ready(&task_id).await;
        }
        Ok(next)
    }

    /// update_task {taskId, cellId} (coordinator): a queued task moves to another agent and is delivered there; a cancelled
    /// one becomes a new task for that agent (teamPanel.reassignInput). Others cannot move.
    async fn reassign(self: &Arc<Self>, task: &Value, cell: &str, actor: Option<&str>, looks: bool) -> Result<Value, OpError> {
        let state = self.state.get();
        coordinator_in(&state, self.members(), actor)?;
        let found = target_in(&state, self.members(), cell, actor)?;
        if task.get("projectId").and_then(Value::as_str) != Some(found.project_id()) {
            return fail("Target must be an agent of the task's project: see list_agents.");
        }
        let status = text(task, "status").unwrap_or_default();
        if status == "completed" {
            return fail("Task is already completed; use create_task for new work.");
        }
        // Who moves it may not be who wrote it.
        if self.takes_text(cell, text(task, "fromCellId")).is_err() {
            self.takes_text(cell, actor)?;
            return fail(WRITTEN_BY_ANOTHER);
        }
        if status == "cancelled" {
            let mut input = json!({ "cellId": cell, "title": task.get("title"), "prompt": task.get("prompt") });
            if !list(task, "dependsOn").is_empty() {
                input["dependsOn"] = task["dependsOn"].clone();
            }
            return self.create_or_look(input, actor, looks).await;
        }
        if status != "queued" {
            return fail(format!(
                "Only a queued task can move to another agent (this one is {status}); cancel it and create_task instead."
            ));
        }
        if text(task, "cellId") == Some(cell) {
            return Ok(task.clone());
        }
        // Another agent gets the task: that waits like a new one, unlike a word about its state.
        if looks || actor.is_some() && model::paused(&state) {
            return fail(PAUSED);
        }
        let now = self.now();
        let mut next = task.as_object().cloned().unwrap_or_default();
        next.insert("cellId".into(), json!(cell));
        next.insert("delivery".into(), json!("pending"));
        next.shift_remove("deliveryError");
        next.insert("updatedAt".into(), json!(now));
        let next = Value::Object(next);
        let task_id = id(task).to_string();
        let (pid, title) = (js::to_string(task.get("projectId")), js::to_string(task.get("title")));
        let item = next.clone();
        self.edit(actor.is_some(), |s| {
            for t in model::items_mut(s, "tasks") {
                if id(t) == task_id {
                    *t = item.clone();
                }
            }
            model::log(s, &pid, "task_reassigned", &title, actor, now);
            Ok(())
        })?;
        self.take_back(text(task, "cellId").unwrap_or_default(), &task_id).await;
        let _ = self.deliver(Kind::Task, &task_id, actor).await;
        Ok(model::tasks(&self.state.get()).iter().find(|t| id(t) == task_id).cloned().unwrap_or(next))
    }

    // ── delivery ──────────────────────────────────────────────────────────────

    /// The notice of a thread may hold the whole task and waits in its queue: without this the thread would still do it.
    async fn take_back(&self, agent: &str, task: &str) {
        if let Some(thread) = as_thread(agent) {
            self.deps.take_back_thread(thread, task).await;
        }
    }

    /// `from`: who wrote the text (None: the user).
    fn takes_text(&self, agent: &str, from: Option<&str>) -> Result<(), OpError> {
        as_thread(agent).map_or(Ok(()), |thread| self.deps.thread_takes_text(thread, from).map_err(OpError::Message))
    }

    async fn deliver(self: &Arc<Self>, kind: Kind, item_id: &str, actor: Option<&str>) -> Result<Value, OpError> {
        self.deliver_as(kind, item_id, actor, false).await
    }

    /// `is_asked`: the call asks for just that, so it hears of the pause as a refusal, and the item stays as it is.
    async fn deliver_as(
        self: &Arc<Self>,
        kind: Kind,
        item_id: &str,
        actor: Option<&str>,
        is_asked: bool,
    ) -> Result<Value, OpError> {
        let state = self.state.get();
        let key = if kind == Kind::Task { "tasks" } else { "messages" };
        let Some(item) =
            model::list(state.get("automation").unwrap_or(&Value::Null), key).iter().find(|i| id(i) == item_id).cloned()
        else {
            return fail("Inbox item not found.");
        };
        project_in(&state, self.members(), text(&item, "projectId"), actor)?;
        let cell = text(&item, if kind == Kind::Task { "cellId" } else { "toCellId" }).unwrap_or_default().to_string();
        if actor.is_some_and(|act| kind == Kind::Task && act != cell) {
            leads_in(&state, self.members(), actor, &cell, Some(&item))?;
        }
        if actor.is_some_and(|act| kind == Kind::Message && text(&item, "fromCellId") != Some(act)) {
            return fail("Only the sender can retry delivery.");
        }
        if kind == Kind::Task && is_closed(&item) {
            return fail("Task is already closed.");
        }
        let delivery = item.get("delivery").cloned().unwrap_or(Value::Null);
        if kind == Kind::Task {
            let blocked = TaskIndex::new(model::tasks(&state)).blocked_by(&item);
            if !blocked.is_empty() {
                return Ok(json!({ "delivery": delivery, "blockedBy": blocked }));
            }
        }
        {
            let mut book = self.book.lock();
            if text(&item, "delivery") != Some("pending") || book.delivering.contains(item_id) {
                return Ok(json!({ "delivery": delivery }));
            }
            book.delivering.insert(item_id.to_string());
        }
        let outcome: Result<(), String> = async {
            let state = self.state.get();
            target_in(&state, self.members(), &cell, actor).map_err(|e| e.describe())?;
            self.takes_text(&cell, text(&item, "fromCellId")).map_err(|e| e.describe())?;
            // After what no end of the pause would change.
            if model::paused(&state) {
                return Err(PAUSED.to_string());
            }
            // A short notice, not the text: the agent reads the item itself (read_inbox), so nothing long is typed.
            let from = match item.get("fromCellId").filter(|f| truthy(Some(f))) {
                Some(f) => {
                    let f = js::to_string(Some(f));
                    self.members()
                        .find(&state, &f)
                        .and_then(|a| a.cell.get("name").filter(|n| !n.is_null()).map(|n| js::to_string(Some(n))))
                        .unwrap_or(f)
                }
                None => "the user".to_string(),
            };
            let notice = if kind == Kind::Task {
                let title = utf16::slice(text(&item, "title").unwrap_or_default(), 0, 80);
                format!("unimux: new task {item_id} \"{title}\" from {from}: read_inbox")
            } else {
                format!("unimux: new message {item_id} from {from}: read_inbox")
            };
            match as_thread(&cell) {
                Some(thread) => self.deps.deliver_thread(thread, &notice).await,
                None => self.deps.deliver(&cell, &notice).await,
            }
        }
        .await;
        self.book.lock().delivering.remove(item_id);
        let error = outcome.err();
        if is_asked && error.as_deref() == Some(PAUSED) {
            return fail(PAUSED);
        }
        let status = if error.is_some() { "pending" } else { "native" };
        let e = error.clone();
        self.edit(actor.is_some(), |s| {
            for i in model::items_mut(s, key) {
                if id(i) == item_id
                    && let Some(o) = i.as_object_mut()
                {
                    o.insert("delivery".into(), json!(status));
                    set_opt(o, "deliveryError", e.clone().map(Value::String));
                }
            }
            Ok(())
        })?;
        let mut out = Map::new();
        out.insert("delivery".into(), json!(status));
        set_opt(&mut out, "deliveryError", error.map(Value::String));
        Ok(Value::Object(out))
    }

    /// A task completed: the pending tasks that waited only for it are delivered now (create_task dependsOn, create_grid after).
    async fn deliver_ready(self: &Arc<Self>, completed: &str) {
        let state = self.state.get();
        let index = TaskIndex::new(model::tasks(&state));
        let ready: Vec<String> = model::tasks(&state)
            .iter()
            .filter(|t| {
                text(t, "status") == Some("queued")
                    && text(t, "delivery") == Some("pending")
                    && list(t, "dependsOn").iter().any(|d| d.as_str() == Some(completed))
                    && index.blocked_by(t).is_empty()
            })
            .map(|t| id(t).to_string())
            .collect();
        for task in ready {
            let _ = self.deliver(Kind::Task, &task, None).await;
        }
    }

    /// The pause ended: what it held is told now. An agent that does not run hears of it once it starts.
    async fn deliver_held(self: &Arc<Self>) {
        let state = self.state.get();
        let is_told = |item: &&Value| text(item, "deliveryError") == Some(PAUSED);
        if [model::tasks(&state), model::messages(&state)].into_iter().flatten().any(|item| is_told(&item)) {
            let _ = self.edit(false, |s| {
                for key in ["tasks", "messages"] {
                    for item in model::items_mut(s, key).iter_mut().filter(|item| is_told(&&**item)) {
                        if let Some(item) = item.as_object_mut() {
                            item.shift_remove("deliveryError");
                        }
                    }
                }
                Ok(())
            });
        }
        let waits = |item: &&Value| text(item, "delivery") == Some("pending");
        let tasks = model::tasks(&state).iter().filter(|task| waits(task) && !is_closed(task)).filter_map(|t| text(t, "cellId"));
        let messages = model::messages(&state).iter().filter(waits).filter_map(|message| text(message, "toCellId"));
        let mut agents: Vec<&str> = Vec::new();
        for agent in tasks.chain(messages) {
            if !agents.contains(&agent) {
                agents.push(agent);
            }
        }
        for agent in agents.into_iter().filter(|agent| as_thread(agent).is_some() || self.runs(agent)) {
            self.deliver_pending_to(agent).await;
        }
    }

    /// The agent started: its pending items (not told while it did not run) are told now.
    async fn deliver_pending_to(self: &Arc<Self>, cell: &str) {
        let state = self.state.get();
        if model::paused(&state) || self.statuses.get(cell).as_deref() == Some("exited") {
            return;
        }
        let index = TaskIndex::new(model::tasks(&state));
        let tasks: Vec<String> = model::tasks(&state)
            .iter()
            .filter(|t| {
                text(t, "cellId") == Some(cell)
                    && text(t, "status") == Some("queued")
                    && text(t, "delivery") == Some("pending")
                    && index.blocked_by(t).is_empty()
            })
            .map(|t| id(t).to_string())
            .collect();
        for task in tasks {
            let _ = self.deliver(Kind::Task, &task, None).await;
        }
        let messages: Vec<String> = model::messages(&state)
            .iter()
            .filter(|m| text(m, "toCellId") == Some(cell) && !has(m, "readAt") && text(m, "delivery") == Some("pending"))
            .map(|m| id(m).to_string())
            .collect();
        for message in messages {
            let _ = self.deliver(Kind::Message, &message, None).await;
        }
    }
}

/// Makes room for one more item of the project; an error when there is none.
fn make_room_for(state: &mut Value, now: i64, kind: Kind, project: &str) -> Result<(), String> {
    let (one, is_task) = (Some((project, 1)), kind == Kind::Task);
    model::make_room(state, now, one.filter(|_| is_task), one.filter(|_| !is_task));
    let (items, limit) =
        if is_task { (model::tasks(state), task_limit as fn() -> String) } else { (model::messages(state), message_limit as _) };
    if model::project_count(items, project) >= model::PROJECT_ITEM_LIMIT { Err(limit()) } else { Ok(()) }
}

/// Whether [`make_room_for`] would find room, without a change.
fn has_room(state: &Value, now: i64, kind: Kind, project: &str) -> Result<(), String> {
    make_room_for(&mut state.clone(), now, kind, project)
}

/// The agent's open tasks in a list_agents row.
fn open_tasks(state: &Value, agent: &str) -> Value {
    let open = model::tasks(state).iter().filter(|t| text(t, "cellId") == Some(agent) && !is_closed(t)).map(|t| {
        let mut r = Map::new();
        for k in ["id", "title", "status"] {
            put(&mut r, k, t.get(k).cloned());
        }
        Value::Object(r)
    });
    Value::Array(open.collect())
}

/// `key: value` of an object literal: `undefined` (None) leaves the key out.
pub(crate) fn put(o: &mut Map<String, Value>, key: &str, value: Option<Value>) {
    if let Some(v) = value {
        o.insert(key.to_string(), v);
    }
}

/// `{...o, key: value}`: `undefined` removes the key (JSON.stringify drops it), a value replaces it in place.
pub(crate) fn set_opt(o: &mut Map<String, Value>, key: &str, value: Option<Value>) {
    match value {
        Some(v) => {
            o.insert(key.to_string(), v);
        }
        None => {
            o.shift_remove(key);
        }
    }
}

/// `item.key !== undefined` after a JSON round trip (`readAt`): present and not null.
pub(crate) fn has(item: &Value, key: &str) -> bool {
    item.get(key).is_some_and(|v| !v.is_null())
}

impl Automation for AutomationService {
    fn state(&self) -> Arc<Value> {
        self.state.get()
    }
    fn role_of(&self, cell: &str) -> Option<Role> {
        self.role(cell).as_deref().and_then(Role::parse)
    }
    fn card(&self, actor: &str) -> Option<ActorCard> {
        if as_thread(actor).is_none() {
            return card_in_state(&self.state.get(), actor);
        }
        let found = self.members().find(&self.state.get(), actor)?;
        let field = |v: &Value, key: &str| v.get(key).cloned();
        Some(ActorCard {
            name: field(&found.cell, "name"),
            project_id: field(&found.project, "id"),
            project_name: field(&found.project, "name"),
        })
    }
    fn prompts_shown(&self, cell: &str) -> Arc<Mutex<HashSet<String>>> {
        self.book.lock().shown.entry(cell.to_string()).or_default().clone()
    }
    fn execute(
        &self,
        op: &str,
        args: Value,
        actor: &str,
        cancel: Option<CancellationToken>,
    ) -> BoxFuture<'static, Result<Value, OpError>> {
        self.execute_op(op, args, Some(actor), cancel)
    }
    fn execute_app(&self, op: &str, args: Value, actor: &str, scope: AppScope) -> BoxFuture<'static, Result<Value, OpError>> {
        self.execute_scoped(op, args, actor, scope)
    }
    fn look(&self, op: &str, args: Value, actor: &str) -> BoxFuture<'static, Option<OpError>> {
        let (me, op, actor) = (self.arc(), op.to_string(), actor.to_string());
        Box::pin(async move {
            if !LOOKED_AT.contains(&op.as_str()) {
                return Some(OpError::message(PAUSED));
            }
            me.run(op, args, Some(actor), None, None, true).await.err()
        })
    }
}
