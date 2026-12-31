//! Routines: prompts that run on a schedule. The JSON shapes are mirrored in `src/shared/routines.ts`.

use serde::{Deserialize, Serialize};
pub use unimux_dashboard::scripts::{ScriptOutcomeView, ScriptRef};

pub const DEFAULT_RUNS_PER_DAY: u32 = 24;
/// The value of [`Routine::timezone`] that follows the time zone of the system.
pub const LOCAL_ZONE: &str = "local";

/// Only what makes a routine is required; a missing `enabled` is off, so nothing starts by an omission.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Routine {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub enabled: bool,
    pub target: RoutineTarget,
    pub prompt: String,
    pub schedule: Schedule,
    /// [`LOCAL_ZONE`] or an IANA name.
    #[serde(default = "local_zone")]
    pub timezone: String,
    #[serde(default)]
    pub missed_policy: MissedPolicy,
    #[serde(default)]
    pub limit_policy: LimitPolicy,
    /// A consented script that decides before a run whether the agent is needed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub check_script: Option<ScriptRef>,
    /// The agent may end a run without posting anything.
    #[serde(default)]
    pub quiet: bool,
    #[serde(default = "default_runs_per_day")]
    pub max_runs_per_day: u32,
    #[serde(default)]
    pub created_at: i64,
    #[serde(default)]
    pub updated_at: i64,
    /// The cell a `reuse` routine used last.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cell_id: Option<String>,
    /// What its runs work with instead of the choice of the agent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<RoutineModel>,
    /// Every run goes on in the same thread ([`Self::thread_id`]).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub one_thread: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thread_id: Option<String>,
    /// The secret of [`Schedule::Webhook`]. Never in a list for a window or an agent ([`Self::without_token`]).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hook_token: Option<HookToken>,
    /// The failed runs in a row.
    #[serde(default, skip_serializing_if = "is_zero")]
    pub failures: u32,
}

impl Routine {
    pub fn without_token(self) -> Routine {
        Routine { hook_token: None, ..self }
    }

    /// Whether 1.3.0 does not know what it is: the file gets version 2 for it.
    pub(crate) fn needs_version_2(&self) -> bool {
        self.schedule == Schedule::Webhook || matches!(self.target, RoutineTarget::Workflow { .. })
    }
}

/// See [`Routine::hook_token`]. It never shows up in a log: `{:?}` does not say it.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(transparent)]
pub struct HookToken(pub String);

impl std::ops::Deref for HookToken {
    type Target = str;

    fn deref(&self) -> &str {
        &self.0
    }
}

impl std::fmt::Debug for HookToken {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("HookToken")
    }
}

/// See [`Routine::model`]. `None`: the model the program takes by itself, the effort the model has by itself.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoutineModel {
    pub provider: String,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub effort: Option<String>,
}

fn is_zero(count: &u32) -> bool {
    *count == 0
}

fn local_zone() -> String {
    LOCAL_ZONE.into()
}

