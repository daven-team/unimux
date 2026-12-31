//! 1.3.0 (plan 10): the routines ("Harmonogram") in the app. [`RoutineService`] is made by the first call that needs it, and
//! at the start of unimux only when the user turned routines on. It runs the engine of `unimux-routines` over
//! [`deps::AppRoutineDeps`], tells the windows about changes (`routines:changed`) and tells the engine how the threads that
//! its runs started ended ([`RunObserver`], which the chat service gets when it is made). The workflows of the same service
//! are in [`workflows`], the waits of the agents in [`waits`].

use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::{Arc, Weak};
use std::time::Duration;

use parking_lot::Mutex;
use serde::Serialize;
use serde_json::Value;
use tokio::sync::{Notify, mpsc};
use tokio_util::sync::CancellationToken;
use unimux_agents::hooks::HookSignal;
use unimux_chat::{
    AutomationOrigin, ChatThread, ThreadFilter, ThreadId, ThreadObserver, ThreadStatus, TurnEnd, TurnOrigin, TurnStatus,
};
use unimux_ipc::Scope;
use unimux_mcp::automation_tools::NOT_YOURS;
use unimux_mcp::service::model;
use unimux_routines::{
    Agreed, CalendarEntry, Routine, RoutineEngine, RoutineRun, RoutineStore, RoutineTarget, RunStatus, Trigger, TurnResult,
    Workflow, WorkflowRunner, due_between, run_timer,
};

use crate::chat_wiring::chat_if_running;
use crate::context::AppContext;
use crate::ledger_wiring::after_first_paint;
use crate::lifecycle::wind_down::phase;
use crate::saved_data::tell_partly;
use deps::AppRoutineDeps;
use scripts::{ScriptOwner, forget_consent};
pub use starts::{cli_of, shown};
use waits::{Waits, notified_later, run_timeouts};
use webhook::HookListener;
use workflows::{Workflows, at_rest, runs_dir};

pub mod agreed;
pub mod deps;
pub mod scripts;
mod starts;
pub mod waits;
pub mod webhook;
pub mod workflows;

/// How far ahead `routines:list` looks, and how many runs it answers for each routine.
const AHEAD_MS: i64 = 7 * 24 * 3_600_000;
const AHEAD_RUNS: usize = 50;

/// How long a thread at rest must stay so before a run that should go on there counts as over.
const STRAY_AFTER: Duration = Duration::from_millis(if cfg!(test) { 100 } else { 2000 });

// What `RoutineService::no_update` tells an agent.
const NOT_QUIET: &str = "The user wants to hear about every run of this routine: write your answer.";
const OVER: &str = "This run is over.";

/// A routine as `routines:list` answers it.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RoutineView {
    #[serde(flatten)]
    pub routine: Routine,
    pub next_runs: Vec<i64>,
    pub last_run: Option<RoutineRun>,
}

pub struct RoutineService {
    pub engine: Arc<RoutineEngine>,
    pub workflows: Arc<Workflows>,
    pub waits: Arc<Waits>,
    listener: Arc<HookListener>,
    deps: Arc<AppRoutineDeps>,
    ctx: Weak<AppContext>,
    /// The threads of runs whose turn or session ended, in order.
    ends: mpsc::UnboundedSender<ThreadEnd>,
    /// Held while the switch of the settings is read and followed, so that the last change wins.
    following: Mutex<()>,
}

impl RoutineService {
    /// The service of this run, made on the first call. That one reads the file of the routines, so not on the main thread.
    pub fn ensure(ctx: &Arc<AppContext>) -> Arc<RoutineService> {
        ctx.routines.get_or_init(|| Self::start(ctx)).clone()
    }

    /// The service for a question about routines that may not be there: `None` while it is not made and no file has any. Like
    /// [`RoutineService::ensure`] it may read the file.
    pub fn if_any(ctx: &Arc<AppContext>) -> Option<Arc<RoutineService>> {
        (ctx.routines.get().is_some() || routines_file(ctx).exists()).then(|| Self::ensure(ctx))
    }

