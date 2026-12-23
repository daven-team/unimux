//! Our plan table (`plans.json`, monthly USD from the vendors' public pricing pages), the plan of each signed-in account
//! and what the counted subscriptions cost over a period.
//!
//! An account's plan comes from the user's override first (`settings.usagePlans`: an amount, then a plan id), else from
//! the account card's plan label (`hints`, compared lowercased; "Max" without a multiplier and the ChatGPT plan type "pro",
//! which does not name its tier, match nothing: a plan is never guessed), else none. Only paid subscriptions count:
//! lapsed, unpaid and API-key accounts pay 0 here.

use std::collections::{BTreeMap, HashSet};
use std::sync::OnceLock;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::days;

/// The table compiled into the app.
const EMBEDDED: &str = include_str!("../plans.json");

/// Months per year over days per year: a monthly price prorated per day.
const MONTHS_PER_DAY: f64 = 12.0 / 365.0;

/// One row of `plans.json`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanDef {
    pub provider: String,
    pub id: String,
    pub name: String,
    pub monthly_usd: f64,
    /// Lowercased account plan labels that mean this plan.
    pub hints: Vec<String>,
    pub source_url: String,
    pub verified_at: String,
}

fn usd() -> String {
    "USD".to_string()
}

#[derive(Debug, Clone, Deserialize)]
struct PlanFile {
    version: u32,
    #[serde(default = "usd")]
    currency: String,
    plans: Vec<PlanDef>,
}

/// The parsed plan table.
#[derive(Debug, Clone)]
pub struct PlanTable {
    version: u32,
    currency: String,
    plans: Vec<PlanDef>,
}

impl PlanTable {
    /// The table compiled into the app. A broken embedded file (caught by the tests) gives an empty table, so every plan
    /// is unknown instead of the app failing.
    pub fn embedded() -> &'static PlanTable {
        static TABLE: OnceLock<PlanTable> = OnceLock::new();
        TABLE.get_or_init(|| {
            PlanTable::from_json(EMBEDDED).unwrap_or_else(|_| PlanTable { version: 1, currency: usd(), plans: Vec::new() })
        })
    }

    /// Parses a plan table. Only the JSON shape is checked here; `validate` checks the values.
    pub fn from_json(text: &str) -> Result<PlanTable, String> {
        let file: PlanFile = serde_json::from_str(text).map_err(|e| format!("plans.json: {e}"))?;
        Ok(PlanTable { version: file.version, currency: file.currency, plans: file.plans })
    }

    pub fn plans(&self) -> &[PlanDef] {
        &self.plans
    }

    /// Every problem of the table: version 1, USD, unique non-empty ids, a name, a finite monthly price >= 0, lowercase
    /// trimmed hints that name one plan per provider, https `sourceUrl`, `YYYY-MM-DD` `verifiedAt`.
    pub fn validate(&self) -> Result<(), Vec<String>> {
        let mut errors = Vec::new();
        if self.version != 1 {
            errors.push(format!("version {} is not 1", self.version));
        }
        if self.currency != "USD" {
            errors.push(format!("currency {} is not USD", self.currency));
        }
        let mut ids = HashSet::new();
        let mut hints = HashSet::new();
        for p in &self.plans {
            let at = format!("{} {}", p.provider, p.id);
            if p.provider.trim().is_empty() || p.id.trim().is_empty() || p.name.trim().is_empty() {
                errors.push(format!("{at}: empty provider, id or name"));
            }
            if !ids.insert(p.id.clone()) {
                errors.push(format!("{at}: duplicate id"));
            }
            if !p.monthly_usd.is_finite() || p.monthly_usd < 0.0 {
                errors.push(format!("{at}: monthlyUsd is negative or not finite"));
            }
            for h in &p.hints {
                if h.is_empty() || *h != h.trim().to_lowercase() {
                    errors.push(format!("{at}: hint {h:?} is not a lowercased trimmed label"));
                }
                if !hints.insert((p.provider.clone(), h.clone())) {
                    errors.push(format!("{at}: hint {h:?} names more than one plan"));
                }
            }
            if !p.source_url.starts_with("https://") {
                errors.push(format!("{at}: sourceUrl is not https"));
            }
            if !days::is_day(&p.verified_at) {
                errors.push(format!("{at}: verifiedAt {:?} is not YYYY-MM-DD", p.verified_at));
            }
        }
        if errors.is_empty() { Ok(()) } else { Err(errors) }
    }

    /// The plan of `provider` whose hints hold the account's plan label (compared lowercased and trimmed).
    pub fn plan(&self, provider: &str, plan_hint: &str) -> Option<&PlanDef> {
        let hint = plan_hint.trim().to_lowercase();
        if hint.is_empty() {
            return None;
        }
        self.plans.iter().find(|p| p.provider == provider && p.hints.contains(&hint))
    }

    pub fn by_id(&self, id: &str) -> Option<&PlanDef> {
        self.plans.iter().find(|p| p.id == id)
    }

    /// The plans of `provider` in table order (the choices of the Settings plan picker).
    pub fn for_provider(&self, provider: &str) -> Vec<&PlanDef> {
        self.plans.iter().filter(|p| p.provider == provider).collect()
    }
}

