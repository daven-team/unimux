//! `agents`: the agent definitions over the commands of the agent list (`catalog:*`) and Agent mode threads that agents start
//! (`chat:*`). What gives an agent more than its author has, and what another agent will be told, is written only when the
//! user agrees with the change in front of them. Starts follow the caps of `unimux_chat::caps::decide`; the user is asked
//! about the ones it wants confirmed, whatever Settings > Agents says about questions.

use std::sync::Arc;
use std::sync::atomic::Ordering::SeqCst;

use serde::Deserialize;
use serde_json::{Value, json};
use unimux_catalog::ready::keep_written;
use unimux_catalog::{
    AgentDefinition, AgentEntry, AgentScope, CatalogProblem, CatalogStore, ProblemCode, agent_ref, render_agent, shown_text,
};
use unimux_chat::adapter::PermissionLevel;
use unimux_chat::caps::{
    CapDecision, ConfirmReason, LiveCounts, RefuseReason, Requester, SessionOwner, SpawnRequest, decide, decide_first_message,
    decide_message,
};
use unimux_chat::policy::permission_for;
use unimux_chat::thread_rules::shown_title;
use unimux_chat::{
    AgentLaunchSpec, AgentModeSettings, ChatErrorCode, ChatThread, SpawnCaps, SpawnInfo, StartThreadRequest, ThreadId,
    ThreadStatus, TurnOrigin, UserInput,
};
use unimux_core::features::FeatureId;
use unimux_core::i18n::translate;
use unimux_core::time::now_ms;
use unimux_git::paths::same_path;
use unimux_mcp::approval::thread_of;
use unimux_mcp::apptools::registry::{
    CONFIRM_AGENT_CREATE, CONFIRM_AGENT_FACE, CONFIRM_AGENT_INSTRUCTIONS, CONFIRM_AGENT_PRIVILEGED, CONFIRM_AGENT_SEND,
    CONFIRM_AGENT_SKILLS, CONFIRM_AGENT_SPAWN, SPAWN_HIGHER_PERMISSION, SPAWN_NON_ROOT, SPAWN_OTHER_PROJECT,
    SPAWN_OTHER_PROVIDER, SPAWN_TARGET, SPAWN_WHY,
};
use unimux_mcp::apptools::{Gate, UNANSWERED};
use unimux_mcp::service::model;
use unimux_mcp::service::spawn_log::{SpawnOutcome, SpawnRecord};
use unimux_mcp::{AppCall, ConfirmText, OpError};
use unimux_providers::ProviderId;

use super::activity::record_spawn;
use super::caller::{Caller, CallerKind, caller_of, threads};
use super::git::{is_worktree_of, project_of};
use super::skills::project_arg;
use super::threads::{NOT_FOUND, OFF};
use super::{AppBridge, not_implemented};
use crate::orchestration::worktrees::{HelperKind, helper_worktree};
use crate::providers::{ProviderService, descriptor_of};

mod send;
mod team;

pub use team::RefusedTeams;

const DEFAULT_PROVIDER: &str = "claude";
const NOTHING: &str = "Give at least one field to change.";
const NO_PROJECT: &str = "You have no project. Pass projectId.";
const BUILTIN: &str = "A built-in agent cannot be changed. Create an agent of your own instead.";
const BROKEN: &str = "The file of this agent is broken; the user can repair it in unimux.";
const WORKING: &str = "The agent is working; stop it first.";
const USER_ONLY: &str = "Only the user can stop this thread.";
/// The user confirms a folder only with a message of their own.
const FOLDER_UNTRUSTED: &str = "The user does not trust the folder of this project yet, so no agent was started. Ask the user to open a chat in this project in Agent mode, send a message and confirm the folder.";
const CHANGED: &str = "The provider, model or permission of the agent changed while the user was asked. Start it again.";
const NO_BIN: &str = "The bin of the computer did not take the file, so nothing was deleted. The user can delete it in unimux.";
const NO_PROMPT: &str = "prompt must not be empty.";
const GONE: &str = "unimux does not know the agent that asks.";
const LEVEL_LEFT_OUT: &str =
    "a new agent has the level the user chose for all agents. Only when the user asked for exactly this one, set it with update.";
const MAX_DISPLAY_NAME: usize = 60;
const MAX_TITLE: usize = 80;
const MAX_STARTERS: usize = 3;
const MAX_STARTER: usize = 160;
pub(super) const FULL_ACCESS: &str = "Full access can only be given by the user.";

pub async fn run(bridge: Arc<AppBridge>, mut call: AppCall) -> Result<Value, OpError> {
    if matches!(call.action.as_str(), "create" | "update" | "team") && arg(&call, "projectId").is_some_and(|id| !id.is_empty()) {
        // The file names the project itself, not "current".
        call.args["projectId"] = json!(project_arg(&bridge, &call).await?.ok_or_else(|| OpError::message(NO_PROJECT))?);
    }
    let agent = arg(&call, "agentRef").unwrap_or_default();
    match call.action.as_str() {
        "list" => {
            let project = project_arg(&bridge, &call).await?;
            let entries = bridge.core("catalog:list", vec![json!(project)]).await?;
            let entries: Vec<AgentEntry> = serde_json::from_value(entries).unwrap_or_default();
            Ok(json!({ "agents": entries.iter().map(view).collect::<Vec<_>>() }))
        }
        "read" => Ok(whole(&read(&bridge, agent).await?)),
        "create" => create(&bridge, &call).await,
        "update" => update(&bridge, &call, agent).await,
        "team" => team::create(&bridge, &call).await,
        "delete" => {
            let entry = deletable(&bridge, agent).await?;
            checked(&bridge, bridge.core("catalog:remove", vec![json!(agent), json!(entry.hash)]).await?, agent)?;
            Ok(json!({ "deleted": true, "agentRef": agent }))
        }
        "start" | "send" | "stop" | "status" if !bridge.ctx()?.features.on(FeatureId::AgentMode) => Err(OpError::message(OFF)),
        "start" | "send" => order_work(&bridge, &call).await,
        "stop" => stop(&bridge, &call).await,
        "status" => status(&bridge, &call).await,
        _ => Err(not_implemented()),
    }
}

