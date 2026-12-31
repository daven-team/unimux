//! What the calendar of the automations shows: the runs that were and the times that are planned. The JSON shapes are mirrored in
//! `src/shared/routines.ts`.
use std::collections::BTreeMap;
use std::ops::Range;

use jiff::civil::Date;
use jiff::{Timestamp, tz::TimeZone};
use serde::{Serialize, Serializer};

use crate::model::{Routine, RoutineRun, RunStatus};
use crate::schedule::due_between;

const DAY_MS: i64 = 24 * 3_600_000;
/// The longest time one question may cover, in days.
pub const MAX_DAYS: i64 = 45;
pub const MAX_ENTRIES: usize = 2000;
/// More of one routine on one day become one entry.
const MAX_OF_A_DAY: usize = 4;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CalendarEntry {
    pub routine_id: String,
    pub at: i64,
    /// So many runs of a day in one entry.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub count: Option<u32>,
    /// How many of them failed.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub failed: Option<u32>,
    pub state: EntryState,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub run_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub thread_id: Option<String>,
    /// The run of the workflow that this one started.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub workflow_run_id: Option<String>,
}

/// `planned` or the status of a run.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EntryState {
    Planned,
    Run(RunStatus),
}

impl Serialize for EntryState {
    fn serialize<S: Serializer>(&self, to: S) -> Result<S::Ok, S::Error> {
        match self {
            EntryState::Planned => to.serialize_str("planned"),
            EntryState::Run(status) => status.serialize(to),
        }
    }
}

/// The runs of a routine on one day, and the times it is planned for.
type Day<'a> = (Vec<&'a RoutineRun>, Vec<i64>);

/// The runs that were due in `span`, and what is planned there after `now` (`None`: nothing starts by itself). The days are
/// those of `zone`. At most [`MAX_DAYS`] from the start of `span`, the earliest entry first.
pub fn entries(
    routines: &[Routine],
    runs: &[RoutineRun],
    span: Range<i64>,
    now: Option<i64>,
    zone: &TimeZone,
) -> Vec<CalendarEntry> {
    // One hour more: a day with a change of the clock can have 25.
    let to = span.end.min(span.start.saturating_add(MAX_DAYS * DAY_MS + 3_600_000));
    let mut days: BTreeMap<(&str, Date), Day> = BTreeMap::new();
    let day_of = |at: i64| zone.to_datetime(Timestamp::from_millisecond(at).unwrap_or_default()).date();
    for run in runs.iter().filter(|run| (span.start..to).contains(&run.due_at)) {
        days.entry((&run.routine_id, day_of(run.due_at))).or_default().0.push(run);
    }
    let plans = now.map(|now| now.max(span.start.saturating_sub(1)));
    for (routine, from) in routines.iter().filter_map(|routine| Some((routine, plans?))) {
        for at in due_between(routine, from, to.saturating_sub(1), usize::MAX) {
            days.entry((&routine.id, day_of(at))).or_default().1.push(at);
        }
    }
    let shown = |most: usize| {
        let of_day = |((id, _), (runs, planned)): (&(&str, Date), &Day)| {
            let is_one = runs.len() + planned.len() > most;
            [runs_of_a_day(id, runs, is_one), plans_of_a_day(id, planned, is_one)].concat()
        };
        days.iter().flat_map(of_day).collect::<Vec<_>>()
    };
    let mut all = shown(MAX_OF_A_DAY);
    if all.len() > MAX_ENTRIES {
        all = shown(1);
    }
    all.sort_by_key(|entry| entry.at);
    all.truncate(MAX_ENTRIES);
    all
}

fn entry(routine_id: &str, at: i64, state: EntryState) -> CalendarEntry {
    CalendarEntry {
        routine_id: routine_id.into(),
        at,
        count: None,
        failed: None,
        state,
        run_id: None,
        thread_id: None,
        workflow_run_id: None,
    }
}

fn plans_of_a_day(routine_id: &str, planned: &[i64], is_one: bool) -> Vec<CalendarEntry> {
    match planned {
        [first, _, ..] if is_one => {
            let count = u32::try_from(planned.len()).ok();
            vec![CalendarEntry { count, ..entry(routine_id, *first, EntryState::Planned) }]
        }
        _ => planned.iter().map(|at| entry(routine_id, *at, EntryState::Planned)).collect(),
    }
}

