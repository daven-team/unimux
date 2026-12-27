//! The seam between the tool layer (M2) and the automation service (M3: automation.ts AutomationService). The tool layer
//! reads the state, asks for a cell's role and runs operations; M3 implements [`Automation`] over the StateController.

use std::collections::HashSet;
use std::sync::Arc;

use parking_lot::Mutex;
use serde_json::Value;
pub use tokio_util::sync::CancellationToken;

use crate::approval::{thread_key, thread_of};
use crate::catalog::Role;
use crate::tools::BoxFuture;
use crate::zod::{self, Issue};

/// A failed operation, as AutomationService.execute throws it.
#[derive(Debug, Clone, PartialEq)]
pub enum OpError {
    /// An Error with this message.
    Message(String),
    /// The argument schema refused the input (a ZodError).
    Invalid(Vec<Issue>),
    /// The call's signal fired (an AbortError).
    Aborted,
}

impl OpError {
    pub fn message(text: impl Into<String>) -> Self {
        OpError::Message(text.into())
    }
    /// mcpTools.ts describeError.
    pub fn describe(&self) -> String {
        match self {
            OpError::Message(m) => m.clone(),
            OpError::Invalid(issues) => zod::describe(issues),
            OpError::Aborted => crate::tools::ABORTED.to_string(),
        }
    }
}

/// What the tool layer needs from the automation service.
pub trait Automation: Send + Sync + 'static {
    /// The current state (AppState as JSON), read fresh for every use like `service.state.get()`.
    fn state(&self) -> Arc<Value>;
    /// AutomationService.roleOf: the cell's MCP role, None while MCP is disabled for it (see [`role_in_state`]).
    fn role_of(&self, cell: &str) -> Option<Role>;
    /// 1.3.0: how the agent and its project are called: a cell of the state, or a team thread the service knows.
    fn card(&self, actor: &str) -> Option<ActorCard> {
        card_in_state(&self.state(), actor)
    }
    /// AutomationService.promptsShown: the task prompts read_inbox has shown the cell's agent in full during this run of
    /// its CLI (the service clears it when the agent starts again).
    fn prompts_shown(&self, cell: &str) -> Arc<Mutex<HashSet<String>>>;
    /// AutomationService.execute(operation, input, actorId, signal): parses the input with
    /// [`crate::schemas::operation`] first, then runs the operation with the actor's permissions. `cancel` is the
    /// signal the 1.1.4 tool passes (wait_for and the legacy names), None where it passes none.
    fn execute(
        &self,
        op: &str,
        args: Value,
        actor: &str,
        cancel: Option<CancellationToken>,
    ) -> BoxFuture<'static, Result<Value, OpError>>;
    /// 1.2.8: [`Self::execute`] of a grid operation (create_grid, add_agents, update_grid, close_grid) with the app tools'
    /// scope. Only the MCP host calls it: the scope never travels in the arguments, so an agent cannot claim it (the
    /// operations' schemas refuse an `app` key). The default ignores the scope (test doubles without grids).
    fn execute_app(&self, op: &str, args: Value, actor: &str, scope: AppScope) -> BoxFuture<'static, Result<Value, OpError>> {
        let _ = scope;
        self.execute(op, args, actor, None)
    }
    /// 1.3.0: why an operation would not run in a pause: its own refusal, or that automation is paused, also when it is not
    /// any more; `None` when a pause does not hold it. Nothing changes. For what the MCP host asks the user about first.
    fn look(&self, _op: &str, _args: Value, _actor: &str) -> BoxFuture<'static, Option<OpError>> {
        Box::pin(async { Some(OpError::message(crate::service::PAUSED)) })
    }
}

/// An agent's name and project, as its state or thread holds them.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct ActorCard {
    pub name: Option<Value>,
    pub project_id: Option<Value>,
    pub project_name: Option<Value>,
}

