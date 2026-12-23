//! `LedgerService`: the usage ledger as a running service. It owns one `ledger-worker` thread at below-normal priority
//! that does every write (observations, activity, live sessions, cell roles, checkpoints) in the order it was asked, and
//! runs transcript passes: a backfill on the first start (until `meta.backfill_done` is set) and a catch-up pass when a
//! report or a cost query finds the last pass too old. Nothing else starts a pass and nothing runs at idle: the worker
//! waits on its channel and only arms a deadline while a throttled change is pending.
//!
//! A pass lists the transcripts, skips files whose size and mtime equal their checkpoint, rescans a file that shrank from
//! the start, and hands the rest to 2 `ledger-scan` threads (also below normal) that pull from one queue and pause
//! `file_pause_ms` between files; the worker inserts and checkpoints each file as it comes back, so a quit in the middle
//! of a pass loses nothing and the next start goes on from the checkpoints.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet, VecDeque};
use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::thread::JoinHandle;
use std::time::{Duration, Instant, UNIX_EPOCH};

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use unimux_agents::context::usage::TranscriptUsageState;
use unimux_core::usage::{ObservationSource, TurnActivity, UsageObservation, UsageSink};

use crate::ledger::{BackfillStatus, Checkpoint, Ledger, LedgerError, LedgerStatus, SessionOwner};
use crate::plans::{AccountBilling, Billing, PlanInfo, PlanOverride, PlanTable, paid_for_period, resolve_plans};
use crate::pricing::PriceTable;
use crate::priority;
use crate::report::{CostQuery, ReportQuery, SessionCost, UsageReport};
use crate::scan::{
    BackfillRoots, ScanResult, Transcript, TranscriptKind, is_subagent_transcript, list_transcripts, scan_claude, scan_codex,
};

/// The `meta` key set when a backfill pass went through every file.
const BACKFILL_DONE: &str = "backfill_done";
/// Transcript files parsed at the same time.
const SCAN_THREADS: usize = 2;

/// What the service needs from the app. Every method may be called from the worker thread.
pub trait LedgerDeps: Send + Sync + 'static {
    /// The CLI homes to read transcripts from, asked at the start of each pass.
    fn roots(&self) -> BackfillRoots;
    /// The signed-in accounts and how they pay.
    fn accounts(&self) -> Vec<AccountBilling>;
    /// `settings.usagePlans`.
    fn plan_overrides(&self) -> BTreeMap<String, PlanOverride>;
    /// The project whose folder holds `cwd`.
    fn project_of(&self, cwd: &str) -> Option<String>;
    /// `(id, path)` of the projects `project_of` knows. A pass that finds a new one reads the history again for it.
    fn projects(&self) -> Vec<(String, String)>;
    /// The shown name of a project.
    fn project_label(&self, project_id: &str) -> Option<String>;
    /// The ledger day (`YYYY-MM-DD`) of a Unix time in ms.
    fn day_of(&self, ms: i64) -> String;
    /// Called with the collected change at most once per `LedgerTuning::throttle_ms` (`ledger:changed`).
    fn changed(&self, change: LedgerChange);
    /// Unix time in ms.
    fn now_ms(&self) -> i64;
}

/// `ledger:changed`: the sessions and threads whose records changed since the last change. Both lists empty: everything
/// changed (the ledger was reset).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LedgerChange {
    pub at: i64,
    pub session_ids: Vec<String>,
    pub thread_ids: Vec<String>,
}

/// Timings of the service (tests shorten them).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LedgerTuning {
    /// At most one `changed` call per this many ms.
    pub throttle_ms: i64,
    /// How long a report stays cached when nothing changes.
    pub report_ttl_ms: i64,
    /// A report queues a catch-up pass when the last pass is older than this.
    pub report_catch_up_ms: i64,
    /// A cost query queues a catch-up pass when the last pass is older than this.
    pub costs_catch_up_ms: i64,
    /// Pause of a scan thread between two files.
    pub file_pause_ms: u64,
}

impl Default for LedgerTuning {
    fn default() -> Self {
        LedgerTuning {
            throttle_ms: 15_000,
            report_ttl_ms: 60_000,
            report_catch_up_ms: 60_000,
            costs_catch_up_ms: 600_000,
            file_pause_ms: 5,
        }
    }
}

/// Transcript bytes read by this service since it started.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct ScanStats {
    pub files_read: u64,
    pub bytes_read: u64,
}

fn millis(ms: i64) -> Duration {
    Duration::from_millis(u64::try_from(ms).unwrap_or(0))
}

/// The modification time a checkpoint keeps, in Unix ms (0 when the system has none).
pub fn mtime_ms(meta: &std::fs::Metadata) -> i64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX))
        .unwrap_or(0)
}

fn add_usd(a: Option<f64>, b: Option<f64>) -> Option<f64> {
    match (a, b) {
        (Some(a), Some(b)) => Some(a + b),
        (a, None) => a,
        (None, b) => b,
    }
}

/// One file a pass reads.
struct Job {
    transcript: Transcript,
    size: u64,
    mtime_ms: i64,
    from: u64,
    state: TranscriptUsageState,
}

enum Cmd {
    Observe(Vec<UsageObservation>),
    Activity(TurnActivity),
    ClaimLive(String, String, i64),
    ReleaseLive(String, i64),
    NoteCell(String, Option<String>),
    Pass,
    Reset(Sender<Result<(), LedgerError>>),
    Scanned { generation: u64, job: Job, result: ScanResult },
    Stop,
}

#[derive(Default)]
struct ScanCounters {
    files_read: AtomicU64,
    bytes_read: AtomicU64,
}

/// A ledger report as the SQL gave it, with the days that have data (for the paid amount).
struct CachedReport {
    at: Instant,
    version: u64,
    report: UsageReport,
    days_with_data: u32,
}

struct Inner {
    ledger: Ledger,
    deps: Arc<dyn LedgerDeps>,
    tuning: LedgerTuning,
    counters: Arc<ScanCounters>,
    /// Bumped on every change to the data; a cached report of an older version is not used.
    version: AtomicU64,
    cache: Mutex<HashMap<String, CachedReport>>,
    /// When the last pass was asked for (`None`: not since the start).
    last_pass: Mutex<Option<Instant>>,
    #[cfg(test)]
    queries: AtomicU64,
}

