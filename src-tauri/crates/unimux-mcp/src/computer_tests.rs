use std::sync::atomic::{AtomicUsize, Ordering::SeqCst};
use std::time::Duration;

use super::*;
use crate::apptools::fake::FakeApp;
use crate::apptools::{APP_ACTIONS, GROUPS, Gate};
use crate::catalog::{self, Role, RoleKind};
use crate::fake::FakeAutomation;
use crate::host::{McpTools, plain_ctx};

fn state() -> Value {
    json!({ "version": 1,
        "projects": [{ "id": "p", "name": "Shop", "path": "/p", "tabs": [{ "id": "g", "name": "Team", "cells": [
            { "id": "lead", "name": "Lead", "profileId": "claude", "role": "coordinator" },
            { "id": "dev", "name": "Dev", "profileId": "claude", "role": "worker" },
            { "id": "plain", "name": "Dev", "profileId": "claude" }] }] }],
        "profiles": [{ "id": "claude", "name": "Claude", "cli": "claude" }],
        "automation": { "paused": false, "tasks": [], "messages": [], "events": [] },
        "settings": {} })
}

struct Lab {
    automation: FakeAutomation,
    app: FakeApp,
    /// The tools as they are without the control.
    without: Arc<dyn ToolHost>,
    with: Arc<dyn ToolHost>,
}

fn lab() -> Lab {
    let (automation, app) = (FakeAutomation::with_state(state()), FakeApp::new());
    let without: Arc<dyn ToolHost> = McpTools::with_app(Arc::new(automation.clone()), Arc::new(app.clone()));
    let with = WithComputer::new(without.clone(), Arc::new(automation.clone()), Arc::new(app.clone()), true);
    Lab { automation, app, without, with }
}

async fn call(host: &Arc<dyn ToolHost>, name: &str, args: Value) -> Result<Value, CallError> {
    host.clone().call(name.into(), Some(args), plain_ctx("thread:t1", false)).await
}

const CLIENTS: [McpClientKind; 3] = [McpClientKind::Claude, McpClientKind::Codex, McpClientKind::Acp];
const ACTORS: [(&str, RoleKind); 4] = [
    ("lead", RoleKind::Coordinator),
    ("dev", RoleKind::Worker),
    ("plain", RoleKind::Member),
    ("thread:t1", RoleKind::AgentSession),
];

#[tokio::test]
async fn without_the_layer_nothing_names_the_group() {
    let host = lab().without;
    assert!(GROUPS.iter().all(|g| g.name != COMPUTER_GROUP));
    for client in CLIENTS {
        for (actor, _) in ACTORS {
            let tools = json!(host.tools_for(actor, client)).to_string();
            assert!(!tools.contains("\"computer\""), "{actor}");
            assert!(!host.instructions_for(actor, client).contains(COMPUTER_NOTE), "{actor}");
        }
    }
    let found = call(&host, MORE_TOOL, json!({ "action": "search" })).await.unwrap();
    assert!(!found.to_string().contains("\"computer\""), "{found}");
    for args in [json!({ "action": "describe", "name": "computer" }), json!({ "action": "call", "name": "computer" })] {
        let refused = call(&host, MORE_TOOL, args).await;
        assert!(matches!(&refused, Err(CallError::Tool(why)) if why.starts_with("Unknown tool computer")), "{refused:?}");
    }
    assert_eq!(call(&host, COMPUTER_GROUP, json!({ "action": "programs" })).await, Err(CallError::Unknown));
    assert!(call(&host, "help", json!({ "topic": "computer" })).await.is_err());
}

/// The rest of every list and text is what it is without the group, and the sentence about it still fits the budget of 1.2.8.
#[test]
fn it_adds_a_topic_and_a_sentence_that_fits() {
    let lab = lab();
    let base = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../test/fixtures/mcp-budget-1.2.8.json");
    let base: Value = serde_json::from_str(&std::fs::read_to_string(base).unwrap()).unwrap();
    for client in CLIENTS {
        for (actor, role) in ACTORS {
            if !shows_steps(actor, client) {
                continue;
            }
            let key = catalog::CatalogVariant { client, role }.key();
            let (was, mut now) = (lab.without.tools_for(actor, client), lab.with.tools_for(actor, client));
            let help = now.iter_mut().find(|tool| tool["name"] == "help").unwrap();
            let topics = help["inputSchema"]["properties"]["topic"]["enum"].as_array_mut().unwrap();
            assert_eq!(topics.pop(), Some(json!("computer")), "{key}");
            assert_eq!(was, now, "{key}");
            let text = lab.with.instructions_for(actor, client);
            assert_eq!(text, format!("{} {COMPUTER_NOTE}", lab.without.instructions_for(actor, client)), "{key}");
            let like = if role == RoleKind::AgentSession { key.replace("agentSession", "member") } else { key.clone() };
            let limit = base["variants"][&like]["tokens"].as_u64().unwrap()
                * if client == McpClientKind::Claude { 115 } else { 110 }
                / 100;
            let size = crate::bench::variant_size(&lab.with.tools_for(actor, client), &text).tokens;
            assert!(size <= limit, "{key}: {size} tokens, allowed {limit}");
        }
    }
    // A cell without MCP hears of nothing.
    assert!(lab.with.tools_for("gone", McpClientKind::Claude).is_empty());
    assert!(!lab.with.instructions_for("gone", McpClientKind::Claude).contains(COMPUTER_NOTE));
    assert_eq!(catalog::tools_for_role(Some(Role::Member)).iter().filter(|t| t["name"] == COMPUTER_GROUP).count(), 0);
}

