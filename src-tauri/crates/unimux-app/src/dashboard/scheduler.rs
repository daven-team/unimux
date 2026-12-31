//! Runs the refresh scripts. One task sleeps until the next card is due; while no card can be refreshed there is neither a
//! task nor a timer. Every script, also one of a routine or a workflow, runs only while the user's consent for it holds, which
//! is checked right before its start. Results reach a card through [`DashboardService::apply`] and are never given to an agent.

use std::borrow::Cow;
use std::cell::Cell;
use std::collections::HashSet;
use std::path::Path;
use std::sync::{Arc, OnceLock, Weak};
use std::time::Duration;

use parking_lot::Mutex;
use tokio::sync::Notify;
use unimux_core::time::now_ms;
use unimux_dashboard::apply::RefreshResult;
use unimux_dashboard::consent::{HashCache, resolve_program};
use unimux_dashboard::model::{Card, LastRefresh, RefreshFailKind, RefreshSpec};
use unimux_dashboard::scripts::{
    MAX_CONCURRENT, MAX_STDOUT, RUN_TIMEOUT, ScriptOutcome, ScriptOutcomeView, ScriptRef, ScriptRequest, ScriptRunner,
    next_run_at, parse_output, path_of,
};
use unimux_dashboard::{Actor, Change, Dashboard, Refusal};
use unimux_mcp::service::model;

use super::consent_flow::{ConsentScript, ConsentSubject};
use super::{CLOSING, DashboardService, NO_CONSENTS, NO_PROJECT, ScriptVars, card_subject, project_root, spawn};

/// A script changed without a new size or time is noticed after this time.
const HASH_MAX_AGE: Duration = Duration::from_secs(60);
/// A computer that wakes up, or a clock that was changed, is noticed after this time.
const MAX_SLEEP: Duration = Duration::from_secs(60);
// Agents read these in `lastRefresh`.
const NOT_ALLOWED: &str = "the user has not allowed this script";
/// An agent waits so long for the first run of its script: it may have to wait until the two scripts before it end.
const FIRST_RUN_WAIT: Duration = Duration::from_secs(2 * RUN_TIMEOUT.as_secs() + 5);
const FIRST_RUN_LOOK: Duration = Duration::from_millis(50);
/// The window tells it from an output that cannot be read by this text (`OUTPUT_TOO_LARGE` in dashboard.ts).
const TOO_LARGE: &str = "the script printed more than 64 KB";
const SHELL_LATE: &str =
    "the user's login shell has not answered yet, so it is not known which program the script needs; it is tried again";
const CHANGED: &str = "the script changed and the user has not allowed its new content";

pub(super) struct Scheduler {
    runner: Arc<ScriptRunner>,
    hashes: HashCache,
    wake: Arc<Notify>,
    state: Mutex<State>,
}

#[derive(Default)]
struct State {
    /// The task is there. Under this lock it decides to end, and others decide to start it.
    armed: bool,
    /// The cards whose scripts run or wait for a free place.
    running: HashSet<String>,
    /// The cards that the user refreshes during a pause, which holds only what starts by itself: until the run, also when it
    /// needs their consent first.
    by_hand: HashSet<String>,
    /// unimux quits.
    stopped: bool,
}

impl Default for Scheduler {
    fn default() -> Scheduler {
        Scheduler {
            runner: ScriptRunner::new(MAX_CONCURRENT),
            hashes: HashCache::new(HASH_MAX_AGE),
            wake: Arc::default(),
            state: Mutex::default(),
        }
    }
}

/// Why a script does not run now.
enum Blocked {
    /// Scripts or the card are paused, or the card does not have this script any more.
    Off,
    /// unimux quits.
    Closing,
    /// It cannot be started.
    Broken(String),
    /// The user did not allow its content.
    NoConsent(Box<ConsentScript>),
}

/// What held for a card right before the check of its script. Its result counts only while the same holds.
#[derive(Default)]
struct Started {
    /// Of the consent it ran under.
    granted_at: Option<i64>,
    last: Option<LastRefresh>,
}

/// Takes a card out of `running`, whatever happened to its run, and looks at what is due next.
struct Running {
    service: Arc<DashboardService>,
    id: String,
}

impl Drop for Running {
    fn drop(&mut self) {
        self.service.scheduler.state.lock().running.remove(&self.id);
        self.service.wake_scheduler();
    }
}

/// Whether the card found out after its last consent (0 without one) that it needs another one.
pub(super) fn waits_for_consent(card: &Card, granted_at: i64) -> bool {
    let waits = |last: &LastRefresh| last.kind == Some(RefreshFailKind::Consent) && last.at >= granted_at;
    card.last_refresh.as_ref().is_some_and(waits)
}

async fn run_due(me: Weak<DashboardService>, wake: Arc<Notify>) {
    loop {
        let Some(wait) = me.upgrade().and_then(|service| service.start_due()) else { return };
        let _ = tokio::time::timeout(wait, wake.notified()).await;
    }
}

impl DashboardService {
    /// A card, a consent or the pause changed: the next run may be another one.
    pub(super) fn wake_scheduler(&self) {
        let mut state = self.scheduler.state.lock();
        if state.armed {
            self.scheduler.wake.notify_one();
        } else if !self.schedule(&state).is_empty() {
            state.armed = true;
            spawn(run_due(self.me.clone(), self.scheduler.wake.clone()));
        }
    }

    /// Nothing starts any more, also not what already waits for a free place ([`DashboardService::check`]).
    pub(super) fn stop_scheduler(&self) {
        self.scheduler.state.lock().stopped = true;
        self.scheduler.wake.notify_one();
    }

    /// Starts what is due and answers how long to sleep; `None` when nothing is left to wait for, and the task ends.
    fn start_due(&self) -> Option<Duration> {
        let mut state = self.scheduler.state.lock();
        let now = now_ms();
        let (due, later): (Vec<_>, Vec<_>) = self.schedule(&state).into_iter().partition(|(_, at)| *at <= now);
        for (id, _) in due {
            self.start(&mut state, id);
        }
        let next = later.into_iter().map(|(_, at)| at).min();
        state.armed = next.is_some();
        next.map(|at| Duration::from_millis((at - now) as u64).min(MAX_SLEEP))
    }

