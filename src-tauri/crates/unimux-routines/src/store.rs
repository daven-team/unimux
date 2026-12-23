//! `<data>/automation/routines.json`: the routines, their last runs and what the timer has to know after a restart.

use crate::model::{Routine, RoutineRun, RunStatus};
use crate::schedule::local_day;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;
use std::io;
use std::path::{Path, PathBuf};
use unimux_core::json_file::{JsonRead, backup_path, ensure_private_dir, read_json_file, write_private_file};

const FILE_VERSION: u32 = 1;
/// Runs that are kept for each routine.
const KEPT_RUNS: usize = 50;

pub struct RoutineStore {
    path: PathBuf,
    read_only: bool,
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
        let (raw, read_only) = read_versioned(&path, FILE_VERSION);
        RoutineStore { path, read_only, data: decode(&raw) }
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
        write_private_file(&self.path, &serde_json::to_string(&File { version: FILE_VERSION, data: &self.data })?)
    }
}

/// The JSON of a file (null without one) and whether the file must not be written. A damaged one is kept as a backup.
pub(crate) fn read_versioned(path: &Path, known: u32) -> (Value, bool) {
    let raw = match read_json_file(path) {
        JsonRead::Value(raw) => raw,
        JsonRead::Missing => return (Value::Null, false),
        // Still there: it could not be read or moved away.
        JsonRead::Failed => return (Value::Null, path.exists()),
    };
    match raw["version"].as_f64() {
        Some(version) if version >= f64::from(known) => (raw, version > f64::from(known)),
        _ => (Value::Null, std::fs::rename(path, backup_path(path)).is_err()),
    }
}

/// Leaves out what is broken.
pub(crate) fn read_list<T: for<'de> Deserialize<'de>>(raw: &Value) -> Vec<T> {
    raw.as_array().into_iter().flatten().filter_map(|item| T::deserialize(item).ok()).collect()
}

fn decode(raw: &Value) -> Data {
    Data {
        routines: read_list(&raw["routines"]),
        runs: read_list(&raw["runs"]),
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
        });
        let mut surplus = self.runs_of(routine_id).count().saturating_sub(KEPT_RUNS);
        self.runs.retain(|run| {
            let old = surplus > 0 && run.routine_id == routine_id && !run.is_open();
            surplus -= usize::from(old);
            !old
        });
        id
    }

    pub fn end_run(&mut self, run_id: &str, status: RunStatus, reason: &str, now: i64) {
        if let Some(run) = self.run(run_id) {
            run.end(status, Some(reason), now);
        }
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

    pub(crate) fn end(&mut self, status: RunStatus, reason: Option<&str>, now: i64) {
        (self.status, self.reason) = (status, reason.map(Into::into));
        (self.ended_at, self.resume_at, self.waiting_prompt) = (Some(now), None, None);
    }
}
