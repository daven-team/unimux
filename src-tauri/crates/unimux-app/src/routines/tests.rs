use futures::FutureExt;
use futures::future::BoxFuture;
use serde_json::json;
use unimux_chat::notices::FOLDER_UNTRUSTED;
use unimux_chat::testing::{FakeDeps, ScriptStep, ScriptedFactory, agent_message_local};
use unimux_chat::{
    AdapterCaps, AdapterContext, AdapterFactory, ApprovalDecision, ChatError, ChatErrorCode, ChatService, EventSink, FailKind,
    FolderTrust, LimitWindow, ProviderAdapter, QueuedMessage, RequestId, SendMode, SessionSpec, SessionStarted,
    StartThreadRequest, TRUST_FILE, ThreadEvent, ThreadFilter, ThreadId, TrustPlaces, UntrustedFolder, UserInput,
};
use unimux_core::dev_overrides::DevOverrides;
use unimux_core::time::now_ms;
use unimux_ipc::{Call, Caller, Contract, Guard, Reply, Router, RouterBuilder, Target};
use unimux_mcp::automation_tools::AutomationToolBridge;
use unimux_mcp::service::{AutomationDeps, AutomationService, model};
use unimux_providers::{AgentTransport, ProviderId};
use unimux_routines::{RoutineModel, WaitOwner};

use super::starts::{CellPrompt, send_to_cell};
use super::*;
use crate::chat_wiring::tests::{TestContext, test_context_with};
use crate::dashboard::tests::wait_for;
use crate::mcp_app::routines::AutomationTools;

pub(super) fn state() -> Value {
    json!({ "version": 1, "settings": { "language": "en" },
        "projects": [{ "id": "p", "name": "P", "path": "C:/work/p", "tabs": [{ "id": "work", "name": "Work", "cells": [] }] }],
        "profiles": [{ "id": "claude", "name": "Claude", "cli": "claude", "args": "" }] })
}

pub(super) fn context(features: &str) -> TestContext {
    test_context_with(DevOverrides { features: Some(features.into()), ..DevOverrides::default() }, state())
}

pub(super) fn agent_target() -> Value {
    json!({ "kind": "agent", "agentRef": "builtin:claude", "projectId": "p" })
}

/// A quiet routine every day at eight.
fn routine(target: Value) -> Value {
    json!({ "id": "", "name": "Report", "enabled": true, "target": target, "prompt": "Write it.", "quiet": true,
        "schedule": { "kind": "daily", "time": "08:00" } })
}

pub(super) fn saved(service: &RoutineService, target: Value) -> Routine {
    service.save(serde_json::from_value(routine(target)).unwrap()).unwrap()
}

/// The agent has something to tell: a run without a word is none with news.
pub(super) fn says() -> ScriptStep {
    ScriptStep::Emit(agent_message_local("m", "Done."))
}

/// A frequent routine keeps its last threads open and archives the older ones, which its history still opens.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_routine_archives_its_own_old_threads() {
    let (lab, factory) = roomy_lab();
    let routine = saved(&lab.service, agent_target());
    let mine =
        StartThreadRequest { agent_ref: Some("builtin:claude".into()), project_id: "p".into(), ..StartThreadRequest::default() };
    let mine = lab.chat.start(mine).await.unwrap().id;
    let mut threads = Vec::new();
    for _ in 0..starts::KEPT_OPEN + 2 {
        factory.push_turn(vec![says(), ScriptStep::EndTurn(TurnStatus::Completed)]);
        lab.service.engine.run_now(&routine.id).await.unwrap();
        lab.status(&routine, RunStatus::Completed).await;
        threads.push(ThreadId(lab.run(&routine).thread_id.unwrap()));
        // The clock of the threads has milliseconds.
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    let archived = |id: &ThreadId| lab.chat.thread(id).unwrap().archived;
    wait_for("the old threads to be archived", || (archived(&threads[0]) && archived(&threads[1])).then_some(())).await;
    assert!(threads[2..].iter().chain([&mine]).all(|id| !archived(id)));
}

/// The newest runs keep their questions; those of older ones do not hold a frequent routine back.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_open_question_keeps_no_old_run() {
    let (lab, factory) = roomy_lab();
    let routine = saved(&lab.service, agent_target());
    let mut threads = Vec::new();
    for _ in 0..starts::KEPT_OPEN + 1 {
        factory.push_turn(vec![ScriptStep::Hold]);
        lab.service.engine.run_now(&routine.id).await.unwrap();
        let id = ThreadId(wait_for("the thread", || lab.run(&routine).thread_id).await);
        wait_for("the turn", || (lab.chat.thread(&id)?.status == ThreadStatus::Working).then_some(())).await;
        lab.chat.ask_later(&id, vec![unimux_chat::ApprovalQuestion::new("1", "Which?")]).await.unwrap();
        factory.release_hold(TurnStatus::Completed);
        // The run is over all the same.
        lab.status(&routine, RunStatus::Completed).await;
        threads.push(id);
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    let thread = |id: &ThreadId| lab.chat.thread(id).unwrap();
    wait_for("the oldest thread to be archived", || thread(&threads[0]).archived.then_some(())).await;
    assert_eq!(thread(&threads[0]).open_questions, 0);
    assert!(threads[1..].iter().all(|id| !thread(id).archived && thread(id).needs_you && thread(id).open_questions == 1));
}

