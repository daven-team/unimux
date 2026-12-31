//! Thread actors: one tokio task per live thread, commands over an `mpsc` channel. The actor owns the thread's adapter,
//! turn, queue and event log. Every event, from the adapter or its own, goes through `emit`: the turn id is stamped and
//! `local:` item ids are rewritten to `<turnId>:<n>` (n from 1; `<turnId>:0` is the user message), the open streaming
//! text is kept for a window's catch-up (capped at `STREAM_CAP`), the event is persisted (deltas are not), the index is
//! updated and the event goes to the wire coalescer.
//!
//! An adapter reports its process ending with `sessionEnded`; the actor then ends an open turn as `failed` with kind
//! `process-exited`. Events of a session the actor already stopped are dropped (each session start bumps a generation).
//! An actor with no session, no turn, no queue and no open approval ends itself.
//!
//! The queue, and a message whose session is still starting, are on disk (`store/queue.rs`); the windows see that message as
//! `starting` until its turn begins. What an earlier run of unimux left there waits (`parked`) until the user sends
//! something, and what stood behind a turn the user stopped until they let the queue go on; messages of automations go past
//! both.
//!
//! Limits and gates (`policy.rs`): a session start checks the binary, the version gate and a live session slot; a crash
//! mid-turn counts towards the crash loop (3 within 60 s: status `error`); a turn failing with kind `auth` stops the
//! session (status `error`); after an account change the session stops once its turn ends and a turn that ended on a
//! limit gets an automatic `continue`.
use std::cell::LazyCell;
use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::time::{Duration, SystemTime};

use futures::FutureExt;
use futures::future::BoxFuture;
use parking_lot::Mutex;
use tokio::sync::{mpsc, oneshot};
use tokio::time::Instant;
use unimux_agents::launch::{beside_codex_instructions, user_mcp};
use unimux_core::usage::{TurnActivity, UsageObservation};
use unimux_mcp::catalog::McpClientKind;
use unimux_providers::{AgentTransport, ProviderId};

use crate::acp::flavor::flavor_for;
use crate::adapter::{
    AdapterCaps, ApprovalDecision, Attachment, ChatError, ChatErrorCode, EventSink, PermissionLevel, ProviderAdapter, SendMode,
    SessionSpec, UserInput,
};
use crate::answer_media::{Shown, copy_new_files, copy_pictures, named_files, picture_spans};
use crate::approvals::WaitingRequest;
use crate::caps::SessionOwner;
use crate::consents::Offer;
use crate::content::{Found, Keeper, Note};
use crate::doing::{Doing, Steps};
use crate::event::{
    Activity, ApprovalOutcome, ApprovalQuestion, ApprovalRequest, ApprovedBy, ChatItem, ChatMedia, FailKind, ItemBody,
    MediaOrigin, NoticeLevel, QueuedMessage, SessionEndReason, ThreadEvent, TitleSource, TurnOrigin, TurnStatus, refuses_model,
};
use crate::expired;
use crate::factory::AdapterContext;
use crate::files::made::Change;
use crate::footprint;
use crate::handoff::{HandoffCommand, PendingBranch, TerminalHandoff, hand_over_allowed, still_ends_at, with_packet};
use crate::ids::{ItemId, MediaId, RequestId, ThreadId, TurnId};
use crate::made::Made;
use crate::media::{MediaOwner, MediaPlace, MediaStore, NO_PICTURES, for_agent, without_pictures};
use crate::models::ModelsOf;
use crate::notices;
use crate::orchestration::{HandOut, TurnEnd, Withdrawal};
use crate::policy::{self, CONTINUE_TEXT, CRASH_LIMIT, VersionGate};
use crate::redact::redact;
use crate::said;
use crate::service::{
    ChatDeps, DIAG_NOTICES, MIN_SECRET_CHARS, RestartWhy, SessionClaims, Shared, project_removed, unknown_thread,
};
use crate::store::queue::{SavedQueue, WaitingMessage};
use crate::store::{EventLog, FLUSH_EVERY, expired_requests, last_turn_seq};
use crate::talk::message_id;
use crate::thread::{AppAsk, ChatThread, ModelChoice, PersistedEvent, Standstill, ThreadAsk, ThreadStatus};
use crate::thread_rules::{is_command, next_title, title_from_message};
use crate::typed;
use crate::usage_feed::{self, LedgerRoute, TurnUsage, add_thread_cost, add_tokens, ledger_route, turn_cost};

mod aside;
mod consent;
mod listed;
mod messages;
mod owed;
mod questions;

pub(crate) use aside::AsideAnswer;
use aside::{Summary, Waking};
use questions::{Answering, Answers};

/// The open streaming text kept per thread for a window's catch-up.
pub(crate) const STREAM_CAP: usize = 256 * 1024;
/// How many sent messages of the queue a thread remembers.
const SENT_IDS: usize = 32;
/// How long the conductor waits for the search for a program before it has its answer: an ordinary search ends in this time,
/// and then the gates have passed too.
const ANSWER_WITHIN: Duration = Duration::from_millis(500);
/// How long the pictures of one event may take to be written. After it the event shows without them: a disk that hangs does not
/// hold the thread.
const KEEP_WITHIN: Duration = Duration::from_secs(10);
/// How long a queued message that the user edits is kept back: a window that is gone does not say that it closed it.
pub(crate) const EDIT_WITHIN: Duration = Duration::from_secs(5 * 60);
/// How long a message waits for the copies of the pictures it names, and the end of a turn for those of its files. The text is
/// on the screen already, and whatever the user asks for meanwhile ends the wait.
const MEDIA_WITHIN: Duration = Duration::from_secs(1);

pub(crate) type Reply<T> = oneshot::Sender<T>;

/// What became of the message of [`Cmd::KeepForOthers`].
pub(crate) enum Kept {
    /// The thread is back and shows it.
    Shown,
    /// The user stopped the wait, or unimux quits: it waits in the queue.
    Queued,
    /// The thread starts or runs already and does not wait for this.
    Not(Before),
}

/// Brings the archived thread of a message back, which may wait for Git: a part of the start, so the thread has the message by
/// then, shows that it starts and can be stopped. An error refuses the start.
pub(crate) type Before = BoxFuture<'static, Result<(), ChatError>>;

/// What a thread actor is asked to do.
pub(crate) enum Cmd {
    /// An event of the adapter of session `generation`.
    Event {
        generation: u64,
        event: ThreadEvent,
        /// The pictures that go with it and are not kept yet.
        found: Found,
    },
    Send {
        input: UserInput,
        mode: SendMode,
        origin: TurnOrigin,
        /// It was refused before, and the thread said why.
        again: bool,
        /// An agent sends it and not the user, whatever `origin` says.
        by_agent: bool,
        /// See [`Before`].
        before: Option<Before>,
        reply: Reply<Result<(), ChatError>>,
    },
    /// A message of the user that goes elsewhere, sent into an archived thread that `before` brings back: kept, shown and
    /// stoppable meanwhile like one that starts a turn.
    KeepForOthers {
        input: UserInput,
        before: Before,
        reply: Reply<Result<Kept, ChatError>>,
    },
    /// A message of the user that went elsewhere: the thread only shows it.
    Record {
        input: UserInput,
        reply: Reply<()>,
    },
    SetQueue {
        items: Vec<QueuedMessage>,
        reply: Reply<Result<(), ChatError>>,
    },
    /// The message waits in the queue until a session is free ([`crate::thread::WhenFull::Wait`]).
    HoldForPlace {
        input: UserInput,
        reply: Reply<()>,
    },
    /// The user wants the queued message `id` to go out before the others, into the running turn when that is possible.
    SendQueued {
        id: String,
        /// See [`Before`].
        before: Option<Before>,
        reply: Reply<Result<(), ChatError>>,
    },
    /// Takes the queued messages that begin with `start` back when they would only wait for the next send.
    Withdraw {
        start: String,
        reply: Reply<Withdrawal>,
    },
    /// Takes the queued messages that begin with `start` back, whatever the thread does; whether there was one.
    Unqueue {
        start: String,
        reply: Reply<bool>,
    },
    Interrupt {
        /// The user pressed stop: their queued messages wait until they go on. A stop of the app lets the queue go on.
        by_user: bool,
        reply: Reply<Result<(), ChatError>>,
    },
    /// See [`crate::service::ChatService::go_on`].
    GoOn {
        turn: TurnId,
        input: UserInput,
        /// Nobody clicked: the time they were promised came.
        by_itself: bool,
        /// See [`Before`].
        before: Option<Before>,
        reply: Reply<Result<(), ChatError>>,
    },
    /// The user edits the queued message `id`, or no longer does.
    HoldQueued {
        id: Option<String>,
        reply: Reply<Result<(), ChatError>>,
    },
    /// [`EDIT_WITHIN`] is over for an edit.
    EditOver,
    SetModel {
        choice: ModelChoice,
        reply: Reply<Result<(), ChatError>>,
    },
    SetPermission {
        level: PermissionLevel,
        reply: Reply<Result<(), ChatError>>,
    },
    Close {
        /// The user puts the thread away: nothing of it waits for them any more.
        for_good: bool,
        reply: Reply<()>,
    },
    /// Takes the thread out of the index when it has nothing: its first message was refused. Whether it is gone; `false` when
    /// it took another message meanwhile, which then goes on.
    Discard {
        reply: Reply<bool>,
    },
    /// After [`Cmd::Close`]: the thread is removed for good. The actor ends and holds none of its files when the answer comes.
    Leave {
        reply: Reply<()>,
    },
    /// A terminal cell takes the conversation over.
    HandOver {
        reply: Reply<Result<TerminalHandoff, ChatError>>,
    },
    Rename {
        title: String,
        reply: Reply<()>,
    },
    /// See [`crate::service::ChatService::compact`].
    Compact {
        reply: Reply<Result<(), ChatError>>,
    },
    /// See [`crate::service::ChatService::ask_aside`]. The reply is the answer on its way: the thread does not wait for it.
    AskAside {
        question: String,
        /// The earlier questions of the panel and their answers, the oldest first.
        before: Vec<(String, String)>,
        reply: Reply<Result<AsideAnswer, ChatError>>,
    },
    /// The side question ended, however it did.
    AsideOver,
    /// See [`crate::service::ChatService::show_media`].
    ShowMedia {
        items: Vec<ChatMedia>,
        caption: Option<String>,
        reply: Reply<Result<Vec<ChatMedia>, ChatError>>,
    },
    /// See [`crate::service::ChatService::ask_later`].
    AskLater {
        questions: Vec<ApprovalQuestion>,
        reply: Reply<Result<(), ChatError>>,
    },
    /// See [`crate::service::ChatService::answer_question`].
    AnswerQuestion {
        item: ItemId,
        answers: Option<Answers>,
        /// See [`Before`].
        before: Option<Before>,
        reply: Reply<Result<(), ChatError>>,
    },
    /// The newest page has this many open questions, and not as many were known.
    RecountQuestions {
        open: usize,
    },
    /// See [`crate::service::ChatService::is_user_turn`].
    IsUserTurn {
        reply: Reply<bool>,
    },
    /// "Stop all agents" in a thread that no agent started: what it does for others ends ([`Actor::drops_messages`]). The reply:
    /// whether there was something.
    StopForAgents {
        reply: Reply<bool>,
    },
    /// The chat that sent these messages of agents wants no more of them ([`crate::service::ChatService::stop_helpers`]); the rest
    /// of the work goes on. The reply: whether there was something.
    StopMessages {
        ids: Vec<String>,
        reply: Reply<bool>,
    },
    /// The thread took the message `id` of another agent ([`crate::talk::OwedState::Sending`]).
    OwedSent {
        id: String,
    },
    /// The user takes a message out of the chat for good.
    DeleteMessage {
        item: ItemId,
        reply: Reply<Result<(), ChatError>>,
    },
    /// What the newest page of the thread needs besides the log on disk.
    Tail {
        reply: Reply<TailSnapshot>,
    },
    /// The time of [`ChatThread::resume_at`] came, and `error` kept the thread from going on.
    NotResumed {
        error: ChatError,
    },
    /// The service has something to say in the thread.
    Notice {
        level: NoticeLevel,
        key: String,
        params: BTreeMap<String, String>,
    },
    /// The broker settled a request of this thread (user, timeout or closed).
    ApprovalDone {
        id: RequestId,
        outcome: ApprovalOutcome,
    },
    /// The decision of a request goes to the adapter of session `generation` under the adapter's own request id.
    Decided {
        generation: u64,
        adapter_id: RequestId,
        decision: ApprovalDecision,
    },
    /// The provider asks through the `approval` MCP tool to run `tool`. Dropping `reply` says that no session runs.
    ToolApproval {
        tool: String,
        request: ApprovalRequest,
        reply: Reply<ToolVerdict>,
    },
    /// See [`crate::service::ChatService::ask_app`]. Dropping `reply` says that no session runs.
    AskApp {
        ask: AppAsk,
        reply: Reply<WaitingRequest>,
    },
    /// Stop an idle session (the cap or the idle sweep); a session that is busy again keeps running.
    Stop {
        why: StopWhy,
    },
    /// The session must not go on with the process it has.
    Restart {
        why: RestartWhy,
        /// Answered once an idle session has stopped, at once for a working one.
        reply: Reply<()>,
    },
    /// "Stop all agents": like `Close`; answers whether a session was live, or only starting (`starting`, which the actor sets).
    StopByUser {
        starting: bool,
        /// Whoever waits for an answer hears of the stop. Else nobody does: that would only start the next agent.
        is_told: bool,
        reply: Reply<bool>,
    },
    /// App exit: deny approvals, end an open turn `interrupted`, stop the session and write the log.
    Shutdown {
        reply: Reply<()>,
    },
    /// The pictures and files of an answer in `turn_id` whose copies took longer than [`MEDIA_WITHIN`].
    LateMedia {
        turn_id: TurnId,
        items: Vec<ChatMedia>,
    },
    /// The user allowed something for good in another thread.
    ConsentGiven,
    /// The bytes the actor and its adapter hold now.
    #[cfg_attr(not(any(test, feature = "footprint")), allow(dead_code))]
    Footprint {
        reply: Reply<usize>,
    },
}

impl Cmd {
    /// Whether nobody notices when the command waits for the pictures of an answer. All others the user or the app waits for.
    fn has_time(&self) -> bool {
        use Cmd::{
            ApprovalDone, AsideOver, AskApp, ConsentGiven, Decided, EditOver, Event, LateMedia, Notice, OwedSent, Stop,
            ToolApproval,
        };
        matches!(
            self,
            Event { .. }
                | ApprovalDone { .. }
                | AsideOver
                | AskApp { .. }
                | ConsentGiven
                | Decided { .. }
                | EditOver
                | LateMedia { .. }
                | Notice { .. }
                | OwedSent { .. }
                | Stop { .. }
                | ToolApproval { .. }
        )
    }
}

/// The answer to `Cmd::ToolApproval`.
pub(crate) enum ToolVerdict {
    /// The user allowed it for good, or the level of the thread does.
    Allowed,
    /// The user is asked, with what the card offers for good.
    Asked(WaitingRequest, Option<Offer>),
}

/// Where a thread stands at one point of its stream, for its newest page.
pub(crate) struct TailSnapshot {
    /// Everything before this point has a lower `seq` in the log.
    pub next_seq: u64,
    /// Events the log could not write yet (the disk is full, the file is locked).
    pub unflushed: Vec<PersistedEvent>,
    /// The last `sessionReady`, and the queue while something waits in it: both may be older than the page.
    pub standing: Vec<ThreadEvent>,
    /// The items still streaming, with their text so far.
    pub running: Vec<ChatItem>,
    /// The message whose session starts first.
    pub starting: Option<WaitingMessage>,
    /// What the provider does between its items, and since when.
    pub activity: Option<(i64, Activity)>,
    /// The turn that only sums the conversation up, and since when: the log does not have it.
    pub compaction: Option<(i64, TurnId)>,
    /// The last `ChatWireBatch` that brings something from before this point.
    pub wire_seq: u64,
}

/// Why an idle session is asked to stop.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum StopWhy {
    /// Room for another session under `maxLiveSessions`.
    Cap,
    /// Idle for `minutes`.
    Idle { minutes: u32 },
}

/// The service's end of an actor.
pub(crate) struct ActorHandle {
    pub tx: mpsc::UnboundedSender<Cmd>,
    pub id: u64,
    pub open: Arc<Mutex<OpenStreams>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum StreamKind {
    Text,
    Reasoning,
    /// The output tail of a running item (`itemDelta`), replaced on every delta.
    Tail,
}

#[derive(Debug)]
struct OpenItem {
    id: ItemId,
    kind: StreamKind,
    text: String,
    /// The item as it started, its text moved to `text`; `None` for deltas without an `itemStarted`.
    started: Option<ChatItem>,
    /// The cap dropped the start of `text`.
    cut: bool,
}

impl OpenItem {
    /// The item with its text so far.
    fn running(&self) -> Option<ChatItem> {
        let mut item = self.started.clone()?;
        if let Some((_, text)) = streamed(&mut item.body) {
            text.clone_from(&self.text);
        }
        Some(item)
    }
}

/// The text of an item body that deltas change.
fn streamed(body: &mut ItemBody) -> Option<(StreamKind, &mut String)> {
    match body {
        ItemBody::AgentMessage { text, .. } => Some((StreamKind::Text, text)),
        ItemBody::Reasoning { text } => Some((StreamKind::Reasoning, text)),
        ItemBody::Command { output_tail, .. } => Some((StreamKind::Tail, output_tail)),
        _ => None,
    }
}

/// The items still streaming with their text, for `set_visible` catch-up and the newest page.
#[derive(Debug, Default)]
pub(crate) struct OpenStreams {
    items: Vec<OpenItem>,
    bytes: usize,
    activity: Option<(i64, Activity)>,
}

impl OpenStreams {
    /// The messages and thoughts still streaming, ended at `now` with the text so far.
    fn ended_texts(&self, turn: &TurnId, now: i64) -> Vec<ChatItem> {
        let ended = |i: &OpenItem| {
            let text = if i.cut { format!("[...]\n{}", i.text) } else { i.text.clone() };
            let body = match i.kind {
                StreamKind::Text => ItemBody::AgentMessage { text, media: Vec::new() },
                StreamKind::Reasoning => ItemBody::Reasoning { text },
                StreamKind::Tail => return None,
            };
            let started_at = i.started.as_ref().map_or(now, |item| item.started_at);
            Some(ChatItem { id: i.id.clone(), turn_id: turn.clone(), started_at, ended_at: Some(now), body })
        };
        self.items.iter().filter(|i| !i.text.is_empty()).filter_map(ended).collect()
    }

    fn on_event(&mut self, event: &ThreadEvent) {
        match event {
            ThreadEvent::TextDelta { item_id, text } => self.append(item_id, StreamKind::Text, text),
            ThreadEvent::ReasoningDelta { item_id, text } => self.append(item_id, StreamKind::Reasoning, text),
            ThreadEvent::ItemDelta { item_id, output_tail } => self.replace(item_id, output_tail),
            ThreadEvent::ItemStarted { item } => self.start(item.clone()),
            ThreadEvent::ItemCompleted { item } => {
                let id = &item.id;
                self.items.retain(|i| &i.id != id);
                self.recount();
            }
            ThreadEvent::TurnStarted { .. } | ThreadEvent::TurnEnded { .. } | ThreadEvent::SessionEnded { .. } => {
                self.items.clear();
                self.bytes = 0;
            }
            _ => {}
        }
    }

    /// Keeps what the provider does until an item or the end of the turn follows.
    fn note_activity(&mut self, event: &ThreadEvent, now: i64) {
        self.activity = match event {
            // The user settles a question, and the provider still does what it did.
            ThreadEvent::ItemStarted { item: ChatItem { body: ItemBody::Question { .. }, .. } }
            | ThreadEvent::ItemCompleted { item: ChatItem { body: ItemBody::Question { .. }, .. } } => return,
            ThreadEvent::Activity { activity: Activity::None }
            | ThreadEvent::ItemStarted { .. }
            | ThreadEvent::ItemCompleted { .. }
            | ThreadEvent::TurnStarted { .. }
            | ThreadEvent::TurnEnded { .. }
            | ThreadEvent::SessionEnded { .. } => None,
            ThreadEvent::Activity { activity } => Some((now, activity.clone())),
            _ => return,
        };
    }

    /// An item starts, or starts again with its newest content.
    fn start(&mut self, mut item: ChatItem) {
        let Some((kind, text)) = streamed(&mut item.body) else { return };
        let text = std::mem::take(text);
        let open = OpenItem { id: item.id.clone(), kind, text, started: Some(item), cut: false };
        match self.items.iter_mut().find(|i| i.id == open.id) {
            Some(known) => *known = open,
            None => self.items.push(open),
        }
        self.recount();
        self.trim();
    }

    fn append(&mut self, id: &ItemId, kind: StreamKind, text: &str) {
        match self.items.iter_mut().find(|i| &i.id == id && i.kind == kind) {
            Some(item) => item.text.push_str(text),
            None => self.items.push(OpenItem { id: id.clone(), kind, text: text.to_string(), started: None, cut: false }),
        }
        self.bytes += text.len();
        self.trim();
    }

    fn replace(&mut self, id: &ItemId, tail: &str) {
        match self.items.iter_mut().find(|i| &i.id == id && i.kind == StreamKind::Tail) {
            Some(item) => item.text = tail.to_string(),
            None => {
                let (id, kind, text) = (id.clone(), StreamKind::Tail, tail.to_string());
                self.items.push(OpenItem { id, kind, text, started: None, cut: false });
            }
        }
        self.recount();
        self.trim();
    }

    fn recount(&mut self) {
        self.bytes = self.items.iter().map(|i| i.text.len()).sum();
    }

    /// Drops the oldest text until the cap holds (the newest text is what a window shows).
    fn trim(&mut self) {
        for item in &mut self.items {
            if self.bytes <= STREAM_CAP {
                break;
            }
            let mut cut = (self.bytes - STREAM_CAP).min(item.text.len());
            while !item.text.is_char_boundary(cut) {
                cut += 1;
            }
            item.text.drain(..cut);
            item.cut |= cut > 0;
            self.bytes -= cut;
        }
        self.items.retain(|i| i.started.is_some() || !i.text.is_empty());
    }

