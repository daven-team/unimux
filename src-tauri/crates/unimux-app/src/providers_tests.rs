use super::*;
use serde_json::json;
use unimux_agents::cli::status::CliStatusMap;

#[test]
fn secrets_reach_the_cell_env_but_never_the_command_line() {
    let d = unimux_providers::registry().get("grok").unwrap();
    let prefs = json!({ "env": [{ "name": "GROK_LOG", "value": "info" }] });
    let env = compose_spawn_env(d, Some(&prefs), vec![("XAI_API_KEY".into(), "xai-SECRET".into())], true, &|s| s.to_string());
    assert!(env.contains(&("XAI_API_KEY".to_string(), "xai-SECRET".to_string())));
    assert!(env.contains(&("GROK_LOG".to_string(), "info".to_string())));
    let profile = unimux_agents::launch::Profile { cli: "grok".into(), args: String::new() };
    let opts = unimux_agents::launch::LaunchOptions { descriptor: Some(d.clone()), ..Default::default() };
    let line = unimux_agents::launch::build_cli_command(&profile, &opts).unwrap().unwrap();
    assert!(!line.contains("xai-SECRET"));
}

#[test]
fn diagnostics_redact_secrets_and_tokens() {
    let prefs = json!({ "env": [{ "name": "GROK_AUTH_TOKEN", "value": "abc123" }, { "name": "GROK_LOG", "value": "info" }, { "name": "X", "value": "sk-live-999" }] });
    let text = diagnostics::diagnostics_text(&diagnostics::DiagInputs {
        provider: "grok",
        home: "/Users/a",
        binary: Some("/Users/a/.local/bin/grok"),
        prefs: Some(&prefs),
        vault_names: &["XAI_API_KEY".to_string()],
        log_tail: &["token=eyJhbGciOi.payload.sig".to_string()],
        ..Default::default()
    });
    for leaked in ["abc123", "sk-live-999", "eyJhbGciOi", "/Users/a/"] {
        assert!(!text.contains(leaked), "{leaked} leaked:\n{text}");
    }
    assert!(text.contains("GROK_LOG=info"));
    assert!(text.contains("XAI_API_KEY"));
    assert!(text.contains("~/.local/bin/grok"));
}

#[test]
fn blocked_versions_warn_in_cli_mode() {
    let e = vec![unimux_providers::blocklist::BlockEntry {
        provider: "qwen".into(),
        versions: "<0.2.0".into(),
        reason: "loses edits".into(),
        since: "2026-12-01".into(),
    }];
    assert_eq!(cli_block_warning("qwen", Some("0.1.5"), &e).map(|b| b.reason), Some("loses edits".to_string()));
    assert!(cli_block_warning("qwen", Some("0.2.0"), &e).is_none());
    assert!(cli_block_warning("qwen", None, &e).is_none());
}

#[test]
fn list_follows_the_switch_and_computes_status() {
    let state = json!({ "settings": { "providers": { "gemini": { "enabled": true } } }, "profiles": [], "projects": [] });
    let mut statuses = CliStatusMap::new();
    statuses.insert("gemini".into(), unimux_agents::cli::CliStatus::found("gemini", "/x/gemini", Some("0.8.0")));
    let blocked = vec![unimux_providers::blocklist::BlockEntry {
        provider: "gemini".into(),
        versions: "<0.9.0".into(),
        reason: "r".into(),
        since: "2026-12-01".into(),
    }];
    let off = view::build_views(&view::ViewInputs {
        state: &state,
        statuses: &statuses,
        blocklist: &blocked,
        providers_on: false,
        ..view::ViewInputs::empty()
    });
    assert_eq!(off.iter().map(|v| v.id.as_str()).collect::<Vec<_>>(), ["claude", "codex"]);
    let on = view::build_views(&view::ViewInputs {
        state: &state,
        statuses: &statuses,
        blocklist: &blocked,
        providers_on: true,
        ..view::ViewInputs::empty()
    });
    let g = on.iter().find(|v| v.id == "gemini").unwrap();
    assert_eq!(g.status, unimux_providers::status::ProviderStatusKind::UpdateRequired);
    assert!(g.enabled && g.blocked.is_some());
    assert_eq!(on.len(), 15);
}
#[test]
fn claude_and_codex_are_always_installable_the_others_only_while_enabled() {
    let state = json!({ "settings": {
        "providers": { "claude": { "enabled": false }, "gemini": { "enabled": true }, "qwen": { "enabled": false } },
        "endpoints": [{ "id": "endpoint-lab", "name": "Lab", "baseUrl": "http://127.0.0.1:1/v1", "api": "openai", "model": "m", "runsIn": "opencode", "secretEnv": [] }],
    } });
    let on = |id: &str| installable(&state, id, true).is_some();
    let off = |id: &str| installable(&state, id, false).is_some();
    assert!(on("claude") && off("claude") && off("codex"));
    assert!(on("gemini") && !off("gemini"));
    assert!(!on("qwen") && !on("grok") && !on("custom-gone"));
    // An endpoint installs the program it runs in.
    let endpoint = installable(&state, "endpoint-lab", true).unwrap();
    assert_eq!(endpoint.install, descriptor_of(&state, "opencode").unwrap().install);
}

