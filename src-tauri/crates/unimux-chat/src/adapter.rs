//! What every provider adapter implements (contract 4.5): the session spec it starts from, the user input it sends, the
//! approval decisions it forwards and the errors it reports. Methods return `BoxFuture` (no async_trait dependency).
use std::collections::BTreeMap;
use std::ffi::OsString;
use std::fmt;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use futures::future::BoxFuture;
use serde::{Deserialize, Serialize};
use unimux_agents::launch::direct::piped_program_with_path;
use unimux_exec::Program;
use unimux_providers::ProviderId;

use crate::content::Found;
use crate::event::{Answer, ApprovedBy, ChatMedia, ContextUse, ThreadEvent};
use crate::ids::{RequestId, ThreadId};
use crate::thread::{ModelChoice, ModelInfo};
use crate::trust::UntrustedFolder;

/// What an adapter can do. `Default` is all false.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AdapterCaps {
    pub steer: bool,
    pub interrupt: bool,
    pub resume: bool,
    pub fork: bool,
    pub models: bool,
    pub approvals: bool,
    pub usage: bool,
    pub limits: bool,
    pub set_mode: bool,
    /// Whether the agent takes pictures. `None`: nobody knows yet, as in what an earlier build wrote.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub images: Option<bool>,
    /// Whether the agent makes the conversation shorter when it is told to ([`ProviderAdapter::compact`]). `None`: what its
    /// kind can do decides (`canCompact` of src/shared/contextUse.ts).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub compact: Option<bool>,
    /// Whether it answers a question beside the conversation ([`ProviderAdapter::ask_aside`]). `None`: as above (`canAskAside`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub side: Option<bool>,
}

impl AdapterCaps {
    /// Every capability on.
    pub fn all() -> AdapterCaps {
        AdapterCaps {
            steer: true,
            interrupt: true,
            resume: true,
            fork: true,
            models: true,
            approvals: true,
            usage: true,
            limits: true,
            set_mode: true,
            images: Some(true),
            compact: Some(true),
            side: Some(true),
        }
    }
}

/// How a message sent during a turn is delivered: after the turn (`queue`) or into it (`steer`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SendMode {
    Queue,
    Steer,
}

