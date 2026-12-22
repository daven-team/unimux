use std::path::Path;
use unimux_providers::flavor::{AgentLaunch, McpLaunch, TuiLaunch, agent_argv, spawn_env, tui_argv};
use unimux_providers::registry;

fn tl() -> TuiLaunch<'static> {
    TuiLaunch { resume: None, model: None, append_prompt_file: None, mcp: None, updates_by_unimux: false }
}

#[test]
fn tui_argv_follows_the_descriptor() {
    let grok = registry().get("grok").unwrap();
    assert_eq!(tui_argv(grok, &tl()).unwrap(), ["grok", "--no-auto-update"]);
    let gemini = registry().get("gemini").unwrap();
    let with_model = TuiLaunch { model: Some("gemini-2.5-pro"), ..tl() };
    let argv = tui_argv(gemini, &with_model).unwrap();
    assert_eq!(&argv[argv.len() - 2..], [gemini.tui.as_ref().unwrap().model_flag.clone().unwrap(), "gemini-2.5-pro".to_string()]);
    assert!(tui_argv(registry().get("antigravity").unwrap(), &tl()).is_none());
}

#[test]
fn tui_argv_adds_resume_auto_update_off_and_the_prompt_file_in_order() {
    let opencode = registry().get("opencode").unwrap();
    let l = TuiLaunch { resume: Some("s1"), model: Some("m1"), updates_by_unimux: true, ..tl() };
    // OpenCode switches its auto-update off through env only, and its TUI command has no model flag: the model is dropped.
    assert_eq!(tui_argv(opencode, &l).unwrap(), ["opencode", "--session", "s1"]);
    // No resume template (Grok): the session id is dropped; no model flag: the model is dropped.
    let grok = registry().get("grok").unwrap();
    assert_eq!(tui_argv(grok, &l).unwrap(), ["grok", "--no-auto-update"]);
    let codex = registry().get("codex").unwrap();
    assert_eq!(
        tui_argv(codex, &TuiLaunch { resume: Some("s1"), updates_by_unimux: true, ..tl() }).unwrap(),
        ["codex", "resume", "s1", "-c", "check_for_update_on_startup=false"]
    );
    let claude = registry().get("claude").unwrap();
    let file = Path::new("p.md");
    assert_eq!(
        tui_argv(claude, &TuiLaunch { append_prompt_file: Some(file), ..tl() }).unwrap(),
        ["claude", "--append-system-prompt-file", "p.md"]
    );
    // A provider without an append flag ignores the file.
    assert_eq!(tui_argv(grok, &TuiLaunch { append_prompt_file: Some(file), ..tl() }).unwrap(), ["grok", "--no-auto-update"]);
}

#[test]
fn tui_argv_injects_mcp_only_for_claude_and_codex() {
    let mcp = McpLaunch {
        url: "http://127.0.0.1:1/mcp".into(),
        token_env: Some("UNIMUX_MCP_TOKEN".into()),
        config_path: Some("c.json".into()),
    };
    let l = TuiLaunch { mcp: Some(&mcp), ..tl() };
    assert_eq!(tui_argv(registry().get("claude").unwrap(), &l).unwrap(), ["claude", "--mcp-config", "c.json"]);
    assert_eq!(
        tui_argv(registry().get("codex").unwrap(), &l).unwrap(),
        [
            "codex",
            "-c",
            "mcp_servers.unimux.url=\"http://127.0.0.1:1/mcp\"",
            "-c",
            "mcp_servers.unimux.bearer_token_env_var=\"UNIMUX_MCP_TOKEN\"",
            "-c",
            "mcp_servers.unimux.tool_timeout_sec=600",
        ]
    );
    for id in ["opencode", "gemini", "pi", "goose"] {
        let d = registry().get(id).unwrap();
        assert_eq!(tui_argv(d, &l).unwrap(), tui_argv(d, &tl()).unwrap(), "{id}");
    }
}

