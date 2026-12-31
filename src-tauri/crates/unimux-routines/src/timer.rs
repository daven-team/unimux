//! Runs the routines when they are due. One timer sleeps until the earliest due time ([`run_timer`]); what is due, and whether
//! it may run, is decided by the [`RoutineEngine`]. Nothing runs, and no timer is armed, until routines are turned on.

use crate::model::{
    Agreed, CellMode, LimitPolicy, MissedPolicy, Routine, RoutineRun, RoutineTarget, RunStatus, Schedule, ScriptOutcomeView,
    ScriptRef,
};
use crate::schedule::{last_due, next_due, validate};
use crate::store::{Data, RoutineStore};
use futures::future::{BoxFuture, join_all};
use parking_lot::Mutex;
use serde_json::Value;
use std::collections::HashSet;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::{Notify, watch};
use tokio_util::sync::CancellationToken;
use unimux_core::utf16::js_trim;

/// A due time older than this was missed: unimux did not run or the computer slept.
const GRACE_MS: i64 = 2 * 60_000;
/// A computer that wakes up, or a clock that was changed, is noticed after this time.
const MAX_SLEEP: Duration = Duration::from_secs(60);
/// Before "cell:<id>" in an answer of [`RoutineDeps::start_turn`]: the prompt still waits there.
pub const WAITS_THERE: &str = "waits:";
/// Two readings of the same reset differ by less than this.
pub const SAME_RESET_MS: i64 = 60_000;

// Polish keys of `src/shared/orchestrationMessages.ts`.
const NOT_FOUND: &str = "Nie ma tego zadania w harmonogramie.";
const CHANGED: &str = "To zadanie zmieniło się w międzyczasie. Otwórz je ponownie i wprowadź zmiany jeszcze raz.";
const BUSY: &str = "Poprzednie uruchomienie jeszcze trwa.";
const PAUSED: &str = "Automatyzacja jest wstrzymana.";
const DAILY_CAP: &str = "Osiągnięto dzisiejszy limit uruchomień.";
const SCRIPT_FAILED: &str = "Skrypt nie powiódł się.";
const LIMITED: &str = "Limit użycia jest wyczerpany.";
const NOT_SAVED: &str = "Nie udało się zapisać harmonogramu.";
const READ_ONLY: &str = "Harmonogram jest tylko do odczytu: plik jest nieczytelny albo zapisała go nowsza wersja unimux.";

pub trait RoutineDeps: Send + Sync {
    fn now_ms(&self) -> i64;
    /// When the usage limit resets that the provider's account has reached.
    fn limit_reset_at(&self, provider: &str) -> Option<i64>;
    /// Whether the provider's account can work for sure: its usage is known and no limit is reached.
    fn has_room(&self, _provider: &str) -> bool {
        false
    }
    /// Starts a turn and answers the thread id, or "cell:<id>". `origin` is "routine:<routineId>:<runId>". The future must not
    /// wait for the end of that turn: [`RoutineEngine::turn_finished`] tells it. Nor for a prompt that waits in a cell
    /// ([`WAITS_THERE`]): [`RoutineEngine::prompt_gone`] tells what became of it.
    fn start_turn(&self, target: &RoutineTarget, prompt: String, origin: &str) -> BoxFuture<'static, Result<String, String>>;
    fn run_script(&self, script: &ScriptRef) -> BoxFuture<'static, ScriptOutcomeView>;
    /// Runs the check script of this routine: the user allows a script for its owner.
    fn run_check(&self, _routine: &Routine, script: &ScriptRef) -> BoxFuture<'static, ScriptOutcomeView> {
        self.run_script(script)
    }
    /// Tells the user why the routine did not start: "<name>: <reason>". A reason of the engine is a Polish message key, which
    /// the app translates.
    fn notify(&self, routine_id: &str, text: &str);
    /// Whose usage limit counts for the target.
    fn provider_of(&self, _target: &RoutineTarget) -> Option<String> {
        None
    }
    /// Changes to an account that has not reached its limit; false when there is none or the user did not allow it.
    fn switch_account(&self, _provider: &str) -> BoxFuture<'static, bool> {
        Box::pin(async { false })
    }
    /// The user paused the automation.
    fn paused(&self) -> bool {
        false
    }
    /// The turn of a run ended well, also when the agent had nothing to tell. Called once for a run, and never for one that an
    /// earlier process of unimux began. Not called for a prompt in a cell, whose end the engine does not hear of.
    fn completed(&self, _routine: &Routine, _run: &RoutineRun) {}
    /// unimux quits: nothing starts any more, and what should have goes the way of every run that the end of unimux cut.
    fn closing(&self) -> bool {
        false
    }
}

