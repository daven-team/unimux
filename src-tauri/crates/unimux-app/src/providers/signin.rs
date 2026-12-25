//! Sign-in and sign-out of the providers beyond Claude and Codex (those two have their account windows).
//!
//! A sign-in runs in an `auth:<provider>:<session>` terminal, or without a window through ACP ([`AcpSignIn`], which Agent mode
//! registers). It counts as done only when the provider's own status command says so, or, without one (or when the user was
//! signed in already and signs in again), when the command ended with exit code 0; files that appear say nothing. After 10 minutes it is over. An API key is no session: the page saves it
//! in the vault. Nothing here logs what a CLI printed.

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use futures::FutureExt;
use futures::future::BoxFuture;
use parking_lot::Mutex;
use serde_json::{Value, json};
use tokio::sync::oneshot;
use tokio::task::AbortHandle;
use unimux_agents::cli::status::{CliSource, CliState, CliStatus, Env, clean_env, get_env, resolve_exec_file};
use unimux_agents::cli::system::{process_env, run_program};
use unimux_agents::cli::{CLI_WAIT_MS, ExecRequest, ExecResult, GetOptions, Os};
use unimux_core::atomic_write::{AtomicWriteOptions, atomic_write};
use unimux_providers::status::parse_probe;
use unimux_providers::{ProviderDescriptor, ProviderId, SignInMethod};

use super::{ProviderService, installable, is_claude_or_codex, set_env};
use crate::commands::agents::install::{kill_login_terminal, spawn_sign_in_terminal};
use crate::commands::pty::AUTH_PTY_PREFIX;
use crate::context::AppContext;

/// How often the status command runs while a sign-in waits.
const POLL: Duration = Duration::from_secs(5);
/// A sign-in without success is over after this time.
const LIMIT: Duration = Duration::from_secs(10 * 60);
const PROBE_TIMEOUT_MS: u64 = 10_000;
const SIGN_OUT_TIMEOUT_MS: u64 = 30_000;

/// The ACP side of a sign-in: plan 05 (Agent mode) registers it with [`ProviderService::set_acp_sign_in`].
pub trait AcpSignIn: Send + Sync {
    /// Runs ACP `authenticate` with `method_id` for the provider; reports `browserOpened` through `on_phase`.
    fn authenticate(
        &self,
        provider: &ProviderId,
        method_id: &str,
        on_phase: Box<dyn Fn(&str) + Send + Sync>,
    ) -> BoxFuture<'static, Result<(), String>>;
    /// Whether an ACP session can start without signing in (used as the status probe of ACP-only providers).
    fn check(&self, provider: &ProviderId) -> BoxFuture<'static, Option<bool>>;
}

// ── one session ──────────────────────────────────────────────────────────────

/// The state of one sign-in: `running` (ACP: also `browserOpened`) until it is `done`, `failed` or `timeout`. Pure (the times
/// are milliseconds).
struct SignInSession {
    id: String,
    provider: String,
    has_probe: bool,
    /// The first answer of the status command. True: the user signs in again, so its "signed in" may mean the old account
    /// (or a stored key) and does not end this sign-in; the exit code does.
    before: Option<bool>,
    started_at: i64,
    phase: &'static str,
}

impl SignInSession {
    fn new(id: &str, provider: &str, has_probe: bool, now: i64) -> Self {
        Self { id: id.to_string(), provider: provider.to_string(), has_probe, before: None, started_at: now, phase: "running" }
    }

    fn phase(&self) -> &'static str {
        self.phase
    }

    /// The `providers:signin` event (contract `ProviderSignInState`).
    fn event(&self, message: Option<&str>) -> Value {
        let mut state = json!({ "sessionId": self.id, "provider": self.provider, "phase": self.phase() });
        if let Some(message) = message {
            state["message"] = Value::from(message);
        }
        state
    }

    /// The new phase, when this look changes it. `probe`: what the status command says now; `exit`: the exit code of the
    /// ended command. An ended command decides at once: nothing more will happen.
    fn on_tick(&mut self, now: i64, probe: Option<bool>, exit: Option<i64>) -> Option<&'static str> {
        if self.phase != "running" {
            return None;
        }
        let probe = probe.filter(|_| self.has_probe);
        self.before = self.before.or(probe);
        let signed_in_now = probe == Some(true) && self.before == Some(false);
        let exited_well = exit == Some(0) && probe != Some(false);
        self.phase = if signed_in_now || exited_well {
            "done"
        } else if exit.is_some() {
            "failed"
        } else if now - self.started_at >= LIMIT.as_millis() as i64 {
            "timeout"
        } else {
            return None;
        };
        Some(self.phase)
    }
}