    /// The open text, in the order the items started: each item as an `itemStarted` with its text so far, which puts a
    /// window right whatever part of the text it already has. An item that never started comes as a delta.
    pub fn catch_up(&self) -> Vec<ThreadEvent> {
        self.items
            .iter()
            .filter(|i| !i.text.is_empty())
            .map(|i| match (i.running(), i.kind) {
                (Some(item), _) => ThreadEvent::ItemStarted { item },
                (None, StreamKind::Text) => ThreadEvent::TextDelta { item_id: i.id.clone(), text: i.text.clone() },
                (None, StreamKind::Reasoning) => ThreadEvent::ReasoningDelta { item_id: i.id.clone(), text: i.text.clone() },
                (None, StreamKind::Tail) => ThreadEvent::ItemDelta { item_id: i.id.clone(), output_tail: i.text.clone() },
            })
            .collect()
    }

    /// The items still streaming, with their text so far.
    fn running(&self) -> Vec<ChatItem> {
        self.items.iter().filter_map(OpenItem::running).collect()
    }

    /// Bytes of open text, at most `STREAM_CAP`.
    #[cfg(test)]
    pub fn bytes(&self) -> usize {
        self.bytes
    }

    /// The bytes held in memory.
    fn buffered_bytes(&self) -> usize {
        let started = |i: &OpenItem| i.started.as_ref().map_or(0, footprint::item);
        self.items.iter().map(|i| size_of::<OpenItem>() + i.id.0.capacity() + i.text.capacity() + started(i)).sum()
    }
}

/// The adapter's way into its actor.
struct ActorSink {
    tx: mpsc::UnboundedSender<Cmd>,
    generation: u64,
}

impl EventSink for ActorSink {
    fn emit(&self, thread: &ThreadId, event: ThreadEvent) {
        self.emit_with(thread, event, Found::default());
    }

    fn emit_with(&self, _thread: &ThreadId, event: ThreadEvent, found: Found) {
        let _ = self.tx.send(Cmd::Event { generation: self.generation, event, found });
    }
}

/// Where the thread's provider session stands.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Phase {
    /// No process; the status to show (`idle`, `stopped` or `error`).
    Down(ThreadStatus),
    /// What comes before the gates of a start: the worktree Git makes for the thread, then the search for the provider's
    /// program.
    Searching {
        resume: bool,
    },
    Starting {
        resume: bool,
    },
    Live,
}

struct Session {
    provider_session_id: String,
    /// The model and the effort it was told to take.
    asked: ModelChoice,
    /// What the models its agent tells belong to.
    models_of: ModelsOf,
    caps: AdapterCaps,
    permission: PermissionLevel,
}

struct OpenTurn {
    id: TurnId,
    origin: TurnOrigin,
    /// The user started it or wrote into it.
    has_user: bool,
    /// It was told to stop, and its end is on the way.
    is_stopping: bool,
    started_ms: i64,
    /// The newest message of the agent, for the observers.
    last_text: Option<String>,
    /// The agent handed files over, so none is looked for in its answer.
    has_handed_over: bool,
    /// The messages of other agents it answers, by id ([`crate::talk::Owed`]).
    owes: Vec<String>,
    /// A message of another agent began it, not an answer to this one.
    is_for_agent: bool,
    /// The files it made or changed, for the agent that asked for it.
    made: Made,
    /// The pictures and files the turn shows.
    shown: Shown,
    next_item: u32,
    locals: HashMap<String, ItemId>,
    /// The provider only sums the conversation up. `None` for a turn of the conversation.
    compaction: Option<Summary>,
}

impl OpenTurn {
    fn next_id(&mut self) -> ItemId {
        let id = ItemId::of(&self.id, self.next_item);
        self.next_item += 1;
        id
    }

    /// Rewrites a `local:` id to this turn's `<turnId>:<n>` (the same local key always maps to the same id).
    fn map(&mut self, id: &mut ItemId) {
        if !id.is_local() {
            return;
        }
        let mapped = match self.locals.get(&id.0) {
            Some(mapped) => mapped.clone(),
            None => {
                let mapped = self.next_id();
                self.locals.insert(id.0.clone(), mapped.clone());
                mapped
            }
        };
        *id = mapped;
    }
}

/// A session ready to start.
struct Prepared {
    adapter: Box<dyn ProviderAdapter>,
    spec: SessionSpec,
    /// The resumed session id, claimed for this thread.
    claimed: Option<String>,
    /// See [`policy::cannot_ask`].
    cannot_ask: bool,
}

/// What just ended, for the rules that run after it.
enum Ended {
    Turn(TurnStatus),
    /// A summary or a side question, which are no turns of the conversation.
    Beside,
}

/// Why a queued message waits for the user.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Parked {
    /// An earlier run of unimux left it: until the user sends one of the queue or a new message.
    EarlierRun,
    /// The user stopped the turn before it: until they send one of the queue. A new message goes out alone.
    Stop,
}

/// The edit of a queued message.
struct Edit {
    id: String,
    /// It is kept back until then.
    until: Instant,
    /// What the user had queued behind it as the edit began, which keeps its place. What they write meanwhile does not wait.
    behind: HashSet<String>,
}

struct Actor {
    shared: Arc<Shared>,
    thread: ThreadId,
    id: u64,
    owner: SessionOwner,
    claims: Arc<dyn SessionClaims>,
    tx: mpsc::UnboundedSender<Cmd>,
    rx: mpsc::UnboundedReceiver<Cmd>,
    open: Arc<Mutex<OpenStreams>>,
    log: EventLog,
    flush_at: Option<Instant>,
    /// The last write of the log failed: a full buffer waits for `flush_at` too.
    flush_failed: bool,
    adapter: Option<Box<dyn ProviderAdapter>>,
    session: Option<Session>,
    phase: Phase,
    generation: u64,
    /// The `sessionReady` already sent for this generation (id and model), so an adapter's own copy is not sent twice.
    ready_sent: Option<(String, Option<String>)>,
    /// The last `sessionReady` in the log since this actor started.
    ready: Option<ThreadEvent>,
    /// The adapter of a starting session reported its process ending.
    died_while_starting: bool,
    /// A send found the process gone and the adapter has not reported its end yet.
    dying: bool,
    turn: Option<OpenTurn>,
    last_turn: Option<TurnId>,
    /// The pictures of the finished steps of this turn and the notes about those that are missing, by item.
    shown_pictures: HashMap<ItemId, (Vec<ChatMedia>, Vec<Note>)>,
    turn_seq: u32,
    /// The last turn that reported usage and its number of `usage` events.
    usage_count: Option<(TurnId, u32)>,
    queue: VecDeque<QueuedMessage>,
    /// Who sent the queued messages that are not the user's, by message id.
    queued_origins: HashMap<String, TurnOrigin>,
    /// The queued messages that wait for the user, by id.
    parked: HashMap<String, Parked>,
    /// The user stopped the turn that runs: what they queued is parked once it ends, but not these messages, which they wrote
    /// after the stop.
    stopped: Option<HashSet<String>>,
    /// The queued message the user edits.
    edited: Option<Edit>,
    /// The queued messages that go into the next turn as soon as it runs, by id: the user sent them while the session started
    /// or the turn before stopped, and the agent can take them during a turn. Not on disk: after a restart they wait.
    joining: HashSet<String>,
    /// A message that left the queue, or never was in it, and whose turn did not start yet: a quit or a crash must not lose it.
    held: Option<WaitingMessage>,
    /// The windows show `held` as the message whose session starts.
    shows_held: bool,
    /// What the next start waits for first.
    before: Option<Before>,
    /// The conductor, which gave the message of this start: it hands out nothing else until it has the answer, so it does not
    /// wait for Git or a long search. See [`Actor::answer_early`].
    asker: Option<Reply<Result<(), ChatError>>>,
    /// The id of a message of an automation that has no answer yet. Not on disk: after a crash the automation sends it again.
    unanswered: Option<String>,
    /// The messages that went out and stay in the file of the queue, the newest last: the log on disk does not have them yet,
    /// or the adapter only holds them ([`ProviderAdapter::unsent`], always the newest).
    kept: VecDeque<WaitingMessage>,
    /// The ids of messages nobody sent: unimux goes on by itself with them. Their turns are none of the user
    /// ([`crate::orchestration::ThreadObserver::begins_alone`]).
    alone: HashSet<String>,
    /// The message that goes out next without an id is such a one.
    goes_alone: bool,
    /// Whether all that went into a running turn since the last one that began here came from the user; `None`: nothing did.
    joined_by_user: Option<bool>,
    /// The file of the queue exists.
    queue_on_disk: bool,
    /// The file of the queue does not have what it should: every flush tries to write it.
    queue_unsaved: bool,
    /// The ids of the last queued messages that went out, the newest last: a change of the queue made before the window heard
    /// of it must not bring one back.
    sent_ids: VecDeque<String>,
    /// The thread is a branch and its provider has not answered yet: every start is still the start of the branch.
    branch: Option<PendingBranch>,
    /// Open approval requests (broker ids).
    approvals: HashSet<RequestId>,
    /// The open requests whose refusal carries no reason to the agent, with their summaries.
    untold: HashMap<RequestId, String>,
    /// Those of them that ran out since the last message: the next one tells the agent.
    expired: Vec<String>,
    /// The questions of the open requests that stay open when nobody answers in time; none once the user wrote instead.
    asked: HashMap<RequestId, Vec<ApprovalQuestion>>,
    /// What each open request asks the user for, in the order they came; `None` for a secret.
    asks: Vec<(RequestId, Option<ThreadAsk>)>,
    /// No turn runs, and the last one is counted: what the agent still says is a new answer.
    is_counted: bool,
    /// The open `question` items, oldest first.
    questions: Vec<ChatItem>,
    /// The one of them that the message on its way answers.
    answering: Option<Answering>,
    /// What the open requests ask for, in the terms of consents.
    offers: HashMap<RequestId, Offer>,
    /// Commands that arrived while a session was starting and need the adapter, or while a message waited for its pictures.
    deferred: VecDeque<Cmd>,
    pending_model: Option<ModelChoice>,
    pending_permission: Option<PermissionLevel>,
    /// What the last session said about pictures: a message that waits for an agent that sees them starts no other one.
    images: Option<bool>,
    /// A message in the queue has a picture that the agent cannot see: the thread needs the user.
    has_unseen: bool,
    /// Start the next queued message when no turn runs.
    pump: bool,
    /// Why the last session did not start or stopped, or its last turn failed; gone once one lives or a turn ends well.
    halted: Option<String>,
    status: ThreadStatus,
    /// Why the status is `error`.
    failure: Option<FailKind>,
    /// The turn that just ended, for the rules that run after it (sign-in, account change).
    just_ended: Option<Ended>,
    /// The app quits and nothing worked here: what still changes is no use of the thread.
    is_closing: bool,
    /// The account changed while a turn ran: stop the session once it ends.
    restart: Option<RestartWhy>,
    /// The last turn ended on a usage limit.
    last_turn_limited: bool,
    /// A refused start is not written into the thread: it was before.
    quiet: bool,
    /// The session starts without a message ([`Actor::wake`]).
    waking: Option<Waking>,
    /// It started so and no turn began since: its end needs no word in the thread.
    woke_alone: bool,
    /// What changes now is no use of the thread, as with `is_closing`.
    keeps_place: bool,
    /// A side question waits for its answer.
    has_aside: bool,
    /// How many [`Cmd::LateMedia`] are still to come.
    late_media: usize,
    /// What the agent did to files since the last turn ended, for the page Files.
    made: Vec<Change>,
}

/// Starts the actor of `thread` (status and turn numbering from the store).
pub(crate) fn spawn(shared: Arc<Shared>, thread: ThreadId, id: u64) -> ActorHandle {
    let (tx, rx) = mpsc::unbounded_channel();
    let indexed = shared.index.get(&thread);
    let is_branch = indexed.as_ref().is_some_and(|t| t.branch_from_item_id.is_some());
    let archived = indexed.as_ref().is_some_and(|t| t.archived);
    let open_questions = indexed.as_ref().map_or(0, |t| t.open_questions);
    let failure = indexed.as_ref().and_then(|t| t.failure);
    let status = match indexed.map(|t| t.status) {
        Some(s @ (ThreadStatus::Idle | ThreadStatus::Stopped | ThreadStatus::Error)) => s,
        Some(_) => ThreadStatus::Stopped,
        None => ThreadStatus::Idle,
    };
    let log = EventLog::open(&shared.dirs, &thread);
    let turn_seq = last_turn_seq(&shared.dirs, &thread);
    let saved = SavedQueue::load(&shared.dirs, &thread).unwrap_or_default().items;
    let queued_origins = saved.iter().filter_map(|m| Some((m.message.id.clone(), m.origin?))).collect();
    for (id, level) in saved.iter().filter_map(|m| Some((message_id(&m.message.text)?, m.agreed?))) {
        shared.agreed.lock().entry(id.to_string()).or_insert(level);
    }
    let alone = saved.iter().filter(|m| m.is_alone).map(|m| m.message.id.clone()).collect();
    let queue: VecDeque<QueuedMessage> = saved.into_iter().map(|m| m.message).collect();
    let branch = is_branch.then(|| PendingBranch::load(&shared.dirs, &thread)).flatten();
    let provider = shared.index.get(&thread).map(|t| t.provider);
    let expired = match provider.and_then(|provider| client_of(shared.deps.as_ref(), &provider)) {
        Some(McpClientKind::Claude) | None => Vec::new(),
        Some(client) => {
            let requests = expired_requests(&shared.dirs, &thread).into_iter().filter(|r| !expired::is_told(client, r));
            requests.map(|r| r.summary).collect()
        }
    };
    let open = Arc::new(Mutex::new(OpenStreams::default()));
    let claims = shared.deps.session_ownership();
    let actor = Actor {
        owner: SessionOwner::Thread(thread.0.clone()),
        claims,
        shared,
        thread,
        id,
        tx: tx.clone(),
        rx,
        open: open.clone(),
        log,
        flush_at: None,
        flush_failed: false,
        adapter: None,
        session: None,
        phase: Phase::Down(status),
        generation: 0,
        ready_sent: None,
        ready: None,
        died_while_starting: false,
        dying: false,
        turn: None,
        last_turn: None,
        shown_pictures: HashMap::new(),
        turn_seq,
        usage_count: None,
        // The queue of an earlier run waits for the user, and nothing goes out of an archived thread by itself.
        pump: queue.is_empty() && !archived,
        parked: queue.iter().map(|m| (m.id.clone(), Parked::EarlierRun)).collect(),
        stopped: None,
        edited: None,
        joining: HashSet::new(),
        kept: VecDeque::new(),
        alone,
        goes_alone: false,
        joined_by_user: None,
        queue_on_disk: !queue.is_empty(),
        queue_unsaved: false,
        queue,
        queued_origins,
        held: None,
        shows_held: false,
        before: None,
        asker: None,
        unanswered: None,
        sent_ids: VecDeque::new(),
        branch,
        approvals: HashSet::new(),
        untold: HashMap::new(),
        expired,
        asks: Vec::new(),
        is_counted: true,
        asked: HashMap::new(),
        questions: Vec::new(),
        answering: None,
        offers: HashMap::new(),
        deferred: VecDeque::new(),
        pending_model: None,
        pending_permission: None,
        images: None,
        has_unseen: false,
        halted: None,
        status,
        failure,
        just_ended: None,
        is_closing: false,
        restart: None,
        last_turn_limited: false,
        quiet: false,
        waking: None,
        woke_alone: false,
        keeps_place: false,
        has_aside: false,
        late_media: 0,
        made: Vec::new(),
    };
    tokio::spawn(actor.run(open_questions));
    ActorHandle { tx, id, open }
}

fn fail_kind(code: ChatErrorCode) -> FailKind {
    match code {
        ChatErrorCode::ProcessExited => FailKind::ProcessExited,
        ChatErrorCode::SignedOut => FailKind::Auth,
        ChatErrorCode::VersionBlocked | ChatErrorCode::VersionTooOld => FailKind::Version,
        _ => FailKind::Provider,
    }
}

/// Two texts for the agent, one below the other.
fn joined(first: &str, second: &str) -> String {
    if second.trim().is_empty() { first.to_string() } else { format!("{first}\n\n{second}") }
}

fn client_of(deps: &dyn ChatDeps, provider: &ProviderId) -> Option<McpClientKind> {
    deps.descriptor(provider).and_then(|d| d.agent.map(|agent| client_kind(agent.transport)))
}

fn client_kind(transport: AgentTransport) -> McpClientKind {
    match transport {
        AgentTransport::ClaudeStreamJson => McpClientKind::Claude,
        AgentTransport::CodexAppServer => McpClientKind::Codex,
        AgentTransport::Acp | AgentTransport::PiRpc => McpClientKind::Acp,
    }
}

impl Actor {
    /// `open_questions`: how many the index counts.
    async fn run(mut self, open_questions: u32) {
        self.load_questions(open_questions).await;
        loop {
            let cmd = match self.deferred.pop_front() {
                Some(cmd) => cmd,
                None => {
                    let flush_at = self.flush_at;
                    let flush_due = async move {
                        match flush_at {
                            Some(at) => tokio::time::sleep_until(at).await,
                            None => std::future::pending().await,
                        }
                    };
                    tokio::select! {
                        cmd = self.rx.recv() => match cmd {
                            Some(cmd) => cmd,
                            None => break,
                        },
                        () = flush_due => {
                            self.flush();
                            // One that could not end before because the log was not written.
                            if self.dormant() && self.try_exit() {
                                return;
                            }
                            continue;
                        }
                    }
                }
            };
            if let Cmd::Leave { reply } = cmd {
                return self.leave(reply);
            }
            self.handle(cmd).await;
            self.after_command().await;
            if self.dormant() && self.try_exit() {
                return;
            }
        }
        self.flush();
    }

    fn now(&self) -> i64 {
        self.shared.deps.now_ms()
    }

    fn dormant(&self) -> bool {
        self.adapter.is_none()
            && !matches!(self.phase, Phase::Starting { .. })
            && self.turn.is_none()
            && !self.has_aside
            && self.queue.is_empty()
            && self.approvals.is_empty()
            && self.deferred.is_empty()
            && self.late_media == 0
    }

    /// Ends the actor when no command is waiting: the log is written and the handle removed under the service's actor
    /// lock, so a command sent meanwhile starts a fresh actor that sees everything on disk. While the log or the queue
    /// cannot be written the actor stays: only it knows what is missing there, or what the file has too much.
    fn try_exit(&mut self) -> bool {
        // `flush` tries again; its retries should not hold the lock.
        if self.queue_unsaved {
            return false;
        }
        let shared = self.shared.clone();
        let mut actors = shared.actors.lock();
        if !self.rx.is_empty() {
            return false;
        }
        self.flush();
        if self.flush_failed || self.queue_unsaved {
            return false;
        }
        if actors.get(&self.thread).is_some_and(|h| h.id == self.id) {
            actors.remove(&self.thread);
        }
        true
    }

    /// Ends the actor and writes nothing any more: what it would write is deleted next.
    fn leave(self, reply: Reply<()>) {
        let shared = self.shared.clone();
        let mut actors = shared.actors.lock();
        if actors.get(&self.thread).is_some_and(|h| h.id == self.id) {
            actors.remove(&self.thread);
        }
        drop(actors);
        drop(self);
        let _ = reply.send(());
    }

    /// Writes the log, then the file of the queue when it changed.
    fn flush(&mut self) {
        self.flush_failed = self.log.flush().is_err();
        let unsent = self.adapter.as_ref().map_or(0, |a| a.unsent());
        if !self.flush_failed && self.kept.len() > unsent {
            self.kept.drain(..self.kept.len() - unsent);
            self.queue_unsaved = true;
        }
        if self.queue_unsaved {
            self.queue_unsaved = self.write_queue().is_err();
        }
        self.flush_at = (self.flush_failed || self.queue_unsaved).then(|| Instant::now() + FLUSH_EVERY);
    }

    /// The bytes held now. Open approvals and waiting wire events belong to the service, which counts them itself.
    fn footprint(&self) -> usize {
        let out = self.kept.iter().chain(&self.held).map(|m| &m.message);
        let queue: usize = self.queue.iter().chain(out).map(footprint::queued).sum();
        let adapter = self.adapter.as_ref().map_or(0, |a| a.footprint());
        let branch = self.branch.as_ref().map_or(0, |b| b.packet.capacity());
        let last_text = self.turn.as_ref().and_then(|t| t.last_text.as_ref()).map_or(0, String::capacity);
        self.open.lock().buffered_bytes() + queue + branch + last_text + self.log.buffered_bytes() + adapter
    }

    /// The log is written first; the stream lock is held until the wire is cut, so no catch-up lands in between.
    fn tail(&mut self) -> TailSnapshot {
        self.flush();
        let mut standing: Vec<ThreadEvent> = self.ready.iter().cloned().collect();
        if !self.queue.is_empty() {
            standing.push(ThreadEvent::QueueChanged { items: self.queue.iter().cloned().collect() });
        }
        let open = self.open.lock();
        TailSnapshot {
            next_seq: self.log.next_seq(),
            unflushed: self.log.unflushed(),
            standing,
            running: open.running().into_iter().chain(self.questions.iter().cloned()).collect(),
            starting: self.held.as_ref().filter(|_| self.shows_held).cloned(),
            activity: open.activity.clone(),
            compaction: self.turn.as_ref().filter(|t| t.compaction.is_some()).map(|t| (t.started_ms, t.id.clone())),
            wire_seq: self.shared.wire.cut(),
        }
    }

