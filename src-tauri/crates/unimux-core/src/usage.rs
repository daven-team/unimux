//! Token usage types shared by the agent, chat and usage crates, so they can hand observations to the usage ledger without
//! depending on each other.

use serde::{Deserialize, Serialize};

/// Token counts of one request or turn. `None` means the source did not report that count (not zero).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TokenCounts {
    pub input_uncached: Option<u64>,
    pub input_cached: Option<u64>,
    #[serde(rename = "cacheWrite5m")]
    pub cache_write_5m: Option<u64>,
    #[serde(rename = "cacheWrite1h")]
    pub cache_write_1h: Option<u64>,
    pub output: Option<u64>,
    pub reasoning: Option<u64>,
}

/// Where an observation came from.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ObservationSource {
    AgentEvent,
    ClaudeTranscript,
    CodexTranscript,
}

/// One usage record handed to the ledger. `dedupe_key` is unique per request across sources, so the same request seen
/// in an agent event and in a transcript is counted once.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageObservation {
    pub occurred_at_ms: i64,
    pub provider: String,
    pub model: String,
    pub project_id: Option<String>,
    pub cwd: Option<String>,
    pub session_id: Option<String>,
    pub thread_id: Option<String>,
    pub cell_id: Option<String>,
    pub agent_id: Option<String>,
    pub account_key: Option<String>,
    pub source: ObservationSource,
    pub dedupe_key: String,
    pub tokens: TokenCounts,
    pub reported_cost_usd: Option<f64>,
    pub long_context: bool,
    pub request_input_tokens: Option<u64>,
}

/// A finished turn, with or without usage, so the ledger can tell a turn that reported nothing from one it has not seen.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TurnActivity {
    pub turn_id: String,
    pub thread_id: String,
    pub provider: String,
    pub at_ms: i64,
    pub has_usage: bool,
}

/// The receiver of usage observations (the usage ledger implements it).
pub trait UsageSink: Send + Sync {
    fn observe(&self, batch: Vec<UsageObservation>);
    fn activity(&self, activity: TurnActivity);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn token_counts_json_names() {
        let t = TokenCounts {
            input_uncached: Some(1),
            input_cached: Some(2),
            cache_write_5m: Some(3),
            cache_write_1h: None,
            output: Some(5),
            reasoning: None,
        };
        assert_eq!(
            serde_json::to_value(t).unwrap(),
            serde_json::json!({
                "inputUncached": 1, "inputCached": 2, "cacheWrite5m": 3, "cacheWrite1h": null, "output": 5, "reasoning": null })
        );
    }

    #[test]
    fn observation_source_json_names() {
        assert_eq!(serde_json::to_value(ObservationSource::AgentEvent).unwrap(), serde_json::json!("agentEvent"));
        assert_eq!(serde_json::to_value(ObservationSource::ClaudeTranscript).unwrap(), serde_json::json!("claudeTranscript"));
        assert_eq!(serde_json::to_value(ObservationSource::CodexTranscript).unwrap(), serde_json::json!("codexTranscript"));
    }
}
