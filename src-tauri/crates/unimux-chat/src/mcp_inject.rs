//! The user's own MCP servers (`McpGrant::servers`, the JSON of `user_mcp::to_grant_json`) in the form each provider takes
//! them.
use serde_json::{Map, Value};
use unimux_agents::launch::user_mcp::{self, McpTransport, from_grant_json};

/// Entries of `mcpServers` in Claude's `--mcp-config`. A secret is named, never written out: its value is in the env.
pub fn claude_entries(servers: &[Value]) -> Map<String, Value> {
    user_mcp::claude_entries(&from_grant_json(servers))
}

/// Config overrides of Codex: dotted key and value. A secret is named, never written out: its value is in the env.
pub fn codex_overrides(servers: &[Value]) -> Vec<(String, Value)> {
    user_mcp::codex_config(&from_grant_json(servers))
}

/// Entries of `mcpServers` in ACP's `session/new`, secret values included; `http` says that the agent takes HTTP servers. Then
/// the names of the servers it does not take.
pub fn acp_servers(servers: &[Value], http: bool) -> (Vec<Value>, Vec<String>) {
    let (taken, left_out): (Vec<_>, Vec<_>) =
        from_grant_json(servers).into_iter().partition(|s| http || s.def.transport == McpTransport::Stdio);
    (user_mcp::acp_servers(&taken), left_out.into_iter().map(|s| s.def.name).collect())
}