    async fn handle(&mut self, cmd: Cmd) {
        match cmd {
            Cmd::Event { generation, event, found } => {
                if generation == self.generation {
                    if found.is_empty() {
                        let event = self.with_answer_media(event).await;
                        self.on_adapter_event(event);
                    } else {
                        let (media, notes) = self.keep_pictures(found).await;
                        let event = self.with_answer_media(event).await;
                        self.on_event_with(event, media, &notes);
                    }
                    // A message the adapter held went out.
                    if !self.flush_failed && self.adapter.as_ref().is_some_and(|a| self.kept.len() > a.unsent()) {
                        self.flush();
                    }
                } else {
                    self.shared.diag(&self.thread, |d| d.dropped += 1);
                }
            }
            Cmd::Send { input, mode, origin, again, by_agent, before, reply } => {
                (self.quiet, self.goes_alone) = (again, by_agent);
                self.note_before(before);
                self.on_send(input, mode, origin, false, reply).await;
                (self.quiet, self.goes_alone) = (false, false);
            }
            Cmd::GoOn { turn, input, by_itself, before, reply } => {
                self.on_go_on(&turn, input, by_itself, before, reply).await;
            }
            Cmd::HoldQueued { id, reply } => {
                self.hold_queued(id);
                let _ = reply.send(Ok(()));
            }
            Cmd::EditOver => self.edit_over(),
            Cmd::KeepForOthers { input, before, reply } => {
                let _ = reply.send(self.keep_for_others(input, before).await);
            }
            Cmd::Record { input, reply } => {
                self.shared.forget_missed(&self.thread);
                self.record(input);
                let _ = reply.send(());
            }
            Cmd::SetQueue { items, reply } => {
                self.change_queue(items);
                let _ = reply.send(Ok(()));
            }
            Cmd::HoldForPlace { input, reply } => {
                // A session may have begun just now: the message goes on with it.
                if self.adapter.is_none() {
                    self.pump = false;
                    self.shared.wait_for_place(&self.thread);
                }
                self.name_after(&input.text);
                self.enqueue(input, TurnOrigin::User);
                let _ = reply.send(());
            }
            Cmd::SendQueued { id, before, reply } => {
                self.sent_by_user(&id, before);
                self.on_send_queued(&id, false, reply).await;
            }
            Cmd::Withdraw { start, reply } => {
                let _ = reply.send(self.withdraw(&start));
            }
            Cmd::Unqueue { start, reply } => {
                let _ = reply.send(self.unqueue(&start));
            }
            Cmd::Interrupt { by_user, reply } => {
                let mut replies = vec![reply];
                self.on_interrupt(by_user, &mut replies).await;
                for reply in replies {
                    let _ = reply.send(Ok(()));
                }
            }
            Cmd::SetModel { choice, reply } => {
                let changes = self.adapter.is_some() && self.session.as_ref().is_some_and(|s| s.asked != choice);
                self.pending_model = changes.then_some(choice);
                let _ = reply.send(Ok(()));
            }
            Cmd::SetPermission { level, reply } => {
                self.pending_permission = self.session.as_ref().filter(|s| s.permission != level).map(|_| level);
                let _ = reply.send(Ok(()));
            }
            Cmd::Close { for_good, reply } => {
                if for_good {
                    self.asked.clear();
                    self.close_questions();
                }
                self.on_close("the thread was closed").await;
                let _ = reply.send(());
            }
            Cmd::Discard { reply } => {
                // Here and not in the service: no message can be taken between the look and the removal.
                let empty = self.turn_seq == 0 && self.queue.is_empty() && self.held.is_none() && self.adapter.is_none();
                if empty {
                    self.on_close("the thread was closed").await;
                    self.shared.index.remove(&self.thread);
                }
                let _ = reply.send(empty);
            }
            // `run` takes it.
            Cmd::Leave { reply } => drop(reply),
            Cmd::HandOver { reply } => {
                let _ = reply.send(self.on_hand_over().await);
            }
            Cmd::StopByUser { starting, is_told, reply } => {
                let live = starting || self.adapter.is_some();
                if !is_told {
                    self.drops_messages();
                }
                self.on_close("stopped by the user").await;
                let _ = reply.send(live);
            }
            Cmd::StopForAgents { reply } => {
                let (had_messages, works) = self.drops_messages();
                let mut replies = Vec::new();
                if works {
                    self.on_interrupt(false, &mut replies).await;
                }
                for reply in replies {
                    let _ = reply.send(Ok(()));
                }
                let _ = reply.send(had_messages || works);
            }
            Cmd::StopMessages { ids, reply } => {
                let (had_messages, works) = self.drops_some(&ids);
                let mut replies = Vec::new();
                if works {
                    self.on_interrupt(false, &mut replies).await;
                }
                for reply in replies {
                    let _ = reply.send(Ok(()));
                }
                let _ = reply.send(had_messages || works);
            }
            Cmd::Stop { why } => self.on_stop(why).await,
            Cmd::Restart { why, reply } => {
                self.on_restart(why).await;
                let _ = reply.send(());
            }
            Cmd::Shutdown { reply } => {
                self.on_shutdown().await;
                let _ = reply.send(());
            }
            Cmd::Rename { title, reply } => {
                self.rename(title);
                let _ = reply.send(());
            }
            Cmd::Compact { reply } => {
                let _ = reply.send(self.on_compact().await);
            }
            Cmd::AskAside { question, before, reply } => self.on_ask_aside(question, before, reply).await,
            Cmd::AsideOver => self.aside_over(),
            Cmd::ShowMedia { items, caption, reply } => {
                let _ = reply.send(self.hand_over(items, caption));
            }
            Cmd::AskLater { questions, reply } => {
                let _ = reply.send(self.ask_later(questions));
            }
            Cmd::AnswerQuestion { item, answers, before, reply } => {
                self.note_before(before);
                self.on_answer(item, answers, reply).await;
            }
            Cmd::DeleteMessage { item, reply } => {
                let _ = reply.send(self.delete_message(item).await);
            }
            Cmd::RecountQuestions { open } => self.recount_questions(open),
            Cmd::IsUserTurn { reply } => {
                let _ = reply.send(self.turn.as_ref().is_some_and(|turn| turn.has_user));
            }
            Cmd::OwedSent { id } => self.owed_sent(&id),
            Cmd::Tail { reply } => {
                let _ = reply.send(self.tail());
            }
            Cmd::Footprint { reply } => {
                let _ = reply.send(self.footprint());
            }
            Cmd::Notice { level, key, params } => self.post_notice(level, key, params),
            Cmd::NotResumed { error } => self.not_resumed(&error),
            Cmd::ApprovalDone { id, outcome } => self.on_approval_done(id, outcome),
            Cmd::LateMedia { turn_id, items } => self.show_late_media(turn_id, items),
            Cmd::Decided { generation, adapter_id, decision } => {
                if generation == self.generation
                    && let Some(adapter) = self.adapter.as_mut()
                    && let Err(e) = adapter.respond(adapter_id, decision).await
                {
                    self.notice(NoticeLevel::Error, &e.message);
                }
            }
            Cmd::ToolApproval { tool, request, reply } => self.on_tool_approval(&tool, request, reply),
            Cmd::ConsentGiven => self.answer_covered(),
            Cmd::AskApp { ask, reply } => self.on_app_ask(ask, reply),
        }
    }

    /// Waits for `work` of a start, the worktree, the search for the program or the start of the session, while the thread
    /// takes commands ([`Actor::handle_while_starting`]). `Err` when a stop ended the start, which comes next then.
    ///
    /// What becomes of the messages is the same in both. An interrupt and the quit leave them in the queue, where they wait
    /// for the user. "Stop all agents", a close and the archive drop them. A terminal does not get the thread meanwhile.
    async fn wait_in_start<T>(&mut self, work: impl Future<Output = T>) -> Result<T, ChatError> {
        tokio::pin!(work);
        loop {
            tokio::select! {
                // The commands first: a stop that is already here wins over a start that has just got there.
                biased;
                Some(cmd) = self.rx.recv() => {
                    self.handle_while_starting(cmd);
                    if self.stop_waits() {
                        let stopped = ChatError::new(ChatErrorCode::Refused, notices::STOPPED_BEFORE_START);
                        return Err(stopped.with_key(notices::STOPPED));
                    }
                }
                done = &mut work => return Ok(done),
            }
        }
    }

    /// The variables for the provider of the thread, after the search for its program.
    async fn search_program(&mut self, thread: &ChatThread) -> Result<Vec<(String, String)>, ChatError> {
        let mut search = self.shared.deps.program_vars(&thread.provider);
        if let Some(vars) = (&mut search).now_or_never() {
            return Ok(vars);
        }
        let before = self.phase;
        self.phase = self.searching(thread);
        self.refresh_status();
        let vars = async {
            if self.asker.is_some() {
                if let Ok(vars) = self.wait_in_start(tokio::time::timeout(ANSWER_WITHIN, &mut search)).await? {
                    return Ok(vars);
                }
                self.answer_early(thread).await?;
            }
            self.wait_in_start(search).await
        };
        let vars = vars.await;
        self.phase = before;
        vars
    }

    /// The account of the thread's group takes over before the session starts ([`ChatDeps::take_account`]).
    async fn take_account(&mut self, thread: &ChatThread) -> Result<(), ChatError> {
        let mut taking = self.shared.deps.take_account(thread);
        let taken = match (&mut taking).now_or_never() {
            Some(taken) => taken,
            None => {
                let before = self.phase;
                self.phase = self.searching(thread);
                self.refresh_status();
                let taken = self.wait_in_start(taking).await;
                self.phase = before;
                taken?
            }
        };
        taken.map_err(|no| self.refuse(ChatErrorCode::Refused, no.message, no.key, &no.params).with_key(no.key))
    }

    /// Tells the conductor that the thread has the message, before a wait that may take long: the message is on disk, the
    /// thread shows the start, and it says itself when that fails. What can be known by now comes first, as the answer.
    async fn answer_early(&mut self, thread: &ChatThread) -> Result<(), ChatError> {
        if self.asker.is_none() {
            return Ok(());
        }
        self.shared.check_folder_of(thread).await?;
        if let Some(max) = self.shared.is_full(&self.thread) {
            return Err(self.cap_reached(max));
        }
        self.unanswered = None;
        self.save_queue();
        if let Some(asker) = self.asker.take() {
            let _ = asker.send(Ok(()));
        }
        Ok(())
    }

    fn cap_reached(&mut self, max: String) -> ChatError {
        let message = format!("{max} live sessions are running");
        self.refuse(ChatErrorCode::CapReached, message, notices::CAP_REACHED, &[("count", max)])
    }

    /// While a session starts: queue messages, keep events flowing and hold back what needs the adapter. A stop ends the
    /// start ([`Actor::stop_waits`]) and is handled after that.
    fn handle_while_starting(&mut self, cmd: Cmd) {
        match cmd {
            Cmd::Event { generation, event, mut found } => {
                if generation == self.generation {
                    if matches!(event, ThreadEvent::SessionEnded { .. }) {
                        self.died_while_starting = true;
                    } else if !found.is_empty() {
                        // No turn runs yet: a picture here is rare, and nothing waits for a disk while a session starts.
                        if !found.pictures.is_empty() {
                            found.note(Note::NotKept(found.pictures.len()));
                        }
                        self.on_event_with(event, Vec::new(), &found.notes);
                    } else {
                        self.on_adapter_event(event);
                    }
                } else {
                    self.shared.diag(&self.thread, |d| d.dropped += 1);
                }
            }
            Cmd::Send { input, mode, origin, by_agent, before, reply, .. } => {
                self.note_before(before);
                self.wakes_for_message();
                self.shared.touch(&self.thread);
                self.release_queue(origin);
                if origin == TurnOrigin::User {
                    self.shared.forget_missed(&self.thread);
                    self.close_questions();
                }
                let id = self.enqueue(input, origin);
                self.note_alone(&id, by_agent);
                self.join_later(id, mode, origin);
                let _ = reply.send(Ok(()));
            }
            Cmd::AnswerQuestion { item, answers, before, reply } => {
                self.note_before(before);
                self.wakes_for_message();
                self.answer_while_starting(item, answers, reply);
            }
            Cmd::RecountQuestions { open } => self.recount_questions(open),
            // The turn it is about is no longer the last word: a message is on its way.
            Cmd::GoOn { reply, .. } if self.waking.is_none() => {
                let _ = reply.send(Ok(()));
            }
            Cmd::HoldQueued { id, reply } => {
                self.hold_queued(id);
                let _ = reply.send(Ok(()));
            }
            Cmd::EditOver => self.edit_over(),
            Cmd::KeepForOthers { before, reply, .. } => {
                let _ = reply.send(Ok(Kept::Not(before)));
            }
            // The start has a message. Whoever asks may hold what the start waits for, so the answer does not wait for it.
            Cmd::Discard { reply } => {
                let _ = reply.send(false);
            }
            Cmd::Record { input, reply } => {
                self.shared.forget_missed(&self.thread);
                self.record(input);
                let _ = reply.send(());
            }
            Cmd::SetQueue { items, reply } => {
                self.change_queue(items);
                let _ = reply.send(Ok(()));
            }
            Cmd::SendQueued { id, before, reply } => {
                self.sent_by_user(&id, before);
                self.wakes_for_message();
                self.shared.forget_missed(&self.thread);
                self.resume_queue();
                // One for others needs no session, only a thread that is back.
                let is_back = self.shared.index.get(&self.thread).is_some_and(|t| !t.archived);
                if !(is_back && self.hand_out_queued(&id)) {
                    self.move_to_front(&id);
                }
                let _ = reply.send(Ok(()));
            }
            // The start reads both from the index after the search.
            Cmd::SetModel { reply, .. } | Cmd::SetPermission { reply, .. } if matches!(self.phase, Phase::Searching { .. }) => {
                let _ = reply.send(Ok(()));
            }
            Cmd::Withdraw { reply, .. } => {
                let _ = reply.send(Withdrawal::Busy);
            }
            Cmd::Unqueue { start, reply } => {
                let _ = reply.send(self.unqueue(&start));
            }
            // The session starts for a message.
            Cmd::HandOver { reply } => {
                let _ = reply.send(Err(working()));
            }
            Cmd::Compact { reply } if self.waking.is_none() => {
                let _ = reply.send(Err(working()));
            }
            Cmd::DeleteMessage { reply, .. } => {
                let _ = reply.send(Err(messages::later()));
            }
            Cmd::StopByUser { is_told, reply, .. } => {
                self.deferred.push_back(Cmd::StopByUser { starting: true, is_told, reply });
            }
            Cmd::Rename { title, reply } => {
                self.rename(title);
                let _ = reply.send(());
            }
            Cmd::Tail { reply } => {
                let _ = reply.send(self.tail());
            }
            Cmd::Footprint { reply } => {
                let _ = reply.send(self.footprint());
            }
            Cmd::Notice { level, key, params } => self.post_notice(level, key, params),
            Cmd::OwedSent { id } => self.owed_sent(&id),
            // It goes on.
            Cmd::NotResumed { .. } if self.waking.is_none() => {}
            Cmd::ApprovalDone { id, outcome } => self.on_approval_done(id, outcome),
            Cmd::LateMedia { turn_id, items } => self.show_late_media(turn_id, items),
            other => self.deferred.push_back(other),
        }
    }

    /// Waits until the adapter has stopped the turn, while the thread takes messages and changes of its queue: the user sees at
    /// once what they wrote, and it is on disk. The rest waits in its order. A stop of the whole session ends the wait and comes
    /// next, before whatever is written after it. `replies`: those of a stop pressed again.
    async fn wait_in_stop(
        &mut self,
        mut stop: BoxFuture<'static, Result<(), ChatError>>,
        replies: &mut Vec<Reply<Result<(), ChatError>>>,
    ) -> Result<(), ChatError> {
        for cmd in std::mem::take(&mut self.deferred) {
            self.handle_while_stopping(cmd, replies);
        }
        while !self.stop_waits() {
            tokio::select! {
                // The commands first: they came before the end of the turn.
                biased;
                Some(cmd) = self.rx.recv() => self.handle_while_stopping(cmd, replies),
                done = &mut stop => return done,
            }
        }
        Ok(())
    }

    /// While a turn stops, which is still open here: its events wait, so it ends after what came before its end.
    fn handle_while_stopping(&mut self, cmd: Cmd, replies: &mut Vec<Reply<Result<(), ChatError>>>) {
        match cmd {
            // `bury` comes first.
            cmd @ (Cmd::Send { .. } | Cmd::SendQueued { .. } | Cmd::AnswerQuestion { .. }) if self.dying => {
                self.deferred.push_back(cmd)
            }
            Cmd::Send { input, mode, origin, by_agent, before, reply, .. } => {
                self.note_before(before);
                self.shared.touch(&self.thread);
                self.release_queue(origin);
                if origin == TurnOrigin::User {
                    self.shared.forget_missed(&self.thread);
                }
                self.settle_questions(origin);
                let _ = reply.send(Ok(()));
                let id = self.enqueue_behind_turn(input, mode, origin);
                self.note_alone(&id, by_agent);
            }
            // The others may have to wait for the folder, or are refused.
            Cmd::SendQueued { id, before, reply }
                if self.way_to_others(&id).is_none()
                    && !self.queue.iter().any(|m| m.id == id && self.cannot_see(&m.attachments)) =>
            {
                self.sent_by_user(&id, before);
                self.edited.take_if(|edit| edit.id == id);
                if self.move_to_front(&id) {
                    self.shared.touch(&self.thread);
                    self.let_go(&id, false);
                } else if !self.sent_ids.contains(&id) {
                    self.emit_queue();
                }
                let _ = reply.send(Ok(()));
            }
            // Its tool call ends with the turn.
            Cmd::AskApp { .. } => {}
            // It stops already. What the user wrote since the first stop waits for them too.
            Cmd::Interrupt { by_user, reply } => {
                if by_user {
                    self.stopped = Some(HashSet::new());
                }
                replies.push(reply);
            }
            Cmd::AnswerQuestion { .. }
            | Cmd::SetQueue { .. }
            | Cmd::HoldQueued { .. }
            | Cmd::EditOver
            | Cmd::KeepForOthers { .. }
            | Cmd::Record { .. }
            | Cmd::Unqueue { .. }
            | Cmd::OwedSent { .. }
            | Cmd::Rename { .. }
            | Cmd::DeleteMessage { .. }
            | Cmd::Tail { .. }
            | Cmd::Footprint { .. } => self.handle_while_starting(cmd),
            other => self.deferred.push_back(other),
        }
    }

    /// Whether the command that came last ends a session that is still starting, or whose turn still stops.
    fn stop_waits(&self) -> bool {
        let last = self.deferred.back();
        matches!(last, Some(Cmd::Interrupt { .. } | Cmd::Close { .. } | Cmd::StopByUser { .. } | Cmd::Shutdown { .. }))
    }

    /// Whether the start ended by a stop that leaves its messages in the queue.
    fn stop_keeps_messages(&self) -> bool {
        match self.deferred.back().filter(|_| self.stop_waits()) {
            Some(stop) => matches!(stop, Cmd::Interrupt { .. } | Cmd::Shutdown { .. }),
            None => self.shared.shutting_down.load(Ordering::SeqCst),
        }
    }

    /// `goes_on`: the user goes on after a turn. It goes out before what waits in the queue, and says nothing about an open
    /// question, which stays open.
    async fn on_send(
        &mut self,
        input: UserInput,
        mode: SendMode,
        origin: TurnOrigin,
        goes_on: bool,
        reply: Reply<Result<(), ChatError>>,
    ) {
        self.bury().await;
        self.shared.touch(&self.thread);
        if origin == TurnOrigin::User {
            self.shared.forget_missed(&self.thread);
            self.shared.forget_resume(&self.thread);
            self.forgive_crashes();
        }
        if self.adapter.is_some() {
            self.release_queue(origin);
            if !goes_on {
                self.settle_questions(origin);
            }
            if self.turn.is_some() {
                let _ = reply.send(Ok(()));
                if mode == SendMode::Steer && self.can_steer() {
                    self.steer(input, origin, None).await;
                } else {
                    let id = self.enqueue_behind_turn(input, mode, origin);
                    self.note_alone(&id, self.goes_alone);
                }
            } else if !goes_on && self.has_next() {
                let id = self.enqueue(input, origin);
                let is_alone = std::mem::take(&mut self.goes_alone);
                self.note_alone(&id, is_alone);
                self.join_later(id, mode, origin);
                let _ = reply.send(Ok(()));
            } else {
                let _ = reply.send(Ok(()));
                self.dispatch_turn(input, origin, None).await;
            }
            return;
        }
        if self.shared.shutting_down.load(Ordering::SeqCst) {
            let _ = reply.send(Err(closing()));
            return;
        }
        // No session: the gates answer the caller, the start itself runs while later messages queue up. `Ok` says that the
        // thread has the message, `Err` that the caller still has it. The search before the gates takes a while: a message of
        // the user is on disk by then, behind what waits already.
        let goes_before = |(at, m): (usize, &QueuedMessage)| {
            !self.is_held(at, m) && (origin == TurnOrigin::User || !self.parked.contains_key(&m.id))
        };
        let behind = self.queue.iter().enumerate().any(goes_before);
        let message = self.queued(input.clone(), origin);
        self.unanswered = automation_origin(origin).map(|_| message.id.clone());
        let queued = behind.then(|| message.id.clone());
        if behind {
            let id = message.id.clone();
            if std::mem::take(&mut self.goes_alone) {
                self.alone.insert(id.clone());
            }
            if goes_on {
                self.queue.push_front(message);
            } else {
                self.queue.push_back(message);
            }
            self.emit_queue();
            self.join_later(id, mode, origin);
        } else {
            self.queued_origins.remove(&message.id);
            let agreed = self.agreed_for(&message.text);
            self.held = Some(WaitingMessage { message, origin: automation_origin(origin), is_alone: self.goes_alone, agreed });
            self.save_queue();
            self.show_held();
        }
        // The list names the thread while it starts.
        let named = self.name_after(&input.text);
        let mut reply = Some(reply);
        if origin == TurnOrigin::Conductor {
            self.asker = reply.take();
        }
        let prepared = self.prepare_start().await;
        let reply = reply.or_else(|| self.asker.take());
        let has_answer = reply.is_none();
        let answer = |answer| reply.map(|reply| reply.send(answer));
        let prepared = match prepared {
            Ok(p) => p,
            Err(e) => {
                let stopped = self.stop_waits();
                // Whoever has its answer already does not have the message any more.
                let kept = self.stop_keeps_messages() || (has_answer && !stopped);
                if kept || stopped {
                    self.start_failed(&e);
                }
                if kept {
                    self.unanswered = None;
                    if !goes_on {
                        self.settle_questions(origin);
                    }
                    match queued {
                        Some(_) => self.save_queue(),
                        None => self.requeue_front(input, origin, None),
                    }
                    let _ = answer(Ok(()));
                    return;
                }
                self.take_back(queued);
                if named {
                    self.update_thread(|t| {
                        if t.title_source == TitleSource::Auto {
                            t.title.clear();
                        }
                    });
                    // A message that came meanwhile keeps the thread.
                    if let Some(next) = self.queue.front() {
                        self.name_after(&next.text);
                    }
                }
                // The window asks the user; what an automation wanted to say has nobody to tell.
                if origin != TurnOrigin::User && !self.quiet && is_about_folder(&e) {
                    self.notice(NoticeLevel::Error, e.key.as_deref().unwrap_or(&e.message));
                }
                let _ = answer(Err(e));
                return;
            }
        };
        self.quiet = false;
        self.release_queue(origin);
        if !goes_on {
            self.settle_questions(origin);
        }
        if self.unanswered.take().is_some() {
            self.save_queue();
        }
        let first = queued.is_none().then_some((input, origin));
        let _ = answer(Ok(()));
        if self.run_start(prepared).await.is_err() {
            if let Some((input, origin)) = first {
                self.requeue_front(input, origin, None);
            }
            return;
        }
        if let Some((input, origin)) = first {
            self.open_turn(input, origin, None).await;
        }
    }