/// The reason of a run that was skipped is one of `missed`, `paused`, `overlap`, `dailyCap`, `noWake`, `limit` and `disabled`
/// (the routine, or all of them, were turned off while it waited). A failed one has `checkScript`, `interrupted` (unimux was
/// closed), the error of the start, or none when the turn itself failed.
pub struct RoutineEngine {
    state: Mutex<State>,
    deps: Arc<dyn RoutineDeps>,
    version: watch::Sender<u64>,
}

struct State {
    store: RoutineStore,
    on: bool,
    /// The runs of this process whose turn may still run.
    begun: HashSet<String>,
    /// The runs that the user started themselves during the pause that goes on.
    by_hand: HashSet<String>,
}

/// A run that was claimed: it is in the file, and later due times see that it is open.
struct Job {
    routine_id: String,
    run_id: String,
    /// Ask the check script first.
    check: bool,
    /// The user started it and is told about errors by the answer.
    manual: bool,
}

impl RoutineEngine {
    /// Runs that the end of the last unimux process interrupted have failed; the ones that wait for a reset or in a cell go on.
    pub fn new(mut store: RoutineStore, deps: Arc<dyn RoutineDeps>) -> Arc<RoutineEngine> {
        let now = deps.now_ms();
        let cut = |run: &RoutineRun| run.is_open() && run.status != RunStatus::WaitingForReset && !run.waits_in_cell();
        for run in store.data.runs.iter_mut().filter(|run| cut(run)) {
            run.end(RunStatus::Failed, Some("interrupted"), now);
        }
        Arc::new(RoutineEngine {
            state: Mutex::new(State { store, on: false, begun: HashSet::new(), by_hand: HashSet::new() }),
            deps,
            version: watch::Sender::new(0),
        })
    }

    /// `settings.routinesEnabled`, also at the start of unimux: due times since the last start count as missed only when
    /// routines were on then. Turning them off ends the runs that wait for a reset.
    pub fn set_enabled(&self, on: bool) {
        let now = self.deps.now_ms();
        self.change(|state| {
            let data = &mut state.store.data;
            // A due time of this very moment counts.
            let enabled_at = on.then(|| data.enabled_at.unwrap_or(now - 1));
            let changed = state.on != on || data.enabled_at != enabled_at;
            (state.on, data.enabled_at) = (on, enabled_at);
            let dropped = !on && data.drop_waiting(None, now);
            changed || dropped
        });
    }

    pub fn list(&self) -> Vec<Routine> {
        self.state.lock().store.data.routines.clone()
    }

    /// Adds a routine (an empty id gets a new one) or replaces the one with its id. The times and the remembered cell are
    /// kept by the engine. `Err` is a Polish message key.
    pub fn save(&self, routine: Routine) -> Result<Routine, String> {
        self.save_over(routine, false)
    }

    /// [`RoutineEngine::save`] for an editor, which shows the routine as it was when it was opened: refused when the routine was
    /// changed or removed since.
    pub fn save_edited(&self, routine: Routine) -> Result<Routine, String> {
        self.save_over(routine, true)
    }

    fn save_over(&self, mut routine: Routine, only_unchanged: bool) -> Result<Routine, String> {
        validate(&routine)?;
        let now = self.deps.now_ms();
        let is_new = routine.id.is_empty();
        if is_new {
            routine.id = uuid::Uuid::new_v4().to_string();
        }
        self.edit(|data| {
            if only_unchanged && !is_new {
                let stored = data.routine(&routine.id).ok_or(NOT_FOUND)?;
                if stored.updated_at != routine.updated_at {
                    return Err(CHANGED);
                }
            }
            let old = data.routines.iter_mut().find(|old| old.id == routine.id);
            routine.created_at = old.as_ref().map_or(now, |old| old.created_at);
            routine.updated_at = now;
            routine.cell_id = old.as_ref().filter(|old| old.target == routine.target).and_then(|old| old.cell_id.clone());
            // The windows never get the token, and what the runs note is not theirs to say.
            let is_hook = routine.schedule == Schedule::Webhook;
            routine.hook_token = old.as_ref().filter(|_| is_hook).and_then(|old| old.hook_token.clone());
            routine.failures = old.as_ref().map_or(0, |old| old.failures);
            let same = old.as_ref().filter(|old| routine.one_thread && old.one_thread && old.target == routine.target);
            routine.thread_id = same.and_then(|old| old.thread_id.clone());
            match old {
                Some(old) => *old = routine.clone(),
                None => data.routines.push(routine.clone()),
            }
            if !routine.enabled {
                data.drop_waiting(Some(&routine.id), now);
            }
            Ok(routine)
        })
    }

