//! Commands of the `mcp` domain: M1-M4: MCP server info and automation (mcp:*, automation:*).
//!
//! M1: the MCP server of the app (unimux-mcp `McpServer`), `mcp:info` (incl. `starting` and the listen error) and
//! `mcp:retry`, the `mcp:info` push (250 ms debounce, as 1.1.4's pushLater), the start that repairs itself
//! ([`RETRY_PAUSES`], main.rs setup calls [`start`]) and [`stop`] for the quit path. P3 / M4 issue and revoke cell tokens through [`server`].
//!
//! M2: the tool layer is unimux-mcp's `McpTools` (the 1.1.4 tool lists, instructions, argument checks, elicitations)
//! over the automation service (M3, [`crate::commands::automation`]), the elicitation texts in the app language. The
//! check build (feature `test-bridge`) runs the tools over the real service too (M4: verify-team-start, verify-mcp-team and
//! verify-team-stuck drive the team flow through the cells' own tokens), unless it was started with
//! `MC_MCP_FAKE_AUTOMATION=1`: then they run over unimux-mcp's stand-in automation (`fake-automation`, test bridge
//! `mcp-automation`), which scripts/verify-mcp-cli.mjs drives. Its `automation:execute` always reaches the real service.

use std::collections::BTreeSet;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::Duration;

use parking_lot::Mutex;
use serde_json::{Value, json};
use unimux_core::features::FeatureId;
use unimux_ipc::{RouterBuilder, Scope};
use unimux_mcp::approval::WithApproval;
use unimux_mcp::browser::WithBrowser;
use unimux_mcp::computer::WithComputer;
use unimux_mcp::host::Tr;
use unimux_mcp::{AutomationService, Config, McpServer, McpTools, ToolHost};
use unimux_state::StateController;

use crate::context::AppContext;

/// How long a failed listen (security software, a busy port range) waits before the next try, in seconds: three minutes in all.
/// Then the server has failed for good and waits for the user.
const RETRY_PAUSES: [u64; 8] = [1, 2, 4, 8, 15, 30, 60, 60];

/// The MCP server of this run and the app-side status around it (index.ts `mcpStarting`, `mcpError`).
pub struct McpService {
    pub server: Arc<McpServer>,
    /// The automation service (M3): the tools' operations and `automation:execute`.
    pub automation: Arc<AutomationService>,
    /// 1.2.8: the app tools' side in the app (core actions, the main window's actions and dialogs).
    pub bridge: Arc<crate::mcp_app::AppBridge>,
    /// True from launch until the first start attempt ended (`McpInfo.starting`).
    starting: AtomicBool,
    /// The message of the last failed start (`McpInfo.error`), cleared by a successful one.
    error: Mutex<Option<String>>,
    /// The retries ended without a server (`McpInfo.failedForGood`).
    failed_for_good: AtomicBool,
    /// Counts the calls of [`Self::start`] and the stop: the retries of an earlier one end when it moved on.
    starts: AtomicU64,
    /// The start whose retries run now; 0 for none.
    repairing: AtomicU64,
    /// The running agent cells that got no tools, because the server did not run when they started. They have none until they
    /// start again (`McpInfo.startedWithoutTools`).
    without_tools: Mutex<BTreeSet<String>>,
    /// An `mcp:info` push is scheduled (pushLater).
    push_pending: AtomicBool,
    /// The check build's stand-in automation (test bridge `mcp-automation`).
    #[cfg(feature = "test-bridge")]
    pub fake: unimux_mcp::fake::FakeAutomation,
}

static SERVICE: OnceLock<Arc<McpService>> = OnceLock::new();

/// The elicitation texts in the app language (index.ts `tr`: the saved language, else the OS language).
fn translator(state: Arc<StateController>) -> Tr {
    Arc::new(move |key: &str, params: &[(&str, String)]| {
        let language = crate::commands::os::language(&state.get());
        let p: Vec<(&str, &str)> = params.iter().map(|(k, v)| (*k, v.as_str())).collect();
        unimux_core::i18n::translate(&language, key, &p)
    })
}

/// The check build's tool layer (feature `test-bridge`, never in a release build): the real tools over the stand-in
/// automation, plus `test_bridge_panic`, a tool that panics, so scripts/check-mcp-app.mjs can prove the app's panic hook
/// leaves MCP request panics to the server.
#[cfg(feature = "test-bridge")]
mod test_tools {
    use std::sync::Arc;

