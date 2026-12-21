//! Rebuilds a usage object from whitelisted fields only (port of src/main/usage/sanitize.ts), so nothing unknown reaches the
//! state, the listeners or the cache file.

use serde_json::Value;

use super::parse::num;
use super::types::{
    Credits, ExtraUsage, ExtraWindow, HeldBy, Overage, Provider, ProviderUsage, Source, Status, UsageWindow, WindowId,
    WindowKind, clamp_percent,
};
use crate::js;

fn text(value: Option<&Value>, max: usize) -> Option<String> {
    match value {
        Some(Value::String(s)) if !s.is_empty() => Some(unimux_core::utf16::slice(s, 0, max)),
        _ => None,
    }
}

fn stamp(value: Option<&Value>) -> Option<f64> {
    js::finite(value).filter(|v| *v >= 0.0)
}

/// 1.3.0 `extraWindows`: entries of a known kind with a finite percent (clamped) and a reset time of 0 or more.
fn extra_windows(value: Option<&Value>) -> Vec<ExtraWindow> {
    let mut windows = Vec::new();
    for entry in value.and_then(Value::as_array).map(Vec::as_slice).unwrap_or(&[]) {
        let Some(e) = entry.as_object() else { continue };
        let Some(kind) = e.get("id").and_then(Value::as_str).and_then(WindowKind::parse) else { continue };
        let Some(used) = js::finite(e.get("usedPercent")) else { continue };
        let Some(resets) = js::finite(e.get("resetsAt")).filter(|r| *r >= 0.0) else { continue };
        windows.push(ExtraWindow { kind, used_percent: clamp_percent(used), resets_at: resets });
    }
    windows
}

/// 1.3.0 `extra`: numbers through `num`, flags only when `true`; `None` when neither part is an object.
fn extra_usage(value: Option<&Value>) -> Option<ExtraUsage> {
    let raw = js::record(value)?;
    let overage = js::record(raw.get("overage")).map(|o| Overage {
        enabled: o.get("enabled") == Some(&Value::Bool(true)),
        monthly_limit: num(o.get("monthlyLimit")),
        used_credits: num(o.get("usedCredits")),
        utilization: num(o.get("utilization")),
    });
    let credits = js::record(raw.get("credits"))
        .map(|c| Credits { balance: num(c.get("balance")), unlimited: c.get("unlimited") == Some(&Value::Bool(true)) });
    (overage.is_some() || credits.is_some()).then_some(ExtraUsage { overage, credits })
}

/// `sanitizeUsage` of a JSON value (the cache file).
pub fn sanitize_usage(raw: &Value) -> Option<ProviderUsage> {
    let raw = raw.as_object()?;
    let account_id = raw.get("accountId").and_then(Value::as_str).filter(|a| !a.is_empty() && js::len16(a) <= 80)?;
    let provider = Provider::parse(raw.get("provider").and_then(Value::as_str)?)?;
    let status = Status::parse(raw.get("status").and_then(Value::as_str)?)?;
    let source = Source::parse(raw.get("source").and_then(Value::as_str)?)?;
    let fetched_at = js::finite(raw.get("fetchedAt"))?;
    let mut windows = Vec::new();
    for entry in raw.get("windows").and_then(Value::as_array).map(Vec::as_slice).unwrap_or(&[]) {
        let Some(e) = entry.as_object() else { continue };
        let Some(id) = e.get("id").and_then(Value::as_str).and_then(WindowId::parse) else { continue };
        let Some(used) = js::finite(e.get("usedPercent")) else { continue };
        let Some(resets) = js::finite(e.get("resetsAt")).filter(|r| *r >= 0.0) else { continue };
        windows.push(UsageWindow { id, used_percent: clamp_percent(used), resets_at: resets });
    }
    Some(ProviderUsage {
        account_id: account_id.to_string(),
        provider,
        status,
        plan: text(raw.get("plan"), 120),
        email: text(raw.get("email"), 120),
        org: text(raw.get("org"), 120),
        managed: raw.get("managed").and_then(Value::as_bool),
        windows,
        extra_windows: extra_windows(raw.get("extraWindows")),
        extra: extra_usage(raw.get("extra")),
        fetched_at,
        source,
        error: text(raw.get("error"), 64),
        attempt_at: stamp(raw.get("attemptAt")),
        retry_at: stamp(raw.get("retryAt")),
        active: raw.get("active") == Some(&Value::Bool(true)),
        held_by: raw.get("heldBy").and_then(Value::as_str).and_then(HeldBy::parse),
        login_expires_at: stamp(raw.get("loginExpiresAt")),
        subscription: text(raw.get("subscription"), 32),
        payment_url: super::subscription::payment_url(text(raw.get("paymentUrl"), 300)),
    })
}