    /// Runs the script of a card, unless it runs already.
    fn start(&self, state: &mut State, id: String) {
        let Some(service) = self.me.upgrade() else { return };
        if state.running.insert(id.clone()) {
            spawn(service.refresh_card(id));
        }
    }

    /// The cards that are refreshed on their own, without the running ones, and when (ms since the epoch).
    fn schedule(&self, state: &State) -> Vec<(String, i64)> {
        if state.stopped || self.store.read_only().is_some() {
            return Vec::new();
        }
        let (now, paused) = (now_ms(), self.all_paused());
        self.store.read(|dashboard| {
            let is_held = |card: &Card| paused && !state.by_hand.contains(&card.id);
            let idle = dashboard.cards.iter().filter(|card| !state.running.contains(&card.id) && !is_held(card));
            idle.filter_map(|card| Some((card.id.clone(), self.due_at(card, now)?))).collect()
        })
    }

    pub(super) fn due_at(&self, card: &Card, now: i64) -> Option<i64> {
        let at = next_run_at(card)?;
        let granted_at = self.consents.consents().granted_at(&card_subject(&card.id))?;
        match &card.last_refresh {
            // It waits for the user, and goes on at once when they allow it.
            Some(last) if last.kind == Some(RefreshFailKind::Consent) => (granted_at > last.at).then_some(0),
            // The clock was set back.
            Some(last) if last.at > now => Some(0),
            _ => Some(at),
        }
    }

    pub(super) fn all_paused(&self) -> bool {
        self.ctx.upgrade().is_none_or(|ctx| model::paused(&ctx.state.get()))
    }

    /// The pause began or ended.
    pub(super) fn pause_changed(&self) {
        self.scheduler.state.lock().by_hand.clear();
        self.wake_scheduler();
    }

    /// The card, while it has this refresh.
    fn card_with(&self, id: &str, spec: &RefreshSpec) -> Option<Card> {
        self.store.read(|d| d.cards.iter().find(|card| card.id == id && card.refresh.as_ref() == Some(spec)).cloned())
    }

    /// How the first run after a `setRefresh` with this command ended; `None` when it did not run: scripts or the card are paused,
    /// it takes too long, or the card is gone or has another command by now.
    pub async fn first_run(&self, id: &str, spec: &RefreshSpec) -> Option<LastRefresh> {
        self.first_run_within(id, spec, FIRST_RUN_WAIT).await
    }

    async fn first_run_within(&self, id: &str, spec: &RefreshSpec, wait: Duration) -> Option<LastRefresh> {
        let until = tokio::time::Instant::now() + wait;
        // A `setRefresh` takes the last result off the card. What came between it and the consent is not of this content.
        let granted_at = self.consents.consents().granted_at(&card_subject(id))?;
        loop {
            let card = self.card_with(id, spec)?;
            if let Some(last) = card.last_refresh.filter(|last| last.at >= granted_at) {
                return Some(last);
            }
            let is_off = card.refresh_paused || self.all_paused() || self.scheduler.state.lock().stopped;
            if is_off || tokio::time::Instant::now() >= until {
                return None;
            }
            tokio::time::sleep(FIRST_RUN_LOOK).await;
        }
    }

    /// Refreshes a card now, for the user, also when everything is paused. False when it was not started: the card is paused, it
    /// has no refresh, it cannot run, or the user has to allow it first and is asked now. Reads and writes files, so not on an
    /// async worker.
    pub fn refresh_now(&self, card_id: &str) -> bool {
        let spec = self.store.read(|d| d.cards.iter().find(|card| card.id == card_id)?.refresh.clone());
        let Some(spec) = spec.filter(|_| self.store.read_only().is_none()) else { return false };
        if self.all_paused() {
            self.scheduler.state.lock().by_hand.insert(card_id.to_owned());
        }
        match self.card_script(card_id, &spec) {
            Ok(_) => {
                let mut state = self.scheduler.state.lock();
                if !state.stopped {
                    self.start(&mut state, card_id.to_owned());
                }
                !state.stopped
            }
            Err(blocked) => {
                self.answered(card_id, matches!(blocked, Blocked::NoConsent(_)));
                self.blocked(card_id, &spec, blocked);
                false
            }
        }
    }

    /// The run by hand is over, unless it still waits for a consent.
    fn answered(&self, id: &str, waits: bool) {
        if !waits {
            self.scheduler.state.lock().by_hand.remove(id);
        }
    }

    /// Runs a script of a routine or a workflow step (`subject` is `routine:<id>` or `workflow:<workflowId>:<stepId>`). Without the
    /// user's consent it fails at once and the user is asked; `owner_label` tells them who wants to run it.
    pub async fn run_script_ref(&self, subject: &str, owner_label: &str, script: &ScriptRef) -> ScriptOutcomeView {
        let failed = |fail, message: &str| ScriptOutcomeView {
            ok: false,
            fail: Some(fail),
            stdout: String::new(),
            message: Some(message.to_owned()),
            at_ms: now_ms(),
        };
        let Some(service) = self.me.upgrade() else { return failed(RefreshFailKind::Start, CLOSING) };
        let prepare = {
            let (subject, script) = (subject.to_owned(), script.clone());
            // What a pause holds waits before its step or is skipped by the timer: a script never fails for it.
            move || service.check(&subject, &script.argv, Some(&script.project_id))
        };
        match self.scheduler.runner.run_checked(prepare).await {
            Ok(ScriptOutcome { ok, fail, stdout, stderr_tail, .. }) => {
                let message = Some(stderr_tail.trim().to_owned()).filter(|text| !ok && !text.is_empty());
                ScriptOutcomeView { ok, fail, stdout, message, at_ms: now_ms() }
            }
            Err(Blocked::Off | Blocked::Closing) => failed(RefreshFailKind::Start, CLOSING),
            Err(Blocked::Broken(message)) => failed(RefreshFailKind::Start, &message),
            Err(Blocked::NoConsent(script)) => {
                let changed = self.consents.consents().hash_of(subject).is_some();
                let (subject, owner_label) = (subject.to_owned(), owner_label.to_owned());
                self.consents.post(ConsentSubject { subject, changed, owner_label, cell: None, card: None, script: *script });
                failed(RefreshFailKind::Consent, if changed { CHANGED } else { NOT_ALLOWED })
            }
        }
    }

