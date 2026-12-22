//! The MCP catalog sizes per client and role (test/fixtures/mcp-catalog-dump.json) that the token budget test compares
//! with the frozen 1.2.8 baseline (test/fixtures/mcp-budget-1.2.8.json).

use serde_json::json;
use unimux_core::js_json::{self, stringify};
use unimux_mcp::bench;
use unimux_mcp::tools::ToolHost;

#[test]
fn catalog_dump_fixture_is_current() {
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../test/fixtures/mcp-catalog-dump.json");
    let want = std::fs::read_to_string(path).expect("missing dump: node scripts/mcp-bench.mjs --write-dump");
    // Compared as JS text: js_json parses numbers the JavaScript way, so Value equality would trip on 15 vs 15.0.
    assert_eq!(
        stringify(&js_json::parse(&want).unwrap()),
        stringify(&bench::catalog_dump()),
        "the MCP catalogs changed: node scripts/mcp-bench.mjs --write-dump"
    );
}

#[test]
fn variant_size_uses_the_model_facing_definition() {
    let tools = vec![
        json!({ "name": "a", "description": "b", "inputSchema": { "type": "object" }, "annotations": { "readOnlyHint": true } }),
    ];
    let s = bench::variant_size(&tools, "hi");
    assert_eq!(
        (s.tools, s.tools_chars, s.instructions_chars),
        (1, r#"[{"name":"a","description":"b","input_schema":{"type":"object"}}]"#.len(), 4)
    );
    assert_eq!(s.tokens, ((s.tools_chars + 4) as f64 / 3.6).round() as u64);
}

#[test]
fn every_role_has_tools_with_app_tools_on() {
    let host = bench::bench_host(true);
    for (_, cell) in bench::BENCH_CELLS {
        assert!(!host.tools(cell).is_empty(), "{cell}");
    }
    let member: Vec<String> = host.tools("bench-member").iter().map(|t| t["name"].as_str().unwrap().to_string()).collect();
    assert!(member.iter().any(|n| n == "projects"), "{member:?}");
}