#[tokio::test]
async fn it_is_found_explained_and_called_behind_the_discovery_tool() {
    let lab = lab();
    let names = |found: &Value| found["tools"].as_array().unwrap().iter().map(|t| t["name"].clone()).collect::<Vec<_>>();
    let found = call(&lab.with, MORE_TOOL, json!({ "action": "search", "query": "click program" })).await.unwrap();
    assert!(names(&found).contains(&json!("computer")), "{found}");
    let found = call(&lab.with, MORE_TOOL, json!({ "action": "search", "query": "worktree" })).await.unwrap();
    assert!(!names(&found).contains(&json!("computer")), "{found}");
    let told = call(&lab.with, MORE_TOOL, json!({ "action": "describe", "name": "computer" })).await.unwrap();
    let help = told["help"].as_str().unwrap();
    for def in APP_ACTIONS.iter().filter(|def| def.group == COMPUTER_GROUP) {
        assert!(help.contains(&schema::signature(def)), "{help}");
    }
    assert_eq!(call(&lab.with, "help", json!({ "topic": "computer" })).await.unwrap()["text"], told["help"]);
    // Others go through as they are.
    let other = json!({ "action": "describe", "name": "ssh" });
    assert_eq!(call(&lab.with, MORE_TOOL, other.clone()).await, call(&lab.without, MORE_TOOL, other).await);

    let look = json!({ "action": "look", "program": "Notepad" });
    let ran = json!({ "ran": "computer.look" });
    let more = json!({ "action": "call", "name": "computer", "arguments": look });
    assert_eq!(call(&lab.with, MORE_TOOL, more).await, Ok(ran.clone()));
    assert_eq!(call(&lab.with, COMPUTER_GROUP, look.clone()).await, Ok(ran));
    let run = (COMPUTER_GROUP.to_string(), "look".to_string(), look);
    assert_eq!(lab.app.runs(), [run.clone(), run]);
    for bad in [json!({ "action": "key" }), json!({ "action": "click", "window": 1 }), json!({ "action": "done", "x": 1 })] {
        assert!(matches!(call(&lab.with, COMPUTER_GROUP, bad.clone()).await, Err(CallError::Tool(_))), "{bad}");
    }
    assert_eq!(lab.app.runs().len(), 2);
}

/// What runs here a chat has to know as a use of a program, or it would keep what was typed: `unimux-chat/src/typed.rs` and
/// `src/shared/control.ts` read the same list.
#[tokio::test]
async fn only_the_one_spelling_runs() {
    let list = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../test/fixtures/control-calls.json");
    let list: Vec<Value> = serde_json::from_str(&std::fs::read_to_string(list).unwrap()).unwrap();
    assert!(list.len() > 5);
    for one in list {
        let lab = lab();
        let done = call(&lab.with, MORE_TOOL, one["input"].clone()).await;
        let has_run = !lab.app.runs().is_empty();
        assert_eq!((has_run, done.is_ok()), (one["runs"] == true, one["runs"] == true), "{}: {done:?}", one["about"]);
    }
}

/// The questions are the control's own: the registry asks nothing in its name, with whatever settings, and the pause ends it all.
#[tokio::test]
async fn the_pause_refuses_it_and_no_setting_speaks_for_the_user() {
    let lab = lab();
    let click = json!({ "action": "click", "window": 1, "element": 2 });
    for settings in [json!({}), json!({ "agentToolsConfirm": false })] {
        lab.automation.change(|s| s["settings"] = settings.clone());
        call(&lab.with, COMPUTER_GROUP, click.clone()).await.unwrap();
        assert!(lab.app.confirms().is_empty(), "{settings}");
    }
    assert_eq!(lab.app.runs().len(), 2, "both reached the control, which asks by itself");
    lab.automation.change(|s| s["automation"]["paused"] = json!(true));
    for def in APP_ACTIONS.iter().filter(|def| def.gate == Gate::Control) {
        let args = match def.action {
            "open" => json!({ "action": "open", "program": "x" }),
            "click" => click.clone(),
            "type" => json!({ "action": "type", "window": 1, "element": 1, "text": "x" }),
            "scroll" => json!({ "action": "scroll", "window": 1, "direction": "up" }),
            "wait" => json!({ "action": "wait", "window": 1, "seconds": 1 }),
            action => json!({ "action": action }),
        };
        assert_eq!(call(&lab.with, COMPUTER_GROUP, args).await, Err(CallError::Tool(crate::service::PAUSED.into())), "{def:?}");
    }
    assert_eq!(lab.app.runs().len(), 2);
}

