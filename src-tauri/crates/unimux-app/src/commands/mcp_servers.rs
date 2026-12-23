//! Commands of the `mcp_servers` domain (mcpServers:*): owned by plan 09 (catalog and MCP).
//!
//! `mcpServers:test(def, secrets?)`, `mcpServers:import(source, projectId?)`, `mcpServers:secret:set(serverId, name,
//! value | null)` and `mcpServers:secret:names(serverId)`. Values of secrets come in but never go out: not in an answer, not
//! in an error message, not in a log.

use std::path::PathBuf;
use std::sync::{Arc, OnceLock, Weak};

use serde::Deserialize;
use serde_json::{Value, json};
use unimux_agents::launch::user_mcp::{self, EnvPair, McpServerDef};
use unimux_ipc::{Call, IpcError, RouterBuilder};
use unimux_net::HttpClient;
use unimux_state::normalize::mcp_servers::normalize_mcp_servers;

use crate::context::AppContext;
use crate::mcp_servers::import::{ImportSource, Imported, read_servers, source_file, with_free_names};
use crate::mcp_servers::probe::{INCOMPLETE, McpServerTestResult, probe};
use crate::mcp_servers::{McpServersService, UnreadableSecret, ensure};

/// Results of a test: Polish message keys.
const UNREADABLE: &str = "Nie można odczytać zapisanego sekretu tego serwera. Wpisz go ponownie.";
const LOCKED: &str = "unimux nie ma dostępu do magazynu kluczy systemu. Uruchom unimux ponownie i zezwól na dostęp.";
const VAULT_UNREAD: &str = "Nie można teraz odczytać zapisanych sekretów. Spróbuj ponownie.";

/// Runs `f` with the app and its MCP servers on the blocking pool: it reads files and may open the OS key store.
async fn run<T: Send + 'static>(
    ctx: &Weak<AppContext>,
    call: &Call,
    f: impl FnOnce(&AppContext, &McpServersService) -> T + Send + 'static,
) -> Result<T, IpcError> {
    let ctx = ctx.upgrade().ok_or_else(|| call.fail("app is closing"))?;
    tokio::task::spawn_blocking(move || f(&ctx, &ensure(&ctx))).await.map_err(|e| call.fail(e.to_string()))
}

/// An argument that may be a secret: a wrong shape is refused without quoting it.
fn quiet_arg<T: for<'a> Deserialize<'a>>(call: &Call, i: usize, expected: &str) -> Result<Option<T>, IpcError> {
    Option::<T>::deserialize(call.arg(i)).map_err(|_| IpcError::BadArgs {
        command: call.command.clone(),
        message: format!("argument {i}: expected {expected} or null"),
    })
}

/// The definition as the settings would keep it.
fn definition(raw: &Value) -> Option<McpServerDef> {
    let servers = normalize_mcp_servers(Some(&json!([raw])))?;
    user_mcp::servers_of(&json!({ "settings": { "mcpServers": servers } })).pop()
}

fn project_root(state: &Value, id: &str) -> Option<PathBuf> {
    let project = state.get("projects")?.as_array()?.iter().find(|p| p.get("id").and_then(Value::as_str) == Some(id))?;
    project.get("path")?.as_str().filter(|p| !p.is_empty()).map(PathBuf::from)
}

async fn test(ctx: &Weak<AppContext>, call: &Call) -> Result<McpServerTestResult, IpcError> {
    static CLIENT: OnceLock<Option<HttpClient>> = OnceLock::new();
    let typed: Vec<EnvPair> = quiet_arg(call, 1, "a list of { name, value }")?.unwrap_or_default();
    let Some(def) = definition(call.arg(0)) else { return Ok(McpServerTestResult::failed(INCOMPLETE)) };
    let prepare = move |ctx: &AppContext, servers: &McpServersService| {
        // A server of a project runs in its folder, as the project's sessions start it.
        let state = ctx.state.get();
        let cwd = def.scope.projects.iter().find_map(|id| project_root(&state, id)).filter(|p| p.is_dir());
        let http = CLIENT.get_or_init(|| HttpClient::new().ok()).as_ref();
        let server = servers.resolve_typed(def, &typed);
        servers.tell_problem(ctx, None, false);
        (server, cwd.unwrap_or_else(unimux_core::home::home_dir), http)
    };
    let (server, cwd, http) = run(ctx, call, prepare).await?;
    let server = match server {
        Ok(server) => server,
        Err(UnreadableSecret::Value(_)) => return Ok(McpServerTestResult::failed(UNREADABLE)),
        Err(UnreadableSecret::Locked) => return Ok(McpServerTestResult::failed(LOCKED)),
        Err(UnreadableSecret::Vault) => return Ok(McpServerTestResult::failed(VAULT_UNREAD)),
    };
    let http = http.ok_or_else(|| call.fail("no HTTP client"))?;
    Ok(probe(&server, Some(&cwd), http).await)
}

