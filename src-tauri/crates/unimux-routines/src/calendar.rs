//! What the calendar of the automations shows. The JSON shapes are mirrored in `src/shared/routines.ts`.
use serde::{Serialize, Serializer};

use crate::model::RunStatus;

/// The longest time one question may cover, in days.
pub const MAX_DAYS: i64 = 45;
pub const MAX_ENTRIES: usize = 2000;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CalendarEntry {
    pub routine_id: String,
    pub at: i64,
    /// So many runs of a day in one entry.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub count: Option<u32>,
    pub state: EntryState,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub run_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub thread_id: Option<String>,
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

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn an_entry_has_the_shape_of_the_window() {
        let entry = |state| CalendarEntry { routine_id: "r".into(), at: 5, count: None, state, run_id: None, thread_id: None };
        assert_eq!(json!(entry(EntryState::Planned)), json!({ "routineId": "r", "at": 5, "state": "planned" }));
        let done = CalendarEntry { count: Some(3), run_id: Some("x".into()), ..entry(EntryState::Run(RunStatus::NoUpdate)) };
        assert_eq!(json!(done), json!({ "routineId": "r", "at": 5, "count": 3, "state": "noUpdate", "runId": "x" }));
    }
}
