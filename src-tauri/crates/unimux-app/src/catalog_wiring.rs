//! 1.3.0 (plan 09, AD-1.3): the agent catalog in the app. [`ensure_catalog`] makes `unimux_catalog::CatalogStore` on first
//! use and keeps its folders and names (projects, providers, MCP servers) in step with the state; [`launch_spec`] is what an
//! Agent mode session of an agent starts with.
//!
//! Nothing watches the folders: [`refresh`] looks for edits made outside unimux when the agents or skills are listed, when the
//! main window gets the focus, after a launch and when something the catalog depends on changed ([`follow_changes`]).
//!
//! AD-2.3: the copies of the skills for the other CLIs ([`sync_skills`]) are made without a question: with the first list of
//! the skills ([`refresh_skills`]), after a change of a skill in unimux and when a provider is turned on or off or its CLI was
//! installed, whether or not anything used the catalog before. Once there are copies, they also follow the changes
//! [`refresh`] finds.

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Weak};

use parking_lot::Mutex;
use serde_json::Value;
use unimux_agents::cli::status::{CliState, CliStatusMap};
use unimux_catalog::{
    BuiltinAgent, CatalogContext, CatalogError, CatalogErrorCode, CatalogProblem, CatalogRoots, CatalogStore, CodexSkillsCtx,
    LaunchDefaults, ProblemCode, SkillTarget, codex_skill_dirs,
};
use unimux_chat::conductor::agent_name;
use unimux_chat::{AgentLaunchSpec, AgentModeSettings, PermissionLevel};
use unimux_ipc::Scope;
use unimux_providers::{ProviderDescriptor, ProviderId, registry};

use crate::context::AppContext;
use crate::providers::{ProviderService, descriptor_of, own_descriptors};

/// One sync at a time: an older state never replaces the folders of a newer one.
static SYNC: Mutex<()> = Mutex::new(());

/// The catalog of this run with the folders and names of the current state; made on the first call. Reads no agent file.
pub fn ensure_catalog(ctx: &Arc<AppContext>) -> Arc<CatalogStore> {
    let mut made = false;
    let store = ctx.catalog.get_or_init(|| {
        made = true;
        let store = CatalogStore::new(CatalogRoots::default());
        store.set_mirror_lock(&lock_file(ctx));
        Arc::new(store)
    });
    sync_context(ctx);
    if made {
        follow_focus(ctx);
        ctx.desk.agents_changed();
    }
    store.clone()
}

/// Gives the catalog the projects, the user's Claude folder, the built-in agents and the names an agent file may refer to.
/// Nothing while no catalog was made.
pub fn sync_context(ctx: &Arc<AppContext>) {
    let Some(store) = ctx.catalog.get() else { return };
    let providers = ProviderService::get(ctx);
    let _one = SYNC.lock();
    let state = ctx.state.get();
    store.set_roots(CatalogRoots {
        unimux_dir: ctx.data_dir.join("agents"),
        user_claude_dir: Some(claude_dir(ctx)),
        projects: projects_of(&state).map(|(id, path)| (id.to_string(), PathBuf::from(path))).collect(),
    });
    let known = registry().providers.iter().map(|d| d.id.clone()).chain(own_descriptors(&state).into_iter().map(|d| d.id));
    let builtin = providers.agent_providers().into_iter();
    let (skill_targets, codex) = skill_targets(ctx, &state);
    store.set_context(CatalogContext {
        language: crate::commands::os::language(&state),
        known_providers: known.collect(),
        builtin_agents: builtin.map(|d| BuiltinAgent { provider: d.id, display_name: d.display_name }).collect(),
        mcp_servers: mcp_server_names(&state),
        codex,
        skill_targets,
    });
}

/// Which copies of skills unimux made, and what was in them.
pub fn lock_file(ctx: &AppContext) -> PathBuf {
    ctx.data_dir.join("skills").join("lock.json")
}

