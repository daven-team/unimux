use futures::FutureExt;
use futures::future::BoxFuture;
use serde_json::json;
use unimux_chat::testing::{FakeDeps, ScriptStep, ScriptedFactory};
use unimux_chat::{
    AdapterCaps, AdapterContext, AdapterFactory, ApprovalDecision, ChatError, ChatErrorCode, ChatService, EventSink,
    ProviderAdapter, RequestId, SendMode, SessionSpec, SessionStarted, ThreadFilter, UserInput,
};
use unimux_core::dev_overrides::DevOverrides;
use unimux_core::time::now_ms;
use unimux_ipc::{Call, Caller, Contract, Guard, Reply, Router, RouterBuilder};
use unimux_mcp::automation_tools::AutomationToolBridge;
use unimux_mcp::service::{AutomationDeps, AutomationService, model};
use unimux_providers::AgentTransport;
use unimux_routines::CellMode;

use super::starts::{StartedRun, send_to_cell};
use super::*;
use crate::chat_wiring::tests::{TestContext, test_context_with};
use crate::dashboard::tests::wait_for;
use crate::mcp_app::routines::AutomationTools;

fn state() -> Value {
    json!({ "version": 1, "settings": { "language": "en" },
        "projects": [{ "id": "p", "name": "P", "path": "C:/work/p", "tabs": [{ "id": "work", "name": "Work", "cells": [] }] }],
        "profiles": [{ "id": "claude", "name": "Claude", "cli": "claude", "args": "" }] })
}

fn context(features: &str) -> TestContext {
    test_context_with(DevOverrides { features: Some(features.into()), ..DevOverrides::default() }, state())
}

fn agent_target() -> Value {
    json!({ "kind": "agent", "agentRef": "builtin:claude", "projectId": "p" })
}

/// A quiet routine every day at eight.
fn routine(target: Value) -> Value {
    json!({ "id": "", "name": "Report", "enabled": true, "target": target, "prompt": "Write it.", "quiet": true,
        "schedule": { "kind": "daily", "time": "08:00" } })
}

fn saved(service: &RoutineService, target: Value) -> Routine {
    service.save(serde_json::from_value(routine(target)).unwrap()).unwrap()
}

struct Open;
impl Guard for Open {
    fn allowed(&self, _: &Caller) -> bool {
        true
    }
}

fn router(ctx: &Arc<AppContext>) -> Router {
    let mut builder = RouterBuilder::new(Contract::embedded());
    crate::commands::routines::register(&mut builder, ctx);
    assert!(builder.errors().is_empty(), "{:?}", builder.errors());
    builder.build(Arc::new(Open))
}

async fn invoke(router: &Router, channel: &str, args: Vec<Value>) -> Value {
    let caller = Caller::new("main", "http://tauri.localhost/index.html");
    match router.invoke(Call::new(channel, caller, args)).await.unwrap() {
        Reply::Json(v) => v,
        other => panic!("{other:?}"),
    }
}

#[tokio::test]
async fn routine_ipc_round_trip_and_clock_offset() {
    let overrides = DevOverrides { clock_offset_ms: Some(3_600_000), ..DevOverrides::default() };
    let ctx = test_context_with(overrides, state());
    let router = router(&ctx);
    assert_eq!(invoke(&router, "routines:list", vec![]).await, json!([]));
    let service = ctx.routines.get().unwrap();
    assert!((service.deps.now() - now_ms() - 3_600_000).abs() < 1000);

    let answer = invoke(&router, "routines:save", vec![routine(agent_target())]).await;
    assert_eq!(answer["ok"], json!(true), "{answer}");
    let id = answer["routine"]["id"].clone();
    let list = invoke(&router, "routines:list", vec![]).await;
    assert_eq!((&list[0]["id"], &list[0]["name"], &list[0]["lastRun"]), (&id, &json!("Report"), &Value::Null));
    let next = list[0]["nextRuns"].as_array().unwrap();
    assert!((7..=8).contains(&next.len()), "{next:?}");
    assert!(next[0].as_i64().unwrap() > service.deps.now());

    let bad = invoke(&router, "routines:save", vec![json!({ "name": "x" })]).await;
    assert_eq!(bad, json!({ "ok": false, "error": "Nie udało się zapisać harmonogramu." }));
    assert_eq!(invoke(&router, "routines:history", vec![id.clone()]).await, json!([]));
    assert_eq!(invoke(&router, "routines:remove", vec![id.clone()]).await, json!({ "ok": true }));
    assert_eq!(invoke(&router, "routines:remove", vec![id]).await, json!({ "ok": false }));
}

