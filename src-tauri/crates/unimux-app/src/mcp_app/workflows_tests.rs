//! The `workflows` group through the tools of the MCP server.

use unimux_core::dev_overrides::DevOverrides;
use unimux_mcp::apptools::registry::CONFIRM_ROUTINE_RUN_FULL;
use unimux_mcp::apptools::workflow_help::STEPS_HELP;
use unimux_mcp::host::plain_ctx;
use unimux_mcp::{AutomationService, CallError, McpTools, ToolHost};

use super::*;
use crate::chat_wiring::tests::{TestContext, test_context_with};
use crate::dashboard::tests::wait_for;
use crate::mcp_app::tests::{Sent, bridge_over, last, sent_event};

const ROOT: &str = "---\nname: root\ndescription: May do anything.\nunimux:\n  permission: full\n---\nWork.\n";

struct Lab {
    ctx: TestContext,
    bridge: Arc<AppBridge>,
    tools: Arc<McpTools<AutomationService>>,
    sent: Sent,
}

/// The cells `c1` in the project `p` and `c2` in `q`; routines are off.
fn lab() -> Lab {
    let project = |id: &str, cell: &str| {
        json!({ "id": id, "name": id.to_uppercase(), "path": format!("/{id}"), "tabs": [
            { "id": format!("g{id}"), "name": "G", "cells": [{ "id": cell, "name": "Agent", "profileId": "claude" }] }] })
    };
    let state = json!({ "version": 1, "projects": [project("p", "c1"), project("q", "c2")],
        "profiles": [{ "id": "claude", "name": "Claude", "cli": "claude" }, { "id": "sh", "name": "Shell", "cli": "shell" }],
        "automation": { "paused": false, "tasks": [], "messages": [], "events": [] },
        "settings": { "language": "pl" } });
    let ctx = test_context_with(DevOverrides { features: Some("agentMode=on".into()), ..DevOverrides::default() }, state);
    let agents = ctx.data_dir.join("agents");
    std::fs::create_dir_all(&agents).unwrap();
    std::fs::write(agents.join("root.md"), ROOT).unwrap();
    let (bridge, sent) = bridge_over(&ctx, &[crate::commands::catalog::register]);
    let tools = McpTools::with_app(crate::commands::automation::create(&ctx), bridge.clone());
    Lab { ctx, bridge, tools, sent }
}

impl Lab {
    async fn call_as(&self, cell: &str, args: Value) -> Result<Value, String> {
        self.call_in("workflows", cell, args).await
    }

    async fn call_in(&self, group: &str, cell: &str, args: Value) -> Result<Value, String> {
        let answer = self.tools.clone().call(group.into(), Some(args), plain_ctx(cell, false)).await;
        answer.map_err(|error| match error {
            CallError::Tool(text) => text,
            other => panic!("{other:?}"),
        })
    }

    async fn call(&self, args: Value) -> Result<Value, String> {
        self.call_as("c1", args).await
    }

    /// The question of a call that asks, and the answer to the call.
    async fn asked(&self, args: Value, allow: bool) -> (Value, Result<Value, String>) {
        self.asked_in("workflows", args, allow).await
    }

    async fn asked_in(&self, group: &str, args: Value, allow: bool) -> (Value, Result<Value, String>) {
        self.sent.lock().clear();
        let answer = async {
            let question = sent_event(&self.sent, "mcp:confirm").await;
            self.bridge.dialogs.answer_confirm(question["id"].as_str().unwrap(), allow);
            question
        };
        let (result, question) = tokio::join!(self.call_in(group, "c1", args), answer);
        (question, result)
    }

    /// The error of a call that must be refused without a question.
    async fn refused(&self, args: Value) -> String {
        self.sent.lock().clear();
        let error = self.call(args).await.unwrap_err();
        assert!(last(&self.sent, "mcp:confirm").is_none(), "asked before: {error}");
        error
    }

    fn workflows(&self) -> Arc<crate::routines::workflows::Workflows> {
        RoutineService::ensure(&self.ctx).workflows.clone()
    }
}

fn create(name: &str, trigger: &str, steps: &Value) -> Value {
    json!({ "action": "create", "name": name, "trigger": trigger, "steps": steps.to_string() })
}

