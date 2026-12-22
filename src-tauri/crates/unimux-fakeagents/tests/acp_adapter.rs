//! The ACP adapter of `unimux-chat` against fake-acp: the real service, process, pipes and file gate.
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::Value;
use unimux_chat::testing::{FakeDeps, input, pid};
use unimux_chat::{
    ApprovalDecision, ApprovalRequest, ChatError, ChatErrorCode, ChatService, ChatWireBatch, FailKind, FileChangeKind, ItemBody,
    PermissionLevel, RequestId, SendMode, StartThreadRequest, ThreadEvent, ThreadId, TurnStatus, WireSink,
};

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
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir(dir.path().join("project")).unwrap();
        let deps = FakeDeps::default()
            .with_binary(env!("CARGO_BIN_EXE_fake-acp"))
            .with_project_root("p1", dir.path().join("project"))
            .with_env("UNIMUX_FAKE_PROVIDER", provider)
            .with_env("UNIMUX_FAKE_SCENARIO", scenario)
            .with_env("UNIMUX_FAKE_LOG", dir.path().join("fake.log").to_str().unwrap());
        let svc = ChatService::new(Arc::new(deps), dir.path().join("data"));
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
        let deadline = tokio::time::Instant::now() + PATIENCE;
        loop {
            let events = self.events(t);
            if let Some(end) = events[from..].iter().position(&last) {
                self.seen.lock().unwrap().push((t.clone(), from + end + 1));
                return events[from..=from + end].to_vec();
            }
            assert!(tokio::time::Instant::now() < deadline, "no {what}: {:#?}", &events[from..]);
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

#[tokio::test]
async fn permission_cancel_resume_and_shared_process() {
    let h = Harness::acp("opencode", "approval").await;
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

#[tokio::test]
async fn permission_level_and_model_are_set_on_the_session() {
    let h = Harness::acp("kimi", "stream-text").await;
    let t = h.thread_with(Some(PermissionLevel::Auto), Some("fake-model-mini")).await;
    h.say(&t, "x").await;
    h.until_turn_end(&t).await;
    assert_eq!(h.sent("session/set_mode")[0]["params"]["modeId"], "auto");
    assert_eq!(h.sent("session/set_model")[0]["params"]["modelId"], "fake-model-mini");
    // Live changes of the model and the permission level need no restart.
    h.svc.set_model(&t, Some("fake-model".into())).await.unwrap();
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
async fn a_failed_prompt_fails_the_turn_with_the_agents_words() {
    let h = Harness::acp("opencode", "error").await;
    let t = h.thread().await;
    h.say(&t, "x").await;
    let ev = h.until_turn_end(&t).await;
    let TurnStatus::Failed { kind: FailKind::Provider, message } = status(&ev) else { panic!("{ev:?}") };
    assert_eq!(message, "Internal error: model backend unavailable");
    assert!(completed(&ev).iter().any(|b| matches!(b, ItemBody::AgentMessage { text } if text == "I will start with")));
}
