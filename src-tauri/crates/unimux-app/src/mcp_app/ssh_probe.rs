//! SSH `test` and `installKey` (Task 7): a short login on an `mcp:<uuid>` session of the SSH coordinator, so the host,
//! its identity, its key, the saved password and the known hosts are resolved exactly as for an SSH cell. [`McpProbes`]
//! is the owner of those sessions (the coordinator's `mcp` slot) and their event sink: host key, passphrase and password
//! questions go to [`AppBridge::secret`] (the main window's dialog), whose answer goes to the coordinator only, never into
//! a result or a log.
//!
//! `installKey` (always confirmed by the registry) opens the `sftp` subsystem on that connection, creates `~/.ssh` (0700)
//! when missing and appends the public key to `~/.ssh/authorized_keys` (created 0600) only when no line holds the same key
//! type and blob; then it sets the host's `keyId` through the window action `ssh.updateHost`, like the host form does.

use std::collections::HashMap;
use std::future::Future;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Weak};

use futures::future::BoxFuture;
use parking_lot::Mutex;
use serde_json::{Value, json};
use tokio::sync::oneshot;
use tokio_util::sync::CancellationToken;
use unimux_mcp::apptools::NO_ANSWER;
use unimux_mcp::{AppCall, OpError};
use unimux_sftp::backend::{SftpSession, attach_stream};
use unimux_sftp::client::ClientError;
use unimux_sftp::host::{RemoteSession, SftpStream};
use unimux_sftp::limits::SFTP_TIMERS;
use unimux_sftp::proto::{Attrs, open_flags, status};
use unimux_ssh::coordinator::{SshCoordinator, SshHostLink};
use unimux_ssh::host::{LoginRegistry, MessageSink};
use unimux_ssh::login::{LOGIN_TIMERS, LoginHandle, LoginRequest};
use unimux_ssh::protocol::{HostCommand, HostMessage, PromptAnswer};
use unimux_ssh::session::{SessionHostKind, SshErrorCode, SshPhase, find_host};

use super::{AppBridge, Unanswered};
use crate::commands::ssh::link::{SessionSink, link};
use crate::context::AppContext;

/// `authorized_keys` bigger than this is not read (a sane file holds a few hundred keys at most).
const AUTHORIZED_KEYS_MAX: usize = 1024 * 1024;
const NO_HOST: &str = "SSH host not found. List the hosts with {\"action\":\"hosts\"}.";
const INSTALL_CHANGED: &str = "The server or the key changed while the user was asked, so nothing was installed. Call it again: the user is then asked about them as they are now.";
const SFTP_REFUSED: &str = "The server did not open SFTP, so unimux cannot reach ~/.ssh there.";

/// Runs one action of the group; `call.args` are already checked against the registry (unimux-mcp apptools/registry.rs).
pub async fn run(bridge: Arc<AppBridge>, call: AppCall) -> Result<Value, OpError> {
    let ctx = bridge.ctx()?;
    let state = bridge.state();
    let host_id = arg(&call, "hostId");
    let Some(host) = find_host(&state, host_id).cloned() else {
        return Err(OpError::message(NO_HOST));
    };
    match call.action.as_str() {
        "test" => test(&bridge, &ctx, &call, &host).await,
        "installKey" => {
            let key_id = arg(&call, "keyId");
            let public_key = public_key(&bridge, key_id).await?;
            // The user agreed to this key on this server.
            if call.pinned.is_object() && call.pinned != install_pin(&host, &state, &public_key) {
                return Err(OpError::message(INSTALL_CHANGED));
            }
            install_key(&bridge, &ctx, &call, &host, key_id, &public_key).await
        }
        other => Err(OpError::message(format!("Unknown ssh action {other}."))),
    }
}

fn arg<'a>(call: &'a AppCall, key: &str) -> &'a str {
    call.args.get(key).and_then(Value::as_str).unwrap_or("")
}

fn str_of<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or("")
}

/// What the dialog and Activity call the host: its label, else its address.
fn host_name(host: &Value) -> String {
    [str_of(host, "label"), str_of(host, "address")].into_iter().find(|s| !s.is_empty()).unwrap_or("SSH host").to_string()
}

/// The host with the endpoint a login goes to, for the questions of a probe (a password, the server's host key) and of
/// `installKey`: `label (user@address:port)`, the user the login signs in with (its identity's, else the host's). A label
/// alone could hide that the host now points somewhere else.
pub fn endpoint_name(host: &Value, state: &Value) -> String {
    let user = unimux_ssh::session::host_login(host, state.get("sshIdentities")).username;
    let port = host.get("port").and_then(Value::as_u64).unwrap_or(22);
    let address = str_of(host, "address");
    let address = if address.contains(':') { format!("[{address}]") } else { address.to_string() };
    let endpoint = if user.is_empty() { format!("{address}:{port}") } else { format!("{user}@{address}:{port}") };
    let name = host_name(host);
    if name == str_of(host, "address") { endpoint } else { format!("{name} ({endpoint})") }
}

/// What the question of `installKey` is about: where the login goes and what it leaves there.
fn install_pin(host: &Value, state: &Value, public_key: &str) -> Value {
    json!({ "endpoint": endpoint_name(host, state), "publicKey": public_key })
}

/// [`install_pin`] of a call. A host or a key that is not there is refused before the user is asked.
pub async fn install_pin_of(bridge: &AppBridge, call: &AppCall) -> Result<Value, OpError> {
    let state = bridge.state();
    let host = find_host(&state, arg(call, "hostId")).ok_or_else(|| OpError::message(NO_HOST))?;
    Ok(install_pin(host, &state, &public_key(bridge, arg(call, "keyId")).await?))
}

/// `test`: connect, authenticate, close. A failure is an answer (`ok: false` and why), not a tool error.
async fn test(bridge: &Arc<AppBridge>, ctx: &Arc<AppContext>, call: &AppCall, host: &Value) -> Result<Value, OpError> {
    Ok(match connect(bridge, ctx, call, host).await {
        Ok((session, conn)) => {
            drop(conn);
            let mut out = json!({ "ok": true });
            if session.host_key.load(Ordering::SeqCst) {
                out["hostKeyAccepted"] = json!(true);
            }
            out
        }
        Err(code) => json!({ "ok": false, "error": why_not(call, code) }),
    })
}

/// The public key of a key in the vault (`ssh:vault:info`, what the Keys page lists).
async fn public_key(bridge: &AppBridge, key_id: &str) -> Result<String, OpError> {
    let info = bridge.core("ssh:vault:info", vec![]).await?;
    info.get("keys")
        .and_then(Value::as_array)
        .and_then(|keys| keys.iter().find(|k| str_of(k, "id") == key_id))
        .map(|k| str_of(k, "publicKey").to_string())
        .filter(|k| !k.is_empty())
        .ok_or_else(|| OpError::message("SSH key not found. List the keys with {\"action\":\"keys\"}."))
}

/// `installKey` once the key is known: append it on the server, then point the host at it.
async fn install_key(
    bridge: &Arc<AppBridge>,
    ctx: &Arc<AppContext>,
    call: &AppCall,
    host: &Value,
    key_id: &str,
    public_key: &str,
) -> Result<Value, OpError> {
    let Some(line) = key_line(public_key) else { return Err(OpError::message("This key has no usable public key line.")) };
    let (session, conn) = connect(bridge, ctx, call, host).await.map_err(|c| OpError::message(why_not(call, c)))?;
    let files = conn.files().await.map_err(OpError::message)?;
    let installed = append_key(&*files, &line).await.map_err(OpError::message)?;
    drop(files);
    drop(conn);
    drop(session);
    let (key_id_set, note) = set_host_key(bridge, call, host, key_id).await;
    let mut out = json!({ "installed": installed, "alreadyPresent": !installed, "keyIdSet": key_id_set });
    if let Some(note) = note {
        out["note"] = json!(note);
    }
    Ok(out)
}

