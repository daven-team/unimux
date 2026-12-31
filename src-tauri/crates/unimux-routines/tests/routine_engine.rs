//! The routine engine over fake deps with a clock the test sets: what starts when, also across a restart of unimux.

use futures::future::BoxFuture;
use parking_lot::Mutex;
use serde_json::json;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tokio::sync::{Notify, Semaphore};
use tokio_util::sync::CancellationToken;
use unimux_routines::{
    CellMode, LimitPolicy, MissedPolicy, Routine, RoutineDeps, RoutineEngine, RoutineRun, RoutineStore, RoutineTarget, RunStatus,
    Schedule, ScriptOutcomeView, ScriptRef, WAITS_THERE, run_timer, sleep_for,
};

const MINUTE: i64 = 60_000;

struct FakeDeps {
    now: Mutex<i64>,
    limits: Mutex<BTreeMap<String, i64>>,
    /// The usage is read, and shows no limit when there is none.
    room: Mutex<bool>,
    switches: Mutex<bool>,
    /// A switch is refused, but somebody else changes the account meanwhile.
    switched_by_another: Mutex<bool>,
    paused: Mutex<bool>,
    script: Mutex<ScriptOutcomeView>,
    turn_error: Mutex<Option<String>>,
    /// What a turn in a cell answers instead of "cell:c1".
    cell_answer: Mutex<Option<String>>,
    /// Prompt and origin.
    turns: Mutex<Vec<(String, String)>>,
    notifications: Mutex<Vec<String>>,
    completed: Mutex<Vec<String>>,
    closing: Mutex<bool>,
    /// Turns take a permit before they have started.
    gate: Arc<Semaphore>,
    /// Keeps the folder of [`engine_with`] until the test ends.
    _own_dir: Option<tempfile::TempDir>,
}

impl FakeDeps {
    fn set_now(&self, now: i64) {
        *self.now.lock() = now;
    }

    fn advance_minutes(&self, minutes: i64) {
        *self.now.lock() += minutes * MINUTE;
    }

    fn turns(&self) -> Vec<(String, String)> {
        self.turns.lock().clone()
    }

    fn set_limit(&self, provider: &str, reset_at: i64) {
        self.limits.lock().insert(provider.into(), reset_at);
    }

    fn clear_limit(&self, provider: &str) {
        self.limits.lock().remove(provider);
    }

    fn allow_switch(&self, allowed: bool) {
        *self.switches.lock() = allowed;
    }

    fn set_script(&self, outcome: ScriptOutcomeView) {
        *self.script.lock() = outcome;
    }

    fn set_paused(&self, paused: bool) {
        *self.paused.lock() = paused;
    }

    fn fail_turns(&self, error: &str) {
        *self.turn_error.lock() = Some(error.into());
    }

    /// Turns hang while they start, until [`FakeDeps::release`].
    fn hold(&self) {
        self.gate.forget_permits(Semaphore::MAX_PERMITS);
    }

    fn release(&self) {
        self.gate.add_permits(1);
    }
}

impl RoutineDeps for FakeDeps {
    fn now_ms(&self) -> i64 {
        *self.now.lock()
    }

    fn limit_reset_at(&self, provider: &str) -> Option<i64> {
        self.limits.lock().get(provider).copied()
    }

    fn has_room(&self, provider: &str) -> bool {
        *self.room.lock() && !self.limits.lock().contains_key(provider)
    }

    fn start_turn(&self, target: &RoutineTarget, prompt: String, origin: &str) -> BoxFuture<'static, Result<String, String>> {
        self.turns.lock().push((prompt, origin.into()));
        let in_cell = || self.cell_answer.lock().clone().unwrap_or("cell:c1".into());
        let id = if matches!(target, RoutineTarget::Cell { .. }) { in_cell() } else { "t1".into() };
        let answer = self.turn_error.lock().clone().map_or(Ok(id), Err);
        let gate = self.gate.clone();
        Box::pin(async move {
            gate.acquire().await.unwrap().forget();
            answer
        })
    }

    fn run_script(&self, _script: &ScriptRef) -> BoxFuture<'static, ScriptOutcomeView> {
        let outcome = self.script.lock().clone();
        Box::pin(async { outcome })
    }

    fn notify(&self, routine_id: &str, text: &str) {
        assert!(!routine_id.is_empty());
        self.notifications.lock().push(text.into());
    }

    fn provider_of(&self, _target: &RoutineTarget) -> Option<String> {
        Some("claude".into())
    }

    fn switch_account(&self, _provider: &str) -> BoxFuture<'static, bool> {
        let switched = *self.switches.lock();
        if *self.switched_by_another.lock() {
            self.limits.lock().clear();
        }
        Box::pin(async move { switched })
    }

    fn paused(&self) -> bool {
        *self.paused.lock()
    }

    fn completed(&self, _routine: &Routine, run: &RoutineRun) {
        self.completed.lock().push(run.id.clone());
    }

    fn closing(&self) -> bool {
        *self.closing.lock()
    }
}

fn outcome(ok: bool, stdout: &str) -> ScriptOutcomeView {
    ScriptOutcomeView { ok, fail: None, stdout: stdout.into(), message: None, at_ms: 0 }
}

fn file(dir: &Path) -> PathBuf {
    dir.join("automation").join("routines.json")
}

/// An engine over the file of `dir` as after a start of unimux, on 2026-12-31.
fn open(dir: &Path, own_dir: Option<tempfile::TempDir>) -> (Arc<RoutineEngine>, Arc<FakeDeps>) {
    let deps = Arc::new(FakeDeps {
        now: Mutex::new(utc(2026, 12, 31, 12, 0)),
        limits: Mutex::default(),
        room: Mutex::default(),
        switches: Mutex::default(),
        switched_by_another: Mutex::default(),
        paused: Mutex::default(),
        script: Mutex::new(outcome(true, "")),
        turn_error: Mutex::default(),
        cell_answer: Mutex::default(),
        turns: Mutex::default(),
        notifications: Mutex::default(),
        completed: Mutex::default(),
        closing: Mutex::default(),
        gate: Arc::new(Semaphore::new(1_000)),
        _own_dir: own_dir,
    });
    (RoutineEngine::new(RoutineStore::open(file(dir)), deps.clone()), deps)
}

