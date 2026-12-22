//! unimux 1.3.0: routines (schedules, timers, workflows, conditions and waits).
pub const CRATE_PURPOSE: &str = "routines and workflows";

pub mod cron;
pub mod model;
pub mod schedule;

pub use model::{CellMode, LimitPolicy, MissedPolicy, Routine, RoutineRun, RoutineTarget, RunStatus, Schedule, ScriptRef};
pub use schedule::{due_between, next_due, validate};

#[cfg(test)]
mod tests {
    #[test]
    fn crate_is_in_the_workspace() {
        assert_eq!(super::CRATE_PURPOSE, "routines and workflows");
    }
}
