//! The tool definitions themselves: 1.1.4's mcp-protocol.test.ts 'token footprint' and 'tool definitions are portable across
//! Claude Code and Codex', and the MCP part of zod-schemas.test.ts (the hand-written JSON Schemas, the tool schemas).

use serde_json::{Value, json};
use unimux_core::js_json::stringify;
use unimux_core::utf16;
use unimux_mcp::catalog::{self, CatalogVariant, Delegation, McpClientKind, Role, RoleKind, Who, tools_for};
use unimux_mcp::{apptools, schemas};

/// `Math.round(JSON.stringify(value).length / 3.6)`
fn tokens(v: &Value) -> f64 {
    (utf16::len(&stringify(v)) as f64 / 3.6).round()
}

fn listed(role: Role) -> &'static [Value] {
    catalog::tools_for_role(Some(role))
}

#[test]
fn lists_role_specific_tools_that_are_at_least_40_percent_cheaper_than_the_old_21_tool_list() {
    // Before the redesign every role received all 21 tools: 14754 chars (~4098 tokens) plus 1175 chars of instructions.
    let cell = "3f2b8c1e-0d4a-4b7e-9c11-2a5d6e7f8091";
    let size = |role: Role, name: &str| {
        let model_facing: Vec<Value> = listed(role)
            .iter()
            .map(|t| json!({ "name": t["name"], "description": t["description"], "input_schema": t["inputSchema"] }))
            .collect();
        let who = Who { cell, name: Some(&json!(name)), project: Some(&json!("Project")) };
        let instructions = catalog::instructions(Some(role), &who, &Delegation::default());
        tokens(&Value::Array(model_facing)) + tokens(&json!(instructions))
    };
    let coordinator = size(Role::Coordinator, "Lead");
    let worker = size(Role::Worker, "Backend");
    assert!(coordinator < 4425.0 * 0.6, "{coordinator}");
    assert!(worker < 4425.0 * 0.6, "{worker}");
    assert!(worker < coordinator);
}

#[test]
fn shows_workers_none_of_the_coordinator_only_tools() {
    let names: Vec<&str> = listed(Role::Worker).iter().map(|t| t["name"].as_str().unwrap()).collect();
    for name in ["create_grid", "close_grid", "update_grid", "save_preset", "create_task", "get_tasks", "deliver"] {
        assert!(!names.contains(&name), "{name}");
    }
    for name in ["get_context", "read_inbox", "wait_for", "update_task", "send_message", "update_agent", "list_agents", "help"] {
        assert!(names.contains(&name), "{name}");
    }
}

fn walk(schema: &Value, path: &str, problems: &mut Vec<String>) {
    let Some(s) = schema.as_object() else { return };
    for keyword in ["$ref", "$schema", "$defs", "definitions", "anyOf", "oneOf", "allOf", "not", "if", "const"] {
        if s.contains_key(keyword) {
            problems.push(format!("{path}: {keyword}"));
        }
    }
    match s.get("type") {
        None => problems.push(format!("{path}: missing type")),
        Some(Value::Array(_)) | Some(Value::String(_)) if s["type"].is_array() || s["type"] == "null" => {
            problems.push(format!("{path}: type {}", s["type"]))
        }
        _ => {}
    }
    if s.get("type") == Some(&json!("array")) {
        match s.get("items") {
            None => problems.push(format!("{path}: array without items")),
            Some(items) => walk(items, &format!("{path}[]"), problems),
        }
    }
    if s.get("type") == Some(&json!("object")) {
        match s.get("properties").and_then(Value::as_object) {
            None => problems.push(format!("{path}: object without properties")),
            Some(props) => {
                for (k, v) in props {
                    walk(v, &format!("{path}.{k}"), problems);
                }
            }
        }
    }
}

#[test]
fn uses_flat_self_contained_schemas_and_valid_tool_names_for_every_role() {
    for role in [Role::Coordinator, Role::Worker] {
        for tool in listed(role) {
            let name = tool["name"].as_str().unwrap();
            let mut problems = Vec::new();
            walk(&tool["inputSchema"], name, &mut problems);
            assert!(problems.is_empty(), "{name}: {problems:?}");
            assert!(
                !name.is_empty() && name.len() <= 40 && name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
            );
            // Claude Code and Codex prefix the server name: mcp__unimux__<tool> must stay within 64 characters.
            assert!(format!("mcp__unimux__{name}").len() <= 64);
            assert!(utf16::len(tool["description"].as_str().unwrap()) <= 420, "{name}");
            assert_eq!(tool["inputSchema"]["type"], "object");
        }
    }
}

