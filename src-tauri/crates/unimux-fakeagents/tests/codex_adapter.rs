//! The Codex adapter of `unimux-chat` against fake-codex-app-server: the real service, process and pipes.
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{Value, json};
use unimux_chat::testing::{FakeDeps, input, pid, user_server};
use unimux_chat::{
    Activity, AdapterContext, AdapterFactory, ApprovalDecision, ApprovalKind, ApprovalRequest, ChatDeps, ChatErrorCode,
    ChatService, ChatWireBatch, DefaultAdapters, EventSink, FailKind, HostPools, ItemBody, ModelChoice, ModelList, ModelSource,
    PermissionLevel, RequestId, SendMode, SessionSpec, SessionStarted, StartThreadRequest, ThreadEvent, ThreadFilter, ThreadId,
    TurnStatus, WireSink, notices,
};
use unimux_fakeagents::transcript::{append_jsonl, find_codex_rollout};
use unimux_mcp::catalog::McpClientKind;
use unimux_providers::AgentTransport;

const PATIENCE: Duration = Duration::from_secs(30);

/// Every event the windows got; each thread has a window of its own, which shows it.
#[derive(Default)]
struct Window(Mutex<Vec<ThreadEvent>>);

struct ThreadWindow {
    thread: ThreadId,
    events: Arc<Window>,
}

impl WireSink for ThreadWindow {
    fn post(&self, batch: &ChatWireBatch) {
        let own = batch.threads.iter().filter(|w| w.thread_id == self.thread);
        self.events.0.lock().unwrap().extend(own.flat_map(|w| w.events.iter().cloned()));
    }
}

struct NoSink;

impl EventSink for NoSink {
    fn emit(&self, _: &ThreadId, _: ThreadEvent) {}
}

#[tokio::test]
async fn a_removed_chat_leaves_its_session_in_the_archive_of_codex() {
    let h = Harness::codex("stream-text");
    let archived = h.dir.path().join("archived.txt");
    h.deps.set_env("FAKE_CODEX_ARCHIVED", archived.to_str().unwrap());
    let t = h.thread().await;
    h.say(&t, "hi").await;
    h.until_turn_end(&t).await;
    let session = h.svc.thread(&t).unwrap().provider_session_id.unwrap();
    let plan = h.svc.plan_removal(&unimux_chat::RemovalTarget::ThreadId(t.clone())).await.unwrap();
    assert_eq!(plan.sessions.len(), 1, "{plan:?}");
    assert_eq!(h.svc.erase_chats(&plan, &|| {}).await, []);
    assert_eq!(std::fs::read_to_string(archived).unwrap().trim(), session);
    assert!(h.svc.thread(&t).is_none());
}

/// A service whose Codex is the fake, on scratch folders.
struct Harness {
    svc: Arc<ChatService>,
    deps: Arc<FakeDeps>,
    dir: tempfile::TempDir,
    /// The window of each thread and how many of its events earlier waits have used.
    windows: Mutex<Vec<(ThreadId, Arc<Window>, usize)>>,
}

impl Harness {
    fn codex(scenario: &str) -> Harness {
        let dir = tempfile::tempdir().unwrap();
        for folder in ["project", "codex-home", "data"] {
            std::fs::create_dir(dir.path().join(folder)).unwrap();
        }
        let deps = FakeDeps::default()
            .with_binary(env!("CARGO_BIN_EXE_fake-codex-app-server"))
            .with_project_root("p1", dir.path().join("project"))
            .with_account_home("codex", dir.path().join("codex-home"))
            .with_env("UNIMUX_FAKE_SCENARIO", scenario)
            .with_env("UNIMUX_FAKE_LOG", dir.path().join("fake.log").to_str().unwrap());
        let deps = Arc::new(deps);
        let svc = ChatService::new(deps.clone(), dir.path().join("data"));
        Harness { svc, deps, dir, windows: Mutex::default() }
    }

    async fn thread(&self) -> ThreadId {
        let request = StartThreadRequest { project_id: "p1".into(), provider: Some(pid("codex")), ..Default::default() };
        let id = self.svc.start(request).await.unwrap().id;
        let events = Arc::new(Window::default());
        self.svc.attach_window(&id.0, Arc::new(ThreadWindow { thread: id.clone(), events: events.clone() }));
        self.svc.set_visible(&id.0, Some(id.clone()));
        self.windows.lock().unwrap().push((id.clone(), events, 0));
        id
    }

    /// Sends a message that starts a turn and waits until the turn is open.
    async fn say(&self, t: &ThreadId, text: &str) {
        let turns = |h: &Harness| h.events(t).iter().filter(|e| matches!(e, ThreadEvent::TurnStarted { .. })).count();
        let before = turns(self);
        self.svc.send(t, input(text), SendMode::Queue).await.unwrap();
        self.wait(&format!("turn of {text:?}"), || turns(self) > before).await;
    }

    fn events(&self, t: &ThreadId) -> Vec<ThreadEvent> {
        let windows = self.windows.lock().unwrap();
        windows.iter().find(|(id, ..)| id == t).unwrap().1.0.lock().unwrap().clone()
    }

