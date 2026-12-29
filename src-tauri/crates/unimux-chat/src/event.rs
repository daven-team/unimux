//! The normalized chat event model (contract 5.2). Every adapter turns provider output into these events; the TS mirror is
//! `src/shared/chatEvents.ts` and `test/fixtures/chat-events/all-variants.json` pins the JSON of both sides.
//!
//! Serde rules: fields typed `T | null` in the contract serialize as `null`; optional fields (`?`) are skipped when `None`.
use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use unimux_core::usage::TokenCounts;
use unimux_providers::ProviderId;

use crate::adapter::{AdapterCaps, Attachment};
use crate::ids::{ItemId, MediaId, RequestId, TurnId};
use crate::thread::AppAsk;
use crate::usage_feed::CostSource;

/// One event of a thread.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum ThreadEvent {
    SessionReady {
        provider_session_id: String,
        model: Option<String>,
        cwd: String,
        capabilities: AdapterCaps,
    },
    TurnStarted {
        turn_id: TurnId,
        origin: TurnOrigin,
    },
    UserMessage {
        item_id: ItemId,
        text: String,
        attachments: Vec<Attachment>,
    },
    TextDelta {
        item_id: ItemId,
        text: String,
    },
    ReasoningDelta {
        item_id: ItemId,
        text: String,
    },
    ItemStarted {
        item: ChatItem,
    },
    ItemDelta {
        item_id: ItemId,
        output_tail: String,
    },
    ItemCompleted {
        item: ChatItem,
    },
    Approval {
        request: ApprovalRequest,
    },
    ApprovalDone {
        request_id: RequestId,
        decision: ApprovalOutcome,
    },
    Usage {
        turn_id: TurnId,
        model: String,
        tokens: TokenCounts,
        reported_cost_usd: Option<f64>,
        source: UsageEventSource,
        /// What the turn cost and who says so; the thread actor fills both, adapters leave them `None`.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        cost_usd: Option<f64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        cost_source: Option<CostSource>,
    },
    Limits {
        provider: ProviderId,
        windows: Vec<LimitWindow>,
    },
    TurnEnded {
        turn_id: TurnId,
        status: TurnStatus,
        duration_ms: u64,
    },
    QueueChanged {
        items: Vec<QueuedMessage>,
    },
    /// The message whose session starts first, which the queue does not have; `None` once its turn began, it went back into the
    /// queue or was refused. Never in the log.
    Starting {
        message: Option<QueuedMessage>,
        /// Who sent it, when it was not the user.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        origin: Option<TurnOrigin>,
    },
    /// What the provider does between its items. The next item and the end of the turn end it too. Never in the log.
    Activity {
        activity: Activity,
    },
    /// How full the conversation is; `None`: not known any more. The thread keeps the last one (`ChatThread::context`). Never in
    /// the log.
    Context {
        context: Option<ContextUse>,
    },
    TitleChanged {
        title: String,
        source: TitleSource,
    },
    Notice {
        level: NoticeLevel,
        key: String,
        params: BTreeMap<String, String>,
    },
    SessionEnded {
        reason: SessionEndReason,
    },
}

impl ThreadEvent {
    /// The JSON `type` of this event.
    pub fn type_name(&self) -> &'static str {
        match self {
            ThreadEvent::SessionReady { .. } => "sessionReady",
            ThreadEvent::TurnStarted { .. } => "turnStarted",
            ThreadEvent::UserMessage { .. } => "userMessage",
            ThreadEvent::TextDelta { .. } => "textDelta",
            ThreadEvent::ReasoningDelta { .. } => "reasoningDelta",
            ThreadEvent::ItemStarted { .. } => "itemStarted",
            ThreadEvent::ItemDelta { .. } => "itemDelta",
            ThreadEvent::ItemCompleted { .. } => "itemCompleted",
            ThreadEvent::Approval { .. } => "approval",
            ThreadEvent::ApprovalDone { .. } => "approvalDone",
            ThreadEvent::Usage { .. } => "usage",
            ThreadEvent::Limits { .. } => "limits",
            ThreadEvent::TurnEnded { .. } => "turnEnded",
            ThreadEvent::QueueChanged { .. } => "queueChanged",
            ThreadEvent::Starting { .. } => "starting",
            ThreadEvent::Activity { .. } => "activity",
            ThreadEvent::Context { .. } => "context",
            ThreadEvent::TitleChanged { .. } => "titleChanged",
            ThreadEvent::Notice { .. } => "notice",
            ThreadEvent::SessionEnded { .. } => "sessionEnded",
        }
    }

    /// Streaming deltas (`textDelta`, `reasoningDelta`, `itemDelta`): sent on the wire, never persisted.
    pub fn is_delta(&self) -> bool {
        matches!(self, ThreadEvent::TextDelta { .. } | ThreadEvent::ReasoningDelta { .. } | ThreadEvent::ItemDelta { .. })
    }

    /// Whether the log keeps it.
    pub fn is_persisted(&self) -> bool {
        !self.is_delta()
            && !matches!(self, ThreadEvent::Starting { .. } | ThreadEvent::Activity { .. } | ThreadEvent::Context { .. })
    }
}