/// How an account pays, from the account card.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Billing {
    Subscription,
    Lapsed,
    Unpaid,
    ApiKey,
    Unknown,
}

/// One signed-in account as the plan resolution sees it.
#[derive(Debug, Clone, PartialEq)]
pub struct AccountBilling {
    /// `ledger_account_key` of the account's identity: the key of ledger rows and of `settings.usagePlans`.
    pub account_key: String,
    /// The accounts store id (`ProviderUsage.id`), used by the renderer for the label.
    pub account_id: String,
    pub provider: String,
    pub label: String,
    /// The account card's plan label ("Pro", "Max 20x", "plus").
    pub plan_hint: Option<String>,
    pub billing: Billing,
    /// Extra usage paid in the current billing period, when the provider reports it.
    pub extra_paid_usd: Option<f64>,
}

/// The user's choice for one account (`settings.usagePlans[accountKey]`).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanOverride {
    #[serde(default)]
    pub plan_id: Option<String>,
    #[serde(default)]
    pub monthly_usd: Option<f64>,
}

/// Where an account's plan came from.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PlanSource {
    Auto,
    User,
    None,
}

/// The plan of one account (contract 7.4 `PlanInfo`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanInfo {
    pub account_key: String,
    pub account_id: String,
    pub provider: String,
    pub plan_id: Option<String>,
    pub name: Option<String>,
    pub monthly_usd: Option<f64>,
    pub source: PlanSource,
    /// `true` only for a paid subscription.
    pub counted: bool,
}

/// The plan of every account, in the accounts' order: the override's amount wins (`user`), then the override's plan
/// (`user`), then the plan label (`auto`), else `none`. An override plan id of another provider or one the table no
/// longer has is ignored, as is an amount that is negative or not finite.
pub fn resolve_plans(
    accounts: &[AccountBilling],
    overrides: &BTreeMap<String, PlanOverride>,
    table: &PlanTable,
) -> Vec<PlanInfo> {
    accounts
        .iter()
        .map(|a| {
            let o = overrides.get(&a.account_key);
            let user_plan =
                o.and_then(|o| o.plan_id.as_deref()).and_then(|id| table.by_id(id)).filter(|p| p.provider == a.provider);
            let user_amount = o.and_then(|o| o.monthly_usd).filter(|v| v.is_finite() && *v >= 0.0);
            let auto_plan = a.plan_hint.as_deref().and_then(|h| table.plan(&a.provider, h));
            let (plan, monthly_usd, source) = match (user_amount, user_plan, auto_plan) {
                (Some(amount), plan, auto) => (plan.or(auto), Some(amount), PlanSource::User),
                (None, Some(plan), _) => (Some(plan), Some(plan.monthly_usd), PlanSource::User),
                (None, None, Some(plan)) => (Some(plan), Some(plan.monthly_usd), PlanSource::Auto),
                (None, None, None) => (None, None, PlanSource::None),
            };
            PlanInfo {
                account_key: a.account_key.clone(),
                account_id: a.account_id.clone(),
                provider: a.provider.clone(),
                plan_id: plan.map(|p| p.id.clone()),
                name: plan.map(|p| p.name.clone()),
                monthly_usd,
                source,
                counted: a.billing == Billing::Subscription,
            }
        })
        .collect()
}

