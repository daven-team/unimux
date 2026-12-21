//! Descriptors for the user's own providers (contract 4.4): `settings.customProviders[]` items (a command of the user's, run
//! as a CLI, an ACP agent or both) and `settings.endpoints[]` items (an OpenAI or Anthropic compatible endpoint, run in
//! OpenCode with the endpoint injected per process). Both take the normalized settings items (src/shared/providers.ts
//! `normalizeCustomProviders`, `normalizeEndpoints`). Pure: no I/O.
use serde_json::{Value, json};

use crate::types::{
    AgentSpec, AgentTransport, AutoSwitch, AutoUpdateOff, EnvPair, HookKind, InstallMethod, InstallOs, InstallStep, McpInjection,
    ProviderDescriptor, Quirks, SignInMethod, TuiSpec, UpdateSpec, UpdatesBy, VersionParse,
};

/// How long a custom CLI's output must stay quiet before its cell counts as idle.
const CUSTOM_IDLE_MS: u32 = 2500;

/// The env var OpenCode reads an inline config from (merged over the user's own OpenCode config files, which stay untouched).
pub const OPENCODE_CONFIG_ENV: &str = "OPENCODE_CONFIG_CONTENT";

/// Runs the OpenCode TUI with its own server. Without it `opencode` joins the user's one background server, which read its
/// config when it started: the endpoint would be ignored, or leak into the user's other sessions. (`opencode acp` always has
/// a private server and takes no such flag.) Checked 2026-12-21 at opencode.ai/docs/cli.
const OPENCODE_PRIVATE_SERVER: &str = "--standalone";

/// `<prefix><slug>` with slug = `[a-z0-9-]{1,40}` (the custom and endpoint ids of `ProviderId::new`).
fn has_id(id: &str, prefix: &str) -> bool {
    id.strip_prefix(prefix).is_some_and(|slug| {
        (1..=40).contains(&slug.len()) && slug.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
    })
}

fn text<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty())
}

fn strings(v: &Value, key: &str) -> Vec<String> {
    v.get(key)
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(Value::as_str).map(str::to_string).collect())
        .unwrap_or_default()
}

fn env_pairs(v: &Value) -> Vec<EnvPair> {
    v.get("env")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(|p| {
                    let name = p.get("name")?.as_str()?;
                    let value = p.get("value")?.as_str()?;
                    Some(EnvPair { name: name.to_string(), value: value.to_string() })
                })
                .collect()
        })
        .unwrap_or_default()
}

/// The descriptor of a `settings.customProviders[]` item: None for a bad id or an empty command. The command is the binary;
/// modes `cli` and `both` get a CLI mode with the args, `acp` and `both` an ACP Agent mode with the same args; the login
/// command (split on white space) is a terminal sign-in, else sign-in happens outside unimux. Nothing is installed or
/// updated by unimux, and nothing beyond the CLI line is injected (no MCP, no hooks, no limits).
pub fn descriptor_for_custom(custom: &Value) -> Option<ProviderDescriptor> {
    let id = custom.get("id").and_then(Value::as_str).filter(|id| has_id(id, "custom-"))?;
    let command = text(custom, "command")?;
    let name = text(custom, "name").unwrap_or(id);
    let args = strings(custom, "args");
    let mode = custom.get("mode").and_then(Value::as_str).unwrap_or("cli");
    let (cli_mode, acp_mode) = match mode {
        "acp" => (false, true),
        "both" => (true, true),
        _ => (true, false),
    };
    let login: Vec<String> =
        text(custom, "loginCommand").map(|c| c.split_whitespace().map(str::to_string).collect()).unwrap_or_default();
    let sign_in = if login.is_empty() {
        SignInMethod::External { hint: String::new() }
    } else {
        SignInMethod::Terminal { argv: login, hint: String::new() }
    };
    Some(ProviderDescriptor {
        id: id.to_string(),
        display_name: name.to_string(),
        cli_name: command.to_string(),
        binary: command.to_string(),
        agent_binary: None,
        binary_traps: Vec::new(),
        windows_fallbacks: Vec::new(),
        mac_fallbacks: Vec::new(),
        version_args: vec!["--version".to_string()],
        version_parse: VersionParse::SemverFirst,
        tui: cli_mode.then(|| TuiSpec {
            args: args.clone(),
            resume: None,
            session_id_flag: None,
            model_flag: None,
            append_prompt_flag: None,
            idle_ms: CUSTOM_IDLE_MS,
        }),
        agent: acp_mode.then(|| AgentSpec {
            transport: AgentTransport::Acp,
            argv: args.clone(),
            flavor: "custom".to_string(),
            min_version: None,
        }),
        sign_in: vec![sign_in],
        sign_out: None,
        status_probe: None,
        account_home_env: None,
        auto_switch: AutoSwitch::Never,
        auto_update_off: AutoUpdateOff { env: Vec::new(), args: Vec::new() },
        install: vec![InstallStep {
            method: InstallMethod::Manual,
            os: InstallOs::Any,
            command: String::new(),
            needs: None,
            source_url: String::new(),
            verified_at: String::new(),
        }],
        update: UpdateSpec { command: None, reinstall: false, version_source: "none".to_string() },
        mcp_injection: McpInjection::Unsupported,
        instruction_file: None,
        skill_folders: Vec::new(),
        hooks: HookKind::Unsupported,
        limits: "none".to_string(),
        reports_cost: false,
        redistributable: false,
        default_enabled: false,
        updates_by_default: UpdatesBy::Cli,
        quirks: Quirks { env: env_pairs(custom), windows_shell: None },
        docs_url: String::new(),
        notes: String::new(),
    })
}