/// How much of what the model can read at once the conversation takes, in tokens as the provider counts them.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextUse {
    pub used: u64,
    pub window: u64,
    /// Where the provider compacts by itself; `None`: it does not say.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub compact_at: Option<u64>,
}

/// Work of the provider that no item shows.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Activity {
    /// A request failed and is sent again.
    Retry {
        /// Counted from 1.
        attempt: u32,
        /// The attempts there are at most.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        max: Option<u32>,
        /// When it is sent, in milliseconds since 1970.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        next_at: Option<i64>,
    },
    /// The conversation is made shorter to fit the model.
    Compacting,
    None,
}

/// One item of a turn; the body's fields sit next to the common ones in JSON (`kind` tags the body).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatItem {
    pub id: ItemId,
    pub turn_id: TurnId,
    pub started_at: i64,
    pub ended_at: Option<i64>,
    #[serde(flatten)]
    pub body: ItemBody,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum ItemBody {
    AgentMessage {
        text: String,
        /// The pictures the text names.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        media: Vec<ChatMedia>,
    },
    Reasoning {
        text: String,
    },
    Command {
        command: String,
        cwd: String,
        exit_code: Option<i32>,
        output_tail: String,
        duration_ms: Option<u64>,
        /// The provider calls it failed, also when no exit code says so (a timeout).
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        is_error: bool,
        /// The pictures in its result.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        media: Vec<ChatMedia>,
    },
    FileChange {
        changes: Vec<FileChangeEntry>,
    },
    ToolCall {
        server: Option<String>,
        name: String,
        input_summary: String,
        result_summary: Option<String>,
        is_error: bool,
        /// What the call does, when `name` is only its title.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        action: Option<ToolAction>,
        /// The pictures in its result.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        media: Vec<ChatMedia>,
    },
    WebSearch {
        query: String,
        results: Option<Vec<WebSearchResult>>,
    },
    Plan {
        steps: Vec<PlanStep>,
    },
    Subagent {
        name: String,
        description: String,
        status: SubagentStatus,
    },
    /// Pictures and files the chat shows by themselves.
    Media {
        items: Vec<ChatMedia>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        caption: Option<String>,
    },
    /// Questions the agent no longer waits for: the answer goes to it as the next message. Never secret ones.
    Question {
        questions: Vec<ApprovalQuestion>,
        state: QuestionState,
        /// By the id of the question.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        answers: Option<BTreeMap<String, Answer>>,
    },
}

/// What became of a `question` item.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum QuestionState {
    /// It waits for the user.
    Open,
    Answered,
    /// The user wrote something else, or said that it needs no answer.
    Closed,
}

impl ItemBody {
    /// The JSON `kind` of this body.
    pub fn kind_name(&self) -> &'static str {
        match self {
            ItemBody::AgentMessage { .. } => "agentMessage",
            ItemBody::Reasoning { .. } => "reasoning",
            ItemBody::Command { .. } => "command",
            ItemBody::FileChange { .. } => "fileChange",
            ItemBody::ToolCall { .. } => "toolCall",
            ItemBody::WebSearch { .. } => "webSearch",
            ItemBody::Plan { .. } => "plan",
            ItemBody::Subagent { .. } => "subagent",
            ItemBody::Media { .. } => "media",
            ItemBody::Question { .. } => "question",
        }
    }

    /// The pictures and files of this body.
    pub fn media(&self) -> &[ChatMedia] {
        match self {
            ItemBody::AgentMessage { media, .. } | ItemBody::Command { media, .. } | ItemBody::ToolCall { media, .. } => media,
            ItemBody::Media { items, .. } => items,
            _ => &[],
        }
    }
}

/// What a call of an ACP agent does.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolAction {
    /// As the agent says it: `read`, `edit`, `delete`, `move`, `search`, `other` and so on.
    pub kind: String,
    /// The one file or folder it is about.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
}