#[test]
fn customs_and_endpoints_follow_the_builtins_with_the_known_sign_in_and_sessions() {
    let state = json!({ "settings": {
        "providers": { "claude": { "enabled": false } },
        "customProviders": [{ "id": "custom-gw", "name": "GW", "command": "gw", "args": [], "env": [], "mode": "cli" }],
        "endpoints": [{ "id": "endpoint-lab", "name": "Lab", "baseUrl": "http://127.0.0.1:1/v1", "api": "openai", "model": "m", "runsIn": "opencode", "secretEnv": [] }],
    } });
    let mut statuses = CliStatusMap::new();
    statuses.insert("endpoint-lab".into(), CliStatus::found("endpoint-lab", "/x/opencode", Some("1.0.0")));
    statuses.insert("codex".into(), CliStatus::found("codex", "/x/codex", Some("1.0.0")));
    let entry = |provider: &str| BlockEntry {
        provider: provider.into(),
        versions: "*".into(),
        reason: "r".into(),
        since: "2026-12-01".into(),
    };
    let blocked = [entry("opencode")];
    let mut signed_in = BTreeMap::new();
    signed_in.extend(view::account_sign_ins([("codex", true), ("codex", true), ("claude", true), ("claude", false)], &|_| {
        panic!("the limits tell")
    }));
    let running = BTreeMap::from([("custom-gw".to_string(), 2)]);
    let options = |id: &str| if id == "codex" { vec![json!({ "method": "npm" })] } else { Vec::new() };
    let views = view::build_views(&view::ViewInputs {
        state: &state,
        statuses: &statuses,
        blocklist: &blocked,
        signed_in: &signed_in,
        running: &running,
        providers_on: true,
        install_options: &options,
        ..view::ViewInputs::empty()
    });
    assert_eq!(views[15..].iter().map(|v| v.id.as_str()).collect::<Vec<_>>(), ["custom-gw", "endpoint-lab"]);
    let row = |id: &str| views.iter().find(|v| v.id == id).unwrap();
    use unimux_providers::status::ProviderStatusKind as Kind;
    assert_eq!((row("claude").status, row("claude").signed_in), (Kind::Disabled, Some(true)));
    assert_eq!((row("codex").status, row("codex").install_methods.len()), (Kind::SignInNeeded, 1));
    assert_eq!((row("custom-gw").status, row("custom-gw").running_sessions), (Kind::Connecting, 2));
    assert_eq!(row("endpoint-lab").status, Kind::UpdateRequired, "an endpoint runs OpenCode");
    assert!(!row("endpoint-lab").agent_ready);
    let shown = serde_json::to_value(row("custom-gw")).unwrap();
    assert_eq!(shown["signedIn"], Value::Null);
    assert_eq!((shown.get("version"), shown.get("blocked")), (None, None));
}

#[test]
fn claude_and_codex_are_on_unless_missing_or_turned_off() {
    let mut statuses = CliStatusMap::new();
    statuses.insert("claude".into(), CliStatus::new(unimux_agents::cli::CliId::Claude, CliState::Missing, None, 0));
    let views = view::build_views(&view::ViewInputs { statuses: &statuses, ..view::ViewInputs::empty() });
    assert_eq!(views.iter().map(|v| v.enabled).collect::<Vec<_>>(), [false, true]);
}

#[test]
fn a_missing_program_reads_as_turned_off_only_when_the_user_turned_it_off() {
    use unimux_providers::status::ProviderStatusKind as Kind;
    let missing = |id: &str| (id.to_string(), CliStatus { state: CliState::Missing, ..CliStatus::found(id, "", None) });
    let statuses = CliStatusMap::from_iter([missing("claude"), missing("codex"), missing("grok")]);
    let state = json!({ "settings": { "providers": { "codex": { "enabled": false } } } });
    let views = view::build_views(&view::ViewInputs {
        state: &state,
        statuses: &statuses,
        providers_on: true,
        ..view::ViewInputs::empty()
    });
    let row = |id: &str| views.iter().find(|v| v.id == id).map(|v| (v.status, v.enabled)).unwrap();
    assert_eq!(row("claude"), (Kind::NotInstalled, false));
    assert_eq!(row("codex"), (Kind::Disabled, false));
    assert_eq!(row("grok"), (Kind::Disabled, false), "off by default, installed or not");
}

