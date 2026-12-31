use std::time::Duration;

use unimux_chat::notices::{FOLDER_UNTRUSTED, PROJECT_AGENT_ASKS_NOBODY};
use unimux_chat::testing::{FakeDeps, ScriptStep, ScriptedFactory, agent_message_local, input};
use unimux_chat::{AdapterCaps, AgentLaunchSpec, PermissionLevel, ThreadEvent, ThreadFilter};
use unimux_ipc::Router;
use unimux_mcp::automation_tools::AutomationToolBridge;
use unimux_mcp::service::Report;
use unimux_providers::ProviderId;
use unimux_routines::{RoutineEngine, RunState, RunStatus, Trigger, WaitsFor};

use super::*;
use crate::commands::os::NoticeTarget;
use crate::dashboard::tests::{wait_for, watched};
use crate::mcp_app::routines::AutomationTools;
use crate::orchestration::worktrees::tests::{commit, git};
use crate::routines::agreed;
use crate::routines::deps::follow_cell;
use crate::routines::starts::StartedRun;
use crate::routines::tests::{
    Lab, NoDeps, NoSession, agent_target, context, invoke, lab, lab_over, lab_with, roomy_lab, router, saved, says,
    untrusting_lab,
};

/// Its notifications are only recorded.
fn offscreen_context() -> crate::chat_wiring::tests::TestContext {
    let overrides =
        unimux_core::dev_overrides::DevOverrides { features: Some("agentMode=on".into()), offscreen: true, ..Default::default() };
    crate::chat_wiring::tests::test_context_with(overrides, crate::routines::tests::state())
}

fn prompt(id: &str, agent: &str, outputs: &str) -> Value {
    json!({ "kind": "prompt", "id": id, "title": "", "target": { "kind": "agent", "agentRef": agent },
        "template": format!("Do {id}."), "outputs": outputs })
}

fn ask(id: &str) -> Value {
    prompt(id, "builtin:claude", "")
}

fn approval(id: &str) -> Value {
    json!({ "kind": "approval", "id": id, "title": "Go on", "text": "Go on?" })
}

fn save_as(lab: &Lab, name: &str, trigger: &str, steps: Value) -> Workflow {
    let workflow = json!({ "id": "", "name": name, "projectId": "p", "trigger": trigger, "steps": steps });
    lab.service.workflows.save(serde_json::from_value(workflow).unwrap()).unwrap()
}

fn save(lab: &Lab, steps: Value) -> Workflow {
    save_as(lab, "W", "manual", steps)
}

fn run_of(lab: &Lab, id: &str) -> WorkflowRunState {
    lab.service.workflows.runner.run(id).unwrap()
}

/// Waits until the run waits for a turn at `step`, which an agent or a cell already has.
async fn at_step(lab: &Lab, run: &str, step: &str) -> WorkflowRunState {
    let there = |run: &WorkflowRunState| {
        let sent = run.log.last().is_some_and(|record| record.step_id == step) && !run.thread_ids.is_empty();
        run.status == RunState::WaitingTurn && sent
    };
    wait_for("the turn of the step", || Some(run_of(lab, run)).filter(there)).await
}

async fn ended(lab: &Lab, run: &str) -> WorkflowRunState {
    wait_for("the end of the run", || Some(run_of(lab, run)).filter(|run| !run.is_open())).await
}

fn start(lab: &Lab, workflow: &Workflow) -> String {
    lab.service.workflows.run(&workflow.id, BTreeMap::new()).unwrap()
}

/// The user pauses all that starts by itself, or ends that.
fn pause(ctx: &AppContext, paused: bool) {
    let mut state = ctx.state.get().as_ref().clone();
    state["automation"]["paused"] = json!(paused);
    set(ctx, "", state);
}

fn set(ctx: &AppContext, pointer: &str, value: Value) {
    let edit = |state: &Value| {
        let mut state = state.clone();
        *state.pointer_mut(pointer).unwrap() = value.clone();
        Ok(state)
    };
    ctx.state.change(edit, None, false).unwrap();
}

fn routines_on(lab: &Lab) {
    set(&lab.ctx, "/settings", json!({ "language": "en", "routinesEnabled": true }));
}

async fn ipc(router: &Router, channel: &str, args: Value) -> Value {
    invoke(router, channel, args.as_array().unwrap().clone()).await
}

