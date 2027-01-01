//! Thread index and wire types (contract 5.3), serde camelCase mirrors of `src/shared/chat.ts`. Optional fields (`?` in
//! the contract) are skipped when absent; `T | null` fields serialize as `null`.
use std::collections::BTreeMap;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use unimux_core::usage::TokenCounts;
use unimux_mcp::apptools::{AskedAgent, AskedPicture};
use unimux_providers::ProviderId;

use crate::adapter::{PermissionLevel, UserInput};
use crate::event::{ContextUse, FailKind, ThreadEvent, TitleSource, TurnOrigin};
use crate::ids::{ItemId, ThreadId};
use crate::orchestration::AutomationOrigin;
use crate::talk::{Owed, Talk};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ThreadStatus {
    Idle,
    Starting,
    Resuming,
    Working,
    NeedsYou,
    Stopped,
    Error,
}

/// One thread of the index (`<data>/chat/threads.json`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatThread {
    pub id: ThreadId,
    pub agent_ref: String,
    pub project_id: String,
    pub cwd: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub worktree: Option<ThreadWorktree>,
    /// It is to work in a git worktree of its own that is not made yet: no session starts before.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub worktree_due: Option<DueWorktree>,
    /// It was archived while the index was not sound ([`crate::ChatService::index_is_sound`]), so its worktree stayed: the
    /// first start with a sound one tries to remove it.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub worktree_waits: bool,
    pub title: String,
    pub title_source: TitleSource,
    pub provider: ProviderId,
    pub model: Option<String>,
    /// The effort the user chose for it; `None`: the one the model has by itself.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effort: Option<String>,
    /// The user took back the effort they chose, and the session of the provider still has it.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub effort_due: bool,
    /// 1.3.1: the group of accounts the user chose for it (`settings.accountSwitch.groups`); `None`: the one of its agent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub account_group: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provider_session_id: Option<String>,
    pub permission: PermissionLevel,
    pub status: ThreadStatus,
    pub created_at: i64,
    pub updated_at: i64,
    #[serde(default)]
    pub archived: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent_thread_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub branch_from_item_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub channel_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub spawn: Option<ThreadSpawn>,
    /// The automation that started the thread.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub automation: Option<AutomationOrigin>,
    #[serde(default)]
    pub unread: u32,
    #[serde(default)]
    pub needs_you: bool,
    /// The questions the user has not answered and that no session waits for (`ItemBody::Question`).
    #[serde(default, skip_serializing_if = "is_zero")]
    pub open_questions: u32,
    /// Why the last turn failed while the user did not look at the thread; gone once they do or the next turn starts.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unseen_failure: Option<FailKind>,
    /// Why the status is `error`; `None` also when an earlier build set it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub failure: Option<FailKind>,
    /// What keeps the thread from going on by itself, once it is at rest; gone once the next turn starts.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub standstill: Option<Standstill>,
    /// Its last work was stopped before it was done; gone once the next turn starts.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub stopped: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cost_usd: Option<f64>,
    /// Some turns had no price, so `cost_usd` is less than the thread cost.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub cost_partial: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tokens: Option<TokenCounts>,
    /// How full its conversation is; `None`: nobody knows.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub context: Option<ContextUse>,
    /// The last thing said in it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_message: Option<LastMessage>,
    /// What it waits for the user with. `None` also when the answer is a secret. The text is empty when the program does not say
    /// what it wants.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub asks: Option<ThreadAsk>,
    /// What ended without an answer of the user; gone once they open the chat, write in it or answer there. The text is empty
    /// when it was about a secret or nobody knows what.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub missed: Option<MissedAsk>,
    /// The user wrote in it.
    #[serde(default, skip_serializing_if = "is_false")]
    pub user_wrote: bool,
    /// When it goes on by itself after a usage limit, as the user asked.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resume_at: Option<i64>,
    /// The setting of its agent armed `resume_at`, no click of the user: it ends with the setting.
    #[serde(default, skip_serializing_if = "is_false")]
    pub resume_by_setting: bool,
    /// What it owes to other agents, and how far their messages go.
    #[serde(default, skip_serializing_if = "Talk::is_empty")]
    pub talk: Talk,
    /// The main chat of its agent in its project: at most one open one for each pair of them.
    #[serde(default, skip_serializing_if = "is_false")]
    pub is_main: bool,
    /// Its first message waits until a session is free ([`WhenFull::Wait`]).
    #[serde(default, skip_serializing_if = "is_false")]
    pub waits_for_place: bool,
    /// The user marked it unread from this item on.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unread_from: Option<ItemId>,
    /// Its session began in a terminal or went on in one, so the history of the provider is not unimux's to delete.
    #[serde(default, skip_serializing_if = "is_false")]
    pub adopted: bool,
}