    use serde_json::Value;
    use unimux_mcp::catalog::McpClientKind;
    use unimux_mcp::tools::BoxFuture;
    use unimux_mcp::{Automation, CallCtx, CallError, McpTools, ToolHost};

    pub struct BridgeTools<A: Automation>(pub Arc<McpTools<A>>);

    impl<A: Automation> ToolHost for BridgeTools<A> {
        fn instructions(&self, cell: &str) -> String {
            self.0.instructions(cell)
        }
        fn tools(&self, cell: &str) -> Vec<Value> {
            self.0.tools(cell)
        }
        fn instructions_for(&self, cell: &str, client: McpClientKind) -> String {
            self.0.instructions_for(cell, client)
        }
        fn tools_for(&self, cell: &str, client: McpClientKind) -> Vec<Value> {
            self.0.tools_for(cell, client)
        }
        fn supports_task(&self, name: &str) -> bool {
            self.0.supports_task(name)
        }
        fn call(
            self: Arc<Self>,
            name: String,
            args: Option<Value>,
            ctx: CallCtx,
        ) -> BoxFuture<'static, Result<Value, CallError>> {
            if name == "test_bridge_panic" {
                let text = args.as_ref().and_then(|a| a["message"].as_str()).unwrap_or("test-bridge MCP panic").to_string();
                return Box::pin(async move { panic!("{text}") });
            }
            self.0.clone().call(name, args, ctx)
        }
    }
}

/// The app's MCP server (None before `register`).
pub fn server() -> Option<Arc<McpServer>> {
    SERVICE.get().map(|s| s.server.clone())
}

/// The app's side of the unimux tools for agents (None before `register`).
pub fn app_tools() -> Option<Arc<crate::mcp_app::AppBridge>> {
    SERVICE.get().map(|s| s.bridge.clone())
}

/// The automation service of this run (None before `register`): P4 tells it about spawns (`runtime_started`, `starting`).
pub fn automation() -> Option<Arc<AutomationService>> {
    SERVICE.get().map(|s| s.automation.clone())
}

/// The check build answers the MCP tools over the stand-in automation (`MC_MCP_FAKE_AUTOMATION=1`, verify-mcp-cli).
#[cfg(feature = "test-bridge")]
pub fn fake_tools() -> bool {
    std::env::var_os("MC_MCP_FAKE_AUTOMATION").is_some_and(|v| v == "1")
}

/// The check build's stand-in automation (None before `register`).
#[cfg(feature = "test-bridge")]
pub fn fake_automation() -> Option<unimux_mcp::fake::FakeAutomation> {
    SERVICE.get().map(|s| s.fake.clone())
}

