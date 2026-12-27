//! The usage ledger: one SQLite file (`<data>/usage/ledger.sqlite`, WAL) holding token counts, ids, hashes and model
//! names; never message text and never a path in clear (a cwd is stored as `cwd_hash`).
//!
//! One writer and one reader connection, each behind a mutex. Opening never fails on a bad file: a file SQLite cannot
//! read as a database, or whose `PRAGMA quick_check` fails, is renamed to `ledger.sqlite.broken-<epoch ms>` and a fresh
//! ledger is created; a file with a newer schema (`user_version > 1`) opens read-only and every write returns
//! `LedgerError::ReadOnly`.
//!
//! Insert rule: one row per `record_id` (sha256 of the dedupe key). When the row exists, attribution fields are filled
//! only where they are empty, and the token counts, costs and rate basis are replaced only when the new output count is
//! larger (one API call written on several transcript lines ends with its final count).
//!
//! A record of a model without a price has no cost; `price_unpriced` gives it one once the price table knows the model.
//!
//! Reports add up the days kept in memory (`day_sums`): every write of `records` has to forget the days it touched.

use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::fmt;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use parking_lot::Mutex;
use rusqlite::{Connection, ErrorCode, OpenFlags, OptionalExtension, named_params, params};
use serde::{Deserialize, Serialize};
use unimux_core::usage::{ObservationSource, TokenCounts, TurnActivity, UsageObservation};

use crate::day_sums::{self, DaySum};
use crate::days;
use crate::pricing::{PriceTable, sha256_hex};

/// The schema version this build writes (`PRAGMA user_version`).
pub const SCHEMA_VERSION: i64 = 1;

const BUSY_TIMEOUT: Duration = Duration::from_millis(5000);

/// The `meta` key with the id of the price table the records without a cost were last looked up in.
const PRICES_ID: &str = "prices_id";
/// The `meta` key with the projects (hashes, a JSON list) the transcripts were read with.
const PROJECTS_READ: &str = "projects_read";
/// Part of every hash in `PROJECTS_READ`: another number when the rule that finds the project of a folder changes, so the
/// history is read again with the new one.
const PROJECT_RULE: u32 = 1;

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS records (
    record_id TEXT PRIMARY KEY,
    occurred_at INTEGER NOT NULL,
    day TEXT NOT NULL,
    provider TEXT NOT NULL,
    model TEXT NOT NULL,
    project_id TEXT,
    cwd_hash TEXT,
    session_id TEXT,
    thread_id TEXT,
    cell_id TEXT,
    agent_id TEXT,
    account_key TEXT,
    source TEXT NOT NULL,
    input_uncached INTEGER,
    input_cached INTEGER,
    cache_write_5m INTEGER,
    cache_write_1h INTEGER,
    output INTEGER,
    reasoning INTEGER,
    reported_cost_usd REAL,
    est_cost_usd REAL,
    rate_basis_id TEXT
);
CREATE INDEX IF NOT EXISTS records_day ON records(day);
CREATE INDEX IF NOT EXISTS records_session ON records(session_id);
CREATE INDEX IF NOT EXISTS records_thread ON records(thread_id);
CREATE TABLE IF NOT EXISTS rate_basis (id TEXT PRIMARY KEY, json TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS checkpoints (
    file_path TEXT PRIMARY KEY,
    size INTEGER NOT NULL,
    mtime INTEGER NOT NULL,
    offset INTEGER NOT NULL,
    last_record TEXT,
    state_json TEXT
);
CREATE TABLE IF NOT EXISTS counters (counter_id TEXT PRIMARY KEY, totals_json TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS activity (
    turn_id TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL,
    provider TEXT NOT NULL,
    at INTEGER NOT NULL,
    has_usage INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS live_sessions (
    session_id TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL,
    from_ms INTEGER NOT NULL,
    to_ms INTEGER
);
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
";

/// Why a ledger call failed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LedgerError {
    /// The ledger file has a newer schema and was opened read-only.
    ReadOnly,
    Sqlite(String),
    Io(String),
}

impl fmt::Display for LedgerError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            LedgerError::ReadOnly => f.write_str("the usage ledger is read-only (newer schema)"),
            LedgerError::Sqlite(e) => write!(f, "usage ledger: {e}"),
            LedgerError::Io(e) => write!(f, "usage ledger file: {e}"),
        }
    }
}

impl std::error::Error for LedgerError {}

impl From<rusqlite::Error> for LedgerError {
    fn from(e: rusqlite::Error) -> Self {
        LedgerError::Sqlite(e.to_string())
    }
}

impl From<std::io::Error> for LedgerError {
    fn from(e: std::io::Error) -> Self {
        LedgerError::Io(e.to_string())
    }
}

/// How far a transcript file has been read.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Checkpoint {
    pub file: PathBuf,
    pub size: u64,
    pub mtime_ms: i64,
    pub offset: u64,
    pub last_record: Option<String>,
    /// The scanner's state at `offset` (for example the Codex session and model in effect).
    pub state_json: Option<String>,
}

/// Progress of the backfill pass (kept in memory; the service updates it).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackfillStatus {
    pub running: bool,
    pub files_done: u64,
    pub files_total: u64,
}

/// `ledger:status`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LedgerStatus {
    /// The earliest day with a record.
    pub history_from: Option<String>,
    pub backfill: BackfillStatus,
    /// The file has a newer schema and was opened read-only.
    pub read_only: bool,
}