/// What the counted subscriptions of `providers` (all when `None`) cost over a period: each monthly price x
/// `days_with_data` x 12 / 365, plus each counted account's extra usage when the period `includes_today`. `None` when
/// no counted plan has a price and no extra usage is known.
pub fn paid_for_period(
    plans: &[PlanInfo],
    accounts: &[AccountBilling],
    providers: Option<&[String]>,
    days_with_data: u32,
    includes_today: bool,
) -> Option<f64> {
    let wanted = |provider: &str| providers.is_none_or(|ps| ps.iter().any(|p| p == provider));
    let counted: Vec<&PlanInfo> = plans.iter().filter(|p| p.counted && wanted(&p.provider)).collect();
    let mut known = false;
    let mut total = 0.0;
    for p in &counted {
        if let Some(monthly) = p.monthly_usd {
            known = true;
            total += monthly * f64::from(days_with_data) * MONTHS_PER_DAY;
        }
    }
    if includes_today {
        for a in accounts {
            if let Some(extra) = a.extra_paid_usd.filter(|v| v.is_finite())
                && counted.iter().any(|p| p.account_key == a.account_key)
            {
                known = true;
                total += extra;
            }
        }
    }
    known.then_some(total)
}

/// The ledger's key of an account: `"acct-"` + the first 16 hex characters of the sha256 of its identity key, so the
/// ledger and the settings never hold an email or an account id.
pub fn ledger_account_key(identity_key: &str) -> String {
    let hex: String = Sha256::digest(identity_key.as_bytes()).iter().take(8).map(|b| format!("{b:02x}")).collect();
    format!("acct-{hex}")
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;

    use super::*;

    fn acct(key: &str, provider: &str, hint: Option<&str>, billing: Billing) -> AccountBilling {
        AccountBilling {
            account_key: key.to_string(),
            account_id: key.to_string(),
            provider: provider.to_string(),
            label: key.to_string(),
            plan_hint: hint.map(str::to_string),
            billing,
            extra_paid_usd: None,
        }
    }

    #[test]
    fn plan_hints_map_account_labels_to_plans() {
        let t = PlanTable::embedded();
        let id = |p: &str, h: &str| t.plan(p, h).map(|d| d.id.as_str());
        assert_eq!(id("claude", "Max 20x"), Some("claude-max-20x"));
        assert_eq!(id("claude", "Max 5x"), Some("claude-max-5x"));
        assert_eq!(id("claude", "Pro"), Some("claude-pro"));
        assert_eq!(id("codex", "plus"), Some("chatgpt-plus"));
        assert_eq!(id("codex", "free"), Some("chatgpt-free"));
        // ChatGPT Pro has three tiers (Pro 100, Pro 200, Pro 500) and the plan type "pro" does not say which: never guessed.
        assert_eq!(id("codex", "pro"), None);
        let tiers = t.for_provider("codex").into_iter().map(|d| (d.id.as_str(), d.monthly_usd)).collect::<Vec<_>>();
        assert_eq!(
            tiers,
            vec![
                ("chatgpt-free", 0.0),
                ("chatgpt-plus", 20.0),
                ("chatgpt-pro-100", 100.0),
                ("chatgpt-pro-200", 200.0),
                ("chatgpt-pro-500", 500.0)
            ]
        );
        assert_eq!(id("claude", "Max"), None);
        assert_eq!(id("codex", "Max 20x"), None);
    }

    #[test]
    fn resolve_prefers_the_user_amount_then_the_user_plan_then_auto() {
        let t = PlanTable::from_json(r#"{"version":1,"plans":[{"provider":"claude","id":"claude-pro","name":"Pro","monthlyUsd":20,"hints":["pro"],"sourceUrl":"https://www.anthropic.com/pricing","verifiedAt":"2026-12-21"},
          {"provider":"claude","id":"claude-max-20x","name":"Max 20x","monthlyUsd":200,"hints":["max 20x"],"sourceUrl":"https://www.anthropic.com/pricing","verifiedAt":"2026-12-21"}]}"#).unwrap();
        let accounts = [
            acct("acct-a", "claude", Some("Pro"), Billing::Subscription),
            acct("acct-b", "claude", Some("Pro"), Billing::Subscription),
            acct("acct-c", "claude", Some("Max"), Billing::Subscription),
            acct("acct-d", "claude", Some("Pro"), Billing::Subscription),
        ];
        let mut o = BTreeMap::new();
        o.insert("acct-b".into(), PlanOverride { plan_id: Some("claude-max-20x".into()), monthly_usd: None });
        o.insert("acct-d".into(), PlanOverride { plan_id: Some("claude-max-20x".into()), monthly_usd: Some(180.0) });
        let p = resolve_plans(&accounts, &o, &t);
        assert_eq!(
            p.iter().map(|i| (i.plan_id.as_deref(), i.monthly_usd, i.source)).collect::<Vec<_>>(),
            vec![
                (Some("claude-pro"), Some(20.0), PlanSource::Auto),
                (Some("claude-max-20x"), Some(200.0), PlanSource::User),
                (None, None, PlanSource::None),
                (Some("claude-max-20x"), Some(180.0), PlanSource::User),
            ]
        );
    }

    #[test]
    fn lapsed_unpaid_and_api_key_accounts_are_not_counted() {
        let t = PlanTable::embedded();
        let accounts = [
            acct("acct-l", "claude", Some("Pro"), Billing::Lapsed),
            acct("acct-u", "claude", Some("Pro"), Billing::Unpaid),
            acct("acct-k", "claude", None, Billing::ApiKey),
        ];
        let p = resolve_plans(&accounts, &BTreeMap::new(), t);
        assert!(p.iter().all(|i| !i.counted));
        assert_eq!(paid_for_period(&p, &accounts, None, 30, true), None);
    }

    #[test]
    fn paid_is_prorated_over_the_days_with_data_plus_extra_usage_today() {
        let accounts = [
            AccountBilling { extra_paid_usd: Some(12.5), ..acct("acct-a", "claude", Some("Max 20x"), Billing::Subscription) },
            acct("acct-b", "codex", Some("plus"), Billing::Subscription),
        ];
        let mut p = resolve_plans(&accounts, &BTreeMap::new(), PlanTable::embedded());
        p[0].monthly_usd = Some(200.0);
        p[1].monthly_usd = Some(20.0);
        let paid = paid_for_period(&p, &accounts, None, 15, false).unwrap();
        assert!((paid - 220.0 * 15.0 * 12.0 / 365.0).abs() < 1e-9);
        assert!((paid_for_period(&p, &accounts, None, 15, true).unwrap() - paid - 12.5).abs() < 1e-9);
        assert!(
            (paid_for_period(&p, &accounts, Some(&["codex".to_string()][..]), 15, false).unwrap() - 20.0 * 15.0 * 12.0 / 365.0)
                .abs()
                < 1e-9
        );
    }

    #[test]
    fn account_keys_never_hold_the_identity() {
        let k = ledger_account_key("email:someone@example.com:org");
        assert!(k.starts_with("acct-") && k.len() == 21 && !k.contains('@'));
        assert_eq!(k, ledger_account_key("email:someone@example.com:org"));
    }

    #[test]
    fn the_embedded_plans_are_valid() {
        assert!(PlanTable::embedded().validate().is_ok());
    }
}
