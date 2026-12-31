//! The ACP adapter of `unimux-chat` against fake-acp: the real service, process, pipes and file gate.
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::{Value, json};
use unimux_chat::acp::signin;
use unimux_chat::testing::{FakeDeps, input, pid, user_server};
use unimux_chat::{
    ApprovalDecision, ApprovalRequest, ChatError, ChatErrorCode, ChatService, ChatWireBatch, FailKind, FileChangeKind, ItemBody,
    McpGrant, ModelChoice, ModelList, ModelProblem, ModelSource, PermissionLevel, RequestId, SendMode, StartThreadRequest,
    ThreadEvent, ThreadId, TurnStatus, WireSink, notices,
};
use unimux_mcp::server::{Config, Connection, McpServer};
use unimux_mcp::tools::NoTools;

const PATIENCE: Duration = Duration::from_secs(30);

/// Every event the window got, by thread.
#[derive(Default)]
struct Window(Mutex<Vec<(ThreadId, ThreadEvent)>>);

impl WireSink for Window {
    fn post(&self, batch: &ChatWireBatch) {
        let mut events = self.0.lock().unwrap();
        for thread in &batch.threads {
            events.extend(thread.events.iter().map(|e| (thread.thread_id.clone(), e.clone())));
        }
    }
}

/// A service whose provider is fake-acp, on scratch folders.
struct Harness {
    svc: Arc<ChatService>,
    window: Arc<Window>,
    provider: &'static str,
    dir: tempfile::TempDir,
    /// How many events of the window earlier waits have used, by thread.
    seen: Mutex<Vec<(ThreadId, usize)>>,
}

impl Harness {
    async fn acp(provider: &'static str, scenario: &str) -> Harness {
        Harness::with(provider, scenario, |deps, _| deps)
    }

    fn with(provider: &'static str, scenario: &str, change: impl FnOnce(FakeDeps, &Path) -> FakeDeps) -> Harness {
        let dir = tempfile::tempdir().unwrap();
        for folder in ["project", "data"] {
            std::fs::create_dir(dir.path().join(folder)).unwrap();
        }
        let deps = FakeDeps::default()
            .with_binary(env!("CARGO_BIN_EXE_fake-acp"))
            .with_project_root("p1", dir.path().join("project"))
            .with_env("UNIMUX_FAKE_PROVIDER", provider)
            .with_env("UNIMUX_FAKE_SCENARIO", scenario)
            .with_env("UNIMUX_FAKE_LOG", dir.path().join("fake.log").to_str().unwrap());
        let svc = ChatService::new(Arc::new(change(deps, dir.path())), dir.path().join("data"));
        let window = Arc::new(Window::default());
        svc.attach_window("main", window.clone());
        Harness { svc, window, provider, dir, seen: Mutex::default() }
    }

    fn project(&self) -> PathBuf {
        self.dir.path().join("project")
    }

    async fn thread_with(&self, permission: Option<PermissionLevel>, model: Option<&str>) -> ThreadId {
        let request = StartThreadRequest {
            project_id: "p1".into(),
            provider: Some(pid(self.provider)),
            permission,
            model: model.map(str::to_string),
            ..Default::default()
        };
        self.svc.start(request).await.unwrap().id
    }

    async fn thread(&self) -> ThreadId {
        self.thread_with(None, None).await
    }

    async fn say(&self, t: &ThreadId, text: &str) {
        self.svc.set_visible("main", Some(t.clone()));
        self.svc.send(t, input(text), SendMode::Queue).await.unwrap();
    }

    fn events(&self, t: &ThreadId) -> Vec<ThreadEvent> {
        self.window.0.lock().unwrap().iter().filter(|(id, _)| id == t).map(|(_, e)| e.clone()).collect()
    }