/// A picture or a file of a chat. unimux keeps a copy of it (`media::MediaStore`), which `id` finds in the thread the item is
/// in: the content itself is never in an event, nor is the place of the copy.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatMedia {
    pub id: MediaId,
    /// The name to show and to save it under (`media::safe_file_name`).
    pub name: String,
    pub mime: String,
    pub size: u64,
    /// Of the content, in lowercase hex.
    pub sha256: String,
    /// The size as it is seen, so of a turned photo after the turn.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub width: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub height: Option<u32>,
    /// More than one: a moving picture. Counted up to `media::FRAMES_COUNTED`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub frames: Option<u32>,
    pub kind: MediaKind,
    pub origin: MediaOrigin,
    /// Where the original lies, as the user reads a path.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_path: Option<String>,
    /// How the text of the message writes it: the whole span.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub src: Option<String>,
    /// The system marked the original as downloaded.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub from_internet: bool,
}

/// Whether the chat can draw it. Decided by its first bytes and its dimensions, never by its name.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum MediaKind {
    Image,
    File,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum MediaOrigin {
    /// The agent showed it on purpose.
    HandedOver,
    /// It was in the result of a tool.
    ToolResult,
    /// The provider made it.
    Generated,
    /// The agent looked at it.
    Viewed,
    /// The answer names it.
    Answer,
    /// The user attached it.
    User,
}