/// The usage ledger service (contract 4.7). Implements `UsageSink`; cheap to call from any thread.
pub struct LedgerService {
    inner: Arc<Inner>,
    tx: Sender<Cmd>,
    worker: Mutex<Option<JoinHandle<()>>>,
    stopped: AtomicBool,
}

/// A ledger that lives in memory only, for when the file cannot be opened at all (no access, a locked or full disk):
/// the app keeps working and the next start tries the file again.
fn memory_ledger(day_of: Arc<dyn Fn(i64) -> String + Send + Sync>) -> Ledger {
    static N: AtomicU64 = AtomicU64::new(0);
    let uri = format!("file:unimux-ledger-{}-{}?mode=memory&cache=shared", std::process::id(), N.fetch_add(1, Ordering::Relaxed));
    match Ledger::open_with_days(Path::new(&uri), day_of) {
        Ok(l) => l,
        Err(e) => panic!("the usage ledger cannot open even in memory: {e}"),
    }
}

impl LedgerService {
    /// Opens `<data_dir>/usage/ledger.sqlite`, starts the worker and returns at once; the first pass (when the
    /// backfill is not done yet) runs on the worker.
    pub fn start(data_dir: &Path, deps: Arc<dyn LedgerDeps>) -> Arc<LedgerService> {
        LedgerService::start_with(data_dir, deps, LedgerTuning::default())
    }

    pub fn start_with(data_dir: &Path, deps: Arc<dyn LedgerDeps>, tuning: LedgerTuning) -> Arc<LedgerService> {
        let day_deps = deps.clone();
        let day_of: Arc<dyn Fn(i64) -> String + Send + Sync> = Arc::new(move |ms| day_deps.day_of(ms));
        let path = data_dir.join("usage").join("ledger.sqlite");
        let ledger = Ledger::open_with_days(&path, day_of.clone()).unwrap_or_else(|_| memory_ledger(day_of));
        let inner = Arc::new(Inner {
            ledger,
            deps,
            tuning,
            counters: Arc::new(ScanCounters::default()),
            version: AtomicU64::new(0),
            cache: Mutex::new(HashMap::new()),
            last_pass: Mutex::new(None),
            #[cfg(test)]
            queries: AtomicU64::new(0),
        });
        let (tx, rx) = mpsc::channel();
        let worker = {
            let inner = inner.clone();
            let tx = tx.clone();
            std::thread::Builder::new()
                .name("ledger-worker".to_string())
                .spawn(move || {
                    let _ = priority::lower_current_thread_priority();
                    Worker::new(inner, tx).run(rx);
                })
                .ok()
        };
        Arc::new(LedgerService { inner, tx, worker: Mutex::new(worker), stopped: AtomicBool::new(false) })
    }

    pub fn ledger(&self) -> &Ledger {
        &self.inner.ledger
    }

    fn send(&self, cmd: Cmd) {
        let _ = self.tx.send(cmd);
    }

    /// Queues a pass when the last one was asked for more than `max_age_ms` ago (or not at all since the start).
    fn catch_up_after(&self, max_age_ms: i64) {
        let mut last = self.inner.last_pass.lock();
        if last.is_some_and(|t| t.elapsed() < millis(max_age_ms)) {
            return;
        }
        *last = Some(Instant::now());
        drop(last);
        self.send(Cmd::Pass);
    }

    /// Queues a transcript pass now.
    pub fn catch_up(&self) {
        *self.inner.last_pass.lock() = Some(Instant::now());
        self.send(Cmd::Pass);
    }

    /// The usage report of the period ending today, with paid, saved, value per dollar and labels filled. The SQL part
    /// is cached per query for `report_ttl_ms` and dropped on every change; the money comes from the current plans.
    pub fn report(&self, q: &ReportQuery) -> Result<UsageReport, LedgerError> {
        self.catch_up_after(self.inner.tuning.report_catch_up_ms);
        let deps = &self.inner.deps;
        let today = deps.day_of(deps.now_ms());
        let key = format!("{today}|{}", serde_json::to_string(q).unwrap_or_default());
        let version = self.inner.version.load(Ordering::SeqCst);
        let cached = self.inner.cache.lock().get(&key).and_then(|c| {
            (c.version == version && c.at.elapsed() < millis(self.inner.tuning.report_ttl_ms))
                .then(|| (c.report.clone(), c.days_with_data))
        });
        let (mut report, days_with_data) = match cached {
            Some(hit) => hit,
            None => {
                #[cfg(test)]
                self.inner.queries.fetch_add(1, Ordering::SeqCst);
                let report = self.inner.ledger.report(q, &today)?;
                let providers = q.providers.as_deref().filter(|l| !l.is_empty());
                let days_with_data = self.inner.ledger.days_with_data(&report.from_day, &report.to_day, providers);
                self.inner
                    .cache
                    .lock()
                    .insert(key, CachedReport { at: Instant::now(), version, report: report.clone(), days_with_data });
                (report, days_with_data)
            }
        };
        self.fill(&mut report, q, days_with_data);
        Ok(report)
    }

    /// Labels and money of a report.
    fn fill(&self, r: &mut UsageReport, q: &ReportQuery, days_with_data: u32) {
        let deps = &self.inner.deps;
        let accounts = deps.accounts();
        let plans = resolve_plans(&accounts, &deps.plan_overrides(), PlanTable::embedded());
        for row in &mut r.by_project {
            if row.key != "none"
                && let Some(label) = deps.project_label(&row.key)
            {
                row.label = label;
            }
        }
        for row in &mut r.by_account {
            if let Some(a) = accounts.iter().find(|a| a.account_key == row.key) {
                row.label = a.label.clone();
            }
        }
        let t = &mut r.totals;
        (t.paid_usd, t.saved_usd, t.value_per_dollar) = (None, None, None);
        if q.project_id.is_some() || q.agent_ref.is_some() {
            return;
        }
        let providers = q.providers.as_deref().filter(|l| !l.is_empty());
        let wanted = |p: &str| providers.is_none_or(|l| l.iter().any(|x| x == p));
        // A plan without a known price is not free: its provider is left out of what is paid and of what it is worth alike.
        let counted = || plans.iter().filter(|p| p.counted && wanted(&p.provider));
        let unknown: BTreeSet<&str> = counted().filter(|p| p.monthly_usd.is_none()).map(|p| p.provider.as_str()).collect();
        let covered: BTreeSet<&str> = counted().map(|p| p.provider.as_str()).filter(|p| !unknown.contains(p)).collect();
        r.unknown_plans = unknown.iter().map(|p| p.to_string()).collect();
        let paid_for: Vec<String> = covered.iter().map(|p| p.to_string()).collect();
        let paid = paid_for_period(&plans, &accounts, Some(&paid_for), days_with_data, true);
        let api_key_accounts: BTreeSet<&str> = accounts
            .iter()
            .filter(|a| a.billing == Billing::ApiKey && covered.contains(a.provider.as_str()))
            .map(|a| a.account_key.as_str())
            .collect();
        let mut value = None;
        for row in r.by_provider.iter().filter(|row| covered.contains(row.key.as_str())) {
            value = add_usd(value, row.usd);
        }
        for row in r.by_account.iter().filter(|row| api_key_accounts.contains(row.key.as_str())) {
            if let (Some(v), Some(u)) = (value, row.usd) {
                value = Some(v - u);
            }
        }
        t.paid_usd = paid;
        if let (Some(value), Some(paid)) = (value, paid) {
            t.saved_usd = Some(value - paid);
            t.value_per_dollar = (paid > 0.0).then(|| value / paid);
        }
    }

