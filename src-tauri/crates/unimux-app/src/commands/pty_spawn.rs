//! `cell:spawn` (P4; port of index.ts `spawnRequest` / `spawnRequestUnsafe`): starts a cell's terminal and, for an agent
//! profile, types its launch line into the shell.
//!
//! In order, as 1.1.4 does it:
//! 1. a fatal pty service refuses at once; the cell's kill count is taken before the first await (a kill while the folder or
//!    the CLI is being checked must not be undone by this spawn);
//! 2. the startup gates (W7: the hook and MCP servers listen and the cell files were pruned; a Claude cell also waits for the
//!    account recovery), the folder check (4 s), the CLI decision (H3, at most 7 s; only a definite "missing" refuses, unless
//!    the user chose "start anyway");
//! 3. the environment: `cleanEnv(process.env)` + MC_CELL_ID with the registry PATH and the detected CLI's folder (H3), the
//!    claude version the cell's PATH really starts (2 s) and its hook form / settings file (H2);
//! 4. a resume of a Claude conversation whose transcript is missing starts a new conversation with the same id; role cells
//!    get the startup / resume task prompt (the handed-over tasks count as delivered at startup), written to
//!    `prompts/<cell>-<seq36>.txt`;
//!    1.3.0: a resume takes the conversation for the cell (`AppContext::ownership`) and is refused while a chat thread holds
//!    it;
//! 5. Claude cells bypass the proxy for 127.0.0.1; cells with a role or without
//!    one get their MCP access (a 0600 config file for Claude, the token variable for Codex;
//!    otherwise the cell's MCP access ends), 1.3.0: Claude and Codex cells the user's own MCP servers with or without it
//!    (their secrets as variables only), Codex its notify hook, a coordinator its delegation rules (unless the user's
//!    Codex config sets its own developer_instructions), cells with unimux's MCP the exit URL of the reset tail;
//! 6. the bookkeeping (verifiedCodex, automation status `starting`, alive, the prompt file queue) and the spawn through
//!    the pty service; mark `first-spawn`. 1.2.0, Windows: the agent CLI starts as the terminal's own process with the
//!    arguments of the launch line and the shell follows it in the same terminal (no shell idles under every agent); the
//!    typed line stays where that is not certain (unimux-agents launch::direct) and with MC_AGENT_VIA_SHELL=1.
//!
//! 1.3.0 (Task CL-1b): the launch plan (`pty_provider::launch_plan`) picks the path first. Claude and Codex keep theirs
//! (Claude only gains `DISABLE_AUTOUPDATER=1` when the user lets unimux update it). Every agent cell gets the environment the
//! user gave its provider, secrets included (`ProviderService::spawn_env_telling`, Task PR-3c); a Codex gateway also needs `-c`
//! overrides. A version on the blocklist still starts and the answer names the reason (`versionBlocked`). Another enabled provider gets its own
//! detection, its registry env, no MCP and no hook files, and its startup prompt goes through the prompt queue
//! (`promptViaQueue`). An unavailable provider (unknown id, turned off, the feature off) starts the plain shell and the
//! answer names it (`providerUnavailable`).
//!
//! 1.3.0 (AD-1.5): a cell with a catalog agent (`agentRef`) starts its CLI with the agent's instructions: Claude and Codex on
//! their line, another provider through its flag for a prompt file, else before the startup prompt in the prompt queue
//! (`queuedPrompt`). Where the line is typed, the shell reads it from a file. An agent that cannot be read or whose
//! instructions are too long starts nothing: it never runs without them unnoticed. What it is told about its skills comes
//! after them; where that makes the text too long it is left out and the user hears so.
//!
//! A failure anywhere answers `{ok: false, error}` with the translated "Nie udało się uruchomić terminala: {error}" (the
//! cell shows it), never a rejected call that leaves the cell blank with an MCP token issued.
//!
//! Safety: the cell id names files (hooks, prompts, MCP config), so only `[A-Za-z0-9_-]{1,64}` ids are accepted; a session
//! id that is not a plain id is dropped (it is typed into the shell); the model is checked by the launch builder; prompts
//! reach the shell through a file (cmd: inline in double quotes with the quotes replaced, as in 1.1.4).

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use serde_json::{Value, json};
use unimux_agents::cli::status::{CliSource, CliState, CliStatus, cli_for_profile, spawn_decision};
use unimux_agents::cli::{CliId, GetOptions};
use unimux_agents::hooks::claude::bypass_proxy_for_hooks;
use unimux_agents::hooks::route::find_cell;
use unimux_agents::launch::mcp_config::prepare_cell_mcp_full;
use unimux_agents::launch::{self, LaunchOptions, Profile, PromptFile, Shell, team, user_mcp};
use unimux_chat::notices::SKILLS_BESIDE_CODEX;
use unimux_chat::{SessionClaims, SessionOwner};
use unimux_core::features::FeatureId;
use unimux_core::i18n::translate;
use unimux_core::utf16::js_trim;
use unimux_ipc::RouterBuilder;
use unimux_mcp::catalog::McpClientKind;
use unimux_mcp::service::model::{Stand, stand_of};
use unimux_providers::types::McpInjection;
use unimux_providers::{ProviderDescriptor, ProviderId};
use unimux_pty::manager::{AgentLaunch, SpawnRequest};
use unimux_pty::shell::{Platform, ShellKind, resolve_shell};
use unimux_state::normalize::js::truthy;

use super::pty_provider::{self, ProviderLaunch};
use super::{end_cell_mcp, host, service};
use crate::context::AppContext;
use crate::hooks::PLATFORM;
use crate::providers::{ProviderService, cli_block_warning, set_env};

/// How long a spawn waits for its CLI's detection (index.ts `CLI_WAIT_MS`).
pub const CLI_WAIT_MS: u64 = 7000;
/// How long `versionFor` waits for `claude --version` of the cell's PATH.
const VERSION_WAIT_MS: u64 = 2000;
/// `pathExists` (src/main/fsProbe.ts `EXISTS_TIMEOUT_MS`).
const EXISTS_TIMEOUT: Duration = Duration::from_millis(4000);
/// The longest prompt of a cell's prompt queue, in UTF-16 units (src/shared/promptQueue.ts `QUEUE_MAX_TEXT`): it cuts longer ones.
const QUEUE_MAX_TEXT: usize = 20_000;

/// The request of `window.mc.spawnCell` (`SpawnCellRequest` of src/preload/api.d.ts).
#[derive(Debug, Clone)]
struct SpawnCell {
    force: bool,
    cell: String,
    cwd: String,
    cols: u16,
    rows: u16,
    /// The profile as the renderer sent it (`cli`, `args`).
    profile: Profile,
    resume: bool,
    session_id: Option<String>,
    session_confirmed: bool,
    startup_prompt: Option<String>,
    resume_with_tasks: bool,
    agent_ref: Option<String>,
    /// unimux starts the cell, not the user.
    by_itself: bool,
}

