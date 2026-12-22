//! `usage`: what an agent may know about limits and costs. Numbers only: the limits of the login each CLI runs with (never
//! the saved accounts, an email or an organisation) and the ledger's sums, of the caller's own project unless an agent the
//! user started asks for all of them.

use std::collections::BTreeMap;
use std::sync::Arc;

use serde_json::{Value, json};
use unimux_core::features::FeatureId;
use unimux_core::usage::TokenCounts;
use unimux_mcp::{AppCall, OpError};
use unimux_usage::report::{BreakdownRow, DailyRow, REPORT_DAYS, SessionCost};
use unimux_usage::{ReportQuery, UsageReport};

use super::caller::{Caller, CallerKind, caller_of};
use super::{AppBridge, not_implemented};

pub const LEDGER_OFF: &str = "Usage history is not available in this build.";
/// The most rows of a summary: the largest ones, for days the newest.
const ROWS_MAX: usize = 20;

pub async fn run(bridge: Arc<AppBridge>, call: AppCall) -> Result<Value, OpError> {
    match call.action.as_str() {
        "limits" => Ok(limits(&bridge.core("usage:get", vec![]).await?)),
        "summary" => summary(&bridge, &call).await,
        "session" => session(&bridge, &call).await,
        _ => Err(not_implemented()),
    }
}

/// Only named fields leave the accounts' state, and only of the signed-in account of each provider.
fn limits(usage: &Value) -> Value {
    let cards = usage.get("providers").and_then(Value::as_array).map_or(&[][..], Vec::as_slice);
    let provider_of = |card: &Value| card.get("provider").and_then(Value::as_str).unwrap_or_default().to_string();
    let mut providers: Vec<String> = Vec::new();
    for provider in cards.iter().map(provider_of).filter(|p| !p.is_empty()) {
        if !providers.contains(&provider) {
            providers.push(provider);
        }
    }
    let answer = providers.iter().filter_map(|provider| {
        let own = || cards.iter().filter(|c| provider_of(c) == *provider);
        let main = format!("{provider}:main");
        let card = own()
            .find(|c| c.get("active") == Some(&json!(true)))
            .or_else(|| own().find(|c| c.get("accountId").and_then(Value::as_str) == Some(main.as_str())))?;
        let windows: Vec<Value> = ["windows", "extraWindows"].iter().flat_map(|key| windows_of(card, key)).collect();
        let mut out = json!({ "provider": provider, "windows": windows });
        if let Some(plan) = card.get("plan").and_then(Value::as_str).filter(|p| !p.is_empty()) {
            out["plan"] = json!(plan);
        }
        Some(out)
    });
    json!({ "providers": answer.collect::<Vec<_>>() })
}

fn windows_of(card: &Value, key: &str) -> Vec<Value> {
    let window = |w: &Value| {
        let kind = w.get("id")?.as_str()?;
        let (used, resets) = (w.get("usedPercent")?.as_f64()?, w.get("resetsAt")?.as_f64()?);
        Some(json!({ "kind": kind, "usedPercent": number(used), "resetsAt": number(resets) }))
    };
    card.get(key).and_then(Value::as_array).map(|list| list.iter().filter_map(window).collect()).unwrap_or_default()
}

/// A whole number without its `.0`.
fn number(n: f64) -> Value {
    if n.fract() == 0.0 && n.abs() < 1e15 { json!(n as i64) } else { json!(n) }
}

fn rounded(n: Option<f64>, digits: i32) -> Option<f64> {
    let scale = 10f64.powi(digits);
    n.map(|n| (n * scale).round() / scale)
}

fn usd(n: Option<f64>) -> Option<f64> {
    rounded(n, 4)
}

fn rate(n: Option<f64>) -> Option<f64> {
    rounded(n, 3)
}

fn ledger_on(bridge: &AppBridge) -> Result<(), OpError> {
    if bridge.ctx()?.features.on(FeatureId::UsageLedger) { Ok(()) } else { Err(OpError::message(LEDGER_OFF)) }
}

async fn caller(bridge: &AppBridge, call: &AppCall) -> Result<Caller, OpError> {
    caller_of(bridge, &call.cell).await.ok_or_else(|| OpError::message(unimux_mcp::apptools::DISABLED))
}

