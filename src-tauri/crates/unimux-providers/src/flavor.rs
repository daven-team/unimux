//! Per-provider argv and env rules (contract 4.4): the CLI (terminal) line, the Agent mode argv and the env a provider's
//! process gets at spawn. Pure: no I/O, no unimux dependencies.
use std::path::Path;

use crate::types::{AgentTransport, McpInjection, ProviderDescriptor};

/// How long Codex waits for one unimux MCP tool call (`unimux_agents::launch::MCP_TOOL_TIMEOUT_SEC`, kept equal).
const MCP_TOOL_TIMEOUT_SEC: u32 = 600;

/// The unimux MCP server of a cell, as the CLI line needs it. The providers crate has no unimux dependencies, so this mirrors
/// `unimux_agents::launch::McpLaunch` (plan 05 reads it).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct McpLaunch {
    pub url: String,
    /// Codex: the variable the bearer token is read from.
    pub token_env: Option<String>,
    /// Claude: the per-cell `--mcp-config` file.
    pub config_path: Option<String>,
}

/// One CLI (terminal) start of a provider.
#[derive(Debug, Clone, Copy, Default)]
pub struct TuiLaunch<'a> {
    /// The conversation to resume (used only when the descriptor has a `tui.resume` template).
    pub resume: Option<&'a str>,
    /// The model (used only when the descriptor has a `tui.modelFlag`).
    pub model: Option<&'a str>,
    /// A file with appended system instructions (used only when the descriptor has a `tui.appendPromptFlag`).
    pub append_prompt_file: Option<&'a Path>,
    /// The unimux MCP server; only `claude-mcp-config` and `codex-c` take it on the line (new providers get MCP through
    /// Agent mode only).
    pub mcp: Option<&'a McpLaunch>,
    /// unimux updates the CLI: its own auto-update is switched off (`autoUpdateOff.args`).
    pub updates_by_unimux: bool,
}

/// One Agent mode (headless) start of a provider.
#[derive(Debug, Clone, Copy)]
pub struct AgentLaunch<'a> {
    pub cwd: &'a Path,
    pub model: Option<&'a str>,
    pub resume: Option<&'a str>,
    pub extra: &'a [String],
}

/// The CLI line as argv: `[binary] + tui.args + resume + autoUpdateOff.args + MCP + [modelFlag, model] +
/// [appendPromptFlag, file]`. None when the provider has no CLI mode.
pub fn tui_argv(d: &ProviderDescriptor, launch: &TuiLaunch) -> Option<Vec<String>> {
    let tui = d.tui.as_ref()?;
    let mut argv = vec![d.binary.clone()];
    argv.extend(tui.args.iter().cloned());
    if let (Some(id), Some(template)) = (launch.resume, tui.resume.as_ref()) {
        argv.extend(template.iter().map(|a| if a == "{sessionId}" { id.to_string() } else { a.clone() }));
    }
    if launch.updates_by_unimux {
        argv.extend(d.auto_update_off.args.iter().cloned());
    }
    if let Some(mcp) = launch.mcp {
        mcp_args(d.mcp_injection, mcp, &mut argv);
    }
    if let (Some(model), Some(flag)) = (launch.model, tui.model_flag.as_ref()) {
        argv.push(flag.clone());
        argv.push(model.to_string());
    }
    if let (Some(file), Some(flag)) = (launch.append_prompt_file, tui.append_prompt_flag.as_ref()) {
        argv.push(flag.clone());
        argv.push(file.to_string_lossy().into_owned());
    }
    Some(argv)
}

/// The MCP server on the CLI line, unquoted: Claude's `--mcp-config <file>`, Codex's `-c mcp_servers.unimux.*` overrides
/// (TOML basic strings). Every other injection kind adds nothing here.
fn mcp_args(kind: McpInjection, mcp: &McpLaunch, argv: &mut Vec<String>) {
    match kind {
        McpInjection::ClaudeMcpConfig => {
            if let Some(path) = mcp.config_path.as_deref().filter(|p| !p.is_empty()) {
                argv.push("--mcp-config".into());
                argv.push(path.to_string());
            }
        }
        McpInjection::CodexC => {
            let Some(token_env) = mcp.token_env.as_deref().filter(|t| !t.is_empty()) else { return };
            for (key, value) in [("url", mcp.url.as_str()), ("bearer_token_env_var", token_env)] {
                let quoted = serde_json::to_string(value).unwrap_or_default();
                argv.push("-c".into());
                argv.push(format!("mcp_servers.unimux.{key}={quoted}"));
            }
            argv.push("-c".into());
            argv.push(format!("mcp_servers.unimux.tool_timeout_sec={MCP_TOOL_TIMEOUT_SEC}"));
        }
        McpInjection::AcpSession | McpInjection::Unsupported => {}
    }
}