/// A cell id that can name a file: `[A-Za-z0-9_-]{1,64}` (the cell file cleanup knows only these).
pub fn is_cell_id(id: &str) -> bool {
    (1..=64).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

/// A session id that may be typed into the shell (Claude and Codex use UUIDs): `[A-Za-z0-9][A-Za-z0-9._-]{0,127}`.
pub fn is_plain_session_id(id: &str) -> bool {
    let b = id.as_bytes();
    !b.is_empty()
        && b.len() <= 128
        && b[0].is_ascii_alphanumeric()
        && b[1..].iter().all(|c| c.is_ascii_alphanumeric() || matches!(c, b'.' | b'_' | b'-'))
}

/// A terminal size (`Math.max(2, cols)` / `Math.max(1, rows)`; anything that is no number gives 80 x 24).
fn size(v: &Value, min: u16, fallback: u16) -> u16 {
    match v.as_f64() {
        Some(n) if n.is_finite() => n.clamp(f64::from(min), f64::from(u16::MAX)) as u16,
        _ => fallback,
    }
}

fn parse_request(v: &Value) -> Option<SpawnCell> {
    let s = |k: &str| v.get(k).and_then(Value::as_str);
    let cell = s("cellId").filter(|c| is_cell_id(c))?.to_string();
    let profile = v.get("profile").filter(|p| p.is_object())?;
    Some(SpawnCell {
        force: v.get("force") == Some(&Value::Bool(true)),
        cell,
        cwd: s("cwd").unwrap_or("").to_string(),
        cols: size(v.get("cols").unwrap_or(&Value::Null), 2, 80),
        rows: size(v.get("rows").unwrap_or(&Value::Null), 1, 24),
        profile: launch::json::profile(profile),
        resume: s("mode") == Some("resume"),
        session_id: s("sessionId").filter(|id| is_plain_session_id(id)).map(str::to_string),
        session_confirmed: v.get("sessionConfirmed") == Some(&Value::Bool(true)),
        startup_prompt: s("startupPrompt").map(str::to_string),
        resume_with_tasks: v.get("resumeWithTasks") == Some(&Value::Bool(true)),
        agent_ref: s("agentRef").map(str::to_string),
        by_itself: v.get("byItself") == Some(&Value::Bool(true)),
    })
}

/// The shell of Settings > Terminal (the platform's default when the state has none).
fn settings_shell(state: &Value) -> &str {
    match state.pointer("/settings/shell").and_then(Value::as_str) {
        Some(s) if ShellKind::parse(s).is_some() => s,
        _ if cfg!(windows) => "pwsh",
        _ if cfg!(target_os = "macos") => "zsh",
        _ => "bash",
    }
}

/// `cleanEnv(process.env)` with MC_CELL_ID appended (index.ts `{ ...cleanEnv(process.env), MC_CELL_ID }`).
fn base_env(cell: &str) -> Vec<(String, String)> {
    let own: Vec<(String, String)> =
        std::env::vars_os().map(|(k, v)| (k.to_string_lossy().into_owned(), v.to_string_lossy().into_owned())).collect();
    let mut env = unimux_agents::cli::status::clean_env(&own);
    env.push(("MC_CELL_ID".into(), cell.to_string()));
    env
}

/// `env.CODEX_HOME || <home>/.codex`: whether the user's Codex config sets its own top-level developer_instructions.
fn user_codex_instructions(env: &[(String, String)]) -> bool {
    let codex_home = env
        .iter()
        .find(|(k, _)| k == "CODEX_HOME")
        .map(|(_, v)| v.as_str())
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| unimux_core::home::home_dir().join(".codex"));
    std::fs::read_to_string(codex_home.join("config.toml")).is_ok_and(|t| launch::codex_config_sets_instructions(&t))
}

/// The agent CLI started without a shell (launch::direct), or None for the launch line: also when the detector found the CLI
/// only through the user's PowerShell profile (an alias or a PATH the profile builds: only the shell can run it).
fn direct_agent(
    profile: &Profile,
    opts: &LaunchOptions,
    env: &[(String, String)],
    cwd: &str,
    detected: Option<&CliStatus>,
) -> Option<AgentLaunch> {
    if only_shell_finds(detected) {
        return None;
    }
    let direct = launch::direct::direct_launch_found(profile, opts, env, std::path::Path::new(cwd), found_path(detected))?;
    Some(AgentLaunch {
        file: direct.file,
        cmdline: direct.cmdline,
        exit_url: opts.exit_url.clone().filter(|u| launch::is_exit_url(u)),
    })
}

fn only_shell_finds(detected: Option<&CliStatus>) -> bool {
    detected.is_some_and(|s| s.state == CliState::Found && s.source == Some(CliSource::Shell))
}

/// The batch file that a cell with PowerShell starts for its CLI, when there is no more than that: it takes texts of one line only.
fn batch_file_alone(
    profile: &Profile,
    descriptor: Option<&ProviderDescriptor>,
    shell: Shell,
    env: &[(String, String)],
    cwd: &str,
    detected: Option<&CliStatus>,
) -> Option<PathBuf> {
    if !cfg!(windows) || profile.cli == "shell" {
        return None;
    }
    let opts = LaunchOptions { shell, descriptor: descriptor.cloned(), ..Default::default() };
    let by_shell = only_shell_finds(detected);
    launch::direct::batch_file_alone(profile, &opts, env, Path::new(cwd), found_path(detected), by_shell)
}

/// A provider beyond Claude and Codex prefers the path its detection found (Claude and Codex ignore it, as in 1.2.8).
fn found_path(detected: Option<&CliStatus>) -> Option<&Path> {
    detected.filter(|s| s.state == CliState::Found).and_then(|s| s.path.as_deref()).map(Path::new)
}

/// Takes the conversation a cell resumes for the cell; the error is the chat thread that holds it. Two cells may resume one
/// conversation (as in 1.2.8) and then hold it together.
fn claim_for_spawn(claims: &dyn SessionClaims, cell: &str, resume: bool, session: Option<&str>) -> Result<(), SessionOwner> {
    let Some(session) = session.filter(|_| resume) else { return Ok(()) };
    claims.claim(session, SessionOwner::Cell(cell.to_string()))
}

/// The shell the launch line is written for: without PowerShell 7 a cell set to it runs Windows PowerShell, which passes
/// quotes on in its own way.
fn line_shell(kind: ShellKind, env: &[(String, String)]) -> Shell {
    let file = resolve_shell(kind, env, Platform::current()).file;
    if kind == ShellKind::Pwsh && file.to_ascii_lowercase().ends_with("powershell.exe") {
        return Shell::Powershell;
    }
    Shell::parse(kind.as_str()).unwrap_or_default()
}

/// The id of the project whose grid holds the cell.
fn project_of<'a>(state: &'a Value, cell: &str) -> &'a str {
    let list = |v: &'a Value, key: &str| v.get(key).and_then(Value::as_array).into_iter().flatten();
    let holds = |p: &'a Value| list(p, "tabs").any(|t| list(t, "cells").any(|c| c["id"] == cell));
    list(state, "projects").find(|p| holds(p)).and_then(|p| p["id"].as_str()).unwrap_or("")
}

/// What the catalog agent of a cell gives its CLI.
#[derive(Default)]
struct CatalogAgent {
    /// The instructions, with what there is about the skills.
    told: String,
    /// The instructions alone; they are never left out.
    instructions: String,
    /// It uses only its own MCP servers.
    strict_mcp: bool,
}

impl CatalogAgent {
    /// Without the list of the skills, because with it the text is too long for the cell; false when it has none.
    fn drop_skills(&mut self, ctx: &AppContext, cell: &str) -> bool {
        self.leave_out_skills(ctx, cell, SKILLS_LEFT_OUT)
    }