    /// The cost of each asked session and thread; queues a catch-up pass when the last one is older than
    /// `costs_catch_up_ms`.
    pub fn costs(&self, q: &CostQuery) -> Result<BTreeMap<String, SessionCost>, LedgerError> {
        self.catch_up_after(self.inner.tuning.costs_catch_up_ms);
        self.inner.ledger.costs(q)
    }

    /// The plan of every signed-in account.
    pub fn plans(&self) -> Vec<PlanInfo> {
        let deps = &self.inner.deps;
        resolve_plans(&deps.accounts(), &deps.plan_overrides(), PlanTable::embedded())
    }

    pub fn status(&self) -> LedgerStatus {
        self.inner.ledger.status()
    }

    /// Clears the ledger, then reads the history again (a new backfill pass).
    pub fn reset(&self) -> Result<(), LedgerError> {
        let (reply, answer) = mpsc::channel();
        if self.tx.send(Cmd::Reset(reply)).is_ok()
            && let Ok(result) = answer.recv()
        {
            return result;
        }
        // The worker is gone (stopped): clear here; the next start reads the history again.
        self.inner.ledger.reset()
    }

    /// Marks a session as fed live from `from_ms` on (its transcript lines from then on are skipped).
    pub fn claim_live(&self, session_id: &str, thread_id: &str, from_ms: i64) {
        self.send(Cmd::ClaimLive(session_id.to_string(), thread_id.to_string(), from_ms));
    }

    pub fn release_live(&self, session_id: &str, to_ms: i64) {
        self.send(Cmd::ReleaseLive(session_id.to_string(), to_ms));
    }

    pub fn note_cell(&self, cell_id: &str, team_role: Option<&str>) {
        self.send(Cmd::NoteCell(cell_id.to_string(), team_role.map(str::to_string)));
    }

    /// Stops the worker: a running pass ends after the files in flight are written. Returns when the worker is done.
    pub fn stop(&self) {
        if self.stopped.swap(true, Ordering::SeqCst) {
            return;
        }
        self.send(Cmd::Stop);
        let handle = self.worker.lock().take();
        if let Some(h) = handle
            && h.thread().id() != std::thread::current().id()
        {
            let _ = h.join();
        }
    }

    pub fn stats(&self) -> ScanStats {
        let c = &self.inner.counters;
        ScanStats { files_read: c.files_read.load(Ordering::SeqCst), bytes_read: c.bytes_read.load(Ordering::SeqCst) }
    }

    /// Report queries run (cache misses).
    #[cfg(test)]
    pub(crate) fn query_count(&self) -> u64 {
        self.inner.queries.load(Ordering::SeqCst)
    }
}

impl Drop for LedgerService {
    fn drop(&mut self) {
        self.stop();
    }
}

impl UsageSink for LedgerService {
    fn observe(&self, batch: Vec<UsageObservation>) {
        if !batch.is_empty() {
            self.send(Cmd::Observe(batch));
        }
    }

    fn activity(&self, activity: TurnActivity) {
        self.send(Cmd::Activity(activity));
    }
}

/// The running pass.
struct Pass {
    generation: u64,
    queue: Arc<Mutex<VecDeque<Job>>>,
    /// Files queued or in flight whose result has not come back.
    remaining: usize,
    status: BackfillStatus,
    threads: Vec<JoinHandle<()>>,
    /// Ended early by a stop: the backfill is not done.
    cut: bool,
    /// Reads everything again for a new project: records change without new ones coming in.
    again: bool,
    /// The sessions a thread ran, whose subagents are credited to it.
    thread_sessions: HashSet<String>,
}

/// The changes collected for the next `changed` call.
#[derive(Default)]
struct Changes {
    session_ids: BTreeSet<String>,
    thread_ids: BTreeSet<String>,
    /// The ledger was reset since the last call: the next one goes out without ids, whatever else was collected.
    all: bool,
    last_post: Option<Instant>,
    /// When the trailing call is due (only while something is collected).
    due: Option<Instant>,
}

struct Worker {
    inner: Arc<Inner>,
    tx: Sender<Cmd>,
    pass: Option<Pass>,
    generation: u64,
    stopping: bool,
    changes: Changes,
    /// A pass was asked for while one ran, which may have gone past what is new.
    pass_wanted: bool,
}

impl Worker {
    fn new(inner: Arc<Inner>, tx: Sender<Cmd>) -> Worker {
        Worker { inner, tx, pass: None, generation: 0, stopping: false, changes: Changes::default(), pass_wanted: false }
    }

    fn run(mut self, rx: Receiver<Cmd>) {
        // Usage from before this version knew the model's price.
        if self.inner.ledger.price_unpriced(PriceTable::embedded()).is_ok_and(|priced| priced > 0) {
            self.changes.all = true;
            self.note_change(std::iter::empty(), std::iter::empty());
        }
        if self.inner.ledger.meta(BACKFILL_DONE).is_none() {
            *self.inner.last_pass.lock() = Some(Instant::now());
            self.start_pass();
        }
        loop {
            if self.stopping && self.pass.is_none() {
                break;
            }
            let cmd = match self.changes.due {
                Some(due) => match rx.recv_timeout(due.saturating_duration_since(Instant::now())) {
                    Ok(cmd) => Some(cmd),
                    Err(RecvTimeoutError::Timeout) => None,
                    Err(RecvTimeoutError::Disconnected) => break,
                },
                None => match rx.recv() {
                    Ok(cmd) => Some(cmd),
                    Err(_) => break,
                },
            };
            if let Some(cmd) = cmd {
                self.handle(cmd);
            }
            if self.changes.due.is_some_and(|due| Instant::now() >= due) {
                self.post();
            }
        }
        if let Some(pass) = self.pass.take() {
            for t in pass.threads {
                let _ = t.join();
            }
        }
    }