/// Nothing is made while routines are off; the switch starts them and stops them.
#[tokio::test]
async fn the_service_follows_the_switch_of_the_settings() {
    let ctx = context("dashboard=off");
    let _router = router(&ctx);
    follow_settings(&ctx);
    assert!(ctx.routines.get().is_none());
    let switch = |on: Option<bool>| {
        let previous = ctx.state.get();
        let edit = |s: &Value| {
            let mut s = s.clone();
            s["settings"]["routinesEnabled"] = json!(on);
            Ok(s)
        };
        ctx.state.change(edit, None, false).unwrap();
        ctx.cells.state_changed(&previous, &ctx.state.get());
    };
    switch(Some(true));
    let service = wait_for("the service", || ctx.routines.get().cloned()).await;
    let answer = saved(&service, agent_target());
    wait_for("the timer of the engine", || (service.engine.tick().now_or_never()?).map(drop)).await;
    switch(None);
    wait_for("the end of the timer", || service.engine.tick().now_or_never()?.is_none().then_some(())).await;
    assert!(service.engine.history(&answer.id).is_empty());
}

struct Lab {
    ctx: TestContext,
    chat: Arc<ChatService>,
    service: Arc<RoutineService>,
}

/// A routine service over scripted providers.
fn lab(features: &str) -> (Lab, Arc<ScriptedFactory>) {
    let factory = ScriptedFactory::new(AdapterCaps::all());
    (lab_with(features, factory.clone()), factory)
}

fn lab_with(features: &str, factory: Arc<dyn AdapterFactory>) -> Lab {
    let ctx = context(features);
    let deps = Arc::new(FakeDeps::default().with_project_root("p", "C:/work/p"));
    let chat = ChatService::with_factory(deps, ctx.data_dir.clone(), factory);
    chat.observe(RunObserver::new(&ctx));
    assert!(ctx.chat.set(chat.clone()).is_ok());
    let service = RoutineService::ensure(&ctx);
    Lab { ctx, chat, service }
}

impl Lab {
    fn run(&self, routine: &Routine) -> RoutineRun {
        self.service.engine.history(&routine.id).pop().unwrap()
    }