    /// Without the list of the skills; the cell shows `why`. False when it has none.
    fn leave_out_skills(&mut self, ctx: &AppContext, cell: &str, why: &str) -> bool {
        if self.told == self.instructions {
            return false;
        }
        self.told.clone_from(&self.instructions);
        ctx.cell_notice(Some(cell), &tr(ctx, why, &[]));
        true
    }

    fn has_own_instructions(&self) -> bool {
        !js_trim(&self.instructions).is_empty()
    }

    /// For a Codex cell. Only what the user wrote for the agent replaces the `developer_instructions` of the user's own config:
    /// the list of the skills stands behind them, or is left out where they cannot come along.
    fn keep_codex_config(&mut self, ctx: &AppContext, cell: &str, env: &[(String, String)], cwd: &str, shell: Shell) {
        if self.has_own_instructions() || js_trim(&self.told).is_empty() {
            return;
        }
        match launch::beside_codex_instructions(&self.told, env, Path::new(cwd)) {
            // cmd takes plain words only: the user's text would change.
            Some(told) if told != self.told && shell == Shell::Cmd => {
                self.leave_out_skills(ctx, cell, SKILLS_BESIDE_CODEX);
            }
            Some(told) => {
                self.told = told;
                if self.told.chars().count() > launch::AGENT_INSTRUCTIONS_MAX {
                    self.drop_skills(ctx, cell);
                }
            }
            None => {
                self.leave_out_skills(ctx, cell, SKILLS_BESIDE_CODEX);
            }
        }
    }

    /// The first prompt for the queue of a cell whose CLI takes no instructions of its own, if any. The skills alone are none:
    /// it would be a turn that nobody asked for. The error is what the cell shows.
    fn queued_prompt(&mut self, ctx: &AppContext, cell: &str, startup: Option<&str>) -> Result<Option<String>, String> {
        let has_startup = startup.is_some_and(|t| !js_trim(t).is_empty());
        if !self.has_own_instructions() && !has_startup {
            self.leave_out_skills(ctx, cell, SKILLS_NEED_A_PROMPT);
        }
        let queued = |told: &str| (!js_trim(told).is_empty()).then(|| prompt_with_instructions(told, startup));
        let too_long = |prompt: &Option<String>| prompt.as_ref().is_some_and(|t| t.encode_utf16().count() > QUEUE_MAX_TEXT);
        let mut prompt = queued(&self.told);
        if too_long(&prompt) && self.drop_skills(ctx, cell) {
            prompt = queued(&self.told);
        }
        if too_long(&prompt) { Err(too_long_here(ctx, "20 000")) } else { Ok(prompt) }
    }
}

const SKILLS_LEFT_OUT: &str =
    "Agent nie dostał listy swoich umiejętności, bo razem z instrukcjami jest za długa dla tej komórki.";
/// A CLI without a flag for instructions hears of the skills only in a prompt.
const SKILLS_NEED_A_PROMPT: &str = "Agent nie dostał listy swoich umiejętności: ten dostawca dostaje ją w komórce tylko razem z instrukcjami agenta albo pierwszym promptem.";

/// The error is what the cell shows.
async fn agent_launch(ctx: &Arc<AppContext>, cell: &str, agent_ref: &str) -> Result<CatalogAgent, String> {
    let project = project_of(&ctx.state.get(), cell).to_string();
    let read = {
        let (ctx, agent_ref) = (ctx.clone(), agent_ref.to_string());
        move || crate::catalog_wiring::launch_spec(&ctx, &agent_ref, &project)
    };
    let Some(spec) = tauri::async_runtime::spawn_blocking(read).await.ok().flatten() else {
        let name = crate::catalog_wiring::name_of_agent(ctx, agent_ref);
        return Err(tr(ctx, "Nie można uruchomić agenta {name}: jego pliku nie ma albo jest nieprawidłowy.", &[("name", &name)]));
    };
    if spec.instructions.chars().count() > launch::AGENT_INSTRUCTIONS_MAX {
        return Err(tr(ctx, launch::AGENT_INSTRUCTIONS_TOO_LONG, &[]));
    }
    let mut given = CatalogAgent { told: spec.told(), instructions: spec.instructions, strict_mcp: spec.strict_mcp };
    if given.told.chars().count() > launch::AGENT_INSTRUCTIONS_MAX {
        given.drop_skills(ctx, cell);
    }
    Ok(given)
}

/// The first prompt of a CLI that takes no instructions of its own: the agent's, then the startup prompt after a blank line.
fn prompt_with_instructions(instructions: &str, prompt: Option<&str>) -> String {
    let parts = [Some(instructions), prompt].into_iter().flatten().map(str::trim).filter(|t| !t.is_empty());
    parts.collect::<Vec<_>>().join("\n\n")
}

/// Whether the start fails because `line`, typed into the shell, is too long: cmd takes only so much of it, and Windows only so
/// much of what PowerShell makes of it.
fn over_line(profile: &Profile, opts: &LaunchOptions, line: &str) -> bool {
    match opts.shell {
        Shell::Cmd => line.encode_utf16().count() > launch::direct::MAX_CMD_LINE,
        Shell::Pwsh | Shell::Powershell => cfg!(windows) && launch::direct::args_len(profile, opts) > launch::direct::MAX_LINE,
        Shell::Zsh | Shell::Bash => false,
    }
}

/// The instructions fit a CLI cell, but not the way this one takes them.
fn too_long_here(ctx: &AppContext, max: &str) -> String {
    tr(ctx, "Instrukcje agenta są za długie dla tej komórki (najwyżej {max} znaków).", &[("max", max)])
}

fn tr(ctx: &AppContext, key: &str, params: &[(&str, &str)]) -> String {
    translate(&crate::lifecycle::language(ctx), key, params)
}

pub fn register(r: &mut RouterBuilder, ctx: &Arc<AppContext>) {
    let c = Arc::downgrade(ctx);
    r.invoke("cell:spawn", move |call| {
        let c = c.clone();
        async move {
            let Some(ctx) = c.upgrade() else { return Ok(json!({ "ok": false, "error": "invalid request" })) };
            Ok(spawn_cell(&ctx, call.arg(0)).await)
        }
    });
}

/// `spawnRequest`: the answer of `cell:spawn` for one request.
pub async fn spawn_cell(ctx: &Arc<AppContext>, request: &Value) -> Value {
    let Some(req) = parse_request(request) else { return json!({ "ok": false, "error": "invalid request" }) };
    match spawn_unsafe(ctx, &req).await {
        Ok(answer) => answer,
        Err(message) => {
            ctx.crash.warn(&format!("spawn of a cell failed: {message}"));
            host().spawn_refused(ctx, &req.cell);
            json!({ "ok": false, "error": tr(ctx, "Nie udało się uruchomić terminala: {error}", &[("error", &message)]) })
        }
    }
}

/// Which variant of the unimux tool list the cell's agent reads: another provider's follows how its CLI takes MCP servers.
fn mcp_client(plan: &ProviderLaunch) -> McpClientKind {
    match plan {
        ProviderLaunch::Claude => McpClientKind::Claude,
        ProviderLaunch::Codex => McpClientKind::Codex,
        ProviderLaunch::Provider { descriptor, .. } => match descriptor.mcp_injection {
            McpInjection::ClaudeMcpConfig => McpClientKind::Claude,
            McpInjection::CodexC => McpClientKind::Codex,
            McpInjection::AcpSession | McpInjection::Unsupported => McpClientKind::Acp,
        },
        ProviderLaunch::Shell | ProviderLaunch::Unavailable { .. } => McpClientKind::Acp,
    }
}