impl ChatThread {
    /// Its place among the other chats, the newest first: a rename, a stop or another model moves none.
    pub fn ordered_at(&self) -> i64 {
        self.last_message.as_ref().map_or(self.updated_at, |last| last.at)
    }

    /// The answers for the user that they have not read. What a program or another agent asked for is theirs to read, unless the
    /// user wrote there too (`asListed` of chatList.ts).
    pub fn letters(&self) -> u32 {
        if self.is_the_users() { self.unread } else { 0 }
    }

    /// Whether the user talks here: they began it or wrote there.
    pub fn is_the_users(&self) -> bool {
        self.user_wrote || self.spawn.is_none() && self.automation.is_none()
    }

    /// Whether the answers it asked other agents for may start it now. Not while the user has stopped it, nor in place of a turn
    /// that a limit or the end of unimux cut off: that one goes on first.
    pub fn takes_answers(&self) -> bool {
        let is_cut = matches!(self.standstill, Some(Standstill::Limit | Standstill::CutOff));
        !self.talk.is_held && !is_cut && self.resume_at.is_none()
    }

    /// Whether a message of another agent would take away what the user still has to go on with here.
    pub fn is_kept_for_the_user(&self) -> bool {
        self.standstill == Some(Standstill::CutOff) || self.resume_at.is_some()
    }
}

/// See [`ChatThread::last_message`]: one line of at most 160 characters, secrets masked.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LastMessage {
    pub from: Speaker,
    pub text: String,
    pub at: i64,
    /// Of a message without text.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<LastMessageKind>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Speaker {
    User,
    Agent,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LastMessageKind {
    Picture,
    File,
}

/// See [`ChatThread::asks`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ThreadAsk {
    pub kind: AskKind,
    pub text: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AskKind {
    Permission,
    Question,
}

/// See [`ChatThread::missed`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MissedAsk {
    pub text: String,
    pub at: i64,
}

/// A question of unimux itself, shown as a card in the chat: message keys and their values, never finished text.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppAsk {
    pub title_key: String,
    #[serde(default)]
    pub params: BTreeMap<String, String>,
    #[serde(default)]
    pub lines: Vec<AppAskLine>,
    /// What the user has to know beside the questions, a sentence each.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub notes: Vec<AppAskLine>,
    /// The files that would run, with what is in them.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub files: Vec<AppAskFile>,
    /// The new agents it is about, all of them or none.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub agents: Vec<AskedAgent>,
    /// The button that refuses has the focus.
    #[serde(default)]
    pub cancel_first: bool,
    /// The words of the buttons, where the usual ones do not fit the question.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub allow_key: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub deny_key: Option<String>,
    /// The words of one more button, between the two: yes to all of the same until the turn ends. Only a question whose asker
    /// keeps such a yes has it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turn_key: Option<String>,
    /// The change as a unified diff.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub diff: Option<String>,
    /// What another agent will be told.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prompt: Option<String>,
    /// What the agent called the tool with: the card shows all of it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub input: Option<serde_json::Value>,
    /// The part of the window of another program that would be used. Only the card has it: never the log ([`crate::typed`]).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub picture: Option<AskedPicture>,
    /// The `text` of `input` would be typed into a program: the log has it masked and cut ([`crate::typed`]).
    #[serde(skip)]
    pub is_typed: bool,
    /// A code may stand in the question: the log has none of its words, only what they are.
    #[serde(skip)]
    pub may_be_secret: bool,
    /// The words of another program are in the question: the log has none of them either.
    #[serde(skip)]
    pub is_from_screen: bool,
    /// The title and the notes of such a question as sentences without these words ([`crate::typed`]).
    #[serde(skip)]
    pub masked: Option<Box<(String, serde_json::Value)>>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppAskLine {
    pub key: String,
    #[serde(default)]
    pub params: BTreeMap<String, String>,
}