    fn handle(&mut self, cmd: Cmd) {
        let inner = self.inner.clone();
        let ledger = &inner.ledger;
        match cmd {
            Cmd::Observe(batch) => {
                let batch = self.prepare(batch);
                self.write(&batch);
            }
            Cmd::Activity(a) => {
                if ledger.record_activity(&a).is_ok() {
                    self.note_change(std::iter::empty(), std::iter::once(a.thread_id));
                }
            }
            Cmd::ClaimLive(session, thread, from) => {
                let _ = ledger.claim_live(&session, &thread, from);
            }
            Cmd::ReleaseLive(session, to) => {
                let _ = ledger.release_live(&session, to);
            }
            Cmd::NoteCell(cell, role) => {
                if ledger.note_cell(&cell, role.as_deref()).is_ok() {
                    self.inner.version.fetch_add(1, Ordering::SeqCst);
                }
            }
            Cmd::Pass => {
                self.pass_wanted = self.pass.is_some();
                self.start_pass();
            }
            Cmd::Reset(reply) => {
                self.abandon_pass();
                let result = ledger.reset();
                ledger.set_backfill(BackfillStatus::default());
                if result.is_ok() {
                    self.changes.all = true;
                    self.note_change(std::iter::empty(), std::iter::empty());
                }
                let ok = result.is_ok();
                let _ = reply.send(result);
                if ok {
                    *self.inner.last_pass.lock() = Some(Instant::now());
                    self.start_pass();
                }
            }
            Cmd::Scanned { generation, job, result } => self.scanned(generation, job, result),
            Cmd::Stop => {
                self.stopping = true;
                if let Some(pass) = &mut self.pass {
                    let drained = pass.queue.lock().drain(..).count();
                    pass.remaining -= drained;
                    pass.cut = true;
                    if pass.remaining == 0 {
                        self.finish_pass();
                    }
                }
            }
        }
    }

    /// Fills a missing project from the folder and drops transcript lines of sessions that are fed live at their time.
    fn prepare(&self, batch: Vec<UsageObservation>) -> Vec<UsageObservation> {
        let ledger = &self.inner.ledger;
        // A batch is mostly one conversation, in one folder.
        let mut projects: HashMap<String, Option<String>> = HashMap::new();
        batch
            .into_iter()
            .filter(|o| {
                let transcript = matches!(o.source, ObservationSource::ClaudeTranscript | ObservationSource::CodexTranscript);
                !(transcript && o.session_id.as_deref().is_some_and(|s| ledger.is_live_at(s, o.occurred_at_ms)))
            })
            .map(|mut o| {
                if o.project_id.is_none()
                    && let Some(cwd) = o.cwd.as_deref()
                {
                    o.project_id = match projects.get(cwd) {
                        Some(known) => known.clone(),
                        None => projects.entry(cwd.to_string()).or_insert(self.inner.deps.project_of(cwd)).clone(),
                    };
                }
                o
            })
            .collect()
    }

    /// Inserts a prepared batch; true when it was written (or was empty).
    fn write(&mut self, batch: &[UsageObservation]) -> bool {
        if batch.is_empty() {
            return true;
        }
        match self.inner.ledger.insert(batch, PriceTable::embedded()) {
            Ok(added) => {
                if added > 0 {
                    self.note_change(
                        batch.iter().filter_map(|o| o.session_id.clone()),
                        batch.iter().filter_map(|o| o.thread_id.clone()),
                    );
                }
                true
            }
            Err(_) => false,
        }
    }

    /// Drops cached reports and collects ids for the next `changed` call: at once when the last call is older than the
    /// throttle, else when it is due.
    fn note_change(&mut self, sessions: impl Iterator<Item = String>, threads: impl Iterator<Item = String>) {
        self.inner.version.fetch_add(1, Ordering::SeqCst);
        self.inner.cache.lock().clear();
        self.changes.session_ids.extend(sessions);
        self.changes.thread_ids.extend(threads);
        let throttle = millis(self.inner.tuning.throttle_ms);
        match self.changes.last_post {
            Some(last) if last.elapsed() < throttle => {
                self.changes.due.get_or_insert(last + throttle);
            }
            _ => self.post(),
        }
    }

    fn post(&mut self) {
        if std::mem::take(&mut self.changes.all) {
            self.changes.session_ids.clear();
            self.changes.thread_ids.clear();
        }
        let change = LedgerChange {
            at: self.inner.deps.now_ms(),
            session_ids: std::mem::take(&mut self.changes.session_ids).into_iter().collect(),
            thread_ids: std::mem::take(&mut self.changes.thread_ids).into_iter().collect(),
        };
        self.changes.last_post = Some(Instant::now());
        self.changes.due = None;
        self.inner.deps.changed(change);
    }

