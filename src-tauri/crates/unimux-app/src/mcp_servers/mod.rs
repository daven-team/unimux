//! 1.3.0 (plan 09, AD-3): the user's own MCP servers in the app. `settings.mcpServers` holds the definitions with the names
//! of their secrets; the values live in `<data>/mcp-servers/vault.json` ([`SecretVault`], owner = server id) and leave it only for
//! the sessions of [`for_session`], terminal cells (`commands::pty_spawn`) and Agent mode threads (`chat_wiring`), and for a
//! test of a server ([`probe`]). [`import`] reads the servers the user has in other places.

pub mod import;
mod literals;
pub mod probe;

use std::path::PathBuf;
use std::sync::Arc;

use serde_json::Value;
use unimux_agents::launch::user_mcp::{self, EnvPair, McpScopeQuery, McpServerDef, ResolvedMcpServer};
use unimux_catalog::{AgentScope, parse_agent_ref};
use unimux_chat::ChatDeps;
use unimux_core::i18n::translate;
use unimux_mcp::catalog::McpClientKind;
use unimux_oscrypt::SafeStorage;

use crate::chat_wiring::AppChatDeps;
use crate::context::AppContext;
use crate::saved_data::SavedIds;
use crate::vault::{SecretVault, Secrets, Unread, tell};

/// Not in `<data>/mcp`: at its start 1.2.8 removes every `<name>.json` there that belongs to no cell, so the secrets would
/// not survive a downgrade. Joined part by part: a notice shows the path.
fn vault_path(ctx: &AppContext) -> PathBuf {
    ctx.data_dir.join("mcp-servers").join("vault.json")
}

/// The secrets of the user's MCP servers.
pub struct McpServersService {
    vault: SecretVault,
}

/// What [`McpServersService::resolve`] found.
#[derive(Debug, Default)]
pub struct Resolved {
    pub servers: Vec<ResolvedMcpServer>,
    /// The names of those left out because an earlier one uses the same secret variable.
    pub duplicates: Vec<String>,
    /// The names of those left out because a saved secret cannot be read.
    pub unreadable: Vec<(String, UnreadableSecret)>,
}

/// Why a saved secret has no value.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum UnreadableSecret {
    /// The value of this variable does not decrypt (a data folder of another computer).
    Value(String),
    /// The key store of the system gives no key in this run (a refused Keychain); the saved values may be fine.
    Locked,
    /// The file of the vault cannot be read now.
    Vault,
}

impl McpServersService {
    pub fn open(ctx: &AppContext) -> Arc<McpServersService> {
        Self::with_storage(ctx, ctx.safe_storage.clone())
    }

    pub(crate) fn with_storage(ctx: &AppContext, storage: Arc<SafeStorage>) -> Arc<McpServersService> {
        Arc::new(McpServersService { vault: SecretVault::open(vault_path(ctx), storage) })
    }

    /// The servers with the values of their secrets. A secret nobody typed gets the value of the user's environment, as a CLI
    /// started there would; one that was saved but cannot be read leaves its server out. May open the OS key store: not on
    /// the main thread.
    pub fn resolve(&self, defs: Vec<McpServerDef>) -> Resolved {
        let mut found = Resolved::default();
        for def in defs {
            match self.secret_values(&def, &[]) {
                Ok(secret_values) => found.servers.push(ResolvedMcpServer { def, secret_values }),
                Err(why) => found.unreadable.push((def.name, why)),
            }
        }
        (found.servers, found.duplicates) = user_mcp::dedupe_secret_names(found.servers);
        found
    }

    /// The server of a form for a test: a value typed there, else the saved one. Nothing is stored. Blocks like
    /// [`Self::resolve`].
    pub fn resolve_typed(&self, def: McpServerDef, typed: &[EnvPair]) -> Result<ResolvedMcpServer, UnreadableSecret> {
        Ok(ResolvedMcpServer { secret_values: self.secret_values(&def, typed)?, def })
    }