/// A file of a question of unimux.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppAskFile {
    pub path: String,
    /// Its start when `truncated`, nothing when `binary`.
    pub text: String,
    /// The size of the whole file.
    pub bytes: u64,
    #[serde(default)]
    pub truncated: bool,
    #[serde(default)]
    pub binary: bool,
}

/// See [`ChatThread::standstill`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Standstill {
    /// Messages wait in the queue until the user lets them go.
    Queue,
    /// The end of unimux cut the last turn off.
    CutOff,
    /// The last turn ended on a usage limit.
    Limit,
}

/// The worktree a thread runs in.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ThreadWorktree {
    pub path: String,
    pub branch: String,
}

/// The worktree a thread waits for.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DueWorktree {
    /// Where Git makes it now, or did when unimux ended: nobody worked in it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub chosen: Option<ThreadWorktree>,
}

/// The same worktree as `ChatDeps` makes and removes it.
pub type WorktreeRef = ThreadWorktree;

/// Who started a thread that an agent asked for, and at which depth (0 = started by the user).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ThreadSpawn {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub by_thread_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub by_cell_id: Option<String>,
    pub depth: u32,
    pub at: i64,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ThreadFilter {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent_ref: Option<String>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub include_archived: bool,
}

/// One line of `<data>/chat/threads/<threadId>.jsonl`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PersistedEvent {
    pub seq: u64,
    pub at: i64,
    pub event: ThreadEvent,
}

/// A page of a thread's events, newest last; `cursor` (`"<file>:<byteOffset>"`) reads the next older page.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ThreadPage {
    pub thread_id: ThreadId,
    pub events: Vec<PersistedEvent>,
    pub cursor: Option<String>,
    pub has_older: bool,
    /// Only on the newest page: it holds everything the `ChatWireBatch`es up to this `seq` brought for the thread and nothing
    /// of the later ones.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub wire_seq: Option<u64>,
}