/// The user's MCP servers whose scope matches the project, agent definition and profile of the cell. `taken` are the
/// variables its provider's settings set.
async fn user_servers(
    ctx: &Arc<AppContext>,
    cell: &str,
    client: McpClientKind,
    taken: Vec<String>,
) -> Result<Vec<user_mcp::ResolvedMcpServer>, String> {
    let (ctx, cell) = (ctx.clone(), cell.to_string());
    let read = move || {
        let state = ctx.state.get();
        let id = cell;
        let Some((project, _, cell)) = unimux_mcp::automation::find_cell(&state, &id) else { return Vec::new() };
        if truthy(cell.get("ssh")) {
            return Vec::new();
        }
        let text = |of: &Value, key: &str| of.get(key).and_then(Value::as_str).map(str::to_string);
        let (project, agent, profile) = (text(project, "id"), text(cell, "agentRef"), text(cell, "profileId"));
        crate::mcp_servers::for_session(
            &ctx,
            project.as_deref(),
            agent.as_deref(),
            profile.as_deref(),
            client,
            &taken,
            Some(id.as_str()),
        )
    };
    tauri::async_runtime::spawn_blocking(read).await.map_err(|e| e.to_string())
}

/// What the user gave the provider of the cell that starts now: its environment, and the arguments for its command line.
/// `d`: the descriptor its command line is made from, when that one follows the version found.
pub(crate) async fn start_vars(
    ctx: &Arc<AppContext>,
    id: &ProviderId,
    cell: &str,
    d: Option<&ProviderDescriptor>,
) -> Result<(Vec<(String, String)>, Vec<String>), String> {
    let (c, id, cell, d) = (ctx.clone(), id.clone(), cell.to_string(), d.cloned());
    let read = move || {
        let service = ProviderService::get(&c);
        (service.spawn_env_telling(&c, &id, Some(&cell), d), service.extra_args(&id))
    };
    tauri::async_runtime::spawn_blocking(read).await.map_err(|e| e.to_string())
}

/// Nothing started, and the cell keeps its first prompt for the user's start.
fn stopped_before() -> Value {
    json!({ "ok": true, "stopped": true })
}