    /// Starts a turn right after `turn`, before what waits in the queue. Nothing when another turn or start came first, so two
    /// clicks are one turn. A message that waits already, because an earlier try did not start or the agent never took it, goes
    /// out itself instead of a second one like it.
    async fn on_go_on(
        &mut self,
        turn: &TurnId,
        input: UserInput,
        by_itself: bool,
        before: Option<Before>,
        reply: Reply<Result<(), ChatError>>,
    ) {
        self.bury().await;
        if self.turn.is_some() || *turn != TurnId::of(&self.thread, self.turn_seq) {
            let _ = reply.send(Ok(()));
            return;
        }
        self.note_before(before);
        let is_same = |m: &&QueuedMessage| m.text == input.text && m.attachments == input.attachments;
        match self.queue.iter().find(is_same).map(|m| m.id.clone()) {
            Some(id) => {
                if by_itself {
                    self.alone.insert(id.clone());
                } else {
                    self.alone.remove(&id);
                }
                self.on_send_queued(&id, true, reply).await;
            }
            None => {
                self.goes_alone = by_itself;
                self.on_send(input, SendMode::Queue, TurnOrigin::User, true, reply).await;
                self.goes_alone = false;
            }
        }
    }

    /// See [`Cmd::KeepForOthers`].
    async fn keep_for_others(&mut self, input: UserInput, before: Before) -> Result<Kept, ChatError> {
        if self.adapter.is_some() {
            return Ok(Kept::Not(before));
        }
        if self.shared.shutting_down.load(Ordering::SeqCst) {
            return Err(closing());
        }
        self.shared.forget_missed(&self.thread);
        self.hold(&input, TurnOrigin::User);
        self.show_held();
        self.before = Some(before);
        let back = self.wait_for_folder().await;
        if let Err(e) = back {
            let kept = self.stop_keeps_messages();
            if kept || self.stop_waits() {
                self.start_failed(&e);
            } else {
                self.refresh_status();
            }
            if kept {
                self.requeue_front(input, TurnOrigin::User, None);
                return Ok(Kept::Queued);
            }
            self.take_back(None);
            return Err(e);
        }
        self.refresh_status();
        self.record(input);
        self.take_back(None);
        Ok(Kept::Shown)
    }

    /// A new message lets the queue go on; what an earlier run left in it only one of the user. Not before the gates let a start
    /// through: a refused one would be tried again with the next message of the queue.
    fn release_queue(&mut self, origin: TurnOrigin) {
        self.pump = true;
        if origin == TurnOrigin::User {
            self.parked.retain(|_, why| *why == Parked::Stop);
        }
    }

    /// The user lets the queue itself go on, also after a stop.
    fn resume_queue(&mut self) {
        self.pump = true;
        self.parked.clear();
        self.stopped = None;
    }

    /// The queued message `id` may go out: with `goes_on` alone, as a new message would, else with the queue behind it.
    fn let_go(&mut self, id: &str, goes_on: bool) {
        self.shared.forget_missed(&self.thread);
        self.shared.forget_resume(&self.thread);
        if goes_on {
            self.parked.remove(id);
            self.release_queue(TurnOrigin::User);
        } else {
            self.resume_queue();
        }
    }

    /// What the user queued waits until they let it go on, except the messages of `after`, which came after the stop. A message
    /// of an automation does not wait: nobody would hear of it.
    fn park(&mut self, after: &HashSet<String>) {
        let own = self.queue.iter().filter(|m| !self.queued_origins.contains_key(&m.id) && !after.contains(&m.id));
        self.parked.extend(own.map(|m| (m.id.clone(), Parked::Stop)));
        self.joining.retain(|id| !self.parked.contains_key(id));
    }

    fn hold_queued(&mut self, id: Option<String>) {
        self.edited = id.map(|id| {
            let behind = self.queue.iter().skip_while(|m| m.id != id).skip(1);
            let own = behind.filter(|m| !self.queued_origins.contains_key(&m.id)).map(|m| m.id.clone()).collect();
            Edit { id, until: Instant::now() + EDIT_WITHIN, behind: own }
        });
        if self.edited.is_some() {
            let tx = self.tx.clone();
            tokio::spawn(async move {
                tokio::time::sleep(EDIT_WITHIN).await;
                let _ = tx.send(Cmd::EditOver);
            });
        }
    }

    /// Not about an edit that began later.
    fn edit_over(&mut self) {
        self.edited.take_if(|edit| edit.until <= Instant::now());
    }

    /// A process that failed a send is stopped: the next message would only become one more failed turn.
    async fn bury(&mut self) {
        if !self.dying {
            return;
        }
        let is_back = self.requeue_unsent(true);
        if let Some(adapter) = self.adapter.as_mut() {
            adapter.stop().await;
        }
        self.session_died(SessionEndReason::Crashed);
        if is_back {
            self.notice(NoticeLevel::Info, notices::NOT_READ);
        }
    }

    /// The user tries again after a crash loop (or a sign-in): the crash count starts over.
    fn forgive_crashes(&mut self) {
        if self.phase == Phase::Down(ThreadStatus::Error) {
            self.shared.policy.lock().clear_crashes(&self.thread);
        }
    }

    /// Whether a message can go into the running turn. Not into one that stops: it would end with it, nor into a summary.
    fn can_steer(&self) -> bool {
        self.turn.as_ref().is_some_and(|turn| !turn.is_stopping && turn.compaction.is_none())
            && self.adapter.is_some()
            && self.session.as_ref().is_some_and(|s| s.caps.steer)
    }

    /// The message `id`, which waits in the queue now, goes into the next turn once it runs, when its sender wanted it in one.
    fn join_later(&mut self, id: String, mode: SendMode, origin: TurnOrigin) {
        if mode == SendMode::Steer && origin == TurnOrigin::User {
            self.joining.insert(id);
        }
    }

    /// Puts the messages of [`Actor::join_later`] into the turn that runs now, in their order.
    async fn join_turn(&mut self) {
        // As for the next turn: a stop that came meanwhile is about these too.
        while !self.dying && self.can_steer() && self.deferred.iter().all(Cmd::has_time) {
            let joins = |(at, m): (usize, &QueuedMessage)| self.joining.contains(&m.id) && self.may_go(at, m);
            let Some(at) = self.queue.iter().enumerate().position(joins) else { return };
            let id = self.queue[at].id.clone();
            if self.hand_out_queued(&id) {
                continue;
            }
            let Some(next) = self.take_at(at) else { return };
            self.steer(UserInput { text: next.text, attachments: next.attachments }, TurnOrigin::User, Some(next.id)).await;
        }
    }

    /// Puts a message into the running turn. One that a dead process did not take waits in the queue, as for the turn it
    /// would have started. `id` is the one the message had in the queue.
    async fn steer(&mut self, input: UserInput, origin: TurnOrigin, id: Option<String>) {
        if self.adapter.is_none() {
            return self.requeue_front(input, origin, id);
        }
        if self.cannot_see(&input.attachments) {
            self.enqueue(input, origin);
            return;
        }
        let found = self.find_pictures(input.clone()).await;
        let result = match (found, self.adapter.as_mut()) {
            (Ok(input), Some(adapter)) => adapter.send(input, SendMode::Steer).await,
            (Err(e), _) => Err(e),
            (_, None) => return self.requeue_front(input, origin, id),
        };
        if result.as_ref().is_err_and(|e| e.code == ChatErrorCode::ProcessExited) {
            self.requeue_front(input, origin, id);
            self.dying = true;
            return;
        }
        let message = self.held.take().unwrap_or_else(|| self.waiting(&input, origin));
        let UserInput { text, attachments } = input;
        if let Some(turn) = self.turn.as_mut() {
            turn.has_user |= automation_origin(origin).is_none();
            let item_id = turn.next_id();
            if self.is_users(&message) {
                self.shared.notify(|observer| observer.message_joined(&self.thread, &text));
                self.owed_heard_user();
            }
            self.name_after(&text);
            self.note_user_message(&text, &attachments, origin);
            self.emit(ThreadEvent::UserMessage { item_id, text, attachments });
        }
        match result {
            Ok(()) => {
                self.joined_by_user = Some(self.joined_by_user != Some(false) && self.is_users(&message));
                self.kept.push_back(message);
            }
            // The adapter does not hold it.
            Err(_) => self.kept.push_front(message),
        }
        self.save_queue();
        if let Err(e) = result {
            let told = self.told(&e);
            self.notice(NoticeLevel::Error, &told);
        }
    }

    /// "Send now": a message of the user goes into the running turn. One that an automation queued keeps its own turn, whose
    /// origin and start the automation hears about, so it only goes to the head of the queue, like all of them when the
    /// provider cannot steer or nothing runs. A message that is no longer in the queue went out already; of one this actor
    /// did not send the window hears what the queue has. `goes_on`: it is the message the user goes on with after a turn.
    async fn on_send_queued(&mut self, id: &str, goes_on: bool, reply: Reply<Result<(), ChatError>>) {
        self.bury().await;
        self.edited.take_if(|edit| edit.id == id);
        if !self.move_to_front(id) {
            if !self.sent_ids.iter().any(|sent| sent == id) {
                self.emit_queue();
            }
            let _ = reply.send(Ok(()));
            return;
        }
        self.shared.touch(&self.thread);
        if self.way_to_others(id).is_some() {
            if let Some(answer) = self.keeps_from_others().await {
                let _ = reply.send(answer);
                return;
            }
            // The user may have changed it meanwhile.
            if self.hand_out_queued(id) || !self.move_to_front(id) {
                self.let_go(id, goes_on);
                let _ = reply.send(Ok(()));
                return;
            }
        }
        if self.queue.iter().any(|m| m.id == id && self.cannot_see(&m.attachments)) {
            let _ = reply.send(Err(ChatError::new(ChatErrorCode::Refused, "the agent takes no pictures").with_key(NO_PICTURES)));
            return;
        }
        if self.can_steer() && !self.queued_origins.contains_key(id) {
            self.let_go(id, goes_on);
            let _ = reply.send(Ok(()));
            if let Some(next) = self.take_next() {
                self.steer(UserInput { text: next.text, attachments: next.attachments }, TurnOrigin::User, Some(next.id)).await;
            }
            return;
        }
        self.forgive_crashes();
        if self.adapter.is_none() {
            let prepared = match self.prepare_start().await {
                Ok(p) => p,
                Err(e) => {
                    let kept = self.stop_keeps_messages();
                    if kept || self.stop_waits() {
                        self.start_failed(&e);
                    }
                    let _ = reply.send(if kept { Ok(()) } else { Err(e) });
                    return;
                }
            };
            self.let_go(id, goes_on);
            let _ = reply.send(Ok(()));
            let _ = self.run_start(prepared).await;
            return;
        }
        self.let_go(id, goes_on);
        let _ = reply.send(Ok(()));
    }

    /// What there is to do with the queued message `id` when it is for others ([`crate::orchestration::SendInterceptor::hand_out`]).
    /// What an automation says is for this thread.
    fn way_to_others(&self, id: &str) -> Option<HandOut> {
        let message = self.queue.iter().find(|m| m.id == id).filter(|_| !self.queued_origins.contains_key(id))?;
        let input = UserInput { text: message.text.clone(), attachments: message.attachments.clone() };
        self.shared.hand_out(&self.thread, &input)
    }

    /// Whether the queued message `id` was for others: they have it now, and the thread shows it.
    fn hand_out_queued(&mut self, id: &str) -> bool {
        let Some(work) = self.way_to_others(id) else { return false };
        let Some(at) = self.queue.iter().position(|m| m.id == id) else { return false };
        if let Some(message) = self.queue.remove(at) {
            self.went_out(message.id);
            self.record(UserInput { text: message.text, attachments: message.attachments });
            // Here and not in the spawned task: of two messages in a row the first one goes first.
            tokio::spawn(work());
            self.emit_queue();
        }
        true
    }

    /// Whether a queued message for others has to stay in the queue: the answer for whoever sends it. The folder has to be one
    /// they may work in, and an archived thread comes back first.
    async fn keeps_from_others(&mut self) -> Option<Result<(), ChatError>> {
        if self.shared.shutting_down.load(Ordering::SeqCst) {
            return Some(Ok(()));
        }
        let thread = self.shared.index.get(&self.thread)?;
        if let Err(e) = self.shared.check_folder_of(&thread).await {
            return Some(Err(e));
        }
        if self.adapter.is_some() || self.before.is_none() {
            return None;
        }
        let back = self.wait_for_folder().await;
        let kept = back.is_err() && self.stop_keeps_messages();
        match back {
            Err(e) if kept || self.stop_waits() => {
                self.start_failed(&e);
                Some(if kept { Ok(()) } else { Err(e) })
            }
            back => {
                self.refresh_status();
                back.err().map(Err)
            }
        }
    }

    /// Starts a turn, first applying a model or permission change (a session that cannot switch is restarted with
    /// resume) and starting a session when none lives. `id` is the one the message had in the queue.
    async fn dispatch_turn(&mut self, input: UserInput, origin: TurnOrigin, id: Option<String>) {
        if !self.may_begin(&input, origin) {
            return;
        }
        if let Some(choice) = self.pending_model.take()
            && let Some(adapter) = self.adapter.as_mut()
        {
            match adapter.set_model(choice.clone()).await {
                Ok(true) => {
                    self.effort_is_set(&choice);
                    if let Some(session) = self.session.as_mut() {
                        session.asked = choice;
                    }
                    self.note_models();
                }
                _ => self.stop_session().await,
            }
        }
        if let Some(level) = self.pending_permission.take()
            && let Some(adapter) = self.adapter.as_mut()
        {
            match adapter.set_permission(level).await {
                Ok(true) => {
                    if let Some(session) = self.session.as_mut() {
                        session.permission = level;
                    }
                }
                _ => self.stop_session().await,
            }
        }
        if self.adapter.is_none() {
            if self.held.is_none() {
                self.hold(&input, origin);
            }
            self.show_held();
            let started = match self.prepare_start().await {
                Ok(prepared) => self.run_start(prepared).await.is_ok(),
                Err(e) => {
                    self.start_failed(&e);
                    false
                }
            };
            if !started {
                self.requeue_front(input, origin, id);
                return;
            }
        }
        self.open_turn(input, origin, id).await;
    }

    /// Whether a turn may still begin with a message; one that may not is dropped.
    fn may_begin(&mut self, input: &UserInput, origin: TurnOrigin) -> bool {
        let may = self.shared.may_begin(&self.thread, origin, &input.text) && !self.drops_unagreed(origin, &input.text);
        if !may {
            self.held = None;
            self.hide_held();
            self.save_queue();
        }
        may
    }

    /// After a command: the rules of a turn that just ended, then the queue (a turn may end at once and queue more).
    async fn after_command(&mut self) {
        loop {
            match self.just_ended.take() {
                Some(Ended::Turn(status)) => {
                    self.after_turn(status).await;
                    continue;
                }
                Some(Ended::Beside) => {
                    self.restart_if_due(self.last_turn_limited).await;
                    continue;
                }
                None => {}
            }
            if !self.pump_one().await {
                break;
            }
        }
        self.give_up_owed();
        self.join_turn().await;
        if self.mark_parked() {
            self.emit_queue();
        }
        if self.turn.is_none() {
            self.show_unseen();
        }
        // No start waited for it: the session of the archived thread lives already.
        if let Some(before) = self.before.take()
            && self.adapter.is_some()
        {
            tokio::spawn(before);
        }
        self.note_standstill();
    }

    /// Notes at rest whether the queue waits for the user. An edit ends by itself, so a queue that only waits for one does not
    /// count; a turn that was cut off or ran into a limit stays the word about the thread until the next one.
    fn note_standstill(&self) {
        if self.turn.is_some() || matches!(self.phase, Phase::Searching { .. } | Phase::Starting { .. }) {
            return;
        }
        let Some(known) = self.shared.index.get(&self.thread) else { return };
        if known.waits_for_place && !self.queue.is_empty() {
            return;
        }
        self.shared.has_place(&self.thread);
        let before = known.standstill;
        if matches!(before, Some(Standstill::CutOff | Standstill::Limit)) {
            return;
        }
        let may_go = |m: &QueuedMessage| !self.parked.contains_key(&m.id) && self.unseen_of(m).is_empty();
        let stands = !self.queue.is_empty() && !(self.pump && self.queue.iter().any(may_go));
        let now = stands.then_some(Standstill::Queue);
        // A mark about the queue, not a use of the thread: it keeps its place in the lists and its turn to be archived.
        if now != before && self.shared.index.update(&self.thread, |t| t.standstill = now).is_some() {
            self.shared.index.schedule_save();
        }
    }

    /// Keeps what brings the thread back for the start that comes; a start that runs has its own.
    fn note_before(&mut self, before: Option<Before>) {
        if self.before.is_none() {
            self.before = before;
        }
    }

    /// The user sends a waiting message now, so its turn is theirs, whoever queued it.
    fn sent_by_user(&mut self, id: &str, before: Option<Before>) {
        self.alone.remove(id);
        self.note_before(before);
    }

    /// Starts the next queued message when no turn runs; whether one was taken. None while unimux quits: the turn would be
    /// cut off, in the queue the message waits for the next start.
    async fn pump_one(&mut self) -> bool {
        if self.shared.shutting_down.load(Ordering::SeqCst) {
            return false;
        }
        if !self.pump || self.turn.is_some() || matches!(self.phase, Phase::Starting { .. }) {
            return false;
        }
        // A stop or a change of the queue that came before the end of the turn was seen is not about the next one.
        if self.deferred.iter().any(|cmd| !cmd.has_time()) {
            return false;
        }
        // One that was kept while its archived thread came back, or that the user changed in the queue.
        let first = self.next_at().map(|at| self.queue[at].id.clone());
        if first.is_some_and(|id| self.hand_out_queued(&id)) {
            return true;
        }
        let Some(next) = self.take_next() else { return false };
        let origin = self.queued_origins.remove(&next.id).unwrap_or(TurnOrigin::Queue);
        self.dispatch_turn(UserInput { text: next.text, attachments: next.attachments }, origin, Some(next.id)).await;
        true
    }

    /// The display name of the thread's provider (notice params).
    fn provider_name(&self) -> String {
        let Some(thread) = self.shared.index.get(&self.thread) else { return String::new() };
        self.shared.deps.descriptor(&thread.provider).map(|d| d.display_name).unwrap_or_else(|| thread.provider.as_str().into())
    }

    /// A refused start: the notice `key` with `params` and the error for the caller.
    fn refuse(&mut self, code: ChatErrorCode, message: String, key: &str, params: &[(&str, String)]) -> ChatError {
        if !self.quiet {
            self.notice_with(NoticeLevel::Error, key, params);
        }
        ChatError::new(code, message)
    }

    /// Waits for the folder of the thread and the search for the binary, then passes the gates; their answer goes to `send`
    /// directly.
    async fn prepare_start(&mut self) -> Result<Prepared, ChatError> {
        let prepared = self.get_ready().await;
        if prepared.is_err() && !self.stop_waits() {
            // The wait showed the thread as starting.
            self.refresh_status();
        }
        prepared
    }

    async fn get_ready(&mut self) -> Result<Prepared, ChatError> {
        if self.shared.shutting_down.load(Ordering::SeqCst) {
            return Err(closing());
        }
        self.wait_for_folder().await?;
        let thread = self.shared.index.get(&self.thread).ok_or_else(|| unknown_thread(&self.thread))?;
        self.take_account(&thread).await?;
        let base_env = self.search_program(&thread).await?;
        self.pass_gates(base_env)
    }

    /// Brings an archived thread back, and waits while Git makes the worktree the thread is to work in.
    async fn wait_for_folder(&mut self) -> Result<(), ChatError> {
        let thread = self.shared.index.get(&self.thread).ok_or_else(|| unknown_thread(&self.thread))?;
        if self.before.is_none() && (thread.worktree_due.is_none() || thread.archived) {
            return Ok(());
        }
        self.answer_early(&thread).await?;
        let before = self.before.take();
        let phase = self.phase;
        self.phase = self.searching(&thread);
        self.refresh_status();
        let shared = self.shared.clone();
        let ready = async move {
            if let Some(before) = before {
                before.await?;
            }
            shared.make_due_worktree(&thread.id).await
        };
        let ready = self.wait_in_start(ready).await.flatten();
        self.phase = phase;
        if self.stop_waits() {
            // Of the messages that came meanwhile: they wait for the user now.
            self.before = None;
            self.shared.hide_start(&self.thread);
        }
        ready
    }

    fn searching(&self, thread: &ChatThread) -> Phase {
        Phase::Searching { resume: thread.provider_session_id.is_some() && self.branch.is_none() }
    }