/// The OpenCode package that speaks the endpoint's API.
fn opencode_package(api: &str) -> &'static str {
    match api {
        "anthropic" => "@opencode/ai/providers/anthropic-compatible",
        _ => "@opencode/ai/providers/openai-compatible",
    }
}

/// The inline OpenCode config of an endpoint: one provider under the endpoint's id with its base URL and model, the API key
/// read by OpenCode from the env var the endpoint names (`{env:NAME}`; the value stays in the vault and reaches the process as
/// that variable, never in this text), and the endpoint's model as the default. Key names follow OpenCode's current config
/// format (opencode.ai/docs/providers and /docs/config, checked 2026-12-21: `providers`, `package`, `settings`).
fn opencode_config(id: &str, name: &str, base_url: &str, api: &str, model: &str, key_env: Option<&str>) -> String {
    let mut settings = json!({ "baseURL": base_url });
    if let Some(env) = key_env {
        settings["apiKey"] = Value::from(format!("{{env:{env}}}"));
    }
    let mut models = serde_json::Map::new();
    models.insert(model.to_string(), json!({}));
    let mut provider = serde_json::Map::new();
    provider.insert(
        id.to_string(),
        json!({ "name": name, "package": opencode_package(api), "settings": settings, "models": Value::Object(models) }),
    );
    json!({
        "$schema": "https://opencode.ai/config.json",
        "providers": Value::Object(provider),
        "model": format!("{id}/{model}"),
    })
    .to_string()
}

/// The descriptor of a `settings.endpoints[]` item: the registry's OpenCode descriptor under the endpoint's id and name, with
/// `OPENCODE_CONFIG_CONTENT` (the endpoint as an OpenCode provider and default model) added to its env and a private server for
/// its CLI mode. None for a bad id, an
/// unknown API, a missing base URL or model.
pub fn descriptor_for_endpoint(endpoint: &Value) -> Option<ProviderDescriptor> {
    let id = endpoint.get("id").and_then(Value::as_str).filter(|id| has_id(id, "endpoint-"))?;
    let base_url = text(endpoint, "baseUrl")?;
    let model = text(endpoint, "model")?;
    let api = endpoint.get("api").and_then(Value::as_str).filter(|a| matches!(*a, "openai" | "anthropic"))?;
    let name = text(endpoint, "name").unwrap_or(id);
    let key_env = endpoint.get("secretEnv").and_then(Value::as_array).and_then(|a| a.first()).and_then(Value::as_str);
    let mut d = crate::registry().get("opencode")?.clone();
    d.id = id.to_string();
    d.display_name = name.to_string();
    if let Some(tui) = d.tui.as_mut() {
        tui.args.push(OPENCODE_PRIVATE_SERVER.to_string());
    }
    d.quirks.env.retain(|p| p.name != OPENCODE_CONFIG_ENV);
    d.quirks
        .env
        .push(EnvPair { name: OPENCODE_CONFIG_ENV.to_string(), value: opencode_config(id, name, base_url, api, model, key_env) });
    Some(d)
}
