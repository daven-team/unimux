//! 1.2.8 create_grid, update_grid and close_grid for every cell through the MCP host with the app tools (the app scope):
//! plain and SSH grids without a question, team cells of a non-coordinator after the user's OK and within Settings > Agents
//! "most agents at once", closing running agents after the user's OK, other projects, and cell folders inside the project.

use std::sync::Arc;

use futures::future::BoxFuture;
use parking_lot::Mutex;
use serde_json::{Value, json};
use unimux_state::{PassThrough, StateController};

use super::grid::dir_below;
use super::*;
use crate::apptools::fake::FakeApp;
use crate::apptools::registry::{CONFIRM_CLOSE_RUNNING, CONFIRM_TEAM_CELLS};
use crate::host::{McpTools, plain_ctx};
use crate::tools::{CallError, ToolHost};

#[derive(Default)]
struct Deps {
    stopped: Mutex<Vec<Vec<String>>>,
}

impl AutomationDeps for Deps {
    fn create_worktree(&self, _path: &str, _name: &str) -> BoxFuture<'static, Result<Value, String>> {
        Box::pin(async { Err("no worktrees here".to_string()) })
    }
    fn remove_worktree(&self, _path: &str, _worktree: &Value) -> BoxFuture<'static, Result<(), String>> {
        Box::pin(async { Ok(()) })
    }
    fn start_cells(&self, _ids: &[String]) {}
    fn stop_cells(&self, ids: Vec<String>) -> Option<BoxFuture<'static, ()>> {
        self.stopped.lock().push(ids);
        Some(Box::pin(async {}))
    }
    fn is_cell_running(&self, _cell: &str) -> Option<bool> {
        Some(true)
    }
    fn deliver(&self, _cell: &str, _notice: &str) -> BoxFuture<'static, Result<(), String>> {
        Box::pin(async { Ok(()) })
    }
}

const PROJECT: &str = "p-own";
const OTHER: &str = "p-other";
const LEAD: &str = "c-lead";
const WORKER: &str = "c-worker";
const MEMBER: &str = "c-member";
const TEAM: &str = "g-team";

fn initial() -> Value {
    json!({
        "version": 1,
        "automation": { "paused": false, "tasks": [], "messages": [], "events": [] },
        "projects": [
            { "id": PROJECT, "name": "Own project", "path": "D:/own", "activeTabId": TEAM, "archive": [], "tabs": [
                { "id": TEAM, "name": "Team", "color": "#3b82f6", "layout": model::layout_for_count(3), "cells": [
                    { "id": LEAD, "profileId": "codex", "role": "coordinator" },
                    { "id": WORKER, "profileId": "claude", "role": "worker" },
                    { "id": MEMBER, "profileId": "claude", "name": "Helper" }] }] },
            { "id": OTHER, "name": "Other project", "path": "D:/other", "activeTabId": "g-out", "archive": [], "tabs": [
                { "id": "g-out", "name": "Grid 1", "color": "#3b82f6", "layout": model::layout_for_count(1), "cells": [
                    { "id": "c-out", "profileId": "codex" }] }] }
        ],
        "activeProjectId": PROJECT,
        "profiles": [
            { "id": "claude", "name": "Claude", "cli": "claude", "args": "" },
            { "id": "codex", "name": "Codex", "cli": "codex", "args": "" },
            { "id": "shell", "name": "PowerShell", "cli": "shell", "args": "" }
        ],
        "sshHosts": [{ "id": "h1", "label": "web", "address": "10.0.0.5", "port": 22, "username": "root" }],
        "presets": [], "snippets": [], "notes": [],
        "settings": { "language": null, "delegation": { "mode": "auto", "maxAgents": 4 } }
    })
}

struct Setup {
    state: Arc<StateController>,
    service: Arc<AutomationService>,
    deps: Arc<Deps>,
    app: FakeApp,
    tools: Arc<McpTools<AutomationService>>,
}