/// Archived, an agent that a wait wakes would work where nobody sees it, and a queued message would be lost.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_thread_with_work_to_come_is_not_archived() {
    let (lab, factory) = roomy_lab();
    let routine = saved(&lab.service, agent_target());
    let run = async || {
        factory.push_turn(vec![says(), ScriptStep::EndTurn(TurnStatus::Completed)]);
        lab.service.engine.run_now(&routine.id).await.unwrap();
        lab.status(&routine, RunStatus::Completed).await;
        tokio::time::sleep(Duration::from_millis(5)).await;
        ThreadId(lab.run(&routine).thread_id.unwrap())
    };
    let (waiting, queued, plain) = (run().await, run().await, run().await);
    // This one met a limit, and the user let it go on by itself.
    let window = LimitWindow { kind: "5h".into(), used_percent: 100.0, resets_at: now_ms() / 1000 + 3600, label: None };
    factory.push_turn(vec![
        ScriptStep::Emit(ThreadEvent::Limits { provider: ProviderId::new(ProviderId::CLAUDE).unwrap(), windows: vec![window] }),
        ScriptStep::EndTurn(TurnStatus::Failed { kind: FailKind::Limit, message: "limit".into(), model_refused: false }),
    ]);
    lab.service.engine.run_now(&routine.id).await.unwrap();
    lab.status(&routine, RunStatus::Failed).await;
    let limited = ThreadId(lab.run(&routine).thread_id.unwrap());
    lab.chat.resume_at_reset(&limited).await.unwrap();
    let owner = WaitOwner::Thread { thread_id: waiting.0.clone() };
    let wait = lab.service.waits.create("ci", 5, owner, "p", vec![]).unwrap();
    // The process dies on the first message, and the second one waits for the user.
    let message = |id: &str| QueuedMessage {
        id: id.into(),
        text: "And then?".into(),
        attachments: Vec::new(),
        created_at: 1,
        unseen: vec![],
        parked: false,
    };
    factory.push_turn(vec![ScriptStep::DieOnSend]);
    lab.chat.set_queue(&queued, vec![message("a"), message("b")]).await.unwrap();
    let stopped = || (lab.chat.thread(&queued)?.status == ThreadStatus::Stopped).then_some(());
    wait_for("the end of the process", stopped).await;
    for _ in 0..starts::KEPT_OPEN {
        run().await;
    }
    let archived = |id: &ThreadId| lab.chat.thread(id).unwrap().archived;
    wait_for("the plain thread to be archived", || archived(&plain).then_some(())).await;
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert_eq!((archived(&waiting), archived(&queued), archived(&limited)), (false, false, false));
    assert!(lab.chat.thread(&limited).unwrap().resume_at.is_some());
    assert!(lab.chat.has_queued(&queued).await);

    // Nothing holds them any more.
    assert!(lab.service.waits.close(&wait.id));
    lab.chat.set_queue(&queued, Vec::new()).await.unwrap();
    lab.chat.cancel_resume(&limited).unwrap();
    run().await;
    let all = || [&waiting, &queued, &limited].into_iter().all(archived);
    wait_for("the others to be archived", || all().then_some(())).await;
}

struct Open;
impl Guard for Open {
    fn allowed(&self, _: &Caller, _: Target<'_>) -> bool {
        true
    }
}

pub(super) fn router(ctx: &Arc<AppContext>) -> Router {
    let mut builder = RouterBuilder::new(Contract::embedded());
    crate::commands::routines::register(&mut builder, ctx);
    assert!(builder.errors().is_empty(), "{:?}", builder.errors());
    builder.build(Arc::new(Open))
}

pub(super) async fn invoke(router: &Router, channel: &str, args: Vec<Value>) -> Value {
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

    // A window whose dialog was opened before a change does not undo it.
    let mut stale = answer["routine"].clone();
    stale["updatedAt"] = json!(1);
    let refused = invoke(&router, "routines:save", vec![stale]).await;
    let changed = "To zadanie zmieniło się w międzyczasie. Otwórz je ponownie i wprowadź zmiany jeszcze raz.";
    assert_eq!(refused, json!({ "ok": false, "error": changed }));

    let bad = invoke(&router, "routines:save", vec![json!({ "name": "x" })]).await;
    assert_eq!(bad, json!({ "ok": false, "error": "Nie udało się zapisać harmonogramu." }));
    assert_eq!(invoke(&router, "routines:history", vec![id.clone()]).await, json!([]));
    assert_eq!(invoke(&router, "routines:remove", vec![id.clone()]).await, json!({ "ok": true }));
    assert_eq!(invoke(&router, "routines:remove", vec![id]).await, json!({ "ok": false }));
}