fn engine_in(dir: &Path, routine: Routine) -> (Arc<RoutineEngine>, Arc<FakeDeps>) {
    let (engine, deps) = open(dir, None);
    engine.save(routine).unwrap();
    (engine, deps)
}

fn engine_with(routine: Routine) -> (Arc<RoutineEngine>, Arc<FakeDeps>) {
    let own_dir = tempfile::tempdir().unwrap();
    let dir = own_dir.path().to_owned();
    let (engine, deps) = open(&dir, Some(own_dir));
    engine.save(routine).unwrap();
    (engine, deps)
}

fn utc(y: i16, m: i8, d: i8, h: i8, min: i8) -> i64 {
    let at = jiff::civil::date(y, m, d).at(h, min, 0, 0).to_zoned_datetime(jiff::tz::TimeZone::UTC);
    at.unwrap().timestamp().as_millisecond()
}

fn agent(schedule: Schedule) -> Routine {
    Routine {
        id: "r".into(),
        name: "Nightly".into(),
        enabled: true,
        target: RoutineTarget::Agent { agent_ref: "builtin:claude".into(), project_id: "p".into() },
        prompt: "summarize".into(),
        schedule,
        timezone: "UTC".into(),
        missed_policy: MissedPolicy::Skip,
        limit_policy: LimitPolicy::WaitForReset,
        check_script: None,
        quiet: false,
        max_runs_per_day: 24,
        created_at: 0,
        updated_at: 0,
        cell_id: None,
        model: None,
        one_thread: false,
        thread_id: None,
        hook_token: None,
        failures: 0,
    }
}

fn daily(time: &str) -> Routine {
    agent(Schedule::Daily { time: time.into() })
}

fn every(minutes: u32) -> Routine {
    agent(Schedule::Interval { minutes, anchor: 0 })
}

/// In a cell: the end of its runs is not tracked, so one never overlaps the next.
fn hourly(minute: u8) -> Routine {
    let target = RoutineTarget::Cell { project_id: "p".into(), profile_id: "claude".into(), cell_mode: CellMode::Reuse };
    Routine { target, ..agent(Schedule::Hourly { minute }) }
}

fn script() -> ScriptRef {
    ScriptRef { argv: vec!["node".into(), "check.js".into()], project_id: "p".into() }
}

fn outcomes(e: &RoutineEngine) -> Vec<(RunStatus, Option<String>)> {
    e.history("r").into_iter().map(|run| (run.status, run.reason)).collect()
}

fn skipped(reason: &str) -> (RunStatus, Option<String>) {
    (RunStatus::Skipped, Some(reason.into()))
}

/// Lets the tasks of the test run until `done`.
async fn until(done: impl Fn() -> bool) {
    for _ in 0..1_000 {
        if done() {
            return;
        }
        tokio::task::yield_now().await;
    }
    panic!("it never happened");
}

// ---- when a routine runs

#[tokio::test]
async fn due_routine_fires_once() {
    let (e, d) = engine_with(daily("09:00"));
    d.set_now(utc(2027, 1, 4, 9, 0));
    e.set_enabled(true);
    e.tick().await;
    e.tick().await;
    assert_eq!(d.turns().len(), 1);
    let run = &e.history("r")[0];
    assert_eq!(run.status, RunStatus::Running);
    assert_eq!((run.due_at, run.thread_id.as_deref()), (utc(2027, 1, 4, 9, 0), Some("t1")));
    assert_eq!(d.turns()[0], ("summarize".into(), format!("routine:r:{}", run.id)));
    assert!(d.completed.lock().is_empty());
}

#[tokio::test]
async fn nothing_runs_and_no_timer_while_disabled() {
    let (e, d) = engine_with(daily("09:00"));
    d.set_now(utc(2027, 1, 4, 9, 0));
    assert_eq!(e.tick().await, None);
    assert!(d.turns().is_empty());
    assert_eq!(sleep_for(None, 0), None);
    assert_eq!(sleep_for(Some(10 * 60_000), 0), Some(std::time::Duration::from_secs(60)));
    assert_eq!(sleep_for(Some(5), 10), Some(std::time::Duration::ZERO));
}

#[tokio::test]
async fn no_timer_without_an_enabled_routine() {
    let (e, d) = engine_with(Routine { enabled: false, ..daily("09:00") });
    e.set_enabled(true);
    d.set_now(utc(2027, 1, 4, 9, 0));
    assert_eq!(e.tick().await, None);
    assert!(e.history("r").is_empty());
}

#[tokio::test]
async fn missed_runs_collapse_to_one() {
    let (e, d) = engine_with(Routine { missed_policy: MissedPolicy::RunOnce, ..hourly(0) });
    d.set_now(utc(2027, 1, 4, 6, 0));
    e.set_enabled(true);
    e.tick().await; // ran at 06:00
    d.set_now(utc(2027, 1, 4, 11, 30));
    e.tick().await; // 07..11 missed (app asleep)
    assert_eq!(d.turns().len(), 2);
    assert_eq!(e.history("r")[1].due_at, utc(2027, 1, 4, 11, 0));
}

#[tokio::test]
async fn missed_skip_records_and_waits_for_the_next() {
    let (e, d) = engine_with(hourly(0));
    d.set_now(utc(2027, 1, 4, 6, 0));
    e.set_enabled(true);
    e.tick().await;
    d.set_now(utc(2027, 1, 4, 8, 30));
    assert_eq!(e.tick().await, Some(utc(2027, 1, 4, 9, 0)));
    assert_eq!(d.turns().len(), 1);
    assert!(e.history("r").iter().any(|r| r.status == RunStatus::Skipped && r.reason.as_deref() == Some("missed")));
}