#[test]
fn the_detector_probes_only_enabled_providers_while_the_feature_is_on() {
    let endpoint = json!({ "id": "endpoint-lab", "name": "Lab", "baseUrl": "http://127.0.0.1:1/v1", "api": "openai", "model": "m", "runsIn": "opencode", "secretEnv": [] });
    let custom =
        |command: &str| json!([{ "id": "custom-gw", "name": "GW", "command": command, "args": [], "env": [], "mode": "cli" }]);
    let state = json!({ "settings": {
        "providers": {
            "claude": { "enabled": true, "binaryPath": "/opt/claude" },
            "gemini": { "enabled": true },
            "opencode": { "binaryPath": "/opt/opencode" },
            "qwen": { "enabled": false, "binaryPath": "/opt/qwen" },
            "custom-x": { "enabled": true },
        },
        "customProviders": custom("gw"),
        "endpoints": [endpoint],
    } });
    let on = Detection::of(&state, true);
    assert_eq!(on.enabled.iter().map(String::as_str).collect::<Vec<_>>(), ["custom-gw", "endpoint-lab", "gemini"]);
    assert_eq!(on.overrides.get("claude").map(String::as_str), Some("/opt/claude"));
    assert_eq!(on.overrides.get("qwen").map(String::as_str), Some("/opt/qwen"));
    assert_eq!(on.overrides.get("endpoint-lab").map(String::as_str), Some("/opt/opencode"));
    let off = Detection::of(&state, false);
    assert!(off.enabled.is_empty() && off.customs.is_empty(), "the feature switch off turns every new provider off");
    assert_eq!(off.overrides.len(), 3);
    assert_eq!(Detection::of(&json!({}), true), Detection::default());

    // What a change makes the detector look for again.
    let ids = |now: &Detection, was: &Detection| now.to_probe(was).iter().map(|p| p.as_str().to_string()).collect::<Vec<_>>();
    assert_eq!(ids(&on, &off), ["custom-gw", "endpoint-lab", "gemini"]);
    assert!(ids(&on, &on).is_empty() && ids(&off, &on).is_empty());
    assert_eq!(ids(&off, &Detection::default()), ["claude"], "Claude and Codex are always probed");
    let mut other = state.clone();
    other["settings"]["customProviders"] = custom("gw2");
    assert_eq!(ids(&Detection::of(&other, true), &on), ["custom-gw"]);
    assert!(!same_provider_settings(&state, &other) && same_provider_settings(&state, &state));
}

#[test]
fn only_claude_goes_on_with_open_sessions_and_only_when_the_user_chose_so() {
    let of =
        |sessions: Value, id: &str| open_sessions_env(&json!({ "settings": { "accountSwitch": { "sessions": sessions } } }), id);
    assert_eq!(of(json!("continue"), "claude"), Some(("CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG", "1")));
    assert_eq!((of(json!("continue"), "codex"), of(json!("ask"), "claude"), of(Value::Null, "claude")), (None, None, None));
    assert_eq!(open_sessions_env(&json!({}), "claude"), None);
}

#[test]
fn updates_by_the_cli_unless_the_user_chose_unimux() {
    let claude = registry().get("claude").unwrap();
    assert!(!updates_by_unimux(&json!({}), claude));
    assert!(updates_by_unimux(&json!({ "settings": { "providers": { "claude": { "updatesBy": "unimux" } } } }), claude));
    let same = |s: &str| s.to_string();
    assert!(compose_spawn_env(claude, None, Vec::new(), false, &same).is_empty());
    assert_eq!(compose_spawn_env(claude, None, Vec::new(), true, &same), [("DISABLE_AUTOUPDATER".to_string(), "1".to_string())]);
}

#[test]
fn later_env_entries_win_and_a_value_without_its_variable_is_left_out() {
    let cline = registry().get("cline").unwrap();
    let prefs = json!({ "env": [{ "name": "CLINE_SESSION_BACKEND_MODE", "value": "hub" }, { "name": "A", "value": "1" }] });
    let env = compose_spawn_env(cline, Some(&prefs), vec![("A".into(), "2".into())], false, &|s| s.to_string());
    let own = |k: &str, v: &str| (k.to_string(), v.to_string());
    assert_eq!(env, [own("CLINE_SESSION_BACKEND_MODE", "hub"), own("A", "2")]);
    let opencode = registry().get("opencode").unwrap();
    assert!(compose_spawn_env(opencode, None, Vec::new(), false, &|_| String::new()).is_empty());
    let shell = compose_spawn_env(opencode, None, Vec::new(), false, &expand_from_process);
    if cfg!(windows) {
        assert!(shell[0].0 == "SHELL" && shell[0].1.ends_with("powershell.exe") && !shell[0].1.contains('%'), "{shell:?}");
    } else {
        assert!(shell.is_empty());
    }
}

/// The limits say nothing while the rings are off: the login itself tells who is signed in.
#[test]
fn without_limits_the_login_itself_tells_who_is_signed_in() {
    let login = |provider: &str| (provider == "codex").then_some(true);
    assert_eq!(view::account_sign_ins([], &login), BTreeMap::from([("codex".to_string(), true)]), "Claude is not known");
    let limits = view::account_sign_ins([("codex", true)], &|_| Some(true));
    assert_eq!(limits, BTreeMap::from([("claude".to_string(), true), ("codex".to_string(), false)]));
}