/// `sanitizeUsage` of a usage the fetchers built (the same limits on texts, ids and numbers).
pub fn sanitize(usage: &ProviderUsage) -> Option<ProviderUsage> {
    if !usage.fetched_at.is_finite() {
        return None;
    }
    sanitize_usage(&usage.to_value())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn keeps_only_whitelisted_fields_and_valid_windows() {
        let raw = json!({
            "accountId": "claude:main", "provider": "claude", "status": "ok", "source": "live", "fetchedAt": 5,
            "windows": [{ "id": "5h", "usedPercent": 140, "resetsAt": 10 }, { "id": "1d", "usedPercent": 1, "resetsAt": 1 },
                        { "id": "7d", "usedPercent": 1, "resetsAt": -1 }],
            "plan": "x".repeat(130), "token": "secret", "error": "", "attemptAt": -3, "retryAt": 7, "active": "yes",
            "heldBy": "cswap", "managed": false,
        });
        let u = sanitize_usage(&raw).unwrap();
        assert_eq!(u.windows, vec![UsageWindow { id: WindowId::FiveHour, used_percent: 100.0, resets_at: 10.0 }]);
        assert_eq!(u.plan.as_deref().map(str::len), Some(120));
        assert_eq!((u.error.clone(), u.attempt_at, u.retry_at, u.active), (None, None, Some(7.0), false));
        assert_eq!((u.held_by, u.managed), (Some(HeldBy::Cswap), Some(false)));
        assert!(!u.to_value().to_string().contains("secret"));
        assert!(sanitize_usage(&json!({ "accountId": "", "provider": "claude" })).is_none());
        assert!(
            sanitize_usage(&json!({ "accountId": "a", "provider": "x", "status": "ok", "source": "live", "fetchedAt": 1 }))
                .is_none()
        );
    }

    #[test]
    fn extra_windows_round_trip_and_a_1_2_8_reader_keeps_the_main_windows() {
        let raw = json!({ "accountId": "claude:main", "provider": "claude", "status": "ok", "source": "live", "fetchedAt": 1,
            "windows": [{ "id": "5h", "usedPercent": 1, "resetsAt": 0 }],
            "extraWindows": [{ "id": "7d-opus", "usedPercent": 140, "resetsAt": 5 }, { "id": "bogus", "usedPercent": 1, "resetsAt": 0 }],
            "extra": { "overage": { "enabled": true, "monthlyLimit": 10, "usedCredits": null, "utilization": null } } });
        let u = sanitize_usage(&raw).unwrap();
        assert_eq!(u.extra_windows.len(), 1);
        assert_eq!(u.extra_windows[0].used_percent, 100.0);
        assert_eq!(sanitize_usage(&u.to_value()).unwrap(), u);
        // the 1.2.8 rule: windows by WindowId only, unknown top-level keys ignored
        let old: Vec<_> = raw["windows"].as_array().unwrap().iter().filter_map(|w| WindowId::parse(w["id"].as_str()?)).collect();
        assert_eq!(old, [WindowId::FiveHour]);
        assert!(WindowId::parse("7d-opus").is_none());
    }

    /// usage-shared "requires a non-empty account id of at most 80 characters", "keeps org (max 120) and managed (boolean
    /// only) and drops unknown fields", "keeps the new fields through sanitizing and drops bad ones"
    #[test]
    fn ts_account_id_org_managed_and_the_new_fields() {
        let valid = || json!({ "accountId": "claude:main", "provider": "claude", "status": "ok", "fetchedAt": 1, "source": "live", "windows": [] });
        let with = |k: &str, v: Value| {
            let mut x = valid();
            x[k] = v;
            sanitize_usage(&x)
        };
        assert_eq!(sanitize_usage(&valid()).unwrap().account_id, "claude:main");
        let mut none = valid();
        none.as_object_mut().unwrap().remove("accountId");
        assert!(sanitize_usage(&none).is_none());
        assert!(with("accountId", json!("")).is_none());
        assert!(with("accountId", json!(5)).is_none());
        assert!(with("accountId", json!("a".repeat(81))).is_none());
        assert!(with("accountId", json!("a".repeat(80))).is_some());

        let mut x = valid();
        x["org"] = json!("o".repeat(200));
        x["managed"] = json!(true);
        x["token"] = json!("SECRET");
        let u = sanitize_usage(&x).unwrap();
        assert_eq!((u.org.as_deref().map(str::len), u.managed), (Some(120), Some(true)));
        assert!(!u.to_value().to_string().contains("SECRET"));
        let mut x = valid();
        x["managed"] = json!("yes");
        x["org"] = json!(5);
        let u = sanitize_usage(&x).unwrap();
        assert_eq!((u.managed, u.org), (None, None));
        assert_eq!(with("managed", json!(false)).unwrap().managed, Some(false));

        let mut x = valid();
        x["status"] = json!("error");
        x["attemptAt"] = json!(5);
        x["retryAt"] = json!(10);
        x["active"] = json!(true);
        x["heldBy"] = json!("live");
        let u = sanitize_usage(&x).unwrap();
        assert_eq!((u.attempt_at, u.retry_at, u.active, u.held_by), (Some(5.0), Some(10.0), true, Some(HeldBy::Live)));
        x["attemptAt"] = json!("x");
        x["retryAt"] = json!(-1);
        x["active"] = json!("yes");
        x["heldBy"] = json!("nobody");
        x["shared"] = json!(true);
        let u = sanitize_usage(&x).unwrap();
        assert_eq!((u.attempt_at, u.retry_at, u.active, u.held_by), (None, None, false, None));
        assert!(!u.to_value().to_string().contains("shared"));
        assert_eq!(with("status", json!("elsewhere")).unwrap().status, Status::Elsewhere);
    }
}