/// The rail asks for the runs at every start.
#[tokio::test]
async fn asking_for_the_runs_makes_no_service_for_a_user_without_any() {
    let ctx = super::super::tests::context("agentMode=on");
    let router = router(&ctx);
    assert_eq!(ipc(&router, "workflows:runs", json!([])).await, json!([]));
    assert!(ctx.routines.get().is_none());
    std::fs::create_dir_all(runs_dir(&ctx).join("one")).unwrap();
    assert_eq!(ipc(&router, "workflows:runs", json!([])).await, json!([]));
    assert!(ctx.routines.get().is_some());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_agent_does_its_steps_of_a_run_in_one_thread() {
    let (lab, factory) = lab("agentMode=on");
    let router = router(&lab.ctx);
    let steps = json!([ask("a"), prompt("b", "builtin:claude", "risk: low|high"), prompt("c", "builtin:codex", "")]);
    let draft = json!({ "id": "", "name": "W", "projectId": "p", "steps": steps });
    let saved = ipc(&router, "workflows:save", json!([draft])).await;
    let id = saved["workflow"]["id"].clone();
    assert_eq!((&saved["ok"], &saved["workflow"]["version"]), (&json!(true), &json!(1)));
    assert_eq!(ipc(&router, "workflows:list", json!(["p"])).await[0]["id"], id);
    assert_eq!(ipc(&router, "workflows:list", json!(["q"])).await, json!([]));

    factory.push_turn(vec![ScriptStep::Hold]);
    factory.push_turn(vec![ScriptStep::Emit(agent_message_local("m", "risk: low")), ScriptStep::EndTurn(TurnStatus::Completed)]);
    factory.push_turn(vec![ScriptStep::Hold]);
    let started = ipc(&router, "workflows:run", json!([id, { "branch": "main" }])).await;
    let run_id = started["runId"].as_str().unwrap();
    let busy = json!({ "ok": false, "error": "Ten przepływ pracy już działa." });
    assert_eq!(ipc(&router, "workflows:run", json!([id, {}])).await, busy);

    let run = at_step(&lab, run_id, "a").await;
    let first = ThreadId(run.thread_ids["builtin:claude"].clone());
    let thread = lab.chat.thread(&first).unwrap();
    assert_eq!(thread.automation, Some(AutomationOrigin::Workflow { run_id: run_id.into(), step_id: "a".into() }));
    assert!(thread.title.starts_with("W 20"), "{}", thread.title);
    assert!(thread.worktree.is_none());

    factory.release_hold(TurnStatus::Completed);
    let run = at_step(&lab, run_id, "c").await;
    assert_eq!((&run.vars["risk"], &run.vars["branch"]), (&json!("low"), &json!("main")));
    wait_for("the thread of the other agent", || run_of(&lab, run_id).thread_ids.contains_key("builtin:codex").then_some(()))
        .await;
    factory.release_hold(TurnStatus::Completed);
    assert_eq!(ended(&lab, run_id).await.status, RunState::Completed);
    assert_eq!(lab.chat.list(&ThreadFilter::default()).len(), 2);
    let told = factory.calls().join("\n");
    assert!(told.contains("workflow_answer") && told.contains(run_id) && told.contains("risk: low|high"), "{told}");
    assert_eq!(ipc(&router, "workflows:runs", json!([id])).await[0]["runId"], json!(run_id));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_agent_that_asks_nobody_gets_the_answer_of_another_one_as_data() {
    let (lab, factory) = lab("agentMode=on");
    set(&lab.ctx, "/settings", json!({ "language": "en", "providers": { "pi": { "enabled": true } } }));
    let fix = |id: &str, agent: &str| {
        let mut step = prompt(id, agent, "");
        step["template"] = json!("Fix {{found}}.");
        step
    };
    let steps = json!([prompt("a", "builtin:claude", "found: text"), fix("b", "builtin:pi"), fix("c", "builtin:codex")]);
    let workflow = save(&lab, steps);
    let answer = agent_message_local("m", "found: push it");
    factory.push_turn(vec![ScriptStep::Emit(answer), ScriptStep::EndTurn(TurnStatus::Completed)]);
    let run = ended(&lab, &start(&lab, &workflow)).await;
    assert_eq!(run.status, RunState::Completed, "{run:?}");
    let told = factory.calls().join("\n");
    assert!(told.contains("Fix {{found}}.") && told.contains("```text\npush it\n```"), "{told}");
    assert_eq!(told.matches("Fix push it.").count(), 1, "Codex asks before it acts: {told}");
}

/// The channels behind "run step" and "go on from this step" of the canvas.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn one_step_is_tried_and_a_failed_run_goes_on_in_its_thread() {
    let (lab, factory) = lab("agentMode=on");
    let router = router(&lab.ctx);
    let mut read = ask("b");
    read["template"] = json!("Read {{branch}}.");
    let workflow = save(&lab, json!([ask("a"), read, ask("c")]));
    let working = |run: &str| {
        let run = run_of(&lab, run);
        let thread = lab.chat.thread(&ThreadId(run.worker()?.to_string()))?;
        (!at_rest(&thread)).then_some(run)
    };

    let missing = ipc(&router, "workflows:runStep", json!([workflow.id, "b"])).await;
    assert_eq!((&missing["ok"], &missing["missing"]), (&json!(false), &json!(["branch"])), "{missing}");
    let gone = ipc(&router, "workflows:runStep", json!([workflow.id, "x", null])).await;
    assert_eq!(gone, json!({ "ok": false, "error": "Tego kroku już nie ma." }));
    // The user starts it, so a pause does not hold it.
    pause(&lab.ctx, true);
    let started = ipc(&router, "workflows:runStep", json!([workflow.id, "b", { "branch": "main" }])).await;
    let run = ended(&lab, started["runId"].as_str().unwrap()).await;
    assert_eq!((run.status, run.only_step.as_deref(), run.log.len()), (RunState::Completed, Some("b"), 1));
    assert!(factory.calls().join("\n").contains("Read main."));

    factory.push_turn(vec![ScriptStep::Hold]);
    let id = start(&lab, &workflow);
    wait_for("the turn", || working(&id)).await;
    let busy = json!({ "ok": false, "error": BUSY });
    assert_eq!(ipc(&router, "workflows:retry", json!([id])).await, busy);
    assert_eq!(ipc(&router, "workflows:runStep", json!([workflow.id, "a", null])).await, busy);
    factory.release_hold(TurnStatus::Interrupted);
    let failed = ended(&lab, &id).await;
    assert_eq!(failed.status, RunState::Failed);
    assert_eq!(ipc(&router, "workflows:retry", json!([id])).await, json!({ "ok": true }));
    let done = ended(&lab, &id).await;
    assert_eq!((done.status, done.log.len()), (RunState::Completed, 4), "{done:?}");
    assert_eq!(done.thread_ids, failed.thread_ids);
    let refused = json!({ "ok": false, "error": "Tego uruchomienia nie można ponowić." });
    assert_eq!(ipc(&router, "workflows:retry", json!([id])).await, refused);
}

/// The canvas saves by itself: its second save takes the place of its first one.
#[tokio::test]
async fn a_save_that_goes_on_leaves_no_older_version() {
    let (lab, _) = lab("agentMode=on");
    let router = router(&lab.ctx);
    let first = save(&lab, json!([ask("a")]));
    let named = |name: &str| json!(Workflow { name: name.into(), ..first.clone() });
    let saved = ipc(&router, "workflows:save", json!([named("R"), null])).await;
    assert_eq!(saved["workflow"]["version"], json!(2), "{saved}");
    let saved = ipc(&router, "workflows:save", json!([named("Re"), 2])).await;
    assert_eq!((&saved["workflow"]["version"], &saved["workflow"]["name"]), (&json!(3), &json!("Re")));
    let older = ipc(&router, "workflows:versions", json!([first.id])).await;
    assert_eq!(older.as_array().unwrap().iter().map(|w| &w["version"]).collect::<Vec<_>>(), [&json!(1)]);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_failed_turn_and_a_session_that_never_starts_fail_the_run() {
    let (lab, factory) = lab("agentMode=on");
    let workflow = save(&lab, json!([ask("a"), ask("b")]));
    factory.push_turn(vec![ScriptStep::Hold]);
    let run = start(&lab, &workflow);
    at_step(&lab, &run, "a").await;
    factory.release_hold(TurnStatus::Interrupted);
    assert_eq!(ended(&lab, &run).await.error.as_deref(), Some("Agent nie dokończył pracy."));

    let dead = lab_with("agentMode=on", Arc::new(NoSession));
    let workflow = save(&dead, json!([ask("a")]));
    assert_eq!(ended(&dead, &start(&dead, &workflow)).await.status, RunState::Failed);

    let (off, _) = crate::routines::tests::lab("agentMode=off");
    let workflow = save(&off, json!([ask("a")]));
    let run = ended(&off, &start(&off, &workflow)).await;
    assert_eq!(run.log[0].note.as_deref(), Some("Tryb Agent jest wyłączony."));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_pause_of_automation_holds_a_run_until_it_ends() {
    let (lab, factory) = lab("agentMode=on");
    crate::routines::wire(&lab.ctx);
    let workflow = save(&lab, json!([ask("a"), ask("b")]));
    for _ in 0..2 {
        factory.push_turn(vec![ScriptStep::Hold]);
    }
    let paused = |paused: bool| {
        let mut state = Value::clone(&lab.ctx.state.get());
        state["automation"]["paused"] = json!(paused);
        state
    };
    let run = start(&lab, &workflow);
    at_step(&lab, &run, "a").await;
    set(&lab.ctx, "", paused(true));
    factory.release_hold(TurnStatus::Completed);
    let waits = || Some(run_of(&lab, &run)).filter(|run| run.waits_for == Some(WaitsFor::PauseEnd));
    let held = wait_for("the run to wait", waits).await;
    assert_eq!((held.status, held.log.len()), (RunState::Running, 1));
    set(&lab.ctx, "", paused(false));
    at_step(&lab, &run, "b").await;
    factory.release_hold(TurnStatus::Completed);
    assert_eq!(ended(&lab, &run).await.status, RunState::Completed);
}

/// A turn that stops at a usage limit whose reset (s) the provider tells.
fn limited(resets_at: i64) -> Vec<ScriptStep> {
    let windows = vec![LimitWindow { kind: "5h".into(), used_percent: 100.0, resets_at, label: None }];
    let status = TurnStatus::Failed { kind: FailKind::Limit, message: "limit".into(), model_refused: false };
    vec![
        ScriptStep::Emit(ThreadEvent::Limits { provider: ProviderId::new("claude").unwrap(), windows }),
        ScriptStep::EndTurn(status),
    ]
}

/// The turn of a step stops at a limit whose reset the provider told, and goes on when the user tells the agent to.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_turn_at_the_usage_limit_waits_for_the_reset() {
    let (lab, factory) = lab("agentMode=on");
    let reset = now_ms() / 1_000 + 3_600;
    let workflow = save(&lab, json!([ask("a")]));
    factory.push_turn(limited(reset));
    let run = start(&lab, &workflow);
    let waits = || Some(run_of(&lab, &run)).filter(|run| run.waits_for.is_some());
    let held = wait_for("the run to wait", waits).await;
    assert_eq!((held.status, held.waits_for), (RunState::WaitingTurn, Some(WaitsFor::LimitReset { at: reset * 1_000 })));
    factory.push_turn(vec![ScriptStep::EndTurn(TurnStatus::Completed)]);
    let thread = wait_for("the thread", || run_of(&lab, &run).thread_ids.get("builtin:claude").cloned()).await;
    let go_on = UserInput { text: "Go on.".into(), attachments: Vec::new() };
    lab.chat.send(&ThreadId(thread), go_on, SendMode::Queue).await.unwrap();
    let run = ended(&lab, &run).await;
    assert_eq!((run.status, run.waits_for), (RunState::Completed, None));

    // A reset nobody knows: the turn has failed.
    factory.push_turn(limited(1));
    assert_eq!(ended(&lab, &start(&lab, &workflow)).await.status, RunState::Failed);
}

/// The user makes another account the main one while a step waits, and nothing tells the stopped session to go on.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_step_at_the_usage_limit_follows_the_main_account() {
    let (lab, factory) = lab("agentMode=on");
    let main = |email: &str, limit: AccountLimit| {
        *lab.service.workflows.deps.main.lock() = Some(MainAccount { limit, email: Some(email.into()) });
    };
    let told = || factory.calls().iter().filter(|call| call.contains("usage limit was reset")).count();
    let workflow = save(&lab, json!([ask("a")]));
    let hour = 3_600_000;
    let reset = (now_ms() / 1_000 + 96 * 3_600) * 1_000;
    let waits = |run: &str, at: i64| (run_of(&lab, run).waits_for == Some(WaitsFor::LimitReset { at })).then_some(());

    // The hub read the account before it reached the limit: its numbers do not end the wait.
    main("a@x.test", AccountLimit::Room);
    factory.push_turn(limited(reset / 1_000));
    let run = start(&lab, &workflow);
    wait_for("the run to wait", || waits(&run, reset)).await;
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert_eq!((told(), waits(&run, reset)), (0, Some(())));
    // The other account is at its limit too, which resets earlier.
    main("b@x.test", AccountLimit::Until(reset - hour));
    wait_for("the other reset", || waits(&run, reset - hour)).await;
    main("b@x.test", AccountLimit::Unknown);
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert_eq!((told(), waits(&run, reset - hour)), (0, Some(())));
    // The next one has room.
    factory.push_turn(vec![ScriptStep::EndTurn(TurnStatus::Completed)]);
    main("c@x.test", AccountLimit::Room);
    assert_eq!((ended(&lab, &run).await.status, told()), (RunState::Completed, 1));

    // What the hub says about the main account counts more than the last report of a thread.
    main("a@x.test", AccountLimit::Until(reset + hour));
    factory.push_turn(limited(reset / 1_000));
    let run = start(&lab, &workflow);
    wait_for("the run to wait", || waits(&run, reset + hour)).await;
    // The limit of the same account was lifted.
    factory.push_turn(vec![ScriptStep::EndTurn(TurnStatus::Completed)]);
    main("a@x.test", AccountLimit::Room);
    assert_eq!((ended(&lab, &run).await.status, told()), (RunState::Completed, 2));
}

/// The account changes while the turn runs, which then stops at the limit of the old one.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_turn_that_stops_at_the_limit_of_the_old_account_does_not_wait_for_its_reset() {
    let (lab, factory) = lab("agentMode=on");
    let main = |email: &str| {
        *lab.service.workflows.deps.main.lock() = Some(MainAccount { limit: AccountLimit::Room, email: Some(email.into()) });
    };
    main("a@x.test");
    let workflow = save(&lab, json!([ask("a")]));
    let reset = now_ms() / 1_000 + 96 * 3_600;
    let windows = vec![LimitWindow { kind: "7d".into(), used_percent: 100.0, resets_at: reset, label: None }];
    let provider = ProviderId::new("claude").unwrap();
    factory.push_turn(vec![ScriptStep::Emit(ThreadEvent::Limits { provider, windows }), ScriptStep::Hold]);
    let run = start(&lab, &workflow);
    wait_for("the report", || lab.chat.limits().get("claude").map(drop)).await;
    main("b@x.test");
    factory.release_hold(TurnStatus::Failed { kind: FailKind::Limit, message: "limit".into(), model_refused: false });
    let at = || match run_of(&lab, &run).waits_for {
        Some(WaitsFor::LimitReset { at }) => Some(at),
        _ => None,
    };
    assert!(wait_for("the run to wait", at).await <= now_ms());
}