/// [`Automation::card`] of a cell.
pub fn card_in_state(state: &Value, cell: &str) -> Option<ActorCard> {
    let (project, _, cell) = find_cell(state, cell)?;
    Some(ActorCard {
        name: cell.get("name").cloned(),
        project_id: project.get("id").cloned(),
        project_name: project.get("name").cloned(),
    })
}

/// 1.2.8: how a grid operation of an agent runs with the app tools' scope (every agent cell, every project).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AppScope {
    /// The app tools' scope; what needs the user's OK (team cells, closing running cells) is answered with a request to ask.
    Scope,
    /// The scope, and the user allowed what the service asked for.
    Confirmed,
    /// 1.3.0: the same, and the question said that the caller will lead the agents.
    ConfirmedLead,
}

impl AppScope {
    pub(crate) fn mark(self) -> &'static str {
        match self {
            Self::Scope => "scope",
            Self::Confirmed => "confirmed",
            Self::ConfirmedLead => "lead",
        }
    }
}

/// shared/state.ts findCell: the project, tab and cell of a cell ID.
pub fn find_cell<'a>(state: &'a Value, cell: &str) -> Option<(&'a Value, &'a Value, &'a Value)> {
    for project in state.get("projects")?.as_array()? {
        let Some(tabs) = project.get("tabs").and_then(Value::as_array) else { continue };
        for tab in tabs {
            let Some(cells) = tab.get("cells").and_then(Value::as_array) else { continue };
            if let Some(c) = cells.iter().find(|c| crate::js::is_str(c.get("id"), cell)) {
                return Some((project, tab, c));
            }
        }
    }
    None
}

/// What the actor id of an Agent mode thread starts with; a cell's is its bare ID.
pub const THREAD_PREFIX: &str = crate::apptools::THREAD_ACTOR_PREFIX;

/// The actor id of a thread.
pub fn thread_actor(thread_id: &str) -> String {
    thread_key(thread_id)
}

/// The thread of an actor id; `None` for a cell.
pub fn as_thread(actor: &str) -> Option<&str> {
    thread_of(actor).filter(|id| !id.is_empty())
}

/// shared/state.ts getProfile: the profile of the ID, else the shell profile, else the first.
pub fn profile<'a>(state: &'a Value, id: Option<&Value>) -> Option<&'a Value> {
    let profiles = state.get("profiles")?.as_array()?;
    profiles
        .iter()
        .find(|p| crate::js::strict_eq(p.get("id"), id))
        .or_else(|| profiles.iter().find(|p| crate::js::is_str(p.get("cli"), "shell")))
        .or_else(|| profiles.first())
}

/// Whether a cell may use MCP: every one that is no SSH cell. The profile is not looked at (see [`role_in_state`] for the
/// full check).
pub fn mcp_cell(cell: &Value) -> bool {
    !crate::js::truthy(cell.get("ssh"))
}

/// AutomationService.roleOf over a state: the cell exists, is no SSH cell and its profile is not a shell; its role, or
/// [`Role::Member`] for a cell without one.
pub fn role_in_state(state: &Value, cell: &str) -> Option<Role> {
    let (_, _, c) = find_cell(state, cell)?;
    if !mcp_cell(c) {
        return None;
    }
    // No profile at all: `getProfile(...).cli` threw, and roleOf answered undefined.
    let profile = profile(state, c.get("profileId"))?;
    if crate::js::is_str(profile.get("cli"), "shell") {
        return None;
    }
    let role = c.get("role");
    if !crate::js::truthy(role) {
        return Some(Role::Member);
    }
    // A stored role is a team role; "member" is only ever derived.
    role.and_then(Value::as_str).and_then(Role::parse).filter(|r| *r != Role::Member)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn thread_actor_round_trip() {
        assert_eq!(thread_actor("0f8e"), "thread:0f8e");
        assert_eq!(as_thread("thread:0f8e"), Some("0f8e"));
        assert_eq!(as_thread("0f8e"), None);
        assert_eq!(as_thread("thread:"), None);
    }
}
