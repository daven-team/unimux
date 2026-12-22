//! The user's own MCP servers in the form each provider takes them. The unimux server itself is added by the adapters.
use serde_json::Value;

/// `mcpServers` entries of an ACP session for the servers of a grant; `http`: the agent takes HTTP servers.
pub fn acp_servers(_servers: &[Value], _http: bool) -> Vec<Value> {
    Vec::new()
}