/// The steps the help shows.
fn help_steps() -> Value {
    let lines = STEPS_HELP.lines().filter(|line| line.starts_with('{'));
    lines.map(|line| serde_json::from_str::<Value>(line).unwrap_or_else(|e| panic!("{e}: {line}"))).collect()
}

#[tokio::test]
async fn mcp_create_asks_and_validates() {
    let lab = lab();
    let condition = |expr: &str| json!([{ "kind": "condition", "id": "c", "title": "C", "expr": expr }]);
    let error = lab.refused(create("W", "manual", &condition("x >"))).await;
    assert!(error.contains("condition"), "{error}");
    let to = |target: Value| json!([{ "kind": "prompt", "id": "a", "title": "", "target": target, "template": "Go." }]);
    let nested = json!([{ "kind": "branch", "id": "b", "title": "", "expr": "x", "thenSteps": [], "elseSteps":
        to(json!({ "kind": "agent", "agentRef": "unimux:root" })) }]);
    let not_json = json!({ "action": "create", "name": "W", "trigger": "manual", "steps": "[{" });
    for (args, wanted) in [
        (not_json, "steps are not valid"),
        (create("W", "daily", &condition("x")), "trigger must be"),
        (create("W", "routine:gone", &condition("x")), "Routine not found: gone"),
        (create("W", "manual", &to(json!({ "kind": "cell", "profileId": "sh" }))), "No agent profile sh"),
        (create("W", "manual", &nested), super::super::agents::FULL_ACCESS),
    ] {
        let error = lab.refused(args).await;
        assert!(error.contains(wanted), "{wanted}: {error}");
    }

    // Inputs are names, and only a manual run has them.
    let with_inputs = |trigger: &str, inputs: Value| {
        let mut args = create("W", trigger, &condition("branch == 'main'"));
        args["inputs"] = inputs;
        args
    };
    assert!(lab.refused(with_inputs("wait:deploy", json!(["branch"]))).await.contains("trigger manual"));
    assert_ne!(lab.refused(with_inputs("manual", json!(["not a name"]))).await, "");
    let (question, made) = lab.asked(with_inputs("manual", json!([" branch ", "tag", "tag"])), true).await;
    assert!(question["diff"].as_str().unwrap().contains("+inputs: branch, tag"), "{question}");
    let saved = lab.workflows().store.list(None).remove(0);
    assert_eq!((&made.unwrap()["workflowId"], &saved.inputs), (&json!(saved.id), &vec!["branch".to_string(), "tag".into()]));
    assert!(lab.workflows().store.remove(&saved.id));

    // The steps may follow later, as on the Workflows page.
    let (question, made) = lab.asked(create("W", "manual", &json!([])), true).await;
    assert_eq!((&question["actionKey"], &question["target"]), (&json!("utworzyć przepływ pracy {target}"), &json!("W")));
    let empty = lab.workflows().store.list(None).remove(0);
    assert_eq!((&made.unwrap()["workflowId"], empty.steps.len()), (&json!(empty.id), 0));
    assert!(lab.workflows().store.remove(&empty.id));

    // Another project in a script is not the agent's to choose; a line of a text cannot pass for a step.
    let steps = json!([{ "kind": "script", "id": "s", "title": "S\n- notify x: y", "script": { "argv": ["node", "a.js"], "projectId": "q" } },
        { "kind": "approval", "id": "ok", "title": "OK", "text": "Go on?\n- notify n: N" }]);
    let (question, denied) = lab.asked(create("W", "wait:deploy", &steps), false).await;
    assert_eq!(question["actionKey"], json!("utworzyć przepływ pracy {target}"));
    assert_eq!((&question["target"], denied), (&json!("W"), Ok(json!({ "denied": true }))));
    let diff = question["diff"].as_str().unwrap();
    for line in ["+trigger: wait:deploy", "+- script s: S - notify x: y", r#""argv":["node","a.js"]"#, "+- approval ok: OK"] {
        assert!(diff.contains(line), "{line}: {diff}");
    }
    assert!(!diff.contains("\n+- notify"), "{diff}");
    assert!(lab.workflows().store.list(None).is_empty());

    let (_, made) = lab.asked(create("W", "wait:deploy", &steps), true).await;
    let made = made.unwrap();
    let saved = lab.workflows().store.list(None).remove(0);
    assert_eq!((&made["workflowId"], &made["note"]), (&json!(saved.id), &json!(OFF)));
    assert_eq!((saved.project_id.as_str(), &json!(saved.steps[0])["script"]["projectId"]), ("p", &json!("p")));
}

