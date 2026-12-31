//! The workflows ("Przepływy pracy") in the app: [`Workflows`] keeps them and runs them with the `WorkflowRunner` of
//! `unimux-routines` over [`AppWorkflowDeps`].
//!
//! An agent does its steps of a run in one Agent mode thread, in the project's folder or, while an older run works there, in a
//! worktree of the run. A step for a CLI is a new cell of the grid "Automatyzacje". The scripts need the user's consent
//! ([`super::scripts`]), and only the window answers an approval.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock, Weak};
use std::time::Duration;

use futures::FutureExt;
use futures::future::BoxFuture;
use parking_lot::Mutex;
use serde_json::{Value, json};
use tokio::time::Instant;
use unimux_chat::{
    AutomationOrigin, ChatService, ChatThread, FailKind, LimitWindow, PermissionLevel, SendMode, StartThreadRequest, ThreadId,
    ThreadStatus, TurnEnd, TurnOrigin, TurnStatus, UserInput, Withdrawal,
};
use unimux_core::time::now_ms;
use unimux_core::utf16::js_trim;
use unimux_dashboard::model::RefreshFailKind;
use unimux_ipc::Scope;
use unimux_mcp::automation_tools::NOT_YOURS;
use unimux_mcp::service::{self, AutomationService, model};
use unimux_routines::{
    AFTER_RESET_MS, Agreed, NOT_RUNNING, PAUSED, PromptTarget, RunError, RunState, SAME_RESET_MS, ScriptOutcomeView, ScriptRef,
    Step, TryError, Workflow, WorkflowDeps, WorkflowRunState, WorkflowRunner, WorkflowStore, answer_format, parse_outputs,
    sleep_until, text_rule,
};

use super::agreed;
use super::deps::{AccountLimit, MainAccount, known_reset, main_account, read_usage_now};
use super::scripts::{self, ScriptOwner, forget_consent, run_check_script};
use super::starts::{self, CLOSING, CellPrompt, chat_for, cli_of, send_to_cell, shown, still_open, title_at, why};
use crate::chat_wiring::{blocking, chat_if_running};
use crate::commands::os::{NoticeKind, NoticeTarget};
use crate::context::AppContext;
use crate::orchestration::conductor::asks_nobody;
use crate::orchestration::worktrees::{HelperKind, helper_worktree};
use crate::saved_data::tell_partly;

// Polish keys of `src/shared/orchestrationMessages.ts`.
const NOT_FOUND: &str = "Nie ma tego przepływu pracy.";
pub const BUSY: &str = "Ten przepływ pracy już działa.";
// Of `src/shared/flowMessages.ts`.
const NEEDS_VALUES: &str = "Ten krok potrzebuje wartości zmiennych.";
const NO_AGENT: &str = "Agent tego kroku już nie istnieje.";
const NO_PROFILE: &str = "Profil tego kroku już nie istnieje.";
/// Why a step or a routine in a cell has failed before its turn.
pub(super) const NOT_TAKEN: &str =
    "Agent nie dostał polecenia: usunięto je z kolejki komórki, agent go nie podjął albo zakończył działanie.";
const NO_PROJECT: &str = "Projekt tego przepływu pracy już nie istnieje.";

const NO_TEAM: &str = "The team service is not running.";
const NOT_VALUES: &str = "values must be an object with the answers by name.";
const INCOMPLETE: &str = "The answers are not complete. Correct them and call workflow_answer again.";

/// The CLIs whose own signals say that a turn is over. For the others "needs attention" is all there is to see of it.
const SIGNALLING_CLIS: [&str; 2] = ["claude", "codex"];

/// A turn that failed may go on by itself: on another account, or when the CLI tries again.
const FAILED_TURN_GRACE: Duration = Duration::from_secs(120);

/// How long the terminal of a CLI that gave no signal must stay silent: it is also silent while it thinks.
const SILENT_TURN_GRACE: Duration = Duration::from_secs(30);

/// How long the CLI in a cell may take to begin with a prompt that left its queue. The queue itself gives up after 20 s
/// (`QUEUE_NO_TURN_MS` of `src/shared/promptQueue.ts`).
const NOT_TAKEN_AFTER: Duration = Duration::from_secs(60);

/// How long the word of the queue that it sent a prompt may take.
const REMOVED_AFTER: Duration = Duration::from_secs(5);

/// How often a prompt that waits in a cell is looked for.
const PROMPT_CHECK: Duration = Duration::from_secs(1);

/// The errors of a turn in a cell that stopped at a usage limit (`LIMIT_ERRORS` of `src/shared/alerts.ts`).
const LIMIT_ERRORS: [&str; 2] = ["rate_limit", "usage-limit"];

/// How often the reset of a limit is looked for while the usage of the account does not show it yet.
const RESET_CHECK: Duration = Duration::from_secs(5);

/// How often a step in a thread that waits for the reset of a limit looks whether it still has to.
const LIMIT_CHECK_MS: i64 = if cfg!(test) { 20 } else { 60_000 };

/// How often the usage is read again meanwhile. An account that was read less than 30 s ago is not read.
const USAGE_AGAIN: Duration = Duration::from_secs(31);

/// The source of [`unimux_platform::taskbar::Taskbar::set_extra_attention`] for the runs that wait for an approval.
const APPROVALS: &str = "workflows";

/// Where the runs are kept.
pub fn runs_dir(ctx: &AppContext) -> PathBuf {
    ctx.data_dir.join("automation").join("runs")
}

/// Whether a run was ever kept here; no service is made to tell.
pub fn has_runs(ctx: &AppContext) -> bool {
    std::fs::read_dir(runs_dir(ctx)).is_ok_and(|mut runs| runs.next().is_some())
}

pub struct Workflows {
    pub store: Arc<WorkflowStore>,
    pub runner: Arc<WorkflowRunner>,
    deps: Arc<AppWorkflowDeps>,
}

/// Why a single step did not start.
pub struct StepRefused {
    /// A message key.
    pub why: String,
    /// The variables it needs and nobody gave.
    pub missing: Vec<String>,
}

