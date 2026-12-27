//! 1.3.0: headless Agent mode threads as members of the AI team: tasks, messages and waits between threads and cells, and
//! what stays the cells' (grids).

use std::sync::Arc;
use std::time::Duration;

use parking_lot::Mutex;
use serde_json::{Value, json};
use unimux_state::{PassThrough, StateController};

use super::*;
use crate::apptools::fake::FakeApp;
use crate::apptools::registry::CONFIRM_SNIPPET_OVERWRITE;
use crate::catalog::{self, CatalogVariant, McpClientKind, RoleKind};
use crate::host::{McpTools, plain_ctx};
use crate::tools::ToolHost;

/// The lead `L` and the member `M` in project `p`, the lead `X` in project `q`.
#[derive(Default)]
struct ThreadDeps {
    delivered: Mutex<Vec<(String, String)>>,
    to_cells: Mutex<Vec<String>>,
    refusal: Mutex<Option<String>>,
    asked: Mutex<Vec<String>>,
    gone: Mutex<Vec<String>>,
    /// The threads that take text of the user and of `L` only.
    choosy: Mutex<Vec<String>>,
}

const TAKES_NO_TEXT: &str = "takes text only from the user and the lead";

impl ThreadDeps {
    fn delivered(&self) -> Vec<(String, String)> {
        self.delivered.lock().clone()
    }
    fn refuse_tasks(&self, why: &str) {
        *self.refusal.lock() = Some(why.to_string());
    }
    fn threads(&self) -> Vec<AgentThreadInfo> {
        let info = |id: &str, project: &str, name: &str, role: Role| AgentThreadInfo {
            thread_id: id.into(),
            project_id: project.into(),
            name: name.into(),
            role,
            provider: "claude".into(),
            color: None,
            running: true,
        };
        let all = [
            info("L", "p", "Lead", Role::Coordinator),
            info("M", "p", "Reviewer", Role::Worker),
            info("X", "q", "Other", Role::Coordinator),
        ];
        let gone = self.gone.lock();
        all.into_iter().filter(|t| !gone.contains(&t.thread_id)).collect()
    }
}

impl AutomationDeps for ThreadDeps {
    fn create_worktree(&self, _path: &str, _name: &str) -> BoxFuture<'static, Result<Value, String>> {
        Box::pin(async { Err("no worktrees here".to_string()) })
    }
    fn remove_worktree(&self, _path: &str, _worktree: &Value) -> BoxFuture<'static, Result<(), String>> {
        Box::pin(async { Ok(()) })
    }
    fn start_cells(&self, _ids: &[String]) {}
    /// As in the app: no terminal runs under a thread's id.
    fn is_cell_running(&self, cell: &str) -> Option<bool> {
        Some(as_thread(cell).is_none())
    }
    fn deliver(&self, cell: &str, _notice: &str) -> BoxFuture<'static, Result<(), String>> {
        self.to_cells.lock().push(cell.to_string());
        Box::pin(async { Ok(()) })
    }
    fn agent_thread(&self, thread_id: &str) -> Option<AgentThreadInfo> {
        self.threads().into_iter().find(|t| t.thread_id == thread_id)
    }
    fn agent_threads(&self, project_id: &str) -> Vec<AgentThreadInfo> {
        self.threads().into_iter().filter(|t| t.project_id == project_id).collect()
    }
    fn deliver_thread(&self, thread_id: &str, notice: &str) -> BoxFuture<'static, Result<(), String>> {
        self.delivered.lock().push((thread_id.to_string(), notice.to_string()));
        Box::pin(async { Ok(()) })
    }
    fn take_back_thread(&self, thread_id: &str, task: &str) -> BoxFuture<'static, ()> {
        let start = format!("unimux: new task {task} ");
        self.delivered.lock().retain(|(to, notice)| to != thread_id || !notice.starts_with(&start));
        Box::pin(async {})
    }
    fn thread_takes_text(&self, thread_id: &str, from: Option<&str>) -> Result<(), String> {
        let refused = from.is_some_and(|from| from != "thread:L") && self.choosy.lock().iter().any(|t| t == thread_id);
        if refused { Err(TAKES_NO_TEXT.into()) } else { Ok(()) }
    }
    fn thread_task_allowed(&self, lead_thread_id: &str, takes: bool) -> Result<(), String> {
        if takes {
            self.asked.lock().push(lead_thread_id.to_string());
        }
        self.refusal.lock().clone().map_or(Ok(()), Err)
    }
}