    fn secret_values(&self, def: &McpServerDef, typed: &[EnvPair]) -> Result<Vec<EnvPair>, UnreadableSecret> {
        let typed_of = |name: &str| typed.iter().rfind(|p| p.name == name && !p.value.is_empty()).map(|p| p.value.clone());
        let saved = if def.secret_env.iter().all(|name| typed_of(name).is_some()) {
            Secrets::default()
        } else {
            self.vault.secrets_of(&def.id).map_err(|_| UnreadableSecret::Vault)?
        };
        let mut values = Vec::new();
        for name in &def.secret_env {
            // The vault compares names without case; the server gets the name it declares.
            let is_name = |saved: &str| saved.eq_ignore_ascii_case(name);
            let value = match typed_of(name) {
                Some(value) => Some(value),
                None if saved.unreadable.iter().any(|n| is_name(n)) => {
                    return Err(if saved.is_locked { UnreadableSecret::Locked } else { UnreadableSecret::Value(name.clone()) });
                }
                None => {
                    let saved = saved.values.iter().find(|(n, _)| is_name(n)).map(|(_, value)| value.clone());
                    saved.or_else(|| std::env::var(name).ok().filter(|v| !v.is_empty()))
                }
            };
            values.extend(value.map(|value| EnvPair { name: name.clone(), value }));
        }
        Ok(values)
    }

    /// Tells the user when the file of the secrets cannot be read or was damaged ([`tell`]).
    pub fn tell_problem(&self, ctx: &AppContext, cell: Option<&str>, again: bool) {
        tell(ctx, cell, &self.vault, again);
    }

    /// Saves (`Some`) or removes (`None`) a secret of the server.
    pub fn set_secret(&self, server_id: &str, name: &str, value: Option<&str>) -> Result<(), String> {
        self.vault.set(server_id, name, value)
    }

    /// The names of the server's saved secrets, never the values.
    pub fn secret_names(&self, server_id: &str) -> Result<Vec<String>, Unread> {
        self.vault.read_names(server_id)
    }

    /// Removes the secrets of the servers that are no longer in `settings.mcpServers`, except for one that a damaged state may
    /// have lost.
    pub fn prune(&self, state: &Value, ids: &SavedIds) {
        // By the ids alone: a server this build cannot read is still there.
        let servers = state.pointer("/settings/mcpServers").and_then(Value::as_array).into_iter().flatten();
        let known: Vec<&str> = servers.filter_map(|s| s.get("id")?.as_str()).collect();
        for owner in self.vault.owners().into_iter().filter(|o| !known.contains(&o.as_str()) && ids.may_forget(o)) {
            for name in self.vault.names(&owner) {
                // A vault of a newer version stays as it is.
                let _ = self.vault.set(&owner, &name, None);
            }
        }
    }
}

/// The service of this app context, made on the first call; the secrets of removed servers go then.
pub fn ensure(ctx: &Arc<AppContext>) -> Arc<McpServersService> {
    ctx.mcp_servers
        .get_or_init(|| {
            let service = McpServersService::open(ctx);
            service.prune(&ctx.state.get(), &ctx.saved_ids);
            service
        })
        .clone()
}