/// Where the CLIs that are in use read skills: the folders of the registry, for Codex those of the installed version.
fn skill_targets(ctx: &Arc<AppContext>, state: &Value) -> (Vec<SkillTarget>, Option<CodexSkillsCtx>) {
    let providers = ProviderService::get(ctx);
    let home = home_dir(ctx);
    let mut codex = None;
    let target = |d: ProviderDescriptor| {
        if d.id == ProviderId::CODEX {
            let version = ProviderId::new(&d.id).and_then(|id| providers.version(&id));
            let found = codex.insert(CodexSkillsCtx { codex_home: codex_dir(ctx), home: home.clone(), version });
            let (user_dir, project_rel) = codex_skill_dirs(found);
            return SkillTarget { provider: d.id, user_dir: Some(user_dir), project_rel: Some(project_rel.into()) };
        }
        let user = d.skill_folders.iter().find_map(|dir| dir.strip_prefix("~/"));
        SkillTarget {
            user_dir: user.map(|dir| dir.split('/').fold(home.clone(), |path, part| path.join(part))),
            project_rel: d.skill_folders.iter().find(|dir| !dir.starts_with('~')).cloned(),
            provider: d.id,
        }
    };
    let targets = providers.providers_in_use(state).into_iter().filter(|d| !d.skill_folders.is_empty()).map(target).collect();
    (targets, codex)
}

/// Brings the copies of the skills for the other CLIs up to date. A copy that could not be made shows as missing in the list.
pub fn sync_skills(ctx: &AppContext, store: &CatalogStore) {
    if let Err(error) = store.sync_mirrors(&lock_file(ctx)) {
        ctx.crash.warn(&format!("skill copies: {error}"));
    }
}

/// The id and the folder of every project that has one.
fn projects_of(state: &Value) -> impl Iterator<Item = (&str, &str)> {
    let projects = state.get("projects").and_then(Value::as_array).into_iter().flatten();
    projects.filter_map(|p| Some((p.get("id")?.as_str()?, p.get("path")?.as_str().filter(|path| !path.is_empty())?)))
}

fn setting<'a>(state: &'a Value, key: &str) -> Option<&'a Value> {
    state.get("settings")?.get(key)
}

fn mcp_server_names(state: &Value) -> Vec<String> {
    let servers = setting(state, "mcpServers").and_then(Value::as_array).into_iter().flatten();
    servers.filter_map(|s| s.get("name")?.as_str().map(str::to_string)).collect()
}

/// The Claude folder of the main account: `CLAUDE_CONFIG_DIR`, else `.claude` in `home`.
pub fn user_claude_dir(env: &[(String, String)], home: &Path) -> PathBuf {
    cli_dir(env, "CLAUDE_CONFIG_DIR", home, ".claude")
}

/// The folder a CLI keeps its settings in: the one `var` names, else `default` in `home`.
fn cli_dir(env: &[(String, String)], var: &str, home: &Path, default: &str) -> PathBuf {
    let configured = env.iter().find(|(name, _)| name == var).map(|(_, value)| value.trim());
    configured.filter(|dir| !dir.is_empty()).map_or_else(|| home.join(default), PathBuf::from)
}

/// Never the folder of whoever runs the tests.
pub(crate) fn home_dir(ctx: &AppContext) -> PathBuf {
    if cfg!(test) { ctx.data_dir.join("home") } else { unimux_core::home::home_dir() }
}

/// One variable of the app's own environment; none in tests.
fn own_env(var: &str) -> Vec<(String, String)> {
    std::env::var(var).into_iter().filter(|_| !cfg!(test)).map(|value| (var.to_string(), value)).collect()
}

pub(crate) fn claude_dir(ctx: &AppContext) -> PathBuf {
    user_claude_dir(&own_env("CLAUDE_CONFIG_DIR"), &home_dir(ctx))
}

fn codex_dir(ctx: &AppContext) -> PathBuf {
    cli_dir(&own_env("CODEX_HOME"), "CODEX_HOME", &home_dir(ctx), ".codex")
}

/// Whether [`sync_context`] would read the same from both states (most state changes touch none of it).
fn same_inputs(a: &Value, b: &Value) -> bool {
    let same = |key: &str| setting(a, key) == setting(b, key);
    ["language", "providers", "customProviders", "endpoints", "mcpServers"].into_iter().all(same)
        && projects_of(a).eq(projects_of(b))
}