fn service_with_threads() -> (Arc<AutomationService>, Arc<ThreadDeps>) {
    let state = json!({
        "version": 1,
        "automation": { "paused": false, "tasks": [], "messages": [], "events": [] },
        "projects": [
            { "id": "p", "name": "P", "path": "D:/p", "activeTabId": "g", "archive": [], "tabs": [
                { "id": "g", "name": "Team", "cells": [{ "id": "w1", "profileId": "claude", "role": "worker" }] }] },
            { "id": "q", "name": "Q", "path": "D:/q", "activeTabId": null, "archive": [], "tabs": [] }
        ],
        "activeProjectId": "p",
        "profiles": [
            { "id": "claude", "name": "Claude", "cli": "claude", "args": "" },
            { "id": "shell", "name": "PowerShell", "cli": "shell", "args": "" }
        ],
        "presets": [],
        "snippets": [{ "id": "own", "name": "Review", "text": "Review the diff", "autoSend": false, "projectId": "p" }],
        "notes": [],
        "settings": { "language": null, "delegation": { "mode": "auto", "maxAgents": 4 } }
    });
    let state = Arc::new(StateController::new(state, Arc::new(PassThrough)));
    let deps = Arc::new(ThreadDeps::default());
    let service = AutomationService::new(
        state,
        deps.clone(),
        Arc::new(|| 1_800_000_000_000),
        Arc::new(|f| {
            tokio::spawn(f);
        }),
    );
    (service, deps)
}

async fn task_for(svc: &AutomationService, cell: &str) -> Value {
    svc.execute_op("create_task", json!({ "cellId": cell, "title": "Review", "prompt": "check diff" }), Some("thread:L"), None)
        .await
        .unwrap()
}

#[tokio::test]
async fn lead_thread_tasks_a_member_thread() {
    let (svc, deps) = service_with_threads();
    let t = task_for(&svc, "thread:M").await;
    assert_eq!((t["cellId"].as_str(), t["fromCellId"].as_str()), (Some("thread:M"), Some("thread:L")));
    assert_eq!(t["delivery"], "native");
    let delivered = deps.delivered();
    assert!(delivered.iter().any(|(id, n)| id == "M" && n.starts_with("unimux: new task")), "{delivered:?}");
    assert!(delivered[0].1.ends_with("from Lead: read_inbox"), "{delivered:?}");
    assert!(deps.to_cells.lock().is_empty());
}

#[tokio::test]
async fn member_thread_reads_and_completes_its_task() {
    let (svc, _) = service_with_threads();
    let t = task_for(&svc, "thread:M").await;
    let inbox = svc.execute_op("read_inbox", json!({}), Some("thread:M"), None).await.unwrap();
    assert!(inbox.to_string().contains(t["id"].as_str().unwrap()));
    let done = json!({ "taskId": t["id"], "status": "completed", "result": { "summary": "LGTM" } });
    svc.execute_op("update_task", done, Some("thread:M"), None).await.unwrap();
    assert_eq!(model::tasks(&svc.state.get())[0]["result"]["summary"], "LGTM");
    assert_eq!(svc.statuses.get("thread:M").as_deref(), Some("ready"));
}

#[tokio::test]
async fn a_closed_or_moved_task_leaves_the_queue_of_its_thread() {
    let (svc, deps) = service_with_threads();
    let ends = [
        (json!({ "status": "cancelled" }), None),
        (json!({ "status": "cancelled" }), Some("thread:L")),
        (json!({ "cellId": "w1" }), Some("thread:L")),
    ];
    for (mut change, actor) in ends {
        let (other, task) = (task_for(&svc, "thread:M").await, task_for(&svc, "thread:M").await);
        change["taskId"] = task["id"].clone();
        svc.execute_op("update_task", change.clone(), actor, None).await.unwrap();
        let waiting = std::mem::take(&mut *deps.delivered.lock());
        assert!(waiting.len() == 1 && waiting[0].1.contains(other["id"].as_str().unwrap()), "{change}: {waiting:?}");
    }
    assert_eq!(*deps.to_cells.lock(), ["w1"]);
}

#[tokio::test]
async fn lead_thread_can_task_a_cli_cell() {
    let (svc, deps) = service_with_threads();
    task_for(&svc, "w1").await;
    assert_eq!(*deps.to_cells.lock(), ["w1"]);
    assert!(deps.delivered().is_empty());
}

