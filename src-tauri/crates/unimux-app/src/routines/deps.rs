//! What the routine engine needs from the app: the clock, the usage limits of the accounts hub, the switch to another account
//! (only when the user turned automatic switching on), the starts of threads and cells, scripts and notifications.

use std::collections::BTreeMap;
use std::sync::{Arc, Weak};
use std::time::Duration;

use futures::FutureExt;
use futures::future::BoxFuture;
use serde_json::Value;
use unimux_accounts::auto_switch::{AutoSwitchSettings, auto_switch_on, main_card};
use unimux_accounts::results::{SwapError, SwapResult};
use unimux_accounts::usage::UsageState;
use unimux_accounts::usage::types::{Provider, ProviderUsage, Status};
use unimux_chat::{AccountWindows, LimitWindow};
use unimux_core::i18n::translate;
use unimux_core::time::now_ms;
use unimux_dashboard::model::RefreshFailKind;
use unimux_mcp::service::{AutomationService, model};
use unimux_providers::{AutoSwitch, registry};
use unimux_routines::{
    Agreed, CellMode, OVERLAP, RUNS_WORKFLOW, Routine, RoutineDeps, RoutineEngine, RoutineRun, RoutineTarget, RunState, Schedule,
    ScriptOutcomeView, ScriptRef, Trigger, TurnResult, WAITS_THERE,
};

use super::agreed;
use super::scripts::{self, ScriptOwner};
use super::starts::{self, CLOSING, CellPrompt, StartedRun};
use super::waits::HEADER;
use super::workflows::{BUSY, CellTurn, NOT_TAKEN, cell_turn, prompt_taken, says_when_done, waits_there};
use crate::chat_wiring::blocking;
use crate::commands::accounts::usage;
use crate::commands::os::{NoticeKind, NoticeTarget, language};
use crate::context::AppContext;
use crate::mcp_app::routines::project_of;

/// The title of a notification that names no routine.
const SCHEDULE: &str = "Automatyzacje";

/// How often and how long a switch is tried again while something else changes the accounts.
const SWITCH_AGAIN: Duration = Duration::from_secs(1);
const SWITCH_TRIES: u32 = 10;

/// How long the engine may take to note the answer of a start.
const START_NOTED: Duration = Duration::from_millis(50);

/// What the usage says about the main account of a provider.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AccountLimit {
    /// The usage was not read, or does not tell.
    Unknown,
    /// It can work.
    Room,
    /// It reached a limit that resets then (ms).
    Until(i64),
}

/// The main account of a provider.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MainAccount {
    pub limit: AccountLimit,
    /// Tells it from the other accounts of the provider.
    pub email: Option<String>,
}

impl MainAccount {
    /// Whether it is another one than the account with `email`, as far as both are known.
    pub fn is_not(&self, email: Option<&str>) -> bool {
        self.email.as_deref().zip(email).is_some_and(|(mine, other)| !mine.eq_ignore_ascii_case(other))
    }
}

pub(crate) fn card_of<'a>(state: &'a UsageState, provider: &str) -> Option<&'a ProviderUsage> {
    // A provider with one login and no saved accounts has no card that is marked as the active one.
    let only = || state.providers.iter().find(|card| card.account_id == format!("{provider}:main"));
    Provider::parse(provider).and_then(|provider| main_card(&state.providers, provider)).or_else(only)
}

/// The limit windows of the provider's main account, as `windowsNow` of the windows has them.
pub fn windows_of(state: &UsageState, provider: &str) -> Option<AccountWindows> {
    // Numbers from before a sign-in that ended pass for nobody's.
    let is_gone =
        |status| matches!(status, Status::SignedOut | Status::ApiKey | Status::Expired | Status::Lapsed | Status::Forbidden);
    let card = card_of(state, provider).filter(|card| !is_gone(card.status))?;
    let main = card.windows.iter().map(|w| (w.id.as_str(), w.used_percent, w.resets_at));
    let more = card.extra_windows.iter().map(|w| (w.kind.as_str(), w.used_percent, w.resets_at));
    let window = |(kind, used_percent, resets_at): (&str, f64, f64)| LimitWindow {
        kind: kind.to_string(),
        used_percent,
        resets_at: resets_at as i64,
        label: None,
    };
    let windows: Vec<LimitWindow> = main.chain(more).map(window).collect();
    let read_at = (card.status == Status::Ok).then_some(card.fetched_at as i64);
    (!windows.is_empty()).then_some(AccountWindows { windows, read_at })
}