impl Workflows {
    /// Reads the workflows and their runs.
    pub fn new(ctx: &Arc<AppContext>) -> Workflows {
        let store = Arc::new(WorkflowStore::open(ctx.data_dir.join("automation").join("workflows.json")));
        tell_partly(ctx, store.damaged_copy());
        if store.read_only() {
            ctx.crash.warn("workflows: the file was written by a newer version or cannot be read");
        }
        let deps = Arc::new_cyclic(|me| AppWorkflowDeps {
            me: me.clone(),
            ctx: Arc::downgrade(ctx),
            store: store.clone(),
            runner: OnceLock::new(),
            clock_offset_ms: ctx.overrides.clock_offset_ms.unwrap_or(0),
            counting: Mutex::default(),
            grids: tokio::sync::Mutex::default(),
            turns: Mutex::default(),
            #[cfg(test)]
            main: Mutex::default(),
        });
        let runner = WorkflowRunner::new(runs_dir(ctx), deps.clone());
        let _ = deps.runner.set(Arc::downgrade(&runner));
        deps.count_approvals();
        Workflows { store, runner, deps }
    }

    /// [`WorkflowStore::save`]. A consent holds for the script of one step, so it ends with it.
    pub fn save(&self, workflow: Workflow) -> Result<Workflow, String> {
        self.save_over(workflow, None)
    }

    /// [`WorkflowStore::save_over`], for an editor that saves by itself.
    pub fn save_over(&self, workflow: Workflow, goes_on: Option<u32>) -> Result<Workflow, String> {
        let before = self.store.get(&workflow.id);
        let saved = self.store.save_over(workflow, goes_on)?;
        if let Some(before) = before {
            self.deps.forget_scripts(&before, &scripts_of(&saved.steps));
        }
        self.deps.list_changed();
        Ok(saved)
    }

    /// Removes a workflow with its runs. An open one is cancelled: nobody could answer its approval any more.
    pub async fn remove(&self, id: &str) -> bool {
        let Some(workflow) = self.store.get(id).filter(|_| self.store.remove(id)) else { return false };
        for run in self.runner.runs(Some(id)).iter().filter(|run| run.is_open()) {
            self.cancel(&run.run_id).await;
        }
        self.runner.forget(id);
        self.deps.forget_scripts(&workflow, &BTreeMap::new());
        self.deps.list_changed();
        true
    }

    /// Starts a run for the user and answers its id at once; `workflows:run` tells how it goes on. A pause does not hold it: it
    /// holds what starts by itself. `Err` is a Polish message key.
    pub fn run(&self, id: &str, vars: BTreeMap<String, Value>) -> Result<String, String> {
        self.begin(id, vars, Vec::new(), None, self.deps.paused())
    }

    /// [`Workflows::run`] for an agent: what it gives is data for the agents of the steps, and `agreed` is what the user agreed
    /// to for it. Nothing starts while automation is paused.
    pub fn run_for_agent(&self, id: &str, vars: BTreeMap<String, Value>, agreed: Vec<Agreed>) -> Result<String, String> {
        if !self.deps.closing() && self.deps.paused() {
            return Err(PAUSED.into());
        }
        let data_vars = vars.keys().cloned().collect();
        self.begin(id, vars, data_vars, Some(agreed), false)
    }

    /// [`Workflows::run`] for what set the workflow off by itself, which comes only once: while automation is paused the run
    /// waits before its first step until the pause ends, and the user sees it.
    pub(super) fn run_triggered(
        &self,
        id: &str,
        vars: BTreeMap<String, Value>,
        agreed: Option<Vec<Agreed>>,
    ) -> Result<String, String> {
        self.begin(id, vars, Vec::new(), agreed, false)
    }

    fn begin(
        &self,
        id: &str,
        vars: BTreeMap<String, Value>,
        data_vars: Vec<String>,
        agreed: Option<Vec<Agreed>>,
        by_hand: bool,
    ) -> Result<String, String> {
        let workflow = self.store.get(id).ok_or(NOT_FOUND)?;
        if self.deps.closing() {
            return Err(CLOSING.into());
        }
        let run_id = self.runner.begin_with(&workflow, vars, data_vars, agreed).map_err(not_begun)?;
        self.proceed(&run_id, by_hand);
        Ok(run_id)
    }

    fn proceed(&self, run_id: &str, by_hand: bool) {
        if by_hand {
            self.runner.start_by_hand(run_id);
        }
        let (runner, begun) = (self.runner.clone(), run_id.to_string());
        tauri::async_runtime::spawn(async move { runner.proceed(&begun).await });
    }

    /// Tries one step with `vars`, and with what earlier runs gave for the rest, and answers the id of that run.
    pub fn run_step(&self, id: &str, step: &str, vars: BTreeMap<String, Value>) -> Result<String, StepRefused> {
        let refused = |why: String| StepRefused { why, missing: Vec::new() };
        let workflow = self.store.get(id).ok_or_else(|| refused(NOT_FOUND.into()))?;
        if self.deps.closing() {
            return Err(refused(CLOSING.into()));
        }
        let run_id = self.runner.begin_step(&workflow, step, vars).map_err(|error| match error {
            TryError::Missing(missing) => StepRefused { why: NEEDS_VALUES.into(), missing },
            TryError::Run(error) => refused(not_begun(error)),
        })?;
        self.proceed(&run_id, self.deps.paused());
        Ok(run_id)
    }

    /// Goes on with a failed run from the step that failed. `Err` is a message key.
    pub fn retry(&self, run_id: &str) -> Result<(), String> {
        let run = self.runner.run(run_id).ok_or(NOT_FOUND)?;
        if self.deps.closing() {
            return Err(CLOSING.into());
        }
        self.runner.reopen(run_id, self.store.get(&run.workflow_id).as_ref()).map_err(not_begun)?;
        self.proceed(run_id, self.deps.paused());
        Ok(())
    }

    /// The runs that wait for the decision of the user, who can open them.
    pub fn waiting_approvals(&self) -> Vec<WorkflowRunState> {
        self.deps.ctx.upgrade().map(|ctx| open_approvals(&ctx, &self.runner)).unwrap_or_default()
    }

    /// A project came or went.
    pub(super) fn projects_changed(&self) {
        self.deps.count_approvals();
    }

