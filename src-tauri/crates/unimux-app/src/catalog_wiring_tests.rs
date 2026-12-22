use std::path::{Path, PathBuf};

use serde_json::{Value, json};
use unimux_chat::PermissionLevel;
use unimux_core::dev_overrides::DevOverrides;
use unimux_ipc::{Call, Caller, Contract, Reply, Router, RouterBuilder};

use super::*;
use crate::chat_wiring::tests::{TestContext, test_context_with};

/// Two projects, an MCP server and Claude and Codex turned on, whatever this computer has installed.
fn context(settings: Value) -> TestContext {
    let mut all = json!({
        "providers": { "claude": { "enabled": true, "defaultModel": "opus" }, "codex": { "enabled": true }, "gemini": { "enabled": false } },
        "mcpServers": [{ "id": "s1", "name": "github", "transport": "stdio", "command": "npx", "enabled": true, "scope": {} }],
    });
    all.as_object_mut().unwrap().extend(settings.as_object().unwrap().clone());
    let ctx = test_context_with(DevOverrides::default(), json!({ "version": 1, "projects": [], "settings": all }));
    let root = ctx.data_dir.join("zażółć gęślą");
    std::fs::create_dir_all(&root).unwrap();
    let projects = json!([{ "id": "p1", "name": "p1", "path": root, "tabs": [], "archive": [] }, { "id": "p2", "name": "remote", "path": "", "tabs": [] }]);
    set(&ctx, "projects", projects);
    ctx
}

fn set(ctx: &TestContext, key: &str, value: Value) {
    let seed = |state: &Value| {
        let mut next = state.clone();
        next[key] = value.clone();
        Ok(next)
    };
    ctx.state.change(seed, None, false).unwrap();
}

fn router(ctx: &TestContext) -> Router {
    let mut builder = RouterBuilder::new(Contract::embedded());
    crate::commands::catalog::register(&mut builder, ctx);
    assert!(builder.errors().is_empty(), "{:?}", builder.errors());
    builder.build(ctx.guard.clone())
}

async fn invoke(router: &Router, channel: &str, args: Vec<Value>) -> Value {
    let caller = Caller::new("main", "http://tauri.localhost/index.html");
    match router.invoke(Call::new(channel, caller, args)).await.unwrap() {
        Reply::Json(v) => v,
        other => panic!("{channel} answered {other:?}"),
    }
}

fn definition(name: &str) -> Value {
    json!({ "name": name, "description": "Reviews diffs.", "instructions": "You review changes.\n" })
}

#[test]
fn user_claude_dir_honours_claude_config_dir() {
    let env = |value: &str| [("CLAUDE_CONFIG_DIR".to_string(), value.to_string())];
    assert_eq!(user_claude_dir(&env(" D:/c "), Path::new("H")), PathBuf::from("D:/c"));
    assert_eq!(user_claude_dir(&env(""), Path::new("H")), Path::new("H").join(".claude"));
    assert_eq!(user_claude_dir(&[], Path::new("H")), Path::new("H").join(".claude"));
}

#[tokio::test]
async fn catalog_save_read_conflict_over_ipc() {
    let ctx = context(json!({}));
    let r = router(&ctx);
    let saved = invoke(&r, "catalog:save", vec![json!("unimux:r"), definition("r"), Value::Null]).await;
    assert_eq!((&saved["ok"], &saved["entry"]["agentRef"]), (&json!(true), &json!("unimux:r")));
    assert!(ctx.data_dir.join("agents/r.md").is_file());
    let read = invoke(&r, "catalog:read", vec![json!("unimux:r")]).await;
    assert_eq!(read, saved);

    let conflict = invoke(&r, "catalog:save", vec![json!("unimux:r"), definition("r"), json!("old")]).await;
    assert_eq!(conflict, json!({ "ok": false, "code": "conflict" }));
    let exists = invoke(&r, "catalog:save", vec![json!("unimux:r"), definition("r"), Value::Null]).await;
    assert_eq!(exists["code"], "exists");
    let invalid = invoke(&r, "catalog:save", vec![json!("unimux:q"), definition("r"), Value::Null]).await;
    assert_eq!((&invalid["code"], &invalid["problems"][0]["code"]), (&json!("invalid"), &json!("nameMismatch")));

    let copy = invoke(&r, "catalog:duplicate", vec![json!("unimux:r"), json!("r2"), json!("project"), json!("p1")]).await;
    assert_eq!((&copy["entry"]["agentRef"], &copy["entry"]["readByClaude"]), (&json!("project:p1:r2"), &json!(true)));
    let refs = |list: Value| -> Vec<String> {
        list.as_array().unwrap().iter().map(|e| e["agentRef"].as_str().unwrap().to_string()).collect()
    };
    let list = invoke(&r, "catalog:list", vec![json!("p1")]).await;
    assert_eq!(refs(list), ["builtin:claude", "builtin:codex", "unimux:r", "project:p1:r2"]);

    let gone = invoke(&r, "catalog:remove", vec![json!("unimux:r"), saved["entry"]["hash"].clone()]).await;
    assert_eq!(gone, json!({ "ok": true }));
    assert_eq!(invoke(&r, "catalog:read", vec![json!("unimux:r")]).await, json!({ "ok": false, "code": "notFound" }));
    let builtin = invoke(&r, "catalog:remove", vec![json!("builtin:claude"), json!("builtin")]).await;
    assert_eq!(builtin["code"], "readOnly");
}

