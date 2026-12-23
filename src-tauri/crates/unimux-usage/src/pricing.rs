//! Our price table (`prices.json`, USD per 1M tokens, written from the vendors' public pricing pages) and the cost of one
//! usage observation on its day.
//!
//! Matching: the same provider, then the normalized model equal to a non-prefix entry, else the longest `prefix: true`
//! entry the model starts with. Base rates apply before the first change; each change, in date order, overrides the
//! fields it lists from its `on` day (inclusive). Long-context rates override the day's rates for one request whose input
//! is above `fromInputTokens`. A rate is needed only when its token count is above 0 (`reasoning` falls back to `output`);
//! an unknown model or a missing needed rate gives `None`, never 0.

use std::collections::HashSet;
use std::sync::OnceLock;

use serde::{Deserialize, Deserializer};
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};
use unimux_core::usage::{TokenCounts, UsageObservation};

use crate::days;

/// The table compiled into the app.
const EMBEDDED: &str = include_str!("../prices.json");

/// Tokens per price unit (prices are per 1M tokens).
const PER: f64 = 1_000_000.0;

/// The six rates of one model, USD per 1M tokens. `None` means the vendor does not charge or does not say.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct Rates {
    pub input: Option<f64>,
    pub cached_input: Option<f64>,
    pub cache_write_5m: Option<f64>,
    pub cache_write_1h: Option<f64>,
    pub output: Option<f64>,
    pub reasoning: Option<f64>,
}

/// A JSON number or null that tells "listed as null" (`Some(None)`) from "not listed" (`None`).
fn listed<'de, D: Deserializer<'de>>(d: D) -> Result<Option<Option<f64>>, D::Error> {
    Option::<f64>::deserialize(d).map(Some)
}

/// Any subset of the six rate fields; a listed field (a number or null) overrides, an absent one keeps the earlier rate.
#[derive(Debug, Clone, Copy, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RatePatch {
    #[serde(default, deserialize_with = "listed")]
    pub input: Option<Option<f64>>,
    #[serde(default, deserialize_with = "listed")]
    pub cached_input: Option<Option<f64>>,
    #[serde(default, rename = "cacheWrite5m", deserialize_with = "listed")]
    pub cache_write_5m: Option<Option<f64>>,
    #[serde(default, rename = "cacheWrite1h", deserialize_with = "listed")]
    pub cache_write_1h: Option<Option<f64>>,
    #[serde(default, deserialize_with = "listed")]
    pub output: Option<Option<f64>>,
    #[serde(default, deserialize_with = "listed")]
    pub reasoning: Option<Option<f64>>,
}

impl RatePatch {
    fn values(&self) -> [Option<Option<f64>>; 6] {
        [self.input, self.cached_input, self.cache_write_5m, self.cache_write_1h, self.output, self.reasoning]
    }
}

impl Rates {
    fn apply(&mut self, p: &RatePatch) {
        let set = |slot: &mut Option<f64>, v: Option<Option<f64>>| {
            if let Some(v) = v {
                *slot = v;
            }
        };
        set(&mut self.input, p.input);
        set(&mut self.cached_input, p.cached_input);
        set(&mut self.cache_write_5m, p.cache_write_5m);
        set(&mut self.cache_write_1h, p.cache_write_1h);
        set(&mut self.output, p.output);
        set(&mut self.reasoning, p.reasoning);
    }

    fn values(&self) -> [Option<f64>; 6] {
        [self.input, self.cached_input, self.cache_write_5m, self.cache_write_1h, self.output, self.reasoning]
    }