fn setup_with(edit: impl FnOnce(&mut Value)) -> Setup {
    let mut s = initial();
    edit(&mut s);
    let state = Arc::new(StateController::new(s, Arc::new(PassThrough)));
    let deps = Arc::new(Deps::default());
    let service = AutomationService::with_defaults(state.clone(), deps.clone());
    let app = FakeApp::new();
    let tools = McpTools::with_app(service.clone(), Arc::new(app.clone()));
    Setup { state, service, deps, app, tools }
}

fn setup() -> Setup {
    setup_with(|_| {})
}

impl Setup {
    async fn call(&self, cell: &str, name: &str, args: Value) -> Result<Value, String> {
        match self.tools.clone().call(name.into(), Some(args), plain_ctx(cell, false)).await {
            Ok(v) => Ok(v),
            Err(CallError::Tool(text)) => Err(text),
            Err(other) => Err(format!("{other:?}")),
        }
    }
    async fn ok(&self, cell: &str, name: &str, args: Value) -> Value {
        self.call(cell, name, args).await.unwrap_or_else(|e| panic!("{name}: {e}"))
    }
    async fn err(&self, cell: &str, name: &str, args: Value) -> String {
        self.call(cell, name, args).await.expect_err(name)
    }
    fn get(&self) -> Arc<Value> {
        self.state.get()
    }
    fn tabs(&self, project: &str) -> Vec<Value> {
        let state = self.get();
        let p = list(&state, "projects").iter().find(|p| p["id"] == project).cloned().unwrap_or(Value::Null);
        list(&p, "tabs").to_vec()
    }
    fn grid(&self, grid: &Value) -> Value {
        let state = self.get();
        list(&state, "projects")
            .iter()
            .flat_map(|p| list(p, "tabs").iter())
            .find(|t| &t["id"] == grid)
            .cloned()
            .unwrap_or(Value::Null)
    }
    fn edit(&self, f: impl FnOnce(&mut Value)) {
        self.state
            .change(
                |s| {
                    let mut s = s.clone();
                    f(&mut s);
                    Ok(s)
                },
                None,
                false,
            )
            .unwrap();
    }
}

#[tokio::test]
async fn member_creates_plain_ssh_grid_without_confirm() {
    let s = setup();
    let r = s
        .ok(
            MEMBER,
            "create_grid",
            json!({ "name": "Servers", "cells": [{ "sshHostId": "h1", "name": "Web" }, { "profileId": "shell" }, { "profileId": "claude" }] }),
        )
        .await;
    assert!(s.app.confirms().is_empty(), "{:?}", s.app.confirms());
    let grid = s.grid(&r["gridId"]);
    let cells = list(&grid, "cells");
    assert_eq!(cells.len(), 3);
    assert_eq!(cells[0]["ssh"], json!({ "hostId": "h1" }));
    assert_eq!(cells[0]["profileId"], "shell");
    assert_eq!(cells[0]["name"], "Web");
    assert!(cells[1].get("ssh").is_none() && cells[2].get("ssh").is_none());
    // Created in the caller's project, in the background (the user's active grid stays).
    assert_eq!(s.tabs(PROJECT).len(), 2);
    assert_eq!(s.get()["projects"][0]["activeTabId"], TEAM);
    // An unknown host and an SSH cell with an agent's settings are refused.
    let e = s.err(MEMBER, "create_grid", json!({ "name": "X", "cells": [{ "sshHostId": "nope" }] })).await;
    assert!(e.contains("SSH host not found: nope"), "{e}");
    let e = s.err(MEMBER, "create_grid", json!({ "name": "X", "cells": [{ "sshHostId": "h1", "prompt": "hi" }] })).await;
    assert!(e.contains("takes no role, prompt"), "{e}");
    assert_eq!(s.tabs(PROJECT).len(), 2);
}