    fn start_pass(&mut self) {
        let ledger = &self.inner.ledger;
        if self.pass.is_some() || self.stopping || ledger.read_only() {
            return;
        }
        ledger.set_backfill(BackfillStatus { running: true, files_done: 0, files_total: 0 });
        let again = ledger.note_projects(&self.inner.deps.projects()).unwrap_or(false);
        let listed = list_transcripts(&self.inner.deps.roots());
        let mut jobs = VecDeque::new();
        let mut unchanged = 0u64;
        for transcript in listed.iter().cloned() {
            let Ok(meta) = std::fs::metadata(&transcript.path) else {
                unchanged += 1;
                continue;
            };
            let (size, mtime) = (meta.len(), mtime_ms(&meta));
            let checkpoint = ledger.checkpoint(&transcript.path);
            let (from, state) = match checkpoint {
                Some(c) if c.size == size && c.mtime_ms == mtime => {
                    unchanged += 1;
                    continue;
                }
                // A file that shrank was rewritten: read it again from the start (record ids keep it counted once).
                Some(c) if size >= c.size && c.offset <= size => {
                    (c.offset, c.state_json.as_deref().and_then(|s| serde_json::from_str(s).ok()).unwrap_or_default())
                }
                _ => (0, TranscriptUsageState::default()),
            };
            jobs.push_back(Job { transcript, size, mtime_ms: mtime, from, state });
        }
        let status = BackfillStatus { running: true, files_done: unchanged, files_total: listed.len() as u64 };
        ledger.set_backfill(status);
        self.generation += 1;
        let thread_sessions = if jobs.is_empty() { HashSet::new() } else { ledger.thread_sessions().unwrap_or_default() };
        let threads_wanted = SCAN_THREADS.min(jobs.len());
        let remaining = jobs.len();
        let queue = Arc::new(Mutex::new(jobs));
        let mut threads = Vec::new();
        for _ in 0..threads_wanted {
            let (queue, tx, counters) = (queue.clone(), self.tx.clone(), self.inner.counters.clone());
            let (generation, pause) = (self.generation, Duration::from_millis(self.inner.tuning.file_pause_ms));
            if let Ok(t) = std::thread::Builder::new()
                .name("ledger-scan".to_string())
                .spawn(move || scan_files(&queue, &tx, &counters, generation, pause))
            {
                threads.push(t);
            }
        }
        if threads.is_empty() {
            // Nothing to read (or no thread could start): the pass is over.
            queue.lock().clear();
            let (generation, cut) = (self.generation, remaining > 0);
            self.pass = Some(Pass { generation, queue, remaining: 0, status, threads, cut, again, thread_sessions });
            self.finish_pass();
            return;
        }
        self.pass =
            Some(Pass { generation: self.generation, queue, remaining, status, threads, cut: false, again, thread_sessions });
    }

    fn scanned(&mut self, generation: u64, job: Job, mut result: ScanResult) {
        let Some(pass) = self.pass.as_ref().filter(|p| p.generation == generation) else {
            return; // a pass abandoned by a reset
        };
        if job.transcript.kind == TranscriptKind::Claude && is_subagent_transcript(&job.transcript.path) {
            self.credit_subagent(&pass.thread_sessions, &mut result.observations);
        }
        let batch = self.prepare(result.observations);
        if self.write(&batch) {
            let _ = self.inner.ledger.set_checkpoint(&Checkpoint {
                file: job.transcript.path.clone(),
                size: job.size,
                mtime_ms: job.mtime_ms,
                offset: result.next_offset,
                last_record: result.last_record,
                state_json: serde_json::to_string(&result.state).ok(),
            });
        }
        let Some(pass) = &mut self.pass else { return };
        pass.remaining = pass.remaining.saturating_sub(1);
        pass.status.files_done += 1;
        self.inner.ledger.set_backfill(pass.status);
        if pass.remaining == 0 {
            self.finish_pass();
            if std::mem::take(&mut self.pass_wanted) {
                self.start_pass();
            }
        }
    }

    /// A subagent may go on in the background after the turn that started it, when nobody reads its transcript for the
    /// thread any more: its calls belong to the thread that ran the session last before them.
    fn credit_subagent(&self, thread_sessions: &HashSet<String>, calls: &mut [UsageObservation]) {
        let mut owners: HashMap<String, Vec<SessionOwner>> = HashMap::new();
        for o in calls.iter_mut().filter(|o| o.thread_id.is_none()) {
            let Some(session) = o.session_id.clone().filter(|s| thread_sessions.contains(s)) else { continue };
            let ledger = &self.inner.ledger;
            let owners = owners.entry(session).or_insert_with_key(|s| ledger.session_owners(s).unwrap_or_default());
            let before = owners.partition_point(|owner| owner.at_ms <= o.occurred_at_ms);
            if let Some(owner) = before.checked_sub(1).map(|i| &owners[i]) {
                o.thread_id = owner.thread_id.clone();
                o.agent_id = owner.agent_id.clone();
            }
        }
    }

    fn finish_pass(&mut self) {
        let Some(pass) = self.pass.take() else { return };
        for t in pass.threads {
            let _ = t.join();
        }
        let ledger = &self.inner.ledger;
        ledger.set_backfill(BackfillStatus { running: false, ..pass.status });
        if !pass.cut {
            let _ = ledger.set_meta(BACKFILL_DONE, Some(&self.inner.deps.now_ms().to_string()));
        }
        if pass.again {
            self.changes.all = true;
            self.note_change(std::iter::empty(), std::iter::empty());
        }
    }

    /// Drops the running pass without waiting: its queue is emptied and the results still in flight are ignored.
    fn abandon_pass(&mut self) {
        if let Some(pass) = self.pass.take() {
            pass.queue.lock().clear();
        }
    }
}