/// The permission level of a thread; ordered Ask < Auto < Full.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PermissionLevel {
    Ask,
    Auto,
    Full,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UserInput {
    pub text: String,
    #[serde(default)]
    pub attachments: Vec<Attachment>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Attachment {
    pub kind: AttachmentKind,
    pub path: String,
    #[serde(default)]
    pub mime: Option<String>,
    /// The copy unimux keeps of it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub media: Option<ChatMedia>,
    /// The smaller copy an agent gets of a picture that is too large for it. The chat shows `media`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub small: Option<ChatMedia>,
    /// Where the copy for the agent lies: written by the actor for the adapter alone ([`crate::media::for_agent`]). Never
    /// saved and never sent to a window.
    #[serde(skip)]
    pub copy: Option<PathBuf>,
}

impl Attachment {
    /// The path of a picture that never was a file, or whose file is gone, says nothing: only an agent that sees pictures
    /// can use it. Asks the file system.
    pub fn needs_eyes(&self) -> bool {
        let source = |m: &ChatMedia| m.source_path.as_ref().is_some_and(|path| Path::new(path).is_file());
        self.kind == AttachmentKind::Image && self.media.as_ref().is_some_and(|m| !source(m))
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AttachmentKind {
    Path,
    Image,
}

/// Everything an adapter needs to start or resume one provider session.
#[derive(Clone)]
pub struct SessionSpec {
    pub thread: ThreadId,
    pub provider: ProviderId,
    pub binary: PathBuf,
    pub cwd: PathBuf,
    /// The project's folder: `cwd`, except for a thread in a worktree. Processes shared by a project run here.
    pub project_root: PathBuf,
    pub extra_roots: Vec<PathBuf>,
    /// The `SKILL.md` files the instructions name: the agent may read them and what is next to them, but not write there.
    pub skill_files: Vec<PathBuf>,
    pub model: Option<String>,
    /// Of the model; `None`: its own default. Already checked with `is_effort`.
    pub effort: Option<String>,
    /// The session to resume still has an effort the user has taken back: it gets the one its model has by itself.
    pub effort_due: bool,
    pub permission: PermissionLevel,
    /// The user chose the level since the last session of the chat.
    pub is_level_new: bool,
    /// The provider session id to resume.
    pub resume: Option<String>,
    /// Resume into a new provider session (branching) instead of continuing the old one.
    pub fork: bool,
    pub instructions: Option<String>,
    pub mcp: McpGrant,
    /// `ChatDeps::program_vars`: the PATH and the like, no secrets. `env` wins over it.
    pub base_env: Vec<(String, String)>,
    /// Prefs env and vault secrets: never logged (`Debug` prints the names only).
    pub env: Vec<(String, String)>,
    pub agents_json: Option<serde_json::Value>,
    /// Use only the MCP servers of the grant (Claude `--strict-mcp-config`).
    pub strict_mcp: bool,
}

impl fmt::Debug for SessionSpec {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let env_names: Vec<&str> = self.env.iter().map(|(k, _)| k.as_str()).collect();
        f.debug_struct("SessionSpec")
            .field("thread", &self.thread)
            .field("provider", &self.provider)
            .field("binary", &self.binary)
            .field("cwd", &self.cwd)
            .field("project_root", &self.project_root)
            .field("extra_roots", &self.extra_roots)
            .field("skill_files", &self.skill_files)
            .field("model", &self.model)
            .field("effort", &self.effort)
            .field("permission", &self.permission)
            .field("resume", &self.resume)
            .field("fork", &self.fork)
            .field("instructions", &self.instructions.as_ref().map(|s| s.len()))
            .field("mcp", &self.mcp)
            .field("env", &env_names)
            .field("agents_json", &self.agents_json.is_some())
            .field("strict_mcp", &self.strict_mcp)
            .finish()
    }
}

/// How the provider's program starts with `args`, and what its process gets on top of the app's environment: `base`, then
/// `own`. None when it cannot carry the arguments.
pub(crate) fn piped_start(
    binary: &Path,
    args: &[String],
    base: &[(String, String)],
    own: &[(String, String)],
) -> Option<(Program, Vec<(OsString, OsString)>)> {
    let env: Vec<(OsString, OsString)> = base.iter().chain(own).map(|(name, value)| (name.into(), value.into())).collect();
    let is_path = |name: &OsString| if cfg!(windows) { name.eq_ignore_ascii_case("PATH") } else { name == "PATH" };
    let path = env.iter().rfind(|(name, _)| is_path(name)).map(|(_, value)| value.clone());
    let path = path.or_else(|| std::env::var_os("PATH"));
    Some((piped_program_with_path(binary, args, path.as_deref())?, env))
}

/// The unimux MCP endpoint a session may use, plus the user's MCP servers (`McpServerDef` JSON, contract 8).
#[derive(Clone, Default, PartialEq)]
pub struct McpGrant {
    pub url: String,
    pub token: String,
    pub servers: Vec<serde_json::Value>,
}

impl fmt::Debug for McpGrant {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("McpGrant")
            .field("url", &self.url)
            .field("token", &"<redacted>")
            .field("servers", &self.servers.len())
            .finish()
    }
}

/// What a started session reports back.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SessionStarted {
    pub provider_session_id: String,
    pub model: Option<String>,
    pub caps: AdapterCaps,
}

/// The user's answer to an approval request.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApprovalDecision {
    pub option_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub answers: Option<BTreeMap<String, Answer>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub updated_input: Option<serde_json::Value>,
    /// Who settled the request: the broker says so, never the one who sends the answer.
    #[serde(skip)]
    pub by: Option<ApprovedBy>,
}

/// Where an adapter delivers its events.
pub trait EventSink: Send + Sync {
    fn emit(&self, thread: &ThreadId, event: ThreadEvent);
    /// An event whose pictures the thread has to keep first. A sink that keeps none shows the event without them.
    fn emit_with(&self, thread: &ThreadId, event: ThreadEvent, _found: Found) {
        self.emit(thread, event);
    }
}