#[tokio::test]
async fn member_team_needs_confirm_and_respects_max_agents() {
    let s = setup_with(|st| st["settings"]["delegation"]["maxAgents"] = json!(2));
    let three = json!({ "name": "Team3", "cells": [{ "profileId": "claude", "prompt": "a", "count": 3 }] });
    let e = s.err(MEMBER, "create_grid", three).await;
    assert!(e.contains("at most 2 agents"), "{e}");
    assert!(s.app.confirms().is_empty());
    assert_eq!(s.tabs(PROJECT).len(), 1);
    // Two fit; the user is asked once for the whole call.
    let two = json!({ "name": "Pair", "cells": [{ "profileId": "claude", "prompt": "a" }, { "profileId": "codex", "role": "worker" }, { "profileId": "shell" }] });
    s.app.allow(false);
    assert_eq!(s.ok(MEMBER, "create_grid", two.clone()).await, json!({ "denied": true }));
    let confirms = s.app.confirms();
    assert_eq!(confirms.len(), 1);
    assert_eq!(confirms[0].0, MEMBER);
    assert_eq!(confirms[0].1.action_key, CONFIRM_TEAM_CELLS);
    assert_eq!(confirms[0].1.target, "Pair (2)");
    assert_eq!(s.tabs(PROJECT).len(), 1);
    assert!(s.app.records().iter().any(|r| r.4 == "denied"));
    s.app.allow(true);
    let r = s.ok(MEMBER, "create_grid", two).await;
    assert_eq!(list(&s.grid(&r["gridId"]), "cells").len(), 3);
    assert_eq!(s.app.confirms().len(), 2);
    // Both still run: one more is over the limit, before any question.
    let e = s.err(MEMBER, "create_grid", json!({ "name": "More", "cells": [{ "profileId": "claude", "prompt": "b" }] })).await;
    assert!(e.contains("at most 2 agents") && e.contains("2 you started"), "{e}");
    assert_eq!(s.app.confirms().len(), 2);
    // Plain cells never count and never ask.
    s.ok(MEMBER, "create_grid", json!({ "name": "Plain", "cells": [{ "profileId": "claude" }] })).await;
    assert_eq!(s.app.confirms().len(), 2);
    // With the questions turned off in Settings > Agents the limit still holds, but nobody is asked.
    s.edit(|st| {
        st["settings"]["agentToolsConfirm"] = json!(false);
        st["settings"]["delegation"]["maxAgents"] = json!(3);
    });
    s.ok(MEMBER, "create_grid", json!({ "name": "Solo", "cells": [{ "profileId": "claude", "prompt": "c" }] })).await;
    assert_eq!(s.app.confirms().len(), 2);
}

/// Review finding: `grids restore` let a non-coordinator start an archived team with no question and no agent limit.
#[tokio::test]
async fn restoring_an_archived_team_counts_against_the_limit() {
    let s = setup_with(|st| {
        st["settings"]["delegation"]["maxAgents"] = json!(2);
        st["projects"][0]["archive"] = json!([{ "id": "g-old", "name": "Old team", "closedAt": 1, "layout": model::layout_for_count(4),
            "cells": [
                { "id": "o-lead", "profileId": "codex", "role": "coordinator" },
                { "id": "o-work", "profileId": "claude", "role": "worker" },
                { "id": "o-task", "profileId": "claude", "startupPrompt": "build it" },
                { "id": "o-shell", "profileId": "shell" }] }]);
    });
    let state = s.get();
    assert_eq!(archived_team(&state, MEMBER, "g-old"), ["o-lead", "o-work", "o-task"]);
    // A coordinator leads: its restores are its own business, as its create_grid is.
    assert!(archived_team(&state, LEAD, "g-old").is_empty());
    assert!(archived_team(&state, MEMBER, "nope").is_empty());
    let e = s.service.restore_team(MEMBER, "g-old").unwrap_err().describe();
    assert!(e.contains("at most 2 agents"), "{e}");
    s.edit(|st| st["settings"]["delegation"]["maxAgents"] = json!(3));
    let team = s.service.restore_team(MEMBER, "g-old").unwrap();
    assert_eq!(team.len(), 3);
    // Restored, they count: the next team cell is over the limit.
    s.edit(|st| {
        let old = st["projects"][0]["archive"][0].clone();
        st["projects"][0]["tabs"].as_array_mut().unwrap().push(old);
        st["projects"][0]["archive"] = json!([]);
    });
    s.service.restored_team(MEMBER, team);
    let e = s.err(MEMBER, "create_grid", json!({ "name": "More", "cells": [{ "profileId": "claude", "prompt": "b" }] })).await;
    assert!(e.contains("at most 3 agents") && e.contains("3 you started"), "{e}");
}

