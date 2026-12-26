use std::collections::BTreeMap;

use serde_json::json;
use unimux_chat::testing::{FakeDeps, ScriptStep, ScriptedFactory, command_request, input, pid};
use unimux_chat::{AdapterCaps, ChatService, SendMode, StartThreadRequest, ThreadId, TurnStatus};
use unimux_core::dev_overrides::DevOverrides;
use unimux_platform::taskbar::CellRuntime;
use unimux_routines::Workflow;

use super::*;
use crate::chat_wiring::tests::{TestContext, test_context_with};
use crate::commands::os::NoticeTarget;
use crate::dashboard::tests::wait_for;
use crate::routines::{RoutineService, RunObserver};

/// The question of the quit, as the lifecycle decides it.
fn holds_quit(ctx: &AppContext) -> bool {
    asks_when_working(ctx) && works(ctx)
}

struct Lab {
    ctx: TestContext,
    chat: Arc<ChatService>,
    factory: Arc<ScriptedFactory>,
}

/// The projects `p` and `q`, with the hooks of the app.
fn lab() -> Lab {
    let project = |id: &str| json!({ "id": id, "name": id, "path": format!("C:/work/{id}"), "tabs": [], "archive": [] });
    let state = json!({ "version": 1, "projects": [project("p"), project("q")], "profiles": [],
        "automation": { "paused": false, "tasks": [], "messages": [], "events": [] },
        "settings": { "language": "en", "confirmCloseWorking": true } });
    let on = DevOverrides { features: Some("agentMode=on".into()), ..DevOverrides::default() };
    let ctx = test_context_with(on, state);
    let factory = ScriptedFactory::new(AdapterCaps::all());
    let deps = FakeDeps::default().with_project_root("p", "C:/work/p").with_project_root("q", "C:/work/q");
    let chat = ChatService::with_factory(Arc::new(deps), ctx.data_dir.clone(), factory.clone());
    chat.observe(RunObserver::new(&ctx));
    assert!(ctx.chat.set(chat.clone()).is_ok());
    wire(&ctx);
    Lab { ctx, chat, factory }
}

impl Lab {
    /// A thread whose first turn does `step`.
    async fn thread(&self, project: &str, title: &str, step: ScriptStep) -> ThreadId {
        self.factory.push_turn(vec![step]);
        let request = StartThreadRequest {
            project_id: project.into(),
            provider: Some(pid("claude")),
            title: Some(title.into()),
            initial_message: Some(input("work")),
            ..Default::default()
        };
        let id = self.chat.start(request).await.unwrap().id;
        self.turn_taken().await;
        id
    }

    /// The last scripted turn has begun: the next message gets the next one.
    async fn turn_taken(&self) {
        wait_for("the start of the scripted turn", || self.factory.turns_taken().then_some(())).await;
    }

    async fn status(&self, thread: &ThreadId, wanted: ThreadStatus) {
        let there = || (self.chat.thread(thread).unwrap().status == wanted).then_some(());
        wait_for(&format!("status {wanted:?} of the thread"), there).await;
    }

    fn change(&self, change: impl Fn(&mut Value)) {
        let edit = |state: &Value| {
            let mut state = state.clone();
            change(&mut state);
            Ok(state)
        };
        self.ctx.state.change(edit, None, false).unwrap();
    }

    fn workflow(&self, project: &str, name: &str, steps: Value) -> String {
        let workflow = json!({ "id": "", "name": name, "projectId": project, "trigger": "manual", "steps": steps });
        let service = RoutineService::ensure(&self.ctx);
        let saved: Workflow = service.workflows.save(serde_json::from_value(workflow).unwrap()).unwrap();
        service.workflows.run(&saved.id, BTreeMap::new()).unwrap()
    }
}

