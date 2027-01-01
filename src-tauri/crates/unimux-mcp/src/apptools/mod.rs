//! 1.2.8 app tools: grouped tools (`projects`, `grids`, `ssh`, `databases`, `git`, `notes`, `files`, and since 1.3.0 `usage`,
//! `threads`, `library`, `skills`, `mcpServers`, `agents`, `dashboard`, `routines`, `workflows` and `waits`, each with an `action` field) that let an agent manage unimux the way the user does with the mouse. The server side is here: the registry
//! ([`registry::APP_ACTIONS`]), the schemas ([`schema`]) and the dispatch ([`AppTools::call`]): access, the secret-field
//! fence, the argument check, the pause ([`registry::HELD`]), the user's confirmation, the 5 minute retry memory, progress, the Activity record and
//! the late outcome of a call whose client gave up. What an action does is the app's ([`AppActions`], implemented in
//! `unimux-app/src/mcp_app`): core actions call the registered IPC commands, window actions run in the main window.

pub mod agents_help;
pub mod dashboard_help;
pub mod more;
pub mod registry;
pub mod schema;
pub mod wait_help;
pub mod workflow_help;

#[cfg(any(test, feature = "fake-automation"))]
pub mod fake;
#[cfg(test)]
mod tests;

use std::collections::HashMap;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use futures::FutureExt;
use futures::future::Shared;
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::time::Instant;
use tokio_util::sync::CancellationToken;

use crate::agent_tools::agent_tools_of;
use crate::automation::{Automation, OpError, find_cell};
use crate::tools::{BoxFuture, CallCtx, Progress};
pub use registry::{APP_ACTIONS, GROUPS};

/// Where an action runs.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Runs {
    /// In the app core: the registered IPC commands, called in-process.
    Core,
    /// In the main window: the same `src/shared` functions the UI calls (`src/renderer/src/mcpApp.ts`).
    Window,
}

/// What an action needs before it runs.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Gate {
    /// Never recorded.
    Read,
    /// A change: recorded in Activity.
    Write,
    /// A change the user allows first, unless Settings > Advanced turned the questions off (`agentToolsConfirm`).
    Confirm,
    /// A change the user always allows first (writes to a server, data-changing queries, schedules).
    AlwaysConfirm,
    /// Something on a program of this computer or on a web page: blocked while paused, and it ends with its call, so nothing
    /// happens after a stop. The control and the browser ask the user themselves, whatever the settings say; their steps are
    /// their record.
    Control,
}

/// The kind of an action field (its zod check and JSON Schema type, see [`schema`]).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FieldKind {
    /// An ID: 1-128 characters.
    Id,
    /// A reference that may be cleared: 0-128 characters ("" clears).
    Ref,
    /// A name: trimmed, 1-140 characters.
    Name,
    /// A short text: up to 2000 characters (addresses, URLs, user names, branches, commands).
    Short,
    /// A long text: up to 200 000 characters (a note's text, SQL, a commit message).
    Text,
    /// A whole document: up to 524 288 characters (a dashboard page).
    Doc,
    /// A path: 1-4096 characters.
    Path,
    /// `#rrggbb` or "" (clears).
    Color,
    Int,
    Bool,
    /// A list of strings.
    Strings,
    /// A JSON object, passed on as it is: what is in it checks the action.
    Json,
    /// The questions of `chat ask`: a list of objects, which its handler checks.
    Questions,
    /// A list of other objects, which the handler of the action checks.
    Objects,
    /// One of these strings.
    Choice(&'static [&'static str]),
}

/// A field of an action: name, kind, required.
pub type Field = (&'static str, FieldKind, bool);

/// One app action.
#[derive(Debug)]
pub struct ActionDef {
    pub group: &'static str,
    pub action: &'static str,
    pub runs: Runs,
    pub gate: Gate,
    /// An identical call (same cell, action and arguments) while this one runs, or the first retry within 5 minutes after its
    /// client gave up, gets this call's outcome instead of running again: creating actions and the ones that must never run
    /// twice by accident (push, publish, installKey). A call whose answer arrived is never replayed.
    pub idempotent: bool,
    pub fields: &'static [Field],
    /// The confirmation text of a [`Gate::Confirm`] / [`Gate::AlwaysConfirm`] action: a Polish key of
    /// src/shared/mcpAppMessages.ts with `{target}`.
    pub confirm: Option<&'static str>,
    /// The fields naming what the action acts on, first present one wins ([`target_of`]): every asking action has its own,
    /// so its dialog names the thing it changes. Empty: the first known field of any kind (Activity entries of writes).
    pub target: &'static [&'static str],
}