async fn spawn_unsafe(ctx: &Arc<AppContext>, req: &SpawnCell) -> Result<Value, String> {
    let fatal = || json!({ "ok": false, "error": tr(ctx, "Proces terminali nie działa. Uruchom aplikację ponownie.", &[]) });
    if service().is_fatal() {
        return Ok(fatal());
    }
    let cell = req.cell.as_str();
    let plan = pty_provider::launch_plan(&ctx.state.get(), req.profile.cli.as_str(), ctx.features.on(FeatureId::Providers));
    // An unavailable provider starts the cell's plain shell (1.2.8 does that for an id it does not know).
    let shell_profile = Profile { cli: "shell".into(), args: String::new() };
    let profile = if matches!(plan, ProviderLaunch::Unavailable { .. }) { &shell_profile } else { &req.profile };
    let profile_cli = profile.cli.as_str();
    let is_claude = matches!(plan, ProviderLaunch::Claude);
    let is_codex = matches!(plan, ProviderLaunch::Codex);
    // Taken before the first await: a kill while the folder or the CLI is being checked must not be undone by this spawn.
    let kills_before = host().kill_count(cell);
    // "Stop all agents" came before the terminal of a cell that an agent made: only the user starts it now.
    let held_back = || crate::commands::mcp::automation().is_some_and(|team| team.is_held_back(cell));
    if req.by_itself && held_back() {
        return Ok(stopped_before());
    }
    // No agent starts before the hook and MCP servers have their ports, nor a Claude cell before the account recovery.
    let startup_prompt = if req.resume { None } else { req.startup_prompt.as_deref() };
    ctx.cells.gates.before_spawn(profile_cli, startup_prompt).await;
    if !unimux_git::path_exists(&req.cwd, EXISTS_TIMEOUT).await {
        return Ok(json!({ "ok": false, "error": tr(ctx, "Folder nie istnieje: {path}", &[("path", &req.cwd)]) }));
    }
    // What the cell shows when its agent cannot start; nothing runs then.
    let refused = |error: String| {
        host().spawn_refused(ctx, cell);
        json!({ "ok": false, "error": error })
    };
    let detector = crate::commands::agents::cli_detector(ctx);
    let cli: Option<CliId> = cli_for_profile(profile_cli);
    // `force`: the user chose "start anyway" on the install card (the detection may be wrong, e.g. an alias).
    if let Some(id) = cli
        && !req.force
    {
        // A definite "not installed" never spawns a shell that would only print "command not found"; unknown fails open.
        let status = detector.get(id, GetOptions { wait_ms: CLI_WAIT_MS, force: false }).await;
        if spawn_decision(profile_cli, Some(&status)).is_err() {
            host().spawn_refused(ctx, cell);
            return Ok(json!({
                "ok": false,
                "error": tr(ctx, "{name} nie jest zainstalowany", &[("name", id.name())]),
                "cliMissing": id,
                "cliStatus": serde_json::to_value(&status).unwrap_or(Value::Null),
            }));
        }
    }
    // The same rule for every other provider: only a definite "missing" refuses.
    let (plan, unknown_version) = match pty_provider::look_for_program(ctx, plan, req.force).await {
        Ok(found) => found,
        Err((name, status)) => {
            host().spawn_refused(ctx, cell);
            return Ok(json!({
                "ok": false,
                "error": tr(ctx, "{name} nie jest zainstalowany", &[("name", &name)]),
                "cliMissing": status.cli,
                "cliStatus": serde_json::to_value(&status).unwrap_or(Value::Null),
            }));
        }
    };
    let provider = match &plan {
        ProviderLaunch::Provider { id, descriptor, updates_by_unimux } => Some((id, &**descriptor, *updates_by_unimux)),
        _ => None,
    };
    // The account of its group takes over before the CLI reads who is signed in.
    if is_claude || is_codex {
        let provider = if is_claude { ProviderId::CLAUDE } else { ProviderId::CODEX };
        if let Err(no) = crate::account_groups::start_cell(ctx, cell, provider).await {
            let params: Vec<_> = no.params.iter().map(|(name, value)| (*name, value.as_str())).collect();
            return Ok(refused(tr(ctx, no.key, &params)));
        }
    }
    let mut base = match provider {
        Some((id, ..)) => detector.apply_env_for(base_env(cell), Some(id)).await,
        None => detector.apply_env(base_env(cell), cli).await,
    };
    // The version of the claude this cell's PATH really starts (an older install earlier on the PATH must not get http hooks).
    let claude_version = if is_claude { detector.version_for(CliId::Claude, &base, VERSION_WAIT_MS).await } else { None };
    // What the user gave the provider (its settings and secrets). The secrets are decrypted off the async threads.
    let agent = match &plan {
        ProviderLaunch::Claude => ProviderId::new(ProviderId::CLAUDE),
        ProviderLaunch::Codex => ProviderId::new(ProviderId::CODEX),
        ProviderLaunch::Provider { id, .. } => Some(id.clone()),
        ProviderLaunch::Shell | ProviderLaunch::Unavailable { .. } => None,
    };
    let mut extra_args = Vec::new();
    let mut version_blocked = None;
    let mut taken = Vec::new();
    if let Some(id) = agent {
        let service = ProviderService::get(ctx);
        service.refresh_blocklist();
        let version = claude_version.clone().or_else(|| service.version(&id));
        version_blocked = cli_block_warning(id.as_str(), version.as_deref(), &service.blocklist())
            .map(|entry| json!({ "version": version, "reason": entry.reason }));
        let (env, args) = start_vars(ctx, &id, cell, provider.map(|(_, d, _)| d)).await?;
        extra_args = args;
        for (name, value) in env {
            // The cell's own id is unimux's: the hooks find the cell by it.
            if !name.eq_ignore_ascii_case("MC_CELL_ID") {
                taken.push(name.clone());
                set_env(&mut base, name, value);
            }
        }
    }
    let mut given = match req.agent_ref.as_deref().filter(|_| profile_cli != "shell") {
        Some(agent_ref) => match agent_launch(ctx, cell, agent_ref).await {
            Ok(launch) => launch,
            Err(error) => return Ok(refused(error)),
        },
        None => CatalogAgent::default(),
    };
    // The user's own MCP servers for the cell; their secrets are decrypted off the async threads too.
    let user_servers = match (is_claude, is_codex) {
        (true, _) => user_servers(ctx, cell, McpClientKind::Claude, taken).await?,
        (_, true) => {
            let servers = user_servers(ctx, cell, McpClientKind::Codex, taken).await?;
            user_mcp::beside_codex_config(servers, &base, Path::new(&req.cwd))
        }
        _ => Vec::new(),
    };
    // From here to the terminal without an await: the token, the files and the terminal of the cell come from one start.
    let turn = host().start_turn(cell);
    let _turn = turn.lock();
    // The cell was closed or stopped while this start got ready or waited for its turn.
    let killed =
        || (host().kill_count(cell) != kills_before).then(|| if held_back() { stopped_before() } else { json!({ "ok": true }) });
    if let Some(answer) = killed() {
        return Ok(answer);
    }
    let settings_path = if is_claude {
        let path = ctx.hooks.claude_spawn(cell, claude_version.as_deref(), &base, &req.cwd).map_err(|e| e.to_string())?;
        Some(path.to_string_lossy().into_owned())
    } else {
        ctx.hooks.other_spawn(cell);
        None
    };

    let mut resume = req.resume;
    // Claude only writes a transcript after the first prompt: resuming an unused id would fail, so start a new
    // conversation that keeps the same id instead.
    if resume
        && is_claude
        && let Some(id) = &req.session_id
    {
        let file = unimux_core::home::home_dir()
            .join(".claude")
            .join("projects")
            .join(unimux_agents::sessions::claude_project_dir_name(&req.cwd))
            .join(format!("{id}.jsonl"));
        if !file.exists() {
            resume = false;
        }
    }
    if resume && req.session_id.is_none() {
        resume = false;
    }
    // What the cell ran before gives way to this start. Asked with `req.resume`: also an unused conversation keeps its id.
    ctx.ownership.release_cell(cell);
    if claim_for_spawn(ctx.ownership.as_ref(), cell, req.resume, req.session_id.as_deref()).is_err() {
        host().spawn_refused(ctx, cell);
        let error =
            tr(ctx, "Ta rozmowa jest otwarta jako czat w trybie Agent. Otwórz ją tam albo użyj „Otwórz w terminalu”.", &[]);
        return Ok(json!({ "ok": false, "error": error }));
    }

    // A provider beyond Claude and Codex takes the instructions from a file when its CLI has a flag for one; else they come
    // before the first prompt of a new conversation.
    let append_file = provider.is_some_and(|(_, d, _)| d.tui.as_ref().is_some_and(|t| t.append_prompt_flag.is_some()));
    let queue = provider.is_some() && !append_file && !resume;
    let queued_prompt = match if queue { given.queued_prompt(ctx, cell, startup_prompt) } else { Ok(None) } {
        Ok(prompt) => prompt,
        Err(error) => return Ok(refused(error)),
    };

    let state = ctx.state.get();
    let role_cell = if profile_cli != "shell" { find_cell(&state, cell) } else { None };
    let role: Option<String> = role_cell
        .filter(|c| !truthy(c.get("ssh")))
        .and_then(|c| c.get("role"))
        .and_then(Value::as_str)
        .filter(|r| !r.is_empty())
        .map(str::to_string);
    let empty = Vec::new();
    let tasks = state.pointer("/automation/tasks").and_then(Value::as_array).unwrap_or(&empty);
    // 1.1.4: a role cell starts a new conversation with the tasks of its inbox it has not claimed; a resume the user asked
    // for gets a short note.
    // A provider beyond Claude and Codex takes no prompt on its command line: the renderer queues it (`promptViaQueue`).
    let prompt_via_queue =
        queued_prompt.is_some() || (provider.is_some() && startup_prompt.is_some_and(|t| !js_trim(t).is_empty()));
    let prompt_text: Option<String> = if provider.is_some() {
        None
    } else if !resume {
        match &role {
            Some(r) => team::startup_task_prompt(tasks, cell, r, req.startup_prompt.as_deref()),
            None => req.startup_prompt.clone(),
        }
    } else if let (Some(r), true, true) = (&role, req.resume_with_tasks, req.session_confirmed) {
        team::resume_task_prompt(tasks, cell, r)
    } else {
        None
    };
    let has_prompt = prompt_text.as_deref().is_some_and(|t| !js_trim(t).is_empty());
    let mut files: Vec<PathBuf> = Vec::new();
    let mut initial_prompt: Option<PromptFile> = None;
    if let (true, Some(text)) = (has_prompt, &prompt_text) {
        let file = ctx.hooks.write_prompt(cell, text).map_err(|e| e.to_string())?;
        initial_prompt = Some(PromptFile { file: file.to_string_lossy().into_owned(), text: text.clone() });
        files.push(file);
    }
    let mut append_prompt_file = None;
    if append_file && !js_trim(&given.told).is_empty() {
        let file = ctx.hooks.write_prompt(cell, &given.told).map_err(|e| e.to_string())?;
        append_prompt_file = Some(file.clone());
        files.push(file);
    }

    let mut env = base;
    // Claude Code's own requests to 127.0.0.1 (http hooks, the MCP server) would otherwise go through the user's proxy.
    if is_claude {
        bypass_proxy_for_hooks(&mut env, PLATFORM);
    }
    // The token reaches Claude through its per-cell --mcp-config file only; Codex can only read it from a variable. 1.2.8:
    // a cell without a role gets it too (app tools, no team tools).
    // Providers beyond Claude and Codex get MCP through Agent mode only.
    let has_mcp =
        profile_cli != "shell" && provider.is_none() && find_cell(&state, cell).is_some_and(unimux_mcp::automation::mcp_cell);
    let server = crate::commands::mcp::server();
    let unimux = match (has_mcp, server.as_ref().and_then(|s| s.url().map(|u| (s, u)))) {
        (true, Some((server, url))) => {
            crate::commands::mcp::note_tools(cell, false);
            Some((url, server.issue_token_for(cell, mcp_client(&plan))))
        }
        _ => {
            end_cell_mcp(ctx, cell);
            crate::commands::mcp::note_tools(cell, has_mcp);
            None
        }
    };
    let has_unimux = unimux.is_some();
    let unimux = unimux.as_ref().map(|(url, token)| (url.as_str(), token.as_str()));
    let mcp = prepare_cell_mcp_full(is_claude, &ctx.hooks.cell_files.mcp, cell, unimux, &user_servers, &mut env)
        .map_err(|e| e.to_string())?;
    // Codex reports every finished turn (and its conversation id) to the hook server through a per-process `notify`.
    let codex_notify_url = if is_codex { Some(ctx.hooks.prepare_codex(cell)) } else { None };
    let kind = ShellKind::parse(settings_shell(&state)).unwrap_or(ShellKind::Pwsh);
    let shell = line_shell(kind, &env);
    let detected = match provider {
        Some((id, ..)) => detector.peek_provider(id.as_str()),
        None => cli.and_then(|id| detector.peek(id)),
    };
    let batch_file = batch_file_alone(profile, provider.map(|(_, d, _)| d), shell, &env, &req.cwd, detected.as_ref());
    if is_codex {
        // A batch file alone gets its texts as cmd does.
        let text_shell = if batch_file.is_some() { Shell::Cmd } else { shell };
        given.keep_codex_config(ctx, cell, &env, &req.cwd, text_shell);
    }
    // A coordinator gets its delegation rules as system instructions (none in "ask" mode); the user's own Codex
    // developer_instructions are never replaced by them. The instructions of an agent the user chose do replace those.
    let has_instructions = provider.is_none() && !js_trim(&given.told).is_empty();
    let system_prompt = if has_unimux && !(is_codex && !given.has_own_instructions() && user_codex_instructions(&env)) {
        role_cell.and_then(|cell| delegation_rules(cell, &state))
    } else {
        None
    };
    let model = find_cell(&state, cell).and_then(|c| c.get("model")).and_then(Value::as_str).map(str::to_string);
    let exit_url = has_unimux.then(|| ctx.hooks.server.exit_url(cell));
    let mut opts = LaunchOptions {
        model,
        resume,
        session_id: req.session_id.clone(),
        claude_settings_path: settings_path,
        shell,
        codex_notify_url,
        mcp,
        initial_prompt: if resume { None } else { initial_prompt.clone() },
        resume_prompt: if resume { initial_prompt.clone() } else { None },
        system_prompt,
        exit_url,
        descriptor: provider.map(|(_, d, _)| d.clone()),
        updates_by_unimux: provider.is_some_and(|(_, _, by_unimux)| by_unimux),
        extra_args,
        agent_instructions: has_instructions.then(|| given.told.clone()),
        append_prompt_file,
        strict_mcp: given.strict_mcp,
        batch_alone: batch_file.is_some(),
    };
    // Windows: the CLI as the terminal's own process (no shell idles under it), the shell after it; the line stays the
    // fallback (launch::direct says when) and the way back for A/B (MC_AGENT_VIA_SHELL=1, check builds).
    // The last answer: the line is too long for the batch file it would start.
    let start = |opts: &LaunchOptions| -> Result<(Option<String>, Option<AgentLaunch>, bool), String> {
        let command = launch::build_launch_command(profile, opts).map_err(str::to_string)?;
        if command.is_none() || !cfg!(windows) {
            return Ok((command, None, false));
        }
        let agent =
            if ctx.overrides.agent_via_shell { None } else { direct_agent(profile, opts, &env, &req.cwd, detected.as_ref()) };
        let script = batch_file.as_deref().filter(|_| agent.is_none());
        let is_over_batch = script.is_some_and(|script| launch::direct::over_batch_line(profile, opts, &env, script));
        Ok((command, agent, is_over_batch))
    };
    let (mut command, mut agent, mut is_over_batch) = start(&opts)?;
    let is_too_long = is_over_batch || agent.is_none() && command.as_deref().is_some_and(|line| over_line(profile, &opts, line));
    if has_instructions && is_too_long && given.drop_skills(ctx, cell) {
        opts.agent_instructions = Some(given.told.clone());
        (command, agent, is_over_batch) = start(&opts)?;
    }
    // The prompt stands in the line of a batch file alone.
    let has_long_line = has_instructions || batch_file.is_some() && has_prompt;
    if has_long_line
        && agent.is_none()
        && let Some(line) = &command
    {
        if has_instructions && is_over_batch
            || opts.shell == Shell::Cmd && line.encode_utf16().count() > launch::direct::MAX_CMD_LINE
        {
            files.iter().for_each(|file| drop(std::fs::remove_file(file)));
            end_cell_mcp(ctx, cell);
            return Ok(refused(too_long_here(ctx, "8 000")));
        }
        if opts.shell != Shell::Cmd {
            let file = ctx.hooks.write_prompt(cell, line).map_err(|e| e.to_string())?;
            command = launch::saved_line(&file.to_string_lossy(), opts.shell);
            files.push(file);
        }
    }

    if let Some(answer) = killed() {
        files.iter().for_each(|file| drop(std::fs::remove_file(file)));
        end_cell_mcp(ctx, cell);
        return Ok(answer);
    }

    // The tasks handed over in the startup prompt count as delivered there (no second notice through the prompt queue).
    // Marked after the last check that can refuse this start: a refused one hands over nothing.
    if !resume && role.is_some() && has_prompt {
        let handed = team::handed_over_ids(tasks, cell);
        if !handed.is_empty() {
            let _ = ctx.state.change(
                |st| team::mark_startup_delivery(st, &handed).ok_or_else(|| "unchanged".to_string()),
                None,
                false,
            );
        }
    }

    // A CLI started without a shell takes every server; the typed line cannot carry them all.
    if agent.is_none()
        && let Some(mcp) = &opts.mcp
    {
        for name in opts.typed_codex_overrides(mcp).1 {
            let key = "Pominięto własne narzędzia {name}: powłoka komórki nie przekaże ich ustawień do Codexa.";
            crate::mcp_servers::notice(ctx, Some(cell), key, &[("name", &name)]);
        }
    }

    host().set_verified_codex(cell, None);
    if is_codex
        && resume
        && req.session_confirmed
        && let Some(id) = &req.session_id
    {
        host().set_verified_codex(cell, Some(id));
    }
    host().spawning(cell);
    ctx.cells.set_alive(cell, true);
    ctx.cells.cli_starts(cell, initial_prompt.is_some(), resume);
    if matches!(plan, ProviderLaunch::Unavailable { .. }) {
        ctx.cells.starts_plain_shell(cell);
    }
    ctx.hooks.queue_prompt(cell, files);
    let mut spawn = SpawnRequest::new(cell, &req.cwd, kind);
    spawn.cols = req.cols;
    spawn.rows = req.rows;
    spawn.env = env;
    spawn.command = command;
    spawn.agent = agent;
    spawn.cell_id = Some(cell.to_string());
    if !service().spawn(spawn, false) {
        // Dropped by a service that went fatal or stopped meanwhile: nothing will report this terminal.
        ctx.hooks.release_prompt(cell);
        host().spawn_refused(ctx, cell);
        return Ok(fatal());
    }
    if let Some(answer) = killed() {
        // A stop after the last look found no terminal to end.
        service().kill(cell);
        return Ok(answer);
    }
    if let (Some(why), Some((_, d, _))) = (unknown_version, provider) {
        ProviderService::get(ctx).tell_unknown_version(ctx, d, cell, why);
    }
    if !ctx.timer.has("first-spawn") {
        ctx.mark("first-spawn");
    }
    let mut answer = json!({ "ok": true, "startedWithPrompt": initial_prompt.is_some() });
    // How much of the text is of the agent: the next start renews that part of a prompt that still waits.
    if queued_prompt.is_some() && !js_trim(&given.told).is_empty() {
        answer["queuedInstructions"] = json!(js_trim(&given.told).encode_utf16().count());
    }
    if prompt_via_queue {
        answer["promptViaQueue"] = Value::Bool(true);
    }
    if let Some(text) = queued_prompt {
        answer["queuedPrompt"] = Value::String(text);
    }
    if let Some(blocked) = version_blocked {
        answer["versionBlocked"] = blocked;
    }
    if let ProviderLaunch::Unavailable { id } = &plan {
        answer["providerUnavailable"] = Value::String(id.clone());
    }
    Ok(answer)
}