fn keys(v: &Value) -> Vec<String> {
    let mut k: Vec<String> = v.as_object().map(|m| m.keys().cloned().collect()).unwrap_or_default();
    k.sort();
    k
}

#[test]
fn keeps_the_advertised_properties_in_step_with_what_the_tools_accept() {
    // Accepted but intentionally not advertised (kept for older prompts or because help documents them).
    let hidden = |name: &str| -> &'static [&'static str] {
        match name {
            "list_agents" => &["projectId"],
            "read_inbox" => &["offset", "openOnly"],
            "get_tasks" => &["projectId"],
            "create_grid" => &["layout", "projectId", "color"],
            "save_preset" => &["id"],
            "update_grid" => &["color", "projectId"],
            "update_task" => &["cellId"],
            // 1.2.8: the operation's own schema; projectId is advertised by the app variant.
            "close_grid" => &["projectId"],
            _ => &[],
        }
    };
    // The base definitions are what a role without an override lists; check them through the role that lists the tool.
    for def in catalog::definitions_all() {
        let role = def.roles[0];
        let shown = catalog::tools_for_role(Some(role)).iter().find(|t| t["name"] == def.name);
        let base = match shown {
            // update_task's coordinator variant differs; the worker one is the base definition.
            Some(_) if def.name == "update_task" => {
                listed(Role::Worker).iter().find(|t| t["name"] == "update_task").unwrap().clone()
            }
            Some(_) if def.name == "update_agent" => {
                listed(Role::Coordinator).iter().find(|t| t["name"] == "update_agent").unwrap().clone()
            }
            Some(t) => t.clone(),
            None => continue, // deliver: unlisted
        };
        let advertised = keys(&base["inputSchema"]["properties"]);
        let mut accepted: Vec<String> = schemas::tool(def.name)
            .unwrap()
            .shape_keys()
            .into_iter()
            .filter(|k| !hidden(def.name).contains(k))
            .map(str::to_string)
            .collect();
        accepted.sort();
        assert_eq!(advertised, accepted, "{}", def.name);
        let required: Vec<&str> = base["inputSchema"]["required"]
            .as_array()
            .map(|r| r.iter().map(|v| v.as_str().unwrap()).collect())
            .unwrap_or_default();
        assert!(required.iter().all(|k| advertised.iter().any(|a| a == k)), "{}", def.name);
    }
    // Role-specific variants may only advertise things the tool accepts.
    for role in [Role::Coordinator, Role::Worker] {
        for t in listed(role) {
            let accepted = schemas::tool(t["name"].as_str().unwrap()).unwrap().shape_keys();
            assert!(
                keys(&t["inputSchema"]["properties"]).iter().all(|k| accepted.contains(&k.as_str())),
                "{role:?} {}",
                t["name"]
            );
        }
    }
    // 1.2.8: the grid tools every cell lists (projectId, SSH hosts, folders).
    for t in catalog::app_grid_tools() {
        let accepted = schemas::tool(t["name"].as_str().unwrap()).unwrap().shape_keys();
        assert!(keys(&t["inputSchema"]["properties"]).iter().all(|k| accepted.contains(&k.as_str())), "app {}", t["name"]);
        assert!(keys(&t["inputSchema"]["properties"]).iter().all(|k| k != "app"), "app {}", t["name"]);
    }
}

#[test]
fn declares_hints_so_codex_asks_before_cross_agent_launch_setting_and_agent_spawning_calls() {
    let hints = |role: Role| -> serde_json::Map<String, Value> {
        listed(role).iter().map(|t| (t["name"].as_str().unwrap().to_string(), t["annotations"].clone())).collect()
    };
    let ask = json!({ "readOnlyHint": false, "destructiveHint": false, "openWorldHint": true });
    let quiet = json!({ "readOnlyHint": false, "destructiveHint": false, "openWorldHint": false });
    let read = json!({ "readOnlyHint": true, "destructiveHint": false, "openWorldHint": false });
    let destructive = json!({ "readOnlyHint": false, "destructiveHint": true, "openWorldHint": false });
    let w = hints(Role::Worker);
    for (name, want) in [
        ("get_context", &read),
        ("list_agents", &read),
        ("wait_for", &read),
        ("help", &read),
        ("read_inbox", &quiet),
        ("update_task", &quiet),
        ("send_message", &ask),
        ("update_agent", &ask),
        // 1.2.8: its own project's prompt library; a removal is allowed by the user in unimux.
        ("snippets", &quiet),
    ] {
        assert_eq!(&w[name], want, "worker {name}");
    }
    let c = hints(Role::Coordinator);
    for (name, want) in [
        ("get_tasks", &read),
        ("create_task", &ask),
        ("create_grid", &ask),
        ("update_agent", &ask),
        ("snippets", &ask),
        ("update_task", &destructive),
        ("close_grid", &destructive),
        ("update_grid", &quiet),
        ("save_preset", &quiet),
        ("read_inbox", &quiet),
    ] {
        assert_eq!(&c[name], want, "coordinator {name}");
    }
}

