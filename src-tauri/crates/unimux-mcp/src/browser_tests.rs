use super::*;
use crate::apptools::fake::FakeApp;
use crate::apptools::{APP_ACTIONS, GROUPS, Gate};
use crate::catalog::{self, RoleKind};
use crate::computer::WithComputer;
use crate::fake::FakeAutomation;
use crate::host::{McpTools, plain_ctx};

const CHAT: &str = "thread:t1";
const CLIENTS: [McpClientKind; 3] = [McpClientKind::Claude, McpClientKind::Codex, McpClientKind::Acp];

fn state() -> Value {
    json!({ "version": 1,
        "projects": [{ "id": "p", "name": "Shop", "path": "/p", "tabs": [{ "id": "g", "name": "Team", "cells": [
            { "id": "lead", "name": "Lead", "profileId": "claude", "role": "coordinator" },
            { "id": "plain", "name": "Dev", "profileId": "claude" }] }] }],
        "profiles": [{ "id": "claude", "name": "Claude", "cli": "claude" }],
        "automation": { "paused": false, "tasks": [], "messages": [], "events": [] },
        "settings": {} })
}

struct Lab {
    automation: FakeAutomation,
    app: FakeApp,
    without: Arc<dyn ToolHost>,
    with: Arc<dyn ToolHost>,
}

fn lab() -> Lab {
    let (automation, app) = (FakeAutomation::with_state(state()), FakeApp::new());
    let without: Arc<dyn ToolHost> = McpTools::with_app(Arc::new(automation.clone()), Arc::new(app.clone()));
    let with = WithBrowser::new(without.clone(), Arc::new(automation.clone()), Arc::new(app.clone()), true);
    Lab { automation, app, without, with }
}

async fn call(host: &Arc<dyn ToolHost>, actor: &str, name: &str, args: Value) -> Result<Value, CallError> {
    host.clone().call(name.into(), Some(args), plain_ctx(actor, false)).await
}

/// The arguments with which each action is a whole call.
fn whole(action: &str) -> Value {
    let mut args = match action {
        "open" => json!({ "url": "https://example.com" }),
        "click" => json!({ "element": 1 }),
        "type" => json!({ "element": 1, "text": "x" }),
        "press" => json!({ "key": "Enter" }),
        "select" => json!({ "element": 1, "option": "Large" }),
        "scroll" => json!({ "direction": "down" }),
        "wait" => json!({ "seconds": 1 }),
        "go" => json!({ "to": "back" }),
        "upload" => json!({ "element": 1, "paths": ["a.txt"] }),
        "handOver" => json!({ "reason": "signIn" }),
        _ => json!({}),
    };
    args["action"] = json!(action);
    args
}

fn actions() -> impl Iterator<Item = &'static str> {
    APP_ACTIONS.iter().filter(|def| def.group == BROWSER_GROUP).map(|def| def.action)
}

#[tokio::test]
async fn without_the_layer_nothing_names_the_group() {
    let host = lab().without;
    assert!(GROUPS.iter().all(|g| g.name != BROWSER_GROUP));
    for client in CLIENTS {
        assert!(!json!(host.tools_for(CHAT, client)).to_string().contains("\"browser\""));
        assert!(!host.instructions_for(CHAT, client).contains(BROWSER_NOTE));
    }
    let found = call(&host, CHAT, MORE_TOOL, json!({ "action": "search" })).await.unwrap();
    assert!(!found.to_string().contains("\"browser\""), "{found}");
    for args in [json!({ "action": "describe", "name": "browser" }), json!({ "action": "call", "name": "browser" })] {
        let refused = call(&host, CHAT, MORE_TOOL, args).await;
        assert!(matches!(&refused, Err(CallError::Tool(why)) if why.starts_with("Unknown tool browser")), "{refused:?}");
    }
    assert_eq!(call(&host, CHAT, BROWSER_GROUP, json!({ "action": "tabs" })).await, Err(CallError::Unknown));
    assert!(call(&host, CHAT, "help", json!({ "topic": "browser" })).await.is_err());
}