    /// The decision of the user about an approval; false when the run does not wait for it.
    pub async fn approve(&self, run_id: &str, step_id: &str, approve: bool, note: Option<String>) -> bool {
        let note = note.filter(|note| !js_trim(note).is_empty());
        self.runner.approve(run_id, step_id, approve, note).await
    }

    /// Ends an open run, and the turn an agent does for it.
    pub async fn cancel(&self, run_id: &str) -> bool {
        let cancelled = self.runner.cancel(run_id).await;
        if cancelled {
            self.deps.stop_turn(run_id).await;
        }
        cancelled
    }

    /// What the agent of a run is told about its answers.
    pub fn answer(&self, run_id: &str, step_id: &str, values: Value) -> Value {
        if self.runner.run(run_id).is_none() {
            return json!({ "error": NOT_YOURS });
        }
        let Value::Object(values) = values else { return json!({ "error": NOT_VALUES }) };
        match self.runner.answer(run_id, step_id, values) {
            Ok(()) => json!({ "ok": true }),
            Err(problems) if problems == [NOT_RUNNING] => json!({ "error": NOT_RUNNING }),
            Err(problems) => json!({ "error": INCOMPLETE, "problems": problems }),
        }
    }

    /// A turn in a thread of a run ended. Does not block.
    pub fn turn_ended(&self, end: &TurnEnd) {
        let turn = {
            let mut turns = self.deps.turns.lock();
            // Other turns are the user's own conversation, unless the turn of the step stopped at a usage limit: whoever told
            // the agent to go on, it goes on with the step.
            let its = |turn: &&SentTurn| end.origin == TurnOrigin::Workflow || turn.limited.is_some();
            turns.get(&end.thread.id).filter(its).is_some().then(|| turns.remove(&end.thread.id)).flatten()
        };
        let Some(turn) = turn else { return };
        let limited = matches!(end.status, TurnStatus::Failed { kind: FailKind::Limit, .. });
        match limited.then(|| self.deps.thread_reset(end.thread.provider.as_str(), &turn)).flatten() {
            Some(at) => self.deps.wait_for_reset(&end.thread.id, turn, at),
            None => self.deps.finish(turn, end.last_text.clone(), end.status == TurnStatus::Completed),
        }
    }

    /// Does not block.
    pub fn status_changed(&self, thread: &ChatThread) {
        if at_rest(thread) {
            self.deps.look_for_turn(&thread.id);
        } else {
            self.deps.goes_on(thread);
        }
    }
}

fn not_begun(error: RunError) -> String {
    match error {
        RunError::Busy => BUSY.into(),
        RunError::NotFound => NOT_FOUND.into(),
        RunError::Invalid(key) => key,
    }
}

/// The scripts of the steps by step id, the ones inside branches too.
fn scripts_of(steps: &[Step]) -> BTreeMap<String, ScriptRef> {
    let of = |step: &Step| match step {
        Step::Script { id, script, .. } => BTreeMap::from([(id.clone(), script.clone())]),
        Step::Branch { then_steps, else_steps, .. } => {
            let mut both = scripts_of(then_steps);
            both.extend(scripts_of(else_steps));
            both
        }
        _ => BTreeMap::new(),
    };
    steps.iter().flat_map(of).collect()
}

/// No turn runs or starts, as far as the status tells.
pub(super) fn at_rest(thread: &ChatThread) -> bool {
    matches!(thread.status, ThreadStatus::Idle | ThreadStatus::Stopped | ThreadStatus::Error)
}

/// The turn of a step that an agent has to do.
#[derive(Debug, Clone)]
struct SentTurn {
    run_id: String,
    step_id: String,
    prompt: String,
    /// The thread has the prompt.
    arrived: bool,
    /// The turn stopped at a usage limit that resets at this time.
    limited: Option<i64>,
    /// The email of the account the turn runs on.
    account: Option<String>,
}

impl SentTurn {
    fn is(&self, other: &SentTurn) -> bool {
        (&self.run_id, &self.step_id, &self.prompt, self.limited) == (&other.run_id, &other.step_id, &other.prompt, other.limited)
    }
}

/// Holds the context weakly: the context owns the service.
struct AppWorkflowDeps {
    me: Weak<AppWorkflowDeps>,
    ctx: Weak<AppContext>,
    store: Arc<WorkflowStore>,
    runner: OnceLock<Weak<WorkflowRunner>>,
    clock_offset_ms: i64,
    /// Held while the waiting runs are counted, so that an older count never comes after a newer one.
    counting: Mutex<()>,
    /// Held while a cell is added, so that runs of the same moment share a grid.
    grids: tokio::sync::Mutex<()>,
    /// The turns that did not end yet, by thread.
    turns: Mutex<HashMap<ThreadId, SentTurn>>,
    /// Instead of the one of the accounts hub, which no test has.
    #[cfg(test)]
    main: Mutex<Option<MainAccount>>,
}

impl WorkflowDeps for AppWorkflowDeps {
    fn now_ms(&self) -> i64 {
        now_ms() + self.clock_offset_ms
    }