    /// Builds the session spec and the adapter. Gates, in order: the app is not closing, the project is still there, the binary
    /// exists, the version is known when it matters, and it is neither blocked nor below `agent.minVersion`, the user trusts the folder, the session id is not
    /// held elsewhere, a live session slot is free.
    fn pass_gates(&mut self, base_env: Vec<(String, String)>) -> Result<Prepared, ChatError> {
        if self.shared.shutting_down.load(Ordering::SeqCst) {
            return Err(closing());
        }
        // Read after the search: the user may have changed the model meanwhile.
        let thread = self.shared.index.get(&self.thread).ok_or_else(|| unknown_thread(&self.thread))?;
        let deps = self.shared.deps.clone();
        if deps.project_root(&thread.project_id).is_none() {
            return Err(project_removed());
        }
        let provider = thread.provider.clone();
        let descriptor = deps.descriptor(&provider);
        let name = descriptor.as_ref().map(|d| d.display_name.clone()).unwrap_or_else(|| provider.as_str().into());
        let Some(binary) = deps.provider_binary(&provider) else {
            if deps.program_unknown(&provider) {
                let message = format!("nobody knows yet whether {} is installed", provider.as_str());
                let refused = self.refuse(ChatErrorCode::Failed, message, notices::PROGRAM_UNKNOWN, &[]);
                return Err(refused.with_key(notices::PROGRAM_UNKNOWN));
            }
            if deps.program_only_in_a_cell(&provider) {
                let message = format!("the command of {} works in a terminal only", provider.as_str());
                let refused = self.refuse(ChatErrorCode::Refused, message, notices::PROGRAM_ONLY_IN_A_CELL, &[]);
                return Err(refused.with_key(notices::PROGRAM_ONLY_IN_A_CELL));
            }
            let message = format!("{} is not installed", provider.as_str());
            return Err(self.refuse(ChatErrorCode::NotInstalled, message, notices::NOT_INSTALLED, &[("provider", name)]));
        };
        if deps.version_is_late(&provider) {
            let message = format!("the program of {} has not told its version yet, try again in a moment", provider.as_str());
            return Err(self.refuse(ChatErrorCode::Failed, message, notices::VERSION_LATE, &[]).with_key(notices::VERSION_LATE));
        }
        let version = deps.provider_version(&provider);
        match policy::version_gate(descriptor.as_ref(), version.as_deref(), &deps.blocklist()) {
            Ok(()) => {}
            Err(VersionGate::Blocked(entry)) => {
                let version = version.unwrap_or_default();
                let message = format!("{} {version} is blocked: {}", provider.as_str(), entry.reason);
                let params = [("version", version), ("provider", name), ("reason", entry.reason)];
                return Err(self.refuse(ChatErrorCode::VersionBlocked, message, notices::VERSION_BLOCKED, &params));
            }
            Err(VersionGate::TooOld { min }) => {
                let version = version.unwrap_or_default();
                let message = format!("{} {version} is older than {min}", provider.as_str());
                let params = [("provider", name), ("min", min), ("version", version)];
                return Err(self.refuse(ChatErrorCode::VersionTooOld, message, notices::VERSION_TOO_OLD, &params));
            }
        }
        let transport = descriptor
            .as_ref()
            .and_then(|d| d.agent.as_ref())
            .map(|a| a.transport)
            .ok_or_else(|| ChatError::new(ChatErrorCode::Refused, format!("{} has no Agent mode", provider.as_str())))?;
        self.shared.check_folder(&provider, &thread.project_id, Path::new(&thread.cwd))?;
        let mut env = self.shared.provider_env(deps.session_env(&provider), &provider, descriptor.as_ref());
        // The folder is trusted: a CLI with a question of its own hears so. What the user set for it stays.
        if let Some((name, value)) = flavor_for(provider.as_str()).trust_env
            && !env.iter().any(|(known, _)| known == name)
        {
            env.push((name.into(), value.into()));
        }
        let agent = deps.agent_spec(&thread.agent_ref, &thread.project_id);
        // Without its file the agent would lose its instructions and the limits on its MCP servers. A built-in one has none
        // of them: it is only not listed while its provider is turned off, and its threads go on.
        if agent.is_none() && !thread.agent_ref.starts_with("builtin:") {
            let message = format!("the definition of the agent {} cannot be read", thread.agent_ref);
            let refused = self.refuse(ChatErrorCode::Refused, message, notices::AGENT_UNREADABLE, &[]);
            return Err(refused.with_key(notices::AGENT_UNREADABLE));
        }
        let client = client_kind(transport);
        let mut not_told = Vec::new();
        let mut instructions = agent.as_ref().map(|a| a.told()).unwrap_or_default();
        let (agent_text, skills_block) = agent.as_ref().map(|a| (a.instructions.clone(), a.skills_block.clone())).unzip();
        let skills_block = skills_block.flatten();
        if client == McpClientKind::Codex
            && let Some(agent) = agent.as_ref().filter(|a| a.instructions.trim().is_empty())
            && let Some(block) = &agent.skills_block
        {
            // Only what the user wrote for the agent replaces the instructions of the user's own config.
            instructions = beside_codex_instructions(block, &env, Path::new(&thread.cwd)).unwrap_or_else(|| {
                not_told.push((notices::SKILLS_BESIDE_CODEX, None));
                String::new()
            });
        }
        let (skill_files, strict_mcp, agents_json, untold) =
            agent.map_or_else(Default::default, |a| (a.skill_files, a.strict_mcp, a.agents_json, a.subagents_without_skills));
        if client == McpClientKind::Claude && !untold.is_empty() {
            not_told.push((notices::SUBAGENT_SKILLS_TOO_LONG, Some(("names", untold.join(", ")))));
        }
        let fork = self.fork_source(&thread);
        // A session the branch had without an answer holds nothing.
        let resume = thread.provider_session_id.clone().filter(|_| self.branch.is_none());
        if let Some(id) = &resume
            && let Err(holder) = self.claims.claim(id, self.owner.clone())
        {
            return Err(self.owned_elsewhere(id, &holder));
        }
        let release = |actor: &mut Actor| {
            if let Some(id) = &resume {
                actor.claims.release(id, &actor.owner);
            }
        };
        let ctx = AdapterContext { data_dir: self.shared.data_dir.clone(), deps: deps.clone(), pools: self.shared.pools.clone() };
        let adapter = match self.shared.factory.create(transport, &ctx) {
            Ok(adapter) => adapter,
            Err(e) => {
                release(self);
                return Err(e);
            }
        };
        if let Err(e) = self.shared.reserve(&self.thread, &provider, &thread.project_id) {
            release(self);
            return Err(self.cap_reached(e.message));
        }
        for (key, param) in not_told {
            self.notice_with(NoticeLevel::Warning, key, param.as_slice());
        }
        let mut mcp = deps.issue_mcp_for(&self.thread, client, thread.automation.as_ref());
        let user_servers = deps.mcp_servers_for(&thread.project_id, &thread.agent_ref, client);
        let mut user_servers = user_mcp::from_grant_json(&user_servers);
        // An ACP agent gets the values inside `session/new`: they are no variables of its process.
        if client != McpClientKind::Acp {
            let taken: Vec<String> = env.iter().map(|(name, _)| name.clone()).collect();
            let (kept, left_out) = user_mcp::split_taken(user_servers, &taken);
            for (name, variable) in left_out {
                self.notice_with(NoticeLevel::Warning, notices::MCP_SERVER_TAKEN, &[("name", name), ("variable", variable)]);
            }
            user_servers = kept;
        }
        if client == McpClientKind::Codex {
            user_servers = user_mcp::beside_codex_config(user_servers, &env, Path::new(&thread.cwd));
        }
        let user_secrets = match client {
            McpClientKind::Codex => user_mcp::codex_env(&user_servers),
            _ => user_mcp::process_env(&user_servers),
        };
        mcp.servers.extend(user_mcp::to_grant_json(&user_servers));
        let mut secrets: Vec<String> =
            env.iter().chain(&user_secrets).map(|(_, v)| v.clone()).filter(|v| v.chars().count() >= MIN_SECRET_CHARS).collect();
        if client != McpClientKind::Acp {
            env.extend(user_secrets);
        }
        secrets.push(mcp.token.clone());
        let diag_binary = binary.clone();
        self.shared.diag(&self.thread, |d| {
            d.transport = Some(transport);
            d.binary = Some(diag_binary);
            d.version = version;
            d.secrets = secrets;
        });
        if let Some(layer) = deps.app_layer(&thread, &mcp) {
            let is_own_text = agent_text.as_ref().is_some_and(|text| !text.trim().is_empty());
            instructions = if client == McpClientKind::Codex && !is_own_text {
                // As with the list of skills: the user's config keeps its word.
                let ours = joined(&layer, skills_block.as_deref().unwrap_or_default());
                beside_codex_instructions(&ours, &env, Path::new(&thread.cwd)).unwrap_or(instructions)
            } else {
                joined(&layer, &instructions)
            };
        }
        let spec = SessionSpec {
            thread: self.thread.clone(),
            provider,
            binary,
            project_root: deps.project_root(&thread.project_id).unwrap_or_else(|| PathBuf::from(&thread.cwd)),
            cwd: PathBuf::from(&thread.cwd),
            extra_roots: Vec::new(),
            skill_files,
            model: thread.model.clone(),
            effort: thread.effort.clone(),
            effort_due: thread.effort_due,
            permission: thread.permission,
            is_level_new: self.shared.new_levels.lock().contains(&self.thread),
            fork: fork.is_some(),
            resume: fork.or_else(|| resume.clone()),
            instructions: Some(instructions).filter(|i| !i.trim().is_empty()),
            mcp,
            base_env,
            env,
            strict_mcp,
            agents_json,
        };
        self.pending_model = None;
        self.pending_permission = None;
        let cannot_ask = policy::cannot_ask(transport, spec.permission, &spec.mcp.url);
        // From here on the session has its slot: a status told before the start would give it back.
        self.phase = Phase::Starting { resume: spec.resume.is_some() };
        Ok(Prepared { adapter, spec, claimed: resume, cannot_ask })
    }

    /// The session a branch starts from. `None` for every other thread and for a branch that hands the packet over, also
    /// because its parent went on: a fork would bring what was said there since.
    fn fork_source(&mut self, thread: &ChatThread) -> Option<String> {
        let branch = self.branch.as_mut()?;
        let session = branch.fork_session.clone()?;
        let parent = thread.parent_thread_id.clone().and_then(|id| self.shared.index.get(&ThreadId(id)));
        let item = thread.branch_from_item_id.as_deref().unwrap_or_default();
        if parent.is_some_and(|parent| still_ends_at(&self.shared.dirs, &parent, &session, item)) {
            return Some(session);
        }
        branch.fork_session = None;
        None
    }

    /// The provider answered in the session of the branch: from now on that session has the conversation.
    fn branch_taken(&mut self) {
        if self.branch.take().is_some() {
            PendingBranch::remove(&self.shared.dirs, &self.thread);
        }
    }

    /// Starts a session; a start that fails leaves its notice.
    async fn run_start(&mut self, prepared: Prepared) -> Result<(), ()> {
        let forks = prepared.spec.fork;
        self.woke_alone = false;
        let mut result = self.try_start(prepared).await;
        if forks
            && result.as_ref().is_err_and(|e| e.code == ChatErrorCode::Failed)
            && let Some(branch) = self.branch.as_mut()
        {
            // The provider has lost the session or cannot copy it: the packet holds the conversation too.
            branch.fork_session = None;
            result = match self.prepare_start().await {
                Ok(prepared) => self.try_start(prepared).await,
                Err(e) => Err(e),
            };
        }
        result.map_err(|e| self.start_failed(&e))
    }

    /// Starts the adapter while the actor keeps taking commands (messages sent meanwhile are queued in order). A stop of the
    /// thread and the quit of the app end the start: the message it was for does not go out.
    async fn try_start(&mut self, prepared: Prepared) -> Result<(), ChatError> {
        let Prepared { mut adapter, spec, claimed, cannot_ask } = prepared;
        if spec.resume.is_none() || spec.fork {
            self.shared.set_context(&self.thread, None);
        }
        self.generation += 1;
        self.ready_sent = None;
        self.died_while_starting = false;
        self.refresh_status();
        let cwd = spec.cwd.to_string_lossy().into_owned();
        let (model, permission) = (spec.model.clone(), spec.permission);
        let asked = ModelChoice { model: spec.model.clone(), effort: spec.effort.clone() };
        let models_of = self.shared.models_of(&spec.provider);
        let sink: Arc<dyn EventSink> = Arc::new(ActorSink { tx: self.tx.clone(), generation: self.generation });
        let result = self.wait_in_start(adapter.start(spec, sink)).await.flatten();
        let result = match result {
            Ok(_) if self.shared.shutting_down.load(Ordering::SeqCst) => Err(closing()),
            Ok(_) if self.died_while_starting => {
                Err(ChatError::new(ChatErrorCode::ProcessExited, "the provider process ended while starting"))
            }
            other => other,
        };
        let mut started = match result {
            Ok(started) => started,
            Err(e) => {
                drop(adapter);
                self.generation += 1;
                if let Some(id) = &claimed {
                    self.claims.release(id, &self.owner);
                }
                if matches!(e.code, ChatErrorCode::VersionBlocked | ChatErrorCode::VersionTooOld) {
                    self.version_refused(&e);
                }
                return Err(e);
            }
        };
        if claimed.as_deref() != Some(started.provider_session_id.as_str()) {
            if let Some(old) = &claimed {
                self.claims.release(old, &self.owner);
            }
            if let Err(holder) = self.claims.claim(&started.provider_session_id, self.owner.clone()) {
                adapter.stop().await;
                drop(adapter);
                self.generation += 1;
                return Err(self.owned_elsewhere(&started.provider_session_id, &holder));
            }
            // Another session than the one it was about.
            self.shared.set_context(&self.thread, None);
        }
        let model = started.model.clone().or(model);
        let ready = (started.provider_session_id.clone(), model.clone());
        let is_told = self.ready_sent.as_ref() == Some(&ready);
        if is_told && let Some(ThreadEvent::SessionReady { capabilities, .. }) = &self.ready {
            // What the adapter learned since its start.
            started.caps = *capabilities;
        }
        self.effort_is_set(&asked);
        self.shared.set_live_pid(&self.thread, adapter.pid());
        self.adapter = Some(adapter);
        self.images = started.caps.images;
        // Not one that was chosen while this session started.
        if self.shared.index.get(&self.thread).is_some_and(|t| t.permission == permission) {
            self.shared.new_levels.lock().remove(&self.thread);
        }
        self.session = Some(Session {
            provider_session_id: started.provider_session_id.clone(),
            asked,
            models_of,
            caps: started.caps,
            permission,
        });
        self.phase = Phase::Live;
        self.halted = None;
        self.show_unseen();
        let session_id = started.provider_session_id.clone();
        self.update_thread(|t| t.provider_session_id = Some(session_id));
        if !is_told {
            self.ready_sent = Some(ready);
            self.emit(ThreadEvent::SessionReady {
                provider_session_id: started.provider_session_id,
                model,
                cwd,
                capabilities: started.caps,
            });
        }
        if cannot_ask {
            self.notice(NoticeLevel::Warning, notices::CANNOT_ASK);
        }
        self.refresh_status();
        self.snapshot_diagnostics();
        self.note_models();
        self.take_context();
        Ok(())
    }

    /// The session runs with `asked` now.
    fn effort_is_set(&self, asked: &ModelChoice) {
        if asked.effort.is_none() && self.shared.index.get(&self.thread).is_some_and(|t| t.effort_due) {
            self.mark_thread(|t| t.effort_due = false);
        }
    }

    /// Keeps the models the agent told, for the pickers of all chats.
    fn note_models(&mut self) {
        let (Some(adapter), Some(session)) = (self.adapter.as_mut(), &self.session) else { return };
        let models = adapter.take_models();
        if !models.is_empty()
            && let Some(thread) = self.shared.index.get(&self.thread)
        {
            self.shared.learn_models(&thread.provider, &session.models_of, models, false);
        }
    }

    /// A start that did not happen. Refusals at the gates already left their notice; a full cap keeps the status.
    fn start_failed(&mut self, e: &ChatError) {
        let stopped = self.stop_waits() || self.shared.shutting_down.load(Ordering::SeqCst);
        let keeps = e.code == ChatErrorCode::CapReached || stopped;
        if !keeps {
            self.failure = Some(fail_kind(e.code));
        }
        self.phase = match self.phase {
            _ if self.stop_waits() => Phase::Down(ThreadStatus::Stopped),
            Phase::Down(status) if keeps => Phase::Down(status),
            _ if keeps => Phase::Down(ThreadStatus::Stopped),
            _ => Phase::Down(ThreadStatus::Error),
        };
        self.pump = false;
        // What keeps the queue now is this, not a limit of the turn before.
        self.last_turn_limited &= stopped;
        if stopped {
            // Nothing went wrong.
            self.halted = None;
            self.refresh_status();
            return;
        }
        let noticed = matches!(
            e.code,
            ChatErrorCode::NotInstalled
                | ChatErrorCode::VersionBlocked
                | ChatErrorCode::VersionTooOld
                | ChatErrorCode::CapReached
                | ChatErrorCode::OwnedElsewhere
        ) || matches!(
            e.key.as_deref(),
            Some(notices::AGENT_UNREADABLE | notices::PROGRAM_UNKNOWN | notices::PROGRAM_ONLY_IN_A_CELL | notices::VERSION_LATE)
        );
        if e.code == ChatErrorCode::SignedOut {
            self.halt_with(notices::SIGN_IN);
        } else if e.message == notices::FOLDER_NOT_TRUSTED {
            self.halt_with(notices::FOLDER_NOT_TRUSTED);
        } else if is_about_folder(e) {
            self.halt_with(e.key.as_deref().unwrap_or(&e.message));
        } else {
            self.halted = Some(e.message.clone());
            if !noticed {
                self.notice(NoticeLevel::Error, &e.message);
            }
        }
        self.refresh_status();
    }

    /// `e` kept the thread from going on at the time the user was promised, and nobody was asked about it: the thread says why,
    /// and the lists show that it did not work.
    fn not_resumed(&mut self, e: &ChatError) {
        if self.turn.is_some() || self.adapter.is_some() || self.shared.shutting_down.load(Ordering::SeqCst) {
            return;
        }
        self.start_failed(e);
        let unseen = (!self.shared.is_watched(&self.thread)).then_some(fail_kind(e.code));
        // The limit is over.
        self.update_thread(|t| (t.unseen_failure, t.standstill) = (unseen, None));
    }

    /// The notice `key` about the provider, which also says why the queue waits.
    fn halt_with(&mut self, key: &str) {
        let provider = self.provider_name();
        self.halted = Some(self.shared.deps.tr(key, &[("provider", &provider)]));
        self.notice_with(NoticeLevel::Error, key, &[("provider", provider)]);
    }

    /// The provider answered with a protocol version this build does not speak (the gates only know its CLI version).
    fn version_refused(&mut self, e: &ChatError) {
        if self.waking.is_some() {
            return;
        }
        let provider = self.shared.index.get(&self.thread).map(|t| t.provider);
        let version = provider.and_then(|p| self.shared.deps.provider_version(&p)).unwrap_or_default();
        let params = [("version", version), ("provider", self.provider_name()), ("reason", e.message.clone())];
        self.notice_with(NoticeLevel::Error, notices::VERSION_BLOCKED, &params);
    }

    /// A session id another owner holds: the error, and its notice.
    fn owned_elsewhere(&mut self, session_id: &str, holder: &SessionOwner) -> ChatError {
        let key = match holder {
            SessionOwner::Cell(_) => notices::OWNED_IN_TERMINAL,
            SessionOwner::Thread(_) => notices::OWNED_IN_CHAT,
        };
        if !self.quiet {
            self.notice(NoticeLevel::Error, key);
        }
        owned_elsewhere(session_id, holder)
    }

    /// Keeps the adapter's own diagnostics (argv, stderr tail, parser counters) for `diagnostics`.
    fn snapshot_diagnostics(&self) {
        if let Some(adapter) = self.adapter.as_ref() {
            let text = adapter.diagnostics();
            self.shared.diag(&self.thread, |d| d.adapter = text);
        }
    }

    /// Stops the live session (no event; callers end the turn and report the end themselves).
    async fn stop_session(&mut self) {
        self.requeue_unsent(true);
        let Some(mut adapter) = self.adapter.take() else { return };
        self.generation += 1;
        adapter.stop().await;
        let text = adapter.diagnostics();
        self.shared.diag(&self.thread, |d| d.adapter = text);
        drop(adapter);
        self.session_gone(ThreadStatus::Stopped);
    }

    /// Releases what a session held once its adapter is gone.
    fn session_gone(&mut self, status: ThreadStatus) {
        self.end_late_texts();
        if let Some(session) = self.session.take() {
            self.claims.release(&session.provider_session_id, &self.owner);
        }
        self.ready_sent = None;
        self.dying = false;
        self.pending_model = None;
        self.pending_permission = None;
        self.restart = None;
        self.has_aside = false;
        if !self.approvals.is_empty() {
            self.shared.broker.deny_all(&self.thread, "the session stopped");
        }
        self.phase = Phase::Down(status);
        self.refresh_status();
    }

    /// The adapter reported its process ending. An end mid-turn (or a crash) counts towards the crash loop: the third
    /// within `CRASH_WINDOW` sets the status to `error`. Not one of a session that only sums up or answers beside the chat: who
    /// asked for that hears of it, and the chat itself is not broken.
    fn session_died(&mut self, reason: SessionEndReason) {
        let is_back = self.requeue_unsent(true);
        let Some(adapter) = self.adapter.take() else { return };
        let text = adapter.diagnostics();
        self.shared.diag(&self.thread, |d| d.adapter = text);
        drop(adapter);
        self.generation += 1;
        let mid_turn = self.turn.is_some();
        // A summary has a notice of its own.
        let is_beside = if mid_turn { self.is_compacting() } else { self.woke_alone || self.has_aside };
        let reason = if is_beside { SessionEndReason::Exit } else { reason };
        self.session_gone(ThreadStatus::Stopped);
        if mid_turn {
            self.end_turn(TurnStatus::Failed {
                kind: FailKind::ProcessExited,
                // `PROCESS_GONE` in `threadModel.ts`.
                message: "the provider process ended during the turn".into(),
                model_refused: false,
            });
        }
        self.emit(ThreadEvent::SessionEnded { reason });
        if !is_beside && (mid_turn || reason == SessionEndReason::Crashed) {
            let crashes = self.shared.policy.lock().crash(&self.thread, Instant::now());
            if crashes >= CRASH_LIMIT {
                self.phase = Phase::Down(ThreadStatus::Error);
                self.failure = Some(FailKind::ProcessExited);
                self.notice(NoticeLevel::Error, notices::CRASH_LOOP);
                self.refresh_status();
            } else {
                self.notice(NoticeLevel::Warning, notices::CRASHED);
            }
        }
        if is_back {
            self.notice(NoticeLevel::Info, notices::NOT_READ);
        }
        self.pump &= is_beside && !mid_turn;
        self.flush();
    }

    /// The cap or the idle sweep asks an idle session to stop.
    async fn on_stop(&mut self, why: StopWhy) {
        if self.adapter.is_none() {
            return;
        }
        if self.is_busy() {
            self.shared.keep_live(&self.thread);
            return;
        }
        let is_silent = self.woke_alone;
        self.stop_session().await;
        match why {
            StopWhy::Cap => {
                self.emit(ThreadEvent::SessionEnded { reason: SessionEndReason::Cap });
                if !is_silent {
                    self.notice(NoticeLevel::Info, notices::CAP_STOPPED);
                }
            }
            StopWhy::Idle { minutes } => {
                self.emit(ThreadEvent::SessionEnded { reason: SessionEndReason::IdleStop });
                if !is_silent {
                    self.notice_with(NoticeLevel::Info, notices::IDLE_STOPPED, &[("minutes", minutes.to_string())]);
                }
            }
        }
        self.flush();
    }

