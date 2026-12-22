use super::*;

fn headers(def: &McpServerDef) -> Vec<(&str, &str)> {
    def.headers_from_env.iter().map(|h| (h.header.as_str(), h.env.as_str())).collect()
}

#[test]
fn import_never_keeps_values() {
    let d = import_mcp_json(
        r#"{"mcpServers":{"gh":{"command":"npx","args":["-y","x"],"env":{"GH_TOKEN":"ghp_123","URL":"${BASE}"}}}}"#,
    );
    assert_eq!(d[0].secret_env, ["GH_TOKEN", "BASE"]);
    assert!(!serde_json::to_string(&d).unwrap().contains("ghp_123"));
    assert_eq!((d[0].name.as_str(), d[0].command.as_deref()), ("gh", Some("npx")));
    assert_eq!(d[0].args, ["-y", "x"]);
    assert!(d[0].env.is_empty() && !d[0].enabled && d[0].scope == Default::default());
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
    let d = import_claude_json(&text);
    assert_eq!(d.iter().map(|s| s.name.as_str()).collect::<Vec<_>>(), ["my-api", "my-api-2"]);
    assert_eq!((d[0].transport, d[0].url.as_deref()), (McpTransport::Http, Some("https://x.test/mcp")));
    assert_eq!(headers(&d[0]), [("Authorization", "MY_API_AUTHORIZATION"), ("X-Key", "API_KEY")]);
    assert_eq!(d[0].secret_env, ["MY_API_AUTHORIZATION", "API_KEY"]);
    // PATH may not be set by a server; the reference in the arguments is asked for.
    assert_eq!(d[1].secret_env, ["PORT", "RUN_TOKEN"]);
    let json = serde_json::to_string(&d).unwrap();
    assert!(!json.contains("sk-"), "{json}");
    assert_ne!(d[0].id, d[1].id);
    assert!(import_claude_json("{ not json").is_empty());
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
    );
    let by_name = |name: &str| d.iter().find(|s| s.name == name).unwrap();
    let linear = by_name("linear");
    assert_eq!(linear.url.as_deref(), Some("https://mcp.linear.test/mcp"));
    assert_eq!(headers(linear), [("Authorization", "LINEAR_TOKEN"), ("X-Region", "LINEAR_X_REGION"), ("X-Team", "TEAM_ID")]);
    assert_eq!(linear.secret_env, ["LINEAR_TOKEN", "LINEAR_X_REGION", "TEAM_ID"]);
    assert_eq!(by_name("files").secret_env, ["API_KEY", "HOME_TOKEN", "REMOTE_TOKEN"]);
    assert!(!serde_json::to_string(&d).unwrap().contains("-secret"));
    assert!(import_codex_toml("= broken").is_empty());
}

#[test]
fn taken_names_get_a_number() {
    let taken = ["GH".to_string(), "gh-2".to_string()];
    let d = with_free_names(import_mcp_json(r#"{"mcpServers":{"gh":{"command":"a"},"b":{"command":"b"}}}"#), &taken);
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
        assert_eq!(read_servers(source, &file).unwrap()[0].name, "a");
        assert_eq!(std::fs::read(&file).unwrap(), text.as_bytes());
        assert_eq!(std::fs::metadata(&file).unwrap().modified().unwrap(), before);
    }
    assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 3);
    // No file, no servers.
    assert!(read_servers(ImportSource::Codex, &dir.path().join("none.toml")).unwrap().is_empty());
}