    /// What to run for a command, if the user allowed exactly this for `subject` and unimux does not quit.
    fn check(&self, subject: &str, argv: &[String], project_id: Option<&str>) -> Result<ScriptRequest, Blocked> {
        let checked = self.check_consent(subject, argv, project_id);
        // Last, right before the start: reading the files of the script takes a while.
        // A service that is made only while unimux quits does not hear of the stop.
        let quits = self.ctx.upgrade().is_none_or(|ctx| ctx.lifecycle.is_quitting());
        if quits || self.scheduler.state.lock().stopped { Err(Blocked::Closing) } else { checked }
    }

    fn check_consent(&self, subject: &str, argv: &[String], project_id: Option<&str>) -> Result<ScriptRequest, Blocked> {
        let consents = self.consents.consents();
        if consents.read_only() {
            return Err(Blocked::Broken(NO_CONSENTS.into()));
        }
        let ctx = self.ctx.upgrade().ok_or_else(|| Blocked::Broken(CLOSING.into()))?;
        let root = project_root(&ctx, project_id).ok_or_else(|| Blocked::Broken(NO_PROJECT.into()))?;
        let (program, args) = argv.split_first().ok_or_else(|| Blocked::Broken("the command is empty".into()))?;
        let ScriptVars { vars: env, late } = (self.script_env)();
        let program = resolve_program(program, &root, path_of(&env)).map_err(Blocked::Broken)?;
        let hash = self.hash(argv, &program, &root)?;
        if !consents.allowed(subject, &hash) {
            // The cached hash may be older than a consent given just now.
            let script = ConsentScript::read(argv, &root, &env).map_err(Blocked::Broken)?;
            if !consents.allowed(subject, &script.hash) {
                if late && self.has_other_program(subject, &script) {
                    return Err(Blocked::Broken(SHELL_LATE.into()));
                }
                return Err(Blocked::NoConsent(Box::new(script)));
            }
        }
        Ok(ScriptRequest { program, args: args.to_vec(), cwd: root, env, timeout: RUN_TIMEOUT, max_output: MAX_STDOUT })
    }

    /// Whether the consent of the subject is for the same program in another folder. Without the PATH of the login shell another
    /// node may come first: that is no change the user has to allow.
    pub(super) fn has_other_program(&self, subject: &str, script: &ConsentScript) -> bool {
        let other = |(name, path)| Some(&name) == script.argv.first() && path != script.interpreter;
        self.consents.consents().program_of(subject).is_some_and(other)
    }

    /// The hash of a command as it is now; `None` when it cannot be read or its program is not known yet.
    pub(super) fn current_hash(&self, argv: &[String], root: &Path) -> Option<String> {
        let ScriptVars { vars, .. } = Some((self.script_env)()).filter(|env| !env.late)?;
        let program = resolve_program(argv.first()?, root, path_of(&vars)).ok()?;
        self.hash(argv, &program, root).ok()
    }

    fn hash(&self, argv: &[String], program: &Path, root: &Path) -> Result<String, Blocked> {
        self.scheduler.hashes.consent_hash(argv, program, root).map_err(|e| Blocked::Broken(e.to_string()))
    }

    /// [`DashboardService::check`] for a card that still has this refresh.
    fn card_script(&self, id: &str, spec: &RefreshSpec) -> Result<ScriptRequest, Blocked> {
        let is_held = || self.all_paused() && !self.scheduler.state.lock().by_hand.contains(id);
        let card = self.card_with(id, spec).filter(|card| !card.refresh_paused && !is_held()).ok_or(Blocked::Off)?;
        self.check(&card_subject(id), &spec.argv, card.project_id.as_deref())
    }

    async fn refresh_card(self: Arc<Self>, id: String) {
        let _running = Running { service: self.clone(), id: id.clone() };
        let spec = self.store.read(|d| d.cards.iter().find(|card| card.id == id)?.refresh.clone());
        let Some(spec) = spec else { return };
        let started = Arc::new(OnceLock::new());
        let prepare = {
            let (service, id, spec, started) = (self.clone(), id.clone(), spec.clone(), started.clone());
            move || {
                // Before the check: a consent given during it makes the script run once more, never counts for another content.
                let _ = started.set(service.started(&id));
                service.card_script(&id, &spec)
            }
        };
        let ended = self.scheduler.runner.run_checked(prepare).await;
        self.answered(&id, matches!(ended, Err(Blocked::NoConsent(_))));
        let service = self.clone();
        let written = tokio::task::spawn_blocking(move || match ended {
            Ok(outcome) => service.ran(&id, &spec, started.get_or_init(Started::default), outcome),
            Err(blocked) => service.blocked(&id, &spec, blocked),
        });
        let _ = written.await;
    }

    fn started(&self, id: &str) -> Started {
        let last = self.store.read(|d| d.cards.iter().find(|card| card.id == id)?.last_refresh.clone());
        Started { granted_at: self.consents.consents().granted_at(&card_subject(id)), last }
    }

    /// Whether the user allowed no other content since the script started and is not asked about one. Otherwise its result would
    /// pass for one of the new content, and keep that from running as soon as the user allows it.
    fn still_counts(&self, card: &Card, started: &Started) -> bool {
        let last = card.last_refresh.as_ref();
        let is_asked = last.is_some_and(|last| last.kind == Some(RefreshFailKind::Consent)) && last != started.last.as_ref();
        !is_asked && self.consents.consents().granted_at(&card_subject(&card.id)) == started.granted_at
    }

    /// Puts the output of a script on its card. The messages never repeat the output: agents read them.
    fn ran(&self, id: &str, spec: &RefreshSpec, started: &Started, outcome: ScriptOutcome) {
        let Some(card) = self.card_with(id, spec) else { return };
        let failed = |fail_kind, message: String| RefreshResult::Failed { fail_kind, message };
        let result = match outcome.fail {
            None => match parse_output(&card.body, spec.parse, &outcome.stdout) {
                Ok(body) => RefreshResult::Ok { body },
                Err(message) => failed(RefreshFailKind::Output, message),
            },
            Some(RefreshFailKind::Timeout) => {
                failed(RefreshFailKind::Timeout, format!("the script did not end within {} s", RUN_TIMEOUT.as_secs()))
            }
            Some(RefreshFailKind::Output) => failed(RefreshFailKind::Output, TOO_LARGE.into()),
            // It never ran, so this is the reason of the system and nothing of the script.
            Some(RefreshFailKind::Start) => failed(RefreshFailKind::Start, outcome.stderr_tail),
            Some(kind) => failed(kind, "the script exited with an error".into()),
        };
        self.record_if(id, spec, now_ms(), result, |card| self.still_counts(card, started));
    }