fn prompt() -> Value {
    json!({ "kind": "prompt", "id": "a", "title": "", "target": { "kind": "agent", "agentRef": "builtin:claude" },
        "template": "Do it.", "outputs": "" })
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn threads_in_a_turn_hold_the_quit_and_the_ones_that_wait_or_rest_do_not() {
    let lab = lab();
    assert_eq!(collect(&lab.ctx), ChatWork::default());
    let rests = lab.thread("p", "Rests", ScriptStep::EndTurn(TurnStatus::Completed)).await;
    lab.status(&rests, ThreadStatus::Idle).await;
    let asks = lab.thread("p", "Asks", ScriptStep::Approval(command_request())).await;
    lab.status(&asks, ThreadStatus::NeedsYou).await;
    assert!(!holds_quit(&lab.ctx), "it waits for the user, like a cell that does");
    let work = json!(collect(&lab.ctx));
    let since = work["threads"][0]["askingSince"].as_i64().unwrap();
    assert!(since > 0);
    assert_eq!(
        work,
        json!({ "threads": [{ "id": asks.0, "projectId": "p", "label": "Asks", "askingSince": since }], "runs": [] })
    );
    assert!(!crate::background::alive(&lab.ctx).works, "nor does the close of the window ask for it");
    let second = lab.thread("q", "Asks too", ScriptStep::Approval(command_request())).await;
    lab.status(&second, ThreadStatus::NeedsYou).await;
    let first = Some(NoticeTarget::Thread { thread_id: asks.0.clone() });
    assert_eq!(crate::background::longest_waiting(&lab.ctx), first, "the menu of the icon opens the one that waits longest");

    let works = lab.thread("q", "", ScriptStep::Hold).await;
    lab.status(&works, ThreadStatus::Working).await;
    assert!(holds_quit(&lab.ctx) && crate::background::alive(&lab.ctx).works);
    let work = collect(&lab.ctx);
    assert_eq!(work.names_in("p"), ["Asks"]);
    assert_eq!(work.threads.iter().filter(|t| t.id == works.0 && t.asking_since.is_none()).count(), 1);
    lab.change(|s| s["settings"]["confirmCloseWorking"] = json!(false));
    assert!(!holds_quit(&lab.ctx), "the setting is off");
}

/// The menu of the icon opens it, also a run at an approval and a cell.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_one_that_waits_longest_comes_first_whatever_it_is() {
    let lab = lab();
    let cell = json!({ "id": "c", "profileId": "claude" });
    lab.change(|s| {
        s["profiles"] = json!([{ "id": "claude", "cli": "claude" }]);
        s["projects"][1]["tabs"] = json!([{ "id": "t", "cells": [cell] }]);
    });
    let os = lab.ctx.os.get_or_init(|| crate::commands::os::OsService::new(&lab.ctx)).clone();
    lab.ctx.cells.set_alive("c", true);
    let approval = json!({ "kind": "approval", "id": "ok", "title": "", "text": "Go on?" });
    let run = lab.workflow("p", "Waits", json!([approval]));
    let runner = &RoutineService::ensure(&lab.ctx).workflows.runner;
    let at_approval = || (runner.run(&run).unwrap().status == RunState::WaitingApproval).then_some(());
    wait_for("the approval", at_approval).await;
    let since = runner.run(&run).unwrap().log.last().unwrap().started_at;
    // The next one waits later by the clock.
    wait_for("the clock", || (unimux_core::time::now_ms() > since).then_some(())).await;
    os.taskbar.status("c", CellRuntime::new("waiting", Some("attention")), None);
    let first = crate::background::longest_waiting(&lab.ctx).unwrap();
    let NoticeTarget::Workflow { project_id, run_id, .. } = first else { panic!("{first:?}") };
    assert_eq!((project_id.as_str(), run_id.as_deref()), ("p", Some(run.as_str())));
    assert!(runner.cancel(&run).await);
    wait_for("the end of the run", || runner.waiting_approvals().is_empty().then_some(())).await;
    let first = crate::background::longest_waiting(&lab.ctx);
    assert_eq!(first, Some(NoticeTarget::Cell { cell_id: "c".into() }));
    // The clock of the scripted chats stands years ago.
    let asks = lab.thread("p", "Asks", ScriptStep::Approval(command_request())).await;
    lab.status(&asks, ThreadStatus::NeedsYou).await;
    assert_eq!(crate::background::longest_waiting(&lab.ctx), Some(NoticeTarget::Thread { thread_id: asks.0 }));
}