    fn start(ctx: &Arc<AppContext>) -> Arc<RoutineService> {
        let deps = Arc::new(AppRoutineDeps::new(ctx));
        let store = RoutineStore::open(routines_file(ctx));
        if store.read_only() {
            ctx.crash.warn("routines: the file was written by a newer version or cannot be read, so nothing runs");
        }
        tell_partly(ctx, store.damaged_copy());
        let engine = RoutineEngine::new(store, deps.clone());
        engine.set_enabled(routines_on(&ctx.state.get()));

        let (mut changed, events) = (engine.changed(), ctx.events.clone());
        tauri::async_runtime::spawn(async move {
            while changed.changed().await.is_ok() {
                events.emit(Scope::Broadcast, "routines:changed", Vec::new());
            }
        });
        let (ends, ended) = mpsc::unbounded_channel();
        tauri::async_runtime::spawn(follow_ends(Arc::downgrade(ctx), Arc::downgrade(&engine), ended));

        let workflows = Arc::new(Workflows::new(ctx));
        let waits = Arc::new(Waits::new(ctx));
        let stop = CancellationToken::new();
        let runs = run_when_ready(Arc::downgrade(ctx), engine.clone(), workflows.clone(), waits.clone(), stop.clone());
        tauri::async_runtime::spawn(runs);
        let listener = HookListener::new(ctx, &engine);
        tauri::async_runtime::spawn(listener.clone().follow(engine.changed()));
        let closed = listener.clone();
        ctx.lifecycle.wind_down.register(phase::STOP_SERVICES, "routines stop", Duration::from_secs(1), move || async move {
            stop.cancel();
            let _ = tokio::task::spawn_blocking(move || closed.close()).await;
        });
        Arc::new(RoutineService {
            engine,
            workflows,
            waits,
            listener,
            deps,
            ctx: Arc::downgrade(ctx),
            ends,
            following: Mutex::default(),
        })
    }

    /// `settings.routinesEnabled` as it is now.
    pub fn settings_changed(&self, settings: &Value) {
        self.engine.set_enabled(settings.get("routinesEnabled") == Some(&Value::Bool(true)));
    }

    /// The clock of the routines.
    pub fn now(&self) -> i64 {
        self.deps.now()
    }

    /// Every routine with its next runs and its last one.
    pub fn views(&self) -> Vec<RoutineView> {
        let now = self.now();
        let view = |routine: Routine| RoutineView {
            next_runs: due_between(&routine, now, now + AHEAD_MS, AHEAD_RUNS),
            last_run: self.engine.history(&routine.id).pop(),
            routine: routine.without_token(),
        };
        self.engine.list().into_iter().map(view).collect()
    }

    /// The runs that are planned between two times and the ones that were, for the calendar.
    pub fn calendar(&self, from_ms: i64, to_ms: i64) -> Vec<CalendarEntry> {
        self.engine.calendar(from_ms, to_ms)
    }

    /// [`RoutineEngine::save`]. A consent holds for one check script, so it ends with it.
    pub fn save(&self, routine: Routine) -> Result<Routine, String> {
        self.save_with(routine, RoutineEngine::save)
    }

    /// [`RoutineEngine::save_edited`], for the window.
    pub fn save_edited(&self, routine: Routine) -> Result<Routine, String> {
        self.save_with(routine, RoutineEngine::save_edited)
    }

    fn save_with(
        &self,
        routine: Routine,
        save: impl Fn(&RoutineEngine, Routine) -> Result<Routine, String>,
    ) -> Result<Routine, String> {
        let before = self.engine.list().into_iter().find(|old| old.id == routine.id).and_then(|old| old.check_script);
        let saved = save(&self.engine, routine)?;
        if before.is_some() && before != saved.check_script {
            self.forget_script(&saved.id);
        }
        Ok(saved)
    }