/// [`refresh`] whenever something the catalog depends on may have changed; registered once, at the start of the app. While
/// nothing has used the catalog, only a change of the CLIs that read skills makes it.
pub fn follow_changes(ctx: &Arc<AppContext>) {
    let weak = Arc::downgrade(ctx);
    ctx.state.on_change(move |change| {
        let next = &change.snapshot.state;
        if !same_inputs(change.previous, next) {
            // Another provider reads skills now, or one no longer does.
            let Some(ctx) = weak.upgrade() else { return };
            follow(&ctx, skill_targets(&ctx, change.previous).0 != skill_targets(&ctx, next).0);
        }
    });
    let weak = Arc::downgrade(ctx);
    let missing = Mutex::default();
    crate::commands::agents::cli_detector(ctx).on_change(move |clis| {
        if let Some(ctx) = weak.upgrade() {
            clis_changed(&ctx, &missing, clis);
        }
    });
}

/// A CLI was found or is gone: the built-in agents follow, and one that was installed gets its copies of the skills.
fn clis_changed(ctx: &Arc<AppContext>, missing: &Mutex<BTreeSet<String>>, clis: &CliStatusMap) {
    let installed = newly_installed(&mut missing.lock(), clis);
    let reads_skills = |id: &String| skill_targets(ctx, &ctx.state.get()).0.iter().any(|target| target.provider == *id);
    follow(ctx, installed.iter().any(reads_skills));
}

/// The CLIs that were not installed at an earlier look (kept in `missing`) and are now. One that the first look of a run
/// finds is no change.
fn newly_installed(missing: &mut BTreeSet<String>, clis: &CliStatusMap) -> Vec<String> {
    let in_state = |state: CliState| clis.iter().filter(move |(_, status)| status.state == state).map(|(id, _)| id.clone());
    missing.extend(in_state(CliState::Missing));
    in_state(CliState::Found).filter(|id| missing.remove(id)).collect()
}

fn follow(ctx: &Arc<AppContext>, sync: bool) {
    if sync || ctx.catalog.get().is_some() {
        refresh_later(&Arc::downgrade(ctx), sync);
    }
}

/// [`refresh`] when the main window gets the focus.
fn follow_focus(ctx: &Arc<AppContext>) {
    let weak = Arc::downgrade(ctx);
    ctx.on_main_focus(move || refresh_later(&weak, false));
}

/// The catalog, after telling the windows when the agents or skills changed since the last look (at most every 2 s; the
/// folders of every project are looked at, so not on an async worker).
pub fn refresh(ctx: &Arc<AppContext>) -> Arc<CatalogStore> {
    look(ctx, Copies::Follow)
}

/// [`refresh`] for whoever wants to use the skills (their page, the menu of a chat): what they list, every CLI in use reads.
pub fn refresh_skills(ctx: &Arc<AppContext>) -> Arc<CatalogStore> {
    look(ctx, Copies::First)
}

/// When a look at the folders writes the copies of the skills.
#[derive(Clone, Copy, PartialEq)]
enum Copies {
    /// After a change, once there are copies: a window that gets the focus makes no first ones in the user's folders.
    Follow,
    /// Also while there are none yet.
    First,
    Always,
}

fn look(ctx: &Arc<AppContext>, copies: Copies) -> Arc<CatalogStore> {
    let store = ensure_catalog(ctx);
    let changed = store.refresh_if_changed();
    let has_copies = || lock_file(ctx).is_file();
    let had_copies = has_copies();
    let writes = match copies {
        Copies::Follow => changed && had_copies,
        Copies::First => changed || !had_copies,
        Copies::Always => true,
    };
    if writes {
        sync_skills(ctx, &store);
    }
    // Who hears of a change lists the skills again: only the first copies are news, never that there is nothing to copy.
    if changed || copies == Copies::Always || (!had_copies && has_copies()) {
        emit_changed(ctx);
    }
    store
}

fn refresh_later(ctx: &Weak<AppContext>, sync: bool) {
    let ctx = ctx.clone();
    tauri::async_runtime::spawn_blocking(move || {
        if let Some(ctx) = ctx.upgrade() {
            look(&ctx, if sync { Copies::Always } else { Copies::Follow });
        }
    });
}

/// Agents name skills and skills say who uses them, so a change of either tells both lists.
pub fn emit_changed(ctx: &AppContext) {
    for event in ["catalog:changed", "skills:changed"] {
        ctx.events.emit(Scope::Broadcast, event, Vec::new());
    }
}

