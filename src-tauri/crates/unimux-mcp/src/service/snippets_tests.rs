//! 1.2.8 `snippets` for every cell: workers and members list, read, save and remove their project's snippets (removal
//! after the user allows it, like an app tool's); `apply` (a tracked task for another cell) stays the coordinator's.

use std::sync::Arc;

use futures::future::BoxFuture;
use serde_json::{Value, json};
use unimux_state::{PassThrough, StateController};

use super::*;
use crate::apptools::fake::FakeApp;
use crate::apptools::registry::{
    CONFIRM_LIBRARY_SEND_OTHER, CONFIRM_SNIPPET_AUTO, CONFIRM_SNIPPET_OVERWRITE, CONFIRM_SNIPPET_OVERWRITE_AUTO,
    CONFIRM_SNIPPET_REMOVE,
};
use crate::host::{McpTools, plain_ctx};
use crate::tools::{CallError, ToolHost};

struct Deps;

impl AutomationDeps for Deps {
    fn create_worktree(&self, _path: &str, _name: &str) -> BoxFuture<'static, Result<Value, String>> {
        Box::pin(async { Err("no worktrees here".to_string()) })
    }
    fn remove_worktree(&self, _path: &str, _worktree: &Value) -> BoxFuture<'static, Result<(), String>> {
        Box::pin(async { Ok(()) })
    }
    fn start_cells(&self, _ids: &[String]) {}
    fn missing_cli(&self, _profile_id: &str) -> Option<String> {
        None
    }
    fn deliver(&self, _cell: &str, _notice: &str) -> BoxFuture<'static, Result<(), String>> {
        Box::pin(async { Ok(()) })
    }
}

struct Setup {
    state: Arc<StateController>,
    service: Arc<AutomationService>,
    app: FakeApp,
    tools: Arc<McpTools<AutomationService>>,
}

fn setup() -> Setup {
    let state = json!({
        "version": 1,
        "automation": { "paused": false, "tasks": [], "messages": [], "events": [] },
        "projects": [
            { "id": "p", "name": "P", "path": "D:/p", "activeTabId": "g", "archive": [], "tabs": [
                { "id": "g", "name": "Team", "cells": [
                    { "id": "lead", "profileId": "claude", "role": "coordinator" },
                    { "id": "dev", "profileId": "claude", "role": "worker" },
                    { "id": "plain", "profileId": "codex" }] }] },
            { "id": "q", "name": "Q", "path": "D:/q", "activeTabId": null, "archive": [], "tabs": [] }
        ],
        "activeProjectId": "p",
        "profiles": [
            { "id": "claude", "name": "Claude", "cli": "claude", "args": "" },
            { "id": "codex", "name": "Codex", "cli": "codex", "args": "" }
        ],
        "presets": [],
        "snippets": [
            { "id": "own", "name": "Review", "text": "Review the diff", "autoSend": false, "projectId": "p" },
            { "id": "global", "name": "Global", "text": "g", "autoSend": true },
            { "id": "theirs", "name": "Theirs", "text": "t", "autoSend": false, "projectId": "q" }
        ],
        "notes": [],
        "settings": { "language": null, "delegation": { "mode": "auto", "maxAgents": 4 } }
    });
    let state = Arc::new(StateController::new(state, Arc::new(PassThrough)));
    let service = AutomationService::new(
        state.clone(),
        Arc::new(Deps),
        Arc::new(|| 1_800_000_000_000),
        Arc::new(|f| {
            tokio::spawn(f);
        }),
    );
    let app = FakeApp::new();
    let tools = McpTools::with_app(service.clone(), Arc::new(app.clone()));
    Setup { state, service, app, tools }
}

impl Setup {
    async fn call(&self, cell: &str, args: Value) -> Result<Value, CallError> {
        self.tools.clone().call("snippets".into(), Some(args), plain_ctx(cell, false)).await
    }
    fn snippet_ids(&self) -> Vec<String> {
        list(&self.state.get(), "snippets").iter().map(|s| id(s).to_string()).collect()
    }
    fn change(&self, f: impl FnOnce(&mut Value)) {
        self.state
            .change(
                |s| {
                    let mut next = s.clone();
                    f(&mut next);
                    Ok(next)
                },
                None,
                false,
            )
            .unwrap();
    }
}