/// One provider session behind a thread.
pub trait ProviderAdapter: Send {
    fn caps(&self) -> AdapterCaps;
    fn start(&mut self, spec: SessionSpec, events: Arc<dyn EventSink>) -> BoxFuture<'_, Result<SessionStarted, ChatError>>;
    fn send(&mut self, input: UserInput, mode: SendMode) -> BoxFuture<'_, Result<(), ChatError>>;
    /// The messages of [`SendMode::Steer`] the agent never read, oldest first; the actor takes them when a turn or the
    /// session ends (`is_gone`) and queues them for the next turn. One that the provider still reads by itself after the turn
    /// is only given once the session is gone; none may be left to it after an [`ProviderAdapter::interrupt`].
    fn take_unsent(&mut self, _is_gone: bool) -> Vec<UserInput> {
        Vec::new()
    }
    /// How many messages [`ProviderAdapter::take_unsent`] would give back if the session were gone now.
    fn unsent(&self) -> usize {
        0
    }
    /// Ends the running turn. The request goes out with the call; the answer comes once the turn is over, and the thread takes
    /// commands until then.
    fn interrupt(&mut self) -> BoxFuture<'static, Result<(), ChatError>>;
    fn respond(&mut self, request: RequestId, decision: ApprovalDecision) -> BoxFuture<'_, Result<(), ChatError>>;
    /// The model of the next turn and its effort. `Ok(false)`: a restart with resume applies them. An effort the agent does not
    /// take leaves the model as chosen.
    fn set_model(&mut self, choice: ModelChoice) -> BoxFuture<'_, Result<bool, ChatError>>;
    /// The models the agent told since the last call, all of them; empty when it told nothing new. The actor asks after the
    /// start, a change of the model and every turn.
    fn take_models(&mut self) -> Vec<ModelInfo> {
        Vec::new()
    }
    /// `Ok(false)`: the level is applied by a restart with resume.
    fn set_permission(&mut self, _level: PermissionLevel) -> BoxFuture<'_, Result<bool, ChatError>> {
        Box::pin(std::future::ready(Ok(false)))
    }
    /// Makes the conversation shorter to fit the model. It runs as a turn of its own; the answer comes once the provider took it.
    fn compact(&mut self) -> BoxFuture<'_, Result<(), ChatError>> {
        Box::pin(std::future::ready(Err(ChatError::new(ChatErrorCode::Refused, "this agent does not compact by itself"))))
    }
    /// How full the conversation is, when that is new since the last call; `Some(None)`: not known any more. The actor asks after
    /// the start, every turn and a compaction.
    fn take_context(&mut self) -> Option<Option<ContextUse>> {
        None
    }
    /// Asks about the conversation beside it: nothing of it goes into the conversation and no tool runs. `before`: the earlier
    /// questions and answers of the same panel, oldest first.
    fn ask_aside(&mut self, _question: String, _before: Vec<(String, String)>) -> BoxFuture<'static, Result<String, ChatError>> {
        Box::pin(std::future::ready(Err(ChatError::new(ChatErrorCode::Refused, "this agent takes no side question"))))
    }
    /// Ends the side question under way.
    fn stop_aside(&mut self) {}
    /// Whether the user's answer stands for what the agent asks about on the Auto level because it decides itself, or because the
    /// user told it to ask: unimux then lets nothing through by its own rules ([`crate::consents`]).
    fn asks_on_purpose(&self) -> bool {
        false
    }
    /// Whether the agent only makes a plan now, so that no yes given for its work holds.
    fn is_planning(&self) -> bool {
        false
    }
    fn stop(&mut self) -> BoxFuture<'_, ()>;
    /// Parser counters and similar for the diagnostics view (redacted by the caller).
    fn diagnostics(&self) -> String {
        String::new()
    }
    /// The provider process of the session; one that serves several sessions is told by each of them. `None`: there is none.
    fn pid(&self) -> Option<u32> {
        None
    }
    /// The bytes this side holds for the session: pipe buffers and what the parser keeps of items that are not finished. The
    /// buffers of a shared process count in full for every session on it.
    fn footprint(&self) -> usize {
        0
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ChatErrorCode {
    CapReached,
    VersionBlocked,
    VersionTooOld,
    NotInstalled,
    SignedOut,
    OwnedElsewhere,
    /// The user has not said yet that the files of the folder may start programs (`trust.rs`).
    FolderUntrusted,
    UnknownThread,
    Busy,
    Refused,
    ProcessExited,
    Failed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, thiserror::Error)]
#[serde(rename_all = "camelCase")]
#[error("{code:?}: {message}")]
pub struct ChatError {
    pub code: ChatErrorCode,
    pub message: String,
    /// A key of the message tables that tells the user more than the code does.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub key: Option<String>,
    /// The folder to ask the user about (`folderUntrusted`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub folder: Option<UntrustedFolder>,
}

impl ChatError {
    pub fn new(code: ChatErrorCode, message: impl Into<String>) -> ChatError {
        ChatError { code, message: message.into(), key: None, folder: None }
    }

