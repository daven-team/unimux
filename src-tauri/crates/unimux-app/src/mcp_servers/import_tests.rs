use super::*;

fn notes(server: &ImportedServer) -> Vec<(&str, &str)> {
    server.notes.iter().map(|n| (n.key, n.params.get("names").and_then(Value::as_str).unwrap_or_default())).collect()
}

fn env(def: &McpServerDef) -> Vec<(&str, &str)> {
    def.env.iter().map(|p| (p.name.as_str(), p.value.as_str())).collect()
}

/// The server `name` of `.mcp.json` with this entry.
fn imported(name: &str, entry: &Value) -> ImportedServer {
    let mut found = import_mcp_json(&json!({ "mcpServers": { name: entry } }).to_string());
    assert!(found.skipped.is_empty(), "{:?}", found.skipped);
    found.servers.remove(0)
}

fn headers(def: &McpServerDef) -> Vec<(&str, &str)> {
    def.headers_from_env.iter().map(|h| (h.header.as_str(), h.env.as_str())).collect()
}

#[test]
fn import_never_keeps_values() {
    let d = import_mcp_json(
        r#"{"mcpServers":{"gh":{"command":"npx","args":["-y","x"],"env":{"GH_TOKEN":"ghp_123","URL":"${BASE}"}}}}"#,
    )
    .servers;
    assert_eq!(d[0].secret_env, ["GH_TOKEN", "BASE"]);
    assert!(!serde_json::to_string(&d).unwrap().contains("ghp_123"));
    assert_eq!((d[0].name.as_str(), d[0].command.as_deref()), ("gh", Some("npx")));
    assert_eq!(d[0].args, ["-y", "x"]);
    // The variable the server reads keeps its reference: it gets the value of BASE.
    assert_eq!(env(&d[0]), [("URL", "${BASE}")]);
    assert!(!d[0].enabled && d[0].scope == Default::default());
}

#[test]
fn import_claude_json_maps_headers_and_skips_what_does_not_fit() {
    // A file saved by a Windows editor: with a BOM.
    let text = "\u{feff}{\"projects\":{\"D:/x\":{\"mcpServers\":{\"other\":{\"command\":\"a\"}}}},\"mcpServers\":".to_string()
        + r#"{
            "my api":{"type":"http","url":"https://me:sk-3@x.test/mcp","headers":{"Authorization":"Bearer sk-1","X-Key":"${API_KEY:-sk-2}"}},
            "my-api":{"type":"stdio","command":"run","args":["--token","${RUN_TOKEN}"],"env":{"PATH":"C:/x","PORT":80}},
            "Unimux":{"command":"npx"},
            "old":{"type":"sse","url":"https://x.test/sse"},
            "empty":{}
        }}"#;
    let found = import_claude_json(&text);
    let d = &found.servers;
    assert_eq!(d.iter().map(|s| s.name.as_str()).collect::<Vec<_>>(), ["my-api", "my-api-2"]);
    assert_eq!((d[0].transport, d[0].url.as_deref()), (McpTransport::Http, Some("https://x.test/mcp")));
    assert_eq!(headers(&d[0]), [("Authorization", "MY_API_AUTHORIZATION"), ("X-Key", "API_KEY")]);
    assert_eq!(d[0].secret_env, ["MY_API_AUTHORIZATION", "API_KEY"]);
    assert_eq!(notes(&d[0]), [(WHOLE, "MY_API_AUTHORIZATION"), (DEFAULTS, "API_KEY"), (LOGIN, "")]);
    // PATH may not be set by a server; the reference in the arguments is asked for.
    assert_eq!(d[1].secret_env, ["PORT", "RUN_TOKEN"]);
    assert_eq!(notes(&d[1]), [(LOST, "PATH"), (NOT_IN_CODEX, "")]);
    let skipped: Vec<_> = found.skipped.iter().map(|(name, note)| (name.as_str(), note.key)).collect();
    assert_eq!(skipped, [("Unimux", RESERVED), ("old", NOT_SUPPORTED), ("empty", NOT_SUPPORTED)]);
    let answer = found.to_json();
    assert_eq!((&answer[0]["name"], &answer[0]["skipped"]), (&json!("my-api"), &Value::Null));
    assert_eq!((&answer[3]["name"], &answer[3]["skipped"]), (&json!("old"), &json!(true)));
    assert_eq!(answer[3]["notes"], json!([{ "key": NOT_SUPPORTED }]));
    let json = serde_json::to_string(d).unwrap();
    assert!(!json.contains("sk-"), "{json}");
    assert_ne!(d[0].id, d[1].id);
    assert!(import_claude_json("{ not json").servers.is_empty());
}

