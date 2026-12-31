//! Agent mode settings (`settings.agentMode`, contract 5.2) as the chat service reads them. The saved value is normalized by
//! `unimux_state::normalize::agent_mode::normalize_agent_mode` (and `normalizeAgentModeSettings` in src/shared/chat.ts);
//! [`AgentModeSettings::from_json`] applies the same ranges again, so a value straight from a renderer edit is safe too.

use crate::adapter::PermissionLevel;
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// At most this many open threads are remembered.
pub const MAX_OPEN_THREADS: usize = 20;

/// Spawn limits for agent requests (spec 5.5.14); `caps::decide` checks a request against them.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpawnCaps {
    pub per_project: u32,
    pub max_depth: u32,
    pub per_minute: u32,
    pub per_day: u32,
    /// Turns of agents that one message of the user may lead to, over all levels.
    pub per_request: u32,
}

impl Default for SpawnCaps {
    fn default() -> Self {
        SpawnCaps { per_project: 8, max_depth: 2, per_minute: 6, per_day: 60, per_request: 30 }
    }
}

/// `settings.agentMode`: live session and idle limits, the approval timeout, the default permission of a new thread, the
/// open threads, archiving and the spawn caps.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentModeSettings {
    pub max_live_sessions: u32,
    pub idle_stop_minutes: u32,
    pub approval_timeout_minutes: u32,
    pub default_permission: PermissionLevel,
    pub open_threads: Vec<String>,
    pub archive_after_days: u32,
    pub caps: SpawnCaps,
}

impl Default for AgentModeSettings {
    fn default() -> Self {
        AgentModeSettings {
            max_live_sessions: 6,
            idle_stop_minutes: 10,
            approval_timeout_minutes: 30,
            default_permission: PermissionLevel::Auto,
            open_threads: Vec::new(),
            archive_after_days: 14,
            caps: SpawnCaps::default(),
        }
    }
}

/// A finite number floored and clamped to `[min, max]`; anything else is `fallback`.
pub(crate) fn clamp(v: Option<&Value>, min: u32, max: u32, fallback: u32) -> u32 {
    match v.and_then(Value::as_f64) {
        Some(n) if n.is_finite() => n.floor().clamp(f64::from(min), f64::from(max)) as u32,
        _ => fallback,
    }
}

impl AgentModeSettings {
    /// The settings from `settings.agentMode` (absent or not an object: the defaults). Numbers outside their range are
    /// clamped, `defaultPermission` is `ask` only where the user chose that (`permissionChosen`), else `auto` (never `full`), `openThreads` keeps unique strings.
    pub fn from_json(v: Option<&Value>) -> AgentModeSettings {
        let d = AgentModeSettings::default();
        let Some(o) = v.and_then(Value::as_object) else { return d };
        let caps = o.get("caps").and_then(Value::as_object);
        let c = |k: &str| caps.and_then(|m| m.get(k));
        let mut open_threads: Vec<String> = Vec::new();
        for id in o.get("openThreads").and_then(Value::as_array).map(Vec::as_slice).unwrap_or_default() {
            if open_threads.len() >= MAX_OPEN_THREADS {
                break;
            }
            if let Some(id) = id.as_str()
                && !open_threads.iter().any(|t| t == id)
            {
                open_threads.push(id.to_string());
            }
        }
        AgentModeSettings {
            max_live_sessions: clamp(o.get("maxLiveSessions"), 1, 16, d.max_live_sessions),
            idle_stop_minutes: clamp(o.get("idleStopMinutes"), 1, 120, d.idle_stop_minutes),
            approval_timeout_minutes: clamp(o.get("approvalTimeoutMinutes"), 1, 240, d.approval_timeout_minutes),
            // Earlier builds wrote `ask` for everybody.
            default_permission: match o.get("defaultPermission").and_then(Value::as_str) {
                Some("ask") if o.get("permissionChosen") == Some(&Value::Bool(true)) => PermissionLevel::Ask,
                _ => PermissionLevel::Auto,
            },
            open_threads,
            archive_after_days: clamp(o.get("archiveAfterDays"), 0, 365, d.archive_after_days),
            caps: SpawnCaps {
                per_project: clamp(c("perProject"), 1, 32, d.caps.per_project),
                max_depth: clamp(c("maxDepth"), 0, 2, d.caps.max_depth),
                per_minute: clamp(c("perMinute"), 1, 60, d.caps.per_minute),
                per_day: clamp(c("perDay"), 1, 1000, d.caps.per_day),
                per_request: clamp(c("perRequest"), 1, 200, d.caps.per_request),
            },
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn from_json_reads_normalized_settings_and_defaults() {
        let s = AgentModeSettings::from_json(Some(&json!({ "maxLiveSessions": 3, "defaultPermission": "auto" })));
        assert_eq!((s.max_live_sessions, s.idle_stop_minutes, s.default_permission), (3, 10, PermissionLevel::Auto));
        assert_eq!(AgentModeSettings::from_json(None).caps.per_day, 60);
    }

    #[test]
    fn from_json_clamps_and_never_defaults_to_full() {
        let s = AgentModeSettings::from_json(Some(
            &json!({ "maxLiveSessions": 99, "idleStopMinutes": 0.5, "defaultPermission": "full",
            "openThreads": ["a", "a", 3, "b"], "archiveAfterDays": -4, "caps": { "perProject": 40, "maxDepth": 1.9, "perMinute": "x", "perDay": 0 } }),
        ));
        assert_eq!((s.max_live_sessions, s.idle_stop_minutes, s.default_permission), (16, 1, PermissionLevel::Auto));
        let level = |raw: Value| AgentModeSettings::from_json(Some(&raw)).default_permission;
        assert_eq!(level(json!({ "defaultPermission": "ask" })), PermissionLevel::Auto);
        assert_eq!(level(json!({ "defaultPermission": "ask", "permissionChosen": true })), PermissionLevel::Ask);
        assert_eq!(s.open_threads, vec!["a".to_string(), "b".to_string()]);
        assert_eq!(s.archive_after_days, 0);
        assert_eq!(s.caps, SpawnCaps { per_project: 32, max_depth: 1, per_minute: 6, per_day: 1, per_request: 30 });
        let per_request = |n: Value| AgentModeSettings::from_json(Some(&json!({ "caps": { "perRequest": n } }))).caps.per_request;
        assert_eq!([json!(12), json!(0), json!(900), json!("x")].map(per_request), [12, 1, 200, 30]);
        assert_eq!(AgentModeSettings::from_json(Some(&json!("x"))), AgentModeSettings::default());
    }
}
