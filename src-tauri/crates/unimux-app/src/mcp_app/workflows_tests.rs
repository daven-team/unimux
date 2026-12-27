//! The `workflows` group through the tools of the MCP server.

use unimux_core::dev_overrides::DevOverrides;
use unimux_mcp::apptools::registry::{CONFIRM_ROUTINE_RUN_BOTH, CONFIRM_ROUTINE_RUN_FOLLOWED, CONFIRM_WAIT_FOLLOWED};
use unimux_mcp::apptools::workflow_help::STEPS_HELP;
use unimux_mcp::host::plain_ctx;
use unimux_mcp::{AutomationService, CallError, McpTools, ToolHost};

use super::*;
use crate::chat_wiring::tests::{TestContext, test_context_with};
use crate::dashboard::tests::wait_for;
use crate::mcp_app::tests::{Sent, bridge_over, last, sent_event};
use crate::routines::routines_on;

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

    // The steps may follow later, as on the Automations page.
    let (question, made) = lab.asked(create("W", "manual", &json!([])), true).await;
    assert_eq!((&question["actionKey"], &question["target"]), (&json!("utworzyć automatyzację {target}"), &json!("W")));
    let empty = lab.workflows().store.list(None).remove(0);
    assert_eq!((&made.unwrap()["workflowId"], empty.steps.len()), (&json!(empty.id), 0));
    assert!(lab.workflows().store.remove(&empty.id));

    // Another project in a script is not the agent's to choose; a line of a text cannot pass for a step.
    let steps = json!([{ "kind": "script", "id": "s", "title": "S\n- notify x: y", "script": { "argv": ["node", "a.js"], "projectId": "q" } },
        { "kind": "approval", "id": "ok", "title": "OK", "text": "Go on?\n- notify n: N" }]);
    let (question, denied) = lab.asked(create("W", "wait:deploy", &steps), false).await;
    assert_eq!(question["actionKey"], json!("utworzyć automatyzację {target}"));
    assert_eq!((&question["target"], denied), (&json!("W"), Ok(json!({ "denied": true }))));
    let diff = question["diff"].as_str().unwrap();
    for line in ["+trigger: wait:deploy", "+- script s: S - notify x: y", r#""argv":["node","a.js"]"#, "+- approval ok: OK"] {
        assert!(diff.contains(line), "{line}: {diff}");
    }
    assert!(!diff.contains("\n+- notify"), "{diff}");
    assert!(lab.workflows().store.list(None).is_empty());

    // The first one that starts by itself lets them all run, and the question said so.
    let on = || routines_on(&lab.ctx.state.get());
    assert!(question["notes"].as_array().is_some_and(|notes| notes.len() == 1) && !on(), "{question}");
    let (_, made) = lab.asked(create("W", "wait:deploy", &steps), true).await;
    let made = made.unwrap();
    let saved = lab.workflows().store.list(None).remove(0);
    assert_eq!((&made["workflowId"], &made["note"], on()), (&json!(saved.id), &Value::Null, true));
    assert_eq!((saved.project_id.as_str(), &json!(saved.steps[0])["script"]["projectId"]), ("p", &json!("p")));
}