/// The host signs in with the key from now on (`ssh.updateHost` in the main window, the host form's own path). A host
/// that signs in with an identity takes the identity's key, so it is left as it is.
async fn set_host_key(bridge: &AppBridge, call: &AppCall, host: &Value, key_id: &str) -> (bool, Option<String>) {
    if str_of(host, "keyId") == key_id {
        return (true, None);
    }
    let identity = str_of(host, "identityId");
    let state = bridge.state();
    let has_identity = !identity.is_empty()
        && state.get("sshIdentities").and_then(Value::as_array).is_some_and(|l| l.iter().any(|i| str_of(i, "id") == identity));
    if has_identity {
        let note = "The host signs in with an SSH identity: set this key on the identity (updateIdentity) to use it.";
        return (false, Some(note.to_string()));
    }
    let update = AppCall {
        action: "updateHost".into(),
        args: json!({ "action": "updateHost", "hostId": str_of(host, "id"), "keyId": key_id }),
        cancel: CancellationToken::new(),
        progress: None,
        pinned: Value::Null,
        ..call.clone()
    };
    match bridge.window(&update).await {
        Ok(_) => (true, None),
        Err(e) => (false, Some(format!("The key was installed, but the host was not updated: {}", e.describe()))),
    }
}

/// Why a login failed; one whose question nobody answered says so whatever the login made of it.
fn why_not(call: &AppCall, code: SshErrorCode) -> String {
    if call.unanswered.load(Ordering::SeqCst) { NO_ANSWER.into() } else { describe(code) }
}

/// The agent's text for an SSH error code (never server text or a credential).
fn describe(code: SshErrorCode) -> String {
    use SshErrorCode as E;
    match code {
        E::Dns => "The host name could not be resolved.".into(),
        E::Refused => "The server refused the connection.".into(),
        E::Timeout => "The connection timed out.".into(),
        E::Unreachable => "The server cannot be reached.".into(),
        E::Reset => "The server closed the connection.".into(),
        E::Protocol => "The SSH handshake failed (no common algorithms or a broken server answer).".into(),
        E::Auth => "Authentication failed: the server refused the key or the password.".into(),
        E::HostKeyRejected => "The server's host key was not accepted.".into(),
        E::HostKeyChanged => "The server's host key changed and was not accepted.".into(),
        E::Passphrase => "The key's passphrase was not given or was wrong.".into(),
        E::KeyLocked => "The host's key cannot be decrypted on this computer.".into(),
        E::KeyMissing => "The host's key is missing in unimux.".into(),
        E::HostMissing => "SSH host not found.".into(),
        E::Cancelled => "The user cancelled the question.".into(),
        other => format!("The connection failed ({other})."),
    }
}

// ── the sessions ─────────────────────────────────────────────────────────────

/// A logged-in connection of a probe.
pub trait Connection: Send + Sync {
    /// The server's files over the `sftp` subsystem; Err: the agent's text.
    fn files(&self) -> BoxFuture<'_, Result<Arc<dyn RemoteFiles>, String>>;
}

/// What logs in for an `mcp:` session (the russh login of the other owners; tests plug in a fake).
pub trait Dialer: Send + Sync {
    /// The login of `req`; its questions and phases go to `sink` as host messages.
    fn login(
        &self,
        id: &str,
        req: LoginRequest,
        sink: MessageSink,
    ) -> BoxFuture<'static, Result<Arc<dyn Connection>, SshErrorCode>>;
    /// The coordinator's answer to a question of a running login.
    fn answer(&self, cmd: HostCommand);
    /// The session ended: a login still running stops.
    fn abort(&self, id: &str);
}

#[derive(Clone)]
struct Probe {
    bridge: Weak<AppBridge>,
    cell: String,
    target: String,
    /// The user accepted the server's host key during this login.
    host_key: Arc<AtomicBool>,
    /// The login has a question that the user has not answered, neither in the dialog nor at another session with the same
    /// question.
    asking: Arc<AtomicBool>,
}

type Waiter = oneshot::Sender<Result<Arc<dyn Connection>, SshErrorCode>>;

/// The owner and the event sink of the `mcp:` sessions (in `ctx.ssh_link.events.mcp`).
pub struct McpProbes {
    me: Weak<McpProbes>,
    coordinator: Weak<SshCoordinator>,
    dialer: Arc<dyn Dialer>,
    probes: Mutex<HashMap<String, Probe>>,
    waiters: Mutex<HashMap<String, Waiter>>,
}

/// The probes of `ctx`, made and plugged into the coordinator on first use.
pub fn probes(ctx: &Arc<AppContext>) -> Arc<McpProbes> {
    install(ctx, Arc::new(SshDialer { logins: LoginRegistry::new() }))
}

/// [`probes`] with its dialer (tests: a fake); the first one installed stays.
fn install(ctx: &Arc<AppContext>, dialer: Arc<dyn Dialer>) -> Arc<McpProbes> {
    let link = link(ctx);
    link.events
        .mcp
        .get_or_init(|| {
            let probes = Arc::new_cyclic(|me| McpProbes {
                me: me.clone(),
                coordinator: Arc::downgrade(&link.coordinator),
                dialer,
                probes: Mutex::new(HashMap::new()),
                waiters: Mutex::new(HashMap::new()),
            });
            link.owners.set(Some(SessionHostKind::Mcp), probes.clone() as Arc<dyn SshHostLink>);
            probes
        })
        .clone()
}

/// The prompt and the waiting task outlive the call that started them only on the runtime they came from.
fn spawn(f: impl Future<Output = ()> + Send + 'static) {
    match tokio::runtime::Handle::try_current() {
        Ok(h) => {
            h.spawn(f);
        }
        Err(_) => {
            tauri::async_runtime::spawn(f);
        }
    }
}

impl McpProbes {
    /// The user answered the question of a probe's login (the coordinator's `answered`).
    pub fn answered(&self, session_id: &str) {
        if let Some(p) = self.probes.lock().get(session_id) {
            p.asking.store(false, Ordering::SeqCst);
        }
    }

    fn sink(&self) -> MessageSink {
        let c = self.coordinator.clone();
        Arc::new(move |m| {
            if let Some(c) = c.upgrade() {
                c.on_host_message(m);
            }
        })
    }
}

impl SshHostLink for McpProbes {
    fn send(&self, cmd: HostCommand) -> bool {
        let HostCommand::Connect(mut req) = cmd else {
            self.dialer.answer(cmd);
            return true;
        };
        let id = req.id.clone();
        let login = req.take_login();
        drop(req);
        let (dialer, me, sink) = (self.dialer.clone(), self.me.clone(), self.sink());
        spawn(async move {
            let r = dialer.login(&id, login, sink.clone()).await;
            // The final phase is the owner's: on `connected` the coordinator saves a password typed with "remember".
            let (phase, error) = match &r {
                Ok(_) => (SshPhase::Connected, None),
                Err(code) => (SshPhase::Error, Some(*code)),
            };
            sink(HostMessage::Status { id: id.clone(), phase, error, exit_code: None, banner: None });
            // Nobody waits any more (the call ended): the connection is dropped, which closes it.
            if let Some(tx) = me.upgrade().and_then(|m| m.waiters.lock().remove(&id)) {
                let _ = tx.send(r);
            }
        });
        true
    }
}