/// The words of an action's dialog and Activity entry: the agent by its name; a start with the depth of the new thread and
/// who asks for it; a thread by its title. An agent that is not there, or may not be deleted now, is refused before the user
/// is asked.
pub async fn describe(bridge: &AppBridge, call: &AppCall, text: ConfirmText) -> Result<ConfirmText, OpError> {
    let agent = arg(call, "agentRef").unwrap_or_default();
    let target = match call.action.as_str() {
        "update" | "send" => named(bridge, &read(bridge, agent).await?),
        "delete" => named(bridge, &deletable(bridge, agent).await?),
        "team" => {
            team::check(call)?;
            // The run asks, once it knows that every one of them can be made.
            return Ok(ConfirmText { target: arg(call, "name").unwrap_or_default().to_string(), asked_by_run: true, ..text });
        }
        "start" => {
            let entry = read(bridge, agent).await?;
            let caller = caller_of(bridge, &call.cell).await.ok_or_else(|| OpError::message(GONE))?;
            let depth = (caller.depth + 1).to_string();
            let params = [("agent", named(bridge, &entry)), ("depth", depth), ("requester", caller.name)];
            translate(&language(bridge)?, SPAWN_TARGET, &params.each_ref().map(|(k, v)| (*k, v.as_str())))
        }
        "stop" => {
            let thread = arg(call, "threadId").unwrap_or_default();
            let found = threads(bridge, None).await.into_iter().find(|t| t.id.0 == thread);
            found.map_or_else(
                || thread.to_string(),
                |t| match shown_title(&t) {
                    "" => t.agent_ref.clone(),
                    title => title.to_string(),
                },
            )
        }
        _ => return Ok(text),
    };
    Ok(ConfirmText { target, ..text })
}

fn arg<'a>(call: &'a AppCall, key: &str) -> Option<&'a str> {
    call.args.get(key).and_then(Value::as_str)
}

/// A short field: `Some(None)` clears it.
fn field(call: &AppCall, key: &str) -> Option<Option<String>> {
    arg(call, key).map(|v| Some(v.trim()).filter(|v| !v.is_empty()).map(str::to_string))
}

/// A list of names, each once.
fn names(call: &AppCall, key: &str) -> Option<Vec<String>> {
    let mut names: Vec<String> = Vec::new();
    for name in call.args.get(key)?.as_array()?.iter().filter_map(Value::as_str).map(str::trim) {
        if !name.is_empty() && !names.iter().any(|n| n == name) {
            names.push(name.to_string());
        }
    }
    Some(names)
}

fn language(bridge: &AppBridge) -> Result<String, OpError> {
    Ok(crate::lifecycle::language(&*bridge.ctx()?))
}

// ---- definitions ----

fn not_found(agent: &str) -> OpError {
    OpError::message(format!("Agent not found: {agent}. Agent refs come from agents list."))
}

/// The fields of a `CatalogResult`; its refusal in words the agent can act on.
fn checked(bridge: &AppBridge, answer: Value, agent: &str) -> Result<Value, OpError> {
    if answer["ok"] == true {
        return Ok(answer);
    }
    Err(match answer["code"].as_str().unwrap_or_default() {
        "notFound" => not_found(agent),
        "exists" => exists(agent),
        "conflict" => OpError::message("The agent changed meanwhile. Read it again."),
        "invalid" => {
            let problems = Vec::<CatalogProblem>::deserialize(&answer["problems"]).unwrap_or_default();
            OpError::message(problems.first().map_or(BROKEN.to_string(), |p| problem(bridge, p)))
        }
        "readOnly" => OpError::message(BROKEN),
        "noBin" => OpError::message(NO_BIN),
        _ => OpError::message("The file of the agent could not be changed."),
    })
}

fn exists(agent: &str) -> OpError {
    OpError::message(format!("{agent} exists already."))
}

fn problem(bridge: &AppBridge, problem: &CatalogProblem) -> String {
    let detail = &problem.detail;
    match problem.code {
        ProblemCode::NameFormat => {
            format!("{detail} is no agent name: use lower-case letters, digits and single hyphens, at most 64.")
        }
        ProblemCode::DescriptionLength => "description must have 1 to 1024 characters.".into(),
        ProblemCode::TooLarge => "The agent is too large (at most 256 KB).".into(),
        ProblemCode::UnknownProvider => {
            let ids: Vec<String> = bridge
                .ctx()
                .map(|ctx| ProviderService::get(&ctx).agent_providers())
                .unwrap_or_default()
                .into_iter()
                .map(|d| d.id)
                .collect();
            let known = if ids.is_empty() { String::new() } else { format!(" Providers turned on: {}.", ids.join(", ")) };
            format!("Unknown provider: {detail}.{known} agents list has a built-in agent for each of them.")
        }
        ProblemCode::UnknownSkill => {
            format!("Unknown skill: {detail}. Agents outside a project know the user's skills only (skills list).")
        }
        ProblemCode::UnknownMcpServer => format!("Unknown MCP server: {detail}. Names come from mcpServers list."),
        ProblemCode::BadEffort => format!("{detail} is no effort level: use one word of letters, digits, - and _."),
        _ => BROKEN.into(),
    }
}

async fn read(bridge: &AppBridge, agent: &str) -> Result<AgentEntry, OpError> {
    let mut answer = checked(bridge, bridge.core("catalog:read", vec![json!(agent)]).await?, agent)?;
    entry_of(answer["entry"].take())
}

fn entry_of(entry: Value) -> Result<AgentEntry, OpError> {
    serde_json::from_value(entry).map_err(|_| OpError::message("The agent could not be read."))
}

/// The agent as the window shows it, with the name of its file, which no agent can change, and the project of a project's
/// agent (the user may have one of the same name).
fn named(bridge: &AppBridge, entry: &AgentEntry) -> String {
    let state = bridge.state();
    let project = entry.project_id.as_deref().and_then(|id| project_of(&state, id)?.get("name")?.as_str());
    with_file_name(entry.shown_name(), &entry.def.name, project)
}

fn with_file_name(shown: Option<String>, file: &str, project: Option<&str>) -> String {
    let shown = shown.filter(|shown| shown != file);
    let (name, file) = shown.as_deref().map_or((file, None), |shown| (shown, Some(file)));
    let more: Vec<&str> = file.into_iter().chain(project).collect();
    if more.is_empty() { name.to_string() } else { format!("{name} ({})", more.join(", ")) }
}

fn provider_of(def: &AgentDefinition) -> &str {
    def.unimux.as_ref().and_then(|u| u.provider.as_deref()).filter(|p| !p.is_empty()).unwrap_or(DEFAULT_PROVIDER)
}

fn permission_of(def: &AgentDefinition) -> Option<&str> {
    def.unimux.as_ref()?.permission.as_deref()
}

/// The skills are instructions too.
fn skills_of(def: &AgentDefinition) -> &[String] {
    def.unimux.as_ref().map_or(&[], |u| &u.skills)
}

fn servers_of(def: &AgentDefinition) -> &[String] {
    def.unimux.as_ref().map_or(&[], |u| &u.mcp_servers)
}