/// Who ran a session at the time of one of its calls (`Ledger::session_owners`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SessionOwner {
    pub at_ms: i64,
    pub thread_id: Option<String>,
    pub agent_id: Option<String>,
}

/// Lowercase sha256 hex of a dedupe key: the primary key of `records`.
pub fn record_id(dedupe_key: &str) -> String {
    sha256_hex(dedupe_key)
}

/// First 16 lowercase hex of the sha256 of a path, lowercased, with `\` as `/` and no trailing slash, so the same
/// folder written two ways gets one hash.
pub fn cwd_hash(cwd: &str) -> String {
    let normal = cwd.trim().replace('\\', "/").to_lowercase();
    let trimmed = normal.trim_end_matches('/');
    let key = if trimmed.is_empty() && !normal.is_empty() { "/" } else { trimmed };
    sha256_hex(key)[..16].to_string()
}

fn source_name(source: ObservationSource) -> &'static str {
    match source {
        ObservationSource::AgentEvent => "agentEvent",
        ObservationSource::ClaudeTranscript => "claudeTranscript",
        ObservationSource::CodexTranscript => "codexTranscript",
    }
}

fn to_i64(n: u64) -> i64 {
    i64::try_from(n).unwrap_or(i64::MAX)
}

fn now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX)).unwrap_or(0)
}

/// Why opening a file failed: a bad file is moved aside, anything else (locked, disk full, no access) is reported.
enum OpenFailure {
    Broken,
    Other(LedgerError),
}

impl From<rusqlite::Error> for OpenFailure {
    fn from(e: rusqlite::Error) -> Self {
        match e.sqlite_error_code() {
            Some(ErrorCode::NotADatabase | ErrorCode::DatabaseCorrupt) => OpenFailure::Broken,
            _ => OpenFailure::Other(e.into()),
        }
    }
}

struct Opened {
    writer: Option<Connection>,
    reader: Connection,
}

fn reader_flags() -> OpenFlags {
    OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX | OpenFlags::SQLITE_OPEN_URI
}

/// The schema version of an existing file, after a quick check. Read-only, so a newer file is never touched.
fn probe(path: &Path) -> Result<i64, OpenFailure> {
    let conn = Connection::open_with_flags(path, reader_flags())?;
    conn.busy_timeout(BUSY_TIMEOUT)?;
    let version: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    let check: String = conn.query_row("PRAGMA quick_check", [], |r| r.get(0))?;
    if check != "ok" {
        return Err(OpenFailure::Broken);
    }
    Ok(version)
}

fn try_open(path: &Path) -> Result<Opened, OpenFailure> {
    let version = if path.exists() { probe(path)? } else { 0 };
    if version > SCHEMA_VERSION {
        let reader = Connection::open_with_flags(path, reader_flags())?;
        reader.busy_timeout(BUSY_TIMEOUT)?;
        return Ok(Opened { writer: None, reader });
    }
    let mut writer = Connection::open(path)?;
    writer.busy_timeout(BUSY_TIMEOUT)?;
    writer.pragma_update_and_check(None, "journal_mode", "WAL", |r| r.get::<_, String>(0))?;
    writer.pragma_update(None, "synchronous", "NORMAL")?;
    let tx = writer.transaction()?;
    tx.execute_batch(SCHEMA)?;
    tx.pragma_update(None, "user_version", SCHEMA_VERSION)?;
    tx.commit()?;
    let reader = Connection::open_with_flags(path, reader_flags())?;
    reader.busy_timeout(BUSY_TIMEOUT)?;
    // For the ledger in memory: there both connections share one cache, and a read beside a write fails at once instead of
    // waiting. In a file it changes nothing.
    reader.pragma_update(None, "read_uncommitted", true)?;
    Ok(Opened { writer: Some(writer), reader })
}

/// Renames a broken ledger file and its WAL sidecars to `<name>.broken-<epoch ms>` (sidecars keep their `-wal` and
/// `-shm` suffixes, so the moved copy still opens with its log).
fn move_aside(path: &Path) -> Result<(), LedgerError> {
    let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| "ledger.sqlite".to_string());
    let broken = format!("{name}.broken-{}", now_ms());
    for suffix in ["-wal", "-shm"] {
        let side = path.with_file_name(format!("{name}{suffix}"));
        if side.exists() {
            std::fs::rename(&side, path.with_file_name(format!("{broken}{suffix}")))?;
        }
    }
    std::fs::rename(path, path.with_file_name(broken))?;
    Ok(())
}

/// The sums of a day.
pub(crate) type DaySums = Arc<Vec<DaySum>>;

/// The SQLite usage ledger.
pub struct Ledger {
    writer: Option<Mutex<Connection>>,
    reader: Mutex<Connection>,
    day_of: Arc<dyn Fn(i64) -> String + Send + Sync>,
    backfill: Mutex<BackfillStatus>,
    /// The days read so far. Locked before the reader, and never while the writer is.
    days: Mutex<BTreeMap<String, DaySums>>,
    #[cfg(test)]
    pub(crate) days_read: std::sync::atomic::AtomicU64,
    /// Keeps a test's temporary folder alive until the connections above are closed (fields drop in order).
    #[cfg(test)]
    pub(crate) temp: Option<tempfile::TempDir>,
}

impl Ledger {
    /// Opens (or creates) the ledger at `path` with UTC days.
    pub fn open(path: &Path) -> Result<Ledger, LedgerError> {
        Ledger::open_with_days(path, Arc::new(days::utc_day))
    }