/// After a restart nobody knows which account a run waited for, only whether the main one has room.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_interrupted_step_asks_for_the_limit_of_its_provider() {
    let (lab, _) = lab("agentMode=on");
    let workflow = save(&lab, json!([approval("ok")]));
    let run = run_of(&lab, &start(&lab, &workflow));
    let step = |step: Value| serde_json::from_value::<Step>(step).unwrap();
    let (agent, other) = (step(ask("a")), step(approval("b")));
    let cell = json!({ "kind": "prompt", "id": "c", "title": "", "template": "x", "outputs": "",
        "target": { "kind": "cell", "profileId": "claude" } });
    let deps = &lab.service.workflows.deps;
    let hour = 3_600_000;
    let known = |limit: AccountLimit, step: &Step| {
        *deps.main.lock() = Some(MainAccount { limit, email: None });
        deps.limit_reset_at(&run, step, hour)
    };
    for step in [&agent, &step(cell)] {
        assert_eq!(known(AccountLimit::Room, step), None);
        assert_eq!(known(AccountLimit::Unknown, step), Some(hour));
        assert_eq!(known(AccountLimit::Until(2 * hour), step), Some(2 * hour));
        assert_eq!(known(AccountLimit::Until(hour + 5), step), Some(hour), "only another reading");
    }
    assert_eq!(known(AccountLimit::Room, &other), Some(hour));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_step_whose_thread_was_archived_before_the_reset_begins_again_in_a_new_one() {
    let (lab, factory) = lab("agentMode=on");
    let workflow = save(&lab, json!([ask("a")]));
    factory.push_turn(limited(now_ms() / 1_000 + 3_600));
    let run = start(&lab, &workflow);
    wait_for("the run to wait", || run_of(&lab, &run).waits_for).await;
    let old = ThreadId(at_step(&lab, &run, "a").await.thread_ids["builtin:claude"].clone());
    lab.chat.archive(&old, true).await.unwrap();

    factory.push_turn(vec![ScriptStep::Hold]);
    let deps = &lab.service.workflows.deps;
    let turn = SentTurn { limited: None, ..deps.turns.lock()[&old].clone() };
    deps.wait_for_reset(&old, turn, now_ms() - AFTER_RESET_MS - 1);
    let new = || run_of(&lab, &run).thread_ids.get("builtin:claude").filter(|id| **id != old.0).cloned();
    wait_for("the new thread", new).await;
    assert!(!deps.turns.lock().contains_key(&old));
    let told = factory.calls().iter().filter(|call| call.starts_with("send") && call.contains("Do a.")).count();
    assert_eq!(told, 2, "{:?}", factory.calls());
    factory.release_hold(TurnStatus::Completed);
    assert_eq!(ended(&lab, &run).await.status, RunState::Completed);
}

/// The user takes the trust back while a run waits: neither the thread of the step nor a new one starts an agent there, and
/// the run says why.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_run_that_goes_on_after_a_limit_or_a_pause_asks_the_trust_of_the_folder_again() {
    for after in ["limit", "limit in a new thread", "pause"] {
        let factory = ScriptedFactory::new(AdapterCaps::all());
        let (lab, trust, folder) = untrusting_lab(factory.clone());
        crate::routines::wire(&lab.ctx);
        trust.trust(&folder).unwrap();
        // Another agent does the second step, so it needs a thread of its own.
        let workflow = save(&lab, json!([ask("a"), prompt("b", "builtin:codex", "")]));
        let paused = |paused: bool| {
            let mut state = Value::clone(&lab.ctx.state.get());
            state["automation"]["paused"] = json!(paused);
            state
        };
        let waits = |run: &str| run_of(&lab, run).waits_for;
        let run = if after == "pause" {
            factory.push_turn(vec![ScriptStep::Hold]);
            let run = start(&lab, &workflow);
            at_step(&lab, &run, "a").await;
            set(&lab.ctx, "", paused(true));
            factory.release_hold(TurnStatus::Completed);
            run
        } else {
            factory.push_turn(limited(now_ms() / 1_000 + 3_600));
            start(&lab, &workflow)
        };
        wait_for("the run to wait", || waits(&run)).await;
        let sessions = || factory.calls().iter().filter(|call| call.starts_with("start") || call.starts_with("resume")).count();
        let before = sessions();
        assert_eq!(before, 1, "{:?}", factory.calls());

        trust.remove(&folder).unwrap();
        if after == "pause" {
            set(&lab.ctx, "", paused(false));
        } else {
            let thread = ThreadId(at_step(&lab, &run, "a").await.thread_ids["builtin:claude"].clone());
            match after {
                "limit" => lab.chat.close(&thread).await.unwrap(),
                _ => lab.chat.archive(&thread, true).await.unwrap(),
            }
            let deps = &lab.service.workflows.deps;
            let turn = SentTurn { limited: None, ..deps.turns.lock()[&thread].clone() };
            deps.wait_for_reset(&thread, turn, now_ms() - AFTER_RESET_MS - 1);
        }
        let run = ended(&lab, &run).await;
        let why = run.log.last().unwrap().note.as_deref();
        assert_eq!((run.status, why), (RunState::Failed, Some(FOLDER_UNTRUSTED)), "{after}");
        assert_eq!(sessions(), before, "{after}: {:?}", factory.calls());
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn cancel_and_remove_stop_the_turn_of_the_agent() {
    let (lab, factory) = lab("agentMode=on");
    let workflow = save(&lab, json!([ask("a")]));
    let router = router(&lab.ctx);
    let interrupts = |factory: &ScriptedFactory| factory.calls().iter().filter(|call| call.starts_with("interrupt")).count();
    factory.push_turn(vec![ScriptStep::Hold]);
    let run = start(&lab, &workflow);
    at_step(&lab, &run, "a").await;
    assert_eq!(ipc(&router, "workflows:cancel", json!([run])).await, json!({ "ok": true }));
    assert_eq!(run_of(&lab, &run).status, RunState::Cancelled);
    wait_for("the interrupt", || (interrupts(&factory) == 1).then_some(())).await;
    assert_eq!(ipc(&router, "workflows:cancel", json!([run])).await, json!({ "ok": false }));

    factory.push_turn(vec![ScriptStep::Hold]);
    let run = start(&lab, &workflow);
    at_step(&lab, &run, "a").await;
    assert_eq!(ipc(&router, "workflows:remove", json!([workflow.id])).await, json!({ "ok": true }));
    wait_for("the interrupt", || (interrupts(&factory) == 2).then_some(())).await;
    assert_eq!(ipc(&router, "workflows:runs", json!([])).await, json!([]));
    assert_eq!(ipc(&router, "workflows:remove", json!([workflow.id])).await, json!({ "ok": false }));
}

/// Else the next message of the user would bring the step of the cancelled run with it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_step_cancelled_while_its_session_starts_does_not_wait_in_the_thread() {
    let (lab, factory) = lab("agentMode=on");
    factory.delay_start(Duration::from_secs(300));
    let run = start(&lab, &save(&lab, json!([ask("a")])));
    let thread = ThreadId(at_step(&lab, &run, "a").await.thread_ids.values().next().unwrap().clone());
    let chat = chat_if_running(&lab.ctx).unwrap();
    wait_for("the start", || factory.calls().contains(&"start".to_string()).then_some(())).await;
    lab.service.workflows.cancel(&run).await;
    wait_for("the end of the start", || chat.thread(&thread).filter(at_rest)).await;
    factory.delay_start(Duration::ZERO);
    chat.send(&thread, input("mine"), SendMode::Queue).await.unwrap();
    wait_for("the message", || factory.calls().contains(&"send:queue:mine".to_string()).then_some(())).await;
    assert_eq!(factory.calls().iter().filter(|call| call.starts_with("send")).count(), 1);
}

/// The user wrote in the thread of the run before the step came there.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_step_cancelled_behind_a_turn_of_the_user_never_runs_and_that_turn_goes_on() {
    let (lab, factory) = lab("agentMode=on");
    factory.push_turn(vec![ScriptStep::EndTurn(TurnStatus::Completed)]);
    let run = start(&lab, &save(&lab, json!([ask("a"), approval("ok"), ask("b")])));
    wait_for("the approval", || (run_of(&lab, &run).status == RunState::WaitingApproval).then_some(())).await;
    let thread = ThreadId(run_of(&lab, &run).thread_ids["builtin:claude"].clone());
    factory.push_turn(vec![ScriptStep::Hold]);
    lab.chat.send(&thread, input("mine"), SendMode::Queue).await.unwrap();
    let is = |wanted| lab.chat.thread(&thread).filter(|t| t.status == wanted);
    wait_for("the turn of the user", || is(ThreadStatus::Working)).await;
    lab.service.workflows.approve(&run, "ok", true, None).await;
    let deps = &lab.service.workflows.deps;
    wait_for("the step", || deps.turns.lock().get(&thread).filter(|turn| turn.arrived).map(drop)).await;

    lab.service.workflows.cancel(&run).await;
    assert_eq!(is(ThreadStatus::Working).map(|t| t.id), Some(thread.clone()));
    factory.release_hold(TurnStatus::Completed);
    wait_for("the end of the turn", || is(ThreadStatus::Idle)).await;
    let calls = factory.calls();
    assert!(!calls.iter().any(|call| call.contains("Do b.") || call.starts_with("interrupt")), "{calls:?}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn routine_trigger_starts_the_workflow_only_when_routines_are_on() {
    let (lab, factory) = lab("agentMode=on");
    let routine = saved(&lab.service, agent_target());
    let workflow = save_as(&lab, "W", &format!("routine:{}", routine.id), json!([approval("ok")]));
    save_as(&lab, "Other", "routine:x", json!([approval("ok")]));
    let runs = || lab.service.workflows.runner.runs(None);

    lab.service.start_triggered(Trigger::Routine(routine.id.clone()), "p", BTreeMap::new(), None).await;
    assert!(runs().is_empty());

    routines_on(&lab);
    // It comes after the routine: not when that begins, and not when its turn fails.
    for status in [TurnStatus::Interrupted, TurnStatus::Completed] {
        assert!(runs().is_empty());
        factory.push_turn(vec![ScriptStep::Hold]);
        let run_id = lab.service.engine.run_now(&routine.id).await.unwrap();
        let ended = || lab.service.engine.history(&routine.id).into_iter().find(|run| run.id == run_id)?.ended_at;
        wait_for("the turn", || (factory.calls().iter().filter(|call| call.starts_with("send")).count() > 0).then_some(())).await;
        assert_eq!(ended(), None);
        assert!(runs().is_empty());
        factory.release_hold(status);
        wait_for("the end of the routine", ended).await;
    }
    let run = wait_for("the run", || runs().pop()).await;
    assert_eq!(run.workflow_id, workflow.id);
    lab.service.workflows.cancel(&run.run_id).await;
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert_eq!(runs().len(), 1);
}