#[tokio::test]
async fn a_due_time_is_missed_after_two_minutes() {
    let (e, d) = engine_with(hourly(0));
    d.set_now(utc(2027, 1, 4, 6, 0));
    e.set_enabled(true);
    e.tick().await;
    d.set_now(utc(2027, 1, 4, 7, 2));
    e.tick().await;
    assert_eq!(d.turns().len(), 2);
    // 08:00 to 11:00 are missed, 12:00 is not.
    d.set_now(utc(2027, 1, 4, 12, 1));
    e.tick().await;
    assert_eq!(d.turns().len(), 3);
    assert_eq!(outcomes(&e)[2..], [skipped("missed"), (RunStatus::Sent, None)]);
    d.set_now(utc(2027, 1, 4, 13, 2) + 1);
    e.tick().await;
    assert_eq!(d.turns().len(), 3);
}

#[tokio::test]
async fn a_clock_set_back_repeats_nothing_and_stops_nothing() {
    let (e, d) = engine_with(hourly(0));
    d.set_now(utc(2027, 1, 4, 6, 0));
    e.set_enabled(true);
    e.tick().await;
    d.set_now(utc(2027, 1, 4, 5, 59));
    assert_eq!(e.tick().await, Some(utc(2027, 1, 4, 6, 0)));
    d.set_now(utc(2027, 1, 4, 6, 0));
    assert_eq!(e.tick().await, Some(utc(2027, 1, 4, 7, 0)));
    assert_eq!(d.turns().len(), 1);

    // A wrong clock: everything was saved a year ahead.
    d.set_now(utc(2028, 1, 4, 9, 30));
    e.tick().await;
    e.set_enabled(false);
    e.set_enabled(true);
    e.save(hourly(0)).unwrap();
    d.set_now(utc(2027, 1, 4, 7, 30));
    assert_eq!(e.tick().await, Some(utc(2027, 1, 4, 8, 0)));
    d.set_now(utc(2027, 1, 4, 8, 0));
    e.tick().await;
    assert_eq!(d.turns().len(), 2);
}

#[tokio::test]
async fn due_times_before_routines_were_turned_on_are_not_missed() {
    let (e, d) = engine_with(Routine { missed_policy: MissedPolicy::RunOnce, ..daily("09:00") });
    d.set_now(utc(2027, 1, 4, 10, 0));
    e.set_enabled(true);
    assert_eq!(e.tick().await, Some(utc(2027, 1, 5, 9, 0)));
    e.set_enabled(false);
    d.set_now(utc(2027, 1, 8, 10, 0));
    e.set_enabled(true);
    assert_eq!(e.tick().await, Some(utc(2027, 1, 9, 9, 0)));
    assert!(e.history("r").is_empty());
}

// ---- what stops a run

#[tokio::test]
async fn daily_cap_and_overlap() {
    let (e, d) = engine_with(Routine { max_runs_per_day: 1, ..every(10) });
    d.set_now(utc(2027, 1, 4, 0, 0));
    e.set_enabled(true);
    e.tick().await;
    d.advance_minutes(10);
    e.tick().await;
    assert_eq!(
        e.history("r").iter().filter(|r| r.status == RunStatus::Skipped).map(|r| r.reason.clone().unwrap()).collect::<Vec<_>>(),
        vec!["overlap"]
    );
    let id = e.history("r")[0].id.clone();
    e.turn_finished(&id, true);
    assert_eq!(e.history("r")[0].status, RunStatus::Completed);
    d.advance_minutes(10);
    e.tick().await;
    assert!(e.history("r").iter().any(|r| r.reason.as_deref() == Some("dailyCap")));
    d.set_now(utc(2027, 1, 5, 0, 0));
    e.tick().await;
    assert_eq!(d.turns().len(), 2);
}

#[tokio::test]
async fn the_daily_cap_counts_more_runs_than_the_history_keeps() {
    let target = hourly(0).target;
    let (e, d) = engine_with(Routine { max_runs_per_day: 96, target, ..every(10) });
    d.set_now(utc(2027, 1, 4, 0, 0));
    e.set_enabled(true);
    for _ in 0..144 {
        e.tick().await;
        d.advance_minutes(10);
    }
    assert_eq!(d.turns().len(), 96);
    assert_eq!(e.history("r").len(), 50);
}

#[tokio::test]
async fn paused_skips_the_run() {
    let (e, d) = engine_with(daily("09:00"));
    d.set_paused(true);
    d.set_now(utc(2027, 1, 4, 9, 0));
    e.set_enabled(true);
    e.tick().await;
    assert_eq!(e.history("r")[0].reason.as_deref(), Some("paused"));
}

#[tokio::test]
async fn check_script_can_skip_the_turn() {
    let (e, d) = engine_with(Routine { check_script: Some(script()), ..daily("09:00") });
    d.set_script(outcome(true, "log\n{\"wake\": false}\n"));
    d.set_now(utc(2027, 1, 4, 9, 0));
    e.set_enabled(true);
    e.tick().await;
    assert!(d.turns().is_empty());
    assert_eq!(e.history("r")[0].reason.as_deref(), Some("noWake"));

    d.set_script(outcome(false, "{\"wake\": true}"));
    d.set_now(utc(2027, 1, 5, 9, 0));
    e.tick().await;
    assert_eq!(outcomes(&e)[1], (RunStatus::Failed, Some("checkScript".into())));
    assert!(d.notifications.lock()[0].ends_with(": Skrypt nie powiódł się."), "{:?}", d.notifications.lock());
    assert!(d.turns().is_empty() && d.completed.lock().is_empty());

    d.set_script(outcome(true, "{\"wake\": false}\nall good"));
    d.set_now(utc(2027, 1, 6, 9, 0));
    e.tick().await;
    assert_eq!(d.turns().len(), 1);
}