#[tokio::test]
async fn coordinator_unchanged() {
    let s = setup();
    let r = s
        .ok(
            LEAD,
            "create_grid",
            json!({ "name": "Devs", "cells": [{ "profileId": "codex", "role": "worker", "prompt": "build", "count": 2 }] }),
        )
        .await;
    assert!(s.app.confirms().is_empty());
    assert_eq!(r["tasks"].as_object().unwrap().len(), 2);
    // The coordinator's own delegation limit, as before.
    let five = json!({ "name": "Big", "cells": [{ "profileId": "codex", "role": "worker", "prompt": "x", "count": 3 }] });
    assert!(s.err(LEAD, "create_grid", five).await.contains("Team limit"));
    // Without the app tools' scope (the legacy name, a marker an agent tries to pass) a worker is still refused.
    let e = s.err(WORKER, "add_agents", json!({ "gridId": TEAM, "cells": [{ "profileId": "codex" }], "app": "confirmed" })).await;
    assert!(e.contains("coordinator"), "{e}");
    assert!(
        s.service
            .execute_op("update_grid", json!({ "gridId": TEAM, "name": "X" }), Some(WORKER), None)
            .await
            .unwrap_err()
            .describe()
            .contains("coordinator")
    );
    // Switched off: only the coordinator keeps the grid tools, workers get the 1.1.4 refusal.
    s.edit(|st| st["settings"]["agentTools"] = json!(false));
    let e = s.err(WORKER, "create_grid", json!({ "name": "W", "cells": [{ "profileId": "codex" }] })).await;
    assert!(e.contains("coordinator"), "{e}");
    let names: Vec<String> = s.tools.tools(WORKER).iter().map(|t| t["name"].as_str().unwrap().to_string()).collect();
    assert!(!names.contains(&"create_grid".to_string()), "{names:?}");
    s.ok(LEAD, "update_grid", json!({ "gridId": TEAM, "name": "Renamed" })).await;
}

#[tokio::test]
async fn grid_tools_listed_for_every_cell_while_on() {
    let s = setup();
    for cell in [LEAD, WORKER, MEMBER] {
        let tools = s.tools.tools(cell);
        for name in ["create_grid", "close_grid", "update_grid"] {
            let t = tools.iter().find(|t| t["name"] == name).unwrap_or_else(|| panic!("{cell}: {name}"));
            assert!(!t["description"].as_str().unwrap().starts_with("Coordinator:"), "{t}");
            assert!(t["inputSchema"]["properties"]["projectId"].is_object(), "{t}");
        }
        let create = tools.iter().find(|t| t["name"] == "create_grid").unwrap();
        let cell_props = &create["inputSchema"]["properties"]["cells"]["items"]["properties"];
        assert!(cell_props["sshHostId"].is_object() && cell_props["dir"].is_object());
    }
    // The coordinator's list keeps its 1.1.4 order.
    let lead: Vec<Value> = s.tools.tools(LEAD).iter().map(|t| t["name"].clone()).collect();
    let pinned: Vec<Value> = crate::catalog::tools_for_role(Some(Role::Coordinator)).iter().map(|t| t["name"].clone()).collect();
    assert_eq!(lead[..pinned.len()], pinned[..]);
}