/// Only `routines:hook` tells a token, and only of a routine with a webhook.
#[tokio::test]
async fn no_list_and_no_save_tells_the_token_of_a_webhook() {
    let ctx = test_context_with(DevOverrides::default(), state());
    let router = router(&ctx);
    let mut hooked = routine(agent_target());
    for (key, value) in [("id", json!("r")), ("schedule", json!({ "kind": "webhook" })), ("hookToken", json!("secret"))] {
        hooked[key] = value;
    }
    let file = json!({ "version": 2, "routines": [hooked], "runs": [] });
    let path = ctx.data_dir.join("automation").join("routines.json");
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, file.to_string()).unwrap();
    let list = invoke(&router, "routines:list", vec![]).await;
    assert_eq!((&list[0]["id"], &list[0]["schedule"]["kind"]), (&json!("r"), &json!("webhook")), "{list}");
    let saved = invoke(&router, "routines:save", vec![list[0].clone()]).await;
    assert_eq!(saved["ok"], json!(true), "{saved}");
    assert!(!format!("{list}{saved}").contains("secret"));
    assert_eq!(ctx.routines.get().unwrap().engine.list()[0].hook_token.as_deref(), Some("secret"));

    let hook = invoke(&router, "routines:hook", vec![json!("r")]).await;
    assert_eq!((&hook["ok"], &hook["token"], &hook["port"]), (&json!(true), &json!("secret"), &json!(47_615)), "{hook}");
    let unknown = invoke(&router, "routines:hook", vec![json!("x")]).await;
    assert_eq!(unknown, json!({ "ok": false, "error": "Nie ma tego zadania w harmonogramie." }));
    assert_eq!(invoke(&router, "routines:calendar", vec![json!(0), json!(1)]).await, json!([]));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_copy_has_no_token_and_a_flow_never_carries_the_one_of_its_webhook() {
    let (lab, _factory) = lab("agentMode=on");
    let router = router(&lab.ctx);
    let workflow = flow(&lab, json!([{ "kind": "notify", "id": "a", "title": "", "text": "x" }]));
    let clock = change(&lab, &clock_of(&lab, &workflow), |clock| clock.schedule = unimux_routines::Schedule::Webhook);
    let token = lab.service.engine.hook_token(&clock.id, false).unwrap();

    // The copy of the automation itself, also by somebody who sends a token with it.
    let mut copy = invoke(&router, "routines:list", vec![]).await[0].clone();
    (copy["id"], copy["hookToken"]) = (json!(""), json!(token));
    let copied = invoke(&router, "routines:save", vec![copy]).await;
    let copied = copied["routine"]["id"].as_str().unwrap().to_string();
    assert!(lab.service.engine.list().iter().any(|routine| routine.id == copied && routine.hook_token.is_none()));
    assert_ne!(lab.service.engine.hook_token(&copied, false).unwrap(), token);

    // The copy of the flow: nothing starts it, and neither it nor its file knows the webhook.
    let mut copy = json!(workflow);
    copy["id"] = json!("");
    let copied = invoke(&router, "workflows:save", vec![copy]).await;
    let id = copied["workflow"]["id"].as_str().unwrap();
    let starts = |routine: &Routine| matches!(&routine.target, RoutineTarget::Workflow { workflow_id, .. } if workflow_id == id);
    assert!(!lab.service.engine.list().iter().any(starts));
    let kept = std::fs::read_to_string(lab.ctx.data_dir.join("automation").join("workflows.json")).unwrap();
    let listed = invoke(&router, "workflows:list", vec![]).await.to_string();
    for text in [kept, listed] {
        assert!(text.contains(id) && !text.contains(&token) && !text.contains(&clock.id), "{text}");
    }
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

pub(super) struct Lab {
    pub(super) ctx: TestContext,
    pub(super) chat: Arc<ChatService>,
    pub(super) service: Arc<RoutineService>,
}

/// A routine service over scripted providers.
pub(super) fn lab(features: &str) -> (Lab, Arc<ScriptedFactory>) {
    let factory = ScriptedFactory::new(AdapterCaps::all());
    (lab_with(features, factory.clone()), factory)
}

/// A lab in which no session has to make room for another: a thread that is stopped counts as used at that moment.
pub(super) fn roomy_lab() -> (Lab, Arc<ScriptedFactory>) {
    let factory = ScriptedFactory::new(AdapterCaps::all());
    let deps = FakeDeps::default().with_project_root("p", "C:/work/p").with_settings(|s| s.max_live_sessions = 100);
    (lab_over(context("agentMode=on"), deps, factory.clone()), factory)
}

pub(super) fn lab_with(features: &str, factory: Arc<dyn AdapterFactory>) -> Lab {
    lab_over(context(features), FakeDeps::default().with_project_root("p", "C:/work/p"), factory)
}

/// A lab whose project is a folder the user was not asked about yet, with what the user trusts and that folder.
pub(super) fn untrusting_lab(factory: Arc<dyn AdapterFactory>) -> (Lab, Arc<FolderTrust>, String) {
    let ctx = context("agentMode=on");
    let project = ctx.data_dir.join("project");
    std::fs::create_dir(&project).unwrap();
    let trust = Arc::new(FolderTrust::open(ctx.data_dir.join(TRUST_FILE), TrustPlaces::default()));
    let deps = FakeDeps::default().with_project_root("p", &project).with_folder_trust(trust.clone());
    let project = UntrustedFolder::of(&project).unwrap().path;
    (lab_over(ctx, deps, factory), trust, project)
}

pub(super) fn lab_over(ctx: TestContext, deps: impl Into<Arc<FakeDeps>>, factory: Arc<dyn AdapterFactory>) -> Lab {
    let chat = ChatService::with_factory(deps.into(), ctx.data_dir.clone(), factory);
    chat.observe(RunObserver::new(&ctx));
    assert!(ctx.chat.set(chat.clone()).is_ok());
    let service = RoutineService::ensure(&ctx);
    Lab { ctx, chat, service }
}

impl Lab {
    pub(super) fn run(&self, routine: &Routine) -> RoutineRun {
        self.service.engine.history(&routine.id).pop().unwrap()
    }

    pub(super) async fn status(&self, routine: &Routine, wanted: RunStatus) {
        wait_for("the end of the run", || (self.run(routine).status == wanted).then_some(())).await;
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_run_starts_a_thread_of_the_routine_and_ends_with_its_turn() {
    let (lab, factory) = lab("agentMode=on");
    let routine = saved(&lab.service, agent_target());
    for (status, wanted) in [(TurnStatus::Completed, RunStatus::Completed), (TurnStatus::Interrupted, RunStatus::Failed)] {
        factory.push_turn(vec![says(), ScriptStep::Hold]);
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

    // Its agent still waits for something.
    factory.push_turn(vec![ScriptStep::Hold]);
    let run_id = lab.service.engine.run_now(&routine.id).await.unwrap();
    let waiting = wait_for("the thread", || lab.run(&routine).thread_id).await;
    lab.service.waits.create("ci", 5, WaitOwner::Thread { thread_id: waiting.clone() }, "p", vec![]).unwrap();
    assert!(lab.service.engine.no_update(&run_id));
    factory.release_hold(TurnStatus::Completed);
    let id = ThreadId(waiting);
    wait_for("the end of the turn", || workflows::at_rest(&lab.chat.thread(&id)?).then_some(())).await;
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert!(!lab.chat.thread(&id).unwrap().archived);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_run_with_nothing_to_tell_stays_while_its_question_is_open() {
    let (lab, factory) = lab("agentMode=on");
    let routine = saved(&lab.service, agent_target());
    factory.push_turn(vec![ScriptStep::Hold]);
    let run_id = lab.service.engine.run_now(&routine.id).await.unwrap();
    let id = ThreadId(wait_for("the thread", || lab.run(&routine).thread_id).await);
    wait_for("the turn", || (lab.chat.thread(&id)?.status == ThreadStatus::Working).then_some(())).await;
    lab.chat.ask_later(&id, vec![unimux_chat::ApprovalQuestion::new("1", "Which?")]).await.unwrap();
    assert!(lab.service.engine.no_update(&run_id));
    factory.release_hold(TurnStatus::Completed);
    wait_for("the end of the turn", || workflows::at_rest(&lab.chat.thread(&id)?).then_some(())).await;
    tokio::time::sleep(Duration::from_millis(100)).await;
    let thread = lab.chat.thread(&id).unwrap();
    assert_eq!((thread.archived, thread.needs_you, thread.open_questions), (false, true, 1));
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
    lab.service.engine.turn_finished(&run, TurnResult::Done);
    lab.service.save(Routine { quiet: true, ..loud.clone() }).unwrap();
    assert_eq!(end(&run).await, json!({ "error": OVER }));
    assert_eq!(lab.run(&loud).status, RunStatus::Completed);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn nothing_runs_in_a_folder_the_user_does_not_trust_and_the_run_says_why() {
    let factory = ScriptedFactory::new(AdapterCaps::all());
    let (lab, ..) = untrusting_lab(factory.clone());
    let routine = saved(&lab.service, agent_target());
    let _ = lab.service.engine.run_now(&routine.id).await;
    let run = lab.run(&routine);
    assert_eq!((run.status, run.reason.as_deref()), (RunStatus::Failed, Some(FOLDER_UNTRUSTED)));

    let step = json!({ "kind": "prompt", "id": "a", "title": "", "target": { "kind": "agent", "agentRef": "builtin:claude" },
        "template": "Do it.", "outputs": "" });
    let workflow = json!({ "id": "", "name": "W", "projectId": "p", "trigger": "manual", "steps": [step] });
    let workflow = lab.service.workflows.save(serde_json::from_value(workflow).unwrap()).unwrap();
    let id = lab.service.workflows.run(&workflow.id, Default::default()).unwrap();
    let ended = || lab.service.workflows.runner.run(&id).filter(|run| !run.is_open());
    let run = wait_for("the end of the workflow", ended).await;
    assert_eq!(run.log[0].note.as_deref(), Some(FOLDER_UNTRUSTED));
    assert!(factory.calls().is_empty() && lab.chat.list(&ThreadFilter::default()).is_empty());
}

/// A provider whose sessions never start.
pub(super) struct NoSession;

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
    fn interrupt(&mut self) -> BoxFuture<'static, Result<(), ChatError>> {
        unreachable!()
    }
    fn respond(&mut self, _: RequestId, _: ApprovalDecision) -> BoxFuture<'_, Result<(), ChatError>> {
        unreachable!()
    }
    fn set_model(&mut self, _: unimux_chat::ModelChoice) -> BoxFuture<'_, Result<bool, ChatError>> {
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

pub(super) struct NoDeps;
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
    let to_claude = CellPrompt {
        project_id: "p",
        profile_id: "claude",
        last: None,
        name: "Report",
        prompt: "x",
        id: "one",
        keep: true,
        waits: false,
    };
    let send = async |last: Option<&str>, prompt: &str| {
        let prompt = CellPrompt { last, prompt, ..to_claude };
        send_to_cell(&lab.ctx, &team, prompt).await.map(|to| to.cell)
    };
    let cell = |id: &str| model::find(&lab.ctx.state.get(), id).unwrap();

    let first = send(None, "One").await.unwrap();
    let (project, grid, made) = cell(&first);
    assert_eq!((&grid["name"], &made["name"], &made["profileId"]), (&json!("Automations"), &json!("Report"), &json!("claude")));
    assert_eq!(made["startupPrompt"], json!("One"));
    assert_eq!(project["tabs"].as_array().unwrap().len(), 2);

    // It works: the prompt waits in its queue.
    lab.ctx.cells.set_alive(&first, true);
    assert_eq!(send(Some(&first), "Two").await.unwrap(), first);
    let queued = cell(&first).2["promptQueue"]["items"][0].clone();
    assert_eq!((&queued["text"], &queued["auto"], &queued["keep"]), (&json!("Two"), &json!(true), &json!(true)));
    let long = send(Some(&first), &"x".repeat(20_001)).await;
    assert!(long.unwrap_err().starts_with("Polecenie jest za długie"));

    // A new cell without a last one, and when that ended; all in one grid. The user's own click works during a pause too.
    let pause = |paused: bool| {
        let edit = move |state: &Value| {
            let mut state = state.clone();
            state["automation"]["paused"] = json!(paused);
            Ok(state)
        };
        lab.ctx.state.change(edit, None, false).unwrap();
    };
    pause(true);
    let second = send(None, "Three").await.unwrap();
    pause(false);
    lab.ctx.cells.set_alive(&first, false);
    let third = send(Some(&first), "Four").await.unwrap();
    assert!(first != second && second != third && first != third);
    assert_eq!(cell(&third).1["cells"].as_array().unwrap().len(), 3);

    let gone = send_to_cell(&lab.ctx, &team, CellPrompt { profile_id: "gone", ..to_claude }).await;
    assert_eq!(gone.map(|to| to.cell), Err("Profil tego zadania już nie istnieje.".into()));
}

/// The cell of a provider that is turned off is a plain shell: a prompt there would run as a command.
#[tokio::test]
async fn a_provider_that_is_turned_off_gets_no_prompt() {
    let (lab, _) = lab("agentMode=off,providers=on");
    let team =
        AutomationService::new(lab.ctx.state.clone(), Arc::new(NoDeps), Arc::new(now_ms), Arc::new(|f| drop(tokio::spawn(f))));
    let gemini_is = |enabled: bool| {
        let edit = |state: &Value| {
            let mut state = state.clone();
            state["profiles"] = json!([{ "id": "g", "name": "Gemini", "cli": "gemini" }]);
            state["settings"]["providers"] = json!({ "gemini": { "enabled": enabled } });
            Ok(state)
        };
        lab.ctx.state.change(edit, None, false).unwrap();
    };
    let send = async |last: Option<&str>| {
        let prompt = CellPrompt {
            project_id: "p",
            profile_id: "g",
            last,
            name: "Report",
            prompt: "x",
            id: "one",
            keep: true,
            waits: false,
        };
        send_to_cell(&lab.ctx, &team, prompt).await.map(|to| to.cell)
    };
    gemini_is(true);
    let cell = send(None).await.unwrap();
    lab.ctx.cells.set_alive(&cell, true);
    lab.ctx.cells.cli_starts(&cell, false, false);
    assert_eq!(send(Some(&cell)).await, Ok(cell.clone()));
    gemini_is(false);
    let off = Err("Dostawca tego profilu jest wyłączony, więc agent nie dostał polecenia.".to_string());
    assert_eq!([send(None).await, send(Some(&cell)).await], [off.clone(), off]);
    // Turned on again: a cell that started as a shell meanwhile still is one.
    gemini_is(true);
    lab.ctx.cells.cli_starts(&cell, false, false);
    lab.ctx.cells.starts_plain_shell(&cell);
    assert_ne!(send(Some(&cell)).await.unwrap(), cell);
}

/// Claude is not installed.
struct NoCli;
impl AutomationDeps for NoCli {
    fn create_worktree(&self, path: &str, name: &str) -> BoxFuture<'static, Result<Value, String>> {
        NoDeps.create_worktree(path, name)
    }
    fn remove_worktree(&self, path: &str, worktree: &Value) -> BoxFuture<'static, Result<(), String>> {
        NoDeps.remove_worktree(path, worktree)
    }
    fn start_cells(&self, _: &[String]) {}
    fn missing_cli(&self, profile_id: &str) -> Option<String> {
        Some(profile_id.into())
    }
    fn deliver(&self, cell: &str, notice: &str) -> BoxFuture<'static, Result<(), String>> {
        NoDeps.deliver(cell, notice)
    }
}