    /// [`RoutineEngine::remove`], with the consent for the check script.
    pub fn remove(&self, id: &str) -> bool {
        let scripted = self.engine.list().iter().any(|routine| routine.id == id && routine.check_script.is_some());
        let removed = self.engine.remove(id);
        if removed && scripted {
            self.forget_script(id);
        }
        removed
    }

    /// Removes the routines that start a workflow, which is gone.
    pub fn remove_clocks(&self, workflow_id: &str) {
        for routine in self.engine.list() {
            if matches!(&routine.target, RoutineTarget::Workflow { workflow_id: id, .. } if id == workflow_id) {
                self.remove(&routine.id);
            }
        }
    }

    /// The run that goes on now where the run `run_id` was: a routine with one thread has all its runs there, and the tools of
    /// that thread know only the first.
    fn run_now_of(&self, run_id: &str) -> String {
        if self.engine.is_open(run_id) {
            return run_id.into();
        }
        let chat = self.ctx.upgrade().and_then(|ctx| chat_if_running(&ctx));
        let made = |thread: &ChatThread| matches!(&thread.automation, Some(AutomationOrigin::Routine { run_id: id, .. }) if id == run_id);
        let thread = chat.and_then(|chat| chat.list(&ThreadFilter::default()).into_iter().find(made));
        thread.and_then(|thread| self.engine.run_in(&thread.id.0)).unwrap_or_else(|| run_id.into())
    }

    /// Whether the user started the run that goes on in the thread themselves; `first` is the run that made the thread.
    pub fn is_by_hand(&self, thread_id: &str, first: &str) -> bool {
        self.engine.is_by_hand(&self.engine.run_in(thread_id).unwrap_or_else(|| first.into()))
    }

    /// The agent of a run has nothing to tell. `Err` says to the agent why the run does not end this way.
    pub fn no_update(&self, run_id: &str) -> Result<(), &'static str> {
        let run_id = &self.run_now_of(run_id);
        if self.engine.no_update(run_id) {
            return Ok(());
        }
        let run_of = |routine: &Routine| self.engine.history(&routine.id).into_iter().find(|run| run.id == *run_id);
        let found = self.engine.list().into_iter().find_map(|routine| Some((run_of(&routine)?, routine)));
        match found {
            None => Err(NOT_YOURS),
            // The client called again because it did not get the answer.
            Some((run, _)) if run.status == RunStatus::NoUpdate => Ok(()),
            Some((_, routine)) if !routine.quiet => Err(NOT_QUIET),
            Some(_) => Err(OVER),
        }
    }

    /// Whether the user hears of a run of the routine only when it has something to tell.
    pub fn is_quiet(&self, routine_id: &str) -> bool {
        self.engine.list().iter().any(|routine| routine.id == routine_id && routine.quiet)
    }

    /// The workflows that start with `trigger`: a wait of `project` starts only the ones of that project, a routine all that the
    /// user put after it, also from other projects.
    pub fn followers(&self, trigger: &Trigger, project: &str) -> Vec<Workflow> {
        let mut found = self.workflows.store.triggered_by(trigger);
        if matches!(trigger, Trigger::Wait(_)) {
            found.retain(|workflow| workflow.project_id == project);
        }
        found
    }

    /// Starts the [`RoutineService::followers`]. Nobody watches them, so only while routines are on. When an agent set them off,
    /// `agreed` is what the user agreed to for it: a workflow in which an agent has full access now does not start without that.
    /// The user hears of it, and the answer names it. The run keeps `agreed` for its steps.
    pub async fn start_triggered(
        &self,
        trigger: Trigger,
        project: &str,
        vars: BTreeMap<String, Value>,
        agreed: Option<Vec<Agreed>>,
    ) -> Vec<String> {
        let runs = |ctx: &Arc<AppContext>| routines_on(&ctx.state.get()) && !ctx.lifecycle.is_quitting();
        let Some(ctx) = self.ctx.upgrade().filter(runs) else { return Vec::new() };
        let (service, followers) = (self.workflows.clone(), self.followers(&trigger, project));
        let start = move || {
            let mut refused = Vec::new();
            for workflow in followers {
                let allowed = |agreed: &Vec<Agreed>| Agreed::allows(agreed, &agreed::of_workflow(&ctx, &workflow));
                if !agreed.as_ref().is_none_or(allowed) {
                    agreed::notify_not_started(&ctx, &workflow, None);
                    refused.push(workflow.name);
                    continue;
                }
                // One run at a time: the last one may still wait for the user.
                if let Err(why) = service.run_triggered(&workflow.id, vars.clone(), agreed.clone())
                    && why != workflows::BUSY
                {
                    ctx.crash.warn(&format!("workflows: a trigger did not start {}: {why}", workflow.id));
                }
            }
            refused
        };
        tokio::task::spawn_blocking(start).await.unwrap_or_default()
    }

    fn forget_script(&self, routine_id: &str) {
        if let Some(ctx) = self.ctx.upgrade() {
            forget_consent(&ctx, &ScriptOwner::Routine { id: routine_id.into(), name: String::new() });
        }
    }
}