    async fn wait(&self, what: &str, done: impl Fn() -> bool) {
        let deadline = tokio::time::Instant::now() + PATIENCE;
        while !done() {
            assert!(tokio::time::Instant::now() < deadline, "no {what}; the fake got {:#?}", self.sent());
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    }

    /// The events of `t` since the last wait, up to the first that `last` accepts.
    async fn until(&self, t: &ThreadId, what: &str, last: impl Fn(&ThreadEvent) -> bool) -> Vec<ThreadEvent> {
        let from = self.windows.lock().unwrap().iter().find(|(id, ..)| id == t).unwrap().2;
        self.wait(what, || self.events(t)[from..].iter().any(&last)).await;
        let events = self.events(t);
        let end = from + events[from..].iter().position(&last).unwrap() + 1;
        self.windows.lock().unwrap().iter_mut().find(|(id, ..)| id == t).unwrap().2 = end;
        events[from..end].to_vec()
    }

    async fn until_turn_end(&self, t: &ThreadId) -> Vec<ThreadEvent> {
        self.until(t, "turn end", |e| matches!(e, ThreadEvent::TurnEnded { .. })).await
    }

    async fn until_approval(&self, t: &ThreadId) -> ApprovalRequest {
        let events = self.until(t, "approval", |e| matches!(e, ThreadEvent::Approval { .. })).await;
        let Some(ThreadEvent::Approval { request }) = events.last() else { unreachable!() };
        request.clone()
    }

    async fn answer(&self, request: &RequestId, option: &str) {
        self.svc.respond(request, ApprovalDecision { option_id: option.into(), ..Default::default() }).await.unwrap();
    }

    fn fake_log(&self) -> Vec<Value> {
        let text = std::fs::read_to_string(self.dir.path().join("fake.log")).unwrap_or_default();
        text.lines().map(|l| serde_json::from_str(l).unwrap()).collect()
    }

    fn processes(&self) -> usize {
        self.fake_log().iter().filter(|l| l.get("argv").is_some()).count()
    }

    /// Every message the client sent.
    fn sent(&self) -> Vec<Value> {
        self.fake_log().iter_mut().filter_map(|l| l.get_mut("in").map(Value::take)).collect()
    }

    /// The params of the client's `method` calls.
    fn params(&self, method: &str) -> Vec<Value> {
        self.sent().iter_mut().filter(|m| m["method"] == method).map(|m| m["params"].take()).collect()
    }

    fn provider_session(&self, t: &ThreadId) -> String {
        let threads = self.svc.list(&ThreadFilter::default());
        threads.into_iter().find(|x| &x.id == t).unwrap().provider_session_id.unwrap()
    }

    /// Branches the session of `t` through an adapter of its own (the service has no branch yet).
    async fn fork_from(&self, t: &ThreadId) -> SessionStarted {
        let deps: Arc<dyn ChatDeps> = self.deps.clone();
        let ctx = AdapterContext { data_dir: self.dir.path().into(), deps, pools: Arc::new(HostPools::new()) };
        let mut adapter = DefaultAdapters.create(AgentTransport::CodexAppServer, &ctx).unwrap();
        let provider = pid("codex");
        let thread = ThreadId::new();
        let spec = SessionSpec {
            binary: self.deps.provider_binary(&provider).unwrap(),
            cwd: self.dir.path().join("project"),
            project_root: self.dir.path().join("project"),
            extra_roots: Vec::new(),
            skill_files: Vec::new(),
            model: None,
            effort: None,
            effort_due: false,
            permission: PermissionLevel::Ask,
            is_level_new: false,
            resume: Some(self.provider_session(t)),
            fork: true,
            instructions: None,
            mcp: self.deps.issue_mcp(&thread, McpClientKind::Codex),
            base_env: Vec::new(),
            env: self.deps.spawn_env(&provider),
            agents_json: None,
            strict_mcp: false,
            provider,
            thread,
        };
        let started = adapter.start(spec, Arc::new(NoSink)).await.unwrap();
        adapter.stop().await;
        started
    }
}

fn status(events: &[ThreadEvent]) -> &TurnStatus {
    let Some(ThreadEvent::TurnEnded { status, .. }) = events.last() else { panic!("no turn end") };
    status
}

/// `value`, which the answer to a command approval may carry.
fn schema_value(value: &str) -> &str {
    let file = "../../../test/fixtures/codex-app-server-schema/0.174.0/CommandExecutionRequestApprovalResponse.json";
    let schema = std::fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join(file)).unwrap();
    assert!(schema.contains(&format!("\"{value}\"")), "{value} is not in the schema");
    value
}

#[tokio::test]
async fn two_threads_share_one_app_server() {
    let h = Harness::codex("stream-text");
    let (a, b) = (h.thread().await, h.thread().await);
    // Both sessions start at the same time.
    tokio::join!(h.say(&a, "one"), h.say(&b, "two"));
    for t in [&a, &b] {
        let events = h.until_turn_end(t).await;
        assert_eq!(status(&events), &TurnStatus::Completed);
        assert!(events.iter().any(|e| matches!(e, ThreadEvent::TextDelta { .. })));
        assert!(events.iter().any(|e| matches!(e, ThreadEvent::Usage { model, .. } if model == "gpt-fake")));
    }
    assert_eq!(h.processes(), 1);
    assert_ne!(h.provider_session(&a), h.provider_session(&b));

    // Each thread has its own grant, in the config of its own thread and nowhere else.
    let starts = h.params("thread/start");
    assert_eq!(starts.len(), 2);
    for t in [&a, &b] {
        let token = format!("token-{t}");
        let config = json!({
            "projects": { starts[0]["cwd"].as_str().unwrap(): { "trust_level": "trusted" } },
            "mcp_servers.unimux.url": "http://127.0.0.1:1/mcp",
            "mcp_servers.unimux.http_headers.Authorization": format!("Bearer {token}"),
            "mcp_servers.unimux.tool_timeout_sec": 3660,
        });
        assert_eq!(starts.iter().filter(|p| p["config"] == config).count(), 1);
        assert_eq!(h.fake_log().iter().filter(|l| l.to_string().contains(&token)).count(), 1);
    }
    assert_eq!((&starts[0]["approvalPolicy"], &starts[0]["sandbox"]), (&json!("on-request"), &json!("read-only")));
    assert_eq!(h.params("initialize")[0]["clientInfo"]["name"], "unimux");
}