    /// Canonical JSON (keys sorted).
    fn to_json(self) -> Value {
        json!({
            "cacheWrite1h": self.cache_write_1h,
            "cacheWrite5m": self.cache_write_5m,
            "cachedInput": self.cached_input,
            "input": self.input,
            "output": self.output,
            "reasoning": self.reasoning,
        })
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LongContext {
    pub from_input_tokens: u64,
    pub rates: RatePatch,
}

#[derive(Debug, Clone, Deserialize)]
pub struct PriceChange {
    pub on: String,
    pub rates: RatePatch,
}

/// One row of `prices.json`.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PriceEntry {
    pub provider: String,
    pub model: String,
    #[serde(default)]
    pub prefix: bool,
    #[serde(default)]
    pub input: Option<f64>,
    #[serde(default)]
    pub cached_input: Option<f64>,
    #[serde(default, rename = "cacheWrite5m")]
    pub cache_write_5m: Option<f64>,
    #[serde(default, rename = "cacheWrite1h")]
    pub cache_write_1h: Option<f64>,
    #[serde(default)]
    pub output: Option<f64>,
    #[serde(default)]
    pub reasoning: Option<f64>,
    #[serde(default)]
    pub long_context: Option<LongContext>,
    #[serde(default)]
    pub changes: Vec<PriceChange>,
    pub source_url: String,
    pub verified_at: String,
}

impl PriceEntry {
    fn base(&self) -> Rates {
        Rates {
            input: self.input,
            cached_input: self.cached_input,
            cache_write_5m: self.cache_write_5m,
            cache_write_1h: self.cache_write_1h,
            output: self.output,
            reasoning: self.reasoning,
        }
    }

    /// The rates in effect on `day` (changes are sorted by date at load), with the long-context override when `long`.
    fn rates_on(&self, day: &str, long: bool) -> Rates {
        let mut r = self.base();
        for c in self.changes.iter().take_while(|c| c.on.as_str() <= day) {
            r.apply(&c.rates);
        }
        if long && let Some(lc) = &self.long_context {
            r.apply(&lc.rates);
        }
        r
    }
}

#[derive(Debug, Clone, Deserialize)]
struct PriceFile {
    version: u32,
    currency: String,
    #[serde(default)]
    unit: String,
    entries: Vec<PriceEntry>,
}

/// The parsed price table.
#[derive(Debug, Clone)]
pub struct PriceTable {
    /// First 16 hex characters of the sha256 of the table's text: another table has another id.
    id: String,
    version: u32,
    currency: String,
    unit: String,
    entries: Vec<PriceEntry>,
}

/// The estimated cost of one observation and the rates it was priced with.
#[derive(Debug, Clone, PartialEq)]
pub struct PricedCost {
    pub usd: f64,
    /// First 16 lowercase hex characters of the sha256 of `rate_basis_json`.
    pub rate_basis_id: String,
    /// Canonical JSON of `{long, model, provider, rates, sourceUrl, verifiedAt}`, stored once per id by the ledger.
    pub rate_basis_json: String,
}

/// Lowercased, trimmed model id without a `[1m]` suffix; the bool says it had one (the long-context flag).
pub fn normalize_model(model: &str) -> (String, bool) {
    let lower = model.trim().to_lowercase();
    match lower.strip_suffix("[1m]") {
        Some(base) => (base.trim_end().to_string(), true),
        None => (lower, false),
    }
}

pub(crate) fn sha256_hex(text: &str) -> String {
    Sha256::digest(text.as_bytes()).iter().map(|b| format!("{b:02x}")).collect()
}

/// `value` with every object's keys sorted, serialized without spaces.
fn canonical(value: &Value) -> String {
    fn sorted(v: &Value) -> Value {
        match v {
            Value::Object(m) => {
                let mut keys: Vec<&String> = m.keys().collect();
                keys.sort();
                let mut out = Map::new();
                for k in keys {
                    out.insert(k.clone(), sorted(&m[k]));
                }
                Value::Object(out)
            }
            Value::Array(a) => Value::Array(a.iter().map(sorted).collect()),
            other => other.clone(),
        }
    }
    sorted(value).to_string()
}

impl PriceTable {
    /// The table compiled into the app. A broken embedded file (caught by the tests) gives an empty table, so every cost
    /// is unknown instead of the app failing.
    pub fn embedded() -> &'static PriceTable {
        static TABLE: OnceLock<PriceTable> = OnceLock::new();
        TABLE.get_or_init(|| {
            PriceTable::from_json(EMBEDDED).unwrap_or_else(|_| PriceTable {
                id: String::new(),
                version: 1,
                currency: "USD".to_string(),
                unit: "per 1M tokens".to_string(),
                entries: Vec::new(),
            })
        })
    }