#[tokio::test]
async fn member_works_in_other_projects() {
    let s = setup();
    let r =
        s.ok(MEMBER, "create_grid", json!({ "name": "There", "projectId": OTHER, "cells": [{ "profileId": "claude" }] })).await;
    assert_eq!(s.tabs(OTHER).len(), 2);
    s.ok(MEMBER, "update_grid", json!({ "gridId": r["gridId"], "name": "Renamed there", "projectId": OTHER })).await;
    assert_eq!(s.grid(&r["gridId"])["name"], "Renamed there");
    let e = s.err(MEMBER, "update_grid", json!({ "gridId": r["gridId"], "name": "X", "projectId": PROJECT })).await;
    assert!(e.contains("not found in this project"), "{e}");
    // Tracked tasks stay in the caller's own project (its task tools see only that one).
    let e = s
        .err(
            LEAD,
            "create_grid",
            json!({ "name": "Far", "projectId": OTHER, "cells": [{ "profileId": "codex", "role": "worker", "prompt": "x" }] }),
        )
        .await;
    assert!(e.contains("only in your own project"), "{e}");
    assert_eq!(s.tabs(OTHER).len(), 2);
}

#[tokio::test]
async fn close_grid_with_running_agents_asks() {
    let s = setup();
    let r = s.ok(MEMBER, "create_grid", json!({ "name": "Running", "cells": [{ "profileId": "claude" }] })).await;
    s.app.allow(false);
    assert_eq!(s.ok(MEMBER, "close_grid", json!({ "gridId": r["gridId"] })).await, json!({ "denied": true }));
    let confirms = s.app.confirms();
    assert_eq!((confirms[0].1.action_key, confirms[0].1.target.as_str()), (CONFIRM_CLOSE_RUNNING, "Running"));
    assert!(s.deps.stopped.lock().is_empty());
    assert!(s.grid(&r["gridId"]).is_object());
    s.app.allow(true);
    let closed = s.ok(MEMBER, "close_grid", json!({ "gridId": r["gridId"] })).await;
    assert_eq!(closed, json!({ "archived": r["gridId"], "stopped": 1 }));
    assert_eq!(s.deps.stopped.lock().len(), 1);
    assert!(s.grid(&r["gridId"]).is_null());
    // A grid of SSH cells and shells only stops no agent: no question.
    let ssh = s.ok(MEMBER, "create_grid", json!({ "name": "Hosts", "cells": [{ "sshHostId": "h1" }] })).await;
    s.ok(MEMBER, "close_grid", json!({ "gridId": ssh["gridId"] })).await;
    assert_eq!(s.app.confirms().len(), 2);
    // An agent's marker never skips the question.
    let again = s.ok(LEAD, "create_grid", json!({ "name": "Again", "cells": [{ "profileId": "claude" }] })).await;
    s.app.allow(false);
    let r = s.ok(LEAD, "close_grid", json!({ "gridId": again["gridId"], "app": "confirmed" })).await;
    assert_eq!(r, json!({ "denied": true }));
}

#[tokio::test]
async fn close_own_grid_refused() {
    let s = setup();
    let e = s.err(MEMBER, "close_grid", json!({ "gridId": TEAM })).await;
    assert!(e.contains("cannot close its own grid"), "{e}");
    let e = s.err(LEAD, "close_grid", json!({ "gridId": TEAM })).await;
    assert!(e.contains("A coordinator cannot close its own grid"), "{e}");
    assert!(s.app.confirms().is_empty());
    assert!(s.deps.stopped.lock().is_empty());
}

