use serde_json::json;
use unimux_providers::custom::{descriptor_for_custom, descriptor_for_endpoint};
use unimux_providers::flavor::{TuiLaunch, tui_argv};
use unimux_providers::{AgentTransport, SignInMethod};

#[test]
fn custom_commands_become_descriptors() {
    let d = descriptor_for_custom(&json!({ "id": "custom-gw", "name": "Gateway", "command": "mycli", "args": ["--fast"], "env": [{"name":"A","value":"1"}], "mode": "both", "loginCommand": "mycli login" })).unwrap();
    assert_eq!(d.id, "custom-gw");
    let l = TuiLaunch { resume: None, model: None, append_prompt_file: None, mcp: None, updates_by_unimux: false };
    assert_eq!(tui_argv(&d, &l).unwrap(), ["mycli", "--fast"]);
    assert!(d.agent.is_some());
    assert!(
        descriptor_for_custom(&json!({ "id": "custom-x", "name": "X", "command": "", "args": [], "env": [], "mode": "cli" }))
            .is_none()
    );
}

#[test]
fn custom_modes_sign_in_and_safe_defaults() {
    let cli = descriptor_for_custom(
        &json!({ "id": "custom-a", "name": "A", "command": "a", "args": ["-q"], "env": [{"name":"K","value":"v"}] }),
    )
    .unwrap();
    assert!(cli.tui.is_some() && cli.agent.is_none(), "mode defaults to cli");
    assert_eq!(cli.tui.as_ref().unwrap().idle_ms, 2500);
    assert_eq!(cli.sign_in, [SignInMethod::External { hint: String::new() }]);
    assert_eq!(cli.quirks.env.len(), 1);
    assert_eq!(cli.quirks.env[0].name, "K");
    assert!(!cli.default_enabled);
    assert_eq!(cli.limits, "none");
    assert_eq!(cli.update.version_source, "none");
    assert_eq!(cli.install.len(), 1);
    assert!(cli.install[0].command.is_empty());

    let acp = descriptor_for_custom(&json!({ "id": "custom-b", "name": "B", "command": "b", "args": ["acp"], "env": [], "mode": "acp", "loginCommand": "b  auth login" })).unwrap();
    assert!(acp.tui.is_none());
    let agent = acp.agent.as_ref().unwrap();
    assert_eq!(agent.transport, AgentTransport::Acp);
    assert_eq!(agent.argv, ["acp"]);
    assert_eq!(agent.flavor, "custom");
    assert_eq!(
        acp.sign_in,
        [SignInMethod::Terminal { argv: vec!["b".into(), "auth".into(), "login".into()], hint: String::new() }]
    );

    assert!(descriptor_for_custom(&json!({ "id": "endpoint-x", "name": "X", "command": "x" })).is_none());
    assert!(descriptor_for_custom(&json!({ "id": "custom-Bad", "name": "X", "command": "x" })).is_none());
    assert!(descriptor_for_custom(&json!("custom-x")).is_none());
}

#[test]
fn endpoints_run_in_opencode_with_a_config_and_no_secret() {
    let d = descriptor_for_endpoint(&json!({ "id": "endpoint-local", "name": "Local", "baseUrl": "http://127.0.0.1:8080/v1", "api": "openai", "model": "qwen3-coder", "runsIn": "opencode", "secretEnv": ["LOCAL_KEY"] })).unwrap();
    assert_eq!(d.binary, "opencode");
    assert_eq!(d.id, "endpoint-local");
    assert_eq!(d.display_name, "Local");
    let text = d.quirks.env.iter().find(|p| p.name == "OPENCODE_CONFIG_CONTENT").map(|p| p.value.clone()).unwrap();
    assert!(!text.contains("sk-"), "the config names the variable, never a secret value");
    let cfg: serde_json::Value = serde_json::from_str(&text).unwrap();
    assert_eq!(cfg["$schema"], "https://opencode.ai/config.json");
    assert_eq!(cfg["model"], "endpoint-local/qwen3-coder");
    // OpenCode's current config format (opencode.ai/docs/providers, checked 2026-12-21): `providers`, `package`, `settings`.
    let p = &cfg["providers"]["endpoint-local"];
    assert_eq!(p["settings"]["apiKey"], "{env:LOCAL_KEY}");
    assert_eq!(p["settings"]["baseURL"], "http://127.0.0.1:8080/v1");
    assert_eq!(p["package"], "@opencode/ai/providers/openai-compatible");
    assert_eq!(p["name"], "Local");
    assert_eq!(p["models"]["qwen3-coder"], json!({}));
}

