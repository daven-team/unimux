//! Usage plan settings normalizer (plan 07, US-2): `settings.usagePlans` (`normalize_usage_plans`), the twin of
//! `normalizeUsagePlans` in `src/shared/usageLedger.ts`.

use super::js;
use serde_json::{Map, Value};

/// The most entries kept (the first ones in key order).
const MAX_ENTRIES: usize = 64;
/// The highest monthly price accepted, in USD.
const MAX_MONTHLY_USD: f64 = 10000.0;

/// `^acct-[0-9a-f]{16}$`
fn is_account_key(k: &str) -> bool {
    k.strip_prefix("acct-").is_some_and(|h| h.len() == 16 && h.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)))
}

/// `^[a-z0-9-]{1,40}$`
fn is_plan_id(s: &str) -> bool {
    (1..=40).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

/// `settings.usagePlans`: only well-formed account keys, plan ids of lower-case letters, digits and hyphens, a monthly price
/// from 0 to 10000 USD rounded to cents (`Math.round(n * 100) / 100`) and the currency `"USD"`; an entry with nothing valid
/// is dropped, an empty map is `None` (the key stays absent). At most 64 entries, the first ones in key order.
pub fn normalize_usage_plans(v: Option<&Value>) -> Option<Value> {
    let map = js::record(v)?;
    let mut out = Map::new();
    for (key, entry) in map {
        if out.len() >= MAX_ENTRIES {
            break;
        }
        let Some(entry) = js::record(Some(entry)).filter(|_| is_account_key(key)) else {
            continue;
        };
        let mut plan = Map::new();
        if let Some(id) = js::string(entry.get("planId")).filter(|s| is_plan_id(s)) {
            plan.insert("planId".into(), Value::from(id));
        }
        if let Some(n) = js::number(entry.get("monthlyUsd")).filter(|n| n.is_finite() && (0.0..=MAX_MONTHLY_USD).contains(n)) {
            plan.insert("monthlyUsd".into(), js::num(js::round(n * 100.0) / 100.0));
        }
        if js::string(entry.get("currency")) == Some("USD") {
            plan.insert("currency".into(), Value::from("USD"));
        }
        if !plan.is_empty() {
            out.insert(key.clone(), Value::Object(plan));
        }
    }
    (!out.is_empty()).then_some(Value::Object(out))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn usage_plans_match_the_ts_rules() {
        let v = json!({ "acct-0123456789abcdef": { "planId": "claude-max-20x", "monthlyUsd": 200.004, "currency": "USD" },
                        "acct-zz": { "monthlyUsd": 5 }, "acct-1111111111111111": {} });
        assert_eq!(
            normalize_usage_plans(Some(&v)),
            Some(json!({ "acct-0123456789abcdef": { "planId": "claude-max-20x", "monthlyUsd": 200, "currency": "USD" } }))
        );
        assert_eq!(normalize_usage_plans(Some(&json!("x"))), None);
    }

    #[test]
    fn usage_plans_drop_bad_values_and_empty_maps() {
        let v = json!({ "acct-fedcba9876543210": { "monthlyUsd": -1, "planId": "Bad Id!" },
                        "acct-1111111111111111": { "monthlyUsd": 10001, "currency": "EUR" },
                        "acct-2222222222222222": { "monthlyUsd": 20.004, "planId": "claude-pro" } });
        assert_eq!(
            normalize_usage_plans(Some(&v)),
            Some(json!({ "acct-2222222222222222": { "monthlyUsd": 20, "planId": "claude-pro" } }))
        );
        for v in [json!(null), json!([]), json!({}), json!({ "acct-0123456789abcdef": {} })] {
            assert_eq!(normalize_usage_plans(Some(&v)), None);
        }
        assert_eq!(normalize_usage_plans(None), None);
    }

    #[test]
    fn usage_plans_keep_the_first_64_entries() {
        let mut m = Map::new();
        for i in 0..70u32 {
            m.insert(format!("acct-{i:016x}"), json!({ "monthlyUsd": i }));
        }
        let out = normalize_usage_plans(Some(&Value::Object(m))).unwrap();
        let keys: Vec<&String> = out.as_object().unwrap().keys().collect();
        assert_eq!(keys.len(), 64);
        assert_eq!(keys[63], &format!("acct-{:016x}", 63));
    }
}
