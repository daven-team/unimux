//! 1.3.0 (plan 09, AD-1.3): the agent catalog in the app. [`ensure_catalog`] makes `unimux_catalog::CatalogStore` on first
//! use and keeps its folders and names (projects, providers, MCP servers) in step with the state; [`launch_spec`] is what an
//! Agent mode session of an agent starts with.
//!
//! Nothing watches the folders: [`refresh`] looks for edits made outside unimux when the agents are listed, when the main
//! window gets the focus, after a launch and when something the catalog depends on changed.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Weak};

use parking_lot::Mutex;
use serde_json::Value;
use tauri::{Manager, WindowEvent};
use unimux_catalog::{
    BuiltinAgent, CatalogContext, CatalogError, CatalogErrorCode, CatalogProblem, CatalogRoots, CatalogStore, LaunchDefaults,
    ProblemCode,
};
use unimux_chat::{AgentLaunchSpec, AgentModeSettings, PermissionLevel};
use unimux_ipc::Scope;
use unimux_providers::{ProviderId, registry};

use crate::context::AppContext;
use crate::providers::{ProviderService, descriptor_of, own_descriptors};

/// One sync at a time: an older state never replaces the folders of a newer one.
static SYNC: Mutex<()> = Mutex::new(());

/// The catalog of this run with the folders and names of the current state; made on the first call. Reads no agent file.
pub fn ensure_catalog(ctx: &Arc<AppContext>) -> Arc<CatalogStore> {
    let mut made = false;
    let store = ctx.catalog.get_or_init(|| {
        made = true;
        Arc::new(CatalogStore::new(CatalogRoots::default()))
    });
    sync_context(ctx);
    if made {
        follow_changes(ctx);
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
    // `codex` and `skill_targets` (where the other CLIs read skills) are set together with the skills channels.
    store.set_context(CatalogContext {
        known_providers: known.collect(),
        builtin_agents: builtin.map(|d| BuiltinAgent { provider: d.id, display_name: d.display_name }).collect(),
        mcp_servers: mcp_server_names(&state),
        ..CatalogContext::default()
    });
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
    let configured = env.iter().find(|(name, _)| name == "CLAUDE_CONFIG_DIR").map(|(_, value)| value.trim());
    configured.filter(|dir| !dir.is_empty()).map_or_else(|| home.join(".claude"), PathBuf::from)
}

fn claude_dir(ctx: &AppContext) -> PathBuf {
    if cfg!(test) {
        // Never the folder of whoever runs the tests.
        return user_claude_dir(&[], &ctx.data_dir.join("home"));
    }
    let env: Vec<_> = std::env::var("CLAUDE_CONFIG_DIR").into_iter().map(|dir| ("CLAUDE_CONFIG_DIR".to_string(), dir)).collect();
    user_claude_dir(&env, &unimux_core::home::home_dir())
}

/// Whether [`sync_context`] would read the same from both states (most state changes touch none of it).
fn same_inputs(a: &Value, b: &Value) -> bool {
    let same = |key: &str| setting(a, key) == setting(b, key);
    ["providers", "customProviders", "endpoints", "mcpServers"].into_iter().all(same) && projects_of(a).eq(projects_of(b))
}

/// [`refresh`] whenever something the catalog depends on may have changed.
fn follow_changes(ctx: &Arc<AppContext>) {
    let weak = Arc::downgrade(ctx);
    ctx.state.on_change(move |change| {
        if !same_inputs(change.previous, &change.snapshot.state) {
            refresh_later(&weak);
        }
    });
    // A CLI was found or is gone: the built-in agents follow.
    let weak = Arc::downgrade(ctx);
    crate::commands::agents::cli_detector(ctx).on_change(move |_| refresh_later(&weak));
    if let Some(window) = ctx.app().and_then(|app| app.get_webview_window(crate::windows::MAIN)) {
        let weak = Arc::downgrade(ctx);
        window.on_window_event(move |event| {
            if matches!(event, WindowEvent::Focused(true)) {
                refresh_later(&weak);
            }
        });
    }
}

/// The catalog, after telling the windows when the agents or skills changed since the last look (at most every 2 s; the
/// folders of every project are looked at, so not on an async worker).
pub fn refresh(ctx: &Arc<AppContext>) -> Arc<CatalogStore> {
    let store = ensure_catalog(ctx);
    if store.refresh_if_changed() {
        emit_changed(ctx);
    }
    store
}

fn refresh_later(ctx: &Weak<AppContext>) {
    let ctx = ctx.clone();
    tauri::async_runtime::spawn_blocking(move || {
        if let Some(ctx) = ctx.upgrade() {
            refresh(&ctx);
        }
    });
}

/// Agents name skills and skills say who uses them, so a change of either tells both lists.
pub fn emit_changed(ctx: &AppContext) {
    for event in ["catalog:changed", "skills:changed"] {
        ctx.events.emit(Scope::Broadcast, event, Vec::new());
    }
}

/// How `agent_ref` starts a session; the error says what is wrong with the agent. Reads its file.
pub fn resolve_launch(ctx: &Arc<AppContext>, agent_ref: &str) -> Result<AgentLaunchSpec, CatalogError> {
    let store = ensure_catalog(ctx);
    let state = ctx.state.get();
    let parts = store.launch_parts(agent_ref, &launch_defaults(&state))?;
    let known = |id: &ProviderId| descriptor_of(&state, id.as_str()).is_some();
    let Some(provider) = ProviderId::new(&parts.provider).filter(known) else {
        let problem = CatalogProblem::new(ProblemCode::UnknownProvider, Some("unimux.provider"), &parts.provider);
        let message = format!("{agent_ref}: unknown provider {}", parts.provider);
        return Err(CatalogError { code: CatalogErrorCode::Invalid, problems: vec![problem], message });
    };
    refresh_later(&Arc::downgrade(ctx));
    Ok(AgentLaunchSpec {
        agent_ref: parts.agent_ref,
        provider,
        model: parts.model,
        permission: match parts.permission.as_str() {
            "full" => PermissionLevel::Full,
            "auto" => PermissionLevel::Auto,
            _ => PermissionLevel::Ask,
        },
        instructions: parts.instructions,
        skills: parts.skills,
        mcp_servers: parts.mcp_servers,
        agents_json: parts.agents_json,
        strict_mcp: parts.strict_mcp,
    })
}

/// [`resolve_launch`] for the chat service. The ref of a project agent names its project, so `_project_id` decides nothing yet.
pub fn launch_spec(ctx: &Arc<AppContext>, agent_ref: &str, _project_id: &str) -> Option<AgentLaunchSpec> {
    resolve_launch(ctx, agent_ref).ok()
}

/// The user's settings for what an agent file leaves open.
fn launch_defaults(state: &Value) -> LaunchDefaults {
    let permission = match AgentModeSettings::from_json(setting(state, "agentMode")).default_permission {
        PermissionLevel::Ask => "ask",
        PermissionLevel::Auto => "auto",
        PermissionLevel::Full => "full",
    };
    let providers = setting(state, "providers").and_then(Value::as_object).into_iter().flatten();
    let models = providers.filter_map(|(id, prefs)| Some((id.clone(), prefs.get("defaultModel")?.as_str()?.to_string())));
    LaunchDefaults { default_permission: permission.into(), provider_models: models.collect() }
}

#[cfg(test)]
#[path = "catalog_wiring_tests.rs"]
mod tests;
