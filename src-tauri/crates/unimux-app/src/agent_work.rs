//! What agents do outside the terminal cells: the threads of Agent mode, the runs of workflows and the starts of routines.
//! The questions of the window at the quit, before an update and before a project is removed name it next to the cells
//! (`splitChatWork` of `src/shared/agentWork.ts`). Nothing is started to find out.
//!
//! [`wire`] stops it when its project is removed.

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Weak};

use serde::Serialize;
use serde_json::Value;
use unimux_chat::{AutomationOrigin, ChatService, ChatThread, ThreadFilter, ThreadStatus};
use unimux_core::i18n::translate;
use unimux_routines::{RoutineTarget, RunState, RunStatus};

use crate::chat_wiring::chat_if_running;
use crate::context::AppContext;
use crate::mcp_app::caller::thread_name;

/// A thread in the middle of a turn.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BusyThread {
    pub id: String,
    pub project_id: String,
    pub label: String,
    /// The turn waits for an answer of the user, about since then (ms).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub asking_since: Option<i64>,
}

/// An open run of a workflow, or a start of a routine.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BusyRun {
    pub id: String,
    pub project_id: String,
    pub label: String,
    /// Who does its step now: a thread id or "cell:<id>".
    #[serde(skip_serializing_if = "Option::is_none")]
    pub worker: Option<String>,
    /// It does not go on by itself: it waits for an approval, for the reset of a limit or for the end of the pause. It
    /// outlives a restart and ends only with its project.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub waits: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct ChatWork {
    pub threads: Vec<BusyThread>,
    pub runs: Vec<BusyRun>,
}

impl ChatWork {
    /// Whether something works and does not only wait for the user. What a cell does for a run counts unless that cell
    /// `is_asking`: `splitChatWork` of the window says the same, so a question always has somebody to name.
    fn works(&self, is_asking: impl Fn(&str) -> bool) -> bool {
        let thread_of = |run: &BusyRun| self.threads.iter().any(|t| Some(&t.id) == run.worker.as_ref());
        let asks = |run: &BusyRun| run.worker.as_deref().and_then(|w| w.strip_prefix("cell:")).is_some_and(&is_asking);
        self.threads.iter().any(|t| t.asking_since.is_none())
            || self.runs.iter().any(|run| !run.waits && !thread_of(run) && !asks(run))
    }

    /// The names of what ends with `project`, also of the runs that wait; a run whose thread is there goes by the thread.
    pub fn names_in(&self, project: &str) -> Vec<String> {
        let threads = self.threads.iter().filter(|t| t.project_id == project).map(|t| t.label.clone());
        let runs = self.runs.iter().filter(|run| run.project_id == project);
        let own = runs.filter(|run| !self.threads.iter().any(|t| Some(&t.id) == run.worker.as_ref()));
        threads.chain(own.map(|run| run.label.clone())).collect()
    }
}

/// Every thread: an archived one works too when the user writes in it.
fn every_thread(chat: &ChatService) -> Vec<ChatThread> {
    chat.list(&ThreadFilter { include_archived: true, ..ThreadFilter::default() })
}

/// The run that made a thread.
fn run_of(automation: Option<AutomationOrigin>) -> Option<String> {
    match automation? {
        AutomationOrigin::Routine { run_id, .. } | AutomationOrigin::Workflow { run_id, .. } => Some(run_id),
        AutomationOrigin::Conductor { .. } => None,
    }
}

/// What a chat is called, also one without a title yet.
pub(crate) fn named(ctx: &AppContext, title: String) -> String {
    if title.trim().is_empty() { translate(&crate::lifecycle::language(ctx), "Nowy wątek", &[]) } else { title }
}