#[test]
fn import_codex_toml_maps_bearer_and_headers() {
    let d = import_codex_toml(
        r#"
model = "gpt"
[mcp_servers.linear]
url = "https://mcp.linear.test/mcp"
bearer_token_env_var = "LINEAR_TOKEN"
http_headers = { "X-Region" = "eu-secret", "authorization" = "Bearer other-secret" }
env_http_headers = { "X-Team" = "TEAM_ID" }

[mcp_servers.files]
command = "npx"
args = ["-y", "files"]
env_vars = ["HOME_TOKEN", { name = "REMOTE_TOKEN", source = "remote" }]
[mcp_servers.files.env]
API_KEY = "key-secret"
"#,
    )
    .servers;
    let by_name = |name: &str| d.iter().find(|s| s.name == name).unwrap();
    let linear = by_name("linear");
    assert_eq!(linear.url.as_deref(), Some("https://mcp.linear.test/mcp"));
    assert_eq!(
        headers(linear),
        [("Authorization", "LINEAR_AUTHORIZATION"), ("X-Region", "LINEAR_X_REGION"), ("X-Team", "TEAM_ID")]
    );
    // Codex puts `Bearer ` in front of the token, so the header here has it too.
    assert_eq!(env(linear), [("LINEAR_AUTHORIZATION", "Bearer ${LINEAR_TOKEN}")]);
    assert_eq!(linear.secret_env, ["LINEAR_TOKEN", "LINEAR_X_REGION", "TEAM_ID"]);
    assert_eq!(by_name("files").secret_env, ["API_KEY", "HOME_TOKEN", "REMOTE_TOKEN"]);
    assert!(!serde_json::to_string(&d).unwrap().contains("-secret"));
    assert!(import_codex_toml("= broken").servers.is_empty());
}