    /// An idle session stops now, a busy one after its turn.
    async fn on_restart(&mut self, why: RestartWhy) {
        if self.adapter.is_none() {
            return;
        }
        if !self.is_busy() {
            self.restart_session(why, self.last_turn_limited).await;
        } else {
            self.restart = self.restart.max(Some(why));
        }
    }

    /// Stops the session so the next turn resumes on a new process; with a new account, after a turn that ended on a limit, a
    /// `continue` turn is queued (setting `resumeAfterLoginChange`, at most once per thread per `AUTO_CONTINUE_EVERY`).
    async fn restart_session(&mut self, why: RestartWhy, limited: bool) {
        self.restart = None;
        self.stop_session().await;
        self.emit(ThreadEvent::SessionEnded { reason: SessionEndReason::Exit });
        let provider = self.provider_name();
        match why {
            RestartWhy::Program => {}
            RestartWhy::SignIn => self.notice_with(NoticeLevel::Info, notices::SIGN_IN_CHANGED, &[("provider", provider)]),
            RestartWhy::Account => self.notice_with(NoticeLevel::Info, notices::ACCOUNT_CHANGED, &[("provider", provider)]),
        }
        if why == RestartWhy::Account
            && limited
            && !self.shared.shutting_down.load(Ordering::SeqCst)
            && self.shared.deps.auto_continue_after_login_change()
            && self.shared.policy.lock().may_continue(&self.thread, Instant::now())
        {
            self.last_turn_limited = false;
            let id = uuid::Uuid::new_v4().to_string();
            self.alone.insert(id.clone());
            self.queue.push_front(QueuedMessage {
                id,
                text: CONTINUE_TEXT.into(),
                attachments: Vec::new(),
                created_at: self.now(),
                unseen: Vec::new(),
                parked: false,
            });
            self.emit_queue();
            self.notice(NoticeLevel::Info, notices::AUTO_CONTINUED);
            self.pump = true;
        }
        self.flush();
    }

    /// The rules after a turn ends: a sign-in failure stops the session (status `error`); a pending account change
    /// restarts it.
    async fn after_turn(&mut self, status: TurnStatus) {
        let limited = matches!(status, TurnStatus::Failed { kind: FailKind::Limit, .. });
        self.last_turn_limited = limited;
        if matches!(status, TurnStatus::Failed { kind: FailKind::Auth, .. }) {
            let live = self.adapter.is_some();
            self.stop_session().await;
            if live {
                self.emit(ThreadEvent::SessionEnded { reason: SessionEndReason::Exit });
            }
            self.phase = Phase::Down(ThreadStatus::Error);
            self.failure = Some(FailKind::Auth);
            self.pump = false;
            self.refresh_status();
            self.halt_with(notices::SIGN_IN);
            self.flush();
            return;
        }
        self.restart_if_due(limited).await;
    }

    async fn restart_if_due(&mut self, limited: bool) {
        if let Some(why) = self.restart
            && self.adapter.is_some()
            && self.turn.is_none()
            && !self.has_aside
        {
            self.restart_session(why, limited).await;
        }
    }

    /// App exit: the session stops now; an open turn ends `interrupted`.
    async fn on_shutdown(&mut self) {
        // A turn that works until the quit is a use up to this moment.
        self.is_closing = self.current_status() != ThreadStatus::Working;
        self.keep_asked();
        self.shared.broker.deny_all(&self.thread, "the app is closing");
        self.deferred.clear();
        self.pump = false;
        let live = self.adapter.is_some();
        // The log says of a turn that is cut off here what it says after a hard stop (`recover_open_turns`).
        let is_cut_off = live && self.turn.is_some() && !self.is_compacting();
        let reason = if is_cut_off { SessionEndReason::Crashed } else { SessionEndReason::Exit };
        self.stop_session().await;
        self.end_turn(TurnStatus::Interrupted);
        if live {
            self.emit(ThreadEvent::SessionEnded { reason });
        }
        if is_cut_off {
            self.update_thread(|t| t.standstill = Some(Standstill::CutOff));
        }
        self.just_ended = None;
        self.flush();
    }

    /// `replies`: see [`Actor::wait_in_stop`].
    async fn on_interrupt(&mut self, by_user: bool, replies: &mut Vec<Reply<Result<(), ChatError>>>) {
        if by_user {
            self.shared.forget_resume(&self.thread);
            self.hold_answers();
        }
        let Some(turn) = self.turn.as_mut() else {
            // The start that this ended left its messages in the queue.
            if by_user {
                self.park(&HashSet::new());
            }
            return;
        };
        turn.is_stopping = true;
        if by_user {
            self.stopped = Some(HashSet::new());
        }
        // The user is there and wants no more of this turn.
        self.asked.clear();
        let can_interrupt = self.session.as_ref().is_some_and(|s| s.caps.interrupt);
        let mut warning = None;
        if let Some(stop) = self.adapter.as_mut().filter(|_| can_interrupt).map(|adapter| adapter.interrupt()) {
            match self.wait_in_stop(stop, replies).await {
                Ok(()) => return,
                Err(e) => warning = e.key,
            }
        }
        let is_back = self.requeue_unsent(true);
        self.stop_session().await;
        self.end_turn(TurnStatus::Interrupted);
        if let Some(key) = warning {
            self.notice(NoticeLevel::Warning, &key);
        }
        if is_back {
            self.notice(NoticeLevel::Info, notices::NOT_READ);
        }
    }

    async fn on_close(&mut self, reason: &str) {
        self.shared.broker.deny_all(&self.thread, reason);
        self.shared.forget_resume(&self.thread);
        self.deferred.clear();
        let had_session = self.adapter.is_some();
        self.stop_session().await;
        self.shared.release_session(&self.thread);
        self.owed_closed();
        if !self.queue.is_empty() {
            self.change_queue(Vec::new());
        }
        self.end_turn(TurnStatus::Interrupted);
        if had_session {
            self.emit(ThreadEvent::SessionEnded { reason: SessionEndReason::Closed });
        }
        self.pump = false;
        self.flush();
    }

    /// Stops the session and gives it up, so that a terminal cell can resume it. Not while the agent works or waits for an
    /// answer, nor while another owner holds the session.
    async fn on_hand_over(&mut self) -> Result<TerminalHandoff, ChatError> {
        if self.turn.is_some() || !self.approvals.is_empty() {
            return Err(working());
        }
        let thread = self.shared.index.get(&self.thread).ok_or_else(|| unknown_thread(&self.thread))?;
        let refused = |m: &str| ChatError::new(ChatErrorCode::Refused, m);
        if !hand_over_allowed(thread.provider.as_str()) {
            return Err(refused("a terminal cannot resume the sessions of this provider"));
        }
        // The session of a branch without an answer does not hold the conversation.
        let session = thread.provider_session_id.filter(|_| self.branch.is_none());
        let session_id = session.ok_or_else(|| refused("the thread has no session yet"))?;
        self.claims.claim(&session_id, self.owner.clone()).map_err(|holder| owned_elsewhere(&session_id, &holder))?;
        // What the agent did not get stays queued; it must not start the session again.
        self.pump = false;
        let live = self.adapter.is_some();
        self.stop_session().await;
        if live {
            self.emit(ThreadEvent::SessionEnded { reason: SessionEndReason::Closed });
        }
        self.claims.release(&session_id, &self.owner);
        self.mark_thread(|t| t.adopted = true);
        self.phase = Phase::Down(ThreadStatus::Stopped);
        // The conversation goes on there, and nobody tells how full it gets.
        self.shared.set_context(&self.thread, None);
        self.hold_answers();
        self.close_questions();
        self.shared.forget_resume(&self.thread);
        self.refresh_status();
        self.flush();
        Ok(TerminalHandoff { cell_command: HandoffCommand::Resume, provider: thread.provider, session_id, cwd: thread.cwd })
    }

    fn rename(&mut self, title: String) {
        let title = title.trim().to_string();
        self.update_thread(|t| {
            t.title = title.clone();
            t.title_source = TitleSource::User;
        });
        self.emit(ThreadEvent::TitleChanged { title, source: TitleSource::User });
    }

    /// Whether the agent that runs takes no pictures and `attachments` has one that only an agent with eyes can use.
    fn cannot_see(&self, attachments: &[Attachment]) -> bool {
        self.session.as_ref().is_some_and(|s| s.caps.images == Some(false)) && attachments.iter().any(Attachment::needs_eyes)
    }