    /// Parses a price table. Only the JSON shape is checked here; `validate` checks the values.
    pub fn from_json(text: &str) -> Result<PriceTable, String> {
        let file: PriceFile = serde_json::from_str(text).map_err(|e| format!("prices.json: {e}"))?;
        let mut entries = file.entries;
        for e in &mut entries {
            e.changes.sort_by(|a, b| a.on.cmp(&b.on));
        }
        let id = sha256_hex(text)[..16].to_string();
        Ok(PriceTable { id, version: file.version, currency: file.currency, unit: file.unit, entries })
    }

    pub fn id(&self) -> &str {
        &self.id
    }

    pub fn entries(&self) -> &[PriceEntry] {
        &self.entries
    }

    /// Every problem of the table: version 1, USD, https `sourceUrl`, `YYYY-MM-DD` dates, unique (provider, model,
    /// prefix), lowercase model ids, finite rates >= 0, input and output present.
    pub fn validate(&self) -> Result<(), Vec<String>> {
        let mut errors = Vec::new();
        if self.version != 1 {
            errors.push(format!("version {} is not 1", self.version));
        }
        if self.currency != "USD" {
            errors.push(format!("currency {} is not USD", self.currency));
        }
        if self.unit != "per 1M tokens" {
            errors.push(format!("unit {:?} is not \"per 1M tokens\"", self.unit));
        }
        let mut seen = HashSet::new();
        for e in &self.entries {
            let at = format!("{} {}", e.provider, e.model);
            if e.provider.trim().is_empty() || e.model.trim().is_empty() {
                errors.push(format!("{at}: empty provider or model"));
            }
            if normalize_model(&e.model) != (e.model.clone(), false) {
                errors.push(format!("{at}: model is not a normalized id"));
            }
            if !seen.insert((e.provider.clone(), e.model.clone(), e.prefix)) {
                errors.push(format!("{at}: duplicate entry"));
            }
            if !e.source_url.starts_with("https://") {
                errors.push(format!("{at}: sourceUrl is not https"));
            }
            if !days::is_day(&e.verified_at) {
                errors.push(format!("{at}: verifiedAt {:?} is not YYYY-MM-DD", e.verified_at));
            }
            if e.input.is_none() || e.output.is_none() {
                errors.push(format!("{at}: input and output rates are required"));
            }
            let bad = |v: &Option<f64>| matches!(v, Some(x) if !x.is_finite() || *x < 0.0);
            if e.base().values().iter().any(bad) {
                errors.push(format!("{at}: a rate is negative or not finite"));
            }
            if let Some(lc) = &e.long_context {
                if lc.from_input_tokens == 0 {
                    errors.push(format!("{at}: longContext.fromInputTokens is 0"));
                }
                if lc.rates.values().iter().any(|v| matches!(v, Some(v) if bad(v))) {
                    errors.push(format!("{at}: a long-context rate is negative or not finite"));
                }
            }
            for c in &e.changes {
                if !days::is_day(&c.on) {
                    errors.push(format!("{at}: change date {:?} is not YYYY-MM-DD", c.on));
                }
                if c.rates.values().iter().any(|v| matches!(v, Some(v) if bad(v))) {
                    errors.push(format!("{at}: a rate of the change on {} is negative or not finite", c.on));
                }
            }
        }
        if errors.is_empty() { Ok(()) } else { Err(errors) }
    }