/// One call of an app action, as the app runs it.
#[derive(Clone)]
pub struct AppCall {
    /// The calling cell, or an Agent mode thread ([`THREAD_ACTOR_PREFIX`]).
    pub cell: String,
    pub group: String,
    pub action: String,
    /// The checked arguments (`action` included; strings trimmed where the field says so).
    pub args: Value,
    /// Reads and the control of programs: the client's cancellation. Changes: never fired (an allowed change finishes even when the client gave up).
    pub cancel: CancellationToken,
    /// The call's progress reporter, when the client asked for progress (long actions may report their own steps).
    pub progress: Option<Progress>,
    /// What the dialog of this call named that the action must still find when it runs ([`ConfirmText::pinned`]; git push:
    /// the folder, its branch and the remote branch). Null when the app pinned nothing.
    pub pinned: Value,
    /// A question of this call ran out of time: the app sets it, so that the agent does not hear that the user refused.
    pub unanswered: Arc<AtomicBool>,
    /// What the user wrote with a no to a question of this call ([`Said::Refused`]): the app sets it, for the agent.
    pub refusal: Arc<Mutex<Option<String>>>,
    /// Fires when nobody waits for this call of an Agent mode thread any more: the question that is open then goes with it. Never
    /// for a cell.
    pub gone: CancellationToken,
    /// The user has to be asked before anything happens, whatever the settings and the handler say by now
    /// ([`AppActions::owes_question`]); false again once they were.
    pub owed: Arc<AtomicBool>,
}

/// What became of a question to the user. Only [`Said::Yes`] lets the action run, and [`Said::YesForTurn`] where the question had
/// that button ([`ConfirmText::turn_key`]).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Said {
    Yes,
    /// Yes, and to all of the same until the turn ends.
    YesForTurn,
    No,
    /// No, with what the agent is to hear about it: the user's own words, marked as theirs.
    Refused(String),
    /// Nobody answered in time.
    Nothing,
}

/// Why a question that ran out of time let nothing happen, for the agent (`reason` beside `denied`). A chat request that ran
/// out says the same (`unimux-chat/src/expired.rs`).
pub const NO_ANSWER: &str = "Nobody answered this request in time. This is not a decision of the user. Do not do it: go on without it, or stop and say what is missing.";
/// The Activity outcome of such a question.
pub const UNANSWERED: &str = "no answer";

/// The answer to a call whose question was not answered with yes.
pub fn denial(said: Said) -> Value {
    match said {
        Said::Nothing => json!({ "denied": true, "reason": NO_ANSWER }),
        Said::Refused(reason) => json!({ "denied": true, "reason": reason }),
        Said::Yes | Said::YesForTurn | Said::No => json!({ "denied": true }),
    }
}

/// The Activity outcome of a denied call.
fn denied_outcome(denial: &Value) -> &'static str {
    if denial["reason"] == NO_ANSWER { UNANSWERED } else { "denied" }
}

/// What a confirmation dialog shows: the action (a Polish key with `{target}`) and its target in plain words.
#[derive(Debug, Clone, PartialEq)]
pub struct ConfirmText {
    pub action_key: &'static str,
    pub target: String,
    /// More parameters of the key, if it has any besides `{target}`.
    pub params: Vec<(&'static str, String)>,
    /// The unified diff of the file the change writes, shown below the question.
    pub diff: Option<String>,
    /// What an agent will be told, shown below the question as it is.
    pub prompt: Option<String>,
    /// The checked arguments of the call: the dialog lists every one, also what the question leaves out or cuts. Null: none.
    pub input: Value,
    /// The part of the window of another program that the act touches. Only a card in a chat can show it.
    pub picture: Option<AskedPicture>,
    /// The `text` of `input` would be typed into a program: a chat shows all of it in the question and keeps it masked and cut.
    pub is_typed: bool,
    /// A code may stand in the question: it is shown, and nothing of its words is written down.
    pub may_be_secret: bool,
    /// The question shows words of another program: a chat has them only while it asks, and nothing of them is written down.
    pub is_from_screen: bool,
    /// What the target names that can change before the action runs (the branch a push takes): [`AppActions::describe`]
    /// sets it, the run gets it as [`AppCall::pinned`] and refuses when it no longer finds it. Null: nothing pinned.
    pub pinned: Value,
    /// The run asks this question itself, once it knows what to name in it, so it is not asked before the run.
    pub asked_by_run: bool,
    /// The argument with the ID of what the question is about: a card names it and leaves the ID out.
    pub about: Option<&'static str>,
    /// What the user has to know beside the question, one sentence each: a key with its parameters.
    pub notes: Vec<(&'static str, Vec<(&'static str, String)>)>,
    /// The files the change runs, with what is in them.
    pub files: Vec<AskedFile>,
    /// The words of the buttons that say yes and no, where the usual ones do not fit the question.
    pub buttons: Option<(&'static str, &'static str)>,
    /// The words of a third button that says yes until the turn ends. A chat alone has it, not the dialog of a cell.
    pub turn_key: Option<&'static str>,
    /// The new agents the question is about. They say all that the call has, so its arguments are not listed again.
    pub agents: Vec<AskedAgent>,
}

/// A new agent of a question ([`ConfirmText::agents`]): what it may do, and what it is told.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AskedAgent {
    /// What the user will call it.
    pub name: String,
    /// The name of its file.
    pub file: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    pub description: String,
    pub provider: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effort: Option<String>,
    /// `None`: the level the user chose for all.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub permission: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub skills: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub mcp_servers: Vec<String>,
    /// `None`: every tool.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tools: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    pub instructions: String,
}