    pub fn with_key(self, key: &str) -> ChatError {
        ChatError { key: Some(key.to_string()), ..self }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn enums_use_the_contract_json_names() {
        assert_eq!(serde_json::to_value(ChatErrorCode::VersionTooOld).unwrap(), "versionTooOld");
        assert_eq!(serde_json::to_value(PermissionLevel::Full).unwrap(), "full");
        assert_eq!(serde_json::to_value(SendMode::Steer).unwrap(), "steer");
        assert!(PermissionLevel::Ask < PermissionLevel::Auto && PermissionLevel::Auto < PermissionLevel::Full);
    }

    #[test]
    fn caps_default_off_and_all_on() {
        assert_eq!(
            AdapterCaps::default(),
            serde_json::from_value(serde_json::json!({
                "steer": false, "interrupt": false, "resume": false, "fork": false, "models": false,
                "approvals": false, "usage": false, "limits": false, "setMode": false
            }))
            .unwrap()
        );
        let all = serde_json::to_value(AdapterCaps::all()).unwrap();
        assert!(all.as_object().unwrap().values().all(|v| v == true));
        assert_eq!(all.as_object().unwrap().len(), 12);
    }

    #[test]
    fn decisions_and_inputs_read_the_renderer_shape() {
        let d: ApprovalDecision = serde_json::from_value(serde_json::json!({ "optionId": "allow" })).unwrap();
        assert_eq!(d, ApprovalDecision { option_id: "allow".into(), ..Default::default() });
        assert_eq!(serde_json::to_value(&d).unwrap(), serde_json::json!({ "optionId": "allow" }));
        let i: UserInput = serde_json::from_value(serde_json::json!({ "text": "hi" })).unwrap();
        assert!(i.attachments.is_empty());
        let a: Attachment = serde_json::from_value(serde_json::json!({ "kind": "image", "path": "a.png" })).unwrap();
        assert_eq!(serde_json::to_value(&a).unwrap(), serde_json::json!({ "kind": "image", "path": "a.png", "mime": null }));
    }

    #[test]
    fn a_provider_starts_with_the_path_of_the_user_and_node_is_looked_up_on_it() {
        let own = |name: &str, value: &str| vec![(name.to_string(), value.to_string())];
        let native = Path::new(if cfg!(windows) { "C:/x/codex.exe" } else { "/x/codex" });
        let (_, env) = piped_start(native, &[], &own("PATH", "/login"), &own("KEY", "k")).unwrap();
        assert_eq!(env, [("PATH".into(), "/login".into()), ("KEY".into(), "k".into())] as [(OsString, OsString); 2]);
        // What the user set for the provider comes last, so it wins.
        let (_, env) = piped_start(native, &[], &own("PATH", "/login"), &own("PATH", "/mine")).unwrap();
        assert_eq!(env.last().unwrap().1, "/mine");

        #[cfg(windows)]
        {
            let dir = tempfile::tempdir().unwrap();
            let (npm, node) = (dir.path().join("npm"), dir.path().join("node"));
            let script = npm.join("node_modules/codex/bin/codex.js");
            std::fs::create_dir_all(script.parent().unwrap()).unwrap();
            std::fs::create_dir_all(&node).unwrap();
            std::fs::write(&script, "").unwrap();
            std::fs::write(node.join("node.exe"), "").unwrap();
            let shim = npm.join("codex.cmd");
            std::fs::write(
                &shim,
                "@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n\r\nIF EXIST \"%dp0%\\node.exe\" (\r\n  SET \"_prog=%dp0%\\node.exe\"\r\n) ELSE (\r\n  SET \"_prog=node\"\r\n  SET PATHEXT=%PATHEXT:;.JS;=;%\r\n)\r\n\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & \"%_prog%\"  \"%dp0%\\node_modules\\codex\\bin\\codex.js\" %*\r\n",
            )
            .unwrap();
            let base = own("Path", &node.to_string_lossy());
            match piped_start(&shim, &["app-server".into()], &base, &[]).unwrap().0 {
                Program::Args { program, .. } => assert_eq!(program, node.join("node.exe")),
                other => panic!("{other:?}"),
            }
        }
    }

    #[test]
    fn debug_never_prints_secrets() {
        let spec = SessionSpec {
            thread: ThreadId("t".into()),
            provider: ProviderId::new("claude").unwrap(),
            binary: PathBuf::from("claude"),
            cwd: PathBuf::from("."),
            project_root: PathBuf::from("."),
            extra_roots: vec![],
            skill_files: Vec::new(),
            model: None,
            effort: None,
            effort_due: false,
            permission: PermissionLevel::Ask,
            is_level_new: false,
            resume: None,
            fork: false,
            instructions: None,
            mcp: McpGrant { url: "http://127.0.0.1:1/mcp".into(), token: "tok-secret".into(), servers: vec![] },
            base_env: vec![],
            env: vec![("API_KEY".into(), "key-secret".into())],
            agents_json: None,
            strict_mcp: true,
        };
        let s = format!("{spec:?}");
        assert!(s.contains("API_KEY"));
        assert!(!s.contains("tok-secret") && !s.contains("key-secret"));
        assert_eq!(ChatError::new(ChatErrorCode::Busy, "turn running").to_string(), "Busy: turn running");
    }
}