/// Unlike a change, which finishes when its client gives up.
#[tokio::test]
async fn nothing_goes_on_after_the_call_was_cancelled() {
    let lab = lab();
    let done = Arc::new(AtomicUsize::new(0));
    let count = done.clone();
    lab.app.delay(Duration::from_millis(50));
    lab.app.answer(move |call| {
        assert!(!call.cancel.is_cancelled());
        count.fetch_add(1, SeqCst);
        Ok(json!({}))
    });
    let ctx = plain_ctx("plain", false);
    let cancel = ctx.cancel.clone();
    let click = json!({ "action": "click", "window": 1, "element": 2 });
    let running = tokio::spawn(lab.with.clone().call(COMPUTER_GROUP.into(), Some(click.clone()), ctx));
    while lab.app.runs().is_empty() {
        tokio::task::yield_now().await;
    }
    cancel.cancel();
    assert_eq!(running.await.unwrap(), Err(CallError::Aborted));
    tokio::time::sleep(Duration::from_millis(120)).await;
    assert_eq!(done.load(SeqCst), 0);
    assert!(lab.app.lates().is_empty());
    call(&lab.with, COMPUTER_GROUP, click).await.unwrap();
    assert_eq!(done.load(SeqCst), 1);
}

/// A use of a program tells what it had done when its call is cancelled, every time.
#[tokio::test]
async fn a_cancelled_call_hears_of_it_before_it_goes() {
    let lab = lab();
    lab.app.delay(Duration::from_secs(60));
    for count in 1..=40 {
        let ctx = plain_ctx("plain", false);
        let cancel = ctx.cancel.clone();
        let click = json!({ "action": "click", "window": 1, "element": 2 });
        let running = tokio::spawn(lab.with.clone().call(COMPUTER_GROUP.into(), Some(click), ctx));
        while lab.app.runs().len() < count {
            tokio::task::yield_now().await;
        }
        cancel.cancel();
        assert_eq!(running.await.unwrap(), Err(CallError::Aborted));
        assert_eq!(lab.app.cancelled(), count);
    }
}

/// The chat of another agent would not show that a program was used: there it is not offered, and not done.
#[tokio::test]
async fn a_chat_that_cannot_show_the_steps_has_none_of_it() {
    let lab = lab();
    let client = McpClientKind::Acp;
    assert_eq!(lab.with.tools_for("thread:t1", client), lab.without.tools_for("thread:t1", client));
    assert_eq!(lab.with.instructions_for("thread:t1", client), lab.without.instructions_for("thread:t1", client));
    let ask = |actor: &str, name: &str, args: Value| {
        lab.with.clone().call(name.into(), Some(args), CallCtx { client, ..plain_ctx(actor, false) })
    };
    let look = json!({ "action": "look", "program": "Notepad" });
    let more = json!({ "action": "call", "name": "computer", "arguments": look });
    for (name, args) in [(COMPUTER_GROUP, look.clone()), (MORE_TOOL, more)] {
        assert_eq!(ask("thread:t1", name, args).await, Err(CallError::Tool(NO_STEPS.into())));
    }
    let found = ask("thread:t1", MORE_TOOL, json!({ "action": "search", "query": "program" })).await.unwrap();
    assert!(!found.to_string().contains("\"computer\""), "{found}");
    assert!(lab.app.runs().is_empty());
    // unimux writes the steps of a cell itself.
    ask("plain", COMPUTER_GROUP, look).await.unwrap();
}

#[tokio::test]
async fn an_agent_that_may_lose_pictures_is_told_to_read() {
    let lab = lab();
    let picture = json!({ "action": "picture", "window": 1 });
    let ask = |client| {
        let ctx = CallCtx { client, ..plain_ctx("plain", false) };
        lab.with.clone().call(COMPUTER_GROUP.into(), Some(picture.clone()), ctx)
    };
    assert_eq!(ask(McpClientKind::Acp).await, Err(CallError::Tool(NO_PICTURES.into())));
    assert!(lab.app.runs().is_empty());
    for client in [McpClientKind::Claude, McpClientKind::Codex] {
        ask(client).await.unwrap();
    }
}

/// Where it does not work nobody is told of it, and who calls it anyway hears why.
#[tokio::test]
async fn elsewhere_only_a_call_says_that_it_is_for_windows() {
    let lab = lab();
    let app = Arc::new(lab.app.clone());
    let host: Arc<dyn ToolHost> = WithComputer::new(lab.without.clone(), Arc::new(lab.automation.clone()), app, false);
    for client in CLIENTS {
        assert_eq!(host.tools_for("plain", client), lab.without.tools_for("plain", client));
        assert_eq!(host.instructions_for("plain", client), lab.without.instructions_for("plain", client));
    }
    let search = json!({ "action": "search" });
    assert_eq!(call(&host, MORE_TOOL, search.clone()).await, call(&lab.without, MORE_TOOL, search).await);
    lab.app.answer(|_| Err(OpError::message("Windows only.")));
    let answer = call(&host, COMPUTER_GROUP, json!({ "action": "programs" })).await;
    assert_eq!(answer, Err(CallError::Tool("Windows only.".into())));
}