/// What the user chose for an agent or a group (`settings.agentMode.agents`) goes with it.
pub fn forget_prefs(ctx: &AppContext, of: &str) {
    let without = |state: &Value| {
        let mut next = state.clone();
        let all = next.pointer_mut("/settings/agentMode/agents").and_then(Value::as_object_mut);
        all.and_then(|all| all.shift_remove(of)).map(|_| next).ok_or_else(|| "nothing was chosen".into())
    };
    let _ = ctx.state.change(without, None, false);
}

/// What the window calls an agent when its ref does not say it: a built-in one, and one whose file gives it a name for the
/// user. Reads no file: such a name is known once the agents were listed.
pub fn shown_name(ctx: &AppContext, agent_ref: &str) -> Option<String> {
    match agent_ref.strip_prefix("builtin:") {
        Some(id) => Some(descriptor_of(&ctx.state.get(), id)?.display_name),
        None => ctx.catalog.get()?.shown_name(agent_ref),
    }
}

/// [`shown_name`], else the name in the ref.
pub fn name_of_agent(ctx: &AppContext, agent_ref: &str) -> String {
    shown_name(ctx, agent_ref).unwrap_or_else(|| agent_name(agent_ref).to_string())
}

/// How `agent_ref` starts a session in the project; the error says what is wrong with the agent. Reads its file and those of
/// its skills. Without a project only the skills of the user count, unless the agent is one of a project.
pub fn resolve_launch(ctx: &Arc<AppContext>, agent_ref: &str, project_id: Option<&str>) -> Result<AgentLaunchSpec, CatalogError> {
    let store = ensure_catalog(ctx);
    let state = ctx.state.get();
    let parts = store.launch_parts(agent_ref, project_id, &launch_defaults(&state))?;
    let known = |id: &ProviderId| descriptor_of(&state, id.as_str()).is_some();
    let Some(provider) = ProviderId::new(&parts.provider).filter(known) else {
        let problem = CatalogProblem::new(ProblemCode::UnknownProvider, Some("unimux.provider"), &parts.provider);
        let message = format!("{agent_ref}: unknown provider {}", parts.provider);
        return Err(CatalogError { code: CatalogErrorCode::Invalid, problems: vec![problem], message });
    };
    refresh_later(&Arc::downgrade(ctx), false);
    Ok(AgentLaunchSpec {
        agent_ref: parts.agent_ref,
        provider,
        model: parts.model,
        effort: parts.effort,
        permission: match parts.permission.as_str() {
            "full" => PermissionLevel::Full,
            "auto" => PermissionLevel::Auto,
            _ => PermissionLevel::Ask,
        },
        is_default_permission: parts.is_default_permission,
        instructions: parts.instructions,
        skills: parts.skills,
        skills_block: parts.skills_block,
        skill_files: parts.skill_files,
        mcp_servers: parts.mcp_servers,
        agents_json: parts.agents_json,
        subagents_without_skills: parts.subagents_without_skills,
        strict_mcp: parts.strict_mcp,
    })
}

/// [`resolve_launch`] for the chat service and the cells.
pub fn launch_spec(ctx: &Arc<AppContext>, agent_ref: &str, project_id: &str) -> Option<AgentLaunchSpec> {
    resolve_launch(ctx, agent_ref, Some(project_id)).ok()
}

/// The user's settings for what an agent file leaves open.
fn launch_defaults(state: &Value) -> LaunchDefaults {
    let permission = match AgentModeSettings::from_json(setting(state, "agentMode")).default_permission {
        PermissionLevel::Ask => "ask",
        PermissionLevel::Auto => "auto",
        PermissionLevel::Full => "full",
    };
    let of_providers = |key: &str| {
        let providers = setting(state, "providers").and_then(Value::as_object).into_iter().flatten();
        providers.filter_map(|(id, prefs)| Some((id.clone(), prefs.get(key)?.as_str()?.to_string()))).collect()
    };
    LaunchDefaults {
        default_permission: permission.into(),
        provider_models: of_providers("defaultModel"),
        provider_efforts: of_providers("defaultEffort"),
    }
}

#[cfg(test)]
#[path = "catalog_wiring_tests.rs"]
mod tests;
