//! One conversation moves between a thread and a terminal cell and has one owner at a time.
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use unimux_chat::handoff::{AdoptRequest, HandoffCommand, TerminalHandoff};
use unimux_chat::testing::{FakeDeps, ScriptStep, ScriptedFactory, input, pid};
use unimux_chat::{
    AdapterCaps, AgentLaunchSpec, ChatErrorCode, ChatService, ChatThread, PermissionLevel, SendMode, SessionClaims, SessionOwner,
    StartThreadRequest, ThreadFilter, ThreadId, ThreadStatus, TurnStatus,
};

struct Harness {
    service: Arc<ChatService>,
    factory: Arc<ScriptedFactory>,
    deps: Arc<FakeDeps>,
    _data_dir: tempfile::TempDir,
}

impl Harness {
    fn new() -> Harness {
        Harness::with(FakeDeps::default())
    }

    fn with(deps: FakeDeps) -> Harness {
        let data_dir = tempfile::tempdir().unwrap();
        let deps = Arc::new(deps.with_settings(|s| s.default_permission = PermissionLevel::Auto));
        let factory = ScriptedFactory::new(AdapterCaps::all());
        let service = ChatService::with_factory(deps.clone(), data_dir.path().to_path_buf(), factory.clone());
        Harness { service, factory, deps, _data_dir: data_dir }
    }

    async fn start(&self, provider: &str) -> ThreadId {
        let request = StartThreadRequest { project_id: "p1".into(), provider: Some(pid(provider)), ..Default::default() };
        self.service.start(request).await.unwrap().id
    }

    async fn send(&self, thread: &ThreadId, text: &str) {
        self.service.send(thread, input(text), SendMode::Queue).await.unwrap();
        settle().await;
    }

    async fn release_error(&self, thread: &ThreadId) -> ChatErrorCode {
        self.service.release_for_terminal(thread).await.unwrap_err().code
    }

    fn thread(&self, id: &ThreadId) -> ChatThread {
        self.service.list(&ThreadFilter::default()).into_iter().find(|t| t.id == *id).unwrap()
    }
}

async fn settle() {
    tokio::time::sleep(Duration::from_millis(100)).await;
}

fn cell(id: &str) -> SessionOwner {
    SessionOwner::Cell(id.into())
}

fn adopt(session_id: &str) -> AdoptRequest {
    AdoptRequest {
        cell_id: "c1".into(),
        provider: pid("claude"),
        session_id: session_id.into(),
        cwd: PathBuf::from("C:/p"),
        project_id: "p1".into(),
        title: None,
        agent_ref: None,
    }
}

#[tokio::test(start_paused = true)]
async fn release_for_terminal_waits_for_a_running_turn() {
    let h = Harness::new();
    h.factory.set_session_id("s1");
    h.factory.push_turn(vec![ScriptStep::Hold]);
    let thread = h.start("claude").await;
    assert_eq!(h.release_error(&thread).await, ChatErrorCode::Refused, "nothing was said yet");
    h.send(&thread, "one").await;
    assert_eq!(h.release_error(&thread).await, ChatErrorCode::Busy);
    h.service.send(&thread, input("two"), SendMode::Queue).await.unwrap();
    h.factory.push_turn(vec![ScriptStep::Hold]);
    h.factory.release_hold(TurnStatus::Completed);
    settle().await;
    assert_eq!(h.release_error(&thread).await, ChatErrorCode::Busy, "the queued message runs now");
    h.factory.release_hold(TurnStatus::Completed);
    settle().await;

    let expected = TerminalHandoff {
        cell_command: HandoffCommand::Resume,
        provider: pid("claude"),
        session_id: "s1".into(),
        cwd: h.thread(&thread).cwd,
    };
    assert_eq!(h.service.release_for_terminal(&thread).await.unwrap(), expected);
    assert_eq!(h.factory.calls(), ["start", "send:queue:one", "send:queue:two", "stop"]);
    assert_eq!((h.thread(&thread).status, h.deps.claims.owner_of("s1")), (ThreadStatus::Stopped, None));

    h.deps.claims.claim("s1", cell("c1")).unwrap();
    let err = h.service.send(&thread, input("again"), SendMode::Queue).await.unwrap_err();
    assert_eq!(err.code, ChatErrorCode::OwnedElsewhere);
    assert_eq!(h.release_error(&thread).await, ChatErrorCode::OwnedElsewhere);
    h.deps.claims.release("s1", &cell("c1"));
    h.send(&thread, "back").await;
    assert_eq!(h.factory.calls()[4..], ["start:resume=s1", "send:queue:back"]);
}

#[tokio::test(start_paused = true)]
async fn an_open_approval_and_other_providers_are_not_handed_over() {
    let h = Harness::new();
    h.factory.push_turn(vec![ScriptStep::Approval(unimux_chat::testing::command_request())]);
    let thread = h.start("claude").await;
    h.send(&thread, "ask").await;
    assert_eq!(h.release_error(&thread).await, ChatErrorCode::Busy);
    let other = h.start("opencode").await;
    h.send(&other, "hi").await;
    assert_eq!(h.release_error(&other).await, ChatErrorCode::Refused);
}

