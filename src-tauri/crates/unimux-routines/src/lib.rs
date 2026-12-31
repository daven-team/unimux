//! unimux 1.3.0: routines (schedules, timers, workflows, conditions and waits).
pub const CRATE_PURPOSE: &str = "routines and workflows";

pub mod calendar;
pub mod condition;
pub mod cron;
pub mod hook;
pub mod model;
pub mod outputs;
pub mod runner;
pub mod schedule;
pub mod store;
pub mod timer;
pub mod waits;
pub mod workflow;
pub mod workflow_store;

pub use calendar::{CalendarEntry, EntryState};
pub use condition::{CmpOp, Condition, Operand, eval_condition, parse_condition};
pub use model::{
    Agreed, CellMode, EarlierRuns, HookToken, LimitPolicy, MissedPolicy, Routine, RoutineModel, RoutineRun, RoutineTarget,
    RunStatus, Schedule, ScriptOutcomeView, ScriptRef,
};
pub use outputs::{OutputDecl, OutputKind, answer_format, check_answer, parse_answer_text, parse_outputs, text_rule};
pub use runner::{
    AFTER_RESET_MS, NOT_RUNNING, PAUSED, RunError, RunState, StepRecord, TryError, WaitsFor, WorkflowDeps, WorkflowRunState,
    WorkflowRunner,
};
pub use schedule::{clock_text, due_between, next_due, time_at, validate};
pub use store::RoutineStore;
pub use timer::{
    MAX_FAILURES, OVERLAP, RUNS_WORKFLOW, RoutineDeps, RoutineEngine, SAME_RESET_MS, TurnResult, WAITS_THERE, run_timer,
    sleep_for, sleep_until,
};
pub use waits::{
    PAYLOAD_CAP, Wait, WaitOwner, WaitStatus, WaitStore, is_wait_id, notify_argv, notify_command_line, notify_powershell_line,
    wrap_payload,
};
pub use workflow::{Place, PromptTarget, Step, Trigger, Workflow, render_template, validate_workflow};
pub use workflow_store::WorkflowStore;

#[cfg(test)]
mod tests {
    #[test]
    fn crate_is_in_the_workspace() {
        assert_eq!(super::CRATE_PURPOSE, "routines and workflows");
    }
}