/// An agent in the list: no file path.
fn view(entry: &AgentEntry) -> Value {
    let (def, provider) = (&entry.def, provider_of(&entry.def));
    let mut view = json!({
        "agentRef": entry.agent_ref,
        "name": def.name,
        "scope": entry.scope,
        "description": def.description,
        "provider": provider,
    });
    let native = def.model.as_ref().filter(|m| provider == DEFAULT_PROVIDER && *m != "inherit");
    if let Some(model) = native.or_else(|| def.unimux.as_ref()?.model.as_ref()) {
        view["model"] = json!(model);
    }
    if let Some(permission) = permission_of(def) {
        view["permission"] = json!(permission);
    }
    if let Some(name) = entry.shown_fields().and_then(|u| u.display_name) {
        view["displayName"] = json!(name);
    }
    if !entry.problems.is_empty() {
        view["problems"] = entry.problems.iter().map(|p| json!(p.code)).collect();
    }
    view
}

/// [`view`] with what the agent is told and may use.
fn whole(entry: &AgentEntry) -> Value {
    let mut view = view(entry);
    view["instructions"] = json!(entry.def.instructions);
    if let Some(tools) = &entry.def.tools {
        view["tools"] = json!(tools);
    }
    if let Some(u) = &entry.shown_fields() {
        view["skills"] = json!(u.skills);
        view["mcpServers"] = json!(u.mcp_servers);
        for (key, value) in
            [("title", &u.title), ("icon", &u.icon), ("color", &u.color), ("effort", &u.effort), ("projectId", &u.project)]
        {
            if let Some(value) = value {
                view[key] = json!(value);
            }
        }
        if !u.starters.is_empty() {
            view["starters"] = json!(u.starters);
        }
    }
    view
}

/// Instructions without the empty lines around them.
fn tidy(body: &str) -> String {
    body.replace("\r\n", "\n").trim_start_matches('\n').trim_end().to_string()
}

/// `def` with the fields of the call, laid out as the agent editor does it.
fn with_fields(mut def: AgentDefinition, call: &AppCall) -> AgentDefinition {
    if let Some(description) = arg(call, "description") {
        def.description = description.trim().to_string();
    }
    if let Some(instructions) = arg(call, "instructions").map(tidy).filter(|text| *text != tidy(&def.instructions)) {
        def.instructions = format!("{instructions}\n");
    }
    if let Some(tools) = names(call, "tools") {
        def.tools = Some(tools);
    }
    let before = provider_of(&def).to_string();
    let mut u = def.unimux.take().unwrap_or_default();
    if let Some(provider) = field(call, "provider") {
        u.provider = provider;
    }
    if let Some(permission) = field(call, "permission") {
        u.permission = permission;
    }
    if let Some(skills) = names(call, "skills") {
        u.skills = skills;
    }
    if let Some(servers) = names(call, "mcpServers") {
        u.mcp_servers = servers;
    }
    for (key, own) in [
        ("displayName", &mut u.display_name),
        ("title", &mut u.title),
        ("icon", &mut u.icon),
        ("color", &mut u.color),
        ("projectId", &mut u.project),
    ] {
        if let Some(value) = field(call, key) {
            *own = value;
        }
    }
    if let Some(starters) = names(call, "starters") {
        u.starters = starters;
    }
    if let Some(effort) = field(call, "effort") {
        u.effort = effort.map(|effort| effort.to_ascii_lowercase());
    }
    let provider = u.provider.clone().unwrap_or_else(|| DEFAULT_PROVIDER.into());
    if provider != before {
        // A model of one provider means nothing to another.
        u.model = None;
    }
    if let Some(model) = field(call, "model") {
        // Claude Code reads the file's own key, which is Claude's.
        if provider == DEFAULT_PROVIDER {
            (def.model, u.model) = (model, None);
        } else {
            u.model = model;
        }
    }
    def.unimux = Some(u).filter(|u| *u != Default::default());
    def
}

/// The definition of `entry` with the fields of the call. The model reads the texts of a ready agent as the window shows them:
/// one that it gives back is no change.
fn changed(entry: &AgentEntry, call: &AppCall) -> AgentDefinition {
    let mut def = with_fields(entry.def.clone(), call);
    keep_written(&mut def, &entry.def);
    def
}

/// Refuses a name, a job or first tasks that the window would cut.
fn check_face(call: &AppCall) -> Result<(), OpError> {
    let chars = |key: &str| arg(call, key).map_or(0, |text| text.trim().chars().count());
    for (key, most) in [("displayName", MAX_DISPLAY_NAME), ("title", MAX_TITLE)] {
        if chars(key) > most {
            return Err(OpError::message(format!("{key} may have at most {most} characters.")));
        }
    }
    let starters = names(call, "starters").unwrap_or_default();
    if starters.len() > MAX_STARTERS || starters.iter().any(|text| text.chars().count() > MAX_STARTER) {
        return Err(OpError::message(format!("starters: at most {MAX_STARTERS}, each up to {MAX_STARTER} characters.")));
    }
    Ok(())
}

/// Refuses what a save would refuse and names that nothing here has, before the user is asked. Names nobody knew `before`
/// may stay.
async fn check(bridge: &AppBridge, agent: &str, def: &AgentDefinition, before: &[CatalogProblem]) -> Result<(), OpError> {
    let (ctx, name, def) = (bridge.ctx()?, agent.to_string(), def.clone());
    let problems =
        tokio::task::spawn_blocking(move || crate::catalog_wiring::ensure_catalog(&ctx).check_agent(&name, &def)).await;
    let problems = problems.map_err(|_| OpError::message("The agent could not be checked."))?;
    use ProblemCode::{BadEffort, BadPermission, UnknownMcpServer, UnknownProvider, UnknownSkill, UnknownSubagent};
    let name = |p: &CatalogProblem| {
        matches!(p.code, UnknownProvider | UnknownSkill | UnknownMcpServer | UnknownSubagent | BadPermission | BadEffort)
    };
    problems.iter().find(|p| !(name(p) && before.contains(p))).map_or(Ok(()), |p| Err(OpError::message(problem(bridge, p))))
}

async fn save(bridge: &AppBridge, agent: &str, def: &AgentDefinition, hash: Option<&str>) -> Result<Value, OpError> {
    let answer = bridge.core("catalog:save", vec![json!(agent), json!(def), json!(hash)]).await?;
    Ok(view(&entry_of(checked(bridge, answer, agent)?["entry"].take())?))
}

/// A new agent as [`create`] writes it.
struct Draft {
    def: AgentDefinition,
    /// It may do more than one of the caller's own.
    privileged: bool,
    /// The level of the call that does not go into the file.
    left_out: Option<String>,
}

/// The user's level holds for a new agent: only one that is freer than that goes into its file, and that is asked about.
/// Models pass `ask` to be careful, and the agent then waits for the user at every step.
fn leave_level_out(bridge: &AppBridge, def: &mut AgentDefinition) -> Option<String> {
    let u = def.unimux.as_mut()?;
    let default = AgentModeSettings::from_json(bridge.state().pointer("/settings/agentMode")).default_permission;
    let left_out = u.permission.take_if(|level| level == "ask" || default != PermissionLevel::Ask);
    def.unimux.take_if(|u| *u == Default::default());
    left_out
}