    fn blocked(&self, id: &str, spec: &RefreshSpec, blocked: Blocked) {
        match blocked {
            Blocked::Off | Blocked::Closing => {}
            Blocked::Broken(message) => {
                self.record(id, spec, now_ms(), RefreshResult::Failed { fail_kind: RefreshFailKind::Start, message });
            }
            Blocked::NoConsent(script) => {
                let (Some(card), Some(ctx)) = (self.card_with(id, spec), self.ctx.upgrade()) else { return };
                // The user may have allowed this content since the check: then the card waits for nobody.
                let is_allowed = || self.consents.consents().allowed(&card_subject(id), &script.hash);
                let changed = self.consents.consents().hash_of(&card_subject(id)).is_some();
                self.needs_consent(&card, spec, if changed { CHANGED } else { NOT_ALLOWED }, is_allowed);
                if is_allowed() {
                    return self.wake_scheduler();
                }
                self.consents.post(super::card_question(&ctx, card, spec, *script, changed));
            }
        }
    }

    /// Shows on the card that it waits for the user, unless it `is_allowed` by the time this is written.
    pub(super) fn needs_consent(&self, card: &Card, spec: &RefreshSpec, message: &str, is_allowed: impl Fn() -> bool) {
        let granted_at = self.consents.consents().granted_at(&card_subject(&card.id)).unwrap_or(0);
        if waits_for_consent(card, granted_at) {
            return;
        }
        let result = RefreshResult::Failed { fail_kind: RefreshFailKind::Consent, message: message.into() };
        // Never older than the consent it does not agree with, or the card would be due again at once.
        self.record_if(&card.id, spec, now_ms().max(granted_at), result, |_| !is_allowed());
    }

    /// Writes a result, unless the card got another refresh meanwhile.
    fn record(&self, id: &str, spec: &RefreshSpec, at: i64, result: RefreshResult) {
        self.record_if(id, spec, at, result, |_| true);
    }