    /// Opens (or creates) the ledger at `path`; `day_of` turns a record's Unix time in ms into its `YYYY-MM-DD` day.
    pub fn open_with_days(path: &Path, day_of: Arc<dyn Fn(i64) -> String + Send + Sync>) -> Result<Ledger, LedgerError> {
        if let Some(parent) = path.parent().filter(|p| !p.as_os_str().is_empty()) {
            std::fs::create_dir_all(parent)?;
        }
        let opened = match try_open(path) {
            Ok(o) => o,
            Err(OpenFailure::Other(e)) => return Err(e),
            Err(OpenFailure::Broken) => {
                move_aside(path)?;
                match try_open(path) {
                    Ok(o) => o,
                    Err(OpenFailure::Other(e)) => return Err(e),
                    Err(OpenFailure::Broken) => return Err(LedgerError::Sqlite("a fresh ledger file is broken".to_string())),
                }
            }
        };
        Ok(Ledger {
            writer: opened.writer.map(Mutex::new),
            reader: Mutex::new(opened.reader),
            day_of,
            backfill: Mutex::new(BackfillStatus::default()),
            days: Mutex::new(BTreeMap::new()),
            #[cfg(test)]
            days_read: std::sync::atomic::AtomicU64::new(0),
            #[cfg(test)]
            temp: None,
        })
    }

    /// The ledger day of a Unix time in ms.
    pub fn day_of(&self, ms: i64) -> String {
        (self.day_of)(ms)
    }

    /// True when the file has a newer schema and every write is refused.
    pub fn read_only(&self) -> bool {
        self.writer.is_none()
    }

    /// Runs `f` on the writer connection.
    pub(crate) fn write<T>(&self, f: impl FnOnce(&mut Connection) -> rusqlite::Result<T>) -> Result<T, LedgerError> {
        let writer = self.writer.as_ref().ok_or(LedgerError::ReadOnly)?;
        let mut conn = writer.lock();
        Ok(f(&mut conn)?)
    }

    /// Runs `f` on the reader connection.
    pub(crate) fn read<T>(&self, f: impl FnOnce(&Connection) -> rusqlite::Result<T>) -> Result<T, LedgerError> {
        let conn = self.reader.lock();
        Ok(f(&conn)?)
    }

    /// The sums of each day from `from` through `to` (`YYYY-MM-DD`, inclusive), oldest first; a day not known yet is read.
    /// The locks are held for one day at a time, so a writer gets its turn in between.
    pub(crate) fn sums(&self, from: &str, to: &str) -> Result<Vec<DaySums>, LedgerError> {
        (0..=days::days_between(from, to))
            .map(|i| {
                let day = days::add_days(from, i);
                let mut known = self.days.lock();
                if let Some(sums) = known.get(&day) {
                    return Ok(sums.clone());
                }
                #[cfg(test)]
                self.days_read.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                let sums: DaySums = Arc::new(self.read(|conn| day_sums::read_day(conn, &day))?);
                known.insert(day, sums.clone());
                Ok(sums)
            })
            .collect()
    }

    /// Drops the days before `oldest`, which no report asks for any more.
    pub(crate) fn keep_days_from(&self, oldest: &str) {
        self.days.lock().retain(|day, _| day.as_str() >= oldest);
    }

    /// Forgets days whose records changed. Only after the commit, else a report could read and keep the old records again.
    fn forget_days(&self, changed: &BTreeSet<String>) {
        self.days.lock().retain(|day, _| !changed.contains(day));
    }

    fn forget_all_days(&self) {
        self.days.lock().clear();
    }