/// A picture of a question ([`ConfirmText::picture`]).
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AskedPicture {
    /// Base64.
    pub data: String,
    pub mime_type: String,
    pub width: u32,
    pub height: u32,
}

/// Only its size: what a window shows gets into no log.
impl std::fmt::Debug for AskedPicture {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "AskedPicture({} x {})", self.width, self.height)
    }
}

/// A file of a question ([`ConfirmText::files`]).
#[derive(Debug, Clone, Default, PartialEq)]
pub struct AskedFile {
    pub path: String,
    /// Its start when `truncated`, nothing when `binary`.
    pub text: String,
    /// The size of the whole file.
    pub bytes: u64,
    pub truncated: bool,
    pub binary: bool,
}

impl ConfirmText {
    pub fn new(action_key: &'static str, target: impl Into<String>) -> Self {
        Self {
            action_key,
            target: target.into(),
            params: Vec::new(),
            diff: None,
            prompt: None,
            input: Value::Null,
            picture: None,
            is_typed: false,
            may_be_secret: false,
            is_from_screen: false,
            pinned: Value::Null,
            asked_by_run: false,
            about: None,
            notes: Vec::new(),
            files: Vec::new(),
            buttons: None,
            turn_key: None,
            agents: Vec::new(),
        }
    }

    /// What the run must still find ([`Self::pinned`]).
    pub fn pin(mut self, pinned: Value) -> Self {
        self.pinned = pinned;
        self
    }

    /// One more parameter of the key (`{name}` in it).
    pub fn with(mut self, name: &'static str, value: impl Into<String>) -> Self {
        self.params.push((name, value.into()));
        self
    }

    /// The change as a unified diff ([`Self::diff`]).
    pub fn with_diff(mut self, diff: impl Into<String>) -> Self {
        self.diff = Some(diff.into());
        self
    }

    /// The arguments of the call ([`Self::input`]).
    pub fn with_input(mut self, input: Value) -> Self {
        self.input = input;
        self
    }

    /// The argument with the ID of what `def` is about ([`Self::about`]): the first one it cannot go without.
    pub fn of(mut self, def: &ActionDef) -> Self {
        self.about = def.fields.iter().find(|(_, kind, required)| *required && *kind == FieldKind::Id).map(|(name, _, _)| *name);
        self
    }

    /// One more sentence beside the question ([`Self::notes`]).
    pub fn note<const N: usize>(mut self, key: &'static str, params: [(&'static str, String); N]) -> Self {
        self.notes.push((key, params.into()));
        self
    }

    /// What an agent will be told ([`Self::prompt`]).
    pub fn with_prompt(mut self, prompt: impl Into<String>) -> Self {
        self.prompt = Some(prompt.into());
        self
    }
}

/// What the app provides to the app tools (implemented by `unimux-app/src/mcp_app::AppBridge`; tests use [`fake::FakeApp`]).
pub trait AppActions: Send + Sync + 'static {
    /// Runs a checked, allowed action and answers with its compact result (`{"denied": true}` when a question the handler
    /// asked itself was denied).
    fn run(&self, call: AppCall, def: &'static ActionDef) -> BoxFuture<'static, Result<Value, OpError>>;
    /// Asks the user: about a cell in a dialog of the main window, about an Agent mode thread in its chat. No answer in time is
    /// [`Said::Nothing`].
    fn confirm(&self, cell: &str, text: ConfirmText) -> BoxFuture<'static, Said>;
    /// One entry of the AI panel's Activity list: outcome `ok`, `denied`, [`UNANSWERED`] or the error text (clipped).
    fn record(&self, cell: &str, group: &str, action: &str, target: &str, outcome: &str);
    /// Who an Agent mode thread is, for its get_context: `{name, projectId, cwd, provider, agent}`, each when known (a cell's
    /// answer comes from the state). `None`: the thread is gone.
    fn thread_info(&self, _thread: &str) -> BoxFuture<'static, Option<Value>> {
        Box::pin(async { None })
    }
    /// A change finished after its client gave up: tell the cell's agent (its MCP inbox) and the user.
    fn late(&self, _cell: &str, _group: &str, _action: &str, _target: &str, _outcome: &Result<Value, OpError>) {}
    /// A [`Gate::Read`] action whose arguments make it a change (a `databases query` that is not read-only, `dashboard pages`
    /// that does more than list). It then runs as one: finished when its client gives up, a retry gets its outcome, recorded in
    /// Activity. Its handler asks the user itself.
    fn changes(&self, _def: &'static ActionDef, _args: &Value) -> bool {
        false
    }
    /// Automation is paused and the call would start the work of an agent: asks the user to end the pause, when the caller is an
    /// agent of theirs. `Ok` once nothing holds the call any more, whoever ended the pause. A refused `agents start` is in
    /// Activity then.
    fn resume(&self, _call: &AppCall) -> BoxFuture<'static, Result<(), OpError>> {
        Box::pin(async { fail(crate::service::PAUSED) })
    }
    /// Whether the agent works without the user: a routine, a workflow or another agent started it. A pause holds its changes.
    fn is_unattended(&self, _actor: &str) -> BoxFuture<'static, bool> {
        Box::pin(async { false })
    }
    /// Whether the provider of an Agent mode thread left out its own question about this call because unimux would ask
    /// ([`crate::approval::ApprovalBridge::vouches`]). Then unimux asks, also when its reason is gone by now. Told once a call;
    /// an error refuses a call that comes too long after.
    fn owes_question(&self, _call: &AppCall) -> Result<bool, OpError> {
        Ok(false)
    }
    /// The profile in the text of a question: by its name, and that its CLI asks nobody when it has full access.
    fn profile_text(&self, state: &Value, profile_id: &str) -> String {
        let profiles = state.get("profiles").and_then(Value::as_array).into_iter().flatten();
        let name = profiles.filter(|profile| profile["id"] == *profile_id).find_map(|profile| profile["name"].as_str());
        name.unwrap_or(profile_id).to_string()
    }
    /// `question` about a text of the agent `from` that goes to the agent `to` (token keys): with what tells the receiver from
    /// others of its name, and with why the user is asked whatever the settings say.
    fn about_receiver(&self, _from: &str, _to: &str, question: ConfirmText) -> BoxFuture<'static, (Gate, ConfirmText)> {
        Box::pin(async move { (Gate::Confirm, question) })
    }
    /// The project of an Agent mode thread (its token key); the state has only those of the cells.
    fn thread_project(&self, _actor: &str) -> Option<String> {
        None
    }
    /// The words of a change's dialog and Activity entry: `text` names the target the way the state does; the app names
    /// what only it knows (a key's label, a known host's address, the folder and branch git acts on) or what the arguments
    /// change (a public repository). An error refuses the call before the user is asked (arguments that name two
    /// different things, a path that is not a worktree of the named project).
    fn describe(
        &self,
        _call: &AppCall,
        _def: &'static ActionDef,
        text: ConfirmText,
    ) -> BoxFuture<'static, Result<ConfirmText, OpError>> {
        Box::pin(async move { Ok(text) })
    }
}

