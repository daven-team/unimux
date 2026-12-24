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
    fn run_names() {
        let names = [RunStatus::WaitingForReset, RunStatus::NoUpdate, RunStatus::Sent].map(|s| serde_json::to_value(s).unwrap());
        assert_eq!(names, ["waitingForReset", "noUpdate", "sent"]);
        assert_eq!(serde_json::to_value(MissedPolicy::RunOnce).unwrap(), "runOnce");
        assert_eq!(serde_json::to_value(LimitPolicy::OtherAccount).unwrap(), "otherAccount");
    }
}