#[tokio::test]
async fn agent_spec_comes_from_the_catalog() {
    let ctx = context(json!({ "agentMode": { "defaultPermission": "auto" } }));
    let r = router(&ctx);
    let mut reviewer = definition("reviewer");
    reviewer["model"] = json!("sonnet");
    reviewer["unimux"] = json!({ "provider": "claude", "permission": "ask", "subagents": ["helper"], "mcpServers": ["github"], "strictMcp": true });
    invoke(&r, "catalog:save", vec![json!("unimux:helper"), definition("helper"), Value::Null]).await;
    let saved = invoke(&r, "catalog:save", vec![json!("unimux:reviewer"), reviewer, Value::Null]).await;
    assert_eq!(saved["entry"]["problems"], json!([]), "the provider, the server and the subagent are known");

    let spec = launch_spec(&ctx, "unimux:reviewer", "p1").unwrap();
    assert_eq!((spec.provider.as_str(), spec.model.as_deref()), ("claude", Some("sonnet")));
    assert_eq!((spec.permission, spec.strict_mcp), (PermissionLevel::Ask, true));
    assert_eq!((spec.instructions.as_str(), &spec.mcp_servers), ("You review changes.\n", &vec!["github".to_string()]));
    assert_eq!(
        spec.agents_json,
        Some(json!({ "helper": { "description": "Reviews diffs.", "prompt": "You review changes.\n" } }))
    );
    let answer = invoke(&r, "catalog:launchSpec", vec![json!("unimux:reviewer"), json!("p1")]).await;
    assert_eq!(answer, json!({ "ok": true, "spec": spec }));

    let builtin = launch_spec(&ctx, "builtin:codex", "p1").unwrap();
    assert_eq!((builtin.provider.as_str(), builtin.instructions.as_str(), builtin.model), ("codex", "", None));
    assert_eq!((builtin.permission, builtin.strict_mcp, builtin.agents_json), (PermissionLevel::Auto, false, None));
    assert_eq!(launch_spec(&ctx, "builtin:claude", "p1").unwrap().model.as_deref(), Some("opus"));
    assert!(launch_spec(&ctx, "builtin:gemini", "p1").is_none(), "turned off");
    assert!(launch_spec(&ctx, "user:nobody", "p1").is_none());
}

#[tokio::test]
async fn an_agent_of_an_unknown_provider_does_not_start() {
    let ctx = context(json!({}));
    let r = router(&ctx);
    let mut agent = definition("lost");
    agent["unimux"] = json!({ "provider": "custom-gone" });
    let saved = invoke(&r, "catalog:save", vec![json!("unimux:lost"), agent, Value::Null]).await;
    assert_eq!(saved["entry"]["problems"][0]["code"], "unknownProvider");
    let answer = invoke(&r, "catalog:launchSpec", vec![json!("unimux:lost"), json!("p1")]).await;
    assert_eq!((&answer["code"], &answer["problems"][0]["code"]), (&json!("invalid"), &json!("unknownProvider")));
}

#[tokio::test]
async fn the_catalog_follows_the_settings() {
    let ctx = context(json!({}));
    let agents = |ctx: &TestContext| {
        let list = ensure_catalog(ctx).list_agents(None);
        list.into_iter().map(|e| e.agent_ref).collect::<Vec<_>>()
    };
    assert_eq!(agents(&ctx), ["builtin:claude", "builtin:codex"]);
    set(&ctx, "settings", json!({ "providers": { "claude": { "enabled": true }, "codex": { "enabled": false } } }));
    assert_eq!(agents(&ctx), ["builtin:claude"]);
    assert!(Arc::ptr_eq(&ensure_catalog(&ctx), ctx.catalog.get().unwrap()));
}