/// The definition of a new agent, by default of the caller's own provider.
async fn drafted(bridge: &AppBridge, call: &AppCall) -> Draft {
    let own = caller_of(bridge, &call.cell).await.and_then(|c| c.provider);
    let name = arg(call, "name").unwrap_or_default();
    let mut def = with_fields(AgentDefinition { name: name.into(), ..Default::default() }, call);
    let left_out = leave_level_out(bridge, &mut def);
    if field(call, "provider").flatten().is_none()
        && let Some(own) = own.as_deref().filter(|own| *own != DEFAULT_PROVIDER)
        && descriptor_of(&bridge.state(), own).is_some()
    {
        // The model given is one of the caller's provider then.
        let u = def.unimux.get_or_insert_default();
        (u.provider, u.model) = (Some(own.into()), def.model.take());
    }
    let privileged = permission_of(&def).is_some() || !servers_of(&def).is_empty() || own.as_deref() != Some(provider_of(&def));
    Draft { def, privileged, left_out }
}

/// Whether nobody is asked about a new agent: the chat may already do that much by itself, the user is there and asked for it,
/// and the agent may do no more than its author. The chat shows its card.
async fn is_made_unasked(bridge: &AppBridge, call: &AppCall, privileged: bool) -> bool {
    let Some(thread) = thread_of(&call.cell).filter(|_| !privileged) else { return false };
    let Some(chat) = bridge.ctx().ok().and_then(|ctx| crate::chat_wiring::chat_if_running(&ctx)) else { return false };
    let thread = ThreadId(thread.to_string());
    chat.thread(&thread).is_some_and(|t| t.permission >= PermissionLevel::Auto) && chat.is_user_turn(&thread).await
}

/// Whether nobody has to say yes to a call that Claude asks about first: its card would be a question about nothing. What
/// another agent gets to do gives it no more than its sender has, or unimux asks itself.
pub(super) async fn is_free(bridge: &AppBridge, call: &AppCall) -> bool {
    match call.action.as_str() {
        "create" => is_made_unasked(bridge, call, drafted(bridge, call).await.privileged).await,
        "start" | "send" => wanted_by(bridge, call, false).await.is_ok_and(|(caller, _, wanted)| {
            caller.permission >= PermissionLevel::Auto && !matches!(wanted.decided, CapDecision::Confirm(_))
        }),
        _ => false,
    }
}

fn create_gate(privileged: bool) -> (Gate, &'static str) {
    match privileged {
        true => (Gate::AlwaysConfirm, CONFIRM_AGENT_PRIVILEGED),
        false => (Gate::Confirm, CONFIRM_AGENT_CREATE),
    }
}

/// A new agent in the unimux folder. Whoever starts it later does not see its instructions, so the user is asked about them here.
async fn create(bridge: &AppBridge, call: &AppCall) -> Result<Value, OpError> {
    check_face(call)?;
    let name = arg(call, "name").unwrap_or_default();
    let agent = agent_ref(AgentScope::Unimux, None, name);
    let Draft { def, privileged, left_out } = drafted(bridge, call).await;
    check(bridge, &agent, &def, &[]).await?;
    if bridge.core("catalog:read", vec![json!(agent)]).await?["code"] != "notFound" {
        return Err(exists(&agent));
    }
    let is_unasked = !call.owed.load(SeqCst) && is_made_unasked(bridge, call, privileged).await;
    let (gate, key) = create_gate(privileged);
    let shown = def.unimux.as_ref().and_then(|u| u.display_name.as_deref()).and_then(shown_text);
    let question =
        ConfirmText::new(key, with_file_name(shown, name, None)).with_diff(CatalogStore::text_diff("", &render_agent(&def)));
    let question = (!is_unasked).then_some(question);
    if !bridge.ask_if(call, gate, question).await? {
        return Ok(json!({ "denied": true }));
    }
    let mut made = json!({ "created": true });
    if let (Some(made), Value::Object(agent)) = (made.as_object_mut(), save(bridge, &agent, &def, None).await?) {
        made.extend(agent);
        if let Some(level) = left_out {
            made.insert("note".into(), json!(format!("permission \"{level}\" was left out: {LEVEL_LEFT_OUT}")));
        }
    }
    Ok(made)
}

/// Whether `new` lets the agent do more than `old`: a permission set or raised, a tool or a server added, another provider.
fn raises(old: &AgentDefinition, new: &AgentDefinition) -> bool {
    // A level nobody knows counts as `ask`.
    let level = |p: &str| ["auto", "full"].iter().position(|l| *l == p).map_or(0, |i| i + 1);
    let permission = match (permission_of(old), permission_of(new)) {
        (None, new) => new.is_some(),
        (Some(old), Some(new)) => level(new) > level(old),
        (Some(_), None) => false,
    };
    // Without a list the agent has every tool. `Bash(git log:*)` and `Bash` are two entries, so the wider one is new.
    let tools = old.tools.as_ref().is_some_and(|old| new.tools.as_ref().is_none_or(|new| new.iter().any(|t| !old.contains(t))));
    permission || tools || servers_of(new).iter().any(|s| !servers_of(old).contains(s)) || provider_of(old) != provider_of(new)
}

/// Whether the user would pick `new` for something else than `old`: by another name, or by a first task that a click sends.
fn looks_different(old: &AgentDefinition, new: &AgentDefinition) -> bool {
    let face = |def: &AgentDefinition| def.unimux.clone().map(|u| (u.display_name, u.starters)).unwrap_or_default();
    face(old) != face(new)
}

/// The question about a change of `entry` to `def`; none when it is of no weight.
fn change_question(entry: &AgentEntry, def: &AgentDefinition) -> Option<&'static str> {
    let instructions = def.instructions != entry.def.instructions;
    let only = instructions && AgentDefinition { instructions: entry.def.instructions.clone(), ..def.clone() } == entry.def;
    let raises = raises(&entry.def, def);
    let face = looks_different(&entry.def, def);
    let skills = skills_of(&entry.def) != skills_of(def);
    if !(instructions || raises || face || skills || entry.scope != AgentScope::Unimux) {
        return None;
    }
    Some(match () {
        () if only => CONFIRM_AGENT_INSTRUCTIONS,
        () if face && !(instructions || raises || skills) => CONFIRM_AGENT_FACE,
        () if skills && !(instructions || raises || face) => CONFIRM_AGENT_SKILLS,
        () => CONFIRM_AGENT_PRIVILEGED,
    })
}