    async fn status(&self, routine: &Routine, wanted: RunStatus) {
        wait_for("the end of the run", || (self.run(routine).status == wanted).then_some(())).await;
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_run_starts_a_thread_of_the_routine_and_ends_with_its_turn() {
    let (lab, factory) = lab("agentMode=on");
    let routine = saved(&lab.service, agent_target());
    for (status, wanted) in [(TurnStatus::Completed, RunStatus::Completed), (TurnStatus::Interrupted, RunStatus::Failed)] {
        factory.push_turn(vec![ScriptStep::Hold]);
        let run_id = lab.service.engine.run_now(&routine.id).await.unwrap();
        let run = lab.run(&routine);
        assert_eq!((run.id.as_str(), run.status), (run_id.as_str(), RunStatus::Running));
        let threads = lab.chat.list(&ThreadFilter::default());
        let thread = threads.iter().find(|t| Some(&t.id.0) == run.thread_id.as_ref()).unwrap();
        assert_eq!(thread.automation, Some(AutomationOrigin::Routine { routine_id: routine.id.clone(), run_id }));
        assert!(thread.title.starts_with("Report 20") && thread.title.len() == "Report 2026-12-21 08:00".len());
        factory.release_hold(status);
        lab.status(&routine, wanted).await;
    }
    assert_eq!(lab.chat.list(&ThreadFilter::default()).iter().filter(|t| !t.archived).count(), 2);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_run_with_nothing_to_tell_archives_its_thread() {
    let (lab, factory) = lab("agentMode=on");
    let routine = saved(&lab.service, agent_target());
    factory.push_turn(vec![ScriptStep::Hold]);
    let run_id = lab.service.engine.run_now(&routine.id).await.unwrap();
    assert!(lab.service.engine.no_update(&run_id));
    let all = ThreadFilter { include_archived: true, ..ThreadFilter::default() };
    let archived = || lab.chat.list(&all).into_iter().find(|t| t.archived);
    assert!(archived().is_none(), "the turn still runs");
    factory.release_hold(TurnStatus::Completed);
    let thread = wait_for("the archived thread", archived).await;
    assert_eq!(Some(thread.id.0), lab.run(&routine).thread_id);
    assert_eq!(lab.run(&routine).status, RunStatus::NoUpdate);
}

/// What the agent of a run is told when it ends the run without news.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn no_update_only_for_its_own_run() {
    let (lab, factory) = lab("agentMode=on");
    let tools = AutomationTools::new(&lab.ctx);
    let end = async |run_id: &str| tools.routine_no_update(run_id).await;
    let start = async |routine: &Routine| {
        factory.push_turn(vec![ScriptStep::Hold]);
        lab.service.engine.run_now(&routine.id).await.unwrap()
    };
    let quiet = saved(&lab.service, agent_target());
    let run = start(&quiet).await;
    assert_eq!(end("run-2").await, json!({ "error": "This run is not yours." }));
    assert_eq!(lab.run(&quiet).status, RunStatus::Running);
    // Twice: the answer to the first call may get lost.
    assert_eq!((end(&run).await, end(&run).await), (json!({ "ok": true }), json!({ "ok": true })));
    assert_eq!(lab.run(&quiet).status, RunStatus::NoUpdate);
    factory.release_hold(TurnStatus::Completed);

    let loud = lab.service.save(Routine { id: String::new(), quiet: false, ..quiet }).unwrap();
    let run = start(&loud).await;
    assert_eq!(end(&run).await, json!({ "error": NOT_QUIET }));
    lab.service.engine.turn_finished(&run, true);
    lab.service.save(Routine { quiet: true, ..loud.clone() }).unwrap();
    assert_eq!(end(&run).await, json!({ "error": OVER }));
    assert_eq!(lab.run(&loud).status, RunStatus::Completed);
}

/// A provider whose sessions never start.
struct NoSession;

impl AdapterFactory for NoSession {
    fn create(&self, _: AgentTransport, _: &AdapterContext) -> Result<Box<dyn ProviderAdapter>, ChatError> {
        Ok(Box::new(NoSession))
    }
}

impl ProviderAdapter for NoSession {
    fn caps(&self) -> AdapterCaps {
        AdapterCaps::all()
    }
    fn start(&mut self, _: SessionSpec, _: Arc<dyn EventSink>) -> BoxFuture<'_, Result<SessionStarted, ChatError>> {
        async { Err(ChatError::new(ChatErrorCode::Failed, "no session")) }.boxed()
    }
    fn send(&mut self, _: UserInput, _: SendMode) -> BoxFuture<'_, Result<(), ChatError>> {
        unreachable!()
    }
    fn interrupt(&mut self) -> BoxFuture<'_, Result<(), ChatError>> {
        unreachable!()
    }
    fn respond(&mut self, _: RequestId, _: ApprovalDecision) -> BoxFuture<'_, Result<(), ChatError>> {
        unreachable!()
    }
    fn set_model(&mut self, _: Option<String>) -> BoxFuture<'_, Result<bool, ChatError>> {
        unreachable!()
    }
    fn stop(&mut self) -> BoxFuture<'_, ()> {
        async {}.boxed()
    }
}