#[tokio::test]
async fn no_cell_is_made_for_a_cli_that_is_not_installed_or_while_unimux_quits() {
    let (lab, _) = lab("agentMode=off");
    let team = |deps: Arc<dyn AutomationDeps>| {
        AutomationService::new(lab.ctx.state.clone(), deps, Arc::new(now_ms), Arc::new(|f| drop(tokio::spawn(f))))
    };
    let send = async |team| {
        let prompt = CellPrompt {
            project_id: "p",
            profile_id: "claude",
            last: None,
            name: "Report",
            prompt: "x",
            id: "one",
            keep: true,
            waits: false,
        };
        send_to_cell(&lab.ctx, &team, prompt).await.map(|to| to.cell).unwrap_err()
    };
    assert_eq!(send(team(Arc::new(NoCli))).await, "Dostawca nie jest zainstalowany");
    lab.ctx.lifecycle.set_quitting();
    assert_eq!(send(team(Arc::new(NoDeps))).await, "The app is closing.");
    assert_eq!(lab.ctx.state.get()["projects"][0]["tabs"].as_array().unwrap().len(), 1);
}

/// The quit has stopped the services by then, so one that is made only now would never hear of it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn no_thread_script_or_workflow_starts_while_unimux_quits() {
    let (lab, factory) = lab("agentMode=on,dashboard=on");
    let routine = saved(&lab.service, agent_target());
    let steps = json!([{ "kind": "notify", "id": "n", "title": "", "text": "x" }]);
    let trigger = format!("routine:{}", routine.id);
    let workflow = json!({ "id": "", "name": "W", "projectId": "p", "trigger": trigger, "steps": steps });
    let workflow = lab.service.workflows.save(serde_json::from_value(workflow).unwrap()).unwrap();
    lab.ctx.lifecycle.set_quitting();

    lab.service.engine.run_now(&routine.id).await.unwrap();
    assert!(factory.calls().is_empty() && lab.chat.list(&ThreadFilter::default()).is_empty());
    assert_eq!(lab.run(&routine).status, RunStatus::Queued, "interrupted at the next start");
    lab.service.start_triggered(Trigger::Routine(routine.id.clone()), "p", BTreeMap::new(), None).await;
    assert_eq!(lab.service.workflows.run(&workflow.id, BTreeMap::new()), Err("The app is closing.".into()));
    assert!(lab.service.workflows.runner.runs(None).is_empty());

    let owner = ScriptOwner::Routine { id: routine.id, name: routine.name };
    let script = unimux_routines::ScriptRef { argv: vec!["node".into(), "a.js".into()], project_id: "p".into() };
    let outcome = scripts::run_check_script(&lab.ctx, owner, &script).await;
    assert_eq!((outcome.ok, outcome.message.as_deref()), (false, Some("unimux is closing.")));
}