    /// Removes a routine and its history. A turn that runs goes on.
    pub fn remove(&self, id: &str) -> bool {
        let removed = self.edit(|data| {
            data.routine(id).ok_or(NOT_FOUND)?;
            data.routines.retain(|routine| routine.id != id);
            data.runs.retain(|run| run.routine_id != id);
            data.starts.remove(id);
            Ok(())
        });
        removed.is_ok()
    }

    /// Runs what is due and answers when to come back; `None` when there is nothing to wait for.
    pub async fn tick(&self) -> Option<i64> {
        let jobs = self.claim();
        join_all(jobs.iter().map(|job| self.perform(job))).await;
        self.next_wake()
    }

    /// Runs a routine for the user and answers the id of the run, also when the routine is off or everything is paused. Its
    /// schedule and its check script do not matter, the limits do. `Err` is a Polish message key or the error of the start.
    pub async fn run_now(&self, id: &str) -> Result<String, String> {
        self.run_for(id, None).await
    }

    /// [`RoutineEngine::run_now`] for an agent, with what the user agreed to. It starts nothing during a pause.
    pub async fn run_now_for_agent(&self, id: &str, agreed: Vec<Agreed>) -> Result<String, String> {
        self.run_for(id, Some(agreed)).await
    }

    /// Why the routine cannot run now, whatever a pause holds: a Polish message key.
    pub fn refusal(&self, id: &str) -> Option<&'static str> {
        Self::refusal_in(&self.state.lock().store.data, id, self.deps.now_ms())
    }

    /// Whether the user started the run themselves during the pause that goes on.
    pub fn is_by_hand(&self, run_id: &str) -> bool {
        self.state.lock().by_hand.contains(run_id)
    }

    /// The pause of automation ended: the next one holds everything again.
    pub fn go_on(&self) {
        self.state.lock().by_hand.clear();
    }

    fn refusal_in(data: &Data, id: &str, now: i64) -> Option<&'static str> {
        let Some(routine) = data.routine(id) else { return Some(NOT_FOUND) };
        if data.busy(id) { Some(BUSY) } else { data.capped(routine, now).then_some(DAILY_CAP) }
    }

    async fn run_for(&self, id: &str, agreed: Option<Vec<Agreed>>) -> Result<String, String> {
        let (now, paused) = (self.deps.now_ms(), self.deps.paused());
        let by_hand = paused && agreed.is_none();
        let run_id = self.edit(|data| {
            let held = || (paused && !by_hand).then_some(PAUSED);
            if let Some(refused) = Self::refusal_in(data, id, now).or_else(held) {
                return Err(refused);
            }
            let run_id = data.add_run(id, now);
            if let Some(run) = data.run(&run_id) {
                run.agreed = agreed;
            }
            Ok(run_id)
        })?;
        if by_hand {
            self.state.lock().by_hand.insert(run_id.clone());
        }
        self.perform(&Job { routine_id: id.into(), run_id: run_id.clone(), check: false, manual: true }).await?;
        Ok(run_id)
    }

    /// The turn of a run ended; `ok` is false when it failed or was interrupted.
    pub fn turn_finished(&self, run_id: &str, ok: bool) {
        self.end_turn(run_id, if ok { RunStatus::Completed } else { RunStatus::Failed });
        let completed = {
            let mut state = self.state.lock();
            if !state.begun.remove(run_id) || !ok {
                return;
            }
            let data = &mut state.store.data;
            // A quiet run said before that it has nothing to tell.
            let ended = data.run(run_id).filter(|run| matches!(run.status, RunStatus::Completed | RunStatus::NoUpdate));
            let run = ended.cloned();
            run.and_then(|run| Some((data.routine(&run.routine_id).cloned()?, run)))
        };
        if let Some((routine, run)) = completed {
            self.deps.completed(&routine, &run);
        }
    }

    /// The prompt that waited in a cell is there no more: the CLI has it, or never got it for this reason. False while the start
    /// of the run is not noted yet: then it has to be told again.
    pub fn prompt_gone(&self, run_id: &str, result: Result<(), &str>) -> bool {
        let now = self.deps.now_ms();
        let mut noted = true;
        self.change(|state| {
            let Some(run) = state.store.data.run(run_id).filter(|run| run.is_open()) else { return false };
            noted = run.waits_in_cell();
            match result {
                _ if !noted => {}
                Ok(()) => run.end(RunStatus::Sent, None, now),
                Err(reason) => run.end(RunStatus::Failed, Some(reason), now),
            }
            noted
        });
        noted
    }

    pub fn has_run(&self, run_id: &str) -> bool {
        self.state.lock().store.data.runs.iter().any(|run| run.id == run_id)
    }

    /// The runs whose prompt waits in a cell.
    pub fn in_cells(&self) -> Vec<RoutineRun> {
        self.state.lock().store.data.runs.iter().filter(|run| run.waits_in_cell()).cloned().collect()
    }

    /// The agent has nothing to tell; false when the run does not go on (any more) or its routine is not quiet.
    pub fn no_update(&self, run_id: &str) -> bool {
        self.end_turn(run_id, RunStatus::NoUpdate)
    }

    /// The routine whose run went to this cell, while its history or the routine itself still knows that.
    pub fn routine_in_cell(&self, cell_id: &str) -> Option<String> {
        let state = self.state.lock();
        let data = &state.store.data;
        let run = data.runs.iter().rev().find(|run| run.cell_id.as_deref() == Some(cell_id));
        let remembers = || data.routines.iter().find(|routine| routine.cell_id.as_deref() == Some(cell_id));
        run.map(|run| run.routine_id.clone()).or_else(|| remembers().map(|routine| routine.id.clone()))
    }

    /// The cells the runs of a routine went to, the newest first.
    pub fn cells_of(&self, id: &str) -> Vec<String> {
        let state = self.state.lock();
        let data = &state.store.data;
        let last = data.routine(id).and_then(|routine| routine.cell_id.clone());
        data.runs_of(id).rev().filter_map(|run| run.cell_id.clone()).chain(last).collect()
    }

    /// The oldest first.
    pub fn history(&self, id: &str) -> Vec<RoutineRun> {
        self.state.lock().store.data.runs_of(id).cloned().collect()
    }

    /// Changes with every change of the routines and their runs.
    pub fn changed(&self) -> watch::Receiver<u64> {
        self.version.subscribe()
    }

    /// Notes everything that is due, with the runs that start now and the ones that do not.
    fn claim(&self) -> Vec<Job> {
        let (now, paused, closing) = (self.deps.now_ms(), self.deps.paused(), self.deps.closing());
        let resets = if paused || closing { Vec::new() } else { self.changed_resets(now) };
        let mut jobs = Vec::new();
        self.change(|state| {
            if !state.runs() || closing {
                return false;
            }
            let data = &mut state.store.data;
            let mut changed = data.mend_times(now);
            for (run_id, before, at) in resets {
                if let Some(run) = data.run(&run_id).filter(|run| run.resume_at == Some(before)) {
                    (run.resume_at, changed) = (Some(at), true);
                }
            }
            for routine in data.routines.iter().filter(|routine| routine.enabled).cloned().collect::<Vec<_>>() {
                let id = &routine.id;
                let job = |run_id: String, check| Job { routine_id: id.clone(), run_id, check, manual: false };
                let stopped = paused.then_some("paused");
                let capped = |data: &Data| data.capped(&routine, now).then_some("dailyCap");

                let reset = data.runs_of(id).find(|run| run.resume_at.is_some_and(|at| at <= now)).map(|run| run.id.clone());
                if let Some(run_id) = reset {
                    let refused = stopped.or_else(|| capped(data));
                    if let Some(run) = data.run(&run_id) {
                        match refused {
                            Some(reason) => run.end(RunStatus::Skipped, Some(reason), now),
                            None => (run.status, run.resume_at) = (RunStatus::Queued, None),
                        }
                    }
                    if refused.is_none() {
                        jobs.push(job(run_id, false));
                    }
                    changed = true;
                }

                let from = data.followed_until(&routine, now);
                let Some(due) = last_due(&routine, from, now) else { continue };
                changed = true;
                if routine.missed_policy == MissedPolicy::Skip
                    && let Some(missed) = last_due(&routine, from, now - GRACE_MS - 1)
                {
                    let run_id = data.add_run(id, missed);
                    data.end_run(&run_id, RunStatus::Skipped, "missed", now);
                    if missed == due {
                        continue;
                    }
                }
                let refused = stopped.or_else(|| data.busy(id).then_some("overlap")).or_else(|| capped(data));
                let run_id = data.add_run(id, due);
                match refused {
                    Some(reason) => data.end_run(&run_id, RunStatus::Skipped, reason, now),
                    None => jobs.push(job(run_id, true)),
                }
            }
            changed
        });
        jobs
    }

    /// The runs that wait for a reset that does not count any more, because the provider has another main account now: the id,
    /// the reset it waits for and the time from which it may run.
    fn changed_resets(&self, now: i64) -> Vec<(String, i64, i64)> {
        let waiting: Vec<_> = {
            let state = self.state.lock();
            if !state.runs() {
                return Vec::new();
            }
            let data = &state.store.data;
            let enabled = data.routines.iter().filter(|routine| routine.enabled);
            let of = |routine: &Routine| {
                let run = data.runs_of(&routine.id).find(|run| run.resume_at.is_some_and(|at| at > now))?;
                Some((routine.target.clone(), run.id.clone(), run.resume_at?))
            };
            enabled.filter_map(of).collect()
        };
        // Outside the lock: it may read the file of the agent.
        let changed = |(target, run_id, before): (RoutineTarget, String, i64)| {
            let provider = self.deps.provider_of(&target)?;
            let at = match self.deps.limit_reset_at(&provider) {
                Some(at) => at,
                None if self.deps.has_room(&provider) => now,
                // Nobody knows, as at the start of unimux.
                None => return None,
            };
            (at <= now || (at - before).abs() >= SAME_RESET_MS).then_some((run_id, before, at))
        };
        waiting.into_iter().filter_map(changed).collect()
    }

    /// The earliest time something is due, which may have passed already. `None`: no routine is on.
    pub fn next_wake(&self) -> Option<i64> {
        let now = self.deps.now_ms();
        let state = self.state.lock();
        if !state.runs() {
            return None;
        }
        let data = &state.store.data;
        let due = data.routines.iter().filter_map(|routine| next_due(routine, data.followed_until(routine, now)));
        // Only what `claim` takes: a run whose routine is off or unreadable would wake the timer again and again.
        let enabled = data.routines.iter().filter(|routine| routine.enabled);
        let resumed = enabled.flat_map(|routine| data.runs_of(&routine.id)).filter_map(|run| run.resume_at);
        due.chain(resumed).min()
    }

    /// Starts a claimed run, unless its script, a limit or the user says otherwise. `Err` when that should tell the user why.
    /// While unimux quits the run stays open, so the next start of unimux ends it as interrupted.
    async fn perform(&self, job: &Job) -> Result<(), String> {
        let routine = self.state.lock().store.data.routine(&job.routine_id).cloned();
        let Some(routine) = routine else { return Ok(()) };
        if let Some(script) = routine.check_script.as_ref().filter(|_| job.check) {
            let outcome = self.deps.run_check(&routine, script).await;
            if self.deps.closing() {
                return Ok(());
            }
            if !outcome.ok {
                let message = outcome.message.filter(|message| !message.trim().is_empty());
                self.fail(job, "checkScript", message.as_deref().unwrap_or(SCRIPT_FAILED));
                return Ok(());
            }
            if !wants_a_turn(&outcome.stdout) {
                let now = self.deps.now_ms();
                self.change(|state| state.store.data.end_pending(&job.run_id, "noWake", now));
                return Ok(());
            }
        }
        let mut limit = self.limit(&routine);
        if let Some((provider, _)) = limit.as_ref().filter(|_| routine.limit_policy == LimitPolicy::OtherAccount) {
            // Somebody else may have changed the account meanwhile, so the reset of before does not count.
            limit = if self.deps.switch_account(provider).await { None } else { self.limit(&routine) };
        }
        if let Some((_, reset_at)) = limit {
            return if self.wait_for(job, reset_at) { Ok(()) } else { Err(LIMITED.into()) };
        }
        if self.deps.closing() {
            return Ok(());
        }
        let Some(routine) = self.begin_turn(job) else { return Ok(()) };
        let origin = format!("routine:{}:{}", routine.id, job.run_id);
        let started = self.deps.start_turn(&routine.target, routine.prompt.clone(), &origin).await;
        match started {
            Ok(id) => self.turn_started(&job.run_id, id, routine.prompt),
            Err(_) if self.deps.closing() => {}
            Err(error) => {
                self.state.lock().begun.remove(&job.run_id);
                self.fail(job, &error, &error);
                return Err(error);
            }
        }
        Ok(())
    }

    /// The provider of a routine and the reset of its limit, when that was reached.
    fn limit(&self, routine: &Routine) -> Option<(String, i64)> {
        let provider = self.deps.provider_of(&routine.target)?;
        let reset_at = self.deps.limit_reset_at(&provider).filter(|at| *at > self.deps.now_ms())?;
        Some((provider, reset_at))
    }

    /// Lets a run wait for the reset; false when it was skipped instead.
    fn wait_for(&self, job: &Job, reset_at: i64) -> bool {
        let now = self.deps.now_ms();
        let mut waits = true;
        self.change(|state| {
            let runs = state.runs();
            let data = &mut state.store.data;
            // Nothing would wake it while the routine is off.
            let may_wait = |routine: &Routine| runs && routine.enabled && routine.limit_policy != LimitPolicy::Skip;
            waits = data.routine(&job.routine_id).is_some_and(may_wait);
            if !waits {
                return data.end_pending(&job.run_id, "limit", now);
            }
            let Some(run) = data.run(&job.run_id).filter(|run| run.is_pending()) else { return false };
            (run.status, run.resume_at) = (RunStatus::WaitingForReset, Some(reset_at));
            true
        });
        waits
    }

    /// Counts the start and answers the routine as it is now; `None` when the run was ended meanwhile.
    fn begin_turn(&self, job: &Job) -> Option<Routine> {
        let now = self.deps.now_ms();
        let mut begun = None;
        self.change(|state| {
            let data = &mut state.store.data;
            let Some(run) = data.run(&job.run_id).filter(|run| run.is_pending()) else { return false };
            run.started_at = Some(now);
            begun = data.routine(&job.routine_id).cloned();
            if let Some(routine) = &begun {
                data.count_start(routine, now);
                // Now, because the turn may end before its start is noted.
                state.begun.insert(job.run_id.clone());
            }
            true
        });
        begun
    }

    fn turn_started(&self, run_id: &str, id: String, prompt: String) {
        let now = self.deps.now_ms();
        self.change(|state| {
            let data = &mut state.store.data;
            let Some(run) = data.run(run_id) else { return false };
            // The turn may have ended already.
            let starting = run.status == RunStatus::Queued;
            let waits = id.strip_prefix(WAITS_THERE);
            let Some(cell_id) = waits.unwrap_or(&id).strip_prefix("cell:") else {
                run.thread_id = Some(id);
                if starting {
                    run.status = RunStatus::Running;
                }
                return true;
            };
            run.cell_id = Some(cell_id.into());
            state.begun.remove(run_id);
            if starting && waits.is_none() {
                run.end(RunStatus::Sent, None, now);
            } else if starting {
                run.waiting_prompt = Some(prompt.clone());
            }
            let routine_id = run.routine_id.clone();
            if let Some(routine) = data.routines.iter_mut().find(|routine| routine.id == routine_id)
                && matches!(routine.target, RoutineTarget::Cell { cell_mode: CellMode::Reuse, .. })
            {
                routine.cell_id = Some(cell_id.into());
            }
            true
        });
    }

    fn end_turn(&self, run_id: &str, status: RunStatus) -> bool {
        let now = self.deps.now_ms();
        self.change(|state| {
            let data = &mut state.store.data;
            let Some(run) = data.run(run_id).filter(|run| run.is_open() && !run.is_pending()) else { return false };
            let routine_id = run.routine_id.clone();
            if status == RunStatus::NoUpdate && !data.routine(&routine_id).is_some_and(|routine| routine.quiet) {
                return false;
            }
            if let Some(run) = data.run(run_id) {
                run.end(status, None, now);
            }
            true
        })
    }

    /// Ends a run that could not start. The user is told, but not again and again when every run fails for the same reason.
    fn fail(&self, job: &Job, reason: &str, message: &str) {
        let now = self.deps.now_ms();
        let mut name = None;
        self.change(|state| {
            let data = &mut state.store.data;
            if !data.run(&job.run_id).is_some_and(|run| run.is_open()) {
                return false;
            }
            let before = data.runs_of(&job.routine_id).rev().find(|run| run.id != job.run_id && run.status != RunStatus::Skipped);
            if !job.manual && before.is_none_or(|run| run.reason.as_deref() != Some(reason)) {
                name = data.routine(&job.routine_id).map(|routine| routine.name.clone());
            }
            data.end_run(&job.run_id, RunStatus::Failed, reason, now);
            true
        });
        if let Some(name) = name {
            self.deps.notify(&job.routine_id, &format!("{name}: {message}"));
        }
    }

    /// Changes the state, writes the file and tells the listeners, unless `change` answers that nothing changed. What cannot be
    /// written holds until the end of unimux and is written with the next change.
    fn change(&self, change: impl FnOnce(&mut State) -> bool) -> bool {
        let mut state = self.state.lock();
        let changed = change(&mut state);
        if changed {
            let _ = state.store.write();
            self.version.send_modify(|version| *version += 1);
        }
        changed
    }

    /// A change that holds only when it could be written.
    fn edit<T>(&self, change: impl FnOnce(&mut Data) -> Result<T, &'static str>) -> Result<T, String> {
        let mut state = self.state.lock();
        if state.store.read_only() {
            return Err(READ_ONLY.into());
        }
        let before = state.store.data.clone();
        let result = change(&mut state.store.data).and_then(|value| state.store.write().map(|()| value).map_err(|_| NOT_SAVED));
        match result {
            Ok(_) => self.version.send_modify(|version| *version += 1),
            Err(_) => state.store.data = before,
        }
        Ok(result?)
    }
}