    /// Fills in where the adapter finds the pictures of a message ([`for_agent`]).
    fn find_pictures(&self, mut input: UserInput) -> BoxFuture<'static, Result<UserInput, ChatError>> {
        if input.attachments.iter().all(|a| a.media.is_none()) {
            return Box::pin(std::future::ready(Ok(input)));
        }
        let (store, thread) = (self.shared.media.clone(), self.thread.clone());
        Box::pin(async move {
            let found = tokio::task::spawn_blocking(move || for_agent(&store, &thread, &mut input).map(|()| input)).await;
            found.unwrap_or_else(|e| Err(ChatError::new(ChatErrorCode::Failed, e.to_string())))
        })
    }

    /// What went wrong in the words of the user, where there are any.
    fn told(&self, e: &ChatError) -> String {
        e.key.as_deref().map_or_else(|| e.message.clone(), |key| self.shared.deps.tr(key, &[]))
    }

    /// Opens a turn and sends its first message, unless what it is about ended while the session started. `id` is the one the
    /// message had in the queue. A picture that the agent cannot see keeps the message of the user in the queue, where the
    /// user decides what to do with it; the messages behind it go on.
    async fn open_turn(&mut self, mut input: UserInput, origin: TurnOrigin, id: Option<String>) {
        if !self.may_begin(&input, origin) {
            return;
        }
        if self.cannot_see(&input.attachments) {
            if automation_origin(origin).is_none() {
                self.requeue_front(input, origin, id);
                self.pump = true;
                self.notice(NoticeLevel::Warning, NO_PICTURES);
                self.refresh_status();
                return;
            }
            // Nobody is there to ask.
            without_pictures(&mut input);
        }
        let is_alone = match &id {
            Some(id) => self.alone.contains(id),
            None => std::mem::take(&mut self.goes_alone),
        };
        self.joined_by_user = None;
        if is_alone {
            self.shared.notify(|observer| observer.begins_alone(&self.thread));
        }
        let turn_id = self.begin_turn(origin, is_alone);
        let owes = self.owed_begins(origin, &input.text, is_alone);
        if let Some(turn) = self.turn.as_mut() {
            turn.owes = owes;
            turn.is_for_agent = origin == TurnOrigin::Agent && message_id(&input.text).is_some();
        }
        self.shared.notify(|observer| observer.turn_started(&self.thread, origin, &input.text));
        self.emit(ThreadEvent::UserMessage {
            item_id: ItemId::of(&turn_id, 0),
            text: input.text.clone(),
            attachments: input.attachments.clone(),
        });
        self.kept.extend(self.held.take());
        self.hide_held();
        self.save_queue();
        self.name_after(&input.text);
        self.note_user_message(&input.text, &input.attachments, origin);
        let packet = self.branch.as_ref().filter(|branch| branch.fork_session.is_none()).map(|branch| &branch.packet);
        // A command keeps its place at the start; the next message tells.
        let tells = packet.is_some() || !(is_command(&input.text) && self.client() == Some(McpClientKind::Acp));
        let reactions = self.new_reactions(origin, is_alone, &input.text);
        let input = if tells { UserInput { text: expired::with_word(&self.expired, &input.text), ..input } } else { input };
        let input = match &reactions {
            Some((_, word)) => UserInput { text: joined(word, &input.text), ..input },
            None => input,
        };
        let input = match packet {
            Some(packet) => UserInput { text: with_packet(packet, &input.text), ..input },
            None => input,
        };
        let input = self.find_pictures(input).await;
        let result = match (input, self.adapter.as_mut()) {
            (Ok(input), Some(adapter)) => adapter.send(input, SendMode::Queue).await,
            (Err(e), _) => Err(e),
            (_, None) => Err(ChatError::new(ChatErrorCode::ProcessExited, "no provider session")),
        };
        if result.is_ok() && tells {
            self.expired.clear();
        }
        if let Some((items, _)) = reactions.filter(|_| result.is_ok()) {
            self.reactions_told(&items);
        }
        if let Err(e) = result
            && self.turn.as_ref().is_some_and(|t| t.id == turn_id)
        {
            let died = e.code == ChatErrorCode::ProcessExited;
            let (kind, message) = (fail_kind(e.code), self.told(&e));
            let model_refused = kind == FailKind::Provider && refuses_model(&message);
            self.end_turn(TurnStatus::Failed { kind, message, model_refused });
            if died {
                // `sessionEnded` is on its way: the queue waits for the resume instead of failing on the dead process.
                self.pump = false;
                self.dying = self.adapter.is_some();
            }
        }
    }

    /// Shows what the agent hands over, except what the turn shows large already.
    fn hand_over(&mut self, items: Vec<ChatMedia>, caption: Option<String>) -> Result<Vec<ChatMedia>, ChatError> {
        // A call that ends after its turn belongs to it all the same.
        let turn_id = self.turn.as_ref().map(|turn| &turn.id).or(self.last_turn.as_ref()).cloned();
        let turn_id = turn_id.ok_or_else(|| ChatError::new(ChatErrorCode::Refused, "no answer is being written"))?;
        let mut shown = self.turn.as_ref().map(|turn| turn.shown.media.clone()).unwrap_or_default();
        let known = shown.len();
        let mut answer = Vec::new();
        for media in items {
            let earlier = shown.iter().find(|earlier| earlier.sha256 == media.sha256).cloned();
            answer.push(earlier.unwrap_or_else(|| {
                shown.push(media.clone());
                media
            }));
        }
        if let Some(turn) = self.turn.as_mut() {
            turn.has_handed_over = true;
        }
        self.show_media(turn_id, shown.split_off(known), caption);
        Ok(answer)
    }

    /// Shows a message no turn answers: in the running turn, else under an id of its own.
    fn record(&mut self, input: UserInput) {
        let item_id = self.turn.as_mut().map_or_else(|| ItemId(uuid::Uuid::new_v4().to_string()), OpenTurn::next_id);
        let UserInput { text, attachments } = input;
        self.name_after(&text);
        self.note_user_message(&text, &attachments, TurnOrigin::User);
        self.emit(ThreadEvent::UserMessage { item_id, text, attachments });
    }

    /// Titles a thread without a title after `message`; whether it did.
    fn name_after(&self, message: &str) -> bool {
        let title = title_from_message(&redact(message, &self.secrets()));
        let mut named = false;
        if !title.is_empty() {
            self.update_thread(|t| {
                if t.title.is_empty() && t.title_source == TitleSource::Auto {
                    t.title = title;
                    named = true;
                }
            });
        }
        named
    }

    /// Ends the texts that came after the end of the last turn, in that turn: nothing else would, and the next turn or the end
    /// of the session forgets them.
    fn end_late_texts(&mut self) {
        let Some(last) = self.last_turn.clone().filter(|_| self.turn.is_none()) else { return };
        let ended = self.open.lock().ended_texts(&last, self.now());
        for item in ended {
            self.emit(ThreadEvent::ItemCompleted { item });
        }
    }

    /// `is_alone`: nobody wrote the message, or it is none of the user, whatever `origin` says.
    fn begin_turn(&mut self, origin: TurnOrigin, is_alone: bool) -> TurnId {
        self.end_late_texts();
        self.shown_pictures.clear();
        self.is_counted = false;
        (self.woke_alone, self.keeps_place) = (false, false);
        self.shared.forget_contexts(&self.thread);
        self.turn_seq += 1;
        let id = TurnId::of(&self.thread, self.turn_seq);
        self.turn = Some(OpenTurn {
            id: id.clone(),
            origin,
            has_user: automation_origin(origin).is_none() && !is_alone,
            is_stopping: false,
            started_ms: self.now(),
            last_text: None,
            has_handed_over: false,
            owes: Vec::new(),
            is_for_agent: false,
            made: Made::default(),
            shown: Shown::default(),
            next_item: 1,
            locals: HashMap::new(),
            compaction: None,
        });
        self.last_turn = Some(id.clone());
        self.shared.turns.lock().insert(self.thread.clone(), id.clone());
        self.emit(ThreadEvent::TurnStarted { turn_id: id.clone(), origin });
        self.refresh_status();
        id
    }

    /// Ends the open turn with `status` (the actor's own end: interrupt without the capability, a failed send).
    fn end_turn(&mut self, status: TurnStatus) {
        let Some(mut turn) = self.turn.take() else { return };
        if turn.compaction.is_some() {
            return self.compaction_over(turn, status);
        }
        let duration_ms = u64::try_from(self.now() - turn.started_ms).unwrap_or(0);
        self.end_texts(&mut turn);
        self.emit(ThreadEvent::TurnEnded { turn_id: turn.id.clone(), status: status.clone(), duration_ms });
        self.turn_done(turn, status);
    }

    /// Ends the texts of a turn that ends without their last word (an error, a crash, a stop): deltas are not in the log,
    /// so what the user saw would be gone with the next read.
    fn end_texts(&mut self, turn: &mut OpenTurn) {
        let ended = self.open.lock().ended_texts(&turn.id, self.now());
        for item in ended {
            // The turn is taken already, so `emit` does not note its last message.
            if let ItemBody::AgentMessage { text, .. } = &item.body {
                turn.last_text = Some(text.clone());
            }
            self.emit(ThreadEvent::ItemCompleted { item });
        }
    }

    fn turn_done(&mut self, turn: OpenTurn, status: TurnStatus) {
        if status != TurnStatus::Completed && !self.approvals.is_empty() {
            // Nobody waits for the answer any more. After a completed turn a subagent may still do.
            self.shared.broker.deny_all(&self.thread, "the turn ended");
        }
        self.flush();
        self.shared.note_made(&self.thread, std::mem::take(&mut self.made));
        // After a turn that failed the queue waits: the next message would only run into the same limit or error.
        self.halted = match &status {
            TurnStatus::Failed { message, .. } => Some(message.clone()),
            _ => None,
        };
        self.pump = self.halted.is_none();
        if let Some(after) = self.stopped.take() {
            self.park(&after);
        }
        self.shared.turns.lock().remove(&self.thread);
        self.owed_ends(&turn, &status);
        self.count_answer(&turn);
        self.refresh_status();
        self.snapshot_diagnostics();
        self.note_models();
        self.take_context();
        self.just_ended = Some(Ended::Turn(status.clone()));
        let known: HashSet<&String> = self.queue.iter().map(|message| &message.id).collect();
        self.alone.retain(|id| known.contains(id));
        if let Some(thread) = self.shared.index.get(&self.thread) {
            if matches!(status, TurnStatus::Failed { kind: FailKind::Limit, .. }) && automation_origin(turn.origin).is_none() {
                self.shared.arm_by_itself(&thread, turn.has_user);
            }
            let has_text = turn.last_text.as_ref().is_some_and(|text| !text.trim().is_empty());
            let has_word =
                has_text || turn.has_handed_over || thread.open_questions > 0 || self.shared.is_owed(&self.thread, &turn.id);
            let end = TurnEnd { thread, turn_id: turn.id, origin: turn.origin, status, last_text: turn.last_text, has_word };
            self.shared.notify(|observer| observer.turn_ended(&end));
        }
        // The answers to what it asked may wait for its end.
        self.shared.answers_changed.notify_one();
    }

    /// `input` as a queued message. A message of the user starts its turn as `queue`, every other one keeps its origin.
    fn queued(&mut self, input: UserInput, origin: TurnOrigin) -> QueuedMessage {
        let id = uuid::Uuid::new_v4().to_string();
        if let Some(origin) = automation_origin(origin) {
            self.queued_origins.insert(id.clone(), origin);
        }
        QueuedMessage {
            id,
            text: input.text,
            attachments: input.attachments,
            created_at: self.now(),
            unseen: Vec::new(),
            parked: false,
        }
    }

    /// The user changed the queue, or the thread was closed. The pictures of what it lost go too, where nothing else shows them.
    fn change_queue(&mut self, items: Vec<QueuedMessage>) {
        let pictures = |queue: &VecDeque<QueuedMessage>| -> HashSet<MediaId> {
            let copies = |a: &Attachment| a.media.iter().chain(&a.small).map(|media| media.id.clone()).collect::<Vec<_>>();
            queue.iter().flat_map(|m| &m.attachments).flat_map(copies).collect()
        };
        let before = pictures(&self.queue);
        self.set_queue(items);
        let gone: Vec<MediaId> = before.difference(&pictures(&self.queue)).cloned().collect();
        if !gone.is_empty() {
            let (store, thread) = (self.shared.media.clone(), self.thread.clone());
            // What cannot go takes some room and nothing else.
            tokio::task::spawn_blocking(move || store.drop_unsent(&thread, &gone));
        }
    }

    /// Replaces the queue, without what went out meanwhile.
    fn set_queue(&mut self, mut items: Vec<QueuedMessage>) {
        items.retain(|m| !self.sent_ids.contains(&m.id));
        self.queued_origins.retain(|id, _| items.iter().any(|m| &m.id == id));
        self.queue = items.into();
        self.emit_queue();
    }

    /// Not while a session starts: `handle_while_starting` answers then.
    fn withdraw(&mut self, start: &str) -> Withdrawal {
        if self.turn.is_some() || (self.pump && self.has_next()) {
            return Withdrawal::Busy;
        }
        self.unqueue(start);
        Withdrawal::Gone { reason: self.halted.clone() }
    }

    /// Takes the messages that begin with `start` out of the queue; whether there was one.
    fn unqueue(&mut self, start: &str) -> bool {
        let (gone, rest): (Vec<_>, Vec<_>) = self.queue.iter().cloned().partition(|m| m.text.starts_with(start));
        if !gone.is_empty() {
            self.set_queue(rest);
        }
        !gone.is_empty()
    }

    /// Whether a queued message may go out.
    fn has_next(&self) -> bool {
        self.next_at().is_some()
    }

    /// Where in the queue the first message stands that may go out.
    fn next_at(&self) -> Option<usize> {
        self.queue.iter().enumerate().position(|(at, m)| self.may_go(at, m))
    }

    /// Whether the queued message `m` at `at` may go out.
    fn may_go(&self, at: usize, m: &QueuedMessage) -> bool {
        !self.parked.contains_key(&m.id) && !self.is_held(at, m) && self.unseen_of(m).is_empty()
    }

    /// Whether the queued message `m` at `at` stays there also when the user writes a new one: they stopped the turn before it,
    /// they edit it, or it stands behind the one they edit.
    fn is_held(&self, at: usize, m: &QueuedMessage) -> bool {
        let is_edited = |edit: &Edit| {
            m.id == edit.id || edit.behind.contains(&m.id) && self.queue.iter().take(at).any(|before| before.id == edit.id)
        };
        self.parked.get(&m.id) == Some(&Parked::Stop) || self.edited.as_ref().is_some_and(is_edited)
    }

    /// The pictures of a queued message that keep it there. None for a message to others, who may see them, nor for one of an
    /// automation: nobody can be asked, so it goes without them.
    fn unseen_of(&self, message: &QueuedMessage) -> Vec<MediaId> {
        if self.images != Some(false) || self.queued_origins.contains_key(&message.id) {
            return Vec::new();
        }
        let needing = message.attachments.iter().filter(|a| a.needs_eyes()).filter_map(|a| a.media.as_ref());
        let unseen: Vec<MediaId> = needing.map(|media| media.id.clone()).collect();
        if unseen.is_empty() || self.way_to_others(&message.id).is_some() { Vec::new() } else { unseen }
    }

    /// Notes which pictures keep messages in the queue; whether that changed. While no session has said whether its agent
    /// sees pictures, what the last one led to stays.
    fn mark_unseen(&mut self) -> bool {
        let still = |m: &QueuedMessage| {
            let has = |id: &&MediaId| m.attachments.iter().filter_map(|a| a.media.as_ref()).any(|media| media.id == **id);
            m.unseen.iter().filter(has).cloned().collect()
        };
        let marks = self.queue.iter().map(|m| if self.images.is_none() { still(m) } else { self.unseen_of(m) });
        let marked: Vec<Vec<MediaId>> = marks.collect();
        let mut is_changed = false;
        for (message, unseen) in self.queue.iter_mut().zip(marked) {
            is_changed |= message.unseen != unseen;
            message.unseen = unseen;
        }
        is_changed
    }

    /// Notes which messages wait however many turns end; whether that changed.
    fn mark_parked(&mut self) -> bool {
        let mut is_changed = false;
        for message in &mut self.queue {
            let parked = self.parked.contains_key(&message.id);
            is_changed |= std::mem::replace(&mut message.parked, parked) != parked;
        }
        is_changed
    }

    /// Shows which messages wait for the user when that changed on its own: the session said what it sees, or a file is gone.
    fn show_unseen(&mut self) {
        if self.images.is_some() && self.mark_unseen() {
            self.emit_queue();
        }
    }

    /// Takes the first message of the queue that may go out, to send it. On disk it stays until its turn starts.
    fn take_next(&mut self) -> Option<QueuedMessage> {
        self.take_at(self.next_at()?)
    }

    /// [`Actor::take_next`] for the message at `at`.
    fn take_at(&mut self, at: usize) -> Option<QueuedMessage> {
        let next = self.queue.remove(at)?;
        let origin = self.queued_origins.get(&next.id).copied();
        let (is_alone, agreed) = (self.alone.contains(&next.id), self.agreed_for(&next.text));
        self.held = Some(WaitingMessage { message: next.clone(), origin, is_alone, agreed });
        self.went_out(next.id.clone());
        self.show_queue();
        Some(next)
    }

    /// Remembers that the queued message `id` went out.
    fn went_out(&mut self, id: String) {
        self.sent_ids.push_back(id);
        if self.sent_ids.len() > SENT_IDS {
            self.sent_ids.pop_front();
        }
    }

    /// Whether the message is in the queue, now at its head.
    fn move_to_front(&mut self, id: &str) -> bool {
        let Some(at) = self.queue.iter().position(|m| m.id == id) else { return false };
        if at > 0
            && let Some(message) = self.queue.remove(at)
        {
            self.queue.push_front(message);
            self.emit_queue();
        }
        true
    }

    /// The id the message has in the queue.
    fn enqueue(&mut self, input: UserInput, origin: TurnOrigin) -> String {
        let message = self.queued(input, origin);
        let id = message.id.clone();
        self.queue.push_back(message);
        self.emit_queue();
        id
    }

    /// Queues a message behind the turn that runs. After a stop one of the user goes out once the turn is over.
    fn enqueue_behind_turn(&mut self, input: UserInput, mode: SendMode, origin: TurnOrigin) -> String {
        let id = self.enqueue(input, origin);
        self.join_later(id.clone(), mode, origin);
        if let Some(after) = self.stopped.as_mut().filter(|_| origin == TurnOrigin::User) {
            after.insert(id.clone());
        }
        id
    }

    /// See [`Actor::alone`].
    fn note_alone(&mut self, id: &str, is_alone: bool) {
        if is_alone {
            self.alone.insert(id.to_string());
            self.save_queue();
        }
    }

    /// Forgets the message of a start that was refused: whoever sent it keeps it. `queued`: its id when it stood in the queue.
    fn take_back(&mut self, queued: Option<String>) {
        self.held = None;
        self.unanswered = None;
        match queued {
            Some(id) => {
                self.queued_origins.remove(&id);
                self.queue.retain(|m| m.id != id);
                self.emit_queue();
            }
            None => self.save_queue(),
        }
        self.hide_held();
    }

    /// Puts a message that could not start its turn back at the head of the queue (the next send retries it), as the one it
    /// was there.
    fn requeue_front(&mut self, input: UserInput, origin: TurnOrigin, id: Option<String>) {
        if !self.may_begin(&input, origin) {
            self.pump = false;
            return;
        }
        let mut message = self.queued(input, origin);
        if id.is_none() && std::mem::take(&mut self.goes_alone) {
            self.alone.insert(message.id.clone());
        }
        if let Some(id) = id {
            self.sent_ids.retain(|sent| *sent != id);
            if let Some(origin) = self.queued_origins.remove(&message.id) {
                self.queued_origins.insert(id.clone(), origin);
            }
            message.id = id;
        }
        self.queue.push_front(message);
        self.held = None;
        self.pump = false;
        self.emit_queue();
        self.hide_held();
    }

    /// Whether the user sent the message themselves.
    fn is_users(&self, message: &WaitingMessage) -> bool {
        message.origin.is_none() && !message.is_alone
    }

    /// Puts the messages of the turn that the agent never read at the head of the queue; whether there was one.
    fn requeue_unsent(&mut self, is_gone: bool) -> bool {
        let unsent = self.adapter.as_mut().map(|a| a.take_unsent(is_gone)).unwrap_or_default();
        if unsent.is_empty() {
            return false;
        }
        let mut sent = self.kept.split_off(self.kept.len().saturating_sub(unsent.len()));
        for input in unsent.into_iter().rev() {
            let is_users = sent.pop_back().is_some_and(|sent| self.is_users(&sent));
            let message = self.queued(input, TurnOrigin::Queue);
            if !is_users {
                self.alone.insert(message.id.clone());
            }
            self.queue.push_front(message);
        }
        self.emit_queue();
        true
    }

    /// The queue changed.
    fn emit_queue(&mut self) {
        self.show_queue();
        self.save_queue();
        self.owed_queue();
    }

    fn show_queue(&mut self) {
        self.mark_unseen();
        self.mark_parked();
        self.joining.retain(|id| self.queue.iter().any(|m| m.id == *id));
        let items = self.queue.iter().cloned().collect();
        self.emit(ThreadEvent::QueueChanged { items });
        let has_unseen = self.queue.iter().any(|m| !m.unseen.is_empty());
        if std::mem::replace(&mut self.has_unseen, has_unseen) != has_unseen {
            self.refresh_status();
        }
    }

    /// Shows the held message as the one whose session starts: it is in no queue, and a user message only once its turn begins.
    fn show_held(&mut self) {
        if let Some(WaitingMessage { message, origin, .. }) = self.held.clone() {
            self.shows_held = true;
            self.emit(ThreadEvent::Starting { message: Some(message), origin });
        }
    }

    /// After what shows the message where it is now.
    fn hide_held(&mut self) {
        if std::mem::take(&mut self.shows_held) {
            self.emit(ThreadEvent::Starting { message: None, origin: None });
        }
    }

    /// Keeps a message on disk whose session has to start first.
    fn hold(&mut self, input: &UserInput, origin: TurnOrigin) {
        self.held = Some(self.waiting(input, origin));
        self.save_queue();
    }

    /// `input` as the file of the queue has it.
    fn waiting(&self, input: &UserInput, origin: TurnOrigin) -> WaitingMessage {
        let UserInput { text, attachments } = input.clone();
        let (id, agreed) = (uuid::Uuid::new_v4().to_string(), self.agreed_for(&text));
        let message = QueuedMessage { id, text, attachments, created_at: self.now(), unseen: Vec::new(), parked: false };
        WaitingMessage { message, origin: automation_origin(origin), is_alone: self.goes_alone, agreed }
    }

    /// Writes what waits, after the log that shows it.
    fn save_queue(&mut self) {
        self.queue_unsaved = true;
        self.flush();
    }

    fn write_queue(&mut self) -> std::io::Result<()> {
        let origin = |id: &str| self.queued_origins.get(id).copied();
        let is_alone = |id: &String| self.alone.contains(id);
        let queued = self.queue.iter().map(|m| WaitingMessage {
            message: m.clone(),
            origin: origin(&m.id),
            is_alone: is_alone(&m.id),
            agreed: self.agreed_for(&m.text),
        });
        let items = self.kept.iter().chain(&self.held).cloned().chain(queued);
        let queue = SavedQueue { items: items.filter(|m| Some(&m.message.id) != self.unanswered.as_ref()).collect() };
        if queue.items.is_empty() && !self.queue_on_disk {
            return Ok(());
        }
        let saved = queue.save(&self.shared.dirs, &self.thread);
        self.queue_on_disk = !queue.items.is_empty() || saved.is_err();
        saved
    }

    fn notice(&mut self, level: NoticeLevel, key: &str) {
        self.notice_with(level, key, &[]);
    }

    fn notice_with(&mut self, level: NoticeLevel, key: &str, params: &[(&str, String)]) {
        self.post_notice(level, key.to_string(), params.iter().map(|(k, v)| (k.to_string(), v.clone())).collect());
    }

    /// A notice (a Polish message key and its params), also kept for `diagnostics`.
    fn post_notice(&mut self, level: NoticeLevel, key: String, params: BTreeMap<String, String>) {
        let line =
            if params.is_empty() { key.clone() } else { format!("{key} {}", serde_json::to_string(&params).unwrap_or_default()) };
        self.shared.diag(&self.thread, |d| {
            d.notices.push_back(line);
            while d.notices.len() > DIAG_NOTICES {
                d.notices.pop_front();
            }
        });
        self.emit(ThreadEvent::Notice { level, key, params });
    }

    /// Writes the pictures of an event before the event is shown: so the events stay in their order, and none names a picture
    /// that is not there.
    async fn keep_pictures(&mut self, found: Found) -> (Vec<ChatMedia>, Vec<Note>) {
        let count = found.pictures.len();
        if count == 0 {
            return (Vec::new(), found.notes);
        }
        let (shared, thread) = (self.shared.clone(), self.thread.clone());
        let (done, kept) = oneshot::channel();
        tokio::task::spawn_blocking(move || {
            let place = shared.index.get(&thread).map(|thread| shared.media_place(&thread));
            let to = Keeper { store: &shared.media, owner: MediaOwner::from(&thread), place, data_dir: &shared.data_dir };
            if let Err((late, _)) = done.send(found.keep(&to)) {
                // Nobody waits any more, and no event names them.
                for media in late {
                    let _ = shared.media.remove(&to.owner, &media.id);
                }
            }
        });
        match tokio::time::timeout(KEEP_WITHIN, kept).await {
            Ok(Ok(kept)) => kept,
            _ => (Vec::new(), vec![Note::NotKept(count)]),
        }
    }

    /// Shows an event with its pictures: in the result of a command or a tool call, else as an item of their own after it.
    fn on_event_with(&mut self, mut event: ThreadEvent, media: Vec<ChatMedia>, notes: &[Note]) {
        let ThreadEvent::ItemCompleted { item } = &mut event else { return self.on_adapter_event(event) };
        // What Codex made is an answer, not the output of a step.
        let is_made = media.iter().any(|m| m.origin == MediaOrigin::Generated);
        let mut own = item.clone();
        let (left, has_notes) = match &mut item.body {
            ItemBody::ToolCall { .. } if is_made => (media, true),
            ItemBody::Command { media: shown, .. } | ItemBody::ToolCall { media: shown, .. } => {
                *shown = media;
                (Vec::new(), true)
            }
            _ => (media, false),
        };
        if !matches!(own.body, ItemBody::Media { .. }) {
            // Ids of the provider are no `local:` ones, but the new item gets one of the thread.
            own.id = ItemId(format!("local:{}:media", own.id.0));
            own.started_at = own.ended_at.unwrap_or(own.started_at);
            self.show_item(event, if has_notes { notes } else { &[] });
        }
        for note in notes.iter().filter(|_| !has_notes) {
            let (key, count) = note.message();
            let params: Vec<_> = count.iter().map(|count| ("count", count.to_string())).collect();
            self.notice_with(NoticeLevel::Info, key, &params);
        }
        if !left.is_empty() {
            own.body = ItemBody::Media { items: left, caption: None };
            self.on_adapter_event(ThreadEvent::ItemCompleted { item: own });
        }
    }

    /// Writes `notes` below the text of a result, in the language the user has now.
    fn add_notes(&self, text: &mut String, notes: &[Note]) {
        for note in notes {
            let (key, count) = note.message();
            let count = count.map(|count| count.to_string());
            let params: Vec<_> = count.iter().map(|count| ("count", count.as_str())).collect();
            if !text.is_empty() && !text.ends_with('\n') {
                text.push('\n');
            }
            text.push_str(&self.shared.deps.tr(key, &params));
        }
    }

    /// Writes the notes about the pictures of a step into its result. An agent may tell more about a call that ended: its item
    /// comes again, while its pictures and notes only came with the first end, so they stay with it.
    fn keep_shown_pictures(&mut self, event: &mut ThreadEvent, notes: &[Note]) {
        let ThreadEvent::ItemCompleted { item } = event else { return };
        let (ItemBody::Command { media, .. } | ItemBody::ToolCall { media, .. }) = &mut item.body else { return };
        let mut notes = notes.to_vec();
        if !media.is_empty() || !notes.is_empty() {
            self.shown_pictures.insert(item.id.clone(), (media.clone(), notes.clone()));
        } else if let Some(shown) = self.shown_pictures.get(&item.id) {
            (*media, notes) = shown.clone();
        }
        if notes.is_empty() {
            return;
        }
        match &mut item.body {
            ItemBody::Command { output_tail, .. } => self.add_notes(output_tail, &notes),
            ItemBody::ToolCall { result_summary, .. } => self.add_notes(result_summary.get_or_insert_default(), &notes),
            _ => {}
        }
    }

    /// Shows an event of the provider that changes nothing in the thread but its rows.
    fn show_item(&mut self, mut event: ThreadEvent, notes: &[Note]) {
        if matches!(event, ThreadEvent::ItemCompleted { .. }) {
            self.branch_taken();
        }
        self.stamp(&mut event);
        self.keep_shown_pictures(&mut event, notes);
        self.emit(event);
    }

    /// Gives a complete message the pictures its text names. Before a turn ends well it shows the files that its last message
    /// only names, unless the agent handed some over.
    async fn with_answer_media(&mut self, mut event: ThreadEvent) -> ThreadEvent {
        match &mut event {
            ThreadEvent::ItemCompleted { item } => {
                let ItemBody::AgentMessage { text, media } = &mut item.body else { return event };
                let spans = picture_spans(text);
                let turn_id = self.turn.as_ref().map(|turn| &turn.id).or(self.last_turn.as_ref()).cloned();
                if !spans.is_empty()
                    && let Some(turn_id) = turn_id
                {
                    let mut coming = spans.clone();
                    let shown = self.turn.as_ref().map(|turn| turn.shown.media.clone()).unwrap_or_default();
                    let (shared, thread) = (self.shared.clone(), self.thread.clone());
                    let copy = move |store: &MediaStore, owner: &MediaOwner, place: &MediaPlace, found: &_| {
                        // Only for a picture that is not in the folders of the thread.
                        let open = LazyCell::new(|| shared.index.get(&thread).map(|thread| shared.show_place(&thread)));
                        let is_open = |real: &Path| open.as_ref().is_some_and(|open| open.shows_picture(real));
                        copy_pictures(store, owner, place, &is_open, &spans, &shown, found);
                    };
                    let (items, is_whole) = self.copy_media(turn_id, copy).await;
                    coming.retain(|span| !is_whole && !items.iter().any(|m| m.src.as_ref() == Some(&span.raw)));
                    if let Some(turn) = self.turn.as_mut() {
                        turn.shown.coming.extend(coming.into_iter().map(|span| span.address));
                    }
                    media.extend(items);
                }
            }
            ThreadEvent::TurnEnded { status: TurnStatus::Completed, .. } => self.show_named_files().await,
            _ => {}
        }
        event
    }

    async fn show_named_files(&mut self) {
        let Some(turn) = self.turn.as_ref().filter(|turn| !turn.has_handed_over) else { return };
        let names = named_files(turn.last_text.as_deref().unwrap_or_default());
        if names.is_empty() {
            return;
        }
        let since = SystemTime::UNIX_EPOCH + Duration::from_millis(u64::try_from(turn.started_ms).unwrap_or(0));
        let (turn_id, shown) = (turn.id.clone(), turn.shown.clone());
        let copy = move |store: &MediaStore, owner: &MediaOwner, place: &MediaPlace, found: &_| {
            copy_new_files(store, owner, place, &names, since, shown, found);
        };
        let (items, _) = self.copy_media(turn_id.clone(), copy).await;
        self.show_media(turn_id, items, None);
    }

    /// Runs `copy` beside the actor and answers what it found within [`MEDIA_WITHIN`], or until a command comes that should not
    /// wait, and whether that is all. The rest comes as [`Cmd::LateMedia`].
    async fn copy_media(
        &mut self,
        turn_id: TurnId,
        copy: impl FnOnce(&MediaStore, &MediaOwner, &MediaPlace, &mpsc::UnboundedSender<ChatMedia>) + Send + 'static,
    ) -> (Vec<ChatMedia>, bool) {
        let Some(thread) = self.shared.index.get(&self.thread) else { return (Vec::new(), true) };
        // Nobody would hear of the copies any more.
        if self.deferred.iter().any(|cmd| matches!(cmd, Cmd::Shutdown { .. })) {
            return (Vec::new(), true);
        }
        let (tx, mut rx) = mpsc::unbounded_channel();
        let shared = self.shared.clone();
        tokio::task::spawn_blocking(move || {
            copy(&shared.media, &MediaOwner::from(&thread.id), &shared.media_place(&thread), &tx);
        });
        let too_late = tokio::time::sleep(MEDIA_WITHIN);
        tokio::pin!(too_late);
        let mut items = Vec::new();
        while self.deferred.iter().all(Cmd::has_time) {
            tokio::select! {
                biased;
                next = rx.recv() => match next {
                    Some(media) => items.push(media),
                    None => return (items, true),
                },
                () = &mut too_late => break,
                Some(cmd) = self.rx.recv() => match cmd {
                    // A window that opens the thread needs no end of the wait.
                    Cmd::Tail { reply } => drop(reply.send(self.tail())),
                    cmd => self.deferred.push_back(cmd),
                },
            }
        }
        self.late_media += 1;
        let actor = self.tx.clone();
        tokio::spawn(async move {
            let mut items = Vec::new();
            while let Some(media) = rx.recv().await {
                items.push(media);
            }
            let _ = actor.send(Cmd::LateMedia { turn_id, items });
        });
        (items, false)
    }

    fn show_late_media(&mut self, turn_id: TurnId, items: Vec<ChatMedia>) {
        self.late_media -= 1;
        self.show_media(turn_id, items, None);
        if self.shared.shutting_down.load(Ordering::SeqCst) {
            // The last thing this thread hears may have been that the app quits.
            self.flush();
        }
    }

    /// Shows pictures and files in a row of their own.
    fn show_media(&mut self, turn_id: TurnId, items: Vec<ChatMedia>, caption: Option<String>) {
        if items.is_empty() {
            return;
        }
        let now = self.now();
        let of_turn = self.turn.as_mut().filter(|turn| turn.id == turn_id);
        let id = of_turn.map_or_else(|| ItemId(uuid::Uuid::new_v4().to_string()), OpenTurn::next_id);
        let body = ItemBody::Media { items, caption };
        self.emit(ThreadEvent::ItemCompleted { item: ChatItem { id, turn_id, started_at: now, ended_at: Some(now), body } });
    }

    fn on_adapter_event(&mut self, event: ThreadEvent) {
        if self.hear_in_compaction(&event) {
            return;
        }
        match event {
            ThreadEvent::SessionReady { provider_session_id, model, cwd, capabilities } => {
                let ready = (provider_session_id.clone(), model.clone());
                let known = match &self.ready {
                    Some(ThreadEvent::SessionReady { capabilities, .. }) => Some(*capabilities),
                    _ => None,
                };
                if self.ready_sent.as_ref() == Some(&ready) && known == Some(capabilities) {
                    return;
                }
                if let Some(session) = self.session.as_mut() {
                    if session.provider_session_id != provider_session_id {
                        self.claims.release(&session.provider_session_id, &self.owner);
                        let _ = self.claims.claim(&provider_session_id, self.owner.clone());
                        session.provider_session_id = provider_session_id.clone();
                    }
                    session.caps = capabilities;
                    self.images = capabilities.images;
                    self.show_unseen();
                }
                self.ready_sent = Some(ready);
                let before = self.shared.index.get(&self.thread).and_then(|t| t.provider_session_id);
                if before.as_ref() != Some(&provider_session_id) {
                    let id = provider_session_id.clone();
                    self.update_thread(|t| t.provider_session_id = Some(id));
                    self.shared.set_context(&self.thread, None);
                }
                self.emit(ThreadEvent::SessionReady { provider_session_id, model, cwd, capabilities });
            }
            ThreadEvent::TurnStarted { origin, .. } => {
                // The actor opens turns itself; a turn the provider starts on its own is opened here.
                if self.turn.is_none() && self.phase == Phase::Live {
                    // The provider says that messages waited, and not whose.
                    let is_users = self.joined_by_user == Some(true);
                    // Once for each message: with none left, what comes next is no word of the user.
                    if self.adapter.as_ref().is_none_or(|adapter| adapter.unsent() == 0) {
                        self.joined_by_user = None;
                    }
                    let is_alone = origin == TurnOrigin::Queue && !is_users;
                    if is_alone {
                        self.shared.notify(|observer| observer.begins_alone(&self.thread));
                    }
                    self.begin_turn(origin, is_alone);
                    self.shared.notify(|observer| observer.turn_started(&self.thread, origin, ""));
                }
            }
            ThreadEvent::TurnEnded { status, duration_ms, .. } => {
                let is_back = self.requeue_unsent(false);
                if !matches!(status, TurnStatus::Failed { .. }) {
                    self.branch_taken();
                }
                let Some(mut turn) = self.turn.take() else { return };
                if turn.compaction.is_some() {
                    return self.compaction_over(turn, status);
                }
                let duration_ms =
                    if duration_ms > 0 { duration_ms } else { u64::try_from(self.now() - turn.started_ms).unwrap_or(0) };
                self.end_texts(&mut turn);
                self.emit(ThreadEvent::TurnEnded { turn_id: turn.id.clone(), status: status.clone(), duration_ms });
                // After a turn that went well it goes out at once.
                if is_back && status != TurnStatus::Completed {
                    self.notice(NoticeLevel::Info, notices::NOT_READ);
                }
                self.turn_done(turn, status);
            }
            ThreadEvent::Approval { request } => self.open_approval(request),
            ThreadEvent::Notice { .. } => self.on_notice(event),
            ThreadEvent::Context { context } => self.note_context(context),
            // The broker reports settled requests; the actor owns the queue.
            ThreadEvent::ApprovalDone { .. } | ThreadEvent::QueueChanged { .. } | ThreadEvent::Starting { .. } => {
                self.shared.diag(&self.thread, |d| d.dropped += 1);
            }
            // Nobody waits for the thread between its turns.
            ThreadEvent::Activity { .. } if self.turn.is_none() => {}
            ThreadEvent::SessionEnded { reason } => self.session_died(reason),
            // The agent asks without waiting for the answer.
            ThreadEvent::ItemStarted { item: ChatItem { body: ItemBody::Question { questions, .. }, .. } } => {
                self.open_question(questions);
            }
            ThreadEvent::Limits { provider, windows } => {
                self.shared.set_limits(&provider, &windows);
                self.emit(ThreadEvent::Limits { provider, windows });
            }
            ThreadEvent::TitleChanged { title, source } => {
                let mut applied = false;
                self.update_thread(|t| {
                    if next_title(t.title_source, source) {
                        t.title = title.clone();
                        t.title_source = source;
                        applied = true;
                    }
                });
                if applied {
                    self.emit(ThreadEvent::TitleChanged { title, source });
                }
            }
            other => self.show_item(other, &[]),
        }
    }

    /// Sets the turn id of an adapter event and rewrites its `local:` item ids.
    fn stamp(&mut self, event: &mut ThreadEvent) {
        let Some(turn) = self.turn.as_mut() else {
            if let Some(last) = &self.last_turn {
                match event {
                    ThreadEvent::ItemStarted { item } | ThreadEvent::ItemCompleted { item } if item.turn_id.0.is_empty() => {
                        item.turn_id = last.clone();
                    }
                    ThreadEvent::Usage { turn_id, .. } if turn_id.0.is_empty() => *turn_id = last.clone(),
                    _ => {}
                }
            }
            return;
        };
        match event {
            ThreadEvent::TextDelta { item_id, .. }
            | ThreadEvent::ReasoningDelta { item_id, .. }
            | ThreadEvent::ItemDelta { item_id, .. }
            | ThreadEvent::UserMessage { item_id, .. } => turn.map(item_id),
            ThreadEvent::ItemStarted { item } | ThreadEvent::ItemCompleted { item } => {
                turn.map(&mut item.id);
                item.turn_id = turn.id.clone();
            }
            ThreadEvent::Usage { turn_id, .. } => *turn_id = turn.id.clone(),
            _ => {}
        }
    }

    fn client(&self) -> Option<McpClientKind> {
        self.shared.index.get(&self.thread).and_then(|t| client_of(self.shared.deps.as_ref(), &t.provider))
    }

    fn open_approval(&mut self, mut request: ApprovalRequest) {
        let adapter_id = request.request_id.clone();
        let (offer, is_allowed) = self.offer_for(&mut request, None);
        if let Some(offer) = offer.as_ref().filter(|_| is_allowed) {
            let decision = ApprovalDecision { option_id: offer.once().into(), ..Default::default() };
            let _ = self.tx.send(Cmd::Decided { generation: self.generation, adapter_id, decision });
            return;
        }
        let untold = self.client().is_some_and(|client| !expired::is_told(client, &request)).then(|| request.summary.clone());
        let (id, decided) = self.ask_user(request);
        if let Some(summary) = untold {
            self.untold.insert(id.clone(), summary);
        }
        self.offers.extend(offer.clone().map(|offer| (id, offer)));
        let (tx, generation) = (self.tx.clone(), self.generation);
        tokio::spawn(async move {
            if let Ok(mut decision) = decided.await {
                if let Some(offer) = offer {
                    decision.option_id = offer.answer(decision.option_id);
                }
                let _ = tx.send(Cmd::Decided { generation, adapter_id, decision });
            }
        });
    }

    /// The provider waits in a call of the `approval` MCP tool: the answer goes there, not to the adapter.
    fn on_tool_approval(&mut self, tool: &str, mut request: ApprovalRequest, reply: Reply<ToolVerdict>) {
        if self.adapter.is_none() {
            return;
        }
        let (offer, is_allowed) = self.offer_for(&mut request, Some(tool));
        if is_allowed {
            let _ = reply.send(ToolVerdict::Allowed);
            return;
        }
        let (id, decided) = self.ask_user(request);
        self.offers.extend(offer.clone().map(|offer| (id.clone(), offer)));
        let _ = reply.send(ToolVerdict::Asked(WaitingRequest::new(self.shared.broker.clone(), id, decided), offer));
    }

    /// Opens a request in the broker and shows it.
    fn ask_user(&mut self, mut request: ApprovalRequest) -> (RequestId, oneshot::Receiver<ApprovalDecision>) {
        let minutes = u64::from(self.shared.deps.settings().approval_timeout_minutes);
        let (id, decided) = self.shared.broker.open(&self.thread, request.clone(), Duration::from_secs(minutes * 60));
        self.approvals.insert(id.clone());
        self.asks.push((id.clone(), said::of_request(&request, &self.secrets(), |key| self.shared.deps.tr(key, &[]))));
        let asked = request.lasting_questions().map(<[_]>::to_vec);
        request.request_id = id.clone();
        self.emit(ThreadEvent::Approval { request });
        if let Some(questions) = asked {
            self.note_asked(id.clone(), questions);
        }
        self.refresh_status();
        (id, decided)
    }

    fn on_approval_done(&mut self, id: RequestId, outcome: ApprovalOutcome) {
        self.approvals.remove(&id);
        let ask = self.asks.iter().position(|(asked, _)| *asked == id).and_then(|at| self.asks.remove(at).1);
        if let Some(offer) = self.offers.remove(&id)
            && outcome.by == ApprovedBy::User
        {
            self.keep_consent(&offer, &outcome.option_id);
        }
        let outcome_by = outcome.by;
        let expired = outcome.by == ApprovedBy::Timeout;
        let unanswered = self.asked.remove(&id).filter(|_| outcome.by != ApprovedBy::User);
        if let Some(summary) = self.untold.remove(&id) {
            match outcome.by {
                ApprovedBy::Timeout => self.expired.push(summary),
                // The agent asked again and has the user's word now.
                ApprovedBy::User => self.expired.retain(|earlier| *earlier != summary),
                _ => {}
            }
        }
        self.emit(ThreadEvent::ApprovalDone { request_id: id, decision: outcome });
        match unanswered {
            Some(questions) => self.open_question(questions),
            None if expired => {
                self.notice(NoticeLevel::Warning, notices::APPROVAL_EXPIRED);
                self.note_missed(ask);
            }
            // Whoever answers here has seen what ran out before.
            None if outcome_by == ApprovedBy::User => self.shared.forget_missed(&self.thread),
            None => {}
        }
        self.refresh_status();
    }

    /// The status the thread shows now.
    fn current_status(&self) -> ThreadStatus {
        match self.phase {
            Phase::Down(status) => status,
            Phase::Searching { .. } | Phase::Starting { .. } if self.waking == Some(Waking::Hidden) => self.status,
            Phase::Searching { resume: false } | Phase::Starting { resume: false } => ThreadStatus::Starting,
            Phase::Searching { resume: true } | Phase::Starting { resume: true } => ThreadStatus::Resuming,
            Phase::Live if !self.approvals.is_empty() => ThreadStatus::NeedsYou,
            Phase::Live if self.turn.is_some() => ThreadStatus::Working,
            Phase::Live => ThreadStatus::Idle,
        }
    }

    fn refresh_status(&mut self) {
        let status = self.current_status();
        let is_asked = !self.approvals.is_empty();
        let open_questions = u32::try_from(self.questions.len()).unwrap_or(u32::MAX);
        let needs_you = is_asked || self.has_unseen || open_questions > 0;
        let failure = self.failure.filter(|_| status == ThreadStatus::Error);
        let asks = self.asks_now();
        self.shared.set_live_state(&self.thread, self.live_state());
        let changed = status != self.status
            || self.shared.index.get(&self.thread).is_some_and(|t| {
                (t.status, t.failure, t.needs_you, t.open_questions) != (status, failure, needs_you, open_questions)
                    || t.asks != asks
            });
        if !changed {
            return;
        }
        let is_only_stopped = (self.status, status) == (ThreadStatus::Idle, ThreadStatus::Stopped);
        self.status = status;
        let change = |t: &mut ChatThread| {
            t.status = status;
            t.failure = failure;
            t.needs_you = needs_you;
            t.open_questions = open_questions;
            t.asks = asks;
        };
        // The end of a session that had nothing to do is no use of the thread.
        if is_only_stopped {
            self.mark_thread(change);
        } else {
            self.update_thread(change);
        }
        self.shared.wire.push_status(&self.thread, status);
        if let Some(thread) = self.shared.index.get(&self.thread) {
            self.shared.notify(|observer| observer.status_changed(&thread));
        }
    }

    /// Changes the thread in the index and schedules a save. A use of the thread moves its `updated_at`; the quit of the app
    /// is none (`is_closing`), and neither is what `keeps_place` covers.
    fn update_thread(&self, change: impl FnOnce(&mut ChatThread)) {
        let now = (!self.is_closing && !self.keeps_place).then(|| self.now());
        self.mark_thread(|t| {
            change(t);
            t.updated_at = now.unwrap_or(t.updated_at);
        });
    }

    /// Changes the thread in the index and schedules a save; the thread keeps its time and so its place in the lists.
    fn mark_thread(&self, change: impl FnOnce(&mut ChatThread)) {
        if self.shared.index.update(&self.thread, change).is_some() {
            self.shared.index.schedule_save();
        }
    }

    /// Counts a `usage` event, writes the turn's cost into it and makes its ledger observation.
    fn price_usage(&mut self, event: &mut ThreadEvent, now: i64) -> Option<UsageObservation> {
        let ThreadEvent::Usage { turn_id, model, tokens, reported_cost_usd, cost_usd, cost_source, .. } = event else {
            return None;
        };
        let index = match &mut self.usage_count {
            Some((turn, count)) if turn == turn_id => {
                *count += 1;
                *count
            }
            count => {
                *count = Some((turn_id.clone(), 1));
                1
            }
        };
        let thread = self.shared.index.get(&self.thread)?;
        let observation = usage_feed::observation(&TurnUsage {
            thread_id: &thread.id.0,
            turn_id: &turn_id.0,
            index,
            provider: thread.provider.as_str(),
            model,
            project_id: &thread.project_id,
            cwd: &thread.cwd,
            agent_ref: &thread.agent_ref,
            provider_session_id: thread.provider_session_id.as_deref(),
            tokens,
            reported_cost_usd: *reported_cost_usd,
            at_ms: now,
        });
        (*cost_usd, *cost_source) = turn_cost(*reported_cost_usd, self.shared.deps.estimate_cost(&observation));
        Some(observation)
    }

    /// Hands the usage of an event and the end of a turn to the ledger.
    fn feed_ledger(&self, event: &ThreadEvent, observation: Option<UsageObservation>, now: i64) {
        // Usage that comes after its turn corrects what the end of the turn said.
        let (turn_id, has_usage) = match event {
            ThreadEvent::Usage { turn_id, .. } if self.turn.is_none() && !turn_id.0.is_empty() => (Some(turn_id), true),
            ThreadEvent::Usage { .. } => (None, true),
            ThreadEvent::TurnEnded { turn_id, .. } => {
                (Some(turn_id), self.usage_count.as_ref().is_some_and(|(turn, _)| turn == turn_id))
            }
            _ => return,
        };
        let Some(sink) = self.shared.deps.usage_sink() else { return };
        let Some(provider) = self.shared.index.get(&self.thread).map(|t| t.provider) else { return };
        if let Some(observation) = observation
            && ledger_route(provider.as_str()) == LedgerRoute::Live
        {
            sink.observe(vec![observation]);
        }
        if let Some(turn_id) = turn_id {
            sink.activity(TurnActivity {
                turn_id: turn_id.0.clone(),
                thread_id: self.thread.0.clone(),
                provider: provider.as_str().to_string(),
                at_ms: now,
                has_usage,
            });
        }
    }

    /// Delivers one stamped event: catch-up text, the cost of a usage, the log, the index, the ledger and the wire.
    fn emit(&mut self, mut event: ThreadEvent) {
        typed::hide(&mut event);
        let now = self.now();
        let observation = self.price_usage(&mut event, now);
        if self.log.append(now, &typed::for_log(&event)).is_some() {
            if self.log.is_full() && !self.flush_failed {
                self.flush();
            } else if self.flush_at.is_none() {
                self.flush_at = Some(Instant::now() + FLUSH_EVERY);
            }
        }
        if let ThreadEvent::ItemCompleted { item } = &event
            && let ItemBody::AgentMessage { text, .. } = &item.body
            && let Some(turn) = self.turn.as_mut().filter(|t| t.id == item.turn_id)
        {
            turn.last_text = Some(text.clone());
        }
        if let ThreadEvent::ItemCompleted { item: ChatItem { body: ItemBody::FileChange { changes }, .. } } = &event {
            self.made.extend(changes.iter().map(|change| Change::of(change, now)));
        }
        if let ThreadEvent::ItemCompleted { item } = &event
            && let Some(turn) = self.turn.as_mut().filter(|t| t.id == item.turn_id)
        {
            let is_large = matches!(item.body, ItemBody::Media { .. } | ItemBody::AgentMessage { .. });
            for media in item.body.media() {
                turn.has_handed_over |= media.origin == MediaOrigin::HandedOver;
                if is_large {
                    turn.shown.media.push(media.clone());
                }
                if matches!(media.origin, MediaOrigin::HandedOver | MediaOrigin::Generated | MediaOrigin::Answer) {
                    turn.shown.files.extend(media.source_path.clone());
                }
            }
            // Only an agent that asked hears of them.
            if !turn.owes.is_empty()
                && (matches!(item.body, ItemBody::FileChange { .. }) || !item.body.media().is_empty())
                && let Some(thread) = self.shared.index.get(&self.thread)
            {
                turn.made.note(item, &thread.cwd);
            }
        }
        // The thread goes on, or the user went on without the turn that met the limit.
        if matches!(event, ThreadEvent::TurnStarted { .. })
            || self.turn.is_none() && matches!(event, ThreadEvent::UserMessage { .. })
        {
            self.shared.forget_resume(&self.thread);
        }
        match &event {
            ThreadEvent::ItemCompleted { item } => self.note_agent_message(&item.body, now),
            ThreadEvent::TurnEnded { status: TurnStatus::Failed { kind, .. }, .. } => {
                let unseen = (!self.shared.is_watched(&self.thread)).then_some(*kind);
                let limit = (*kind == FailKind::Limit).then_some(Standstill::Limit);
                if unseen.is_some() || limit.is_some() {
                    self.update_thread(|t| (t.unseen_failure, t.standstill) = (unseen, limit));
                }
            }
            ThreadEvent::TurnEnded { status: TurnStatus::Interrupted, .. } => self.mark_thread(|t| t.stopped = true),
            ThreadEvent::TurnStarted { .. }
                if (self.shared.index.get(&self.thread))
                    .is_some_and(|t| t.unseen_failure.is_some() || t.standstill.is_some() || t.stopped) =>
            {
                self.update_thread(|t| (t.unseen_failure, t.standstill, t.stopped) = (None, None, false));
            }
            // A message to others: the user went on without the turn.
            ThreadEvent::UserMessage { .. }
                if self.turn.is_none()
                    && self.shared.index.get(&self.thread).is_some_and(|t| t.standstill == Some(Standstill::CutOff)) =>
            {
                self.update_thread(|t| t.standstill = None);
            }
            ThreadEvent::SessionReady { .. } => self.ready = Some(event.clone()),
            ThreadEvent::Usage { tokens, cost_usd, .. } => self.update_thread(|t| {
                (t.cost_usd, t.cost_partial) = add_thread_cost(t.cost_usd, t.cost_partial, *cost_usd);
                t.tokens = Some(add_tokens(&t.tokens.unwrap_or_default(), tokens));
            }),
            _ => {}
        }
        self.feed_ledger(&event, observation, now);
        self.show(event);
    }

    /// Sends an event to the windows alone.
    fn show(&self, event: ThreadEvent) {
        let now = self.now();
        // Under the stream lock, so `set_visible` sees either the catch-up with this text or this delta on the wire.
        let mut open = self.open.lock();
        open.on_event(&event);
        open.note_activity(&event, now);
        let doing = self.note_doing(&event);
        self.shared.wire.push(&self.thread, event, None);
        // Whoever hears of it may read the thread.
        drop(open);
        if let Some(doing) = doing {
            self.shared.notify(|observer| observer.doing_changed(&self.thread, doing));
        }
    }

    /// What it does now, when `event` changed that.
    fn note_doing(&self, event: &ThreadEvent) -> Option<Option<Doing>> {
        let is_step = matches!(
            event,
            ThreadEvent::TurnStarted { .. }
                | ThreadEvent::TurnEnded { .. }
                | ThreadEvent::SessionEnded { .. }
                | ThreadEvent::ItemStarted { .. }
                | ThreadEvent::ItemCompleted { .. }
        );
        if !is_step {
            return None;
        }
        let mut all = self.shared.steps.lock();
        let mut own = all.remove(&self.thread);
        let before = own.as_ref().and_then(Steps::now);
        Steps::follow(&mut own, event);
        let now = own.as_ref().and_then(Steps::now);
        all.extend(own.map(|steps| (self.thread.clone(), steps)));
        (now != before).then_some(now)
    }
}

