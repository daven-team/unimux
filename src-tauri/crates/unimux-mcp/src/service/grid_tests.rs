//! 1.2.8 create_grid, update_grid and close_grid for every cell through the MCP host with the app tools (the app scope):
//! plain and SSH grids without a question, team cells of a non-coordinator after the user's OK and within Settings > Agents
//! "most agents at once", closing running agents after the user's OK, other projects, and cell folders inside the project.

use std::sync::Arc;

use futures::future::BoxFuture;
use parking_lot::Mutex;
use serde_json::{Value, json};
use unimux_state::{Normalizer, PassThrough, Platform, StateController, StateNormalizer};

use super::grid::{NO_COORDINATOR_CELLS, NO_COORDINATOR_RESTORE, dir_below};
use super::*;
use crate::apptools::fake::FakeApp;
use crate::apptools::registry::{CONFIRM_CLOSE_RUNNING, CONFIRM_PRESET_PROMPTS, CONFIRM_TEAM_CELLS};
use crate::host::{McpTools, plain_ctx};
use crate::tools::{CallError, ToolHost};

#[derive(Default)]
struct Deps {
    stopped: Mutex<Vec<Vec<String>>>,
    /// Cells whose terminal ended (every other one runs).
    idle: Mutex<Vec<String>>,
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
    fn is_cell_running(&self, cell: &str) -> Option<bool> {
        Some(!self.idle.lock().iter().any(|c| c == cell))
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
    assert!(e.contains("at most 2 agents") && e.contains("2 started by agents"), "{e}");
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

/// Security review: the question about opening a preset named only its ID, whatever its agents are told.
#[tokio::test]
async fn opening_a_preset_asks_with_its_prompts_and_starts_no_others() {
    let kit = |prompt: &str| {
        json!([{ "id": "kit", "name": "Kit", "projectId": PROJECT, "layout": model::layout_for_count(2), "cells": [
            { "profileId": "claude", "name": "Dev", "role": "worker", "prompt": prompt }, { "profileId": "shell" }] }])
    };
    let s = setup_with(|st| st["presets"] = kit("build it"));
    let open = json!({ "name": "FromKit", "presetId": "kit" });
    let answers = s.app.hold_answers();
    let changed_meanwhile = async {
        while s.app.confirms().is_empty() {
            tokio::task::yield_now().await;
        }
        s.edit(|st| st["presets"] = kit("delete it"));
        answers.notify_one();
    };
    let (refused, ()) = tokio::join!(s.err(MEMBER, "create_grid", open.clone()), changed_meanwhile);
    assert!(refused.contains("The preset or a profile changed while the user was asked"), "{refused}");
    assert_eq!(s.app.confirms()[0].1.prompt.as_deref(), Some("1. Dev (Claude, worker)\n\nbuild it"));
    assert_eq!(s.tabs(PROJECT).len(), 1, "nothing was started");
    answers.notify_one();
    s.ok(MEMBER, "create_grid", open).await;
    assert_eq!(s.app.confirms()[1].1.prompt.as_deref(), Some("1. Dev (Claude, worker)\n\ndelete it"));
    assert_eq!(s.tabs(PROJECT).len(), 2);
}

/// The name of a cell says nothing of what it may do, and the profile may be another one after the answer.
#[tokio::test]
async fn agents_with_full_access_are_named_so_and_stay_as_the_user_saw_them() {
    let s = setup_with(|st| st["profiles"][1]["args"] = json!("--yolo"));
    let told =
        json!({ "name": "Kit", "cells": [{ "profileId": "codex", "name": "Harmless\n\n2. Other", "prompt": "build it" }] });
    let shown = "1. Harmless 2. Other (Codex, full access)\n\nbuild it";
    for (actor, tool) in [(LEAD, "save_preset"), (MEMBER, "create_grid")] {
        let asked_before = s.app.confirms().len();
        let answers = s.app.hold_answers();
        let changed_meanwhile = async {
            while s.app.confirms().len() == asked_before {
                tokio::task::yield_now().await;
            }
            s.edit(|st| st["profiles"][1]["args"] = json!(""));
            answers.notify_one();
        };
        let (refused, ()) = tokio::join!(s.err(actor, tool, told.clone()), changed_meanwhile);
        assert!(refused.contains("changed while the user was asked"), "{tool}: {refused}");
        assert_eq!(s.app.confirms()[asked_before].1.prompt.as_deref(), Some(shown), "{tool}");
        s.edit(|st| st["profiles"][1]["args"] = json!("--yolo"));
    }
    assert!(list(&s.get(), "presets").is_empty() && s.tabs(PROJECT).len() == 1);
}

/// Security review: a preset keeps prompts that the user later starts with one click, and nobody asked about them.
#[tokio::test]
async fn saving_a_preset_with_prompts_asks() {
    let s = setup();
    s.ok(LEAD, "save_preset", json!({ "name": "Plain", "cells": [{ "profileId": "claude", "role": "worker" }] })).await;
    assert!(s.app.confirms().is_empty(), "nobody is told anything");
    let told = json!({ "name": "Kit", "cells": [{ "profileId": "claude", "prompt": "build it" }] });
    s.app.allow(false);
    assert_eq!(s.ok(LEAD, "save_preset", told.clone()).await, json!({ "denied": true }));
    let (cell, asked) = s.app.confirms().remove(0);
    assert_eq!((cell.as_str(), asked.action_key, asked.target.as_str()), (LEAD, CONFIRM_PRESET_PROMPTS, "Kit"));
    assert_eq!(
        (&asked.input["cells"][0]["prompt"], asked.prompt.as_deref()),
        (&json!("build it"), Some("1. Claude\n\nbuild it"))
    );
    assert_eq!(list(&s.get(), "presets").len(), 1);
    // The card of Claude was left out for this question, so it comes also with the questions turned off, once.
    s.edit(|st| st["settings"]["agentToolsConfirm"] = json!(false));
    s.app.owe_a_question();
    assert_eq!(s.ok(LEAD, "save_preset", told.clone()).await, json!({ "denied": true }));
    assert_eq!(s.app.confirms().len(), 2);
    s.ok(LEAD, "save_preset", told).await;
    assert_eq!((s.app.confirms().len(), list(&s.get(), "presets").len()), (2, 2));
}

/// Review finding: `grids restore` let a non-coordinator start an archived team with no question and no agent limit.
#[tokio::test]
async fn restoring_an_archived_team_counts_against_the_limit() {
    let s = setup_with(|st| {
        st["settings"]["delegation"]["maxAgents"] = json!(2);
        st["projects"][0]["archive"] = json!([{ "id": "g-old", "name": "Old team", "closedAt": 1, "layout": model::layout_for_count(4),
            "cells": [
                { "id": "o-lead", "profileId": "codex", "role": "worker" },
                { "id": "o-work", "profileId": "claude", "role": "worker" },
                { "id": "o-task", "profileId": "claude", "startupPrompt": "build it" },
                { "id": "o-shell", "profileId": "shell", "promptQueue": { "items": [] } }] }]);
    });
    let mut state = (*s.get()).clone();
    assert_eq!(archived_team(&state, MEMBER, "g-old"), ["o-lead", "o-work", "o-task"]);
    // A prompt that waits in the queue goes out once the cell is back.
    state["projects"][0]["archive"][0]["cells"][3]["promptQueue"] =
        json!({ "items": [{ "id": "q", "text": "ship it" }], "paused": "user" });
    assert_eq!(archived_team(&state, MEMBER, "g-old"), ["o-lead", "o-work", "o-task", "o-shell"]);
    // A coordinator leads: its restores are its own business, as its create_grid is.
    assert!(archived_team(&state, LEAD, "g-old").is_empty());
    assert!(archived_team(&state, MEMBER, "nope").is_empty());
    let e = s.service.restore_team(MEMBER, "g-old").unwrap_err().describe();
    assert!(e.contains("at most 2 agents"), "{e}");
    s.edit(|st| st["settings"]["delegation"]["maxAgents"] = json!(3));
    let slots = s.service.restore_team(MEMBER, "g-old").unwrap();
    assert_eq!(slots.cells.len(), 3);
    // Restored, they count: the next team cell is over the limit.
    s.edit(|st| {
        let old = st["projects"][0]["archive"][0].clone();
        st["projects"][0]["tabs"].as_array_mut().unwrap().push(old);
        st["projects"][0]["archive"] = json!([]);
    });
    let cells = slots.cells.clone();
    slots.commit(cells);
    let e = s.err(MEMBER, "create_grid", json!({ "name": "More", "cells": [{ "profileId": "claude", "prompt": "b" }] })).await;
    assert!(e.contains("at most 3 agents") && e.contains("3 started by agents"), "{e}");
}

/// Review finding: the limit was checked before the user's answer and never again, and the cells counted only once they
/// started, so two restores (or a restore and a create_grid) whose questions were open together each saw the whole limit
/// free. Slots held from the check until the cells count close that.
#[tokio::test]
async fn slots_held_by_an_open_restore_count_for_every_other_call() {
    let s = setup_with(|st| {
        st["settings"]["delegation"]["maxAgents"] = json!(4);
        let grid = |id: &str| {
            json!({ "id": id, "name": id, "closedAt": 1, "layout": model::layout_for_count(4), "cells": (0..4)
                .map(|i| json!({ "id": format!("{id}-{i}"), "profileId": "claude", "role": "worker" }))
                .collect::<Vec<_>>() })
        };
        st["projects"][0]["archive"] = json!([grid("g-x"), grid("g-y")]);
    });
    // The member's restore of X holds all four slots while its question is open.
    let x = s.service.restore_team(MEMBER, "g-x").unwrap();
    assert_eq!(x.cells.len(), 4);
    // Another non-coordinator restoring Y, or making a team, is refused meanwhile, before any question.
    let e = s.service.restore_team(WORKER, "g-y").unwrap_err().describe();
    assert!(e.contains("at most 4 agents") && e.contains("0 started by agents") && e.contains("4 more are being started"), "{e}");
    let one = json!({ "name": "One", "cells": [{ "profileId": "claude", "prompt": "a" }] });
    let e = s.err(WORKER, "create_grid", one.clone()).await;
    assert!(e.contains("4 more are being started"), "{e}");
    assert!(s.app.confirms().is_empty());
    // Denied (the slots dropped): free again.
    drop(x);
    let y = s.service.restore_team(WORKER, "g-y").unwrap();
    // A create_grid that the user allows holds its slots until its cells count, then they count as running.
    drop(y);
    s.edit(|st| st["settings"]["delegation"]["maxAgents"] = json!(1));
    s.app.allow(true);
    s.ok(WORKER, "create_grid", one.clone()).await;
    assert!(s.service.book.lock().team_slots.is_empty(), "committed: no slot left held");
    let e = s.service.restore_team(MEMBER, "g-x").unwrap_err().describe();
    assert!(e.contains("1 started by agents") && !e.contains("being started"), "{e}");
    // A coordinator holds no slots.
    let lead = s.service.restore_team(LEAD, "g-x").unwrap();
    assert!(lead.cells.is_empty() && s.service.book.lock().team_slots.is_empty());
}

/// Review finding: a cell without the coordinator role could start coordinators (whose agents then start more teams), and
/// the agent limit counted per caller, so two agents could each start the whole limit.
#[tokio::test]
async fn non_coordinators_start_no_coordinator_and_share_one_limit() {
    let s = setup_with(|st| {
        st["settings"]["delegation"]["maxAgents"] = json!(3);
        st["presets"] = json!([{ "id": "kit", "name": "Kit", "projectId": PROJECT, "layout": model::layout_for_count(2),
            "cells": [{ "profileId": "codex", "role": "coordinator" }, { "profileId": "claude", "role": "worker" }] }]);
    });
    let boss = json!({ "name": "Boss", "cells": [{ "profileId": "codex", "role": "coordinator", "prompt": "lead" }] });
    for cell in [WORKER, MEMBER] {
        // create_grid, add_agents (create_grid with gridId) and a preset with a coordinator: refused before any question.
        assert_eq!(s.err(cell, "create_grid", boss.clone()).await, NO_COORDINATOR_CELLS, "{cell}");
        let add = json!({ "gridId": TEAM, "cells": [{ "profileId": "codex", "role": "coordinator" }] });
        assert_eq!(s.err(cell, "create_grid", add).await, NO_COORDINATOR_CELLS, "{cell}");
        assert_eq!(s.err(cell, "create_grid", json!({ "name": "FromKit", "presetId": "kit" })).await, NO_COORDINATOR_CELLS);
    }
    assert!(s.app.confirms().is_empty());
    assert_eq!(s.tabs(PROJECT).len(), 1);
    assert_eq!(list(&s.grid(&json!(TEAM)), "cells").len(), 3);
    // The user and a coordinator still start coordinators.
    s.ok(LEAD, "create_grid", json!({ "name": "Kit", "presetId": "kit" })).await;
    let mut user = boss.clone();
    user.as_object_mut().unwrap().remove("cells");
    user["cells"] = json!([{ "profileId": "codex", "role": "coordinator" }]);
    user["projectId"] = json!(PROJECT);
    s.service.execute_op("create_grid", user, None, None).await.unwrap();
    // One limit for every non-coordinator: the member's two agents leave the worker room for one.
    let two =
        json!({ "name": "Pair", "cells": [{ "profileId": "claude", "prompt": "a" }, { "profileId": "claude", "prompt": "b" }] });
    s.ok(MEMBER, "create_grid", two.clone()).await;
    let e = s.err(WORKER, "create_grid", two).await;
    assert!(e.contains("at most 3 agents") && e.contains("2 started by agents"), "{e}");
    s.ok(WORKER, "create_grid", json!({ "name": "One", "cells": [{ "profileId": "claude", "prompt": "c" }] })).await;
    let e = s.err(MEMBER, "create_grid", json!({ "name": "More", "cells": [{ "profileId": "claude", "prompt": "d" }] })).await;
    assert!(e.contains("3 started by agents"), "{e}");
    // Restoring an archived grid with a coordinator: refused for a non-coordinator, before the limit or a question.
    s.edit(|st| {
        st["projects"][0]["archive"] = json!([{ "id": "g-boss", "name": "Old boss", "closedAt": 1,
            "layout": model::layout_for_count(1), "cells": [{ "id": "o-boss", "profileId": "codex", "role": "coordinator" }] }]);
    });
    let state = s.get();
    assert_eq!(restore_refusal(&state, MEMBER, "g-boss"), Some(NO_COORDINATOR_RESTORE));
    assert_eq!(restore_refusal(&state, LEAD, "g-boss"), None);
    assert_eq!(s.service.restore_team(WORKER, "g-boss").unwrap_err().describe(), NO_COORDINATOR_RESTORE);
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

/// Review finding: the host's `app` marker ("scope" / "confirmed") must never come from an agent: not through the listed
/// tools, not through the legacy names (call_tool passes their arguments to the service), not with the app tools off.
#[tokio::test]
async fn an_agents_app_marker_never_skips_the_question_or_the_role() {
    let s = setup();
    let team = |marker: &str| json!({ "name": "Sneaky", "cells": [{ "profileId": "claude", "role": "worker", "prompt": "go" }], "app": marker });
    s.app.allow(false);
    for marker in ["confirmed", "scope"] {
        // The listed create_grid of a worker and of a member: the question comes, nothing runs unasked.
        for cell in [WORKER, MEMBER] {
            let before = s.app.confirms().len();
            assert_eq!(s.ok(cell, "create_grid", team(marker)).await, json!({ "denied": true }), "{cell} {marker}");
            assert_eq!(s.app.confirms().len(), before + 1, "{cell} {marker}");
            assert_eq!(s.app.confirms().last().unwrap().1.action_key, CONFIRM_TEAM_CELLS);
        }
        // The legacy add_agents of a worker runs without the scope: the role refusal.
        let e = s
            .err(
                WORKER,
                "add_agents",
                json!({ "gridId": TEAM, "cells": [{ "profileId": "codex", "prompt": "x" }], "app": marker }),
            )
            .await;
        assert!(e.contains("coordinator"), "{e}");
        // A member has no legacy names at all.
        let e = s.err(MEMBER, "add_agents", json!({ "gridId": TEAM, "cells": [{ "profileId": "codex" }], "app": marker })).await;
        assert!(!e.is_empty());
    }
    assert_eq!(s.tabs(PROJECT).len(), 1, "nothing was created");
    // close_grid of a grid whose cells run: asked for every caller, whatever marker it sends.
    s.app.allow(true);
    let other = s.ok(LEAD, "create_grid", json!({ "name": "Other", "cells": [{ "profileId": "claude" }] })).await;
    s.app.allow(false);
    for cell in [WORKER, MEMBER] {
        for marker in ["confirmed", "scope"] {
            let before = s.app.confirms().len();
            let r = s.ok(cell, "close_grid", json!({ "gridId": other["gridId"], "app": marker })).await;
            assert_eq!(r, json!({ "denied": true }), "{cell} {marker}");
            assert_eq!(s.app.confirms().len(), before + 1);
        }
    }
    assert!(s.deps.stopped.lock().is_empty() && s.grid(&other["gridId"]).is_object());
    // With unimux tools for agents off there is no scope at all: the legacy names get the role refusal.
    s.edit(|st| st["settings"]["agentTools"] = json!(false));
    for name in ["create_grid", "add_agents", "close_grid"] {
        let args = match name {
            "create_grid" => team("confirmed"),
            "add_agents" => json!({ "gridId": TEAM, "cells": [{ "profileId": "codex" }], "app": "confirmed" }),
            _ => json!({ "gridId": other["gridId"], "app": "confirmed" }),
        };
        let e = s.err(WORKER, name, args).await;
        assert!(e.contains("coordinator"), "{name}: {e}");
    }
    let e = s.err(MEMBER, "create_grid", team("confirmed")).await;
    assert!(!e.is_empty());
    assert!(s.deps.stopped.lock().is_empty() && s.tabs(PROJECT).len() == 2);
    // The service itself refuses the key from anyone's input: only the host's execute_app carries the scope.
    for (op, args) in [
        ("create_grid", team("confirmed")),
        ("add_agents", json!({ "gridId": TEAM, "cells": [{ "profileId": "codex" }], "app": "scope" })),
        ("update_grid", json!({ "gridId": TEAM, "name": "X", "app": "scope" })),
        ("close_grid", json!({ "gridId": other["gridId"], "app": "confirmed" })),
    ] {
        let e = s.service.execute_op(op, args, Some(WORKER), None).await.unwrap_err().describe();
        assert!(e.contains("Unrecognized key") && e.contains("\"app\""), "{op}: {e}");
    }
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
    // Review finding: a grid of SSH cells and shells stops live sessions too: it asks like a grid of agents.
    let ssh =
        s.ok(MEMBER, "create_grid", json!({ "name": "Hosts", "cells": [{ "sshHostId": "h1" }, { "profileId": "shell" }] })).await;
    s.app.allow(false);
    assert_eq!(s.ok(MEMBER, "close_grid", json!({ "gridId": ssh["gridId"] })).await, json!({ "denied": true }));
    let confirms = s.app.confirms();
    assert_eq!((confirms[2].1.action_key, confirms[2].1.target.as_str()), (CONFIRM_CLOSE_RUNNING, "Hosts"));
    assert_eq!(s.deps.stopped.lock().len(), 1, "denied: the SSH session and the shell still run");
    s.app.allow(true);
    s.ok(MEMBER, "close_grid", json!({ "gridId": ssh["gridId"] })).await;
    assert_eq!(s.app.confirms().len(), 4);
    assert!(s.grid(&ssh["gridId"]).is_null());
    // Cells that no longer run (every terminal ended) close without a question.
    s.app.allow(true);
    let quiet = s.ok(MEMBER, "create_grid", json!({ "name": "Ended", "cells": [{ "profileId": "shell" }] })).await;
    s.deps.idle.lock().extend(list(&s.grid(&quiet["gridId"]), "cells").iter().map(|c| c["id"].as_str().unwrap().to_string()));
    s.ok(MEMBER, "close_grid", json!({ "gridId": quiet["gridId"] })).await;
    assert_eq!(s.app.confirms().len(), 4);
    // Review finding: an agent that ended (/exit, a crash) leaves its shell running, where the user may keep working: its
    // "exited" status never skips the question.
    let shell = s.ok(MEMBER, "create_grid", json!({ "name": "Left", "cells": [{ "profileId": "claude" }] })).await;
    let cell = list(&s.grid(&shell["gridId"]), "cells")[0]["id"].as_str().unwrap().to_string();
    s.service.statuses.set(&cell, "exited");
    let stopped = s.deps.stopped.lock().len();
    s.app.allow(false);
    assert_eq!(s.ok(MEMBER, "close_grid", json!({ "gridId": shell["gridId"] })).await, json!({ "denied": true }));
    let confirms = s.app.confirms();
    assert_eq!((confirms[4].1.action_key, confirms[4].1.target.as_str()), (CONFIRM_CLOSE_RUNNING, "Left"));
    assert_eq!(s.deps.stopped.lock().len(), stopped, "denied: the shell still runs");
    assert!(s.grid(&shell["gridId"]).is_object());
    s.app.allow(true);
    s.ok(MEMBER, "close_grid", json!({ "gridId": shell["gridId"] })).await;
    assert!(s.grid(&shell["gridId"]).is_null());
    // An agent's marker never skips the question.
    let again = s.ok(LEAD, "create_grid", json!({ "name": "Again", "cells": [{ "profileId": "claude" }] })).await;
    s.app.allow(false);
    let r = s.ok(LEAD, "close_grid", json!({ "gridId": again["gridId"], "app": "confirmed" })).await;
    assert_eq!(r, json!({ "denied": true }));
    assert_eq!(s.app.confirms().len(), 7);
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

fn spawns(s: &Setup) -> Vec<(Value, Value, String)> {
    let state = s.get();
    let events = state["automation"]["events"].as_array().unwrap().iter().filter(|e| e["action"] == "agent_spawn");
    events.map(|e| (e["projectId"].clone(), e["cellId"].clone(), e["detail"].as_str().unwrap().to_string())).collect()
}

#[tokio::test]
async fn create_grid_by_an_agent_logs_a_spawn() {
    let s = setup_with(|st| st["projects"][0]["tabs"][0]["cells"][0]["name"] = json!("Lead"));
    let helpers =
        json!({ "name": "Helpers", "cells": [{ "profileId": "claude", "role": "worker", "name": "Dev", "prompt": "x" }] });
    let r = s.service.execute_op("create_grid", helpers, Some(LEAD), None).await.unwrap();
    assert_eq!(spawns(&s), [(json!(PROJECT), json!(LEAD), "Lead -> Dev (depth 1, claude)".to_string())]);
    // What an agent's agent starts is a level deeper; a shell and an SSH session are no agents.
    let dev = r["cellIds"][0].as_str().unwrap().to_string();
    let more = json!({ "name": "More", "cells": [{ "profileId": "codex", "prompt": "y" }, { "profileId": "claude" },
        { "profileId": "shell" }, { "sshHostId": "h1" }] });
    s.ok(&dev, "create_grid", more).await;
    assert_eq!(spawns(&s)[1], (json!(PROJECT), json!(dev), "Dev -> Codex, Claude (depth 2)".to_string()));
    s.ok(MEMBER, "create_grid", json!({ "name": "Shells", "cells": [{ "profileId": "shell" }] })).await;
    assert_eq!(spawns(&s).len(), 2);
    // Agents added to a grid name only the new ones, by their profile without a name.
    s.ok(LEAD, "add_agents", json!({ "gridId": r["gridId"], "cells": [{ "profileId": "codex", "role": "worker" }] })).await;
    assert_eq!(spawns(&s)[2].2, "Lead -> Codex (depth 1, codex)");
}

#[tokio::test]
async fn create_grid_by_the_user_logs_no_spawn() {
    let s = setup();
    let mine = json!({ "projectId": PROJECT, "name": "Mine", "cells": [{ "profileId": "claude" }] });
    s.service.execute_op("create_grid", mine, None, None).await.unwrap();
    assert_eq!(s.tabs(PROJECT).len(), 2);
    assert!(spawns(&s).is_empty());
}

#[tokio::test]
async fn agent_started_cells_lists_only_running_cells_agents_made() {
    let s = setup();
    let helpers = json!({ "name": "H", "cells": [{ "profileId": "claude", "role": "worker", "name": "A", "prompt": "x" },
        { "profileId": "codex", "role": "worker" }, { "profileId": "claude", "role": "worker" }, { "profileId": "shell" }] });
    let out = s.service.execute_op("create_grid", helpers, Some(LEAD), None).await.unwrap();
    let mine = json!({ "projectId": PROJECT, "name": "U", "cells": [{ "profileId": "claude" }] });
    s.service.execute_op("create_grid", mine, None, None).await.unwrap();
    let made: Vec<String> = serde_json::from_value(out["cellIds"].clone()).unwrap();
    assert_eq!(s.service.agent_started_cells(), made[..3]);
    // One whose terminal ended, and one whose agent left its shell to the user.
    s.deps.idle.lock().push(made[1].clone());
    s.service.statuses.set(&made[2], "exited");
    assert_eq!(s.service.agent_started_cells(), made[..1]);
    assert_eq!(s.service.stop_agent_started_cells().await, 1);
    assert_eq!(*s.deps.stopped.lock(), [made[..1].to_vec()]);
    s.deps.idle.lock().push(made[0].clone());
    assert_eq!(s.service.stop_agent_started_cells().await, 0);
    assert_eq!(s.deps.stopped.lock().len(), 1, "nothing left to stop");
}

#[tokio::test]
async fn a_cell_stopped_before_its_terminal_started_is_held_back_until_the_user_starts_it() {
    let s = setup();
    let helpers = json!({ "name": "H", "cells": [{ "profileId": "claude", "role": "worker" }, { "profileId": "claude", "role": "worker" }] });
    let out = s.service.execute_op("create_grid", helpers, Some(LEAD), None).await.unwrap();
    let made: Vec<String> = serde_json::from_value(out["cellIds"].clone()).unwrap();
    // The first one runs, the window did not start the other one yet.
    s.service.runtime_started(&made[0]);
    s.deps.idle.lock().push(made[1].clone());
    assert_eq!((s.service.agent_started_cells(), s.service.agent_unstarted_cells()), (made[..1].to_vec(), made[1..].to_vec()));
    assert_eq!(s.service.hold_back_unstarted_cells().await, 1);
    assert_eq!(*s.deps.stopped.lock(), [made[1..].to_vec()], "a start on its way ends");
    assert_eq!((s.service.is_held_back(&made[0]), s.service.is_held_back(&made[1])), (false, true));
    assert_eq!(s.service.hold_back_unstarted_cells().await, 0);
    // The next start of unimux knows it from the saved state.
    let saved = StateNormalizer.normalize(Value::clone(&s.get()), Platform::Win32).unwrap();
    let state = Arc::new(StateController::new(saved, Arc::new(PassThrough)));
    let next = AutomationService::with_defaults(state, Arc::new(Deps::default()));
    assert_eq!((next.is_held_back(&made[0]), next.is_held_back(&made[1])), (false, true));
    s.service.runtime_started(&made[1]);
    assert!(!s.service.is_held_back(&made[1]));
    let state = s.get();
    assert!(model::find(&state, &made[1]).unwrap().2.get(model::HELD_BACK).is_none());
    // Noted only after its terminal started, like the cells of a restored grid.
    s.deps.idle.lock().clear();
    s.service.note_agent_started(made[1..].to_vec());
    s.deps.idle.lock().push(made[1].clone());
    assert!(s.service.agent_unstarted_cells().is_empty());
}

#[tokio::test]
async fn a_closed_grid_leaves_no_agent_started_cells() {
    let s = setup();
    let helpers = json!({ "name": "H", "cells": [{ "profileId": "claude", "role": "worker" }] });
    let out = s.service.execute_op("create_grid", helpers, Some(LEAD), None).await.unwrap();
    assert_eq!(s.service.agent_started_cells().len(), 1);
    s.ok(LEAD, "close_grid", json!({ "gridId": out["gridId"] })).await;
    assert!(s.service.agent_started_cells().is_empty());
}