impl State {
    /// A file that cannot be written would forget what ran.
    fn runs(&self) -> bool {
        self.on && !self.store.read_only()
    }
}

/// False when the last line of a check script is an object with `"wake": false`.
fn wants_a_turn(stdout: &str) -> bool {
    let line = stdout.lines().map(js_trim).rfind(|line| !line.is_empty()).unwrap_or_default();
    serde_json::from_str::<Value>(line).map_or(true, |answer| answer["wake"] != Value::Bool(false))
}

/// How long the timer sleeps; `None` when it is not armed.
pub fn sleep_for(next: Option<i64>, now: i64) -> Option<Duration> {
    let ms = u64::try_from(next?.saturating_sub(now)).unwrap_or(0);
    Some(Duration::from_millis(ms).min(MAX_SLEEP))
}

/// Sleeps until the clock `now` says `at`, also when the computer slept meanwhile.
pub async fn sleep_until(at: i64, now: impl Fn() -> i64) {
    loop {
        let now = now();
        let Some(left) = sleep_for(Some(at), now).filter(|_| at > now) else { return };
        tokio::time::sleep(left).await;
    }
}

/// Runs the routines until `stop`. Changes of the engine wake it by themselves, anything else that matters (like the end of a
/// pause) can do it with [`Notify::notify_one`]. A run that takes long to start does not hold up the others.
pub async fn run_timer(engine: Arc<RoutineEngine>, wake: Arc<Notify>, stop: CancellationToken) {
    let mut changed = engine.changed();
    while !stop.is_cancelled() {
        changed.borrow_and_update();
        for job in engine.claim() {
            let engine = engine.clone();
            tokio::spawn(async move { engine.perform(&job).await });
        }
        let pause = sleep_for(engine.next_wake(), engine.deps.now_ms());
        let slept = async {
            match pause {
                Some(pause) => tokio::time::sleep(pause).await,
                None => std::future::pending().await,
            }
        };
        tokio::select! {
            () = stop.cancelled() => {}
            () = slept => {}
            () = wake.notified() => {}
            _ = changed.changed() => {}
        }
    }
}
