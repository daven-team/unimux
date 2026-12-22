//! 1.3.0: who calls an app tool: a terminal cell (the token key is its ID) or an Agent mode thread (`thread:<threadId>`).

use serde_json::{Value, json};
use unimux_chat::adapter::PermissionLevel;
use unimux_chat::{ChatThread, ThreadFilter};
use unimux_mcp::apptools::THREAD_ACTOR_PREFIX;
use unimux_mcp::service::model;

use super::AppBridge;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CallerKind {
    Cell,
    Thread,
}

/// The agent behind a call, as the groups need it.
#[derive(Debug, Clone, PartialEq)]
pub struct Caller {
    pub kind: CallerKind,
    /// The cell's or thread's own ID (a thread's without the prefix of its token key).
    pub id: String,
    /// What the dialogs call it: the cell's name, else its profile's; the thread's title, else its agent.
    pub name: String,
    pub color: Option<String>,
    pub project_id: Option<String>,
    /// How many agents stand between the user and this one (0: the user started it).
    pub depth: u32,
    pub provider: Option<String>,
    /// A terminal cell counts as `Auto`.
    pub permission: PermissionLevel,
    pub agent_ref: Option<String>,
    /// The CLI's own session, when one started.
    pub session_id: Option<String>,
    pub user_started: bool,
    /// The worktree unimux made for it.
    pub worktree: Option<String>,
    /// The folder it was started in.
    pub dir: Option<String>,
}

fn text(v: Option<&Value>) -> Option<String> {
    v.and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()).map(str::to_string)
}

/// The caller behind a token key; `None` for a cell or thread that is gone (and for every thread while Agent mode is off).
pub async fn caller_of(bridge: &AppBridge, actor: &str) -> Option<Caller> {
    match actor.strip_prefix(THREAD_ACTOR_PREFIX) {
        Some(thread) => thread_caller(bridge, thread).await,
        None => cell_caller(&bridge.state(), actor),
    }
}

fn cell_caller(state: &Value, cell: &str) -> Option<Caller> {
    let (project, _, c) = model::find(state, cell)?;
    let profile = c
        .get("profileId")
        .and_then(|id| state.get("profiles")?.as_array()?.iter().find(|p| p.get("id") == Some(id)))
        .unwrap_or(&Value::Null);
    Some(Caller {
        kind: CallerKind::Cell,
        id: cell.to_string(),
        name: text(c.get("name")).or_else(|| text(profile.get("name"))).unwrap_or_else(|| cell.to_string()),
        color: text(c.get("color")),
        project_id: text(project.get("id")),
        depth: 0,
        provider: text(profile.get("cli")),
        permission: PermissionLevel::Auto,
        agent_ref: text(c.get("agentRef")),
        session_id: text(c.pointer("/session/id")),
        user_started: true,
        worktree: text(c.pointer("/worktree/path")),
        dir: text(c.get("dir")),
    })
}

/// What the dialogs call a cell; `None` for one that is gone.
pub fn cell_name(state: &Value, cell: &str) -> Option<String> {
    cell_caller(state, cell).map(|c| c.name)
}

/// What the dialogs call a thread: its title, else its agent.
pub fn thread_name(t: &ChatThread) -> String {
    if t.title.trim().is_empty() { t.agent_ref.clone() } else { t.title.trim().to_string() }
}

async fn thread_caller(bridge: &AppBridge, id: &str) -> Option<Caller> {
    let t = threads(bridge, None).await.into_iter().find(|t| t.id.0 == id)?;
    Some(Caller {
        kind: CallerKind::Thread,
        name: thread_name(&t),
        id: t.id.0,
        color: None,
        project_id: Some(t.project_id).filter(|p| !p.is_empty()),
        depth: t.spawn.as_ref().map_or(0, |s| s.depth),
        provider: Some(t.provider.as_str().to_string()),
        permission: t.permission,
        agent_ref: Some(t.agent_ref),
        session_id: t.provider_session_id,
        user_started: t.spawn.is_none(),
        worktree: t.worktree.map(|w| w.path).filter(|p| !p.is_empty()),
        dir: Some(t.cwd).filter(|d| !d.is_empty()),
    })
}

/// The threads of a project (of every project without one), archived ones included, newest first; none while Agent mode is
/// off.
pub(super) async fn threads(bridge: &AppBridge, project_id: Option<&str>) -> Vec<ChatThread> {
    let filter = ThreadFilter { project_id: project_id.map(str::to_string), include_archived: true, ..ThreadFilter::default() };
    let list = bridge.core("chat:list", vec![json!(filter)]).await.unwrap_or(Value::Null);
    serde_json::from_value(list).unwrap_or_default()
}
