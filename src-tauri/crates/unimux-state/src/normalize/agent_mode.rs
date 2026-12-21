//! Agent mode settings normalizer (plan 05, AG-1): `settings.agentMode` (`normalize_agent_mode`).
//!
//! The twin of `normalizeAgentModeSettings` (src/shared/chat.ts); the normalize goldens check both byte for byte.

use super::js;
use serde_json::{Map, Value};

/// At most this many open threads are remembered.
const MAX_OPEN_THREADS: usize = 20;

/// A finite number floored and clamped to `[min, max]`; anything else is `fallback`.
fn clamp_int(v: Option<&Value>, min: f64, max: f64, fallback: u32) -> Value {
    match js::number(v) {
        Some(n) if n.is_finite() => js::num(n.floor().max(min).min(max)),
        _ => Value::from(fallback),
    }
}

/// `normalizeAgentModeSettings(v)`: numbers floored and clamped, `defaultPermission` is `auto` only when exactly `auto`,
/// `openThreads` unique strings in order (at most 20); unknown keys survive, also inside `caps`.
pub fn normalize_agent_mode(v: Option<&Value>) -> Value {
    let raw_caps = js::get(v, "caps");
    let g = |k: &str| js::get(v, k);
    let mut open: Vec<Value> = Vec::new();
    if let Some(Value::Array(items)) = g("openThreads") {
        for id in items {
            if open.len() >= MAX_OPEN_THREADS {
                break;
            }
            if id.is_string() && !open.contains(id) {
                open.push(id.clone());
            }
        }
    }
    let mut out = Map::new();
    if js::record(v).is_some() {
        js::spread_into(&mut out, v);
    }
    out.insert("maxLiveSessions".into(), clamp_int(g("maxLiveSessions"), 1.0, 16.0, 6));
    out.insert("idleStopMinutes".into(), clamp_int(g("idleStopMinutes"), 1.0, 120.0, 10));
    out.insert("approvalTimeoutMinutes".into(), clamp_int(g("approvalTimeoutMinutes"), 1.0, 240.0, 30));
    let auto = g("defaultPermission").and_then(Value::as_str) == Some("auto");
    out.insert("defaultPermission".into(), Value::from(if auto { "auto" } else { "ask" }));
    out.insert("openThreads".into(), Value::Array(open));
    out.insert("archiveAfterDays".into(), clamp_int(g("archiveAfterDays"), 0.0, 365.0, 14));
    let mut caps = Map::new();
    if js::record(raw_caps).is_some() {
        js::spread_into(&mut caps, raw_caps);
    }
    let cg = |k: &str| js::get(raw_caps, k);
    caps.insert("perProject".into(), clamp_int(cg("perProject"), 1.0, 32.0, 8));
    caps.insert("maxDepth".into(), clamp_int(cg("maxDepth"), 0.0, 2.0, 2));
    caps.insert("perMinute".into(), clamp_int(cg("perMinute"), 1.0, 60.0, 6));
    caps.insert("perDay".into(), clamp_int(cg("perDay"), 1.0, 1000.0, 60));
    out.insert("caps".into(), js::js_object(caps));
    js::js_object(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn agent_mode_matches_the_ts_normalizer() {
        let many: Vec<String> = (0..30).map(|i| format!("t{i}")).collect();
        let mut open = vec![json!("a"), json!("a"), json!(3)];
        open.extend(many.iter().map(|s| json!(s)));
        let raw = json!({ "maxLiveSessions": 99, "idleStopMinutes": 0, "approvalTimeoutMinutes": "x", "defaultPermission": "full",
            "openThreads": open, "archiveAfterDays": 0, "caps": { "perProject": 0, "maxDepth": 5, "perMinute": 6.7, "perDay": 5000 }, "future": { "kept": true } });
        let mut expected_open = vec![json!("a")];
        expected_open.extend(many.iter().take(19).map(|s| json!(s)));
        assert_eq!(
            normalize_agent_mode(Some(&raw)),
            json!({ "maxLiveSessions": 16, "idleStopMinutes": 1, "approvalTimeoutMinutes": 30,
            "defaultPermission": "ask", "openThreads": expected_open, "archiveAfterDays": 0,
            "caps": { "perProject": 1, "maxDepth": 2, "perMinute": 6, "perDay": 1000 }, "future": { "kept": true } })
        );
        assert_eq!(normalize_agent_mode(None)["maxLiveSessions"], 6);
    }
}
