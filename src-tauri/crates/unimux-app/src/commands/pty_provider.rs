//! The launch plan of a cell start (1.3.0, Task CL-1b): which path `cell:spawn` takes for a profile's `cli`. Claude and
//! Codex keep their 1.2.8 paths and never depend on the `providers` feature; another registry provider starts only while the
//! feature is on and the user enabled it; anything else (an id this build does not know, a disabled provider, a provider
//! without a CLI mode) starts the cell's plain shell and the renderer says why. Pure: no I/O.

use serde_json::Value;
use unimux_providers::{ProviderDescriptor, ProviderId, UpdatesBy, registry};

/// How a cell of a profile starts.
#[derive(Debug, Clone, PartialEq)]
pub enum ProviderLaunch {
    /// A shell profile: no agent.
    Shell,
    Claude,
    Codex,
    /// A registry provider beyond Claude and Codex, enabled, with a CLI mode.
    Provider { id: ProviderId, descriptor: ProviderDescriptor, updates_by_unimux: bool },
    /// The cell starts its shell instead (`providerUnavailable` in the answer).
    Unavailable { id: String },
}

/// `settings.providers[id]` of the state (a plain object), if any.
fn prefs<'a>(state: &'a Value, id: &str) -> Option<&'a Value> {
    state.get("settings")?.get("providers")?.get(id).filter(|p| p.is_object())
}

/// Whether unimux updates the provider's CLI (TS `updatesByOf`): the user's `updatesBy`, else the registry default.
pub fn updates_by_unimux(state: &Value, d: &ProviderDescriptor) -> bool {
    match prefs(state, &d.id).and_then(|p| p.get("updatesBy")).and_then(Value::as_str) {
        Some("unimux") => true,
        Some("cli") => false,
        _ => d.updates_by_default == UpdatesBy::Unimux,
    }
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
            // Custom providers and endpoints get their descriptors in PR-3b; until then only registry rows start.
            let Some(d) = registry().get(id) else { return unavailable() };
            let Some(pid) = ProviderId::new(id) else { return unavailable() };
            let enabled = prefs(state, id).and_then(|p| p.get("enabled")).and_then(Value::as_bool).unwrap_or(d.default_enabled);
            if !enabled || d.tui.is_none() {
                return unavailable();
            }
            ProviderLaunch::Provider { id: pid, descriptor: d.clone(), updates_by_unimux: updates_by_unimux(state, d) }
        }
    }
}

/// The value of `name` in `env` (names ignore case on Windows; the last entry wins).
fn env_value<'a>(env: &'a [(String, String)], name: &str) -> Option<&'a str> {
    env.iter().rev().find(|(k, _)| if cfg!(windows) { k.eq_ignore_ascii_case(name) } else { k == name }).map(|(_, v)| v.as_str())
}

/// Sets `flavor::spawn_env(d, updates_by_unimux)` in the cell's environment: each value with its placeholders expanded from
/// that environment (`%SystemRoot%`, `~`), replacing an entry of the same name; a value whose variable is missing is skipped.
pub fn apply_spawn_env(env: &mut Vec<(String, String)>, d: &ProviderDescriptor, updates_by_unimux: bool, home: &str) {
    for (name, raw) in unimux_providers::flavor::spawn_env(d, updates_by_unimux) {
        let Some(value) = unimux_providers::expand_placeholders(&raw, home, &|var| env_value(env, var).map(str::to_string))
        else {
            continue;
        };
        env.retain(|(k, _)| if cfg!(windows) { !k.eq_ignore_ascii_case(&name) } else { *k != name });
        env.push((name, value));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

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
    fn claude_updates_by_its_cli_unless_the_user_chose_unimux() {
        let claude = registry().get("claude").unwrap();
        assert!(!updates_by_unimux(&json!({}), claude));
        assert!(updates_by_unimux(&json!({ "settings": { "providers": { "claude": { "updatesBy": "unimux" } } } }), claude));
        let mut env = vec![("PATH".to_string(), "/bin".to_string())];
        apply_spawn_env(&mut env, claude, false, "/home/a");
        assert_eq!(env, [("PATH".to_string(), "/bin".to_string())]);
        apply_spawn_env(&mut env, claude, true, "/home/a");
        assert_eq!(env.last(), Some(&("DISABLE_AUTOUPDATER".to_string(), "1".to_string())));
    }

    #[test]
    fn spawn_env_replaces_names_and_expands_placeholders() {
        let cline = registry().get("cline").unwrap();
        let mut env = vec![("CLINE_SESSION_BACKEND_MODE".to_string(), "hub".to_string())];
        apply_spawn_env(&mut env, cline, true, "/home/a");
        assert_eq!(env.iter().filter(|(k, _)| k == "CLINE_SESSION_BACKEND_MODE").count(), 1);
        assert!(env.contains(&("CLINE_SESSION_BACKEND_MODE".to_string(), "local".to_string())));
        let opencode = registry().get("opencode").unwrap();
        let mut env = vec![("SystemRoot".to_string(), "C:\\Windows".to_string())];
        apply_spawn_env(&mut env, opencode, false, "C:\\Users\\a");
        let shell = env.iter().find(|(k, _)| k == "SHELL").map(|(_, v)| v.as_str());
        if cfg!(windows) {
            assert_eq!(shell, Some("C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe"));
            let mut bare = Vec::new();
            apply_spawn_env(&mut bare, opencode, false, "C:\\Users\\a");
            assert!(bare.is_empty(), "no SystemRoot: the SHELL entry is skipped");
        } else {
            assert_eq!(shell, None);
        }
    }
}