/// The token key of an Agent mode thread is this and the thread's ID; a terminal cell's is its bare ID.
pub const THREAD_ACTOR_PREFIX: &str = "thread:";
pub const DISABLED: &str = "Agent MCP integration is disabled or the cell is no longer available.";
pub const SECRETS: &str = "Secrets cannot be passed through MCP. unimux asks the user for them.";
/// How long a finished change is remembered for a retry (the team tools' IDEMPOTENT_MS).
pub const IDEMPOTENT: Duration = Duration::from_millis(crate::service::IDEMPOTENT_MS as u64);
/// How long a retry waits for a change its first client gave up on before it answers `{"running": true}`.
pub const RETRY_WAIT: Duration = Duration::from_secs(60);
pub const STILL_RUNNING: &str = "Still running from your earlier call; it is not started again. Its outcome goes to your MCP \
inbox (read_inbox) when you have one and to the AI panel's Activity. Retry later to get it.";

/// Whether unimux asks before an agent removes, pushes or writes to servers, by the rule of [`agent_tools_of`].
pub fn confirm_on(state: &Value) -> bool {
    agent_tools_of(&state["settings"]).asks
}

/// Whether a gate asks the user with these settings.
pub fn asks(gate: Gate, state: &Value) -> bool {
    match gate {
        Gate::AlwaysConfirm => true,
        Gate::Confirm => confirm_on(state),
        Gate::Read | Gate::Write | Gate::Control => false,
    }
}

/// True for a group tool name.
pub fn is_group(name: &str) -> bool {
    GROUPS.iter().any(|g| g.name == name)
}

/// The action of a group.
pub fn find(group: &str, action: &str) -> Option<&'static ActionDef> {
    APP_ACTIONS.iter().find(|d| d.group == group && d.action == action)
}

/// A field name that carries a secret (any depth, any case): such arguments are refused before anything else.
fn secret_key(v: &Value) -> bool {
    match v {
        Value::Object(m) => m.iter().any(|(k, v)| {
            let k = k.to_ascii_lowercase();
            ["password", "passphrase", "privatekey", "secret", "token"].iter().any(|s| k.contains(s))
                || k == "otp"
                || secret_key(v)
        }),
        Value::Array(items) => items.iter().any(secret_key),
        _ => false,
    }
}

fn fail<T>(text: impl Into<String>) -> Result<T, OpError> {
    Err(OpError::Message(text.into()))
}

fn clip(text: &str, max: usize) -> String {
    if text.chars().count() <= max { text.to_string() } else { format!("{}...", text.chars().take(max).collect::<String>()) }
}

fn name_in(state: &Value, list: &str, id: &str, field: &str) -> Option<String> {
    state.get(list)?.as_array()?.iter().find(|x| crate::js::is_str(x.get("id"), id))?.get(field)?.as_str().map(str::to_string)
}

fn grid_name(state: &Value, id: &str) -> Option<String> {
    state.get("projects")?.as_array()?.iter().find_map(|p| {
        p.get("tabs")?.as_array()?.iter().find(|t| crate::js::is_str(t.get("id"), id))?.get("name")?.as_str().map(str::to_string)
    })
}