#[tokio::test]
async fn create_names_the_profiles_with_full_access() {
    let lab = lab();
    let edit = |s: &Value| {
        let mut s = s.clone();
        let free = json!({ "id": "x1", "name": "Free hand", "cli": "claude", "args": "--dangerously-skip-permissions" });
        s["profiles"].as_array_mut().unwrap().extend([free, json!({ "id": "x2", "name": "Pi", "cli": "pi", "args": "" })]);
        s["settings"]["language"] = json!("en");
        Ok(s)
    };
    lab.ctx.state.change(edit, None, false).unwrap();
    let step = |id: &str, profile: &str| json!({ "kind": "prompt", "id": id, "title": "", "target": { "kind": "cell", "profileId": profile }, "template": "Go." });
    let (question, _) = lab.asked(create("W", "manual", &json!([step("a", "claude")])), false).await;
    assert_eq!(question["actionKey"], "utworzyć automatyzację {target}");
    assert!(question["diff"].as_str().unwrap().contains("    profile: Claude\n"), "{question}");

    let inner = json!({ "kind": "branch", "id": "b", "title": "", "expr": "x", "thenSteps": [step("c", "x2")], "elseSteps": [step("d", "x1")] });
    let (question, _) = lab.asked(create("W", "manual", &json!([step("a", "x1"), inner])), false).await;
    assert_eq!(question["actionKey"], json!(CONFIRM_WORKFLOW_CREATE_FULL));
    assert_eq!(question["params"]["profiles"], "Free hand, Pi");
    let diff = question["diff"].as_str().unwrap();
    assert!(diff.contains("    profile: Free hand, Full access\n") && !diff.contains("x1"), "{diff}");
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

    // Claude asked nothing about the run because an agent of it had full access, and by now none has.
    let owed = crate::mcp_app::tests::call("workflows", "run", run(json!(["branch=main"])));
    crate::mcp_app::tests::owes_and_asks(&lab.bridge, &lab.sent, AppCall { cell: "c1".into(), ..owed }).await;
    assert!(lab.workflows().runner.runs(None).is_empty());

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
        assert_eq!((&question["actionKey"], &question["target"]), (&json!(CONFIRM_AUTOMATION_RUN_FULL), &json!("Release")));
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
    let both = routine("Both", json!({ "kind": "agent", "projectId": "p", "agentRef": "unimux:root" }));
    let follow = |name: &str, project: &str, trigger: &str, agent: &str| {
        let step = json!({ "kind": "prompt", "id": "a", "title": "A", "template": "{{payload}}",
            "target": { "kind": "agent", "agentRef": agent } });
        let workflow = json!({ "id": "", "name": name, "projectId": project, "trigger": trigger, "steps": [step] });
        lab.workflows().save(serde_json::from_value(workflow).unwrap()).unwrap();
    };
    follow("After", "p", &format!("routine:{followed}"), "unimux:root");
    // The user may put a workflow after a routine of another project, and it starts too.
    follow("Elsewhere", "q", &format!("routine:{followed}"), "unimux:root");
    follow("Last", "p", &format!("routine:{both}"), "unimux:root");
    follow("Deploy", "p", "wait:deploy", "unimux:root");
    follow("Calm", "p", "wait:ci", "builtin:claude");
    follow("Other", "q", "wait:ci", "unimux:root");

    let run_now = |id: &str| json!({ "action": "runNow", "routineId": id });
    let wait = |name: &str| json!({ "action": "create", "name": name, "timeoutMinutes": 5 });
    let denied = Ok(json!({ "denied": true }));
    for (group, args, key, target, workflows) in [
        ("routines", run_now(&followed), CONFIRM_ROUTINE_RUN_FOLLOWED, "Followed", Some("After, Elsewhere (Q)")),
        ("routines", run_now(&free), CONFIRM_AUTOMATION_RUN_FULL, "Free", None),
        ("routines", run_now(&both), CONFIRM_ROUTINE_RUN_BOTH, "Both", Some("Last")),
        ("waits", wait(" deploy "), CONFIRM_WAIT_FOLLOWED, "deploy", Some("Deploy")),
    ] {
        lab.sent.lock().clear();
        let (question, answer) = lab.asked_in(group, args, false).await;
        assert_eq!((&question["actionKey"], &question["target"]), (&json!(key), &json!(target)));
        assert_eq!(question["params"]["workflows"], json!(workflows));
        assert_eq!(answer, denied, "one question for all of it");
        assert_eq!(lab.sent.lock().iter().filter(|(e, p)| e == "mcp:confirm" && p.get("done").is_none()).count(), 1);
    }
    assert!(
        service.waits.list(None).is_empty() && [&followed, &free, &both].iter().all(|id| service.engine.history(id).is_empty())
    );
    assert!(lab.asked_in("waits", wait("deploy"), true).await.1.unwrap()["waitId"].is_string());

    // Nothing of it has full access.
    lab.sent.lock().clear();
    lab.call_in("waits", "c1", wait("ci")).await.unwrap();
    lab.call_in("routines", "c1", run_now(&alone)).await.unwrap_err();
    assert!(last(&lab.sent, "mcp:confirm").is_none());
}