impl SessionSink for McpProbes {
    /// The probe hears its outcome from its own login; the phases are not shown anywhere.
    fn session(&self, _state: &Value) {}

    /// A question of a probe's login: the main window's dialog for the calling cell. A withdrawn question (None) needs
    /// nothing: the coordinator already answered it, a late reply from the dialog then finds nothing to answer.
    fn prompt(&self, session_id: &str, prompt: Option<&Value>) {
        let Some(prompt) = prompt.cloned() else { return };
        let Some(prompt_id) = prompt.get("id").and_then(Value::as_str).map(str::to_string) else { return };
        let probe = self.probes.lock().get(session_id).cloned();
        if let Some(p) = &probe {
            p.asking.store(true, Ordering::SeqCst);
        }
        let (coordinator, id) = (self.coordinator.clone(), session_id.to_string());
        spawn(async move {
            let bridge = probe.as_ref().and_then(|p| p.bridge.upgrade());
            let said = match (&probe, bridge) {
                (Some(p), Some(b)) => b.secret(&p.cell, &p.target, prompt).await,
                _ => Err(Unanswered),
            };
            let answer = said.map(|reply| answer_of(&id, &prompt_id, reply));
            if let (Ok(PromptAnswer::HostKey { .. }), Some(p)) = (&answer, &probe) {
                p.host_key.store(true, Ordering::SeqCst);
            }
            if let Some(c) = coordinator.upgrade() {
                pass_on(&c, id, prompt_id, answer);
            }
        });
    }
}

/// What came of the dialog, for the coordinator. No answer is no cancel: every session with this question hears that.
fn pass_on(c: &SshCoordinator, cell_id: String, prompt_id: String, answer: Result<PromptAnswer, Unanswered>) {
    let Ok(answer) = answer else {
        c.expire(&cell_id, &prompt_id);
        return;
    };
    // An answer the coordinator refuses (a choice the question does not offer) must not leave the login waiting.
    if !c.answer(answer) {
        c.answer(PromptAnswer::Cancel { cell_id, prompt_id });
    }
}

/// The dialog's reply (`{promptId, values, remember?}`, `{promptId, hostKey}` or `{promptId, cancel}`) as the
/// coordinator's answer for the session; no reply, another question's reply or one past the limits of
/// `ssh:prompt:answer` (10 values of 1024 characters) cancels.
fn answer_of(session_id: &str, prompt_id: &str, reply: Option<Value>) -> PromptAnswer {
    let cancel = || PromptAnswer::Cancel { cell_id: session_id.to_string(), prompt_id: prompt_id.to_string() };
    let Some(Value::Object(mut m)) = reply else { return cancel() };
    if m.get("promptId").and_then(Value::as_str) != Some(prompt_id) {
        return cancel();
    }
    if let Some(values) = m.get("values").and_then(Value::as_array)
        && (values.len() > 10 || values.iter().any(|v| v.as_str().is_none_or(|s| s.chars().count() > 1024)))
    {
        return cancel();
    }
    m.insert("cellId".into(), json!(session_id));
    PromptAnswer::from_json(&Value::Object(m)).unwrap_or_else(cancel)
}

/// One probe's session: ends at the coordinator (and its login, its question) when dropped.
struct Session {
    probes: Arc<McpProbes>,
    coordinator: Arc<SshCoordinator>,
    id: String,
    host_key: Arc<AtomicBool>,
}

impl Drop for Session {
    fn drop(&mut self) {
        self.probes.probes.lock().remove(&self.id);
        self.probes.waiters.lock().remove(&self.id);
        self.probes.dialer.abort(&self.id);
        self.coordinator.end_session(&self.id);
    }
}

/// Logs in to `host` on a new `mcp:` session for the calling cell: the session (dropped = ended) and the connection.
async fn connect(
    bridge: &Arc<AppBridge>,
    ctx: &Arc<AppContext>,
    call: &AppCall,
    host: &Value,
) -> Result<(Session, Arc<dyn Connection>), SshErrorCode> {
    let probes = probes(ctx);
    let coordinator = link(ctx).coordinator.clone();
    let id = format!("mcp:{}", uuid::Uuid::new_v4());
    let (tx, rx) = oneshot::channel();
    let (host_key, asking) = (Arc::new(AtomicBool::new(false)), Arc::new(AtomicBool::new(false)));
    probes.waiters.lock().insert(id.clone(), tx);
    let target = endpoint_name(host, &bridge.state());
    let probe = Probe {
        bridge: Arc::downgrade(bridge),
        cell: call.cell.clone(),
        target,
        host_key: host_key.clone(),
        asking: asking.clone(),
    };
    probes.probes.lock().insert(id.clone(), probe);
    let session = Session { probes, coordinator: coordinator.clone(), id: id.clone(), host_key };
    let login = async {
        coordinator.connect_session(&id, str_of(host, "id"), false).await?;
        rx.await.unwrap_or(Err(SshErrorCode::Unknown))
    };
    let conn = tokio::select! {
        r = login => r.inspect_err(|_| {
            // The coordinator, the dialog and the server each have a time limit of their own. Whichever ends the login while
            // its question is still open, nobody answered.
            if asking.load(Ordering::SeqCst) {
                call.unanswered.store(true, Ordering::SeqCst);
            }
        })?,
        _ = call.cancel.cancelled() => return Err(SshErrorCode::Cancelled),
    };
    Ok((session, conn))
}

struct SshDialer {
    logins: Arc<LoginRegistry>,
}

impl Dialer for SshDialer {
    fn login(
        &self,
        id: &str,
        req: LoginRequest,
        sink: MessageSink,
    ) -> BoxFuture<'static, Result<Arc<dyn Connection>, SshErrorCode>> {
        let (logins, id) = (self.logins.clone(), id.to_string());
        Box::pin(async move {
            let handle = logins.login(&id, req, LOGIN_TIMERS, sink).await?;
            Ok(Arc::new(SshConnection(handle)) as Arc<dyn Connection>)
        })
    }
    fn answer(&self, cmd: HostCommand) {
        self.logins.answer(cmd);
    }
    fn abort(&self, id: &str) {
        self.logins.abort(id);
    }
}

/// Dropping the login's handle closes the connection.
struct SshConnection(LoginHandle);

impl Connection for SshConnection {
    fn files(&self) -> BoxFuture<'_, Result<Arc<dyn RemoteFiles>, String>> {
        Box::pin(async move {
            let channel = self.0.channel_open_session().await.map_err(|_| SFTP_REFUSED.to_string())?;
            channel.request_subsystem(true, "sftp").await.map_err(|_| SFTP_REFUSED.to_string())?;
            let stream: SftpStream = Box::new(channel.into_stream());
            let session = attach_stream(stream, SFTP_TIMERS).await.map_err(|_| SFTP_REFUSED.to_string())?;
            Ok(Arc::new(SftpFiles(session)) as Arc<dyn RemoteFiles>)
        })
    }
}

// ── the files on the server ──────────────────────────────────────────────────