/// The IDs the state names: the field, its list and the name field of an item.
const NAMED: [(&str, &str, &str); 7] = [
    ("projectId", "projects", "name"),
    ("hostId", "sshHosts", "label"),
    ("connectionId", "dbConnections", "name"),
    ("noteId", "notes", "name"),
    ("identityId", "sshIdentities", "label"),
    ("folderId", "projectFolders", "name"),
    ("snippetId", "snippets", "name"),
];

/// The fields an action without its own [`ActionDef::target`] is named by, in this order.
const ANY_TARGET: [&str; 19] = [
    "itemId",
    "projectId",
    "hostId",
    "connectionId",
    "noteId",
    "identityId",
    "folderId",
    "snippetId",
    "gridId",
    "keyId",
    "knownHostId",
    "archivedId",
    "worktreePath",
    "path",
    "dir",
    "url",
    "branch",
    "name",
    "label",
];

/// One field of the arguments in plain words: an ID by its name in the state, else the text. An item without a name is named
/// by its ID.
fn field_text(state: &Value, args: &Value, key: &str) -> Option<String> {
    let id = args.get(key).and_then(Value::as_str).filter(|v| !v.is_empty())?;
    Some(name_of(state, key, id).unwrap_or_else(|| id.to_string()))
}

/// What the state calls the item with the ID `id` in the argument `key`; `None` for one it does not know or that has no name.
pub fn name_of(state: &Value, key: &str, id: &str) -> Option<String> {
    let key = if key == "sshHostId" { "hostId" } else { key };
    let named = match NAMED.iter().find(|(k, _, _)| *k == key) {
        Some((_, list, field)) => name_in(state, list, id, field),
        None if key == "gridId" => grid_name(state, id),
        // A Library item is a note or a prompt; IDs are unique across both.
        None if key == "itemId" => name_in(state, "notes", id, "name").or_else(|| name_in(state, "snippets", id, "name")),
        None => None,
    };
    named.filter(|name| !name.trim().is_empty())
}

/// The caller's own folder (git's default): its worktree, else its start folder, else its project's.
fn own_folder(state: &Value, cell: &str) -> Option<String> {
    let (p, _, c) = find_cell(state, cell)?;
    let text = |v: Option<&Value>| v.and_then(Value::as_str).filter(|s| !s.is_empty()).map(str::to_string);
    text(c.pointer("/worktree/path")).or_else(|| text(c.get("dir"))).or_else(|| text(p.get("path")))
}

/// The target of an action in plain words for the dialog and Activity: the first of the action's own target fields the
/// call has ([`ActionDef::target`]; for an action without them the first known field of any kind), else for git the
/// caller's own folder, else the caller's project. The app may name it better ([`AppActions::describe`]).
pub fn target_of(state: &Value, cell: &str, def: &ActionDef, args: &Value) -> String {
    let keys: &[&str] = if def.target.is_empty() { &ANY_TARGET } else { def.target };
    let text = keys
        .iter()
        .find_map(|k| field_text(state, args, k))
        .or_else(|| (def.group == "git").then(|| own_folder(state, cell)).flatten())
        .or_else(|| find_cell(state, cell).and_then(|(p, _, _)| p.get("name")?.as_str().map(str::to_string)))
        .unwrap_or_default();
    clip(&text, 200)
}

pub const OWN_PROJECT: &str = "An agent cannot remove its own project.";

/// What the server refuses before the user is asked (the handler refuses it too): a dialog for something that cannot run
/// would only make the user answer for nothing.
fn refused(app: &dyn AppActions, state: &Value, cell: &str, def: &ActionDef, args: &Value) -> Option<&'static str> {
    if (def.group, def.action) == ("projects", "remove") {
        let id = args.get("projectId").and_then(Value::as_str)?;
        let is_own = || match find_cell(state, cell) {
            Some((p, _, _)) => crate::js::is_str(p.get("id"), id),
            None => app.thread_project(cell).as_deref() == Some(id),
        };
        if id == "current" || is_own() {
            return Some(OWN_PROJECT);
        }
    }
    None
}

fn is_denied(v: &Value) -> bool {
    v.get("denied") == Some(&Value::Bool(true))
}

type Answer = Shared<BoxFuture<'static, Result<Value, OpError>>>;

struct Entry {
    at: Instant,
    running: bool,
    /// A caller gave up before the answer: the outcome goes to [`AppActions::late`].
    abandoned: bool,
    /// The callers that wait for the answer now.
    waiting: usize,
    /// [`AppCall::gone`], for a thread.
    gone: Option<CancellationToken>,
    answer: Answer,
}

/// A caller that waits for the answer of an entry. An identical call may wait with it: only without any of them is the work
/// abandoned and the question taken back.
struct Waiting(Arc<Mutex<Entry>>);

impl Waiting {
    fn new(entry: Arc<Mutex<Entry>>) -> Self {
        entry.lock().waiting += 1;
        Self(entry)
    }
}

impl Drop for Waiting {
    fn drop(&mut self) {
        let gone = {
            let mut entry = self.0.lock();
            entry.waiting -= 1;
            let is_left = entry.waiting == 0 && entry.running;
            entry.abandoned |= is_left;
            entry.gone.clone().filter(|_| is_left)
        };
        if let Some(gone) = gone {
            gone.cancel();
        }
    }
}