/// The Agent mode argv: `[agentBinary or binary] + agent.argv` with `{cwd}` filled (`{accountHome}` stays for the caller),
/// `--model` and `--resume` for the Claude stream-json transport only, then `extra`. None when the provider has no Agent
/// mode.
pub fn agent_argv(d: &ProviderDescriptor, launch: &AgentLaunch) -> Option<Vec<String>> {
    let agent = d.agent.as_ref()?;
    let cwd = launch.cwd.to_string_lossy();
    let mut argv = vec![d.agent_binary.clone().unwrap_or_else(|| d.binary.clone())];
    argv.extend(agent.argv.iter().map(|a| a.replace("{cwd}", &cwd)));
    if agent.transport == AgentTransport::ClaudeStreamJson {
        if let Some(model) = launch.model {
            argv.push("--model".into());
            argv.push(model.to_string());
        }
        if let Some(id) = launch.resume {
            argv.push("--resume".into());
            argv.push(id.to_string());
        }
    }
    argv.extend(launch.extra.iter().cloned());
    Some(argv)
}

/// The Codex provider id unimux declares for a gateway (`openai`, `ollama` and `lmstudio` are reserved by Codex).
pub const CODEX_GATEWAY: &str = "unimux-gateway";

/// Codex reads a gateway from its config, not from the environment: `OPENAI_BASE_URL` in `env` (the last one wins) becomes
/// settings (dotted key, text) that declare and select a provider with that base URL and the key read from `OPENAI_API_KEY`
/// (keys checked 2026-12-21 in the Codex config reference). Empty without the variable, and for a value with white space,
/// quotes or backslashes: that is no URL and it would leave its TOML string.
pub fn codex_gateway_config(env: &[(String, String)]) -> Vec<(String, String)> {
    let url = env.iter().rev().find(|(name, _)| name == "OPENAI_BASE_URL").map_or("", |(_, value)| value.trim());
    if url.is_empty() || url.contains(|c: char| c.is_whitespace() || c.is_control() || matches!(c, '"' | '\'' | '\\')) {
        return Vec::new();
    }
    vec![
        ("model_provider".into(), CODEX_GATEWAY.into()),
        (format!("model_providers.{CODEX_GATEWAY}.name"), CODEX_GATEWAY.into()),
        (format!("model_providers.{CODEX_GATEWAY}.base_url"), url.into()),
        (format!("model_providers.{CODEX_GATEWAY}.env_key"), "OPENAI_API_KEY".into()),
    ]
}

/// [`codex_gateway_config`] as `-c` arguments. Every program of the user can read a command line: call it only with an `env`
/// the user keeps no part of as a secret.
pub fn codex_env_overrides(env: &[(String, String)]) -> Vec<String> {
    let settings = codex_gateway_config(env).into_iter();
    settings.flat_map(|(key, value)| ["-c".to_string(), format!("{key}=\"{value}\"")]).collect()
}

/// The env a provider's process gets: `autoUpdateOff.env` when unimux updates it, then `quirks.env`, then on Windows
/// `SHELL` = `quirks.windowsShell`. Values are raw (`%SystemRoot%` unexpanded): the caller runs `expand_placeholders`.
pub fn spawn_env(d: &ProviderDescriptor, updates_by_unimux: bool) -> Vec<(String, String)> {
    let mut env = Vec::new();
    if updates_by_unimux {
        env.extend(d.auto_update_off.env.iter().map(|p| (p.name.clone(), p.value.clone())));
    }
    env.extend(d.quirks.env.iter().map(|p| (p.name.clone(), p.value.clone())));
    if cfg!(windows)
        && let Some(shell) = &d.quirks.windows_shell
    {
        env.push(("SHELL".to_string(), shell.clone()));
    }
    env
}