    fn start_prompt(&self, run: &WorkflowRunState, step: &Step, prompt: String) -> BoxFuture<'static, Result<String, String>> {
        let (me, run, step) = (self.me.upgrade(), run.clone(), step.clone());
        async move {
            let started = me.ok_or(CLOSING)?.prompt(&run, &step, prompt).await;
            started.map_err(|reason| of_a_step(&reason).to_string())
        }
        .boxed()
    }

    fn run_script(&self, run: &WorkflowRunState, script: &ScriptRef) -> BoxFuture<'static, ScriptOutcomeView> {
        match (self.ctx.upgrade(), &run.current_step) {
            (Some(ctx), Some(step_id)) => run_check_script(&ctx, self.script_owner(&run.workflow_id, step_id), script),
            _ => async { scripts::failed(RefreshFailKind::Start, None) }.boxed(),
        }
    }

    /// Not the worktree of the run: the consent is for the files of the project.
    fn script_folder(&self, script: &ScriptRef) -> Option<String> {
        let state = self.ctx.upgrade()?.state.get();
        let project = model::list(&state, "projects").iter().find(|project| model::id(project) == script.project_id)?;
        model::text(project, "path").map(str::to_string)
    }

    fn closing(&self) -> bool {
        self.ctx.upgrade().is_none_or(|ctx| ctx.lifecycle.is_quitting())
    }

    fn paused(&self) -> bool {
        self.ctx.upgrade().is_none_or(|ctx| model::paused(&ctx.state.get()))
    }

    fn notify(&self, run: &WorkflowRunState, text: &str) {
        let Some(ctx) = self.ctx.upgrade() else { return };
        if let Some(os) = ctx.os.get() {
            let target = NoticeTarget::Workflow {
                project_id: run.project_id.clone(),
                workflow_id: run.workflow_id.clone(),
                run_id: Some(run.run_id.clone()),
            };
            // An approval, or the message of a step.
            let kind = if run.status == RunState::WaitingApproval { NoticeKind::NeedsYou } else { NoticeKind::News };
            os.notice_by_rules(kind, target, &self.name_of(&run.workflow_id), text);
        }
    }

    fn limit_reset_at(&self, run: &WorkflowRunState, step: &Step, at: i64) -> Option<i64> {
        let Step::Prompt { target, .. } = step else { return Some(at) };
        let Some(ctx) = self.ctx.upgrade() else { return Some(at) };
        let provider = match target {
            // Reads the definition of the agent.
            PromptTarget::Agent { agent_ref } => {
                let spec = blocking(|| crate::catalog_wiring::launch_spec(&ctx, agent_ref, &run.project_id));
                spec.map(|spec| spec.provider.as_str().to_string())
            }
            PromptTarget::Cell { profile_id } => cli_of(&ctx.state.get(), profile_id),
        };
        match provider.map(|provider| self.main_account(&provider).limit) {
            Some(AccountLimit::Room) => None,
            Some(AccountLimit::Until(known)) if is_other_reset(known, at) => Some(known),
            _ => Some(at),
        }
    }

    fn changed(&self, run: &WorkflowRunState) {
        if let Some(ctx) = self.ctx.upgrade() {
            ctx.events.emit(Scope::Broadcast, "workflows:run", vec![json!(run)]);
            // A routine may have started it: its run ends with this one.
            if let Some(service) = ctx.routines.get().filter(|_| !run.is_open()) {
                let engine = service.engine.clone();
                tauri::async_runtime::spawn_blocking(move || engine.follow_workflows());
            }
        }
        self.count_approvals();
    }
}

/// The runs at an approval. One of a removed project cannot be opened.
fn open_approvals(ctx: &AppContext, runner: &WorkflowRunner) -> Vec<WorkflowRunState> {
    let state = ctx.state.get();
    let has_project = |run: &WorkflowRunState| model::list(&state, "projects").iter().any(|p| model::id(p) == run.project_id);
    runner.waiting_approvals().into_iter().filter(has_project).collect()
}

/// The start of a routine speaks of the routine.
fn of_a_step(reason: &str) -> &str {
    match reason {
        starts::NO_AGENT => NO_AGENT,
        starts::NO_PROFILE => NO_PROFILE,
        starts::NO_PROJECT => NO_PROJECT,
        reason => shown(reason),
    }
}

/// The runner keeps a prompt for the end of the pause when it hears [`PAUSED`]; the team service has its own words for it.
fn of_the_runner(refusal: String) -> String {
    if refusal == service::PAUSED { PAUSED.into() } else { refusal }
}

impl AppWorkflowDeps {
    fn runner(&self) -> Option<Arc<WorkflowRunner>> {
        self.runner.get()?.upgrade()
    }

    /// The runs that wait for an approval count with the others that need the user.
    fn count_approvals(&self) {
        let Some((ctx, runner)) = self.ctx.upgrade().zip(self.runner()) else { return };
        if let Some(os) = ctx.os.get() {
            let _in_order = self.counting.lock();
            let count = open_approvals(&ctx, &runner).len();
            os.taskbar.set_extra_attention(APPROVALS, u32::try_from(count).unwrap_or(u32::MAX));
        }
    }

    fn is_open(&self, run_id: &str) -> bool {
        self.runner().and_then(|runner| runner.run(run_id)).is_some_and(|run| run.is_open())
    }

    /// The windows read the workflows again: an agent may have made one.
    fn list_changed(&self) {
        if let Some(ctx) = self.ctx.upgrade() {
            ctx.events.emit(Scope::Broadcast, "routines:changed", Vec::new());
        }
    }

    fn name_of(&self, workflow_id: &str) -> String {
        self.store.get(workflow_id).map(|workflow| workflow.name).unwrap_or_default()
    }

    fn script_owner(&self, workflow_id: &str, step_id: &str) -> ScriptOwner {
        ScriptOwner::Workflow { id: format!("{workflow_id}:{step_id}"), name: self.name_of(workflow_id) }
    }

    /// Ends the consents of the scripts of `before` that are not in `now`.
    fn forget_scripts(&self, before: &Workflow, now: &BTreeMap<String, ScriptRef>) {
        let Some(ctx) = self.ctx.upgrade() else { return };
        for (step_id, _) in scripts_of(&before.steps).iter().filter(|(id, script)| now.get(*id) != Some(script)) {
            forget_consent(&ctx, &self.script_owner(&before.id, step_id));
        }
    }