type Probe = Box<dyn Fn() -> BoxFuture<'static, Option<bool>> + Send + Sync>;

/// Follows a sign-in command to its end: asks `on_tick` ([`SignInSession::on_tick`]) every 5 s and when the command ended
/// (`exited`: its exit code).
async fn follow(
    mut exited: oneshot::Receiver<i64>,
    probe: Option<Probe>,
    mut on_tick: impl FnMut(i64, Option<bool>, Option<i64>) -> Option<&'static str>,
) -> &'static str {
    let start = tokio::time::Instant::now();
    let mut ticks = tokio::time::interval_at(start + POLL, POLL);
    ticks.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        let exit = tokio::select! {
            _ = ticks.tick() => None,
            code = &mut exited => Some(code.unwrap_or(-1)),
        };
        let probed = match &probe {
            Some(probe) => probe().await,
            None => None,
        };
        if let Some(end) = on_tick(start.elapsed().as_millis() as i64, probed, exit) {
            return end;
        }
    }
}

/// How a sign-in method runs.
#[derive(Debug, Clone, PartialEq, Eq)]
enum Route {
    Terminal { argv: Vec<String>, env: Vec<(String, String)> },
    Acp(String),
}

/// The way of method `method_index` of the provider, else the error of the answer: `accounts` (the account windows of Claude
/// and Codex), `apiKey` (the page saves the key), `unavailable` (no ACP yet), `unsupported` and `invalid`.
fn route(d: &ProviderDescriptor, method_index: usize, acp_hook_registered: bool) -> Result<Route, &'static str> {
    match d.sign_in.get(method_index).ok_or("invalid")? {
        SignInMethod::CliCommand { argv, env, .. } => {
            Ok(Route::Terminal { argv: argv.clone(), env: env.iter().map(|p| (p.name.clone(), p.value.clone())).collect() })
        }
        SignInMethod::Terminal { argv, .. } => Ok(Route::Terminal { argv: argv.clone(), env: Vec::new() }),
        SignInMethod::AcpAuthenticate { method_id } if acp_hook_registered => Ok(Route::Acp(method_id.clone())),
        SignInMethod::AcpAuthenticate { .. } => Err("unavailable"),
        SignInMethod::ApiKey { .. } => Err("apiKey"),
        SignInMethod::External { .. } if is_claude_or_codex(&d.id) => Err("accounts"),
        SignInMethod::External { .. } => Err("unsupported"),
    }
}

/// The program of a sign-in terminal: the file the detector found when the command names the provider's own program (`binary`).
/// One that only the user's PowerShell profile knows keeps its name.
pub(crate) fn terminal_program(binary: &str, status: &CliStatus, name: &str, os: Os) -> String {
    let by_profile = os.is_windows() && status.source == Some(CliSource::Shell);
    let found = status.path.as_ref().filter(|_| status.state == CliState::Found && name == binary && !by_profile);
    found.cloned().unwrap_or_else(|| name.to_string())
}

/// A provider's command (fixed words of the registry) without a window; Windows runs it through cmd.exe like the detector.
fn cli_request(status: &CliStatus, argv: &[String], env: Env, timeout_ms: u64, os: Os) -> Option<ExecRequest> {
    let (name, args) = argv.split_first()?;
    let file = resolve_exec_file(name, Some(status), os);
    if !os.is_windows() {
        return Some(ExecRequest { file, args: args.to_vec(), timeout_ms, env, verbatim: false });
    }
    let comspec = get_env(&env, "ComSpec", os).filter(|c| !c.is_empty()).unwrap_or("cmd.exe").to_string();
    let args = vec!["/d".into(), "/s".into(), "/c".into(), format!("\"{file} {}\"", args.join(" "))];
    Some(ExecRequest { file: comspec, args, timeout_ms, env, verbatim: true })
}

