//! Report and cost queries over the usage ledger: the serde mirrors of contract 7.4 and the SQL behind `ledger:report`
//! and `ledger:costs`.
//!
//! Definitions:
//! - record cost = `reported_cost_usd`, else `est_cost_usd`; a sum of costs is `None` when no record in it has one.
//!   Records with neither are listed in `unpriced` and never summed (never shown as $0).
//! - processed tokens = uncached input + cache writes + output + reasoning (cached reads are not processed).
//! - cache hit rate = cached / (cached + uncached + cache writes), `None` when that is 0.
//! - range = `today - (days - 1)` through `today`; above 45 days the series has 7-day blocks from `from_day` (a row's
//!   day is its block's first day), else one row per calendar day, empty days included.
//! - breakdown share = row usd / total usd when the total usd is above 0, else row tokens / total tokens; rows sorted
//!   by share (largest first), then key.
//! - `providers: Some(vec![])` filters nothing (the same as `None`). `missingUsage` follows the provider filter only:
//!   a turn without usage has no project or agent to filter on.

use std::collections::BTreeMap;

use rusqlite::types::Value;
use rusqlite::{Connection, Row, params_from_iter};
use serde::{Deserialize, Serialize};
use unimux_core::usage::TokenCounts;

use crate::days;
use crate::ledger::{Ledger, LedgerError};
use crate::pricing::PriceTable;

/// Periods the report accepts; any other value becomes `DEFAULT_DAYS`.
pub const REPORT_DAYS: [u32; 3] = [7, 30, 90];
pub const DEFAULT_DAYS: u32 = 30;
/// Periods longer than this are bucketed by week.
pub const WEEKLY_ABOVE_DAYS: u32 = 45;

/// `ledger:report` query.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReportQuery {
    pub days: u32,
    #[serde(default)]
    pub providers: Option<Vec<String>>,
    #[serde(default)]
    pub project_id: Option<String>,
    #[serde(default)]
    pub agent_ref: Option<String>,
}

impl ReportQuery {
    /// `days` when it is 7, 30 or 90, else 30.
    pub fn period(&self) -> u32 {
        if REPORT_DAYS.contains(&self.days) { self.days } else { DEFAULT_DAYS }
    }
}

/// `ledger:costs` query: the sessions and threads whose cost is wanted.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CostQuery {
    #[serde(default)]
    pub session_ids: Option<Vec<String>>,
    #[serde(default)]
    pub thread_ids: Option<Vec<String>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Bucket {
    Day,
    Week,
}

/// Where the summed money came from. A session cost is never `None` (it is `Estimate` when nothing was reported).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CostSource {
    Reported,
    Estimate,
    Mixed,
    None,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReportTotals {
    pub api_usd: Option<f64>,
    pub tokens: u64,
    pub cache_hit_rate: Option<f64>,
    /// Filled from the plans by the app (US-1.7); the ledger leaves them `None`.
    pub paid_usd: Option<f64>,
    pub saved_usd: Option<f64>,
    pub value_per_dollar: Option<f64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderDay {
    pub usd: Option<f64>,
    pub tokens: u64,
}

/// One bucket of the series; `by_provider` holds only the providers with records in the bucket.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DailyRow {
    pub day: String,
    pub by_provider: BTreeMap<String, ProviderDay>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BreakdownRow {
    pub key: String,
    /// The key; the renderer and the app turn keys into names.
    pub label: String,
    pub usd: Option<f64>,
    pub share: f64,
    pub tokens: u64,
    pub cache_hit_rate: Option<f64>,
}

/// Turns of a provider that finished without any usage in the range.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MissingUsage {
    pub provider: String,
    pub turns: u64,
}

/// A model in range with no reported cost and no price; its tokens are not summed into `api_usd`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UnpricedRow {
    pub provider: String,
    pub model: String,
    pub tokens: u64,
}

/// `ledger:report` answer.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageReport {
    pub from_day: String,
    pub to_day: String,
    pub history_from: Option<String>,
    pub bucket: Bucket,
    pub totals: ReportTotals,
    pub series: Vec<DailyRow>,
    pub by_model: Vec<BreakdownRow>,
    pub by_provider: Vec<BreakdownRow>,
    pub by_project: Vec<BreakdownRow>,
    pub by_agent: Vec<BreakdownRow>,
    pub by_account: Vec<BreakdownRow>,
    pub by_role: Vec<BreakdownRow>,
    pub missing_usage: Vec<MissingUsage>,
    pub unpriced: Vec<UnpricedRow>,
    /// Providers with a counted plan of an unknown price: paid, saved and value per dollar leave them out. Filled by the
    /// app like those.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub unknown_plans: Vec<String>,
    pub cost_source: CostSource,
    pub prices_verified_at: String,
}

