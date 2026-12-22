//! The MCP catalog sizes per client and role (feature `fake-automation`): the fixed bench state, the tool host over the
//! stand-in automation service and app, and the size of what the model sees (tool definitions plus instructions). The
//! example `mcp_bench` prints [`catalog_dump`] and serves the same host over HTTP for scripts/mcp-bench.mjs; the token
//! budget test compares the dump with the frozen 1.2.8 baseline (test/fixtures/mcp-budget-1.2.8.json).

use std::sync::Arc;

use serde_json::{Map, Value, json};
use unimux_core::js_json::stringify;
use unimux_core::utf16;

use crate::apptools::fake::FakeApp;
use crate::fake::FakeAutomation;
use crate::host::McpTools;
use crate::tools::ToolHost;

/// The bench cells: (role, cell ID).
pub const BENCH_CELLS: [(&str, &str); 3] =
    [("coordinator", "bench-lead"), ("worker", "bench-worker"), ("member", "bench-member")];

/// Characters per token of the estimate.
pub const DIVISOR: f64 = 3.6;

/// The clients a catalog variant is listed for (1.2.8 lists the same tools for every client).
const CLIENTS: [&str; 3] = ["claude", "codex", "acp"];

/// Project `Bench` with one grid of three Claude cells: `Lead` (coordinator), `Worker` (worker) and `Member` (no role);
/// `settings.agentTools` is `app_tools`.
pub fn bench_state(app_tools: bool) -> Value {
    let [(_, lead), (_, worker), (_, member)] = BENCH_CELLS;
    json!({ "version": 1,
        "projects": [{ "id": "bench", "name": "Bench", "path": "/bench", "tabs": [{ "id": "bench-grid", "name": "Team", "cells": [
            { "id": lead, "name": "Lead", "profileId": "claude", "role": "coordinator" },
            { "id": worker, "name": "Worker", "profileId": "claude", "role": "worker" },
            { "id": member, "name": "Member", "profileId": "claude" }] }] }],
        "profiles": [{ "id": "claude", "name": "Claude", "cli": "claude" }, { "id": "shell", "name": "Terminal", "cli": "shell" }],
        "automation": { "paused": false, "tasks": [], "messages": [], "events": [] },
        "settings": { "agentTools": app_tools } })
}

/// The tool host over the stand-in automation service and app on [`bench_state`].
pub fn bench_host(app_tools: bool) -> Arc<McpTools<FakeAutomation>> {
    McpTools::with_app(Arc::new(FakeAutomation::with_state(bench_state(app_tools))), Arc::new(FakeApp::new()))
}

/// The size of one catalog variant.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct VariantSize {
    pub tools: usize,
    pub tools_chars: usize,
    pub instructions_chars: usize,
    pub tokens: u64,
}

impl VariantSize {
    pub fn to_json(&self) -> Value {
        json!({
            "tools": self.tools,
            "toolsChars": self.tools_chars,
            "instructionsChars": self.instructions_chars,
            "tokens": self.tokens,
        })
    }
}

/// The size of the tools as the model sees them (`[{name, description, input_schema}]`) and of the instructions (as a JSON
/// string), in UTF-16 units; tokens = characters / [`DIVISOR`], rounded.
pub fn variant_size(tools: &[Value], instructions: &str) -> VariantSize {
    let model_facing: Vec<Value> = tools
        .iter()
        .map(|t| json!({ "name": t["name"], "description": t["description"], "input_schema": t["inputSchema"] }))
        .collect();
    let tools_chars = utf16::len(&stringify(&Value::Array(model_facing)));
    let instructions_chars = utf16::len(&stringify(&json!(instructions)));
    let tokens = ((tools_chars + instructions_chars) as f64 / DIVISOR).round() as u64;
    VariantSize { tools: tools.len(), tools_chars, instructions_chars, tokens }
}

fn size_of(host: &McpTools<FakeAutomation>, cell: &str) -> VariantSize {
    variant_size(&host.tools(cell), &host.instructions(cell))
}

/// `{version, divisor, variants: {"<client>/<role>": size}, appToolsOff: {coordinator, worker}}`, variant keys sorted.
pub fn catalog_dump() -> Value {
    let on = bench_host(true);
    let mut keys: Vec<(String, &str)> = CLIENTS
        .iter()
        .flat_map(|client| BENCH_CELLS.iter().map(move |(role, cell)| (format!("{client}/{role}"), *cell)))
        .collect();
    keys.sort();
    let variants: Map<String, Value> = keys.into_iter().map(|(key, cell)| (key, size_of(&on, cell).to_json())).collect();
    // Without the app tools a cell without a role has no MCP at all.
    let off = bench_host(false);
    let mut app_tools_off = Map::new();
    for (role, cell) in BENCH_CELLS.iter().filter(|(role, _)| *role != "member") {
        app_tools_off.insert(role.to_string(), size_of(&off, cell).to_json());
    }
    json!({ "version": 1, "divisor": DIVISOR, "variants": variants, "appToolsOff": app_tools_off })
}
