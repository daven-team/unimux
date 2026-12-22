//! `mcpServers`: what an agent may know of the user's own MCP servers: their names, how they are reached and whether they
//! work. A command, an address, a variable or what a server printed never goes out. Turning one on or off and proposing a new
//! one run in the main window (`src/renderer/src/mcpApp/mcpServers.ts`).

use std::sync::Arc;

use serde_json::{Value, json};
use unimux_agents::launch::user_mcp::{McpServerDef, servers_of};
use unimux_core::i18n::translate;
use unimux_mcp::apptools::registry::{MCP_SERVER_OFF, MCP_SERVER_ON};
use unimux_mcp::{AppCall, ConfirmText, OpError};

use super::{AppBridge, not_implemented};

pub async fn run(bridge: Arc<AppBridge>, call: AppCall) -> Result<Value, OpError> {
    match call.action.as_str() {
        "list" => Ok(json!({ "servers": servers_of(&bridge.state()).iter().map(view).collect::<Vec<_>>() })),
        "test" => {
            let server = server_of(&bridge, &call)?;
            // A test starts the program of the server, so turning it on, which the user confirms, comes first.
            if !server.enabled {
                let text = format!("The MCP server {} is turned off. Turn it on first (mcpServers enable).", server.name);
                return Err(OpError::message(text));
            }
            let found = bridge.core("mcpServers:test", vec![json!(server)]).await?;
            // The test masks the secrets in its error; what the server wrote to stderr stays here.
            Ok(match found["error"].as_str() {
                Some(error) => json!({ "ok": false, "error": translate("en", error, &[]) }),
                None => json!({ "ok": true, "tools": found["tools"], "ms": found["ms"] }),
            })
        }
        _ => Err(not_implemented()),
    }
}

/// The question of `enable` and `disable` names the server and says which of the two it is; a proposed server goes by its
/// name. A server that is not there is refused before the user is asked.
pub fn describe(bridge: &AppBridge, call: &AppCall, text: ConfirmText) -> Result<ConfirmText, OpError> {
    let turn = match call.action.as_str() {
        "enable" => MCP_SERVER_ON,
        "disable" => MCP_SERVER_OFF,
        "test" => return Ok(ConfirmText { target: server_of(bridge, call)?.name, ..text }),
        _ => {
            let name = call.args.get("name").and_then(Value::as_str).unwrap_or_default();
            return Ok(ConfirmText { target: name.to_string(), ..text });
        }
    };
    let server = server_of(bridge, call)?;
    let language = crate::lifecycle::language(&*bridge.ctx()?);
    Ok(ConfirmText { target: server.name, ..text }.with("state", translate(&language, turn, &[])))
}

fn view(server: &McpServerDef) -> Value {
    json!({ "serverId": server.id, "name": server.name, "transport": server.transport, "enabled": server.enabled })
}

fn server_of(bridge: &AppBridge, call: &AppCall) -> Result<McpServerDef, OpError> {
    let id = call.args.get("serverId").and_then(Value::as_str).unwrap_or_default();
    let found = servers_of(&bridge.state()).into_iter().find(|s| s.id == id);
    found.ok_or_else(|| OpError::message(format!("MCP server not found: {id}. Server IDs come from mcpServers list.")))
}

#[cfg(test)]
mod tests {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;
    use unimux_core::dev_overrides::DevOverrides;
    use unimux_mcp::AppActions;
    use unimux_mcp::apptools::registry::CONFIRM_MCP_SERVER_TOGGLE;
    use unimux_mcp::apptools::{APP_ACTIONS, Runs, find};
    use unimux_oscrypt::{Cipher, SafeStorage};

    use super::*;
    use crate::chat_wiring::tests::{TestContext, test_context_with};
    use crate::mcp_app::tests::{bridge_over, call, state};
    use crate::mcp_servers::McpServersService;

    const SECRET: &str = "s3cr3t-token-1";

    /// A stdio server and one at `url`, whose header value is in the vault.
    fn lab(url: &str) -> (TestContext, Arc<AppBridge>) {
        let mut state = state();
        state["settings"] = json!({ "language": "en", "mcpServers": [
            { "id": "s1", "name": "files", "transport": "stdio", "command": "run-me", "args": ["--root", "D:/private"],
                "env": [{ "name": "PLAIN", "value": "plain-value" }], "secretEnv": ["GH_KEY"], "enabled": true, "scope": {} },
            { "id": "s2", "name": "search", "transport": "http", "url": url, "secretEnv": ["API_KEY"],
                "headersFromEnv": [{ "header": "Authorization", "env": "API_KEY" }], "enabled": false, "scope": {} }] });
        let ctx = test_context_with(DevOverrides::default(), state);
        // A key of the test's own: the real one of a Mac is in the user's Keychain.
        let storage = SafeStorage::with_opener("test", false, || Cipher::with_gcm_key([7; 32]));
        let servers = McpServersService::with_storage(&ctx, Arc::new(storage));
        servers.set_secret("s2", "API_KEY", Some(SECRET)).unwrap();
        assert!(ctx.mcp_servers.set(servers).is_ok());
        let (bridge, _sent) = bridge_over(&ctx, &[crate::commands::mcp_servers::register]);
        (ctx, bridge)
    }