#[tokio::test]
async fn missing_target_fails_the_run_not_the_timer() {
    let (e, d) = engine_with(daily("09:00"));
    d.fail_turns("Agent mode is off.");
    d.set_now(utc(2027, 1, 4, 9, 0));
    e.set_enabled(true);
    assert_eq!(e.tick().await, Some(utc(2027, 1, 5, 9, 0)));
    let run = e.history("r").remove(0);
    assert_eq!((run.status, run.reason.as_deref()), (RunStatus::Failed, Some("Agent mode is off.")));
    // The user hears of it, but not again for the same reason.
    d.set_now(utc(2027, 1, 5, 9, 0));
    e.tick().await;
    assert_eq!(e.history("r").len(), 2);
    assert_eq!(*d.notifications.lock(), ["Nightly: Agent mode is off."]);
}

// ---- limits

#[tokio::test]
async fn wait_for_reset_runs_after_the_reset() {
    let (e, d) = engine_with(daily("09:00"));
    d.set_now(utc(2027, 1, 4, 9, 0));
    d.set_limit("claude", utc(2027, 1, 4, 11, 0));
    e.set_enabled(true);
    assert_eq!(e.tick().await, Some(utc(2027, 1, 4, 11, 0)));
    assert_eq!(e.history("r")[0].status, RunStatus::WaitingForReset);
    d.clear_limit("claude");
    d.set_now(utc(2027, 1, 4, 11, 0));
    e.tick().await;
    assert_eq!(d.turns().len(), 1);
    assert_eq!(e.history("r").len(), 1);
}

/// The timer would wake for it without a pause.
#[tokio::test]
async fn a_waiting_run_of_a_routine_that_is_off_or_unreadable_wakes_nobody() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::create_dir_all(file(dir.path()).parent().unwrap()).unwrap();
    let mut off = serde_json::to_value(Routine { enabled: false, ..daily("09:00") }).unwrap();
    let unreadable = json!({ "id": "u", "name": "New", "enabled": true, "target": { "kind": "moon" } });
    off["id"] = json!("off");
    let run = |routine: &str| json!({ "id": format!("run-{routine}"), "routineId": routine, "dueAt": 1, "status": "waitingForReset", "resumeAt": 2 });
    let data = json!({ "version": 1, "routines": [off, unreadable], "runs": [run("off"), run("u")] });
    std::fs::write(file(dir.path()), data.to_string()).unwrap();
    let (e, _) = open(dir.path(), None);
    assert_eq!((e.history("off").len(), e.history("u").len()), (1, 1));
    e.set_enabled(true);
    assert_eq!(e.tick().await, None);
}

#[tokio::test]
async fn a_waiting_run_waits_again_and_survives_a_restart() {
    let dir = tempfile::tempdir().unwrap();
    let (e, d) = engine_in(dir.path(), hourly(0));
    d.set_now(utc(2027, 1, 4, 9, 0));
    d.set_limit("claude", utc(2027, 1, 4, 9, 30));
    e.set_enabled(true);
    e.tick().await;
    d.set_limit("claude", utc(2027, 1, 4, 10, 30));
    d.set_now(utc(2027, 1, 4, 9, 30));
    assert_eq!(e.tick().await, Some(utc(2027, 1, 4, 10, 0)));
    d.set_now(utc(2027, 1, 4, 10, 0));
    assert_eq!(e.tick().await, Some(utc(2027, 1, 4, 10, 30)));
    assert_eq!(outcomes(&e), [(RunStatus::WaitingForReset, None), skipped("overlap")]);

    let (e, d) = open(dir.path(), None);
    d.set_now(utc(2027, 1, 4, 10, 45));
    e.set_enabled(true);
    e.tick().await;
    assert_eq!(d.turns().len(), 1);
    assert_eq!(e.history("r")[0].status, RunStatus::Sent);
}

#[tokio::test]
async fn a_waiting_run_ends_with_its_routine_or_the_schedule() {
    let limited = |routine| {
        let (e, d) = engine_with(routine);
        d.set_now(utc(2027, 1, 4, 9, 0));
        d.set_limit("claude", utc(2027, 1, 4, 11, 0));
        e.set_enabled(true);
        (e, d)
    };
    let (e, _d) = limited(daily("09:00"));
    e.tick().await;
    e.save(Routine { enabled: false, ..daily("09:00") }).unwrap();
    assert_eq!(outcomes(&e), [skipped("disabled")]);

    let (e, d) = limited(daily("09:00"));
    e.tick().await;
    e.set_enabled(false);
    e.set_enabled(true);
    d.set_now(utc(2027, 1, 4, 11, 0));
    assert_eq!(e.tick().await, Some(utc(2027, 1, 5, 9, 0)));
    assert_eq!(outcomes(&e), [skipped("disabled")]);

    let (e, _d) = limited(Routine { limit_policy: LimitPolicy::Skip, ..daily("09:00") });
    e.tick().await;
    assert_eq!(outcomes(&e), [skipped("limit")]);
}

#[tokio::test]
async fn other_account_falls_back_to_waiting() {
    let (e, d) = engine_with(Routine { limit_policy: LimitPolicy::OtherAccount, ..daily("09:00") });
    d.set_now(utc(2027, 1, 4, 9, 0));
    d.set_limit("claude", utc(2027, 1, 4, 11, 0));
    d.allow_switch(false);
    e.set_enabled(true);
    e.tick().await;
    assert_eq!(e.history("r")[0].status, RunStatus::WaitingForReset);
    d.allow_switch(true);
    d.set_now(utc(2027, 1, 4, 11, 0));
    d.set_limit("claude", utc(2027, 1, 4, 16, 0));
    e.tick().await;
    assert_eq!(e.history("r")[0].status, RunStatus::Running);
}

