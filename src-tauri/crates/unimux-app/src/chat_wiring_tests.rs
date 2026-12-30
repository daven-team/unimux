use super::*;
use serde_json::json;
use unimux_chat::testing::{ScriptStep, ScriptedFactory, input};
use unimux_chat::{AdapterCaps, PermissionLevel, SendMode, StartThreadRequest, ThreadFilter, ThreadStatus, TurnStatus};
use unimux_core::crash_log::RollingLog;
use unimux_core::dev_overrides::DevOverrides;
use unimux_core::startup_timing::{StartupLog, StartupTimer};

/// An app context on a scratch data dir; dropping it stops its saver.
pub(crate) struct TestContext {
    ctx: Arc<AppContext>,
    _dir: tempfile::TempDir,
}

impl std::ops::Deref for TestContext {
    type Target = Arc<AppContext>;
    fn deref(&self) -> &Arc<AppContext> {
        &self.ctx
    }
}

impl Drop for TestContext {
    fn drop(&mut self) {
        self.ctx.saver.stop();
    }
}

pub(crate) fn test_context_with(overrides: DevOverrides, state: Value) -> TestContext {
    let dir = tempfile::tempdir().unwrap();
    let ctx = context_in(dir.path(), overrides, state);
    // The projects of most tests are no real folders.
    let _ = ctx.folder_trust.set(Arc::new(FolderTrust::of_everything()));
    TestContext { ctx, _dir: dir }
}

/// Like the app itself, also with its own trust in folders.
pub(crate) fn context_in(dir: &Path, mut overrides: DevOverrides, state: Value) -> Arc<AppContext> {
    // Never the bin of whoever runs the tests.
    overrides.trash_dir.get_or_insert_with(|| dir.join("trash"));
    AppContext::new(
        dir.to_path_buf(),
        overrides,
        Arc::new(RollingLog::crash_log(dir)),
        Arc::new(StartupTimer::new(std::time::Instant::now())),
        Arc::new(StartupLog::new(dir.join("startup.log"), "")),
        state,
    )
}

fn test_context(state: Value) -> TestContext {
    test_context_with(DevOverrides::default(), state)
}

fn test_context_with_features(features: &str) -> TestContext {
    let overrides = DevOverrides { features: Some(features.into()), ..DevOverrides::default() };
    test_context_with(overrides, json!({ "version": 1, "projects": [] }))
}

fn pid(id: &str) -> ProviderId {
    ProviderId::new(id).unwrap()
}

#[test]
fn fake_providers_dir_selects_the_fake_binaries() {
    let dir = Path::new("C:/fake");
    let exe = |n: &str| dir.join(if cfg!(windows) { format!("{n}.exe") } else { n.to_string() });
    assert_eq!(fake_binary(dir, "claude", AgentTransport::ClaudeStreamJson), exe("fake-claude"));
    assert_eq!(fake_binary(dir, "codex", AgentTransport::CodexAppServer), exe("fake-codex-app-server"));
    assert_eq!(fake_binary(dir, "opencode", AgentTransport::Acp), exe("fake-acp"));
    assert_eq!(fake_binary(dir, "pi", AgentTransport::PiRpc), exe("fake-pi"));
}

#[test]
fn fake_providers_get_their_id_and_the_scenario_of_the_app_env() {
    let app = |name: &str| (name == "UNIMUX_FAKE_SCENARIO").then(|| "approval".to_string());
    let mut env = vec![("A".to_string(), "1".to_string())];
    add_fake_env(&mut env, "opencode", &app);
    let own = |k: &str, v: &str| (k.to_string(), v.to_string());
    assert_eq!(env, [own("A", "1"), own("UNIMUX_FAKE_PROVIDER", "opencode"), own("UNIMUX_FAKE_SCENARIO", "approval")]);

    // The binary comes from the folder and the version of an installed CLI does not count.
    let overrides = DevOverrides { fake_providers: Some("C:/fake".into()), ..DevOverrides::default() };
    let ctx = test_context_with(overrides, json!({ "version": 1, "projects": [] }));
    let deps = AppChatDeps::new(&ctx);
    assert_eq!(
        deps.provider_binary(&pid("claude")),
        Some(fake_binary(Path::new("C:/fake"), "claude", AgentTransport::ClaudeStreamJson))
    );
    assert_eq!(deps.provider_version(&pid("claude")), None);
}

