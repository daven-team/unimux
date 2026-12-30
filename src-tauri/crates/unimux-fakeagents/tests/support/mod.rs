//! A chat service with the app's own adapters, started on a fake provider binary: a real MCP server with the `approval` tool,
//! and a scratch folder for the data, the project and the provider's config.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock, Weak};
use std::time::Duration;

use serde_json::Value;
use tempfile::TempDir;
use unimux_chat::claude::approval::not_running;
use unimux_chat::testing::{FakeDeps, input, pid};
use unimux_chat::{
    ApprovalDecision, ApprovalRequest, ChatService, ChatWireBatch, ItemBody, McpGrant, RequestId, SendMode, StartThreadRequest,
    ThreadEvent, ThreadId, WireSink,
};
use unimux_mcp::approval::{ApprovalBridge, WithApproval, thread_key};
use unimux_mcp::tools::{BoxFuture, NoTools};
use unimux_mcp::{Config, McpServer};

/// How long a test waits for one event before it fails.
const PATIENCE: Duration = Duration::from_secs(20);

/// The app's bridge between the MCP server and the chat service.
#[derive(Default)]
struct Bridge(OnceLock<Weak<ChatService>>);

impl Bridge {
    fn chat(&self) -> Option<Arc<ChatService>> {
        self.0.get()?.upgrade()
    }
}

impl ApprovalBridge for Bridge {
    fn listed_for(&self, thread_id: &str) -> bool {
        self.chat().is_some_and(|chat| chat.uses_approval_tool(&ThreadId(thread_id.into())))
    }

    fn request(&self, thread_id: &str, input: Value) -> BoxFuture<'static, Value> {
        match self.chat() {
            Some(chat) => chat.approval_from_tool(&ThreadId(thread_id.into()), input),
            None => Box::pin(async { not_running() }),
        }
    }
}

/// The events the window received and no test has taken yet.
#[derive(Default)]
struct Window(Mutex<Vec<(ThreadId, ThreadEvent)>>);

impl WireSink for Window {
    fn post(&self, batch: &ChatWireBatch) {
        let events = batch.threads.iter().flat_map(|t| t.events.iter().map(|e| (t.thread_id.clone(), e.clone())));
        self.0.lock().unwrap().extend(events);
    }
}

pub struct Harness {
    pub svc: Arc<ChatService>,
    pub deps: Arc<FakeDeps>,
    pub dir: TempDir,
    window: Arc<Window>,
    _server: Arc<McpServer>,
}

impl Harness {
    /// `fake-claude` running `scenario`.
    pub async fn claude(scenario: &str) -> Harness {
        Harness::start("claude", env!("CARGO_BIN_EXE_fake-claude"), ("UNIMUX_FAKE_SCENARIO", scenario), true).await
    }

    /// `fake-claude` while the app's MCP server does not listen.
    pub async fn claude_without_mcp(scenario: &str) -> Harness {
        Harness::start("claude", env!("CARGO_BIN_EXE_fake-claude"), ("UNIMUX_FAKE_SCENARIO", scenario), false).await
    }

    /// `fake-claude` running the scenario of `file`.
    pub async fn claude_with_scenario_file(file: &Path) -> Harness {
        let scenario = ("UNIMUX_FAKE_SCENARIO_FILE", &*file.to_string_lossy());
        Harness::start("claude", env!("CARGO_BIN_EXE_fake-claude"), scenario, true).await
    }

    /// `scenario`: the variable that names it and its value.
    async fn start(provider: &str, binary: &str, scenario: (&str, &str), listen: bool) -> Harness {
        // macOS has its temporary folder behind a link, and an agent tells where it really is.
        let temp = std::env::temp_dir();
        let temp = if cfg!(unix) { temp.canonicalize().unwrap() } else { temp };
        let dir = tempfile::tempdir_in(temp).unwrap();
        let project = dir.path().join("project");
        std::fs::create_dir(&project).unwrap();
        let bridge = Arc::new(Bridge::default());
        let host = WithApproval::new(Arc::new(NoTools), bridge.clone());
        let server = Arc::new(McpServer::new(host, Config::default()));
        if listen {
            server.start().await.unwrap();
        }
        let issuer = server.clone();
        let deps = FakeDeps::default()
            .with_binary(binary)
            .with_project_root("p1", &project)
            .with_account_home(provider, dir.path().join("home"))
            .with_env(scenario.0, scenario.1)
            .with_env("UNIMUX_FAKE_LOG", &dir.path().join("fake.log").to_string_lossy())
            .with_mcp(move |thread| McpGrant {
                url: issuer.url().unwrap_or_default(),
                token: issuer.issue_token(&thread_key(&thread.0)),
                servers: Vec::new(),
            });
        let deps = Arc::new(deps);
        let svc = ChatService::new(deps.clone(), dir.path().join("data"));
        let _ = bridge.0.set(Arc::downgrade(&svc));
        let window = Arc::new(Window::default());
        svc.attach_window("main", window.clone());
        Harness { svc, deps, dir, window, _server: server }
    }