fn default_runs_per_day() -> u32 {
    DEFAULT_RUNS_PER_DAY
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum RoutineTarget {
    /// A new thread of an agent (Agent mode).
    Agent { agent_ref: String, project_id: String },
    /// A CLI in the project's grid.
    Cell { project_id: String, profile_id: String, cell_mode: CellMode },
    /// A run of a workflow, which has its own prompts. Since version 2 of the file.
    Workflow { workflow_id: String, project_id: String },
}

impl RoutineTarget {
    pub fn project_id(&self) -> &str {
        match self {
            RoutineTarget::Agent { project_id, .. }
            | RoutineTarget::Cell { project_id, .. }
            | RoutineTarget::Workflow { project_id, .. } => project_id,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CellMode {
    Reuse,
    New,
}

/// Times are wall-clock times ("HH:MM") in the routine's time zone, `anchor` and `at` are ms since the epoch.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Schedule {
    Hourly {
        minute: u8,
    },
    Daily {
        time: String,
    },
    Weekdays {
        time: String,
    },
    /// Day 0 is Sunday.
    Weekly {
        day: u8,
        time: String,
    },
    /// A day past the end of a month runs on its last day.
    Monthly {
        day: u8,
        time: String,
    },
    Interval {
        minutes: u32,
        anchor: i64,
    },
    Once {
        at: i64,
    },
    Cron {
        expr: String,
    },
    /// Never by the clock: a request to the address of the routine starts it. Since version 2 of the file.
    Webhook,
}

/// What happens to a due time that passed while unimux did not run.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum MissedPolicy {
    #[default]
    Skip,
    RunOnce,
}

/// What happens when the provider's usage limit is reached at the due time.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LimitPolicy {
    #[default]
    WaitForReset,
    Skip,
    OtherAccount,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoutineRun {
    pub id: String,
    pub routine_id: String,
    pub due_at: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub started_at: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ended_at: Option<i64>,
    pub status: RunStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thread_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cell_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resume_at: Option<i64>,
    /// The prompt while it waits in a cell: the user may edit the routine meanwhile.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub waiting_prompt: Option<String>,
    /// Only of a run that an agent started: what the user agreed to for it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agreed: Option<Vec<Agreed>>,
    /// The user started it and sees how it goes, so it does not count for [`Routine::failures`].
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub by_user: bool,
    /// What came with the request of a webhook, until the agent has it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub payload: Option<String>,
    /// The run of a workflow that this one started.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workflow_run_id: Option<String>,
    /// The runs of the same day that are not kept themselves.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub earlier: Option<EarlierRuns>,
}

/// See [`RoutineRun::earlier`].
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct EarlierRuns {
    pub count: u32,
    pub failed: u32,
}

/// A routine or a workflow in which an agent has full access, as it was when the user agreed that an agent sets it off.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Agreed {
    pub id: String,
    /// The version of a workflow, `updatedAt` of a routine.
    pub version: i64,
    /// Who of it had full access.
    pub full_access: Vec<String>,
}

impl Agreed {
    /// Whether `now` may start: nobody of it has full access, or the user agreed to exactly this.
    pub fn allows(agreed: &[Agreed], now: &Agreed) -> bool {
        let covers = |then: &Agreed| {
            then.id == now.id && then.version == now.version && now.full_access.iter().all(|who| then.full_access.contains(who))
        };
        now.full_access.is_empty() || agreed.iter().any(covers)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RunStatus {
    /// It starts, or its prompt waits in a cell until the CLI there can take it (with `cell_id`).
    Queued,
    WaitingForReset,
    Running,
    /// The CLI in a cell has the prompt; its end is not tracked.
    Sent,
    Completed,
    NoUpdate,
    Skipped,
    Failed,
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn missing_fields_get_the_defaults() {
        let target = json!({"kind": "cell", "projectId": "p", "profileId": "claude", "cellMode": "reuse"});
        let least = json!({"id": "r", "name": "n", "prompt": "p", "target": target, "schedule": {"kind": "hourly", "minute": 5}});
        let r: Routine = serde_json::from_value(least).unwrap();
        assert!(!r.enabled && !r.quiet);
        assert_eq!((r.timezone.as_str(), r.max_runs_per_day), ("local", 24));
        assert_eq!((r.missed_policy, r.limit_policy), (MissedPolicy::Skip, LimitPolicy::WaitForReset));
        let written = serde_json::to_value(&r).unwrap();
        assert_eq!(written["target"], target);
        assert!(written.get("checkScript").is_none() && written.get("cellId").is_none());
        assert_eq!(serde_json::from_value::<Routine>(written).unwrap(), r);
    }

    #[test]
    fn the_fields_of_1_3_1_come_back_and_are_left_out_when_they_say_nothing() {
        let whole = json!({
            "id": "r", "name": "n", "enabled": true, "prompt": "", "schedule": { "kind": "webhook" }, "timezone": "local",
            "target": { "kind": "workflow", "workflowId": "w", "projectId": "p" }, "missedPolicy": "skip", "limitPolicy": "skip",
            "quiet": false, "maxRunsPerDay": 24, "createdAt": 1, "updatedAt": 2, "oneThread": true, "threadId": "t",
            "model": { "provider": "claude", "model": "opus[1m]", "effort": null }, "hookToken": "secret", "failures": 3
        });
        let r: Routine = serde_json::from_value(whole.clone()).unwrap();
        assert!(r.needs_version_2() && r.target.project_id() == "p");
        assert_eq!(serde_json::to_value(&r).unwrap(), whole);
        assert!(!format!("{r:?}").contains("secret"), "no log ever has it");
        assert!(!serde_json::to_string(&r.without_token()).unwrap().contains("hookToken"));
    }

    #[test]
    fn run_names() {
        let names = [RunStatus::WaitingForReset, RunStatus::NoUpdate, RunStatus::Sent].map(|s| serde_json::to_value(s).unwrap());
        assert_eq!(names, ["waitingForReset", "noUpdate", "sent"]);
        assert_eq!(serde_json::to_value(MissedPolicy::RunOnce).unwrap(), "runOnce");
        assert_eq!(serde_json::to_value(LimitPolicy::OtherAccount).unwrap(), "otherAccount");
    }
}