fn unreadable(_: serde_json::Error) -> OpError {
    OpError::message("The usage history could not be read.")
}

async fn summary(bridge: &AppBridge, call: &AppCall) -> Result<Value, OpError> {
    ledger_on(bridge)?;
    let days = match call.args.get("days").and_then(Value::as_f64) {
        None => 30,
        Some(days) => REPORT_DAYS
            .into_iter()
            .find(|d| f64::from(*d) == days)
            .ok_or_else(|| OpError::message("days must be 7, 30 or 90."))?,
    };
    let caller = caller(bridge, call).await?;
    let arg = |key: &str| call.args.get(key).and_then(Value::as_str);
    let all = arg("scope") == Some("all") && caller.user_started;
    let project_id = match caller.project_id {
        _ if all => None,
        Some(id) => Some(id),
        None => return Err(OpError::message("You have no project.")),
    };
    let query = ReportQuery { days, project_id, ..ReportQuery::default() };
    let report: UsageReport =
        serde_json::from_value(bridge.core("ledger:report", vec![json!(query)]).await?).map_err(unreadable)?;
    let report = report.for_agents();
    let rows: Vec<Value> = match arg("by") {
        Some("day") => {
            let used: Vec<&DailyRow> = report.series.iter().filter(|d| !d.by_provider.is_empty()).collect();
            used[used.len().saturating_sub(ROWS_MAX)..].iter().map(|d| day_row(d)).collect()
        }
        by => {
            let rows = match by {
                Some("model") => &report.by_model,
                Some("project") => &report.by_project,
                Some("agent") => &report.by_agent,
                _ => &report.by_provider,
            };
            rows.iter().take(ROWS_MAX).map(breakdown_row).collect()
        }
    };
    let totals = &report.totals;
    Ok(json!({
        "days": days,
        "scope": if all { "all" } else { "project" },
        "totals": { "apiUsd": usd(totals.api_usd), "tokens": totals.tokens, "cacheHitRate": rate(totals.cache_hit_rate) },
        "rows": rows,
    }))
}

fn breakdown_row(r: &BreakdownRow) -> Value {
    json!({ "key": r.key, "label": r.label, "usd": usd(r.usd), "tokens": r.tokens })
}

/// A day (or week) over its providers; no cost when none of them has one.
fn day_row(d: &DailyRow) -> Value {
    let costs: Vec<f64> = d.by_provider.values().filter_map(|p| p.usd).collect();
    let cost = (!costs.is_empty()).then(|| costs.iter().sum());
    let tokens: u64 = d.by_provider.values().map(|p| p.tokens).sum();
    json!({ "key": d.day, "label": d.day, "usd": usd(cost), "tokens": tokens })
}

/// The caller's own session so far.
async fn session(bridge: &AppBridge, call: &AppCall) -> Result<Value, OpError> {
    ledger_on(bridge)?;
    let caller = caller(bridge, call).await?;
    let unknown = json!({ "unknown": true });
    let (query, id) = match (caller.kind, caller.session_id) {
        (CallerKind::Thread, _) => (json!({ "threadIds": [caller.id] }), caller.id),
        (CallerKind::Cell, Some(id)) => (json!({ "sessionIds": [id] }), id),
        (CallerKind::Cell, None) => return Ok(unknown),
    };
    let mut costs: BTreeMap<String, SessionCost> =
        serde_json::from_value(bridge.core("ledger:costs", vec![query]).await?).map_err(unreadable)?;
    let Some(cost) = costs.remove(&id) else { return Ok(unknown) };
    Ok(json!({
        "usd": usd(cost.usd),
        "tokens": processed(&cost.tokens),
        "cacheHitRate": rate(cost.cache_hit_rate),
        "model": cost.model,
        "source": cost.source,
    }))
}

/// The tokens a summary counts too: everything but the cached reads.
fn processed(t: &TokenCounts) -> u64 {
    [t.input_uncached, t.cache_write_5m, t.cache_write_1h, t.output, t.reasoning].into_iter().flatten().sum()
}