/// The limit of the provider's main account: the latest reset of the windows that are used up.
pub fn limit_from_usage(state: &UsageState, provider: &str, now_ms: i64) -> AccountLimit {
    let Some(card) = card_of(state, provider).filter(|card| !card.windows.is_empty()) else { return AccountLimit::Unknown };
    let used_up = || card.windows.iter().filter(|window| window.used_percent >= 100.0);
    match used_up().map(|window| (window.resets_at * 1000.0) as i64).filter(|at| *at > now_ms).max() {
        Some(at) => AccountLimit::Until(at),
        None if card.status == Status::Ok && used_up().all(|window| window.resets_at > 0.0) => AccountLimit::Room,
        None => AccountLimit::Unknown,
    }
}

/// The main account of a provider as the accounts hub knows it. Routines and workflows ask it about every limit; only a step
/// in a thread also takes the word of its provider, while the hub does not show the limit yet.
pub fn main_account(provider: &str, now_ms: i64) -> MainAccount {
    let Some(hub) = usage::existing() else { return MainAccount { limit: AccountLimit::Unknown, email: None } };
    let state = hub.usage.state();
    let email = card_of(&state, provider).and_then(|card| card.email.clone());
    MainAccount { limit: limit_from_usage(&state, provider, now_ms), email }
}

pub fn account_limit(provider: &str, now_ms: i64) -> AccountLimit {
    main_account(provider, now_ms).limit
}

/// When the limit of the provider's main account resets (ms); `None` when it can work or the usage is not read.
pub fn known_reset(provider: &str, now_ms: i64) -> Option<i64> {
    match account_limit(provider, now_ms) {
        AccountLimit::Until(at) => Some(at),
        _ => None,
    }
}

/// Reads the usage of the accounts now, as the refresh button does: a limit was hit that the last reading does not show yet.
/// An account that was read in the last half a minute is left out.
pub fn read_usage_now() {
    if let Some(hub) = usage::existing() {
        tauri::async_runtime::spawn(hub.usage.refresh_now());
    }
}

/// Changes the account with `switch` unless the main one has room by then (`limited`): somebody else may have changed it. `one`
/// is held meanwhile, and what else changes the accounts is waited for a little.
async fn switch_from_limit<F>(one: &tokio::sync::Mutex<()>, limited: impl Fn() -> bool, switch: impl Fn() -> F) -> bool
where
    F: Future<Output = SwapResult>,
{
    let _one = one.lock().await;
    for _ in 0..SWITCH_TRIES {
        if !limited() {
            return true;
        }
        let result = switch().await;
        if result.error != Some(SwapError::Busy) {
            return result.ok;
        }
        tokio::time::sleep(SWITCH_AGAIN).await;
    }
    false
}

/// Whether a routine may change the main account of the provider: the user turned automatic switching on for it, and its
/// provider allows that.
pub fn may_switch(settings: &Value, provider: &str) -> bool {
    let allowed = registry().get(provider).is_some_and(|known| known.auto_switch == AutoSwitch::Allowed);
    let on = |provider| auto_switch_on(&AutoSwitchSettings::from_value(settings.get("accountSwitch")), provider);
    allowed && Provider::parse(provider).is_some_and(on)
}

/// Holds the context weakly: the context owns the service.
pub struct AppRoutineDeps {
    ctx: Weak<AppContext>,
    clock_offset_ms: i64,
    /// Held while a cell is added, so that runs of the same minute share a grid.
    grids: Arc<tokio::sync::Mutex<()>>,
    /// Held while the main account is changed: routines due at the same minute change it once.
    switches: Arc<tokio::sync::Mutex<()>>,
}

impl AppRoutineDeps {
    pub fn new(ctx: &Arc<AppContext>) -> AppRoutineDeps {
        AppRoutineDeps {
            ctx: Arc::downgrade(ctx),
            clock_offset_ms: ctx.overrides.clock_offset_ms.unwrap_or(0),
            grids: Arc::default(),
            switches: Arc::default(),
        }
    }

    pub fn now(&self) -> i64 {
        now_ms() + self.clock_offset_ms
    }
}