#[tokio::test]
async fn threads_and_cells_message_each_other() {
    let (svc, deps) = service_with_threads();
    svc.execute_op("send_message", json!({ "toCellId": "thread:L", "text": "done" }), Some("w1"), None).await.unwrap();
    assert_eq!(deps.delivered()[0].0, "L");
    let inbox = svc.execute_op("read_inbox", json!({ "acknowledge": true }), Some("thread:L"), None).await.unwrap();
    assert_eq!(inbox["messages"][0]["text"], "done");
    svc.execute_op("send_message", json!({ "toCellId": "w1", "text": "thanks" }), Some("thread:M"), None).await.unwrap();
    assert_eq!(*deps.to_cells.lock(), ["w1"]);
}

/// The sender hears it at once and nothing waits for a later delivery.
#[tokio::test]
async fn text_that_a_thread_does_not_take_is_refused_to_its_sender() {
    let (svc, deps) = service_with_threads();
    let edit = |s: &Value| {
        let mut s = s.clone();
        s["projects"][0]["tabs"][0]["cells"]
            .as_array_mut()
            .unwrap()
            .push(json!({ "id": "c1", "profileId": "claude", "role": "coordinator" }));
        Ok(s)
    };
    svc.state.change(edit, None, false).unwrap();
    let task = |cell: &str| json!({ "cellId": cell, "title": "t", "prompt": "p" });
    let run = async |op: &str, args: Value, actor: Option<&str>| svc.execute_op(op, args, actor, None).await;
    let waits = run("create_task", task("w1"), Some("c1")).await.unwrap()["id"].clone();
    let closed = run("create_task", task("w1"), Some("c1")).await.unwrap()["id"].clone();
    run("update_task", json!({ "taskId": closed, "status": "cancelled" }), None).await.unwrap();
    // Delivery failed in an earlier build, which took the text of everybody.
    let old = run("create_task", task("thread:M"), Some("c1")).await.unwrap()["id"].clone();
    let edit = |s: &Value| {
        let mut s = s.clone();
        s["automation"]["tasks"]
            .as_array_mut()
            .unwrap()
            .iter_mut()
            .filter(|t| t["id"] == old)
            .for_each(|t| t["delivery"] = json!("pending"));
        Ok(s)
    };
    svc.state.change(edit, None, false).unwrap();
    deps.choosy.lock().push("M".into());
    deps.delivered.lock().clear();
    let before = svc.state.get()["automation"].clone();
    for (op, args, actor) in [
        ("send_message", json!({ "toCellId": "thread:M", "text": "x" }), Some("w1")),
        ("create_task", task("thread:M"), Some("c1")),
        ("update_task", json!({ "taskId": waits, "cellId": "thread:M" }), Some("c1")),
        // Whoever moves it, another member wrote it.
        ("update_task", json!({ "taskId": waits, "cellId": "thread:M" }), Some("thread:L")),
        ("update_task", json!({ "taskId": closed, "cellId": "thread:M" }), Some("thread:L")),
        ("update_task", json!({ "taskId": waits, "cellId": "thread:M" }), None),
    ] {
        let why = if op == "update_task" && actor != Some("c1") { WRITTEN_BY_ANOTHER } else { TAKES_NO_TEXT };
        let error = run(op, args.clone(), actor).await.unwrap_err();
        assert_eq!(error.describe(), why, "{op} {args} {actor:?}");
        assert_eq!(svc.state.get()["automation"], before, "{op} {args} {actor:?}");
    }
    let told = run("deliver_task", json!({ "taskId": old }), None).await.unwrap();
    assert_eq!(told["deliveryError"], TAKES_NO_TEXT);
    assert!(deps.delivered().is_empty());
    for (actor, op, args) in [
        (None, "send_message", json!({ "toCellId": "thread:M", "text": "x" })),
        (None, "create_task", task("thread:M")),
        (Some("thread:L"), "send_message", json!({ "toCellId": "thread:M", "text": "x" })),
        (Some("thread:L"), "create_task", task("thread:M")),
    ] {
        assert_eq!(run(op, args, actor).await.unwrap()["delivery"], "native", "{actor:?} {op}");
    }
}