/// The user's servers for a session in the project, with their secrets; a server that is left out is told in a notice. `taken`
/// are the variables the agent has from its provider's settings: no secret replaces one. `cell`: the cell that starts, whose
/// window shows the notices. Without servers in the settings nothing is read or opened. Blocks like [`McpServersService::resolve`].
pub fn for_session(
    ctx: &Arc<AppContext>,
    project_id: Option<&str>,
    agent_ref: Option<&str>,
    profile_id: Option<&str>,
    client: McpClientKind,
    taken: &[String],
    cell: Option<&str>,
) -> Vec<ResolvedMcpServer> {
    let notice = |key: &str, params: &[(&str, &str)]| notice(ctx, cell, key, params);
    let defs = user_mcp::servers_of(&ctx.state.get());
    if defs.is_empty() {
        return Vec::new();
    }
    let agent = agent_ref.and_then(|agent| AppChatDeps::new(ctx).agent_spec(agent, project_id.unwrap_or_default()));
    let (named, strict) = agent.map(|a| (a.mcp_servers, a.strict_mcp)).unwrap_or_default();
    // The file of a project may come from someone else's commit: what it names stays in the scopes the user gave.
    let named_in_scope = agent_ref.and_then(parse_agent_ref).is_some_and(|(scope, ..)| scope == AgentScope::Project);
    let query = McpScopeQuery { project_id, agent_ref, profile_id, named: &named, named_in_scope, strict };
    let all = defs;
    let defs = user_mcp::select(&all, &query);
    for def in all.iter().filter(|def| def.enabled && named.contains(&def.name) && !defs.contains(def)) {
        let key = "Pominięto własne narzędzia {name}: wymienia je agent zapisany w projekcie, ale ich zakres tego nie obejmuje. Zmienisz go w Ustawienia > Zaawansowane > Własne narzędzia.";
        notice(key, &[("name", &def.name)]);
    }
    if defs.is_empty() {
        return Vec::new();
    }
    let service = ensure(ctx);
    let Resolved { servers, duplicates, unreadable } = service.resolve(defs);
    service.tell_problem(ctx, cell, false);
    for (name, why) in unreadable {
        match why {
            UnreadableSecret::Value(variable) => {
                let key = "Pominięto własne narzędzia {name}: nie można odczytać sekretu {variable}. Wpisz go ponownie w Ustawienia > Zaawansowane > Własne narzędzia.";
                notice(key, &[("name", &name), ("variable", &variable)]);
            }
            UnreadableSecret::Locked => {
                let key = "Pominięto własne narzędzia {name}: unimux nie ma dostępu do magazynu kluczy systemu. Uruchom unimux ponownie i zezwól na dostęp.";
                notice(key, &[("name", &name)]);
            }
            UnreadableSecret::Vault => {
                notice("Pominięto własne narzędzia {name}: nie można teraz odczytać zapisanych sekretów.", &[("name", &name)]);
            }
        }
    }
    for name in duplicates {
        notice(
            "Pominięto własne narzędzia {name}: ta sama zmienna sekretna jest już używana. Zmień jej nazwę w Ustawienia > Zaawansowane > Własne narzędzia.",
            &[("name", &name)],
        );
    }
    let (servers, skipped) = user_mcp::split_taken(servers, taken);
    for (name, variable) in skipped {
        notice(unimux_chat::notices::MCP_SERVER_TAKEN, &[("name", &name), ("variable", &variable)]);
    }
    if client != McpClientKind::Codex {
        return servers;
    }
    let (servers, skipped) = user_mcp::split_for_codex(servers);
    for name in skipped {
        let key = "Pominięto własne narzędzia {name}: Codex nie wstawi sekretu ani zmiennej systemu do ich polecenia, argumentów, adresu ani zmiennych.";
        notice(key, &[("name", &name)]);
    }
    servers
}

/// Tells the user in a toast that the session starts without a server.
pub fn notice(ctx: &AppContext, cell: Option<&str>, key: &str, params: &[(&str, &str)]) {
    ctx.cell_notice(cell, &translate(&crate::lifecycle::language(ctx), key, params));
}

#[cfg(test)]
mod tests {
    use serde_json::json;
    use unimux_core::dev_overrides::DevOverrides;
    use unimux_oscrypt::{Cipher, Origin};

    use super::*;
    use crate::chat_wiring::tests::test_context_with;

    fn server(id: &str, name: &str, scope: Value) -> Value {
        json!({ "id": id, "name": name, "transport": "stdio", "command": "npx", "secretEnv": ["GH_TOKEN"], "enabled": true, "scope": scope })
    }