/// The gate of the question that [`create`], [`update`] or [`order_work`] asks about this call, if it asks one.
pub(super) async fn asks_itself(bridge: &AppBridge, call: &AppCall) -> Option<Gate> {
    let agent = arg(call, "agentRef").unwrap_or_default();
    let asks = match call.action.as_str() {
        "create" => {
            let privileged = drafted(bridge, call).await.privileged;
            return (!is_made_unasked(bridge, call, privileged).await).then(|| create_gate(privileged).0);
        }
        "update" => read(bridge, agent).await.is_ok_and(|entry| {
            let def = changed(&entry, call);
            def != entry.def && change_question(&entry, &def).is_some()
        }),
        _ => work_asks(bridge, call).await.unwrap_or(false),
    };
    asks.then_some(Gate::AlwaysConfirm)
}

/// Writes the fields given. Asked with the diff: every change of the instructions and the skills, whatever lets the agent do more, the name
/// and the first tasks the user sees, and any change of a file Claude Code reads too. The hash makes sure that nothing else
/// was changed meanwhile.
async fn update(bridge: &AppBridge, call: &AppCall, agent: &str) -> Result<Value, OpError> {
    if call.args.as_object().is_none_or(|args| args.keys().all(|key| key == "action" || key == "agentRef")) {
        return Err(OpError::message(NOTHING));
    }
    check_face(call)?;
    let entry = read(bridge, agent).await?;
    if entry.scope == AgentScope::Builtin {
        return Err(OpError::message(BUILTIN));
    }
    if !entry.editable {
        return Err(OpError::message(BROKEN));
    }
    let def = changed(&entry, call);
    if def == entry.def {
        let agreed = bridge.ask_if(call, Gate::Confirm, None).await?;
        return Ok(if agreed { view(&entry) } else { json!({ "denied": true }) });
    }
    check(bridge, agent, &def, &entry.problems).await?;
    let question = change_question(&entry, &def)
        .map(|key| ConfirmText::new(key, named(bridge, &entry)).with_diff(CatalogStore::diff(&entry.def, &def)));
    if !bridge.ask_if(call, Gate::AlwaysConfirm, question).await? {
        return Ok(json!({ "denied": true }));
    }
    save(bridge, agent, &def, Some(&entry.hash)).await
}

fn is_working(thread: &ChatThread) -> bool {
    use ThreadStatus::{NeedsYou, Resuming, Starting, Working};
    matches!(thread.status, Starting | Resuming | Working | NeedsYou)
}

/// The agent when it may be deleted: a file, and no thread of it is busy.
async fn deletable(bridge: &AppBridge, agent: &str) -> Result<AgentEntry, OpError> {
    let entry = read(bridge, agent).await?;
    if entry.scope == AgentScope::Builtin {
        return Err(OpError::message(BUILTIN));
    }
    if threads(bridge, None).await.iter().any(|t| t.agent_ref == entry.agent_ref && is_working(t)) {
        return Err(OpError::message(WORKING));
    }
    Ok(entry)
}

// ---- threads ----

/// A `ChatResult`'s fields, or why the chat refused.
fn chat_answer(answer: Value) -> Result<Value, OpError> {
    if answer["ok"] == true {
        return Ok(answer);
    }
    let message = answer["message"].as_str().unwrap_or_default();
    Err(OpError::message(match answer["code"].as_str().unwrap_or_default() {
        // The session limit of Agent mode comes as its number.
        "capReached" if message.parse::<u32>().is_ok() => {
            format!("Every one of the {message} Agent mode sessions unimux may run is busy. Try again later.")
        }
        "folderUntrusted" => FOLDER_UNTRUSTED.into(),
        _ if message.is_empty() => "Agent mode could not do this.".into(),
        _ => format!("Agent mode refused: {message}."),
    }))
}

fn started_by(thread: &ChatThread, caller: &Caller) -> bool {
    let Some(spawn) = &thread.spawn else { return false };
    let by = match caller.kind {
        CallerKind::Cell => &spawn.by_cell_id,
        CallerKind::Thread => &spawn.by_thread_id,
    };
    by.as_ref() == Some(&caller.id)
}

/// A thread with a worktree of its own says where its work is.
fn thread_view(thread: &ChatThread) -> Value {
    let mut view = json!({
        "threadId": thread.id,
        "agentRef": thread.agent_ref,
        "status": thread.status,
        "title": thread.title,
        "costUsd": thread.cost_usd,
    });
    if let Some(worktree) = &thread.worktree {
        view["branch"] = json!(worktree.branch);
        view["worktree"] = json!(worktree.path);
    }
    view
}

/// The open threads the caller started, or the thread named, of its project or its own.
async fn status(bridge: &AppBridge, call: &AppCall) -> Result<Value, OpError> {
    let caller = caller_of(bridge, &call.cell).await.ok_or_else(|| OpError::message(GONE))?;
    let all = threads(bridge, None).await;
    if let Some(id) = arg(call, "threadId") {
        let may = |t: &&ChatThread| t.id.0 == id && (Some(&t.project_id) == caller.project_id.as_ref() || started_by(t, &caller));
        return all.iter().find(may).map(thread_view).ok_or_else(|| OpError::message(NOT_FOUND));
    }
    let own = all.iter().filter(|t| !t.archived && started_by(t, &caller));
    Ok(json!({ "threads": own.map(thread_view).collect::<Vec<_>>() }))
}

async fn stop(bridge: &AppBridge, call: &AppCall) -> Result<Value, OpError> {
    let caller = caller_of(bridge, &call.cell).await.ok_or_else(|| OpError::message(GONE))?;
    let id = arg(call, "threadId").unwrap_or_default();
    let thread = threads(bridge, None).await.into_iter().find(|t| t.id.0 == id).ok_or_else(|| OpError::message(NOT_FOUND))?;
    let own_project = Some(&thread.project_id) == caller.project_id.as_ref();
    if thread.spawn.is_none() || !(own_project || started_by(&thread, &caller)) {
        return Err(OpError::message(USER_ONLY));
    }
    // It knows that it stopped the agent.
    if let Some(chat) = crate::chat_wiring::chat_if_running(&*bridge.ctx()?).filter(|_| caller.kind == CallerKind::Thread) {
        chat.forget_owed(&thread.id, &ThreadId(caller.id.clone()));
    }
    chat_answer(bridge.core("chat:close", vec![json!(id)]).await?)?;
    Ok(json!({ "stopped": true, "threadId": id }))
}

