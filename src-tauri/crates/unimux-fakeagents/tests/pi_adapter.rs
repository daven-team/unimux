//! The Pi adapter of `unimux-chat` against fake-pi: the real service, process and pipes.
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{Value, json};
use unimux_chat::testing::{FakeDeps, input, pid};
use unimux_chat::{
    Activity, Attachment, AttachmentKind, CapDecision, ChatDeps, ChatService, ChatWireBatch, FailKind, FileChangeKind, ItemBody,
    LiveCounts, ModelChoice, ModelList, ModelSource, PermissionLevel, RefuseReason, Requester, SendMode, SessionOwner, SpawnCaps,
    SpawnRequest, StartThreadRequest, ThreadEvent, ThreadFilter, ThreadId, ThreadStatus, TurnStatus, UserInput, WireSink,
    notices, policy,
};

const PATIENCE: Duration = Duration::from_secs(30);

/// Every event the window of a thread got.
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

/// A service whose Pi is the fake, on scratch folders.
struct Harness {
    svc: Arc<ChatService>,
    dir: tempfile::TempDir,
    /// The window of each thread and how many of its events earlier waits have used.
    windows: Mutex<Vec<(ThreadId, Arc<Window>, usize)>>,
}

impl Harness {
    fn pi(scenario: &str) -> Harness {
        Harness::with(|deps, _| deps.with_env("UNIMUX_FAKE_SCENARIO", scenario))
    }

    /// Every turn runs `steps`; `init` is the scenario's init block.
    fn steps(init: Value, steps: Value) -> Harness {
        Harness::with(|deps, dir| {
            let init = json!({ "phase": "init", "steps": init });
            let turn = json!({ "phase": "turn", "n": "*", "steps": steps });
            let file = dir.join("scenario.jsonl");
            std::fs::write(&file, format!("{init}\n{turn}\n")).unwrap();
            deps.with_env("UNIMUX_FAKE_SCENARIO_FILE", file.to_str().unwrap())
        })
    }

    fn with(change: impl FnOnce(FakeDeps, &std::path::Path) -> FakeDeps) -> Harness {
        let dir = tempfile::tempdir().unwrap();
        for folder in ["project", "pi-home", "data"] {
            std::fs::create_dir(dir.path().join(folder)).unwrap();
        }
        let deps = FakeDeps::default()
            .with_binary(env!("CARGO_BIN_EXE_fake-pi"))
            .with_project_root("p1", dir.path().join("project"))
            .with_env("PI_CODING_AGENT_DIR", dir.path().join("pi-home").to_str().unwrap())
            .with_env("UNIMUX_FAKE_LOG", dir.path().join("fake.log").to_str().unwrap());
        let deps = change(deps, dir.path());
        let svc = ChatService::new(Arc::new(deps), dir.path().join("data"));
        Harness { svc, dir, windows: Mutex::default() }
    }

    async fn thread(&self) -> ThreadId {
        self.thread_with(None).await
    }

    async fn thread_with(&self, model: Option<&str>) -> ThreadId {
        let request = StartThreadRequest {
            project_id: "p1".into(),
            provider: Some(pid("pi")),
            model: model.map(str::to_string),
            ..Default::default()
        };
        let id = self.svc.start(request).await.unwrap().id;
        let events = Arc::new(Window::default());
        self.svc.attach_window(&id.0, Arc::new(ThreadWindow { thread: id.clone(), events: events.clone() }));
        self.svc.set_visible(&id.0, Some(id.clone()));
        self.windows.lock().unwrap().push((id.clone(), events, 0));
        id
    }