/// What one window receives on the `chat` port per coalescing window. `seq` grows from batch to batch (one count for every
/// window, so a window may see gaps).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatWireBatch {
    pub seq: u64,
    pub threads: Vec<WireThread>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WireThread {
    pub thread_id: ThreadId,
    pub events: Vec<ThreadEvent>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<ThreadStatus>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartThreadRequest {
    /// The id the thread gets (a new UUID), so that whoever starts it can stop it while the start still waits.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thread_id: Option<ThreadId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent_ref: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provider: Option<ProviderId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effort: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub account_group: Option<String>,
    pub project_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cwd: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub permission: Option<PermissionLevel>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent_thread_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub channel_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub initial_message: Option<UserInput>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub origin: Option<TurnOrigin>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub automation: Option<AutomationOrigin>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub worktree: bool,
    /// Without a first message Git makes the worktree only when the first one comes, as a part of its start: the thread shows
    /// that it starts then and can be stopped. Only the app itself asks for it.
    #[serde(skip)]
    pub worktree_later: bool,
    /// The agent that asks for the thread.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub spawn: Option<SpawnInfo>,
    /// Its first message comes from another agent that gets the answer. Only the app itself asks for it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub owed: Option<Owed>,
    /// What it is to be. A main chat becomes a thread when its agent has an open one in the project, so no message is lost.
    #[serde(default, skip_serializing_if = "StartPlace::is_thread")]
    pub place: StartPlace,
    /// What to do when every session is busy.
    #[serde(default, skip_serializing_if = "WhenFull::is_refuse")]
    pub when_full: WhenFull,
}

/// See [`StartThreadRequest::place`].
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum StartPlace {
    Main,
    #[default]
    Thread,
}

impl StartPlace {
    fn is_thread(&self) -> bool {
        *self == StartPlace::Thread
    }
}

/// See [`StartThreadRequest::when_full`].
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum WhenFull {
    #[default]
    Refuse,
    Wait,
}

impl WhenFull {
    fn is_refuse(&self) -> bool {
        *self == WhenFull::Refuse
    }
}

/// Which agent asks for a thread, and the depth the thread gets; the service keeps it as `ChatThread::spawn`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpawnInfo {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub by_thread_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub by_cell_id: Option<String>,
    pub depth: u32,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelInfo {
    pub id: String,
    pub label: String,
    #[serde(default, skip_serializing_if = "is_false")]
    pub default: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub hidden: bool,
    /// The heading it stands under in a long list.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group: Option<String>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub free: bool,
    /// The efforts it takes, the lowest first.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub efforts: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_effort: Option<String>,
}

/// The models of a provider and where the list comes from.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelList {
    pub source: ModelSource,
    /// When the program told a saved list.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub at: Option<i64>,
    pub models: Vec<ModelInfo>,
    /// Why there is no live one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub problem: Option<ModelProblem>,
    /// The model the settings of the project asked about name for its sessions.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_model: Option<String>,
}

impl ModelList {
    /// The list the program of the provider told now.
    pub fn live(models: Vec<ModelInfo>) -> ModelList {
        let source = if models.is_empty() { ModelSource::None } else { ModelSource::Live };
        ModelList { source, models, ..ModelList::default() }
    }

    /// The names unimux has for the program.
    pub fn known(models: Vec<ModelInfo>) -> ModelList {
        ModelList { source: ModelSource::Known, models, ..ModelList::default() }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ModelSource {
    Live,
    Saved,
    Known,
    #[default]
    None,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ModelProblem {
    NotInstalled,
    SignedOut,
    TooOld,
    Failed,
}

/// `None`: the model the program takes by itself, the effort the model has by itself.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelChoice {
    pub model: Option<String>,
    pub effort: Option<String>,
}

impl ModelChoice {
    /// `model` with its own effort.
    pub fn model(model: Option<String>) -> ModelChoice {
        ModelChoice { model, effort: None }
    }
}

/// The command a terminal cell runs to take a thread over.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum HandoffCommand {
    Resume,
}

/// What "open in terminal" hands to a cell: resume `session_id` of `provider` in `cwd`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalHandoff {
    pub cell_command: HandoffCommand,
    pub provider: ProviderId,
    pub session_id: String,
    pub cwd: String,
}

/// How an agent definition starts a thread (contract 4.5; the agent catalog of 09 fills it).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentLaunchSpec {
    pub agent_ref: String,
    pub provider: ProviderId,
    pub model: Option<String>,
    /// Of [`Self::model`]; `None`: its own default.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effort: Option<String>,
    pub permission: PermissionLevel,
    /// The agent names no level, so [`Self::permission`] is the user's default. Whoever starts it gives it no more than it has.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub is_default_permission: bool,
    pub instructions: String,
    pub skills: Vec<String>,
    /// What the agent is told about its skills. Not in `instructions`: a branch hands those over, and its session is told
    /// this anyway.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub skills_block: Option<String>,
    /// The files that block names. The agent may read them and what is next to them; the renderer has no use for them.
    #[serde(skip)]
    pub skill_files: Vec<PathBuf>,
    pub mcp_servers: Vec<String>,
    pub agents_json: Option<serde_json::Value>,
    /// The subagents of `agents_json` that are not told about their skills, because the command line would be too long.
    #[serde(skip)]
    pub subagents_without_skills: Vec<String>,
    /// Only the servers of `mcp_servers`, none of the CLI's own.
    #[serde(default)]
    pub strict_mcp: bool,
}