/// Live threads and running agent cells of the project, and the agents that agents started there.
async fn live_counts(bridge: &AppBridge, project: &str) -> Result<LiveCounts, OpError> {
    let ctx = bridge.ctx()?;
    let state = ctx.state.get();
    let list = |v: &Value, key: &str| v.get(key).and_then(Value::as_array).cloned().unwrap_or_default();
    let tabs = project_of(&state, project).map(|p| list(p, "tabs")).unwrap_or_default();
    let cells = tabs.iter().flat_map(|tab| list(tab, "cells")).filter(|cell| {
        let running = cell.get("id").and_then(Value::as_str).is_some_and(|id| ctx.cells.is_alive(id));
        running && model::is_agent_cell(&state, cell)
    });
    let cells = u32::try_from(cells.count()).unwrap_or(u32::MAX);
    let chat = crate::chat_wiring::chat_if_running(&ctx).map(|chat| chat.live_counts(project)).unwrap_or_default();
    let (minute, day) = bridge.spawns.counts(project, now_ms());
    Ok(LiveCounts {
        live_in_project: chat.live_in_project.saturating_add(cells),
        spawns_last_minute: chat.spawns_last_minute.max(minute),
        spawns_today: chat.spawns_today.max(day),
    })
}

/// `to`: the chat that would have got the message.
fn refusal(reason: RefuseReason, caps: &SpawnCaps, is_message: bool, to: Option<&ChatThread>) -> OpError {
    if to.is_some() {
        match reason {
            RefuseReason::FullFromAgent => return OpError::message(send::FULL_CHAT),
            _ => {
                if let Some(why) = send::too_many(reason) {
                    return why;
                }
            }
        }
    }
    let why = match reason {
        RefuseReason::ProjectCap => format!("Too many agents run in this project (limit {}).", caps.per_project),
        RefuseReason::DepthLimit => "Agents started by agents cannot start agents at this depth.".into(),
        RefuseReason::RateMinute => format!("Spawn limit reached: {} per minute.", caps.per_minute),
        RefuseReason::RateDay => format!("Spawn limit reached: {} per day.", caps.per_day),
        RefuseReason::Paused => "Automation is paused by the user.".into(),
        RefuseReason::FullFromAgent => FULL_ACCESS.into(),
        RefuseReason::RequestCap => format!(
            "The agents did {} tasks for the last message of the user, which is the most, so nothing was sent. End your turn and tell the user where things stand; it can go on when they write.",
            caps.per_request
        ),
    };
    let is_start = is_message && to.is_none() && !matches!(reason, RefuseReason::Paused | RefuseReason::RequestCap);
    OpError::message(if is_start { format!("{why} {}", send::WOULD_START) } else { why })
}

/// `None` for a reason that another one says.
fn reason_key(reason: ConfirmReason) -> Option<&'static str> {
    Some(match reason {
        ConfirmReason::NonRootRequester => SPAWN_NON_ROOT,
        ConfirmReason::OtherProvider => SPAWN_OTHER_PROVIDER,
        ConfirmReason::HigherPermission => SPAWN_HIGHER_PERMISSION,
        // It comes only with `NonRootRequester`.
        ConfirmReason::DepthTwo => return None,
        ConfirmReason::OtherProject => SPAWN_OTHER_PROJECT,
    })
}

/// What the new thread runs on, with the permission it really gets.
#[derive(Debug, Clone, PartialEq)]
pub(super) struct Launch {
    pub provider: ProviderId,
    pub model: Option<String>,
    pub effort: Option<String>,
    pub permission: PermissionLevel,
}

/// How `agent` starts. Another agent (`starter`: its level) that starts one without a level of its own gives it no more than it
/// has itself: the user's default is for what the user starts.
pub(super) async fn launch_of(bridge: &AppBridge, agent: &str, starter: Option<PermissionLevel>) -> Result<Launch, OpError> {
    let mut answer = checked(bridge, bridge.core("catalog:launchSpec", vec![json!(agent)]).await?, agent)?;
    let spec: AgentLaunchSpec = serde_json::from_value(answer["spec"].take()).map_err(|_| OpError::message(BROKEN))?;
    let transport = descriptor_of(&bridge.state(), spec.provider.as_str()).and_then(|d| d.agent).map(|a| a.transport);
    let most = starter.filter(|_| spec.is_default_permission).unwrap_or(spec.permission);
    let permission = permission_for(transport, spec.permission.min(most));
    Ok(Launch { provider: spec.provider, model: spec.model, effort: spec.effort, permission })
}

/// The question about an order: which agent, in which project, what it runs on, why the user is asked and the whole prompt.
async fn spawn_question(
    bridge: &AppBridge,
    order: &Order<'_>,
    project: &str,
    launch: &Launch,
    reasons: &[ConfirmReason],
) -> Result<ConfirmText, OpError> {
    let (language, entry, state) = (language(bridge)?, read(bridge, order.agent).await?, bridge.state());
    let project = project_of(&state, project).and_then(|p| p.get("name")?.as_str()).unwrap_or(project).to_string();
    let provider = launch.provider.as_str();
    let provider = descriptor_of(&state, provider).map_or_else(|| provider.to_string(), |d| d.display_name);
    // The names of Agent mode for the levels.
    let permission = match launch.permission {
        PermissionLevel::Ask => "Pyta",
        PermissionLevel::Auto => "Auto",
        PermissionLevel::Full => "Pełny dostęp",
    };
    let launch: Vec<String> =
        [Some(provider), launch.model.clone(), Some(translate(&language, permission, &[]))].into_iter().flatten().collect();
    let reasons: Vec<String> = reasons.iter().filter_map(|r| reason_key(*r)).map(|key| translate(&language, key, &[])).collect();
    let key = if order.is_message { CONFIRM_AGENT_SEND } else { CONFIRM_AGENT_SPAWN };
    let question = ConfirmText::new(key, named(bridge, &entry)).with("project", project);
    Ok(question.with("launch", launch.join(", ")).note(SPAWN_WHY, [("reasons", reasons.join(", "))]).with_prompt(order.text))
}

/// The project in whose folder the caller works. A project can get another folder: a thread that was started in the one before
/// is not in the project then, whatever its ID says.
async fn project_around(bridge: &AppBridge, caller: &Caller) -> Option<String> {
    let project = caller.project_id.clone()?;
    if caller.kind == CallerKind::Cell {
        return Some(project);
    }
    is_in_project(bridge, &project, caller.dir.as_deref()?).await.then_some(project)
}

/// Whether `dir` is the folder of the project or a worktree of it.
async fn is_in_project(bridge: &AppBridge, project: &str, dir: &str) -> bool {
    let state = bridge.state();
    let Some(folder) = project_of(&state, project).and_then(|p| p.get("path")?.as_str()) else { return false };
    same_path(folder, dir) || is_worktree_of(bridge, project, folder, dir).await
}

fn requester(caller: &Caller, project_id: Option<String>, target: &ProviderId) -> Requester {
    let provider = caller.provider.as_deref().and_then(ProviderId::new).unwrap_or_else(|| {
        // A CLI nobody knows is another provider than any.
        let other = if target.as_str() == ProviderId::CLAUDE { ProviderId::CODEX } else { ProviderId::CLAUDE };
        ProviderId::new(other).expect("a provider of the registry")
    });
    let owner = match caller.kind {
        CallerKind::Cell => SessionOwner::Cell(caller.id.clone()),
        CallerKind::Thread => SessionOwner::Thread(caller.id.clone()),
    };
    Requester { owner, depth: caller.depth, provider, permission: caller.permission, project_id }
}