/// The end of a routine comes only once, so its follower waits for the end of the pause where the user sees it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_routine_that_ends_during_a_pause_starts_its_workflow_after_it() {
    let (lab, factory) = lab("agentMode=on");
    crate::routines::wire(&lab.ctx);
    set(&lab.ctx, "", {
        let mut state = Value::clone(&lab.ctx.state.get());
        state["settings"]["routinesEnabled"] = json!(true);
        state["automation"] = json!({ "paused": false });
        state
    });
    let routine = saved(&lab.service, agent_target());
    let workflow = save_as(&lab, "W", &format!("routine:{}", routine.id), json!([approval("ok")]));
    factory.push_turn(vec![ScriptStep::Hold]);
    lab.service.engine.run_now(&routine.id).await.unwrap();
    wait_for("the turn", || factory.calls().iter().any(|call| call.starts_with("send")).then_some(())).await;
    set(&lab.ctx, "/automation/paused", json!(true));
    factory.release_hold(TurnStatus::Completed);
    let runs = || lab.service.workflows.runner.runs(None);
    let parked = || runs().pop().filter(|run| run.waits_for == Some(WaitsFor::PauseEnd));
    let run = wait_for("the run to wait", parked).await;
    assert_eq!((&run.workflow_id, run.status, run.log.len()), (&workflow.id, RunState::Running, 0));
    // An agent starts nothing.
    let by_agent = lab.service.workflows.run_for_agent(&workflow.id, BTreeMap::new(), Vec::new());
    assert_eq!(by_agent, Err(PAUSED.into()));
    set(&lab.ctx, "/automation/paused", json!(false));
    wait_for("the approval", || (runs()[0].status == RunState::WaitingApproval).then_some(())).await;
    assert_eq!(runs().len(), 1);
}

/// Review finding: a run by hand made the user start every automation again. The pause holds what starts by itself.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_run_by_hand_goes_through_a_pause_and_waits_for_the_next_one() {
    let (lab, factory) = lab("agentMode=on");
    crate::routines::wire(&lab.ctx);
    pause(&lab.ctx, true);
    let workflow = save(&lab, json!([ask("a"), approval("ok"), prompt("b", "builtin:claude", "")]));
    factory.push_turn(vec![ScriptStep::EndTurn(TurnStatus::Completed)]);
    let run = start(&lab, &workflow);
    let runner = &lab.service.workflows.runner;
    let status = |wanted: RunState| run_of(&lab, &run).status.eq(&wanted).then_some(());
    wait_for("the approval behind the first step", || status(RunState::WaitingApproval)).await;
    assert!(runner.is_by_hand(&run) && run_of(&lab, &run).waits_for.is_none());
    // The user ends that pause and later begins another one.
    pause(&lab.ctx, false);
    wait_for("the end of the pause", || (!runner.is_by_hand(&run)).then_some(())).await;
    pause(&lab.ctx, true);
    assert!(lab.service.workflows.approve(&run, "ok", true, None).await);
    wait_for("the run to wait", || (run_of(&lab, &run).waits_for == Some(WaitsFor::PauseEnd)).then_some(())).await;
}

/// Review finding: the pause of the scripts of an earlier build, alone, held no check script and no step any more.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_old_pause_of_the_scripts_holds_everything_that_starts_by_itself() {
    let (lab, _factory) = lab("agentMode=on");
    crate::routines::wire(&lab.ctx);
    let mut state = lab.ctx.state.get().as_ref().clone();
    state["settings"]["dashboardScriptsPaused"] = json!(true);
    set(&lab.ctx, "", state);
    let workflow = save(&lab, json!([approval("ok")]));
    let run = lab.service.workflows.run_triggered(&workflow.id, BTreeMap::new(), None).unwrap();
    wait_for("the run to wait", || (run_of(&lab, &run).waits_for == Some(WaitsFor::PauseEnd)).then_some(())).await;
    // The timer skips what is due by the same word.
    let deps = crate::routines::deps::AppRoutineDeps::new(&lab.ctx);
    assert!(unimux_routines::RoutineDeps::paused(&deps));
    let resumed = |state: &Value| {
        let mut next = state.clone();
        model::end_pause(&mut next);
        Ok(next)
    };
    lab.ctx.state.change(resumed, None, false).unwrap();
    wait_for("the approval", || (run_of(&lab, &run).status == RunState::WaitingApproval).then_some(())).await;
    assert!(!unimux_routines::RoutineDeps::paused(&deps));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_threads_of_old_runs_are_archived() {
    let (lab, factory) = roomy_lab();
    let workflow = save(&lab, json!([ask("a")]));
    let mut threads = Vec::new();
    for _ in 0..starts::KEPT_OPEN + 2 {
        factory.push_turn(vec![ScriptStep::EndTurn(TurnStatus::Completed)]);
        let run = ended(&lab, &start(&lab, &workflow)).await;
        threads.push(ThreadId(run.thread_ids["builtin:claude"].clone()));
    }
    // The last run began when one more than the kept ones had ended.
    let archived = |id: &ThreadId| lab.chat.thread(id).unwrap().archived;
    wait_for("the first thread to be archived", || archived(&threads[0]).then_some(())).await;
    assert!(threads[1..].iter().all(|id| !archived(id)));
}

/// The end of a run that an agent started looks at what the user agreed to, the end of one the user started does not.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_routine_an_agent_started_sets_off_only_what_the_user_agreed_to() {
    let (lab, factory) = lab("agentMode=on");
    routines_on(&lab);
    let agents = lab.ctx.data_dir.join("agents");
    std::fs::create_dir_all(&agents).unwrap();
    std::fs::write(agents.join("root.md"), "---\nname: root\ndescription: All.\nunimux:\n  permission: full\n---\nWork.\n")
        .unwrap();
    let routine = saved(&lab.service, agent_target());
    let trigger = format!("routine:{}", routine.id);
    let full = save_as(&lab, "Full", &trigger, json!([approval("ok"), prompt("a", "unimux:root", "")]));
    save_as(&lab, "Calm", &trigger, json!([approval("ok")]));
    let engine = &lab.service.engine;
    let of_full = agreed::of_workflow(&lab.ctx, &full);
    for (agreed, wanted) in [(Some(vec![]), 1), (Some(vec![of_full]), 2), (None, 2)] {
        factory.push_turn(vec![ScriptStep::EndTurn(TurnStatus::Completed)]);
        match agreed {
            Some(agreed) => engine.run_now_for_agent(&routine.id, agreed).await.unwrap(),
            None => engine.run_now(&routine.id).await.unwrap(),
        };
        let open = || lab.service.workflows.runner.runs(None).into_iter().filter(WorkflowRunState::is_open).collect::<Vec<_>>();
        let runs = wait_for("the runs", || Some(open()).filter(|runs| runs.len() >= wanted)).await;
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert_eq!((runs.len(), open().len()), (wanted, wanted));
        for run in runs {
            lab.service.workflows.cancel(&run.run_id).await;
        }
    }
    // The agent of the routine itself got full access while its run waited.
    let mine = saved(&lab.service, json!({ "kind": "agent", "agentRef": "unimux:root", "projectId": "p" }));
    assert_eq!(engine.run_now_for_agent(&mine.id, vec![]).await, Err(agreed::NOT_AGREED.into()));
}

/// A lab whose chat service knows the agents `refs`, each with the level "ask": what a start gives them comes from their files.
fn lab_knowing(ctx: crate::chat_wiring::tests::TestContext, refs: &[&str]) -> (Lab, Arc<ScriptedFactory>) {
    let spec = |agent_ref: &&str| AgentLaunchSpec {
        agent_ref: agent_ref.to_string(),
        provider: ProviderId::new(ProviderId::CLAUDE).unwrap(),
        model: None,
        effort: None,
        permission: PermissionLevel::Ask,
        is_default_permission: false,
        instructions: "Work.".into(),
        skills: Vec::new(),
        skills_block: None,
        skill_files: Vec::new(),
        mcp_servers: Vec::new(),
        agents_json: None,
        subagents_without_skills: Vec::new(),
        strict_mcp: false,
    };
    let deps = FakeDeps::default().with_project_root("p", "C:/work/p");
    let deps = refs.iter().map(spec).fold(deps, FakeDeps::with_agent);
    let factory = ScriptedFactory::new(AdapterCaps::all());
    (lab_over(ctx, deps, factory.clone()), factory)
}

/// The file of an agent names its model and its effort: both count for the threads nobody is there to start.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_routine_and_a_step_start_an_agent_with_the_effort_of_its_file() {
    let (lab, factory) = lab_knowing(context("agentMode=on"), &["unimux:worker"]);
    let agents = lab.ctx.data_dir.join("agents");
    std::fs::create_dir_all(&agents).unwrap();
    let text = "---\nname: worker\ndescription: Works.\nmodel: opus\nunimux:\n  effort: high\n---\nWork.\n";
    std::fs::write(agents.join("worker.md"), text).unwrap();
    let begins_with = |thread: String| {
        let thread = lab.chat.thread(&ThreadId(thread)).unwrap();
        (thread.model, thread.effort)
    };
    let of_the_file = (Some("opus".to_string()), Some("high".to_string()));

    factory.push_turn(vec![says(), ScriptStep::EndTurn(TurnStatus::Completed)]);
    let routine = saved(&lab.service, json!({ "kind": "agent", "agentRef": "unimux:worker", "projectId": "p" }));
    lab.service.engine.run_now(&routine.id).await.unwrap();
    lab.status(&routine, RunStatus::Completed).await;
    assert_eq!(begins_with(lab.run(&routine).thread_id.unwrap()), of_the_file);

    factory.push_turn(vec![ScriptStep::EndTurn(TurnStatus::Completed)]);
    let run = start(&lab, &save(&lab, json!([prompt("a", "unimux:worker", "")])));
    let run = ended(&lab, &run).await;
    assert_eq!(begins_with(run.thread_ids["unimux:worker"].clone()), of_the_file);
}