/// The page leaves such a run out of the names, so a question would come up with nobody in it.
#[test]
fn a_run_whose_cell_asks_the_user_does_not_work() {
    let run = |worker: &str| BusyRun {
        id: "r".into(),
        project_id: "p".into(),
        label: "Release".into(),
        worker: Some(worker.into()),
        waits: false,
    };
    let work = |worker: &str| ChatWork { threads: Vec::new(), runs: vec![run(worker)] };
    let asks = |cell: &str| cell == "asks";
    assert!(!work("cell:asks").works(asks));
    assert!(work("cell:works").works(asks) && work("asks").works(asks));
}

/// 1.3.0: with the automations paused their time comes and passes; a chat that goes on by itself was asked for in the chat.
#[tokio::test]
async fn only_what_really_starts_by_itself_counts() {
    use crate::background::{alive, next_resume};
    let lab = lab();
    let service = RoutineService::ensure(&lab.ctx);
    let routine = json!({ "id": "", "name": "Report", "enabled": true, "prompt": "Write it.",
        "target": { "kind": "agent", "agentRef": "builtin:claude", "projectId": "p" },
        "schedule": { "kind": "daily", "time": "08:00" } });
    service.save(serde_json::from_value(routine).unwrap()).unwrap();
    service.settings_changed(&json!({ "routinesEnabled": true }));
    assert!(alive(&lab.ctx).schedule && !alive(&lab.ctx).resumes);
    lab.change(|s| s["automation"]["paused"] = json!(true));
    assert!(!alive(&lab.ctx).schedule);
    assert_eq!(next_resume(&lab.ctx), None);

    // The chats as another run left them.
    let mut chats = Vec::new();
    for (title, at) in [("Later", Some(9)), ("Next", Some(5)), ("Rests", None)] {
        let id = lab.thread("p", title, ScriptStep::EndTurn(TurnStatus::Completed)).await;
        lab.status(&id, ThreadStatus::Idle).await;
        let mut chat = json!(lab.chat.thread(&id).unwrap());
        (chat["title"], chat["resumeAt"]) = (json!(title), json!(at));
        chats.push(chat);
    }
    let next = test_context_with(
        DevOverrides { features: Some("agentMode=on".into()), ..Default::default() },
        (*lab.ctx.state.get()).clone(),
    );
    let folder = next.data_dir.join("chat");
    std::fs::create_dir_all(&folder).unwrap();
    std::fs::write(folder.join("threads.json"), json!({ "version": 1, "threads": chats }).to_string()).unwrap();
    let service = ChatService::with_factory(Arc::new(FakeDeps::default()), next.data_dir.clone(), lab.factory.clone());
    assert!(next.chat.set(service).is_ok());
    let alive = alive(&next);
    assert!(alive.resumes && !alive.schedule, "{alive:?}");
    assert_eq!(next_resume(&next), Some(json!({ "name": "Next", "at": 5 })));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_run_counts_while_it_goes_on_and_not_while_it_waits_for_the_user() {
    let lab = lab();
    let approval = json!({ "kind": "approval", "id": "ok", "title": "", "text": "Go on?" });
    let waits = lab.workflow("p", "Waits", json!([approval]));
    let service = RoutineService::ensure(&lab.ctx);
    let runner = &service.workflows.runner;
    let status = |run: &str, wanted| (runner.run(run).unwrap().status == wanted).then_some(());
    wait_for("the approval", || status(&waits, RunState::WaitingApproval)).await;
    let work = collect(&lab.ctx);
    assert_eq!(json!(work.runs), json!([{ "id": waits, "projectId": "p", "label": "Waits", "waits": true }]));
    assert_eq!(work.names_in("p"), ["Waits"], "it ends with its project");
    assert!(!holds_quit(&lab.ctx), "it outlives the restart");

    lab.factory.push_turn(vec![ScriptStep::Hold]);
    let runs = lab.workflow("p", "Release", json!([prompt()]));
    let worker = wait_for("the thread of the step", || runner.run(&runs).unwrap().worker().map(str::to_string)).await;
    lab.status(&ThreadId(worker.clone()), ThreadStatus::Working).await;
    let mut work = collect(&lab.ctx);
    work.runs.retain(|run| !run.waits);
    let run = BusyRun { id: runs.clone(), project_id: "p".into(), label: "Release".into(), worker: Some(worker), waits: false };
    assert_eq!(work.runs, [run]);
    assert_eq!(work.names_in("p").len(), 1, "the run and its thread are one");
    assert!(holds_quit(&lab.ctx));
    lab.factory.release_hold(TurnStatus::Completed);
    wait_for("the end", || status(&runs, RunState::Completed)).await;
    assert!(collect(&lab.ctx).runs.iter().all(|run| run.waits));
}

#[tokio::test]
async fn a_routine_that_only_starts_counts() {
    let lab = lab();
    let service = RoutineService::ensure(&lab.ctx);
    let routine = json!({ "id": "", "name": "Report", "enabled": true, "prompt": "Write it.",
        "target": { "kind": "agent", "agentRef": "builtin:claude", "projectId": "p" },
        "schedule": { "kind": "daily", "time": "08:00" } });
    let routine = service.save(serde_json::from_value(routine).unwrap()).unwrap();
    lab.factory.push_turn(vec![ScriptStep::EndTurn(TurnStatus::Completed)]);
    let mut start = Box::pin(service.engine.run_now(&routine.id));
    assert!(futures::poll!(&mut start).is_pending());
    let runs = collect(&lab.ctx).runs;
    assert_eq!((runs.len(), runs[0].label.as_str(), runs[0].project_id.as_str()), (1, "Report", "p"));
    assert!(holds_quit(&lab.ctx));
    start.await.unwrap();
    wait_for("the end of the start", || collect(&lab.ctx).runs.is_empty().then_some(())).await;
}

/// Git takes seconds for the worktree of a thread, which is in the index already.
#[tokio::test]
async fn a_thread_whose_worktree_is_still_made_counts_once() {
    let lab = lab();
    let service = RoutineService::ensure(&lab.ctx);
    let routine = json!({ "id": "", "name": "Report", "enabled": true, "prompt": "Write it.",
        "target": { "kind": "agent", "agentRef": "builtin:claude", "projectId": "p" },
        "schedule": { "kind": "daily", "time": "08:00" } });
    let routine = service.save(serde_json::from_value(routine).unwrap()).unwrap();
    let mut queued = Box::pin(service.engine.run_now(&routine.id));
    assert!(futures::poll!(&mut queued).is_pending());
    let run = service.engine.history(&routine.id)[0].id.clone();
    let request = |project: &str, automation| StartThreadRequest {
        project_id: project.into(),
        provider: Some(pid("claude")),
        automation,
        worktree: true,
        initial_message: Some(input("Fix the  login\nplease")),
        ..Default::default()
    };
    let origin = AutomationOrigin::Routine { routine_id: routine.id.clone(), run_id: run };
    let mut starts = [request("q", None), request("p", Some(origin))].map(|request| Box::pin(lab.chat.start(request)));
    for start in &mut starts {
        assert!(futures::poll!(start).is_pending());
    }
    assert_eq!(lab.chat.list(&ThreadFilter::default()).len(), 2);

    assert!(holds_quit(&lab.ctx));
    let work = collect(&lab.ctx);
    assert_eq!((work.names_in("q"), work.names_in("p")), (vec!["Fix the login".to_string()], vec!["Fix the login".to_string()]));
    let of_run = work.threads.iter().find(|t| t.project_id == "p").unwrap();
    assert_eq!((work.threads.len(), work.runs.len(), work.runs[0].worker.as_ref()), (2, 1, Some(&of_run.id)));

    drop(queued);
    for start in starts {
        let thread = start.await.unwrap().id;
        lab.status(&thread, ThreadStatus::Idle).await;
    }
    assert!(collect(&lab.ctx).threads.is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_removed_project_takes_its_threads_and_runs_with_it() {
    let lab = lab();
    // One after the other: the threads take their turns from one list.
    let works = lab.thread("p", "Works", ScriptStep::Hold).await;
    lab.status(&works, ThreadStatus::Working).await;
    let asks = lab.thread("p", "Asks", ScriptStep::Approval(command_request())).await;
    lab.status(&asks, ThreadStatus::NeedsYou).await;
    let other = lab.thread("q", "Other", ScriptStep::Hold).await;
    lab.status(&other, ThreadStatus::Working).await;
    let approval = json!({ "kind": "approval", "id": "ok", "title": "", "text": "Go on?" });
    let run = lab.workflow("p", "Waits", json!([approval]));

    // Another change of the projects stops nothing.
    lab.change(|s| s["projects"][0]["name"] = json!("New"));
    lab.change(|s| {
        s["projects"].as_array_mut().unwrap().remove(0);
    });
    for id in [&works, &asks] {
        lab.status(id, ThreadStatus::Stopped).await;
        wait_for("the archive", || lab.chat.thread(id).unwrap().archived.then_some(())).await;
    }
    let runner = RoutineService::ensure(&lab.ctx).workflows.runner.clone();
    assert_eq!(runner.run(&run).unwrap().status, RunState::Cancelled);
    let other = lab.chat.thread(&other).unwrap();
    assert!(!other.archived && other.status == ThreadStatus::Working, "{other:?}");
}

/// The list leaves archived threads out, but the user can open one and write in it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_archived_thread_that_works_counts_and_ends_with_its_project() {
    let lab = lab();
    let mut threads = Vec::new();
    for title in ["Works", "Waits for a message", "Closed"] {
        let thread = lab.thread("p", title, ScriptStep::EndTurn(TurnStatus::Completed)).await;
        lab.status(&thread, ThreadStatus::Idle).await;
        lab.chat.archive(&thread, true).await.unwrap();
        threads.push(thread);
    }
    let [works, rests, closed] = threads.try_into().unwrap();
    assert!(!holds_quit(&lab.ctx));
    lab.factory.push_turn(vec![ScriptStep::EndTurn(TurnStatus::Completed)]);
    lab.chat.send(&rests, input("go"), SendMode::Queue).await.unwrap();
    lab.turn_taken().await;
    lab.status(&rests, ThreadStatus::Idle).await;
    lab.factory.push_turn(vec![ScriptStep::Hold]);
    lab.chat.send(&works, input("go"), SendMode::Queue).await.unwrap();
    lab.status(&works, ThreadStatus::Working).await;
    assert!(lab.chat.thread(&works).unwrap().archived);
    assert!(holds_quit(&lab.ctx));
    assert_eq!(collect(&lab.ctx).names_in("p"), ["Works"]);

    let before = lab.chat.thread(&closed).unwrap();
    lab.change(|s| {
        s["projects"].as_array_mut().unwrap().remove(0);
    });
    lab.status(&works, ThreadStatus::Stopped).await;
    wait_for("the end of the sessions", || [&works, &rests].iter().all(|t| !lab.chat.is_live(t)).then_some(())).await;
    assert_eq!(lab.chat.thread(&closed).unwrap(), before);
    assert_eq!(collect(&lab.ctx), ChatWork::default());
}

/// 1.3.0: a prompt in the queue of a cell is still there after a quit, so its run must not hold unimux open for days.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_routine_whose_prompt_waits_in_a_cell_does_not_hold_the_quit() {
    let lab = lab();
    let run = json!({ "id": "waits", "routineId": "r", "dueAt": 1, "startedAt": 1, "status": "queued", "cellId": "c" });
    let routine = json!({ "id": "r", "name": "Report", "enabled": false, "prompt": "Go.",
        "target": { "kind": "cell", "projectId": "p", "profileId": "claude", "cellMode": "reuse" },
        "schedule": { "kind": "daily", "time": "08:00" } });
    let folder = lab.ctx.data_dir.join("automation");
    std::fs::create_dir_all(&folder).unwrap();
    let file = json!({ "version": 1, "routines": [routine], "runs": [run] });
    std::fs::write(folder.join("routines.json"), file.to_string()).unwrap();
    let service = RoutineService::ensure(&lab.ctx);
    assert_eq!(service.engine.in_cells().len(), 1);
    assert!(!holds_quit(&lab.ctx) && collect(&lab.ctx).runs.is_empty());
}