impl McpService {
    fn new(ctx: &Arc<AppContext>) -> Arc<Self> {
        let crash = ctx.crash.clone();
        let cfg =
            Config { version: env!("CARGO_PKG_VERSION").to_string(), log: Arc::new(move |m| crash.warn(m)), ..Config::default() };
        let tr = translator(ctx.state.clone());
        let automation = crate::commands::automation::create(ctx);
        let bridge = crate::mcp_app::AppBridge::for_app(ctx, &automation);
        #[cfg(feature = "test-bridge")]
        let (host, fake): (Arc<dyn ToolHost>, _) = {
            let state = ctx.state.clone();
            let fake = unimux_mcp::fake::FakeAutomation::new(Arc::new(move || state.get()));
            let host: Arc<dyn ToolHost> = if fake_tools() {
                Arc::new(test_tools::BridgeTools(McpTools::with_tr(Arc::new(fake.clone()), tr)))
            } else {
                Arc::new(test_tools::BridgeTools(McpTools::with_tr_app(automation.clone(), tr, bridge.clone())))
            };
            (host, fake)
        };
        #[cfg(not(feature = "test-bridge"))]
        let host: Arc<dyn ToolHost> = McpTools::with_tr_app(automation.clone(), tr, bridge.clone());
        // Without the switch there is no such layer, so nobody reads of the control or can call it.
        let host: Arc<dyn ToolHost> = match ctx.features.on(FeatureId::ComputerControl) {
            true => WithComputer::new(host, automation.clone(), bridge.clone(), cfg!(windows)),
            false => host,
        };
        let host: Arc<dyn ToolHost> = match ctx.features.on(FeatureId::AgentBrowser) {
            true => WithBrowser::new(host, automation.clone(), bridge.clone(), cfg!(windows)),
            false => host,
        };
        let host = WithApproval::new(host, crate::chat_wiring::ChatApprovalBridge::new(ctx, &bridge));
        let server = Arc::new(McpServer::new(host, cfg));
        server.set_automation_tools(crate::mcp_app::routines::AutomationTools::new(ctx));
        let weak = Arc::downgrade(&server);
        automation.set_probe(Arc::new(move |cell| weak.upgrade().map_or("off", |s| s.connection(cell).as_str())));
        #[cfg(feature = "test-bridge")]
        {
            let weak = Arc::downgrade(&server);
            fake.set_probe(Arc::new(move |cell| weak.upgrade().map_or("off", |s| s.connection(cell).as_str())));
        }
        Arc::new(Self {
            server,
            automation,
            bridge,
            starting: AtomicBool::new(true),
            error: Mutex::new(None),
            failed_for_good: AtomicBool::new(false),
            starts: AtomicU64::new(0),
            repairing: AtomicU64::new(0),
            without_tools: Mutex::default(),
            push_pending: AtomicBool::new(false),
            #[cfg(feature = "test-bridge")]
            fake,
        })
    }

    /// index.ts mcpInfo: the server's info, then `error`, then `starting` while the first start has not ended, then
    /// `failedForGood` once nothing tries any more, or `startedWithoutTools` once a restart of these agents gives them the tools.
    pub fn info(&self) -> Value {
        let mut info = self.server.info();
        let running = info["running"] == json!(true);
        if let Value::Object(map) = &mut info {
            if let Some(error) = self.error.lock().clone() {
                map.insert("error".into(), json!(error));
            }
            if self.starting.load(Ordering::SeqCst) && !running {
                map.insert("starting".into(), json!(true));
            }
            if self.failed_for_good.load(Ordering::SeqCst) && !running {
                map.insert("failedForGood".into(), json!(true));
            }
            let without_tools = self.without_tools.lock();
            if running && !without_tools.is_empty() {
                map.insert("startedWithoutTools".into(), json!(*without_tools));
            }
        }
        info
    }

    /// [`note_tools`].
    fn note_tools(&self, cell: &str, are_missing: bool) {
        let mut without_tools = self.without_tools.lock();
        if are_missing {
            without_tools.insert(cell.to_string());
        } else {
            without_tools.remove(cell);
        }
    }

    fn push(ctx: &Arc<AppContext>, service: &Arc<Self>) {
        ctx.events.emit(Scope::Broadcast, "mcp:info", vec![service.info()]);
    }