// ── the sessions of the app ──────────────────────────────────────────────────

struct Active {
    session: SignInSession,
    /// The sign-in terminal; None for ACP.
    pty: Option<String>,
    exited: Option<oneshot::Sender<i64>>,
    task: Option<AbortHandle>,
}

/// Who is signed in, kept in `<data>/providers` over a restart: `{ "version": 1, "signedIn": ["<id>"] }`. Who is signed out
/// is not: the user may sign in outside of unimux, and most programs have no command that tells. A file with `version > 1` is
/// read but never written.
const KNOWN_FILE: &str = "signins.json";

/// Provider id -> signed in.
struct Known {
    path: PathBuf,
    read_only: bool,
    signed_in: BTreeMap<String, bool>,
}

impl Known {
    fn load(path: PathBuf) -> Self {
        let json = std::fs::read_to_string(&path).ok().and_then(|text| serde_json::from_str::<Value>(&text).ok());
        let version = json.as_ref().and_then(|j| j.get("version")).and_then(Value::as_u64).unwrap_or(0);
        let entries = json.as_ref().filter(|_| version > 0).and_then(|j| j.get("signedIn")).and_then(Value::as_array);
        let signed_in = entries.into_iter().flatten().filter_map(|id| Some((id.as_str()?.to_string(), true))).collect();
        Self { path, read_only: version > 1, signed_in }
    }

    /// A failed write keeps the answers for this run only.
    fn save(&self) {
        if self.read_only {
            return;
        }
        let ids: Vec<&String> = self.signed_in.iter().filter(|(_, signed_in)| **signed_in).map(|(id, _)| id).collect();
        let body = json!({ "version": 1, "signedIn": ids });
        let result = self.path.parent().map_or(Ok(()), std::fs::create_dir_all).and_then(|()| {
            let text = serde_json::to_string_pretty(&body).map_err(std::io::Error::other)?;
            atomic_write(&self.path, text.as_bytes(), &AtomicWriteOptions::default())
        });
        if let Err(e) = result {
            eprintln!("provider sign-ins: not saved: {e}");
        }
    }
}

/// The sign-ins that run (by session id) and who is known to be signed in.
pub struct SignIns {
    active: Mutex<BTreeMap<String, Active>>,
    known: Mutex<Known>,
    acp: Mutex<Option<Arc<dyn AcpSignIn>>>,
}

impl SignIns {
    /// `dir` is `<data>/providers`.
    pub(super) fn new(dir: &Path) -> Self {
        Self { active: Mutex::default(), known: Mutex::new(Known::load(dir.join(KNOWN_FILE))), acp: Mutex::default() }
    }

    /// Provider id -> signed in, as the last sign-in, sign-out or status command said.
    pub(super) fn known(&self) -> BTreeMap<String, bool> {
        self.known.lock().signed_in.clone()
    }

    pub(super) fn remember(&self, provider: &str, signed_in: bool) {
        let mut known = self.known.lock();
        if known.signed_in.insert(provider.to_string(), signed_in) != Some(signed_in) {
            known.save();
        }
    }

    /// Drops what is known of the providers `is_gone` names.
    pub(super) fn forget(&self, is_gone: impl Fn(&str) -> bool) {
        let mut known = self.known.lock();
        let before = known.signed_in.len();
        known.signed_in.retain(|id, _| !is_gone(id));
        if known.signed_in.len() != before {
            known.save();
        }
    }

    /// The providers a sign-in runs for.
    pub(super) fn providers(&self) -> BTreeSet<String> {
        self.active.lock().values().map(|a| a.session.provider.clone()).collect()
    }

    fn hook(&self) -> Option<Arc<dyn AcpSignIn>> {
        self.acp.lock().clone()
    }

    /// [`SignInSession::on_tick`] of a session; one that is gone has failed.
    fn on_tick(&self, session: &str, now: i64, probe: Option<bool>, exit: Option<i64>) -> Option<&'static str> {
        self.active.lock().get_mut(session).map_or(Some("failed"), |a| a.session.on_tick(now, probe, exit))
    }

    /// Ends the bookkeeping of a session; who gets it reports its end (nobody twice). Its terminal goes with it.
    fn take(&self, session: &str) -> Option<Active> {
        let active = self.active.lock().remove(session)?;
        if let Some(pty) = &active.pty {
            kill_login_terminal(pty);
        }
        Some(active)
    }
}