/// The user or the automatic switcher made another account the main one.
#[tokio::test]
async fn a_waiting_run_follows_a_change_of_the_account() {
    let (e, d) = engine_with(hourly(0));
    d.set_now(utc(2027, 1, 4, 9, 0));
    d.set_limit("claude", utc(2027, 1, 8, 9, 0));
    e.set_enabled(true);
    e.tick().await;
    let resume_at = || e.history("r")[0].resume_at;
    assert_eq!(resume_at(), Some(utc(2027, 1, 8, 9, 0)));

    // Its limits are not read yet, as after a start of unimux.
    d.clear_limit("claude");
    d.advance_minutes(1);
    e.tick().await;
    assert_eq!(resume_at(), Some(utc(2027, 1, 8, 9, 0)));
    // The other account is at its limit too, for a shorter time. A second later says the same.
    d.set_limit("claude", utc(2027, 1, 4, 9, 30));
    e.tick().await;
    d.set_limit("claude", utc(2027, 1, 4, 9, 30) + 1_000);
    e.tick().await;
    assert_eq!(resume_at(), Some(utc(2027, 1, 4, 9, 30)));
    assert!(d.turns().is_empty());

    d.clear_limit("claude");
    *d.room.lock() = true;
    e.tick().await;
    assert_eq!(d.turns().len(), 1);
    assert_eq!(outcomes(&e), [(RunStatus::Sent, None)]);
}

#[tokio::test]
async fn a_switch_that_somebody_else_did_starts_the_run() {
    let (e, d) = engine_with(Routine { limit_policy: LimitPolicy::OtherAccount, ..daily("09:00") });
    d.set_now(utc(2027, 1, 4, 9, 0));
    d.set_limit("claude", utc(2027, 1, 8, 11, 0));
    *d.switched_by_another.lock() = true;
    e.set_enabled(true);
    e.tick().await;
    assert_eq!(outcomes(&e), [(RunStatus::Running, None)]);
}

// ---- how a run ends

#[tokio::test]
async fn quiet_no_update() {
    let (e, d) = engine_with(Routine { quiet: true, ..daily("09:00") });
    d.set_now(utc(2027, 1, 4, 9, 0));
    e.set_enabled(true);
    e.tick().await;
    let id = e.history("r")[0].id.clone();
    assert!(e.no_update(&id));
    assert_eq!(e.history("r")[0].status, RunStatus::NoUpdate);
    e.turn_finished(&id, true);
    assert!(!e.no_update(&id));
    assert_eq!(e.history("r")[0].status, RunStatus::NoUpdate);
}

#[tokio::test]
async fn a_run_is_completed_once_when_its_turn_ended_well() {
    let dir = tempfile::tempdir().unwrap();
    let (e, d) = engine_in(dir.path(), Routine { quiet: true, ..daily("09:00") });
    let begin = async || e.run_now("r").await.unwrap();
    let completed = || std::mem::take(&mut *d.completed.lock());

    let run = begin().await;
    assert!(completed().is_empty(), "its turn runs");
    e.turn_finished(&run, true);
    e.turn_finished(&run, true);
    e.turn_finished(&run, false);
    assert_eq!(completed(), [run]);

    let quiet = begin().await;
    assert!(e.no_update(&quiet));
    assert!(completed().is_empty(), "the turn still runs");
    e.turn_finished(&quiet, true);
    assert_eq!(completed(), [quiet]);

    let failed = begin().await;
    e.turn_finished(&failed, false);
    e.turn_finished(&failed, true);
    let failed = begin().await;
    assert!(e.no_update(&failed));
    e.turn_finished(&failed, false);
    assert!(completed().is_empty(), "a failed turn");

    let open = begin().await;
    let (after, d2) = self::open(dir.path(), None);
    after.turn_finished(&open, true);
    assert!(d2.completed.lock().is_empty(), "it was cut by the end of unimux");

    d.fail_turns("no login");
    e.turn_finished(&open, true);
    completed();
    assert!(e.run_now("r").await.is_err());
    let failed = e.history("r").pop().unwrap();
    assert_eq!(failed.status, RunStatus::Failed);
    e.turn_finished(&failed.id, true);
    assert!(completed().is_empty(), "it did not start");
}

#[tokio::test]
async fn nothing_starts_while_unimux_quits() {
    let dir = tempfile::tempdir().unwrap();
    let (e, d) = engine_in(dir.path(), Routine { check_script: Some(script()), ..daily("09:00") });
    e.set_enabled(true);
    *d.closing.lock() = true;
    d.set_now(utc(2027, 1, 4, 9, 0));
    e.tick().await;
    assert!(e.history("r").is_empty(), "the time is missed, as when unimux does not run");

    // A run that was claimed a moment before, and one whose start the quit refused.
    d.fail_turns("The app is closing.");
    e.run_now("r").await.unwrap();
    assert!(d.turns().is_empty() && d.notifications.lock().is_empty());
    let (after, _) = open(dir.path(), None);
    assert_eq!(outcomes(&after), [(RunStatus::Failed, Some("interrupted".into()))]);
}

#[tokio::test]
async fn only_quiet_routines_end_without_an_update() {
    let (e, d) = engine_with(daily("09:00"));
    d.set_now(utc(2027, 1, 4, 9, 0));
    e.set_enabled(true);
    e.tick().await;
    let id = e.history("r")[0].id.clone();
    assert!(!e.no_update(&id));
    e.turn_finished(&id, false);
    assert_eq!(outcomes(&e), [(RunStatus::Failed, None)]);
}

#[tokio::test]
async fn a_turn_may_end_before_its_start_is_confirmed() {
    let (e, d) = engine_with(daily("09:00"));
    d.set_now(utc(2027, 1, 4, 9, 0));
    e.set_enabled(true);
    d.hold();
    let ticking = tokio::spawn({
        let e = e.clone();
        async move { e.tick().await }
    });
    until(|| d.turns().len() == 1).await;
    let id = e.history("r")[0].id.clone();
    e.turn_finished(&id, true);
    d.release();
    ticking.await.unwrap();
    let run = e.history("r").remove(0);
    assert_eq!((run.status, run.thread_id.as_deref()), (RunStatus::Completed, Some("t1")));
}