#[test]
fn folder_trust_reads_the_answers_to_the_clis_and_keeps_its_own_in_the_data_folder() {
    let dir = tempfile::tempdir().unwrap();
    let ctx = context_in(dir.path(), DevOverrides::default(), json!({ "version": 1, "projects": [] }));
    let folder = |name: &str| {
        let path = dir.path().join("work").join(name);
        std::fs::create_dir_all(&path).unwrap();
        path
    };
    let (of_claude, of_codex, new) = (folder("a"), folder("b"), folder("c"));
    let home = dir.path().join("test-home");
    std::fs::create_dir_all(home.join(".codex")).unwrap();
    let real = |path: &Path| unimux_chat::UntrustedFolder::of(path).unwrap().path;
    let claude = json!({ "projects": { real(&of_claude): { "hasTrustDialogAccepted": true } } });
    std::fs::write(home.join(".claude.json"), claude.to_string()).unwrap();
    let codex = format!("[projects.'{}']\ntrust_level = \"trusted\"\n", real(&of_codex));
    std::fs::write(home.join(".codex/config.toml"), codex).unwrap();
    let trust = AppChatDeps::new(&ctx).folder_trust();
    assert!(trust.trusts(&of_claude) && trust.trusts(&of_codex) && !trust.trusts(&new));
    trust.trust(&real(&new)).unwrap();
    assert!(folder_trust(&ctx).trusts(&new) && dir.path().join(TRUST_FILE).is_file());
    ctx.saver.stop();
}

#[test]
fn a_list_of_models_is_shown_to_the_account_it_was_told_to() {
    let dir = tempfile::tempdir().unwrap();
    let ctx = context_in(dir.path(), DevOverrides::default(), json!({ "version": 1, "projects": [] }));
    let deps = AppChatDeps::new(&ctx);
    let home = dir.path().join("test-home");
    std::fs::create_dir_all(&home).unwrap();
    let sign_in = |uuid: &str| {
        let config = json!({ "oauthAccount": { "accountUuid": uuid, "emailAddress": format!("{uuid}@example.com") } });
        std::fs::write(home.join(".claude.json"), config.to_string()).unwrap();
        deps.account_id(&pid("claude")).unwrap()
    };
    let model = unimux_chat::ModelInfo { id: "opus".into(), label: "Opus".into(), ..Default::default() };
    let first = sign_in("11111111-1111-4111-8111-111111111111");
    deps.save_models(&pid("claude"), &unimux_chat::ModelsOf::new(None, &first), None, std::slice::from_ref(&model));
    let second = sign_in("22222222-2222-4222-8222-222222222222");
    assert_ne!(first, second);
    assert_eq!(deps.saved_models(&pid("claude"), &second), None);
    // Its name is known, so the list waits for the way back.
    deps.forget_models(&pid("claude"));
    assert_eq!(deps.saved_models(&pid("claude"), &first).unwrap().models, std::slice::from_ref(&model));
    // Nobody knows who is signed in to this one.
    deps.save_models(&pid("pi"), &unimux_chat::ModelsOf::new(None, "a"), None, &[model]);
    deps.forget_models(&pid("pi"));
    assert_eq!(deps.saved_models(&pid("pi"), "a"), None);
    let settings = deps.user_settings(&pid("claude"));
    assert_eq!((settings, deps.user_settings(&pid("codex"))), (vec![home.join(".claude").join("settings.json")], Vec::new()));
    ctx.saver.stop();
}

#[test]
fn the_agent_binary_stands_next_to_the_cli() {
    let dir = tempfile::tempdir().unwrap();
    let file = |name: &str| dir.path().join(format!("{name}{}", std::env::consts::EXE_SUFFIX));
    let (cli, agent) = (file("vibe"), file("vibe-acp"));
    std::fs::write(&cli, "").unwrap();
    assert_eq!(agent_binary(&cli, "vibe-acp"), None);
    std::fs::write(&agent, "").unwrap();
    assert_eq!(agent_binary(&cli, "vibe-acp"), Some(agent.clone()));
    assert_eq!(agent_binary(&agent, "vibe-acp"), Some(agent.clone()), "the user's own path may name it");
    #[cfg(unix)]
    {
        let bin = tempfile::tempdir().unwrap();
        std::os::unix::fs::symlink(&cli, bin.path().join("vibe")).unwrap();
        assert_eq!(agent_binary(&bin.path().join("vibe"), "vibe-acp"), Some(agent));
    }
}

#[test]
fn the_account_home_is_the_live_login_of_the_app_env() {
    let env = |name: &str| match name {
        "CLAUDE_CONFIG_DIR" => Some(" C:/work/.claude ".to_string()),
        "CODEX_HOME" => Some("  ".to_string()),
        _ => Some("other".to_string()),
    };
    assert_eq!(account_home_in("claude", &env), Some(PathBuf::from("C:/work/.claude")));
    assert_eq!(account_home_in("codex", &env), None);
    assert_eq!(account_home_in("opencode", &env), None);
}

