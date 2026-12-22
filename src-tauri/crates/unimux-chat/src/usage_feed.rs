//! What a `usage` event of a thread means for money: one ledger observation per event, the cost of the turn and the
//! running totals of the thread. Pure functions; the thread actor calls them (`actor.rs`).
//!
//! Claude and Codex write transcripts that the ledger scans, so their events are priced for the chat but not sent to the
//! ledger (`ledger_route`): the same tokens would count twice.
use serde::{Deserialize, Serialize};
use unimux_core::usage::{ObservationSource, TokenCounts, UsageObservation};

/// How the usage of a provider's threads gets into the ledger.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LedgerRoute {
    /// Every `usage` event is sent at once.
    Live,
    /// The ledger reads it from the provider's transcript.
    Transcript,
}

pub fn ledger_route(provider: &str) -> LedgerRoute {
    match provider {
        "claude" | "codex" => LedgerRoute::Transcript,
        _ => LedgerRoute::Live,
    }
}

/// One `usage` event of a thread with what the ledger wants to know about it.
#[derive(Debug, Clone, Copy)]
pub struct TurnUsage<'a> {
    pub thread_id: &'a str,
    pub turn_id: &'a str,
    /// The number of the event within its turn, from 1.
    pub index: u32,
    pub provider: &'a str,
    pub model: &'a str,
    pub project_id: &'a str,
    pub cwd: &'a str,
    pub agent_ref: &'a str,
    pub provider_session_id: Option<&'a str>,
    pub tokens: &'a TokenCounts,
    pub reported_cost_usd: Option<f64>,
    pub at_ms: i64,
}

pub fn observation(u: &TurnUsage) -> UsageObservation {
    let t = u.tokens;
    UsageObservation {
        occurred_at_ms: u.at_ms,
        provider: u.provider.to_string(),
        model: u.model.to_string(),
        project_id: Some(u.project_id.to_string()),
        cwd: Some(u.cwd.to_string()),
        session_id: u.provider_session_id.map(str::to_string),
        thread_id: Some(u.thread_id.to_string()),
        cell_id: None,
        agent_id: Some(u.agent_ref.to_string()),
        account_key: None,
        source: ObservationSource::AgentEvent,
        dedupe_key: format!("agent:{}:{}:{}:{}", u.provider, u.thread_id, u.turn_id, u.index),
        tokens: *t,
        reported_cost_usd: u.reported_cost_usd,
        long_context: u.model.ends_with("[1m]"),
        request_input_tokens: [t.input_uncached, t.input_cached, t.cache_write_5m, t.cache_write_1h].into_iter().fold(None, add),
    }
}

/// Who priced a turn: the provider, or unimux from its price table.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CostSource {
    Reported,
    Estimate,
}

/// The cost of a turn: what the provider reported, else the estimate.
pub fn turn_cost(reported: Option<f64>, estimate: Option<f64>) -> (Option<f64>, Option<CostSource>) {
    match (reported, estimate) {
        (Some(usd), _) => (Some(usd), Some(CostSource::Reported)),
        (None, Some(usd)) => (Some(usd), Some(CostSource::Estimate)),
        (None, None) => (None, None),
    }
}

fn add(a: Option<u64>, b: Option<u64>) -> Option<u64> {
    match (a, b) {
        (None, None) => None,
        (a, b) => Some(a.unwrap_or(0) + b.unwrap_or(0)),
    }
}

/// The sum per count; a count that neither side reported stays unknown.
pub fn add_tokens(a: &TokenCounts, b: &TokenCounts) -> TokenCounts {
    TokenCounts {
        input_uncached: add(a.input_uncached, b.input_uncached),
        input_cached: add(a.input_cached, b.input_cached),
        cache_write_5m: add(a.cache_write_5m, b.cache_write_5m),
        cache_write_1h: add(a.cache_write_1h, b.cache_write_1h),
        output: add(a.output, b.output),
        reasoning: add(a.reasoning, b.reasoning),
    }
}

/// The thread's total after one more usage, and whether it misses a part: one usage without a price marks it for good, as
/// the sum would read as the whole.
pub fn add_thread_cost(total: Option<f64>, partial: bool, turn: Option<f64>) -> (Option<f64>, bool) {
    match turn {
        Some(usd) => (Some(total.unwrap_or(0.0) + usd), partial),
        None => (total, true),
    }
}