fn routines_file(ctx: &AppContext) -> PathBuf {
    ctx.data_dir.join("automation").join("routines.json")
}

/// `settings.routinesEnabled`: only `true` is on.
pub fn routines_on(state: &Value) -> bool {
    state.pointer("/settings/routinesEnabled") == Some(&Value::Bool(true))
}

/// The timers, and the workflows that the end of the last unimux process interrupted. They wait until the agents can start and
/// somebody hears that they should: the cells are started by the window.
async fn run_when_ready(
    ctx: Weak<AppContext>,
    engine: Arc<RoutineEngine>,
    workflows: Arc<Workflows>,
    waits: Arc<Waits>,
    stop: CancellationToken,
) {
    let ready = async {
        let gates = ctx.upgrade().map(|ctx| (ctx.cells.gates.cell_services.wait(), ctx.cells.gates.accounts_ready.wait()));
        if let Some((services, accounts)) = gates {
            tokio::join!(services, accounts);
        }
        after_first_paint(&ctx).await.is_some()
    };
    let ready = tokio::select! {
        () = stop.cancelled() => false,
        ready = ready => ready,
    };
    if ready {
        if let Some((ctx, team)) = ctx.upgrade().zip(crate::commands::mcp::automation()) {
            deps::follow_again(&ctx, &engine, &team);
        }
        // What ended right before the end of the last process.
        let followed = engine.clone();
        let _ = tokio::task::spawn_blocking(move || followed.follow_workflows()).await;
        tauri::async_runtime::spawn(async move { workflows.runner.resume_all().await });
        tauri::async_runtime::spawn(run_timeouts(waits, stop.clone()));
        run_timer(engine, Arc::new(Notify::new()), stop).await;
    }
}

/// Hooks of the app: the service starts with unimux when routines are on, a workflow was interrupted or an agent waits, and
/// follows the switch in the settings. A `--notify` command reaches the waits through the hook server.
pub fn wire(ctx: &Arc<AppContext>) {
    let weak = Arc::downgrade(ctx);
    ctx.startup_steps.on_accounts_ready("routines", move || {
        follow_later(&weak);
        resume_later(&weak);
    });
    let weak = Arc::downgrade(ctx);
    ctx.cells.on_state_changed("routines", move |previous, next| {
        if routines_on(previous) != routines_on(next) {
            follow_later(&weak);
        }
        if model::paused(previous) && !model::paused(next) {
            go_on_later(&weak);
        }
        if webhook::port_of(previous) != webhook::port_of(next)
            && let Some(service) = weak.upgrade().and_then(|ctx| ctx.routines.get().cloned())
        {
            service.listener.poke();
        }
        if model::list(previous, "projects").len() != model::list(next, "projects").len()
            && let Some(service) = weak.upgrade().and_then(|ctx| ctx.routines.get().cloned())
        {
            service.workflows.projects_changed();
        }
    });
    let weak = Arc::downgrade(ctx);
    ctx.hooks.observe(move |signal| {
        if let HookSignal::Notify { wait_id, payload } = signal {
            notified_later(&weak, wait_id.clone(), payload.clone());
        }
    });
}