impl RoutineDeps for AppRoutineDeps {
    fn now_ms(&self) -> i64 {
        self.now()
    }

    fn limit_reset_at(&self, provider: &str) -> Option<i64> {
        known_reset(provider, self.now())
    }

    fn has_room(&self, provider: &str) -> bool {
        account_limit(provider, self.now()) == AccountLimit::Room
    }

    fn start_turn(&self, target: &RoutineTarget, prompt: String, origin: &str) -> BoxFuture<'static, Result<String, String>> {
        let (ctx, target, origin) = (self.ctx.clone(), target.clone(), origin.to_string());
        let (now, grids) = (self.now(), self.grids.clone());
        async move {
            let ctx = ctx.upgrade().filter(|ctx| !ctx.lifecycle.is_quitting()).ok_or(CLOSING)?;
            let run = StartedRun::of(&ctx, &origin).ok_or(CLOSING)?;
            match target {
                RoutineTarget::Agent { agent_ref, project_id } => {
                    starts::start_thread(&ctx, agent_ref, project_id, prompt, &run, now).await
                }
                RoutineTarget::Cell { project_id, profile_id, cell_mode } => {
                    let team = crate::commands::mcp::automation().ok_or("The team service is not running.")?;
                    let _one = grids.lock().await;
                    run.check(agreed::full_cli(&ctx, &profile_id))?;
                    let routine = &run.routine;
                    let cell_prompt = CellPrompt {
                        project_id: &project_id,
                        profile_id: &profile_id,
                        last: routine.cell_id.as_deref().filter(|_| cell_mode == CellMode::Reuse),
                        name: &routine.name,
                        prompt: &prompt,
                        id: &run.run_id,
                        // Nobody sends it again after a restart.
                        keep: true,
                        // The timer skips what is due during a pause; the user's own click runs it.
                        waits: false,
                    };
                    let to = starts::send_to_cell(&ctx, &team, cell_prompt).await?;
                    let answer = format!("{WAITS_THERE}cell:{}", to.cell);
                    let turn = CellTurn {
                        cell: to.cell,
                        id: run.run_id.clone(),
                        prompt,
                        is_new: to.is_new,
                        keep: true,
                        precise: says_when_done(&ctx.state.get(), &profile_id),
                    };
                    follow_cell(&ctx, team, turn, run);
                    Ok(answer)
                }
                RoutineTarget::Workflow { workflow_id, .. } => {
                    let begin = move || start_workflow(&ctx, &workflow_id, prompt, run);
                    tokio::task::spawn_blocking(begin).await.map_err(|e| e.to_string())?
                }
            }
        }
        .boxed()
    }

    /// A script without an owner has no consent.
    fn run_script(&self, _script: &ScriptRef) -> BoxFuture<'static, ScriptOutcomeView> {
        async { scripts::failed(RefreshFailKind::Consent, None) }.boxed()
    }

    fn run_check(&self, routine: &Routine, script: &ScriptRef) -> BoxFuture<'static, ScriptOutcomeView> {
        let Some(ctx) = self.ctx.upgrade() else { return self.run_script(script) };
        scripts::run_check_script(&ctx, ScriptOwner::Routine { id: routine.id.clone(), name: routine.name.clone() }, script)
    }

    fn notify(&self, routine_id: &str, text: &str) {
        let Some(ctx) = self.ctx.upgrade() else { return };
        let Some(os) = ctx.os.get() else { return };
        let names = ctx.routines.get().map(|service| service.engine.list()).unwrap_or_default();
        let names: Vec<&str> = names.iter().map(|routine| routine.name.as_str()).collect();
        let (title, body) = notice_of(text, &names, &language(&ctx.state.get()));
        let target = NoticeTarget::Routine { routine_id: routine_id.to_string() };
        os.notice_by_rules(NoticeKind::News, target, &title, &body);
    }

    fn provider_of(&self, routine: &Routine) -> Option<String> {
        let ctx = self.ctx.upgrade()?;
        match &routine.target {
            RoutineTarget::Agent { agent_ref, project_id } => {
                if let Some(chosen) = &routine.model {
                    return Some(chosen.provider.clone());
                }
                // Reads the definition of the agent.
                let spec = blocking(|| crate::catalog_wiring::launch_spec(&ctx, agent_ref, project_id))?;
                Some(spec.provider.as_str().to_string())
            }
            RoutineTarget::Cell { profile_id, .. } => starts::cli_of(&ctx.state.get(), profile_id),
            // Its steps look at the limits of their agents themselves.
            RoutineTarget::Workflow { .. } => None,
        }
    }

    fn workflow_ended(&self, run_id: &str) -> Option<TurnResult> {
        let ctx = self.ctx.upgrade()?;
        // Its turns do not end by the quit: the run goes on at the next start.
        let service = ctx.routines.get().filter(|_| !ctx.lifecycle.is_quitting())?;
        // Removed with its workflow.
        let Some(run) = service.workflows.runner.run(run_id) else { return Some(TurnResult::Stopped) };
        match run.status {
            RunState::Running | RunState::WaitingTurn | RunState::WaitingApproval => None,
            RunState::Completed | RunState::Stopped => Some(TurnResult::Done),
            RunState::Failed => Some(TurnResult::Failed),
            RunState::Cancelled => Some(TurnResult::Stopped),
        }
    }

    fn payload_header(&self) -> String {
        let language = self.ctx.upgrade().map(|ctx| language(&ctx.state.get())).unwrap_or_default();
        translate(&language, HEADER, &[])
    }

    fn switch_account(&self, provider: &str) -> BoxFuture<'static, bool> {
        let ctx = self.ctx.upgrade().filter(|ctx| !ctx.lifecycle.is_quitting());
        let allowed = ctx.is_some_and(|ctx| may_switch(&ctx.state.get()["settings"], provider));
        let hub = usage::existing().filter(|_| allowed).zip(Provider::parse(provider));
        let (switches, offset) = (self.switches.clone(), self.clock_offset_ms);
        async move {
            let Some((hub, provider)) = hub else { return false };
            let limited = || known_reset(provider.as_str(), now_ms() + offset).is_some();
            switch_from_limit(&switches, limited, || hub.auto.switch_now(provider, None)).await
        }
        .boxed()
    }

    fn completed(&self, routine: &Routine, run: &RoutineRun) {
        let ctx = self.ctx.clone();
        let run = StartedRun { routine: routine.clone(), run_id: run.id.clone(), agreed: run.agreed.clone() };
        tauri::async_runtime::spawn(async move { start_next(&ctx, run).await });
    }

    fn closing(&self) -> bool {
        self.ctx.upgrade().is_none_or(|ctx| ctx.lifecycle.is_quitting())
    }

    fn paused(&self) -> bool {
        self.ctx.upgrade().is_none_or(|ctx| model::paused(&ctx.state.get()))
    }
}