    /// Inserts a batch in one transaction and returns the number of new rows. Existing rows get their empty
    /// attribution filled and, when the new output is larger, the new counts and costs.
    pub fn insert(&self, batch: &[UsageObservation], prices: &PriceTable) -> Result<usize, LedgerError> {
        let rows: Vec<_> = batch
            .iter()
            .map(|o| {
                let day = self.day_of(o.occurred_at_ms);
                let cost = prices.cost(o, &day);
                (o, day, cost)
            })
            .collect();
        let mut changed: BTreeSet<String> = rows.iter().map(|(_, day, _)| day.clone()).collect();
        let result = self.write(|conn| {
            let tx = conn.transaction()?;
            let mut added = 0;
            {
                let mut basis = tx.prepare("INSERT OR IGNORE INTO rate_basis (id, json) VALUES (?1, ?2)")?;
                let mut insert = tx.prepare(
                    "INSERT OR IGNORE INTO records (record_id, occurred_at, day, provider, model, project_id, cwd_hash,
                        session_id, thread_id, cell_id, agent_id, account_key, source, input_uncached, input_cached,
                        cache_write_5m, cache_write_1h, output, reasoning, reported_cost_usd, est_cost_usd, rate_basis_id)
                     VALUES (:id, :at, :day, :provider, :model, :project, :cwd, :session, :thread, :cell, :agent, :account,
                        :source, :unc, :cached, :w5, :w1, :out, :reas, :reported, :est, :basis)",
                )?;
                let mut update = tx.prepare(
                    "UPDATE records SET
                        cell_id = COALESCE(cell_id, :cell), thread_id = COALESCE(thread_id, :thread),
                        agent_id = COALESCE(agent_id, :agent), account_key = COALESCE(account_key, :account),
                        project_id = COALESCE(project_id, :project), cwd_hash = COALESCE(cwd_hash, :cwd),
                        input_uncached = CASE WHEN :larger THEN :unc ELSE input_uncached END,
                        input_cached = CASE WHEN :larger THEN :cached ELSE input_cached END,
                        cache_write_5m = CASE WHEN :larger THEN :w5 ELSE cache_write_5m END,
                        cache_write_1h = CASE WHEN :larger THEN :w1 ELSE cache_write_1h END,
                        output = CASE WHEN :larger THEN :out ELSE output END,
                        reasoning = CASE WHEN :larger THEN :reas ELSE reasoning END,
                        reported_cost_usd = CASE WHEN :larger THEN :reported ELSE reported_cost_usd END,
                        est_cost_usd = CASE WHEN :larger THEN :est ELSE est_cost_usd END,
                        rate_basis_id = CASE WHEN :larger THEN :basis ELSE rate_basis_id END
                     WHERE record_id = :id",
                )?;
                let mut old = tx.prepare("SELECT output, day FROM records WHERE record_id = ?1")?;
                for (o, day, cost) in &rows {
                    if let Some(c) = cost {
                        basis.execute(params![c.rate_basis_id, c.rate_basis_json])?;
                    }
                    let id = record_id(&o.dedupe_key);
                    let cwd = o.cwd.as_deref().map(cwd_hash);
                    let t = &o.tokens;
                    let n = |v: Option<u64>| v.map(to_i64);
                    let est = cost.as_ref().map(|c| c.usd);
                    let basis_id = cost.as_ref().map(|c| c.rate_basis_id.as_str());
                    let inserted = insert.execute(named_params! {
                        ":id": id, ":at": o.occurred_at_ms, ":day": day, ":provider": o.provider, ":model": o.model,
                        ":project": o.project_id, ":cwd": cwd, ":session": o.session_id, ":thread": o.thread_id,
                        ":cell": o.cell_id, ":agent": o.agent_id, ":account": o.account_key, ":source": source_name(o.source),
                        ":unc": n(t.input_uncached), ":cached": n(t.input_cached), ":w5": n(t.cache_write_5m),
                        ":w1": n(t.cache_write_1h), ":out": n(t.output), ":reas": n(t.reasoning),
                        ":reported": o.reported_cost_usd, ":est": est, ":basis": basis_id,
                    })?;
                    if inserted > 0 {
                        added += 1;
                        continue;
                    }
                    // A later line of one call may lie past midnight: the record stays in the day of the first one.
                    let (before, old_day): (Option<i64>, String) = old.query_row(params![id], |r| Ok((r.get(0)?, r.get(1)?)))?;
                    changed.insert(old_day);
                    let larger = n(t.output).unwrap_or(0) > before.unwrap_or(0);
                    update.execute(named_params! {
                        ":id": id, ":cell": o.cell_id, ":thread": o.thread_id, ":agent": o.agent_id,
                        ":account": o.account_key, ":project": o.project_id, ":cwd": cwd, ":larger": larger,
                        ":unc": n(t.input_uncached), ":cached": n(t.input_cached), ":w5": n(t.cache_write_5m),
                        ":w1": n(t.cache_write_1h), ":out": n(t.output), ":reas": n(t.reasoning),
                        ":reported": o.reported_cost_usd, ":est": est, ":basis": basis_id,
                    })?;
                }
            }
            tx.commit()?;
            Ok(added)
        });
        self.forget_days(&changed);
        result
    }

    /// Prices the records that have no cost with a table they were not looked up in yet (a new version knows more models), in
    /// one transaction; the number of records that got a cost. Records with a cost keep it and its rate basis.
    pub fn price_unpriced(&self, prices: &PriceTable) -> Result<usize, LedgerError> {
        if self.meta(PRICES_ID).as_deref() == Some(prices.id()) {
            return Ok(0);
        }
        let result = self.write(|conn| {
            let tx = conn.transaction()?;
            let mut found = Vec::new();
            {
                let mut unpriced = tx.prepare(
                    "SELECT record_id, day, provider, model, input_uncached, input_cached, cache_write_5m, cache_write_1h, output,
                        reasoning FROM records WHERE reported_cost_usd IS NULL AND est_cost_usd IS NULL",
                )?;
                let mut rows = unpriced.query([])?;
                while let Some(row) = rows.next()? {
                    let n = |i: usize| Ok::<_, rusqlite::Error>(row.get::<_, Option<i64>>(i)?.map(|v| v.max(0) as u64));
                    let tokens = TokenCounts {
                        input_uncached: n(4)?,
                        input_cached: n(5)?,
                        cache_write_5m: n(6)?,
                        cache_write_1h: n(7)?,
                        output: n(8)?,
                        reasoning: n(9)?,
                    };
                    // What the observation had as the input of its request (the ledger does not store that sum).
                    let input = [tokens.input_uncached, tokens.input_cached, tokens.cache_write_5m, tokens.cache_write_1h];
                    let request = input.iter().any(Option::is_some).then(|| input.iter().flatten().sum());
                    let (day, provider, model): (String, String, String) = (row.get(1)?, row.get(2)?, row.get(3)?);
                    if let Some(cost) = prices.cost_of(&provider, &model, &tokens, request, &day) {
                        found.push((row.get::<_, String>(0)?, cost));
                    }
                }
                let mut basis = tx.prepare("INSERT OR IGNORE INTO rate_basis (id, json) VALUES (?1, ?2)")?;
                let mut update = tx.prepare("UPDATE records SET est_cost_usd = ?2, rate_basis_id = ?3 WHERE record_id = ?1")?;
                for (id, cost) in &found {
                    basis.execute(params![cost.rate_basis_id, cost.rate_basis_json])?;
                    update.execute(params![id, cost.usd, cost.rate_basis_id])?;
                }
            }
            tx.execute("INSERT OR REPLACE INTO meta (key, value) VALUES (?1, ?2)", params![PRICES_ID, prices.id()])?;
            tx.commit()?;
            Ok(found.len())
        });
        if result != Ok(0) {
            self.forget_all_days();
        }
        result
    }

    /// Records a finished turn. A turn seen again keeps its first time and gains `has_usage` once any sighting had it.
    pub fn record_activity(&self, a: &TurnActivity) -> Result<(), LedgerError> {
        self.write(|conn| {
            conn.execute(
                "INSERT INTO activity (turn_id, thread_id, provider, at, has_usage) VALUES (?1, ?2, ?3, ?4, ?5)
                 ON CONFLICT(turn_id) DO UPDATE SET has_usage = MAX(has_usage, excluded.has_usage)",
                params![a.turn_id, a.thread_id, a.provider, a.at_ms, a.has_usage],
            )
            .map(|_| ())
        })
    }

    /// The checkpoint of a transcript file, if it was read before.
    pub fn checkpoint(&self, file: &Path) -> Option<Checkpoint> {
        let key = file.to_string_lossy().into_owned();
        self.read(|conn| {
            conn.query_row(
                "SELECT size, mtime, offset, last_record, state_json FROM checkpoints WHERE file_path = ?1",
                params![key],
                |r| {
                    Ok(Checkpoint {
                        file: file.to_path_buf(),
                        size: r.get::<_, i64>(0)?.max(0) as u64,
                        mtime_ms: r.get(1)?,
                        offset: r.get::<_, i64>(2)?.max(0) as u64,
                        last_record: r.get(3)?,
                        state_json: r.get(4)?,
                    })
                },
            )
            .optional()
        })
        .ok()
        .flatten()
    }

    pub fn set_checkpoint(&self, c: &Checkpoint) -> Result<(), LedgerError> {
        let key = c.file.to_string_lossy().into_owned();
        self.write(|conn| {
            conn.execute(
                "INSERT OR REPLACE INTO checkpoints (file_path, size, mtime, offset, last_record, state_json)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![key, to_i64(c.size), c.mtime_ms, to_i64(c.offset), c.last_record, c.state_json],
            )
            .map(|_| ())
        })
    }

    /// Notes the projects (`(id, path)`) a pass reads with. When one is there that the history was not read with, every
    /// checkpoint is forgotten, so the pass reads all of it again and the records without a project get theirs. True when
    /// there was something to forget.
    pub fn note_projects(&self, projects: &[(String, String)]) -> Result<bool, LedgerError> {
        let hash =
            |(id, path): &(String, String)| sha256_hex(&format!("{PROJECT_RULE}|{id}|{}", cwd_hash(path)))[..16].to_string();
        let now: BTreeSet<String> = projects.iter().map(hash).collect();
        let before: Option<BTreeSet<String>> = self.meta(PROJECTS_READ).and_then(|text| serde_json::from_str(&text).ok());
        if before.as_ref() == Some(&now) {
            return Ok(false);
        }
        let new = !now.is_subset(&before.unwrap_or_default());
        let text = serde_json::json!(now).to_string();
        self.write(|conn| {
            let tx = conn.transaction()?;
            let forgotten = if new { tx.execute("DELETE FROM checkpoints", [])? } else { 0 };
            tx.execute("INSERT OR REPLACE INTO meta (key, value) VALUES (?1, ?2)", params![PROJECTS_READ, text])?;
            tx.commit()?;
            Ok(forgotten > 0)
        })
    }

    /// A stored counter (for example the last cumulative totals of a Codex session).
    pub fn counter(&self, id: &str) -> Option<serde_json::Value> {
        let text: Option<String> = self
            .read(|conn| {
                conn.query_row("SELECT totals_json FROM counters WHERE counter_id = ?1", params![id], |r| r.get(0)).optional()
            })
            .ok()
            .flatten();
        text.and_then(|t| serde_json::from_str(&t).ok())
    }

    pub fn set_counter(&self, id: &str, totals: &serde_json::Value) -> Result<(), LedgerError> {
        let text = totals.to_string();
        self.write(|conn| {
            conn.execute("INSERT OR REPLACE INTO counters (counter_id, totals_json) VALUES (?1, ?2)", params![id, text])
                .map(|_| ())
        })
    }

    /// Marks a session as fed live (by an Agent-mode thread) from `from_ms` on. A repeated claim while it is still live
    /// keeps the earlier start; a claim after a release starts a new live span.
    pub fn claim_live(&self, session_id: &str, thread_id: &str, from_ms: i64) -> Result<(), LedgerError> {
        self.write(|conn| {
            conn.execute(
                "INSERT INTO live_sessions (session_id, thread_id, from_ms, to_ms) VALUES (?1, ?2, ?3, NULL)
                 ON CONFLICT(session_id) DO UPDATE SET thread_id = excluded.thread_id,
                    from_ms = CASE WHEN to_ms IS NULL THEN MIN(from_ms, excluded.from_ms) ELSE excluded.from_ms END,
                    to_ms = NULL",
                params![session_id, thread_id, from_ms],
            )
            .map(|_| ())
        })
    }

    /// Ends the live span of a session at `to_ms` (exclusive).
    pub fn release_live(&self, session_id: &str, to_ms: i64) -> Result<(), LedgerError> {
        self.write(|conn| {
            conn.execute(
                "UPDATE live_sessions SET to_ms = ?2 WHERE session_id = ?1 AND to_ms IS NULL",
                params![session_id, to_ms],
            )
            .map(|_| ())
        })
    }

    /// True when `at_ms` falls in the live span of the session (`from_ms <= at < to_ms`).
    pub fn is_live_at(&self, session_id: &str, at_ms: i64) -> bool {
        self.read(|conn| {
            conn.query_row(
                "SELECT 1 FROM live_sessions WHERE session_id = ?1 AND from_ms <= ?2 AND (to_ms IS NULL OR ?2 < to_ms)",
                params![session_id, at_ms],
                |_| Ok(()),
            )
            .optional()
        })
        .ok()
        .flatten()
        .is_some()
    }

    /// The sessions that have calls of a thread.
    pub fn thread_sessions(&self) -> Result<HashSet<String>, LedgerError> {
        self.read(|conn| {
            conn.prepare("SELECT DISTINCT session_id FROM records WHERE thread_id IS NOT NULL AND session_id IS NOT NULL")?
                .query_map([], |r| r.get(0))?
                .collect()
        })
    }

    /// Who ran a session when: the time of each of its calls that has a thread or a cell, oldest first, with the thread and
    /// the agent (`None` for a cell).
    pub fn session_owners(&self, session_id: &str) -> Result<Vec<SessionOwner>, LedgerError> {
        self.read(|conn| {
            conn.prepare(
                "SELECT occurred_at, thread_id, agent_id FROM records
                 WHERE session_id = ?1 AND (thread_id IS NOT NULL OR cell_id IS NOT NULL) ORDER BY occurred_at",
            )?
            .query_map(params![session_id], |r| Ok(SessionOwner { at_ms: r.get(0)?, thread_id: r.get(1)?, agent_id: r.get(2)? }))?
            .collect()
        })
    }

    /// A value of the `meta` table (for example `backfill_done`).
    pub fn meta(&self, key: &str) -> Option<String> {
        self.read(|conn| conn.query_row("SELECT value FROM meta WHERE key = ?1", params![key], |r| r.get(0)).optional())
            .ok()
            .flatten()
    }

    /// Sets (`Some`) or removes (`None`) a `meta` value.
    pub fn set_meta(&self, key: &str, value: Option<&str>) -> Result<(), LedgerError> {
        self.write(|conn| {
            match value {
                Some(v) => conn.execute("INSERT OR REPLACE INTO meta (key, value) VALUES (?1, ?2)", params![key, v]),
                None => conn.execute("DELETE FROM meta WHERE key = ?1", params![key]),
            }
            .map(|_| ())
        })
    }

    /// Updates the in-memory backfill progress shown by `status`.
    pub fn set_backfill(&self, backfill: BackfillStatus) {
        *self.backfill.lock() = backfill;
    }

    pub fn status(&self) -> LedgerStatus {
        let history_from = self.read(|conn| conn.query_row("SELECT MIN(day) FROM records", [], |r| r.get(0))).ok().flatten();
        LedgerStatus { history_from, backfill: *self.backfill.lock(), read_only: self.read_only() }
    }

    /// Clears every record, rate basis, checkpoint, counter, activity row and meta value, so the next backfill reads
    /// everything again. Live sessions describe the running app and stay.
    pub fn reset(&self) -> Result<(), LedgerError> {
        let result = self.write(|conn| {
            let tx = conn.transaction()?;
            tx.execute_batch(
                "DELETE FROM records; DELETE FROM rate_basis; DELETE FROM checkpoints; DELETE FROM counters;
                 DELETE FROM activity; DELETE FROM meta;",
            )?;
            tx.commit()
        });
        self.forget_all_days();
        result
    }
}

