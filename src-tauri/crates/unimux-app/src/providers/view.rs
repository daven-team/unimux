//! The rows of the Providers page (`providers:list`, contract 7.3 `ProviderView`), computed from the state and what the
//! detector, the vault and the account limits know. Pure: no I/O.

use std::collections::{BTreeMap, BTreeSet};

use serde::Serialize;
use serde_json::Value;
use unimux_agents::cli::status::{CliState, CliStatus, CliStatusMap};
use unimux_providers::blocklist::BlockEntry;
use unimux_providers::status::{AgentGate, ProviderStatusKind, StatusInputs, agent_gate, status_kind};
use unimux_providers::version::compare;
use unimux_providers::{ProviderDescriptor, registry};

use super::{cli_block_warning, is_claude_or_codex, own_descriptors, prefs_of, program_id};

/// One provider as the page shows it.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderView {
    pub id: String,
    pub display_name: String,
    pub status: ProviderStatusKind,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub latest: Option<String>,
    /// `latest` is newer than the installed version, whatever the status says first (left out when it is not).
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub newer: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub blocked: Option<BlockEntry>,
    pub enabled: bool,
    /// null: not known.
    pub signed_in: Option<bool>,
    pub agent_ready: bool,
    pub install_methods: Vec<Value>,
    pub running_sessions: usize,
    /// The live cells of every provider that runs the same program, when there are more of them (an update has to respect
    /// them all). [`build_views`] leaves it out: telling the programs apart reads the disk.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub program_sessions: Option<usize>,
    /// unimux can update the program (left out when it cannot).
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub updatable: bool,
}

/// What [`build_views`] reads.
pub struct ViewInputs<'a> {
    pub state: &'a Value,
    /// The detector's snapshot.
    pub statuses: &'a CliStatusMap,
    /// Provider id -> the newest published version.
    pub latest: &'a BTreeMap<String, String>,
    pub blocklist: &'a [BlockEntry],
    /// Provider id -> signed in; an absent id is not known.
    pub signed_in: &'a BTreeMap<String, bool>,
    pub signing_in: &'a BTreeSet<String>,
    /// Provider id -> live cells.
    pub running: &'a BTreeMap<String, usize>,
    pub providers_on: bool,
    /// The install methods (`InstallOption` items) of a provider id.
    pub install_options: &'a dyn Fn(&str) -> Vec<Value>,
}

#[cfg(test)]
static NO_STATE: Value = Value::Null;
#[cfg(test)]
static NO_STATUSES: CliStatusMap = BTreeMap::new();
#[cfg(test)]
static NO_LATEST: BTreeMap<String, String> = BTreeMap::new();
#[cfg(test)]
static NO_FLAGS: BTreeMap<String, bool> = BTreeMap::new();
#[cfg(test)]
static NO_IDS: BTreeSet<String> = BTreeSet::new();
#[cfg(test)]
static NO_COUNTS: BTreeMap<String, usize> = BTreeMap::new();

#[cfg(test)]
fn no_options(_: &str) -> Vec<Value> {
    Vec::new()
}

#[cfg(test)]
impl ViewInputs<'static> {
    /// Nothing known and the `providers` feature off (the base of a struct update).
    pub fn empty() -> Self {
        ViewInputs {
            state: &NO_STATE,
            statuses: &NO_STATUSES,
            latest: &NO_LATEST,
            blocklist: &[],
            signed_in: &NO_FLAGS,
            signing_in: &NO_IDS,
            running: &NO_COUNTS,
            providers_on: false,
            install_options: &no_options,
        }
    }
}

/// TS `providerEnabled` (src/shared/providers.ts): the user's choice, else the registry default (`defaultEnabled` and
/// detected); custom providers and endpoints are on.
pub fn provider_enabled(d: &ProviderDescriptor, prefs: Option<&Value>, detected: bool) -> bool {
    if let Some(enabled) = prefs.and_then(|p| p.get("enabled")).and_then(Value::as_bool) {
        return enabled;
    }
    if d.id.starts_with("custom-") || d.id.starts_with("endpoint-") { true } else { d.default_enabled && detected }
}

