//! Who a caller of the `dashboard` MCP group is to the Dashboard, and so what it owns: a terminal cell by its ID; an Agent
//! mode thread of a named agent by the agent, so that each of its threads goes on with the same cards; one of a built-in agent
//! by the thread, or by the routine that started it: a routine starts a new thread every time, and all of them go on with what
//! any of them added.

use unimux_chat::{AutomationOrigin, ChatThread, ThreadFilter};
use unimux_dashboard::model::OwnerKind;
use unimux_dashboard::{Actor, Dashboard};
use unimux_mcp::apptools::THREAD_ACTOR_PREFIX;
use unimux_mcp::{AppCall, OpError};

use crate::context::AppContext;
use crate::mcp_app::AppBridge;
use crate::mcp_app::caller::{caller_of, cell_name, thread_name};

pub const NO_OWNER: &str = "Dashboard changes need a cell or chat token.";
/// The refs of the agents every provider has without a definition.
const BUILTIN_PREFIX: &str = "builtin:";
/// A routine owns as `OwnerKind::Thread` with this before its ID (`ROUTINE_OWNER` in dashboard.ts). No thread has such an ID, and
/// a unimux that does not know it keeps the card.
const ROUTINE_OWNER: &str = "routine:";

/// The routine behind the owner of a card or page.
pub fn routine_of(kind: OwnerKind, id: &str) -> Option<&str> {
    id.strip_prefix(ROUTINE_OWNER).filter(|_| kind == OwnerKind::Thread)
}

/// The thread of a routine that takes a request: the newest one, an open one before the archived.
pub fn routine_thread(threads: Vec<ChatThread>, routine: &str) -> Option<ChatThread> {
    let its = |thread: &ChatThread| matches!(&thread.automation, Some(AutomationOrigin::Routine { routine_id, .. }) if routine_id == routine);
    threads.into_iter().filter(its).max_by_key(|thread| (!thread.archived, thread.created_at))
}

/// What a caller is to the Dashboard.
#[derive(Debug, Clone)]
pub struct Owner {
    /// Owns what the caller adds.
    pub actor: Actor,
    /// What else it may change: a thread of a routine what that thread added before routines owned anything, and what the
    /// routine added while it ran a built-in agent.
    also: Vec<Actor>,
}

impl Owner {
    pub fn owns(&self, kind: OwnerKind, id: &str) -> bool {
        self.as_owner(kind, id).is_some()
    }

    fn as_owner(&self, kind: OwnerKind, id: &str) -> Option<&Actor> {
        std::iter::once(&self.actor).chain(&self.also).find(|actor| actor.owner_kind == kind && actor.owner_id == id)
    }

    /// As whom the caller changes a card or page. One that is not its own is refused by the change.
    pub fn for_item(&self, dashboard: &Dashboard, id: &str) -> Actor {
        let card = dashboard.cards.iter().find(|card| card.id == id).map(|card| (card.owner_kind, &card.owner_id));
        let page = || dashboard.pages.iter().find(|page| page.id == id).map(|page| (page.owner_kind, &page.owner_id));
        let owner = card.or_else(page).and_then(|(kind, id)| self.as_owner(kind, id));
        owner.unwrap_or(&self.actor).clone()
    }
}

/// The owner behind a call and its project. A thread that is gone is refused.
pub async fn owner_of(bridge: &AppBridge, call: &AppCall) -> Result<(Owner, Option<String>), OpError> {
    let caller = caller_of(bridge, &call.cell).await;
    let Some(thread) = call.cell.strip_prefix(THREAD_ACTOR_PREFIX) else {
        let owner = Owner { actor: Actor::agent(OwnerKind::Cell, &call.cell), also: Vec::new() };
        return Ok((owner, caller.and_then(|c| c.project_id)));
    };
    let caller = caller.ok_or_else(|| OpError::message(NO_OWNER))?;
    let thread = Actor::agent(OwnerKind::Thread, thread);
    let routine = caller.routine.map(|id| Actor::agent(OwnerKind::Thread, &format!("{ROUTINE_OWNER}{id}")));
    let owner = match (caller.agent_ref.filter(|agent| !agent.starts_with(BUILTIN_PREFIX)), routine) {
        (Some(agent), routine) => Owner { actor: Actor::agent(OwnerKind::Agent, &agent), also: routine.into_iter().collect() },
        (None, Some(routine)) => Owner { actor: routine, also: vec![thread] },
        (None, None) => Owner { actor: thread, also: Vec::new() },
    };
    Ok((owner, caller.project_id))
}

/// What the questions about scripts call an owner: the cell, conversation or routine by its name, an agent by the last part of
/// its ref; the ID of one that is gone.
pub fn owner_label(ctx: &AppContext, kind: OwnerKind, id: &str) -> String {
    let threads = || {
        let all = ThreadFilter { include_archived: true, ..ThreadFilter::default() };
        crate::chat_wiring::chat_if_running(ctx).map(|chat| chat.list(&all)).unwrap_or_default()
    };
    let name = match (kind, routine_of(kind, id)) {
        (_, Some(routine)) => {
            let routines = ctx.routines.get().map(|service| service.engine.list()).unwrap_or_default();
            let name = routines.into_iter().find(|r| r.id == routine).map(|r| r.name.trim().to_owned());
            name.filter(|name| !name.is_empty()).or_else(|| routine_thread(threads(), routine).as_ref().map(thread_name))
        }
        (OwnerKind::Cell, _) => cell_name(&ctx.state.get(), id),
        (OwnerKind::Thread, _) => threads().iter().find(|thread| thread.id.0 == id).map(thread_name),
        (OwnerKind::Agent, _) => id.rsplit(':').next().filter(|name| !name.is_empty()).map(str::to_owned),
    };
    name.unwrap_or_else(|| id.to_owned())
}
