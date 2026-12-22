//! The user's own MCP servers in the form each provider takes them. The unimux server itself is added by the adapters.

use serde_json::Value;

/// `config` overrides of a Codex thread (`mcp_servers.<name>.<key>`) for the servers of a grant.
pub fn codex_overrides(_servers: &[Value]) -> Vec<(String, Value)> {
    Vec::new()
}