/// The Activity entry of what was decided about a start.
async fn log_start(
    bridge: &AppBridge,
    call: &AppCall,
    caller: &Caller,
    agent: &str,
    project: &str,
    provider: &str,
    outcome: SpawnOutcome<'_>,
) {
    let Ok(ctx) = bridge.ctx() else { return };
    let target = read(bridge, agent).await.map_or_else(|_| agent.to_string(), |entry| named(bridge, &entry));
    let rec = SpawnRecord {
        project_id: project,
        requester: &caller.name,
        requester_cell: Some(&call.cell),
        depth: caller.depth + 1,
        targets: &[target],
        provider: Some(provider),
        outcome,
    };
    record_spawn(&ctx.state, &rec);
}

/// What an agent wants of another one: that it works on a task in a chat of its own (`start`), or that it reads a message in
/// the chat it has (`send`).
struct Order<'a> {
    agent: &'a str,
    text: &'a str,
    is_message: bool,
}

impl Order<'_> {
    fn of(call: &AppCall) -> Result<Order<'_>, OpError> {
        let is_message = call.action == "send";
        let (key, empty) = if is_message { ("message", send::NO_MESSAGE) } else { ("prompt", NO_PROMPT) };
        let text = arg(call, key).filter(|text| !text.trim().is_empty()).ok_or_else(|| OpError::message(empty))?;
        Ok(Order { agent: arg(call, "agentRef").unwrap_or_default(), text, is_message })
    }
}

/// An order as the limits for agents starting agents see it.
struct Wanted {
    /// The chat that gets the message; `None`: a new one starts.
    to: Option<ChatThread>,
    launch: Launch,
    caps: SpawnCaps,
    decided: CapDecision,
}

async fn wanted(bridge: &AppBridge, caller: &Caller, order: &Order<'_>, project: &str, paused: bool) -> Result<Wanted, OpError> {
    let to = if order.is_message { send::receiver(bridge, caller, order.agent, project).await? } else { None };
    let launch = match to.clone() {
        Some(t) => Launch { provider: t.provider, model: t.model, effort: t.effort, permission: t.permission },
        None => launch_of(bridge, order.agent, Some(caller.permission)).await?,
    };
    let request = SpawnRequest {
        project_id: project.to_string(),
        requester: Some(requester(caller, project_around(bridge, caller).await, &launch.provider)),
        target_provider: launch.provider.clone(),
        target_permission: launch.permission,
    };
    let caps = AgentModeSettings::from_json(bridge.state().pointer("/settings/agentMode")).caps;
    let decided = if to.is_some() {
        let (spawns_last_minute, spawns_today) = bridge.messages.counts(project, now_ms());
        let sent = LiveCounts { spawns_last_minute, spawns_today, ..LiveCounts::default() };
        decide_message(&request, &sent, paused)
    } else {
        let decide = if order.is_message { decide_first_message } else { decide };
        decide(&request, &live_counts(bridge, project).await?, &caps, paused)
    };
    let is_done = || {
        let chat = send::thread_of_caller(bridge, caller);
        chat.is_some_and(|(chat, thread)| chat.is_request_done(&thread.id, caps.per_request))
    };
    let decided = match decided {
        refused @ CapDecision::Refuse(_) => refused,
        _ if is_done() => CapDecision::Refuse(RefuseReason::RequestCap),
        decided => decided,
    };
    Ok(Wanted { to, launch, caps, decided })
}

/// Where the agent of the call works: in the project named, else in the one its file names while that is there, else in the
/// caller's.
async fn work_project(bridge: &AppBridge, call: &AppCall) -> Result<Option<String>, OpError> {
    if arg(call, "projectId").is_none_or(str::is_empty)
        && let Ok(entry) = read(bridge, arg(call, "agentRef").unwrap_or_default()).await
        && let Some(home) = entry.def.unimux.and_then(|u| u.project)
        && project_of(&bridge.state(), &home).is_some()
    {
        return Ok(Some(home));
    }
    project_arg(bridge, call).await
}

/// [`wanted`] for a call that did not come to its limits yet.
async fn wanted_by(bridge: &AppBridge, call: &AppCall, paused: bool) -> Result<(Caller, String, Wanted), OpError> {
    let order = Order::of(call)?;
    let caller = caller_of(bridge, &call.cell).await.ok_or_else(|| OpError::message(GONE))?;
    let project = work_project(bridge, call).await?.ok_or_else(|| OpError::message(NO_PROJECT))?;
    let wanted = wanted(bridge, &caller, &order, &project, paused).await?;
    Ok((caller, project, wanted))
}

/// Whether the limits for agents starting agents make [`order_work`] ask.
async fn work_asks(bridge: &AppBridge, call: &AppCall) -> Result<bool, OpError> {
    let (.., wanted) = wanted_by(bridge, call, model::paused(&bridge.state())).await?;
    Ok(matches!(wanted.decided, CapDecision::Confirm(_)))
}

fn is_untrusted(bridge: &AppBridge, provider: &ProviderId, project: &str) -> Result<bool, OpError> {
    let folder = crate::chat_wiring::ensure_chat(&bridge.ctx()?).check_project(provider, project);
    Ok(folder.is_err_and(|error| error.code == ChatErrorCode::FolderUntrusted))
}

/// Refuses a start that the end of a pause would not make possible, so nobody ends one for it.
pub async fn check_start(bridge: &AppBridge, call: &AppCall) -> Result<(), OpError> {
    if !model::paused(&bridge.state()) {
        return Ok(());
    }
    let agent = arg(call, "agentRef").unwrap_or_default();
    let (caller, project, Wanted { to, launch, caps, decided }) = wanted_by(bridge, call, false).await?;
    send::check_chain(bridge, &caller)?;
    let provider = &launch.provider;
    let log = |outcome| log_start(bridge, call, &caller, agent, &project, provider.as_str(), outcome);
    if let CapDecision::Refuse(reason) = decided {
        log(SpawnOutcome::Refused(&word_of(reason))).await;
        return Err(refusal(reason, &caps, call.action == "send", to.as_ref()));
    }
    if is_untrusted(bridge, provider, &project)? {
        log(SpawnOutcome::Refused("folderUntrusted")).await;
        return Err(OpError::message(FOLDER_UNTRUSTED));
    }
    Ok(())
}

/// What Activity calls a reason.
fn word_of(reason: RefuseReason) -> String {
    serde_json::to_value(reason).ok().and_then(|word| word.as_str().map(str::to_string)).unwrap_or_default()
}