/// What the user's coordinator is told at its start. They let it start agents on its own, so one that leads only the agents
/// the user said yes to gets none.
fn delegation_rules(cell: &Value, state: &Value) -> Option<String> {
    let coordinates = stand_of(cell) == Stand::Coordinator;
    coordinates.then(|| launch::coordinator_system_rules(state.pointer("/settings/delegation"))).flatten()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_users_coordinator_is_told_to_delegate_on_its_own() {
        let state = json!({ "settings": { "delegation": { "mode": "auto", "maxAgents": 4 } } });
        assert!(delegation_rules(&json!({ "id": "a", "role": "coordinator" }), &state).is_some());
        for cell in [
            json!({ "id": "a", "role": "coordinator", "team": "a" }),
            json!({ "id": "a", "role": "worker" }),
            json!({ "id": "a" }),
        ] {
            assert_eq!(delegation_rules(&cell, &state), None, "{cell}");
        }
    }

    #[test]
    fn a_cells_token_names_the_client_that_reads_the_tools() {
        assert_eq!(mcp_client(&ProviderLaunch::Claude), McpClientKind::Claude);
        assert_eq!(mcp_client(&ProviderLaunch::Codex), McpClientKind::Codex);
        let descriptor = unimux_providers::registry().get("opencode").unwrap();
        let of = |mcp_injection| {
            let descriptor = Box::new(unimux_providers::ProviderDescriptor { mcp_injection, ..descriptor.clone() });
            mcp_client(&ProviderLaunch::Provider {
                id: ProviderId::new("opencode").unwrap(),
                descriptor,
                updates_by_unimux: false,
            })
        };
        assert_eq!(of(McpInjection::ClaudeMcpConfig), McpClientKind::Claude);
        assert_eq!(of(McpInjection::CodexC), McpClientKind::Codex);
        assert_eq!(of(McpInjection::AcpSession), McpClientKind::Acp);
    }

    #[test]
    fn only_file_safe_cell_ids_and_plain_session_ids_are_taken() {
        assert!(is_cell_id("c-1_A"));
        assert!(!is_cell_id(""));
        assert!(!is_cell_id("..\\x"));
        assert!(!is_cell_id(&"a".repeat(65)));
        assert!(is_plain_session_id("6f1c2b8e-1d2a-4c3b-9e8f-0a1b2c3d4e5f"));
        assert!(!is_plain_session_id("x; calc"));
        assert!(!is_plain_session_id("-flag"));
    }

    #[test]
    fn parses_the_request_like_the_renderer_sends_it() {
        let req = parse_request(&json!({
            "cellId": "c1", "cwd": "C:\\p", "cols": 1.5, "rows": "x", "mode": "resume", "sessionId": "s 1",
            "profile": {"id": "claude", "name": "Claude", "cli": "claude", "args": "--verbose", "color": "#fff"},
            "force": "true", "sessionConfirmed": true, "startupPrompt": "hi", "agentRef": "unimux:reviewer", "byItself": true,
        }))
        .unwrap();
        assert_eq!((req.cols, req.rows), (2, 24));
        assert!(req.resume && req.session_confirmed && !req.force && !req.resume_with_tasks && req.by_itself);
        assert_eq!(req.session_id, None);
        assert_eq!(req.agent_ref.as_deref(), Some("unimux:reviewer"));
        assert_eq!(req.profile, Profile { cli: "claude".into(), args: "--verbose".into() });
        assert!(parse_request(&json!({"cellId": "../x", "profile": {}})).is_none());
        assert!(parse_request(&json!({"cellId": "c1"})).is_none());
    }

    #[test]
    fn a_resume_of_a_session_a_thread_holds_is_refused() {
        let o = crate::cells::ownership::SessionOwnership::default();
        o.claim("s1", SessionOwner::Thread("t1".into())).unwrap();
        assert!(claim_for_spawn(&o, "c1", true, Some("s1")).is_err());
        assert!(claim_for_spawn(&o, "c1", false, Some("s1")).is_ok(), "a new conversation claims nothing");
        assert!(claim_for_spawn(&o, "c1", true, Some("s2")).is_ok());
        assert!(o.claim("s2", SessionOwner::Thread("t2".into())).is_err(), "the cell now holds s2");
        assert!(claim_for_spawn(&o, "c2", true, Some("s2")).is_ok(), "a second cell may resume it as well");
        o.release_cell("c1");
        assert!(o.claim("s2", SessionOwner::Thread("t2".into())).is_err(), "the second cell still runs s2");
        o.release_cell("c2");
        assert!(o.claim("s2", SessionOwner::Thread("t2".into())).is_ok());
    }

    #[test]
    fn a_cell_belongs_to_the_project_whose_grid_holds_it() {
        let state = json!({ "projects": [
            { "id": "p", "tabs": [{ "cells": [{ "id": "a" }] }] },
            { "id": "q", "tabs": [{ "cells": [] }, { "cells": [{ "id": "b" }] }] },
        ] });
        assert_eq!((project_of(&state, "a"), project_of(&state, "b"), project_of(&state, "c")), ("p", "q", ""));
    }

    #[test]
    fn instructions_come_before_the_startup_prompt() {
        assert_eq!(prompt_with_instructions("Review.\n", Some("Start with src.")), "Review.\n\nStart with src.");
        assert_eq!(prompt_with_instructions("Review.\n", None), "Review.");
        assert_eq!(prompt_with_instructions("Review.", Some(" \n")), "Review.");
    }

    #[tokio::test]
    async fn a_cell_is_told_the_skills_of_its_agent() {
        let ctx = crate::chat_wiring::tests::test_context_with(
            unimux_core::dev_overrides::DevOverrides::default(),
            json!({ "version": 1, "projects": [], "settings": { "language": "en" } }),
        );
        let root = ctx.data_dir.join("p");
        let write = |path: &str, text: &str| {
            let path = ctx.data_dir.join(path);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, text).unwrap();
        };
        let project = json!([{ "id": "p", "name": "P", "path": root, "tabs": [{ "id": "t", "cells": [{ "id": "c" }] }] }]);
        let seed = |state: &Value| {
            let mut next = state.clone();
            next["projects"] = project.clone();
            Ok(next)
        };
        ctx.state.change(seed, None, false).unwrap();
        write("p/.claude/skills/deploy/SKILL.md", "---\nname: deploy\ndescription: Ships it.\n---\nShip.\n");
        let agent = |body: &str| format!("---\nname: a\ndescription: d\nunimux: {{ skills: [deploy] }}\n---\n{body}\n");
        write("agents/a.md", &agent("Work."));
        let given = agent_launch(&ctx, "c", "unimux:a").await.unwrap();
        assert!(given.told.starts_with("Work.\n\n## Your skills\n"), "{}", given.told);
        assert!(given.told.contains("\n- deploy: Ships it. (file: "), "the skills of the project the cell is in");
        assert!(ctx.take_notices("main", 9).is_empty());

        // The skills are left out before a start is refused, and the user hears so.
        let long = "x".repeat(launch::AGENT_INSTRUCTIONS_MAX - 10);
        write("agents/a.md", &agent(&long));
        let given = agent_launch(&ctx, "c", "unimux:a").await.unwrap();
        assert_eq!(given.told, format!("{long}\n"));
        let left_out =
            "The agent did not get the list of its skills, because together with the instructions it is too long for this cell.";
        assert_eq!(ctx.take_notices("main", 9), [left_out]);
        write("agents/a.md", &agent(&format!("{long}{long}")));
        assert!(agent_launch(&ctx, "c", "unimux:a").await.is_err());

        // The name is the one the user reads everywhere else.
        write("agents/a.md", "---\nname: a\ndescription: d\nunimux: { provider: nobody, displayName: Shipper }\n---\nWork.\n");
        crate::catalog_wiring::refresh(&ctx);
        let refused = agent_launch(&ctx, "c", "unimux:a").await.err().unwrap();
        assert!(refused.contains("Shipper"), "{refused}");
    }

    fn with_skills(instructions: &str) -> CatalogAgent {
        let told = format!("{instructions}\n\n## Your skills\n- lint").trim_start().to_string();
        CatalogAgent { told, instructions: instructions.into(), strict_mcp: false }
    }

    fn english() -> crate::chat_wiring::tests::TestContext {
        crate::chat_wiring::tests::test_context_with(
            unimux_core::dev_overrides::DevOverrides::default(),
            json!({ "version": 1, "projects": [], "settings": { "language": "en" } }),
        )
    }

    #[test]
    fn the_skills_alone_are_no_prompt() {
        let ctx = english();
        let mut given = with_skills("");
        assert_eq!(given.queued_prompt(&ctx, "c", Some(" \n")), Ok(None));
        let notices = ctx.take_notices("main", 9);
        assert!(notices.len() == 1 && notices[0].contains("only together with the agent's instructions"), "{notices:?}");
        let prompt = |instructions: &str, startup| with_skills(instructions).queued_prompt(&ctx, "c", startup).unwrap().unwrap();
        assert_eq!(prompt("", Some("Go.")), "## Your skills\n- lint\n\nGo.");
        assert_eq!(prompt("Work.", None), "Work.\n\n## Your skills\n- lint");
        assert_eq!(CatalogAgent::default().queued_prompt(&ctx, "c", None), Ok(None));
        assert!(ctx.take_notices("main", 9).is_empty());

        // The list goes first where the prompt is too long, then the start is refused.
        let long = "x".repeat(QUEUE_MAX_TEXT);
        assert_eq!(prompt(&long, None), long);
        assert_eq!(ctx.take_notices("main", 9).len(), 1);
        assert!(with_skills(&long).queued_prompt(&ctx, "c", Some("Go.")).is_err());
    }

    #[test]
    fn the_skills_never_replace_the_instructions_of_the_codex_config() {
        let ctx = english();
        let home = ctx.data_dir.join("codex");
        std::fs::create_dir_all(&home).unwrap();
        std::fs::write(home.join("config.toml"), "developer_instructions = \"House rules.\"\n").unwrap();
        let env = [("CODEX_HOME".to_string(), home.to_string_lossy().into_owned())];
        let cwd = ctx.data_dir.to_string_lossy().into_owned();
        let told = |mut given: CatalogAgent, shell| {
            given.keep_codex_config(&ctx, "c", &env, &cwd, shell);
            given.told
        };
        assert_eq!(told(with_skills(""), Shell::Pwsh), "House rules.\n\n## Your skills\n- lint");
        assert_eq!(
            told(with_skills("Work."), Shell::Pwsh),
            "Work.\n\n## Your skills\n- lint",
            "the user wrote those for the agent"
        );
        assert_eq!(told(CatalogAgent::default(), Shell::Pwsh), "");
        assert!(ctx.take_notices("main", 9).is_empty());
        assert_eq!(told(with_skills(""), Shell::Cmd), "", "cmd cannot take the user's text as it is");
        assert_eq!(ctx.take_notices("main", 9).len(), 1);
    }

    #[cfg(windows)]
    #[test]
    fn a_batch_file_that_only_the_shell_finds_gets_one_line() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("claude.cmd");
        std::fs::write(&file, "").unwrap();
        let mut found = CliStatus::new(unimux_agents::cli::status::CliId::Claude, CliState::Found, None, 0);
        found.path = Some(file.to_string_lossy().into_owned());
        found.source = Some(CliSource::Shell);
        let claude = Profile { cli: "claude".into(), args: String::new() };
        let alone =
            |profile: &Profile, shell, found: &CliStatus| batch_file_alone(profile, None, shell, &[], "C:\\", Some(found));
        assert_eq!(alone(&claude, Shell::Pwsh, &found), Some(file));
        assert_eq!(alone(&claude, Shell::Cmd, &found), None);
        found.source = Some(CliSource::Path);
        assert_eq!(alone(&claude, Shell::Pwsh, &found), None, "the cell's own PATH decides");
    }

    #[cfg(windows)]
    #[test]
    fn a_line_that_windows_cannot_start_is_too_long() {
        let profile = Profile { cli: "claude".into(), args: "--verbose \"$x\"".into() };
        let prompt = |len: usize| Some(PromptFile { file: "p".into(), text: "p ".repeat(len / 2) });
        let opts = |shell, prompt_len: usize| LaunchOptions {
            shell,
            initial_prompt: prompt(prompt_len),
            agent_instructions: Some("i ".repeat(11_000)),
            ..Default::default()
        };
        // The prompt comes from a file, so the line itself stays short.
        assert!(over_line(&profile, &opts(Shell::Pwsh, 11_000), "claude"));
        assert!(!over_line(&profile, &opts(Shell::Pwsh, 9_000), "claude"));
        assert!(over_line(&profile, &opts(Shell::Cmd, 0), &"x".repeat(launch::direct::MAX_CMD_LINE + 1)));
        assert!(!over_line(&profile, &opts(Shell::Bash, 11_000), "claude"));
    }

    #[cfg(windows)]
    #[test]
    fn a_cell_without_powershell_7_gets_the_line_of_windows_powershell() {
        let dir = tempfile::tempdir().unwrap();
        let env = |path: &std::path::Path| vec![("PATH".to_string(), path.to_string_lossy().into_owned())];
        assert_eq!(line_shell(ShellKind::Pwsh, &env(dir.path())), Shell::Powershell);
        std::fs::write(dir.path().join("pwsh.exe"), "").unwrap();
        assert_eq!(line_shell(ShellKind::Pwsh, &env(dir.path())), Shell::Pwsh);
        assert_eq!(line_shell(ShellKind::Cmd, &env(dir.path())), Shell::Cmd);
    }
}