#[tokio::test]
async fn a_member_thread_is_no_coordinator() {
    let (svc, _) = service_with_threads();
    let task = json!({ "cellId": "w1", "title": "t", "prompt": "p" });
    let e = svc.execute_op("create_task", task, Some("thread:M"), None).await.unwrap_err();
    assert_eq!(e.describe(), COORDINATOR_ONLY);
}

#[tokio::test]
async fn thread_of_another_project_is_refused() {
    let (svc, _) = service_with_threads();
    let task = json!({ "cellId": "thread:X", "title": "t", "prompt": "p" });
    let e = svc.execute_op("create_task", task, Some("thread:L"), None).await.unwrap_err();
    assert_eq!(e.describe(), "Project access denied.");
}

#[tokio::test]
async fn unknown_threads_are_no_agents() {
    let (svc, _) = service_with_threads();
    let task = json!({ "cellId": "thread:nope", "title": "t", "prompt": "p" });
    let e = svc.execute_op("create_task", task, Some("thread:L"), None).await.unwrap_err();
    assert_eq!(e.describe(), TARGET);
    let e = svc.execute_op("read_inbox", json!({}), Some("thread:nope"), None).await.unwrap_err();
    assert_eq!(e.describe(), DISABLED);
}

#[tokio::test]
async fn list_agents_shows_thread_members() {
    let (svc, _) = service_with_threads();
    let rows = svc.execute_op("list_agents", json!({}), Some("thread:L"), None).await.unwrap();
    let rows = rows.as_array().unwrap();
    assert!(rows.iter().any(|r| r["cellId"] == "thread:M" && r["kind"] == "thread" && r["role"] == "worker"));
    assert!(rows.iter().any(|r| r["cellId"] == "w1" && r["kind"] == "cell"));
    assert!(!rows.iter().any(|r| r["cellId"] == "thread:X"));
}

#[tokio::test]
async fn thread_actor_cannot_create_grids() {
    let (svc, _) = service_with_threads();
    let grid = json!({ "name": "x", "cells": [{ "profileId": "claude" }] });
    let e = svc.execute_op("create_grid", grid.clone(), Some("thread:L"), None).await.unwrap_err();
    assert_eq!(e.describe(), THREADS_NO_GRID);
    let e = svc.execute_scoped("create_grid", grid, "thread:M", AppScope::Confirmed).await.unwrap_err();
    assert_eq!(e.describe(), THREADS_NO_GRID);
}

#[tokio::test]
async fn assignment_limit_refuses_and_stores_nothing() {
    let (svc, deps) = service_with_threads();
    deps.refuse_tasks("Assignment limit for this request reached (8).");
    let task = json!({ "cellId": "thread:M", "title": "t", "prompt": "p" });
    let e = svc.execute_op("create_task", task, Some("thread:L"), None).await.unwrap_err();
    assert_eq!(e.describe(), "Assignment limit for this request reached (8).");
    assert!(svc.state.get()["automation"]["tasks"].as_array().unwrap().is_empty());
    assert_eq!(*deps.asked.lock(), ["L"]);
    // The user's own tasks are not the lead's.
    let task = json!({ "cellId": "thread:M", "title": "t", "prompt": "p" });
    svc.execute_op("create_task", task, None, None).await.unwrap();
}

#[test]
fn role_of_threads() {
    let (svc, _) = service_with_threads();
    assert_eq!(Automation::role_of(&*svc, "thread:L"), Some(Role::Coordinator));
    assert_eq!(Automation::role_of(&*svc, "thread:M"), Some(Role::Worker));
    assert_eq!(Automation::role_of(&*svc, "thread:nope"), None);
}

#[tokio::test]
async fn paused_blocks_thread_writes() {
    let (svc, _) = service_with_threads();
    svc.execute_op("set_paused", json!({ "paused": true }), None, None).await.unwrap();
    let task = json!({ "cellId": "thread:M", "title": "t", "prompt": "p" });
    let e = svc.execute_op("create_task", task, Some("thread:L"), None).await.unwrap_err();
    assert_eq!(e.describe(), "Automation is paused by the user.");
}

#[tokio::test]
async fn tasks_of_threads_are_no_orphans() {
    let (svc, deps) = service_with_threads();
    task_for(&svc, "thread:M").await;
    // Before the chat service runs the app knows no threads.
    deps.gone.lock().push("M".into());
    assert_eq!(svc.cancel_orphans(), 0);
    assert_eq!(model::tasks(&svc.state.get())[0]["status"], "queued");
}