    async fn prompt(self: &Arc<Self>, run: &WorkflowRunState, step: &Step, prompt: String) -> Result<String, String> {
        let ctx = self.ctx.upgrade().filter(|ctx| !ctx.lifecycle.is_quitting()).ok_or(CLOSING)?;
        let is_held = || self.runner().is_none_or(|runner| runner.is_held(&run.run_id));
        if is_held() {
            return Err(PAUSED.into());
        }
        let Step::Prompt { id, title, target, outputs, .. } = step else { return Err("This step has no prompt.".into()) };
        match target {
            PromptTarget::Agent { agent_ref } => {
                let chat = chat_for(&ctx, agent_ref, &run.project_id).await?;
                let earlier = run.thread_ids.get(agent_ref).map(|id| ThreadId(id.clone()));
                let (thread, made) = match earlier.and_then(|id| chat.thread(&id)).filter(|thread| !thread.archived) {
                    // The user may have given it another level since.
                    Some(thread) => {
                        let full = thread.permission == PermissionLevel::Full;
                        self.check(&ctx, run, full.then(|| agreed::agent_name(agent_ref)))?;
                        (thread, None)
                    }
                    None => {
                        let (thread, worktree) = self.new_thread(&ctx, &chat, run, id, agent_ref).await?;
                        (thread, Some(worktree))
                    }
                };
                let asks_nobody = asks_nobody(&ctx.state.get(), thread.provider.as_str());
                let prompt = if asks_nobody { run.with_answers_as_data(prompt) } else { prompt };
                let prompt = with_answer_hint(prompt, &run.run_id, id, outputs);
                let (run_id, step_id) = (run.run_id.clone(), id.clone());
                let turn = SentTurn { run_id, step_id, prompt, arrived: false, limited: None, account: None };
                let sent = self.send(&chat, &thread.id, turn).await;
                if let (Err(_), Some(worktree)) = (&sent, made) {
                    // Nobody worked in it, and each run that is refused would leave one more.
                    let gone = chat.discard(&thread, worktree).await;
                    if let (true, Some(runner)) = (worktree && gone, self.runner()) {
                        runner.set_worktree(&run.run_id, None);
                    }
                }
                sent.map(|()| thread.id.0)
            }
            PromptTarget::Cell { profile_id } => {
                let team = crate::commands::mcp::automation().ok_or(NO_TEAM)?;
                let name = if js_trim(title).is_empty() { self.name_of(&run.workflow_id) } else { title.clone() };
                let cli = cli_of(&ctx.state.get(), profile_id).unwrap_or_default();
                let prompt = if asks_nobody(&ctx.state.get(), &cli) { run.with_answers_as_data(prompt) } else { prompt };
                let prompt_id = model::uid();
                let cell_prompt = CellPrompt {
                    project_id: &run.project_id,
                    profile_id,
                    // The step was sent before unimux was closed.
                    last: run.thread_ids.get(id).and_then(|cell| cell.strip_prefix("cell:")),
                    name: &name,
                    prompt: &prompt,
                    id: &prompt_id,
                    // The runner sends the step again after a restart.
                    keep: false,
                    // Also a pause that begins meanwhile.
                    waits: self.runner().is_none_or(|runner| !runner.is_by_hand(&run.run_id)),
                };
                let to = {
                    let _one = self.grids.lock().await;
                    self.check(&ctx, run, agreed::full_cli(&ctx, profile_id))?;
                    send_to_cell(&ctx, &team, cell_prompt).await.map_err(of_the_runner)?
                };
                let sent = format!("cell:{}", to.cell);
                let precise = says_when_done(&ctx.state.get(), profile_id);
                let turn = CellTurn { cell: to.cell, id: prompt_id, prompt, is_new: to.is_new, keep: false, precise };
                let (me, run_id, step_id) = (self.clone(), run.run_id.clone(), id.clone());
                tauri::async_runtime::spawn(async move {
                    let still = || me.is_open(&run_id);
                    let at_limit = |stands: bool| {
                        let reset = stands.then(|| known_reset(&cli, me.now_ms())).flatten();
                        // After the reset the step still waits until the CLI goes on.
                        let waits = stands && (reset.is_some() || me.runner().is_some_and(|r| r.waits_for_reset(&run_id)));
                        if let Some(runner) = me.runner().filter(|_| !waits || reset.is_some()) {
                            runner.at_limit(&run_id, &step_id, reset);
                        }
                        waits
                    };
                    let ended = match prompt_taken(&me.ctx, &team, &turn, still).await {
                        Some(true) => {
                            if let Some(ctx) = me.ctx.upgrade() {
                                ctx.pauses.works_alone(&turn.cell, &run_id, &team);
                            }
                            cell_turn(&me.ctx, &team, &turn, still, at_limit, read_usage_now).await.map(|ok| (ok, None))
                        }
                        never => never.map(|_| (false, Some(NOT_TAKEN.to_string()))),
                    };
                    if let Some((ok, why)) = ended {
                        let prompt = turn.prompt;
                        me.finish(SentTurn { run_id, step_id, prompt, arrived: true, limited: None, account: None }, why, ok);
                    }
                });
                Ok(sent)
            }
        }
    }

    /// A run may wait for days before a step: whether what the user agreed to for it covers who starts now. Tells them when not.
    fn check(&self, ctx: &AppContext, run: &WorkflowRunState, full: Option<String>) -> Result<(), String> {
        let checked = agreed::check(run.agreed.as_deref(), &run.workflow_id, run.workflow_version.into(), full);
        checked.inspect_err(|_| {
            if let Some(workflow) = self.store.get(&run.workflow_id) {
                agreed::notify_not_started(ctx, &workflow, Some(&run.run_id));
            }
        })
    }

    /// The thread in which `agent_ref` does its steps of the run, and whether it got a new worktree.
    async fn new_thread(
        &self,
        ctx: &Arc<AppContext>,
        chat: &Arc<ChatService>,
        run: &WorkflowRunState,
        step_id: &str,
        agent_ref: &str,
    ) -> Result<(ChatThread, bool), String> {
        let cwd = run.worktree.clone().filter(|path| Path::new(path).is_dir());
        let worktree = cwd.is_none()
            && !run.in_project_folder
            && self.folder_is_taken(run)
            && helper_worktree(ctx, HelperKind::ParallelWorkflowStep, &run.project_id).await;
        let (spec, full) = agreed::launch(ctx, agent_ref, None).await?;
        self.check(ctx, run, full)?;
        let request = StartThreadRequest {
            agent_ref: Some(agent_ref.into()),
            provider: Some(spec.provider),
            model: spec.model,
            effort: spec.effort,
            permission: Some(spec.permission),
            project_id: run.project_id.clone(),
            title: Some(title_at(&self.name_of(&run.workflow_id), self.now_ms())),
            automation: Some(AutomationOrigin::Workflow { run_id: run.run_id.clone(), step_id: step_id.into() }),
            cwd,
            worktree,
            ..StartThreadRequest::default()
        };
        still_open(ctx)?;
        let thread = chat.start(request).await.map_err(|error| why(&error))?;
        if let (true, Some(made), Some(runner)) = (worktree, &thread.worktree, self.runner()) {
            runner.set_worktree(&run.run_id, Some(made.path.clone()));
        }
        self.archive_old_threads(ctx, chat, &run.workflow_id);
        Ok((thread, worktree))
    }

