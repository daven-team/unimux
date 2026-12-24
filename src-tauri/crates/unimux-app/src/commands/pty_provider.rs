//! The launch plan of a cell start (1.3.0, Task CL-1b): which path `cell:spawn` takes for a profile's `cli`. Claude and
//! Codex keep their 1.2.8 paths and never depend on the `providers` feature; another registry provider, a custom provider
//! command or a compatible endpoint (PR-3b) starts only while the feature is on and it is enabled; anything else (an id this
//! build does not know, a disabled provider, a provider without a CLI mode) starts the cell's plain shell and the renderer
//! says why. Pure, but for [`look_for_program`], which fits the plan to the installed program.

use std::sync::Arc;

use serde_json::Value;
use unimux_agents::cli::CLI_WAIT_MS;
use unimux_agents::cli::status::{CliState, CliStatus};
use unimux_providers::{ProviderDescriptor, ProviderId};

use crate::context::AppContext;
use crate::providers::view::provider_enabled;
use crate::providers::{ProviderService, UnknownVersion, descriptor_of, is_version_late, prefs_of, updates_by_unimux};

/// How a cell of a profile starts.
#[derive(Debug, Clone, PartialEq)]
pub enum ProviderLaunch {
    /// A shell profile: no agent.
    Shell,
    Claude,
    Codex,
    /// A registry provider beyond Claude and Codex, enabled, with a CLI mode.
    Provider {
        id: ProviderId,
        descriptor: Box<ProviderDescriptor>,
        updates_by_unimux: bool,
    },
    /// The cell starts its shell instead (`providerUnavailable` in the answer).
    Unavailable {
        id: String,
    },
}

/// The plan for a profile whose `cli` is `profile_cli`; `providers_on` = the `providers` feature switch.
pub fn launch_plan(state: &Value, profile_cli: &str, providers_on: bool) -> ProviderLaunch {
    match profile_cli {
        "shell" | "" => ProviderLaunch::Shell,
        "claude" => ProviderLaunch::Claude,
        "codex" => ProviderLaunch::Codex,
        id => {
            let unavailable = || ProviderLaunch::Unavailable { id: id.to_string() };
            if !providers_on {
                return unavailable();
            }
            let Some(pid) = ProviderId::new(id) else { return unavailable() };
            let Some(d) = descriptor_of(state, id) else { return unavailable() };
            if !provider_enabled(&d, prefs_of(state, id), true) || d.tui.is_none() {
                return unavailable();
            }
            let updates_by_unimux = updates_by_unimux(state, &d);
            ProviderLaunch::Provider { id: pid, descriptor: Box::new(d), updates_by_unimux }
        }
    }
}

/// The plan with the descriptor for the installed version of its program (OpenCode 1 takes other arguments than 2), looked
/// for now. `Err` with its name and status: it is definitely not installed. `anyway`: the user starts it without a search.
/// With a version that stays unknown the plan is a guess, which the caller tells once the cell really starts
/// ([`ProviderService::tell_unknown_version`]).
pub async fn look_for_program(
    ctx: &Arc<AppContext>,
    plan: ProviderLaunch,
    anyway: bool,
) -> Result<(ProviderLaunch, Option<UnknownVersion>), (String, Box<CliStatus>)> {
    let ProviderLaunch::Provider { id, mut descriptor, updates_by_unimux } = plan else { return Ok((plan, None)) };
    // Before the search: it gives the detector what the settings say about the program.
    let service = ProviderService::get(ctx);
    let (mut found, mut is_late) = (None, false);
    if !anyway {
        let status = crate::commands::agents::cli_detector(ctx).get_for_start(&id, CLI_WAIT_MS).await;
        if status.state == CliState::Missing {
            return Err((descriptor.display_name, Box::new(status)));
        }
        is_late = is_version_late(&status);
        found = status.path;
    }
    // While the check still runs, the service only has the version of before.
    let fitted = if is_late { descriptor_of(&ctx.state.get(), id.as_str()) } else { service.descriptor(id.as_str()) };
    if let Some(fitted) = fitted {
        *descriptor = fitted;
    }
    let unknown = service.unknown_version(id.as_str()).or(is_late.then_some(UnknownVersion::NotRead));
    run_the_found_one(&mut descriptor, found.as_deref());
    Ok((ProviderLaunch::Provider { id, descriptor, updates_by_unimux }, unknown))
}