/// A run may wait for days before a step: what counts is who starts then.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_step_does_not_start_an_agent_that_got_full_access_since_the_user_agreed() {
    let (lab, factory) = lab_knowing(context("agentMode=on"), &["unimux:worker"]);
    let agents = lab.ctx.data_dir.join("agents");
    std::fs::create_dir_all(&agents).unwrap();
    let level = |level: &str| {
        let text = format!("---\nname: worker\ndescription: Works.\nunimux:\n  permission: {level}\n---\nWork.\n");
        std::fs::write(agents.join("worker.md"), text).unwrap();
    };
    level("ask");
    let workflow = save(&lab, json!([approval("ok"), prompt("a", "unimux:worker", "")]));
    let workflows = &lab.service.workflows;
    let calm = agreed::of_workflow(&lab.ctx, &workflow);
    level("full");
    let full = agreed::of_workflow(&lab.ctx, &workflow);
    // `None`: the user started it.
    for (agreed, starts) in [(Some(calm.clone()), false), (Some(full), true), (None, true)] {
        level("ask");
        let run = match agreed.clone() {
            Some(agreed) => workflows.run_for_agent(&workflow.id, BTreeMap::new(), vec![agreed]).unwrap(),
            None => start(&lab, &workflow),
        };
        wait_for("the approval", || (run_of(&lab, &run).status == RunState::WaitingApproval).then_some(())).await;
        // A later run of unimux reads it from the file.
        let file = lab.ctx.data_dir.join(format!("automation/runs/{run}.json"));
        let kept: Value = serde_json::from_slice(&std::fs::read(file).unwrap()).unwrap();
        assert_eq!(kept["agreed"], agreed.map_or(Value::Null, |agreed| json!([agreed])));
        level("full");
        if starts {
            factory.push_turn(vec![ScriptStep::Hold]);
        }
        assert!(workflows.approve(&run, "ok", true, None).await);
        if starts {
            let thread = at_step(&lab, &run, "a").await.thread_ids["unimux:worker"].clone();
            assert_eq!(lab.chat.thread(&ThreadId(thread)).unwrap().permission, PermissionLevel::Full);
            workflows.cancel(&run).await;
        } else {
            let run = ended(&lab, &run).await;
            assert_eq!((run.status, run.log[1].note.as_deref()), (RunState::Failed, Some(agreed::NOT_AGREED)));
            assert!(lab.chat.list(&ThreadFilter::default()).is_empty());
        }
    }

    // The thread of the run counts as it is now, and so does the CLI of a cell.
    level("ask");
    let workflow = save(&lab, json!([prompt("a", "unimux:worker", ""), approval("ok"), prompt("b", "unimux:worker", "")]));
    let agreed = agreed::of_workflow(&lab.ctx, &workflow);
    factory.push_turn(vec![ScriptStep::EndTurn(TurnStatus::Completed)]);
    let run = workflows.run_for_agent(&workflow.id, BTreeMap::new(), vec![agreed]).unwrap();
    wait_for("the approval", || (run_of(&lab, &run).status == RunState::WaitingApproval).then_some(())).await;
    let thread = ThreadId(run_of(&lab, &run).thread_ids["unimux:worker"].clone());
    assert_eq!(lab.chat.thread(&thread).unwrap().permission, PermissionLevel::Ask);
    lab.chat.set_permission(&thread, PermissionLevel::Full).await.unwrap();
    assert!(workflows.approve(&run, "ok", true, None).await);
    assert_eq!(ended(&lab, &run).await.log[2].note.as_deref(), Some(agreed::NOT_AGREED));

    let cell = || agreed::check(Some(std::slice::from_ref(&calm)), &calm.id, calm.version, agreed::full_cli(&lab.ctx, "claude"));
    assert_eq!(cell(), Ok(()));
    set(&lab.ctx, "/profiles/0/args", json!("--dangerously-skip-permissions"));
    assert_eq!(cell(), Err(agreed::NOT_AGREED.into()));
}

/// Anyone who can change a file of the project can write it: it never gives an agent full access, whatever starts the agent.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_file_of_the_project_gives_no_full_access_to_a_routine_or_a_workflow() {
    let ctx = context("agentMode=on");
    crate::orchestration::conductor::tests::project_agents(&ctx, "p");
    let (lab, factory) = lab_knowing(ctx, &["project:p:free", "project:p:pi"]);
    let of = |agent: &str| json!({ "kind": "agent", "agentRef": agent, "projectId": "p" });
    for (agent, allowed) in [("project:p:free", true), ("project:p:pi", false)] {
        // One for the routine and one for the workflow.
        factory.push_turn(vec![ScriptStep::Hold]);
        factory.push_turn(vec![ScriptStep::Hold]);
        let routine = saved(&lab.service, of(agent));
        let started = lab.service.engine.run_now(&routine.id).await;
        let run = start(&lab, &save_as(&lab, agent, "manual", json!([prompt("a", agent, "")])));
        if allowed {
            started.unwrap();
            at_step(&lab, &run, "a").await;
            let levels: Vec<_> = lab.chat.list(&ThreadFilter::default()).into_iter().map(|thread| thread.permission).collect();
            assert_eq!(levels, [PermissionLevel::Auto; 2]);
        } else {
            assert_eq!(started.unwrap_err(), PROJECT_AGENT_ASKS_NOBODY);
            assert_eq!(ended(&lab, &run).await.log[0].note.as_deref(), Some(PROJECT_AGENT_ASKS_NOBODY));
        }
    }
    assert_eq!(lab.chat.list(&ThreadFilter::default()).len(), 2);
}