impl UsageReport {
    /// The report an agent may see (MCP `usage` group): no per-account rows and no account labels.
    pub fn for_agents(mut self) -> UsageReport {
        self.by_account.clear();
        self
    }
}

/// The cost of one session or thread (`ledger:costs`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionCost {
    /// `None` when any record of the session or thread has no cost.
    pub usd: Option<f64>,
    pub source: CostSource,
    pub tokens: TokenCounts,
    pub cache_hit_rate: Option<f64>,
    /// The model with the most processed tokens.
    pub model: Option<String>,
}

const COST: &str = "COALESCE(r.reported_cost_usd, r.est_cost_usd)";
const PROCESSED: &str = "(COALESCE(r.input_uncached, 0) + COALESCE(r.cache_write_5m, 0) + COALESCE(r.cache_write_1h, 0) \
     + COALESCE(r.output, 0) + COALESCE(r.reasoning, 0))";
const INPUT_ALL: &str = "(COALESCE(r.input_cached, 0) + COALESCE(r.input_uncached, 0) + COALESCE(r.cache_write_5m, 0) \
     + COALESCE(r.cache_write_1h, 0))";
/// Largest number of ids bound in one `IN (...)`.
const IN_CHUNK: usize = 500;

/// The four aggregate columns every query reads: usd, processed tokens, cached reads, all input.
fn agg_columns() -> String {
    format!("SUM({COST}), SUM({PROCESSED}), SUM(COALESCE(r.input_cached, 0)), SUM({INPUT_ALL})")
}

fn to_u64(n: Option<i64>) -> u64 {
    n.unwrap_or(0).max(0) as u64
}

fn add_usd(a: Option<f64>, b: Option<f64>) -> Option<f64> {
    match (a, b) {
        (Some(a), Some(b)) => Some(a + b),
        (a, None) => a,
        (None, b) => b,
    }
}

fn hit_rate(cached: u64, input_all: u64) -> Option<f64> {
    if input_all == 0 { None } else { Some(cached as f64 / input_all as f64) }
}

#[derive(Debug, Clone, Copy, Default)]
struct Agg {
    usd: Option<f64>,
    tokens: u64,
    cached: u64,
    input_all: u64,
}

impl Agg {
    /// Reads the `agg_columns` starting at column `i`.
    fn read(row: &Row<'_>, i: usize) -> rusqlite::Result<Agg> {
        Ok(Agg {
            usd: row.get(i)?,
            tokens: to_u64(row.get(i + 1)?),
            cached: to_u64(row.get(i + 2)?),
            input_all: to_u64(row.get(i + 3)?),
        })
    }

    fn hit_rate(&self) -> Option<f64> {
        hit_rate(self.cached, self.input_all)
    }
}

/// The `WHERE` part shared by the report queries (records aliased `r`) and its bound values.
struct Filter {
    sql: String,
    args: Vec<Value>,
}

impl Filter {
    fn new(from: &str, to: &str, providers: Option<&[String]>, project_id: Option<&str>, agent_ref: Option<&str>) -> Filter {
        let mut sql = "r.day >= ? AND r.day <= ?".to_string();
        let mut args = vec![Value::Text(from.to_string()), Value::Text(to.to_string())];
        if let Some(list) = providers.filter(|l| !l.is_empty()) {
            sql.push_str(&format!(" AND r.provider IN ({})", vec!["?"; list.len()].join(", ")));
            args.extend(list.iter().map(|p| Value::Text(p.clone())));
        }
        if let Some(p) = project_id {
            sql.push_str(" AND r.project_id = ?");
            args.push(Value::Text(p.to_string()));
        }
        if let Some(a) = agent_ref {
            sql.push_str(" AND r.agent_id = ?");
            args.push(Value::Text(a.to_string()));
        }
        Filter { sql, args }
    }
}

fn cost_source(reported: u64, estimated: u64) -> CostSource {
    match (reported > 0, estimated > 0) {
        (true, true) => CostSource::Mixed,
        (true, false) => CostSource::Reported,
        (false, true) => CostSource::Estimate,
        (false, false) => CostSource::None,
    }
}