#[tokio::test]
async fn a_lead_thread_waits_for_its_members() {
    let (svc, deps) = service_with_threads();
    let t = task_for(&svc, "thread:M").await;
    // The bounded wait of the thread's CLI, not of an unknown one.
    let args = json!({ "taskIds": [t["id"]], "timeoutSec": longest_claude_wait() });
    let s = svc.clone();
    let waiting = tokio::spawn(async move { s.execute_op("wait_for", args, Some("thread:L"), None).await });
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert!(!waiting.is_finished());
    let done = json!({ "taskId": t["id"], "status": "completed", "result": { "summary": "ok" } });
    svc.execute_op("update_task", done, Some("thread:M"), None).await.unwrap();
    assert_eq!(waiting.await.unwrap().unwrap()["event"], "tasks");
    let heard = |t: &Value| svc.has_heard("thread:L", t["id"].as_str().unwrap());
    assert!(heard(&t));
    let t = task_for(&svc, "thread:M").await;
    assert!(!heard(&t));
    let cancel = json!({ "taskId": t["id"], "status": "cancelled" });
    svc.execute_op("update_task", cancel, Some("thread:L"), None).await.unwrap();
    assert!(heard(&t), "it closed the task itself");
    // A thread that is gone ends the wait like an agent that exited.
    let t = task_for(&svc, "thread:M").await;
    deps.gone.lock().push("M".into());
    let r = svc.execute_op("wait_for", json!({ "taskIds": [t["id"]] }), Some("thread:L"), None).await.unwrap();
    assert_eq!((r["event"].clone(), r["exitedCellIds"].clone()), (json!("exited"), json!(["thread:M"])));
}

fn longest_claude_wait() -> u64 {
    model::wait_max_for(Some("claude"))
}

// ── the MCP tools over the service ───────────────────────────────────────────

#[tokio::test]
async fn the_tools_know_a_thread_by_name_and_project() {
    let (svc, deps) = service_with_threads();
    let app = FakeApp::new();
    let tools = McpTools::with_app(svc.clone(), Arc::new(app.clone()));
    let text = tools.instructions("thread:L");
    assert!(text.starts_with("Unimux: you are cell thread:L \"Lead\" (coordinator) in project P."), "{text}");
    let call = |actor: &str, name: &str, args: Value| tools.clone().call(name.into(), Some(args), plain_ctx(actor, false));

    let ctx = call("thread:M", "get_context", json!({})).await.unwrap();
    assert_eq!((ctx["name"].clone(), ctx["project"]["name"].clone()), (json!("Reviewer"), json!("P")));
    let listed = call("thread:L", "list_agents", json!({})).await.unwrap();
    assert_eq!(listed["grids"], json!([{ "id": "g", "name": "Team" }]));
    let row = |id: &str| listed["agents"].as_array().unwrap().iter().find(|a| a["id"] == id).cloned().unwrap();
    let member = row("thread:M");
    assert_eq!((&member["kind"], &member["provider"]), (&json!("thread"), &json!("claude")), "{member}");
    assert!(member["running"].is_boolean(), "{member}");

    // The list of its role, with the tools the lead hands tasks out with.
    for (actor, role) in
        [("thread:L", RoleKind::Coordinator), ("thread:M", RoleKind::Worker), ("thread:x", RoleKind::AgentSession)]
    {
        let variant = CatalogVariant { client: McpClientKind::Codex, role };
        assert_eq!(tools.tools_for(actor, McpClientKind::Codex), catalog::tools_for(variant, true), "{actor}");
    }
    let text = tools.instructions_for("thread:L", McpClientKind::Claude);
    assert!(text.starts_with("Unimux: you are cell thread:L \"Lead\" (coordinator) in project P."), "{text}");
    call("thread:L", "create_task", json!({ "cellId": "reviewer", "title": "t", "prompt": "p" })).await.unwrap();
    assert_eq!(deps.delivered()[0].0, "M");

    // Overwriting a snippet of its project asks the user, as for a worker cell.
    app.allow(false);
    let save = json!({ "action": "save", "snippetId": "own", "name": "Review", "text": "other" });
    assert_eq!(call("thread:M", "snippets", save).await.unwrap(), json!({ "denied": true }));
    assert_eq!(app.confirms()[0].1.action_key, CONFIRM_SNIPPET_OVERWRITE);
    assert_eq!(svc.state.get()["snippets"][0]["text"], "Review the diff");
}
