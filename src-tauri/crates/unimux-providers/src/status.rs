//! The status a provider shows on the Providers page and the gate that decides whether its Agent mode may start.

use std::cmp::Ordering;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::blocklist::{BlockEntry, blocked};
use crate::types::{ProbeParse, ProviderDescriptor};
use crate::version::{compare, meets_min};

/// The page status of one provider (contract 7.3 `ProviderStatusKind`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ProviderStatusKind {
    Connected,
    Connecting,
    SignInNeeded,
    NotInstalled,
    UpdateAvailable,
    UpdateRequired,
    Disabled,
    Error,
}

/// What the status is computed from.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StatusInputs<'a> {
    pub enabled: bool,
    /// None: not checked yet; else the detector's state (`found`, `missing`, `unknown`) or `error` when the probe failed.
    pub state: Option<&'a str>,
    pub version: Option<&'a str>,
    pub latest: Option<&'a str>,
    /// The installed version is on the blocklist.
    pub blocked: bool,
    /// The installed version is below the Agent mode minimum (feeds `agentReady` only; the CLI still works).
    pub below_min: bool,
    pub signed_in: Option<bool>,
    pub signing_in: bool,
}

/// Disabled, then connecting, not installed, error, update required, sign-in needed, update available, connected.
pub fn status_kind(i: &StatusInputs) -> ProviderStatusKind {
    if !i.enabled {
        return ProviderStatusKind::Disabled;
    }
    let Some(state) = i.state else { return ProviderStatusKind::Connecting };
    if i.signing_in {
        return ProviderStatusKind::Connecting;
    }
    match state {
        "missing" => return ProviderStatusKind::NotInstalled,
        "unknown" | "error" => return ProviderStatusKind::Error,
        _ => {}
    }
    if i.blocked {
        return ProviderStatusKind::UpdateRequired;
    }
    if i.signed_in == Some(false) {
        return ProviderStatusKind::SignInNeeded;
    }
    if let (Some(version), Some(latest)) = (i.version, i.latest)
        && compare(latest, version) == Ordering::Greater
    {
        return ProviderStatusKind::UpdateAvailable;
    }
    ProviderStatusKind::Connected
}

/// Whether Agent mode may start the installed version.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AgentGate {
    Ready,
    /// The provider has no Agent mode.
    NoAgentMode,
    Blocked(BlockEntry),
    TooOld {
        min: String,
    },
    /// The installed version is not known.
    Unknown,
}

/// No Agent mode, then unknown version, then blocked, then below the minimum; else ready.
pub fn agent_gate(d: &ProviderDescriptor, version: Option<&str>, entries: &[BlockEntry]) -> AgentGate {
    let Some(agent) = &d.agent else { return AgentGate::NoAgentMode };
    let Some(version) = version else { return AgentGate::Unknown };
    if let Some(entry) = blocked(entries, &d.id, version) {
        return AgentGate::Blocked(entry.clone());
    }
    if let Some(min) = &agent.min_version
        && !meets_min(version, min)
    {
        return AgentGate::TooOld { min: min.clone() };
    }
    AgentGate::Ready
}

/// Whether a `statusProbe` run says the user is signed in; None when its output does not tell.
pub fn parse_probe(parse: ProbeParse, exit_ok: bool, stdout: &str) -> Option<bool> {
    match parse {
        ProbeParse::ExitCode => Some(exit_ok),
        ProbeParse::JsonLoggedIn => {
            let json = serde_json::from_str(stdout.trim()).ok()?;
            ["loggedIn", "logged_in", "authenticated"].into_iter().find_map(|name| find_bool(&json, name))
        }
        ProbeParse::TextNotLogged => {
            let text = stdout.to_lowercase();
            Some(exit_ok && !text.contains("not logged in") && !text.contains("not authenticated"))
        }
    }
}

/// The first boolean named `name`, in the object itself before its nested values.
fn find_bool(value: &Value, name: &str) -> Option<bool> {
    match value {
        Value::Object(map) => {
            map.get(name).and_then(Value::as_bool).or_else(|| map.values().find_map(|nested| find_bool(nested, name)))
        }
        Value::Array(items) => items.iter().find_map(|item| find_bool(item, name)),
        _ => None,
    }
}