impl AgentLaunchSpec {
    /// Everything a session is told: the instructions, then what there is about the skills.
    pub fn told(&self) -> String {
        match &self.skills_block {
            None => self.instructions.clone(),
            Some(block) if self.instructions.trim().is_empty() => block.clone(),
            Some(block) => format!("{}\n\n{block}", self.instructions.trim_end()),
        }
    }
}

fn is_zero(count: &u32) -> bool {
    *count == 0
}

fn is_false(v: &bool) -> bool {
    !*v
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn thread_skips_absent_optionals_and_keeps_nullable_model() {
        let t = ChatThread {
            id: ThreadId("3f2b8c1e-5d4a-4e6b-9c2d-1a7e8f9b0c3d".into()),
            agent_ref: "builtin:claude".into(),
            project_id: "p1".into(),
            cwd: "D:\\demo".into(),
            worktree: None,
            worktree_due: None,
            worktree_waits: false,
            title: "New chat".into(),
            title_source: TitleSource::Auto,
            provider: ProviderId::new("claude").unwrap(),
            model: None,
            effort: None,
            account_group: None,
            effort_due: false,
            context: None,
            provider_session_id: None,
            permission: PermissionLevel::Ask,
            status: ThreadStatus::NeedsYou,
            created_at: 1,
            updated_at: 2,
            archived: false,
            parent_thread_id: None,
            branch_from_item_id: None,
            channel_id: None,
            spawn: Some(ThreadSpawn { by_thread_id: None, by_cell_id: Some("c1".into()), depth: 1, at: 3 }),
            automation: None,
            unread: 0,
            needs_you: true,
            open_questions: 2,
            unseen_failure: Some(FailKind::ProcessExited),
            failure: Some(FailKind::Auth),
            standstill: Some(Standstill::CutOff),
            stopped: true,
            cost_usd: None,
            cost_partial: false,
            tokens: None,
            last_message: None,
            asks: None,
            missed: None,
            user_wrote: false,
            resume_at: None,
            resume_by_setting: false,
            talk: Default::default(),
            is_main: false,
            waits_for_place: false,
            unread_from: None,
            adopted: false,
        };
        let v = serde_json::to_value(&t).unwrap();
        assert_eq!(
            v,
            json!({
                "id": "3f2b8c1e-5d4a-4e6b-9c2d-1a7e8f9b0c3d", "agentRef": "builtin:claude", "projectId": "p1", "cwd": "D:\\demo",
                "title": "New chat", "titleSource": "auto", "provider": "claude", "model": null, "permission": "ask",
                "status": "needsYou", "createdAt": 1, "updatedAt": 2, "archived": false,
                "spawn": { "byCellId": "c1", "depth": 1, "at": 3 }, "unread": 0, "needsYou": true, "openQuestions": 2,
                "unseenFailure": "process-exited", "failure": "auth", "standstill": "cut-off", "stopped": true
            })
        );
        assert_eq!(serde_json::from_value::<ChatThread>(v).unwrap(), t);
    }

    #[test]
    fn what_the_list_shows_of_a_thread_is_optional_and_has_the_renderer_shape() {
        let old = json!({
            "id": "t", "agentRef": "builtin:claude", "projectId": "p1", "cwd": "/work", "title": "", "titleSource": "auto",
            "provider": "claude", "model": null, "permission": "ask", "status": "idle", "createdAt": 1, "updatedAt": 2,
            "archived": false, "unread": 0, "needsYou": false
        });
        let plain: ChatThread = serde_json::from_value(old.clone()).unwrap();
        assert_eq!(serde_json::to_value(&plain).unwrap(), old);
        let mut new = old;
        let more = json!({
            "effort": "high", "effortDue": true, "lastMessage": { "from": "agent", "text": "", "at": 3, "kind": "picture" },
            "asks": { "kind": "permission", "text": "npm test" }, "missed": { "text": "npm test", "at": 4 },
            "userWrote": true, "resumeAt": 5, "resumeBySetting": true, "isMain": true, "waitsForPlace": true,
            "unreadFrom": "t:1:2", "adopted": true, "talk": { "root": { "threadId": "a", "turnId": "a:3" } }
        });
        new.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        let thread: ChatThread = serde_json::from_value(new.clone()).unwrap();
        assert_eq!(thread.last_message.as_ref().and_then(|m| m.kind), Some(LastMessageKind::Picture));
        assert_eq!(serde_json::to_value(&thread).unwrap(), new);
    }

    #[test]
    fn model_lists_and_choices_have_the_renderer_shape() {
        let list = json!({
            "source": "saved", "at": 7, "problem": "signedOut",
            "models": [{ "id": "a", "label": "A", "group": "G", "free": true, "efforts": ["low"], "defaultEffort": "low" }]
        });
        assert_eq!(serde_json::to_value(serde_json::from_value::<ModelList>(list.clone()).unwrap()).unwrap(), list);
        assert_eq!(serde_json::to_value(ModelList::live(Vec::new())).unwrap(), json!({ "source": "none", "models": [] }));
        let choice: ModelChoice = serde_json::from_value(json!({ "model": "a", "effort": null })).unwrap();
        assert_eq!(choice, ModelChoice::model(Some("a".into())));
        assert_eq!(serde_json::to_value(&choice).unwrap(), json!({ "model": "a", "effort": null }));
    }

    #[test]
    fn requests_and_small_types_use_the_renderer_shape() {
        let r: StartThreadRequest =
            serde_json::from_value(json!({ "projectId": "p1", "provider": "codex", "origin": "agent" })).unwrap();
        assert_eq!(r.project_id, "p1");
        assert_eq!(r.origin, Some(TurnOrigin::Agent));
        assert!(!r.worktree);
        assert_eq!(serde_json::to_value(&r).unwrap(), json!({ "projectId": "p1", "provider": "codex", "origin": "agent" }));
        assert_eq!((r.place, r.when_full), (StartPlace::Thread, WhenFull::Refuse));
        let main = json!({ "projectId": "p1", "place": "main", "whenFull": "wait" });
        let r: StartThreadRequest = serde_json::from_value(main.clone()).unwrap();
        assert_eq!((r.place, r.when_full), (StartPlace::Main, WhenFull::Wait));
        assert_eq!(serde_json::to_value(&r).unwrap(), main);
        let m: ModelInfo = serde_json::from_value(json!({ "id": "a", "label": "A", "default": true })).unwrap();
        assert!(m.default && !m.hidden);
        let h = TerminalHandoff {
            cell_command: HandoffCommand::Resume,
            provider: ProviderId::new("codex").unwrap(),
            session_id: "s".into(),
            cwd: "/tmp".into(),
        };
        assert_eq!(
            serde_json::to_value(&h).unwrap(),
            json!({ "cellCommand": "resume", "provider": "codex", "sessionId": "s", "cwd": "/tmp" })
        );
        let page = ThreadPage { thread_id: ThreadId("t".into()), events: vec![], cursor: None, has_older: false, wire_seq: None };
        assert_eq!(
            serde_json::to_value(&page).unwrap(),
            json!({ "threadId": "t", "events": [], "cursor": null, "hasOlder": false })
        );
        let batch = ChatWireBatch {
            seq: 7,
            threads: vec![WireThread { thread_id: ThreadId("t".into()), events: vec![], status: Some(ThreadStatus::Working) }],
        };
        assert_eq!(
            serde_json::to_value(&batch).unwrap(),
            json!({ "seq": 7, "threads": [{ "threadId": "t", "events": [], "status": "working" }] })
        );
        assert_eq!(serde_json::to_value(ThreadFilter::default()).unwrap(), json!({}));
    }
}
