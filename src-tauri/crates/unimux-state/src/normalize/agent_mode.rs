//! Agent mode settings normalizer (plan 05, AG-1): `settings.agentMode` (`normalize_agent_mode`).
//!
//! The twin of `normalizeAgentModeSettings` (src/shared/chat.ts); the normalize goldens check both byte for byte.

use std::collections::BTreeSet;

use super::js;
use super::providers::is_provider_key;
use serde_json::{Map, Value};
use unimux_providers::{is_chat_model, is_effort};

/// At most this many open threads are remembered.
const MAX_OPEN_THREADS: usize = 20;
/// At most this many agents have a last choice.
const MAX_LAST_CHOICES: usize = 100;
/// At most this many rows of the list of agents are remembered, and agents with a choice of their own.
const MAX_LIST_ROWS: usize = 500;
/// `SPEAKERS` of src/shared/voice.ts.
const SPEAKERS: [&str; 4] = ["f1", "f2", "m1", "m2"];
/// `Number.MAX_SAFE_INTEGER`.
const MAX_SAFE_INTEGER: f64 = 9_007_199_254_740_991.0;

/// A finite number floored and clamped to `[min, max]`; anything else is `fallback`.
fn clamp_int(v: Option<&Value>, min: f64, max: f64, fallback: u32) -> Value {
    match js::number(v) {
        Some(n) if n.is_finite() => js::num(n.floor().max(min).min(max)),
        _ => Value::from(fallback),
    }
}

fn effort(raw: Option<&Value>) -> Value {
    js::get(raw, "effort").and_then(Value::as_str).filter(|e| is_effort(e)).map_or(Value::Null, Value::from)
}

/// `normalizeLastChoice(v)`: the choices with an agent (`<source>:<name>`), a provider and a model that can be one; the newest
/// 100 by `at`, None without any.
fn last_choice(v: Option<&Value>) -> Option<Value> {
    let mut choices: Vec<(String, Value)> = Vec::new();
    for (agent_ref, raw) in js::record(v)? {
        let provider = js::get(Some(raw), "provider").and_then(Value::as_str).filter(|p| is_provider_key(p));
        let (true, Some(provider)) = (agent_ref.contains(':'), provider) else { continue };
        let model = match js::get(Some(raw), "model") {
            None | Some(Value::Null) => Value::Null,
            Some(Value::String(model)) if is_chat_model(model) => Value::from(model.as_str()),
            Some(_) => continue,
        };
        let mut choice = Map::new();
        choice.insert("provider".into(), Value::from(provider));
        choice.insert("model".into(), model);
        choice.insert("effort".into(), effort(Some(raw)));
        choice.insert("at".into(), clamp_int(js::get(Some(raw), "at"), 0.0, MAX_SAFE_INTEGER, 0));
        let base = js::get(Some(raw), "base");
        if js::record(base).is_some() {
            let model = js::get(base, "model").and_then(Value::as_str).filter(|m| is_chat_model(m));
            let mut said = Map::new();
            said.insert("model".into(), model.map_or(Value::Null, Value::from));
            said.insert("effort".into(), effort(base));
            choice.insert("base".into(), Value::Object(said));
        }
        choices.push((agent_ref.clone(), Value::Object(choice)));
    }
    let mut by_age: Vec<usize> = (0..choices.len()).collect();
    by_age.sort_by_key(|&i| choices[i].1["at"].as_i64());
    let newest: BTreeSet<usize> = by_age.into_iter().rev().take(MAX_LAST_CHOICES).collect();
    // A choice keeps its place among the others, as in an edit of the state.
    let kept: Map<String, Value> =
        choices.into_iter().enumerate().filter(|(i, _)| newest.contains(i)).map(|(_, choice)| choice).collect();
    (!kept.is_empty()).then_some(Value::Object(kept))
}

