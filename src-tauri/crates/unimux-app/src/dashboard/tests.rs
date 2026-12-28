use std::time::Instant;

use parking_lot::Mutex;
use serde_json::Value;
use unimux_core::dev_overrides::DevOverrides;
use unimux_core::startup_timing::{StartupLog, StartupTimer};
use unimux_dashboard::apply::RefreshResult;
use unimux_dashboard::model::{CardBody, CardSize, OwnerKind, ParseMode, RefreshSpec};
use unimux_ipc::{Call, Caller, Contract, EventSink, Guard, IpcError, Reply, Router, RouterBuilder, Target};

use super::*;

struct Open;
impl Guard for Open {
    fn allowed(&self, _: &Caller, _: Target<'_>) -> bool {
        true
    }
}

/// Records every event as `(label, name, arguments)`.
#[derive(Default)]
pub(crate) struct Seen(Mutex<Vec<(String, String, Value)>>);

impl Seen {
    /// The arguments of the events of a name.
    pub(crate) fn of(&self, event: &str) -> Vec<Value> {
        self.0.lock().iter().filter(|(_, name, _)| name == event).map(|(.., args)| args.clone()).collect()
    }
}

impl EventSink for Seen {
    fn app_windows(&self) -> Vec<String> {
        vec!["main".into(), "detached-1".into()]
    }
    fn emit_to(&self, label: &str, event: &str, payload: &Value) {
        self.0.lock().push((label.into(), event.into(), payload.clone()));
    }
}

pub(super) struct Rig {
    dir: tempfile::TempDir,
    pub(super) ctx: Arc<AppContext>,
    router: Router,
}

/// A context over a scratch data dir with `features` as MC_FEATURES, and a router with the dashboard channels.
pub(super) fn rig(features: &str) -> Rig {
    rig_over(features, json!({"version": 1, "projects": []}))
}

/// [`rig`] over `state`, with a started service whose events are recorded.
pub(super) fn rig_with(features: &str, state: Value) -> (Rig, Arc<Seen>) {
    let rig = rig_over(features, state);
    let seen = watched(&rig.ctx);
    (rig, seen)
}

/// Gives a context a service whose events are recorded.
pub(crate) fn watched(ctx: &Arc<AppContext>) -> Arc<Seen> {
    watched_with(ctx, Box::new(|| ScriptVars { vars: unimux_dashboard::scripts::scrubbed_env(), late: false }))
}

/// [`watched`] whose scripts have the environment `env` gives.
pub(super) fn watched_with(ctx: &Arc<AppContext>, env: ScriptEnv) -> Arc<Seen> {
    let seen = Arc::new(Seen::default());
    assert!(ctx.dashboard.set(DashboardService::new(ctx, Arc::new(Events::new(seen.clone())), env)).is_ok());
    seen
}