// ---- 1.3.1: the model, the one thread and the flow of a routine ----

fn change(lab: &Lab, routine: &Routine, change: impl FnOnce(&mut Routine)) -> Routine {
    let mut now = lab.service.engine.list().into_iter().find(|now| now.id == routine.id).unwrap();
    change(&mut now);
    lab.service.save(now).unwrap()
}

fn with_model(model: &str) -> Option<RoutineModel> {
    Some(RoutineModel { provider: "claude".into(), model: Some(model.into()), effort: Some("high".into()) })
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn all_the_runs_of_a_routine_go_on_in_its_one_thread() {
    let (lab, factory) = lab("agentMode=on");
    let routine = saved(&lab.service, agent_target());
    let routine = change(&lab, &routine, |routine| (routine.one_thread, routine.model) = (true, with_model("opus")));
    let run = async |steps: Vec<ScriptStep>, wanted: RunStatus| {
        factory.push_turn(steps);
        let id = lab.service.engine.run_now(&routine.id).await.unwrap();
        lab.status(&routine, wanted).await;
        assert_eq!(lab.run(&routine).id, id);
        ThreadId(lab.run(&routine).thread_id.unwrap())
    };
    let completed = || vec![says(), ScriptStep::EndTurn(TurnStatus::Completed)];
    let first = run(completed(), RunStatus::Completed).await;
    let thread = |id: &ThreadId| lab.chat.thread(id).unwrap();
    assert_eq!(thread(&first).title, "Report", "without the time of the first run");
    assert_eq!((thread(&first).model.as_deref(), thread(&first).effort.as_deref()), (Some("opus"), Some("high")));

    // Another model by now: the next run works with it.
    change(&lab, &routine, |routine| routine.model = with_model("sonnet"));
    assert_eq!(run(completed(), RunStatus::Completed).await, first);
    assert_eq!(thread(&first).model.as_deref(), Some("sonnet"));
    // A quiet run without a word is over too, and the thread stays for the next one.
    assert_eq!(run(vec![ScriptStep::EndTurn(TurnStatus::Completed)], RunStatus::NoUpdate).await, first);
    // The tools of the thread name its first run.
    factory.push_turn(vec![ScriptStep::Hold]);
    lab.service.engine.run_now(&routine.id).await.unwrap();
    assert_eq!(lab.run(&routine).status, RunStatus::Running);
    let made_by = match thread(&first).automation {
        Some(AutomationOrigin::Routine { run_id, .. }) => run_id,
        other => panic!("{other:?}"),
    };
    assert_ne!(made_by, lab.run(&routine).id);
    assert_eq!((lab.service.no_update(&made_by), lab.service.no_update(&made_by)), (Ok(()), Ok(())));
    assert_eq!(lab.run(&routine).status, RunStatus::NoUpdate);
    factory.release_hold(TurnStatus::Completed);
    wait_for("the end of the turn", || workflows::at_rest(&thread(&first)).then_some(())).await;
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert!(!thread(&first).archived);

    // The user put the thread away: the next run begins a new one, and that is the one from then on.
    lab.chat.archive(&first, true).await.unwrap();
    let second = run(completed(), RunStatus::Completed).await;
    assert_ne!(second, first);
    assert_eq!(run(completed(), RunStatus::Completed).await, second);
}

/// Left open it would hold back every later run.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_run_whose_message_was_taken_out_of_the_queue_is_over() {
    let (lab, factory) = lab("agentMode=on");
    let routine = saved(&lab.service, agent_target());
    let routine = change(&lab, &routine, |routine| routine.one_thread = true);
    factory.push_turn(vec![says(), ScriptStep::EndTurn(TurnStatus::Completed)]);
    lab.service.engine.run_now(&routine.id).await.unwrap();
    lab.status(&routine, RunStatus::Completed).await;
    let thread = ThreadId(lab.run(&routine).thread_id.unwrap());

    // The user talks to the agent there when the next run comes.
    factory.push_turn(vec![ScriptStep::Hold]);
    let words = UserInput { text: "And you?".into(), attachments: Vec::new() };
    lab.chat.send(&thread, words, SendMode::Queue).await.unwrap();
    lab.service.engine.run_now(&routine.id).await.unwrap();
    assert!(lab.chat.has_queued(&thread).await);
    assert_eq!(lab.run(&routine).status, RunStatus::Running);
    lab.chat.set_queue(&thread, Vec::new()).await.unwrap();
    factory.release_hold(TurnStatus::Completed);
    lab.status(&routine, RunStatus::Failed).await;
    assert_eq!(lab.run(&routine).reason.as_deref(), Some("stopped"));
}