/// `normalizeRowIds(v)`: texts, each once and at most 500 of them; None without any.
fn row_ids(v: Option<&Value>) -> Option<Value> {
    let mut seen = BTreeSet::new();
    let texts = v?.as_array()?.iter().filter(|id| id.as_str().is_some_and(|id| !id.is_empty() && seen.insert(id)));
    let ids: Vec<Value> = texts.take(MAX_LIST_ROWS).cloned().collect();
    (!ids.is_empty()).then_some(Value::Array(ids))
}

/// `normalizeAgentPrefs(v)`: what was chosen for an agent or a group, every value that can be one; the first 500, None without any.
fn agent_prefs(v: Option<&Value>) -> Option<Value> {
    let mut out = Map::new();
    for (agent_ref, raw) in js::record(v)?.iter().filter(|(agent_ref, _)| agent_ref.contains(':')) {
        if out.len() >= MAX_LIST_ROWS {
            break;
        }
        let is_one = [
            ("speaker", js::string(js::get(Some(raw), "speaker")).is_some_and(|speaker| SPEAKERS.contains(&speaker))),
            ("isQuiet", js::get(Some(raw), "isQuiet") == Some(&Value::Bool(true))),
            ("onLimit", js::string(js::get(Some(raw), "onLimit")) == Some("resume")),
            ("hidesResults", js::get(Some(raw), "hidesResults") == Some(&Value::Bool(true))),
            ("accountGroup", super::settings::is_group_id(js::get(Some(raw), "accountGroup"))),
        ];
        let prefs: Map<String, Value> =
            is_one.into_iter().filter(|(_, is)| *is).map(|(key, _)| (key.to_owned(), raw[key].clone())).collect();
        if !prefs.is_empty() {
            out.insert(agent_ref.clone(), Value::Object(prefs));
        }
    }
    (!out.is_empty()).then_some(Value::Object(out))
}

