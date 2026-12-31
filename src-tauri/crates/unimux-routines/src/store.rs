//! `<data>/automation/routines.json`: the routines, their last runs and what the timer has to know after a restart.

use crate::calendar::MAX_DAYS;
use crate::model::{EarlierRuns, LOCAL_ZONE, Routine, RoutineRun, RunStatus};
use crate::schedule::{day_in, local_day};
use crate::timer::{MAX_FAILURES, STOPPED};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::BTreeMap;
use std::io;
use std::path::{Path, PathBuf};
use unimux_core::json_file::{
    JsonRead, backup_path, copy_aside, ensure_private_dir, newest_backup, read_json_file, write_private_file,
};
use unimux_core::newer_fields;

/// Version 2 has routines that 1.3.0 does not know ([`Routine::needs_version_2`]) and is written only while there is one: 1.3.0
/// then reads the others and never writes the file.
const FILE_VERSION: u32 = 2;
/// The files of this crate began with it.
const FIRST_VERSION: u32 = 1;
/// The fields of a routine that 1.3.0 drops when it writes the file of version 1 ([`newer_fields`]).
const NEWER_FIELDS: [&str; 4] = ["model", "oneThread", "threadId", "failures"];
/// Runs that are kept for each routine. Of the days before, one run stands for each, so the calendar has the whole month.
const KEPT_RUNS: usize = 50;

