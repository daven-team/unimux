//! H6: the guided CLI install (`install:options`, `install:start`, `install:cancel`, `install:current`, the `install:state`
//! event) and the auxiliary terminals that are not cells: the install window's `install:` terminal and the login windows'
//! `auth:` terminals (A4 spawns them through [`spawn_login_terminal`]).
//!
//! The renderer names a CLI and a method; nothing else (no command text, no paths, no environment) is ever forwarded. The typed
//! command comes from the allow-list of `unimux_agents::install::shared`.

use std::path::Path;
use std::sync::{Arc, Weak};

use futures::FutureExt;
use futures::future::BoxFuture;
use parking_lot::Mutex;
use serde_json::Value;
use unimux_agents::cli::status::{CliId, CliStatus, CliStatusMap, Env, InstallMethod, Os, clean_env};
use unimux_agents::cli::system::{kill_process_tree, process_env, run_program};
use unimux_agents::cli::{CliDetector, ExecRequest, ExecResult, GetOptions};
use unimux_agents::install::manager::start_result_json;
use unimux_agents::install::{InstallDeps, InstallManager, InstallPty, InstallState, InstallTimings, PtyEvent};
use unimux_agents::launch::{Shell, command_line};
use unimux_chat::RestartWhy;
use unimux_core::features::FeatureId;
use unimux_ipc::RouterBuilder;
use unimux_providers::{ProviderDescriptor, ProviderId};
use unimux_pty::manager::SpawnRequest;
use unimux_pty::service::HostEvent;
use unimux_pty::shell::{Launch, Platform, ShellKind, resolve_shell};

use crate::commands::pty::{AUTH_PTY_PREFIX, INSTALL_PTY_PREFIX, host, service};
use crate::context::AppContext;

/// Size of the install and login terminals (index.ts: `cols: 100, rows: 28`).
const AUX_COLS: u16 = 100;
const AUX_ROWS: u16 = 28;

/// settings.shell of the live state (`state.settings.shell`).
fn settings_shell(ctx: &AppContext) -> Option<String> {
    ctx.state.get().get("settings").and_then(|s| s.get("shell")).and_then(Value::as_str).map(str::to_string)
}

/// The shell kind a terminal runs: settings.shell, else the platform default of src/shared/state.ts.
fn shell_kind(shell: Option<&str>) -> ShellKind {
    shell.and_then(ShellKind::parse).unwrap_or(if cfg!(windows) { ShellKind::Powershell } else { ShellKind::Zsh })
}

/// A terminal that is not a cell, in the home folder, typed `command` once the shell is up.
fn aux_request(id: &str, command: String, env: Env, shell: Option<&str>) -> SpawnRequest {
    let mut req = SpawnRequest::new(id, unimux_core::home::home_dir(), shell_kind(shell));
    req.cols = AUX_COLS;
    req.rows = AUX_ROWS;
    req.env = env;
    req.command = Some(command);
    req
}

/// The login window's terminal (index.ts `login.spawnPty`): the CLI runs from where it was detected (an install made after the
/// app started is not on the app's own PATH yet); `extra` (the login's own variables) goes on top. Only `auth:` ids.
#[allow(dead_code, reason = "the login managers (A4) spawn their terminals here")]
pub async fn spawn_login_terminal(ctx: &Arc<AppContext>, id: &str, command: &str, extra: &[(String, String)]) -> bool {
    if !id.starts_with(AUTH_PTY_PREFIX) {
        return false;
    }
    let cli = if command.starts_with("codex") { CliId::Codex } else { CliId::Claude };
    let detector = super::cli_detector(ctx);
    let mut env = detector.apply_env(clean_env(&process_env()), Some(cli)).await;
    for (k, v) in extra {
        match env.iter_mut().find(|(n, _)| n == k) {
            Some(slot) => slot.1 = v.clone(),
            None => env.push((k.clone(), v.clone())),
        }
    }
    let shell = settings_shell(ctx);
    service().spawn(aux_request(id, command.to_string(), env, shell.as_deref()), false)
}

/// The program of a provider sign-in terminal: `argv` in a shell that ends with it, so the terminal's exit code is the
/// command's. The user's PowerShell profile is read only for a bare name (it may be an alias of the profile); a POSIX login
/// shell always brings the PATH a CLI needs.
fn command_launch(argv: &[String], kind: ShellKind, env: &Env) -> Launch {
    let windows = cfg!(windows);
    let kind = if windows && kind != ShellKind::Pwsh { ShellKind::Powershell } else { kind };
    let mut launch = resolve_shell(kind, env, Platform::current());
    let line = command_line(argv, Shell::parse(kind.as_str()).unwrap_or_default());
    if windows {
        if argv.first().is_some_and(|program| Path::new(program).is_absolute()) {
            launch.args.push("-NoProfile".into());
        }
        // A program that never ran leaves no exit code: `$?` tells then.
        launch.args.push("-Command".into());
        launch.args.push(format!(
            "$global:LASTEXITCODE = $null; {line}; $ok = $?; if ($LASTEXITCODE -is [int]) {{ exit $LASTEXITCODE }}; exit [int](-not $ok)"
        ));
    } else {
        launch.args = vec!["-ilc".into(), line];
    }
    launch
}