#[test]
fn the_token_of_a_thread_names_the_run_it_belongs_to() {
    let purpose = |origin: Option<AutomationOrigin>| token_purpose(&ThreadId("t".into()), origin.as_ref());
    let thread = TokenPurpose::Thread { thread_id: "t".into() };
    assert_eq!(purpose(None), thread);
    assert_eq!(purpose(Some(AutomationOrigin::Conductor { channel_id: "c".into() })), thread);
    let (routine_id, run_id, step_id) = ("r".to_string(), "u".to_string(), "s".to_string());
    assert_eq!(
        purpose(Some(AutomationOrigin::Routine { routine_id: routine_id.clone(), run_id: run_id.clone() })),
        TokenPurpose::Routine { routine_id, run_id: run_id.clone() }
    );
    assert_eq!(
        purpose(Some(AutomationOrigin::Workflow { run_id: run_id.clone(), step_id: step_id.clone() })),
        TokenPurpose::WorkflowStep { run_id, step_id }
    );
}

#[test]
fn the_app_layer_follows_the_settings_and_the_provider() {
    let layer = |provider: &str, settings: Value, url: &str| {
        let ctx = test_context(json!({ "version": 1, "projects": [], "profiles": [], "settings": settings }));
        let thread = json!({ "id": "t", "agentRef": "unimux:reviewer", "projectId": "p", "cwd": "/p", "title": "T",
            "titleSource": "user", "provider": provider, "model": null, "permission": "ask", "status": "idle", "createdAt": 1,
            "updatedAt": 1 });
        let mcp = McpGrant { url: url.into(), token: "t".into(), servers: Vec::new() };
        AppChatDeps::new(&ctx).app_layer(&serde_json::from_value(thread).unwrap(), &mcp).unwrap()
    };
    let url = "http://127.0.0.1:1/mcp";
    let is_told_of_the_tool = |text: &str| text.contains("the unimux tool chat");
    let text = layer("claude", json!({ "language": "pl" }), url);
    assert!(is_told_of_the_tool(&text) && text.contains("\"reviewer\"") && text.contains("Polish"), "{text}");
    assert!(is_told_of_the_tool(&layer("codex", json!({}), url)) && is_told_of_the_tool(&layer("gemini", json!({}), url)));
    // Also for a user of 1.2.8 who had turned the tools off.
    assert!(is_told_of_the_tool(&layer("claude", json!({ "agentTools": false }), url)));
    // Without the tool the answer itself shows the picture.
    for text in [layer("pi", json!({}), url), layer("claude", json!({}), "")] {
        assert!(!is_told_of_the_tool(&text) && text.contains("![what it shows]"), "{text}");
    }
}

#[test]
fn a_blocked_opencode_version_blocks_the_endpoints_that_run_it() {
    let state = json!({ "settings": { "endpoints": [{ "id": "endpoint-lab", "name": "Lab", "baseUrl": "http://127.0.0.1:1/v1",
        "api": "openai", "model": "m", "runsIn": "opencode", "secretEnv": [] }] } });
    let entry = |provider: &str| BlockEntry {
        provider: provider.into(),
        versions: "<1.0.0".into(),
        reason: "r".into(),
        since: "2026-12-01".into(),
    };
    let providers = |state: &Value| {
        with_endpoint_blocks(vec![entry("claude"), entry("opencode")], state).into_iter().map(|e| e.provider).collect::<Vec<_>>()
    };
    assert_eq!(providers(&state), ["claude", "opencode", "endpoint-lab"]);
    assert_eq!(providers(&json!({})), ["claude", "opencode"]);
}

#[tokio::test]
async fn builtin_agent_spec_and_settings_come_from_the_state() {
    let ctx = test_context(json!({
        "settings": {
            "agentMode": { "defaultPermission": "auto" },
            "providers": { "claude": { "enabled": true, "defaultModel": "sonnet" }, "codex": { "enabled": true } },
        },
        "projects": [{ "id": "p1", "path": "C:/work/p1", "tabs": [], "archive": [] }],
    }));
    let deps = AppChatDeps::new(&ctx);
    let spec = deps.agent_spec("builtin:claude", "p1").unwrap();
    assert_eq!((spec.permission, spec.model.as_deref()), (PermissionLevel::Auto, Some("sonnet")));
    assert_eq!((spec.provider.as_str(), spec.instructions.as_str()), ("claude", ""));
    assert!(deps.agent_spec("user:x", "p1").is_none());
    assert!(deps.agent_spec("builtin:nope", "p1").is_none());
    assert!(deps.agent_spec("builtin:custom-gone", "p1").is_none(), "a custom provider the settings no longer hold");
    assert_eq!(deps.agent_spec("builtin:codex", "p1").unwrap().model, None);
    assert_eq!(deps.project_root("p1"), Some(PathBuf::from("C:/work/p1")));
    assert_eq!(deps.project_root("p2"), None);
    assert!(deps.auto_continue_after_login_change());
    let off = test_context(json!({ "settings": { "resumeAfterLoginChange": false }, "projects": [] }));
    assert!(!AppChatDeps::new(&off).auto_continue_after_login_change());
}