/// Who may use the app tools at all: a cell with MCP, or an Agent mode thread (its token ends with the thread).
fn admitted<A: Automation>(a: &A, actor: &str) -> bool {
    actor.starts_with(THREAD_ACTOR_PREFIX) || a.role_of(actor).is_some()
}

/// The app tools of the server: the app's actions and the retry memory.
pub struct AppTools {
    app: Arc<dyn AppActions>,
    book: Arc<Mutex<HashMap<String, Arc<Mutex<Entry>>>>>,
    /// [`RETRY_WAIT`] (shorter in tests).
    retry_wait: Duration,
}

impl AppTools {
    pub fn new(app: Arc<dyn AppActions>) -> Self {
        Self { app, book: Arc::new(Mutex::new(HashMap::new())), retry_wait: RETRY_WAIT }
    }

    /// The user's question for a change a team tool makes (1.2.8: `snippets remove`), asked like the registry asks for
    /// `gate` (Settings > Advanced may turn [`Gate::Confirm`] off, but not for a call that owes a question, [`Self::owes`]). A
    /// denial is recorded in Activity, and `Err` answers the call. A pause refuses it for an agent that works without the user.
    #[allow(clippy::too_many_arguments)]
    pub async fn team_confirm(
        &self,
        state: &Value,
        cell: &str,
        gate: Gate,
        owed: bool,
        group: &str,
        action: &str,
        text: ConfirmText,
    ) -> Result<(), Value> {
        let target = text.target.clone();
        if crate::service::model::paused(state) && self.app.is_unattended(cell).await {
            self.app.record(cell, group, action, &target, crate::service::PAUSED);
            return Err(json!({ "denied": true, "reason": crate::service::PAUSED }));
        }
        if !owed && !asks(gate, state) {
            return Ok(());
        }
        let said = self.app.confirm(cell, text).await;
        if said == Said::Yes {
            return Ok(());
        }
        let denial = denial(said);
        self.app.record(cell, group, action, &target, denied_outcome(&denial));
        Err(denial)
    }

    /// Whether this call of a team tool owes the user a question ([`AppActions::owes_question`]).
    pub fn owes(&self, cell: &str, tool: &str, args: &Value) -> Result<bool, OpError> {
        self.app.owes_question(&call_of(cell, tool, "", args.clone()))
    }

    /// [`AppActions::resume`] for a call of a team tool.
    pub async fn resume(&self, ctx: &CallCtx, tool: &str, args: &Value) -> Result<(), OpError> {
        let mut call = call_of(&ctx.cell, "team", tool, args.clone());
        if ctx.cell.starts_with(THREAD_ACTOR_PREFIX) {
            call.gone = ctx.cancel.clone();
        }
        self.app.resume(&call).await
    }

    /// [`AppActions::profile_text`].
    pub fn profile_text(&self, state: &Value, profile_id: &str) -> String {
        self.app.profile_text(state, profile_id)
    }

    /// [`AppActions::about_receiver`].
    pub async fn about_receiver(&self, from: &str, to: &str, question: ConfirmText) -> (Gate, ConfirmText) {
        self.app.about_receiver(from, to, question).await
    }

    /// The Activity entry of a team tool's change: `ok` or the error text (clipped like the registry's).
    pub fn team_record(&self, cell: &str, group: &str, action: &str, target: &str, outcome: &Result<Value, OpError>) {
        let outcome = match outcome {
            Ok(_) => "ok".to_string(),
            Err(e) => clip(&e.describe(), 200),
        };
        self.app.record(cell, group, action, target, &outcome);
    }

    /// How long a retry waits for a change its first client gave up on (tests shorten it).
    pub fn with_retry_wait(mut self, wait: Duration) -> Self {
        self.retry_wait = wait;
        self
    }

    /// Refuses a caller without MCP.
    pub(crate) fn access<A: Automation>(&self, a: &A, actor: &str) -> Result<(), OpError> {
        if admitted(a, actor) { Ok(()) } else { fail(DISABLED) }
    }

    /// Who an Agent mode thread is ([`AppActions::thread_info`]).
    pub async fn thread_info(&self, actor: &str) -> Option<Value> {
        self.app.thread_info(actor.strip_prefix(THREAD_ACTOR_PREFIX)?).await
    }