/// A key or a cloud account pays for Claude: nobody has to sign in, whatever the login files say.
#[test]
fn claude_needs_no_sign_in_with_a_key_or_a_cloud_account() {
    use crate::chat_wiring::tests::test_context_with;

    let none = |_: &str| None;
    let env = |name: &str, value: &str| json!({ "env": [{ "name": name, "value": value }] });
    assert!(!claude_needs_no_login(&["OTHER".into()], Some(&env("ANTHROPIC_MODEL", "x")), &none));
    assert!(claude_needs_no_login(&["ANTHROPIC_API_KEY".into()], None, &none));
    assert!(claude_needs_no_login(&[], Some(&env("ANTHROPIC_AUTH_TOKEN", "x")), &none));
    assert!(claude_needs_no_login(&[], None, &|name| (name == "CLAUDE_CODE_USE_BEDROCK").then(|| "1".into())));
    assert!(!claude_needs_no_login(&[], Some(&env("CLAUDE_CODE_USE_VERTEX", "0")), &|_| Some("0".into())));
    let has_key = |name: &str| (name == "ANTHROPIC_API_KEY").then(|| "sk".to_string());
    assert!(!claude_needs_no_login(&[], Some(&env("ANTHROPIC_API_KEY", " ")), &has_key), "the settings empty it");

    let _one = crate::commands::REGISTER_LOCK.lock();
    let state = |env: Value| json!({ "version": 1, "projects": [], "settings": { "providers": { "claude": env } } });
    let ctx = test_context_with(Default::default(), state(env("CLAUDE_CODE_USE_VERTEX", "1")));
    let service = ProviderService::with_storage(&ctx, ctx.safe_storage.clone());
    service.sign_ins.remember("claude", false);
    assert_eq!(service.views(&|_| Vec::new()).iter().find(|v| v.id == "claude").unwrap().signed_in, Some(true));
}

/// Grok has no command that tells its sign-in, so a restart must not forget it.
#[test]
fn a_known_sign_in_outlives_a_restart_until_the_user_signs_out() {
    use crate::chat_wiring::tests::test_context_with;

    let _one = crate::commands::REGISTER_LOCK.lock();
    let state = json!({ "version": 1, "projects": [], "settings": {
        "providers": { "grok": { "enabled": true } },
        "customProviders": [{ "id": "custom-gw", "name": "GW", "command": "gw", "args": [], "env": [], "mode": "cli" }],
    } });
    let ctx = test_context_with(Default::default(), state.clone());
    let restart = || ProviderService::with_storage(&ctx, ctx.safe_storage.clone());
    let signed_in = |id: &str| restart().views(&|_| Vec::new()).iter().find(|v| v.id == id).unwrap().signed_in;
    assert_eq!(signed_in("grok"), None);
    restart().sign_ins.remember("grok", true);
    restart().sign_ins.remember("custom-gw", true);
    assert_eq!((signed_in("grok"), signed_in("custom-gw")), (Some(true), Some(true)));

    // The id of a removed command may come back for another one.
    let mut without = state.clone();
    without["settings"]["customProviders"] = json!([]);
    restart().state_changed(&state, &without);
    assert_eq!((signed_in("custom-gw"), signed_in("grok")), (None, Some(true)));

    // After a sign-out the user may sign in outside of unimux: a later run does not know.
    let service = restart();
    service.sign_ins.remember("grok", false);
    assert_eq!((service.sign_ins.known().get("grok"), signed_in("grok")), (Some(&false), None));

    // A newer build's file is read and left alone.
    let path = ctx.data_dir.join("providers").join("signins.json");
    let newer = r#"{"version":2,"signedIn":["grok"]}"#;
    std::fs::write(&path, newer).unwrap();
    restart().sign_ins.remember("grok", false);
    assert_eq!((signed_in("grok"), std::fs::read_to_string(&path).unwrap()), (Some(true), newer.to_string()));
}

/// The service over a temp data dir (no secret is stored, so no key is opened; nothing is probed).
#[test]
fn the_service_answers_env_arguments_views_and_diagnostics_from_the_state() {
    use unimux_core::crash_log::RollingLog;
    use unimux_core::dev_overrides::DevOverrides;
    use unimux_core::startup_timing::{StartupLog, StartupTimer};

    let _one = crate::commands::REGISTER_LOCK.lock();
    let dir = tempfile::tempdir().unwrap();
    let ctx = AppContext::new(
        dir.path().to_path_buf(),
        DevOverrides::default(),
        Arc::new(RollingLog::crash_log(dir.path())),
        Arc::new(StartupTimer::new(std::time::Instant::now())),
        Arc::new(StartupLog::new(dir.path().join("startup.log"), "")),
        json!({ "version": 1, "projects": [], "settings": { "providers": {
            "codex": { "env": [{ "name": "OPENAI_BASE_URL", "value": "https://gw.example/v1" }] },
        } } }),
    );
    let service = ProviderService::get(&ctx);
    assert!(Arc::ptr_eq(&service, &ProviderService::get(&ctx)));
    let id = |s: &str| ProviderId::new(s).unwrap();
    assert_eq!(service.spawn_env(&id("codex")), [("OPENAI_BASE_URL".to_string(), "https://gw.example/v1".to_string())]);
    assert_eq!(service.extra_args(&id("codex")).len(), 8);
    let threads = crate::chat_wiring::AppChatDeps::new(&ctx);
    assert_eq!(unimux_chat::ChatDeps::extra_args(&threads, &id("codex")), service.extra_args(&id("codex")));
    assert!(service.extra_args(&id("claude")).is_empty() && service.spawn_env(&id("claude")).is_empty());
    assert_eq!(service.agent_gate(&id("custom-none")), AgentGate::NoAgentMode);
    assert_eq!(service.views(&|_| Vec::new()).len(), registry().providers.len(), "the providers feature is on by default");
    assert!(service.diagnostics("codex", "test").unwrap().contains("OPENAI_BASE_URL=https://gw.example/v1"));
    assert!(service.diagnostics("nope", "test").is_none());
    assert!(!dir.path().join("providers").exists(), "nothing is written by reading");
    ctx.saver.stop();
}