fn flow(lab: &Lab, steps: Value) -> Workflow {
    let workflow = json!({ "id": "", "name": "W", "projectId": "p", "trigger": "manual", "steps": steps });
    lab.service.workflows.save(serde_json::from_value(workflow).unwrap()).unwrap()
}

fn clock_of(lab: &Lab, workflow: &Workflow) -> Routine {
    let target = json!({ "kind": "workflow", "workflowId": workflow.id, "projectId": "p" });
    let clock = json!({ "id": "", "name": "Clock", "enabled": true, "target": target, "prompt": "",
        "schedule": { "kind": "daily", "time": "08:00" } });
    lab.service.save(serde_json::from_value(clock).unwrap()).unwrap()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_routine_starts_a_flow_and_its_run_ends_with_the_one_of_the_flow() {
    let (lab, _factory) = lab("agentMode=on");
    let approval = json!([{ "kind": "approval", "id": "a", "title": "Go on", "text": "Go on?" }]);
    let workflow = flow(&lab, approval);
    let clock = clock_of(&lab, &workflow);
    for (yes, wanted) in [(true, RunStatus::Completed), (false, RunStatus::Completed)] {
        lab.service.engine.run_now(&clock.id).await.unwrap();
        let run = lab.run(&clock);
        assert_eq!(run.status, RunStatus::Running);
        let of_flow = run.workflow_run_id.unwrap();
        let waits = || lab.service.workflows.waiting_approvals().into_iter().any(|run| run.run_id == of_flow).then_some(());
        wait_for("the approval", waits).await;
        assert!(lab.service.workflows.approve(&of_flow, "a", yes, None).await);
        lab.status(&clock, wanted).await;
    }
    // The user cancels it.
    lab.service.engine.run_now(&clock.id).await.unwrap();
    let of_flow = lab.run(&clock).workflow_run_id.unwrap();
    assert!(lab.service.workflows.cancel(&of_flow).await);
    lab.status(&clock, RunStatus::Failed).await;
    assert_eq!(lab.run(&clock).reason.as_deref(), Some("stopped"));

    // One run of a flow at a time: the user has started it themselves.
    lab.service.workflows.run(&workflow.id, BTreeMap::new()).unwrap();
    assert!(lab.service.engine.run_now(&clock.id).await.is_err());
    let run = lab.run(&clock);
    assert_eq!((run.status, run.reason.as_deref()), (RunStatus::Skipped, Some("overlap")));

    // The flow takes its clock with it.
    let router = router(&lab.ctx);
    assert_eq!(invoke(&router, "workflows:remove", vec![json!(workflow.id)]).await, json!({ "ok": true }));
    assert!(lab.service.engine.list().is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_flow_taken_up_again_ends_the_run_of_its_clock_well_and_gives_it_its_name() {
    let (lab, factory) = lab("agentMode=on");
    let router = router(&lab.ctx);
    let step = json!({ "kind": "prompt", "id": "a", "title": "", "target": { "kind": "agent", "agentRef": "builtin:claude" },
        "template": "Look.", "outputs": "" });
    let workflow = flow(&lab, json!([step]));
    let clock = change(&lab, &clock_of(&lab, &workflow), |clock| clock.name = "W".into());
    clock_of(&lab, &workflow);
    let renamed = json!(Workflow { name: "Release".into(), ..workflow });
    assert_eq!(invoke(&router, "workflows:save", vec![renamed]).await["ok"], true);
    let names: Vec<_> = lab.service.engine.list().into_iter().map(|routine| routine.name).collect();
    assert_eq!(names, ["Release", "Clock"], "a name the user gave stays");

    factory.push_turn(vec![ScriptStep::Hold]);
    lab.service.engine.run_now(&clock.id).await.unwrap();
    let of_flow = lab.run(&clock).workflow_run_id.unwrap();
    let works = || lab.service.workflows.runner.run(&of_flow).filter(|run| run.worker().is_some());
    wait_for("the turn", works).await;
    factory.release_hold(TurnStatus::Interrupted);
    lab.status(&clock, RunStatus::Failed).await;
    assert_eq!(invoke(&router, "workflows:retry", vec![json!(of_flow)]).await, json!({ "ok": true }));
    lab.status(&clock, RunStatus::Completed).await;
    let of_day = lab.service.calendar(lab.run(&clock).due_at, lab.run(&clock).due_at + 1);
    assert_eq!(of_day.len(), 1);
    assert_eq!(json!(of_day[0].state), "completed");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn what_a_request_brings_is_a_variable_of_the_flow() {
    let (lab, factory) = lab("agentMode=on");
    let step = json!({ "kind": "prompt", "id": "a", "title": "", "target": { "kind": "agent", "agentRef": "builtin:claude" },
        "template": "Look at this: {{payload}}", "outputs": "" });
    let workflow = flow(&lab, json!([step]));
    let clock = clock_of(&lab, &workflow);
    let clock = change(&lab, &clock, |clock| clock.schedule = unimux_routines::Schedule::Webhook);
    lab.service.engine.set_enabled(true);
    let token = lab.service.engine.hook_token(&clock.id, false).unwrap();
    let started = lab.service.engine.start_by_hook(&clock.id, token.as_bytes(), "build 42 is red");
    assert_eq!(started.status(), 202);
    lab.status(&clock, RunStatus::Completed).await;
    let calls = factory.calls().join("\n");
    assert!(calls.contains("Look at this: ") && calls.contains("```text\nbuild 42 is red\n```"), "{calls}");
    // A request that brings nothing: the agent does not read the name of the variable.
    assert_eq!(lab.service.engine.start_by_hook(&clock.id, token.as_bytes(), "").status(), 202);
    lab.status(&clock, RunStatus::Completed).await;
    let calls = factory.calls().join("\n");
    assert!(calls.matches("Look at this: ").count() == 2 && !calls.contains("{{payload}}"), "{calls}");
}