/// A `ledger-scan` thread: reads queued files until the queue is empty, pausing between files.
fn scan_files(queue: &Mutex<VecDeque<Job>>, tx: &Sender<Cmd>, counters: &ScanCounters, generation: u64, pause: Duration) {
    let _ = priority::lower_current_thread_priority();
    let mut first = true;
    loop {
        if !first {
            std::thread::sleep(pause);
        }
        first = false;
        let Some(job) = queue.lock().pop_front() else { break };
        let result = match job.transcript.kind {
            TranscriptKind::Claude => scan_claude(&job.transcript.path, job.from),
            TranscriptKind::Codex => scan_codex(&job.transcript.path, job.from, &job.state),
        };
        counters.files_read.fetch_add(1, Ordering::SeqCst);
        counters.bytes_read.fetch_add(result.next_offset.saturating_sub(job.from), Ordering::SeqCst);
        if tx.send(Cmd::Scanned { generation, job, result }).is_err() {
            break;
        }
    }
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;
    use std::path::{Path, PathBuf};
    use std::sync::Arc;
    use std::time::{Duration, Instant};

    use parking_lot::Mutex;
    use unimux_core::usage::{ObservationSource, TokenCounts, UsageObservation};

    use super::*;
    use crate::days;
    use crate::ledger::Ledger;
    use crate::plans::{AccountBilling, Billing, PlanOverride};
    use crate::pricing::PriceTable;
    use crate::priority;
    use crate::report::ReportQuery;
    use crate::scan::BackfillRoots;

    const P1_CWD: &str = "D:\\work\\p1";

    /// 2026-12-21 12:00 UTC.
    fn noon_today() -> i64 {
        days::parse_day("2026-12-21").unwrap() * 86_400_000 + 43_200_000
    }

    struct FakeDeps {
        roots: BackfillRoots,
        accounts: Mutex<Vec<AccountBilling>>,
        clock: Mutex<i64>,
        changes: Mutex<Vec<LedgerChange>>,
        projects: Mutex<Vec<(String, String)>>,
    }

    impl LedgerDeps for FakeDeps {
        fn roots(&self) -> BackfillRoots {
            self.roots.clone()
        }
        fn accounts(&self) -> Vec<AccountBilling> {
            self.accounts.lock().clone()
        }
        fn plan_overrides(&self) -> BTreeMap<String, PlanOverride> {
            BTreeMap::new()
        }
        fn project_of(&self, cwd: &str) -> Option<String> {
            self.projects.lock().iter().find(|(_, path)| path == cwd).map(|(id, _)| id.clone())
        }
        fn projects(&self) -> Vec<(String, String)> {
            self.projects.lock().clone()
        }
        fn project_label(&self, project_id: &str) -> Option<String> {
            Some(format!("Project {project_id}"))
        }
        fn day_of(&self, ms: i64) -> String {
            days::utc_day(ms)
        }
        fn changed(&self, change: LedgerChange) {
            self.changes.lock().push(change);
        }
        fn now_ms(&self) -> i64 {
            *self.clock.lock()
        }
    }

    struct World {
        dir: tempfile::TempDir,
        data: PathBuf,
        deps: Arc<FakeDeps>,
    }

    impl World {
        fn empty() -> World {
            let dir = tempfile::tempdir().unwrap();
            let roots =
                BackfillRoots { claude: vec![dir.path().join("home/claude")], codex: vec![dir.path().join("home/codex")] };
            let deps = Arc::new(FakeDeps {
                roots,
                accounts: Mutex::new(Vec::new()),
                clock: Mutex::new(noon_today()),
                changes: Mutex::new(Vec::new()),
                projects: Mutex::new(vec![("p1".to_string(), P1_CWD.to_string())]),
            });
            let data = dir.path().join("data");
            World { dir, data, deps }
        }

        /// `n` Claude transcripts with 3 usage lines each.
        fn with_transcripts(n: usize) -> World {
            let w = World::empty();
            let folder = w.dir.path().join("home/claude/projects/p");
            std::fs::create_dir_all(&folder).unwrap();
            for i in 0..n {
                let text: String = (0..3)
                    .map(|j| {
                        format!(
                            "{{\"type\":\"assistant\",\"isSidechain\":false,\"requestId\":\"r{i}-{j}\",\"sessionId\":\"s{i}\",\"cwd\":\"D:\\\\p\",\"timestamp\":\"2026-12-10T10:00:0{j}Z\",\"message\":{{\"id\":\"m{i}-{j}\",\"model\":\"claude-opus-5-5\",\"usage\":{{\"input_tokens\":5,\"cache_read_input_tokens\":100,\"output_tokens\":7}}}}}}\n"
                        )
                    })
                    .collect();
                std::fs::write(folder.join(format!("s{i}.jsonl")), text).unwrap();
            }
            w
        }

        /// One Claude record of 1M uncached input today on account `acct-a` (Max 20x, a paid subscription).
        fn seeded() -> World {
            let w = World::empty();
            *w.deps.accounts.lock() = vec![AccountBilling {
                account_key: "acct-a".into(),
                account_id: "claude:main".into(),
                provider: "claude".into(),
                label: "Main".into(),
                plan_hint: Some("Max 20x".into()),
                billing: Billing::Subscription,
                extra_paid_usd: None,
            }];
            let ledger = Ledger::open(&w.data().join("usage").join("ledger.sqlite")).unwrap();
            let seed = UsageObservation {
                account_key: Some("acct-a".into()),
                tokens: TokenCounts { input_uncached: Some(1_000_000), ..TokenCounts::default() },
                ..w.obs("seed", "s0", w.now(), ObservationSource::ClaudeTranscript)
            };
            assert_eq!(ledger.insert(&[seed], PriceTable::embedded()).unwrap(), 1);
            w
        }

        fn data(&self) -> &Path {
            &self.data
        }

        fn deps(&self) -> Arc<dyn LedgerDeps> {
            self.deps.clone()
        }

        fn started(&self) -> Arc<LedgerService> {
            LedgerService::start(self.data(), self.deps())
        }

        fn now(&self) -> i64 {
            *self.deps.clock.lock()
        }

        fn changes(&self) -> Vec<LedgerChange> {
            self.deps.changes.lock().clone()
        }

        fn obs(&self, key: &str, session: &str, at: i64, source: ObservationSource) -> UsageObservation {
            UsageObservation {
                occurred_at_ms: at,
                provider: "claude".into(),
                model: "claude-opus-5-5".into(),
                project_id: None,
                cwd: Some(P1_CWD.into()),
                session_id: Some(session.into()),
                thread_id: None,
                cell_id: None,
                agent_id: None,
                account_key: None,
                source,
                dedupe_key: key.into(),
                tokens: TokenCounts { input_uncached: Some(100), output: Some(10), ..TokenCounts::default() },
                reported_cost_usd: None,
                long_context: false,
                request_input_tokens: Some(100),
            }
        }

        fn wait(&self, cond: impl Fn() -> bool) {
            let t0 = Instant::now();
            while !cond() {
                assert!(t0.elapsed() < Duration::from_secs(20), "timed out waiting");
                std::thread::sleep(Duration::from_millis(5));
            }
        }

        fn wait_backfill(&self, s: &LedgerService) {
            self.wait(|| s.ledger().meta("backfill_done").is_some() && !s.status().backfill.running);
        }
    }

    fn q(days: u32) -> ReportQuery {
        ReportQuery { days, ..ReportQuery::default() }
    }

    #[test]
    fn start_returns_at_once_and_backfill_resumes_from_checkpoints() {
        let w = World::with_transcripts(40); // 40 Claude files, 3 lines each
        let s = LedgerService::start_with(w.data(), w.deps(), LedgerTuning { file_pause_ms: 30, ..LedgerTuning::default() });
        // All files take 1.2 s with the pauses alone: a start that waited for them would have read every one.
        assert!(s.status().backfill.files_done < 40);
        w.wait(|| s.status().backfill.files_done >= 10);
        s.stop();
        let done_before = s.status().backfill.files_done;
        drop(s);
        let s2 = LedgerService::start_with(w.data(), w.deps(), LedgerTuning::default());
        w.wait(|| !s2.status().backfill.running && s2.status().backfill.files_total > 0);
        assert_eq!(s2.stats().files_read, 40 - done_before);
        assert_eq!(s2.ledger().count("records"), 120);
    }

    #[test]
    fn a_second_start_reads_nothing_and_idles() {
        let w = World::with_transcripts(3);
        let s = w.started();
        w.wait_backfill(&s);
        drop(s);
        let s2 = w.started();
        std::thread::sleep(std::time::Duration::from_millis(300));
        assert_eq!(s2.stats(), ScanStats { files_read: 0, bytes_read: 0 });
    }

    #[test]
    fn observe_resolves_the_project_and_skips_transcripts_of_live_sessions() {
        let w = World::empty();
        let s = w.started();
        s.claim_live("s1", "t1", 1_000);
        s.observe(vec![
            w.obs("k1", "s1", 999, ObservationSource::ClaudeTranscript),
            w.obs("k2", "s1", 1_000, ObservationSource::ClaudeTranscript),
            w.obs("k3", "s1", 1_000, ObservationSource::AgentEvent),
        ]);
        w.wait(|| s.ledger().count("records") == 2);
        assert_eq!(s.ledger().column_str("k1", "project_id").as_deref(), Some("p1")); // FakeDeps maps the obs cwd to p1
        assert!(s.ledger().column_str("k2", "record_id").is_none());
    }

    #[test]
    fn changes_are_throttled_and_carry_every_session() {
        let w = World::empty();
        let s = LedgerService::start_with(w.data(), w.deps(), LedgerTuning { throttle_ms: 200, ..LedgerTuning::default() });
        s.observe(vec![w.obs("a", "s1", 1, ObservationSource::ClaudeTranscript)]);
        s.observe(vec![w.obs("b", "s2", 1, ObservationSource::ClaudeTranscript)]);
        s.observe(vec![w.obs("c", "s3", 1, ObservationSource::ClaudeTranscript)]);
        w.wait(|| w.changes().len() == 2);
        let all: Vec<_> = w.changes().into_iter().flat_map(|c| c.session_ids).collect();
        assert_eq!(all, ["s1", "s2", "s3"]);
    }

    #[test]
    fn a_reset_within_the_throttle_still_says_that_everything_changed() {
        let w = World::empty();
        let s = LedgerService::start_with(w.data(), w.deps(), LedgerTuning { throttle_ms: 200, ..LedgerTuning::default() });
        s.observe(vec![w.obs("a", "s1", 1, ObservationSource::ClaudeTranscript)]);
        s.reset().unwrap();
        s.observe(vec![w.obs("b", "s2", 1, ObservationSource::ClaudeTranscript)]);
        w.wait(|| w.changes().len() == 2);
        let last = w.changes().pop().unwrap();
        assert!(last.session_ids.is_empty() && last.thread_ids.is_empty(), "{last:?}");
    }

    #[test]
    fn reports_are_cached_until_a_change_and_include_plans() {
        let w = World::seeded(); // claude 1M uncached on today, account acct-a Max 20x counted, plan 200
        let s = w.started();
        let r1 = s.report(&q(30)).unwrap();
        assert!((r1.totals.paid_usd.unwrap() - 200.0 * 1.0 * 12.0 / 365.0).abs() < 1e-9);
        assert_eq!(r1.totals.saved_usd, Some(r1.totals.api_usd.unwrap() - r1.totals.paid_usd.unwrap()));
        assert_eq!(s.report(&ReportQuery { project_id: Some("p1".into()), ..q(30) }).unwrap().totals.paid_usd, None);
        let queries = s.query_count();
        s.report(&q(30)).unwrap();
        assert_eq!(s.query_count(), queries);
        s.observe(vec![w.obs("z", "s9", w.now(), ObservationSource::ClaudeTranscript)]);
        w.wait(|| w.changes().len() == 1);
        s.report(&q(30)).unwrap();
        assert!(s.query_count() > queries);
    }

    #[test]
    fn a_plan_of_an_unknown_price_is_named_and_left_out_of_the_savings() {
        let w = World::seeded(); // claude on Max 20x
        let codex = |hint: &str| AccountBilling {
            account_key: "acct-b".into(),
            account_id: "codex:main".into(),
            provider: "codex".into(),
            label: "Codex".into(),
            plan_hint: Some(hint.into()),
            billing: Billing::Subscription,
            extra_paid_usd: None,
        };
        let s = w.started();
        let alone = s.report(&q(30)).unwrap().totals;
        let usage = w.obs("c", "s1", w.now(), ObservationSource::CodexTranscript);
        s.observe(vec![UsageObservation { provider: "codex".into(), model: "gpt-6.2-sol".into(), ..usage }]);
        w.wait(|| s.ledger().count("records") == 2);
        w.wait(|| !w.changes().is_empty());

        w.deps.accounts.lock().push(codex("pro"));
        let r = s.report(&q(30)).unwrap();
        assert_eq!(r.unknown_plans, ["codex"]);
        assert!(r.totals.api_usd > alone.api_usd);
        assert_eq!((r.totals.paid_usd, r.totals.saved_usd), (alone.paid_usd, alone.saved_usd));
        assert_eq!(r.totals.value_per_dollar, alone.value_per_dollar);
        let only = |p: &str| s.report(&ReportQuery { providers: Some(vec![p.into()]), ..q(30) }).unwrap();
        assert!(only("claude").unknown_plans.is_empty());
        assert_eq!((only("codex").totals.paid_usd, only("codex").totals.saved_usd), (None, None));

        // A free sign-in costs nothing: its usage is a saving.
        *w.deps.accounts.lock().last_mut().unwrap() = codex("free");
        let r = s.report(&q(30)).unwrap();
        assert!(r.unknown_plans.is_empty());
        assert_eq!(r.totals.paid_usd, alone.paid_usd);
        assert_eq!(r.totals.saved_usd, Some(r.totals.api_usd.unwrap() - r.totals.paid_usd.unwrap()));
    }

    #[test]
    fn a_pass_credits_the_subagents_of_a_session_to_the_thread_that_ran_it() {
        let w = World::with_transcripts(1); // s0, 2026-12-10T10:00:00Z to 02Z
        let at = |s: i64| days::parse_day("2026-12-10").unwrap() * 86_400_000 + 36_000_000 + s * 1000;
        let session = w.dir.path().join("home/claude/projects/p/s0");
        let call = |id: &str, second: i64| {
            let line = std::fs::read_to_string(session.with_extension("jsonl")).unwrap().lines().next().unwrap().to_string();
            line.replace("m0-0", id).replace("10:00:00Z", &format!("10:00:{second:02}Z")) + "\n"
        };
        let s = w.started();
        w.wait_backfill(&s);
        // The thread ran the session from 10:00:10 on, a cell from 10:00:30 on.
        let main = |key: &str, second| w.obs(key, "s0", at(second), ObservationSource::ClaudeTranscript);
        let of_thread =
            UsageObservation { thread_id: Some("t1".into()), agent_id: Some("builtin:claude".into()), ..main("t", 10) };
        let of_cell = UsageObservation { cell_id: Some("c1".into()), ..main("c", 30) };
        s.ledger().insert(&[of_thread, of_cell], PriceTable::embedded()).unwrap();
        std::fs::create_dir_all(session.join("subagents")).unwrap();
        let lines = [call("before", 5), call("during", 20), call("after", 40)].concat();
        std::fs::write(session.join("subagents/agent-1.jsonl"), lines).unwrap();
        s.catch_up();
        w.wait(|| s.ledger().count("records") == 8);
        let of = |id: &str| {
            let key = format!("claude:{id}:r0-0");
            (s.ledger().column_str(&key, "thread_id"), s.ledger().column_str(&key, "agent_id"))
        };
        assert_eq!(of("during"), (Some("t1".into()), Some("builtin:claude".into())));
        assert_eq!((of("before"), of("after")), ((None, None), (None, None)));
    }

    #[test]
    fn a_project_added_later_gets_the_history_of_its_folder() {
        let w = World::with_transcripts(2); // in D:\p, which is no project yet
        let s = LedgerService::start_with(w.data(), w.deps(), LedgerTuning { throttle_ms: 50, ..LedgerTuning::default() });
        w.wait_backfill(&s);
        let project = |s: &LedgerService| s.ledger().column_str("claude:m0-0:r0-0", "project_id");
        assert_eq!((s.ledger().count("records"), project(&s)), (6, None));
        w.deps.projects.lock().push(("p2".into(), "D:\\p".into()));
        s.catch_up();
        w.wait(|| project(&s).is_some());
        assert_eq!(project(&s).as_deref(), Some("p2"));
        w.wait(|| w.changes().iter().any(|c| c.session_ids.is_empty() && c.thread_ids.is_empty()));
        assert_eq!((s.ledger().count("records"), s.stats().files_read), (6, 4));
        drop(s);
        // The project is known now: another pass has nothing to read.
        let s = w.started();
        s.catch_up();
        w.wait(|| s.status().backfill == BackfillStatus { running: false, files_done: 2, files_total: 2 });
        assert_eq!(s.stats().files_read, 0);
    }

    #[test]
    fn a_pass_asked_for_while_one_runs_follows_it() {
        let w = World::with_transcripts(3);
        let s = LedgerService::start_with(w.data(), w.deps(), LedgerTuning { file_pause_ms: 100, ..LedgerTuning::default() });
        w.wait(|| s.status().backfill.files_done >= 1);
        w.deps.projects.lock().push(("p2".into(), "D:\\p".into()));
        s.catch_up();
        w.wait(|| (0..3).all(|i| s.ledger().column_str(&format!("claude:m{i}-0:r{i}-0"), "project_id").is_some()));
    }

    #[test]
    fn records_from_before_their_model_had_a_price_get_it_at_the_start() {
        let w = World::empty();
        let older = PriceTable::from_json(r#"{"version":1,"currency":"USD","entries":[]}"#).unwrap();
        {
            let ledger = Ledger::open(&w.data().join("usage").join("ledger.sqlite")).unwrap();
            let seed = w.obs("seed", "s0", w.now(), ObservationSource::ClaudeTranscript);
            let seed = UsageObservation { model: "claude-opus-5-6".into(), ..seed };
            ledger.insert(&[seed], &older).unwrap();
            assert_eq!(ledger.price_unpriced(&older), Ok(0));
            assert_eq!(ledger.column_f64("seed", "est_cost_usd"), None);
        }
        let s = w.started();
        w.wait(|| s.ledger().column_f64("seed", "est_cost_usd").is_some());
        w.wait(|| w.changes().iter().any(|c| c.session_ids.is_empty() && c.thread_ids.is_empty()));
        assert!(s.report(&q(30)).unwrap().unpriced.is_empty());
    }

    #[test]
    fn reset_clears_and_reads_the_history_again() {
        let w = World::with_transcripts(2);
        let s = w.started();
        w.wait_backfill(&s);
        s.reset().unwrap();
        w.wait_backfill(&s);
        assert_eq!(s.ledger().count("records"), 6);
    }

    #[test]
    fn a_ledger_file_that_cannot_open_falls_back_to_memory() {
        let w = World::empty();
        std::fs::create_dir_all(w.data()).unwrap();
        std::fs::write(w.data().join("usage"), b"a file where the folder should be").unwrap();
        let s = w.started();
        s.observe(vec![w.obs("m", "s1", w.now(), ObservationSource::AgentEvent)]);
        w.wait(|| s.ledger().count("records") == 1);
        assert!(s.report(&q(7)).unwrap().totals.api_usd.is_some());
        assert!(!s.status().read_only);
    }

    #[test]
    fn a_catch_up_reads_only_the_new_lines() {
        let w = World::with_transcripts(2);
        let s = w.started();
        w.wait_backfill(&s);
        let before = s.stats();
        let file = w.dir.path().join("home/claude/projects/p/s0.jsonl");
        let line = std::fs::read_to_string(&file).unwrap().lines().next().unwrap().replace("m0-0", "m0-9");
        let mut text = std::fs::read_to_string(&file).unwrap();
        text.push_str(&line);
        text.push('\n');
        std::fs::write(&file, text).unwrap();
        s.catch_up();
        w.wait(|| s.ledger().count("records") == 7);
        w.wait(|| !s.status().backfill.running);
        let after = s.stats();
        assert_eq!(after.files_read - before.files_read, 1);
        assert_eq!(after.bytes_read - before.bytes_read, line.len() as u64 + 1);
    }

    #[test]
    fn the_worker_runs_below_normal_priority() {
        assert!(priority::lower_current_thread_priority().is_ok());
    }
}