#[cfg(test)]
impl Ledger {
    pub(crate) fn pragma(&self, name: &str) -> String {
        self.read(|conn| {
            conn.query_row(&format!("PRAGMA {name}"), [], |r| {
                Ok(match r.get::<_, rusqlite::types::Value>(0)? {
                    rusqlite::types::Value::Integer(n) => n.to_string(),
                    rusqlite::types::Value::Text(t) => t,
                    other => format!("{other:?}"),
                })
            })
        })
        .unwrap()
    }

    pub(crate) fn count(&self, table: &str) -> i64 {
        self.read(|conn| conn.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r.get(0))).unwrap()
    }

    pub(crate) fn columns(&self, table: &str) -> Vec<String> {
        self.read(|conn| {
            let mut stmt = conn.prepare(&format!("PRAGMA table_info({table})"))?;
            stmt.query_map([], |r| r.get::<_, String>(1))?.collect()
        })
        .unwrap()
    }

    fn column<T: rusqlite::types::FromSql>(&self, key: &str, col: &str) -> Option<T> {
        let id = record_id(key);
        self.read(|conn| {
            conn.query_row(&format!("SELECT {col} FROM records WHERE record_id = ?1"), params![id], |r| r.get::<_, Option<T>>(0))
                .optional()
        })
        .unwrap()
        .flatten()
    }

    pub(crate) fn column_i64(&self, key: &str, col: &str) -> Option<i64> {
        self.column(key, col)
    }

    pub(crate) fn column_str(&self, key: &str, col: &str) -> Option<String> {
        self.column(key, col)
    }

    pub(crate) fn column_f64(&self, key: &str, col: &str) -> Option<f64> {
        self.column(key, col)
    }

    pub(crate) fn rate_basis_json(&self, id: &str) -> Option<String> {
        self.read(|conn| conn.query_row("SELECT json FROM rate_basis WHERE id = ?1", params![id], |r| r.get(0)).optional())
            .unwrap()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pricing::PriceTable;
    use serde_json::json;
    use std::path::Path;
    use unimux_core::usage::{ObservationSource, TokenCounts, TurnActivity, UsageObservation};

    const TABLE: &str = r#"{ "version": 1, "currency": "USD", "unit": "per 1M tokens", "entries": [
 { "provider": "claude", "model": "claude-opus-5", "prefix": true, "input": 5, "cachedInput": 0.5, "cacheWrite5m": 6.25, "cacheWrite1h": 10, "output": 25,
   "longContext": { "fromInputTokens": 200000, "rates": { "input": 10, "output": 37.5 } },
   "changes": [ { "on": "2026-12-01", "rates": { "input": 4, "output": 20 } } ],
   "sourceUrl": "https://www.anthropic.com/pricing", "verifiedAt": "2026-12-21" },
 { "provider": "claude", "model": "claude-opus-5-5", "input": 6, "cachedInput": 0.6, "cacheWrite5m": 7.5, "cacheWrite1h": 12, "output": 30,
   "sourceUrl": "https://www.anthropic.com/pricing", "verifiedAt": "2026-12-21" },
 { "provider": "codex", "model": "gpt-6", "prefix": true, "input": 1.25, "cachedInput": 0.125, "cacheWrite5m": null, "cacheWrite1h": null, "output": 10,
   "sourceUrl": "https://openai.com/api/pricing/", "verifiedAt": "2026-12-21" } ] }"#;

    /// 2026-12-10 12:00 UTC.
    const DAY_MS: i64 = 1_796_904_000_000;

    fn obs(key: &str, output: u64) -> UsageObservation {
        UsageObservation {
            occurred_at_ms: DAY_MS,
            provider: "claude".to_string(),
            model: "claude-opus-5-1".to_string(),
            project_id: None,
            cwd: None,
            session_id: Some("s1".to_string()),
            thread_id: None,
            cell_id: None,
            agent_id: None,
            account_key: None,
            source: ObservationSource::ClaudeTranscript,
            dedupe_key: key.to_string(),
            tokens: TokenCounts { input_uncached: Some(100), output: Some(output), ..TokenCounts::default() },
            reported_cost_usd: None,
            long_context: false,
            request_input_tokens: Some(100),
        }
    }

    fn fresh() -> (Ledger, PriceTable) {
        let dir = tempfile::tempdir().unwrap();
        let mut l = Ledger::open(&dir.path().join("ledger.sqlite")).unwrap();
        l.temp = Some(dir);
        (l, PriceTable::from_json(TABLE).unwrap())
    }

    #[test]
    fn opens_in_wal_with_schema_version_1() {
        let dir = tempfile::tempdir().unwrap();
        let l = Ledger::open(&dir.path().join("ledger.sqlite")).unwrap();
        assert_eq!(l.pragma("journal_mode"), "wal");
        assert_eq!(l.pragma("user_version"), "1");
    }

    #[test]
    fn a_ledger_in_memory_can_be_read_beside_a_write() {
        let l = Ledger::open(Path::new("file:unimux-ledger-read-beside?mode=memory&cache=shared")).unwrap();
        let read = l.write(|conn| {
            let tx = conn.transaction()?;
            tx.execute("DELETE FROM records", [])?;
            let read = l.read(|conn| conn.query_row("SELECT COUNT(*) FROM records", [], |r| r.get::<_, i64>(0)));
            tx.commit()?;
            Ok(read.map_err(|e| e.to_string()))
        });
        assert_eq!(read.unwrap(), Ok(0));
    }

    #[test]
    fn the_same_dedupe_key_is_one_record() {
        let (l, t) = fresh();
        assert_eq!(l.insert(&[obs("claude:msg_1:req_1", 10)], &t).unwrap(), 1);
        assert_eq!(l.insert(&[obs("claude:msg_1:req_1", 10)], &t).unwrap(), 0);
        assert_eq!(l.count("records"), 1);
        assert_eq!(record_id("claude:msg_1:req_1").len(), 64);
    }

    #[test]
    fn a_later_line_with_more_output_replaces_the_tokens_and_the_cost() {
        let (l, t) = fresh();
        l.insert(&[obs("k", 1)], &t).unwrap();
        l.insert(&[obs("k", 300)], &t).unwrap();
        l.insert(&[obs("k", 5)], &t).unwrap();
        assert_eq!(l.column_i64("k", "output"), Some(300));
    }

    #[test]
    fn attribution_fills_only_empty_fields() {
        let (l, t) = fresh();
        l.insert(&[obs("k", 1)], &t).unwrap();
        l.insert(&[UsageObservation { cell_id: Some("c1".into()), account_key: Some("acct-a".into()), ..obs("k", 1) }], &t)
            .unwrap();
        l.insert(&[UsageObservation { cell_id: Some("c2".into()), ..obs("k", 1) }], &t).unwrap();
        assert_eq!((l.column_str("k", "cell_id"), l.column_str("k", "account_key")), (Some("c1".into()), Some("acct-a".into())));
    }

    #[test]
    fn unknown_cost_is_null_not_zero_and_priced_rows_keep_their_rate_basis() {
        let (l, t) = fresh();
        l.insert(&[UsageObservation { model: "mystery".into(), ..obs("u", 10) }, obs("p", 10)], &t).unwrap();
        assert_eq!(l.column_f64("u", "est_cost_usd"), None);
        let basis = l.column_str("p", "rate_basis_id").unwrap();
        assert!(l.rate_basis_json(&basis).unwrap().contains("sourceUrl"));
    }

    #[test]
    fn a_table_that_learned_a_model_prices_its_older_records_once() {
        let (l, t) = fresh();
        let before = PriceTable::from_json(&TABLE.replace("\"claude-opus-5\"", "\"claude-other\"")).unwrap();
        let long = UsageObservation {
            tokens: TokenCounts { input_cached: Some(300_000), output: Some(1_000_000), ..TokenCounts::default() },
            request_input_tokens: Some(300_000),
            ..obs("long", 0)
        };
        let reported = UsageObservation { reported_cost_usd: Some(9.0), ..obs("reported", 1) };
        let mystery = UsageObservation { model: "mystery".into(), ..obs("mystery", 1) };
        let priced = UsageObservation { model: "claude-opus-5-5".into(), ..obs("priced", 10) };
        l.insert(&[obs("old", 10), long.clone(), reported, mystery, priced], &before).unwrap();
        assert_eq!(l.column_f64("old", "est_cost_usd"), None);
        let kept = l.column_str("priced", "rate_basis_id");
        assert_eq!(l.price_unpriced(&before).unwrap(), 0);
        assert_eq!(l.price_unpriced(&t).unwrap(), 2);
        let direct = |o: &UsageObservation| t.cost(o, &l.day_of(o.occurred_at_ms)).unwrap();
        assert_eq!(l.column_f64("old", "est_cost_usd"), Some(direct(&obs("old", 10)).usd));
        assert_eq!(l.column_f64("long", "est_cost_usd"), Some(direct(&long).usd));
        assert!(l.rate_basis_json(&l.column_str("long", "rate_basis_id").unwrap()).unwrap().contains("\"long\":true"));
        assert_eq!((l.column_f64("reported", "est_cost_usd"), l.column_f64("mystery", "est_cost_usd")), (None, None));
        assert_eq!(l.column_str("priced", "rate_basis_id"), kept);
        // The same table is not looked through again.
        l.insert(&[obs("late", 10)], &before).unwrap();
        assert_eq!(l.price_unpriced(&t).unwrap(), 0);
    }

    #[test]
    fn never_stores_text_or_paths() {
        let (l, _) = fresh();
        for col in l.columns("records") {
            assert!(!["text", "content", "message", "prompt", "cwd", "path"].contains(&col.as_str()), "{col}");
        }
        assert_eq!(cwd_hash("D:\\Projekty\\demo"), cwd_hash("d:/projekty/demo/"));
    }

    #[test]
    fn activity_checkpoints_counters_and_live_sessions_round_trip() {
        let (l, _) = fresh();
        l.record_activity(&TurnActivity {
            turn_id: "t:1".into(),
            thread_id: "t".into(),
            provider: "opencode".into(),
            at_ms: 5,
            has_usage: false,
        })
        .unwrap();
        let c = Checkpoint {
            file: "C:/x.jsonl".into(),
            size: 10,
            mtime_ms: 7,
            offset: 9,
            last_record: None,
            state_json: Some("{}".into()),
        };
        l.set_checkpoint(&c).unwrap();
        assert_eq!(l.checkpoint(Path::new("C:/x.jsonl")), Some(c));
        l.set_counter("codex:s1", &json!({"total": 5})).unwrap();
        assert_eq!(l.counter("codex:s1"), Some(json!({"total": 5})));
        l.claim_live("s1", "t", 100).unwrap();
        assert!(!l.is_live_at("s1", 99) && l.is_live_at("s1", 100));
        l.release_live("s1", 200).unwrap();
        assert!(!l.is_live_at("s1", 200));
    }

    #[test]
    fn a_broken_file_is_moved_aside_and_a_fresh_ledger_opens() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("ledger.sqlite");
        std::fs::write(&path, b"not a database at all, just bytes").unwrap();
        let l = Ledger::open(&path).unwrap();
        assert_eq!(l.count("records"), 0);
        assert!(
            std::fs::read_dir(dir.path()).unwrap().any(|e| e
                .unwrap()
                .file_name()
                .to_string_lossy()
                .starts_with("ledger.sqlite.broken-"))
        );
    }

    #[test]
    fn a_newer_schema_opens_read_only() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("ledger.sqlite");
        rusqlite::Connection::open(&path).unwrap().execute_batch("PRAGMA user_version = 2;").unwrap();
        let l = Ledger::open(&path).unwrap();
        assert!(l.status().read_only);
        assert!(matches!(l.insert(&[obs("k", 1)], &PriceTable::from_json(TABLE).unwrap()), Err(LedgerError::ReadOnly)));
    }

    #[test]
    fn reset_clears_records_but_keeps_live_sessions() {
        let (l, t) = fresh();
        l.insert(&[obs("k", 1)], &t).unwrap();
        l.claim_live("s1", "t", 1).unwrap();
        l.reset().unwrap();
        assert_eq!((l.count("records"), l.count("checkpoints"), l.count("live_sessions")), (0, 0, 1));
    }
}