#[tokio::test]
async fn a_reused_cell_is_remembered() {
    let (e, d) = engine_with(hourly(0));
    d.set_now(utc(2027, 1, 4, 9, 0));
    e.set_enabled(true);
    e.tick().await;
    let run = e.history("r").remove(0);
    assert_eq!((run.status, run.cell_id.as_deref()), (RunStatus::Sent, Some("c1")));
    assert_eq!(e.list()[0].cell_id.as_deref(), Some("c1"));
    assert_eq!((e.routine_in_cell("c1").as_deref(), e.routine_in_cell("c2")), (Some("r"), None));
    assert_eq!(e.cells_of("r").first().map(String::as_str), Some("c1"));
    assert!(e.cells_of("q").is_empty());
    // An editor that was open meanwhile does not know the cell.
    let saved = e.save(Routine { prompt: "x".into(), ..hourly(0) }).unwrap();
    assert_eq!(saved.cell_id.as_deref(), Some("c1"));
    assert_eq!(e.save(daily("09:00")).unwrap().cell_id, None);
}

// ---- run now

#[tokio::test]
async fn run_now_ignores_the_schedule_and_keeps_the_caps() {
    let off = Routine { enabled: false, max_runs_per_day: 3, check_script: Some(script()), ..daily("09:00") };
    let (e, d) = engine_with(off);
    d.set_script(outcome(true, "{\"wake\": false}"));
    let id = e.run_now("r").await.unwrap();
    assert_eq!(d.turns()[0].1, format!("routine:r:{id}"));
    assert_eq!(e.run_now("r").await.unwrap_err(), "Poprzednie uruchomienie jeszcze trwa.");
    e.turn_finished(&id, true);
    // A pause holds what an agent starts, not what the user does.
    d.set_paused(true);
    assert_eq!(e.run_now_for_agent("r", Vec::new()).await.unwrap_err(), "Automatyzacja jest wstrzymana.");
    let id = e.run_now("r").await.unwrap();
    assert!(e.is_by_hand(&id), "its agent works on in the pause");
    // Ending the pause would change nothing for these, so they are what is said.
    let busy = e.run_now_for_agent("r", Vec::new()).await.unwrap_err();
    assert_eq!(
        (busy.as_str(), e.refusal("r")),
        ("Poprzednie uruchomienie jeszcze trwa.", Some("Poprzednie uruchomienie jeszcze trwa."))
    );
    e.turn_finished(&id, true);
    assert_eq!(e.refusal("r"), None);
    e.go_on();
    assert!(!e.is_by_hand(&id), "the next pause holds it");
    d.set_paused(false);
    // Nothing would wake a run that waits while the routine is off.
    d.set_limit("claude", utc(2027, 1, 2, 0, 0));
    assert_eq!(e.run_now("r").await.unwrap_err(), "Limit użycia jest wyczerpany.");
    d.clear_limit("claude");
    d.fail_turns("Agent mode is off.");
    assert_eq!(e.run_now("r").await.unwrap_err(), "Agent mode is off.");
    assert_eq!(e.run_now("r").await.unwrap_err(), "Osiągnięto dzisiejszy limit uruchomień.");
    assert_eq!(e.run_now("x").await.unwrap_err(), "Nie ma tego zadania w harmonogramie.");
    assert!(d.notifications.lock().is_empty());
}

// ---- the list and its file

#[tokio::test]
async fn saves_are_checked_and_stamped() {
    let (e, d) = engine_with(daily("09:00"));
    let changes = e.changed();
    d.advance_minutes(5);
    let changed = e.save(Routine { name: "Other".into(), created_at: 7, ..daily("10:00") }).unwrap();
    assert_eq!((changed.created_at, changed.updated_at), (utc(2026, 12, 31, 12, 0), utc(2026, 12, 31, 12, 5)));
    assert_eq!(e.list(), [changed]);
    assert!(changes.has_changed().unwrap());
    assert_eq!(e.save(daily("25:00")).unwrap_err(), "Niepoprawna godzina (GG:MM).");
    let new = e.save(Routine { id: String::new(), ..daily("09:00") }).unwrap();
    assert_eq!((new.id.len(), e.list().len()), (36, 2));
    assert!(e.remove("r") && !e.remove("r"));
    assert_eq!(e.list(), [new]);
}

/// An agent may have changed the routine, with the consent of the user, while its dialog was open.
#[tokio::test]
async fn an_editor_does_not_undo_what_changed_since_it_was_opened() {
    let (e, d) = engine_with(daily("09:00"));
    let opened = e.list().remove(0);
    d.advance_minutes(1);
    let saved = e.save_edited(Routine { name: "Mine".into(), ..opened.clone() }).unwrap();
    d.advance_minutes(1);
    let agents = e.save(Routine { enabled: false, ..saved.clone() }).unwrap();
    let changed = "To zadanie zmieniło się w międzyczasie. Otwórz je ponownie i wprowadź zmiany jeszcze raz.";
    assert_eq!(e.save_edited(Routine { name: "Late".into(), ..saved.clone() }).unwrap_err(), changed);
    assert_eq!(e.list(), [agents]);
    assert!(e.remove("r"));
    assert_eq!(e.save_edited(saved).unwrap_err(), "Nie ma tego zadania w harmonogramie.");
    assert!(e.list().is_empty());
    assert_eq!(e.save_edited(Routine { id: String::new(), ..opened }).unwrap().name, "Nightly");
}

#[tokio::test]
async fn history_survives_a_restart() {
    let dir = tempfile::tempdir().unwrap();
    let (e, d) = engine_in(dir.path(), daily("09:00"));
    d.set_now(utc(2027, 1, 4, 9, 0));
    e.set_enabled(true);
    e.tick().await;
    let (e2, _) = engine_in(dir.path(), daily("09:00"));
    assert_eq!(e2.history("r").len(), 1);
}