/// The UTC day (`YYYY-MM-DD`) of a Unix time in milliseconds, for the price table.
pub fn utc_day(at_ms: i64) -> String {
    let mut iso = unimux_core::time::iso_from_ms(at_ms);
    iso.truncate(iso.find('T').unwrap_or(iso.len()));
    iso
}

#[cfg(test)]
mod tests {
    use unimux_core::usage::{ObservationSource, TokenCounts};

    use super::*;

    fn tokens() -> TokenCounts {
        TokenCounts { input_uncached: Some(100), input_cached: Some(900), output: Some(50), ..Default::default() }
    }

    fn usage<'a>(provider: &'a str, t: &'a TokenCounts) -> TurnUsage<'a> {
        TurnUsage {
            thread_id: "t1",
            turn_id: "t1:3",
            index: 2,
            provider,
            model: "m[1m]",
            project_id: "p",
            cwd: "C:/p",
            agent_ref: "builtin:opencode",
            provider_session_id: Some("s1"),
            tokens: t,
            reported_cost_usd: None,
            at_ms: 1_700_000_000_000,
        }
    }

    #[test]
    fn an_acp_usage_event_becomes_one_live_observation() {
        let t = tokens();
        let o = observation(&usage("opencode", &t));
        assert_eq!(o.dedupe_key, "agent:opencode:t1:t1:3:2");
        assert_eq!(o.source, ObservationSource::AgentEvent);
        assert_eq!(
            (o.thread_id.as_deref(), o.agent_id.as_deref(), o.session_id.as_deref()),
            (Some("t1"), Some("builtin:opencode"), Some("s1"))
        );
        assert_eq!((o.project_id.as_deref(), o.cwd.as_deref()), (Some("p"), Some("C:/p")));
        assert_eq!((o.cell_id, o.account_key), (None, None));
        assert!(o.long_context);
        assert_eq!(o.request_input_tokens, Some(1000));
        let none = TokenCounts { output: Some(1), ..Default::default() };
        assert_eq!(observation(&usage("opencode", &none)).request_input_tokens, None);
    }

    #[test]
    fn claude_and_codex_usage_goes_through_their_transcripts() {
        assert!(matches!(ledger_route("claude"), LedgerRoute::Transcript));
        assert!(matches!(ledger_route("codex"), LedgerRoute::Transcript));
        assert!(matches!(ledger_route("opencode"), LedgerRoute::Live));
        assert!(matches!(ledger_route("custom-acp-x"), LedgerRoute::Live));
    }

    #[test]
    fn reported_cost_wins_over_the_estimate() {
        assert_eq!(turn_cost(Some(0.2), Some(0.1)), (Some(0.2), Some(CostSource::Reported)));
        assert_eq!(turn_cost(None, Some(0.1)), (Some(0.1), Some(CostSource::Estimate)));
        assert_eq!(turn_cost(None, None), (None, None));
    }

    #[test]
    fn a_thread_total_is_partial_once_a_turn_had_no_price() {
        let (t, partial) = add_thread_cost(None, false, Some(0.5));
        let (t, partial) = add_thread_cost(t, partial, Some(0.25));
        assert_eq!((t, partial), (Some(0.75), false));
        let (t, partial) = add_thread_cost(t, partial, None);
        assert_eq!((t, partial), (Some(0.75), true));
        assert_eq!(add_thread_cost(t, partial, Some(1.0)), (Some(1.75), true));
        assert_eq!(add_thread_cost(None, false, None), (None, true));
    }

    #[test]
    fn tokens_add_without_inventing_zeros() {
        let s = add_tokens(&tokens(), &TokenCounts::default());
        assert_eq!((s.input_cached, s.reasoning), (Some(900), None));
        assert_eq!(add_tokens(&s, &tokens()).output, Some(100));
    }

    #[test]
    fn utc_day_of_known_instants() {
        assert_eq!(utc_day(0), "1970-01-01");
        assert_eq!(utc_day(1_700_000_000_000), "2023-11-14");
        assert_eq!(utc_day(-1), "1969-12-31");
    }
}