/// `normalizeAgentModeSettings(v)`: numbers floored and clamped, `defaultPermission` is `ask` only where the
/// user chose that (`permissionChosen`; earlier builds wrote `ask` for everybody), else `auto`, `openThreads` unique strings in
/// order (at most 20), `sendKey` only `modEnter`, `listOrder` and `listFolded` unique texts (at most 500), `agents` only
/// what can be chosen for one (at most 500), `caps.perRequest` only a number; unknown keys survive, also inside `caps`.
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
        out.shift_remove("sendKey");
        out.shift_remove("lastChoice");
        out.shift_remove("listOrder");
        out.shift_remove("listFolded");
        out.shift_remove("agents");
    }
    out.insert("maxLiveSessions".into(), clamp_int(g("maxLiveSessions"), 1.0, 16.0, 6));
    out.insert("idleStopMinutes".into(), clamp_int(g("idleStopMinutes"), 1.0, 120.0, 10));
    out.insert("approvalTimeoutMinutes".into(), clamp_int(g("approvalTimeoutMinutes"), 1.0, 240.0, 30));
    let is_ask =
        g("defaultPermission").and_then(Value::as_str) == Some("ask") && g("permissionChosen") == Some(&Value::Bool(true));
    out.insert("defaultPermission".into(), Value::from(if is_ask { "ask" } else { "auto" }));
    out.insert("openThreads".into(), Value::Array(open));
    out.insert("archiveAfterDays".into(), clamp_int(g("archiveAfterDays"), 0.0, 365.0, 14));
    let mut caps = Map::new();
    if js::record(raw_caps).is_some() {
        js::spread_into(&mut caps, raw_caps);
        caps.shift_remove("perRequest");
    }
    let cg = |k: &str| js::get(raw_caps, k);
    caps.insert("perProject".into(), clamp_int(cg("perProject"), 1.0, 32.0, 8));
    caps.insert("maxDepth".into(), clamp_int(cg("maxDepth"), 0.0, 2.0, 2));
    caps.insert("perMinute".into(), clamp_int(cg("perMinute"), 1.0, 60.0, 6));
    caps.insert("perDay".into(), clamp_int(cg("perDay"), 1.0, 1000.0, 60));
    // Absent stays absent: the default may change.
    if js::number(cg("perRequest")).is_some_and(f64::is_finite) {
        caps.insert("perRequest".into(), clamp_int(cg("perRequest"), 1.0, 200.0, 30));
    }
    out.insert("caps".into(), js::js_object(caps));
    if let Some(key) = g("sendKey").filter(|key| key.as_str() == Some("modEnter")) {
        out.insert("sendKey".into(), key.clone());
    }
    if let Some(choices) = last_choice(g("lastChoice")) {
        out.insert("lastChoice".into(), choices);
    }
    for key in ["listOrder", "listFolded"] {
        if let Some(ids) = row_ids(g(key)) {
            out.insert(key.into(), ids);
        }
    }
    if let Some(prefs) = agent_prefs(g("agents")) {
        out.insert("agents".into(), prefs);
    }
    js::js_object(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_choice_made_again_is_the_newest_after_an_edit_of_the_state() {
        let choice = |at: u64| json!({ "provider": "claude", "model": null, "effort": "high", "at": at });
        let agent = |i: u64| format!("unimux:a{i}");
        let state = |choices: Map<String, Value>| json!({ "agentMode": { "lastChoice": choices } });
        let first: Map<String, Value> = (0..100).map(|i| (agent(i), choice(i + 1))).collect();
        let apply = |now: &Map<String, Value>, i: u64, at: u64| {
            let mut next = now.clone();
            next.insert(agent(i), choice(at));
            let merged = crate::edits::merge_state_edit(&state(now.clone()), &state(now.clone()), &state(next));
            normalize_agent_mode(merged.get("agentMode"))["lastChoice"].as_object().unwrap().clone()
        };
        let kept = apply(&apply(&first, 0, 500), 100, 501);
        assert_eq!(kept.len(), 100);
        assert_eq!([0, 1, 2, 100].map(|i| kept.contains_key(&agent(i))), [true, false, true, true]);
    }

    #[test]
    fn what_was_chosen_for_an_agent_falls_away_value_by_value() {
        let of = |agents: Value| normalize_agent_mode(Some(&json!({ "agents": agents }))).get("agents").cloned();
        let whole = json!({ "speaker": "m2", "isQuiet": true, "onLimit": "resume", "hidesResults": true });
        assert_eq!(
            of(
                json!({ "unimux:a": whole, "channel:c1": { "isQuiet": true, "speaker": "f9", "more": 1 }, "unimux:b": { "isQuiet": false, "onLimit": "wait" }, "nobody": whole })
            ),
            Some(json!({ "unimux:a": whole, "channel:c1": { "isQuiet": true } }))
        );
        for nothing in [json!(null), json!([]), json!({}), json!({ "unimux:a": {} }), json!({ "unimux:a": 5 })] {
            assert_eq!(of(nothing), None);
        }
        let many: Map<String, Value> = (0..502).map(|i| (format!("unimux:a{i}"), json!({ "isQuiet": true }))).collect();
        assert_eq!(of(Value::Object(many)).unwrap().as_object().unwrap().len(), 500);
    }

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
            "defaultPermission": "auto", "openThreads": expected_open, "archiveAfterDays": 0,
            "caps": { "perProject": 1, "maxDepth": 2, "perMinute": 6, "perDay": 1000 }, "future": { "kept": true } })
        );
        assert_eq!(normalize_agent_mode(None)["maxLiveSessions"], 6);
        let level = |raw: Value| normalize_agent_mode(Some(&raw))["defaultPermission"].clone();
        assert_eq!(level(json!({ "defaultPermission": "ask" })), "auto");
        assert_eq!(level(json!({ "defaultPermission": "ask", "permissionChosen": true })), "ask");
        assert_eq!(level(json!({ "defaultPermission": "auto", "permissionChosen": true })), "auto");
    }
}
