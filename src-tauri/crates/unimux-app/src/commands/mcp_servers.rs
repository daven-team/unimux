//! Commands of the `mcp_servers` domain (mcpServers:*): owned by plan 09 (catalog and MCP).

use std::sync::Arc;

use unimux_ipc::RouterBuilder;

use crate::context::AppContext;

pub fn register(_r: &mut RouterBuilder, _ctx: &Arc<AppContext>) {}