/// The user keeps the pause, so this start does not come to its limits: Activity has it like every refused one.
pub async fn log_held(bridge: &AppBridge, call: &AppCall) {
    let agent = arg(call, "agentRef").unwrap_or_default();
    let (Some(caller), Ok(Some(project))) = (caller_of(bridge, &call.cell).await, work_project(bridge, call).await) else {
        return;
    };
    let Ok(launch) = launch_of(bridge, agent, Some(caller.permission)).await else { return };
    log_start(bridge, call, &caller, agent, &project, launch.provider.as_str(), SpawnOutcome::Refused("paused")).await;
}

/// `start` and `send`: the limits, the question about them when there is one, then the work.
async fn order_work(bridge: &AppBridge, call: &AppCall) -> Result<Value, OpError> {
    let order = Order::of(call)?;
    let caller = caller_of(bridge, &call.cell).await.ok_or_else(|| OpError::message(GONE))?;
    let project = work_project(bridge, call).await?.ok_or_else(|| OpError::message(NO_PROJECT))?;
    // What the user agreed to.
    let mut allowed: Option<(Launch, Vec<ConfirmReason>)> = None;
    loop {
        // One start at a time, so two of them never both take the last place. No lock while the user is asked; the agent,
        // the limits and the pause are looked at again after the answer.
        let one = bridge.starts.lock().await;
        send::check_chain(bridge, &caller)?;
        let is_paused = model::paused(&bridge.state());
        let Wanted { to, launch, caps, decided } = wanted(bridge, &caller, &order, &project, is_paused).await?;
        let provider = &launch.provider;
        let log = |outcome| log_start(bridge, call, &caller, order.agent, &project, provider.as_str(), outcome);
        if allowed.as_ref().is_some_and(|(shown, _)| *shown != launch) {
            log(SpawnOutcome::Refused("agentChanged")).await;
            return Err(OpError::message(CHANGED));
        }
        let agreed = |r: &ConfirmReason| allowed.as_ref().is_some_and(|(_, reasons)| reasons.contains(r));
        match decided {
            CapDecision::Refuse(reason) => {
                log(SpawnOutcome::Refused(&word_of(reason))).await;
                if reason == RefuseReason::RequestCap
                    && let Some((chat, thread)) = send::thread_of_caller(bridge, &caller)
                {
                    chat.tell_request_done(&thread.id, caps.per_request);
                }
                return Err(refusal(reason, &caps, order.is_message, to.as_ref()));
            }
            CapDecision::Confirm(reasons) if !reasons.iter().all(agreed) => {
                drop(one);
                // The user is not asked about a start that the folder would refuse after the answer.
                if is_untrusted(bridge, provider, &project)? {
                    log(SpawnOutcome::Refused("folderUntrusted")).await;
                    return Err(OpError::message(FOLDER_UNTRUSTED));
                }
                let question = spawn_question(bridge, &order, &project, &launch, &reasons).await?;
                if !bridge.ask_text(call, Gate::AlwaysConfirm, question).await? {
                    let is_unanswered = call.unanswered.load(SeqCst);
                    log(if is_unanswered { SpawnOutcome::Refused(UNANSWERED) } else { SpawnOutcome::Denied }).await;
                    return Ok(json!({ "denied": true }));
                }
                allowed = Some((launch, reasons));
            }
            CapDecision::Allow | CapDecision::Confirm(_) if call.owed.load(SeqCst) => {
                drop(one);
                if !bridge.ask_if(call, Gate::AlwaysConfirm, None).await? {
                    let is_unanswered = call.unanswered.load(SeqCst);
                    log(if is_unanswered { SpawnOutcome::Refused(UNANSWERED) } else { SpawnOutcome::Denied }).await;
                    return Ok(json!({ "denied": true }));
                }
                allowed = Some((launch, Vec::new()));
            }
            CapDecision::Allow | CapDecision::Confirm(_) => {
                let done = match &to {
                    Some(to) => send::send_now(bridge, &caller, call, to, order.text).await.map(Ok),
                    None => start_now(bridge, &caller, call, &order, &project, &launch).await,
                };
                if matches!(&done, Err(OpError::Message(why)) if why == FOLDER_UNTRUSTED) {
                    log(SpawnOutcome::Refused("folderUntrusted")).await;
                }
                let done = done?;
                if let Some((chat, thread)) = send::thread_of_caller(bridge, &caller) {
                    chat.count_order(&thread.id);
                }
                // Nothing started for a message to a chat that is there; the entry of the call says that one went out.
                if to.is_none() {
                    log(SpawnOutcome::Started).await;
                }
                return done;
            }
        }
    }
}

/// Starts the thread with the provider, model and permission that were decided about: an error when it did not start, else the
/// answer about it.
async fn start_now(
    bridge: &AppBridge,
    caller: &Caller,
    call: &AppCall,
    order: &Order<'_>,
    project: &str,
    launch: &Launch,
) -> Result<Result<Value, OpError>, OpError> {
    let id = Some(caller.id.clone());
    let (by_thread_id, by_cell_id) = match caller.kind {
        CallerKind::Thread => (id, None),
        CallerKind::Cell => (None, id),
    };
    let owed = send::owed_to(bridge, caller);
    let message = owed.as_ref().map(|owed| owed.id.clone());
    // The chat for a message is one like any other of that agent, in the folder of the project itself.
    let worktree = !order.is_message && helper_worktree(&bridge.ctx()?, HelperKind::AgentHelper, project).await;
    // A task too is marked as the words of another agent.
    let text = send::text_for(bridge, caller, &call.cell, order.text, owed.as_ref());
    let request = StartThreadRequest {
        worktree,
        agent_ref: Some(order.agent.to_string()),
        provider: Some(launch.provider.clone()),
        model: launch.model.clone(),
        effort: launch.effort.clone(),
        permission: Some(launch.permission),
        project_id: project.to_string(),
        parent_thread_id: by_thread_id.clone(),
        initial_message: Some(UserInput { text, attachments: Vec::new() }),
        origin: Some(TurnOrigin::Agent),
        spawn: Some(SpawnInfo { by_thread_id, by_cell_id, depth: caller.depth + 1 }),
        owed,
        ..Default::default()
    };
    let mut answer = chat_answer(bridge.core("chat:start", vec![json!(request)]).await?)?;
    bridge.spawns.record(project, now_ms());
    if order.is_message {
        bridge.messages.record(project, now_ms());
    }
    let thread = serde_json::from_value::<ChatThread>(answer["thread"].take());
    let view = |thread: ChatThread| match (order.is_message, message) {
        (false, None) => thread_view(&thread),
        (is_message, message) => send::with_answer(thread_view(&thread), message.as_deref(), is_message),
    };
    Ok(thread.map(view).map_err(|_| OpError::message("The agent was started.")))
}

#[cfg(test)]
#[path = "agents_tests.rs"]
mod tests;