    async fn run(bridge: &Arc<AppBridge>, args: Value) -> Result<Value, OpError> {
        let action = args["action"].as_str().unwrap().to_string();
        bridge.run(call("mcpServers", &action, args), find("mcpServers", &action).unwrap()).await
    }

    #[tokio::test]
    async fn mcp_servers_list_has_names_and_transport_only() {
        let (_ctx, bridge) = lab("https://mcp.example.com/key-in-url");
        assert_eq!(
            run(&bridge, json!({ "action": "list" })).await.unwrap(),
            json!({ "servers": [
                { "serverId": "s1", "name": "files", "transport": "stdio", "enabled": true },
                { "serverId": "s2", "name": "search", "transport": "http", "enabled": false }] })
        );
    }

    /// Answers every request with an error that repeats the headers it got.
    async fn echo_server(listener: TcpListener) {
        loop {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut request = vec![0u8; 16 * 1024];
            let n = socket.read(&mut request).await.unwrap();
            let head = String::from_utf8_lossy(&request[..n]).into_owned();
            let value = head.lines().find_map(|l| l.split_once(": ").filter(|(k, _)| k.eq_ignore_ascii_case("authorization")));
            let message = format!("refused: {}", value.expect("the secret reaches the server").1);
            let body = json!({ "jsonrpc": "2.0", "id": 1, "error": { "code": -32000, "message": message } }).to_string();
            let head = format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n", body.len());
            socket.write_all(format!("{head}{body}").as_bytes()).await.unwrap();
        }
    }

    #[tokio::test]
    async fn mcp_servers_test_redacts_secrets() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let (ctx, bridge) = lab(&format!("http://{}/mcp", listener.local_addr().unwrap()));
        let server = tokio::spawn(echo_server(listener));
        // Not before the user turned it on.
        let refused = run(&bridge, json!({ "action": "test", "serverId": "s2" })).await.unwrap_err().describe();
        assert!(refused.contains("Turn it on first"), "{refused}");
        let on = |s: &Value| {
            let mut s = s.clone();
            s["settings"]["mcpServers"][1]["enabled"] = json!(true);
            Ok(s)
        };
        ctx.state.change(on, None, false).unwrap();
        let answer = run(&bridge, json!({ "action": "test", "serverId": "s2" })).await.unwrap();
        server.abort();
        assert_eq!(answer, json!({ "ok": false, "error": "refused: ***" }));

        // The agent reads English, and never what the program wrote to stderr.
        let answer = run(&bridge, json!({ "action": "test", "serverId": "s1" })).await.unwrap();
        assert_eq!(answer, json!({ "ok": false, "error": translate("en", "Nie znaleziono polecenia serwera.", &[]) }));
        assert!(run(&bridge, json!({ "action": "test", "serverId": "gone" })).await.is_err());
    }

    #[tokio::test]
    async fn describe_says_which_server_and_what_happens_to_it() {
        let (_ctx, bridge) = lab("https://mcp.example.com");
        let describe = |action: &str, args: Value| {
            let def = find("mcpServers", action).unwrap();
            bridge.describe(&call("mcpServers", action, args), def, ConfirmText::new(def.confirm.unwrap_or_default(), "x"))
        };
        for (action, turn) in [("enable", MCP_SERVER_ON), ("disable", MCP_SERVER_OFF)] {
            let text = describe(action, json!({ "serverId": "s2" })).await.unwrap();
            assert_eq!((text.action_key, text.target.as_str()), (CONFIRM_MCP_SERVER_TOGGLE, "search"));
            assert_eq!(text.params, [("state", translate("en", turn, &[]))]);
            assert_ne!(text.params[0].1, turn, "it is translated");
            assert!(describe(action, json!({ "serverId": "gone" })).await.is_err());
        }
        let text = describe("test", json!({ "serverId": "s1" })).await.unwrap();
        assert_eq!(text.target, "files");
        // An address may hold a key: Activity gets the name.
        let text = describe("requestAdd", json!({ "name": "gh", "url": "https://x/?key=1" })).await.unwrap();
        assert_eq!(text.target, "gh");
    }

    #[tokio::test]
    async fn every_core_action_has_a_handler() {
        let (_ctx, bridge) = lab("https://mcp.example.com");
        for d in APP_ACTIONS.iter().filter(|d| d.group == "mcpServers" && d.runs == Runs::Core) {
            assert_ne!(run(&bridge, json!({ "action": d.action })).await, Err(not_implemented()), "{}", d.action);
        }
    }
}