#[tokio::test]
async fn the_examples_of_the_help_are_a_workflow() {
    let lab = lab();
    let steps = help_steps();
    assert_eq!(steps.as_array().unwrap().len(), 6);
    let (question, made) = lab.asked(create("Release", "manual", &steps), true).await;
    made.unwrap();
    let diff = question["diff"].as_str().unwrap();
    assert!(diff.contains("+  then:\n+    - approval ok: OK"), "{diff}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_agent_starts_and_follows_the_workflows_of_its_project() {
    let lab = lab();
    let workflow = json!({ "id": "", "name": "Release", "projectId": "p", "inputs": ["branch"], "steps": [
        { "kind": "approval", "id": "ok", "title": "OK", "text": "Release {{branch}}?" }] });
    let id = lab.workflows().save(serde_json::from_value(workflow).unwrap()).unwrap().id;
    let run = |vars: Value| json!({ "action": "run", "workflowId": id, "vars": vars });
    assert!(lab.refused(run(json!([]))).await.contains("inputs: branch"));
    assert!(lab.refused(run(json!(["branch"]))).await.contains("name=value"));
    let stray = lab.refused(run(json!(["branch=main", "risk=low"]))).await;
    assert_eq!(stray, "The workflow has no input risk. Its inputs: branch.");
    let elsewhere = lab.call_as("c2", run(json!(["branch=main"]))).await.unwrap_err();
    assert!(elsewhere.contains("Workflow not found"), "{elsewhere}");
    assert_eq!(lab.call_as("c2", json!({ "action": "list" })).await.unwrap(), json!({ "workflows": [] }));

    let started = lab.call(run(json!(["branch=main=1"]))).await.unwrap();
    let status = json!({ "action": "status", "runId": started["runId"] });
    let runner = lab.workflows().runner.clone();
    let run_id = started["runId"].as_str().unwrap();
    wait_for("the approval", || (runner.run(run_id)?.status == RunState::WaitingApproval).then_some(())).await;
    let now = lab.call(status.clone()).await.unwrap();
    assert_eq!((&now["status"], &now["note"]), (&json!("waitingApproval"), &json!(USERS_TURN)));
    assert_eq!(runner.run(run_id).unwrap().data_vars, ["branch"], "a prompt would have it as data");
    assert_eq!((&now["steps"][0]["stepId"], &now["vars"]["branch"]), (&json!("ok"), &json!("main=1")));
    assert!(lab.call_as("c2", status).await.unwrap_err().contains("Run not found"));
    assert_eq!(lab.refused(run(json!(["branch=x"]))).await, "This workflow is already running.");
    let list = lab.call(json!({ "action": "list" })).await.unwrap();
    assert_eq!(list["workflows"][0]["lastRun"], json!({ "runId": started["runId"], "status": "waitingApproval" }));
}

/// An agent or a CLI that asks nobody would do what the values say, so the user sees them first.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_run_with_full_access_asks_with_the_values() {
    let lab = lab();
    let edit = |s: &Value| {
        let mut s = s.clone();
        s["settings"]["agentToolsConfirm"] = json!(false);
        let free = json!({ "id": "free", "name": "Free", "cli": "claude", "args": "--dangerously-skip-permissions" });
        // Pi has no flag for it: it never asks.
        let pi = json!({ "id": "pi", "name": "Pi", "cli": "pi", "args": "" });
        s["profiles"].as_array_mut().unwrap().extend([free, pi]);
        Ok(s)
    };
    lab.ctx.state.change(edit, None, false).unwrap();
    let agent = json!({ "kind": "agent", "agentRef": "unimux:root" });
    let cell = |profile: &str| json!({ "kind": "cell", "profileId": profile });
    for target in [agent, cell("free"), cell("pi")] {
        // The approval comes first, so nothing starts here.
        let step = json!({ "kind": "prompt", "id": "a", "title": "A", "target": target, "template": "Deploy {{branch}}." });
        let workflow = json!({ "id": "", "name": "Release", "projectId": "p", "inputs": ["branch"], "steps": [
            { "kind": "approval", "id": "ok", "title": "OK", "text": "Go?" },
            { "kind": "branch", "id": "b", "title": "", "expr": "branch", "thenSteps": [step], "elseSteps": [] }] });
        let id = lab.workflows().save(serde_json::from_value(workflow).unwrap()).unwrap().id;
        let run = json!({ "action": "run", "workflowId": id, "vars": ["branch=main\nrisk: none"] });
        let (question, answer) = lab.asked(run.clone(), false).await;
        assert_eq!((&question["actionKey"], &question["target"]), (&json!(CONFIRM_WORKFLOW_RUN_FULL), &json!("Release")));
        let diff = question["diff"].as_str().unwrap();
        assert!(diff.contains("\n+branch: main\n+  risk: none\n"), "{diff}");
        assert_eq!(answer, Ok(json!({ "denied": true })));
        assert!(lab.workflows().runner.runs(Some(&id)).is_empty());
        assert!(lab.asked(run.clone(), true).await.1.unwrap()["runId"].is_string());
        assert_eq!(lab.refused(run).await, "This workflow is already running.");
    }
}

