use unimux_providers::{InstallMethod, ProviderId, Registry, expand_placeholders, registry, validate};

#[test]
fn provider_ids_accept_builtins_customs_and_endpoints() {
    let claude = ProviderId::new("claude").expect("builtin");
    assert_eq!(claude.as_str(), ProviderId::CLAUDE);
    assert!(claude.is_builtin());
    let custom = ProviderId::new("custom-my-gw").expect("custom");
    assert!(!custom.is_builtin());
    assert_eq!(custom.path_env_override(), "UNIMUX_CUSTOM_MY_GW_PATH");
    assert_eq!(ProviderId::new("codex").unwrap().path_env_override(), "UNIMUX_CODEX_PATH");
    assert!(ProviderId::new("endpoint-local1").is_some());
    let long = format!("custom-{}", "a".repeat(41));
    for bad in ["", "Claude", "shell", "nope", "custom-", "custom-UP", "endpoint-a_b", long.as_str()] {
        assert!(ProviderId::new(bad).is_none(), "{bad} must be refused");
    }
    assert_eq!(serde_json::to_string(&claude).unwrap(), "\"claude\"");
}

#[test]
fn embedded_registry_is_valid_and_starts_with_claude_and_codex() {
    let r = registry();
    assert_eq!(validate(r), Ok(()));
    let ids: Vec<&str> = r.ids().collect();
    assert_eq!(&ids[..2], &["claude", "codex"]);
    let c = r.get("claude").expect("claude row");
    assert_eq!(c.binary, "claude");
    assert_eq!(c.update.version_source, "npm:@anthropic-ai/claude-code");
    assert!(c.install.iter().any(|s| s.method == InstallMethod::Winget));
    assert!(r.get("shell").is_none());
}

/// An update without a command of its own installs again; `uv tool install` alone leaves an installed tool as it is.
#[test]
fn an_install_command_that_also_updates_asks_uv_for_the_newest_version() {
    let again = registry().providers.iter().filter(|d| d.update.reinstall && d.update.command.is_none());
    let steps: Vec<&str> = again.flat_map(|d| &d.install).map(|s| s.command.as_str()).filter(|c| c.starts_with("uv ")).collect();
    assert!(!steps.is_empty() && steps.iter().all(|c| c.contains(" --upgrade ")), "{steps:?}");
}

#[test]
fn validate_reports_duplicates_bad_idle_and_dashes() {
    let mut r: Registry = serde_json::from_str(include_str!("../registry.json")).unwrap();
    let dup = r.providers[0].clone();
    r.providers.push(dup);
    r.providers[1].tui.as_mut().unwrap().idle_ms = 0;
    r.providers[1].notes = "bad \u{2014} dash".into();
    let errors = validate(&r).unwrap_err();
    assert!(errors.iter().any(|e| e == "duplicate id: claude"), "{errors:?}");
    assert!(errors.iter().any(|e| e == "codex: tui.idleMs must be 500..=30000"), "{errors:?}");
    assert!(errors.iter().any(|e| e == "codex: notes contains a long dash"), "{errors:?}");
}

#[test]
fn placeholders_expand_or_refuse() {
    let env = |k: &str| (k == "LOCALAPPDATA").then(|| "C:\\Users\\a\\AppData\\Local".to_string());
    assert_eq!(
        expand_placeholders("%LOCALAPPDATA%\\Programs\\x", "C:\\Users\\a", &env).as_deref(),
        Some("C:\\Users\\a\\AppData\\Local\\Programs\\x")
    );
    assert_eq!(expand_placeholders("~/.local/bin", "/Users/a", &env).as_deref(), Some("/Users/a/.local/bin"));
    assert_eq!(expand_placeholders("%APPDATA%\\npm", "C:\\Users\\a", &env), None);
}

#[test]
fn registry_lists_all_builtins_in_order_with_their_rules() {
    let ids: Vec<&str> = registry().ids().collect();
    assert_eq!(
        ids,
        [
            "claude",
            "codex",
            "opencode",
            "cursor",
            "grok",
            "gemini",
            "antigravity",
            "copilot",
            "cline",
            "kimi",
            "mistral",
            "devin",
            "pi",
            "qwen",
            "goose"
        ]
    );
    let r = registry();
    assert_eq!(r.get("cursor").unwrap().binary, "cursor-agent");
    assert!(r.get("cursor").unwrap().binary_traps.contains(&"cursor".to_string()));
    assert!(!r.get("cursor").unwrap().redistributable);
    let ag = r.get("antigravity").unwrap();
    assert!(ag.binary_traps.contains(&ag.binary));
    assert!(!ag.windows_fallbacks.is_empty() && !ag.mac_fallbacks.is_empty());
    assert_eq!(r.get("mistral").unwrap().agent_binary.as_deref(), Some("vibe-acp"));
    assert_eq!(r.get("gemini").unwrap().auto_switch, unimux_providers::AutoSwitch::Never);
    assert!(r.get("copilot").unwrap().sign_out.is_none());
    assert!(
        r.get("opencode").unwrap().sign_out.is_none(),
        "its logout only works in a prompt, a sign-out runs without a terminal"
    );
    for id in ids.iter().skip(2) {
        let d = r.get(id).unwrap();
        assert!(!d.default_enabled, "{id}");
        assert_eq!(d.updates_by_default, unimux_providers::UpdatesBy::Unimux, "{id}");
        assert!(d.install.iter().all(|s| s.source_url.starts_with("https://")), "{id}");
    }
}