/// Starts the workflow of a routine, with what a request brought as the variable `payload`. Reads the files of its agents.
fn start_workflow(ctx: &Arc<AppContext>, id: &str, payload: String, run: StartedRun) -> Result<String, String> {
    let service = ctx.routines.get().ok_or(CLOSING)?;
    if let Some(agreed) = &run.agreed {
        let now = service.workflows.store.get(id).map(|workflow| agreed::of_workflow(ctx, &workflow));
        if !now.is_none_or(|now| Agreed::allows(agreed, &now)) {
            return Err(agreed::NOT_AGREED.into());
        }
    }
    let mut vars = BTreeMap::new();
    // Also an empty one: a name without a value stays in the prompt as it is written.
    if !payload.is_empty() || run.routine.schedule == Schedule::Webhook {
        vars.insert("payload".to_string(), Value::String(payload));
    }
    let started = match service.engine.is_by_hand(&run.run_id) {
        // The user started it themselves during a pause, so nothing holds its steps either.
        true => service.workflows.run(id, vars),
        false => service.workflows.run_triggered(id, vars, run.agreed),
    };
    match started {
        Ok(workflow_run) => Ok(format!("{RUNS_WORKFLOW}{workflow_run}")),
        Err(why) if why == BUSY => Err(OVERLAP.into()),
        Err(why) => Err(why),
    }
}

/// Starts the workflows that come after a run of a routine.
async fn start_next(ctx: &Weak<AppContext>, run: StartedRun) {
    let service = ctx.upgrade().and_then(|ctx| ctx.routines.get().cloned());
    if let Some(service) = service {
        let project = project_of(&run.routine).to_string();
        service.start_triggered(Trigger::Routine(run.routine.id), &project, BTreeMap::new(), run.agreed).await;
    }
}