    /// Archives the threads of the older runs of a workflow that ended.
    fn archive_old_threads(&self, ctx: &Arc<AppContext>, chat: &Arc<ChatService>, workflow_id: &str) {
        // The newest first.
        let runs = self.runner().map(|runner| runner.runs(Some(workflow_id))).unwrap_or_default();
        let old = runs.into_iter().filter(|run| !run.is_open()).skip(starts::KEPT_OPEN);
        let old: HashSet<String> = old.map(|run| run.run_id).collect();
        if !old.is_empty() {
            let its =
                move |of: &AutomationOrigin| matches!(of, AutomationOrigin::Workflow { run_id, .. } if old.contains(run_id));
            starts::archive_later(ctx, chat.clone(), 0, its);
        }
    }

    /// Whether an older open run works in the folder of the project. The oldest one stays there, so a run never changes its
    /// folder because another one begins.
    fn folder_is_taken(&self, run: &WorkflowRunState) -> bool {
        // The newest first.
        let runs = self.runner().map(|runner| runner.runs(None)).unwrap_or_default();
        let mut older = runs.iter().skip_while(|other| other.run_id != run.run_id).skip(1);
        older.any(|other| other.project_id == run.project_id && other.is_open() && other.worktree.is_none())
    }

    // ---- the turns of the threads ----

    async fn send(self: &Arc<Self>, chat: &ChatService, thread: &ThreadId, turn: SentTurn) -> Result<(), String> {
        if self.closing() {
            return Err(CLOSING.into());
        }
        let account = chat.thread(thread).and_then(|thread| self.main_account(thread.provider.as_str()).email);
        let turn = SentTurn { account, ..turn };
        self.turns.lock().insert(thread.clone(), turn.clone());
        let input = UserInput { text: turn.prompt.clone(), attachments: Vec::new() };
        if let Err(error) = chat.send_as(thread, input, SendMode::Queue, TurnOrigin::Workflow).await {
            self.take(thread, &turn);
            return Err(why(&error));
        }
        if let Some(sent) = self.turns.lock().get_mut(thread).filter(|sent| sent.is(&turn)) {
            sent.arrived = true;
        }
        if chat.thread(thread).is_none_or(|thread| at_rest(&thread)) {
            // The session may have ended before the turn was marked.
            self.look_for_turn(thread);
        }
        if !self.is_open(&turn.run_id) {
            self.stop_turn(&turn.run_id).await;
        }
        Ok(())
    }

    fn main_account(&self, provider: &str) -> MainAccount {
        #[cfg(test)]
        if let Some(main) = self.main.lock().clone() {
            return main;
        }
        main_account(provider, self.now_ms())
    }

    /// When the usage limit resets at which a turn stopped. The provider tells it before the accounts hub reads it.
    fn thread_reset(&self, provider: &str, turn: &SentTurn) -> Option<i64> {
        let chat = chat_if_running(&*self.ctx.upgrade()?)?;
        let (now, main) = (self.now_ms(), self.main_account(provider));
        match main.limit {
            AccountLimit::Until(at) => Some(at),
            // The account changed during the turn.
            AccountLimit::Room if main.is_not(turn.account.as_deref()) => Some(now),
            _ => chat.limits().get(provider).and_then(|windows| reset_of(windows, now)),
        }
    }

    /// The turn of a step stopped at a usage limit: the step waits for the reset, and the agent is told to go on after it
    /// unless it did before. A limit may last days: when the thread was archived or removed meanwhile, a new one gets the step.
    fn wait_for_reset(&self, thread: &ThreadId, turn: SentTurn, at: i64) {
        let waits = turn.limited == Some(at);
        let turn = SentTurn { limited: Some(at), ..turn };
        self.turns.lock().insert(thread.clone(), turn.clone());
        let (Some(me), Some(runner)) = (self.me.upgrade(), self.runner()) else { return };
        let thread = thread.clone();
        // Read before the wait shows: whoever sees it may lift the limit at once.
        let shown = self.limit_shows(&thread);
        tauri::async_runtime::spawn(async move {
            runner.at_limit(&turn.run_id, &turn.step_id, Some(at));
            if waits {
                return;
            }
            let (run_id, step_id) = (turn.run_id.clone(), turn.step_id.clone());
            if let Some((at, gone)) = me.limit_ends(&runner, &thread, turn, at, shown).await {
                // The mark is gone when the agent only began to go on.
                runner.at_limit(&run_id, &step_id, Some(at));
                runner.limit_over(&run_id, &step_id, gone).await;
            }
        });
    }

    /// Whether the hub shows the limit of the thread's provider. Until it did, its numbers of the same account may be older
    /// than the limit.
    fn limit_shows(&self, thread: &ThreadId) -> bool {
        let thread = self.ctx.upgrade().and_then(|ctx| chat_if_running(&ctx)).and_then(|chat| chat.thread(thread));
        thread.is_some_and(|thread| matches!(self.main_account(thread.provider.as_str()).limit, AccountLimit::Until(_)))
    }