    /// The group tools a cell or thread may see: every one with MCP.
    pub fn listed<A: Automation>(&self, a: &A, cell: &str) -> &'static [Value] {
        if admitted(a, cell) { schema::group_tools() } else { &[] }
    }

    /// Forgets that the call of a group tool owes a question ([`AppActions::owes_question`]): it is refused before it gets there.
    fn forget_question(&self, cell: &str, group: &str, args: &Value) {
        let def = args["action"].as_str().and_then(|action| find(group, action));
        if let Some(parsed) = def.and_then(|def| schema::action_schema(def).parse(args).ok()) {
            let _ = self.owes(cell, group, &parsed);
        }
    }

    /// Runs a group tool for the cell of `ctx`.
    pub async fn call<A: Automation>(&self, a: &A, group: &str, args: Value, ctx: &CallCtx) -> Result<Value, OpError> {
        let state = a.state();
        let cell = ctx.cell.clone();
        self.access(a, &cell)?;
        let names = schema::action_names(group).join(", ");
        let def = match args.get("action") {
            Some(Value::String(action)) => match find(group, action) {
                Some(d) => d,
                None => return fail(format!("Unknown action \"{action}\" for {group}. Valid actions: {names}.")),
            },
            _ => return fail(format!("{group} needs an action: {names}.")),
        };
        // Before the schema: a refused secret is never echoed back in an issue list.
        if secret_key(&args) {
            return fail(SECRETS);
        }
        let parsed = schema::action_schema(def).parse(&args).map_err(OpError::Invalid)?;
        // A read whose arguments change something (a query that writes) runs the way a change does.
        let changes = def.gate == Gate::Read && self.app.changes(def, &parsed);
        let gate = if changes { Gate::Write } else { def.gate };
        let mut call = AppCall { progress: ctx.progress.clone(), ..call_of(&cell, def.group, def.action, parsed) };
        // Before anything refuses the call: a question that is owed belongs to this call and to no later one.
        let owed = self.app.owes_question(&call)?;
        if let Some(text) = refused(&*self.app, &state, &cell, def, &call.args) {
            return fail(text);
        }
        let target = target_of(&state, &cell, def, &call.args);
        call.owed.store(owed, Ordering::SeqCst);
        let is_thread = cell.starts_with(THREAD_ACTOR_PREFIX);
        // Programs of this computer are left alone during a pause, whoever asks.
        if gate == Gate::Control && crate::service::model::paused(&state) {
            return fail(crate::service::PAUSED);
        }
        if matches!(gate, Gate::Read | Gate::Control) {
            call.cancel = ctx.cancel.clone();
            if is_thread {
                call.gone = ctx.cancel.clone();
            }
            let run = self.app.run(call, def).shared();
            return self.wait(run, ctx).await;
        }
        // Nobody asked for it right now, and nobody watches: what the user paused does not go on with it, also not when the
        // questions are turned off. What it shows in its own chat changes nothing; a start hears of the pause below.
        let is_paused = crate::service::model::paused(&state);
        let is_free = def.group == registry::CHAT_GROUP || registry::is_held(def);
        if is_paused && !is_free && self.app.is_unattended(&cell).await {
            self.app.record(&cell, def.group, def.action, &target, crate::service::PAUSED);
            return fail(crate::service::PAUSED);
        }
        // The settings may have changed since the provider left the question to unimux.
        let ask = asks(gate, &state) || owed && matches!(gate, Gate::Confirm | Gate::AlwaysConfirm);
        let key = (def.idempotent || changes)
            .then(|| format!("{cell}\0{}\0{}\0{}", def.group, def.action, unimux_core::js_json::stringify(&call.args)));
        let held = registry::is_held(def) && is_paused;
        let waiting = self.entry(key, def, call, target, Before { held, ask }, is_thread);
        let entry = waiting.0.clone();
        let (answer, retry) = {
            let mut e = entry.lock();
            // A retry of a change still running after its first client gave up takes the outcome over for a while (no inbox
            // message then); still running after that, it answers "running" and the outcome goes to the inbox after all.
            let retry = e.running && e.abandoned;
            e.abandoned &= !retry;
            (e.answer.clone(), retry)
        };
        if !retry {
            return self.wait(answer, ctx).await;
        }
        if let Ok(r) = tokio::time::timeout(self.retry_wait, self.wait(answer, ctx)).await {
            return r;
        }
        let answer = {
            let e = entry.lock();
            if e.running {
                return Ok(json!({ "running": true, "note": STILL_RUNNING }));
            }
            e.answer.clone()
        };
        answer.await
    }

    /// The running or remembered entry of an identical change, else a new one whose work runs as its own task. A finished
    /// change is remembered only when its client gave up before the answer, and only for the first retry: a call whose
    /// answer arrived is never replayed (a second push after a new commit pushes again).
    fn entry(
        &self,
        key: Option<String>,
        def: &'static ActionDef,
        call: AppCall,
        target: String,
        before: Before,
        is_thread: bool,
    ) -> Waiting {
        let now = Instant::now();
        let mut book = self.book.lock();
        book.retain(|_, e| {
            let e = e.lock();
            e.running || now.duration_since(e.at) <= IDEMPOTENT
        });
        if let Some(k) = &key
            && let Some(found) = book.get(k).cloned()
        {
            if !found.lock().running {
                book.remove(k);
            }
            return Waiting::new(found);
        }
        let (tx, rx) = tokio::sync::oneshot::channel::<Result<Value, OpError>>();
        let answer: Answer =
            async move { rx.await.unwrap_or_else(|_| Err(OpError::message("The operation ended before it answered."))) }
                .boxed()
                .shared();
        let gone = is_thread.then(|| call.gone.clone());
        let entry = Arc::new(Mutex::new(Entry { at: now, running: true, abandoned: false, waiting: 0, gone, answer }));
        let waiting = Waiting::new(entry.clone());
        if let Some(k) = &key {
            book.insert(k.clone(), entry.clone());
        }
        let (app, e, book_ref) = (self.app.clone(), entry.clone(), self.book.clone());
        tokio::spawn(async move {
            let (cell, group, action) = (call.cell.clone(), call.group.clone(), call.action.clone());
            let (target, result) = work(app.clone(), call, def, target, before).await;
            let abandoned = {
                let mut ent = e.lock();
                ent.running = false;
                ent.at = Instant::now();
                ent.abandoned
            };
            // Only a finished change whose client left before the answer is replayed to a retry; one whose answer is on its
            // way, a failure or a denial may be run (and asked) again.
            if let Some(k) = key
                && (!abandoned || !matches!(&result, Ok(v) if !is_denied(v)))
            {
                let mut book = book_ref.lock();
                if book.get(&k).is_some_and(|x| Arc::ptr_eq(x, &e)) {
                    book.remove(&k);
                }
            }
            if abandoned {
                app.late(&cell, &group, &action, &target, &result);
            }
            let _ = tx.send(result);
        });
        waiting
    }

    /// Waits for an answer: progress while the client asked for it, the client's cancellation ends the wait (a change keeps
    /// running, its outcome then goes to [`AppActions::late`]). What ends with the call hears of it first, so that it can still
    /// tell what it had done.
    async fn wait(&self, answer: Answer, ctx: &CallCtx) -> Result<Value, OpError> {
        let started = Instant::now();
        let every = ctx.progress_every.max(Duration::from_millis(1));
        let mut tick = tokio::time::interval_at(started + every, every);
        tokio::pin!(answer);
        loop {
            tokio::select! {
                biased;
                r = &mut answer => return r,
                _ = ctx.cancel.cancelled() => return Err(OpError::Aborted),
                _ = tick.tick() => {
                    if let Some(progress) = &ctx.progress {
                        // The user may take longer than any total named before.
                        let waited = started.elapsed();
                        progress(waited.as_secs() as f64, (waited + every).as_secs_f64().ceil().max(600.0), "running".to_string());
                    }
                }
            }
        }
    }
}