/// The run of a routine in a cell is over for the engine once the CLI has the prompt. The workflows after it wait for the end
/// of the turn, as the steps in a cell do.
pub(super) fn follow_cell(ctx: &Arc<AppContext>, team: Arc<AutomationService>, turn: CellTurn, run: StartedRun) {
    let ctx = Arc::downgrade(ctx);
    tauri::async_runtime::spawn(async move {
        let exists = || has_routine(&ctx, &run.routine.id);
        let Some(service) = ctx.upgrade().and_then(|ctx| ctx.routines.get().cloned()) else { return };
        if follow_prompt(&ctx, &service.engine, &team, &turn).await
            && cell_turn(&ctx, &team, &turn, exists, |_| false, || ()).await == Some(true)
        {
            start_next(&ctx, run).await;
        }
    });
}

/// Tells the engine what becomes of a prompt that waits in a cell. Answers whether the CLI has it.
async fn follow_prompt(ctx: &Weak<AppContext>, engine: &RoutineEngine, team: &AutomationService, turn: &CellTurn) -> bool {
    // The run goes away with its routine.
    let Some(taken) = prompt_taken(ctx, team, turn, || engine.has_run(&turn.id)).await else { return false };
    if let Some(ctx) = ctx.upgrade().filter(|_| taken) {
        ctx.pauses.works_alone(&turn.cell, &turn.id, team);
    }
    while !prompt_gone(engine, &turn.id, taken) {
        tokio::time::sleep(START_NOTED).await;
    }
    taken
}

/// False while the engine does not know the cell of the run yet.
fn prompt_gone(engine: &RoutineEngine, run_id: &str, taken: bool) -> bool {
    blocking(|| engine.prompt_gone(run_id, if taken { Ok(()) } else { Err(NOT_TAKEN) }))
}

fn has_routine(ctx: &Weak<AppContext>, id: &str) -> bool {
    let service = ctx.upgrade().and_then(|ctx| ctx.routines.get().cloned());
    service.is_some_and(|service| service.engine.list().iter().any(|routine| routine.id == id))
}

/// Follows the prompts of routines that waited in a cell when unimux was closed. The workflows after them do not start, as
/// after every run of an earlier process.
pub(super) fn follow_again(ctx: &Arc<AppContext>, engine: &Arc<RoutineEngine>, team: &Arc<AutomationService>) {
    for run in engine.in_cells() {
        let Some(cell) = run.cell_id else { continue };
        let state = ctx.state.get();
        let found = model::find(&state, &cell).map(|(_, _, found)| found);
        // The user may have given the routine another target or prompt since: the cell tells which CLI it is, the run its prompt.
        let precise =
            found.as_ref().and_then(|found| model::text(found, "profileId")).is_some_and(|id| says_when_done(&state, id));
        let is_known = precise || run.waiting_prompt.is_some();
        let of_routine = || engine.list().into_iter().find(|routine| routine.id == run.routine_id).map(|routine| routine.prompt);
        let prompt = run.waiting_prompt.or_else(of_routine).unwrap_or_default();
        // The CLI of a new cell did not start yet, or its prompt has another id in the queue.
        let is_new = !precise || found.as_ref().is_some_and(|found| model::text(found, "startupPrompt").is_some());
        let turn = CellTurn { cell, id: run.id, prompt, is_new, keep: true, precise };
        let (ctx, engine, team) = (Arc::downgrade(ctx), engine.clone(), team.clone());
        if !found.as_ref().is_some_and(|found| waits_there(found, &turn)) {
            // It left the queue right before unimux was closed. Nobody knows that of a prompt that an earlier version did not note.
            prompt_gone(&engine, &turn.id, found.is_some() && is_known);
            continue;
        }
        tauri::async_runtime::spawn(async move { follow_prompt(&ctx, &engine, &team, &turn).await });
    }
}