/// What works now, and the runs that wait.
pub fn collect(ctx: &AppContext) -> ChatWork {
    let mut work = ChatWork::default();
    // The busy thread that a run made: its id is noted in the run only once the turn was sent.
    let mut made_by: HashMap<String, String> = HashMap::new();
    if let Some(chat) = chat_if_running(ctx) {
        // Before the threads: one that gets there meanwhile is in both, not in none.
        let starting = chat.starting();
        let busy = |t: &ChatThread| {
            use ThreadStatus::{NeedsYou, Resuming, Starting, Working};
            matches!(t.status, Starting | Resuming | Working | NeedsYou)
        };
        for t in every_thread(&chat).into_iter().filter(busy) {
            // Of a title that was a notice of unimux nothing but the agent may be left.
            let label = if t.title.trim().is_empty() { named(ctx, String::new()) } else { thread_name(ctx, &t) };
            made_by.extend(run_of(t.automation).map(|run| (run, t.id.0.clone())));
            work.threads.push(BusyThread {
                id: t.id.0,
                project_id: t.project_id,
                label,
                asking_since: (t.status == ThreadStatus::NeedsYou).then_some(t.updated_at),
            });
        }
        for t in starting {
            if work.threads.iter().any(|known| known.id == t.id.0) {
                continue;
            }
            made_by.extend(run_of(t.automation).map(|run| (run, t.id.0.clone())));
            work.threads.push(BusyThread {
                id: t.id.0,
                project_id: t.project_id,
                label: named(ctx, t.title),
                asking_since: None,
            });
        }
    }
    let Some(service) = ctx.routines.get() else { return work };
    for run in service.workflows.runner.runs(None) {
        if run.is_open() && !run.read_only {
            let waits = run.status == RunState::WaitingApproval || run.waits_for.is_some();
            let label = service.workflows.store.get(&run.workflow_id).map(|w| w.name).unwrap_or_default();
            let made = || made_by.get(&run.run_id).filter(|_| run.status == RunState::WaitingTurn).cloned();
            let worker = run.worker().map(str::to_string).or_else(made);
            work.runs.push(BusyRun { id: run.run_id, project_id: run.project_id, label, worker, waits });
        }
    }
    for routine in service.engine.list() {
        // From its start on the thread or the cell tells about it. A prompt that waits in a cell is still there after a quit.
        let starting = |run: &unimux_routines::RoutineRun| run.status == RunStatus::Queued && !run.waits_in_cell();
        if let Some(run) = service.engine.history(&routine.id).into_iter().find(starting) {
            let (RoutineTarget::Agent { project_id, .. } | RoutineTarget::Cell { project_id, .. }) = routine.target;
            let worker = made_by.get(&run.id).cloned();
            work.runs.push(BusyRun { id: run.id, project_id, label: routine.name, worker, waits: false });
        }
    }
    work
}

/// Whether something works and does not only wait.
pub fn works(ctx: &AppContext) -> bool {
    collect(ctx).works(|cell| ctx.os.get().is_some_and(|os| os.taskbar.is_asking(cell)))
}

/// Whether the end of unimux asks about work that it cuts off, here and in the cells: a setting of the user.
pub fn asks_when_working(ctx: &AppContext) -> bool {
    ctx.state.get().pointer("/settings/confirmCloseWorking") != Some(&Value::Bool(false))
}

/// A project that is removed takes its threads and runs with it, like its cells.
pub fn wire(ctx: &Arc<AppContext>) {
    let weak = Arc::downgrade(ctx);
    ctx.cells.on_state_changed("chat", move |previous, next| {
        let kept = project_ids(next);
        let gone: HashSet<String> = project_ids(previous).difference(&kept).map(|id| id.to_string()).collect();
        if !gone.is_empty() {
            tauri::async_runtime::spawn(stop_in(weak.clone(), gone));
        }
    });
}

fn project_ids(state: &Value) -> HashSet<&str> {
    let projects = state.get("projects").and_then(Value::as_array).into_iter().flatten();
    projects.filter_map(|p| p.get("id")?.as_str()).collect()
}

/// Cancels the open runs of the projects, then stops and archives their threads: no list shows them any more.
async fn stop_in(ctx: Weak<AppContext>, projects: HashSet<String>) {
    let Some(ctx) = ctx.upgrade().filter(|ctx| !ctx.lifecycle.is_quitting()) else { return };
    if let Some(service) = ctx.routines.get() {
        // First, so that no run starts its next step meanwhile.
        for run in service.workflows.runner.runs(None) {
            if run.is_open() && !run.read_only && projects.contains(&run.project_id) {
                service.workflows.cancel(&run.run_id).await;
            }
        }
    }
    let Some(chat) = chat_if_running(&ctx) else { return };
    // An archived thread may have been opened again; a project that is gone starts no new session (`ChatDeps::project_root`).
    let its = |t: &ChatThread| projects.contains(&t.project_id) && (!t.archived || chat.is_live(&t.id));
    let threads: Vec<ChatThread> = every_thread(&chat).into_iter().filter(its).collect();
    let stops = futures::future::join_all(threads.iter().map(|t| chat.archive(&t.id, true))).await;
    for error in stops.into_iter().filter_map(Result::err) {
        ctx.crash.warn(&format!("chat: could not stop a thread of a removed project: {error}"));
    }
}

#[cfg(test)]
#[path = "agent_work_tests.rs"]
mod tests;