#[tokio::test(start_paused = true)]
async fn an_adopted_session_resumes_with_the_first_message() {
    let h = Harness::new();
    h.deps.claims.claim("s1", cell("c1")).unwrap();
    assert_eq!(h.service.adopt_session(adopt("s1")).await.unwrap_err().code, ChatErrorCode::OwnedElsewhere);
    h.deps.claims.release("s1", &cell("c1"));

    let thread = h.service.adopt_session(adopt("s1")).await.unwrap();
    assert_eq!(
        (thread.agent_ref.as_str(), thread.permission, thread.cwd.as_str()),
        ("builtin:claude", PermissionLevel::Auto, "C:/p")
    );
    assert!(h.factory.calls().is_empty());
    assert!(h.deps.claims.claim("s1", cell("c1")).is_err(), "the thread holds the session before it runs");
    assert_eq!(h.service.adopt_session(adopt("s1")).await.unwrap().id, thread.id);
    h.send(&thread.id, "go on").await;
    assert_eq!(h.factory.calls(), ["start:resume=s1", "send:queue:go on"]);
}

#[tokio::test(start_paused = true)]
async fn an_adopted_session_keeps_the_agent_of_its_cell() {
    let agent = |provider: &str| AgentLaunchSpec {
        agent_ref: format!("unimux:on-{provider}"),
        provider: pid(provider),
        model: Some("sonnet".into()),
        effort: None,
        permission: PermissionLevel::Ask,
        is_default_permission: false,
        instructions: "You review.".into(),
        skills: Vec::new(),
        skills_block: None,
        skill_files: Vec::new(),
        mcp_servers: Vec::new(),
        agents_json: None,
        subagents_without_skills: Vec::new(),
        strict_mcp: true,
    };
    let h = Harness::with(FakeDeps::default().with_agent(agent("claude")).with_agent(agent("codex")));
    let adopted = async |session: &str, agent: &str| {
        let request = AdoptRequest { agent_ref: Some(agent.into()), ..adopt(session) };
        let t = h.service.adopt_session(request).await.unwrap();
        (t.agent_ref, t.model, t.permission)
    };
    let own = ("unimux:on-claude".to_string(), Some("sonnet".to_string()), PermissionLevel::Ask);
    assert_eq!(adopted("s1", "unimux:on-claude").await, own);
    // The file of the agent is gone, or names another provider by now.
    assert_eq!(adopted("s2", "unimux:gone").await, ("unimux:gone".to_string(), None, PermissionLevel::Auto));
    assert_eq!(adopted("s3", "unimux:on-codex").await, ("builtin:claude".to_string(), None, PermissionLevel::Auto));
}

#[tokio::test(start_paused = true)]
async fn a_thread_takes_its_conversation_back_from_a_cell() {
    let h = Harness::new();
    h.factory.set_session_id("s1");
    let thread = h.start("claude").await;
    h.send(&thread, "one").await;
    h.service.release_for_terminal(&thread).await.unwrap();
    let before = h.thread(&thread).updated_at;
    settle().await;

    let back = h.service.adopt_session(adopt("s1")).await.unwrap();
    assert_eq!(back.id, thread, "no second thread of one conversation");
    assert!(back.updated_at > before);
    assert_eq!(h.deps.claims.owner_of("s1"), Some(SessionOwner::Thread(thread.0.clone())));
    h.send(&thread, "two").await;
    assert_eq!(h.factory.calls()[3..], ["start:resume=s1", "send:queue:two"]);

    h.service.release_for_terminal(&thread).await.unwrap();
    let mut elsewhere = adopt("s1");
    elsewhere.project_id = "p2".into();
    assert_ne!(h.service.adopt_session(elsewhere).await.unwrap().id, thread, "another project has its own threads");
}

#[tokio::test(start_paused = true)]
async fn an_archived_thread_does_not_take_a_conversation_back() {
    let h = Harness::new();
    let thread = h.service.adopt_session(adopt("s1")).await.unwrap();
    h.service.archive(&thread.id, true).await.unwrap();
    assert_ne!(h.service.adopt_session(adopt("s1")).await.unwrap().id, thread.id);
}

#[tokio::test(start_paused = true)]
async fn an_adopted_session_is_free_again_once_its_thread_closes() {
    let h = Harness::new();
    let thread = h.service.adopt_session(adopt("s1")).await.unwrap();
    h.service.archive(&thread.id, true).await.unwrap();
    assert_eq!(h.deps.claims.owner_of("s1"), None);
    let mut other = adopt("s1");
    other.provider = pid("opencode");
    assert_eq!(h.service.adopt_session(other).await.unwrap_err().code, ChatErrorCode::Refused);
}