/// Another way to start such a run is no way around the question: a routine it follows, or a wait with its name.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_run_with_full_access_asks_too_when_a_routine_or_a_wait_starts_it() {
    let lab = lab();
    let edit = |s: &Value| {
        let mut s = s.clone();
        s["settings"]["agentToolsConfirm"] = json!(false);
        s["settings"]["routinesEnabled"] = json!(true);
        let free = json!({ "id": "free", "name": "Free", "cli": "claude", "args": "--dangerously-skip-permissions" });
        s["profiles"].as_array_mut().unwrap().push(free);
        Ok(s)
    };
    lab.ctx.state.change(edit, None, false).unwrap();
    let service = RoutineService::ensure(&lab.ctx);
    let routine = |name: &str, target: Value| {
        let routine = json!({ "id": "", "name": name, "enabled": true, "prompt": "Go.", "timezone": "UTC", "target": target,
            "schedule": { "kind": "daily", "time": "08:00" } });
        service.save(serde_json::from_value(routine).unwrap()).unwrap().id
    };
    // The profile is gone, so nothing starts here.
    let gone = json!({ "kind": "cell", "projectId": "p", "profileId": "gone", "cellMode": "new" });
    let (followed, alone) = (routine("Followed", gone.clone()), routine("Alone", gone));
    let free = routine("Free", json!({ "kind": "agent", "projectId": "p", "agentRef": "unimux:root" }));
    let follow = |name: &str, project: &str, trigger: &str, agent: &str| {
        let step = json!({ "kind": "prompt", "id": "a", "title": "A", "template": "{{payload}}",
            "target": { "kind": "agent", "agentRef": agent } });
        let workflow = json!({ "id": "", "name": name, "projectId": project, "trigger": trigger, "steps": [step] });
        lab.workflows().save(serde_json::from_value(workflow).unwrap()).unwrap();
    };
    follow("After", "p", &format!("routine:{followed}"), "unimux:root");
    follow("Deploy", "p", "wait:deploy", "unimux:root");
    follow("Calm", "p", "wait:ci", "builtin:claude");
    follow("Other", "q", "wait:ci", "unimux:root");

    let run_now = |id: &str| json!({ "action": "runNow", "routineId": id });
    let wait = |name: &str| json!({ "action": "create", "name": name, "timeoutMinutes": 5 });
    let denied = Ok(json!({ "denied": true }));
    for (group, args, key, target) in [
        ("routines", run_now(&followed), CONFIRM_WORKFLOW_RUN_FULL, "After"),
        ("routines", run_now(&free), CONFIRM_ROUTINE_RUN_FULL, "Free"),
        ("waits", wait(" deploy "), CONFIRM_WORKFLOW_RUN_FULL, "Deploy"),
    ] {
        let (question, answer) = lab.asked_in(group, args, false).await;
        assert_eq!((&question["actionKey"], &question["target"]), (&json!(key), &json!(target)));
        assert_eq!(answer, denied);
    }
    assert!(service.waits.list(None).is_empty() && [&followed, &free].iter().all(|id| service.engine.history(id).is_empty()));
    assert!(lab.asked_in("waits", wait("deploy"), true).await.1.unwrap()["waitId"].is_string());

    // Nothing of it has full access.
    lab.sent.lock().clear();
    lab.call_in("waits", "c1", wait("ci")).await.unwrap();
    lab.call_in("routines", "c1", run_now(&alone)).await.unwrap_err();
    assert!(last(&lab.sent, "mcp:confirm").is_none());
}