#[test]
fn agent_argv_uses_the_agent_binary() {
    let m = registry().get("mistral").unwrap();
    let l = AgentLaunch { cwd: Path::new("/w"), model: None, resume: None, extra: &[] };
    assert_eq!(agent_argv(m, &l).unwrap()[0], "vibe-acp");
    let cursor = registry().get("cursor").unwrap();
    assert_eq!(agent_argv(cursor, &l).unwrap(), ["cursor-agent", "acp"]);
}

#[test]
fn agent_argv_adds_model_and_resume_only_for_claude_and_keeps_the_account_home_placeholder() {
    let extra = ["--x".to_string()];
    let l = AgentLaunch { cwd: Path::new("/w"), model: Some("opus"), resume: Some("s1"), extra: &extra };
    let claude = agent_argv(registry().get("claude").unwrap(), &l).unwrap();
    assert_eq!(&claude[claude.len() - 5..], ["--model", "opus", "--resume", "s1", "--x"]);
    assert_eq!(agent_argv(registry().get("codex").unwrap(), &l).unwrap(), ["codex", "app-server", "--x"]);
    let ag = agent_argv(registry().get("antigravity").unwrap(), &l).unwrap();
    assert_eq!(ag, ["antigravity", "acp", "--gemini-dir={accountHome}", "--app-data-dir=antigravity-acp", "--x"]);
}

#[test]
fn spawn_env_adds_auto_update_off_only_when_unimux_updates() {
    let cline = registry().get("cline").unwrap();
    let off = spawn_env(cline, true);
    assert!(off.contains(&("CLINE_NO_AUTO_UPDATE".into(), "1".into())));
    assert!(off.contains(&("CLINE_SESSION_BACKEND_MODE".into(), "local".into())));
    let on = spawn_env(cline, false);
    assert!(!on.iter().any(|(k, _)| k == "CLINE_NO_AUTO_UPDATE"));
    let claude = registry().get("claude").unwrap();
    assert!(spawn_env(claude, false).is_empty());
    assert_eq!(spawn_env(claude, true), [("DISABLE_AUTOUPDATER".to_string(), "1".to_string())]);
    let oc = spawn_env(registry().get("opencode").unwrap(), false);
    assert_eq!(oc.iter().any(|(k, _)| k == "SHELL"), cfg!(windows));
    if cfg!(windows) {
        // Raw: the caller expands the placeholder.
        assert!(oc.iter().any(|(k, v)| k == "SHELL" && v.starts_with("%SystemRoot%")));
    }
}

#[test]
fn codex_gateway_env_becomes_config_overrides() {
    let args = unimux_providers::flavor::codex_env_overrides(&[("OPENAI_BASE_URL".into(), "https://gw.example/v1".into())]);
    assert!(args.windows(2).any(|w| w[0] == "-c" && w[1] == "model_providers.unimux-gateway.base_url=\"https://gw.example/v1\""));
    assert!(unimux_providers::flavor::codex_env_overrides(&[]).is_empty());
}

#[test]
fn codex_gateway_overrides_are_complete_and_refuse_a_url_with_quotes() {
    let env = |url: &str| [("OPENAI_BASE_URL".to_string(), url.to_string())];
    assert_eq!(
        unimux_providers::flavor::codex_env_overrides(&env(" https://gw.example/v1 ")),
        [
            "-c",
            "model_provider=\"unimux-gateway\"",
            "-c",
            "model_providers.unimux-gateway.name=\"unimux-gateway\"",
            "-c",
            "model_providers.unimux-gateway.base_url=\"https://gw.example/v1\"",
            "-c",
            "model_providers.unimux-gateway.env_key=\"OPENAI_API_KEY\"",
        ]
    );
    for bad in ["", "  ", "https://a/\" & calc", "https://a/'x", "https://a b", "https://a\\b", "https://a\nb"] {
        let args = unimux_providers::flavor::codex_env_overrides(&env(bad));
        assert!(args.is_empty(), "{bad:?}: {args:?}");
    }
}