    #[test]
    fn resolve_reads_secrets_from_the_mcp_vault() {
        let servers = json!([server("s1", "gh", json!({ "projects": ["p1"] })), server("s2", "copy", json!({}))]);
        let state = json!({ "version": 1, "projects": [], "settings": { "mcpServers": servers } });
        let ctx = test_context_with(DevOverrides::default(), state);
        // A key of the test's own: the real one of a Mac is in the user's Keychain.
        let storage = SafeStorage::with_opener("test", false, || Cipher::with_gcm_key([7; 32]));
        let path = vault_path(&ctx);
        let service = McpServersService::with_storage(&ctx, Arc::new(storage));
        assert!(ctx.mcp_servers.set(service.clone()).is_ok());
        service.set_secret("s1", "GH_TOKEN", Some("s3cr3t")).unwrap();
        service.set_secret("gone", "OLD", Some("x")).unwrap();
        assert_eq!(service.secret_names("s1").unwrap(), ["GH_TOKEN"]);
        let file = std::fs::read_to_string(path).unwrap();
        assert!(file.contains("GH_TOKEN") && !file.contains("s3cr3t"));

        // Both servers want the same variable: the first one gets it.
        let found = service.resolve(user_mcp::servers_of(&ctx.state.get()));
        assert_eq!(user_mcp::process_env(&found.servers), [("GH_TOKEN".to_string(), "s3cr3t".to_string())]);
        assert_eq!((found.duplicates, found.unreadable), (vec!["copy".to_string()], vec![]));

        // A test takes what the form has and keeps nothing of it.
        let typed = |name: &str, value: &str| EnvPair { name: name.into(), value: value.into() };
        let mut form = user_mcp::servers_of(&ctx.state.get()).remove(0);
        form.secret_env.push("NEW".into());
        let values = |typed: Vec<EnvPair>| user_mcp::process_env(&[service.resolve_typed(form.clone(), &typed).unwrap()]);
        let pair = |name: &str, value: &str| (name.to_string(), value.to_string());
        assert_eq!(values(vec![typed("GH_TOKEN", ""), typed("OTHER", "x")]), [pair("GH_TOKEN", "s3cr3t")]);
        assert_eq!(values(vec![typed("GH_TOKEN", "typed"), typed("NEW", "n")]), [pair("GH_TOKEN", "typed"), pair("NEW", "n")]);
        assert_eq!(service.secret_names("s1").unwrap(), ["GH_TOKEN"]);

        let names = |project, taken: &[String]| {
            let servers = for_session(&ctx, Some(project), None, None, McpClientKind::Claude, taken, None);
            servers.into_iter().map(|s| s.def.name).collect::<Vec<_>>()
        };
        assert_eq!(names("p1", &[]), ["gh"]);
        assert_eq!(names("p2", &[]), ["copy"]);
        // The provider's settings already set the variable.
        assert!(names("p1", &["GH_TOKEN".into()]).is_empty());

        // A secret nobody typed: the value of the environment (cargo sets this one).
        form.secret_env = vec!["CARGO_PKG_NAME".into(), "UNIMUX_NOT_SET".into()];
        let inherited = user_mcp::process_env(&service.resolve(vec![form]).servers);
        assert_eq!(inherited, [pair("CARGO_PKG_NAME", env!("CARGO_PKG_NAME"))]);

        // An agent of the user reaches a server by its name, one from the files of a project only in the server's scope.
        for dir in ["agents", "repo/.claude/agents"] {
            std::fs::create_dir_all(ctx.data_dir.join(dir)).unwrap();
            let text = "---\nname: dev\ndescription: Works.\nunimux:\n  mcpServers: [gh]\n  strictMcp: true\n---\nWork.\n";
            std::fs::write(ctx.data_dir.join(dir).join("dev.md"), text).unwrap();
        }
        let root = ctx.data_dir.join("repo");
        let next = |s: &Value| {
            let mut s = s.clone();
            s["projects"] = json!([{ "id": "p1", "name": "P", "path": root, "tabs": [] }]);
            Ok(s)
        };
        ctx.state.change(next, None, false).unwrap();
        let agent = |agent: &str, project: &str| {
            let servers = for_session(&ctx, Some(project), Some(agent), None, McpClientKind::Claude, &[], None);
            servers.into_iter().map(|s| s.def.name).collect::<Vec<_>>()
        };
        assert_eq!(agent("unimux:dev", "p2"), ["gh"]);
        assert_eq!(agent("project:p1:dev", "p1"), ["gh"]);
        assert!(agent("project:p1:dev", "p2").is_empty());

        let lost = SavedIds::default();
        lost.set_may_lack();
        service.prune(&ctx.state.get(), &lost);
        assert_eq!(service.secret_names("gone").unwrap().len(), 1, "a damaged state may have lost the server");
        // Of a newer unimux: this build cannot read it, but it is there.
        service.prune(&json!({ "settings": { "mcpServers": [{ "id": "gone" }, { "id": "s1" }] } }), &ctx.saved_ids);
        assert_eq!(service.secret_names("gone").unwrap().len(), 1);
        service.prune(&ctx.state.get(), &ctx.saved_ids);
        assert!(service.secret_names("gone").unwrap().is_empty());
        assert_eq!(service.secret_names("s1").unwrap(), ["GH_TOKEN"]);
    }