#[tokio::test]
async fn create_grid_keeps_ssh_host_and_inside_dir() {
    let s = setup();
    let r = s
        .ok(
            MEMBER,
            "create_grid",
            json!({ "name": "Dirs", "cells": [{ "sshHostId": "h1" }, { "profileId": "claude", "dir": "src/app" },
                { "profileId": "shell", "dir": "D:\\own\\docs" }, { "profileId": "shell", "dir": "." }] }),
        )
        .await;
    let grid = s.grid(&r["gridId"]);
    let cells = list(&grid, "cells");
    assert_eq!(cells[0]["ssh"]["hostId"], "h1");
    assert_eq!(cells[1]["dir"], "D:/own/src/app");
    assert_eq!(cells[2]["dir"], "D:/own/docs");
    // The project root itself: no folder of its own.
    assert!(cells[3].get("dir").is_none());
    // save_preset keeps the host and the folder (relative, as a template stores it).
    let p = s
        .ok(LEAD, "save_preset", json!({ "name": "Kit", "cells": [{ "profileId": "x", "sshHostId": "h1" }, { "profileId": "claude", "dir": "D:/own/src" }] }))
        .await;
    let preset = list(&s.get(), "presets").iter().find(|x| x["id"] == p["id"]).cloned().unwrap();
    assert_eq!(preset["cells"][0]["sshHostId"], "h1");
    assert_eq!(preset["cells"][0]["profileId"], "shell");
    assert_eq!(preset["cells"][1]["dir"], "src");
    // Opening it makes the SSH cell again.
    let opened = s.ok(LEAD, "create_grid", json!({ "name": "FromKit", "presetId": p["id"] })).await;
    assert_eq!(list(&s.grid(&opened["gridId"]), "cells")[0]["ssh"]["hostId"], "h1");
}

#[tokio::test]
async fn create_grid_refuses_dir_outside_project() {
    let s = setup();
    for dir in ["../other", "D:/other/x", "C:/Windows", "src/../../other", "\\\\server\\share"] {
        let e = s.err(MEMBER, "create_grid", json!({ "name": "Out", "cells": [{ "profileId": "claude", "dir": dir }] })).await;
        assert_eq!(e, OUTSIDE_DIR, "{dir}");
        let e = s.err(LEAD, "save_preset", json!({ "name": "Out", "cells": [{ "profileId": "claude", "dir": dir }] })).await;
        assert_eq!(e, OUTSIDE_DIR, "{dir}");
    }
    assert_eq!(s.tabs(PROJECT).len(), 1);
    assert!(list(&s.get(), "presets").is_empty());
}

#[tokio::test]
async fn list_agents_still_hides_ssh_cells() {
    let s = setup();
    let r =
        s.ok(LEAD, "create_grid", json!({ "name": "Hosts", "cells": [{ "sshHostId": "h1" }, { "profileId": "claude" }] })).await;
    let ids: Vec<String> = list(&r, "cellIds").iter().map(|v| v.as_str().unwrap().to_string()).collect();
    let agents = s.ok(LEAD, "list_agents", json!({})).await.to_string();
    assert!(!agents.contains(&ids[0]), "{agents}");
    assert!(agents.contains(&ids[1]), "{agents}");
    assert!(!agents.contains("10.0.0.5"));
}

#[test]
fn dir_below_resolves_inside_the_project_only() {
    let parts = |v: &[&str]| Some(v.iter().map(|s| s.to_string()).collect::<Vec<_>>());
    assert_eq!(dir_below("D:/own", "src/app"), parts(&["src", "app"]));
    assert_eq!(dir_below("D:\\own", "d:/OWN/src"), parts(&["src"]));
    assert_eq!(dir_below("D:/own", "./src/../lib"), parts(&["lib"]));
    assert_eq!(dir_below("D:/own", ""), parts(&[]));
    assert_eq!(dir_below("/home/me/p", "/home/me/p/x"), parts(&["x"]));
    assert_eq!(dir_below("/home/me/p", "/home/me/P/x"), None);
    assert_eq!(dir_below("/home/me/p", "/home/me/pp"), None);
    assert_eq!(dir_below("D:/own", "D:/owner"), None);
    assert_eq!(dir_below("D:/own", "C:src"), None);
    assert_eq!(dir_below("D:/own", "src/file:stream"), None);
    assert_eq!(dir_below("relative", "x"), None);
}