#[tokio::test]
async fn a_start_that_is_stopped_leaves_the_handshake_to_the_other_threads() {
    let h = Harness::codex("stream-text");
    let slow = h.dir.path().join("slow.jsonl");
    let turn = json!({ "phase": "turn", "n": "*", "steps": [{ "text": "Hi." }, { "end": {} }] });
    std::fs::write(&slow, format!("{}\n{turn}\n", json!({ "phase": "init", "steps": [{ "sleepMs": 1500 }] }))).unwrap();
    h.deps.set_env("UNIMUX_FAKE_SCENARIO_FILE", slow.to_str().unwrap());
    let (a, b) = (h.thread().await, h.thread().await);
    // The first one begins the handshake, the other waits for it too.
    for t in [&a, &b] {
        h.svc.send(t, input("x"), SendMode::Queue).await.unwrap();
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    h.svc.close(&a).await.unwrap();
    assert!(h.params("thread/start").is_empty(), "the process still starts");
    assert_eq!(status(&h.until_turn_end(&b).await), &TurnStatus::Completed);
    assert_eq!((h.processes(), h.params("initialize").len(), h.params("thread/start").len()), (1, 1, 1));
}

#[tokio::test]
async fn codex_process_key_changes_with_user_servers() {
    let h = Harness::codex("stream-text");
    let mut threads = Vec::new();
    // The last two share the process whose environment has their secret.
    for (value, processes) in [(None, 1), (Some("one"), 2), (Some("two"), 3), (Some("two"), 3)] {
        let server = value.map(|value| {
            let mut server = user_server();
            server["secretValues"][0]["value"] = value.into();
            server
        });
        h.deps.set_user_servers(server.into_iter().collect());
        let t = h.thread().await;
        h.say(&t, "x").await;
        assert_eq!(status(&h.until_turn_end(&t).await), &TurnStatus::Completed);
        assert_eq!(h.processes(), processes, "{value:?}");
        threads.push(t);
    }
    let starts = h.params("thread/start");
    assert_eq!(starts[0]["config"]["mcp_servers.gh.command"], json!(null));
    assert_eq!(starts[1]["config"]["mcp_servers.gh.env_vars"], json!(["GH_TOKEN"]));
}

#[tokio::test]
async fn approvals_use_the_schema_decisions() {
    let h = Harness::codex("approval");
    let t = h.thread().await;
    for (option, decision) in [("deny", "decline"), ("allowOnce", "accept"), ("unimux:always", "accept")] {
        h.say(&t, "rm").await;
        let req = h.until_approval(&t).await;
        assert_eq!(req.summary, "rm -rf build");
        h.answer(&req.request_id, option).await;
        assert_eq!(status(&h.until_turn_end(&t).await), &TurnStatus::Completed);
        let answers: Vec<Value> = h.sent().into_iter().filter(|m| m.get("method").is_none()).collect();
        assert_eq!(answers.last().unwrap()["result"]["decision"], schema_value(decision));
    }
    // From now on unimux says yes itself, also in another chat.
    let other = h.thread().await;
    for thread in [&t, &other] {
        h.say(thread, "rm").await;
        let events = h.until_turn_end(thread).await;
        assert_eq!(status(&events), &TurnStatus::Completed);
    }
    let answers: Vec<Value> = h.sent().into_iter().filter(|m| m.get("method").is_none()).collect();
    assert_eq!((answers.len(), &answers[4]["result"]["decision"]), (5, &json!(schema_value("accept"))));
}

/// It asks to leave its sandbox, or has none: on Auto that is a question too, also for work that is ordinary elsewhere.
#[tokio::test]
async fn at_auto_the_user_answers_what_codex_asks() {
    let h = Harness::codex("approval");
    let scenario = h.dir.path().join("npm.jsonl");
    let source = include_str!("../scenarios/fake-codex-app-server/approval.jsonl");
    std::fs::write(&scenario, source.replace("rm -rf build", "cargo test")).unwrap();
    h.deps.set_env("UNIMUX_FAKE_SCENARIO_FILE", scenario.to_str().unwrap());
    let t = h.thread().await;
    h.svc.set_permission(&t, PermissionLevel::Auto).await.unwrap();
    h.say(&t, "test").await;
    let req = h.until_approval(&t).await;
    assert_eq!(req.summary, "cargo test");
    h.answer(&req.request_id, "unimux:always").await;
    h.until_turn_end(&t).await;
    h.say(&t, "again").await;
    assert!(!h.until_turn_end(&t).await.iter().any(|e| matches!(e, ThreadEvent::Approval { .. })));
    let start = &h.params("thread/start")[0];
    assert_eq!((&start["sandbox"], &start["approvalsReviewer"]), (&json!("workspace-write"), &json!("user")));
}

#[cfg(windows)]
#[tokio::test]
async fn without_a_ready_sandbox_codex_asks_about_everything_and_says_why() {
    for status in ["notConfigured", "updateRequired"] {
        let h = Harness::codex("stream-text");
        h.deps.set_env("UNIMUX_FAKE_CODEX_SANDBOX", status);
        let t = h.thread().await;
        h.svc.set_permission(&t, PermissionLevel::Auto).await.unwrap();
        h.say(&t, "x").await;
        let events = h.until_turn_end(&t).await;
        let start = &h.params("thread/start")[0];
        assert_eq!((&start["approvalPolicy"], &start["sandbox"]), (&json!("untrusted"), &json!("read-only")));
        let is_told =
            |e: &ThreadEvent| matches!(e, ThreadEvent::Notice { key, .. } if key == unimux_chat::notices::CODEX_NO_SANDBOX);
        assert_eq!(events.iter().filter(|e| is_told(e)).count(), 1, "{status}");
        // Also when a chat that runs already goes to Auto, and not again at every start.
        for (level, times) in [(Some(PermissionLevel::Ask), 0), (Some(PermissionLevel::Auto), 1), (None, 0)] {
            match level {
                Some(level) => h.svc.set_permission(&t, level).await.unwrap(),
                None => h.svc.close(&t).await.unwrap(),
            }
            h.say(&t, "x").await;
            let events = h.until_turn_end(&t).await;
            assert_eq!(events.iter().filter(|e| is_told(e)).count(), times, "{status} {level:?}");
        }
    }
}

#[tokio::test]
async fn an_interrupt_settles_the_open_approval() {
    let h = Harness::codex("approval");
    let t = h.thread().await;
    h.say(&t, "rm").await;
    let req = h.until_approval(&t).await;
    h.svc.interrupt(&t).await.unwrap();
    assert_eq!(status(&h.until_turn_end(&t).await), &TurnStatus::Interrupted);
    h.until(&t, "approval end", |e| matches!(e, ThreadEvent::ApprovalDone { request_id, .. } if *request_id == req.request_id))
        .await;
    h.say(&t, "/scenario stream-text\nx").await;
    assert_eq!(status(&h.until_turn_end(&t).await), &TurnStatus::Completed);
}

#[tokio::test]
async fn steer_interrupt_limits_models_and_fork() {
    let h = Harness::codex("slow-stream");
    let t = h.thread().await;
    h.say(&t, "start").await;
    h.svc.send(&t, input("go left"), SendMode::Steer).await.unwrap();
    h.svc.stop_turn(&t).await.unwrap();
    assert_eq!(status(&h.until_turn_end(&t).await), &TurnStatus::Interrupted);
    // Codex had not read it and forgets it with the stop.
    assert!(h.svc.has_queued(&t).await);
    assert_eq!(h.params("turn/steer")[0]["input"][0]["text"], "go left");
    assert_eq!(h.params("turn/start").len(), 1);
    h.wait("limits", || h.events(&t).iter().any(|e| matches!(e, ThreadEvent::Limits { .. }))).await;

    let models = h.svc.models(&pid("codex"), true).await.models;
    assert_eq!(
        models.iter().map(|m| (m.id.as_str(), m.default)).collect::<Vec<_>>(),
        [("gpt-fake", true), ("gpt-fake-mini", false)]
    );

    let session = h.provider_session(&t);
    let fork = h.fork_from(&t).await;
    assert_ne!(fork.provider_session_id, session);
    assert_eq!(h.params("thread/fork")[0]["threadId"], session.as_str());
}

/// Codex takes the stop, and the turn does not end: only its thread leaves the shared process.
#[tokio::test]
async fn a_turn_that_does_not_end_after_a_stop_is_left_and_its_thread_resumes() {
    let h = Harness::codex("slow-stream");
    let file = h.dir.path().join("deaf.jsonl");
    let steps = r#"{"phase":"turn","n":"*","steps":[{"ignoreStop":true},{"text":"Never done."},{"sleepMs":600000}]}"#;
    std::fs::write(&file, steps).unwrap();
    h.deps.set_env("UNIMUX_FAKE_SCENARIO_FILE", file.to_str().unwrap());
    let (a, b) = (h.thread().await, h.thread().await);
    h.say(&a, "x").await;
    // At work until the user answers.
    h.say(&b, "/scenario approval\nx").await;
    let request = h.until_approval(&b).await.request_id;
    let session = h.provider_session(&a);
    let asked = tokio::time::Instant::now();
    h.svc.stop_turn(&a).await.unwrap();
    assert_eq!(status(&h.until_turn_end(&a).await), &TurnStatus::Interrupted);
    assert!((5..10).contains(&asked.elapsed().as_secs()), "{:?}", asked.elapsed());
    // The process may still work on it, which nobody sees any more.
    let warned =
        |e: &ThreadEvent| matches!(e, ThreadEvent::Notice { key, .. } if key == unimux_chat::notices::STOP_NOT_CONFIRMED);
    h.until(&a, "the warning", warned).await;
    // The other thread still works on the same process.
    assert_eq!(h.processes(), 1);
    assert!(!h.events(&b).iter().any(|e| matches!(e, ThreadEvent::TurnEnded { .. } | ThreadEvent::SessionEnded { .. })));
    h.say(&a, "/scenario stream-text\nagain").await;
    assert_eq!(status(&h.until_turn_end(&a).await), &TurnStatus::Completed);
    assert_eq!(h.params("thread/resume")[0]["threadId"], session.as_str());
    h.answer(&request, "allow").await;
    assert_eq!(status(&h.until_turn_end(&b).await), &TurnStatus::Completed);
}

/// The turn may go on in the process of the others, and in none when the thread was alone.
#[tokio::test]
async fn a_refused_stop_warns_when_the_process_stays() {
    for shared in [true, false] {
        let h = Harness::codex("slow-stream");
        let file = h.dir.path().join("refuses.jsonl");
        let steps = r#"{"phase":"turn","n":"*","steps":[{"ignoreStop":"refused"},{"text":"Never done."},{"sleepMs":600000}]}"#;
        std::fs::write(&file, steps).unwrap();
        h.deps.set_env("UNIMUX_FAKE_SCENARIO_FILE", file.to_str().unwrap());
        let a = h.thread().await;
        if shared {
            let b = h.thread().await;
            h.say(&b, "/scenario approval\nx").await;
            h.until_approval(&b).await;
        }
        h.say(&a, "x").await;
        let is_done = |e: &ThreadEvent| matches!(e, ThreadEvent::ItemCompleted { item } if matches!(item.body, ItemBody::AgentMessage { .. }));
        h.until(&a, "the refusal from here on", is_done).await;
        h.svc.stop_turn(&a).await.unwrap();
        assert_eq!(status(&h.until_turn_end(&a).await), &TurnStatus::Interrupted);
        // The warning, if any, is there before the next turn.
        h.say(&a, "/scenario stream-text\nagain").await;
        assert_eq!(status(&h.until_turn_end(&a).await), &TurnStatus::Completed);
        let key = unimux_chat::notices::STOP_NOT_CONFIRMED;
        let warned = h.events(&a).iter().any(|e| matches!(e, ThreadEvent::Notice { key: k, .. } if k == key));
        assert_eq!(warned, shared);
    }
}

#[tokio::test]
async fn a_model_change_needs_no_restart() {
    let h = Harness::codex("stream-text");
    let t = h.thread().await;
    h.say(&t, "x").await;
    h.until_turn_end(&t).await;
    h.svc.set_model(&t, ModelChoice::model(Some("gpt-fake-mini".into()))).await.unwrap();
    h.say(&t, "y").await;
    let events = h.until_turn_end(&t).await;
    assert!(events.iter().any(|e| matches!(e, ThreadEvent::Usage { model, .. } if model == "gpt-fake-mini")));
    assert_eq!(h.params("turn/start").iter().map(|p| p["model"].as_str()).collect::<Vec<_>>(), [None, Some("gpt-fake-mini")]);
    assert_eq!(h.processes(), 1);
}

#[tokio::test]
async fn a_host_crash_fails_every_live_turn_and_threads_resume() {
    let h = Harness::codex("crash-mid-turn");
    let (a, b) = (h.thread().await, h.thread().await);
    h.say(&a, "x").await;
    h.say(&b, "x").await;
    for t in [&a, &b] {
        let events = h.until_turn_end(t).await;
        assert!(matches!(status(&events), TurnStatus::Failed { kind: FailKind::ProcessExited, .. }));
    }
    assert!(h.svc.diagnostics(&a).unwrap().contains("simulated crash"));
    let session = h.provider_session(&a);
    h.say(&a, "/scenario stream-text\nagain").await;
    assert_eq!(status(&h.until_turn_end(&a).await), &TurnStatus::Completed);
    assert_eq!(h.params("thread/resume")[0]["threadId"], session.as_str());
}

#[tokio::test]
async fn account_change_restarts_the_shared_host_once_idle() {
    let h = Harness::codex("stream-text");
    let (a, b) = (h.thread().await, h.thread().await);
    h.say(&a, "x").await;
    h.until_turn_end(&a).await;
    h.say(&b, "/scenario slow-stream\nx").await;
    assert_eq!(h.processes(), 1);
    h.svc.account_changed(&pid("codex"));
    // The idle thread goes on with the new account while the other one still works on the old process.
    h.say(&a, "y").await;
    assert_eq!(status(&h.until_turn_end(&a).await), &TurnStatus::Completed);
    assert_eq!(h.processes(), 2);
    h.svc.interrupt(&b).await.unwrap();
    h.until_turn_end(&b).await;
    h.say(&b, "/scenario stream-text\ny").await;
    assert_eq!(status(&h.until_turn_end(&b).await), &TurnStatus::Completed);
    assert_eq!(h.processes(), 2);
}

#[tokio::test]
async fn the_models_are_listed_without_a_session() {
    let h = Harness::codex("stream-text");
    let codex = pid("codex");
    // Asked for at once: one process tells both.
    let (first, second) = tokio::join!(h.svc.models(&codex, true), h.svc.models(&codex, true));
    assert_eq!(first.models.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(), ["gpt-fake", "gpt-fake-mini"]);
    assert_eq!(first, second);
    assert_eq!(h.processes(), 1);
    assert!(h.params("thread/start").is_empty());
    // Another account may have others.
    h.svc.account_changed(&codex);
    assert_eq!(h.svc.models(&codex, true).await.models, first.models);
    assert_eq!(h.processes(), 2);
    // So may another gateway.
    h.deps.set_env("OPENAI_BASE_URL", "https://gw.example/v1");
    for _ in 0..2 {
        assert_eq!(h.svc.models(&codex, true).await.models, first.models);
        assert_eq!(h.processes(), 3);
    }
}

#[tokio::test]
async fn a_gateway_kept_as_a_secret_is_not_on_the_command_line() {
    const URL: &str = "https://gw.example/v1/tok-s3cr3t";
    for secret in [false, true] {
        let h = Harness::codex("stream-text");
        match secret {
            true => h.deps.set_secret_env("OPENAI_BASE_URL", URL),
            false => h.deps.set_env("OPENAI_BASE_URL", URL),
        }
        assert!(!h.svc.models(&pid("codex"), true).await.models.is_empty());
        let t = h.thread().await;
        assert_eq!(h.deps.session_envs(), 0, "nothing tells of unreadable secrets while no session starts");
        h.say(&t, "x").await;
        assert_eq!(h.deps.session_envs(), 1);
        assert_eq!(status(&h.until_turn_end(&t).await), &TurnStatus::Completed);
        let argv: Vec<String> = h.fake_log().iter().filter(|l| l.get("argv").is_some()).map(|l| l["argv"].to_string()).collect();
        assert_eq!(argv.len(), 2);
        assert!(argv.iter().all(|line| line.contains("tok-s3cr3t") != secret), "{argv:?}");
        // The thread works through the gateway all the same.
        let config = &h.params("thread/start")[0]["config"];
        let gateway = [&config["model_provider"], &config["model_providers.unimux-gateway.base_url"]].map(Value::as_str);
        assert_eq!(gateway, if secret { [Some("unimux-gateway"), Some(URL)] } else { [None, None] });
    }
}

/// Codex restores both by itself for a resume that names no provider, else they have to be named.
#[tokio::test]
async fn a_thread_resumed_through_a_gateway_keeps_its_model_and_effort() {
    for secret in [false, true] {
        let h = Harness::codex("stream-text");
        match secret {
            true => h.deps.set_secret_env("OPENAI_BASE_URL", "https://gw.example/v1"),
            false => h.deps.set_env("OPENAI_BASE_URL", "https://gw.example/v1"),
        }
        let t = h.thread().await;
        h.say(&t, "x").await;
        h.until_turn_end(&t).await;
        h.svc.close(&t).await.unwrap();
        // The user went on with it in a terminal, with another model.
        let rollout = find_codex_rollout(&h.dir.path().join("codex-home"), &h.provider_session(&t)).unwrap();
        let other = json!({ "type": "turn_context", "payload": { "model": "gpt-fake-mini", "effort": "high" } });
        append_jsonl(&rollout, &[other]).unwrap();
        h.say(&t, "y").await;
        assert_eq!(status(&h.until_turn_end(&t).await), &TurnStatus::Completed);
        let resume = &h.params("thread/resume")[0];
        let sent = [&resume["config"]["model_provider"], &resume["model"], &resume["config"]["model_reasoning_effort"]];
        let named = ["unimux-gateway", "gpt-fake-mini", "high"].map(Some);
        assert_eq!(sent.map(Value::as_str), if secret { named } else { [None; 3] });
    }
}

/// Codex never changes the provider of a saved thread: the conversation goes on in a copy, there and back.
#[tokio::test]
async fn a_thread_goes_on_when_the_gateway_is_set_or_removed() {
    const URL: &str = "https://gw.example/v1";
    for (secret, picked) in [(false, false), (true, false), (false, true), (true, true)] {
        let case = format!("secret: {secret}, model picked: {picked}");
        let h = Harness::codex("stream-text");
        let rollout = |t: &ThreadId| {
            let path = find_codex_rollout(&h.dir.path().join("codex-home"), &h.provider_session(t)).unwrap();
            let lines = std::fs::read_to_string(&path).unwrap();
            (path, lines.lines().map(|line| serde_json::from_str::<Value>(line).unwrap()["payload"].take()).collect::<Vec<_>>())
        };
        let t = h.thread().await;
        h.say(&t, "x").await;
        h.until_turn_end(&t).await;
        h.svc.close(&t).await.unwrap();
        let (path, saved) = rollout(&t);
        assert_eq!(saved[0]["model_provider"], "openai");
        append_jsonl(&path, &[json!({ "type": "turn_context", "payload": { "model": "gpt-fake-mini", "effort": "high" } })])
            .unwrap();
        let first = h.provider_session(&t);
        if picked {
            h.svc.set_model(&t, ModelChoice::model(Some("gpt-picked".into()))).await.unwrap();
        }

        match secret {
            true => h.deps.set_secret_env("OPENAI_BASE_URL", URL),
            false => h.deps.set_env("OPENAI_BASE_URL", URL),
        }
        // The second message finds the thread under the gateway and resumes it.
        for text in ["y", "z"] {
            h.say(&t, text).await;
            assert_eq!(status(&h.until_turn_end(&t).await), &TurnStatus::Completed, "{case}");
            h.svc.close(&t).await.unwrap();
            let (_, saved) = rollout(&t);
            assert_eq!(saved[0]["model_provider"], "unimux-gateway", "{case}");
            let turn = saved.iter().rfind(|line| line.get("effort").is_some()).unwrap();
            let kept = if picked { (json!("gpt-picked"), Value::Null) } else { (json!("gpt-fake-mini"), json!("high")) };
            assert_eq!((turn["model"].clone(), turn["effort"].clone()), kept, "{case}");
        }
        let forks = h.params("thread/fork");
        assert_eq!((forks.len(), forks[0]["threadId"].as_str()), (1, Some(first.as_str())), "{case}");
        assert_eq!(h.params("thread/resume").len(), 1, "{case}");
        let argv: Vec<String> = h.fake_log().iter().filter(|l| l.get("argv").is_some()).map(|l| l["argv"].to_string()).collect();
        assert!(!secret || argv.iter().all(|line| !line.contains(URL)), "{argv:?}");

        // Without the gateway its provider is gone too, and with it the models only it had.
        for (from_gateway, kept) in [(None, ("gpt-fake-mini", json!("high"))), (Some("gw/own"), ("gpt-fake", Value::Null))] {
            let case = format!("{case}, model of the gateway: {from_gateway:?}");
            if let Some(model) = from_gateway {
                match secret {
                    true => h.deps.set_secret_env("OPENAI_BASE_URL", URL),
                    false => h.deps.set_env("OPENAI_BASE_URL", URL),
                }
                h.say(&t, "back").await;
                h.until_turn_end(&t).await;
                h.svc.close(&t).await.unwrap();
                let turn = json!({ "type": "turn_context", "payload": { "model": model, "effort": "high" } });
                append_jsonl(&rollout(&t).0, &[turn]).unwrap();
            }
            let before = h.provider_session(&t);
            h.deps.set_env("OPENAI_BASE_URL", "");
            h.say(&t, "again").await;
            assert_eq!(status(&h.until_turn_end(&t).await), &TurnStatus::Completed, "{case}");
            h.svc.close(&t).await.unwrap();
            let saved = rollout(&t).1;
            assert_eq!(saved[0]["model_provider"], "openai", "{case}");
            assert_eq!(h.params("thread/fork").last().unwrap()["threadId"], before.as_str(), "{case}");
            let turn = saved.iter().rfind(|line| line.get("effort").is_some()).unwrap();
            let kept = if picked { ("gpt-picked", Value::Null) } else { kept };
            assert_eq!((turn["model"].as_str().unwrap(), turn["effort"].clone()), kept, "{case}");
        }
        // Nothing failed on the way.
        assert!(!h.events(&t).iter().any(|e| matches!(e, ThreadEvent::Notice { .. })), "{case}");
    }
}

#[tokio::test]
async fn a_process_that_still_runs_is_found_after_the_one_of_a_resumed_thread_ended() {
    let h = Harness::codex("slow-stream");
    let (a, b, c) = (h.thread().await, h.thread().await, h.thread().await);
    h.say(&a, "x").await;
    h.say(&b, "x").await;
    h.svc.close(&a).await.unwrap();
    h.until_turn_end(&a).await;
    // Resumed on a process of its own, which ends with it; `b` still works on the first one.
    h.say(&a, "/scenario stream-text\nx").await;
    h.until_turn_end(&a).await;
    assert_eq!(h.processes(), 2);
    h.svc.close(&a).await.unwrap();
    assert!(!h.svc.models(&pid("codex"), true).await.models.is_empty());
    h.say(&c, "/scenario stream-text\nx").await;
    assert_eq!(status(&h.until_turn_end(&c).await), &TurnStatus::Completed);
    assert_eq!(h.processes(), 2);
    h.svc.interrupt(&b).await.unwrap();
    assert_eq!(status(&h.until_turn_end(&b).await), &TurnStatus::Interrupted);
}

#[tokio::test]
async fn a_closed_thread_ends_its_turn_and_comes_back_with_its_new_grant() {
    let h = Harness::codex("slow-stream");
    let (a, b) = (h.thread().await, h.thread().await);
    h.say(&a, "x").await;
    h.say(&b, "x").await;
    let session = h.provider_session(&a);
    h.svc.close(&a).await.unwrap();
    assert_eq!(status(&h.until_turn_end(&a).await), &TurnStatus::Interrupted);
    // The process goes on for the other thread, so the turn is stopped by a call.
    assert_eq!(h.params("turn/interrupt")[0]["threadId"], session.as_str());
    assert_eq!(h.params("thread/unsubscribe"), [json!({ "threadId": session })]);
    // The old process still has the thread loaded with its old grant: a new one resumes it.
    h.say(&a, "/scenario stream-text\nx").await;
    assert_eq!(status(&h.until_turn_end(&a).await), &TurnStatus::Completed);
    assert_eq!(h.processes(), 2);
    assert_eq!(h.params("thread/resume")[0]["config"]["mcp_servers.unimux.tool_timeout_sec"], 3660);
    h.svc.interrupt(&b).await.unwrap();
    assert_eq!(status(&h.until_turn_end(&b).await), &TurnStatus::Interrupted);
}

fn choice(model: &str, effort: Option<&str>) -> ModelChoice {
    ModelChoice { model: Some(model.into()), effort: effort.map(str::to_string) }
}

#[tokio::test]
async fn an_effort_goes_with_the_turn_and_a_model_without_one_gets_its_own() {
    let h = Harness::codex("stream-text");
    let t = h.thread().await;
    h.svc.set_model(&t, choice("gpt-fake", Some("high"))).await.unwrap();
    h.say(&t, "a").await;
    h.until_turn_end(&t).await;
    assert_eq!(h.params("thread/start")[0]["config"]["model_reasoning_effort"], "high");
    for (at, (wanted, effort)) in
        [(choice("gpt-fake-mini", Some("low")), "low"), (choice("gpt-fake", None), "medium")].into_iter().enumerate()
    {
        h.svc.set_model(&t, wanted.clone()).await.unwrap();
        h.say(&t, "b").await;
        h.until_turn_end(&t).await;
        let turn = h.params("turn/start").remove(at + 1);
        assert_eq!((turn["model"].as_str(), &turn["effort"]), (wanted.model.as_deref(), &json!(effort)));
    }
    assert_eq!((h.processes(), h.params("thread/resume").len()), (1, 0));

    // The same over a restart: the server restores the level of the model before.
    h.svc.set_model(&t, choice("gpt-fake", Some("high"))).await.unwrap();
    h.say(&t, "c").await;
    h.until_turn_end(&t).await;
    h.svc.close(&t).await.unwrap();
    h.svc.set_model(&t, choice("gpt-fake-mini", None)).await.unwrap();
    h.say(&t, "d").await;
    h.until_turn_end(&t).await;
    assert_eq!(h.params("thread/resume")[0]["config"]["model_reasoning_effort"], "medium");

    // The same model, and the user took its level back.
    let restarted = async |effort: Option<Option<&str>>, at: usize| {
        h.svc.close(&t).await.unwrap();
        if let Some(effort) = effort {
            h.svc.set_model(&t, choice("gpt-fake", effort)).await.unwrap();
        }
        h.say(&t, "e").await;
        h.until_turn_end(&t).await;
        h.params("thread/resume")[at]["config"]["model_reasoning_effort"].clone()
    };
    assert_eq!(restarted(Some(Some("high")), 1).await, "high");
    assert_eq!(restarted(Some(None), 2).await, "medium");
    assert!(!h.svc.thread(&t).unwrap().effort_due);
    // From then on the server keeps what the thread has: the config of the user may say another level.
    assert_eq!(restarted(None, 3).await, Value::Null);
}

#[tokio::test]
async fn the_list_of_codex_has_its_efforts_and_waits_for_a_picker() {
    let h = Harness::codex("stream-text");
    let codex = pid("codex");
    assert_eq!(h.svc.models(&codex, false).await, ModelList::default());
    assert_eq!(h.processes(), 0);
    let list = h.svc.models(&codex, true).await;
    let model = &list.models[0];
    assert_eq!((list.source, model.default_effort.as_deref()), (ModelSource::Live, Some("medium")));
    assert_eq!(model.efforts, ["low", "medium", "high"]);
    // It started in the data folder, never in a project.
    let folder = h.fake_log().iter().find_map(|l| l["cwd"].as_str().map(PathBuf::from)).unwrap();
    assert_eq!(folder.canonicalize().unwrap(), h.dir.path().join("data").canonicalize().unwrap());
}

#[tokio::test]
async fn a_list_is_of_one_version_and_account_and_of_a_day() {
    let h = Harness::codex("stream-text");
    let codex = pid("codex");
    h.deps.set_account("one");
    let first = h.svc.models(&codex, true).await;
    // The app starts again.
    h.deps.restart_models();
    let saved = h.svc.models(&codex, true).await;
    assert_eq!((saved.source, &saved.models, h.processes()), (ModelSource::Saved, &first.models, 1));
    // A new version may have others: until a picker asks, the old list stands.
    h.deps.set_version("2.1.0");
    assert_eq!((h.svc.models(&codex, false).await.source, h.processes()), (ModelSource::Saved, 1));
    assert_eq!((h.svc.models(&codex, true).await.source, h.processes()), (ModelSource::Live, 2));
    h.deps.advance_clock(25 * 60 * 60 * 1000);
    assert_eq!((h.svc.models(&codex, true).await.source, h.processes()), (ModelSource::Live, 3));
    // Nothing of one account is shown to the next.
    h.deps.set_account("two");
    assert_eq!((h.svc.models(&codex, false).await, h.processes()), (ModelList::default(), 3));
}

fn notices_of(events: &[ThreadEvent]) -> Vec<String> {
    let told = |e: &ThreadEvent| match e {
        ThreadEvent::Notice { key, params, .. } => {
            Some([key.as_str()].into_iter().chain(params.values().map(String::as_str)).collect::<Vec<_>>().join(" "))
        }
        _ => None,
    };
    events.iter().filter_map(told).collect()
}

/// A scenario file whose turns run `steps`.
fn own_scenario(h: &Harness, steps: Value) -> String {
    let file = h.dir.path().join("own.jsonl");
    std::fs::write(&file, json!({ "phase": "turn", "n": "*", "steps": steps }).to_string()).unwrap();
    file.to_string_lossy().into_owned()
}

#[tokio::test]
async fn codex_tells_how_full_the_conversation_is_and_compacts_it() {
    let h = Harness::codex("stream-text");
    let t = h.thread().await;
    h.say(&t, "one").await;
    let events = h.until_turn_end(&t).await;
    let used = events.iter().rev().find_map(|e| match e {
        ThreadEvent::Context { context } => *context,
        _ => None,
    });
    let used = used.expect("a context");
    assert_eq!((used.window, used.compact_at, h.svc.thread(&t).unwrap().context), (272_000, None, Some(used)));

    h.svc.compact(&t).await.unwrap();
    let events = h.until_turn_end(&t).await;
    assert_eq!(notices_of(&events), [format!("chat.compacted 500 {}", used.used)]);
    // One turn alone, the one of the actor.
    assert_eq!(events.iter().filter(|e| matches!(e, ThreadEvent::TurnStarted { .. })).count(), 1, "{events:?}");
    assert!(events.iter().any(|e| matches!(e, ThreadEvent::Activity { activity: Activity::Compacting })));
    assert_eq!(h.svc.thread(&t).unwrap().context.map(|c| c.used), Some(500));
    assert_eq!(h.params("thread/compact/start"), [json!({ "threadId": h.provider_session(&t) })]);

    // A new process resumes the thread and says the same again.
    h.svc.close(&t).await.unwrap();
    h.say(&t, "two").await;
    assert_eq!(status(&h.until_turn_end(&t).await), &TurnStatus::Completed);
}

#[tokio::test]
async fn a_summary_of_codex_can_be_stopped() {
    let h = Harness::codex("stream-text");
    let file = own_scenario(&h, json!([{ "compactMs": 60_000 }, { "text": "a" }, { "end": {} }]));
    h.deps.set_env("UNIMUX_FAKE_SCENARIO_FILE", &file);
    let t = h.thread().await;
    h.say(&t, "one").await;
    h.until_turn_end(&t).await;
    h.svc.compact(&t).await.unwrap();
    h.svc.stop_turn(&t).await.unwrap();
    let events = h.until_turn_end(&t).await;
    assert_eq!(notices_of(&events), [""; 0]);
    h.say(&t, "two").await;
    assert_eq!(status(&h.until_turn_end(&t).await), &TurnStatus::Completed);
    assert_eq!(h.processes(), 1);
}

#[tokio::test]
async fn codex_gets_the_answer_to_a_permission_that_it_asks_for_as_a_question() {
    let h = Harness::codex("stream-text");
    let id = "mcp_tool_call_approval_c1";
    let question = json!({ "id": id, "header": "Approve app tool call?", "question": "Allow this app to run tool \"send\"?",
        "options": [{ "label": "Allow", "description": "" }, { "label": "Cancel", "description": "" }] });
    let steps = json!([
        { "request": { "method": "item/tool/requestUserInput", "params": { "questions": [question] } },
          "branch": format!("/answers/{id}/answers/0"), "cases": { "*": [{ "text": "Codex reads: $answer" }] } },
        { "end": {} },
    ]);
    let file = own_scenario(&h, steps);
    h.deps.set_env("UNIMUX_FAKE_SCENARIO_FILE", &file);
    let t = h.thread().await;
    for (option, word) in [("allowOnce", "Allow"), ("deny", "Cancel")] {
        h.say(&t, "send it").await;
        let request = h.until_approval(&t).await;
        assert_eq!((request.kind, request.questions.is_none()), (ApprovalKind::Tool, true));
        h.answer(&request.request_id, option).await;
        let events = h.until_turn_end(&t).await;
        assert!(serde_json::to_string(&events).unwrap().contains(&format!("Codex reads: {word}")), "{events:?}");
    }
}

#[tokio::test]
async fn a_side_question_to_codex_goes_to_a_fork_that_can_do_nothing() {
    let h = Harness::codex("stream-text");
    let file = own_scenario(&h, json!([{ "text": "Got: $prompt" }, { "end": { "usage": { "input_tokens": 70 } } }]));
    h.deps.set_env("UNIMUX_FAKE_SCENARIO_FILE", &file);
    let config = h.dir.path().join("codex-home/config.toml");
    let servers =
        r#"mcp_servers = { mine = { command = "x" }, "a.b" = { command = "x" }, 'c"d' = { url = "https://x.example" } }"#;
    std::fs::write(&config, servers).unwrap();
    let t = h.thread().await;
    h.say(&t, "one").await;
    h.until_turn_end(&t).await;
    let before = h.svc.thread(&t).unwrap();
    let answer = h.svc.ask_aside(&t, "which word?".into()).await.unwrap();
    assert!(answer.starts_with("Got: This is a side question") && answer.ends_with("Side question: which word?"), "{answer}");
    let next = h.svc.ask_aside(&t, "sure?".into()).await.unwrap();
    assert!(next.contains("Earlier side question: which word?"), "{next}");

    let session = h.provider_session(&t);
    let fork = h.params("thread/fork")[0].clone();
    let project = h.dir.path().join("project").to_string_lossy().into_owned();
    let policy = if fork["approvalPolicy"] == "never" { "never" } else { "untrusted" };
    assert_eq!(
        fork,
        json!({
            "threadId": session, "ephemeral": true, "excludeTurns": true, "cwd": project, "sandbox": "read-only",
            "approvalPolicy": policy, "approvalsReviewer": "user", "disableImplicitProjectTrust": true, "model": "gpt-fake",
            "config": {
                "projects": { project.clone(): { "trust_level": "untrusted" } },
                "mcp_servers": { "mine": { "enabled": false }, "a.b": { "enabled": false }, "c\"d": { "enabled": false } },
                "features.plugins": false, "features.apps": false, "features.connectors": false, "web_search": "disabled",
            },
        })
    );
    // Which servers there are nobody can tell: one of them could act.
    std::fs::write(&config, "[mcp_servers").unwrap();
    let e = h.svc.ask_aside(&t, "still?".into()).await.unwrap_err();
    assert_eq!((e.code, e.key.as_deref()), (ChatErrorCode::Refused, Some(notices::CODEX_CONFIG)));
    assert_eq!(h.params("thread/fork").len(), 2);
    h.wait("both forks closed", || h.params("thread/unsubscribe").len() == 2).await;
    assert!(!h.params("thread/unsubscribe").iter().any(|p| p["threadId"] == session.as_str()));
    // Nothing of it is in the chat.
    let after = h.svc.thread(&t).unwrap();
    assert_eq!((after.updated_at, after.unread, after.cost_usd), (before.updated_at, before.unread, before.cost_usd));
    assert!(!serde_json::to_string(&h.svc.read(&t, None).await.unwrap().events).unwrap().contains("side question"));
    h.say(&t, "two").await;
    assert_eq!(status(&h.until_turn_end(&t).await), &TurnStatus::Completed);
    assert_eq!(h.processes(), 1);
}

#[tokio::test]
async fn what_a_side_question_wants_to_run_is_refused() {
    let h = Harness::codex("approval");
    let t = h.thread().await;
    h.say(&t, "one").await;
    let request = h.until_approval(&t).await;
    // While the agent waits for the user, the question goes beside it.
    assert_eq!(h.svc.ask_aside(&t, "and?".into()).await.unwrap(), "I left the build folder in place.");
    assert_eq!(h.events(&t).iter().filter(|e| matches!(e, ThreadEvent::Approval { .. })).count(), 1);
    h.answer(&request.request_id, "allowOnce").await;
    assert_eq!(status(&h.until_turn_end(&t).await), &TurnStatus::Completed);
}

#[tokio::test]
async fn a_side_question_that_is_stopped_while_codex_copies_the_chat_leaves_no_copy() {
    let h = Harness::codex("stream-text");
    let file = own_scenario(&h, json!([{ "forkMs": 700 }, { "text": "a" }, { "end": {} }]));
    h.deps.set_env("UNIMUX_FAKE_SCENARIO_FILE", &file);
    let t = h.thread().await;
    h.say(&t, "one").await;
    h.until_turn_end(&t).await;
    let waiting = tokio::spawn({
        let (svc, t) = (h.svc.clone(), t.clone());
        async move { svc.ask_aside(&t, "slow".into()).await }
    });
    h.wait("the copy", || h.params("thread/fork").len() == 1).await;
    h.svc.close_aside(&t).await.unwrap();
    assert_eq!(waiting.await.unwrap().unwrap_err().code, ChatErrorCode::Refused);
    assert_eq!(h.params("thread/unsubscribe").len(), 0);
    h.wait("the end of the copy", || h.params("thread/unsubscribe").len() == 1).await;
    assert_ne!(h.params("thread/unsubscribe")[0]["threadId"], h.provider_session(&t).as_str());
    assert_eq!(h.params("turn/start").len(), 1);
    h.say(&t, "two").await;
    assert_eq!(status(&h.until_turn_end(&t).await), &TurnStatus::Completed);
}

#[tokio::test]
async fn a_side_question_to_codex_is_stopped_with_its_turn() {
    let h = Harness::codex("stream-text");
    let cases = json!({ "present": [{ "sleepMs": 60_000 }], "absent": [{ "text": "a" }] });
    let file = own_scenario(&h, json!([{ "flag": "thread/fork", "cases": cases }, { "end": {} }]));
    h.deps.set_env("UNIMUX_FAKE_SCENARIO_FILE", &file);
    let t = h.thread().await;
    h.say(&t, "one").await;
    h.until_turn_end(&t).await;
    let waiting = tokio::spawn({
        let (svc, t) = (h.svc.clone(), t.clone());
        async move { svc.ask_aside(&t, "slow".into()).await }
    });
    h.wait("the turn of the fork", || h.params("turn/start").len() == 2).await;
    h.svc.stop_aside(&t).await.unwrap();
    assert_eq!(waiting.await.unwrap().unwrap_err().code, ChatErrorCode::Refused);
    h.wait("the end of the fork", || h.params("thread/unsubscribe").len() == 1).await;
    let fork = &h.params("thread/unsubscribe")[0]["threadId"];
    assert!(h.params("turn/interrupt").iter().all(|p| p["threadId"] == *fork));
}