/// No turn ends then; the run must not stay open, or the next ones would be skipped.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_session_that_never_starts_ends_the_run() {
    let lab = lab_with("agentMode=on", Arc::new(NoSession));
    let routine = saved(&lab.service, agent_target());
    lab.service.engine.run_now(&routine.id).await.unwrap();
    lab.status(&routine, RunStatus::Failed).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_agent_needs_agent_mode_and_its_definition() {
    let (off, _) = lab("agentMode=off");
    let routine = saved(&off.service, agent_target());
    assert_eq!(off.service.engine.run_now(&routine.id).await, Err("Agent mode is off.".into()));
    assert!(off.chat.list(&ThreadFilter::default()).is_empty());

    let (on, _) = lab("agentMode=on");
    let gone = json!({ "kind": "agent", "agentRef": "unimux:gone", "projectId": "p" });
    let routine = saved(&on.service, gone);
    assert_eq!(on.service.engine.run_now(&routine.id).await, Err("Agent tego zadania już nie istnieje.".into()));
    let elsewhere = json!({ "kind": "agent", "agentRef": "builtin:claude", "projectId": "x" });
    let routine = saved(&on.service, elsewhere);
    assert_eq!(on.service.engine.run_now(&routine.id).await, Err("Projekt tego zadania już nie istnieje.".into()));
}

struct NoDeps;
impl AutomationDeps for NoDeps {
    fn create_worktree(&self, _: &str, _: &str) -> BoxFuture<'static, Result<Value, String>> {
        async { Err("no".into()) }.boxed()
    }
    fn remove_worktree(&self, _: &str, _: &Value) -> BoxFuture<'static, Result<(), String>> {
        async { Ok(()) }.boxed()
    }
    fn start_cells(&self, _: &[String]) {}
    fn deliver(&self, _: &str, _: &str) -> BoxFuture<'static, Result<(), String>> {
        async { Ok(()) }.boxed()
    }
}

#[tokio::test]
async fn a_cell_is_used_again_only_while_it_works() {
    let (lab, _) = lab("agentMode=off");
    let team =
        AutomationService::new(lab.ctx.state.clone(), Arc::new(NoDeps), Arc::new(now_ms), Arc::new(|f| drop(tokio::spawn(f))));
    let target = json!({ "kind": "cell", "projectId": "p", "profileId": "claude", "cellMode": "reuse" });
    let routine = saved(&lab.service, target);
    let send = async |mode: CellMode, last: Option<&str>, prompt: &str| {
        let run = StartedRun { routine: Routine { cell_id: last.map(Into::into), ..routine.clone() }, run_id: "r".into() };
        send_to_cell(&lab.ctx, &team, "p", "claude", mode, prompt, &run).await.map(|id| id.replace("cell:", ""))
    };
    let cell = |id: &str| model::find(&lab.ctx.state.get(), id).unwrap();

    let first = send(CellMode::Reuse, None, "One").await.unwrap();
    let (project, grid, made) = cell(&first);
    assert_eq!((&grid["name"], &made["name"], &made["profileId"]), (&json!("Schedule"), &json!("Report"), &json!("claude")));
    assert_eq!(made["startupPrompt"], json!("One"));
    assert_eq!(project["tabs"].as_array().unwrap().len(), 2);

    // It works: the prompt waits in its queue.
    lab.ctx.cells.set_alive(&first, true);
    assert_eq!(send(CellMode::Reuse, Some(&first), "Two").await.unwrap(), first);
    assert_eq!(cell(&first).2["promptQueue"]["items"][0]["text"], json!("Two"));
    let long = send(CellMode::Reuse, Some(&first), &"x".repeat(20_001)).await;
    assert!(long.unwrap_err().starts_with("Polecenie jest za długie"));

    // A new cell on request, and when the last one ended; all in one grid.
    let second = send(CellMode::New, Some(&first), "Three").await.unwrap();
    lab.ctx.cells.set_alive(&first, false);
    let third = send(CellMode::Reuse, Some(&first), "Four").await.unwrap();
    assert!(first != second && second != third && first != third);
    assert_eq!(cell(&third).1["cells"].as_array().unwrap().len(), 3);

    let run = StartedRun { routine: routine.clone(), run_id: "r".into() };
    let gone = send_to_cell(&lab.ctx, &team, "p", "gone", CellMode::New, "x", &run).await;
    assert_eq!(gone, Err("Profil tego zadania już nie istnieje.".into()));
}
