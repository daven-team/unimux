//! Whether unimux itself asks about a call that it asks about only sometimes ([`unimux_mcp::unasked::Pass::MayAsk`]): then the permission card of
//! Claude would be the second question about one act. Each group answers with the same function its handler decides by, and in
//! doubt it says no: then the card asks.

use unimux_mcp::AppCall;
use unimux_mcp::approval::thread_key;
use unimux_mcp::apptools::Gate;
use unimux_mcp::unasked::OwnCall;

use super::{AppBridge, agents, dashboard, db, db_query, git, guard, routines, skills, workflows};

pub async fn is_sure(bridge: &AppBridge, thread: &str, own: OwnCall) -> bool {
    let action = own.args["action"].as_str().unwrap_or_default().to_string();
    let Some(def) = unimux_mcp::apptools::find(&own.tool, &action) else { return false };
    debug_assert!(matches!(def.gate, Gate::Read | Gate::Write), "the registry asks about {} {action} itself", own.tool);
    let call = AppCall {
        cell: thread_key(thread),
        group: own.tool,
        action,
        args: own.args,
        cancel: Default::default(),
        progress: None,
        pinned: Default::default(),
        unanswered: Default::default(),
        refusal: Default::default(),
        gone: Default::default(),
        owed: Default::default(),
    };
    match (call.group.as_str(), call.action.as_str()) {
        ("databases", "query") => db_query::changes(&bridge.state(), &call.args),
        ("databases", _) => db::update_asks(bridge, &call).await,
        ("projects" | "ssh" | "grids" | "library", _) => guard::asks_itself(bridge, &call).await,
        ("skills", _) => skills::asks_itself(bridge, &call).await,
        ("agents", _) => agents::asks_itself(bridge, &call).await,
        ("routines", _) => routines::run_asks(bridge, &call).await.unwrap_or(false),
        ("workflows", _) => workflows::run_asks(bridge, &call).await.unwrap_or(false),
        ("git", _) => git::asks_itself(bridge, &call).await,
        ("dashboard", _) => dashboard::refresh_asks(bridge, &call).await,
        _ => false,
    }
}