/// The few file operations `installKey` needs (SFTP on a real server; tests use a fake). Errors are the agent's text.
pub trait RemoteFiles: Send + Sync {
    /// The login's home folder.
    fn home(&self) -> BoxFuture<'_, Result<String, String>>;
    /// The permission bits of `path`; None when it does not exist.
    fn mode<'a>(&'a self, path: &'a str) -> BoxFuture<'a, Result<Option<u32>, String>>;
    fn mkdir<'a>(&'a self, path: &'a str, mode: u32) -> BoxFuture<'a, Result<(), String>>;
    fn chmod<'a>(&'a self, path: &'a str, mode: u32) -> BoxFuture<'a, Result<(), String>>;
    /// The whole file, at most `max` bytes (a bigger one is an error).
    fn read<'a>(&'a self, path: &'a str, max: usize) -> BoxFuture<'a, Result<Vec<u8>, String>>;
    /// Writes `data` at the end (`offset`), creating the file with `mode` when missing.
    fn append<'a>(&'a self, path: &'a str, offset: u64, data: &'a [u8], mode: u32) -> BoxFuture<'a, Result<(), String>>;
}

/// The SFTP client of the probe's connection; it stops when dropped.
struct SftpFiles(Arc<SftpSession>);

impl Drop for SftpFiles {
    fn drop(&mut self) {
        RemoteSession::kill(&*self.0);
    }
}

fn fs_error(path: &str, e: ClientError) -> String {
    let why = match e {
        ClientError::Status(status::NO_SUCH_FILE) => "not found",
        ClientError::Status(status::PERMISSION_DENIED) => "permission denied",
        ClientError::Lost => "the connection was lost",
        _ => "the server refused the operation",
    };
    format!("{path} on the server: {why}.")
}

impl RemoteFiles for SftpFiles {
    fn home(&self) -> BoxFuture<'_, Result<String, String>> {
        Box::pin(async move { self.0.side().client().realpath(".").await.map_err(|e| fs_error("The home folder", e)) })
    }

    fn mode<'a>(&'a self, path: &'a str) -> BoxFuture<'a, Result<Option<u32>, String>> {
        Box::pin(async move {
            match self.0.side().client().stat(path).await {
                Ok(a) => Ok(Some(a.mode.unwrap_or(0) & 0o7777)),
                Err(ClientError::Status(status::NO_SUCH_FILE)) => Ok(None),
                Err(e) => Err(fs_error(path, e)),
            }
        })
    }

    fn mkdir<'a>(&'a self, path: &'a str, mode: u32) -> BoxFuture<'a, Result<(), String>> {
        Box::pin(async move { self.0.side().client().mkdir(path, &Attrs::mode(mode)).await.map_err(|e| fs_error(path, e)) })
    }

    fn chmod<'a>(&'a self, path: &'a str, mode: u32) -> BoxFuture<'a, Result<(), String>> {
        Box::pin(async move { self.0.side().client().setstat(path, &Attrs::mode(mode)).await.map_err(|e| fs_error(path, e)) })
    }

    fn read<'a>(&'a self, path: &'a str, max: usize) -> BoxFuture<'a, Result<Vec<u8>, String>> {
        Box::pin(async move {
            let client = self.0.side().client();
            let handle = client.open_read(path).await.map_err(|e| fs_error(path, e))?;
            let mut out = Vec::new();
            let read = loop {
                match client.read(&handle, out.len() as u64, 32 * 1024).await {
                    Ok(chunk) if chunk.is_empty() => break Ok(()),
                    Ok(chunk) if out.len() + chunk.len() > max => {
                        break Err(format!("{path} on the server is larger than {} KB.", max / 1024));
                    }
                    Ok(chunk) => out.extend_from_slice(&chunk),
                    Err(e) => break Err(fs_error(path, e)),
                }
            };
            client.close_nowait(&handle);
            read.map(|()| out)
        })
    }

    fn append<'a>(&'a self, path: &'a str, offset: u64, data: &'a [u8], mode: u32) -> BoxFuture<'a, Result<(), String>> {
        Box::pin(async move {
            let client = self.0.side().client();
            let flags = open_flags::WRITE | open_flags::APPEND | open_flags::CREAT;
            let handle = client.open(path, flags, &Attrs::mode(mode)).await.map_err(|e| fs_error(path, e))?;
            let written = client.write(&handle, offset, data).await.map_err(|e| fs_error(path, e));
            let closed = client.close(&handle).await.map_err(|e| fs_error(path, e));
            written.and(closed)
        })
    }
}

/// The key line to append: the first line of the public key, when it is `<type> <base64> [comment]` without control
/// characters.
fn key_line(public_key: &str) -> Option<String> {
    let line = public_key.lines().next()?.trim();
    (key_parts(line).is_some() && !line.chars().any(char::is_control)).then(|| line.to_string())
}

/// The type and base64 blob of an OpenSSH public key line.
fn key_parts(line: &str) -> Option<(&str, &str)> {
    let mut words = line.split_ascii_whitespace();
    let (kind, blob) = (words.next()?, words.next()?);
    let typed = ["ssh-", "ecdsa-", "sk-"].iter().any(|p| kind.starts_with(p));
    let base64 = blob.len() > 16 && blob.bytes().all(|c| c.is_ascii_alphanumeric() || matches!(c, b'+' | b'/' | b'='));
    (typed && base64).then_some((kind, blob))
}

/// Whether `authorized_keys` already lets the key in: a line (options may come first) with the same type and blob. The
/// comment does not count, so a key added by hand under another name is found too.
fn has_key(text: &str, kind: &str, blob: &str) -> bool {
    text.lines().map(str::trim).filter(|l| !l.is_empty() && !l.starts_with('#')).any(|l| {
        let words: Vec<&str> = l.split_ascii_whitespace().collect();
        words.windows(2).any(|w| w[0] == kind && w[1] == blob)
    })
}