fn follow_later(ctx: &Weak<AppContext>) {
    let ctx = ctx.clone();
    tauri::async_runtime::spawn_blocking(move || {
        if let Some(ctx) = ctx.upgrade() {
            follow_settings(&ctx);
        }
    });
}

/// The user ended the pause of automation: the workflows go on, and the next pause holds also what they started in this one.
fn go_on_later(ctx: &Weak<AppContext>) {
    let ctx = ctx.clone();
    tauri::async_runtime::spawn(async move {
        let service = ctx.upgrade().and_then(|ctx| ctx.routines.get().cloned());
        if let Some(service) = service {
            service.engine.go_on();
            service.workflows.runner.go_on().await;
        }
    });
}

fn resume_later(ctx: &Weak<AppContext>) {
    let ctx = ctx.clone();
    tauri::async_runtime::spawn_blocking(move || {
        if let Some(ctx) = ctx.upgrade().filter(|ctx| WorkflowRunner::left_open(&runs_dir(ctx)) || waits::left_open(ctx)) {
            RoutineService::ensure(&ctx);
        }
    });
}

/// Turns the routines on or off as the settings say. No service is made to turn them off.
fn follow_settings(ctx: &Arc<AppContext>) {
    if !routines_on(&ctx.state.get()) && ctx.routines.get().is_none() {
        return;
    }
    let service = RoutineService::ensure(ctx);
    let _following = service.following.lock();
    service.settings_changed(&ctx.state.get()["settings"]);
}

// ---- the threads of the runs ----

struct ThreadEnd {
    thread: ChatThread,
    /// How the turn of the routine ended; `None`: the thread is at rest, maybe before the turn began.
    turn: Option<TurnResult>,
}

fn result_of(end: &TurnEnd) -> TurnResult {
    match end.status {
        TurnStatus::Completed if end.has_word => TurnResult::Done,
        TurnStatus::Completed => TurnResult::Silent,
        TurnStatus::Interrupted => TurnResult::Stopped,
        TurnStatus::Failed { .. } => TurnResult::Failed,
    }
}

/// Hears from the chat service how the turns that routines and workflows started ended.
pub struct RunObserver {
    ctx: Weak<AppContext>,
}

impl RunObserver {
    pub fn new(ctx: &Arc<AppContext>) -> Arc<RunObserver> {
        Arc::new(RunObserver { ctx: Arc::downgrade(ctx) })
    }

    fn ended(&self, thread: &ChatThread, turn: Option<TurnResult>) {
        if !matches!(thread.automation, Some(AutomationOrigin::Routine { .. })) {
            return;
        }
        // The turns the quit cuts are `interrupted` at the next start.
        let Some(ctx) = self.ctx.upgrade().filter(|ctx| !ctx.lifecycle.is_quitting()) else { return };
        if let Some(service) = ctx.routines.get() {
            let _ = service.ends.send(ThreadEnd { thread: thread.clone(), turn });
        }
    }

    fn workflows_of(&self, thread: &ChatThread) -> Option<Arc<Workflows>> {
        matches!(thread.automation, Some(AutomationOrigin::Workflow { .. })).then_some(())?;
        // The turns the quit cuts are sent again at the next start.
        let ctx = self.ctx.upgrade().filter(|ctx| !ctx.lifecycle.is_quitting())?;
        Some(ctx.routines.get()?.workflows.clone())
    }
}

impl ThreadObserver for RunObserver {
    fn turn_ended(&self, end: &TurnEnd) {
        if let Some(workflows) = self.workflows_of(&end.thread) {
            workflows.turn_ended(end);
        }
        // Later turns are the user's own conversation.
        if end.origin == TurnOrigin::Routine {
            self.ended(&end.thread, Some(result_of(end)));
        }
    }