    /// The events of `t` since the last wait, up to the first that `last` accepts.
    async fn until(&self, t: &ThreadId, what: &str, last: impl Fn(&ThreadEvent) -> bool) -> Vec<ThreadEvent> {
        let from = self.seen.lock().unwrap().iter().rev().find(|(id, _)| id == t).map_or(0, |(_, n)| *n);
        let deadline = Instant::now() + PATIENCE;
        loop {
            let events = self.events(t);
            if let Some(end) = events[from..].iter().position(&last) {
                self.seen.lock().unwrap().push((t.clone(), from + end + 1));
                return events[from..=from + end].to_vec();
            }
            assert!(Instant::now() < deadline, "no {what}: {:#?}", &events[from..]);
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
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

    async fn has_notice(&self, t: &ThreadId, key: &str) -> bool {
        self.until(t, key, |e| matches!(e, ThreadEvent::Notice { key: k, .. } if k == key)).await;
        true
    }

    async fn stop_and_resume(&self, t: &ThreadId) {
        self.svc.close(t).await.unwrap();
        self.say(t, "/scenario stream-text\nagain").await;
        self.until_turn_end(t).await;
    }

    fn fake_log(&self) -> Vec<Value> {
        let text = std::fs::read_to_string(self.dir.path().join("fake.log")).unwrap_or_default();
        text.lines().map(|l| serde_json::from_str(l).unwrap()).collect()
    }

    /// The messages the client sent with `method`.
    fn sent(&self, method: &str) -> Vec<Value> {
        self.fake_log().into_iter().map(|mut l| l["in"].take()).filter(|m| m["method"] == method).collect()
    }

    fn sent_methods(&self) -> Vec<String> {
        self.fake_log().iter().filter_map(|l| l["in"]["method"].as_str().map(str::to_string)).collect()
    }

    fn processes(&self) -> usize {
        self.fake_log().iter().filter(|l| l.get("argv").is_some()).count()
    }
}

fn status(events: &[ThreadEvent]) -> &TurnStatus {
    let Some(ThreadEvent::TurnEnded { status, .. }) = events.last() else { panic!("no turn end") };
    status
}

fn completed(events: &[ThreadEvent]) -> Vec<&ItemBody> {
    let bodies = events.iter().map(|e| match e {
        ThreadEvent::ItemCompleted { item } => Some(&item.body),
        _ => None,
    });
    bodies.flatten().collect()
}

fn same_file(a: &str, b: &Path) -> bool {
    Path::new(a).canonicalize().unwrap() == b.canonicalize().unwrap()
}

#[tokio::test]
async fn prompt_streams_and_file_writes_become_diffs() {
    let h = Harness::acp("opencode", "file-edit").await;
    let t = h.thread().await;
    h.say(&t, "add a line").await;
    let ev = h.until_turn_end(&t).await;
    assert_eq!(status(&ev), &TurnStatus::Completed);
    assert!(ev.iter().any(|e| matches!(e, ThreadEvent::TextDelta { .. })));
    let changes: Vec<_> = completed(&ev)
        .into_iter()
        .filter_map(|b| match b {
            ItemBody::FileChange { changes } => Some(changes),
            _ => None,
        })
        .collect();
    // One card, though the agent both writes the file and reports the diff.
    assert_eq!(changes.len(), 1);
    assert_eq!((changes[0].len(), changes[0][0].kind, changes[0][0].stats.added), (1, FileChangeKind::Add, 1));
    let file = h.project().join("hello.txt");
    assert!(same_file(&changes[0][0].path, &file));
    assert!(std::fs::read_to_string(file).unwrap().contains("hello"));
    assert!(ev.iter().any(|e| matches!(e, ThreadEvent::Usage { reported_cost_usd: Some(c), .. } if *c > 0.0)));
}

/// The window that shows the thread folds the parts into the message that started; one that opens it meanwhile reads it.
#[tokio::test(flavor = "multi_thread")]
async fn text_that_is_still_written_shows_to_a_late_reader_and_is_logged_once() {
    let h = Harness::acp("opencode", "slow-stream").await;
    let t = h.thread().await;
    h.say(&t, "go").await;
    let events = h.until(&t, "text", |e| matches!(e, ThreadEvent::TextDelta { .. })).await;
    let Some(ThreadEvent::TextDelta { item_id, .. }) = events.last() else { unreachable!() };
    let starts = |e: &ThreadEvent| matches!(e, ThreadEvent::ItemStarted { item } if item.id == *item_id);
    assert!(events.iter().any(starts), "{events:#?}");
    let page = h.svc.read(&t, None).await.unwrap().events;
    let written = page.iter().rev().find_map(|e| match &e.event {
        ThreadEvent::ItemStarted { item } if item.id == *item_id => Some(item.body.clone()),
        _ => None,
    });
    assert!(matches!(&written, Some(ItemBody::AgentMessage { text, .. }) if !text.is_empty()), "{written:?}");

    h.svc.interrupt(&t).await.unwrap();
    h.until_turn_end(&t).await;
    // Read in a new run: only what is on disk.
    h.svc.shutdown(Duration::from_secs(5)).await;
    let log = std::fs::read_to_string(h.dir.path().join(format!("data/chat/threads/{}.jsonl", t.0))).unwrap();
    assert!(!log.contains("textDelta"));
    assert!(log.lines().filter(|line| line.contains(&item_id.0)).count() <= 2, "{log}");
}

#[tokio::test]
async fn permission_cancel_resume_and_shared_process() {
    let h = Harness::acp("kimi", "approval").await;
    let (a, b) = (h.thread().await, h.thread().await);
    h.say(&a, "x").await;
    let req = h.until_approval(&a).await;
    assert_eq!(req.options[0].label, "Allow once");
    h.answer(&req.request_id, &req.options[0].id).await;
    let ev = h.until_turn_end(&a).await;
    assert!(completed(&ev).iter().any(|b| matches!(b, ItemBody::Command { command, .. } if command == "rm -rf build")));

    h.say(&b, "/scenario slow-stream\nx").await;
    h.until(&b, "text", |e| matches!(e, ThreadEvent::TextDelta { .. })).await;
    h.svc.interrupt(&b).await.unwrap();
    assert_eq!(status(&h.until_turn_end(&b).await), &TurnStatus::Interrupted);
    assert_eq!(h.processes(), 1);

    h.stop_and_resume(&a).await;
    assert!(h.sent_methods().contains(&"session/load".to_string()));
    // The replayed past is not shown again, and the thread keeps its session.
    assert!(!h.events(&a).iter().any(|e| format!("{e:?}").contains("An earlier answer.")));
    assert_eq!(h.sent("session/new").len(), 2);
}

/// OpenCode has one MCP server of a name for a folder, whichever session brought it last: in one process the tools of `a` would
/// run with the token of `b`.
#[tokio::test]
async fn a_thread_of_an_agent_that_mixes_up_the_servers_of_its_sessions_has_its_own_process() {
    let h = Harness::acp("opencode", "stream-text").await;
    let (a, b) = (h.thread().await, h.thread().await);
    for t in [&a, &b, &a] {
        h.say(t, "x").await;
        assert_eq!(status(&h.until_turn_end(t).await), &TurnStatus::Completed);
    }
    assert_eq!((h.processes(), h.sent("session/new").len(), h.sent("session/load").len()), (2, 2, 0));
}

#[tokio::test]
async fn an_agent_without_http_servers_starts_with_a_notice_about_the_ones_it_misses() {
    const LEFT_OUT: &str = "Pominięto własne narzędzia {name}: {provider} nie przyjmuje serwerów HTTP.";
    for (provider, missing) in [("cline", vec!["api"]), ("kimi", vec![])] {
        let h = Harness::with(provider, "stream-text", |deps, _| {
            let mut api = user_server();
            api["def"] = json!({ "id": "s2", "name": "api", "transport": "http", "url": "https://x.example/mcp", "enabled": true, "scope": {} });
            deps.set_user_servers(vec![user_server(), api]);
            deps
        });
        let t = h.thread().await;
        h.say(&t, "x").await;
        let events = h.until_turn_end(&t).await;
        let named = events.iter().filter_map(|e| match e {
            ThreadEvent::Notice { key, params, .. } if key == LEFT_OUT => {
                Some((params["name"].as_str(), params["provider"].as_str()))
            }
            _ => None,
        });
        assert_eq!(named.collect::<Vec<_>>(), missing.into_iter().map(|name| (name, "Cline")).collect::<Vec<_>>());
    }
}

#[tokio::test]
async fn an_interrupt_settles_the_open_permission_request() {
    let h = Harness::acp("kimi", "approval").await;
    let t = h.thread().await;
    h.say(&t, "x").await;
    let req = h.until_approval(&t).await;
    h.svc.interrupt(&t).await.unwrap();
    assert_eq!(status(&h.until_turn_end(&t).await), &TurnStatus::Interrupted);
    h.until(&t, "approval end", |e| matches!(e, ThreadEvent::ApprovalDone { request_id, .. } if *request_id == req.request_id))
        .await;
    h.say(&t, "/scenario stream-text\nx").await;
    assert_eq!(status(&h.until_turn_end(&t).await), &TurnStatus::Completed);
}

#[tokio::test]
async fn auth_required_marks_the_thread_signed_out() {
    let h = Harness::acp("opencode", "auth-required").await;
    let t = h.thread().await;
    let err = h.svc.send(&t, input("x"), SendMode::Queue).await;
    assert!(
        matches!(err, Err(ChatError { code: ChatErrorCode::SignedOut, .. }))
            || h.has_notice(&t, "Zaloguj się do {provider}, aby kontynuować.").await
    );
}

/// Without an account OpenCode offers its free models only: they need no sign-in, any other one does.
#[tokio::test]
async fn a_paid_model_asks_for_the_account_and_a_free_one_never() {
    const SIGN_IN: &str = "Zaloguj się do {provider}, aby kontynuować.";
    for (model, asks) in [("opencode/claude-opus-5-6", true), ("opencode/gone-free", false)] {
        let h = Harness::acp("opencode", "stream-text").await;
        let t = h.thread_with(None, Some(model)).await;
        let _ = h.svc.send(&t, input("x"), SendMode::Queue).await;
        let events = h.until(&t, "why nothing starts", |e| matches!(e, ThreadEvent::Notice { .. })).await;
        let has_asked = events.iter().any(|e| matches!(e, ThreadEvent::Notice { key, .. } if key == SIGN_IN));
        assert_eq!(has_asked, asks, "{model}: {events:?}");
    }
    let h = Harness::acp("opencode", "stream-text").await;
    let t = h.thread_with(None, Some("opencode/flint-v1.1-free")).await;
    h.say(&t, "x").await;
    assert_eq!(status(&h.until_turn_end(&t).await), &TurnStatus::Completed);
}

/// Another model is what helps then, not a sign-in.
#[tokio::test]
async fn a_free_model_that_is_refused_or_used_up_offers_another_one() {
    for (error, kind) in [
        (r#"{"code":-32000,"message":"Authentication required","data":{}}"#, FailKind::Provider),
        (
            r#"{"code":-32603,"message":"Internal error: Free usage limit reached.","data":{"service":"session","errorName":"provider.free-limit"}}"#,
            FailKind::Limit,
        ),
    ] {
        let h = scripted(&format!(r#"{{"phase":"turn","n":"*","steps":[{{"end":{{"error":{error}}}}}]}}"#));
        let t = h.thread().await;
        h.say(&t, "x").await;
        let ev = h.until_turn_end(&t).await;
        let TurnStatus::Failed { kind: found, model_refused, .. } = status(&ev) else { panic!("{ev:?}") };
        assert_eq!((*found, *model_refused), (kind, true));
    }
}

#[tokio::test]
async fn permission_level_and_model_are_set_on_the_session() {
    let h = Harness::acp("kimi", "stream-text").await;
    let t = h.thread_with(Some(PermissionLevel::Auto), Some("fake-model-mini")).await;
    h.say(&t, "x").await;
    h.until_turn_end(&t).await;
    assert_eq!(h.sent("session/set_mode")[0]["params"]["modeId"], "auto");
    assert_eq!(h.sent("session/set_model")[0]["params"]["modelId"], "fake-model-mini");
    // Live changes of the model and the permission level need no restart.
    h.svc.set_model(&t, ModelChoice::model(Some("fake-model".into()))).await.unwrap();
    h.say(&t, "x").await;
    h.until_turn_end(&t).await;
    assert_eq!((h.sent("session/set_model").len(), h.sent("session/load").len()), (2, 0));
    h.svc.set_permission(&t, PermissionLevel::Ask).await.unwrap();
    h.say(&t, "x").await;
    h.until_turn_end(&t).await;
    let modes = h.sent("session/set_mode");
    assert_eq!((modes.len(), modes[1]["params"]["modeId"].as_str()), (2, Some("ask")));
    assert_eq!((h.sent("session/load").len(), h.sent("session/new").len(), h.processes()), (0, 1, 1));
}

#[tokio::test]
async fn threads_in_other_folders_of_a_project_share_its_process() {
    let h = Harness::acp("kimi", "stream-text").await;
    let worktree = h.dir.path().join("worktree");
    std::fs::create_dir(&worktree).unwrap();
    let request = StartThreadRequest {
        project_id: "p1".into(),
        provider: Some(pid(h.provider)),
        cwd: Some(worktree.to_str().unwrap().into()),
        ..Default::default()
    };
    let (a, b) = (h.svc.start(request).await.unwrap().id, h.thread().await);
    for t in [&a, &b] {
        h.say(t, "x").await;
        h.until_turn_end(t).await;
    }
    let folders: Vec<_> = h.sent("session/new").iter().map(|m| PathBuf::from(m["params"]["cwd"].as_str().unwrap())).collect();
    assert_eq!((folders, h.processes()), (vec![worktree, h.project()], 1));
}

#[tokio::test]
async fn a_crash_fails_the_turn_and_the_next_message_loads_the_session() {
    let h = Harness::acp("opencode", "crash-mid-turn").await;
    let t = h.thread().await;
    h.say(&t, "x").await;
    let ev = h.until_turn_end(&t).await;
    assert!(matches!(status(&ev), TurnStatus::Failed { kind: FailKind::ProcessExited, .. }));
    h.has_notice(&t, "Proces dostawcy zakończył się w trakcie odpowiedzi. Następna wiadomość wznowi rozmowę.").await;
    h.say(&t, "/scenario stream-text\nx").await;
    assert_eq!(status(&h.until_turn_end(&t).await), &TurnStatus::Completed);
    assert_eq!((h.processes(), h.sent("session/load").len()), (2, 1));
}

#[tokio::test]
async fn after_an_account_change_a_new_session_does_not_join_the_old_process() {
    let h = Harness::acp("kimi", "stream-text").await;
    let (a, b) = (h.thread().await, h.thread().await);
    h.say(&a, "/scenario slow-stream\nx").await;
    h.until(&a, "text", |e| matches!(e, ThreadEvent::TextDelta { .. })).await;
    h.svc.account_changed(&pid("kimi"));
    h.say(&b, "x").await;
    assert_eq!(status(&h.until_turn_end(&b).await), &TurnStatus::Completed);
    // The turn that ran keeps its own process.
    assert_eq!(h.processes(), 2);
    h.svc.interrupt(&a).await.unwrap();
    assert_eq!(status(&h.until_turn_end(&a).await), &TurnStatus::Interrupted);
}

#[tokio::test]
async fn a_failed_prompt_fails_the_turn_with_the_agents_words() {
    let h = Harness::acp("opencode", "error").await;
    let t = h.thread().await;
    h.say(&t, "x").await;
    let ev = h.until_turn_end(&t).await;
    let TurnStatus::Failed { kind: FailKind::Provider, message, .. } = status(&ev) else { panic!("{ev:?}") };
    assert_eq!(message, "Internal error: model backend unavailable");
    assert!(completed(&ev).iter().any(|b| matches!(b, ItemBody::AgentMessage { text, .. } if text == "I will start with")));
}

const SESSION_EXPIRED: &str = "Poprzednia sesja dostawcy wygasła. Zaczęto nową sesję w tym czacie.";

#[tokio::test]
async fn a_lost_session_starts_a_new_one_with_a_notice() {
    for provider in ["cline", "devin"] {
        let h = Harness::acp(provider, "resume").await;
        let t = h.thread().await;
        h.say(&t, "x").await;
        h.until_turn_end(&t).await;
        h.svc.close(&t).await.unwrap();
        h.say(&t, "x").await;
        assert!(h.has_notice(&t, SESSION_EXPIRED).await);
        assert_eq!(status(&h.until_turn_end(&t).await), &TurnStatus::Completed);
        let sessions: Vec<_> = h.sent_methods().into_iter().filter(|m| m.starts_with("session/")).collect();
        let [new, prompt, load] = ["session/new", "session/prompt", "session/load"];
        assert_eq!(
            sessions.iter().filter(|m| !m.starts_with("session/set")).collect::<Vec<_>>(),
            [new, prompt, load, new, prompt]
        );
    }
}

/// The agent finds a command only at the start of the prompt, so the instructions wait for the first message that is none, also
/// when the session was loaded again before it. (Not with Gemini: it asks again for its sign-in for 15 seconds first.)
#[tokio::test]
async fn a_command_goes_before_the_instructions() {
    for stops in [false, true] {
        let h = Harness::with("kimi", "stream-text", |deps, _| deps.with_app_layer("You work in unimux."));
        let t = h.thread().await;
        for text in ["/init", "/memory show", "hello", "again", "/init"] {
            h.say(&t, text).await;
            assert_eq!(status(&h.until_turn_end(&t).await), &TurnStatus::Completed);
            if stops {
                h.svc.close(&t).await.unwrap();
            }
        }
        let texts = |m: &Value| -> Vec<String> {
            m["params"]["prompt"].as_array().unwrap().iter().map(|b| b["text"].as_str().unwrap().to_string()).collect()
        };
        let sent: Vec<_> = h.sent("session/prompt").iter().map(texts).collect();
        let wanted: [&[&str]; 5] = [&["/init"], &["/memory show"], &["You work in unimux.", "hello"], &["again"], &["/init"]];
        assert_eq!(sent, wanted, "{stops}");
    }
}

#[tokio::test]
async fn sessions_get_the_unimux_server_over_http_or_through_the_bridge() {
    let (http, stdio) = (Harness::acp("opencode", "stream-text").await, Harness::acp("cline", "stream-text").await);
    for h in [&http, &stdio] {
        let t = h.thread().await;
        h.say(&t, "x").await;
        h.until_turn_end(&t).await;
        let servers = h.sent("session/new")[0]["params"]["mcpServers"].clone();
        assert_eq!((servers.as_array().unwrap().len(), &servers[0]["name"]), (1, &"unimux".into()));
        let token = format!("token-{t}");
        if h.provider == "opencode" {
            assert_eq!(servers[0]["type"], "http");
            assert_eq!(servers[0]["headers"][0]["value"], format!("Bearer {token}"));
            continue;
        }
        assert_eq!(servers[0]["args"][0], "--mcp-stdio-bridge");
        assert!(!servers.to_string().contains(&token));
        let file = std::fs::read_to_string(servers[0]["args"][1].as_str().unwrap()).unwrap();
        assert!(file.contains(&token));
        // A loaded session gets them too.
        h.stop_and_resume(&t).await;
        assert_eq!(h.sent("session/load")[0]["params"]["mcpServers"], servers);
    }
}

#[tokio::test]
async fn acp_session_new_lists_user_servers() {
    let h = Harness::with("opencode", "stream-text", |deps, _| {
        deps.set_user_servers(vec![user_server()]);
        deps
    });
    let t = h.thread().await;
    h.say(&t, "x").await;
    h.until_turn_end(&t).await;
    let servers = h.sent("session/new")[0]["params"]["mcpServers"].clone();
    let env = json!([{ "name": "LOG", "value": "1" }, { "name": "GH_TOKEN", "value": "s3cr3t" }]);
    assert_eq!(servers[0]["name"], "unimux");
    assert_eq!(servers[1], json!({ "name": "gh", "command": "npx", "args": ["-y", "gh-mcp"], "env": env }));
}

#[tokio::test]
#[ignore = "needs MC_APP_BINARY, a unimux binary with this code"]
async fn stdio_only_agents_reach_unimux_through_the_bridge() {
    let app = std::env::var("MC_APP_BINARY").expect("MC_APP_BINARY is not set");
    let server = McpServer::new(Arc::new(NoTools), Config::default());
    server.start().await.unwrap();
    let (url, token) = (server.url().unwrap(), server.issue_token("thread:t1"));
    let h = Harness::with("opencode", "stream-text", |deps, dir| {
        let file = dir.join("bridge.jsonl");
        std::fs::write(&file, r#"{"phase":"turn","n":1,"steps":[{"mcp":{"method":"tools/list"}}]}"#).unwrap();
        deps.with_env("UNIMUX_FAKE_SCENARIO_FILE", file.to_str().unwrap())
            .with_env("UNIMUX_FAKE_ACP_HTTP", "0")
            .with_env("MC_APP_BINARY", &app)
            .with_mcp(move |_| McpGrant { url: url.clone(), token: token.clone(), servers: Vec::new() })
    });
    let t = h.thread().await;
    h.say(&t, "x").await;
    assert_eq!(status(&h.until_turn_end(&t).await), &TurnStatus::Completed);
    // The server saw the thread's token list the tools.
    assert_eq!(server.connection("thread:t1"), Connection::Connected);
    server.stop();
}

/// No ACP agent reads a message during its prompt, so none says it does: the user sees the message wait and can change it.
#[tokio::test]
async fn a_message_to_an_agent_at_work_waits_in_the_queue_for_the_next_turn() {
    let h = Harness::acp("opencode", "approval").await;
    let t = h.thread().await;
    h.say(&t, "x").await;
    let req = h.until_approval(&t).await;
    let steers = |e: &ThreadEvent| matches!(e, ThreadEvent::SessionReady { capabilities, .. } if capabilities.steer);
    assert!(!h.events(&t).iter().any(steers));
    h.svc.send(&t, input("/scenario stream-text\nand this"), SendMode::Steer).await.unwrap();
    let waits = |e: &ThreadEvent| matches!(e, ThreadEvent::QueueChanged { items } if items.len() == 1);
    h.until(&t, "the waiting message", waits).await;
    let messages = || h.events(&t).iter().filter(|e| matches!(e, ThreadEvent::UserMessage { .. })).count();
    assert_eq!((messages(), h.sent("session/prompt").len()), (1, 1));
    h.answer(&req.request_id, &req.options[0].id).await;
    for _ in 0..2 {
        assert_eq!(status(&h.until_turn_end(&t).await), &TurnStatus::Completed);
    }
    assert_eq!((messages(), h.sent("session/prompt").len()), (2, 2));
}

/// A harness of OpenCode with a scenario file of `lines`.
fn scripted(lines: &str) -> Harness {
    Harness::with("opencode", "stream-text", |deps, dir| {
        let file = dir.join("scripted.jsonl");
        std::fs::write(&file, lines).unwrap();
        deps.with_env("UNIMUX_FAKE_SCENARIO_FILE", file.to_str().unwrap())
    })
}

#[tokio::test]
async fn a_message_for_a_turn_that_fails_or_stops_starts_the_next_one() {
    let error = r#"{"end":{"error":{"code":-32003,"message":"Quota exceeded"}}}"#;
    for end in [error, r#"{"exit":3}"#, "stop"] {
        let last = if end == "stop" { "" } else { &format!(",{end}") };
        let call = r#"{"update":{"sessionUpdate":"tool_call","title":"ls","kind":"execute","status":"pending"}}"#;
        let ask = r#"{"request":{"method":"session/request_permission"}}"#;
        let h = scripted(&format!("{{\"phase\":\"turn\",\"n\":1,\"steps\":[{call},{ask}{last}]}}\n"));
        let t = h.thread().await;
        h.say(&t, "x").await;
        let req = h.until_approval(&t).await;
        for text in ["/scenario stream-text\none", "/scenario stream-text\ntwo"] {
            h.svc.send(&t, input(text), SendMode::Steer).await.unwrap();
        }
        // The answer comes after both messages, a stop too: the actor takes them in order.
        if end == "stop" {
            h.svc.interrupt(&t).await.unwrap();
        } else {
            h.answer(&req.request_id, &req.options[0].id).await;
        }
        let ended = h.until_turn_end(&t).await;
        match status(&ended) {
            TurnStatus::Interrupted => assert_eq!(end, "stop"),
            // After a limit or a crash they wait for the user's next message, which goes behind them.
            TurnStatus::Failed { kind: FailKind::Limit, .. } => {
                assert_eq!(end, error);
                assert_eq!(h.sent("session/prompt").len(), 1);
                h.say(&t, "/scenario stream-text\nthree").await;
            }
            TurnStatus::Failed { kind: FailKind::ProcessExited, .. } => {
                h.has_notice(&t, "Proces dostawcy zakończył się w trakcie odpowiedzi. Następna wiadomość wznowi rozmowę.").await;
                assert_eq!(h.sent("session/prompt").len(), 1);
                h.say(&t, "/scenario stream-text\nthree").await;
            }
            other => panic!("{end}: {other:?}"),
        }
        let queued = |e: &ThreadEvent| matches!(e, ThreadEvent::QueueChanged { items } if items.len() == 2 && items[0].text.ends_with("one"));
        assert!(h.events(&t).iter().any(queued), "{end}");
        let wanted: &[&str] = if end == "stop" { &["x", "one", "two"] } else { &["x", "one", "two", "three"] };
        for _ in &wanted[1..] {
            assert_eq!(status(&h.until_turn_end(&t).await), &TurnStatus::Completed, "{end}");
        }
        let text = |m: &Value| m["params"]["prompt"][0]["text"].as_str().unwrap().lines().last().unwrap().to_string();
        assert_eq!(h.sent("session/prompt").iter().map(text).collect::<Vec<_>>(), wanted, "{end}");
    }
}

#[tokio::test]
async fn grok_tells_its_credits_after_a_turn() {
    let h = Harness::acp("grok", "stream-text").await;
    let t = h.thread().await;
    h.say(&t, "x").await;
    h.until_turn_end(&t).await;
    let events = h.until(&t, "limits", |e| matches!(e, ThreadEvent::Limits { .. })).await;
    let Some(ThreadEvent::Limits { provider, windows }) = events.last() else { unreachable!() };
    assert_eq!((provider.as_str(), windows[0].kind.as_str(), windows[0].used_percent), ("grok", "credits", 42.5));
}

#[tokio::test]
async fn an_untrusted_folder_is_named_as_the_reason() {
    let exits = Harness::with("cursor", "stream-text", |deps, dir| {
        let file = dir.join("untrusted.jsonl");
        let init = r#"{"phase":"init","steps":[{"stderr":"Workspace Trust Required\nRun the agent here once."},{"exit":1}]}"#;
        std::fs::write(&file, format!("{init}\n")).unwrap();
        deps.with_env("UNIMUX_FAKE_SCENARIO_FILE", file.to_str().unwrap())
    });
    let refuses =
        Harness::with("cursor", "stream-text", |deps, _| deps.with_env("UNIMUX_FAKE_ACP_REFUSE", "Workspace Trust Required"));
    for (h, sessions) in [(exits, 0), (refuses, 1)] {
        let t = h.thread().await;
        h.say(&t, "x").await;
        let untrusted = "{provider} nie ufa temu folderowi. Otwórz go raz w {provider} i zaufaj mu, potem spróbuj ponownie.";
        let events = h.until(&t, "notice", |e| matches!(e, ThreadEvent::Notice { .. })).await;
        let Some(ThreadEvent::Notice { key, params, .. }) = events.last() else { unreachable!() };
        assert_eq!((key.as_str(), params["provider"].as_str()), (untrusted, "Cursor"));
        assert_eq!(h.sent("session/new").len(), sessions);
    }
}

/// Lets the paused clock follow the real one `factor` times as fast, so that processes get their time.
fn pace(factor: Arc<AtomicU32>) {
    tokio::spawn(async move {
        loop {
            let _ = tokio::task::spawn_blocking(|| std::thread::sleep(Duration::from_millis(5))).await;
            tokio::time::advance(Duration::from_millis(5) * factor.load(Ordering::Relaxed)).await;
        }
    });
}

#[tokio::test(start_paused = true)]
async fn gemini_rechecks_auth_while_offline() {
    let factor = Arc::new(AtomicU32::new(1));
    pace(factor.clone());
    for (scenario, tries, waited) in [("stream-text", 3, 15), ("auth-required", 4, 35)] {
        factor.store(1, Ordering::Relaxed);
        let h = Harness::acp("gemini", scenario).await;
        let t = h.thread().await;
        h.say(&t, "x").await;
        let log = h.dir.path().join("fake.log");
        while !std::fs::read_to_string(&log).unwrap_or_default().contains("session/new") {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        factor.store(20, Ordering::Relaxed);
        let start = tokio::time::Instant::now();
        if scenario == "auth-required" {
            h.has_notice(&t, "Zaloguj się do {provider}, aby kontynuować.").await;
        } else {
            assert_eq!(status(&h.until_turn_end(&t).await), &TurnStatus::Completed);
        }
        assert_eq!(h.sent("session/new").len(), tries);
        assert!(start.elapsed() > Duration::from_secs(waited - 1), "{:?}", start.elapsed());
        h.svc.shutdown(Duration::ZERO).await;
    }
}

#[tokio::test(start_paused = true)]
async fn a_sign_in_check_gives_up_on_an_agent_that_hangs() {
    pace(Arc::new(AtomicU32::new(20)));
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("hang.jsonl");
    std::fs::write(&file, "{\"phase\":\"init\",\"steps\":[{\"sleepMs\":60000}]}\n").unwrap();
    let deps = FakeDeps::default().with_binary(env!("CARGO_BIN_EXE_fake-acp"));
    let deps = deps.with_env("UNIMUX_FAKE_SCENARIO_FILE", file.to_str().unwrap());
    let start = tokio::time::Instant::now();
    assert_eq!(signin::is_signed_in(&deps, &pid("antigravity"), dir.path()).await, None);
    let waited = start.elapsed().as_secs();
    assert!((25..40).contains(&waited), "{waited}");
}

#[tokio::test]
async fn an_agent_signs_in_without_a_thread() {
    let dir = tempfile::tempdir().unwrap();
    let deps = |scenario| {
        let deps = FakeDeps::default().with_binary(env!("CARGO_BIN_EXE_fake-acp"));
        deps.with_env("UNIMUX_FAKE_PROVIDER", "cline").with_env("UNIMUX_FAKE_SCENARIO", scenario)
    };
    let (out, cline) = (deps("auth-required"), pid("cline"));
    assert_eq!(signin::is_signed_in(&out, &cline, dir.path()).await, Some(false));
    assert_eq!(signin::is_signed_in(&deps("stream-text"), &cline, dir.path()).await, Some(true));
    assert_eq!(signin::is_signed_in(&deps("no-such-scenario"), &cline, dir.path()).await, None);
    let mut waiting = false;
    signin::authenticate(&out, &cline, dir.path(), "cline", || waiting = true).await.unwrap();
    assert!(waiting);
    let refused = signin::authenticate(&out, &cline, dir.path(), "nope", || ()).await.unwrap_err();
    assert_eq!(refused.code, ChatErrorCode::Failed);
}

fn choice(model: &str, effort: Option<&str>) -> ModelChoice {
    ModelChoice { model: Some(model.into()), effort: effort.map(str::to_string) }
}

fn with_efforts(deps: FakeDeps) -> FakeDeps {
    deps.with_env(unimux_fakeagents::acp::EFFORTS_ENV, "1")
}

#[tokio::test]
async fn an_effort_is_picked_after_the_model_from_the_options_that_one_has() {
    let h = Harness::with("kimi", "stream-text", |deps, _| with_efforts(deps));
    let picked = || {
        let calls = h.sent("session/set_config_option").into_iter();
        calls.map(|m| m["params"]["value"].as_str().unwrap().to_string()).collect::<Vec<_>>()
    };
    let t = h.thread().await;
    h.svc.set_model(&t, choice("fake-model", Some("high"))).await.unwrap();
    h.say(&t, "x").await;
    h.until_turn_end(&t).await;
    assert_eq!(picked(), ["high"], "it runs the model already");

    // This one takes no effort: it is the model of the thread all the same, and the chat says nothing.
    h.svc.set_model(&t, choice("fake-model-mini", Some("high"))).await.unwrap();
    h.say(&t, "x").await;
    let events = h.until_turn_end(&t).await;
    assert_eq!(picked(), ["high", "fake-model-mini"]);
    assert!(!events.iter().any(|e| matches!(e, ThreadEvent::Notice { .. })), "{events:#?}");
    assert!(h.svc.diagnostics(&t).unwrap().contains("refused effort: high"));

    // Its efforts are known only from the answer to the change of the model.
    h.svc.set_model(&t, choice("fake-model", Some("low"))).await.unwrap();
    h.say(&t, "x").await;
    h.until_turn_end(&t).await;
    assert_eq!(picked(), ["high", "fake-model-mini", "fake-model", "low"]);
    assert_eq!((h.processes(), h.sent("session/load").len()), (1, 0));

    let list = h.svc.models(&pid("kimi"), false).await;
    let models: Vec<_> = list.models.iter().map(|m| (m.label.as_str(), m.group.as_deref(), m.efforts.len())).collect();
    assert_eq!(models, [("Fake Model", Some("Fast House"), 3), ("Fake Model Mini", Some("Slow House"), 0)]);
}

/// No effort means the one the model has by itself, not the one that was chosen before.
#[tokio::test]
async fn an_effort_that_is_taken_back_is_gone_from_the_session_too() {
    let h = Harness::with("kimi", "stream-text", |deps, _| deps.with_env(unimux_fakeagents::acp::EFFORTS_ENV, "kept"));
    let picked = || {
        let calls = h.sent("session/set_config_option").into_iter().filter(|m| m["params"]["configId"] == "reasoning");
        calls.map(|m| m["params"]["value"].as_str().unwrap().to_string()).collect::<Vec<_>>()
    };
    let say = async |t: &ThreadId, effort: Option<&str>| {
        h.svc.set_model(t, choice("fake-model", effort)).await.unwrap();
        h.say(t, "x").await;
        h.until_turn_end(t).await;
    };
    // The session knows what the model had, also when the thread began with another effort.
    let t = h.thread().await;
    say(&t, Some("high")).await;
    say(&t, None).await;
    assert_eq!(picked(), ["high", "medium"]);
    // Nobody chose anything: the agent keeps what it has.
    say(&t, None).await;
    assert_eq!(picked(), ["high", "medium"]);

    // Another process loads the session with the old effort; the list of the provider knows the own one.
    let list = h.svc.models(&pid("kimi"), false).await;
    assert_eq!((h.processes(), list.models[0].default_effort.as_deref()), (1, Some("medium")));
    say(&t, Some("high")).await;
    h.svc.close(&t).await.unwrap();
    say(&t, None).await;
    assert_eq!((picked(), h.sent("session/load").len()), (["high", "medium", "high", "medium"].map(String::from).to_vec(), 1));
    assert!(!h.svc.thread(&t).unwrap().effort_due);
    // It is done: the next start leaves it to the agent.
    h.svc.close(&t).await.unwrap();
    h.say(&t, "x").await;
    h.until_turn_end(&t).await;
    assert_eq!((picked().len(), h.sent("session/load").len()), (4, 2));
}

/// Nobody has to try again: there is nothing to choose, today and tomorrow.
#[tokio::test]
async fn an_agent_without_a_choice_of_models_is_asked_once() {
    let h = Harness::with("kimi", "stream-text", |deps, _| deps.with_env(unimux_fakeagents::acp::MODELS_ENV, "0"));
    for _ in 0..3 {
        assert_eq!(h.svc.models(&pid("kimi"), true).await, ModelList::default());
        assert_eq!((h.processes(), h.sent("session/new").len()), (1, 1));
    }
}

/// An agent that is asked again before a chat starts is not asked again for a list: somebody looks at the picker.
#[tokio::test]
async fn a_picker_hears_at_once_that_nobody_is_signed_in() {
    for provider in ["kimi", "gemini", "antigravity"] {
        let h = Harness::acp(provider, "auth-required").await;
        let started = Instant::now();
        let list = h.svc.models(&pid(provider), true).await;
        assert_eq!((list.source, list.problem), (ModelSource::None, Some(ModelProblem::SignedOut)), "{provider}");
        assert!(started.elapsed() < Duration::from_secs(5), "{provider}: {:?}", started.elapsed());
    }
}

#[tokio::test]
async fn an_agent_tells_its_models_to_a_picker_in_the_data_folder() {
    let h = Harness::with("opencode", "stream-text", |deps, _| deps);
    let opencode = pid("opencode");
    assert_eq!(h.svc.models(&opencode, false).await, ModelList::default());
    assert_eq!(h.processes(), 0);
    // Two pickers at once: one process.
    let (list, other) = tokio::join!(h.svc.models(&opencode, true), h.svc.models(&opencode, true));
    assert_eq!((list.source, h.processes()), (ModelSource::Live, 1));
    assert_eq!(list, other);
    let names: Vec<_> = list.models.iter().take(2).map(|m| (m.label.as_str(), m.free, m.default)).collect();
    assert_eq!(names, [("Big Pickle", true, true), ("DeepSeek V4.1 Flash 1214", true, false)]);
    assert!(list.models.iter().all(|m| m.group.is_none()), "one house needs no heading");
    let cwd = PathBuf::from(h.sent("session/new")[0]["params"]["cwd"].as_str().unwrap());
    assert_eq!(cwd, h.dir.path().join("data"));
}

#[tokio::test]
async fn a_program_that_does_not_tell_its_models_ends_with_its_children() {
    let h = Harness::with("kimi", "stream-text", |deps, dir| {
        let file = dir.join("slow.jsonl");
        std::fs::write(&file, r#"{"phase":"init","steps":[{"sleepMs":60000}]}"#).unwrap();
        deps.with_env("UNIMUX_FAKE_SCENARIO_FILE", file.to_str().unwrap())
    });
    let started = Instant::now();
    let list = h.svc.models(&pid("kimi"), true).await;
    assert_eq!((list.source, list.problem), (ModelSource::None, Some(ModelProblem::Failed)));
    assert!(started.elapsed() < Duration::from_secs(20));
    let pid = h.fake_log()[0]["pid"].as_u64().unwrap() as u32;
    while unimux_exec::process_alive(pid) {
        assert!(started.elapsed() < PATIENCE, "it still runs");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

fn with_commands(commands: &'static str) -> Harness {
    Harness::with("opencode", "stream-text", |deps, _| deps.with_env("UNIMUX_FAKE_ACP_COMMANDS", commands))
}

/// The only notice among `events`, with its params.
fn notice_of(events: &[ThreadEvent]) -> String {
    let told = |e: &ThreadEvent| match e {
        ThreadEvent::Notice { key, params, .. } => {
            Some([key.as_str()].into_iter().chain(params.values().map(String::as_str)).collect::<Vec<_>>().join(" "))
        }
        _ => None,
    };
    let all: Vec<String> = events.iter().filter_map(told).collect();
    assert_eq!(all.len(), 1, "{all:?}");
    all.concat()
}

fn can_compact(h: &Harness, t: &ThreadId) -> Option<bool> {
    let caps = h.events(t).into_iter().rev().find_map(|e| match e {
        ThreadEvent::SessionReady { capabilities, .. } => Some(capabilities),
        _ => None,
    });
    let caps = caps.expect("a session");
    assert_eq!(caps.side, Some(false));
    caps.compact
}

#[tokio::test]
async fn an_agent_with_a_command_for_it_compacts() {
    let h = with_commands("help,compress");
    let t = h.thread().await;
    h.say(&t, "one").await;
    h.until_turn_end(&t).await;
    assert_eq!(can_compact(&h, &t), Some(true));
    assert_eq!(h.sent("initialize")[0]["params"]["clientCapabilities"]["session"], json!({ "compaction": {} }));

    h.svc.compact(&t).await.unwrap();
    let events = h.until_turn_end(&t).await;
    assert_eq!(h.sent("session/prompt")[1]["params"]["prompt"], json!([{ "type": "text", "text": "/compress" }]));
    // What the agent says about it is no message.
    assert_eq!(completed(&events), Vec::<&ItemBody>::new());
    assert_eq!(notice_of(&events), "chat.compacted 50 2785");
    let context = || h.svc.thread(&t).unwrap().context.map(|c| (c.used, c.window));
    assert_eq!(context(), Some((50, 200_000)));

    // The history a new process replays says how full it is, and a sleeping chat waits for the commands.
    h.svc.close(&t).await.unwrap();
    h.svc.compact(&t).await.unwrap();
    assert_eq!(notice_of(&h.until_turn_end(&t).await), "chat.compacted 50 600");
    assert_eq!((h.processes(), context()), (2, Some((50, 200_000))));
    assert!(h.events(&t).iter().any(|e| matches!(e, ThreadEvent::Context { context: Some(c) } if c.used == 600)));
}

/// The agent has no other way than its words to say that it did not work.
#[tokio::test]
async fn an_agent_that_could_not_compact_claims_no_success() {
    let h = Harness::with("opencode", "stream-text", |deps, _| {
        let deps = deps.with_env("UNIMUX_FAKE_ACP_COMMANDS", "compress");
        deps.with_env("UNIMUX_FAKE_ACP_NO_SUMMARY", "1")
    });
    let t = h.thread().await;
    h.say(&t, "one").await;
    h.until_turn_end(&t).await;
    h.svc.compact(&t).await.unwrap();
    let events = h.until_turn_end(&t).await;
    assert_eq!(notice_of(&events), format!("{} Compression failed: the model is overloaded.", notices::COMPACT_SAID));
}

#[tokio::test]
async fn an_agent_without_such_a_command_does_not_compact() {
    let h = with_commands("help");
    let t = h.thread().await;
    h.say(&t, "one").await;
    h.until_turn_end(&t).await;
    assert_eq!(can_compact(&h, &t), Some(false));
    assert_eq!(h.svc.compact(&t).await.unwrap_err().code, ChatErrorCode::Refused);
    // Nobody can promise that a question at the side changes nothing.
    assert_eq!(h.svc.ask_aside(&t, "why?".into()).await.unwrap_err().code, ChatErrorCode::Refused);
    assert_eq!(h.sent("session/prompt").len(), 1);

    // One that names no commands may still have it, so the user is told only when they ask.
    let h = Harness::acp("opencode", "stream-text").await;
    let t = h.thread().await;
    h.say(&t, "one").await;
    h.until_turn_end(&t).await;
    assert_eq!(can_compact(&h, &t), None);
    assert_eq!(h.svc.compact(&t).await.unwrap_err().code, ChatErrorCode::Refused);
    h.say(&t, "two").await;
    assert_eq!(status(&h.until_turn_end(&t).await), &TurnStatus::Completed);
}