/// `(key, aggregate)` per group of `key_sql`.
fn grouped(conn: &Connection, f: &Filter, key_sql: &str, join: &str, extra: &str) -> rusqlite::Result<Vec<(String, Agg)>> {
    let sql = format!("SELECT {key_sql} AS k, {} FROM records r {join} WHERE {} {extra} GROUP BY k", agg_columns(), f.sql);
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(params_from_iter(f.args.iter()), |row| Ok((row.get::<_, String>(0)?, Agg::read(row, 1)?)))?;
    rows.collect()
}

fn breakdown(rows: Vec<(String, Agg)>, total_usd: Option<f64>, total_tokens: u64) -> Vec<BreakdownRow> {
    let by_usd = total_usd.is_some_and(|u| u > 0.0);
    let mut out: Vec<BreakdownRow> = rows
        .into_iter()
        .map(|(key, a)| {
            let share = if by_usd {
                a.usd.unwrap_or(0.0) / total_usd.unwrap_or(1.0)
            } else if total_tokens > 0 {
                a.tokens as f64 / total_tokens as f64
            } else {
                0.0
            };
            BreakdownRow { label: key.clone(), key, usd: a.usd, share, tokens: a.tokens, cache_hit_rate: a.hit_rate() }
        })
        .collect();
    out.sort_by(|a, b| b.share.partial_cmp(&a.share).unwrap_or(std::cmp::Ordering::Equal).then_with(|| a.key.cmp(&b.key)));
    out
}