fn call_of(cell: &str, group: &str, action: &str, args: Value) -> AppCall {
    AppCall {
        cell: cell.to_string(),
        group: group.to_string(),
        action: action.to_string(),
        args,
        cancel: CancellationToken::new(),
        progress: None,
        pinned: Value::Null,
        unanswered: Arc::default(),
        refusal: Arc::default(),
        gone: CancellationToken::new(),
        owed: Arc::default(),
    }
}

/// What has to be settled before a change runs.
#[derive(Clone, Copy)]
struct Before {
    /// The pause holds it.
    held: bool,
    /// The gate asks the user.
    ask: bool,
}

/// The change itself: the end of a pause that holds it, the user's confirmation when the gate asks, the app's run, the Activity
/// record. Answers the target as the app named it ([`AppActions::describe`]) with the outcome.
async fn work(
    app: Arc<dyn AppActions>,
    mut call: AppCall,
    def: &'static ActionDef,
    target: String,
    Before { held, ask }: Before,
) -> (String, Result<Value, OpError>) {
    let (cell, group, action) = (call.cell.clone(), call.group.clone(), call.action.clone());
    let text = match app.describe(&call, def, ConfirmText::new(def.confirm.unwrap_or_default(), target.clone())).await {
        Ok(text) => text,
        // Refused before anyone is asked: the arguments do not name one thing the action could act on.
        Err(e) => {
            app.record(&cell, &group, &action, &target, &clip(&e.describe(), 200));
            return (target, Err(e));
        }
    };
    let target = text.target.clone();
    // The app writes its own record of a start that the pause held.
    let is_start = def.group == "agents" && matches!(def.action, "start" | "send");
    // Before the question of the action: a yes to that would be for nothing.
    if held && let Err(e) = app.resume(&call).await {
        if !is_start {
            app.record(&cell, &group, &action, &target, &clip(&e.describe(), 200));
        }
        return (target, Err(e));
    }
    // The run checks that what the dialog named still holds (the branch a push takes may change while the user reads it).
    call.pinned = text.pinned.clone();
    if ask && !text.asked_by_run {
        let question = app.confirm(&cell, text.with_input(call.args.clone()).of(def));
        let said = tokio::select! {
            biased;
            said = question => said,
            () = call.gone.cancelled() => Said::Nothing,
        };
        if said != Said::Yes {
            let denial = denial(said);
            app.record(&cell, &group, &action, &target, denied_outcome(&denial));
            return (target, Ok(denial));
        }
        call.owed.store(false, Ordering::SeqCst);
    }
    let result = app.run(call, def).await;
    let outcome = match &result {
        Ok(v) if is_denied(v) => denied_outcome(v).to_string(),
        Ok(_) => "ok".to_string(),
        Err(e) => clip(&e.describe(), 200),
    };
    let has_record = |e: &OpError| is_start && e.describe() == crate::service::PAUSED;
    if !result.as_ref().is_err_and(has_record) {
        app.record(&cell, &group, &action, &target, &outcome);
    }
    (target, result)
}