    /// The entry that prices `model` of `provider`: an exact id first, else the longest matching prefix.
    pub fn find(&self, provider: &str, model: &str) -> Option<&PriceEntry> {
        let (model, _) = normalize_model(model);
        let same = || self.entries.iter().filter(|e| e.provider == provider);
        same()
            .find(|e| !e.prefix && e.model == model)
            .or_else(|| same().filter(|e| e.prefix && model.starts_with(e.model.as_str())).max_by_key(|e| e.model.len()))
    }

    /// The estimated API-equivalent cost of `o` with the rates in effect on `day` (`YYYY-MM-DD`). `None` when the model
    /// is unknown or a rate needed for a non-zero count is missing.
    pub fn cost(&self, o: &UsageObservation, day: &str) -> Option<PricedCost> {
        self.cost_of(&o.provider, &o.model, &o.tokens, o.request_input_tokens, day)
    }

    /// [`PriceTable::cost`] from the counts alone; `request_input` is the whole input of the request.
    pub fn cost_of(
        &self,
        provider: &str,
        model: &str,
        t: &TokenCounts,
        request_input: Option<u64>,
        day: &str,
    ) -> Option<PricedCost> {
        let entry = self.find(provider, model)?;
        let long = entry.long_context.as_ref().is_some_and(|lc| request_input.is_some_and(|n| n > lc.from_input_tokens));
        let rates = entry.rates_on(day, long);
        let parts = [
            (t.input_uncached, rates.input),
            (t.input_cached, rates.cached_input),
            (t.cache_write_5m, rates.cache_write_5m),
            (t.cache_write_1h, rates.cache_write_1h),
            (t.output, rates.output),
            (t.reasoning, rates.reasoning.or(rates.output)),
        ];
        let mut usd = 0.0;
        for (count, rate) in parts {
            let count = count.unwrap_or(0);
            if count > 0 {
                usd += count as f64 * rate? / PER;
            }
        }
        let basis = json!({
            "long": long,
            "model": entry.model,
            "provider": entry.provider,
            "rates": rates.to_json(),
            "sourceUrl": entry.source_url,
            "verifiedAt": entry.verified_at,
        });
        let rate_basis_json = canonical(&basis);
        let rate_basis_id = sha256_hex(&rate_basis_json)[..16].to_string();
        Some(PricedCost { usd, rate_basis_id, rate_basis_json })
    }

    /// The earliest `verifiedAt` of the table (empty when the table is empty).
    pub fn oldest_verified(&self) -> String {
        self.entries.iter().map(|e| e.verified_at.as_str()).min().unwrap_or("").to_string()
    }

    /// The distinct (provider, sourceUrl) pairs in table order.
    pub fn sources(&self) -> Vec<(String, String)> {
        let mut out: Vec<(String, String)> = Vec::new();
        for e in &self.entries {
            let pair = (e.provider.clone(), e.source_url.clone());
            if !out.contains(&pair) {
                out.push(pair);
            }
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use unimux_core::usage::{ObservationSource, TokenCounts, UsageObservation};

    const TABLE: &str = r#"{ "version": 1, "currency": "USD", "unit": "per 1M tokens", "entries": [
 { "provider": "claude", "model": "claude-opus-5", "prefix": true, "input": 5, "cachedInput": 0.5, "cacheWrite5m": 6.25, "cacheWrite1h": 10, "output": 25,
   "longContext": { "fromInputTokens": 200000, "rates": { "input": 10, "output": 37.5 } },
   "changes": [ { "on": "2026-12-01", "rates": { "input": 4, "output": 20 } } ],
   "sourceUrl": "https://www.anthropic.com/pricing", "verifiedAt": "2026-12-21" },
 { "provider": "claude", "model": "claude-opus-5-5", "input": 6, "cachedInput": 0.6, "cacheWrite5m": 7.5, "cacheWrite1h": 12, "output": 30,
   "sourceUrl": "https://www.anthropic.com/pricing", "verifiedAt": "2026-12-21" },
 { "provider": "codex", "model": "gpt-6", "prefix": true, "input": 1.25, "cachedInput": 0.125, "cacheWrite5m": null, "cacheWrite1h": null, "output": 10,
   "sourceUrl": "https://openai.com/api/pricing/", "verifiedAt": "2026-12-21" } ] }"#;

