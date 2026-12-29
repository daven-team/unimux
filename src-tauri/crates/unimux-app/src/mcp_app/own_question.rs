//! Whether unimux itself asks about a call that a chat makes ([`Pass::AsksItself`], [`Pass::MayAsk`]): then the permission card of
//! Claude would be the second question about one act. Each group answers with the same function its handler decides by, and in
//! doubt it says no: then the card asks. While the user turned the questions of unimux off, only those count that it asks
//! whatever the settings say.

use unimux_mcp::AppCall;
use unimux_mcp::approval::thread_key;
use unimux_mcp::apptools::{Gate, asks, find};
use unimux_mcp::unasked::{OwnCall, Pass, SAVE_PRESET};

use super::{AppBridge, agents, dashboard, db, db_query, git, guard, routines, skills, waits, workflows};

pub async fn is_sure(bridge: &AppBridge, thread: &str, own: OwnCall) -> bool {
    let gate = match own.pass {
        // The form that opens is the question.
        Pass::AsksItself if own.tool == "mcpServers" && own.args["action"] == "requestAdd" => return true,
        Pass::AsksItself | Pass::MayAsk => gate_of(bridge, thread, own).await,
        Pass::Open | Pass::OwnProject | Pass::Harmless | Pass::Control => None,
    };
    gate.is_some_and(|gate| asks(gate, &bridge.state()))
}

/// Whether the call needs nobody's yes: neither unimux nor the card of Claude asks about it.
pub async fn is_free(bridge: &AppBridge, thread: &str, own: &OwnCall) -> bool {
    let action = own.args["action"].as_str().unwrap_or_default();
    own.tool == "agents" && agents::is_free(bridge, &call_of(thread, own, action)).await
}

/// The call as its handler will get it.
fn call_of(thread: &str, own: &OwnCall, action: &str) -> AppCall {
    AppCall {
        cell: thread_key(thread),
        group: own.tool.clone(),
        action: action.to_string(),
        args: own.args.clone(),
        cancel: Default::default(),
        progress: None,
        pinned: Default::default(),
        unanswered: Default::default(),
        refusal: Default::default(),
        gone: Default::default(),
        owed: Default::default(),
    }
}

/// The strictest gate of the questions about the call.
async fn gate_of(bridge: &AppBridge, thread: &str, own: OwnCall) -> Option<Gate> {
    if own.tool == SAVE_PRESET {
        return Some(Gate::Confirm);
    }
    let action = own.args["action"].as_str().unwrap_or_default();
    let gate = find(&own.tool, action)?.gate;
    let call = call_of(thread, &own, action);
    let always = |asks: bool| asks.then_some(Gate::AlwaysConfirm);
    match (call.group.as_str(), call.action.as_str()) {
        // The passwords that go out with it are asked about in the same card.
        ("ssh", "removeIdentity") => guard::asks_itself(bridge, &call).await.or(Some(gate)),
        _ if own.pass == Pass::AsksItself => Some(gate),
        ("databases", "query") => always(db_query::changes(&bridge.state(), &call.args)),
        ("databases", _) => always(db::update_asks(bridge, &call).await),
        ("projects" | "ssh" | "grids" | "library", _) => guard::asks_itself(bridge, &call).await,
        ("skills", _) => skills::asks_itself(bridge, &call).await,
        ("agents", _) => agents::asks_itself(bridge, &call).await,
        ("routines", _) => always(routines::run_asks(bridge, &call).await.unwrap_or(false)),
        ("workflows", _) => always(workflows::run_asks(bridge, &call).await.unwrap_or(false)),
        ("waits", _) => always(waits::create_asks(bridge, &call).await.unwrap_or(false)),
        ("git", _) => git::asks_itself(bridge, &call).await.then_some(Gate::Confirm),
        ("dashboard", _) => always(dashboard::refresh_asks(bridge, &call).await),
        _ => None,
    }
}