/// `opencode` joins one background server per user, which would keep its own config; a private server reads this cell's env.
/// `opencode acp` always starts a private server and knows no such flag.
#[test]
fn endpoint_cells_run_a_private_opencode_server() {
    let d = descriptor_for_endpoint(&json!({ "id": "endpoint-local", "name": "Local", "baseUrl": "http://127.0.0.1:8080/v1", "api": "openai", "model": "m", "secretEnv": [] })).unwrap();
    assert_eq!(tui_argv(&d, &TuiLaunch::default()).unwrap(), ["opencode", "--standalone"]);
    let opencode = unimux_providers::registry().get("opencode").unwrap();
    assert_eq!(d.agent, opencode.agent);
    assert_eq!(tui_argv(opencode, &TuiLaunch::default()).unwrap(), ["opencode"], "the registry row is untouched");
}

#[test]
fn anthropic_endpoints_and_keyless_endpoints() {
    let d = descriptor_for_endpoint(&json!({ "id": "endpoint-gw", "name": "GW", "baseUrl": "https://gw.example/v1", "api": "anthropic", "model": "m", "runsIn": "opencode", "secretEnv": [] })).unwrap();
    let text = d.quirks.env.iter().find(|p| p.name == "OPENCODE_CONFIG_CONTENT").map(|p| p.value.clone()).unwrap();
    let cfg: serde_json::Value = serde_json::from_str(&text).unwrap();
    assert_eq!(cfg["providers"]["endpoint-gw"]["package"], "@opencode/ai/providers/anthropic-compatible");
    assert!(cfg["providers"]["endpoint-gw"]["settings"].get("apiKey").is_none(), "no key variable, no apiKey");
    assert!(
        descriptor_for_endpoint(
            &json!({ "id": "custom-gw", "name": "GW", "baseUrl": "https://x", "api": "openai", "model": "m", "secretEnv": [] })
        )
        .is_none()
    );
    assert!(
        descriptor_for_endpoint(
            &json!({ "id": "endpoint-gw", "name": "GW", "baseUrl": "https://x", "api": "other", "model": "m", "secretEnv": [] })
        )
        .is_none()
    );
    assert!(
        descriptor_for_endpoint(
            &json!({ "id": "endpoint-gw", "name": "GW", "baseUrl": "", "api": "openai", "model": "m", "secretEnv": [] })
        )
        .is_none()
    );
}

/// scripts/verify-cli-contract.mjs gives the installed OpenCode the config of this fixture: it has to be the one a cell gets.
#[test]
fn the_cli_contract_check_uses_the_config_of_an_endpoint_cell() {
    let fixture: serde_json::Value =
        serde_json::from_str(include_str!("../../../../test/fixtures/opencode-endpoint.json")).unwrap();
    let d = descriptor_for_endpoint(&fixture["endpoint"]).unwrap();
    let text = d.quirks.env.iter().find(|p| p.name == "OPENCODE_CONFIG_CONTENT").map(|p| p.value.clone()).unwrap();
    assert_eq!(serde_json::from_str::<serde_json::Value>(&text).unwrap(), fixture["config"]);
    assert_eq!(json!(d.tui.unwrap().args), fixture["args"]);
}