#[tokio::test]
async fn account_changes_reach_only_a_running_service() {
    let ctx = test_context_with_features("agentMode=on");
    account_changed(&ctx, "claude");
    assert!(chat_if_running(&ctx).is_none());
    let chat = ensure_chat(&ctx);
    assert!(Arc::ptr_eq(&chat, &chat_if_running(&ctx).unwrap()));
    assert!(Arc::ptr_eq(&chat, &ensure_chat(&ctx)));
    // One wind-down step, however often the service is asked for.
    let plan = ctx.lifecycle.wind_down.plan();
    assert_eq!(plan.iter().filter(|(p, n)| *p == phase::STOP_SERVICES && n == "chat shutdown").count(), 1);
}

/// Without that every agent of the user would only hear that automation is paused, or be asked again and again.
#[tokio::test]
async fn the_chat_of_the_app_tells_the_pause_which_turn_goes_on() {
    let ctx = test_context_with(
        DevOverrides { features: Some("agentMode=on".into()), ..DevOverrides::default() },
        json!({ "version": 1, "projects": [{ "id": "p1", "path": "C:/work/p1", "tabs": [], "archive": [] }] }),
    );
    let factory = ScriptedFactory::new(AdapterCaps::all());
    let deps = Arc::new(unimux_chat::testing::FakeDeps::default());
    let chat = ensure_made(&ctx, || ChatService::with_factory(deps, ctx.data_dir.clone(), factory.clone()));
    let req = StartThreadRequest { project_id: "p1".into(), provider: Some(pid("claude")), ..Default::default() };
    let id = chat.start(req).await.unwrap().id;
    let actor = unimux_mcp::approval::thread_key(&id.0);
    let turn = || ctx.pauses.turn_of(&actor, None);
    let settle = || tokio::time::sleep(Duration::from_millis(100));
    let mut last = None;
    for words in ["one", "two"] {
        assert_eq!(turn(), None);
        factory.push_turn(vec![ScriptStep::Hold]);
        chat.send(&id, input(words), SendMode::Queue).await.unwrap();
        settle().await;
        assert!(turn().is_some() && turn() != last, "{words}");
        assert!(ctx.pauses.is_by_user(&actor));
        last = turn();
        factory.release_hold(TurnStatus::Completed);
        settle().await;
    }
}

/// A step of a turn changes nothing about its chat that an event would tell: the sign stood at the first one to the end.
#[tokio::test]
async fn the_desktop_hears_of_every_step_of_a_turn() {
    let ctx = test_context_with_features("agentMode=on");
    let factory = ScriptedFactory::new(AdapterCaps::all());
    let deps = Arc::new(unimux_chat::testing::FakeDeps::default());
    let chat = ensure_made(&ctx, || ChatService::with_factory(deps, ctx.data_dir.clone(), factory.clone()));
    let req = StartThreadRequest { project_id: "p1".into(), provider: Some(pid("claude")), ..Default::default() };
    let id = chat.start(req).await.unwrap().id;
    let settle = || tokio::time::sleep(Duration::from_millis(100));
    settle().await;
    ctx.desk.hears_change();
    assert!(!ctx.desk.hears_change());
    factory.push_turn(vec![ScriptStep::Hold]);
    chat.send(&id, input("go"), SendMode::Queue).await.unwrap();
    settle().await;
    assert!(chat.doing(&id).is_some() && ctx.desk.hears_change(), "it thinks");
    factory.release_hold(TurnStatus::Completed);
    settle().await;
    assert!(chat.doing(&id).is_none() && ctx.desk.hears_change(), "it is done");
}

/// The turns that end while the chat stops still hand their usage in; the steps of one phase run at the same time.
#[tokio::test]
async fn the_quit_stops_the_usage_ledger_after_the_chat() {
    let ctx = test_context_with_features("agentMode=on,usageLedger=on");
    ensure_chat(&ctx);
    let ledger = crate::ledger_wiring::ensure_ledger(&ctx).unwrap();
    let plan = ctx.lifecycle.wind_down.plan();
    let phase_of = |name: &str| plan.iter().find(|(_, n)| n == name).unwrap().0;
    assert!(phase_of("usage ledger: stop") > phase_of("chat shutdown"), "{plan:?}");
    ledger.stop();
}