/// The terminal of a provider's sign-in: `argv` with `env` (complete) in the home folder. Only `auth:` ids. The terminal ends
/// with the command; its exit goes to the `auth:` handlers of the pty host.
pub fn spawn_provider_terminal(ctx: &Arc<AppContext>, id: &str, argv: &[String], env: Env) -> bool {
    if !id.starts_with(AUTH_PTY_PREFIX) || argv.is_empty() || service().is_fatal() {
        return false;
    }
    let shell = settings_shell(ctx);
    let launch = command_launch(argv, shell_kind(shell.as_deref()), &env);
    let mut req = aux_request(id, String::new(), env, shell.as_deref());
    req.command = None;
    req.launch = Some(launch);
    service().spawn(req, false)
}

/// Kills a login terminal (`login.killPty`).
pub fn kill_login_terminal(id: &str) {
    if id.starts_with(AUTH_PTY_PREFIX) {
        service().kill(id);
    }
}

/// The app's side of the install manager: the detector, the pty service, `install:state` to the main window.
struct AppInstallDeps {
    ctx: Weak<AppContext>,
    detector: Arc<CliDetector>,
    command_override: Option<String>,
}

impl InstallDeps for AppInstallDeps {
    fn os(&self) -> Os {
        Os::current()
    }
    fn home(&self) -> String {
        unimux_core::home::home_dir().to_string_lossy().into_owned()
    }
    fn shell(&self) -> Option<String> {
        self.ctx.upgrade().and_then(|c| settings_shell(&c))
    }
    fn env(&self) -> Env {
        process_env()
    }
    fn now(&self) -> i64 {
        unimux_core::time::now_ms()
    }
    fn exec(&self, request: ExecRequest) -> BoxFuture<'static, ExecResult> {
        run_program(request).boxed()
    }
    fn provider(&self, id: &ProviderId) -> Option<ProviderDescriptor> {
        let ctx = self.ctx.upgrade()?;
        crate::providers::installable(&ctx.state.get(), id.as_str(), ctx.features.on(FeatureId::Providers))
    }
    fn detect(&self, id: &ProviderId) -> BoxFuture<'static, CliStatus> {
        let (d, id) = (self.detector.clone(), id.clone());
        async move { d.get_provider(&id, GetOptions { wait_ms: 0, force: true }).await }.boxed()
    }
    fn recheck(&self, id: &ProviderId) -> BoxFuture<'static, CliStatusMap> {
        let (d, id) = (self.detector.clone(), id.clone());
        let ctx = self.ctx.upgrade();
        let service = ctx.as_ref().and_then(|c| c.providers.get()).cloned();
        let siblings = service.as_ref().map_or_else(Vec::new, |s| s.program_siblings(&id));
        async move {
            d.recheck_provider(Some(&id)).await;
            // OpenCode and its endpoints are one program: their rows show the new version too. The PATH just read is reused.
            let fresh = GetOptions { wait_ms: 0, force: true };
            futures::future::join_all(siblings.iter().map(|other| d.get_provider(other, fresh))).await;
            if let Some(service) = service {
                // The agents that run have the old program; new ones would join a process they share.
                drop(service.restart_sessions(&[siblings, vec![id]].concat(), RestartWhy::Program));
            }
            d.snapshot()
        }
        .boxed()
    }
    fn apply_env(&self, env: Env, id: Option<&ProviderId>) -> BoxFuture<'static, Env> {
        let (d, id) = (self.detector.clone(), id.cloned());
        async move { d.apply_env_for(env, id.as_ref()).await }.boxed()
    }
    fn spawn_pty(&self, spec: InstallPty) -> Result<(), String> {
        let ctx = self.ctx.upgrade().ok_or("the app is closing")?;
        if service().is_fatal() {
            return Err("terminals are not running".into());
        }
        let shell = settings_shell(&ctx);
        if service().spawn(aux_request(&spec.id, spec.command, spec.env, shell.as_deref()), true) {
            Ok(())
        } else {
            Err("the terminal could not start".into())
        }
    }
    fn kill_pty(&self, id: &str) {
        service().kill(id);
    }
    fn kill_tree(&self, pid: u32) {
        kill_process_tree(pid);
    }
    fn emit(&self, state: &InstallState) {
        if let Some(ctx) = self.ctx.upgrade() {
            ctx.events.send("install:state", vec![state.to_json()]);
        }
    }
    fn command_override(&self, _id: &ProviderId, _method: InstallMethod) -> Option<String> {
        self.command_override.clone()
    }
}

/// The install manager of the newest registered context (index.ts `install`).
static INSTALL: Mutex<Option<Arc<InstallManager>>> = Mutex::new(None);

/// The app's install manager, if registered.
#[allow(dead_code, reason = "update:busy (U1) and the quit question ask whether an install runs")]
pub fn install_manager() -> Option<Arc<InstallManager>> {
    INSTALL.lock().clone()
}

/// Before the running install is disposed: the queue of "update all" must not start the next one.
fn stop_updates(ctx: &Weak<AppContext>) {
    if let Some(service) = ctx.upgrade().as_ref().and_then(|c| c.providers.get()) {
        service.stop_updates();
    }
}

