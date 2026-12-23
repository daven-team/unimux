//! The MCP servers of an ACP session: the unimux server over HTTP, or for an agent that only starts stdio servers through
//! `unimux --mcp-stdio-bridge <file>`, then the user's own servers.
use std::io;
use std::path::PathBuf;

use serde_json::{Value, json};
use unimux_core::atomic_write::{AtomicWriteOptions, atomic_write};

use crate::adapter::McpGrant;
use crate::ids::ThreadId;
use crate::mcp_inject::acp_servers;
use crate::store::ChatDirs;

/// Writes the address and the token the stdio bridge of `thread` reads (0600; on Windows the user's profile keeps others
/// out). They stay out of the command line that way.
pub fn write_bridge_file(dirs: &ChatDirs, thread: &ThreadId, url: &str, token: &str) -> io::Result<PathBuf> {
    let file = dirs.bridge(thread);
    if let Some(dir) = file.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let text = json!({ "url": url, "token": token }).to_string();
    atomic_write(&file, text.as_bytes(), &AtomicWriteOptions { mode: Some(0o600), ..Default::default() })?;
    Ok(file)
}

/// `mcpServers` of `session/new` and `session/load`. `caps` are the agent's `agentCapabilities`; `bridge_file` writes the
/// token file, called only for an agent that takes no HTTP server. Without an address (the MCP server does not listen) the
/// unimux entry is left out. Then the names of the user's servers the agent does not take.
pub fn mcp_servers_for(
    caps: &Value,
    grant: &McpGrant,
    bridge_file: impl FnOnce() -> io::Result<PathBuf>,
) -> io::Result<(Vec<Value>, Vec<String>)> {
    let http = caps["mcpCapabilities"]["http"] == true;
    let mut servers = Vec::new();
    if !grant.url.is_empty() {
        servers.push(if http {
            let auth = json!({ "name": "Authorization", "value": format!("Bearer {}", grant.token) });
            json!({ "type": "http", "name": "unimux", "url": grant.url, "headers": [auth] })
        } else {
            let args = json!(["--mcp-stdio-bridge", bridge_file()?.to_string_lossy()]);
            json!({ "name": "unimux", "command": std::env::current_exe()?.to_string_lossy(), "args": args, "env": [] })
        });
    }
    let (own, left_out) = acp_servers(&grant.servers, http);
    servers.extend(own);
    Ok((servers, left_out))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn http_agents_get_a_header_and_stdio_agents_get_the_bridge() {
        let grant = McpGrant { url: "http://127.0.0.1:5/mcp".into(), token: "tok-secret".into(), servers: vec![] };
        let http_caps = json!({ "mcpCapabilities": { "http": true } });
        let http = mcp_servers_for(&http_caps, &grant, || unreachable!()).unwrap().0;
        assert_eq!((&http[0]["type"], &http[0]["url"]), (&json!("http"), &json!("http://127.0.0.1:5/mcp")));
        assert_eq!(http[0]["headers"][0]["value"], "Bearer tok-secret");

        let dir = tempfile::tempdir().unwrap();
        let dirs = ChatDirs { root: dir.path().into() };
        let t = ThreadId::new();
        let stdio = mcp_servers_for(&json!({}), &grant, || write_bridge_file(&dirs, &t, &grant.url, &grant.token)).unwrap().0;
        assert_eq!(stdio[0]["args"], json!(["--mcp-stdio-bridge", dirs.bridge(&t).to_string_lossy()]));
        assert_eq!(stdio[0]["env"], json!([]));
        assert!(!stdio[0].to_string().contains("tok-secret"));
        let file: Value = serde_json::from_slice(&std::fs::read(dirs.bridge(&t)).unwrap()).unwrap();
        assert_eq!(file, json!({ "url": "http://127.0.0.1:5/mcp", "token": "tok-secret" }));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(dirs.bridge(&t)).unwrap().permissions().mode() & 0o777, 0o600);
        }

        // The servers of the user follow; an agent that takes no HTTP server gets only those it can start.
        let mut api = crate::testing::user_server();
        api["def"] = json!({ "id": "s2", "name": "api", "transport": "http", "url": "https://x.example/mcp", "enabled": true, "scope": {} });
        let own = McpGrant { servers: vec![crate::testing::user_server(), api], ..McpGrant::default() };
        let names = |caps: &Value| -> (Vec<String>, Vec<String>) {
            let (servers, left_out) = mcp_servers_for(caps, &own, || unreachable!()).unwrap();
            (servers.iter().map(|s| s["name"].as_str().unwrap().to_string()).collect(), left_out)
        };
        assert_eq!(names(&http_caps), (vec!["gh".into(), "api".into()], vec![]));
        assert_eq!(names(&json!({})), (vec!["gh".into()], vec!["api".into()]));

        // The MCP server does not listen.
        for caps in [http_caps, json!({})] {
            assert!(mcp_servers_for(&caps, &McpGrant::default(), || unreachable!()).unwrap().0.is_empty());
        }
    }
}