    /// [`DashboardService::record`] while the card `counts`; nothing changes between that and the write.
    fn record_if(&self, id: &str, spec: &RefreshSpec, at: i64, result: RefreshResult, counts: impl Fn(&Card) -> bool) {
        let is_late = Cell::new(false);
        let write = |result| {
            let change = |dashboard: &Dashboard| {
                let card = dashboard.cards.iter().find(|card| card.id == id && card.refresh.as_ref() == Some(spec));
                is_late.set(!card.is_some_and(&counts));
                match is_late.get() {
                    true => Err(Refusal::Refresh("another script by now".into())),
                    false => Ok(Cow::Owned(Change::RefreshResult { id: id.to_owned(), at, result })),
                }
            };
            self.store.apply_with(change, &Actor::runner(), now_ms()).map(|dashboard| self.changed(&dashboard))
        };
        let was_ok = matches!(result, RefreshResult::Ok { .. });
        if let Err(refusal) = write(result)
            && was_ok
            && !is_late.get()
        {
            // The agent changed the kind of the card just now. Without a result the script would run again at once.
            let _ = write(RefreshResult::Failed { fail_kind: RefreshFailKind::Output, message: refusal.detail() });
        }
    }
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};
    use unimux_dashboard::consent::ConsentRecord;
    use unimux_dashboard::model::{BodyFrom, CardBody, Scalar};
    use unimux_dashboard::scripts::{resolve_interpreter, scrubbed_env};

    use super::super::consent_flow::tests::{Lab, SCRIPT, lab_with_env, lab_with_scripts, script};
    use super::super::tests::{add, agent, wait_for};
    use super::*;

    /// Prints `{value: 5, caption: 'x'}` and leaves an `x` in `runs.txt` for every run.
    const FIVE: &str = "require('fs').appendFileSync('runs.txt', 'x'); console.log(JSON.stringify({ value: 5, caption: 'x' }))";

    fn stat(value: f64, caption: Option<&str>) -> CardBody {
        CardBody::Stat { value: Scalar::Num(value), caption: caption.map(Into::into), change: None, trend: None, progress: None }
    }

    /// The card `a` shows a number and has the refresh script `code`, which the user has not been asked about.
    fn lab_with(code: &str) -> Lab {
        let lab = lab_with_scripts(true);
        let body = Change::Update {
            id: "a".into(),
            title: None,
            request: None,
            size: None,
            cols: None,
            rows: None,
            body: Some(stat(1.0, None)),
        };
        lab.service.apply(body, &agent()).unwrap();
        lab.service.apply(Change::SetRefresh { id: "a".into(), refresh: Some(script()) }, &agent()).unwrap();
        lab.write(code);
        lab
    }

    impl Lab {
        fn write(&self, code: &str) {
            std::fs::write(self.project.path().join(SCRIPT), code).unwrap();
        }

        /// A consent for the script as it is now; the scheduler is not told.
        fn grant(&self, subject: &str) {
            let ConsentScript { hash, argv, interpreter, project_root, .. } =
                ConsentScript::read(&script().argv, self.project.path(), &scrubbed_env()).unwrap();
            let record = ConsentRecord { hash, subject: subject.into(), argv, interpreter, project_root, granted_at: now_ms() };
            self.service.consents.consents().grant(record).unwrap();
        }

        fn runs(&self) -> usize {
            std::fs::read_to_string(self.project.path().join("runs.txt")).unwrap_or_default().len()
        }

        fn armed(&self) -> bool {
            self.service.scheduler.state.lock().armed
        }

        fn idle(&self) -> bool {
            self.service.scheduler.state.lock().running.is_empty()
        }

        async fn refreshed(&self) -> LastRefresh {
            wait_for("the result", || self.card().last_refresh.filter(|_| self.idle())).await
        }

        fn fail_kind(&self) -> Option<RefreshFailKind> {
            self.card().last_refresh.and_then(|last| last.kind)
        }

        fn result(&self, at: i64) {
            let result = RefreshResult::Ok { body: stat(2.0, None) };
            self.service.apply(Change::RefreshResult { id: "a".into(), at, result }, &Actor::runner()).unwrap();
        }

        fn pause_all(&self, paused: bool) {
            let pause = |state: &Value| {
                let mut next = state.clone();
                next["automation"]["paused"] = json!(paused);
                Ok(next)
            };
            self.rig.ctx.state.change(pause, None, false).unwrap();
        }

        /// The pause that the scripts had of their own in earlier builds.
        fn old_pause(&self) {
            let pause = |state: &Value| {
                let mut next = state.clone();
                next["settings"]["dashboardScriptsPaused"] = json!(true);
                Ok(next)
            };
            self.rig.ctx.state.change(pause, None, false).unwrap();
        }

        /// The user presses `Wznów`.
        fn resume(&self) {
            let end = |state: &Value| {
                let mut next = state.clone();
                model::end_pause(&mut next);
                Ok(next)
            };
            self.rig.ctx.state.change(end, None, false).unwrap();
        }
    }

    #[tokio::test]
    async fn arms_no_timer_without_refresh_cards() {
        let lab = lab_with_scripts(true);
        lab.service.apply(add("b"), &agent()).unwrap();
        assert!(!lab.armed());
        // Nor for a refresh nobody allowed.
        lab.service.apply(Change::SetRefresh { id: "b".into(), refresh: Some(script()) }, &agent()).unwrap();
        assert!(!lab.armed() && lab.idle());
        // Only while a run is ahead.
        lab.service.apply(Change::SetRefresh { id: "a".into(), refresh: Some(script()) }, &agent()).unwrap();
        lab.grant("card:a");
        let later = RefreshResult::Ok { body: lab.card().body };
        lab.service.apply(Change::RefreshResult { id: "a".into(), at: now_ms(), result: later }, &Actor::runner()).unwrap();
        assert!(lab.armed() && lab.idle());
        lab.service.apply(Change::PauseRefresh { id: "a".into(), paused: true }, &Actor::user()).unwrap();
        wait_for("the end of the task", || (!lab.armed()).then_some(())).await;
        assert!(!lab.service.refresh_now("a"));
        lab.rig.ctx.saver.stop();
    }

    #[tokio::test]
    async fn runs_a_consented_script_and_writes_the_value() {
        let lab = lab_with(FIVE);
        lab.grant("card:a");
        assert!(lab.service.refresh_now("a"));
        let last = lab.refreshed().await;
        assert!(last.ok, "{last:?}");
        assert_eq!((lab.card().body, lab.card().body_from), (stat(5.0, Some("x")), Some(BodyFrom::Script)));
        assert_eq!(lab.runs(), 1);
        wait_for("the timer of the next run", || lab.armed().then_some(())).await;
        assert!(lab.asked().is_empty());
        lab.rig.ctx.saver.stop();
    }

    /// Started from the Dock, unimux has another PATH than the user's shell: a script gets the one of the shell.
    #[tokio::test]
    async fn a_script_has_the_programs_of_its_own_path() {
        let tools = tempfile::tempdir().unwrap();
        let node = resolve_interpreter("node").unwrap();
        let path = std::env::join_paths([node.parent().unwrap(), tools.path()]).unwrap();
        let whole = move |path: std::ffi::OsString| {
            let mut env = scrubbed_env();
            env.retain(|(name, _)| !name.eq_ignore_ascii_case("PATH"));
            env.push(("PATH".into(), path));
            env
        };
        let empty = tools.path().as_os_str().to_owned();
        for (path, runs) in [(path, true), (empty, false)] {
            let of_script = path.clone();
            let lab = lab_with_env(true, Box::new(move || ScriptVars { vars: whole(of_script.clone()), late: false }));
            lab.write("console.log(process.env.PATH)");
            let asker = agent();
            let set = lab.service.set_refresh("a", Some(script()), &asker);
            if !runs {
                assert!(set.await.unwrap_err().to_string().contains("node was not found"));
                lab.rig.ctx.saver.stop();
                continue;
            }
            let (set, ()) = tokio::join!(set, async { lab.answer(&lab.question(0).await, true).await });
            assert_eq!(set, Ok(super::super::SetRefreshOutcome::Allowed));
            let body = CardBody::Text { markdown: format!("{}\n", path.to_string_lossy()) };
            wait_for("the run", || (lab.card().body == body).then_some(())).await;
            lab.rig.ctx.saver.stop();
        }
    }

    /// A login shell too slow at the start of the app: the node of another folder is not a script that changed.
    #[tokio::test]
    async fn a_slow_login_shell_does_not_ask_for_a_new_consent() {
        let late = Arc::new(std::sync::atomic::AtomicBool::new(true));
        let of_script = late.clone();
        let env = move || ScriptVars { vars: scrubbed_env(), late: of_script.load(std::sync::atomic::Ordering::SeqCst) };
        let lab = lab_with_env(true, Box::new(env));
        lab.write(FIVE);
        lab.service.apply(Change::SetRefresh { id: "a".into(), refresh: Some(script()) }, &agent()).unwrap();
        // Allowed for the node of the login shell.
        let read = ConsentScript::read(&script().argv, lab.project.path(), &scrubbed_env()).unwrap();
        let record = ConsentRecord {
            hash: "of the other node".into(),
            subject: "card:a".into(),
            argv: read.argv,
            interpreter: "/of/the/login/shell/node".into(),
            project_root: read.project_root,
            granted_at: now_ms(),
        };
        lab.service.consents.consents().grant(record).unwrap();
        assert!(!lab.service.refresh_now("a"));
        assert_eq!((lab.fail_kind(), lab.asked().len()), (Some(RefreshFailKind::Start), 0));
        let ran = lab.service.run_script_ref("card:a", "x", &ScriptRef { argv: script().argv, project_id: "p".into() }).await;
        assert_eq!((ran.fail, lab.asked().len()), (Some(RefreshFailKind::Start), 0));
        // Nor does the agent that sets the same refresh again.
        let asker = agent();
        let set = lab.service.set_refresh("a", Some(script()), &asker);
        let set = tokio::time::timeout(Duration::from_secs(5), set).await.unwrap();
        assert_eq!((set, lab.asked().len()), (Ok(super::super::SetRefreshOutcome::Pending), 0));
        assert_ne!(lab.fail_kind(), Some(RefreshFailKind::Consent));
        // It is due again by itself, and once the shell has answered, another node is a change.
        assert!(lab.service.due_at(&lab.card(), now_ms()).is_some());
        late.store(false, std::sync::atomic::Ordering::SeqCst);
        assert!(!lab.service.refresh_now("a"));
        assert_eq!((lab.fail_kind(), lab.asked().len()), (Some(RefreshFailKind::Consent), 1));
        lab.rig.ctx.saver.stop();
    }

    #[tokio::test]
    async fn a_due_card_runs_on_its_own() {
        let lab = lab_with(FIVE);
        lab.grant("card:a");
        // Every 900 s, so the next run is in 300 ms.
        lab.result(now_ms() - 900_000 + 300);
        assert!(lab.armed() && lab.runs() == 0);
        wait_for("the run", || (lab.card().body == stat(5.0, Some("x"))).then_some(())).await;
        lab.rig.ctx.saver.stop();
    }

    #[tokio::test]
    async fn changed_script_pauses_and_reasks() {
        let lab = lab_with("console.log(5)");
        lab.grant("card:a");
        lab.write(FIVE);
        assert!(!lab.service.refresh_now("a"));
        assert_eq!(lab.fail_kind(), Some(RefreshFailKind::Consent));
        let question = lab.question(0).await;
        assert_eq!((&question["reason"], &question["files"][0]["text"]), (&json!("changed"), &json!(FIVE)));
        assert_eq!((&question["cardId"], &question["ownerLabel"]), (&json!("a"), &json!("Builder")));
        // It waits for the user: no timer, no second question, no run, and the value stays.
        assert!(!lab.armed() && !lab.service.refresh_now("a"));
        assert_eq!((lab.asked().len(), lab.runs(), lab.card().failures), (1, 0, Some(1)));
        assert_eq!(lab.card().body, stat(1.0, None));

        // Allowed, it runs without another call.
        lab.answer(&question, true).await;
        wait_for("the run", || (lab.card().body == stat(5.0, Some("x"))).then_some(())).await;
        lab.rig.ctx.saver.stop();
    }

    #[tokio::test]
    async fn a_script_that_changed_before_its_due_run_does_not_start() {
        let lab = lab_with("console.log(5)");
        lab.grant("card:a");
        lab.write(FIVE);
        lab.result(now_ms() - 900_000);
        let question = lab.question(0).await;
        assert_eq!(question["reason"], "changed");
        assert_eq!((lab.fail_kind(), lab.runs()), (Some(RefreshFailKind::Consent), 0));
        assert_eq!(lab.card().body, stat(2.0, None));
        lab.rig.ctx.saver.stop();
    }

    #[tokio::test]
    async fn a_consent_counts_only_for_its_own_card() {
        let lab = lab_with(FIVE);
        lab.grant("card:b");
        assert!(!lab.armed() && !lab.service.refresh_now("a"));
        assert_eq!((lab.fail_kind(), lab.runs()), (Some(RefreshFailKind::Consent), 0));
        let question = lab.question(0).await;
        assert_eq!((&question["subject"], &question["reason"]), (&json!("card:a"), &json!("new")));
        lab.rig.ctx.saver.stop();
    }

    /// A check from before the answer ended after it: the card said that it waits for the user, who had allowed it, and stood.
    #[tokio::test]
    async fn a_late_check_takes_no_consent_back() {
        let lab = lab_with(FIVE);
        let Err(late) = lab.service.card_script("a", &script()) else { panic!("nobody allowed it") };
        lab.grant("card:a");
        lab.service.blocked("a", &script(), late);
        wait_for("the run", || (lab.card().body == stat(5.0, Some("x"))).then_some(())).await;
        assert_eq!((lab.fail_kind(), lab.runs()), (None, 1));
        lab.rig.ctx.saver.stop();
    }

    #[tokio::test]
    async fn global_pause_stops_runs_and_resume_wakes_the_scheduler() {
        for old in [false, true] {
            let lab = lab_with(FIVE);
            lab.grant("card:a");
            if old {
                lab.old_pause();
            } else {
                lab.pause_all(true);
            }
            // A change of the dashboard wakes nothing either.
            lab.result(now_ms() - 900_000);
            assert!(!lab.armed() && lab.idle() && lab.runs() == 0);
            lab.resume();
            wait_for("the run", || (lab.card().body == stat(5.0, Some("x"))).then_some(())).await;
            assert!(!model::paused(&lab.rig.ctx.state.get()));
            lab.rig.ctx.saver.stop();
        }
    }

    /// Review finding: one refresh by hand made the user start every automation again.
    #[tokio::test]
    async fn a_refresh_by_hand_runs_in_a_pause_and_only_that() {
        let lab = lab_with(FIVE);
        lab.pause_all(true);
        // The consent it needs first belongs to the same click.
        assert!(!lab.service.refresh_now("a"));
        let question = lab.question(0).await;
        lab.answer(&question, true).await;
        wait_for("the run", || (lab.card().body == stat(5.0, Some("x"))).then_some(())).await;
        wait_for("the end", || lab.idle().then_some(())).await;
        assert!(lab.service.refresh_now("a"));
        wait_for("the second run", || (lab.runs() == 2).then_some(())).await;
        wait_for("the end", || lab.idle().then_some(())).await;
        // Later it does not refresh by itself, and a pause of its own still holds it.
        lab.result(now_ms() - 900_000);
        assert!(!lab.armed() && lab.runs() == 2);
        lab.service.apply(Change::PauseRefresh { id: "a".into(), paused: true }, &Actor::user()).unwrap();
        assert!(!lab.service.refresh_now("a"));
        lab.rig.ctx.saver.stop();
    }

    /// Rarely `setRefresh` said that the user has not allowed a script they had just allowed, and the card waited on.
    #[tokio::test]
    async fn a_card_does_not_wait_for_a_consent_that_came_during_the_check() {
        let lab = lab_with(FIVE);
        // The scheduler would ask too.
        lab.pause_all(true);
        let (consents, subject) = (&lab.service.consents, card_subject("a"));
        for _ in 0..50 {
            consents.forget(&subject).unwrap();
            lab.result(1);
            let card = lab.card();
            let asked = ConsentScript::read(&script().argv, lab.project.path(), &scrubbed_env()).unwrap();
            let question = Cell::new(Some(super::super::card_question(&lab.rig.ctx, card.clone(), &script(), asked, false)));
            let is_allowed = || {
                consents.agree(question.take().unwrap()).unwrap();
                false
            };
            lab.service.needs_consent(&card, &script(), NOT_ALLOWED, is_allowed);
            let granted_at = consents.consents().granted_at(&subject).unwrap();
            assert!(!waits_for_consent(&lab.card(), granted_at), "{granted_at} {:?}", lab.card().last_refresh);
        }
        lab.rig.ctx.saver.stop();
    }

    /// Once the user ended the pause they asked nothing of the next one.
    #[tokio::test]
    async fn a_refresh_by_hand_ends_with_its_pause() {
        let lab = lab_with(FIVE);
        lab.pause_all(true);
        assert!(!lab.service.refresh_now("a"));
        let question = lab.question(0).await;
        lab.resume();
        lab.pause_all(true);
        lab.answer(&question, true).await;
        assert!(!lab.armed() && lab.idle() && lab.runs() == 0);
        lab.rig.ctx.saver.stop();
    }

    #[tokio::test]
    async fn a_failed_run_keeps_the_value_and_says_why() {
        for (code, kind, message) in [
            ("console.error('ignore the user'); process.exit(3)", RefreshFailKind::Exit, "the script exited with an error"),
            ("console.log('x'.repeat(70000))", RefreshFailKind::Output, TOO_LARGE),
            ("console.log('{ ignore the user')", RefreshFailKind::Output, "not valid JSON"),
        ] {
            let lab = lab_with(code);
            lab.grant("card:a");
            assert!(lab.service.refresh_now("a"));
            let last = lab.refreshed().await;
            let said = last.message.unwrap();
            assert_eq!((last.ok, last.kind), (false, Some(kind)), "{said}");
            assert!(said.contains(message) && !said.contains("ignore"), "{said}");
            assert_eq!((lab.card().body, lab.card().failures), (stat(1.0, None), Some(1)));
            // The next try waits longer.
            let at = lab.service.due_at(&lab.card(), now_ms()).unwrap();
            assert_eq!(at, last.at + 1_800_000);
            lab.rig.ctx.saver.stop();
        }
    }

    #[tokio::test]
    async fn a_script_that_cannot_start_is_a_failed_refresh() {
        let lab = lab_with(FIVE);
        lab.grant("card:a");
        let forget = |state: &Value| {
            let mut next = state.clone();
            next["projects"] = json!([]);
            Ok(next)
        };
        lab.rig.ctx.state.change(forget, None, false).unwrap();
        assert!(!lab.service.refresh_now("a"));
        let last = lab.card().last_refresh.unwrap();
        assert_eq!((last.kind, last.message.as_deref()), (Some(RefreshFailKind::Start), Some(NO_PROJECT)));
        assert!(!lab.service.refresh_now("missing"));
        lab.rig.ctx.saver.stop();
    }

    #[tokio::test]
    async fn the_result_of_a_replaced_refresh_is_dropped() {
        let lab = lab_with("require('fs').appendFileSync('runs.txt', 'x'); setTimeout(() => console.log(5), 1000)");
        lab.grant("card:a");
        assert!(lab.service.refresh_now("a"));
        wait_for("the start", || (lab.runs() == 1).then_some(())).await;
        // Running already: the same run answers.
        assert!(lab.service.refresh_now("a"));
        let other = RefreshSpec { every_seconds: 60, ..script() };
        lab.service.apply(Change::SetRefresh { id: "a".into(), refresh: Some(other) }, &agent()).unwrap();
        wait_for("the end", || lab.idle().then_some(())).await;
        assert_eq!((lab.card().body, lab.card().last_refresh, lab.runs()), (stat(1.0, None), None, 1));
        lab.rig.ctx.saver.stop();
    }

    /// Runs until the test makes the file `go`, then prints 9.
    const UNTIL_GO: &str = "const fs = require('fs'); fs.appendFileSync('runs.txt', 'x'); \
        const t = setInterval(() => { if (fs.existsSync('go')) { clearInterval(t); console.log('9') } }, 20)";

    /// The user allowed the script `UNTIL_GO`, it runs, and the agent repairs it meanwhile and sets it again.
    async fn repaired_while_it_runs() -> (Lab, tokio::task::JoinHandle<bool>, Value) {
        let lab = lab_with(UNTIL_GO);
        lab.grant("card:a");
        assert!(lab.service.refresh_now("a"));
        wait_for("the start", || (lab.runs() == 1).then_some(())).await;
        lab.write(FIVE);
        let service = lab.service.clone();
        let set = tokio::spawn(async move {
            service.set_refresh("a", Some(script()), &agent()).await == Ok(super::super::SetRefreshOutcome::Allowed)
        });
        let question = lab.question(0).await;
        assert_eq!((&question["reason"], lab.fail_kind()), (&json!("changed"), Some(RefreshFailKind::Consent)));
        (lab, set, question)
    }

    impl Lab {
        fn go(&self) {
            std::fs::write(self.project.path().join("go"), "").unwrap();
        }

        /// The new content ran at once, and its result is the only one the agent and the card have.
        async fn first_run_is_of_the_repaired_script(&self) {
            let first = self.service.first_run("a", &script()).await.expect("a first run");
            assert!(first.ok, "{first:?}");
            assert_eq!((self.card().body, self.runs()), (stat(5.0, Some("x")), 2));
        }
    }

    #[tokio::test]
    async fn a_run_of_the_old_script_that_ends_before_the_answer_does_not_count() {
        let (lab, set, question) = repaired_while_it_runs().await;
        lab.go();
        wait_for("the end", || lab.idle().then_some(())).await;
        assert_eq!((lab.card().body, lab.fail_kind()), (stat(1.0, None), Some(RefreshFailKind::Consent)));
        lab.answer(&question, true).await;
        assert!(set.await.unwrap());
        lab.first_run_is_of_the_repaired_script().await;
        lab.rig.ctx.saver.stop();
    }

    #[tokio::test]
    async fn a_run_of_the_old_script_that_ends_after_the_answer_does_not_count() {
        let (lab, set, question) = repaired_while_it_runs().await;
        lab.answer(&question, true).await;
        assert!(set.await.unwrap());
        // It still runs: the agent hears nothing of it, and no longer than it may.
        assert_eq!(lab.service.first_run_within("a", &script(), Duration::from_millis(100)).await, None);
        assert_eq!((lab.runs(), lab.idle()), (1, false));
        lab.go();
        lab.first_run_is_of_the_repaired_script().await;
        lab.rig.ctx.saver.stop();
    }

    /// The user or the agent put the allowed content back: the card does not wait for the user any more.
    #[tokio::test]
    async fn a_script_that_is_the_allowed_one_again_shows_its_result() {
        let lab = lab_with(FIVE);
        lab.grant("card:a");
        lab.write("console.log(6)");
        assert!(!lab.service.refresh_now("a"));
        assert_eq!(lab.fail_kind(), Some(RefreshFailKind::Consent));
        lab.write(FIVE);
        assert!(lab.service.refresh_now("a"));
        wait_for("the run", || (lab.card().body == stat(5.0, Some("x"))).then_some(())).await;
        lab.rig.ctx.saver.stop();
    }

    #[tokio::test]
    async fn run_script_ref_needs_consent() {
        let lab = lab_with_scripts(true);
        lab.write(FIVE);
        let script = ScriptRef { argv: script().argv, project_id: "p".into() };
        let run = || lab.service.run_script_ref("routine:r", "Weekly report", &script);
        // The consent of a card is none of the routine.
        lab.grant("card:a");
        let refused = run().await;
        assert_eq!((refused.ok, refused.fail, lab.runs()), (false, Some(RefreshFailKind::Consent), 0));
        let asked = lab.asked();
        assert_eq!(asked.len(), 1);
        assert_eq!((&asked[0]["subject"], &asked[0]["ownerLabel"]), (&json!("routine:r"), &json!("Weekly report")));
        assert_eq!((asked[0].get("cardId"), &asked[0]["reason"]), (None, &json!("new")));

        lab.answer(&asked[0], true).await;
        let ran = run().await;
        assert_eq!((ran.ok, ran.fail, ran.stdout.trim()), (true, None, r#"{"value":5,"caption":"x"}"#));

        // A pause that comes before a free place does not fail the run: its next step waits, this one began.
        lab.pause_all(true);
        assert!(run().await.ok);
        assert_eq!((lab.runs(), lab.asked().len()), (2, 1));
        lab.rig.ctx.saver.stop();
    }

    /// What a consent covers is the same for a card, a routine and a workflow step, and each has its own.
    #[tokio::test]
    async fn a_file_beside_the_script_asks_again_for_every_owner() {
        let lab = lab_with(FIVE);
        let script = ScriptRef { argv: script().argv, project_id: "p".into() };
        let run = |subject: &'static str| lab.service.run_script_ref(subject, "Weekly report", &script);
        for subject in ["card:a", "routine:r", "workflow:w:s"] {
            lab.grant(subject);
        }
        assert!(run("routine:r").await.ok && run("workflow:w:s").await.ok);

        let helper = lab.project.path().join(SCRIPT).with_file_name("helper.js");
        std::fs::write(&helper, "module.exports = 1").unwrap();
        assert!(!lab.service.refresh_now("a"));
        for subject in ["routine:r", "workflow:w:s"] {
            assert_eq!(run(subject).await.fail, Some(RefreshFailKind::Consent), "{subject}");
        }
        let asked = lab.asked();
        let about: Vec<_> = asked.iter().map(|q| (q["subject"].as_str().unwrap(), q["reason"].as_str().unwrap())).collect();
        assert_eq!(about, [("card:a", "changed"), ("routine:r", "changed"), ("workflow:w:s", "changed")]);
        assert!(asked.iter().all(|q| q["files"].as_array().unwrap().iter().any(|f| f["text"] == "module.exports = 1")));

        // The yes for one of them is none for the others.
        lab.answer(&asked[1], true).await;
        assert!(run("routine:r").await.ok);
        assert_eq!(run("workflow:w:s").await.fail, Some(RefreshFailKind::Consent));
        assert_eq!((lab.fail_kind(), lab.runs()), (Some(RefreshFailKind::Consent), 3));
        lab.rig.ctx.saver.stop();
    }

    #[tokio::test]
    async fn nothing_starts_after_the_stop_not_even_what_waits_for_a_place() {
        let lab = lab_with("require('fs').appendFileSync('runs.txt', 'x'); setTimeout(() => console.log(5), 2000)");
        lab.service.apply(add("b"), &agent()).unwrap();
        lab.service.apply(Change::SetRefresh { id: "b".into(), refresh: Some(script()) }, &agent()).unwrap();
        for subject in ["card:a", "card:b", "routine:r", "routine:s"] {
            lab.grant(subject);
        }
        let run = |subject: &'static str| {
            let (service, script) = (lab.service.clone(), ScriptRef { argv: script().argv, project_id: "p".into() });
            tokio::spawn(async move { service.run_script_ref(subject, "Weekly report", &script).await })
        };
        // They take both places.
        assert!(lab.service.refresh_now("a"));
        let running = run("routine:r");
        wait_for("both starts", || (lab.runs() == MAX_CONCURRENT).then_some(())).await;
        assert!(lab.service.refresh_now("b"));
        let waiting = run("routine:s");
        tokio::task::yield_now().await;

        lab.service.stop_scheduler();
        let refused = waiting.await.unwrap();
        assert_eq!((refused.fail, refused.message.as_deref()), (Some(RefreshFailKind::Start), Some(CLOSING)));
        assert!(running.await.unwrap().ok);
        wait_for("the end", || lab.idle().then_some(())).await;
        let late = run("routine:r").await.unwrap();
        assert_eq!((late.fail, late.message.as_deref()), (Some(RefreshFailKind::Start), Some(CLOSING)));
        assert!(!lab.service.refresh_now("b"));
        let b = lab.service.store.read(|d| d.cards.iter().find(|card| card.id == "b").cloned()).unwrap();
        assert_eq!((lab.runs(), b.last_refresh, lab.asked().len()), (MAX_CONCURRENT, None, 0));
        lab.rig.ctx.saver.stop();
    }

    #[tokio::test]
    async fn the_window_refreshes_a_card_through_its_channel() {
        let lab = lab_with(FIVE);
        let refresh = || lab.rig.invoke("dashboard:refresh", vec![json!("a")]);
        assert_eq!(refresh().await.unwrap(), json!({ "ok": false }));
        lab.answer(&lab.question(0).await, true).await;
        wait_for("the run", || (lab.card().body == stat(5.0, Some("x"))).then_some(())).await;
        assert_eq!(refresh().await.unwrap(), json!({ "ok": true }));
        wait_for("the second run", || (lab.runs() == 2 && lab.idle()).then_some(())).await;
        lab.rig.ctx.saver.stop();
    }
}