#[test]
fn versions_are_looked_up_for_enabled_providers_and_shown() {
    let state = json!({ "settings": {
        "providers": { "gemini": { "enabled": true }, "antigravity": { "enabled": true }, "qwen": { "enabled": false } },
        "endpoints": [{ "id": "endpoint-lab", "name": "Lab", "baseUrl": "http://127.0.0.1:1/v1", "api": "openai", "model": "m", "runsIn": "opencode", "secretEnv": [] }],
    } });
    let mut statuses = CliStatusMap::new();
    statuses.insert("claude".into(), CliStatus::found("claude", "/x/claude", Some("2.1.0")));
    statuses.insert("gemini".into(), CliStatus::found("gemini", "/x/gemini", Some("0.8.0")));
    assert_eq!(looked_up(&state, &statuses, true), ["claude", "gemini", "antigravity", "endpoint-lab"], "Codex was not found");
    assert_eq!(looked_up(&state, &statuses, false), ["claude"]);

    let latest = BTreeMap::from([("claude".to_string(), "2.1.0".to_string()), ("gemini".to_string(), "0.9.0".to_string())]);
    let views = view::build_views(&view::ViewInputs {
        state: &state,
        statuses: &statuses,
        latest: &latest,
        providers_on: true,
        ..view::ViewInputs::empty()
    });
    let row = |id: &str| views.iter().find(|v| v.id == id).unwrap();
    use unimux_providers::status::ProviderStatusKind as Kind;
    assert_eq!((row("claude").status, row("claude").updatable), (Kind::Connected, true));
    assert_eq!((row("gemini").status, row("gemini").latest.as_deref()), (Kind::UpdateAvailable, Some("0.9.0")));
    assert!(row("endpoint-lab").updatable, "an endpoint updates OpenCode");
    assert_eq!((row("claude").newer, row("gemini").newer, row("antigravity").newer), (false, true, false));

    // The status asks for a sign-in first; a pre-release is older than its release and newer than the one before.
    for (installed, newer) in
        [("0.161.0", true), ("0.161.0-alpha.3", true), ("0.180.0-alpha.3", true), ("0.180.0", false), ("0.181.0-alpha.3", false)]
    {
        let views = view::build_views(&view::ViewInputs {
            statuses: &CliStatusMap::from([("codex".into(), CliStatus::found("codex", "/x/codex", Some(installed)))]),
            latest: &BTreeMap::from([("codex".to_string(), "0.180.0".to_string())]),
            signed_in: &BTreeMap::from([("codex".to_string(), false)]),
            ..view::ViewInputs::empty()
        });
        let codex = views.iter().find(|v| v.id == "codex").unwrap();
        assert_eq!((codex.status, codex.newer), (Kind::SignInNeeded, newer), "{installed}");
    }
    assert_eq!(serde_json::to_value(row("antigravity")).unwrap().get("updatable"), None, "the vendor's page only");
}