    fn tk(unc: u64, cached: u64, w5: u64, w1: u64, out: u64, reas: u64) -> TokenCounts {
        let o = |n: u64| (n > 0).then_some(n);
        TokenCounts {
            input_uncached: o(unc),
            input_cached: o(cached),
            cache_write_5m: o(w5),
            cache_write_1h: o(w1),
            output: o(out),
            reasoning: o(reas),
        }
    }

    fn obs(provider: &str, model: &str, tokens: TokenCounts, req: Option<u64>) -> UsageObservation {
        UsageObservation {
            occurred_at_ms: 0,
            provider: provider.to_string(),
            model: model.to_string(),
            project_id: None,
            cwd: None,
            session_id: None,
            thread_id: None,
            cell_id: None,
            agent_id: None,
            account_key: None,
            source: ObservationSource::ClaudeTranscript,
            dedupe_key: "test".to_string(),
            tokens,
            reported_cost_usd: None,
            long_context: false,
            request_input_tokens: req,
        }
    }

    const M: u64 = 1_000_000;

    #[test]
    fn an_exact_id_beats_the_longest_prefix() {
        let t = PriceTable::from_json(TABLE).unwrap();
        assert_eq!(t.cost(&obs("claude", "claude-opus-5-5", tk(M, 0, 0, 0, 0, 0), None), "2026-11-15").unwrap().usd, 6.0);
        assert_eq!(
            t.cost(&obs("claude", "claude-opus-5-1-20261101", tk(M, 0, 0, 0, 0, 0), None), "2026-11-15").unwrap().usd,
            5.0
        );
    }

    #[test]
    fn every_token_field_has_its_rate() {
        let t = PriceTable::from_json(TABLE).unwrap();
        let c = t.cost(&obs("claude", "claude-opus-5-1", tk(M, 2 * M, M, M, M, 0), None), "2026-11-15").unwrap();
        assert_eq!(c.usd, 5.0 + 1.0 + 6.25 + 10.0 + 25.0);
    }

    #[test]
    fn the_rates_of_the_record_day_apply() {
        let t = PriceTable::from_json(TABLE).unwrap();
        let o = obs("claude", "claude-opus-5-1", tk(M, 0, 0, 0, M, 0), None);
        assert_eq!(t.cost(&o, "2026-11-30").unwrap().usd, 30.0);
        assert_eq!(t.cost(&o, "2026-12-01").unwrap().usd, 24.0);
        assert_ne!(t.cost(&o, "2026-11-30").unwrap().rate_basis_id, t.cost(&o, "2026-12-01").unwrap().rate_basis_id);
    }

    #[test]
    fn long_context_rates_only_above_the_threshold() {
        let t = PriceTable::from_json(TABLE).unwrap();
        let at = |req| t.cost(&obs("claude", "claude-opus-5-1[1m]", tk(M, 0, 0, 0, M, 0), req), "2026-11-15").unwrap().usd;
        assert_eq!(at(Some(200_000)), 30.0);
        assert_eq!(at(Some(200_001)), 47.5);
        assert_eq!(at(None), 30.0);
        assert_eq!(normalize_model("Claude-Opus-5-1[1M]"), ("claude-opus-5-1".to_string(), true));
    }