/// The sentence still fits the budget of 1.2.8, also beside the one of the control.
#[test]
fn a_chat_gets_a_topic_and_a_sentence_that_fits() {
    let lab = lab();
    let base = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../test/fixtures/mcp-budget-1.2.8.json");
    let base: Value = serde_json::from_str(&std::fs::read_to_string(base).unwrap()).unwrap();
    let (automation, app) = (Arc::new(lab.automation.clone()), Arc::new(lab.app.clone()));
    let control = WithComputer::new(lab.without.clone(), automation.clone(), app.clone(), true);
    let both: Arc<dyn ToolHost> = WithBrowser::new(control, automation, app, true);
    for client in CLIENTS {
        let key = catalog::CatalogVariant { client, role: RoleKind::AgentSession }.key();
        let (was, mut now) = (lab.without.tools_for(CHAT, client), lab.with.tools_for(CHAT, client));
        let help = now.iter_mut().find(|tool| tool["name"] == "help").unwrap();
        let topics = help["inputSchema"]["properties"]["topic"]["enum"].as_array_mut().unwrap();
        assert_eq!(topics.pop(), Some(json!("browser")), "{key}");
        assert_eq!(was, now, "{key}");
        let text = lab.with.instructions_for(CHAT, client);
        assert_eq!(text, format!("{} {BROWSER_NOTE}", lab.without.instructions_for(CHAT, client)), "{key}");
        let limit = base["variants"][&key.replace("agentSession", "member")]["tokens"].as_u64().unwrap()
            * if client == McpClientKind::Claude { 115 } else { 110 }
            / 100;
        let size = crate::bench::variant_size(&both.tools_for(CHAT, client), &both.instructions_for(CHAT, client)).tokens;
        assert!(size <= limit, "{key}: {size} tokens, allowed {limit}");
    }
}

/// A terminal has no panel where the user would see the page.
#[tokio::test]
async fn a_terminal_hears_nothing_of_it_and_gets_a_reason() {
    let lab = lab();
    for client in CLIENTS {
        for actor in ["lead", "plain", "gone"] {
            assert_eq!(lab.with.tools_for(actor, client), lab.without.tools_for(actor, client), "{actor}");
            assert_eq!(lab.with.instructions_for(actor, client), lab.without.instructions_for(actor, client), "{actor}");
        }
    }
    let search = json!({ "action": "search" });
    assert_eq!(call(&lab.with, "plain", MORE_TOOL, search.clone()).await, call(&lab.without, "plain", MORE_TOOL, search).await);
    let refused = Err(CallError::Tool(CHATS_ONLY.into()));
    assert_eq!(call(&lab.with, "plain", BROWSER_GROUP, whole("tabs")).await, refused);
    let more = json!({ "action": "call", "name": "browser", "arguments": whole("tabs") });
    assert_eq!(call(&lab.with, "plain", MORE_TOOL, more).await, refused);
    assert!(lab.app.runs().is_empty());
}

#[tokio::test]
async fn it_is_found_explained_and_called_behind_the_discovery_tool() {
    let lab = lab();
    let names = |found: &Value| found["tools"].as_array().unwrap().iter().map(|t| t["name"].clone()).collect::<Vec<_>>();
    let found = call(&lab.with, CHAT, MORE_TOOL, json!({ "action": "search", "query": "web page" })).await.unwrap();
    assert!(names(&found).contains(&json!("browser")), "{found}");
    let found = call(&lab.with, CHAT, MORE_TOOL, json!({ "action": "search", "query": "worktree" })).await.unwrap();
    assert!(!names(&found).contains(&json!("browser")), "{found}");
    let told = call(&lab.with, CHAT, MORE_TOOL, json!({ "action": "describe", "name": "browser" })).await.unwrap();
    let help = told["help"].as_str().unwrap();
    for def in APP_ACTIONS.iter().filter(|def| def.group == BROWSER_GROUP) {
        assert!(help.contains(&schema::signature(def)), "{help}");
    }
    assert_eq!(call(&lab.with, CHAT, "help", json!({ "topic": "browser" })).await.unwrap()["text"], told["help"]);
    let other = json!({ "action": "describe", "name": "ssh" });
    assert_eq!(call(&lab.with, CHAT, MORE_TOOL, other.clone()).await, call(&lab.without, CHAT, MORE_TOOL, other).await);
    for action in actions() {
        let ran = Ok(json!({ "ran": format!("browser.{action}") }));
        assert_eq!(call(&lab.with, CHAT, BROWSER_GROUP, whole(action)).await, ran);
        let more = json!({ "action": "call", "name": "browser", "arguments": whole(action) });
        assert_eq!(call(&lab.with, CHAT, MORE_TOOL, more).await, ran);
    }
    assert_eq!((actions().count(), lab.app.runs().len()), (14, 28));
}