    /// Whether the log of the thread has the notice `key`.
    async fn has_notice(&self, t: &ThreadId, key: &str) -> bool {
        let page = self.svc.read(t, None).await.unwrap();
        page.events.iter().any(|e| matches!(&e.event, ThreadEvent::Notice { key: k, .. } if k == key))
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

    /// Stops the session and starts it again with a message.
    async fn stop_and_resume(&self, t: &ThreadId) -> Vec<ThreadEvent> {
        self.svc.close(t).await.unwrap();
        self.say(t, "/scenario resume\nagain").await;
        self.until_turn_end(t).await
    }

    fn fake_log(&self) -> Vec<Value> {
        let text = std::fs::read_to_string(self.dir.path().join("fake.log")).unwrap_or_default();
        text.lines().map(|l| serde_json::from_str(l).unwrap()).collect()
    }

    /// The command line of every process.
    fn argvs(&self) -> Vec<Vec<String>> {
        let argvs = self.fake_log().into_iter().filter_map(|mut l| l.get_mut("argv").map(Value::take));
        argvs.map(|argv| serde_json::from_value(argv).unwrap()).collect()
    }

    /// Every command the client sent.
    fn sent(&self) -> Vec<Value> {
        self.fake_log().iter_mut().filter_map(|l| l.get_mut("in").map(Value::take)).collect()
    }

    /// Without the questions for the models and for the context: a session asks them at the side, whenever it has the time.
    fn sent_types(&self) -> Vec<String> {
        let types = self.sent().into_iter().map(|m| m["type"].as_str().unwrap().to_string());
        types.filter(|name| name != "get_available_models" && name != "get_session_stats").collect()
    }

    fn session(&self, t: &ThreadId) -> String {
        let threads = self.svc.list(&ThreadFilter::default());
        threads.into_iter().find(|x| &x.id == t).unwrap().provider_session_id.unwrap()
    }
}

fn status(events: &[ThreadEvent]) -> &TurnStatus {
    let Some(ThreadEvent::TurnEnded { status, .. }) = events.last() else { panic!("no turn end") };
    status
}

/// The bodies of the completed items.
fn bodies(events: &[ThreadEvent]) -> Vec<&ItemBody> {
    let done = events.iter().filter_map(|e| match e {
        ThreadEvent::ItemCompleted { item } => Some(&item.body),
        _ => None,
    });
    done.collect()
}

fn texts(events: &[ThreadEvent]) -> Vec<&str> {
    let texts = bodies(events).into_iter().filter_map(|b| match b {
        ItemBody::AgentMessage { text, .. } => Some(text.as_str()),
        _ => None,
    });
    texts.collect()
}

#[tokio::test]
async fn pi_turns_stream_steer_abort_and_resume() {
    let h = Harness::pi("stream-text");
    let t = h.thread().await;
    assert!(h.has_notice(&t, "{provider} nie pyta o zgodę: ten czat działa z pełnym dostępem.").await);
    h.say(&t, "hi").await;
    let events = h.until_turn_end(&t).await;
    assert_eq!(status(&events), &TurnStatus::Completed);
    assert!(events.iter().filter(|e| matches!(e, ThreadEvent::TextDelta { .. })).count() > 0);
    assert!(events.iter().any(|e| matches!(e, ThreadEvent::Usage { model, .. } if model == "fake/pi-large")));
    h.say(&t, "/scenario slow-stream\nx").await;
    h.svc.send(&t, input("left"), SendMode::Steer).await.unwrap();
    h.svc.stop_turn(&t).await.unwrap();
    assert_eq!(status(&h.until_turn_end(&t).await), &TurnStatus::Interrupted);
    assert!(h.svc.has_queued(&t).await, "Pi gave it back");
    // The steered message must not start a run of its own, so the queue goes first.
    assert_eq!(h.sent_types(), ["get_state", "prompt", "prompt", "steer", "clear_queue", "abort"]);

    let session = h.session(&t);
    let events = h.stop_and_resume(&t).await;
    assert_eq!(texts(&events), [format!("Resumed session {session}.")]);
    let argvs = h.argvs();
    assert_eq!(argvs.len(), 2);
    assert_eq!(argvs[0][1..], ["--mode", "rpc", "--approve"]);
    assert_eq!(argvs[1][1..], ["--mode", "rpc", "--session-id", session.as_str(), "--approve"]);
    assert!(!h.has_notice(&t, notices::SESSION_EXPIRED).await);
}

#[test]
fn agents_cannot_start_pi_threads() {
    let provider = pid("pi");
    let transport = FakeDeps::default().descriptor(&provider).unwrap().agent.map(|a| a.transport);
    let request = SpawnRequest {
        project_id: "p1".into(),
        requester: Some(Requester {
            owner: SessionOwner::Thread("t".into()),
            depth: 0,
            provider: provider.clone(),
            permission: PermissionLevel::Auto,
            project_id: Some("p1".into()),
        }),
        target_provider: provider,
        // Whatever the agent asks for.
        target_permission: policy::permission_for(transport, PermissionLevel::Ask),
    };
    let decision = unimux_chat::caps::decide(&request, &LiveCounts::default(), &SpawnCaps::default(), false);
    assert_eq!(decision, CapDecision::Refuse(RefuseReason::FullFromAgent));
}

#[tokio::test]
async fn a_steered_message_reaches_the_running_turn() {
    let h = Harness::steps(json!([]), json!([{ "text": "Working." }, { "sleepMs": 1500 }, { "end": {} }]));
    let t = h.thread().await;
    h.say(&t, "go").await;
    h.until(&t, "text", |e| matches!(e, ThreadEvent::TextDelta { .. })).await;
    h.svc.send(&t, input("left"), SendMode::Steer).await.unwrap();
    let events = h.until_turn_end(&t).await;
    assert_eq!(texts(&events), ["Working.", "Steered: left"]);
    assert!(!h.svc.has_queued(&t).await, "Pi read it");
}

#[tokio::test]
async fn a_message_steered_too_late_starts_a_turn() {
    let h = Harness::steps(json!([]), json!([{ "text": "Working." }, { "lateSteer": true }]));
    let t = h.thread().await;
    h.say(&t, "go").await;
    h.svc.send(&t, input("/scenario stream-text\nleft"), SendMode::Steer).await.unwrap();
    assert_eq!(status(&h.until_turn_end(&t).await), &TurnStatus::Completed);
    assert_eq!(status(&h.until_turn_end(&t).await), &TurnStatus::Completed);
    assert_eq!(h.sent_types(), ["get_state", "prompt", "steer", "clear_queue", "prompt"]);
    let messages: Vec<Value> = h.sent().into_iter().map(|mut m| m["message"].take()).filter(|m| !m.is_null()).collect();
    assert_eq!((messages.len(), &messages[2]), (3, &messages[1]));
    assert!(!h.svc.has_queued(&t).await, "the message is not there twice");
}

#[tokio::test]
async fn tools_become_commands_file_changes_and_calls() {
    let h = Harness::pi("tool-calls");
    let t = h.thread().await;
    h.say(&t, "look").await;
    let events = h.until_turn_end(&t).await;
    assert!(events.iter().any(|e| matches!(e, ThreadEvent::ItemDelta { output_tail, .. } if output_tail == "README.md\n")));
    let commands: Vec<_> = bodies(&events)
        .into_iter()
        .filter_map(|b| match b {
            ItemBody::Command { command, exit_code, output_tail, .. } => {
                Some((command.as_str(), *exit_code, output_tail.as_str()))
            }
            _ => None,
        })
        .collect();
    assert_eq!(commands, [("ls", Some(0), "README.md\nsrc\n"), ("npm test", Some(1), "1 test failed\n")]);
    assert!(bodies(&events).iter().any(|b| matches!(b, ItemBody::Reasoning { .. })));
    assert!(bodies(&events).iter().any(|b| matches!(b, ItemBody::ToolCall { name, is_error: false, .. } if name == "read")));

    h.say(&t, "/scenario file-edit\nx").await;
    let events = h.until_turn_end(&t).await;
    let changes: Vec<_> = bodies(&events)
        .into_iter()
        .filter_map(|b| match b {
            ItemBody::FileChange { changes } => {
                Some((changes[0].path.as_str(), changes[0].kind, changes[0].unified_diff.as_str()))
            }
            _ => None,
        })
        .collect();
    let edited = "--- a/hello.txt\n+++ b/hello.txt\n@@ -1 +1 @@\n-Helo\n+Hello\n";
    let written = "--- a/notes.txt\n+++ b/notes.txt\n@@ -0,0 +1,2 @@\n+first line\n+second line\n";
    assert_eq!(changes, [("hello.txt", FileChangeKind::Edit, edited), ("notes.txt", FileChangeKind::Add, written)]);
    assert!(bodies(&events).iter().any(|b| matches!(b, ItemBody::ToolCall { name, is_error: true, .. } if name == "edit")));
}

#[tokio::test]
async fn a_failed_request_and_a_crash_fail_the_turn() {
    let h = Harness::pi("error");
    let t = h.thread().await;
    h.say(&t, "x").await;
    let failed = h.until_turn_end(&t).await;
    assert!(
        matches!(status(&failed), TurnStatus::Failed { kind: FailKind::Provider, message, .. } if message.contains("Overloaded"))
    );
    h.say(&t, "/scenario crash-mid-turn\nx").await;
    let crashed = h.until_turn_end(&t).await;
    assert!(matches!(status(&crashed), TurnStatus::Failed { kind: FailKind::ProcessExited, .. }));
    h.until(&t, "session end", |e| matches!(e, ThreadEvent::SessionEnded { .. })).await;
    assert!(h.svc.diagnostics(&t).unwrap().contains("simulated crash"));
    let session = h.session(&t);
    h.say(&t, "/scenario resume\nx").await;
    assert_eq!(texts(&h.until_turn_end(&t).await), [format!("Resumed session {session}.")]);
}

#[tokio::test]
async fn a_signed_out_pi_asks_to_sign_in() {
    let h = Harness::steps(json!([{ "signedOut": true }]), json!([]));
    let t = h.thread().await;
    h.say(&t, "x").await;
    assert!(matches!(status(&h.until_turn_end(&t).await), TurnStatus::Failed { kind: FailKind::Auth, .. }));
    h.until(&t, "sign-in notice", |e| matches!(e, ThreadEvent::Notice { key, .. } if key == notices::SIGN_IN)).await;
    assert_eq!(h.svc.list(&ThreadFilter::default())[0].status, ThreadStatus::Error);

    // Signed in now: the same thread goes on, and nothing of it was lost.
    let session = h.session(&t);
    std::fs::write(
        h.dir.path().join("scenario.jsonl"),
        "{\"phase\":\"turn\",\"n\":\"*\",\"steps\":[{\"text\":\"Hello.\"},{\"end\":{}}]}\n",
    )
    .unwrap();
    h.say(&t, "y").await;
    let events = h.until_turn_end(&t).await;
    assert_eq!((status(&events), texts(&events)), (&TurnStatus::Completed, vec!["Hello."]));
    assert_eq!(h.argvs()[1][3..], ["--session-id", session.as_str(), "--approve"]);
    assert!(!h.has_notice(&t, notices::SESSION_EXPIRED).await);
}

#[tokio::test]
async fn a_prompt_an_extension_takes_ends_its_turn() {
    let h = Harness::pi("stream-text");
    let t = h.thread().await;
    h.say(&t, "/handled").await;
    let events = h.until_turn_end(&t).await;
    assert_eq!((status(&events), texts(&events).len()), (&TurnStatus::Completed, 0));
    h.say(&t, "x").await;
    assert_eq!(texts(&h.until_turn_end(&t).await).len(), 1);
}

#[tokio::test]
async fn a_dialog_of_an_extension_is_cancelled() {
    let ask =
        |id: &str, method: &str| json!({ "emit": { "type": "extension_ui_request", "id": id, "method": method, "title": "?" } });
    let steps = json!([ask("1", "notify"), ask("2", "confirm"), { "sleepMs": 100 }, { "end": {} }]);
    let h = Harness::steps(json!([]), steps);
    let t = h.thread().await;
    h.say(&t, "x").await;
    h.until_turn_end(&t).await;
    h.wait("answer", || h.sent_types().contains(&"extension_ui_response".to_string())).await;
    let answers: Vec<Value> = h.sent().into_iter().filter(|m| m["type"] == "extension_ui_response").collect();
    assert_eq!(answers, [json!({ "type": "extension_ui_response", "id": "2", "cancelled": true })]);
}

#[tokio::test]
async fn models_are_listed_and_switched_without_a_restart() {
    let h = Harness::pi("stream-text");
    let t = h.thread().await;
    h.say(&t, "x").await;
    h.until_turn_end(&t).await;
    let models = h.svc.models(&pid("pi"), true).await.models;
    let models: Vec<_> = models.iter().map(|m| (m.id.as_str(), m.label.as_str(), m.default)).collect();
    assert_eq!(models, [("fake/pi-large", "Pi Large", true), ("fake/org/pi-mini", "Pi Mini", false)]);

    let used = |events: &[ThreadEvent]| {
        let model = events.iter().find_map(|e| match e {
            ThreadEvent::Usage { model, .. } => Some(model.clone()),
            _ => None,
        });
        model.unwrap()
    };
    h.svc.set_model(&t, ModelChoice::model(Some("fake/org/pi-mini".into()))).await.unwrap();
    h.say(&t, "x").await;
    assert_eq!(used(&h.until_turn_end(&t).await), "fake/org/pi-mini");
    assert_eq!(h.argvs().len(), 1);
    // A model Pi does not know by this name goes to its command line.
    h.svc.set_model(&t, ModelChoice::model(Some("other".into()))).await.unwrap();
    h.say(&t, "x").await;
    h.until_turn_end(&t).await;
    let argvs = h.argvs();
    assert_eq!((argvs.len(), &argvs[1][3..5]), (2, &["--model".to_string(), "other".to_string()][..]));
}

#[tokio::test]
async fn a_lost_session_starts_anew_with_a_notice() {
    let h = Harness::pi("stream-text");
    let t = h.thread().await;
    h.say(&t, "x").await;
    h.until_turn_end(&t).await;
    h.svc.close(&t).await.unwrap();
    std::fs::remove_dir_all(h.dir.path().join("pi-home").join("sessions")).unwrap();
    h.say(&t, "x").await;
    assert_eq!(status(&h.until_turn_end(&t).await), &TurnStatus::Completed);
    assert!(h.has_notice(&t, notices::SESSION_EXPIRED).await);
}

#[tokio::test]
async fn usage_and_images_use_the_shapes_of_pi() {
    let h = Harness::pi("usage");
    let image = h.dir.path().join("a.png");
    std::fs::write(&image, b"\x89PNG\r\n\x1a\n").unwrap();
    let t = h.thread_with(Some("fake/pi-large")).await;
    let attachment = |kind, path: &str| Attachment { kind, path: path.into(), mime: None, media: None, small: None, copy: None };
    let message = UserInput {
        text: "look".into(),
        attachments: vec![
            attachment(AttachmentKind::Path, "src/a.rs"),
            attachment(AttachmentKind::Image, image.to_str().unwrap()),
        ],
    };
    h.svc.send(&t, message, SendMode::Queue).await.unwrap();
    let events = h.until_turn_end(&t).await;
    let usage = events.iter().find_map(|e| match e {
        ThreadEvent::Usage { tokens, reported_cost_usd, .. } => Some((*tokens, *reported_cost_usd)),
        _ => None,
    });
    let (tokens, cost) = usage.unwrap();
    assert_eq!((tokens.input_uncached, tokens.input_cached, tokens.output), (Some(300), Some(2400), Some(85)));
    assert_eq!((tokens.cache_write_5m, tokens.cache_write_1h, cost), (Some(60), Some(40), Some(0.0125)));
    let prompt = h.sent().into_iter().find(|m| m["type"] == "prompt").unwrap();
    assert_eq!(prompt["message"], "look @src/a.rs");
    assert_eq!(prompt["images"], json!([{ "type": "image", "data": "iVBORw0KGgo=", "mimeType": "image/png" }]));
    assert_eq!(h.argvs()[0][3..], ["--model", "fake/pi-large", "--approve"]);
}

#[tokio::test]
async fn a_thinking_level_follows_the_model_and_a_refused_one_keeps_it() {
    let h = Harness::pi("stream-text");
    let t = h.thread().await;
    let choice =
        |model: &str, effort: Option<&str>| ModelChoice { model: Some(model.into()), effort: effort.map(str::to_string) };
    let levels = || {
        let sent = h.sent().into_iter().filter(|m| m["type"] == "set_model" || m["type"] == "set_thinking_level");
        sent.map(|m| m["modelId"].as_str().or(m["level"].as_str()).unwrap().to_string()).collect::<Vec<_>>()
    };
    h.svc.set_model(&t, choice("fake/pi-large", Some("low"))).await.unwrap();
    h.say(&t, "x").await;
    h.until_turn_end(&t).await;
    assert_eq!(levels(), ["low"]);
    h.svc.set_model(&t, choice("fake/pi-large", Some("high"))).await.unwrap();
    h.say(&t, "x").await;
    h.until_turn_end(&t).await;
    assert_eq!(levels(), ["low", "pi-large", "high"]);
    h.svc.set_model(&t, choice("fake/org/pi-mini", Some("high"))).await.unwrap();
    h.say(&t, "x").await;
    let events = h.until_turn_end(&t).await;
    assert!(events.iter().any(|e| matches!(e, ThreadEvent::Usage { model, .. } if model == "fake/org/pi-mini")));
    assert!(!events.iter().any(|e| matches!(e, ThreadEvent::Notice { .. })), "{events:#?}");
    assert!(h.svc.diagnostics(&t).unwrap().contains("refused level: high"));
    assert_eq!(h.argvs().len(), 1);
}

/// No level means the one Pi has by itself, also in a session that began with another model or level, and in one it opens again.
#[tokio::test]
async fn a_thinking_level_that_is_taken_back_is_gone_from_the_session_too() {
    let h = Harness::pi("stream-text");
    let choice = |effort: Option<&str>| ModelChoice { model: Some("fake/pi-large".into()), effort: effort.map(str::to_string) };
    let levels = || {
        let sent = h.sent().into_iter().filter(|m| m["type"] == "set_thinking_level");
        sent.map(|m| m["level"].as_str().unwrap().to_string()).collect::<Vec<_>>()
    };
    let t = h.thread_with(Some("fake/pi-large")).await;
    let say = async |effort: Option<&str>| {
        h.svc.set_model(&t, choice(effort)).await.unwrap();
        h.say(&t, "x").await;
        h.until_turn_end(&t).await;
    };
    say(Some("high")).await;
    say(None).await;
    assert_eq!(levels(), ["high", "medium"]);
    say(Some("high")).await;
    // The list knows the own level for the process that opens the session again.
    h.svc.close(&t).await.unwrap();
    say(None).await;
    assert_eq!((levels(), h.argvs().len()), (["high", "medium", "high", "medium"].map(String::from).to_vec(), 2));
    h.svc.close(&t).await.unwrap();
    h.say(&t, "x").await;
    h.until_turn_end(&t).await;
    assert_eq!((levels().len(), h.argvs().len()), (4, 3), "Pi keeps it itself from now on");
}

#[tokio::test]
async fn pi_tells_its_models_without_a_session() {
    let h = Harness::pi("stream-text");
    assert_eq!(h.svc.models(&pid("pi"), false).await, ModelList::default());
    let list = h.svc.models(&pid("pi"), true).await;
    let models: Vec<_> = list.models.iter().map(|m| (m.id.as_str(), m.efforts.len(), m.default_effort.as_deref())).collect();
    assert_eq!(models, [("fake/pi-large", 5, Some("medium")), ("fake/org/pi-mini", 0, None)]);
    assert!(!h.sent_types().contains(&"prompt".to_string()));
    assert_eq!((list.source, h.argvs().len()), (ModelSource::Live, 1));
}

fn is_context(used: Option<u64>) -> impl Fn(&ThreadEvent) -> bool {
    move |e| matches!(e, ThreadEvent::Context { context } if context.map(|c| (c.used, c.window)) == used.map(|used| (used, 100_000)))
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

#[tokio::test]
async fn pi_tells_how_full_the_conversation_is_and_compacts_it() {
    let h = Harness::pi("stream-text");
    let t = h.thread().await;
    h.say(&t, "one").await;
    h.until(&t, "context", is_context(Some(1280))).await;
    assert_eq!(h.svc.thread(&t).unwrap().context.map(|c| c.used), Some(1280));
    h.svc.compact(&t).await.unwrap();
    let events = h.until_turn_end(&t).await;
    assert_eq!(notices_of(&events), ["chat.compacted 900 1280"]);
    assert!(events.iter().any(|e| matches!(e, ThreadEvent::Activity { activity: Activity::Compacting })), "{events:?}");
    assert!(events.iter().any(is_context(Some(900))));
    // Opened again, Pi does not know the number before its next answer: the one of the summary still holds.
    h.svc.close(&t).await.unwrap();
    h.svc.ask_aside(&t, "still there?".into()).await.unwrap();
    assert_eq!(h.svc.thread(&t).unwrap().context.map(|c| c.used), Some(900));
    h.say(&t, "two").await;
    h.until(&t, "context", is_context(Some(1280))).await;
}

#[tokio::test]
async fn a_summary_pi_makes_by_itself_is_a_notice() {
    let h = Harness::steps(
        json!([]),
        json!([{ "text": "a" }, { "end": {} }, { "summary": { "tokensBefore": 90_000, "estimatedTokensAfter": 5_000 } }]),
    );
    let t = h.thread().await;
    h.say(&t, "one").await;
    h.until(&t, "notice", |e| matches!(e, ThreadEvent::Notice { key, .. } if key == "chat.compacted")).await;
    // Asked after it, Pi knows no number: the ring shows what the summary left.
    h.until(&t, "context", is_context(Some(5_000))).await;
}

#[tokio::test]
async fn a_summary_of_pi_that_does_not_end_is_stopped_with_the_session() {
    let h = Harness::steps(json!([]), json!([{ "compactMs": 60_000 }, { "text": "a" }, { "end": {} }]));
    let t = h.thread().await;
    h.say(&t, "one").await;
    h.until_turn_end(&t).await;
    h.svc.compact(&t).await.unwrap();
    h.until(&t, "compaction", |e| matches!(e, ThreadEvent::Activity { activity: Activity::Compacting })).await;
    h.svc.stop_turn(&t).await.unwrap();
    let events = h.until_turn_end(&t).await;
    assert_eq!(notices_of(&events), [""; 0]);
    let resumed = h.stop_and_resume(&t).await;
    assert_eq!(status(&resumed), &TurnStatus::Completed);
}

#[tokio::test]
async fn a_side_question_to_pi_runs_apart_with_the_text_of_the_chat_and_no_tools() {
    let h = Harness::steps(json!([]), json!([{ "text": "Got: $prompt" }, { "end": {} }]));
    let t = h.thread().await;
    h.say(&t, "the word is plum").await;
    h.until_turn_end(&t).await;
    let answer = h.svc.ask_aside(&t, "which word?".into()).await.unwrap();
    assert!(answer.contains("User: the word is plum") && answer.ends_with("Side question: which word?"), "{answer}");
    let next = h.svc.ask_aside(&t, "sure?".into()).await.unwrap();
    assert!(next.contains("Earlier side question: which word?"), "{next}");
    let argvs = h.argvs();
    assert_eq!(argvs[1][1..], ["--mode", "rpc", "--no-session", "--no-tools", "--no-extensions"]);
    assert_eq!(std::fs::read_dir(h.dir.path().join("pi-home/sessions")).unwrap().count(), 1);
    let log = serde_json::to_string(&h.svc.read(&t, None).await.unwrap().events).unwrap();
    assert!(!log.contains("Side question") && log.contains("plum"));
}