/// A sign-in that started.
#[derive(Debug, PartialEq, Eq)]
pub struct SignInStarted {
    pub session_id: String,
    /// None: it runs without a terminal.
    pub pty_id: Option<String>,
}

/// The answer of `providers:signIn`.
pub fn sign_in_json(result: &Result<SignInStarted, &'static str>) -> Value {
    match result {
        Ok(SignInStarted { session_id, pty_id: Some(pty) }) => json!({ "ok": true, "sessionId": session_id, "ptyId": pty }),
        Ok(SignInStarted { session_id, pty_id: None }) => json!({ "ok": true, "sessionId": session_id, "headless": true }),
        Err(error) => json!({ "ok": false, "error": error }),
    }
}

impl ProviderService {
    /// Agent mode's ACP client signs providers in from now on.
    pub fn set_acp_sign_in(&self, hook: Arc<dyn AcpSignIn>) {
        *self.sign_ins.acp.lock() = Some(hook);
    }

    /// Whether a provider sign-in runs (an app update waits for it).
    pub fn signing_in(&self) -> bool {
        !self.sign_ins.active.lock().is_empty()
    }

    fn emit_sign_in(&self, event: Value) {
        self.events.send("providers:signin", vec![event]);
    }

    /// Starts sign-in method `method_index` of the provider; an earlier sign-in of it ends.
    pub async fn sign_in(
        self: &Arc<Self>,
        ctx: &Arc<AppContext>,
        id: &str,
        method_index: usize,
    ) -> Result<SignInStarted, &'static str> {
        let d = installable(&self.state.get(), id, self.providers_on).ok_or("unavailable")?;
        let provider = ProviderId::new(id).ok_or("unavailable")?;
        // An endpoint signs in with its own key, never with the accounts of OpenCode.
        if id.starts_with("endpoint-") {
            return Err("unsupported");
        }
        let hook = self.sign_ins.hook();
        let route = route(&d, method_index, hook.is_some())?;
        let session = uuid::Uuid::new_v4().to_string();
        match (route, hook) {
            (Route::Terminal { mut argv, env: extra }, _) => {
                let status = self.detector.get_provider(&provider, GetOptions { wait_ms: CLI_WAIT_MS, force: false }).await;
                if status.state == CliState::Missing {
                    return Err("notInstalled");
                }
                let mut env = self.cli_env(&provider).await;
                for (name, value) in extra {
                    set_env(&mut env, name, value);
                }
                if let Some(program) = argv.first_mut() {
                    *program = terminal_program(&d.binary, &status, program, Os::current());
                }
                let pty = format!("{AUTH_PTY_PREFIX}{id}:{session}");
                let (exited, on_exit) = oneshot::channel();
                let mut state = SignInSession::new(&session, id, d.status_probe.is_some(), 0);
                if d.status_probe.is_some() {
                    // Asked before the command starts: later nobody can tell an old sign-in from the new one.
                    state.on_tick(0, self.check_sign_in(&provider).await, None);
                }
                self.begin(state, Some(&pty), Some(exited));
                if !spawn_sign_in_terminal(&ctx.state, &pty, &argv, env) {
                    self.end(&session, "failed", None);
                    return Err("spawn");
                }
                let probe = d.status_probe.is_some().then(|| {
                    let (me, provider) = (self.clone(), provider.clone());
                    Box::new(move || {
                        let (me, provider) = (me.clone(), provider.clone());
                        async move { me.check_sign_in(&provider).await }.boxed()
                    }) as Probe
                });
                let (me, own) = (self.clone(), session.clone());
                self.run(&session, async move {
                    let on_tick = |now, probe, exit| me.sign_ins.on_tick(&own, now, probe, exit);
                    (follow(on_exit, probe, on_tick).await, None)
                });
                Ok(SignInStarted { session_id: session, pty_id: Some(pty) })
            }
            (Route::Acp(method), Some(hook)) => {
                self.begin(SignInSession::new(&session, id, false, 0), None, None);
                let (me, own) = (Arc::downgrade(self), session.clone());
                let on_phase = Box::new(move |phase: &str| {
                    if phase == "browserOpened"
                        && let Some(me) = me.upgrade()
                    {
                        me.browser_opened(&own);
                    }
                });
                let work = hook.authenticate(&provider, &method, on_phase);
                self.run(&session, async move {
                    match tokio::time::timeout(LIMIT, work).await {
                        Ok(Ok(())) => ("done", None),
                        Ok(Err(message)) => ("failed", Some(message)),
                        Err(_) => ("timeout", None),
                    }
                });
                Ok(SignInStarted { session_id: session, pty_id: None })
            }
            (Route::Acp(_), None) => Err("unavailable"),
        }
    }

    fn begin(&self, session: SignInSession, pty: Option<&str>, exited: Option<oneshot::Sender<i64>>) {
        self.cancel_sign_ins(Some(&session.provider));
        let event = session.event(None);
        let active = Active { pty: pty.map(str::to_string), exited, task: None, session };
        self.sign_ins.active.lock().insert(active.session.id.clone(), active);
        self.emit_sign_in(event);
    }

    fn browser_opened(&self, session: &str) {
        let event = self.sign_ins.active.lock().get_mut(session).map(|a| {
            a.session.phase = "browserOpened";
            a.session.event(None)
        });
        if let Some(event) = event {
            self.emit_sign_in(event);
        }
    }

    /// Runs the session's work in the background; its result ends the session.
    fn run(self: &Arc<Self>, session: &str, work: impl Future<Output = (&'static str, Option<String>)> + Send + 'static) {
        let (me, id) = (self.clone(), session.to_string());
        let task = tauri::async_runtime::handle().inner().spawn(async move {
            let (phase, message) = work.await;
            me.end(&id, phase, message.as_deref());
        });
        match self.sign_ins.active.lock().get_mut(session) {
            Some(active) => active.task = Some(task.abort_handle()),
            // Cancelled meanwhile (or already over: aborting an ended task does nothing).
            None => task.abort(),
        }
    }

    fn end(&self, session: &str, phase: &'static str, message: Option<&str>) {
        let Some(mut active) = self.sign_ins.take(session) else { return };
        active.session.phase = phase;
        if phase == "done" {
            self.sign_ins.remember(&active.session.provider, true);
            self.sign_in_changed(&active.session.provider);
        }
        self.emit_sign_in(active.session.event(message));
    }

    /// Ends a sign-in without success; an unknown (ended) session is ignored.
    pub fn cancel_sign_in(&self, session: &str) {
        let Some(mut active) = self.sign_ins.take(session) else { return };
        active.session.phase = "failed";
        if let Some(task) = active.task {
            task.abort();
        }
        self.emit_sign_in(active.session.event(Some("cancelled")));
    }

    /// Ends every sign-in (of one provider): the page is gone, the terminals crashed, the app quits.
    pub fn cancel_sign_ins(&self, provider: Option<&str>) {
        let sessions: Vec<String> = {
            let active = self.sign_ins.active.lock();
            active.iter().filter(|(_, a)| provider.is_none_or(|p| p == a.session.provider)).map(|(id, _)| id.clone()).collect()
        };
        for session in sessions {
            self.cancel_sign_in(&session);
        }
    }

    /// An `auth:` terminal ended by itself (or never started: `-1`). False when it is not the one of a provider sign-in.
    pub fn sign_in_exited(&self, pty: &str, code: i64) -> bool {
        let mut active = self.sign_ins.active.lock();
        let Some(session) = active.values_mut().find(|a| a.pty.as_deref() == Some(pty)) else { return false };
        if let Some(exited) = session.exited.take() {
            let _ = exited.send(code);
        }
        true
    }

    /// Asks the provider whether the user is signed in (its status command; ACP for a provider that has nothing else) and
    /// remembers the answer. None: it does not tell.
    pub async fn check_sign_in(self: &Arc<Self>, id: &ProviderId) -> Option<bool> {
        let d = self.descriptor(id.as_str())?;
        let answer = if let Some(probe) = &d.status_probe {
            let result = self.run_cli(id, &probe.argv, PROBE_TIMEOUT_MS).await?;
            if result.timed_out { None } else { parse_probe(probe.parse, result.ok, &result.stdout) }
        } else if d.sign_in.iter().all(|m| matches!(m, SignInMethod::AcpAuthenticate { .. })) {
            self.sign_ins.hook()?.check(id).await
        } else {
            None
        };
        if let Some(signed_in) = answer {
            self.sign_ins.remember(id.as_str(), signed_in);
        }
        answer
    }

    /// Signs the provider's CLI out (its terminal sessions too: they share the sign-in). A provider without a sign-out
    /// command forgets its stored API key. Agents in Agent mode do not go on with the old sign-in.
    pub async fn sign_out(self: &Arc<Self>, id: &str) -> Result<(), &'static str> {
        self.forget_sign_in(id).await?;
        self.sign_in_changed(id);
        Ok(())
    }

    async fn forget_sign_in(self: &Arc<Self>, id: &str) -> Result<(), &'static str> {
        if is_claude_or_codex(id) {
            return Err("accounts");
        }
        let d = installable(&self.state.get(), id, self.providers_on).ok_or("unavailable")?;
        let provider = ProviderId::new(id).ok_or("unavailable")?;
        if id.starts_with("endpoint-") {
            return Err("unsupported");
        }
        let keys = self.stored_keys(&d);
        let Some(command) = &d.sign_out else {
            if keys.is_empty() {
                return Err("unsupported");
            }
            let (vault, id) = (self.vault.clone(), id.to_string());
            let remove = move || keys.iter().all(|name| vault.set(&id, name, None).is_ok());
            return if tauri::async_runtime::spawn_blocking(remove).await.unwrap_or(false) { Ok(()) } else { Err("vault") };
        };
        self.cancel_sign_ins(Some(id));
        let result = self.run_cli(&provider, &command.argv, SIGN_OUT_TIMEOUT_MS).await.ok_or("notInstalled")?;
        let signed_in = self.check_sign_in(&provider).await;
        // A stored key keeps the status command at "signed in" although the account is signed out.
        if !result.ok || (signed_in == Some(true) && keys.is_empty()) {
            return Err("failed");
        }
        if signed_in.is_none() {
            self.sign_ins.remember(id, false);
        }
        Ok(())
    }

    /// The complete environment of a provider's own command: the app's (cleaned, with the PATH of the user's shell) and what its
    /// cells get on top.
    async fn cli_env(self: &Arc<Self>, id: &ProviderId) -> Env {
        let mut env = self.detector.program_env(clean_env(&process_env()), Some(id)).await;
        let (me, provider) = (self.clone(), id.clone());
        // The secrets are decrypted off the async threads.
        for (name, value) in tauri::async_runtime::spawn_blocking(move || me.spawn_env(&provider)).await.unwrap_or_default() {
            set_env(&mut env, name, value);
        }
        env
    }

    /// Runs a command of the provider's CLI without a window; None when the CLI was not found.
    async fn run_cli(self: &Arc<Self>, id: &ProviderId, argv: &[String], timeout_ms: u64) -> Option<ExecResult> {
        let status = self.status(id.as_str())?;
        let env = self.cli_env(id).await;
        Some(run_program(cli_request(&status, argv, env, timeout_ms, Os::current())?).await)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sign_in_finishes_on_probe_success_and_times_out_after_ten_minutes() {
        let mut s = SignInSession::new("s1", "cursor", true, 0);
        assert_eq!(s.phase(), "running");
        assert_eq!(s.on_tick(5_000, Some(false), None), None);
        assert_eq!(s.on_tick(10_000, Some(true), None), Some("done"));
        assert_eq!(s.on_tick(15_000, Some(false), Some(1)), None, "it is over");
        let mut slow = SignInSession::new("s2", "cursor", true, 0);
        assert_eq!(slow.on_tick(10 * 60_000 + 1, Some(false), None), Some("timeout"));
    }

    /// An agent that runs would go on with the account from before.
    #[tokio::test(start_paused = true)]
    async fn a_finished_sign_in_restarts_the_idle_agents_of_the_provider() {
        use crate::chat_wiring::tests::{scripted_thread, test_context_with};
        use unimux_chat::{SendMode, ThreadFilter, ThreadStatus, testing::input};

        let ctx = test_context_with(Default::default(), json!({ "version": 1, "projects": [] }));
        let service = ProviderService::get(&ctx);
        let (chat, _factory, thread) = scripted_thread(&ctx, &ProviderId::new("cursor").unwrap()).await;
        chat.send(&thread, input("one"), SendMode::Queue).await.unwrap();
        let settle = || tokio::time::sleep(Duration::from_millis(100));
        settle().await;
        for (end, status) in [("failed", ThreadStatus::Idle), ("done", ThreadStatus::Stopped)] {
            service.begin(SignInSession::new("s1", "cursor", false, 0), None, None);
            service.end("s1", end, None);
            settle().await;
            assert_eq!(chat.list(&ThreadFilter::default())[0].status, status, "{end}");
        }
    }

    #[test]
    fn without_a_probe_the_exit_code_decides() {
        let mut ok = SignInSession::new("s1", "kimi", false, 0);
        assert_eq!(ok.on_tick(1_000, None, Some(0)), Some("done"));
        let mut bad = SignInSession::new("s2", "kimi", false, 0);
        assert_eq!(bad.on_tick(1_000, None, Some(1)), Some("failed"));
    }

    #[test]
    fn with_a_probe_an_ended_command_needs_its_word() {
        let end = |probe, code| {
            let mut session = SignInSession::new("s", "cursor", true, 0);
            assert_eq!(session.on_tick(0, Some(false), None), None);
            session.on_tick(1_000, probe, Some(code))
        };
        assert_eq!(end(Some(false), 0), Some("failed"));
        assert_eq!(end(Some(true), 1), Some("done"));
        assert_eq!(end(None, 0), Some("done"), "the probe could not tell");
        assert_eq!(end(None, 1), Some("failed"));
    }

    #[test]
    fn signing_in_again_ends_with_the_command_not_with_the_old_sign_in() {
        let again = || {
            let mut session = SignInSession::new("s", "cursor", true, 0);
            assert_eq!(session.on_tick(0, Some(true), None), None, "signed in before the command started");
            assert_eq!(session.on_tick(5_000, Some(true), None), None, "still the old account");
            session
        };
        assert_eq!(again().on_tick(20_000, Some(true), Some(0)), Some("done"));
        assert_eq!(again().on_tick(20_000, Some(true), Some(1)), Some("failed"), "the old account is no success");
        assert_eq!(again().on_tick(20_000, Some(false), Some(0)), Some("failed"));
        assert_eq!(again().on_tick(10 * 60_000, Some(true), None), Some("timeout"));
        // The status command did not answer before the start: its first word later may be the old account too.
        let mut unknown = SignInSession::new("s", "cursor", true, 0);
        assert_eq!(unknown.on_tick(0, None, None), None);
        assert_eq!(unknown.on_tick(5_000, Some(true), None), None);
        assert_eq!(unknown.on_tick(10_000, None, Some(0)), Some("done"));
    }

    #[test]
    fn methods_route_by_kind() {
        let reg = unimux_providers::registry();
        assert_eq!(route(reg.get("claude").unwrap(), 0, false), Err("accounts"));
        assert_eq!(route(reg.get("antigravity").unwrap(), 0, false), Err("unavailable"));
        assert_eq!(route(reg.get("antigravity").unwrap(), 0, true), Ok(Route::Acp("oauth-personal".into())));
        assert!(matches!(route(reg.get("opencode").unwrap(), 0, false), Ok(Route::Terminal { .. })));
        let grok = reg.get("grok").unwrap();
        let key = grok.sign_in.iter().position(|m| matches!(m, SignInMethod::ApiKey { .. })).unwrap();
        assert_eq!(route(grok, key, false), Err("apiKey"));
        assert_eq!(route(grok, 99, false), Err("invalid"));
        let Ok(Route::Terminal { env, .. }) = route(reg.get("cursor").unwrap(), 0, false) else { panic!("cursor") };
        assert_eq!(env, [("NO_OPEN_BROWSER".to_string(), "1".to_string())]);
        let own = |login: &str| {
            let item = json!({ "id": "custom-gw", "name": "GW", "command": "gw", "args": [], "env": [], "loginCommand": login });
            route(&unimux_providers::custom::descriptor_for_custom(&item).unwrap(), 0, false)
        };
        assert_eq!(own("gw login"), Ok(Route::Terminal { argv: vec!["gw".into(), "login".into()], env: Vec::new() }));
        assert_eq!(own(""), Err("unsupported"));
    }

    #[tokio::test(start_paused = true)]
    async fn a_command_is_followed_to_its_exit_the_probe_or_the_time_limit() {
        let start = tokio::time::Instant::now();
        let probe = |answers: Vec<bool>| {
            let answers = Arc::new(Mutex::new(answers.into_iter()));
            Some(Box::new(move || {
                let answer = answers.lock().next();
                async move { answer }.boxed()
            }) as Probe)
        };
        let follow = |exited, probe: Option<Probe>| {
            let mut session = SignInSession::new("s", "p", probe.is_some(), 0);
            follow(exited, probe, move |now, probe, exit| session.on_tick(now, probe, exit))
        };
        let (_open, exited) = oneshot::channel();
        assert_eq!(follow(exited, probe(vec![false, true])).await, "done");
        assert_eq!(start.elapsed(), Duration::from_secs(10));
        let (exit, exited) = oneshot::channel();
        exit.send(3).unwrap();
        assert_eq!(follow(exited, None).await, "failed");
        assert_eq!(start.elapsed(), Duration::from_secs(10), "an exit is noticed at once");
        let (_open, exited) = oneshot::channel();
        assert_eq!(follow(exited, None).await, "timeout");
        assert_eq!(start.elapsed(), Duration::from_secs(610));
    }

    #[test]
    fn commands_run_the_binary_the_detector_found() {
        let d = unimux_providers::registry().get("cursor").unwrap();
        let found = CliStatus::found("cursor", "C:\\R&D (x86)\\cursor-agent.cmd", Some("1.0.0"));
        let argv = ["cursor-agent".to_string(), "logout".to_string()];
        let run = cli_request(&found, &argv, vec![("ComSpec".into(), "C:\\cmd.exe".into())], 5, Os::Windows).unwrap();
        assert_eq!((run.file.as_str(), run.verbatim), ("C:\\cmd.exe", true));
        assert_eq!(run.args.last().unwrap(), "\"\"C:\\R&D (x86)\\cursor-agent.cmd\" logout\"");
        let run = cli_request(&found, &argv, Vec::new(), 5, Os::Mac).unwrap();
        assert_eq!((run.file.as_str(), run.args), ("C:\\R&D (x86)\\cursor-agent.cmd", vec!["logout".to_string()]));

        assert_eq!(terminal_program(&d.binary, &found, "cursor-agent", Os::Windows), "C:\\R&D (x86)\\cursor-agent.cmd");
        assert_eq!(terminal_program(&d.binary, &found, "other", Os::Windows), "other");
        let by_profile = CliStatus { source: Some(CliSource::Shell), ..found };
        assert_eq!(terminal_program(&d.binary, &by_profile, "cursor-agent", Os::Windows), "cursor-agent");
        assert_eq!(terminal_program(&d.binary, &by_profile, "cursor-agent", Os::Mac), "C:\\R&D (x86)\\cursor-agent.cmd");
    }

    #[test]
    fn the_answers_have_the_shape_of_the_contract() {
        let start = |pty: Option<&str>| Ok(SignInStarted { session_id: "s".into(), pty_id: pty.map(Into::into) });
        assert_eq!(sign_in_json(&start(Some("auth:grok:s"))), json!({ "ok": true, "sessionId": "s", "ptyId": "auth:grok:s" }));
        assert_eq!(sign_in_json(&start(None)), json!({ "ok": true, "sessionId": "s", "headless": true }));
        assert_eq!(sign_in_json(&Err("apiKey")), json!({ "ok": false, "error": "apiKey" }));
        let session = SignInSession::new("s", "grok", false, 0);
        assert_eq!(session.event(None), json!({ "sessionId": "s", "provider": "grok", "phase": "running" }));
        assert_eq!(session.event(Some("m"))["message"], "m");
    }
}
