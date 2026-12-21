//! The MCP catalog bench of scripts/mcp-bench.mjs (feature `fake-automation`).
//!
//! `mcp_bench --dump` prints the catalog sizes per client and role ([`bench::catalog_dump`]) as pretty JSON.
//! `mcp_bench --serve` starts one server over the bench host with the app tools on, prints one line
//! `{"url": .., "tokens": {"coordinator": .., "worker": .., "member": ..}}` and runs until stdin closes.

use std::io::{Read, Write};

use serde_json::{Map, Value, json};
use unimux_mcp::bench;
use unimux_mcp::{Config, McpServer};

#[tokio::main]
async fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.iter().any(|a| a == "--dump") {
        let text = serde_json::to_string_pretty(&bench::catalog_dump()).expect("dump");
        let mut out = std::io::stdout().lock();
        let _ = writeln!(out, "{text}");
        let _ = out.flush();
    } else if args.iter().any(|a| a == "--serve") {
        let server = McpServer::new(bench::bench_host(true), Config { rate: None, ..Config::default() });
        server.start().await.expect("listen");
        let tokens: Map<String, Value> =
            bench::BENCH_CELLS.iter().map(|(role, cell)| (role.to_string(), json!(server.issue_token(cell)))).collect();
        {
            let mut out = std::io::stdout().lock();
            let _ = writeln!(out, "{}", json!({ "url": server.url(), "tokens": tokens }));
            let _ = out.flush();
        }
        // Runs until stdin closes (the script ends it that way).
        let _ = tokio::task::spawn_blocking(|| {
            let mut sink = Vec::new();
            let _ = std::io::stdin().lock().read_to_end(&mut sink);
        })
        .await;
        server.stop();
    } else {
        eprintln!("usage: mcp_bench --dump | --serve");
        std::process::exit(2);
    }
}
