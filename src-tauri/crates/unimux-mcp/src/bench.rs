//! The MCP catalog sizes per client and role (feature `fake-automation`): the fixed bench state, the tool host over the
//! stand-in automation service and app, and the size of what the model sees (tool definitions plus instructions). The
//! example `mcp_bench` prints [`catalog_dump`] and serves the same host over HTTP for scripts/mcp-bench.mjs; the token
//! budget test compares the dump with the frozen 1.2.8 baseline (test/fixtures/mcp-budget-1.2.8.json).

use std::sync::Arc;

use serde_json::{Map, Value, json};
use unimux_core::js_json::stringify;
use unimux_core::utf16;

use crate::apptools::fake::FakeApp;
use crate::catalog;
use crate::fake::FakeAutomation;
use crate::host::McpTools;
use crate::tools::ToolHost;

/// The bench cells: (role, cell ID).
pub const BENCH_CELLS: [(&str, &str); 3] =
    [("coordinator", "bench-lead"), ("worker", "bench-worker"), ("member", "bench-member")];

/// Characters per token of the estimate.
pub const DIVISOR: f64 = 3.6;

/// The actor whose list a role's row of the dump measures: the bench cell, a thread for `agentSession`.
const BENCH_THREAD: &str = "thread:bench-thread";

/// Project `Bench` with one grid of three Claude cells: `Lead` (coordinator), `Worker` (worker) and `Member` (no role).
pub fn bench_state() -> Value {
    let [(_, lead), (_, worker), (_, member)] = BENCH_CELLS;
    json!({ "version": 1,
        "projects": [{ "id": "bench", "name": "Bench", "path": "/bench", "tabs": [{ "id": "bench-grid", "name": "Team", "cells": [
            { "id": lead, "name": "Lead", "profileId": "claude", "role": "coordinator" },
            { "id": worker, "name": "Worker", "profileId": "claude", "role": "worker" },
            { "id": member, "name": "Member", "profileId": "claude" }] }] }],
        "profiles": [{ "id": "claude", "name": "Claude", "cli": "claude" }, { "id": "shell", "name": "Terminal", "cli": "shell" }],
        "automation": { "paused": false, "tasks": [], "messages": [], "events": [] }, "settings": {} })
}

/// The tool host over the stand-in automation service and app on [`bench_state`], or without the app (the team tools alone).
pub fn bench_host(app_tools: bool) -> Arc<McpTools<FakeAutomation>> {
    let automation = Arc::new(FakeAutomation::with_state(bench_state()));
    if app_tools { McpTools::with_app(automation, Arc::new(FakeApp::new())) } else { McpTools::new(automation) }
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

/// `{version, divisor, variants: {"<client>/<role>": size}, appToolsOff: {coordinator, worker}}`, variant keys sorted.
pub fn catalog_dump() -> Value {
    let on = bench_host(true);
    let mut rows: Vec<(String, Value)> = catalog::variants()
        .map(|v| {
            let key = v.key();
            let role = key.split_once('/').map_or("", |(_, role)| role);
            let actor = BENCH_CELLS.iter().find(|(r, _)| *r == role).map_or(BENCH_THREAD, |(_, cell)| cell);
            let size = variant_size(&on.tools_for(actor, v.client), &on.instructions_for(actor, v.client));
            (key, size.to_json())
        })
        .collect();
    rows.sort_by(|a, b| a.0.cmp(&b.0));
    let variants: Map<String, Value> = rows.into_iter().collect();
    // The sizes of the team tools alone.
    let off = bench_host(false);
    let mut app_tools_off = Map::new();
    for (role, cell) in BENCH_CELLS.iter().filter(|(role, _)| *role != "member") {
        app_tools_off.insert(role.to_string(), variant_size(&off.tools(cell), &off.instructions(cell)).to_json());
    }
    json!({ "version": 1, "divisor": DIVISOR, "variants": variants, "appToolsOff": app_tools_off })
}