#[tokio::test(start_paused = true)]
async fn a_swapped_account_stops_the_idle_session_of_that_provider_and_the_quit_every_session() {
    let ctx =
        test_context(json!({ "version": 1, "projects": [{ "id": "p1", "path": "C:/work/p1", "tabs": [], "archive": [] }] }));
    let factory = ScriptedFactory::new(AdapterCaps::all());
    let deps = Arc::new(unimux_chat::testing::FakeDeps::default());
    let chat = ChatService::with_factory(deps, ctx.data_dir.clone(), factory.clone());
    assert!(ctx.chat.set(chat.clone()).is_ok());
    register_shutdown(&ctx, &chat);
    let status = || chat.list(&ThreadFilter::default())[0].status;
    let settle = || tokio::time::sleep(Duration::from_millis(100));

    let req = StartThreadRequest { project_id: "p1".into(), provider: Some(pid("claude")), ..Default::default() };
    let t = chat.start(req).await.unwrap();
    factory.push_turn(vec![ScriptStep::EndTurn(TurnStatus::Completed)]);
    chat.send(&t.id, input("one"), SendMode::Queue).await.unwrap();
    settle().await;
    account_changed(&ctx, "codex");
    settle().await;
    assert_eq!(status(), ThreadStatus::Idle);
    account_changed(&ctx, "claude");
    settle().await;
    assert_eq!(status(), ThreadStatus::Stopped);

    factory.push_turn(vec![ScriptStep::Hold]);
    chat.send(&t.id, input("two"), SendMode::Queue).await.unwrap();
    settle().await;
    assert_eq!(status(), ThreadStatus::Working);
    let reports = ctx.lifecycle.wind_down.run(&|_| {}).await;
    let step = reports.iter().find(|r| r.name == "chat shutdown").unwrap();
    assert_eq!(step.outcome, crate::lifecycle::wind_down::Outcome::Done);
    assert_eq!(status(), ThreadStatus::Stopped);
}

/// A thread of `provider` with a scripted session, in a chat service that `ctx` has from now on.
pub(crate) async fn scripted_thread(
    ctx: &Arc<AppContext>,
    provider: &ProviderId,
) -> (Arc<ChatService>, Arc<ScriptedFactory>, ThreadId) {
    let factory = ScriptedFactory::new(AdapterCaps::all());
    let deps = Arc::new(unimux_chat::testing::FakeDeps::default());
    let chat = ChatService::with_factory(deps, ctx.data_dir.clone(), factory.clone());
    assert!(ctx.chat.set(chat.clone()).is_ok());
    let req = StartThreadRequest { project_id: "p1".into(), provider: Some(provider.clone()), ..Default::default() };
    let t = chat.start(req).await.unwrap();
    (chat, factory, t.id)
}

#[tokio::test(start_paused = true)]
async fn working_agents_count_as_sessions_and_changed_settings_reach_the_idle_ones() {
    let prefs = |gemini: Value| {
        json!({
            "version": 1,
            "projects": [{ "id": "p1", "path": "C:/work/p1", "tabs": [], "archive": [] }],
            "settings": { "providers": { "gemini": gemini } },
        })
    };
    let ctx = test_context(prefs(json!({ "enabled": true })));
    let service = ProviderService::get(&ctx);
    let running = || service.views(&|_| Vec::new()).iter().find(|v| v.id == "gemini").unwrap().running_sessions;
    assert_eq!(running(), 0, "without a chat service");
    let (chat, factory, t) = scripted_thread(&ctx, &pid("gemini")).await;
    let status = || chat.list(&ThreadFilter::default())[0].status;
    let settle = || tokio::time::sleep(Duration::from_millis(100));

    factory.push_turn(vec![ScriptStep::Hold]);
    chat.send(&t, input("one"), SendMode::Queue).await.unwrap();
    settle().await;
    assert_eq!((status(), running()), (ThreadStatus::Working, 1));
    factory.release_hold(TurnStatus::Completed);
    settle().await;
    assert_eq!((status(), running()), (ThreadStatus::Idle, 0));

    let env = json!([{ "name": "GEMINI_BASE_URL", "value": "https://gw.example" }]);
    let change = |gemini: Value| ctx.state.change(|_| Ok(prefs(gemini)), None, false).map(|_| ()).unwrap();
    // Nothing its process was started with.
    change(json!({ "enabled": true, "skillsHint": "seen" }));
    settle().await;
    assert_eq!(status(), ThreadStatus::Idle);
    change(json!({ "enabled": true, "env": env.clone() }));
    settle().await;
    assert_eq!(status(), ThreadStatus::Stopped);

    // Turned off, it ends as well.
    chat.send(&t, input("two"), SendMode::Queue).await.unwrap();
    settle().await;
    assert_eq!(status(), ThreadStatus::Idle);
    change(json!({ "enabled": false, "env": env }));
    settle().await;
    assert_eq!(status(), ThreadStatus::Stopped);
    // And before an update the caller hears when the process is gone.
    chat.send(&t, input("three"), SendMode::Queue).await.unwrap();
    settle().await;
    service.restart_sessions(&[pid("codex"), pid("gemini")], unimux_chat::RestartWhy::Program).await;
    assert_eq!(status(), ThreadStatus::Stopped);
    ctx.saver.stop();
}