    /// pushLater: at most one `mcp:info` push per 250 ms.
    fn push_later(ctx: &Arc<AppContext>, service: &Arc<Self>) {
        if service.push_pending.swap(true, Ordering::SeqCst) {
            return;
        }
        let (ctx, service) = (ctx.clone(), service.clone());
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_millis(250)).await;
            service.push_pending.store(false, Ordering::SeqCst);
            Self::push(&ctx, &service);
        });
    }

    /// index.ts startMcp: starts the server. After a failure the tries go on in the background with growing pauses
    /// ([`RETRY_PAUSES`]); another start or the stop ends them.
    async fn start(ctx: Arc<AppContext>, service: Arc<Self>) {
        let this = service.starts.fetch_add(1, Ordering::SeqCst) + 1;
        service.failed_for_good.store(false, Ordering::SeqCst);
        if !Self::try_start(&ctx, &service).await {
            tauri::async_runtime::spawn(Self::keep_trying(ctx, service, this));
        }
    }

    /// `mcp:retry`: one try now. The tries that go on in the background stay as they are, or a window that asks again and again
    /// would hold them at their first pauses for ever; without them they begin anew.
    async fn retry(ctx: Arc<AppContext>, service: Arc<Self>) {
        if service.server.url().is_some() {
            return;
        }
        let repairing = service.repairing.load(Ordering::SeqCst);
        if repairing != 0 && repairing == service.starts.load(Ordering::SeqCst) {
            Self::try_start(&ctx, &service).await;
        } else {
            Self::start(ctx, service).await;
        }
    }

    /// The tries after a failed one of the start `this`.
    async fn keep_trying(ctx: Arc<AppContext>, service: Arc<Self>, this: u64) {
        let moved_on = || service.starts.load(Ordering::SeqCst) != this;
        if moved_on() {
            return;
        }
        service.repairing.store(this, Ordering::SeqCst);
        let end = || service.repairing.compare_exchange(this, 0, Ordering::SeqCst, Ordering::SeqCst);
        for pause in RETRY_PAUSES {
            tokio::time::sleep(Duration::from_secs(pause)).await;
            // A try of the user may have started it meanwhile.
            if moved_on() || service.server.url().is_some() || Self::try_start(&ctx, &service).await {
                let _ = end();
                return;
            }
        }
        let _ = end();
        if !moved_on() {
            service.failed_for_good.store(true, Ordering::SeqCst);
            Self::push(&ctx, &service);
        }
    }

    /// One try, and the `mcp:info` about it. Whether the server runs.
    async fn try_start(ctx: &Arc<AppContext>, service: &Arc<Self>) -> bool {
        let started = service.server.start().await;
        let error = started.err().map(|e| e.to_string());
        if let Some(message) = &error {
            ctx.crash.warn(&format!("MCP server did not start: {message}"));
        }
        let runs = error.is_none();
        *service.error.lock() = error;
        service.starting.store(false, Ordering::SeqCst);
        Self::push(ctx, service);
        runs
    }
}

/// An agent cell starts with the tools, or without them because the server does not run; its end takes it from the list.
pub(crate) fn note_tools(cell: &str, are_missing: bool) {
    if let Some(service) = SERVICE.get() {
        service.note_tools(cell, are_missing);
    }
}

fn service(ctx: &Arc<AppContext>) -> Arc<McpService> {
    SERVICE
        .get_or_init(|| {
            let service = McpService::new(ctx);
            let (c, s) = (ctx.clone(), Arc::downgrade(&service));
            service.server.on_change(move || {
                if let Some(s) = s.upgrade() {
                    McpService::push_later(&c, &s);
                }
            });
            service
        })
        .clone()
}

/// The server's start after the window (index.ts: `startMcp().then(() => mark('mcp-started'))`); W7's startup runs it next
/// to the hook server and opens the cell services gate after both.
pub fn start(ctx: &Arc<AppContext>) -> futures::future::BoxFuture<'static, ()> {
    let (ctx, service) = (ctx.clone(), service(ctx));
    Box::pin(async move {
        McpService::start(ctx.clone(), service).await;
        ctx.mark("mcp-started");
    })
}

/// The quit path: every token, session, task and connection ends.
pub fn stop() {
    if let Some(service) = SERVICE.get() {
        service.starts.fetch_add(1, Ordering::SeqCst);
        service.server.stop();
    }
}

pub fn register(r: &mut RouterBuilder, ctx: &Arc<AppContext>) {
    crate::attended::start(ctx);
    crate::control::start(ctx);
    crate::browser::start(ctx);
    register_control(r, ctx);
    let s = service(ctx);
    // W7: a team cell that left the grids (closed or archived) loses its MCP token; waits and sessions of it end.
    let server = s.server.clone();
    ctx.cells.on_revoke("mcp", move |cell| server.revoke_cell(cell));
    crate::commands::automation::register(r, ctx, &s.automation);
    r.invoke("mcp:info", move |_| {
        let s = s.clone();
        async move { Ok(s.info()) }
    });
    register_app_tools(r, ctx, &service(ctx).bridge);

    let (c, s) = (ctx.clone(), service(ctx));
    r.invoke("mcp:retry", move |_| {
        let (c, s) = (c.clone(), s.clone());
        async move {
            McpService::retry(c, s.clone()).await;
            Ok(s.info())
        }
    });
}