#[test]
fn taken_names_get_a_number() {
    let taken = ["GH".to_string(), "gh-2".to_string()];
    let d = with_free_names(import_mcp_json(r#"{"mcpServers":{"gh":{"command":"a"},"b":{"command":"b"}}}"#).servers, &taken);
    assert_eq!(d.iter().map(|s| s.name.as_str()).collect::<Vec<_>>(), ["gh-3", "b"]);
}

#[test]
fn import_never_writes_sources() {
    let dir = tempfile::tempdir().unwrap();
    for (source, name, text) in [
        (ImportSource::ClaudeUser, ".claude.json", r#"{"numStartups":3,"mcpServers":{"a":{"command":"npx","env":{"K":"v"}}}}"#),
        (ImportSource::Project, ".mcp.json", "{\r\n\"mcpServers\":{\"a\":{\"command\":\"npx\"}}}\r\n"),
        (ImportSource::Codex, "config.toml", "[mcp_servers.a]\ncommand = \"npx\"\n"),
    ] {
        let file = dir.path().join(name);
        std::fs::write(&file, text).unwrap();
        let before = std::fs::metadata(&file).unwrap().modified().unwrap();
        assert_eq!(read_servers(source, &file).unwrap().servers[0].name, "a");
        assert_eq!(std::fs::read(&file).unwrap(), text.as_bytes());
        assert_eq!(std::fs::metadata(&file).unwrap().modified().unwrap(), before);
    }
    assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 3);
    // No file, no servers.
    assert!(read_servers(ImportSource::Codex, &dir.path().join("none.toml")).unwrap().servers.is_empty());
}

/// Every value typed, as "Testuj", a cell and a thread get it.
fn filled(server: &ImportedServer, values: &[(&str, &str)]) -> user_mcp::FilledMcpServer {
    let secret_values = values.iter().map(|(n, v)| EnvPair { name: n.to_string(), value: v.to_string() }).collect();
    let def = McpServerDef::clone(server);
    let names: Vec<&str> = values.iter().map(|(n, _)| *n).collect();
    assert_eq!(def.secret_env, names);
    ResolvedMcpServer { def, secret_values }.filled()
}

#[test]
fn text_around_a_reference_stays() {
    let auth = json!({ "Authorization": "Bearer ${GITHUB_TOKEN}", "X-Mixed": "hunter2 ${GITHUB_TOKEN}" });
    let d = imported("gh", &json!({ "type": "http", "url": "https://x.test/${TEAM}/mcp", "headers": auth }));
    assert_eq!(headers(&d), [("Authorization", "GH_AUTHORIZATION"), ("X-Mixed", "GH_X_MIXED")]);
    assert_eq!(notes(&d), [(WHOLE, "GH_X_MIXED"), (NOT_IN_CODEX, "")]);
    let server = filled(&d, &[("TEAM", "a"), ("GITHUB_TOKEN", "tok"), ("GH_X_MIXED", "x")]);
    assert_eq!(server.url, "https://x.test/a/mcp");
    assert_eq!(server.headers[0], ("Authorization".to_string(), "Bearer tok".to_string()));

    let vars = json!({ "DB": "postgres://${HOST}:5432/db", "TOKEN": "x-${TOKEN}", "HOST": "${HOST}" });
    let d = imported("db", &json!({ "command": "run", "args": ["${PORT:-80}", "${HOME}"], "env": vars }));
    assert_eq!(env(&d), [("DB", "postgres://${HOST}:5432/db")]);
    assert_eq!((d.secret_env.join(" "), d.args.join(" ")), ("HOST TOKEN PORT".to_string(), "${PORT} ${HOME}".to_string()));
    assert_eq!(notes(&d), [(WHOLE, "TOKEN"), (DEFAULTS, "PORT"), (NOT_IN_CODEX, "")]);
}

#[test]
fn secrets_written_out_in_arguments_and_addresses_are_asked_for() {
    let args =
        json!(["-y", "x", "--api-key", "sk-1", "--api-key=sk-2", "--header", "Authorization: Bearer sk-3", "pg://u:sk-4@h/db"]);
    let d = imported("my db", &json!({ "command": "npx", "args": args }));
    assert_eq!(
        d.args,
        [
            "-y",
            "x",
            "--api-key",
            "${MY_DB_API_KEY}",
            "--api-key=${MY_DB_API_KEY_2}",
            "--header",
            "Authorization: Bearer ${MY_DB_AUTHORIZATION}",
            "pg://u:${MY_DB_PASSWORD}@h/db",
        ]
    );
    let values = [("MY_DB_API_KEY", "1"), ("MY_DB_API_KEY_2", "2"), ("MY_DB_AUTHORIZATION", "3"), ("MY_DB_PASSWORD", "4")];
    assert_eq!(filled(&d, &values).args[3..], ["1", "--api-key=2", "--header", "Authorization: Bearer 3", "pg://u:4@h/db"]);
    assert_eq!(notes(&d), [(NOT_IN_CODEX, "")]);

    let d = imported("api", &json!({ "url": "https://x.test/mcp?apiKey=sk-1&region=eu" }));
    assert_eq!(
        (d.url.as_deref(), d.secret_env.join(" ")),
        (Some("https://x.test/mcp?apiKey=${API_APIKEY}&region=eu"), "API_APIKEY".into())
    );
    assert!(!json!(d).to_string().contains("sk-"));
}

#[test]
fn a_secret_keeps_no_text_around_a_reference() {
    let vars = json!({ "DB_PASSWORD": "swordfish-${SUFFIX}", "API_TOKEN": "Bearer ${T}" });
    let d = imported("db", &json!({ "command": "run", "env": vars }));
    assert_eq!((env(&d), d.secret_env.join(" ")), (vec![("API_TOKEN", "Bearer ${T}")], "DB_PASSWORD T".to_string()));
    assert_eq!(notes(&d), [(WHOLE, "DB_PASSWORD"), (NOT_IN_CODEX, "")]);

    let d = imported("api", &json!({ "url": "https://x.test/mcp", "headers": { "X-Api-Key": "correcthorse ${T}" } }));
    assert_eq!((headers(&d), d.env.len()), (vec![("X-Api-Key", "API_X_API_KEY")], 0));
    assert_eq!((d.secret_env.join(" "), notes(&d)), ("API_X_API_KEY".to_string(), vec![(WHOLE, "API_X_API_KEY")]));
}

#[test]
fn passwords_of_login_options_are_asked_for_and_packages_stay() {
    let args = json!(["--user", "admin:hunter2", "-p", "hunter2", "-phunter2", "-p", "8080:80"]);
    let d = imported("db", &json!({ "command": "run", "args": args }));
    let expected = ["--user", "admin:${DB_PASSWORD}", "-p", "${DB_PASSWORD_2}", "-p${DB_PASSWORD_3}", "-p", "8080:80"];
    assert_eq!(d.args, expected);

    let d = imported("pkg", &json!({ "command": "npx", "args": ["-y", "-p", "@a/b", "mcp-b", "-p", "hunter2"] }));
    assert_eq!(d.args, ["-y", "-p", "@a/b", "mcp-b", "-p", "${PKG_PASSWORD}"]);
    // One argument that is hard to read does not stop the others.
    let d = imported("pg", &json!({ "command": "npx", "args": ["postgres://me:pass:word@db/x"] }));
    assert_eq!(d.args, ["postgres://me:${PG_PASSWORD}@db/x"]);
}

#[test]
fn a_variable_codex_does_not_look_up_is_told() {
    let d = imported("a", &json!({ "command": "run", "args": ["${PATH}"] }));
    assert_eq!((d.args.join(" "), notes(&d)), ("${PATH}".to_string(), vec![(NOT_IN_CODEX, "")]));
}

#[test]
fn a_variable_the_agent_reads_gets_a_secret_of_another_name() {
    let vars = json!({ "OPENAI_API_KEY": "sk-1", "ANTHROPIC_API_KEY": "${ANTHROPIC_API_KEY}", "MC_CELL_ID": "x" });
    let d = imported("openai", &json!({ "command": "npx", "env": vars }));
    assert_eq!(
        env(&d),
        [("OPENAI_API_KEY", "${MCP_OPENAI_OPENAI_API_KEY}"), ("ANTHROPIC_API_KEY", "${MCP_OPENAI_ANTHROPIC_API_KEY}")]
    );
    assert_eq!(d.secret_env, ["MCP_OPENAI_OPENAI_API_KEY", "MCP_OPENAI_ANTHROPIC_API_KEY"]);
    assert_eq!(notes(&d), [(LOST, "MC_CELL_ID"), (NOT_IN_CODEX, "")]);

    let found = import_codex_toml("[mcp_servers.img]\ncommand = \"npx\"\nenv_vars = [\"OPENAI_API_KEY\", \"PATH\"]\n");
    let d = &found.servers[0];
    assert_eq!(
        (env(d), d.secret_env.as_slice()),
        (vec![("OPENAI_API_KEY", "${IMG_OPENAI_API_KEY}")], &["IMG_OPENAI_API_KEY".to_string()][..])
    );
}

#[test]
fn what_the_import_does_not_know_is_told() {
    let entry = json!({ "command": "npx", "args": ["a", 1], "cwd": "D:/x", "timeout": 5 });
    assert_eq!(notes(&imported("a", &entry)), [(LOST, "args, cwd, timeout")]);
    let entry = json!({ "url": "https://x.test/mcp", "headers": { "X_Under": "v" } });
    assert_eq!(notes(&imported("b", &entry)), [(LOST, "X_Under")]);
    let found = import_codex_toml("[mcp_servers.a]\ncommand = \"npx\"\nenabled = true\ntool_timeout_sec = 9\n");
    assert_eq!(notes(&found.servers[0]), [(LOST, "tool_timeout_sec")]);
    assert!(imported("c", &json!({ "command": "npx", "args": ["-y", "x"] })).notes.is_empty());
}

/// Codex reads its own file too: an imported server that did not change would run twice in it.
#[test]
fn a_server_imported_from_codex_unchanged_goes_to_codex_once() {
    let home = tempfile::tempdir().unwrap();
    let config = r#"
        [mcp_servers.gh]
        command = "npx"
        args = ["-y", "server"]
        env = { GH_TOKEN = "s3cr3t", OPENAI_API_KEY = "s3cr3t" }

        [mcp_servers.api]
        url = "https://x.test/mcp"
        http_headers = { Authorization = "Bearer s3cr3t" }
    "#;
    std::fs::write(home.path().join("config.toml"), config).unwrap();
    let env = [("CODEX_HOME".to_string(), home.path().to_string_lossy().into_owned())];
    let typed = |value: &str| -> Vec<ResolvedMcpServer> {
        let resolved = |s: ImportedServer| {
            let value = if s.def.transport == McpTransport::Http { format!("Bearer {value}") } else { value.to_string() };
            let secret_values = s.def.secret_env.iter().map(|n| EnvPair { name: n.clone(), value: value.clone() }).collect();
            ResolvedMcpServer { def: s.def, secret_values }
        };
        import_codex_toml(config).servers.into_iter().map(resolved).collect()
    };
    let names = |servers| {
        let servers = user_mcp::beside_codex_config(servers, &env, home.path());
        servers.into_iter().map(|s| s.def.name).collect::<Vec<_>>()
    };
    assert_eq!(typed("s3cr3t").len(), 2);
    assert!(names(typed("s3cr3t")).is_empty());
    // With the keys of another account they are other servers.
    assert_eq!(names(typed("other")), ["api-unimux", "gh-unimux"]);
}