/// Waits for what another task does.
pub(crate) async fn wait_for<T>(what: &str, found: impl Fn() -> Option<T>) -> T {
    let started = Instant::now();
    loop {
        if let Some(found) = found() {
            return found;
        }
        assert!(started.elapsed() < Duration::from_secs(30), "no {what}");
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
}

pub(super) fn rig_over(features: &str, state: Value) -> Rig {
    let dir = tempfile::tempdir().unwrap();
    let ctx = AppContext::new(
        dir.path().to_path_buf(),
        DevOverrides { features: Some(features.to_string()), offscreen: true, ..DevOverrides::default() },
        Arc::new(RollingLog::crash_log(dir.path())),
        Arc::new(StartupTimer::new(Instant::now())),
        Arc::new(StartupLog::new(dir.path().join("startup.log"), "")),
        state,
    );
    let mut builder = RouterBuilder::new(Contract::embedded());
    crate::commands::dashboard::register(&mut builder, &ctx);
    assert!(builder.errors().is_empty(), "{:?}", builder.errors());
    Rig { dir, ctx, router: builder.build(Arc::new(Open)) }
}

impl Rig {
    pub(super) async fn invoke(&self, channel: &str, args: Vec<Value>) -> Result<Value, IpcError> {
        let caller = Caller::new("main", "http://tauri.localhost/index.html");
        match self.router.invoke(Call::new(channel, caller, args)).await? {
            Reply::Json(v) => Ok(v),
            other => panic!("{other:?}"),
        }
    }

    fn file(&self) -> Value {
        serde_json::from_slice(&std::fs::read(self.dir.path().join("dashboard/dashboard-v1.json")).unwrap()).unwrap()
    }
}

fn text(markdown: &str) -> CardBody {
    CardBody::Text { markdown: markdown.into() }
}

pub(super) fn add(id: &str) -> Change {
    Change::Add {
        id: id.into(),
        project_id: Some("p".into()),
        title: id.to_uppercase(),
        request: String::new(),
        size: Some(CardSize::Small),
        cols: None,
        rows: None,
        body: text("x"),
        position: None,
    }
}

pub(super) fn agent() -> Actor {
    Actor::agent(OwnerKind::Cell, "c1")
}

fn ids(dashboard: &Value) -> Vec<&str> {
    dashboard["cards"].as_array().unwrap().iter().map(|c| c["id"].as_str().unwrap()).collect()
}

#[tokio::test]
async fn user_changes_go_through_apply_and_emit_the_revision() {
    let (rig, seen) = rig_with("dashboard=on", json!({"version": 1, "projects": []}));
    let service = rig.ctx.dashboard.get().unwrap().clone();
    service.apply(add("a"), &agent()).unwrap();
    service.apply(add("b"), &agent()).unwrap();
    seen.0.lock().clear();

    let answer = rig.invoke("dashboard:change", vec![json!({ "kind": "move", "id": "b", "position": 0 })]).await.unwrap();
    assert_eq!(answer["ok"], json!(true));
    assert_eq!(ids(&answer["dashboard"]), ["b", "a"]);
    assert_eq!(*seen.0.lock(), [("main".to_string(), "dashboard:changed".to_string(), json!([3]))]);
    assert_eq!(rig.invoke("dashboard:get", vec![]).await.unwrap(), answer["dashboard"]);
    assert_eq!(ids(&rig.file()), ["b", "a"]);

    // A refused change is an answer, not an error, and nothing is told.
    let answer = rig.invoke("dashboard:change", vec![json!({ "kind": "remove", "id": "x" })]).await.unwrap();
    assert_eq!(answer, json!({ "ok": false, "refusal": { "code": "unknownCard", "detail": "card x not found" } }));
    assert_eq!(seen.0.lock().len(), 1);
    rig.ctx.saver.stop();
}

#[tokio::test]
async fn the_user_cannot_add_cards() {
    let rig = rig("dashboard=on");
    let add = json!({ "kind": "add", "id": "a", "title": "A", "request": "", "size": "small", "body": { "kind": "text", "markdown": "x" } });
    let answer = rig.invoke("dashboard:change", vec![add]).await.unwrap();
    assert_eq!((answer["ok"].clone(), answer["refusal"]["code"].clone()), (json!(false), json!("notOwner")));
    assert!(rig.invoke("dashboard:change", vec![json!({ "kind": "explode" })]).await.is_err());
    assert_eq!(rig.ctx.dashboard.get().unwrap().snapshot().revision, 0);
    rig.ctx.saver.stop();
}

#[tokio::test]
async fn feature_off_answers_an_empty_read_only_dashboard_and_starts_nothing() {
    let rig = rig("dashboard=off");
    let empty = json!({ "version": 1, "revision": 0, "cards": [], "pages": [], "readOnly": true, "readOnlyCause": "off" });
    assert_eq!(rig.invoke("dashboard:get", vec![]).await.unwrap(), empty);
    let answer = rig.invoke("dashboard:change", vec![json!({ "kind": "remove", "id": "a" })]).await.unwrap();
    assert_eq!(answer["refusal"], json!({ "code": "readOnly", "detail": "the dashboard is switched off in the settings" }));
    assert!(rig.ctx.dashboard.get().is_none());
    assert!(!rig.dir.path().join("dashboard").exists());
    rig.ctx.saver.stop();
}

/// On tokio's clock: the time passes while nothing runs.
#[tokio::test(start_paused = true)]
async fn refresh_results_reach_the_file_at_most_every_60_seconds() {
    let rig = rig("dashboard=on");
    let service = DashboardService::get_or_start(&rig.ctx).unwrap();
    assert!(Arc::ptr_eq(&service, &DashboardService::get_or_start(&rig.ctx).unwrap()));
    service.apply(add("a"), &agent()).unwrap();
    let refresh = RefreshSpec { argv: vec!["node".into()], every_seconds: 60, parse: ParseMode::Auto };
    service.apply(Change::SetRefresh { id: "a".into(), refresh: Some(refresh) }, &agent()).unwrap();
    let result =
        |markdown: &str| Change::RefreshResult { id: "a".into(), at: 1, result: RefreshResult::Ok { body: text(markdown) } };
    let saved = |rig: &Rig| {
        let file = rig.file();
        (file["revision"].as_u64().unwrap(), file["cards"][0]["body"]["markdown"].as_str().unwrap().to_string())
    };
    let seconds = |s| tokio::time::sleep(Duration::from_secs(s));

    service.apply(result("one"), &Actor::runner()).unwrap();
    seconds(10).await;
    service.apply(result("two"), &Actor::runner()).unwrap();
    seconds(49).await;
    assert_eq!(saved(&rig), (2, "x".into()));
    seconds(2).await;
    assert_eq!(wait_for("the write", || Some(saved(&rig)).filter(|(revision, _)| *revision > 2)).await, (4, "two".into()));
    // The task ended; the next result starts another one.
    service.apply(result("three"), &Actor::runner()).unwrap();
    seconds(59).await;
    assert_eq!(saved(&rig).0, 4);
    seconds(2).await;
    assert_eq!(wait_for("the write", || Some(saved(&rig)).filter(|(revision, _)| *revision > 4)).await, (5, "three".into()));

    let quit = rig.ctx.lifecycle.wind_down.plan();
    assert!(quit.contains(&(phase::STOP_SERVICES, "dashboard flush".to_string())), "{quit:?}");
    service.apply(result("four"), &Actor::runner()).unwrap();
    service.flush();
    assert_eq!(saved(&rig).1, "four");
    rig.ctx.saver.stop();
}

/// A rig whose dashboard has the card "a" of `owner` (its body is SECRET-OUTPUT), over a project "p" with the cell "plain".
fn ask_rig(owner: &Actor) -> Rig {
    ask_rig_with("dashboard=on,agentMode=on", owner)
}

fn ask_rig_with(features: &str, owner: &Actor) -> Rig {
    let rig = rig(features);
    let seed = |state: &Value| {
        let mut next = state.clone();
        next["settings"] = json!({ "language": "en" });
        next["projects"] = json!([{ "id": "p", "name": "p", "path": "C:/work/p", "archive": [], "tabs": [{ "id": "t", "cells": [{ "id": "plain" }] }] }]);
        Ok(next)
    };
    rig.ctx.state.change(seed, None, false).unwrap();
    let Change::Add { id, project_id, request, size, cols, rows, position, .. } = add("a") else { unreachable!() };
    let title = "Open\r\u{1b}[201~ PRs".into();
    let card = Change::Add { id, project_id, title, request, size, cols, rows, body: text("SECRET-OUTPUT"), position };
    DashboardService::get_or_start(&rig.ctx).unwrap().apply(card, owner).unwrap();
    rig
}

#[tokio::test]
async fn ask_agent_targets_the_owner_cell_with_the_users_words_only() {
    let rig = ask_rig(&Actor::agent(OwnerKind::Cell, "plain"));
    let answer = rig.invoke("dashboard:askAgent", vec![json!("a"), json!("  make it weekly\n")]).await.unwrap();
    assert_eq!((&answer["ok"], &answer["target"]), (&json!(true), &json!({ "kind": "cell", "cellId": "plain" })));
    // The title is an agent's text: nothing in it may act as a key press in the terminal.
    assert_eq!(
        answer["prompt"],
        "Please change the dashboard card \"Open  [201~ PRs\" (id: a) with the dashboard tool. My request: make it weekly"
    );

    for (card, text, reason) in [("a", " \n", "empty"), ("a", &*"x".repeat(2001), "empty"), ("b", "hi", "unknownCard")] {
        let answer = rig.invoke("dashboard:askAgent", vec![json!(card), json!(text)]).await.unwrap();
        assert_eq!(answer, json!({ "ok": false, "reason": reason }));
    }
    let answer = rig.invoke("dashboard:askAgent", vec![json!("a"), json!("\u{17c}".repeat(2000))]).await.unwrap();
    assert_eq!(answer["ok"], json!(true));
    rig.ctx.saver.stop();
}

#[tokio::test]
async fn ask_agent_reports_a_gone_owner() {
    // An agent can only be asked in the project of the card.
    let project_gone = Actor::agent(OwnerKind::Agent, "project:p:reporter");
    let deleted = Actor::agent(OwnerKind::Agent, "unimux:deleted");
    for owner in [Actor::agent(OwnerKind::Cell, "closed"), Actor::agent(OwnerKind::Thread, "deleted"), project_gone, deleted] {
        let rig = ask_rig(&owner);
        if owner.owner_id.starts_with("project:") {
            let forget = |state: &Value| {
                let mut next = state.clone();
                next["projects"] = json!([]);
                Ok(next)
            };
            rig.ctx.state.change(forget, None, false).unwrap();
        }
        let answer = rig.invoke("dashboard:askAgent", vec![json!("a"), json!("hi")]).await.unwrap();
        assert_eq!(answer, json!({ "ok": false, "reason": "ownerGone" }), "{owner:?}");
        rig.ctx.saver.stop();
    }
}

/// The thread or agent may still be there: it is not called gone, and only a cell can be asked.
#[tokio::test]
async fn ask_agent_says_that_agent_mode_is_off() {
    for (kind, id, reason) in [
        (OwnerKind::Thread, "t1", json!("agentModeOff")),
        (OwnerKind::Agent, "unimux:reporter", json!("agentModeOff")),
        (OwnerKind::Cell, "closed", json!("ownerGone")),
        (OwnerKind::Cell, "plain", Value::Null),
    ] {
        let rig = ask_rig_with("dashboard=on,agentMode=off", &Actor::agent(kind, id));
        let answer = rig.invoke("dashboard:askAgent", vec![json!("a"), json!("hi")]).await.unwrap();
        assert_eq!(answer["reason"], reason, "{id}");
        rig.ctx.saver.stop();
    }
}

#[tokio::test]
async fn ask_agent_names_the_agent_for_agent_owned_cards() {
    let rig = ask_rig(&Actor::agent(OwnerKind::Agent, "unimux:reporter"));
    std::fs::create_dir_all(rig.ctx.data_dir.join("agents")).unwrap();
    let definition = "---\nname: reporter\ndescription: Reports.\n---\nReport.\n";
    std::fs::write(rig.ctx.data_dir.join("agents/reporter.md"), definition).unwrap();
    let answer = rig.invoke("dashboard:askAgent", vec![json!("a"), json!("hi")]).await.unwrap();
    assert_eq!(answer["target"], json!({ "kind": "agent", "agentRef": "unimux:reporter", "projectId": "p" }));
    rig.ctx.saver.stop();
}

fn page(id: &str) -> Change {
    let page_kind = unimux_dashboard::model::PageKind::Markdown;
    let content = "SECRET-OUTPUT".into();
    Change::PageCreate { id: id.into(), project_id: Some("p".into()), title: "Plan".into(), page_kind, content, main: None }
}

#[tokio::test]
async fn ask_agent_takes_a_page_too() {
    let rig = ask_rig(&Actor::agent(OwnerKind::Cell, "plain"));
    let service = rig.ctx.dashboard.get().unwrap();
    service.apply(page("w"), &Actor::agent(OwnerKind::Cell, "plain")).unwrap();
    service.apply(page("x"), &Actor::agent(OwnerKind::Cell, "closed")).unwrap();
    let answer = rig.invoke("dashboard:askAgent", vec![json!("w"), json!("shorter")]).await.unwrap();
    let prompt = "Please change the dashboard page \"Plan\" (id: w) with the dashboard tool. My request: shorter";
    assert_eq!(answer, json!({ "ok": true, "target": { "kind": "cell", "cellId": "plain" }, "prompt": prompt }));
    let answer = rig.invoke("dashboard:askAgent", vec![json!("x"), json!("shorter")]).await.unwrap();
    assert_eq!(answer, json!({ "ok": false, "reason": "ownerGone" }));
    rig.ctx.saver.stop();
}

#[tokio::test]
async fn ask_agent_opens_the_newest_thread_of_a_routine() {
    let rig = ask_rig(&Actor::agent(OwnerKind::Thread, "routine:r"));
    // Threads not used for long are archived at the start.
    let now = now_ms();
    let thread = |id: &str, routine: &str, at: i64, archived: bool| {
        json!({ "id": id, "agentRef": "builtin:claude", "projectId": "p", "cwd": "/p", "title": format!("Report {id}"),
            "titleSource": "user", "provider": "claude", "model": null, "permission": "ask", "status": "idle", "createdAt": now + at,
            "updatedAt": now - at, "archived": archived, "unread": 0, "needsYou": false,
            "automation": { "kind": "routine", "routineId": routine, "runId": id } })
    };
    let threads = [thread("a", "r", 1, false), thread("b", "r", 2, false), thread("c", "r", 3, true), thread("d", "q", 4, false)];
    std::fs::create_dir_all(rig.ctx.data_dir.join("chat/threads")).unwrap();
    let index = json!({ "version": 1, "threads": threads }).to_string();
    std::fs::write(rig.ctx.data_dir.join("chat/threads.json"), index).unwrap();
    let answer = rig.invoke("dashboard:askAgent", vec![json!("a"), json!("hi")]).await.unwrap();
    assert_eq!(answer["target"], json!({ "kind": "thread", "threadId": "b" }));
    // The questions about scripts call it the same while the routine itself is gone.
    assert_eq!(actor::owner_label(&rig.ctx, OwnerKind::Thread, "routine:r"), "Report b");

    let service = rig.ctx.dashboard.get().unwrap();
    service.apply(page("w"), &Actor::agent(OwnerKind::Thread, "routine:never")).unwrap();
    let answer = rig.invoke("dashboard:askAgent", vec![json!("w"), json!("hi")]).await.unwrap();
    assert_eq!(answer, json!({ "ok": false, "reason": "ownerGone" }));
    rig.ctx.saver.stop();
}

#[tokio::test]
async fn a_routine_is_called_by_its_name() {
    let rig = ask_rig(&Actor::agent(OwnerKind::Cell, "plain"));
    let routine = json!({ "id": "", "name": "Daily report", "enabled": false, "prompt": "Go.", "timezone": "UTC",
        "target": { "kind": "agent", "agentRef": "builtin:claude", "projectId": "p" }, "schedule": { "kind": "daily", "time": "08:00" } });
    let service = crate::routines::RoutineService::ensure(&rig.ctx);
    let routine = service.save(serde_json::from_value(routine).unwrap()).unwrap();
    let owner = format!("routine:{}", routine.id);
    assert_eq!(actor::owner_label(&rig.ctx, OwnerKind::Thread, &owner), "Daily report");
    // Nobody can tell its name any more: the user does not read an ID.
    assert!(service.remove(&routine.id));
    assert_eq!(actor::owner_label(&rig.ctx, OwnerKind::Thread, &owner), "Deleted automation");
    rig.ctx.saver.stop();
}

/// The file of the routines with `Daily report` (the ID `r`) and its runs in `cells`, the oldest first.
pub(crate) fn seed_cell_runs(ctx: &AppContext, cells: &[&str]) {
    let routine = json!({ "id": "r", "name": "Daily report", "prompt": "Go.", "schedule": { "kind": "daily", "time": "08:00" },
        "target": { "kind": "cell", "projectId": "p", "profileId": "claude", "cellMode": "new" } });
    let run =
        |cell: &&str| json!({ "id": format!("run-{cell}"), "routineId": "r", "dueAt": 1, "status": "sent", "cellId": cell });
    let runs: Vec<Value> = cells.iter().map(run).collect();
    std::fs::create_dir_all(ctx.data_dir.join("automation")).unwrap();
    let file = json!({ "version": 1, "routines": [routine], "runs": runs, "starts": {} }).to_string();
    std::fs::write(ctx.data_dir.join("automation/routines.json"), file).unwrap();
}

/// Also right after a start with the routines turned off, and without Agent mode.
#[tokio::test]
async fn a_routine_in_cells_is_named_and_asked_in_its_newest_cell() {
    let rig = ask_rig_with("dashboard=on,agentMode=off", &Actor::agent(OwnerKind::Thread, "routine:r"));
    seed_cell_runs(&rig.ctx, &["older", "plain", "closed"]);
    assert_eq!(actor::owner_label(&rig.ctx, OwnerKind::Thread, "routine:r"), "Daily report");
    let answer = rig.invoke("dashboard:askAgent", vec![json!("a"), json!("hi")]).await.unwrap();
    assert_eq!(answer["target"], json!({ "kind": "cell", "cellId": "plain" }));
    // The user may have muted that cell: the question about a script counts as one of its agent.
    let asking = |id: &str| actor::asking_cell(&rig.ctx, OwnerKind::Thread, id);
    assert_eq!((asking("routine:r"), asking("routine:other"), asking("r")), (Some("plain".into()), None, None));
    let close = |state: &Value| {
        let mut next = state.clone();
        next["projects"][0]["tabs"] = json!([]);
        Ok(next)
    };
    rig.ctx.state.change(close, None, false).unwrap();
    let answer = rig.invoke("dashboard:askAgent", vec![json!("a"), json!("hi")]).await.unwrap();
    assert_eq!(answer, json!({ "ok": false, "reason": "ownerGone" }));
    rig.ctx.saver.stop();
}

#[test]
fn the_questions_about_scripts_call_an_agent_by_its_shown_name() {
    let rig = rig("dashboard=on");
    let agents = rig.ctx.data_dir.join("agents");
    std::fs::create_dir_all(&agents).unwrap();
    let definition = "---\nname: reporter\ndescription: Reports.\nunimux:\n  displayName: Weekly numbers\n---\nReport.\n";
    std::fs::write(agents.join("reporter.md"), definition).unwrap();
    crate::catalog_wiring::ensure_catalog(&rig.ctx).list_agents(None);
    let label = |id: &str| actor::owner_label(&rig.ctx, OwnerKind::Agent, id);
    assert_eq!(label("unimux:reporter"), "Weekly numbers");
    assert_eq!(label("builtin:copilot"), "GitHub Copilot");
    assert_eq!(label("user:gone"), "gone");
    rig.ctx.saver.stop();
}

#[tokio::test]
async fn ask_agent_opens_the_owner_thread() {
    let rig = ask_rig(&Actor::agent(OwnerKind::Cell, "plain"));
    let deps = Arc::new(unimux_chat::testing::FakeDeps::default());
    let factory = unimux_chat::testing::ScriptedFactory::new(unimux_chat::AdapterCaps::all());
    let chat = unimux_chat::ChatService::with_factory(deps, rig.ctx.data_dir.clone(), factory);
    assert!(rig.ctx.chat.set(chat.clone()).is_ok());
    let request = json!({ "projectId": "p1", "provider": "claude" });
    let thread = chat.start(serde_json::from_value(request).unwrap()).await.unwrap();
    let service = rig.ctx.dashboard.get().unwrap();
    service.apply(add("b"), &Actor::agent(OwnerKind::Thread, &thread.id.0)).unwrap();
    let answer = rig.invoke("dashboard:askAgent", vec![json!("b"), json!("hi")]).await.unwrap();
    assert_eq!(answer["target"], json!({ "kind": "thread", "threadId": thread.id.0 }));
    rig.ctx.saver.stop();
}