/// 1.3.0: the control of programs: what Settings say about it, and the steps of an agent in a cell.
fn register_control(r: &mut RouterBuilder, ctx: &Arc<AppContext>) {
    fn channel<F>(r: &mut RouterBuilder, ctx: &Arc<AppContext>, name: &'static str, answer: F)
    where
        F: Fn(&AppContext, &str) -> Value + Copy + Send + Sync + 'static,
    {
        let weak = Arc::downgrade(ctx);
        r.invoke(name, move |call| {
            let ctx = weak.upgrade();
            async move {
                let run = call.arg(0).as_str().unwrap_or_default().to_string();
                let answer = move || ctx.map_or(Value::Null, |ctx| answer(&ctx, &run));
                tauri::async_runtime::spawn_blocking(answer).await.map_err(|e| call.fail(e.to_string()))
            }
        });
    }
    channel(r, ctx, "control:status", |ctx, _| crate::control::status(ctx));
    channel(r, ctx, "control:steps", |ctx, run| {
        json!(crate::control::of(ctx).map(|control| control.steps(run)).unwrap_or_default())
    });
}

/// 1.2.8: the main window's side of the app tools. Only the main window answers; a reload takes its readiness back (what it
/// was running fails at once) until its renderer says `mcp:app-ready` again.
fn register_app_tools(r: &mut RouterBuilder, ctx: &Arc<AppContext>, bridge: &Arc<crate::mcp_app::AppBridge>) {
    let b = Arc::downgrade(bridge);
    ctx.on_main_page_started(move || {
        if let Some(b) = b.upgrade() {
            b.window.set_ready(false);
        }
    });
    let b = bridge.clone();
    r.invoke("mcp:app-ready", move |call| {
        let b = b.clone();
        async move {
            if call.caller.is_main() {
                b.window_ready();
            }
            Ok(Value::Null)
        }
    });
    let b = bridge.clone();
    r.invoke("mcp:app-action:done", move |call| {
        let b = b.clone();
        async move { Ok(json!(call.caller.is_main() && b.window.answer(call.arg(0)))) }
    });
    let b = bridge.clone();
    r.invoke("mcp:confirm:answer", move |call| {
        let b = b.clone();
        async move {
            let id = call.arg(0).as_str().unwrap_or_default();
            Ok(json!(call.caller.is_main() && b.dialogs.answer_confirm(id, call.arg(1) == &Value::Bool(true))))
        }
    });
    let b = bridge.clone();
    r.invoke("mcp:secret:answer", move |call| {
        let b = b.clone();
        async move {
            let id = call.arg(0).as_str().unwrap_or_default();
            let answer = Some(call.arg(1).clone()).filter(|a| a.is_object());
            Ok(json!(call.caller.is_main() && b.dialogs.answer_secret(id, answer)))
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Instant;
    use unimux_core::crash_log::RollingLog;
    use unimux_core::dev_overrides::DevOverrides;
    use unimux_core::startup_timing::{StartupLog, StartupTimer};
    use unimux_mcp::Role;

    fn ctx(dir: &std::path::Path) -> Arc<AppContext> {
        AppContext::new(
            dir.to_path_buf(),
            DevOverrides::default(),
            Arc::new(RollingLog::crash_log(dir)),
            Arc::new(StartupTimer::new(Instant::now())),
            Arc::new(StartupLog::new(dir.join("startup.log"), "")),
            json!({"version": 1, "projects": []}),
        )
    }

    #[test]
    fn mcp_info_says_starting_until_the_first_start_ended_and_keeps_the_listen_error() {
        let dir = tempfile::tempdir().unwrap();
        let ctx = ctx(dir.path());
        let service = McpService::new(&ctx);
        assert_eq!(
            service.info(),
            json!({ "running": false, "configuredCellIds": [], "connectedCellIds": [], "starting": true })
        );
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        service.server.fail_next_listen("listen EACCES: permission denied 127.0.0.1");
        assert!(!rt.block_on(McpService::try_start(&ctx, &service)));
        assert_eq!(
            service.info(),
            json!({ "running": false, "configuredCellIds": [], "connectedCellIds": [],
                "error": "listen EACCES: permission denied 127.0.0.1" })
        );
        assert!(rt.block_on(McpService::try_start(&ctx, &service)));
        let info = service.info();
        assert_eq!(info["running"], true);
        assert!(info["url"].as_str().unwrap().starts_with("http://127.0.0.1:"));
        assert!(info.get("error").is_none() && info.get("starting").is_none());
        let keys: Vec<&String> = info.as_object().unwrap().keys().collect();
        assert_eq!(keys, ["running", "url", "configuredCellIds", "connectedCellIds"]);
        service.server.stop();
        ctx.saver.stop();
        assert!(
            std::fs::read_to_string(dir.path().join("crash.log")).unwrap().contains("MCP server did not start: listen EACCES")
        );
    }

    /// The seconds from the first failure to the end of the tries, or to the server.
    async fn repair(ctx: &Arc<AppContext>, service: &Arc<McpService>) -> u64 {
        let (this, begun) = (service.starts.load(Ordering::SeqCst), tokio::time::Instant::now());
        McpService::keep_trying(ctx.clone(), service.clone(), this).await;
        begun.elapsed().as_secs()
    }

    #[tokio::test(start_paused = true)]
    async fn a_server_that_did_not_start_tries_again_with_growing_pauses_and_then_waits_for_the_user() {
        let dir = tempfile::tempdir().unwrap();
        let ctx = ctx(dir.path());
        let service = McpService::new(&ctx);
        service.server.fail_next_listens("busy", RETRY_PAUSES.len() as u32);
        assert_eq!(repair(&ctx, &service).await, RETRY_PAUSES.iter().sum::<u64>());
        let info = service.info();
        assert_eq!((&info["failedForGood"], &info["error"], &info["running"]), (&json!(true), &json!("busy"), &json!(false)));
        assert!(RETRY_PAUSES.is_sorted() && RETRY_PAUSES.iter().all(|pause| *pause <= 60));

        // The user tries again: it is no longer given up, and it comes back by itself.
        service.server.fail_next_listens("busy", 3);
        McpService::start(ctx.clone(), service.clone()).await;
        let info = service.info();
        assert!(info.get("failedForGood").is_none() && info["error"] == "busy", "{info}");
        assert_eq!(repair(&ctx, &service).await, RETRY_PAUSES[..3].iter().sum::<u64>());
        let info = service.info();
        assert!(info["running"] == true && info.get("failedForGood").is_none() && info.get("error").is_none(), "{info}");
        // The tries that the start itself left in the background end.
        service.starts.fetch_add(1, Ordering::SeqCst);
        service.server.stop();
        ctx.saver.stop();
    }

    /// The windows ask for a new try every minute while the server is down.
    #[tokio::test(start_paused = true)]
    async fn a_window_that_keeps_asking_does_not_put_off_the_end_of_the_tries() {
        let dir = tempfile::tempdir().unwrap();
        let ctx = ctx(dir.path());
        let service = McpService::new(&ctx);
        service.starts.store(1, Ordering::SeqCst);
        service.server.fail_next_listens("busy", 100);
        let asking = async {
            for _ in 0..2 {
                tokio::time::sleep(Duration::from_secs(60)).await;
                McpService::retry(ctx.clone(), service.clone()).await;
            }
        };
        let (seconds, ()) = tokio::join!(repair(&ctx, &service), asking);
        assert_eq!((seconds, &service.info()["failedForGood"]), (RETRY_PAUSES.iter().sum::<u64>(), &json!(true)));
        // Given up, the next try of the user begins them anew.
        McpService::retry(ctx.clone(), service.clone()).await;
        assert!(service.info().get("failedForGood").is_none());
        // A try that works ends those in the background.
        service.starts.fetch_add(1, Ordering::SeqCst);
        service.server.fail_next_listens("busy", 100);
        let asking = async {
            tokio::time::sleep(Duration::from_secs(20)).await;
            service.server.fail_next_listens("busy", 0);
            McpService::retry(ctx.clone(), service.clone()).await;
        };
        let (seconds, ()) = tokio::join!(repair(&ctx, &service), asking);
        assert!(seconds <= 30 && service.info()["running"] == true, "{seconds}: {}", service.info());
        service.starts.fetch_add(1, Ordering::SeqCst);
        service.server.stop();
        ctx.saver.stop();
    }

    /// The server came back, but the agents that started without it do not know its tools.
    #[tokio::test]
    async fn the_agents_that_started_without_the_server_are_named_once_it_runs() {
        let dir = tempfile::tempdir().unwrap();
        let ctx = ctx(dir.path());
        let service = McpService::new(&ctx);
        for cell in ["a", "b", "c"] {
            service.note_tools(cell, true);
        }
        assert!(service.info().get("startedWithoutTools").is_none(), "a restart would not help yet");
        assert!(McpService::try_start(&ctx, &service).await);
        // One ended, or started again.
        service.note_tools("b", false);
        assert_eq!(service.info()["startedWithoutTools"], json!(["a", "c"]));
        for cell in ["a", "c"] {
            service.note_tools(cell, false);
        }
        assert!(service.info().get("startedWithoutTools").is_none());
        service.server.stop();
        ctx.saver.stop();
    }

    #[tokio::test(start_paused = true)]
    async fn a_new_start_and_the_end_of_the_app_stop_the_tries_of_an_earlier_start() {
        let dir = tempfile::tempdir().unwrap();
        let ctx = ctx(dir.path());
        let service = McpService::new(&ctx);
        service.server.fail_next_listens("busy", 1);
        let earlier = McpService::keep_trying(ctx.clone(), service.clone(), service.starts.load(Ordering::SeqCst));
        service.starts.fetch_add(1, Ordering::SeqCst);
        earlier.await;
        let info = service.info();
        assert!(info["running"] == false && info.get("error").is_none() && info.get("failedForGood").is_none(), "{info}");
        ctx.saver.stop();
    }

    #[test]
    fn the_tools_follow_the_app_state_and_run_the_automation_operations() {
        let (_dir, ctx, _router) = crate::cells::test_ctx(json!({ "version": 1,
                "projects": [{ "id": "p", "name": "Proj", "tabs": [{ "id": "g", "name": "Team", "cells": [
                    { "id": "lead", "name": "Lead", "profileId": "claude", "role": "coordinator" },
                    { "id": "plain", "profileId": "claude" }] }] }],
                "profiles": [{ "id": "claude", "name": "Claude", "cli": "claude" }],
                "settings": { "language": "de", "delegation": { "mode": "ask", "maxAgents": 3 } } }));
        let state = ctx.state.clone();
        let tools = McpTools::with_tr(crate::commands::automation::create(&ctx), translator(state.clone()));
        assert!(tools.instructions("lead").starts_with("Unimux: you are cell lead \"Lead\" (coordinator) in project Proj."));
        assert!(tools.instructions("lead").contains("Create agents only when the user asked to delegate"));
        // 1.2.8: a cell without a role is a member (app tools only), also for a user who had turned them off.
        assert!(tools.instructions("plain").contains("(member)"));
        // Without the app's actions (none here) a member has no app tools; its snippets are one of them.
        let names: Vec<Value> = tools.tools("plain").iter().map(|t| t["name"].clone()).collect();
        assert_eq!(names, [json!("get_context"), json!("help")]);
        state
            .change(
                |s| {
                    let mut s = s.clone();
                    s["settings"]["agentTools"] = json!(false);
                    Ok(s)
                },
                None,
                false,
            )
            .unwrap();
        assert!(tools.instructions("plain").contains("(member)"));
        assert_eq!(tools.tools("lead").len(), unimux_mcp::catalog::tools_for_role(Some(Role::Coordinator)).len());
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        let call = |name: &str, args: Value| {
            rt.block_on(tools.clone().call(name.into(), Some(args), unimux_mcp::host::plain_ctx("lead", false)))
        };
        let context = serde_json::to_string(&call("get_context", json!({})).unwrap()).unwrap();
        assert!(context.contains("lead") && context.contains("coordinator"), "{context}");
        assert_eq!(
            call("send_message", json!({ "toCellId": "lead", "text": "  " })),
            Err(unimux_mcp::CallError::Tool(
                "Invalid arguments - text: Too small: expected string to have >=1 characters".into()
            ))
        );
        assert_eq!(call("help", json!({ "topic": "tasks" })).unwrap()["topic"], "tasks");
        // The elicitation texts follow the app language (the saved one, German here).
        let tr = translator(state);
        assert_eq!(
            tr("Kilku agentów nazywa się „{name}”. Którego wybrać?", &[("name", "X".into())]),
            "Mehrere Agenten heißen „X“. Welcher ist gemeint?"
        );
        assert_eq!(tr("Zamknij siatkę i anuluj zadania", &[]), "Raster schließen und Aufgaben abbrechen");
    }
}