    /// Waits until the limit at which `turn` stands holds it back no more: it was reset, or another main account has room.
    /// `shown` tells whether the hub showed the limit already.
    /// Answers the reset that was waited for last and whether the thread is gone; `None` when the turn went on by itself.
    async fn limit_ends(
        &self,
        runner: &WorkflowRunner,
        thread: &ThreadId,
        mut turn: SentTurn,
        mut at: i64,
        mut shown: bool,
    ) -> Option<(i64, bool)> {
        let chat = || self.ctx.upgrade().filter(|_| !self.closing()).and_then(|ctx| chat_if_running(&ctx));
        let provider = chat()?.thread(thread)?.provider;
        let limit = || self.main_account(provider.as_str());
        if !shown {
            read_usage_now();
        }
        loop {
            let over = at + AFTER_RESET_MS;
            sleep_until(over.min(self.now_ms() + LIMIT_CHECK_MS), || self.now_ms()).await;
            let (known, main) = (chat()?.thread(thread).filter(|thread| !thread.archived), limit());
            let gone = known.is_none();
            let account = self.turns.lock().get(thread).filter(|sent| sent.is(&turn)).map(|sent| sent.account.clone());
            let stands = account.is_some() && known.is_none_or(|known| at_rest(&known));
            let room = main.limit == AccountLimit::Room && (shown || main.is_not(account.flatten().as_deref()));
            if self.now_ms() >= over || (stands && room) {
                return (stands && (!gone || self.take(thread, &turn))).then_some((at, gone));
            }
            let AccountLimit::Until(reset) = main.limit else { continue };
            shown = true;
            if stands && is_other_reset(reset, at) {
                if let Some(sent) = self.turns.lock().get_mut(thread).filter(|sent| sent.is(&turn)) {
                    sent.limited = Some(reset);
                }
                (turn.limited, at) = (Some(reset), reset);
                runner.at_limit(&turn.run_id, &turn.step_id, Some(at));
            }
        }
    }

    /// The thread works again after its turn stopped at a usage limit.
    fn goes_on(&self, thread: &ChatThread) {
        let turn = self.turns.lock().get(&thread.id).filter(|turn| turn.limited.is_some()).cloned();
        if let (Some(turn), Some(runner), Some(me)) = (turn, self.runner(), self.me.upgrade()) {
            let (id, account) = (thread.id.clone(), self.main_account(thread.provider.as_str()).email);
            tauri::async_runtime::spawn(async move {
                if runner.waits_for_reset(&turn.run_id)
                    && let Some(sent) = me.turns.lock().get_mut(&id).filter(|sent| sent.is(&turn))
                {
                    sent.account = account;
                }
                runner.at_limit(&turn.run_id, &turn.step_id, None);
            });
        }
    }

    /// Takes a turn out unless somebody else did.
    fn take(&self, thread: &ThreadId, turn: &SentTurn) -> bool {
        let mut turns = self.turns.lock();
        let there = turns.get(thread).is_some_and(|sent| sent.is(turn));
        if there {
            turns.remove(thread);
        }
        there
    }

    /// A thread at rest may never begin the turn it was sent: its session did not start or was stopped. The step has failed
    /// then.
    fn look_for_turn(&self, thread: &ThreadId) {
        let turn = self.turns.lock().get(thread).filter(|turn| turn.arrived && turn.limited.is_none()).cloned();
        let (Some(turn), Some(me)) = (turn, self.me.upgrade()) else { return };
        let thread = thread.clone();
        tauri::async_runtime::spawn(async move {
            let ctx = me.ctx.upgrade().filter(|ctx| !ctx.lifecycle.is_quitting());
            let Some(chat) = ctx.and_then(|ctx| chat_if_running(&ctx)) else { return };
            let reason = match chat.withdraw(&thread, turn.prompt.clone()).await {
                Ok(Withdrawal::Busy) => return,
                Ok(Withdrawal::Gone { reason }) => reason,
                Err(error) => Some(why(&error)),
            };
            // A turn that has just ended was taken out by its end.
            if me.take(&thread, &turn) {
                me.finish(turn, reason, false);
            }
        });
    }

    /// Stops the turn an agent does for a run that ended.
    async fn stop_turn(&self, run_id: &str) {
        let found = self.turns.lock().iter().find(|(_, turn)| turn.run_id == run_id).map(|(id, turn)| (id.clone(), turn.clone()));
        let chat = self.ctx.upgrade().and_then(|ctx| chat_if_running(&ctx));
        let (Some((thread, turn)), Some(chat)) = (found, chat) else { return };
        // Behind another turn it has not begun: that turn is not the run's.
        if self.take(&thread, &turn) && !matches!(chat.unqueue(&thread, turn.prompt.clone()).await, Ok(true)) {
            let _ = chat.interrupt(&thread).await;
            // The interrupt of a session that still starts leaves the message of the step in the queue.
            let _ = chat.unqueue(&thread, turn.prompt).await;
        }
    }

    /// Tells the runner, which writes files and starts the next step.
    fn finish(&self, turn: SentTurn, last_text: Option<String>, ok: bool) {
        if let Some(runner) = self.runner() {
            tauri::async_runtime::spawn(async move { runner.turn_finished(&turn.run_id, &turn.step_id, last_text, ok).await });
        }
    }
}

/// Whether `reset` is not only another reading of `at`.
fn is_other_reset(reset: i64, at: i64) -> bool {
    (reset - at).abs() >= SAME_RESET_MS
}

/// When the used up windows of an account reset (ms).
fn reset_of(windows: &[LimitWindow], now: i64) -> Option<i64> {
    let used_up = windows.iter().filter(|window| window.used_percent >= 100.0);
    used_up.map(|window| window.resets_at * 1_000).filter(|at| *at > now).max()
}

/// Tells the agent how to give the answers of the step.
fn with_answer_hint(prompt: String, run_id: &str, step_id: &str, outputs: &str) -> String {
    let outputs = parse_outputs(outputs).unwrap_or_default();
    if outputs.is_empty() {
        return prompt;
    }
    format!(
        "{prompt}\n\nThis is a step of a workflow. When its work is done, give these answers with the unimux tool \
         workflow_answer (runId \"{run_id}\", stepId \"{step_id}\", values by name):\n{}\nWithout that tool, end your reply with \
         these lines, each with its value after the colon{}.",
        answer_format(&outputs),
        text_rule(&outputs)
    )
}

/// Whether the CLI of a profile says itself when a turn is over.
pub(super) fn says_when_done(state: &Value, profile_id: &str) -> bool {
    cli_of(state, profile_id).is_some_and(|cli| SIGNALLING_CLIS.contains(&cli.as_str()))
}

/// A prompt that was given to a cell.
pub(super) struct CellTurn {
    pub cell: String,
    /// Of the prompt in the queue of the cell.
    pub id: String,
    pub prompt: String,
    /// The CLI of the cell starts with the prompt.
    pub is_new: bool,
    /// The prompt goes on waiting when the CLI ends: it is sent once the cell starts that again (`goOnAfterStart` of the
    /// renderer's promptQueue.ts).
    pub keep: bool,
    /// [`says_when_done`].
    pub precise: bool,
}