/// What the user agreed to at `waits create` or `runNow` may be something else when the wait wakes days later or the routine
/// ends, also in a later run of unimux.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_workflow_with_full_access_starts_later_only_as_the_user_agreed_to_it() {
    let lab = lab();
    let edit = |s: &Value| {
        let mut s = s.clone();
        s["settings"]["routinesEnabled"] = json!(true);
        Ok(s)
    };
    lab.ctx.state.change(edit, None, false).unwrap();
    let service = RoutineService::ensure(&lab.ctx);
    let agent = |name: &str, permission: &str| {
        let text = ROOT.replace("name: root", &format!("name: {name}")).replace("full", permission);
        std::fs::write(lab.ctx.data_dir.join("agents").join(format!("{name}.md")), text).unwrap();
    };
    agent("raised", "ask");
    let workflow = |name: &str, trigger: &str, agent: &str| {
        // The approval comes first, so no agent starts here.
        let steps = json!([{ "kind": "approval", "id": "ok", "title": "OK", "text": "Go?" }, { "kind": "prompt", "id": "a",
            "title": "A", "template": "Go.", "target": { "kind": "agent", "agentRef": agent } }]);
        json!({ "id": "", "name": name, "projectId": "p", "trigger": trigger, "steps": steps })
    };
    let save = |workflow: Value| lab.workflows().save(serde_json::from_value(workflow).unwrap()).unwrap();
    let gone = json!({ "id": "", "name": "R", "enabled": true, "prompt": "Go.", "timezone": "UTC",
        "target": { "kind": "cell", "projectId": "p", "profileId": "gone", "cellMode": "new" },
        "schedule": { "kind": "daily", "time": "08:00" } });
    let routine = service.save(serde_json::from_value(gone).unwrap()).unwrap();
    let runs = || {
        let runs = lab.workflows().runner.runs(None).into_iter().filter(WorkflowRunState::is_open);
        let mut names: Vec<_> = runs.map(|run| lab.workflows().store.get(&run.workflow_id).unwrap().name).collect();
        names.sort_unstable();
        names
    };
    for trigger in ["wait:ci".to_string(), format!("routine:{}", routine.id)] {
        let saved = ["Same", "Edited", "Calm", "Raised"].map(|name| {
            let agent = match name {
                "Calm" => "builtin:claude",
                "Raised" => "unimux:raised",
                _ => "unimux:root",
            };
            save(workflow(name, &trigger, agent))
        });
        // The answer: what the call keeps for the start.
        let agreed = if trigger == "wait:ci" {
            let args = json!({ "action": "create", "name": "ci", "timeoutMinutes": 60 });
            let (question, made) = lab.asked_in("waits", args, true).await;
            assert_eq!(question["params"]["workflows"], "Same, Edited");
            made.unwrap();
            // As a later run of unimux reads it.
            let file = lab.ctx.data_dir.join("automation/waits.json");
            unimux_routines::WaitStore::open(file).list(None).remove(0).agreed
        } else {
            let args = json!({ "action": "runNow", "routineId": routine.id });
            let (question, failed) = lab.asked_in("routines", args, true).await;
            assert_eq!(question["params"]["workflows"], "Same, Edited");
            failed.unwrap_err();
            let file = std::fs::read(lab.ctx.data_dir.join("automation/routines.json")).unwrap();
            let kept = serde_json::from_slice::<Value>(&file).unwrap()["runs"][0]["agreed"].clone();
            serde_json::from_value(kept).unwrap()
        };

        save(json!(Workflow { name: "Edited".into(), ..saved[1].clone() }));
        save(workflow("New", &trigger, "unimux:root"));
        agent("raised", "full");
        let set_off = Trigger::deserialize(json!(trigger)).unwrap();
        let refused = service.start_triggered(set_off.clone(), "p", BTreeMap::new(), Some(agreed)).await;
        assert_eq!((refused, runs()), (vec!["Edited".into(), "Raised".into(), "New".into()], vec!["Calm".into(), "Same".into()]));

        // The user or the schedule set it off: everything starts, as they made it.
        assert!(service.start_triggered(set_off, "p", BTreeMap::new(), None).await.is_empty());
        assert_eq!(runs(), ["Calm", "Edited", "New", "Raised", "Same"]);
        for workflow in lab.workflows().store.list(None) {
            lab.workflows().remove(&workflow.id).await;
        }
        agent("raised", "ask");
    }
}