fn working() -> ChatError {
    ChatError::new(ChatErrorCode::Busy, "a turn is running")
}

fn closing() -> ChatError {
    ChatError::new(ChatErrorCode::Refused, "the app is closing")
}

/// The origin when it is not the user.
fn automation_origin(origin: TurnOrigin) -> Option<TurnOrigin> {
    (!matches!(origin, TurnOrigin::User | TurnOrigin::Queue)).then_some(origin)
}

/// Whether `Shared::check_folder` refused.
fn is_about_folder(e: &ChatError) -> bool {
    matches!(e.key.as_deref(), Some(notices::FOLDER_UNTRUSTED | notices::FOLDER_UNREADABLE))
}

pub(crate) fn owned_elsewhere(session_id: &str, holder: &SessionOwner) -> ChatError {
    let by = match holder {
        SessionOwner::Cell(id) => format!("terminal cell {id}"),
        SessionOwner::Thread(id) => format!("thread {id}"),
    };
    let e = ChatError::new(ChatErrorCode::OwnedElsewhere, format!("session {session_id} is open in {by}"));
    match holder {
        SessionOwner::Cell(_) => e,
        SessionOwner::Thread(_) => e.with_key(notices::OWNED_IN_CHAT),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn open_streams_keep_the_newest_text_under_the_cap() {
        let mut open = OpenStreams::default();
        let a = ItemId("t:1:1".into());
        open.on_event(&ThreadEvent::TextDelta { item_id: a.clone(), text: "x".repeat(STREAM_CAP) });
        open.on_event(&ThreadEvent::TextDelta { item_id: a.clone(), text: "tail".into() });
        assert_eq!(open.bytes(), STREAM_CAP);
        let ThreadEvent::TextDelta { text, .. } = &open.catch_up()[0] else { panic!("text delta") };
        assert!(text.ends_with("tail"));
        open.on_event(&ThreadEvent::ItemDelta { item_id: ItemId("t:1:2".into()), output_tail: "out".into() });
        open.on_event(&ThreadEvent::ItemDelta { item_id: ItemId("t:1:2".into()), output_tail: "out2".into() });
        assert_eq!(open.catch_up().len(), 2);
        assert_eq!(open.bytes(), STREAM_CAP);
        open.on_event(&ThreadEvent::TurnEnded { turn_id: TurnId("t:1".into()), status: TurnStatus::Completed, duration_ms: 1 });
        assert!(open.catch_up().is_empty());
    }

    #[test]
    fn a_started_item_is_caught_up_whole() {
        let item = |id: &str, body: ItemBody| ChatItem {
            id: ItemId(id.into()),
            turn_id: TurnId("t:1".into()),
            started_at: 1,
            ended_at: None,
            body,
        };
        let message = |text: &str| item("t:1:1", ItemBody::AgentMessage { text: text.into(), media: Vec::new() });
        let mut open = OpenStreams::default();
        open.on_event(&ThreadEvent::ItemStarted { item: message("") });
        assert!(open.catch_up().is_empty(), "a window has the start of every item");
        assert_eq!(open.running(), [message("")]);
        open.on_event(&ThreadEvent::TextDelta { item_id: ItemId("t:1:1".into()), text: "so ".into() });
        open.on_event(&ThreadEvent::TextDelta { item_id: ItemId("t:1:1".into()), text: "far".into() });
        assert_eq!(open.catch_up(), [ThreadEvent::ItemStarted { item: message("so far") }]);
        // The cap empties the oldest item, which is still known as running.
        open.on_event(&ThreadEvent::ItemStarted { item: item("t:1:2", ItemBody::Reasoning { text: String::new() }) });
        open.on_event(&ThreadEvent::ReasoningDelta { item_id: ItemId("t:1:2".into()), text: "x".repeat(STREAM_CAP) });
        assert_eq!((open.bytes(), open.catch_up().len()), (STREAM_CAP, 1));
        assert_eq!(open.running()[0], message(""));
        open.on_event(&ThreadEvent::ItemCompleted { item: message("so far") });
        assert_eq!(open.running().len(), 1);
    }
}