/// One entry says what matters most of its runs: that one failed, then that one still runs.
fn runs_of_a_day(routine_id: &str, runs: &[&RoutineRun], is_one: bool) -> Vec<CalendarEntry> {
    let of_run = |run: &RoutineRun| CalendarEntry {
        run_id: Some(run.id.clone()),
        thread_id: run.thread_id.clone(),
        workflow_run_id: run.workflow_run_id.clone(),
        ..entry(routine_id, run.due_at, EntryState::Run(run.status))
    };
    let forgotten = runs.iter().any(|run| run.earlier.is_some());
    // One run is no "1 times", also where the rest of the day is still to come.
    if !forgotten && (!is_one || runs.len() < 2) {
        return runs.iter().map(|run| of_run(run)).collect();
    }
    let earlier =
        |of: fn(&crate::model::EarlierRuns) -> u32| runs.iter().filter_map(|run| run.earlier.as_ref()).map(of).sum::<u32>();
    let many = |count: usize| u32::try_from(count).unwrap_or(u32::MAX);
    let count = many(runs.len()).saturating_add(earlier(|earlier| earlier.count));
    let failed = many(runs.iter().filter(|run| run.status == RunStatus::Failed).count()) + earlier(|earlier| earlier.failed);
    let weight = |run: &&&RoutineRun| match run.status {
        RunStatus::Failed => 4,
        RunStatus::Queued | RunStatus::WaitingForReset | RunStatus::Running => 3,
        RunStatus::Completed | RunStatus::Sent => 2,
        RunStatus::NoUpdate => 1,
        RunStatus::Skipped => 0,
    };
    let Some(told) = runs.iter().max_by_key(weight) else { return Vec::new() };
    let state = if failed > 0 { EntryState::Run(RunStatus::Failed) } else { EntryState::Run(told.status) };
    let at = runs.iter().map(|run| run.due_at).min().unwrap_or(told.due_at);
    vec![CalendarEntry { at, count: Some(count), failed: (failed > 0).then_some(failed), state, ..of_run(told) }]
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{EarlierRuns, Schedule};
    use serde_json::json;

    const HOUR: i64 = 3_600_000;
    /// 2027-03-27 00:00 in Warsaw; the clock changes in the next night.
    const DAY: i64 = 1_806_102_000_000;

    fn warsaw() -> TimeZone {
        TimeZone::get("Europe/Warsaw").unwrap()
    }

    fn routine(id: &str, schedule: Schedule) -> Routine {
        let target = json!({ "kind": "agent", "agentRef": "builtin:claude", "projectId": "p" });
        let least = json!({ "id": id, "name": id, "enabled": true, "prompt": "p", "target": target, "schedule": schedule, "timezone": "Europe/Warsaw" });
        serde_json::from_value(least).unwrap()
    }

    fn daily(id: &str) -> Routine {
        routine(id, Schedule::Daily { time: "09:00".into() })
    }

    fn run(id: &str, due_at: i64, status: &str) -> RoutineRun {
        serde_json::from_value(
            json!({ "id": id, "routineId": "r", "dueAt": due_at, "status": status, "threadId": format!("t-{id}") }),
        )
        .unwrap()
    }

    fn told(entries: &[CalendarEntry]) -> Vec<(i64, Option<u32>, EntryState)> {
        entries.iter().map(|entry| ((entry.at - DAY) / HOUR, entry.count, entry.state)).collect()
    }

    #[test]
    fn an_entry_has_the_shape_of_the_window() {
        assert_eq!(json!(entry("r", 5, EntryState::Planned)), json!({ "routineId": "r", "at": 5, "state": "planned" }));
        let done = CalendarEntry {
            count: Some(3),
            failed: Some(1),
            run_id: Some("x".into()),
            workflow_run_id: Some("w".into()),
            ..entry("r", 5, EntryState::Run(RunStatus::NoUpdate))
        };
        assert_eq!(
            json!(done),
            json!({ "routineId": "r", "at": 5, "count": 3, "failed": 1, "state": "noUpdate", "runId": "x", "workflowRunId": "w" })
        );
    }

    #[test]
    fn days_before_now_have_runs_and_days_after_it_plans() {
        let routines = [daily("r"), Routine { enabled: false, ..daily("off") }, routine("hook", Schedule::Webhook)];
        let runs =
            [run("old", DAY - HOUR, "completed"), run("a", DAY + 9 * HOUR, "failed"), run("late", DAY + 72 * HOUR, "queued")];
        let now = DAY + 10 * HOUR;
        let all = entries(&routines, &runs, DAY..DAY + 71 * HOUR, Some(now), &warsaw());
        // The night with the change of the clock is one hour short.
        assert_eq!(
            told(&all),
            [(9, None, EntryState::Run(RunStatus::Failed)), (32, None, EntryState::Planned), (56, None, EntryState::Planned)]
        );
        assert_eq!((all[0].run_id.as_deref(), all[0].thread_id.as_deref()), (Some("a"), Some("t-a")));
        assert_eq!(entries(&routines, &runs, DAY..DAY + 71 * HOUR, None, &warsaw()).len(), 1, "nothing starts by itself");
        // The end does not belong to it, the start does.
        assert_eq!(entries(&routines, &[], DAY + 9 * HOUR..DAY + 32 * HOUR, Some(0), &warsaw()).len(), 1);
    }

    #[test]
    fn more_than_four_of_a_day_are_one_entry() {
        let often = |minutes| routine("r", Schedule::Interval { minutes, anchor: DAY });
        let day = |routine: Routine| entries(&[routine], &[], DAY..DAY + 24 * HOUR, Some(DAY - 1), &warsaw());
        assert_eq!(told(&day(often(360))).len(), 4);
        assert_eq!(told(&day(often(10))), [(0, Some(144), EntryState::Planned)]);
        // Each day by the clock of the computer, also the short one.
        let two = entries(&[often(10)], &[], DAY..DAY + 47 * HOUR, Some(DAY - 1), &warsaw());
        assert_eq!(told(&two), [(0, Some(144), EntryState::Planned), (24, Some(138), EntryState::Planned)]);
    }

    #[test]
    fn many_runs_of_a_day_say_that_one_failed_or_still_runs() {
        let of = |states: [&str; 5]| {
            let runs: Vec<_> = (0..5).map(|i| run(&i.to_string(), DAY + i * HOUR, states[i as usize])).collect();
            entries(&[], &runs, DAY..DAY + 24 * HOUR, None, &warsaw())
        };
        let failed = of(["completed", "failed", "completed", "running", "completed"]);
        assert_eq!(told(&failed), [(0, Some(5), EntryState::Run(RunStatus::Failed))]);
        assert_eq!((failed[0].failed, failed[0].run_id.as_deref()), (Some(1), Some("1")));
        assert_eq!(
            of(["completed", "skipped", "completed", "running", "completed"])[0].state,
            EntryState::Run(RunStatus::Running)
        );
        let done = of(["completed", "completed", "noUpdate", "skipped", "skipped"]);
        assert_eq!(
            (done[0].state, done[0].failed, done[0].run_id.as_deref()),
            (EntryState::Run(RunStatus::Completed), None, Some("1"))
        );
        // Today: what ran and what comes stay two entries.
        let runs = [run("a", DAY, "completed"), run("b", DAY + HOUR, "completed")];
        let hourly = routine("r", Schedule::Hourly { minute: 0 });
        let today = entries(std::slice::from_ref(&hourly), &runs, DAY..DAY + 24 * HOUR, Some(DAY + HOUR), &warsaw());
        assert_eq!(told(&today), [(0, Some(2), EntryState::Run(RunStatus::Completed)), (2, Some(22), EntryState::Planned)]);
        let first = entries(&[hourly], &runs[..1], DAY..DAY + 24 * HOUR, Some(DAY), &warsaw());
        assert_eq!(told(&first)[0], (0, None, EntryState::Run(RunStatus::Completed)), "no \"1 times\"");
    }

    #[test]
    fn a_run_that_stands_for_its_day_counts_the_forgotten_ones() {
        let last = RoutineRun { earlier: Some(EarlierRuns { count: 23, failed: 2 }), ..run("a", DAY + 23 * HOUR, "completed") };
        let all = entries(&[], &[last], DAY..DAY + 24 * HOUR, None, &warsaw());
        assert_eq!(told(&all), [(23, Some(24), EntryState::Run(RunStatus::Failed))]);
        assert_eq!((all[0].failed, all[0].thread_id.as_deref()), (Some(2), Some("t-a")));
    }

    #[test]
    fn a_question_has_an_end() {
        let all = entries(&[daily("r")], &[], DAY..i64::MAX, Some(DAY - 1), &warsaw());
        assert_eq!(all.len(), 45);
        // Four a day of twenty routines are too many: then each has one entry a day.
        let four: Vec<_> = (0..20).map(|i| routine(&format!("r{i}"), Schedule::Interval { minutes: 360, anchor: DAY })).collect();
        let crowded = entries(&four, &[], DAY..DAY + 40 * DAY_MS, Some(DAY - 1), &warsaw());
        assert!(crowded.len() <= 20 * 41 && crowded.iter().any(|entry| entry.count == Some(4)), "{}", crowded.len());
    }
}