/// Appends `line` to `~/.ssh/authorized_keys` unless the key is there: Ok(true) when written, Ok(false) when it was
/// already present (nothing written). `~/.ssh` is made 0700 and a new file 0600 (sshd's StrictModes refuses looser ones);
/// an existing folder or file keeps its mode.
async fn append_key(files: &dyn RemoteFiles, line: &str) -> Result<bool, String> {
    let (kind, blob) = key_parts(line).ok_or("This key has no usable public key line.")?;
    let home = files.home().await?;
    let dir = format!("{}/.ssh", home.trim_end_matches('/'));
    if files.mode(&dir).await?.is_none() {
        files.mkdir(&dir, 0o700).await?;
        // The server's umask may have loosened it.
        files.chmod(&dir, 0o700).await?;
    }
    let path = format!("{dir}/authorized_keys");
    let existing = match files.mode(&path).await? {
        Some(_) => Some(files.read(&path, AUTHORIZED_KEYS_MAX).await?),
        None => None,
    };
    let text = existing.as_deref().map(String::from_utf8_lossy).unwrap_or_default();
    if has_key(&text, kind, blob) {
        return Ok(false);
    }
    let sep = if text.is_empty() || text.ends_with('\n') { "" } else { "\n" };
    let data = format!("{sep}{line}\n");
    let offset = existing.as_ref().map_or(0, Vec::len) as u64;
    files.append(&path, offset, data.as_bytes(), 0o600).await?;
    if existing.is_none() {
        files.chmod(&path, 0o600).await?;
    }
    Ok(true)
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;
    use std::sync::atomic::AtomicUsize;

    use serde_json::{Value, json};
    use unimux_ssh::protocol::{AuthPromptInfo, AuthPromptKind, HostKeyChoice};

    use super::*;
    use crate::mcp_app::tests::{Sent, bridge, call, sent_event};

    const HOST: &str = "00000000-0000-4000-8000-0000000000a1";
    const KEY: &str = "00000000-0000-4000-8000-0000000000b1";
    const BLOB: &str = "AAAAC3NzaC1lZDI1NTE5AAAAIMcbs0Ezj1e1EYZ0b2Ft5kFj0K6CyM9kE0f6mXQ7yq1T";
    const SECRET: &str = "hunter2-secret";

    fn public() -> String {
        format!("ssh-ed25519 {BLOB} unimux@test")
    }

    /// A path's mode and content (None: a folder).
    type Entry = (u32, Option<Vec<u8>>);

    /// A server's files in memory. Like a lax server it ignores the mode of mkdir and of a new file (0755 / 0644), so
    /// only an explicit chmod gives 0700 / 0600.
    struct FakeFiles {
        entries: Mutex<BTreeMap<String, Entry>>,
        writes: AtomicUsize,
    }

    impl FakeFiles {
        fn new(entries: &[(&str, u32, Option<&str>)]) -> Arc<FakeFiles> {
            let entries = entries.iter().map(|(p, m, c)| (p.to_string(), (*m, c.map(|c| c.as_bytes().to_vec())))).collect();
            Arc::new(FakeFiles { entries: Mutex::new(entries), writes: AtomicUsize::new(0) })
        }
        fn get(&self, path: &str) -> Option<(u32, Option<String>)> {
            self.entries.lock().get(path).map(|(m, c)| (*m, c.as_ref().map(|c| String::from_utf8(c.clone()).unwrap())))
        }
    }

    impl RemoteFiles for FakeFiles {
        fn home(&self) -> BoxFuture<'_, Result<String, String>> {
            Box::pin(async { Ok("/home/root".to_string()) })
        }
        fn mode<'a>(&'a self, path: &'a str) -> BoxFuture<'a, Result<Option<u32>, String>> {
            Box::pin(async move { Ok(self.entries.lock().get(path).map(|(m, _)| *m)) })
        }
        fn mkdir<'a>(&'a self, path: &'a str, _mode: u32) -> BoxFuture<'a, Result<(), String>> {
            Box::pin(async move {
                self.entries.lock().insert(path.to_string(), (0o755, None));
                Ok(())
            })
        }
        fn chmod<'a>(&'a self, path: &'a str, mode: u32) -> BoxFuture<'a, Result<(), String>> {
            Box::pin(async move {
                let mut e = self.entries.lock();
                let entry = e.get_mut(path).ok_or_else(|| format!("{path}: not found"))?;
                entry.0 = mode;
                Ok(())
            })
        }
        fn read<'a>(&'a self, path: &'a str, max: usize) -> BoxFuture<'a, Result<Vec<u8>, String>> {
            Box::pin(async move {
                let content = self.entries.lock().get(path).and_then(|(_, c)| c.clone()).ok_or("not a file")?;
                if content.len() > max { Err("too big".to_string()) } else { Ok(content) }
            })
        }
        fn append<'a>(&'a self, path: &'a str, offset: u64, data: &'a [u8], _mode: u32) -> BoxFuture<'a, Result<(), String>> {
            Box::pin(async move {
                self.writes.fetch_add(1, Ordering::SeqCst);
                let mut e = self.entries.lock();
                let entry = e.entry(path.to_string()).or_insert((0o644, Some(Vec::new())));
                let content = entry.1.get_or_insert_with(Vec::new);
                assert_eq!(content.len() as u64, offset, "append writes at the end");
                content.extend_from_slice(data);
                Ok(())
            })
        }
    }

    struct FakeConn(Arc<FakeFiles>);

    impl Connection for FakeConn {
        fn files(&self) -> BoxFuture<'_, Result<Arc<dyn RemoteFiles>, String>> {
            let files = self.0.clone();
            Box::pin(async move { Ok(files as Arc<dyn RemoteFiles>) })
        }
    }

    #[derive(Clone, Copy)]
    enum Script {
        Ok,
        Fail(SshErrorCode),
        /// A password question first; then the login fails (`then_fail`) or succeeds.
        AskPassword {
            then_fail: bool,
        },
        /// The server shows a host key unimux does not know; the login goes on only when it is accepted, and then fails
        /// (`then_fail`) or succeeds.
        AskHostKey {
            then_fail: bool,
        },
    }

    /// The login of a server: what it was asked to do and what it got.
    struct Fake {
        script: Script,
        files: Arc<FakeFiles>,
        sessions: Mutex<Vec<String>>,
        users: Mutex<Vec<String>>,
        typed: Mutex<Vec<String>>,
        commands: Mutex<Vec<String>>,
        auth: Mutex<Option<oneshot::Sender<Option<Vec<String>>>>>,
        /// By session: two logins can show the same host key.
        host_key: Mutex<HashMap<String, oneshot::Sender<bool>>>,
    }

    struct FakeDialer(Arc<Fake>);

    impl Dialer for FakeDialer {
        fn login(
            &self,
            id: &str,
            req: LoginRequest,
            sink: MessageSink,
        ) -> BoxFuture<'static, Result<Arc<dyn Connection>, SshErrorCode>> {
            let (f, id) = (self.0.clone(), id.to_string());
            f.users.lock().push(req.username.clone());
            f.sessions.lock().push(id.clone());
            Box::pin(async move {
                let conn = || Ok(Arc::new(FakeConn(f.files.clone())) as Arc<dyn Connection>);
                match f.script {
                    Script::Ok => conn(),
                    Script::Fail(code) => Err(code),
                    Script::AskPassword { then_fail } => {
                        let (tx, rx) = oneshot::channel();
                        *f.auth.lock() = Some(tx);
                        let prompt = AuthPromptInfo {
                            kind: AuthPromptKind::Password,
                            name: None,
                            instructions: None,
                            fields: vec![],
                            retry: false,
                        };
                        sink(HostMessage::AuthPrompt { id, prompt_id: "p1".into(), prompt });
                        match rx.await.ok().flatten() {
                            Some(values) => {
                                f.typed.lock().extend(values);
                                if then_fail { Err(SshErrorCode::Auth) } else { conn() }
                            }
                            None => Err(SshErrorCode::Cancelled),
                        }
                    }
                    Script::AskHostKey { then_fail } => {
                        let (tx, rx) = oneshot::channel();
                        f.host_key.lock().insert(id.clone(), tx);
                        sink(HostMessage::HostKey { id, prompt_id: "k1".into(), key: BLOB.into() });
                        match rx.await.unwrap_or(false) {
                            true if then_fail => Err(SshErrorCode::Auth),
                            true => conn(),
                            false => Err(SshErrorCode::HostKeyRejected),
                        }
                    }
                }
            })
        }
        fn answer(&self, cmd: HostCommand) {
            self.0.commands.lock().push(cmd.id().to_string());
            if let HostCommand::HostKeyAnswer { id, accept, .. } = &cmd
                && let Some(tx) = self.0.host_key.lock().remove(id)
            {
                let _ = tx.send(*accept);
            }
            if let HostCommand::AuthAnswer { values, .. } = cmd
                && let Some(tx) = self.0.auth.lock().take()
            {
                let _ = tx.send(values.map(|v| v.iter().map(|s| s.to_string()).collect()));
            }
        }
        fn abort(&self, _id: &str) {}
    }

    struct Setup {
        _dir: tempfile::TempDir,
        ctx: Arc<AppContext>,
        bridge: Arc<AppBridge>,
        sent: Sent,
        fake: Arc<Fake>,
    }

    /// The test bridge with the host `web` (root@10.0.0.5) and the fake login installed as the `mcp:` owner.
    fn setup(script: Script, files: Arc<FakeFiles>) -> Setup {
        let (dir, ctx, router, bridge, sent) = bridge();
        let _ = ctx.router.set(Arc::new(router));
        ctx.state
            .change(
                |s| {
                    let mut s = s.clone();
                    s["sshHosts"] =
                        json!([{ "id": HOST, "label": "web", "address": "10.0.0.5", "port": 22, "username": "root" }]);
                    Ok(s)
                },
                None,
                false,
            )
            .unwrap();
        assert!(find_host(&ctx.state.get(), HOST).is_some(), "the test host survives normalizing");
        let fake = Arc::new(Fake {
            script,
            files,
            sessions: Mutex::default(),
            users: Mutex::default(),
            typed: Mutex::default(),
            commands: Mutex::default(),
            auth: Mutex::default(),
            host_key: Mutex::default(),
        });
        install(&ctx, Arc::new(FakeDialer(fake.clone())));
        Setup { _dir: dir, ctx, bridge, sent, fake }
    }

    fn host(s: &Setup) -> Value {
        find_host(&s.ctx.state.get(), HOST).unwrap().clone()
    }

    fn no_probe_left(s: &Setup) {
        let left = link(&s.ctx).coordinator.session_snapshot(SessionHostKind::Mcp);
        assert_eq!(left["sessions"], json!([]), "{left}");
        let p = probes(&s.ctx);
        assert!(p.probes.lock().is_empty() && p.waiters.lock().is_empty());
    }

    /// The main window answers the `ssh.updateHost` window action; the request it got.
    fn window_answers(s: &Setup) -> tokio::task::JoinHandle<Value> {
        s.bridge.window_ready();
        let (b, sent) = (s.bridge.clone(), s.sent.clone());
        tokio::spawn(async move {
            let request = sent_event(&sent, "mcp:app-action").await;
            assert!(b.window.answer(&json!({ "id": request["id"], "ok": true, "result": { "hostId": HOST } })));
            request
        })
    }

    /// Types `SECRET` into the password question of the dialog; the question it showed.
    async fn type_password(s: &Setup) -> Value {
        let request = sent_event(&s.sent, "mcp:secret").await;
        let prompt_id = request["prompt"]["id"].clone();
        let answer = json!({ "promptId": prompt_id, "values": [SECRET], "remember": false });
        assert!(s.bridge.dialogs.answer_secret(request["id"].as_str().unwrap(), Some(answer)));
        request
    }

    fn install_call() -> AppCall {
        call("ssh", "installKey", json!({ "action": "installKey", "hostId": HOST, "keyId": KEY }))
    }

    #[tokio::test]
    async fn test_ok_on_reachable_host() {
        let s = setup(Script::Ok, FakeFiles::new(&[]));
        let r = run(s.bridge.clone(), call("ssh", "test", json!({ "action": "test", "hostId": HOST }))).await;
        assert_eq!(r, Ok(json!({ "ok": true })));
        // The login ran on an `mcp:` session with the host's own user, and ended with the call.
        assert_eq!(*s.fake.users.lock(), ["root"]);
        no_probe_left(&s);
        // An unknown host is a readable error.
        let r = run(s.bridge.clone(), call("ssh", "test", json!({ "action": "test", "hostId": KEY }))).await;
        assert!(r.unwrap_err().describe().starts_with("SSH host not found."));
    }

    #[tokio::test]
    async fn test_reports_auth_failure_without_secret_text() {
        let s = setup(Script::AskPassword { then_fail: true }, FakeFiles::new(&[]));
        let running = tokio::spawn({
            let b = s.bridge.clone();
            async move { run(b, call("ssh", "test", json!({ "action": "test", "hostId": HOST }))).await }
        });
        type_password(&s).await;
        let r = running.await.unwrap().unwrap();
        assert_eq!(r["ok"], false);
        assert_eq!(r["error"], "Authentication failed: the server refused the key or the password.");
        assert!(!r.to_string().contains(SECRET));
        // The typed password reached the login, nothing else.
        assert_eq!(*s.fake.typed.lock(), [SECRET]);
        no_probe_left(&s);
        // A plain failure without a question.
        let s = setup(Script::Fail(SshErrorCode::Refused), FakeFiles::new(&[]));
        let r = run(s.bridge.clone(), call("ssh", "test", json!({ "action": "test", "hostId": HOST }))).await;
        assert_eq!(r, Ok(json!({ "ok": false, "error": "The server refused the connection." })));
    }

    /// The question named the server and the key; both could be others by the time the user said yes.
    #[tokio::test]
    async fn install_key_refuses_another_server_than_the_user_allowed() {
        let s = setup(Script::Ok, FakeFiles::new(&[]));
        let new = json!({ "label": "k", "type": "ed25519", "comment": "c", "savePassphrase": false });
        let made = s.bridge.core("ssh:key:generate", vec![new]).await.unwrap();
        let install = json!({ "action": "installKey", "hostId": HOST, "keyId": made["key"]["id"] });
        let install = call("ssh", "installKey", install);
        let pinned = install_pin_of(&s.bridge, &install).await.unwrap();
        assert!(pinned["endpoint"].as_str().unwrap().starts_with("web (root@"), "{pinned}");
        assert!(!pinned["publicKey"].as_str().unwrap().is_empty(), "{pinned}");
        let move_host = |st: &Value| {
            let mut st = st.clone();
            st["sshHosts"][0]["address"] = json!("203.0.113.7");
            Ok(st)
        };
        s.ctx.state.change(move_host, None, false).unwrap();
        let refused = run(s.bridge.clone(), AppCall { pinned, ..install }).await;
        assert_eq!(refused, Err(OpError::message(INSTALL_CHANGED)));
        assert!(s.fake.users.lock().is_empty(), "no login");
        let gone = call("ssh", "installKey", json!({ "action": "installKey", "hostId": KEY, "keyId": KEY }));
        assert_eq!(install_pin_of(&s.bridge, &gone).await, Err(OpError::message(NO_HOST)));
    }

    /// Review finding: the host key question of a probe named the host by its label only, so a host an agent pointed at
    /// another server looked like the old one. It shows the address, port and user the login goes to.
    #[tokio::test]
    async fn the_host_key_question_shows_the_real_endpoint() {
        let s = setup(Script::AskHostKey { then_fail: false }, FakeFiles::new(&[]));
        // The host now signs in through an identity: its user is the one shown.
        s.ctx
            .state
            .change(
                |st| {
                    let mut st = st.clone();
                    st["sshIdentities"] =
                        json!([{ "id": KEY, "label": "Ops", "username": "ops", "createdAt": 1, "updatedAt": 1 }]);
                    st["sshHosts"][0]["identityId"] = json!(KEY);
                    st["sshHosts"][0]["address"] = json!("203.0.113.7");
                    st["sshHosts"][0]["port"] = json!(2222);
                    Ok(st)
                },
                None,
                false,
            )
            .unwrap();
        let running = tokio::spawn({
            let b = s.bridge.clone();
            async move { run(b, call("ssh", "test", json!({ "action": "test", "hostId": HOST }))).await }
        });
        let request = sent_event(&s.sent, "mcp:secret").await;
        assert_eq!(request["prompt"]["kind"], "hostKey", "{request}");
        assert_eq!(request["target"], "web (ops@203.0.113.7:2222)");
        assert!(s.bridge.dialogs.answer_secret(request["id"].as_str().unwrap(), None));
        let r = running.await.unwrap().unwrap();
        assert_eq!(r["ok"], false, "{r}");
        no_probe_left(&s);
        // The plain host: the host's own user, the default port written out.
        let host = json!({ "id": HOST, "label": "web", "address": "10.0.0.5", "username": "root" });
        assert_eq!(endpoint_name(&host, &json!({})), "web (root@10.0.0.5:22)");
        let bare = json!({ "id": HOST, "address": "fe80::1", "port": 2200 });
        assert_eq!(endpoint_name(&bare, &json!({})), "[fe80::1]:2200");
    }

    #[tokio::test]
    async fn test_cancelled_password_question_fails_readably() {
        let s = setup(Script::AskPassword { then_fail: false }, FakeFiles::new(&[]));
        let running = tokio::spawn({
            let b = s.bridge.clone();
            async move { run(b, call("ssh", "test", json!({ "action": "test", "hostId": HOST }))).await }
        });
        let request = sent_event(&s.sent, "mcp:secret").await;
        assert!(s.bridge.dialogs.answer_secret(request["id"].as_str().unwrap(), None));
        let r = running.await.unwrap().unwrap();
        assert_eq!(r, json!({ "ok": false, "error": describe(SshErrorCode::Cancelled) }));
        assert!(s.fake.typed.lock().is_empty());
        no_probe_left(&s);
    }

    /// The coordinator's own limit for a question may end before the one of the dialog: that is no cancel of the user.
    #[tokio::test]
    async fn a_question_that_the_login_did_not_wait_for_is_told_as_unanswered() {
        for install in [false, true] {
            let s = setup(Script::AskPassword { then_fail: false }, FakeFiles::new(&[]));
            let running = tokio::spawn({
                let (b, ctx, host) = (s.bridge.clone(), s.ctx.clone(), host(&s));
                async move {
                    if install {
                        install_key(&b, &ctx, &install_call(), &host, KEY, &public()).await
                    } else {
                        run(b, call("ssh", "test", json!({ "action": "test", "hostId": HOST }))).await
                    }
                }
            });
            let request = sent_event(&s.sent, "mcp:secret").await;
            // The login hears no answer while the dialog is still open, as when the time of the coordinator is up.
            let cell_id = s.fake.sessions.lock()[0].clone();
            let prompt_id = request["prompt"]["id"].as_str().unwrap().to_string();
            pass_on(&link(&s.ctx).coordinator, cell_id, prompt_id, Err(Unanswered));
            let answer = running.await.unwrap();
            if install {
                assert_eq!(answer, Err(OpError::message(NO_ANSWER)));
            } else {
                assert_eq!(answer, Ok(json!({ "ok": false, "error": NO_ANSWER })));
            }
            no_probe_left(&s);
        }
    }

    /// Two agents test the same unknown server: the question is one, so the answer at one of them is the user's answer for
    /// both, and a question whose time was up is unanswered for both.
    #[tokio::test]
    async fn an_answer_given_at_another_login_with_the_same_host_key_is_the_users() {
        let rejected = describe(SshErrorCode::HostKeyRejected);
        for (choice, told) in
            [(Some("cancel"), rejected), (Some("once"), describe(SshErrorCode::Auth)), (None, NO_ANSWER.to_string())]
        {
            let s = setup(Script::AskHostKey { then_fail: true }, FakeFiles::new(&[]));
            let test = || {
                let b = s.bridge.clone();
                tokio::spawn(async move { run(b, call("ssh", "test", json!({ "action": "test", "hostId": HOST }))).await })
            };
            let first = test();
            let request = sent_event(&s.sent, "mcp:secret").await;
            let second = test();
            let shared = tokio::time::timeout(std::time::Duration::from_secs(10), async {
                loop {
                    let other = sent_event(&s.sent, "mcp:secret").await;
                    if other["id"] != request["id"] {
                        return other;
                    }
                    tokio::time::sleep(std::time::Duration::from_millis(5)).await;
                }
            })
            .await
            .expect("the second login asks too");
            assert_eq!(shared["prompt"]["id"], request["prompt"]["id"], "one question for both");
            // Only the dialog of the first login ends.
            let prompt_id = request["prompt"]["id"].as_str().unwrap().to_string();
            let reply = match choice {
                Some("cancel") => Some(None),
                Some(choice) => Some(Some(json!({ "promptId": prompt_id, "hostKey": choice }))),
                None => None,
            };
            if let Some(reply) = reply {
                assert!(s.bridge.dialogs.answer_secret(request["id"].as_str().unwrap(), reply));
            } else {
                let cell_id = s.fake.sessions.lock()[0].clone();
                pass_on(&link(&s.ctx).coordinator, cell_id, prompt_id, Err(Unanswered));
            }
            for login in [first, second] {
                assert_eq!(login.await.unwrap(), Ok(json!({ "ok": false, "error": told })), "{choice:?}");
            }
            no_probe_left(&s);
        }
    }

    #[tokio::test]
    async fn install_key_creates_dir_and_file_with_modes() {
        let files = FakeFiles::new(&[]);
        let s = setup(Script::Ok, files.clone());
        let window = window_answers(&s);
        let r = install_key(&s.bridge, &s.ctx, &install_call(), &host(&s), KEY, &public()).await;
        assert_eq!(r, Ok(json!({ "installed": true, "alreadyPresent": false, "keyIdSet": true })));
        assert_eq!(files.get("/home/root/.ssh"), Some((0o700, None)));
        assert_eq!(files.get("/home/root/.ssh/authorized_keys"), Some((0o600, Some(format!("{}\n", public())))));
        // The host signs in with the key from now on, through the host form's window action.
        let request = window.await.unwrap();
        assert_eq!((request["group"].as_str(), request["action"].as_str()), (Some("ssh"), Some("updateHost")));
        assert_eq!(request["args"], json!({ "action": "updateHost", "hostId": HOST, "keyId": KEY }));
        no_probe_left(&s);
    }

    #[tokio::test]
    async fn install_key_appends_after_a_last_line_without_newline() {
        let files = FakeFiles::new(&[
            ("/home/root/.ssh", 0o750, None),
            ("/home/root/.ssh/authorized_keys", 0o640, Some("ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAAB old")),
        ]);
        let s = setup(Script::Ok, files.clone());
        let window = window_answers(&s);
        let r = install_key(&s.bridge, &s.ctx, &install_call(), &host(&s), KEY, &public()).await.unwrap();
        assert_eq!(r["installed"], true);
        window.await.unwrap();
        // Existing modes are the user's: kept.
        assert_eq!(files.get("/home/root/.ssh").unwrap().0, 0o750);
        let (mode, text) = files.get("/home/root/.ssh/authorized_keys").unwrap();
        assert_eq!(mode, 0o640);
        assert_eq!(text.unwrap(), format!("ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAAB old\n{}\n", public()));
    }

    #[tokio::test]
    async fn install_key_is_idempotent() {
        let before = format!("ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAAB old\nfrom=\"10.0.0.0/8\" ssh-ed25519 {BLOB} laptop\n");
        let files = FakeFiles::new(&[
            ("/home/root/.ssh", 0o700, None),
            ("/home/root/.ssh/authorized_keys", 0o644, Some(before.as_str())),
        ]);
        let s = setup(Script::Ok, files.clone());
        let window = window_answers(&s);
        let r = install_key(&s.bridge, &s.ctx, &install_call(), &host(&s), KEY, &public()).await;
        assert_eq!(r, Ok(json!({ "installed": false, "alreadyPresent": true, "keyIdSet": true })));
        window.await.unwrap();
        assert_eq!(files.writes.load(Ordering::SeqCst), 0);
        assert_eq!(files.get("/home/root/.ssh/authorized_keys"), Some((0o644, Some(before))));
    }

    #[tokio::test]
    async fn install_key_prompts_go_to_secret_dialog() {
        let files = FakeFiles::new(&[]);
        let s = setup(Script::AskPassword { then_fail: false }, files.clone());
        let window = window_answers(&s);
        let running = tokio::spawn({
            let (b, ctx, host) = (s.bridge.clone(), s.ctx.clone(), host(&s));
            async move { install_key(&b, &ctx, &install_call(), &host, KEY, &public()).await }
        });
        let request = type_password(&s).await;
        // The question names the asking cell and the host, in the shape of today's `ssh:prompt`.
        assert_eq!(request["cellName"], "Builder");
        assert_eq!(request["target"], "web (root@10.0.0.5:22)");
        assert_eq!(request["prompt"]["kind"], "password");
        assert_eq!(request["prompt"]["user"], "root");
        assert_eq!(request["prompt"]["endpoint"], "10.0.0.5");
        let r = running.await.unwrap().unwrap();
        assert_eq!(r, json!({ "installed": true, "alreadyPresent": false, "keyIdSet": true }));
        window.await.unwrap();
        // The password went to the login only: not into the result, the events or the state.
        assert_eq!(*s.fake.typed.lock(), [SECRET]);
        let everything = format!("{r} {} {:?}", s.ctx.state.get(), s.sent.lock());
        assert_eq!(everything.matches(SECRET).count(), 0, "{everything}");
        no_probe_left(&s);
    }

    #[tokio::test]
    async fn install_key_leaves_a_host_with_an_identity() {
        let s = setup(Script::Ok, FakeFiles::new(&[]));
        let mut host = host(&s);
        host["identityId"] = json!("00000000-0000-4000-8000-0000000000c1");
        s.ctx
            .state
            .change(
                |st| {
                    let mut st = st.clone();
                    st["sshIdentities"] = json!([{ "id": "00000000-0000-4000-8000-0000000000c1", "username": "ops" }]);
                    Ok(st)
                },
                None,
                false,
            )
            .unwrap();
        let r = install_key(&s.bridge, &s.ctx, &install_call(), &host, KEY, &public()).await.unwrap();
        assert_eq!(r["installed"], true);
        assert_eq!(r["keyIdSet"], false);
        assert!(r["note"].as_str().unwrap().contains("updateIdentity"));
        assert!(s.sent.lock().iter().all(|(e, _)| e != "mcp:app-action"));
    }

    #[tokio::test]
    async fn install_key_needs_a_known_key() {
        let s = setup(Script::Ok, FakeFiles::new(&[]));
        let r = run(s.bridge.clone(), install_call()).await;
        assert!(r.unwrap_err().describe().starts_with("SSH key not found."));
        assert!(s.fake.users.lock().is_empty(), "no login without a key to install");
    }

    #[tokio::test]
    async fn mcp_session_ids_are_routed_to_mcp_sink() {
        let s = setup(Script::Ok, FakeFiles::new(&[]));
        let link = link(&s.ctx);
        let id = "mcp:00000000-0000-4000-8000-0000000000d1".to_string();
        let probe = Probe {
            bridge: Arc::downgrade(&s.bridge),
            cell: "plain".into(),
            target: "web".into(),
            host_key: Arc::default(),
            asking: Arc::default(),
        };
        probes(&s.ctx).probes.lock().insert(id.clone(), probe);
        // A question of an `mcp:` session goes to the main window's dialog for the probe's cell.
        let prompt =
            json!({ "id": "q1", "kind": "password", "user": "root", "endpoint": "10.0.0.5", "canSave": true, "retry": false });
        unimux_ssh::coordinator::CoordinatorEvents::prompt(&*link.events, &id, Some(&prompt));
        let request = sent_event(&s.sent, "mcp:secret").await;
        assert_eq!(request["prompt"], prompt);
        assert_eq!(request["cell"], "plain");
        s.bridge.dialogs.answer_secret(request["id"].as_str().unwrap(), None);
        // The coordinator's commands for `mcp:` ids reach the probes' owner, not the cells' or the SFTP sessions' one.
        let answer = HostCommand::AuthAnswer { id: id.clone(), prompt_id: "p".into(), values: None };
        assert!(link.owners.send(answer));
        let sftp = HostCommand::AuthAnswer {
            id: "sftp:00000000-0000-4000-8000-0000000000d1".into(),
            prompt_id: "p".into(),
            values: None,
        };
        let _ = link.owners.send(sftp);
        assert_eq!(*s.fake.commands.lock(), [id]);
    }

    #[test]
    fn dialog_replies_become_coordinator_answers() {
        let id = "mcp:00000000-0000-4000-8000-0000000000d1";
        let a = answer_of(id, "q", Some(json!({ "promptId": "q", "values": ["pw"], "remember": true })));
        assert!(
            matches!(a, PromptAnswer::Values { ref cell_id, remember: true, ref values, .. } if cell_id == id && values.len() == 1)
        );
        let a = answer_of(id, "q", Some(json!({ "promptId": "q", "hostKey": "save" })));
        assert!(matches!(a, PromptAnswer::HostKey { choice: HostKeyChoice::Save, .. }));
        for cancelled in [
            None,
            Some(json!(null)),
            Some(json!({ "promptId": "other", "values": ["pw"] })),
            Some(json!({ "promptId": "q", "cancel": true })),
            Some(json!({ "promptId": "q", "values": vec!["x"; 11] })),
            Some(json!({ "promptId": "q", "values": ["a".repeat(1025)] })),
            Some(json!({ "promptId": "q", "values": [1] })),
        ] {
            let a = answer_of(id, "q", cancelled.clone());
            assert!(matches!(a, PromptAnswer::Cancel { ref cell_id, .. } if cell_id == id), "{cancelled:?}");
        }
    }

    #[test]
    fn authorized_keys_lines_match_by_type_and_blob() {
        assert_eq!(key_parts(&public()), Some(("ssh-ed25519", BLOB)));
        assert_eq!(key_line(&format!("  {}\r\nsecond line", public())), Some(public()));
        assert_eq!(key_line("not a key"), None);
        assert_eq!(key_line(&format!("ssh-ed25519 {BLOB} a\u{7}b")), None);
        assert_eq!(key_line("-----BEGIN OPENSSH PRIVATE KEY-----"), None);
        let text = format!("# ssh-ed25519 {BLOB}\nno-pty,command=\"x y\" ssh-ed25519 {BLOB} other@host\n");
        assert!(has_key(&text, "ssh-ed25519", BLOB));
        assert!(!has_key(&format!("# ssh-ed25519 {BLOB}\n"), "ssh-ed25519", BLOB));
        assert!(!has_key(&format!("ssh-rsa {BLOB}\n"), "ssh-ed25519", BLOB));
        assert!(!has_key("", "ssh-ed25519", BLOB));
    }
}