/// The page says "newest" from this answer, so it must not come before the lookup.
#[test]
fn a_check_of_the_user_waits_for_the_lookup() {
    use crate::chat_wiring::tests::test_context_with;
    use unimux_core::dev_overrides::DevOverrides;

    let _one = crate::commands::REGISTER_LOCK.lock();
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("versions.json");
    std::fs::write(&file, r#"{"gemini":"0.9.0"}"#).unwrap();
    let state = json!({ "version": 1, "projects": [], "settings": { "providers": { "gemini": { "enabled": true } } } });
    let ctx = test_context_with(DevOverrides { provider_versions_file: Some(file), ..Default::default() }, state);
    ctx.main_shown.store(true, std::sync::atomic::Ordering::SeqCst);
    let service = ProviderService::get(&ctx);
    let started = unimux_core::time::now_ms();
    let found = tauri::async_runtime::block_on(service.check_latest(Some("gemini")));
    assert_eq!((found.len(), found["gemini"].version.as_deref()), (1, Some("0.9.0")));
    assert!(found["gemini"].checked_at >= started);
}

/// A data folder of another computer, or a Keychain the user refused: the agent starts without the secret, and the user hears it.
#[test]
fn a_provider_secret_that_cannot_be_read_is_told() {
    use crate::chat_wiring::{AppChatDeps, tests::test_context_with};
    use crate::commands::pty::spawn::start_vars;
    use unimux_chat::ChatDeps;
    use unimux_oscrypt::{Cipher, Origin};

    let _one = crate::commands::REGISTER_LOCK.lock();
    let ctx = test_context_with(Default::default(), json!({ "version": 1, "projects": [], "settings": { "language": "en" } }));
    let with =
        |cipher: fn() -> Cipher| ProviderService::with_storage(&ctx, Arc::new(SafeStorage::with_opener("test", false, cipher)));
    let id = ProviderId::new("gemini").unwrap();
    let key = || Cipher::with_gcm_key([7; 32]);
    with(key).vault().set("gemini", "GEMINI_API_KEY", Some("s3cr3t")).unwrap();
    let start = |cipher: fn() -> Cipher| {
        let env = with(cipher).spawn_env_telling(&ctx, &id, Some("c1"), None);
        (env.iter().any(|(name, _)| name == "GEMINI_API_KEY"), ctx.take_notices("main", 9))
    };
    assert_eq!(start(key), (true, vec![]));
    let retype = "Gemini: the secret GEMINI_API_KEY cannot be read. Type it again in the provider's settings.";
    assert_eq!(start(|| Cipher::with_gcm_key([8; 32])), (false, vec![retype.to_string()]));
    let (has_key, told) = start(|| Cipher::unavailable(Origin::Failed("refused".into())));
    assert!(!has_key && told.len() == 1 && told[0].contains("Restart unimux"), "nobody types it again: {told:?}");

    // One notice names all of them, for a cell and for a thread; the checks in the background tell nothing.
    with(key).vault().set("gemini", "GOOGLE_API_KEY", Some("s3cr3t")).unwrap();
    assert!(ctx.providers.set(with(|| Cipher::with_gcm_key([8; 32]))).is_ok());
    let threads = AppChatDeps::new(&ctx);
    threads.spawn_env(&id);
    assert!(ctx.take_notices("main", 9).is_empty());
    let all = "Gemini: these secrets cannot be read: GEMINI_API_KEY, GOOGLE_API_KEY. Type them again in the provider's settings.";
    threads.session_env(&id);
    assert_eq!(ctx.take_notices("main", 9), [all]);
    tauri::async_runtime::block_on(start_vars(&ctx, &id, "c1", None)).unwrap();
    assert_eq!(ctx.take_notices("main", 9), [all]);
}

/// A cell and a thread start the installed OpenCode: 1.x takes another line and another config.
#[test]
fn an_endpoint_starts_the_way_its_opencode_understands() {
    let state = json!({ "settings": {
        "endpoints": [{ "id": "endpoint-lab", "name": "Lab", "baseUrl": "http://127.0.0.1:1/v1", "api": "openai", "model": "m", "runsIn": "opencode", "secretEnv": [] }],
    } });
    let start = |version: Option<&str>| {
        let d = descriptor_for(&state, "endpoint-lab", version).unwrap();
        let config = d.quirks.env.last().unwrap().value.clone();
        (d.tui.unwrap().args, config.contains("\"provider\":"))
    };
    assert_eq!(start(Some("1.19.6")), (vec![], true));
    assert_eq!(start(Some("2.6.7")), (vec!["--standalone".to_string()], false));
    assert_eq!(start(None), start(Some("2.6.7")));
    assert_eq!(descriptor_of(&state, "endpoint-lab"), descriptor_for(&state, "endpoint-lab", None));
    let source = |version| descriptor_for(&state, "opencode", version).unwrap().update.version_source;
    assert_eq!([source(Some("1.19.6")), source(None)], ["npm:opencode-ai", "npm:@opencode/cli"]);
}

/// The same through the detection: a stand-in OpenCode that only prints its version, set as the binary of the user.
#[test]
fn cells_and_threads_get_the_form_of_the_version_that_was_found() {
    use crate::chat_wiring::{AppChatDeps, tests::test_context_with};
    use crate::commands::pty::pty_provider::{ProviderLaunch, launch_plan, look_for_program};
    use crate::commands::pty::spawn::start_vars;
    use unimux_chat::ChatDeps;
    use unimux_providers::flavor::{TuiLaunch, tui_argv};

    let _one = crate::commands::REGISTER_LOCK.lock();
    let dir = tempfile::tempdir().unwrap();
    let id = ProviderId::new("endpoint-lab").unwrap();
    for (printed, is_v1) in [("1.19.6", true), ("opencode v2.6.7", false)] {
        let file = dir.path().join(if cfg!(windows) { "opencode.cmd" } else { "opencode" });
        let script = if cfg!(windows) { format!("@echo {printed}\r\n") } else { format!("#!/bin/sh\necho '{printed}'\n") };
        std::fs::write(&file, &script).unwrap();
        #[cfg(unix)]
        std::fs::set_permissions(&file, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
        let state = json!({ "version": 1, "projects": [], "settings": {
            "providers": { "opencode": { "enabled": true, "binaryPath": file } },
            "endpoints": [{ "id": "endpoint-lab", "name": "Lab", "baseUrl": "http://127.0.0.1:1/v1", "api": "openai", "model": "m", "runsIn": "opencode", "secretEnv": [] }],
        } });
        let ctx = test_context_with(Default::default(), state);
        let service = ProviderService::get(&ctx);
        let plan = launch_plan(&ctx.state.get(), "endpoint-lab", true);
        let Ok((ProviderLaunch::Provider { descriptor, .. }, None)) =
            tauri::async_runtime::block_on(look_for_program(&ctx, plan, false))
        else {
            panic!("{printed}: found")
        };
        // Elsewhere a login shell might find another one by its name.
        let program = if cfg!(windows) { "opencode" } else { file.to_str().unwrap() };
        let argv: &[&str] = if is_v1 { &[program] } else { &[program, "--standalone"] };
        assert_eq!(tui_argv(&descriptor, &TuiLaunch::default()).unwrap(), argv);
        assert!(printed.ends_with(&service.version(&id).unwrap()), "{printed}");
        let threads = AppChatDeps::new(&ctx);
        let by_name = ProviderDescriptor { binary: "opencode".into(), ..(*descriptor).clone() };
        assert_eq!(threads.descriptor(&id).unwrap(), by_name);
        for env in [service.spawn_env(&id), threads.spawn_env(&id)] {
            let config = env.iter().find(|(name, _)| name == custom::OPENCODE_CONFIG_ENV).unwrap();
            assert_eq!(config.1.contains("\"provider\":"), is_v1, "{printed}");
        }
        threads.session_env(&id);
        assert!(ctx.take_notices("main", 9).is_empty(), "nothing to tell about a known version");
        // The user replaced the program: a thread that starts next asks it again.
        std::fs::write(&file, script.replace(printed, "3.0.0")).unwrap();
        tauri::async_runtime::block_on(threads.program_vars(&id));
        assert_eq!(service.version(&id).as_deref(), Some("3.0.0"));
        // The cell above goes on in the form its command line has.
        let (env, _) = tauri::async_runtime::block_on(start_vars(&ctx, &id, "c1", Some(&descriptor))).unwrap();
        let config = env.iter().find(|(name, _)| name == custom::OPENCODE_CONFIG_ENV).unwrap();
        assert_eq!(config.1.contains("\"provider\":"), is_v1, "{printed}");
    }
}

/// A thread waits for a version that is only late; one that never comes is a guess.
#[test]
fn only_the_version_of_an_endpoint_that_was_too_slow_is_late() {
    let status = |id: &str, version: Option<&str>, reason| CliStatus { reason, ..CliStatus::found(id, "/x/opencode", version) };
    let late = Some(CliReason::Timeout);
    assert!(is_version_late(&status("endpoint-lab", None, late)));
    assert!(!is_version_late(&status("endpoint-lab", Some("1.19.6"), late)), "the one it told before");
    assert!(!is_version_late(&status("endpoint-lab", None, Some(CliReason::VersionFailed))));
    assert!(!is_version_late(&status("opencode", None, late)), "nothing depends on it");
}

/// Nobody knows which OpenCode runs: the start goes on as with OpenCode 2, and the user hears it.
#[test]
fn an_endpoint_that_starts_without_a_known_version_says_so() {
    use crate::chat_wiring::{AppChatDeps, tests::test_context_with};
    use crate::commands::pty::pty_provider::{ProviderLaunch, launch_plan, look_for_program};
    use unimux_chat::ChatDeps;

    let _one = crate::commands::REGISTER_LOCK.lock();
    let dir = tempfile::tempdir().unwrap();
    let id = ProviderId::new("endpoint-lab").unwrap();
    let file = dir.path().join(if cfg!(windows) { "opencode.cmd" } else { "opencode" });
    std::fs::write(&file, if cfg!(windows) { "@echo hello\r\n" } else { "#!/bin/sh\necho hello\n" }).unwrap();
    #[cfg(unix)]
    std::fs::set_permissions(&file, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
    let context = |path: &str| {
        let state = json!({ "version": 1, "projects": [], "settings": {
            "language": "en",
            "providers": { "opencode": { "enabled": true, "binaryPath": path }, "gemini": { "enabled": true, "binaryPath": file } },
            "endpoints": [{ "id": "endpoint-lab", "name": "Lab", "baseUrl": "http://127.0.0.1:1/v1", "api": "openai", "model": "m", "runsIn": "opencode", "secretEnv": [] }],
        } });
        test_context_with(Default::default(), state)
    };
    let ctx = context(&file.to_string_lossy());
    // What the start of a cell does. One that is closed while its program is looked for ends before it tells anything.
    let start_in = |ctx: &Arc<AppContext>, id: &str, anyway: bool, is_closed: bool| {
        let plan = launch_plan(&ctx.state.get(), id, true);
        let (plan, unknown) = tauri::async_runtime::block_on(look_for_program(ctx, plan, anyway)).ok()?;
        assert!(ctx.take_notices("main", 9).is_empty());
        let ProviderLaunch::Provider { descriptor, .. } = plan else { panic!("{id}") };
        if let Some(why) = unknown.filter(|_| !is_closed) {
            ProviderService::get(ctx).tell_unknown_version(ctx, &descriptor, "c1", why);
        }
        Some(ctx.take_notices("main", 9))
    };
    let start = |id: &str| start_in(&ctx, id, false, false).unwrap();
    let told = "Lab: the version of OpenCode could not be checked, so unimux starts it like version 2. If you have version 1, start the agent again.";
    assert_eq!(start("endpoint-lab"), [told]);
    assert_eq!(start("endpoint-lab"), [told], "every start is a guess of its own");
    assert!(start("gemini").is_empty(), "nothing depends on that version");
    AppChatDeps::new(&ctx).session_env(&id);
    let thread = ctx.take_notices("main", 9);
    assert!(thread.len() == 1 && thread[0].contains("your messages may go to its default model"), "{thread:?}");

    // Not installed: the install card says it. Whoever starts it anyway hears once what to do.
    let gone = context(&dir.path().join("none").to_string_lossy());
    assert!(start_in(&gone, "endpoint-lab", false, false).is_none());
    assert!(gone.take_notices("main", 9).is_empty());
    let anyway = |is_closed| start_in(&gone, "endpoint-lab", true, is_closed).unwrap();
    assert!(anyway(true).is_empty());
    let told = anyway(false);
    assert!(told.len() == 1 && told[0].contains("full path to the program in the provider's settings"), "{told:?}");
    assert!(anyway(false).is_empty());
}

/// OpenCode 1 was replaced and the check of the new file outlasts the wait of a start: the version of before says nothing.
#[tokio::test(start_paused = true)]
async fn a_start_that_does_not_wait_for_the_check_takes_no_version_of_before() {
    use crate::chat_wiring::{AppChatDeps, tests::test_context_with};
    use crate::commands::pty::pty_provider::{ProviderLaunch, launch_plan, look_for_program};
    use unimux_agents::cli::status::{Env, RegistryPath};
    use unimux_agents::cli::{CliDeps, ExecRequest, ExecResult, Os};
    use unimux_chat::ChatDeps;

    /// One OpenCode, which prints a version after some seconds.
    struct Program(Mutex<(&'static str, u64)>);
    impl CliDeps for Program {
        fn os(&self) -> Os {
            Os::Mac
        }
        fn home(&self) -> String {
            "/Users/a".into()
        }
        fn env(&self) -> Env {
            Vec::new()
        }
        fn now(&self) -> i64 {
            0
        }
        fn is_file(&self, path: String) -> BoxFuture<'static, bool> {
            async move { path == "/opt/opencode" }.boxed()
        }
        fn read_dir(&self, _path: String) -> BoxFuture<'static, Vec<String>> {
            async { Vec::new() }.boxed()
        }
        fn read_file(&self, _path: String) -> BoxFuture<'static, Option<String>> {
            async { None }.boxed()
        }
        fn file_stamp(&self, _path: String) -> BoxFuture<'static, Option<String>> {
            let (version, _) = *self.0.lock();
            async move { Some(version.to_string()) }.boxed()
        }
        fn versions_file(&self) -> Option<PathBuf> {
            None
        }
        fn exec(&self, _request: ExecRequest) -> BoxFuture<'static, ExecResult> {
            let (version, seconds) = *self.0.lock();
            async move {
                tokio::time::sleep(Duration::from_secs(seconds)).await;
                ExecResult { ok: true, stdout: version.into(), timed_out: false }
            }
            .boxed()
        }
        fn has_registry(&self) -> bool {
            false
        }
        fn read_windows_path(&self) -> BoxFuture<'static, Option<RegistryPath>> {
            async { None }.boxed()
        }
        fn shell(&self) -> Option<String> {
            None
        }
        fn probe_profile(&self) -> Option<String> {
            None
        }
        fn first_paint(&self) -> BoxFuture<'static, ()> {
            async {}.boxed()
        }
    }

    let state = json!({ "version": 1, "projects": [], "settings": {
        "providers": { "opencode": { "enabled": true, "binaryPath": "/opt/opencode" } },
        "endpoints": [{ "id": "endpoint-lab", "name": "Lab", "baseUrl": "http://127.0.0.1:1/v1", "api": "openai", "model": "m", "runsIn": "opencode", "secretEnv": [] }],
    } });
    let ctx = test_context_with(Default::default(), state);
    let program = Arc::new(Program(Mutex::new(("1.19.6", 0))));
    assert!(ctx.cli_detector.set(CliDetector::new(program.clone())).is_ok());
    let (id, threads) = (ProviderId::new("endpoint-lab").unwrap(), AppChatDeps::new(&ctx));
    let cell = async || {
        let plan = launch_plan(&ctx.state.get(), "endpoint-lab", true);
        let Ok((ProviderLaunch::Provider { mut descriptor, .. }, unknown)) = look_for_program(&ctx, plan, false).await else {
            panic!("found")
        };
        // It starts by the path it was found at.
        descriptor.binary = "opencode".into();
        (*descriptor, unknown)
    };
    let form = |version| descriptor_for(&ctx.state.get(), "endpoint-lab", version).unwrap();
    assert_ne!(form(Some("1.19.6")), form(None));
    assert_eq!(cell().await, (form(Some("1.19.6")), None));
    threads.program_vars(&id).await;
    assert!(!threads.version_is_late(&id));

    *program.0.lock() = ("2.6.7", 60);
    assert_eq!(cell().await, (form(None), Some(UnknownVersion::NotRead)));
    threads.program_vars(&id).await;
    assert_eq!(threads.provider_version(&id).as_deref(), Some("1.19.6"));
    assert!(threads.version_is_late(&id), "the thread does not start");
    // The check has ended.
    tokio::time::sleep(Duration::from_secs(60)).await;
    program.0.lock().1 = 0;
    threads.program_vars(&id).await;
    assert_eq!((threads.version_is_late(&id), threads.provider_version(&id).as_deref()), (false, Some("2.6.7")));
    assert_eq!(cell().await, (form(Some("2.6.7")), None));
}