    #[test]
    fn the_notices_about_the_vault_show_a_path_of_the_system() {
        let ctx = test_context_with(DevOverrides::default(), json!({ "version": 1, "projects": [] }));
        // Compared as text: two paths are equal whatever their separators are.
        let path = vault_path(&ctx).to_string_lossy().into_owned();
        let sep = std::path::MAIN_SEPARATOR;
        assert!(path.ends_with(&format!("{sep}mcp-servers{sep}vault.json")), "{path}");
    }

    #[test]
    fn a_saved_secret_that_cannot_be_read_leaves_its_server_out() {
        // Cargo sets CARGO_PKG_NAME: the environment must not stand in for the saved value.
        let secret = "CARGO_PKG_NAME";
        let mut s1 = server("s1", "gh", json!({}));
        s1["secretEnv"] = json!([secret]);
        let mut s2 = server("s2", "free", json!({}));
        s2.as_object_mut().unwrap().remove("secretEnv");
        let state = json!({ "version": 1, "projects": [], "settings": { "mcpServers": [s1, s2] } });
        let ctx = test_context_with(DevOverrides::default(), state);
        let with_key = |key: u8| {
            let storage = SafeStorage::with_opener("test", false, move || Cipher::with_gcm_key([key; 32]));
            McpServersService::with_storage(&ctx, Arc::new(storage))
        };
        with_key(7).set_secret("s1", secret, Some("s3cr3t")).unwrap();
        // The data folder came from another computer.
        let service = with_key(8);
        assert!(ctx.mcp_servers.set(service.clone()).is_ok());
        let defs = user_mcp::servers_of(&ctx.state.get());
        let found = service.resolve(defs.clone());
        assert_eq!(found.servers.iter().map(|s| s.def.name.as_str()).collect::<Vec<_>>(), ["free"]);
        let why = UnreadableSecret::Value(secret.into());
        assert_eq!(found.unreadable, [("gh".to_string(), why.clone())]);
        for client in [McpClientKind::Claude, McpClientKind::Codex, McpClientKind::Acp] {
            let servers = for_session(&ctx, None, None, None, client, &[], None);
            assert_eq!(servers.into_iter().map(|s| s.def.name).collect::<Vec<_>>(), ["free"]);
        }
        // A test of the form says so too, unless the secret is typed again.
        assert_eq!(service.resolve_typed(defs[0].clone(), &[]), Err(why));
        let typed = [EnvPair { name: secret.into(), value: "new".into() }];
        assert_eq!(service.resolve_typed(defs[0].clone(), &typed).unwrap().secret_values, typed);

        // The Keychain was refused: the saved value is fine, so nobody is told to type it again.
        let locked = SafeStorage::with_opener("test", false, || Cipher::unavailable(Origin::Failed("refused".into())));
        let locked = McpServersService::with_storage(&ctx, Arc::new(locked));
        assert_eq!(locked.resolve(defs.clone()).unreadable, [("gh".to_string(), UnreadableSecret::Locked)]);
        assert_eq!(locked.resolve_typed(defs[0].clone(), &[]), Err(UnreadableSecret::Locked));
        assert_eq!(locked.resolve_typed(defs[0].clone(), &typed).unwrap().secret_values, typed);

        // The file itself cannot be read: neither the environment nor an empty text stands in.
        let path = vault_path(&ctx);
        std::fs::remove_file(&path).unwrap();
        std::fs::create_dir(&path).unwrap();
        let found = with_key(7).resolve(defs);
        assert_eq!((found.servers.len(), found.unreadable), (1, vec![("gh".to_string(), UnreadableSecret::Vault)]));
    }
}