/// One file of a `fileChange` item. `unified_diff` is capped at 200 KB (`truncated` beyond).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileChangeEntry {
    pub path: String,
    pub kind: FileChangeKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub old_path: Option<String>,
    pub unified_diff: String,
    pub stats: FileStats,
    pub truncated: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum FileChangeKind {
    Add,
    Edit,
    Delete,
    Rename,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileStats {
    pub added: u32,
    pub removed: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WebSearchResult {
    pub title: String,
    pub url: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanStep {
    pub text: String,
    pub status: PlanStepStatus,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PlanStepStatus {
    Pending,
    InProgress,
    Done,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SubagentStatus {
    Running,
    Done,
    Failed,
}

/// What started a turn.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TurnOrigin {
    User,
    Queue,
    Routine,
    Workflow,
    Agent,
    Conductor,
    /// The answer to something an agent waited for.
    Wait,
}

/// How a turn ended: `{ "status": "completed" }`, `{ "status": "interrupted" }` or
/// `{ "status": "failed", "kind": FailKind, "message": string, "modelRefused"?: true }`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "status", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum TurnStatus {
    Completed,
    Interrupted,
    Failed {
        kind: FailKind,
        message: String,
        /// The account or the program does not have the model of the thread: another one may work.
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        model_refused: bool,
    },
}

/// Whether an error of a provider says that the model cannot be used; `message` is its words, never those of the agent.
pub(crate) fn refuses_model(message: &str) -> bool {
    let text = message.to_lowercase();
    let says = |any: &[&str]| any.iter().any(|part| text.contains(part));
    says(&[
        "issue with the selected model",
        "model not found",
        "model_not_found",
        "unknown model",
        "invalid model",
        "no such model",
        "not_found_error\",\"message\":\"model:",
    ]) || (text.contains("model")
        && says(&["model is not supported", "does not exist or you do not have access", "do not have access to the model"]))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum FailKind {
    ProcessExited,
    Limit,
    Auth,
    Version,
    Protocol,
    Provider,
}

/// A question to the user: a command, a file change, a tool call, a plan, a free question or a permission change.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApprovalRequest {
    pub request_id: RequestId,
    pub kind: ApprovalKind,
    pub summary: String,
    /// Provider-specific details for the card (command and cwd, diff, tool input); may be `null`.
    #[serde(default)]
    pub details: serde_json::Value,
    pub options: Vec<ApprovalOption>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub questions: Option<Vec<ApprovalQuestion>>,
    /// Unimux itself asks, and not the agent ([`crate::ChatService::ask_app`]). No adapter sets it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub app: Option<Box<AppAsk>>,
}

impl ApprovalRequest {
    /// The questions of an agent that go on as an open item when nobody answers in time. Not those of a form (it has a
    /// schema), whose answer only the waiting request can take, and none of a set with a secret: its answer would be a message.
    pub fn lasting_questions(&self) -> Option<&[ApprovalQuestion]> {
        let questions = self.questions.as_deref().filter(|q| !q.is_empty() && q.iter().all(|q| !q.secret))?;
        (self.kind == ApprovalKind::Question && self.details["requestedSchema"].is_null()).then_some(questions)
    }

    /// Whether an answer of this request must not be written anywhere.
    pub fn has_secret(&self) -> bool {
        self.questions.iter().flatten().any(|q| q.secret)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ApprovalKind {
    Command,
    FileChange,
    Tool,
    Plan,
    Question,
    Permissions,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApprovalQuestion {
    pub id: String,
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub choices: Option<Vec<String>>,
    /// What a choice means, by its text; the choices without a description are left out.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub choice_descriptions: BTreeMap<String, String>,
    /// A word or two that name it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub header: Option<String>,
    /// Whether several choices are an answer.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub multi_select: bool,
    /// Whether the user can answer beside the choices.
    #[serde(default = "yes", skip_serializing_if = "Clone::clone")]
    pub allow_other: bool,
    /// Whether it may stay without an answer although it has choices.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub optional: bool,
    /// The answer is a password or a key: nothing shows or keeps it.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub secret: bool,
}

fn yes() -> bool {
    true
}

/// The answer to one question.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum Answer {
    One(String),
    /// Of a question that takes several choices.
    Many(Vec<String>),
}

impl Answer {
    /// Each text by itself.
    pub fn texts(&self) -> &[String] {
        match self {
            Self::One(text) => std::slice::from_ref(text),
            Self::Many(texts) => texts,
        }
    }

    pub fn joined(&self) -> String {
        self.texts().join(", ")
    }

    pub fn is_empty(&self) -> bool {
        self.texts().iter().all(|text| text.trim().is_empty())
    }
}

impl From<&str> for Answer {
    fn from(text: &str) -> Self {
        Self::One(text.into())
    }
}

impl ApprovalQuestion {
    pub fn new(id: &str, text: &str) -> Self {
        Self {
            id: id.into(),
            text: text.into(),
            choices: None,
            choice_descriptions: BTreeMap::new(),
            header: None,
            multi_select: false,
            allow_other: true,
            optional: false,
            secret: false,
        }
    }

    /// The same question with its short name, when there is one that the text does not say already.
    pub fn with_header(mut self, header: &serde_json::Value) -> Self {
        let header = header.as_str().map(str::trim).filter(|h| !h.is_empty() && *h != self.text);
        self.header = header.map(str::to_string);
        self
    }

    /// `options`: the `[{ label, description? }]` of Claude and Codex; anything else asks for free text.
    pub fn with_options(id: &str, text: &str, options: &serde_json::Value) -> Self {
        let mut choices = Vec::new();
        let mut choice_descriptions = BTreeMap::new();
        for option in options.as_array().into_iter().flatten() {
            let Some(label) = option["label"].as_str() else { continue };
            choices.push(label.to_string());
            if let Some(about) = option["description"].as_str().map(str::trim).filter(|d| !d.is_empty()) {
                choice_descriptions.insert(label.to_string(), about.to_string());
            }
        }
        let choices = Some(choices).filter(|c| !c.is_empty());
        Self { choices, choice_descriptions, ..Self::new(id, text) }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApprovalOption {
    pub id: String,
    pub label: String,
    pub kind: OptionKind,
    /// The parameters of a label that is a message key.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub label_params: BTreeMap<String, String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum OptionKind {
    AllowOnce,
    AllowSession,
    AllowAlways,
    Deny,
    Cancel,
    Answer,
}

/// How an approval was settled.
impl OptionKind {
    pub fn allows(self) -> bool {
        matches!(self, OptionKind::AllowOnce | OptionKind::AllowSession | OptionKind::AllowAlways)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApprovalOutcome {
    pub option_id: String,
    pub kind: OptionKind,
    pub by: ApprovedBy,
    /// What the user answered to the questions of the request; absent when one of them is secret.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub answers: Option<BTreeMap<String, Answer>>,
    /// Why the user refused, in their own words.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ApprovedBy {
    User,
    Timeout,
    Closed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum UsageEventSource {
    ProviderEvent,
    Result,
    Estimate,
}

/// One limit window of a provider account. `kind` is a `UsageWindowKind` of `src/shared/usage.ts` (`5h`, `7d`, ...).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LimitWindow {
    pub kind: String,
    pub used_percent: f64,
    /// Epoch seconds.
    pub resets_at: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
}

/// A message waiting for the current turn to end (the queue lives in Rust).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QueuedMessage {
    pub id: String,
    pub text: String,
    #[serde(default)]
    pub attachments: Vec<Attachment>,
    pub created_at: i64,
    /// The pictures that keep the message in the queue: its agent sees none, and only the user can say what to do with them.
    /// The actor finds them.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub unseen: Vec<MediaId>,
    /// It waits until the user lets it go, however many turns end meanwhile: they stopped the turn before it, or an earlier run
    /// of unimux left it. The actor says so.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub parked: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum NoticeLevel {
    Info,
    Warning,
    Error,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TitleSource {
    Auto,
    Agent,
    User,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum SessionEndReason {
    IdleStop,
    Cap,
    Exit,
    Closed,
    Crashed,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chat_event_json_matches_ts_fixture() {
        let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../test/fixtures/chat-events/all-variants.json");
        let original: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
        let events: Vec<ThreadEvent> = serde_json::from_value(original.clone()).unwrap();
        assert_eq!(serde_json::to_value(&events).unwrap(), original);
        let types: std::collections::BTreeSet<_> = events.iter().map(ThreadEvent::type_name).collect();
        assert_eq!(types.len(), 20);
        let kinds: std::collections::BTreeSet<_> = events
            .iter()
            .filter_map(|e| match e {
                ThreadEvent::ItemStarted { item } | ThreadEvent::ItemCompleted { item } => Some(item.body.kind_name()),
                _ => None,
            })
            .collect();
        assert_eq!(kinds.len(), 10);
    }

    /// The logs of earlier builds do not have it, and an earlier build reads the new ones.
    #[test]
    fn a_refused_model_is_told_only_when_it_is_one() {
        let of = |more: serde_json::Value| {
            let mut status = serde_json::json!({ "status": "failed", "kind": "provider", "message": "m" });
            status.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
            let read: TurnStatus = serde_json::from_value(status.clone()).unwrap();
            assert_eq!(serde_json::to_value(&read).unwrap(), status);
            matches!(read, TurnStatus::Failed { model_refused: true, .. })
        };
        assert!(!of(serde_json::json!({})) && of(serde_json::json!({ "modelRefused": true })));
    }

    #[test]
    fn type_names_match_the_serialized_tag_and_deltas_are_flagged() {
        let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../test/fixtures/chat-events/all-variants.json");
        let events: Vec<ThreadEvent> = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
        for e in &events {
            let v = serde_json::to_value(e).unwrap();
            assert_eq!(v["type"], e.type_name());
            assert_eq!(e.is_delta(), matches!(e.type_name(), "textDelta" | "reasoningDelta" | "itemDelta"));
            if let ThreadEvent::ItemStarted { item } | ThreadEvent::ItemCompleted { item } = e {
                assert_eq!(v["item"]["kind"], item.body.kind_name());
            }
        }
    }

    #[test]
    fn a_question_of_an_older_log_has_the_defaults() {
        let old = serde_json::json!({ "id": "db", "text": "Which?", "choices": ["pg", "sqlite"] });
        let q: ApprovalQuestion = serde_json::from_value(old.clone()).unwrap();
        assert_eq!((q.choices.as_ref().unwrap().len(), q.choice_descriptions.len()), (2, 0));
        assert_eq!((&q.header, q.multi_select, q.allow_other, q.secret), (&None, false, true, false));
        assert_eq!(serde_json::to_value(&q).unwrap(), old);
    }

    #[test]
    fn an_older_line_has_no_media_and_stays_as_it_is() {
        for old in [
            serde_json::json!({ "kind": "agentMessage", "text": "hi" }),
            serde_json::json!({ "kind": "command", "command": "ls", "cwd": "/p", "exitCode": 0, "outputTail": "", "durationMs": 1 }),
            serde_json::json!({ "kind": "toolCall", "server": null, "name": "Read", "inputSummary": "a", "resultSummary": null, "isError": false }),
        ] {
            let body: ItemBody = serde_json::from_value(old.clone()).unwrap();
            assert!(body.media().is_empty());
            assert_eq!(serde_json::to_value(&body).unwrap(), old);
        }
        let old = serde_json::json!({ "kind": "image", "path": "a.png", "mime": null });
        let attachment: Attachment = serde_json::from_value(old.clone()).unwrap();
        assert_eq!((attachment.media.is_none(), serde_json::to_value(&attachment).unwrap()), (true, old));
    }

    #[test]
    fn unknown_fields_are_ignored() {
        let e: ThreadEvent =
            serde_json::from_value(serde_json::json!({ "type": "textDelta", "itemId": "a", "text": "b", "extra": 1 })).unwrap();
        assert_eq!(e, ThreadEvent::TextDelta { item_id: ItemId("a".into()), text: "b".into() });
    }
}