/// OpenCode by the path it was found at. A login shell may order its PATH another way than unimux searches, and the other
/// release would refuse the arguments or miss the endpoint. On Windows `find_provider_cli` takes the path by itself.
fn run_the_found_one(descriptor: &mut ProviderDescriptor, found: Option<&str>) {
    if descriptor.binary == "opencode"
        && let Some(path) = found.filter(|p| p.starts_with('/'))
    {
        descriptor.binary = path.to_string();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use unimux_providers::custom;

    #[test]
    fn launch_plan_respects_the_switch_prefs_and_registry() {
        let st = json!({ "settings": { "providers": { "gemini": { "enabled": true }, "qwen": { "enabled": false } } } });
        assert!(matches!(launch_plan(&st, "claude", false), ProviderLaunch::Claude));
        assert!(matches!(launch_plan(&st, "shell", true), ProviderLaunch::Shell));
        assert!(matches!(launch_plan(&st, "gemini", false), ProviderLaunch::Unavailable { .. }));
        assert!(matches!(launch_plan(&st, "gemini", true), ProviderLaunch::Provider { updates_by_unimux: true, .. }));
        assert!(matches!(launch_plan(&st, "qwen", true), ProviderLaunch::Unavailable { .. }));
        assert!(matches!(launch_plan(&st, "future-cli", true), ProviderLaunch::Unavailable { .. }));
        let mine = json!({ "settings": { "providers": { "gemini": { "enabled": true, "updatesBy": "cli" } } } });
        assert!(matches!(launch_plan(&mine, "gemini", true), ProviderLaunch::Provider { updates_by_unimux: false, .. }));
    }

    #[test]
    fn opencode_starts_by_the_path_whose_version_was_read() {
        let binary = |id: &str, found: Option<&str>| {
            let mut d = unimux_providers::registry().get(id).unwrap().clone();
            run_the_found_one(&mut d, found);
            d.binary
        };
        assert_eq!(binary("opencode", Some("/opt/homebrew/bin/opencode")), "/opt/homebrew/bin/opencode");
        assert_eq!(binary("opencode", Some("C:\\npm\\opencode.cmd")), "opencode");
        assert_eq!(binary("opencode", None), "opencode");
        assert_eq!(binary("gemini", Some("/opt/homebrew/bin/gemini")), "gemini");
    }

    #[test]
    fn claude_and_codex_ignore_the_switch_and_the_prefs() {
        let st = json!({ "settings": { "providers": { "claude": { "enabled": false }, "codex": { "enabled": false } } } });
        assert_eq!(launch_plan(&st, "claude", false), ProviderLaunch::Claude);
        assert_eq!(launch_plan(&st, "codex", true), ProviderLaunch::Codex);
        assert_eq!(launch_plan(&json!({}), "", true), ProviderLaunch::Shell);
    }

    #[test]
    fn unset_providers_and_ones_without_a_cli_mode_are_unavailable() {
        let none = json!({});
        assert_eq!(launch_plan(&none, "gemini", true), ProviderLaunch::Unavailable { id: "gemini".into() });
        let st = json!({ "settings": { "providers": { "antigravity": { "enabled": true }, "custom-x": { "enabled": true } } } });
        assert_eq!(launch_plan(&st, "antigravity", true), ProviderLaunch::Unavailable { id: "antigravity".into() });
        assert_eq!(launch_plan(&st, "custom-x", true), ProviderLaunch::Unavailable { id: "custom-x".into() });
    }

    #[test]
    fn custom_providers_and_endpoints_start_from_the_settings() {
        let st = json!({ "settings": {
            "customProviders": [{ "id": "custom-gw", "name": "GW", "command": "gw", "args": [], "env": [], "mode": "cli" }],
            "endpoints": [{ "id": "endpoint-local", "name": "Local", "baseUrl": "http://127.0.0.1:8080/v1", "api": "openai", "model": "m", "runsIn": "opencode", "secretEnv": [] }]
        } });
        match launch_plan(&st, "custom-gw", true) {
            ProviderLaunch::Provider { id, descriptor, updates_by_unimux } => {
                assert_eq!(id.as_str(), "custom-gw");
                assert_eq!(descriptor.binary, "gw");
                assert!(!updates_by_unimux, "unimux never updates a custom command");
            }
            other => panic!("custom-gw: {other:?}"),
        }
        assert!(matches!(launch_plan(&st, "custom-gw", false), ProviderLaunch::Unavailable { .. }), "the switch gates customs");
        match launch_plan(&st, "endpoint-local", true) {
            ProviderLaunch::Provider { descriptor, .. } => {
                assert_eq!(descriptor.binary, "opencode");
                assert!(descriptor.quirks.env.iter().any(|p| p.name == custom::OPENCODE_CONFIG_ENV));
            }
            other => panic!("endpoint-local: {other:?}"),
        }
        let removed = json!({ "settings": { "customProviders": [] } });
        assert_eq!(launch_plan(&removed, "custom-gw", true), ProviderLaunch::Unavailable { id: "custom-gw".into() });
        let off = json!({ "settings": { "customProviders": st["settings"]["customProviders"].clone(), "providers": { "custom-gw": { "enabled": false } } } });
        assert!(matches!(launch_plan(&off, "custom-gw", true), ProviderLaunch::Unavailable { .. }));
        let acp_only = json!({ "settings": { "customProviders": [{ "id": "custom-a", "name": "A", "command": "a", "args": [], "env": [], "mode": "acp" }] } });
        assert!(matches!(launch_plan(&acp_only, "custom-a", true), ProviderLaunch::Unavailable { .. }), "no CLI mode");
    }
}