#[tokio::test]
async fn a_restart_ends_the_lost_turn_and_finds_the_missed_times() {
    let dir = tempfile::tempdir().unwrap();
    let (e, d) = engine_in(dir.path(), Routine { missed_policy: MissedPolicy::RunOnce, ..daily("09:00") });
    d.set_now(utc(2027, 1, 4, 9, 0));
    e.set_enabled(true);
    e.tick().await;
    let (e, d) = open(dir.path(), None);
    d.set_now(utc(2027, 1, 6, 12, 0));
    e.set_enabled(true);
    e.tick().await;
    assert_eq!(outcomes(&e), [(RunStatus::Failed, Some("interrupted".into())), (RunStatus::Running, None)]);
    assert_eq!(d.turns().len(), 1);
}

#[tokio::test]
async fn a_prompt_that_waits_in_a_cell_is_not_sent_yet() {
    let dir = tempfile::tempdir().unwrap();
    let target = RoutineTarget::Cell { project_id: "p".into(), profile_id: "claude".into(), cell_mode: CellMode::Reuse };
    let (e, d) = engine_in(dir.path(), Routine { target, ..daily("09:00") });
    *d.cell_answer.lock() = Some(format!("{WAITS_THERE}cell:c1"));
    let first = e.run_now("r").await.unwrap();
    let second = e.run_now("r").await.expect("it holds no other run back");
    for run in e.history("r") {
        assert_eq!((run.status, run.cell_id.as_deref(), run.ended_at), (RunStatus::Queued, Some("c1"), None));
    }
    assert_eq!(e.list()[0].cell_id.as_deref(), Some("c1"), "the next run goes to the same cell");

    // unimux is closed meanwhile.
    drop(e);
    let (e, _) = open(dir.path(), None);
    assert_eq!(e.in_cells().iter().map(|run| &run.id).collect::<Vec<_>>(), [&first, &second]);
    assert_eq!(e.in_cells()[0].waiting_prompt.as_deref(), Some(daily("09:00").prompt.as_str()), "the user may edit the routine");
    assert!(e.prompt_gone(&first, Ok(())) && e.prompt_gone(&second, Err("removed")));
    assert!(e.history("r").iter().all(|run| run.waiting_prompt.is_none()));
    assert_eq!(outcomes(&e), [(RunStatus::Sent, None), (RunStatus::Failed, Some("removed".into()))]);
    // What ended stays as it is.
    assert!(e.prompt_gone(&second, Ok(())));
    assert_eq!(e.history("r")[1].status, RunStatus::Failed);
}

/// The CLI may have the prompt before the engine heard of the cell.
#[tokio::test]
async fn a_prompt_that_was_taken_at_once_is_told_again() {
    let target = RoutineTarget::Cell { project_id: "p".into(), profile_id: "claude".into(), cell_mode: CellMode::New };
    let (e, d) = engine_with(Routine { target, ..daily("09:00") });
    *d.cell_answer.lock() = Some(format!("{WAITS_THERE}cell:c1"));
    d.hold();
    let run = e.run_now("r");
    tokio::pin!(run);
    assert!(futures::poll!(&mut run).is_pending());
    let id = e.history("r")[0].id.clone();
    assert!(!e.prompt_gone(&id, Ok(())));
    d.release();
    run.await.unwrap();
    assert_eq!(e.history("r")[0].status, RunStatus::Queued);
    assert!(e.prompt_gone(&id, Ok(())));
    assert_eq!(outcomes(&e), [(RunStatus::Sent, None)]);
}

#[tokio::test]
async fn a_newer_file_is_shown_and_never_written() {
    let dir = tempfile::tempdir().unwrap();
    let text = json!({ "version": 3, "routines": [daily("09:00")], "runs": [], "new": 1 }).to_string();
    std::fs::create_dir_all(file(dir.path()).parent().unwrap()).unwrap();
    std::fs::write(file(dir.path()), &text).unwrap();
    assert!(RoutineStore::open(file(dir.path())).read_only());
    let (e, d) = open(dir.path(), None);
    d.set_now(utc(2027, 1, 4, 9, 0));
    e.set_enabled(true);
    assert_eq!(e.tick().await, None);
    assert_eq!(e.list().len(), 1);
    let refused = "Harmonogram jest tylko do odczytu: plik jest nieczytelny albo zapisała go nowsza wersja unimux.";
    assert_eq!(e.save(daily("10:00")).unwrap_err(), refused);
    assert_eq!(e.run_now("r").await.unwrap_err(), refused);
    assert!(!e.remove("r") && d.turns().is_empty());
    assert_eq!(std::fs::read_to_string(file(dir.path())).unwrap(), text);
}

/// Exactly what 1.3.0 wrote for a routine of an agent and one of a cell.
const OF_1_3_0: &str = concat!(
    r#"{"version":1,"routines":[{"id":"r","name":"Nightly","enabled":true,"target":{"kind":"agent","agentRef":"unimux:a","#,
    r#""projectId":"p"},"prompt":"Go","schedule":{"kind":"daily","time":"09:00"},"timezone":"local","missedPolicy":"runOnce","#,
    r#""limitPolicy":"waitForReset","quiet":true,"maxRunsPerDay":24,"createdAt":1,"updatedAt":2},{"id":"s","name":"Cell","#,
    r#""enabled":false,"target":{"kind":"cell","projectId":"p","profileId":"claude","cellMode":"reuse"},"prompt":"Go","#,
    r#""schedule":{"kind":"cron","expr":"0 9 * * 1"},"timezone":"UTC","missedPolicy":"skip","limitPolicy":"skip","checkScript":"#,
    r#"{"argv":["node","c.js"],"projectId":"p"},"quiet":false,"maxRunsPerDay":3,"createdAt":1,"updatedAt":2,"cellId":"c1"}],"#,
    r#""runs":[{"id":"x","routineId":"r","dueAt":5,"status":"completed","threadId":"t"}],"enabledAt":7,"#,
    r#""starts":{"r":{"day":"2026-12-30","count":2}}}"#
);