impl Ledger {
    /// The usage report of the `q.period()` days ending with `today` (`YYYY-MM-DD`). Paid, saved and value per dollar
    /// are left `None` (the app fills them from the plans) and every label is its key.
    pub fn report(&self, q: &ReportQuery, today: &str) -> Result<UsageReport, LedgerError> {
        let period = q.period();
        let from = days::add_days(today, -(i64::from(period) - 1));
        let to = today.to_string();
        let bucket = if period > WEEKLY_ABOVE_DAYS { Bucket::Week } else { Bucket::Day };
        let step: i64 = if bucket == Bucket::Week { 7 } else { 1 };
        let count = ((i64::from(period) + step - 1) / step).max(1) as usize;
        let providers = q.providers.as_deref();
        let f = Filter::new(&from, &to, providers, q.project_id.as_deref(), q.agent_ref.as_deref());
        let activity_window = (days::parse_day(&from), days::parse_day(&to));

        let report = self.read(|conn| {
            // One read transaction, so every query sees the same snapshot while the writer goes on.
            let tx = conn.unchecked_transaction()?;

            let (total, reported, estimated): (Agg, u64, u64) = tx.query_row(
                &format!(
                    "SELECT {}, SUM(CASE WHEN r.reported_cost_usd IS NOT NULL THEN 1 ELSE 0 END),
                        SUM(CASE WHEN r.reported_cost_usd IS NULL AND r.est_cost_usd IS NOT NULL THEN 1 ELSE 0 END)
                     FROM records r WHERE {}",
                    agg_columns(),
                    f.sql
                ),
                params_from_iter(f.args.iter()),
                |row| Ok((Agg::read(row, 0)?, to_u64(row.get(4)?), to_u64(row.get(5)?))),
            )?;

            let mut series: Vec<DailyRow> = (0..count)
                .map(|i| DailyRow { day: days::add_days(&from, i as i64 * step), by_provider: BTreeMap::new() })
                .collect();
            {
                let mut stmt = tx.prepare(&format!(
                    "SELECT r.day, r.provider, {} FROM records r WHERE {} GROUP BY r.day, r.provider",
                    agg_columns(),
                    f.sql
                ))?;
                let rows = stmt.query_map(params_from_iter(f.args.iter()), |row| {
                    Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?, Agg::read(row, 2)?))
                })?;
                for row in rows {
                    let (day, provider, a) = row?;
                    let offset = days::days_between(&from, &day);
                    let Some(slot) = usize::try_from(offset / step).ok().and_then(|i| series.get_mut(i)) else { continue };
                    let cell = slot.by_provider.entry(provider).or_insert(ProviderDay { usd: None, tokens: 0 });
                    cell.usd = add_usd(cell.usd, a.usd);
                    cell.tokens += a.tokens;
                }
            }

            let b = |key: &str, join: &str, extra: &str| -> rusqlite::Result<Vec<BreakdownRow>> {
                Ok(breakdown(grouped(&tx, &f, key, join, extra)?, total.usd, total.tokens))
            };
            let by_model = b("r.model", "", "")?;
            let by_provider = b("r.provider", "", "")?;
            let by_project = b("COALESCE(r.project_id, 'none')", "", "")?;
            let by_agent = b("r.agent_id", "", "AND r.agent_id IS NOT NULL")?;
            let by_account = b("r.account_key", "", "AND r.account_key IS NOT NULL")?;
            let by_role = b("COALESCE(c.team_role, 'none')", "LEFT JOIN cell_roles c ON c.cell_id = r.cell_id", "")?;

            let unpriced = {
                let mut stmt = tx.prepare(&format!(
                    "SELECT r.provider, r.model, SUM({PROCESSED}) AS t FROM records r
                     WHERE {} AND r.reported_cost_usd IS NULL AND r.est_cost_usd IS NULL
                     GROUP BY r.provider, r.model ORDER BY t DESC, r.provider, r.model",
                    f.sql
                ))?;
                let rows = stmt.query_map(params_from_iter(f.args.iter()), |row| {
                    Ok(UnpricedRow { provider: row.get(0)?, model: row.get(1)?, tokens: to_u64(row.get(2)?) })
                })?;
                rows.collect::<rusqlite::Result<Vec<_>>>()?
            };

            // Activity has a time, not a day: read a window one day wider on each side, then keep the turns whose
            // ledger day is in range.
            let mut missing: BTreeMap<String, u64> = BTreeMap::new();
            if let (Some(a), Some(z)) = activity_window {
                let mut stmt = tx.prepare("SELECT provider, at FROM activity WHERE has_usage = 0 AND at >= ?1 AND at < ?2")?;
                let rows = stmt.query_map([(a - 1) * 86_400_000, (z + 2) * 86_400_000], |row| {
                    Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
                })?;
                for row in rows {
                    let (provider, at) = row?;
                    if providers.is_some_and(|l| !l.is_empty() && !l.contains(&provider)) {
                        continue;
                    }
                    let day = self.day_of(at);
                    if day.as_str() >= from.as_str() && day.as_str() <= to.as_str() {
                        *missing.entry(provider).or_insert(0) += 1;
                    }
                }
            }
            let mut missing_usage: Vec<MissingUsage> =
                missing.into_iter().map(|(provider, turns)| MissingUsage { provider, turns }).collect();
            missing_usage.sort_by(|a, b| b.turns.cmp(&a.turns).then_with(|| a.provider.cmp(&b.provider)));

            let history_from: Option<String> = tx.query_row("SELECT MIN(day) FROM records", [], |r| r.get(0))?;
            tx.finish()?;

            Ok(UsageReport {
                from_day: from.clone(),
                to_day: to.clone(),
                history_from,
                bucket,
                totals: ReportTotals {
                    api_usd: total.usd,
                    tokens: total.tokens,
                    cache_hit_rate: total.hit_rate(),
                    paid_usd: None,
                    saved_usd: None,
                    value_per_dollar: None,
                },
                series,
                by_model,
                by_provider,
                by_project,
                by_agent,
                by_account,
                by_role,
                missing_usage,
                unpriced,
                unknown_plans: Vec::new(),
                cost_source: cost_source(reported, estimated),
                prices_verified_at: PriceTable::embedded().oldest_verified(),
            })
        })?;
        Ok(report)
    }

    /// The cost of each asked session and thread that has records, keyed by its id.
    pub fn costs(&self, q: &CostQuery) -> Result<BTreeMap<String, SessionCost>, LedgerError> {
        self.read(|conn| {
            let tx = conn.unchecked_transaction()?;
            let mut out = BTreeMap::new();
            for (column, ids) in [("session_id", &q.session_ids), ("thread_id", &q.thread_ids)] {
                let Some(ids) = ids else { continue };
                for chunk in ids.chunks(IN_CHUNK) {
                    session_costs(&tx, column, chunk, &mut out)?;
                }
            }
            tx.finish()?;
            Ok(out)
        })
    }

    /// The number of distinct days from `from` through `to` (`YYYY-MM-DD`, inclusive) that have records, optionally of
    /// the given providers only. 0 when the ledger cannot be read.
    pub fn days_with_data(&self, from: &str, to: &str, providers: Option<&[String]>) -> u32 {
        let f = Filter::new(from, to, providers, None, None);
        self.read(|conn| {
            conn.query_row(
                &format!("SELECT COUNT(DISTINCT r.day) FROM records r WHERE {}", f.sql),
                params_from_iter(f.args.iter()),
                |row| row.get::<_, i64>(0),
            )
        })
        .map(|n| u32::try_from(n.max(0)).unwrap_or(u32::MAX))
        .unwrap_or(0)
    }
}

