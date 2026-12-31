//! What a turn did and how long each step of it took, computed from the log of the thread. The shapes are mirrored in
//! `src/shared/chatTrace.ts`.
use serde::{Deserialize, Serialize};
use unimux_core::usage::TokenCounts;

use crate::ids::{ItemId, TurnId};

/// So many steps a trace has at most.
pub const MAX_STEPS: usize = 500;
/// The longest label and the longest error of a step, in characters. Secrets in both are masked ([`crate::redact`]).
pub const TEXT_CHARS: usize = 300;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TraceKind {
    Thinking,
    Answer,
    Tool,
    /// It waited for the user.
    Waiting,
    /// Another agent worked.
    Agent,
    Model,
}

/// Times are ms since the epoch.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TraceStep {
    pub id: String,
    pub kind: TraceKind,
    /// The item of the chat it is about.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub item_id: Option<ItemId>,
    pub label: String,
    pub started_at: i64,
    /// `None`: it goes on.
    pub ended_at: Option<i64>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub failed: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    /// Its time follows from its neighbours: the log has none for it.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub estimated: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TurnTrace {
    pub turn_id: TurnId,
    pub started_at: i64,
    pub ended_at: Option<i64>,
    pub steps: Vec<TraceStep>,
    pub tools: u32,
    pub errors: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tokens: Option<TokenCounts>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cost_usd: Option<f64>,
    /// The id of the step that took the longest.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub slowest: Option<String>,
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_trace_has_the_shape_of_the_window() {
        let trace = json!({
            "turnId": "t:1", "startedAt": 1, "endedAt": null, "tools": 1, "errors": 1, "costUsd": 0.5, "slowest": "a",
            "steps": [
                { "id": "a", "kind": "tool", "itemId": "t:1:1", "label": "npm test", "startedAt": 1, "endedAt": 4, "failed": true, "error": "1" },
                { "id": "b", "kind": "waiting", "label": "", "startedAt": 4, "endedAt": null, "estimated": true }
            ]
        });
        assert_eq!(serde_json::to_value(serde_json::from_value::<TurnTrace>(trace.clone()).unwrap()).unwrap(), trace);
    }
}