#[tokio::test]
async fn only_what_the_schema_knows_gets_to_the_app() {
    let lab = lab();
    for bad in [
        json!({}),
        json!({ "action": "evaluate", "script": "1" }),
        json!({ "action": "open" }),
        json!({ "action": "tabs", "x": 1 }),
        json!({ "action": "press", "key": "F12" }),
        json!({ "action": "press", "key": "enter" }),
        json!({ "action": "go", "to": "home" }),
        json!({ "action": "handOver", "reason": "because" }),
        json!({ "action": "upload", "element": 1, "paths": "a.txt" }),
        json!({ "action": "click", "element": "Buy" }),
        json!({ "action": "click", "x": 1, "y": 2 }),
    ] {
        assert!(matches!(call(&lab.with, CHAT, BROWSER_GROUP, bad.clone()).await, Err(CallError::Tool(_))), "{bad}");
    }
    for name in ["Browser", " browser"] {
        let more = json!({ "action": "call", "name": name, "arguments": whole("tabs") });
        assert!(call(&lab.with, CHAT, MORE_TOOL, more).await.is_err(), "{name}");
    }
    assert!(lab.app.runs().is_empty());
}

/// The questions are the browser's own: the registry asks nothing in its name, with whatever settings, and the pause ends it all.
#[tokio::test]
async fn the_pause_refuses_it_and_no_setting_speaks_for_the_user() {
    let lab = lab();
    for settings in [json!({}), json!({ "agentToolsConfirm": false })] {
        lab.automation.change(|s| s["settings"] = settings.clone());
        call(&lab.with, CHAT, BROWSER_GROUP, whole("click")).await.unwrap();
        assert!(lab.app.confirms().is_empty(), "{settings}");
    }
    assert_eq!(lab.app.runs().len(), 2, "both reached the browser, which asks by itself");
    lab.automation.change(|s| s["automation"]["paused"] = json!(true));
    for def in APP_ACTIONS.iter().filter(|def| def.group == BROWSER_GROUP) {
        assert_eq!(def.gate, Gate::Control);
        let refused = call(&lab.with, CHAT, BROWSER_GROUP, whole(def.action)).await;
        assert_eq!(refused, Err(CallError::Tool(crate::service::PAUSED.into())), "{def:?}");
    }
    assert_eq!(lab.app.runs().len(), 2);
}

/// unimux shows the steps itself, so agents of every maker have it, only without pictures where they may get lost.
#[tokio::test]
async fn every_agent_has_it_and_one_that_may_lose_pictures_is_told_to_read() {
    let lab = lab();
    let ask = |client, action: &str| {
        lab.with.clone().call(BROWSER_GROUP.into(), Some(whole(action)), CallCtx { client, ..plain_ctx(CHAT, false) })
    };
    for client in CLIENTS {
        ask(client, "look").await.unwrap();
    }
    assert_eq!(ask(McpClientKind::Acp, "picture").await, Err(CallError::Tool(NO_PICTURES.into())));
    assert_eq!(lab.app.runs().len(), 3);
    ask(McpClientKind::Codex, "picture").await.unwrap();
}

#[tokio::test]
async fn elsewhere_only_a_call_says_that_it_is_for_windows() {
    let lab = lab();
    let app = Arc::new(lab.app.clone());
    let host: Arc<dyn ToolHost> = WithBrowser::new(lab.without.clone(), Arc::new(lab.automation.clone()), app, false);
    for client in CLIENTS {
        assert_eq!(host.tools_for(CHAT, client), lab.without.tools_for(CHAT, client));
        assert_eq!(host.instructions_for(CHAT, client), lab.without.instructions_for(CHAT, client));
    }
    let search = json!({ "action": "search" });
    assert_eq!(call(&host, CHAT, MORE_TOOL, search.clone()).await, call(&lab.without, CHAT, MORE_TOOL, search).await);
    lab.app.answer(|_| Err(OpError::message("Windows only.")));
    assert_eq!(call(&host, CHAT, BROWSER_GROUP, whole("tabs")).await, Err(CallError::Tool("Windows only.".into())));
}