/// Waits until the CLI in a cell has the prompt: true, or false when it will never get it, because the user removed the prompt or
/// closed the cell, or the CLI ended or did not begin with it. `None` when nobody waits for it any more (`still`) or unimux is
/// closing.
pub(super) async fn prompt_taken(
    ctx: &Weak<AppContext>,
    team: &AutomationService,
    turn: &CellTurn,
    still: impl Fn() -> bool,
) -> Option<bool> {
    let mut changed = team.statuses.subscribe();
    // The status from before the prompt, by its time.
    let mut before = team.statuses.since(&turn.cell);
    let mut gone: Option<Instant> = None;
    loop {
        changed.borrow_and_update();
        if !still() {
            return None;
        }
        let found = {
            let ctx = ctx.upgrade().filter(|ctx| !ctx.lifecycle.is_quitting())?;
            model::find(&ctx.state.get(), &turn.cell)
        };
        let Some((_, _, found)) = found else { return Some(false) };
        let (status, since) = (team.statuses.get(&turn.cell), team.statuses.since(&turn.cell));
        if waits_there(&found, turn) {
            if status.as_deref() == Some("exited") && !turn.keep {
                return Some(false);
            }
            (before, gone) = (since, None);
        } else if turn.is_new && turn.precise {
            // Its CLI was started with the prompt.
            return Some(true);
        } else {
            // Without a word of the queue the user removed the prompt, also while the CLI works on something else. The window
            // says so before the prompt leaves the queue; one that was put there at the start of a new cell has another id.
            let sent = turn.is_new || team.statuses.is_prompt_sent(&turn.cell, &turn.id);
            match status.as_deref() {
                Some("exited") => return Some(false),
                _ if !sent => {}
                Some("working") => return Some(true),
                // The turn was over before anybody looked.
                Some("ready" | "needs_attention") if since != before => return Some(true),
                _ => {}
            }
            let patience = if sent { NOT_TAKEN_AFTER } else { REMOVED_AFTER };
            if gone.get_or_insert_with(Instant::now).elapsed() >= patience {
                return Some(false);
            }
        }
        tokio::select! {
            changed = changed.changed() => changed.ok()?,
            () = tokio::time::sleep(PROMPT_CHECK) => {}
        }
    }
}

/// Waits until the CLI in a cell has done the prompt it has ([`prompt_taken`]): true, or false when its turn failed, it ended or
/// its cell was closed before. `None` when nobody waits for it any more (`still`) or unimux is closing.
/// `at_limit` hears whether the turn stands at a usage limit, and answers whether it is waited for until it goes on. Until it
/// does, `read_usage` has the usage of the accounts read, which shows the limit later than the CLI.
pub(super) async fn cell_turn(
    ctx: &Weak<AppContext>,
    team: &AutomationService,
    turn: &CellTurn,
    still: impl Fn() -> bool,
    at_limit: impl Fn(bool) -> bool,
    read_usage: impl Fn(),
) -> Option<bool> {
    let mut changed = team.statuses.subscribe();
    let mut ending: Option<(bool, Instant)> = None;
    let mut limited = false;
    let mut usage_read: Option<Instant> = None;
    loop {
        changed.borrow_and_update();
        if !still() {
            return None;
        }
        {
            let ctx = ctx.upgrade().filter(|ctx| !ctx.lifecycle.is_quitting())?;
            if model::find(&ctx.state.get(), &turn.cell).is_none() {
                return Some(false);
            }
        }
        let status = team.statuses.get(&turn.cell);
        let report = team.statuses.report(&turn.cell);
        let reason = report.as_ref().and_then(|report| report.reason.as_deref());
        let error = report.as_ref().and_then(|report| report.error.as_deref());
        let stood = std::mem::replace(&mut limited, reason == Some("error") && error.is_some_and(|e| LIMIT_ERRORS.contains(&e)));
        let waits = (limited || stood) && at_limit(limited);
        if !limited {
            usage_read = None;
        } else if !waits && usage_read.is_none_or(|at| at.elapsed() >= USAGE_AGAIN) {
            usage_read = Some(Instant::now());
            read_usage();
        }
        // How a turn ends that nothing else follows.
        let mut seems = None;
        match status.as_deref() {
            Some("exited") => return Some(false),
            // Also without "working" before: nothing says when Codex begins with the prompt it was started with.
            Some("ready") => return Some(true),
            Some("needs_attention") => match (reason, report.as_ref().is_some_and(|report| !report.hooked)) {
                (Some("error"), _) if waits => {}
                (Some("error"), _) => seems = Some((false, FAILED_TURN_GRACE)),
                _ if !turn.precise => return Some(true),
                (Some("attention"), _) | (_, false) => {}
                // None of its signals came: that its terminal is silent is all there is to see of the end.
                (_, true) => seems = Some((true, SILENT_TURN_GRACE)),
            },
            _ => {}
        }
        ending = seems.map(|(ok, after)| match ending {
            Some((same, at)) if same == ok => (ok, at),
            _ => (ok, Instant::now() + after),
        });
        let ended = async {
            match ending {
                Some((ok, at)) => {
                    tokio::time::sleep_until(at).await;
                    ok
                }
                None => std::future::pending().await,
            }
        };
        tokio::select! {
            changed = changed.changed() => changed.ok()?,
            ok = ended => return Some(ok),
            () = tokio::time::sleep(RESET_CHECK), if limited && !waits => {}
        }
    }
}

/// Whether the prompt is still to be given to the CLI of the cell. That of a new cell waits for its start; one that takes no
/// prompt when it starts finds it in its queue then, under another id.
pub(super) fn waits_there(cell: &Value, turn: &CellTurn) -> bool {
    let queued = || cell.pointer("/promptQueue/items").and_then(Value::as_array).into_iter().flatten();
    let is_given = |item: &Value| model::text(item, "text").is_some_and(|text| text.contains(&turn.prompt));
    queued().any(|item| model::id(item) == turn.id)
        || (turn.is_new && (model::text(cell, "startupPrompt").is_some() || queued().any(is_given)))
}

#[cfg(test)]
#[path = "workflows_tests.rs"]
mod tests;