    /// A new thread, shown in the window.
    pub async fn thread(&self) -> ThreadId {
        let req = StartThreadRequest { project_id: "p1".into(), provider: Some(pid("claude")), ..Default::default() };
        let id = self.svc.start(req).await.unwrap().id;
        self.svc.set_visible("main", Some(id.clone()));
        id
    }

    pub async fn say(&self, thread: &ThreadId, text: &str) {
        self.svc.send(thread, input(text), SendMode::Queue).await.unwrap();
    }

    /// Polls `look` until it finds something.
    async fn wait<T>(&self, look: impl Fn() -> Option<T>) -> T {
        let deadline = std::time::Instant::now() + PATIENCE;
        loop {
            if let Some(found) = look() {
                return found;
            }
            assert!(std::time::Instant::now() < deadline, "nothing came; waiting: {:?}", self.window.0.lock().unwrap());
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    }

    /// Takes the events of `thread` up to the first one that is `last`.
    pub async fn until(&self, thread: &ThreadId, last: impl Fn(&ThreadEvent) -> bool) -> Vec<ThreadEvent> {
        let look = || {
            let mut waiting = self.window.0.lock().unwrap();
            let at = waiting.iter().position(|(t, e)| t == thread && last(e))?;
            let taken = waiting.drain(..=at).filter(|(t, _)| t == thread).map(|(_, e)| e);
            Some(taken.collect())
        };
        self.wait(look).await
    }

    pub async fn until_turn_end(&self, thread: &ThreadId) -> Vec<ThreadEvent> {
        self.until(thread, |e| matches!(e, ThreadEvent::TurnEnded { .. })).await
    }

    /// The first open approval request; the events stay for [`Harness::until`].
    pub async fn until_approval(&self, thread: &ThreadId) -> ApprovalRequest {
        let look = || {
            self.window.0.lock().unwrap().iter().find_map(|(t, e)| match e {
                ThreadEvent::Approval { request } if t == thread => Some(request.clone()),
                _ => None,
            })
        };
        self.wait(look).await
    }

    pub async fn answer(&self, request: &RequestId, option: &str) {
        self.svc.respond(request, ApprovalDecision { option_id: option.into(), ..Default::default() }).await.unwrap();
    }

    /// Whether the command of `events` ended without having worked.
    pub fn tool_result_was_error(&self, events: &[ThreadEvent]) -> bool {
        let exit_code = events.iter().find_map(|e| match e {
            ThreadEvent::ItemCompleted { item } => match &item.body {
                ItemBody::Command { exit_code, .. } => Some(*exit_code),
                _ => None,
            },
            _ => None,
        });
        exit_code.expect("a finished command") != Some(0)
    }

    /// What the fakes logged: their command lines, stdin messages and MCP calls.
    pub fn fake_log(&self) -> Vec<Value> {
        let text = std::fs::read_to_string(self.dir.path().join("fake.log")).unwrap_or_default();
        text.lines().map(|l| serde_json::from_str(l).unwrap()).collect()
    }

    /// The command line of the `nth` process (from 0).
    pub fn argv(&self, nth: usize) -> Vec<String> {
        let log = self.fake_log();
        let argv =
            log.iter().filter_map(|l| l["argv"].as_array()).nth(nth).unwrap_or_else(|| panic!("process {nth} did not start"));
        argv.iter().map(|a| a.as_str().unwrap().to_string()).collect()
    }

    pub fn data_file(&self, path: &str) -> PathBuf {
        self.dir.path().join("data").join(path)
    }

    pub fn home(&self) -> PathBuf {
        self.dir.path().join("home")
    }

    pub fn project(&self) -> PathBuf {
        self.dir.path().join("project")
    }
}

/// Every `.jsonl` file below `dir`.
pub fn session_files(dir: &Path) -> Vec<PathBuf> {
    let mut out = Vec::new();
    for path in std::fs::read_dir(dir).into_iter().flatten().flatten().map(|e| e.path()) {
        if path.is_dir() {
            out.extend(session_files(&path));
        } else if path.extension().is_some_and(|e| e == "jsonl") {
            out.push(path);
        }
    }
    out
}