/// The title and the text of the notification for what the engine tells ("<name of the routine>: <message key>").
fn notice_of(text: &str, names: &[&str], language: &str) -> (String, String) {
    let named = names.iter().filter_map(|name| Some((*name, text.strip_prefix(name)?.strip_prefix(": ")?)));
    match named.max_by_key(|(name, _)| name.len()) {
        Some((name, message)) => (name.to_string(), translate(language, starts::shown(message), &[])),
        None => (translate(language, SCHEDULE, &[]), text.to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::sync::atomic::{AtomicBool, AtomicU32, Ordering::SeqCst};
    use unimux_accounts::usage::types::{ExtraWindow, Source, UsageWindow, WindowId, WindowKind};

    fn card(provider: &str, active: bool, windows: &[(f64, f64)]) -> ProviderUsage {
        let mut card = ProviderUsage::new("a", Provider::parse(provider).unwrap(), Status::Ok, 0.0, Source::Live);
        card.active = active;
        let window = |&(used_percent, resets_at): &(f64, f64)| UsageWindow { id: WindowId::FiveHour, used_percent, resets_at };
        card.windows = windows.iter().map(window).collect();
        card
    }

    #[test]
    fn limit_from_usage_reads_only_full_windows_of_the_active_account() {
        let providers = vec![
            card("claude", true, &[(100.0, 1_800_000_000.0), (40.0, 1_800_500_000.0)]),
            card("claude", false, &[(100.0, 1_900_000_000.0)]),
        ];
        let state = UsageState { providers, ..UsageState::default() };
        assert_eq!(limit_from_usage(&state, "claude", 1_700_000_000_000), AccountLimit::Until(1_800_000_000_000));
        assert_eq!(limit_from_usage(&state, "codex", 1_700_000_000_000), AccountLimit::Unknown);
        let later = limit_from_usage(&state, "claude", 1_850_000_000_000);
        assert_eq!(later, AccountLimit::Room, "a reset in the past holds nobody back");
    }

    #[test]
    fn a_chat_that_waits_knows_every_window_of_the_active_account() {
        let mut main = card("claude", true, &[(40.0, 1_800_000_000.0)]);
        main.extra_windows =
            vec![ExtraWindow { kind: WindowKind::SevenDayOpus, used_percent: 100.0, resets_at: 1_800_500_000.0 }];
        main.fetched_at = 7.0;
        let of = |card: ProviderUsage| windows_of(&UsageState { providers: vec![card], ..UsageState::default() }, "claude");
        let told = of(main.clone()).unwrap();
        let kinds: Vec<_> = told.windows.iter().map(|w| (w.kind.as_str(), w.used_percent, w.resets_at)).collect();
        assert_eq!(kinds, [("5h", 40.0, 1_800_000_000), ("7d-opus", 100.0, 1_800_500_000)]);
        assert_eq!(told.read_at, Some(7));
        main.status = Status::Error;
        assert_eq!(of(main.clone()).unwrap().read_at, None, "old numbers");
        main.status = Status::Expired;
        assert_eq!(of(main), None, "the sign-in ended");
        assert_eq!(of(card("claude", true, &[])), None);
    }

    /// The usual case of Codex: `codex_refs` marks no card as the active one.
    #[test]
    fn a_single_login_without_saved_accounts_has_a_limit() {
        let of = |id: &str, percent: f64| {
            let mut card = card("codex", false, &[(percent, 1_800_000_000.0)]);
            card.account_id = id.into();
            let state = UsageState { providers: vec![card], ..UsageState::default() };
            limit_from_usage(&state, "codex", 1_700_000_000_000)
        };
        assert_eq!(of("codex:main", 100.0), AccountLimit::Until(1_800_000_000_000));
        assert_eq!(of("codex:main", 40.0), AccountLimit::Room);
        assert_eq!(of("codex:0f8e", 100.0), AccountLimit::Unknown, "a saved account is not the one that works");
    }

    #[test]
    fn an_account_is_another_one_only_when_both_are_known() {
        let main = |email: Option<&str>| MainAccount { limit: AccountLimit::Room, email: email.map(str::to_string) };
        assert!(main(Some("b@x.test")).is_not(Some("a@x.test")));
        assert!(!main(Some("A@x.test")).is_not(Some("a@x.test")));
        assert!(!main(None).is_not(Some("a@x.test")) && !main(Some("a@x.test")).is_not(None));
    }

    #[test]
    fn numbers_that_do_not_tell_are_no_room() {
        let of = |status: Status, windows: &[(f64, f64)]| {
            let mut card = card("claude", true, windows);
            card.status = status;
            limit_from_usage(&UsageState { providers: vec![card], ..UsageState::default() }, "claude", 1_700_000_000_000)
        };
        assert_eq!(of(Status::Ok, &[]), AccountLimit::Unknown);
        assert_eq!(of(Status::Ok, &[(100.0, 0.0)]), AccountLimit::Unknown, "nobody knows the reset");
        assert_eq!(of(Status::Error, &[(40.0, 1_800_000_000.0)]), AccountLimit::Unknown, "old numbers");
        assert_eq!(of(Status::Error, &[(100.0, 1_800_000_000.0)]), AccountLimit::Until(1_800_000_000_000));
    }

    #[tokio::test(start_paused = true)]
    async fn two_routines_at_the_limit_change_the_account_once() {
        let (one, limited, calls) = (tokio::sync::Mutex::new(()), AtomicBool::new(true), AtomicU32::new(0));
        let switch = async || {
            calls.fetch_add(1, SeqCst);
            tokio::time::sleep(Duration::from_secs(2)).await;
            limited.store(false, SeqCst);
            SwapResult::ok(None)
        };
        let run = || switch_from_limit(&one, || limited.load(SeqCst), &switch);
        assert_eq!(tokio::join!(run(), run()), (true, true));
        assert_eq!(calls.load(SeqCst), 1);
    }

    #[tokio::test(start_paused = true)]
    async fn a_switch_waits_for_another_change_of_the_accounts() {
        let one = tokio::sync::Mutex::new(());
        let calls = AtomicU32::new(0);
        let busy_until = |free: u32, then: SwapResult| {
            calls.store(0, SeqCst);
            let calls = &calls;
            move || {
                let busy = calls.fetch_add(1, SeqCst) + 1 < free;
                std::future::ready(if busy { SwapResult::fail(SwapError::Busy) } else { then.clone() })
            }
        };
        assert!(switch_from_limit(&one, || true, busy_until(3, SwapResult::ok(None))).await);
        assert_eq!(calls.load(SeqCst), 3);
        // The automatic switcher was the one who worked.
        assert!(switch_from_limit(&one, || calls.load(SeqCst) < 2, busy_until(9, SwapResult::ok(None))).await);
        // Any other refusal is final, and so is an account that stays busy.
        assert!(!switch_from_limit(&one, || true, busy_until(1, SwapResult::fail(SwapError::NoTarget))).await);
        assert_eq!(calls.load(SeqCst), 1);
        assert!(!switch_from_limit(&one, || true, busy_until(99, SwapResult::ok(None))).await);
        assert_eq!(calls.load(SeqCst), SWITCH_TRIES);
    }

    #[test]
    fn may_switch_respects_the_setting_and_the_registry() {
        assert!(may_switch(&json!({ "accountSwitch": { "enabled": true } }), "claude"));
        assert!(!may_switch(&json!({ "accountSwitch": { "enabled": false } }), "claude"));
        assert!(!may_switch(&json!({}), "claude"));
        // Codex has a switch of its own under the main one.
        assert!(may_switch(&json!({ "accountSwitch": { "enabled": true, "codex": true } }), "codex"));
        assert!(!may_switch(&json!({ "accountSwitch": { "codex": true } }), "codex"));
        assert!(!may_switch(&json!({ "accountSwitch": { "enabled": true } }), "gemini"), "its registry entry forbids it");
    }

    #[test]
    fn a_notice_names_the_routine_and_speaks_the_language_of_the_user() {
        let names = ["Raport", "Raport: dzienny"];
        let notice = |text: &str| notice_of(text, &names, "en");
        let of = |title: &str, body: &str| (title.to_string(), body.to_string());
        assert_eq!(
            notice("Raport: dzienny: Limit użycia jest wyczerpany."),
            of("Raport: dzienny", "The usage limit is reached.")
        );
        assert_eq!(notice("Raport: Error: no network"), of("Raport", "Error: no network"));
        assert_eq!(notice("Raport: Agent mode is off."), of("Raport", "Agent mode is off."));
        assert_eq!(notice("Inny: x"), of("Automations", "Inny: x"));
        assert_eq!(notice_of("Raport: Agent mode is off.", &names, "pl").1, "Tryb Agent jest wyłączony.");
    }
}
