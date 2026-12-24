//! Who a caller of the `dashboard` MCP group is to the Dashboard, and so what it owns: a terminal cell by its ID; an Agent
//! mode thread of a built-in agent by the thread; one of a named agent by the agent, so that each of its threads (a routine
//! starts a new one every time) goes on with the same cards.

use unimux_chat::ThreadFilter;
use unimux_dashboard::Actor;
use unimux_dashboard::model::OwnerKind;
use unimux_mcp::apptools::THREAD_ACTOR_PREFIX;
use unimux_mcp::{AppCall, OpError};

use crate::catalog_wiring::name_of_agent;
use crate::context::AppContext;
use crate::mcp_app::AppBridge;
use crate::mcp_app::caller::{caller_of, cell_name, thread_name};

pub const NO_OWNER: &str = "Dashboard changes need a cell or chat token.";
/// The refs of the agents every provider has without a definition.
const BUILTIN_PREFIX: &str = "builtin:";

/// The owner behind a call and its project. A thread that is gone is refused.
pub async fn actor_of(bridge: &AppBridge, call: &AppCall) -> Result<(Actor, Option<String>), OpError> {
    let caller = caller_of(bridge, &call.cell).await;
    let Some(thread) = call.cell.strip_prefix(THREAD_ACTOR_PREFIX) else {
        return Ok((Actor::agent(OwnerKind::Cell, &call.cell), caller.and_then(|c| c.project_id)));
    };
    let caller = caller.ok_or_else(|| OpError::message(NO_OWNER))?;
    let actor = match caller.agent_ref.as_deref() {
        Some(agent) if !agent.starts_with(BUILTIN_PREFIX) => Actor::agent(OwnerKind::Agent, agent),
        _ => Actor::agent(OwnerKind::Thread, thread),
    };
    Ok((actor, caller.project_id))
}

/// What the questions about scripts call an owner: the cell or conversation by its name, an agent by the name the
/// window shows; the ID of one that is gone.
pub fn owner_label(ctx: &AppContext, kind: OwnerKind, id: &str) -> String {
    let name = match kind {
        OwnerKind::Cell => cell_name(&ctx.state.get(), id),
        OwnerKind::Thread => {
            let all = ThreadFilter { include_archived: true, ..ThreadFilter::default() };
            let threads = crate::chat_wiring::chat_if_running(ctx).map(|chat| chat.list(&all)).unwrap_or_default();
            threads.iter().find(|thread| thread.id.0 == id).map(thread_name)
        }
        OwnerKind::Agent => Some(name_of_agent(ctx, id)).filter(|name| !name.is_empty()),
    };
    name.unwrap_or_else(|| id.to_owned())
}