    /// A session that did not start has no turn that could end.
    fn status_changed(&self, thread: &ChatThread) {
        if let Some(workflows) = self.workflows_of(thread) {
            workflows.status_changed(thread);
        }
        if at_rest(thread) {
            self.ended(thread, None);
        }
    }
}

/// Tells the engine about the ends (it writes a file, which an observer must not) and archives the threads of the runs that
/// had nothing to tell.
async fn follow_ends(ctx: Weak<AppContext>, engine: Weak<RoutineEngine>, mut ends: mpsc::UnboundedReceiver<ThreadEnd>) {
    while let Some(ThreadEnd { thread, turn }) = ends.recv().await {
        let Some(AutomationOrigin::Routine { routine_id, run_id: first }) = thread.automation.clone() else { continue };
        let Some(engine) = engine.upgrade() else { return };
        // The thread names the run that made it; the ones after it in the same thread are noted in the run.
        let run_id = engine.run_in(&thread.id.0).filter(|_| !engine.is_open(&first)).unwrap_or_else(|| first.clone());
        let Some(result) = turn.or_else(|| {
            // A session that did not start has no turn that could end.
            let has_no_session = matches!(thread.status, ThreadStatus::Stopped | ThreadStatus::Error);
            (run_id == first && has_no_session).then_some(TurnResult::Failed)
        }) else {
            if run_id != first {
                tauri::async_runtime::spawn(end_stray(ctx.clone(), engine, thread.id, run_id));
            }
            continue;
        };
        let turn_ended = turn.is_some();
        let quiet = tokio::task::spawn_blocking(move || {
            engine.turn_finished(&run_id, result);
            // The next run goes on in the thread of a routine that has only one.
            let has_more = engine.list().iter().any(|routine| routine.id == routine_id && routine.one_thread);
            let is_quiet = |run: &RoutineRun| run.id == run_id && run.status == RunStatus::NoUpdate;
            !has_more && engine.history(&routine_id).iter().any(is_quiet)
        });
        if !quiet.await.unwrap_or(false) || !turn_ended || thread.archived {
            continue;
        }
        let Some(ctx) = ctx.upgrade() else { return };
        let Some(chat) = chat_if_running(&ctx) else { continue };
        tauri::async_runtime::spawn(async move {
            // Archived, a question the agent left open would be over before the user saw it.
            let asks = chat.thread(&thread.id).is_some_and(|now| now.open_questions > 0);
            if asks || starts::more_to_do(&ctx, &chat, &thread.id).await {
                return;
            }
            if let Err(error) = chat.archive(&thread.id, true).await {
                ctx.crash.warn(&format!("routines: could not archive the thread of a quiet run: {error}"));
            }
        });
    }
}

/// Ends a run in the only thread of its routine when its message will not be answered: the user took it out of the queue, or the
/// session did not start. Left open it would hold back every later run. A turn that ends says so itself, a little later than
/// the thread is at rest.
async fn end_stray(ctx: Weak<AppContext>, engine: Arc<RoutineEngine>, thread: ThreadId, run_id: String) {
    loop {
        tokio::time::sleep(STRAY_AFTER).await;
        let Some(ctx) = ctx.upgrade().filter(|ctx| !ctx.lifecycle.is_quitting()) else { return };
        let Some(chat) = chat_if_running(&ctx) else { return };
        let status = engine.run_status(&run_id);
        if status == Some(RunStatus::Queued) {
            // Its message is on the way.
            continue;
        }
        // The queue first: a message that leaves it is a turn by the time the thread is looked at.
        let is_over = !chat.has_queued(&thread).await && chat.thread(&thread).is_none_or(|now| at_rest(&now));
        if status == Some(RunStatus::Running) && is_over {
            let has_failed = chat.thread(&thread).is_some_and(|now| now.status == ThreadStatus::Error);
            let result = if has_failed { TurnResult::Failed } else { TurnResult::Stopped };
            let _ = tokio::task::spawn_blocking(move || engine.turn_finished(&run_id, result)).await;
        }
        return;
    }
}

#[cfg(test)]
mod tests;