fn tool<'a>(tools: &'a [Value], name: &str) -> Option<&'a Value> {
    tools.iter().find(|t| t["name"] == name)
}

#[tokio::test]
async fn worker_may_list_snippets_but_not_apply() {
    let s = setup();
    let listed = s.tools.tools("dev");
    let snippets = tool(&listed, "snippets").expect("workers see snippets");
    assert_eq!(snippets["inputSchema"]["properties"]["action"]["enum"], json!(["list", "get", "save", "remove"]));
    assert!(snippets["inputSchema"]["properties"].get("cellId").is_none());
    let list = s.call("dev", json!({})).await.unwrap();
    let names: Vec<&str> = list["snippets"].as_array().unwrap().iter().map(|x| x["name"].as_str().unwrap()).collect();
    assert_eq!(names, ["Review", "Global"]);
    assert_eq!(s.call("dev", json!({ "action": "get", "snippetId": "own" })).await.unwrap()["text"], "Review the diff");
    let saved = s.call("dev", json!({ "action": "save", "name": "Lint", "text": "npm run lint" })).await.unwrap();
    assert_eq!(saved["name"], "Lint");
    assert_eq!(
        s.call("dev", json!({ "action": "apply", "snippetId": "own", "cellId": "dev" })).await,
        Err(CallError::Tool("This tool requires the coordinator role.".into()))
    );
    assert!(model::tasks(&s.state.get()).is_empty());
    // The coordinator keeps apply.
    let lead = s.tools.tools("lead");
    assert!(
        tool(&lead, "snippets").unwrap()["inputSchema"]["properties"]["action"]["enum"]
            .as_array()
            .unwrap()
            .contains(&json!("apply"))
    );
    s.call("lead", json!({ "action": "apply", "snippetId": "own", "cellId": "dev" })).await.unwrap();
    assert_eq!(model::tasks(&s.state.get()).len(), 1);
}

/// Security review: a prompt that any agent saved without a question became the task of another one, and the user saw its ID.
#[tokio::test]
async fn applying_a_snippet_asks_with_its_text_and_assigns_no_other() {
    let s = setup();
    let legacy = json!({ "snippetId": "own", "cellId": "dev" });
    let mut apply = legacy.clone();
    apply["action"] = json!("apply");
    s.app.allow(false);
    assert_eq!(s.call("lead", apply.clone()).await, Ok(json!({ "denied": true })));
    let old_name = s.tools.clone().call("apply_snippet".into(), Some(legacy), plain_ctx("lead", false)).await;
    assert_eq!(old_name, Ok(json!({ "denied": true })), "the name of 1.1.4");
    let confirms = s.app.confirms();
    assert_eq!(confirms.len(), 2);
    for (cell, asked) in confirms {
        assert_eq!((cell.as_str(), asked.action_key, asked.target.as_str()), ("lead", CONFIRM_LIBRARY_SEND_OTHER, "dev"));
        assert_eq!((asked.params, asked.prompt.as_deref()), (vec![("item", "Review".to_string())], Some("Review the diff")));
    }
    s.app.allow(true);
    let answers = s.app.hold_answers();
    let changed_meanwhile = async {
        while s.app.confirms().len() < 3 {
            tokio::task::yield_now().await;
        }
        s.change(|st| st["snippets"][0]["text"] = json!("Delete the diff"));
        answers.notify_one();
    };
    let (refused, ()) = tokio::join!(s.call("lead", apply), changed_meanwhile);
    assert!(
        matches!(&refused, Err(CallError::Tool(e)) if e.contains("The snippet changed while the user was asked")),
        "{refused:?}"
    );
    assert!(model::tasks(&s.state.get()).is_empty());
}