/// Adds the costs of the records whose `column` (`session_id` or `thread_id`) is one of `ids`.
fn session_costs(
    conn: &Connection,
    column: &str,
    ids: &[String],
    out: &mut BTreeMap<String, SessionCost>,
) -> rusqlite::Result<()> {
    if ids.is_empty() {
        return Ok(());
    }
    let marks = vec!["?"; ids.len()].join(", ");
    let n = |v: Option<i64>| v.map(|v| v.max(0) as u64);
    let mut models: BTreeMap<String, (String, u64)> = BTreeMap::new();
    {
        let mut stmt = conn.prepare(&format!(
            "SELECT r.{column}, r.model, SUM({PROCESSED}) AS t FROM records r WHERE r.{column} IN ({marks})
             GROUP BY r.{column}, r.model ORDER BY r.{column}, t DESC, r.model"
        ))?;
        let rows = stmt.query_map(params_from_iter(ids.iter()), |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?, to_u64(row.get(2)?)))
        })?;
        for row in rows {
            let (id, model, tokens) = row?;
            // Rows come largest first per id, so the first one seen wins.
            models.entry(id).or_insert((model, tokens));
        }
    }
    let mut stmt = conn.prepare(&format!(
        "SELECT r.{column}, {},
            SUM(CASE WHEN {COST} IS NULL THEN 1 ELSE 0 END),
            SUM(CASE WHEN r.reported_cost_usd IS NOT NULL THEN 1 ELSE 0 END),
            SUM(CASE WHEN r.reported_cost_usd IS NULL AND r.est_cost_usd IS NOT NULL THEN 1 ELSE 0 END),
            SUM(r.input_uncached), SUM(r.input_cached), SUM(r.cache_write_5m), SUM(r.cache_write_1h),
            SUM(r.output), SUM(r.reasoning)
         FROM records r WHERE r.{column} IN ({marks}) GROUP BY r.{column}",
        agg_columns()
    ))?;
    let rows = stmt.query_map(params_from_iter(ids.iter()), |row| {
        let id: String = row.get(0)?;
        let a = Agg::read(row, 1)?;
        let unpriced = to_u64(row.get(5)?);
        let source = match cost_source(to_u64(row.get(6)?), to_u64(row.get(7)?)) {
            CostSource::None => CostSource::Estimate,
            s => s,
        };
        let tokens = TokenCounts {
            input_uncached: n(row.get(8)?),
            input_cached: n(row.get(9)?),
            cache_write_5m: n(row.get(10)?),
            cache_write_1h: n(row.get(11)?),
            output: n(row.get(12)?),
            reasoning: n(row.get(13)?),
        };
        Ok((id, a, unpriced, source, tokens))
    })?;
    for row in rows {
        let (id, a, unpriced, source, tokens) = row?;
        let model = models.get(&id).map(|(m, _)| m.clone());
        let usd = if unpriced > 0 { None } else { a.usd };
        out.insert(id, SessionCost { usd, source, tokens, cache_hit_rate: a.hit_rate(), model });
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::days;
    use crate::ledger::Ledger;
    use crate::pricing::PriceTable;
    use unimux_core::usage::{ObservationSource, TokenCounts, TurnActivity, UsageObservation};

    const TABLE: &str = r#"{ "version": 1, "currency": "USD", "unit": "per 1M tokens", "entries": [
 { "provider": "claude", "model": "claude-opus-5", "prefix": true, "input": 5, "cachedInput": 0.5, "cacheWrite5m": 6.25, "cacheWrite1h": 10, "output": 25,
   "longContext": { "fromInputTokens": 200000, "rates": { "input": 10, "output": 37.5 } },
   "changes": [ { "on": "2026-12-01", "rates": { "input": 4, "output": 20 } } ],
   "sourceUrl": "https://www.anthropic.com/pricing", "verifiedAt": "2026-12-21" },
 { "provider": "claude", "model": "claude-opus-5-5", "input": 6, "cachedInput": 0.6, "cacheWrite5m": 7.5, "cacheWrite1h": 12, "output": 30,
   "sourceUrl": "https://www.anthropic.com/pricing", "verifiedAt": "2026-12-21" },
 { "provider": "codex", "model": "gpt-6", "prefix": true, "input": 1.25, "cachedInput": 0.125, "cacheWrite5m": null, "cacheWrite1h": null, "output": 10,
   "sourceUrl": "https://openai.com/api/pricing/", "verifiedAt": "2026-12-21" } ] }"#;

    /// Noon UTC of `day`.
    fn at(day: &str) -> i64 {
        days::parse_day(day).unwrap() * 86_400_000 + 43_200_000
    }

    fn obs(key: &str, provider: &str, model: &str, day: &str, tokens: TokenCounts) -> UsageObservation {
        UsageObservation {
            occurred_at_ms: at(day),
            provider: provider.to_string(),
            model: model.to_string(),
            project_id: None,
            cwd: None,
            session_id: None,
            thread_id: None,
            cell_id: None,
            agent_id: None,
            account_key: None,
            source: if provider == "codex" { ObservationSource::CodexTranscript } else { ObservationSource::ClaudeTranscript },
            dedupe_key: key.to_string(),
            tokens,
            reported_cost_usd: None,
            long_context: false,
            request_input_tokens: None,
        }
    }

    fn seed() -> Ledger {
        let dir = tempfile::tempdir().unwrap();
        let mut l = Ledger::open(&dir.path().join("ledger.sqlite")).unwrap();
        l.temp = Some(dir);
        let prices = PriceTable::from_json(TABLE).unwrap();
        let s = |v: &str| Some(v.to_string());
        let batch = [
            UsageObservation {
                project_id: s("p1"),
                session_id: s("s1"),
                cell_id: s("c1"),
                ..obs(
                    "claude:m1:r1",
                    "claude",
                    "claude-opus-5-1",
                    "2026-12-20",
                    TokenCounts { input_uncached: Some(1_000_000), ..TokenCounts::default() },
                )
            },
            UsageObservation {
                project_id: s("p1"),
                session_id: s("s1"),
                ..obs(
                    "claude:m2:r2",
                    "claude",
                    "claude-opus-5-1",
                    "2026-12-21",
                    TokenCounts { input_cached: Some(1_000_000), ..TokenCounts::default() },
                )
            },
            UsageObservation {
                project_id: s("p2"),
                session_id: s("x1"),
                account_key: s("acct-a"),
                reported_cost_usd: Some(3.0),
                ..obs(
                    "codex:x1:1000000:1000000",
                    "codex",
                    "gpt-6.1-sol",
                    "2026-12-21",
                    TokenCounts { output: Some(1_000_000), ..TokenCounts::default() },
                )
            },
            UsageObservation {
                session_id: s("s2"),
                ..obs(
                    "claude:m3:r3",
                    "claude",
                    "mystery",
                    "2026-12-21",
                    TokenCounts { output: Some(500), ..TokenCounts::default() },
                )
            },
            UsageObservation {
                session_id: s("s0"),
                ..obs(
                    "claude:m0:r0",
                    "claude",
                    "claude-opus-5-1",
                    "2026-10-01",
                    TokenCounts { output: Some(1000), ..TokenCounts::default() },
                )
            },
        ];
        assert_eq!(l.insert(&batch, &prices).unwrap(), 5);
        l.note_cell("c1", Some("worker")).unwrap();
        l.record_activity(&TurnActivity {
            turn_id: "t1:1".into(),
            thread_id: "t1".into(),
            provider: "opencode".into(),
            at_ms: at("2026-12-21"),
            has_usage: false,
        })
        .unwrap();
        l
    }

    fn q(days: u32) -> ReportQuery {
        ReportQuery { days, providers: None, project_id: None, agent_ref: None }
    }

    #[test]
    fn totals_follow_the_definitions() {
        let r = seed().report(&q(30), "2026-12-21").unwrap();
        assert_eq!(r.totals.api_usd, Some(4.0 + 0.5 + 3.0)); // December rates: input 4 (change of 2026-12-01), cached 0.5
        assert_eq!(r.totals.tokens, 1_000_000 + 1_000_000 + 500); // cached reads are not processed tokens
        assert_eq!(r.totals.cache_hit_rate, Some(0.5));
        assert_eq!((r.totals.paid_usd, r.totals.saved_usd, r.totals.value_per_dollar), (None, None, None));
        assert_eq!(r.cost_source, CostSource::Mixed);
    }

    #[test]
    fn unpriced_models_are_listed_and_not_summed() {
        let r = seed().report(&q(30), "2026-12-21").unwrap();
        assert_eq!(r.unpriced, vec![UnpricedRow { provider: "claude".into(), model: "mystery".into(), tokens: 500 }]);
    }

    #[test]
    fn days_and_weeks() {
        let l = seed();
        let d = l.report(&q(30), "2026-12-21").unwrap();
        assert_eq!(
            (d.bucket, d.series.len(), d.from_day.as_str(), d.to_day.as_str()),
            (Bucket::Day, 30, "2026-11-22", "2026-12-21")
        );
        let w = l.report(&q(90), "2026-12-21").unwrap();
        assert_eq!((w.bucket, w.series.len(), w.series[0].day.as_str()), (Bucket::Week, 13, "2026-09-23"));
        assert_eq!(d.history_from.as_deref(), Some("2026-10-01"));
    }

    #[test]
    fn breakdowns_shares_and_filters() {
        let l = seed();
        let r = l.report(&q(30), "2026-12-21").unwrap();
        assert!((r.by_provider.iter().map(|b| b.share).sum::<f64>() - 1.0).abs() < 1e-9);
        assert_eq!(r.by_role.iter().map(|b| b.key.as_str()).collect::<Vec<_>>(), ["worker", "none"]);
        assert_eq!(r.by_account.iter().map(|b| b.key.as_str()).collect::<Vec<_>>(), ["acct-a"]);
        assert_eq!(r.missing_usage, vec![MissingUsage { provider: "opencode".into(), turns: 1 }]);
        let only = l.report(&ReportQuery { providers: Some(vec!["codex".into()]), ..q(30) }, "2026-12-21").unwrap();
        assert_eq!(only.totals.api_usd, Some(3.0));
        let p2 = l.report(&ReportQuery { project_id: Some("p2".into()), ..q(30) }, "2026-12-21").unwrap();
        assert_eq!(p2.by_project.len(), 1);
    }

    #[test]
    fn session_costs_hide_unknown_money() {
        let c = seed()
            .costs(&CostQuery { session_ids: Some(vec!["s1".into(), "s2".into(), "x1".into()]), thread_ids: None })
            .unwrap();
        assert_eq!(c["s1"].usd, Some(4.5));
        assert_eq!(c["s1"].source, CostSource::Estimate);
        assert_eq!(c["s2"].usd, None);
        assert_eq!(c["x1"].source, CostSource::Reported);
        assert_eq!(c["s1"].model.as_deref(), Some("claude-opus-5-1"));
    }

    #[test]
    fn other_periods_become_30_days_and_agents_see_no_accounts() {
        let l = seed();
        let r = l.report(&q(12), "2026-12-21").unwrap();
        assert_eq!((r.series.len(), r.from_day.as_str()), (30, "2026-11-22"));
        assert!(r.clone().for_agents().by_account.is_empty());
        assert_eq!(l.days_with_data("2026-11-22", "2026-12-21", None), 2);
        assert_eq!(l.days_with_data("2026-11-22", "2026-12-21", Some(&["codex".to_string()])), 1);
        assert_eq!(l.days_with_data("2026-09-23", "2026-12-21", None), 3);
    }

    #[test]
    fn an_empty_range_has_no_money_and_no_source() {
        let r = seed().report(&ReportQuery { agent_ref: Some("user:nobody".into()), ..q(7) }, "2026-12-21").unwrap();
        assert_eq!((r.totals.api_usd, r.totals.tokens, r.totals.cache_hit_rate), (None, 0, None));
        assert_eq!(r.cost_source, CostSource::None);
        assert_eq!(r.series.len(), 7);
        assert!(r.series.iter().all(|d| d.by_provider.is_empty()));
    }

    #[test]
    fn report_json_matches_fixture() {
        let r = seed().report(&q(7), "2026-12-21").unwrap();
        let text = serde_json::to_string_pretty(&r).unwrap() + "\n";
        let file = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../test/fixtures/usage-ledger/report.json");
        if std::env::var("UNIMUX_WRITE_FIXTURES").is_ok() {
            std::fs::write(file, &text).unwrap();
        }
        assert_eq!(std::fs::read_to_string(file).unwrap().replace("\r\n", "\n"), text);
    }
}