pub struct RoutineStore {
    path: PathBuf,
    read_only: bool,
    damaged_copy: Option<PathBuf>,
    pub(crate) data: Data,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Data {
    pub routines: Vec<Routine>,
    /// In the order they were added. The last due time of a routine here is how far its schedule was followed.
    pub runs: Vec<RoutineRun>,
    /// Since when routines are turned on; due times up to then do not count.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub enabled_at: Option<i64>,
    /// By routine id. A routine may start more often on a day than runs are kept.
    pub starts: BTreeMap<String, DayStarts>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub(crate) struct DayStarts {
    day: String,
    count: u32,
}

impl RoutineStore {
    /// Reads the file (nothing is created). A damaged one is kept as a backup next to it; the file of a newer version, and one
    /// that cannot be read, is never written.
    pub fn open(path: PathBuf) -> RoutineStore {
        let whole = |raw: &Value, is_broken: &mut bool| {
            let mut raw = raw.clone();
            if let Some(routines) = raw.get_mut("routines").and_then(Value::as_array_mut) {
                newer_fields::put_back(&path, routines);
            }
            decode(&raw, is_broken)
        };
        let Opened { data, read_only, damaged_copy } = open_file(&path, FILE_VERSION, whole);
        RoutineStore { path, read_only, damaged_copy, data }
    }

    /// The copy of the file when this start found it damaged.
    pub fn damaged_copy(&self) -> Option<&Path> {
        self.damaged_copy.as_deref()
    }

    pub fn read_only(&self) -> bool {
        self.read_only
    }

    pub(crate) fn write(&self) -> io::Result<()> {
        #[derive(Serialize)]
        struct File<'a> {
            version: u32,
            #[serde(flatten)]
            data: &'a Data,
        }
        if self.read_only {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        ensure_private_dir(self.path.parent().unwrap_or(Path::new("")))?;
        let is_new = self.data.routines.iter().any(Routine::needs_version_2);
        let version = if is_new { FILE_VERSION } else { FIRST_VERSION };
        newer_fields::keep(&self.path, self.data.routines.iter().map(|routine| (routine.id.clone(), newer_of(routine))))?;
        write_private_file(&self.path, &serde_json::to_string(&File { version, data: &self.data })?)
    }
}

fn newer_of(routine: &Routine) -> Map<String, Value> {
    let fields = serde_json::to_value(routine).unwrap_or_default();
    NEWER_FIELDS.iter().filter_map(|name| Some((name.to_string(), fields.get(name)?.clone()))).collect()
}

/// What [`open_file`] read.
pub(crate) struct Opened<T> {
    pub data: T,
    /// The file must not be written.
    pub read_only: bool,
    /// The copy of a file that this start found damaged.
    pub damaged_copy: Option<PathBuf>,
}

/// Reads a file of any version up to `known`, or of a newer one, with `decode`, which leaves out what is broken and says so in its second
/// argument. A damaged file is kept as a backup, and so is one of which something was left out: the next write drops that.
pub(crate) fn open_file<T>(path: &Path, known: u32, decode: impl Fn(&Value, &mut bool) -> T) -> Opened<T> {
    let (raw, mut read_only, mut damaged_copy) = read_versioned(path, known);
    let mut is_broken = false;
    let data = decode(&raw, &mut is_broken);
    if is_broken && !read_only {
        match std::fs::read(path).and_then(|bytes| copy_aside(path, &bytes)) {
            Ok(copy) => damaged_copy = copy,
            Err(_) => read_only = true,
        }
    }
    Opened { data, read_only, damaged_copy }
}

/// The JSON of a file (null without one), whether the file must not be written, and the backup of a damaged one.
fn read_versioned(path: &Path, known: u32) -> (Value, bool, Option<PathBuf>) {
    let raw = match read_json_file(path) {
        JsonRead::Value(raw) => raw,
        JsonRead::Missing => return (Value::Null, false, None),
        // Still there: it could not be read or moved away.
        JsonRead::Failed if path.exists() => return (Value::Null, true, None),
        JsonRead::Failed => return (Value::Null, false, newest_backup(path)),
    };
    match raw["version"].as_f64() {
        Some(version) if version >= f64::from(FIRST_VERSION) => (raw, version > f64::from(known), None),
        _ => {
            let copy = backup_path(path);
            let is_moved = std::fs::rename(path, &copy).is_ok();
            (Value::Null, !is_moved, is_moved.then_some(copy))
        }
    }
}

/// Leaves out what is broken, and says so.
pub(crate) fn read_list<T: for<'de> Deserialize<'de>>(raw: &Value, is_broken: &mut bool) -> Vec<T> {
    let items = raw.as_array().map(Vec::as_slice).unwrap_or_default();
    let read: Vec<T> = items.iter().filter_map(|item| T::deserialize(item).ok()).collect();
    *is_broken |= read.len() < items.len() || !(raw.is_array() || raw.is_null());
    read
}

fn decode(raw: &Value, is_broken: &mut bool) -> Data {
    Data {
        routines: read_list(&raw["routines"], is_broken),
        runs: read_list(&raw["runs"], is_broken),
        enabled_at: raw["enabledAt"].as_i64(),
        starts: BTreeMap::deserialize(&raw["starts"]).unwrap_or_default(),
    }
}

impl Data {
    pub fn routine(&self, id: &str) -> Option<&Routine> {
        self.routines.iter().find(|routine| routine.id == id)
    }

    pub fn runs_of<'a>(&'a self, routine_id: &'a str) -> impl DoubleEndedIterator<Item = &'a RoutineRun> {
        self.runs.iter().filter(move |run| run.routine_id == routine_id)
    }

    pub fn run(&mut self, run_id: &str) -> Option<&mut RoutineRun> {
        self.runs.iter_mut().find(|run| run.id == run_id)
    }

    /// The last runs of a routine, the oldest first.
    pub fn history(&self, routine_id: &str) -> Vec<RoutineRun> {
        let mut runs: Vec<_> = self.runs_of(routine_id).rev().take(KEPT_RUNS).cloned().collect();
        runs.reverse();
        runs
    }

    /// Adds a run that is due and answers its id. The oldest ones that have ended make room.
    pub fn add_run(&mut self, routine_id: &str, due_at: i64) -> String {
        let id = uuid::Uuid::new_v4().to_string();
        self.runs.push(RoutineRun {
            id: id.clone(),
            routine_id: routine_id.into(),
            due_at,
            started_at: None,
            ended_at: None,
            status: RunStatus::Queued,
            reason: None,
            thread_id: None,
            cell_id: None,
            resume_at: None,
            waiting_prompt: None,
            agreed: None,
            by_user: false,
            payload: None,
            workflow_run_id: None,
            earlier: None,
        });
        self.make_room(routine_id, due_at);
        id
    }

    /// Leaves one run of each day that is older than the last [`KEPT_RUNS`], and none that no month shows any more.
    fn make_room(&mut self, routine_id: &str, now: i64) {
        let day = |run: &RoutineRun| day_in(LOCAL_ZONE, run.due_at);
        let its = self.runs.iter().enumerate().filter(|(_, run)| run.routine_id == routine_id);
        let its: Vec<_> = its.map(|(i, run)| (i, day(run))).collect();
        let surplus = its.len().saturating_sub(KEPT_RUNS);
        let old: Vec<_> = its.iter().copied().filter(|&(i, _)| !self.runs[i].is_open()).take(surplus).collect();
        let mut gone = Vec::new();
        for (i, day) in old {
            let run = &self.runs[i];
            let EarlierRuns { count, failed } = run.earlier.unwrap_or_default();
            let has_failed = u32::from(run.status == RunStatus::Failed);
            if run.due_at < now.saturating_sub(MAX_DAYS * 24 * 3_600_000) {
                gone.push(i);
            } else if let Some(&(next, _)) = its.iter().find(|(next, other)| *next > i && *other == day) {
                let earlier = self.runs[next].earlier.get_or_insert_default();
                (earlier.count, earlier.failed) = (earlier.count + count + 1, earlier.failed + failed + has_failed);
                gone.push(i);
            }
        }
        for i in gone.into_iter().rev() {
            self.runs.remove(i);
        }
    }

    pub fn end_run(&mut self, run_id: &str, status: RunStatus, reason: Option<&str>, now: i64) {
        if let Some(run) = self.run(run_id) {
            run.end(status, reason, now);
        }
    }

    /// Notes for its routine how a run ended. After [`MAX_FAILURES`] that failed in a row the routine is paused, and the answer
    /// is its id and its name. A run that the user started or stopped does not count as failed.
    pub fn count_end(&mut self, run_id: &str) -> Option<(String, String)> {
        let run = self.run(run_id)?.clone();
        let routine = self.routines.iter_mut().find(|routine| routine.id == run.routine_id)?;
        match run.status {
            RunStatus::Completed | RunStatus::NoUpdate | RunStatus::Sent => routine.failures = 0,
            RunStatus::Failed if run.counts_as_failed() => routine.failures += 1,
            _ => return None,
        }
        if routine.failures < MAX_FAILURES || !routine.enabled {
            return None;
        }
        routine.enabled = false;
        // An editor that shows it as it was must not turn it on again unseen.
        routine.updated_at = run.ended_at.unwrap_or(routine.updated_at).max(routine.updated_at + 1);
        let gave_up = (routine.id.clone(), routine.name.clone());
        self.drop_waiting(Some(&gave_up.0), run.ended_at.unwrap_or_default());
        Some(gave_up)
    }

    /// A run whose workflow failed, was taken up again there and ended well. Only what failed after it still counts in a row; a
    /// routine that was paused for its failures stays so until the user turns it on. False for any other run.
    pub fn mend(&mut self, run_id: &str, now: i64) -> bool {
        let Some(at) = self.runs.iter().position(|run| run.id == run_id && run.has_failed_workflow()) else { return false };
        self.runs[at].end(RunStatus::Completed, None, now);
        let its = &self.runs[at].routine_id;
        let since = self.runs[at..].iter().filter(|run| run.routine_id == *its && run.counts_as_failed()).count();
        if let Some(routine) = self.routines.iter_mut().find(|routine| routine.id == *its) {
            routine.failures = routine.failures.min(u32::try_from(since).unwrap_or(u32::MAX));
        }
        true
    }

    /// Skips a run unless it started or ended meanwhile.
    pub fn end_pending(&mut self, run_id: &str, reason: &str, now: i64) -> bool {
        let run = self.run(run_id).filter(|run| run.is_pending());
        run.map(|run| run.end(RunStatus::Skipped, Some(reason), now)).is_some()
    }

    /// A prompt that waits in a cell holds no other run back: the cell may not be opened for days.
    pub fn busy(&self, routine_id: &str) -> bool {
        self.runs_of(routine_id).any(|run| run.is_open() && !run.waits_in_cell())
    }

    pub fn capped(&self, routine: &Routine, now: i64) -> bool {
        let today = self.starts.get(&routine.id).filter(|starts| starts.day == local_day(routine, now));
        today.map_or(0, |starts| starts.count) >= routine.max_runs_per_day
    }

    pub fn count_start(&mut self, routine: &Routine, now: i64) {
        let day = local_day(routine, now);
        let starts = self.starts.entry(routine.id.clone()).or_default();
        let before = if starts.day == day { starts.count } else { 0 };
        *starts = DayStarts { day, count: before + 1 };
    }

    /// The time up to which the schedule of a routine was followed.
    pub fn followed_until(&self, routine: &Routine, now: i64) -> i64 {
        // The clock was set back when a run is due after `now`. It counts again once that time comes, so it is not repeated.
        let runs = self.runs_of(&routine.id).map(|run| run.due_at).filter(|due_at| *due_at <= now);
        runs.chain([routine.updated_at]).chain(self.enabled_at).max().unwrap_or(now)
    }

    /// After the clock was set back, times of the future would keep the routines from running. Answers whether there were any.
    pub fn mend_times(&mut self, now: i64) -> bool {
        let times = self.routines.iter_mut().map(|routine| &mut routine.updated_at).chain(&mut self.enabled_at);
        let mut mended = false;
        for time in times.filter(|time| **time > now) {
            (*time, mended) = (now, true);
        }
        mended
    }

    /// Ends the runs that did not start yet, of one routine or of all.
    pub fn drop_waiting(&mut self, routine_id: Option<&str>, now: i64) -> bool {
        let mut dropped = false;
        for run in self.runs.iter_mut().filter(|run| routine_id.is_none_or(|id| run.routine_id == id) && run.is_pending()) {
            run.end(RunStatus::Skipped, Some("disabled"), now);
            dropped = true;
        }
        dropped
    }
}

impl RoutineRun {
    pub(crate) fn is_open(&self) -> bool {
        matches!(self.status, RunStatus::Queued | RunStatus::WaitingForReset | RunStatus::Running)
    }

    /// Nothing was asked of the agent yet.
    pub(crate) fn is_pending(&self) -> bool {
        self.is_open() && self.started_at.is_none()
    }

    /// Its prompt is in the queue of a cell, or a new cell will start with it.
    pub fn waits_in_cell(&self) -> bool {
        self.status == RunStatus::Queued && self.cell_id.is_some()
    }

    /// The user can take its workflow up again.
    pub fn has_failed_workflow(&self) -> bool {
        self.status == RunStatus::Failed && self.workflow_run_id.is_some()
    }

    /// A run that the user started or stopped is no failure of its routine.
    fn counts_as_failed(&self) -> bool {
        self.status == RunStatus::Failed && !self.by_user && self.reason.as_deref() != Some(STOPPED)
    }

    pub(crate) fn end(&mut self, status: RunStatus, reason: Option<&str>, now: i64) {
        (self.status, self.reason) = (status, reason.map(Into::into));
        (self.ended_at, self.resume_at, self.waiting_prompt, self.payload) = (Some(now), None, None, None);
    }
}