    #[test]
    fn unknown_model_or_a_missing_needed_rate_is_none_never_zero() {
        let t = PriceTable::from_json(TABLE).unwrap();
        assert!(t.cost(&obs("claude", "mystery-model", tk(M, 0, 0, 0, 0, 0), None), "2026-11-15").is_none());
        assert!(t.cost(&obs("codex", "claude-opus-5-5", tk(M, 0, 0, 0, 0, 0), None), "2026-11-15").is_none());
        assert!(t.cost(&obs("codex", "gpt-6.1-sol", tk(M, 0, 10, 0, 0, 0), None), "2026-11-15").is_none());
        assert_eq!(
            t.cost(&obs("codex", "gpt-6.1-sol", tk(M, 0, 0, 0, M, M), None), "2026-11-15").unwrap().usd,
            1.25 + 10.0 + 10.0
        );
    }

    #[test]
    fn sources_dates_basis_and_validation() {
        let t = PriceTable::from_json(TABLE).unwrap();
        assert_eq!(t.oldest_verified(), "2026-12-21");
        assert_eq!(
            t.sources(),
            vec![
                ("claude".to_string(), "https://www.anthropic.com/pricing".to_string()),
                ("codex".to_string(), "https://openai.com/api/pricing/".to_string()),
            ]
        );
        let c = t.cost(&obs("claude", "claude-opus-5-5", tk(M, 0, 0, 0, 0, 0), None), "2026-11-15").unwrap();
        assert!(c.rate_basis_json.starts_with(r#"{"long":false,"model":"claude-opus-5-5","provider":"claude","rates":{"#));
        assert_eq!(c.rate_basis_id.len(), 16);
        assert!(c.rate_basis_id.chars().all(|ch| ch.is_ascii_hexdigit() && !ch.is_ascii_uppercase()));
        let bad = TABLE.replace("https://openai.com", "http://openai.com").replace("\"input\": 6,", "\"input\": -6,");
        let errors = PriceTable::from_json(&bad).unwrap().validate().unwrap_err();
        assert_eq!(errors.len(), 2, "{errors:?}");
    }

    #[test]
    fn the_embedded_table_is_valid_and_covers_the_models_in_use() {
        // The model ids with more than a handful of hits in the dev box's transcripts on 2026-12-21.
        const MUST_PRICE: &[(&str, &str)] = &[
            ("claude", "claude-fable-5-2"),
            ("claude", "claude-opus-5-6"),
            ("claude", "claude-sonnet-5-6"),
            ("claude", "claude-opus-5-5"),
            ("claude", "claude-sonnet-5-5"),
            ("claude", "claude-haiku-5-5"),
            ("codex", "gpt-6.1-sol"),
        ];
        let t = PriceTable::embedded();
        assert!(t.validate().is_ok(), "{:?}", t.validate());
        for (p, m) in MUST_PRICE {
            assert!(t.cost(&obs(p, m, tk(M, 0, 0, 0, M, 0), None), "2026-12-21").is_some(), "{p} {m} has no price");
        }
    }

    #[test]
    fn the_newest_claude_models_have_their_list_price_and_an_unknown_one_has_none() {
        let t = PriceTable::embedded();
        let usd = |model: &str, tokens| t.cost(&obs("claude", model, tokens, None), "2026-12-23").map(|c| c.usd);
        let each = |model: &str| {
            [tk(M, 0, 0, 0, 0, 0), tk(0, M, 0, 0, 0, 0), tk(0, 0, M, 0, 0, 0), tk(0, 0, 0, M, 0, 0), tk(0, 0, 0, 0, M, 0)]
                .map(|tokens| usd(model, tokens).unwrap())
        };
        assert_eq!(each("claude-opus-5-6"), [4.0, 0.2, 5.0, 8.0, 20.0]);
        assert_eq!(each("claude-sonnet-5-6[1m]"), [2.0, 0.1, 2.5, 4.0, 10.0]);
        // No guess from an older model of the family: the Usage page names the model as one without a price.
        assert_eq!(usd("claude-opus-9-1", tk(M, 0, 0, 0, 0, 0)), None);
    }
}