#[test]
fn the_file_of_1_3_0_is_written_back_unchanged() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::create_dir_all(file(dir.path()).parent().unwrap()).unwrap();
    std::fs::write(file(dir.path()), OF_1_3_0).unwrap();
    let (e, _) = open(dir.path(), None);
    assert_eq!(e.list().len(), 2);
    // Two changes that end where they began: the file is written twice.
    e.set_enabled(false);
    assert_ne!(std::fs::read_to_string(file(dir.path())).unwrap(), OF_1_3_0);
    let text = std::fs::read_to_string(file(dir.path())).unwrap();
    assert_eq!(text, OF_1_3_0.replace(r#""enabledAt":7,"#, ""));
}

#[test]
fn only_what_1_3_0_does_not_know_makes_it_version_2() {
    let version = |dir: &Path| {
        let written: serde_json::Value = serde_json::from_slice(&std::fs::read(file(dir)).unwrap()).unwrap();
        written["version"].as_u64().unwrap()
    };
    let dir = tempfile::tempdir().unwrap();
    let (e, _) = engine_in(dir.path(), Routine { one_thread: true, ..daily("09:00") });
    assert_eq!(version(dir.path()), 1);
    e.save(Routine { id: "hook".into(), ..agent(Schedule::Webhook) }).unwrap();
    assert_eq!(version(dir.path()), 2);
    let store = RoutineStore::open(file(dir.path()));
    assert!(!store.read_only() && store.damaged_copy().is_none());
    assert_eq!(open(dir.path(), None).0.list(), e.list());
    assert!(e.remove("hook"));
    assert_eq!(version(dir.path()), 1);
    let target = RoutineTarget::Workflow { workflow_id: "w".into(), project_id: "p".into() };
    e.save(Routine { id: "flow".into(), target, prompt: String::new(), ..daily("10:00") }).unwrap();
    assert_eq!(version(dir.path()), 2);
}

/// A window gets a routine without its token and sends it back that way.
#[test]
fn an_editor_loses_nothing_that_it_does_not_show() {
    let dir = tempfile::tempdir().unwrap();
    let mut stored = json!(agent(Schedule::Webhook));
    let more = json!({ "hookToken": "secret", "failures": 2, "oneThread": true, "threadId": "t" });
    stored.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
    std::fs::create_dir_all(file(dir.path()).parent().unwrap()).unwrap();
    std::fs::write(file(dir.path()), json!({ "version": 2, "routines": [stored], "runs": [] }).to_string()).unwrap();
    let (e, _) = open(dir.path(), None);
    let shown = Routine { name: "Other".into(), thread_id: None, failures: 0, ..e.list().remove(0).without_token() };
    let saved = e.save_edited(shown).unwrap();
    assert_eq!((saved.hook_token.as_deref(), saved.failures, saved.thread_id.as_deref()), (Some("secret"), 2, Some("t")));
    // No window can set a token, and none stays without its address.
    let saved = e.save(Routine { one_thread: false, hook_token: Some("mine".into()), ..saved }).unwrap();
    assert_eq!((saved.hook_token.as_deref(), &saved.thread_id), (Some("secret"), &None));
    let saved = e.save(Routine { schedule: Schedule::Hourly { minute: 1 }, ..saved }).unwrap();
    assert_eq!(saved.hook_token, None);
}

#[tokio::test]
async fn a_webhook_is_never_due_by_the_clock() {
    let (e, d) = engine_with(agent(Schedule::Webhook));
    e.set_enabled(true);
    d.set_now(utc(2027, 1, 14, 9, 0));
    assert_eq!(e.tick().await, None);
    assert!(d.turns().is_empty() && e.history("r").is_empty());
}

#[test]
fn a_damaged_file_is_kept_as_a_backup() {
    for damaged in ["{", "[]", "{\"routines\": []}"] {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("routines.json"), damaged).unwrap();
        assert!(!RoutineStore::open(dir.path().join("routines.json")).read_only());
        let kept: Vec<_> = std::fs::read_dir(dir.path()).unwrap().map(|entry| entry.unwrap().path()).collect();
        assert_eq!(kept.len(), 1);
        assert!(kept[0].file_name().unwrap().to_str().unwrap().starts_with("routines.json.bak-"));
        assert_eq!(std::fs::read_to_string(&kept[0]).unwrap(), damaged);
    }
}

#[tokio::test]
async fn the_file_has_a_version_and_the_runs() {
    let dir = tempfile::tempdir().unwrap();
    let (e, d) = engine_in(dir.path(), daily("09:00"));
    d.set_now(utc(2027, 1, 4, 9, 0));
    e.set_enabled(true);
    e.tick().await;
    let written: serde_json::Value = serde_json::from_slice(&std::fs::read(file(dir.path())).unwrap()).unwrap();
    assert_eq!((&written["version"], &written["routines"][0]["id"]), (&json!(1), &json!("r")));
    assert_eq!(serde_json::from_value::<Vec<RoutineRun>>(written["runs"].clone()).unwrap(), e.history("r"));
}

// ---- the timer

#[tokio::test]
async fn the_timer_follows_changes_and_a_turn_that_hangs_does_not_stop_it() {
    let (e, d) = engine_with(daily("09:00"));
    e.save(Routine { id: "later".into(), ..daily("09:30") }).unwrap();
    let (wake, stop) = (Arc::new(Notify::new()), CancellationToken::new());
    let timer = tokio::spawn(run_timer(e.clone(), wake.clone(), stop.clone()));
    d.hold();
    d.set_now(utc(2027, 1, 4, 9, 0));
    e.set_enabled(true);
    until(|| d.turns().len() == 1).await;
    d.set_now(utc(2027, 1, 4, 9, 30));
    wake.notify_one();
    until(|| d.turns().len() == 2).await;
    d.gate.add_permits(2);
    until(|| [e.history("r"), e.history("later")].iter().all(|runs| runs[0].status == RunStatus::Running)).await;
    stop.cancel();
    timer.await.unwrap();
}