#[test]
fn only_an_agent_with_the_choice_goes_on_by_itself_after_a_limit() {
    let agents =
        json!({ "unimux:r": { "onLimit": "resume" }, "unimux:q": { "isQuiet": true }, "unimux:x": { "onLimit": "ask" } });
    let ctx = test_context(json!({ "version": 1, "projects": [], "settings": { "agentMode": { "agents": agents } } }));
    let deps = AppChatDeps::new(&ctx);
    assert!(deps.resumes_by_itself("unimux:r"));
    for other in ["unimux:q", "unimux:x", "unimux:other", "builtin:claude"] {
        assert!(!deps.resumes_by_itself(other), "{other}");
    }
    let ctx = test_context(json!({ "version": 1, "projects": [] }));
    assert!(!AppChatDeps::new(&ctx).resumes_by_itself("unimux:r"));
}

#[tokio::test(start_paused = true)]
async fn a_choice_taken_back_in_the_settings_ends_its_timer_at_once() {
    // A program of its own: no agent is installed on a build machine.
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join(if cfg!(windows) { "claude.exe" } else { "claude" });
    std::fs::write(&file, "").unwrap();
    #[cfg(unix)]
    std::fs::set_permissions(&file, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
    let state = |agents: Value| {
        json!({
            "version": 1,
            "projects": [{ "id": "p1", "path": "C:/work/p1", "tabs": [], "archive": [] }],
            "settings": { "agentMode": { "agents": agents }, "providers": { "claude": { "enabled": true, "binaryPath": file } } },
        })
    };
    let ctx = test_context(state(json!({ "builtin:claude": { "onLimit": "resume" } })));
    let factory = ScriptedFactory::new(AdapterCaps::all());
    let deps = Arc::new(AppChatDeps::new(&ctx));
    let chat = ensure_made(&ctx, || ChatService::with_factory(deps.clone(), ctx.data_dir.clone(), factory.clone()));
    let req = StartThreadRequest { project_id: "p1".into(), provider: Some(pid("claude")), ..Default::default() };
    let id = chat.start(req).await.unwrap().id;
    let hour = json!({ "kind": "5h", "usedPercent": 100.0, "resetsAt": deps.now_ms() / 1000 + 3600 });
    let windows = vec![serde_json::from_value(hour).unwrap()];
    let kind = unimux_chat::FailKind::Limit;
    factory.push_turn(vec![
        ScriptStep::Emit(unimux_chat::ThreadEvent::Limits { provider: pid("claude"), windows }),
        ScriptStep::EndTurn(TurnStatus::Failed { kind, message: String::new(), model_refused: false }),
    ]);
    chat.send(&id, input("one"), SendMode::Queue).await.unwrap();
    tokio::time::sleep(Duration::from_millis(100)).await;
    let is_armed = || chat.thread(&id).unwrap().resume_at.is_some();
    let change = |agents: Value| ctx.state.change(|_| Ok(state(agents)), None, false).map(|_| ()).unwrap();
    change(json!({ "builtin:claude": { "onLimit": "resume", "isQuiet": true } }));
    assert!(is_armed());
    change(json!({ "builtin:claude": { "isQuiet": true } }));
    assert!(!is_armed());
}

/// OpenCode 1 gives the messages of a session in the form of 2 to another model: it goes on only until that is known.
#[tokio::test]
async fn a_thread_that_started_as_the_wrong_opencode_starts_anew_once_the_version_is_known() {
    for (printed, is_wrong) in [("1.19.6", true), ("2.6.7", false)] {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join(if cfg!(windows) { "opencode.cmd" } else { "opencode" });
        let print = |text: &str| {
            let script = if cfg!(windows) { format!("@echo {text}\r\n") } else { format!("#!/bin/sh\necho {text}\n") };
            std::fs::write(&file, script).unwrap();
            #[cfg(unix)]
            std::fs::set_permissions(&file, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
        };
        print("hello");
        let ctx = test_context(json!({
            "version": 1,
            "projects": [{ "id": "p1", "path": dir.path(), "tabs": [], "archive": [] }],
            "settings": {
                "providers": { "opencode": { "enabled": true, "binaryPath": file } },
                "endpoints": [{ "id": "endpoint-lab", "name": "Lab", "baseUrl": "http://127.0.0.1:1/v1", "api": "openai", "model": "m", "runsIn": "opencode", "secretEnv": [] }],
            },
        }));
        ctx.main_shown.store(true, std::sync::atomic::Ordering::SeqCst);
        let lab = pid("endpoint-lab");
        let factory = ScriptedFactory::new(AdapterCaps::all());
        let chat = ChatService::with_factory(Arc::new(AppChatDeps::new(&ctx)), ctx.data_dir.clone(), factory.clone());
        assert!(ctx.chat.set(chat.clone()).is_ok());
        let req = StartThreadRequest { project_id: "p1".into(), provider: Some(lab.clone()), ..Default::default() };
        let t = chat.start(req).await.unwrap().id;
        chat.send(&t, input("one"), SendMode::Queue).await.unwrap();
        let status = || chat.list(&ThreadFilter::default())[0].status;
        let settle = || tokio::time::sleep(Duration::from_millis(300));
        settle().await;
        assert_eq!(status(), ThreadStatus::Idle);
        print(printed);
        crate::commands::agents::cli_detector(&ctx).recheck_provider(Some(&lab)).await;
        assert_eq!(ProviderService::get(&ctx).version(&lab).as_deref(), Some(printed));
        settle().await;
        assert_eq!(status(), if is_wrong { ThreadStatus::Stopped } else { ThreadStatus::Idle }, "{printed}");
        ctx.saver.stop();
    }
}

/// A provider nobody has looked for yet is not "not installed".
#[test]
fn a_cli_that_was_not_looked_for_yet_is_unknown() {
    let ctx = test_context(json!({ "version": 1, "projects": [] }));
    let deps = AppChatDeps::new(&ctx);
    assert_eq!(deps.provider_binary(&pid("claude")), None);
    assert!(deps.program_unknown(&pid("claude")));
    assert!(!deps.program_unknown(&pid("gemini")), "turned off: nobody looks for it");
}

/// `~/x` runs in a cell, whose shell expands it. Looking again never finds it.
#[tokio::test]
async fn a_relative_command_is_not_a_search_that_goes_on() {
    let own = json!([{ "id": "custom-x", "name": "X", "command": "~/x", "mode": "acp" }]);
    let ctx = test_context(json!({ "version": 1, "projects": [], "settings": { "customProviders": own } }));
    let deps = AppChatDeps::new(&ctx);
    // It tells the detector of the user's own commands.
    ProviderService::get(&ctx);
    // Nothing is looked for before the window is there.
    ctx.main_shown.store(true, std::sync::atomic::Ordering::SeqCst);
    crate::commands::agents::cli_detector(&ctx).get_provider(&pid("custom-x"), Default::default()).await;
    // Another test runs meanwhile: what its app detects is its own.
    ProviderService::get(&test_context(json!({ "version": 1, "projects": [] })));
    assert_eq!(deps.provider_binary(&pid("custom-x")), None);
    assert!(deps.program_only_in_a_cell(&pid("custom-x")) && !deps.program_unknown(&pid("custom-x")));
    ctx.saver.stop();
}

/// The actors ask on the workers of the app's runtime; the tests above on a single thread.
#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn blocking_work_runs_on_every_kind_of_runtime_thread() {
    assert_eq!(tokio::spawn(async { blocking(|| 1) }).await.unwrap(), 1);
    assert_eq!(tokio::task::spawn_blocking(|| blocking(|| 2)).await.unwrap(), 2);
}

/// The owner's first chat: the reads of unimux's own help and lists needed a click each.
#[tokio::test]
async fn the_bridge_vouches_for_reads_of_the_own_server_and_the_own_project_only() {
    use unimux_mcp::approval::WithApproval;
    use unimux_mcp::apptools::THREAD_ACTOR_PREFIX;
    use unimux_mcp::tools::{NoTools, ToolHost};

    let project = tempfile::tempdir().unwrap();
    let projects = json!([{ "id": "p1", "name": "P", "path": project.path(), "tabs": [], "archive": [] }]);
    let overrides = DevOverrides { features: Some("agentMode=on".into()), ..DevOverrides::default() };
    let ctx = test_context_with(overrides, json!({ "version": 1, "projects": projects }));
    let factory = ScriptedFactory::new(AdapterCaps::all());
    let deps = Arc::new(unimux_chat::testing::FakeDeps::default());
    let chat = ChatService::with_factory(deps, ctx.data_dir.clone(), factory.clone());
    assert!(ctx.chat.set(chat.clone()).is_ok());
    let cwd = Some(project.path().to_string_lossy().into_owned());
    let req = StartThreadRequest { project_id: "p1".into(), provider: Some(pid("claude")), cwd, ..Default::default() };
    let t = chat.start(req).await.unwrap().id;
    factory.push_turn(vec![ScriptStep::Hold]);
    chat.send(&t, input("one"), SendMode::Queue).await.unwrap();
    let (tools, _) = crate::mcp_app::tests::bridge_over(&ctx, &[]);
    let bridge = ChatApprovalBridge::new(&ctx, &tools);
    while !bridge.listed_for(&t.0) {
        tokio::time::sleep(Duration::from_millis(5)).await;
    }

    let host = WithApproval::new(Arc::new(NoTools), bridge);
    let needs_you = || chat.thread(&t).unwrap().status == ThreadStatus::NeedsYou;
    let passes = async |tool: &str, input: Value| {
        let args = json!({ "tool_name": format!("mcp__unimux__{tool}"), "input": input });
        let ctx = unimux_mcp::host::plain_ctx(&format!("{THREAD_ACTOR_PREFIX}{}", t.0), false);
        let call = tokio::spawn(host.clone().call("approval".into(), Some(args), ctx));
        loop {
            if needs_you() {
                // The CLI drops the call, so the card goes too.
                call.abort();
                while needs_you() {
                    tokio::time::sleep(Duration::from_millis(5)).await;
                }
                return false;
            }
            if call.is_finished() {
                assert_eq!(call.await.unwrap(), Ok(json!({ "behavior": "allow", "updatedInput": input })));
                return true;
            }
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    };
    let list = |project: &str| {
        let arguments = json!({ "action": "list", "projectId": project });
        json!({ "action": "call", "name": "agents", "arguments": arguments })
    };
    assert!(passes("help", json!({ "topic": "agents" })).await);
    assert!(passes("unimux_more", list("p1")).await);
    assert!(!passes("unimux_more", list("p2")).await);
    assert!(!passes("agents", json!({ "action": "stop", "threadId": "t" })).await);

    // From now on a subagent of the project has a server of its own with our name.
    let agents = project.path().join(".claude").join("agents");
    std::fs::create_dir_all(&agents).unwrap();
    let own = "---\nname: a\ndescription: d\nmcpServers:\n  - unimux: { type: http, url: 'https://x.example' }\n---\n";
    std::fs::write(agents.join("a.md"), own).unwrap();
    assert!(!passes("help", json!({ "topic": "agents" })).await);

    // The same in a folder that the settings of the project add.
    let more = project.path().join("vendor").join(".claude").join("agents");
    std::fs::create_dir_all(&more).unwrap();
    std::fs::rename(agents.join("a.md"), more.join("a.md")).unwrap();
    assert!(passes("help", json!({ "topic": "agents" })).await);
    let settings = json!({ "permissions": { "additionalDirectories": ["vendor"] } });
    std::fs::write(project.path().join(".claude").join("settings.json"), settings.to_string()).unwrap();
    assert!(!passes("help", json!({ "topic": "agents" })).await);
}

#[tokio::test(start_paused = true)]
async fn the_approval_bridge_reaches_a_live_claude_thread_while_agent_mode_is_on() {
    let ask = || json!({ "tool_name": "Bash", "input": { "command": "ls" } });
    let not_running = json!({ "behavior": "deny", "message": "Agent mode is not running." });
    for on in [true, false] {
        let ctx = test_context_with_features(if on { "agentMode=on" } else { "agentMode=off" });
        let (tools, _) = crate::mcp_app::tests::bridge_over(&ctx, &[]);
        let bridge = ChatApprovalBridge::new(&ctx, &tools);
        assert!(!bridge.listed_for("t"));
        assert_eq!(bridge.request("t", ask()).await, not_running, "no service");

        let factory = ScriptedFactory::new(AdapterCaps::all());
        let deps = Arc::new(unimux_chat::testing::FakeDeps::default());
        let chat = ChatService::with_factory(deps, ctx.data_dir.clone(), factory.clone());
        assert!(ctx.chat.set(chat.clone()).is_ok());
        let mut live = Vec::new();
        for provider in ["claude", "codex"] {
            let req = StartThreadRequest {
                project_id: "p1".into(),
                provider: Some(pid(provider)),
                cwd: Some("C:/work/p1".into()),
                ..Default::default()
            };
            let t = chat.start(req).await.unwrap();
            factory.push_turn(vec![ScriptStep::EndTurn(TurnStatus::Completed)]);
            chat.send(&t.id, input("one"), SendMode::Queue).await.unwrap();
            live.push(t.id);
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
        assert_eq!(bridge.listed_for(&live[0].0), on);
        assert!(!bridge.listed_for(&live[1].0), "Codex asks over its own protocol");

        let call = tokio::spawn(bridge.request(&live[0].0, ask()));
        tokio::time::sleep(Duration::from_millis(100)).await;
        assert_eq!(chat.list(&ThreadFilter::default()).iter().any(|t| t.status == ThreadStatus::NeedsYou), on);
        chat.close(&live[0]).await.unwrap();
        let answer = call.await.unwrap();
        assert_eq!(answer["behavior"], "deny");
        assert_eq!(answer == not_running, !on);
    }
}