#[test]
fn shows_workers_only_name_and_color_in_update_agent() {
    let worker = listed(Role::Worker).iter().find(|t| t["name"] == "update_agent").unwrap();
    assert_eq!(keys(&worker["inputSchema"]["properties"]), ["color", "name"]);
    let lead = listed(Role::Coordinator).iter().find(|t| t["name"] == "update_agent").unwrap();
    assert!(lead["inputSchema"]["properties"].get("model").is_some());
}

#[test]
fn the_tool_schemas_accept_omitted_unknown_typed_fields_and_the_json_schemas_stay_hand_written() {
    let grid = schemas::tool("create_grid").unwrap();
    assert_eq!(grid.parse(&json!({ "name": "G" })).unwrap(), json!({ "name": "G" }));
    let any = json!({ "name": "G", "cells": [{ "any": 1 }], "layout": "x" });
    assert_eq!(stringify(&grid.parse(&any).unwrap()), r#"{"name":"G","cells":[{"any":1}],"layout":"x"}"#);
    for role in [Role::Coordinator, Role::Worker] {
        for t in listed(role) {
            assert_eq!(t["inputSchema"]["type"], "object");
            let text = stringify(&t["inputSchema"]);
            assert!(!text.contains("$schema") && !text.contains("$ref") && !text.contains("anyOf"), "{text}");
        }
    }
    // A ZodError becomes an "Invalid arguments" text with the paths of the first issues.
    let op = schemas::operation("update_task").unwrap();
    let issues = op.parse(&json!({ "taskId": "t", "status": "bogus" })).unwrap_err();
    assert!(unimux_mcp::zod::describe(&issues).starts_with("Invalid arguments - status: "));
    let issues = schemas::operation("get_context").unwrap().parse(&json!({ "a": 1, "b": 2 })).unwrap_err();
    assert_eq!(unimux_mcp::zod::describe(&issues), "Invalid arguments - arguments: Unrecognized keys: \"a\", \"b\"");
}

#[test]
fn defaults_trims_and_strict_keys_of_the_automation_schemas() {
    // zod-schemas.test.ts 'automation schemas after zod 4'.
    let inbox = schemas::operation("read_inbox").unwrap();
    assert_eq!(stringify(&inbox.parse(&json!({})).unwrap()), r#"{"acknowledge":false,"openOnly":false,"limit":50,"offset":0}"#);
    assert_eq!(schemas::operation("wait_for").unwrap().parse(&json!({})).unwrap(), json!({ "all": false }));
    assert!(inbox.parse(&json!({ "acknowledge": null })).is_err());
    let update = schemas::operation("update_task").unwrap();
    assert_eq!(
        update.parse(&json!({ "taskId": "t", "status": "completed" })).unwrap(),
        json!({ "taskId": "t", "status": "completed" })
    );
    assert_eq!(
        stringify(&update.parse(&json!({ "taskId": "t", "status": "completed", "result": { "summary": "  done " } })).unwrap()),
        r#"{"taskId":"t","status":"completed","result":{"summary":"done","files":[],"tests":[]}}"#
    );
    let issues =
        update.parse(&json!({ "taskId": "t", "status": "completed", "result": { "summary": "s", "extra": 1 } })).unwrap_err();
    assert_eq!((issues[0].code, issues[0].path.len()), ("unrecognized_keys", 1));
    let agent = schemas::operation("update_agent").unwrap();
    assert_eq!(
        stringify(&agent.parse(&json!({ "cellId": "c", "color": null, "model": null })).unwrap()),
        r#"{"cellId":"c","color":null,"model":null,"restart":false}"#
    );
    assert!(agent.parse(&json!({ "cellId": "c", "model": "-bad" })).is_err());
    let grid = schemas::operation("create_grid").unwrap();
    let parsed =
        grid.parse(&json!({ "name": "G", "cells": [{ "profileId": "p", "muted": true, "dir": "C:/x", "after": [0] }] })).unwrap();
    assert_eq!(stringify(&parsed["cells"]), r#"[{"profileId":"p","worktree":false,"dir":"C:/x","muted":true,"after":[0]}]"#);
    assert!(grid.parse(&json!({ "name": "G", "cells": [{ "profileId": "p", "muted": false }] })).is_err());
    assert_eq!(
        schemas::operation("set_role").unwrap().parse(&json!({ "cellId": "c", "role": null })).unwrap(),
        json!({ "cellId": "c", "role": null })
    );
    assert!(schemas::operation("wait_for").unwrap().parse(&json!({ "timeoutSec": 601 })).is_err());
}

#[test]
fn no_agent_writes_the_line_the_user_has_about_a_cell() {
    let agent = schemas::operation("update_agent").unwrap();
    assert!(agent.parse(&json!({ "cellId": "c", "note": "x" })).is_err());
    let grid = schemas::operation("create_grid").unwrap();
    let cell = json!({ "name": "G", "cells": [{ "profileId": "p", "note": "x" }] });
    assert!(grid.parse(&cell).map_or(true, |parsed| parsed["cells"][0].get("note").is_none()));
}

fn names(v: CatalogVariant) -> Vec<&'static str> {
    tools_for(v, true).iter().map(|t| t["name"].as_str().unwrap()).collect()
}

#[test]
fn claude_member_lists_every_group_but_notes_and_the_deferred_ones() {
    let v = CatalogVariant { client: McpClientKind::Claude, role: RoleKind::Member };
    let n = names(v);
    for g in ["projects", "grids", "ssh", "databases", "git", "files", "library", "usage"] {
        assert!(n.contains(&g), "{g}");
    }
    for g in catalog::CLAUDE_DEFERRED_GROUPS {
        assert!(!n.contains(g) && v.deferred().contains(g), "{g}");
    }
    assert!(!n.contains(&"notes") && !n.contains(&"snippets"));
    // The discovery tool is there only for groups the list leaves out, and the instructions name exactly those.
    assert_eq!(n.contains(&"unimux_more"), !catalog::CLAUDE_DEFERRED_GROUPS.is_empty());
    let who = Who { cell: "c", name: None, project: None };
    let text = catalog::variant_instructions(v, &who, &Delegation::default(), true);
    assert!(text.contains(&format!("({}) are behind unimux_more", v.deferred().join(", "))), "{text}");
}

/// Spec 3.9: a Claude variant grows at most 15 % over the 1.2.8 row of its role, a Codex or ACP one at most 10 %. A group that
/// does not fit goes behind `unimux_more` (`CLAUDE_DEFERRED_GROUPS`); the baseline never moves.
#[test]
fn catalog_variants_fit_the_budget() {
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../test/fixtures/mcp-budget-1.2.8.json");
    let base: Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
    let mut over = Vec::new();
    for v in catalog::variants() {
        let key = v.key();
        let (client, role) = key.split_once('/').unwrap();
        let was = if v.role == RoleKind::AgentSession { "member" } else { role };
        let was = base["variants"][format!("{client}/{was}")]["tokens"].as_u64().unwrap();
        let limit = was * if v.client == McpClientKind::Claude { 115 } else { 110 } / 100;
        let cell = if v.role == RoleKind::AgentSession { "thread:t1" } else { "c1" };
        let who = Who { cell, name: Some(&json!("Dev")), project: Some(&json!("Shop")) };
        let text = catalog::variant_instructions(v, &who, &Delegation::default(), true);
        let now = unimux_mcp::bench::variant_size(tools_for(v, true), &text).tokens;
        if now > limit {
            over.push(format!("{key}: {now} tokens, allowed {limit}"));
        }
    }
    assert!(over.is_empty(), "{over:#?}");
}

/// An agent that does not know it can show a picture says it cannot, so each thread has the tool or hears the way to it.
#[test]
fn a_thread_knows_how_to_show_a_picture() {
    let base = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../test/fixtures/mcp-budget-1.2.8.json");
    let base: Value = serde_json::from_str(&std::fs::read_to_string(base).unwrap()).unwrap();
    for v in catalog::variants() {
        let text = |cell| {
            let who = Who { cell, name: Some(&json!("Dev")), project: Some(&json!("Shop")) };
            catalog::variant_instructions(v, &who, &Delegation::default(), true)
        };
        let tools = tools_for(v, true);
        let chat = tools.iter().find(|t| t["name"] == "chat");
        let key = v.key();
        if v.role == RoleKind::AgentSession {
            // Claude Code would keep it behind a search otherwise.
            let is_loaded = chat.unwrap()["_meta"]["anthropic/alwaysLoad"] == true;
            assert_eq!(is_loaded, v.client == McpClientKind::Claude, "{key}");
            assert!(text("thread:t1").contains("call chat {action:\"show\", paths}"), "{key}");
            continue;
        }
        assert!(chat.is_none(), "{key}");
        // Members are cells, and no cell has a chat.
        assert_eq!(v.deferred().contains(&"chat"), v.role != RoleKind::Member, "{key}");
        assert!(!text("c1").contains("show the user a picture"), "{key}");
        if v.role != RoleKind::Member {
            let told = text("thread:t1");
            assert!(told.contains("name:\"chat\", arguments:{action:\"show\", paths}"), "{key}: {told}");
            // The sentence fits as well (`catalog_variants_fit_the_budget` measures cells here).
            let was = base["variants"][&key]["tokens"].as_u64().unwrap();
            let limit = was * if v.client == McpClientKind::Claude { 115 } else { 110 } / 100;
            let now = unimux_mcp::bench::variant_size(tools, &told).tokens;
            assert!(now <= limit, "{key}: {now} tokens, allowed {limit}");
        }
    }
}

#[test]
fn codex_member_lists_direct_groups_and_more() {
    let n = names(CatalogVariant { client: McpClientKind::Codex, role: RoleKind::Member });
    assert!(n.ends_with(&["projects", "grids", "library", "usage", "unimux_more"]));
    assert!(!n.contains(&"ssh") && !n.contains(&"agents"));
    assert_eq!(n[..5], ["get_context", "create_grid", "close_grid", "update_grid", "help"]);
    assert_eq!(n, names(CatalogVariant { client: McpClientKind::Acp, role: RoleKind::Member }));
}

/// They work on terminal cells only, so a thread would only be refused.
#[test]
fn an_agent_session_lists_no_grid_tools() {
    for client in [McpClientKind::Claude, McpClientKind::Codex, McpClientKind::Acp] {
        let listed = |role| {
            let names = names(CatalogVariant { client, role });
            catalog::APP_GRID_TOOLS.map(|tool| names.contains(&tool))
        };
        assert_eq!((listed(RoleKind::AgentSession), listed(RoleKind::Member)), ([false; 3], [true; 3]), "{client:?}");
    }
}

#[test]
fn app_tools_off_gives_the_1_2_8_rows() {
    for client in [McpClientKind::Claude, McpClientKind::Codex, McpClientKind::Acp] {
        for (role, was) in
            [(RoleKind::Coordinator, Role::Coordinator), (RoleKind::Worker, Role::Worker), (RoleKind::Member, Role::Member)]
        {
            assert_eq!(
                tools_for(CatalogVariant { client, role }, false),
                catalog::tools_for_role(Some(was)),
                "{client:?} {was:?}"
            );
        }
        assert!(tools_for(CatalogVariant { client, role: RoleKind::AgentSession }, false).is_empty());
    }
}

#[test]
fn help_topics_cover_every_group() {
    for v in catalog::variants() {
        let help = tools_for(v, true).iter().find(|t| t["name"] == "help").unwrap();
        let topics = help["inputSchema"]["properties"]["topic"]["enum"].as_array().unwrap();
        for g in apptools::GROUPS {
            assert!(topics.contains(&json!(g.name)), "{} {}", v.key(), g.name);
        }
        for topic in topics {
            let topic = topic.as_str().unwrap();
            let text = catalog::help(topic).or_else(|| apptools::schema::help(topic)).or_else(|| catalog::extra_help(topic));
            assert!(text.is_some(), "{} {topic}", v.key());
        }
    }
}

#[test]
fn every_variant_lists_each_tool_once_with_a_portable_schema() {
    for v in catalog::variants() {
        let mut seen = std::collections::HashSet::new();
        for tool in tools_for(v, true) {
            let name = tool["name"].as_str().unwrap();
            assert!(seen.insert(name), "{} {name}", v.key());
            let mut problems = Vec::new();
            walk(&tool["inputSchema"], name, &mut problems);
            assert!(problems.is_empty(), "{} {name}: {problems:?}", v.key());
        }
    }
}