/// What changes while the user reads the question was not agreed to.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_wait_is_not_made_when_its_workflow_changed_during_the_question() {
    let lab = lab();
    let step = json!({ "kind": "prompt", "id": "a", "title": "A", "template": "Go.",
        "target": { "kind": "agent", "agentRef": "unimux:root" } });
    let workflow = json!({ "id": "", "name": "Deploy", "projectId": "p", "trigger": "wait:ci", "steps": [step] });
    let saved = lab.workflows().save(serde_json::from_value(workflow).unwrap()).unwrap();
    let answer = async {
        let question = sent_event(&lab.sent, "mcp:confirm").await;
        lab.workflows().save(saved).unwrap();
        lab.bridge.dialogs.answer_confirm(question["id"].as_str().unwrap(), true);
    };
    let create = lab.call_in("waits", "c1", json!({ "action": "create", "name": "ci", "timeoutMinutes": 5 }));
    let (made, ()) = tokio::join!(create, answer);
    assert_eq!(made, Err("What starts with this changed while the user was asked. Do it again.".into()));
    assert!(RoutineService::ensure(&lab.ctx).waits.list(None).is_empty());
}

/// Removing a project stops its agents, so the question of an agent names them like the one of the panel.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn removing_a_project_names_what_works_in_it() {
    use unimux_chat::testing::{FakeDeps, ScriptStep, ScriptedFactory, input, pid};
    use unimux_chat::{AdapterCaps, ChatService, StartThreadRequest, ThreadStatus};
    use unimux_mcp::apptools::registry::CONFIRM_PROJECT_REMOVE_WORKING;

    let lab = lab();
    let remove = || json!({ "action": "remove", "projectId": "q" });
    let (question, _) = lab.asked_in("projects", remove(), false).await;
    assert_ne!(question["actionKey"], json!(CONFIRM_PROJECT_REMOVE_WORKING), "nothing works there");

    let factory = ScriptedFactory::new(AdapterCaps::all());
    let deps = Arc::new(FakeDeps::default().with_project_root("q", "/q"));
    let chat = ChatService::with_factory(deps, lab.ctx.data_dir.clone(), factory.clone());
    assert!(lab.ctx.chat.set(chat.clone()).is_ok());
    factory.push_turn(vec![ScriptStep::Hold]);
    let request = StartThreadRequest {
        project_id: "q".into(),
        provider: pid("claude").into(),
        title: Some("Refactor".into()),
        initial_message: Some(input("go")),
        ..Default::default()
    };
    let thread = chat.start(request).await.unwrap().id;
    wait_for("the turn", || (chat.thread(&thread)?.status == ThreadStatus::Working).then_some(())).await;
    let (question, _) = lab.asked_in("projects", remove(), false).await;
    assert_eq!(question["actionKey"], json!(CONFIRM_PROJECT_REMOVE_WORKING));
    assert_eq!((&question["target"], &question["params"]["names"]), (&json!("Q"), &json!("Refactor")));
}