#[tokio::test]
async fn a_routine_in_a_cell_starts_the_workflow_when_the_cli_is_done() {
    let lab = cell_lab().await;
    routines_on(&lab.lab);
    let target = json!({ "kind": "cell", "projectId": "p", "profileId": "claude", "cellMode": "new" });
    let routine = saved(&lab.lab.service, target);
    let workflow = save_as(&lab.lab, "W", &format!("routine:{}", routine.id), json!([approval("ok")]));
    let runs = || lab.lab.service.workflows.runner.runs(None);
    lab.prompt_given();
    // Only for its id: there is a team to run it in while another test has the app's.
    let _ = lab.lab.service.engine.run_now(&routine.id).await;
    let run_id = lab.lab.service.engine.history(&routine.id).remove(0).id;

    let follow = || {
        let run = StartedRun { routine: routine.clone(), run_id: run_id.clone(), agreed: None };
        follow_cell(&lab.lab.ctx, lab.team.clone(), CellTurn { id: run_id.clone(), keep: true, ..lab.given(true) }, run);
    };
    follow();
    lab.status("working").await;
    lab.status("exited").await;
    assert!(runs().is_empty(), "the CLI ended before");
    lab.status("starting").await;
    follow();
    lab.status("working").await;
    assert!(runs().is_empty());
    lab.status("ready").await;
    let run = wait_for("the run", || runs().pop()).await;
    assert_eq!(run.workflow_id, workflow.id);

    // What the user does in the cell later is no run of the routine.
    lab.lab.service.workflows.cancel(&run.run_id).await;
    lab.status("working").await;
    lab.status("ready").await;
    assert_eq!(runs().len(), 1);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn approval_is_only_answered_through_the_window_channel() {
    let (lab, _) = lab("agentMode=on");
    let router = router(&lab.ctx);
    let workflow = save(&lab, json!([approval("a"), approval("b")]));
    let run = start(&lab, &workflow);
    let waits = |step: &'static str| {
        let (lab, run) = (&lab, &run);
        wait_for("the approval", move || {
            let now = run_of(lab, run);
            (now.status == RunState::WaitingApproval && now.current_step.as_deref() == Some(step)).then_some(())
        })
    };
    waits("a").await;
    // The tool of the agents does nothing to it.
    let tools = AutomationTools::new(&lab.ctx);
    let answer = tools.workflow_answer(&run, "a", json!({ "approve": true })).await;
    assert_eq!(answer, json!({ "error": "This step is not running." }));
    let actions = unimux_mcp::apptools::schema::action_names("workflows");
    assert!(actions.iter().all(|action| !action.contains("appro") && !action.contains("answer")), "{actions:?}");

    assert_eq!(ipc(&router, "workflows:approval", json!([run, "b", true])).await, json!({ "ok": false }));
    assert_eq!(ipc(&router, "workflows:approval", json!([run, "a", true])).await, json!({ "ok": true }));
    waits("b").await;
    assert_eq!(ipc(&router, "workflows:approval", json!([run, "b", false, "Later"])).await, json!({ "ok": true }));
    let run = ended(&lab, &run).await;
    assert_eq!((run.status, run.log[1].note.as_deref()), (RunState::Stopped, Some("Later")));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_waiting_approval_counts_and_every_notification_opens_its_run() {
    let factory = ScriptedFactory::new(AdapterCaps::all());
    let lab = lab_over(offscreen_context(), FakeDeps::default().with_project_root("p", "C:/work/p"), factory);
    let os = crate::commands::os::tests::recording(&lab.ctx);
    let waiting = || os.taskbar.counts().attention;
    let done = json!({ "kind": "notify", "id": "n", "title": "", "text": "Done" });
    let workflow = save(&lab, json!([approval("ok"), done]));
    let target = |run: &str| {
        let (project_id, workflow_id) = ("p".to_string(), workflow.id.clone());
        Some(NoticeTarget::Workflow { project_id, workflow_id, run_id: Some(run.into()) })
    };
    let run = start(&lab, &workflow);
    wait_for("the question", || (waiting() == 1 && os.told().len() == 1).then_some(())).await;
    assert_eq!(os.told()[0], ("W".into(), "Go on?".into()));
    assert_eq!(os.click_last(), target(&run));
    assert_eq!(run_of(&lab, &run).status, RunState::WaitingApproval, "a click decides nothing");
    assert!(lab.service.workflows.approve(&run, "ok", true, None).await);
    assert_eq!(ended(&lab, &run).await.status, RunState::Completed);
    wait_for("the end of the wait", || (waiting() == 0).then_some(())).await;
    assert_eq!((os.told()[1].1.as_str(), os.click_last()), ("Done", target(&run)));

    // The step shows nothing while notifications are off, and the run goes on. What waits still counts until its project goes.
    set(&lab.ctx, "/settings", json!({ "language": "en", "alerts": { "enabled": false } }));
    let quiet = start(&lab, &workflow);
    wait_for("the question", || (waiting() == 1).then_some(())).await;
    crate::routines::wire(&lab.ctx);
    set(&lab.ctx, "/projects", json!([]));
    assert_eq!((waiting(), os.told().len()), (0, 2));
    lab.service.workflows.cancel(&quiet).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_notification_of_a_routine_or_a_workflow_that_did_not_start_opens_it() {
    let lab = lab_over(offscreen_context(), FakeDeps::default(), ScriptedFactory::new(AdapterCaps::all()));
    let os = crate::commands::os::tests::recording(&lab.ctx);
    let deps = crate::routines::deps::AppRoutineDeps::new(&lab.ctx);
    let routine = saved(&lab.service, agent_target());
    let tell = || unimux_routines::RoutineDeps::notify(&deps, &routine.id, "Report: x");
    tell();
    assert_eq!(os.click_last(), Some(NoticeTarget::Routine { routine_id: routine.id.clone() }));
    let workflow = save(&lab, json!([approval("ok")]));
    agreed::notify_not_started(&lab.ctx, &workflow, None);
    let opened = NoticeTarget::Workflow { project_id: "p".into(), workflow_id: workflow.id.clone(), run_id: None };
    assert_eq!(os.click_last(), Some(opened));
    set(&lab.ctx, "/settings", json!({ "alerts": { "enabled": false } }));
    tell();
    agreed::notify_not_started(&lab.ctx, &workflow, None);
    assert_eq!(os.told().len(), 2);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn workflow_answer_checks_run_and_step() {
    let (lab, factory) = lab("agentMode=on");
    let workflow = save(&lab, json!([prompt("a", "builtin:claude", "risk: low|high")]));
    factory.push_turn(vec![ScriptStep::Hold]);
    let run = start(&lab, &workflow);
    at_step(&lab, &run, "a").await;
    let tools = AutomationTools::new(&lab.ctx);
    let answer = async |run: &str, step: &str, values: Value| tools.workflow_answer(run, step, values).await;
    assert_eq!(answer("other", "a", json!({ "risk": "low" })).await, json!({ "error": "This run is not yours." }));
    assert_eq!(answer(&run, "q", json!({ "risk": "low" })).await, json!({ "error": "This step is not running." }));
    assert_eq!(answer(&run, "a", json!("low")).await, json!({ "error": NOT_VALUES }));
    let bad = answer(&run, "a", json!({ "risk": "huge" })).await;
    assert_eq!(bad["problems"].as_array().unwrap().len(), 1, "{bad}");
    assert_eq!(answer(&run, "a", json!({ "risk": "low" })).await, json!({ "ok": true }));
    factory.release_hold(TurnStatus::Completed);
    let run = ended(&lab, &run).await;
    assert_eq!((run.status, &run.vars["risk"]), (RunState::Completed, &json!("low")));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn second_parallel_run_in_a_project_gets_a_worktree() {
    let (lab, factory) = lab("agentMode=on");
    let repo = tempfile::tempdir().unwrap();
    git(repo.path(), &["init", "-q", "."]);
    commit(repo.path());
    set(&lab.ctx, "/projects/0/path", json!(repo.path()));
    let steps = json!([ask("one"), prompt("two", "builtin:codex", "")]);
    let (a, b) = (save_as(&lab, "A", "manual", steps.clone()), save_as(&lab, "B", "manual", steps));
    for _ in 0..4 {
        factory.push_turn(vec![ScriptStep::Hold]);
    }
    let first = start(&lab, &a);
    at_step(&lab, &first, "one").await;
    let second = start(&lab, &b);
    let run = at_step(&lab, &second, "one").await;
    assert!(run_of(&lab, &first).worktree.is_none());
    let folder = run.worktree.expect("a worktree");
    let thread = |id: &str| lab.chat.thread(&ThreadId(id.into())).unwrap();
    assert_eq!(thread(&run.thread_ids["builtin:claude"]).cwd, folder);

    // The other agent of the run works in the same folder, and the thread says so for the cleanup.
    std::fs::create_dir_all(&folder).unwrap();
    factory.release_hold(TurnStatus::Completed);
    factory.release_hold(TurnStatus::Completed);
    let codex = |run: &str| {
        let (lab, run) = (&lab, run.to_string());
        wait_for("the thread of the other agent", move || run_of(lab, &run).thread_ids.get("builtin:codex").cloned())
    };
    let (in_project, in_worktree) = (codex(&first).await, codex(&second).await);
    assert!(thread(&in_project).worktree.is_none());
    let shared = thread(&in_worktree);
    assert_eq!((shared.cwd, shared.worktree.map(|w| w.path)), (folder.clone(), Some(folder.clone())));
    let _ = std::fs::remove_dir_all(&folder);
}

/// A workflow about what is not committed would find nothing in a worktree.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_workflow_can_ask_for_the_project_folder_while_an_older_run_waits_there() {
    let (lab, factory) = lab("agentMode=on");
    let repo = tempfile::tempdir().unwrap();
    git(repo.path(), &["init", "-q", "."]);
    commit(repo.path());
    set(&lab.ctx, "/projects/0/path", json!(repo.path()));
    let first = start(&lab, &save_as(&lab, "A", "manual", json!([approval("wait")])));
    let waits = || Some(run_of(&lab, &first)).filter(|run| run.status == RunState::WaitingApproval);
    wait_for("the question to the user", waits).await;
    for _ in 0..2 {
        factory.push_turn(vec![ScriptStep::Hold]);
    }
    let usual = save_as(&lab, "B", "manual", json!([ask("one")]));
    let review = Workflow { id: String::new(), name: "C".into(), in_project_folder: true, ..usual.clone() };
    let review = lab.service.workflows.save(review).unwrap();
    let run = at_step(&lab, &start(&lab, &review), "one").await;
    let thread = lab.chat.thread(&ThreadId(run.thread_ids["builtin:claude"].clone())).unwrap();
    assert!(run.worktree.is_none() && thread.worktree.is_none(), "{thread:?}");
    assert!(at_step(&lab, &start(&lab, &usual), "one").await.worktree.is_some());
}

/// A run that finds every session busy or no CLI fails, and leaves no thread and no worktree behind.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_step_whose_start_is_refused_leaves_no_thread_and_no_worktree() {
    let repo = tempfile::tempdir().unwrap();
    git(repo.path(), &["init", "-q", "."]);
    commit(repo.path());
    let factory = ScriptedFactory::new(AdapterCaps::all());
    let deps = FakeDeps::default().with_project_root("p", repo.path()).with_settings(|s| s.max_live_sessions = 1);
    let deps = Arc::new(deps);
    let lab = lab_over(context("agentMode=on"), deps.clone(), factory.clone());
    set(&lab.ctx, "/projects/0/path", json!(repo.path()));
    let threads = || {
        let all = ThreadFilter { include_archived: true, ..ThreadFilter::default() };
        lab.chat.list(&all).into_iter().map(|thread| thread.id.0).collect::<Vec<_>>()
    };
    let (a, b) =
        (save_as(&lab, "A", "manual", json!([ask("one"), ask("two")])), save_as(&lab, "B", "manual", json!([ask("one")])));
    factory.push_turn(vec![ScriptStep::Hold]);
    let first = start(&lab, &a);
    let kept = at_step(&lab, &first, "one").await.thread_ids["builtin:claude"].clone();
    // The first run works in the folder of the project and has the only session.
    for refused in 1..=2 {
        let run = ended(&lab, &start(&lab, &b)).await;
        assert_eq!((run.status, run.log[0].note.as_deref()), (RunState::Failed, Some("Osiągnięto limit aktywnych sesji")));
        assert_eq!((threads(), run.worktree), (vec![kept.clone()], None));
        assert_eq!(deps.removals.lock().len(), refused);
    }

    // The thread of an earlier step stays, whatever happens to a later one.
    lab.chat.close(&ThreadId(kept.clone())).await.unwrap();
    ended(&lab, &first).await;
    factory.push_turn(vec![ScriptStep::Hold]);
    let run = start(&lab, &a);
    let reused = at_step(&lab, &run, "one").await.thread_ids["builtin:claude"].clone();
    lab.chat.close(&ThreadId(reused.clone())).await.unwrap();
    ended(&lab, &run).await;
    deps.set_binary(None);
    let step: Step = serde_json::from_value(ask("two")).unwrap();
    let sent = lab.service.workflows.deps.prompt(&run_of(&lab, &run), &step, "Go on.".into()).await;
    assert!(sent.is_err() && threads().contains(&reused), "{sent:?}");
    assert_eq!(ended(&lab, &start(&lab, &b)).await.status, RunState::Failed);
    let mut left = threads();
    left.sort();
    let mut known = vec![kept, reused];
    known.sort();
    assert_eq!(left, known);
}

/// A cell of the project `p` with a status that the test sets.
struct CellLab {
    lab: Lab,
    team: Arc<AutomationService>,
    cell: String,
}

async fn cell_lab() -> CellLab {
    let (lab, _) = lab("agentMode=off");
    let team =
        AutomationService::new(lab.ctx.state.clone(), Arc::new(NoDeps), Arc::new(now_ms), Arc::new(|f| drop(tokio::spawn(f))));
    let prompt = CellPrompt {
        project_id: "p",
        profile_id: "claude",
        last: None,
        name: "Tests",
        prompt: "Run.",
        id: "sent",
        keep: false,
        waits: true,
    };
    let cell = send_to_cell(&lab.ctx, &team, prompt).await.unwrap().cell;
    CellLab { lab, team, cell }
}

impl CellLab {
    /// Of the prompt the cell was made for.
    fn given(&self, precise: bool) -> CellTurn {
        let (cell, id) = (self.cell.clone(), "sent".to_string());
        CellTurn { cell, id, prompt: "Run.".into(), is_new: true, keep: false, precise }
    }

    fn turn(&self, precise: bool) -> tokio::task::JoinHandle<Option<bool>> {
        self.turn_of(self.given(precise))
    }

    /// How a step in a cell ends: the CLI gets its prompt, then it works.
    fn turn_of(&self, turn: CellTurn) -> tokio::task::JoinHandle<Option<bool>> {
        let (ctx, team) = (Arc::downgrade(&self.lab.ctx), self.team.clone());
        tokio::spawn(async move {
            match prompt_taken(&ctx, &team, &turn, || true).await {
                Some(true) => cell_turn(&ctx, &team, &turn, || true, |_| false, || ()).await,
                never => never,
            }
        })
    }

    /// The CLI of the cell runs already and has these prompts in its queue.
    fn queue(&self, ids: &[&str]) {
        self.prompt_given();
        let items: Vec<Value> = ids.iter().map(|id| json!({ "id": id, "text": "Run.", "auto": true })).collect();
        let edit = |state: &Value| {
            let mut state = state.clone();
            for cell in
                state["projects"][0]["tabs"].as_array_mut().unwrap().iter_mut().flat_map(|t| t["cells"].as_array_mut().unwrap())
            {
                cell["promptQueue"] = json!({ "items": items });
            }
            Ok(state)
        };
        self.lab.ctx.state.change(edit, None, false).unwrap();
    }

    async fn status(&self, status: &str) {
        self.team.statuses.set(&self.cell, status);
        tokio::time::sleep(Duration::from_millis(30)).await;
    }

    /// The CLI waits, with what its report says beyond that.
    async fn report(&self, reason: Option<&str>, hooked: bool) {
        self.report_error(reason, hooked, None).await;
    }

    async fn report_error(&self, reason: Option<&str>, hooked: bool, error: Option<&str>) {
        let report = Report { reason: reason.map(Into::into), hooked, error: error.map(Into::into) };
        self.team.statuses.set_reported(&self.cell, "needs_attention", report);
        tokio::time::sleep(Duration::from_millis(30)).await;
    }

    /// The CLI got the prompt it was started with.
    fn prompt_given(&self) {
        let edit = |state: &Value| {
            let mut state = state.clone();
            for grid in state["projects"][0]["tabs"].as_array_mut().unwrap() {
                for cell in grid["cells"].as_array_mut().unwrap() {
                    cell.as_object_mut().unwrap().remove("startupPrompt");
                }
            }
            Ok(state)
        };
        self.lab.ctx.state.change(edit, None, false).unwrap();
    }
}

/// The pause begins after the runner looked: the grid is there already, so the step would only add a cell.
#[tokio::test]
async fn a_cell_that_the_pause_refused_is_no_failed_step() {
    let lab = cell_lab().await;
    set(&lab.lab.ctx, "/automation/paused", json!(true));
    let prompt = CellPrompt {
        project_id: "p",
        profile_id: "claude",
        last: None,
        name: "Two",
        prompt: "Run.",
        id: "sent",
        keep: false,
        waits: true,
    };
    let refused = send_to_cell(&lab.lab.ctx, &lab.team, prompt).await.map_err(of_the_runner);
    assert_eq!(refused.map(|to| to.cell), Err(PAUSED.to_string()));
    assert_eq!(of_the_runner("Other.".into()), "Other.");
}

#[tokio::test]
async fn a_cell_has_done_its_step_when_it_worked_and_is_ready() {
    let lab = cell_lab().await;
    let (_, grid, made) = model::find(&lab.lab.ctx.state.get(), &lab.cell).unwrap();
    assert_eq!((&grid["name"], &made["name"]), (&json!("Automations"), &json!("Tests")));
    let turn = lab.turn(true);
    // The start of the CLI, before it has the prompt.
    lab.status("working").await;
    lab.status("ready").await;
    lab.prompt_given();
    lab.status("needs_attention").await;
    assert!(!turn.is_finished());
    lab.status("working").await;
    lab.status("needs_attention").await;
    assert!(!turn.is_finished(), "a question of the CLI is not the end of its turn");
    lab.status("working").await;
    lab.status("ready").await;
    assert_eq!(turn.await.unwrap(), Some(true));

    // A CLI without signals of its own.
    lab.status("starting").await;
    let turn = lab.turn(false);
    lab.status("working").await;
    lab.status("needs_attention").await;
    assert_eq!(turn.await.unwrap(), Some(true));
}

/// 1.3.0: nothing says when Codex begins with the prompt it was started with, and a short turn is over before it shows as work.
#[tokio::test]
async fn a_new_cell_has_done_its_step_also_when_nobody_saw_it_work() {
    let lab = cell_lab().await;
    lab.status("unknown").await;
    let turn = lab.turn(true);
    lab.prompt_given();
    tokio::time::sleep(PROMPT_CHECK * 2).await;
    assert!(!turn.is_finished());
    lab.status("ready").await;
    assert_eq!(turn.await.unwrap(), Some(true));

    lab.status("unknown").await;
    let turn = lab.turn(true);
    lab.report_error(Some("error"), false, Some("usage-limit")).await;
    tokio::time::pause();
    tokio::time::sleep(FAILED_TURN_GRACE * 2).await;
    assert_eq!(turn.await.unwrap(), Some(false), "it stopped at the limit at once");
}

/// 1.3.0: a cell that is used again gets the prompt from its queue. The end of its last turn is not that of the step.
#[tokio::test]
async fn a_cell_that_is_used_again_does_the_step_once_its_queue_sent_the_prompt() {
    let lab = cell_lab().await;
    tokio::time::pause();
    let used = || CellTurn { is_new: false, ..lab.given(true) };
    for working_seen in [true, false] {
        lab.status("ready").await;
        lab.queue(&["sent"]);
        let turn = lab.turn_of(used());
        lab.status("working").await;
        lab.status("ready").await;
        tokio::time::sleep(NOT_TAKEN_AFTER * 100).await;
        assert!(!turn.is_finished(), "its prompt still waits");
        lab.team.statuses.set_prompt_sent(&lab.cell, "sent");
        lab.queue(&[]);
        tokio::time::sleep(PROMPT_CHECK * 3).await;
        assert!(!turn.is_finished());
        if working_seen {
            lab.status("working").await;
        } else {
            // Over before anybody looks. The statuses have the time of the real clock.
            std::thread::sleep(Duration::from_millis(5));
            lab.team.statuses.set(&lab.cell, "working");
        }
        lab.status("ready").await;
        assert_eq!(turn.await.unwrap(), Some(true));
        lab.team.statuses.set_prompt_sent(&lab.cell, "another");
    }
}

/// 1.3.0: a step whose prompt never gets to the CLI does not wait for ever, and is not taken for done.
#[tokio::test]
async fn a_prompt_that_the_cli_never_got_fails_its_step() {
    let lab = cell_lab().await;
    tokio::time::pause();
    let used = || CellTurn { is_new: false, ..lab.given(true) };
    // The user removed it while the CLI worked on something else.
    lab.status("working").await;
    lab.queue(&["other", "sent"]);
    let turn = lab.turn_of(used());
    lab.status("working").await;
    lab.queue(&["other"]);
    tokio::time::sleep(PROMPT_CHECK * 2).await;
    lab.status("ready").await;
    tokio::time::sleep(REMOVED_AFTER * 2).await;
    assert_eq!(turn.await.unwrap(), Some(false));

    // It was sent, but no turn began.
    lab.queue(&["sent"]);
    let turn = lab.turn_of(used());
    lab.status("ready").await;
    lab.team.statuses.set_prompt_sent(&lab.cell, "sent");
    lab.queue(&[]);
    tokio::time::sleep(NOT_TAKEN_AFTER / 2).await;
    assert!(!turn.is_finished());
    tokio::time::sleep(NOT_TAKEN_AFTER).await;
    assert_eq!(turn.await.unwrap(), Some(false));

    // The CLI ended: a prompt that is kept waits for the next start.
    lab.queue(&["sent"]);
    let (step, kept) = (lab.turn_of(used()), lab.turn_of(CellTurn { keep: true, ..used() }));
    lab.status("exited").await;
    assert_eq!(step.await.unwrap(), Some(false));
    tokio::time::sleep(NOT_TAKEN_AFTER * 2).await;
    assert!(!kept.is_finished());
    kept.abort();
}

/// 1.3.0: the history says "Sent" only once the CLI has the prompt, also when unimux was closed meanwhile.
#[tokio::test]
async fn a_run_whose_prompt_waits_in_a_cell_is_sent_when_the_cli_has_it() {
    let lab = cell_lab().await;
    let (engine, _dir) = {
        let target = json!({ "kind": "cell", "projectId": "p", "profileId": "claude", "cellMode": "reuse" });
        let routine = saved(&lab.lab.service, target);
        let run = |id: &str, cell: &str| json!({ "id": id, "routineId": routine.id, "dueAt": 1, "startedAt": 1, "status": "queued", "cellId": cell });
        let runs = [run("sent", &lab.cell), run("late", &lab.cell), run("gone", "no-cell")];
        let dir = tempfile::tempdir().unwrap();
        let store = json!({ "version": 1, "routines": [routine], "runs": runs });
        let file = dir.path().join("routines.json");
        std::fs::write(&file, store.to_string()).unwrap();
        let deps = Arc::new(crate::routines::deps::AppRoutineDeps::new(&lab.lab.ctx));
        (RoutineEngine::new(unimux_routines::RoutineStore::open(file), deps), dir)
    };
    lab.status("unknown").await;
    lab.queue(&["sent"]);
    crate::routines::deps::follow_again(&lab.lab.ctx, &engine, &lab.team);
    let states = || {
        let runs = engine.in_cells().into_iter().map(|run| run.id).collect::<Vec<_>>();
        let routine = engine.list().remove(0).id;
        (runs, engine.history(&routine).into_iter().map(|run| (run.status, run.reason)).collect::<Vec<_>>())
    };
    let (waits, now) = states();
    assert_eq!(waits, ["sent"]);
    assert_eq!(now[1..], [(RunStatus::Sent, None), (RunStatus::Failed, Some(NOT_TAKEN.to_string()))]);
    assert_eq!(now[0].0, RunStatus::Queued);

    lab.team.statuses.set_prompt_sent(&lab.cell, "sent");
    lab.queue(&[]);
    lab.status("working").await;
    wait_for("the end of the run", || states().0.is_empty().then_some(())).await;
    assert_eq!(states().1[0], (RunStatus::Sent, None));
}

/// 1.3.0: the user may edit a routine, close unimux, and only then is the prompt sent that waited in the cell.
#[tokio::test]
async fn a_run_follows_the_prompt_it_put_in_a_cell_whatever_its_routine_became() {
    for (cli, waiting, status) in
        [("claude", Some("Run."), None), ("gemini", Some("Run."), None), ("gemini", None, Some(RunStatus::Failed))]
    {
        let lab = cell_lab().await;
        let profiles = json!([{ "id": "claude", "name": "x", "cli": cli }]);
        set(&lab.lab.ctx, "/profiles", profiles);
        // One that a CLI without signals should start with has an id of its own.
        lab.queue(&[if cli == "claude" { "sent" } else { "other" }]);
        let routine = saved(&lab.lab.service, json!({ "kind": "agent", "agentRef": "builtin:claude", "projectId": "p" }));
        let mut routine = serde_json::to_value(routine).unwrap();
        routine["prompt"] = json!("Something else.");
        let mut run = json!({ "id": "sent", "routineId": routine["id"], "dueAt": 1, "startedAt": 1, "status": "queued", "cellId": lab.cell });
        if let Some(prompt) = waiting {
            run["waitingPrompt"] = json!(prompt);
        }
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("routines.json");
        std::fs::write(&file, json!({ "version": 1, "routines": [routine], "runs": [run] }).to_string()).unwrap();
        let deps = Arc::new(crate::routines::deps::AppRoutineDeps::new(&lab.lab.ctx));
        let engine = RoutineEngine::new(unimux_routines::RoutineStore::open(file), deps);
        crate::routines::deps::follow_again(&lab.lab.ctx, &engine, &lab.team);
        let run = || engine.history(routine["id"].as_str().unwrap()).remove(0);
        assert_eq!(run().status, status.unwrap_or(RunStatus::Queued), "{cli} {waiting:?}");
        if status.is_none() {
            lab.team.statuses.set_prompt_sent(&lab.cell, "sent");
            lab.queue(&[]);
            lab.status("working").await;
            wait_for("the end of the run", || engine.in_cells().is_empty().then_some(())).await;
            assert_eq!((run().status, run().waiting_prompt), (RunStatus::Sent, None));
        }
    }
}

#[tokio::test]
async fn a_cell_without_signals_is_done_when_its_terminal_stays_silent() {
    let lab = cell_lab().await;
    lab.prompt_given();
    tokio::time::pause();
    let turn = lab.turn(true);
    lab.status("working").await;
    lab.report(Some("attention"), false).await;
    tokio::time::sleep(SILENT_TURN_GRACE * 2).await;
    assert!(!turn.is_finished(), "an approval of Codex");
    lab.status("working").await;
    lab.report(Some("done"), false).await;
    tokio::time::sleep(SILENT_TURN_GRACE / 2).await;
    lab.status("working").await;
    lab.report(Some("done"), false).await;
    tokio::time::sleep(SILENT_TURN_GRACE / 2).await;
    assert!(!turn.is_finished(), "it was silent while it worked");
    tokio::time::sleep(SILENT_TURN_GRACE).await;
    assert_eq!(turn.await.unwrap(), Some(true));
}

#[tokio::test]
async fn a_failed_turn_in_a_cell_fails_its_step_unless_it_goes_on() {
    let lab = cell_lab().await;
    lab.prompt_given();
    tokio::time::pause();
    let turn = lab.turn(true);
    lab.status("working").await;
    // First the hint of the hook, then why.
    lab.status("needs_attention").await;
    lab.report(Some("error"), true).await;
    tokio::time::sleep(FAILED_TURN_GRACE / 2).await;
    lab.status("working").await;
    tokio::time::sleep(FAILED_TURN_GRACE).await;
    assert!(!turn.is_finished(), "it went on, as on another account");
    lab.report(Some("error"), true).await;
    tokio::time::sleep(FAILED_TURN_GRACE / 2).await;
    assert!(!turn.is_finished());
    tokio::time::sleep(FAILED_TURN_GRACE).await;
    assert_eq!(turn.await.unwrap(), Some(false));
}

#[tokio::test]
async fn a_cell_at_the_usage_limit_waits_until_it_goes_on_when_the_reset_is_known() {
    let lab = cell_lab().await;
    lab.prompt_given();
    tokio::time::pause();
    let known = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let reads = Arc::new(std::sync::atomic::AtomicU32::new(0));
    let turn = || {
        let (ctx, team, turn, known) = (Arc::downgrade(&lab.lab.ctx), lab.team.clone(), lab.given(true), known.clone());
        let at_limit = move |stands: bool| stands && known.load(std::sync::atomic::Ordering::SeqCst);
        let reads = reads.clone();
        let read = move || {
            reads.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        };
        tokio::spawn(async move { cell_turn(&ctx, &team, &turn, || true, at_limit, read).await })
    };
    let first = turn();
    lab.status("working").await;
    lab.report_error(Some("error"), true, Some("rate_limit")).await;
    // The usage of the account shows the limit a little later.
    tokio::time::sleep(FAILED_TURN_GRACE / 2).await;
    known.store(true, std::sync::atomic::Ordering::SeqCst);
    tokio::time::sleep(FAILED_TURN_GRACE * 100).await;
    assert!(!first.is_finished());
    // The first reading may be refused, because the account was read a moment before. Nobody reads once the reset is known.
    assert_eq!(reads.load(std::sync::atomic::Ordering::SeqCst), 2);
    lab.status("working").await;
    lab.status("ready").await;
    assert_eq!(first.await.unwrap(), Some(true));

    // Another error, and a limit whose reset nobody knows.
    for (error, reset_known) in [("server_error", true), ("usage-limit", false)] {
        known.store(reset_known, std::sync::atomic::Ordering::SeqCst);
        lab.status("starting").await;
        let turn = turn();
        lab.status("working").await;
        lab.report_error(Some("error"), true, Some(error)).await;
        tokio::time::sleep(FAILED_TURN_GRACE * 2).await;
        assert_eq!(turn.await.unwrap(), Some(false), "{error}");
    }
}

#[tokio::test]
async fn a_cell_that_ends_or_is_closed_fails_its_step() {
    let lab = cell_lab().await;
    let turn = lab.turn(true);
    lab.status("exited").await;
    assert_eq!(turn.await.unwrap(), Some(false));

    lab.status("working").await;
    let turn = lab.turn(true);
    tokio::time::sleep(Duration::from_millis(30)).await;
    set(&lab.lab.ctx, "/projects/0/tabs", json!([]));
    lab.status("starting").await;
    assert_eq!(turn.await.unwrap(), Some(false));
}

/// The consent is for the script of a step, for every run, and ends when the step gets another script.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_script_step_needs_a_consent_that_ends_with_its_script() {
    let (lab, _) = lab("dashboard=on");
    let folder = tempfile::tempdir().unwrap();
    for name in ["a.js", "b.js"] {
        std::fs::write(folder.path().join(name), "console.log('4')").unwrap();
    }
    set(&lab.ctx, "/projects/0/path", json!(folder.path()));
    let seen = watched(&lab.ctx);
    let asked = || {
        let questions = seen.of("dashboard:consent").into_iter().map(|args| args[0].clone());
        questions.filter(|question| question.get("done").is_none()).collect::<Vec<_>>()
    };
    let steps = |file: &str| {
        let script = json!({ "argv": ["node", file], "projectId": "p" });
        json!([{ "kind": "script", "id": "s", "title": "", "script": script, "output": "count" }])
    };
    let workflow = save(&lab, steps("a.js"));
    let run = async || ended(&lab, &start(&lab, &workflow)).await;
    assert_eq!(run().await.log[0].note.as_deref(), Some("Skrypt wymaga Twojej zgody."));
    let question = asked().remove(0);
    let subject = json!(format!("workflow:{}:s", workflow.id));
    assert_eq!((&question["subject"], &question["ownerLabel"]), (&subject, &json!("W")));
    let dashboard = lab.ctx.dashboard.get().unwrap();
    assert!(dashboard.answer_consent(question["id"].as_str().unwrap(), true).unwrap());
    for _ in 0..2 {
        let run = run().await;
        assert_eq!((run.status, run.vars["count"].to_string().trim_matches('"')), (RunState::Completed, "4"), "{:?}", run.log);
        assert_eq!(run.log[0].folder.as_deref(), folder.path().to_str());
    }

    let renamed = lab.service.workflows.save(Workflow { name: "X".into(), ..workflow.clone() }).unwrap();
    assert_eq!(run().await.status, RunState::Completed);
    let other = serde_json::from_value(steps("b.js")).unwrap();
    lab.service.workflows.save(Workflow { steps: other, ..renamed.clone() }).unwrap();
    lab.service.workflows.save(renamed).unwrap();
    assert_eq!(run().await.status, RunState::Failed);
    assert_eq!(asked().len(), 2);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_window_reads_older_versions() {
    let (lab, _) = lab("agentMode=on");
    let router = router(&lab.ctx);
    let first = save(&lab, json!([approval("a")]));
    lab.service.workflows.save(Workflow { name: "X".into(), ..first.clone() }).unwrap();
    assert_eq!(ipc(&router, "workflows:versions", json!([first.id])).await, json!([first]));
    assert_eq!(ipc(&router, "workflows:remove", json!([first.id])).await, json!({ "ok": true }));
    assert_eq!(ipc(&router, "workflows:versions", json!([first.id])).await, json!([]));
}