/// Whether a CLI counts as detected for its default: only a definite "missing" does not (a CLI not checked yet, or one whose
/// check failed, counts as available everywhere in the app).
pub fn counts_as_detected(status: Option<&CliStatus>) -> bool {
    status.is_none_or(|s| s.state != CliState::Missing)
}

/// [`agent_gate`] with the entries that hold for the provider (an endpoint runs OpenCode).
pub fn gate_of(d: &ProviderDescriptor, version: Option<&str>, entries: &[BlockEntry]) -> AgentGate {
    let owner = program_id(&d.id);
    if owner == d.id {
        return agent_gate(d, version, entries);
    }
    agent_gate(&ProviderDescriptor { id: owner.to_string(), ..d.clone() }, version, entries)
}

/// Claude and Codex from the limits of their accounts, entries `(provider, signed out)`: signed in as soon as one account is,
/// signed out when every entry says so. Without an entry (the limits are off or not read yet) `login` tells, which looks at the
/// login itself.
pub fn account_sign_ins<'a>(
    entries: impl IntoIterator<Item = (&'a str, bool)>,
    login: &dyn Fn(&str) -> Option<bool>,
) -> BTreeMap<String, bool> {
    let mut out = BTreeMap::new();
    for (provider, signed_out) in entries {
        *out.entry(provider.to_string()).or_insert(false) |= !signed_out;
    }
    for provider in ["claude", "codex"] {
        if !out.contains_key(provider)
            && let Some(signed_in) = login(provider)
        {
            out.insert(provider.to_string(), signed_in);
        }
    }
    out
}

/// Built-in providers in registry order (only Claude and Codex while the feature is off), then the custom providers, then
/// the endpoints.
pub fn build_views(i: &ViewInputs) -> Vec<ProviderView> {
    let builtin = registry().providers.iter().filter(|d| i.providers_on || is_claude_or_codex(&d.id));
    let mut views: Vec<ProviderView> = builtin.map(|d| view_of(i, d)).collect();
    if i.providers_on {
        views.extend(own_descriptors(i.state).iter().map(|d| view_of(i, d)));
    }
    views
}

fn view_of(i: &ViewInputs, d: &ProviderDescriptor) -> ProviderView {
    let id = d.id.as_str();
    let status = i.statuses.get(id);
    let version = status.and_then(|s| s.version.as_deref());
    let latest = i.latest.get(id);
    let blocked = cli_block_warning(id, version, i.blocklist);
    let enabled = provider_enabled(d, prefs_of(i.state, id), counts_as_detected(status));
    let signed_in = i.signed_in.get(id).copied();
    let gate = gate_of(d, version, i.blocklist);
    let kind = status_kind(&StatusInputs {
        // Claude and Codex are off without their program: nobody turned them off, so the page says "not installed".
        enabled: provider_enabled(d, prefs_of(i.state, id), true),
        state: status.map(|s| match s.state {
            CliState::Found => "found",
            CliState::Missing => "missing",
            CliState::Unknown => "unknown",
        }),
        version,
        latest: latest.map(String::as_str),
        blocked: blocked.is_some(),
        below_min: matches!(gate, AgentGate::TooOld { .. }),
        signed_in,
        signing_in: i.signing_in.contains(id),
    });
    ProviderView {
        id: d.id.clone(),
        display_name: d.display_name.clone(),
        status: kind,
        version: version.map(str::to_string),
        latest: latest.cloned(),
        newer: version.zip(latest).is_some_and(|(version, latest)| compare(latest, version).is_gt()),
        blocked,
        enabled,
        signed_in,
        agent_ready: gate == AgentGate::Ready,
        install_methods: (i.install_options)(id),
        running_sessions: i.running.get(id).copied().unwrap_or(0),
        program_sessions: None,
        updatable: d.update.command.is_some() || d.update.reinstall,
    }
}