/// A pty service event as the manager reads it.
fn pty_event(event: &HostEvent) -> Option<PtyEvent<'_>> {
    Some(match event {
        HostEvent::Spawned { id, pid } => PtyEvent::Spawned { id, pid: *pid },
        HostEvent::SpawnError { id, .. } => PtyEvent::SpawnError { id },
        HostEvent::Tap { id, data } => PtyEvent::Tap { id, data },
        HostEvent::Interrupt { id } => PtyEvent::Interrupt { id },
        HostEvent::Exit { id, code } => PtyEvent::Exit { id, code: *code },
        _ => return None,
    })
}

pub fn register(r: &mut RouterBuilder, ctx: &Arc<AppContext>) {
    let detector = super::cli_detector(ctx);
    let deps = AppInstallDeps {
        ctx: Arc::downgrade(ctx),
        detector,
        // Check builds only (DevOverrides is empty in a release build): a harmless local script instead of the vendor installer.
        command_override: ctx.overrides.install_command_override.clone().filter(|c| !c.is_empty()),
    };
    let rt = tauri::async_runtime::handle().inner().clone();
    let manager = InstallManager::new(Arc::new(deps), InstallTimings::default(), rt);
    if let Some(old) = INSTALL.lock().replace(manager.clone()) {
        old.dispose();
    }

    // The install window's terminal is not a cell: its events go to the manager only (a handler of an older context answers
    // false, so the newest one sees them too).
    let weak = Arc::downgrade(&manager);
    host().on_prefix(INSTALL_PTY_PREFIX, move |event| {
        let Some(m) = weak.upgrade() else { return false };
        pty_event(event).is_some_and(|e| m.on_host_event(e))
    });
    // The pty service crashed: the running install failed.
    let weak = Arc::downgrade(&manager);
    host().on_crashed("install", move || {
        if let Some(m) = weak.upgrade() {
            m.fail_active();
        }
    });
    // The install window lives in the main window's page: a reload, a crash or a closed window must not leave an invisible
    // install running.
    let (weak, c) = (Arc::downgrade(&manager), Arc::downgrade(ctx));
    ctx.lifecycle.on_page_gone(move |label| {
        if label == crate::windows::MAIN
            && let Some(m) = weak.upgrade()
        {
            stop_updates(&c);
            m.dispose();
        }
    });
    let (weak, c) = (Arc::downgrade(&manager), Arc::downgrade(ctx));
    ctx.lifecycle.wind_down.register(
        crate::lifecycle::wind_down::phase::STOP_SERVICES,
        "install dispose",
        std::time::Duration::from_secs(1),
        move || async move {
            stop_updates(&c);
            if let Some(m) = weak.upgrade() {
                m.dispose();
            }
        },
    );

    // ipcMain.handle('install:options'): only a known provider is answered, `{error}` when it is turned off.
    let m = manager.clone();
    r.invoke("install:options", move |call| {
        let m = m.clone();
        async move { Ok(m.options(call.arg(0)).await.unwrap_or(Value::Null)) }
    });

    // guardedHandle('install:start'): only `cli` and `method` of an object are read.
    let m = manager.clone();
    r.invoke("install:start", move |call| {
        let m = m.clone();
        async move {
            // The manager reads `cli` and `method` of an object and nothing else; anything that is not an object is invalid.
            Ok(start_result_json(&m.start(call.arg(0)).await))
        }
    });

    // guardedOn('install:cancel'): only with a string id.
    let m = manager.clone();
    r.send("install:cancel", move |call| {
        let m = m.clone();
        async move { m.cancel_request(call.arg(0)) }
    });

    // ipcMain.handle('install:current'): the running install, so a window opened later attaches to it.
    let m = manager;
    r.invoke("install:current", move |_call| {
        let m = m.clone();
        async move { Ok(m.active().map_or(Value::Null, |a| a.to_json())) }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The exit code of the command is the one of its terminal (run here without a terminal).
    #[test]
    fn a_sign_in_terminal_ends_with_the_exit_code_of_its_command() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().join("a (b)");
        std::fs::create_dir(&folder).unwrap();
        let script = folder.join(if cfg!(windows) { "cli.cmd" } else { "cli" });
        std::fs::write(&script, if cfg!(windows) { "@exit /b %1\r\n" } else { "#!/bin/sh\nexit $1\n" }).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt as _;
            std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        let run = |program: &str, code: &str| {
            let launch = command_launch(&[program.to_string(), code.to_string()], ShellKind::Cmd, &process_env());
            let args = launch.args.iter().map(Into::into).collect();
            let options = unimux_exec::ExecOptions { timeout: std::time::Duration::from_secs(60), ..Default::default() };
            unimux_exec::run(&unimux_exec::Program::Args { program: launch.file.into(), args }, &options).unwrap().code
        };
        let script = script.to_string_lossy();
        assert_eq!([run(&script, "0"), run(&script, "7")], [Some(0), Some(7)]);
        assert_ne!(run("unimux-no-such-program", "0"), Some(0));
    }
}