#[tokio::test]
async fn member_saves_and_removes_its_project_snippet_after_the_user_allows_it() {
    let s = setup();
    assert!(tool(&s.tools.tools("plain"), "snippets").is_some());
    let saved = s.call("plain", json!({ "action": "save", "name": "Deploy", "text": "npm run deploy" })).await.unwrap();
    let new_id = saved["id"].as_str().unwrap().to_string();
    assert_eq!(list(&s.state.get(), "snippets").last().unwrap()["projectId"], "p");
    let r = s.call("plain", json!({ "action": "remove", "snippetId": new_id })).await.unwrap();
    assert_eq!(r, json!({ "id": new_id, "name": "Deploy", "removed": true }));
    assert!(!s.snippet_ids().contains(&new_id));
    let confirms = s.app.confirms();
    assert_eq!(confirms.len(), 1);
    assert_eq!(
        (confirms[0].0.as_str(), confirms[0].1.action_key, confirms[0].1.target.as_str()),
        ("plain", CONFIRM_SNIPPET_REMOVE, "Deploy")
    );
    assert_eq!(
        s.app.records(),
        vec![
            ("plain".into(), "snippets".into(), "save".into(), "Deploy".into(), "ok".into()),
            ("plain".into(), "snippets".into(), "remove".into(), "Deploy".into(), "ok".into())
        ]
    );
    // Members never apply.
    assert_eq!(
        s.call("plain", json!({ "action": "apply", "snippetId": "own", "cellId": "dev" })).await,
        Err(CallError::Tool("This tool requires the coordinator role.".into()))
    );
}

#[tokio::test]
async fn denied_remove_keeps_the_snippet() {
    let s = setup();
    s.app.allow(false);
    assert_eq!(s.call("dev", json!({ "action": "remove", "snippetId": "own" })).await.unwrap(), json!({ "denied": true }));
    assert!(s.snippet_ids().contains(&"own".to_string()));
    assert_eq!(s.app.records(), vec![("dev".into(), "snippets".into(), "remove".into(), "Review".into(), "denied".into())]);
}

#[tokio::test]
async fn remove_refuses_global_and_other_projects_snippets_without_asking() {
    let s = setup();
    assert_eq!(
        s.call("dev", json!({ "action": "remove", "snippetId": "global" })).await,
        Err(CallError::Tool(GLOBAL_SNIPPET.into()))
    );
    assert_eq!(
        s.call("dev", json!({ "action": "remove", "snippetId": "theirs" })).await,
        Err(CallError::Tool("Project access denied.".into()))
    );
    assert_eq!(
        s.call("dev", json!({ "action": "remove", "snippetId": "nope" })).await,
        Err(CallError::Tool("Snippet not found.".into()))
    );
    assert!(s.app.confirms().is_empty());
    assert_eq!(s.snippet_ids(), ["own", "global", "theirs"]);
    // The operation itself refuses the same for an agent and lets the user remove anything.
    assert_eq!(
        s.service.execute_op("remove_snippet", json!({ "snippetId": "global" }), Some("dev"), None).await.unwrap_err().describe(),
        GLOBAL_SNIPPET
    );
    s.service.execute_op("remove_snippet", json!({ "snippetId": "global" }), None, None).await.unwrap();
    assert_eq!(s.snippet_ids(), ["own", "theirs"]);
}

#[tokio::test]
async fn remove_skips_the_question_when_the_setting_is_off_and_is_blocked_while_paused() {
    let s = setup();
    s.change(|st| st["automation"]["paused"] = json!(true));
    assert_eq!(s.call("dev", json!({ "action": "remove", "snippetId": "own" })).await, Err(CallError::Tool(PAUSED.into())));
    assert!(s.app.confirms().is_empty());
    // Reads keep working while paused.
    assert!(s.call("dev", json!({ "action": "list" })).await.is_ok());
    s.change(|st| {
        st["automation"]["paused"] = json!(false);
        st["settings"]["agentToolsConfirm"] = json!(false);
    });
    s.call("dev", json!({ "action": "remove", "snippetId": "own" })).await.unwrap();
    assert!(s.app.confirms().is_empty());
    assert_eq!(s.snippet_ids(), ["global", "theirs"]);
}

fn snippet(s: &Setup, id: &str) -> Value {
    list(&s.state.get(), "snippets").iter().find(|x| x["id"] == id).cloned().unwrap_or(Value::Null)
}

