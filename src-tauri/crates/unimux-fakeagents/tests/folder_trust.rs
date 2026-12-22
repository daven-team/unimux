//! No process of a provider starts in a folder before the user trusts it: the real service, adapters and processes.
use std::sync::Arc;
use std::time::{Duration, Instant};

use unimux_chat::testing::{FakeDeps, input, pid};
use unimux_chat::{ChatErrorCode, ChatService, FolderTrust, McpGrant, SendMode, StartThreadRequest, TurnOrigin, UntrustedFolder};

const PATIENCE: Duration = Duration::from_secs(30);

async fn starts_only_when_trusted(provider: &str, binary: &str) {
    let dir = tempfile::tempdir().unwrap();
    let (project, log) = (dir.path().join("project"), dir.path().join("fake.log"));
    std::fs::create_dir(&project).unwrap();
    let trust = Arc::new(FolderTrust::open(dir.path().join("trusted-folders.json"), Default::default()));
    let deps = FakeDeps::default()
        .with_folder_trust(trust.clone())
        .with_binary(binary)
        .with_project_root("p1", &project)
        .with_account_home(provider, dir.path().join("home"))
        .with_env("UNIMUX_FAKE_PROVIDER", provider)
        .with_env("UNIMUX_FAKE_SCENARIO", "stream-text")
        .with_env("UNIMUX_FAKE_LOG", log.to_str().unwrap())
        .with_mcp(|_| McpGrant::default());
    let deps = Arc::new(deps);
    let svc = ChatService::new(deps.clone(), dir.path().join("data"));
    let request = || StartThreadRequest { project_id: "p1".into(), provider: Some(pid(provider)), ..Default::default() };
    let t = svc.start(request()).await.unwrap().id;
    let with_message = StartThreadRequest { initial_message: Some(input("go")), ..request() };
    for refused in [
        svc.send(&t, input("go"), SendMode::Queue).await,
        svc.send_as(&t, input("go"), SendMode::Queue, TurnOrigin::Routine).await,
        svc.start(with_message).await.map(|_| ()),
    ] {
        assert_eq!(refused.unwrap_err().code, ChatErrorCode::FolderUntrusted, "{provider}");
    }
    // A process that did start would have written its command line by then.
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert!(!log.exists(), "{provider} started");

    trust.trust(&UntrustedFolder::of(&project).unwrap().path).unwrap();
    svc.send(&t, input("go"), SendMode::Queue).await.unwrap();
    let start = Instant::now();
    while !log.exists() {
        assert!(start.elapsed() < PATIENCE, "{provider} did not start: {:?}", svc.diagnostics(&t));
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    svc.shutdown(Duration::from_secs(5)).await;
}

#[tokio::test]
async fn claude_starts_only_in_a_trusted_folder() {
    starts_only_when_trusted("claude", env!("CARGO_BIN_EXE_fake-claude")).await;
}

#[tokio::test]
async fn codex_starts_only_in_a_trusted_folder() {
    starts_only_when_trusted("codex", env!("CARGO_BIN_EXE_fake-codex-app-server")).await;
}

#[tokio::test]
async fn an_acp_agent_starts_only_in_a_trusted_folder() {
    starts_only_when_trusted("gemini", env!("CARGO_BIN_EXE_fake-acp")).await;
}

#[tokio::test]
async fn pi_starts_only_in_a_trusted_folder() {
    starts_only_when_trusted("pi", env!("CARGO_BIN_EXE_fake-pi")).await;
}