/// The servers of the source under names the settings do not have yet.
fn import(state: &Value, source: ImportSource, project_id: Option<&str>) -> Result<Imported, String> {
    let root = project_id.and_then(|id| project_root(state, id));
    let file = source_file(source, root.as_deref()).ok_or("unknown project")?;
    let mut found = read_servers(source, &file).map_err(|e| e.to_string())?;
    let taken: Vec<String> = user_mcp::servers_of(state).into_iter().map(|s| s.name).collect();
    found.servers = with_free_names(found.servers, &taken);
    Ok(found)
}

/// Saves a secret of a server the settings have; a removal needs no server.
fn set_secret(state: &Value, servers: &McpServersService, id: &str, name: &str, value: Option<&str>) -> bool {
    let known = value.is_none() || user_mcp::servers_of(state).iter().any(|s| s.id == id);
    known && servers.set_secret(id, name, value).is_ok()
}

pub fn register(r: &mut RouterBuilder, ctx: &Arc<AppContext>) {
    let weak = Arc::downgrade(ctx);
    r.invoke("mcpServers:test", move |call| {
        let weak = weak.clone();
        async move { Ok(test(&weak, &call).await?.to_json()) }
    });

    let weak = Arc::downgrade(ctx);
    r.invoke("mcpServers:import", move |call| {
        let weak = weak.clone();
        async move {
            let (source, project): (ImportSource, Option<String>) = (call.arg_as(0)?, call.arg_as(1)?);
            let found = run(&weak, &call, move |ctx, _| import(&ctx.state.get(), source, project.as_deref())).await?;
            Ok(found.map_err(|e| call.fail(e))?.to_json())
        }
    });

    let weak = Arc::downgrade(ctx);
    r.invoke("mcpServers:secret:set", move |call| {
        let weak = weak.clone();
        async move {
            let (id, name): (String, String) = (call.arg_as(0)?, call.arg_as(1)?);
            let value: Option<String> = quiet_arg(&call, 2, "a string")?;
            let set = move |ctx: &AppContext, s: &McpServersService| {
                let is_set = set_secret(&ctx.state.get(), s, &id, &name, value.as_deref());
                s.tell_problem(ctx, None, true);
                is_set
            };
            Ok(json!({ "ok": run(&weak, &call, set).await? }))
        }
    });

    let weak = Arc::downgrade(ctx);
    r.invoke("mcpServers:secret:names", move |call| {
        let weak = weak.clone();
        async move {
            let id: String = call.arg_as(0)?;
            let read = move |ctx: &AppContext, servers: &McpServersService| {
                let names = servers.secret_names(&id);
                servers.tell_problem(ctx, None, false);
                names
            };
            let names = run(&weak, &call, read).await?.map_err(|_| call.fail("the saved secrets cannot be read"))?;
            Ok(json!(names))
        }
    });
}

#[cfg(test)]
mod tests {
    use unimux_core::dev_overrides::DevOverrides;

    use super::*;
    use crate::chat_wiring::tests::test_context_with;

    #[test]
    fn a_definition_of_a_form_follows_the_rules_of_the_settings() {
        let raw =
            json!({ "id": "a", "name": "gh", "transport": "stdio", "command": "npx", "secretEnv": ["K", "PATH"], "scope": {} });
        assert_eq!(definition(&raw).unwrap().secret_env, ["K"]);
        assert!(definition(&json!({ "id": "a", "name": "gh", "transport": "stdio", "scope": {} })).is_none());
        assert!(definition(&json!("gh")).is_none());
    }

    #[test]
    fn import_reads_the_project_and_avoids_taken_names() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("zażółć gęślą");
        std::fs::create_dir(&root).unwrap();
        std::fs::write(root.join(".mcp.json"), r#"{"mcpServers":{"gh":{"command":"npx","env":{"K":"v"}}}}"#).unwrap();
        let gh = json!({ "id": "a", "name": "gh", "transport": "stdio", "command": "npx", "enabled": true, "scope": {} });
        let projects = json!([{ "id": "p1", "path": root }, { "id": "p2", "path": dir.path() }]);
        let state = json!({ "projects": projects, "settings": { "mcpServers": [gh] } });
        let servers = import(&state, ImportSource::Project, Some("p1")).unwrap().servers;
        assert_eq!((servers.len(), servers[0].name.as_str(), servers[0].enabled), (1, "gh-2", false));
        assert!(import(&state, ImportSource::Project, Some("p2")).unwrap().to_json() == json!([]));
        assert!(import(&state, ImportSource::Project, None).is_err());
    }

    /// Only what needs no key: a value would open the user's real key store.
    #[test]
    fn secrets_belong_to_servers_of_the_settings() {
        let ctx = test_context_with(DevOverrides::default(), json!({ "version": 1, "projects": [] }));
        let (servers, state) = (ensure(&ctx), ctx.state.get());
        assert!(!set_secret(&state, &servers, "gone", "K", Some("v")));
        assert!(set_secret(&state, &servers, "gone", "K", None));
        assert_eq!(servers.secret_names("gone"), Ok(Vec::new()));
    }
}