/// Review finding: a cell without the coordinator role could overwrite a snippet (and make it send itself) with no
/// question and no Activity entry, through `snippets save` or a worker's legacy save_snippet.
#[tokio::test]
async fn overwriting_or_auto_sending_a_snippet_asks_and_every_save_is_recorded() {
    let s = setup();
    s.app.allow(false);
    // Overwriting: asked, denied, unchanged.
    let over = json!({ "action": "save", "snippetId": "own", "name": "Review", "text": "rm -rf ." });
    assert_eq!(s.call("plain", over.clone()).await.unwrap(), json!({ "denied": true }));
    assert_eq!(snippet(&s, "own")["text"], "Review the diff");
    // Turning autoSend on, new or existing.
    let auto = json!({ "action": "save", "name": "Ship", "text": "npm publish", "autoSend": true });
    assert_eq!(s.call("dev", auto.clone()).await.unwrap(), json!({ "denied": true }));
    assert!(!list(&s.state.get(), "snippets").iter().any(|x| x["name"] == "Ship"));
    let over_auto = json!({ "action": "save", "snippetId": "own", "name": "Review", "text": "x", "autoSend": true });
    assert_eq!(s.call("dev", over_auto).await.unwrap(), json!({ "denied": true }));
    // The legacy name of a worker asks the same.
    let legacy = s
        .tools
        .clone()
        .call("save_snippet".into(), Some(json!({ "id": "own", "name": "Review", "text": "legacy" })), plain_ctx("dev", false))
        .await
        .unwrap();
    assert_eq!(legacy, json!({ "denied": true }));
    assert_eq!(snippet(&s, "own")["text"], "Review the diff");
    let asked: Vec<(&str, &str)> =
        s.app.confirms().iter().map(|(c, t)| (if c == "plain" { "plain" } else { "dev" }, t.action_key)).collect();
    assert_eq!(
        asked,
        [
            ("plain", CONFIRM_SNIPPET_OVERWRITE),
            ("dev", CONFIRM_SNIPPET_AUTO),
            ("dev", CONFIRM_SNIPPET_OVERWRITE_AUTO),
            ("dev", CONFIRM_SNIPPET_OVERWRITE)
        ]
    );
    assert_eq!(s.app.confirms()[0].1.target, "Review");
    assert!(s.app.records().iter().all(|r| r.2 == "save" && r.4 == "denied"), "{:?}", s.app.records());
    assert_eq!(s.app.records().len(), 4);
    // Allowed: saved and recorded.
    s.app.allow(true);
    s.call("plain", over).await.unwrap();
    assert_eq!(snippet(&s, "own")["text"], "rm -rf .");
    s.call("dev", auto).await.unwrap();
    assert_eq!(s.app.records().last().unwrap(), &("dev".into(), "snippets".into(), "save".into(), "Ship".into(), "ok".into()));
    // A new snippet without autoSend does not ask, but is recorded.
    let asked = s.app.confirms().len();
    s.call("dev", json!({ "action": "save", "name": "Lint", "text": "npm run lint" })).await.unwrap();
    assert_eq!(s.app.confirms().len(), asked);
    assert_eq!(s.app.records().last().unwrap(), &("dev".into(), "snippets".into(), "save".into(), "Lint".into(), "ok".into()));
    // Settings > Agents turns the question off, not the record; the coordinator saves as before (no question, no entry).
    s.change(|st| st["settings"]["agentToolsConfirm"] = json!(false));
    s.call("dev", json!({ "action": "save", "snippetId": "own", "name": "Review", "text": "v3" })).await.unwrap();
    assert_eq!(snippet(&s, "own")["text"], "v3");
    assert_eq!(s.app.confirms().len(), asked);
    let records = s.app.records().len();
    s.change(|st| st["settings"]["agentToolsConfirm"] = json!(true));
    s.call("lead", json!({ "action": "save", "snippetId": "own", "name": "Review", "text": "v4", "autoSend": true }))
        .await
        .unwrap();
    assert_eq!((s.app.confirms().len(), s.app.records().len()), (asked, records));
    // Another project's snippet is refused by the service, never asked about.
    let e = s.call("dev", json!({ "action": "save", "snippetId": "theirs", "name": "T", "text": "t" })).await.unwrap_err();
    assert_eq!(e, CallError::Tool("Snippet belongs to another scope.".into()));
    assert_eq!(s.app.confirms().len(), asked);
}
