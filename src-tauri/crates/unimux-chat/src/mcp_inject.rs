//! The user's own MCP servers (`McpGrant::servers`, `McpServerDef` JSON) in the form each provider takes them. Nothing is
//! passed on yet: plan 09 (AD-3) fills these in.
use serde_json::{Map, Value};

/// Entries of `mcpServers` in Claude's `--mcp-config`.
pub fn claude_entries(_servers: &[Value]) -> Map<String, Value> {
    Map::new()
}

/// Config overrides of Codex: dotted key and value.
pub fn codex_overrides(_servers: &[Value]) -> Vec<(String, Value)> {
    Vec::new()
}

/// Entries of `mcpServers` in ACP's `session/new`; `http` says that the agent takes HTTP servers.
pub fn acp_servers(_servers: &[Value], _http: bool) -> Vec<Value> {
    Vec::new()
}
