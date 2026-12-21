//! Thread actors: one tokio task per live thread, commands over an `mpsc` channel. The actor owns the thread's adapter,
//! turn, queue and event log. Every event, from the adapter or its own, goes through `emit`: the turn id is stamped and
//! `local:` item ids are rewritten to `<turnId>:<n>` (n from 1; `<turnId>:0` is the user message), the open streaming
//! text is kept for a window's catch-up (capped at `STREAM_CAP`), the event is persisted (deltas are not), the index is
//! updated and the event goes to the wire coalescer.
//!
//! An adapter reports its process ending with `sessionEnded`; the actor then ends an open turn as `failed` with kind
//! `process-exited`. Events of a session the actor already stopped are dropped (each session start bumps a generation).
//! An actor with no session, no turn, no queue and no open approval ends itself.
use std::collections::{HashMap, HashSet, VecDeque};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use parking_lot::Mutex;
use tokio::sync::{mpsc, oneshot};
use tokio::time::Instant;
use unimux_core::usage::TokenCounts;
use unimux_mcp::catalog::McpClientKind;
use unimux_providers::AgentTransport;

use crate::adapter::{
    AdapterCaps, ApprovalDecision, ChatError, ChatErrorCode, EventSink, PermissionLevel, ProviderAdapter, SendMode, SessionSpec,
    UserInput,
};
use crate::caps::SessionOwner;
use crate::event::{
    ApprovalOutcome, ApprovalRequest, FailKind, ItemBody, NoticeLevel, QueuedMessage, SessionEndReason, ThreadEvent, TitleSource,
    TurnOrigin, TurnStatus,
};
use crate::factory::AdapterContext;
use crate::ids::{ItemId, RequestId, ThreadId, TurnId};
use crate::service::{SessionClaims, Shared, unknown_thread};
use crate::store::{EventLog, FLUSH_EVERY, last_turn_seq};
use crate::thread::{ChatThread, ThreadStatus};

/// The open streaming text kept per thread for a window's catch-up.
pub(crate) const STREAM_CAP: usize = 256 * 1024;
/// The auto title: the first line of the first user message, at most this many characters.
pub(crate) const TITLE_CHARS: usize = 60;

pub(crate) type Reply<T> = oneshot::Sender<T>;

/// What a thread actor is asked to do.
pub(crate) enum Cmd {
    /// An event of the adapter of session `generation`.
    Event {
        generation: u64,
        event: ThreadEvent,
    },
    Send {
        input: UserInput,
        mode: SendMode,
        origin: TurnOrigin,
        reply: Reply<Result<(), ChatError>>,
    },
    SetQueue {
        items: Vec<QueuedMessage>,
        reply: Reply<Result<(), ChatError>>,
    },
    Interrupt {
        reply: Reply<Result<(), ChatError>>,
    },
    SetModel {
        model: Option<String>,
        reply: Reply<Result<(), ChatError>>,
    },
    SetPermission {
        level: PermissionLevel,
        reply: Reply<Result<(), ChatError>>,
    },
    Close {
        reply: Reply<()>,
    },
    Rename {
        title: String,
        reply: Reply<()>,
    },
    Flush {
        reply: Reply<()>,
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
}

/// The text of the items still streaming, for `set_visible` catch-up.
#[derive(Debug, Default)]
pub(crate) struct OpenStreams {
    items: Vec<OpenItem>,
    bytes: usize,
}

impl OpenStreams {
    fn on_event(&mut self, event: &ThreadEvent) {
        match event {
            ThreadEvent::TextDelta { item_id, text } => self.append(item_id, StreamKind::Text, text),
            ThreadEvent::ReasoningDelta { item_id, text } => self.append(item_id, StreamKind::Reasoning, text),
            ThreadEvent::ItemDelta { item_id, output_tail } => self.replace(item_id, output_tail),
            ThreadEvent::ItemCompleted { item } => {
                let id = &item.id;
                self.items.retain(|i| &i.id != id);
                self.recount();
            }
            ThreadEvent::TurnEnded { .. } | ThreadEvent::SessionEnded { .. } => {
                self.items.clear();
                self.bytes = 0;
            }
            _ => {}
        }
    }

    fn append(&mut self, id: &ItemId, kind: StreamKind, text: &str) {
        match self.items.iter_mut().find(|i| &i.id == id && i.kind == kind) {
            Some(item) => item.text.push_str(text),
            None => self.items.push(OpenItem { id: id.clone(), kind, text: text.to_string() }),
        }
        self.bytes += text.len();
        self.trim();
    }

    fn replace(&mut self, id: &ItemId, tail: &str) {
        match self.items.iter_mut().find(|i| &i.id == id && i.kind == StreamKind::Tail) {
            Some(item) => item.text = tail.to_string(),
            None => self.items.push(OpenItem { id: id.clone(), kind: StreamKind::Tail, text: tail.to_string() }),
        }
        self.recount();
        self.trim();
    }

    fn recount(&mut self) {
        self.bytes = self.items.iter().map(|i| i.text.len()).sum();
    }

    /// Drops the oldest text until the cap holds (the newest text is what a window shows).
    fn trim(&mut self) {
        while self.bytes > STREAM_CAP && !self.items.is_empty() {
            let excess = self.bytes - STREAM_CAP;
            let first = &mut self.items[0];
            if first.text.len() <= excess {
                self.bytes -= first.text.len();
                self.items.remove(0);
            } else {
                let mut cut = excess;
                while !first.text.is_char_boundary(cut) {
                    cut += 1;
                }
                first.text.drain(..cut);
                self.bytes -= cut;
            }
        }
    }

    /// The open text as deltas, in the order the items started.
    pub fn catch_up(&self) -> Vec<ThreadEvent> {
        self.items
            .iter()
            .map(|i| match i.kind {
                StreamKind::Text => ThreadEvent::TextDelta { item_id: i.id.clone(), text: i.text.clone() },
                StreamKind::Reasoning => ThreadEvent::ReasoningDelta { item_id: i.id.clone(), text: i.text.clone() },
                StreamKind::Tail => ThreadEvent::ItemDelta { item_id: i.id.clone(), output_tail: i.text.clone() },
            })
            .collect()
    }

    /// Bytes of open text held.
    #[allow(dead_code)]
    pub fn bytes(&self) -> usize {
        self.bytes
    }
}

/// The adapter's way into its actor.
struct ActorSink {
    tx: mpsc::UnboundedSender<Cmd>,
    generation: u64,
}

impl EventSink for ActorSink {
    fn emit(&self, _thread: &ThreadId, event: ThreadEvent) {
        let _ = self.tx.send(Cmd::Event { generation: self.generation, event });
    }
}

/// Where the thread's provider session stands.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Phase {
    /// No process; the status to show (`idle`, `stopped` or `error`).
    Down(ThreadStatus),
    Starting {
        resume: bool,
    },
    Live,
}

struct Session {
    provider_session_id: String,
    model: Option<String>,
    caps: AdapterCaps,
    permission: PermissionLevel,
}

struct OpenTurn {
    id: TurnId,
    started_ms: i64,
    next_item: u32,
    locals: HashMap<String, ItemId>,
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
    adapter: Option<Box<dyn ProviderAdapter>>,
    session: Option<Session>,
    phase: Phase,
    generation: u64,
    /// The `sessionReady` already sent for this generation (id and model), so an adapter's own copy is not sent twice.
    ready_sent: Option<(String, Option<String>)>,
    /// The adapter of a starting session reported its process ending.
    died_while_starting: bool,
    turn: Option<OpenTurn>,
    last_turn: Option<TurnId>,
    turn_seq: u32,
    queue: VecDeque<QueuedMessage>,
    /// Open approval requests (broker ids).
    approvals: HashSet<RequestId>,
    /// Commands that arrived while a session was starting and need the adapter.
    deferred: VecDeque<Cmd>,
    pending_model: Option<Option<String>>,
    restart_for_permission: bool,
    /// Start the next queued message when no turn runs.
    pump: bool,
    status: ThreadStatus,
}

/// Starts the actor of `thread` (status and turn numbering from the store).
pub(crate) fn spawn(shared: Arc<Shared>, thread: ThreadId, id: u64) -> ActorHandle {
    let (tx, rx) = mpsc::unbounded_channel();
    let status = match shared.index.get(&thread).map(|t| t.status) {
        Some(s @ (ThreadStatus::Idle | ThreadStatus::Stopped | ThreadStatus::Error)) => s,
        Some(_) => ThreadStatus::Stopped,
        None => ThreadStatus::Idle,
    };
    let log = EventLog::open(&shared.dirs, &thread);
    let turn_seq = last_turn_seq(&shared.dirs, &thread);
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
        adapter: None,
        session: None,
        phase: Phase::Down(status),
        generation: 0,
        ready_sent: None,
        died_while_starting: false,
        turn: None,
        last_turn: None,
        turn_seq,
        queue: VecDeque::new(),
        approvals: HashSet::new(),
        deferred: VecDeque::new(),
        pending_model: None,
        restart_for_permission: false,
        pump: true,
        status,
    };
    tokio::spawn(actor.run());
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

fn client_kind(transport: AgentTransport) -> McpClientKind {
    match transport {
        AgentTransport::ClaudeStreamJson => McpClientKind::Claude,
        AgentTransport::CodexAppServer => McpClientKind::Codex,
        AgentTransport::Acp | AgentTransport::PiRpc => McpClientKind::Acp,
    }
}

fn add(a: Option<u64>, b: Option<u64>) -> Option<u64> {
    match (a, b) {
        (None, None) => None,
        (a, b) => Some(a.unwrap_or(0) + b.unwrap_or(0)),
    }
}

fn add_tokens(total: Option<TokenCounts>, t: &TokenCounts) -> TokenCounts {
    let s = total.unwrap_or_default();
    TokenCounts {
        input_uncached: add(s.input_uncached, t.input_uncached),
        input_cached: add(s.input_cached, t.input_cached),
        cache_write_5m: add(s.cache_write_5m, t.cache_write_5m),
        cache_write_1h: add(s.cache_write_1h, t.cache_write_1h),
        output: add(s.output, t.output),
        reasoning: add(s.reasoning, t.reasoning),
    }
}

/// The auto title of a first user message: its first non-empty line, at most `TITLE_CHARS` characters.
pub(crate) fn auto_title(text: &str) -> String {
    let line = text.lines().map(str::trim).find(|l| !l.is_empty()).unwrap_or_default();
    line.chars().take(TITLE_CHARS).collect()
}

impl Actor {
    async fn run(mut self) {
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
                            continue;
                        }
                    }
                }
            };
            self.handle(cmd).await;
            self.pump_queue().await;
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
            && self.queue.is_empty()
            && self.approvals.is_empty()
            && self.deferred.is_empty()
    }

    /// Ends the actor when no command is waiting: the log is written and the handle removed under the service's actor
    /// lock, so a command sent meanwhile starts a fresh actor that sees everything on disk.
    fn try_exit(&mut self) -> bool {
        let shared = self.shared.clone();
        let mut actors = shared.actors.lock();
        if !self.rx.is_empty() {
            return false;
        }
        self.flush();
        if actors.get(&self.thread).is_some_and(|h| h.id == self.id) {
            actors.remove(&self.thread);
        }
        true
    }

    fn flush(&mut self) {
        self.flush_at = match self.log.flush() {
            Ok(()) => None,
            Err(_) => Some(Instant::now() + FLUSH_EVERY),
        };
    }

    async fn handle(&mut self, cmd: Cmd) {
        match cmd {
            Cmd::Event { generation, event } => {
                if generation == self.generation {
                    self.on_adapter_event(event);
                }
            }
            Cmd::Send { input, mode, origin, reply } => self.on_send(input, mode, origin, reply).await,
            Cmd::SetQueue { items, reply } => {
                self.queue = items.into();
                self.emit_queue();
                let _ = reply.send(Ok(()));
            }
            Cmd::Interrupt { reply } => {
                self.on_interrupt().await;
                let _ = reply.send(Ok(()));
            }
            Cmd::SetModel { model, reply } => {
                if self.adapter.is_some() && self.session.as_ref().is_some_and(|s| s.model != model) {
                    self.pending_model = Some(model);
                }
                let _ = reply.send(Ok(()));
            }
            Cmd::SetPermission { level, reply } => {
                if self.adapter.is_some() && self.session.as_ref().is_some_and(|s| s.permission != level) {
                    self.restart_for_permission = true;
                }
                let _ = reply.send(Ok(()));
            }
            Cmd::Close { reply } => {
                self.on_close().await;
                let _ = reply.send(());
            }
            Cmd::Rename { title, reply } => {
                self.rename(title);
                let _ = reply.send(());
            }
            Cmd::Flush { reply } => {
                self.flush();
                let _ = reply.send(());
            }
            Cmd::ApprovalDone { id, outcome } => self.on_approval_done(id, outcome),
            Cmd::Decided { generation, adapter_id, decision } => {
                if generation == self.generation
                    && let Some(adapter) = self.adapter.as_mut()
                    && let Err(e) = adapter.respond(adapter_id, decision).await
                {
                    self.notice(NoticeLevel::Error, &e.message);
                }
            }
        }
    }

    /// While a session starts: queue messages, keep events flowing and hold back what needs the adapter.
    fn handle_while_starting(&mut self, cmd: Cmd) {
        match cmd {
            Cmd::Event { generation, event } => {
                if generation == self.generation {
                    if matches!(event, ThreadEvent::SessionEnded { .. }) {
                        self.died_while_starting = true;
                    } else {
                        self.on_adapter_event(event);
                    }
                }
            }
            Cmd::Send { input, reply, .. } => {
                self.enqueue(input);
                let _ = reply.send(Ok(()));
            }
            Cmd::SetQueue { items, reply } => {
                self.queue = items.into();
                self.emit_queue();
                let _ = reply.send(Ok(()));
            }
            Cmd::Rename { title, reply } => {
                self.rename(title);
                let _ = reply.send(());
            }
            Cmd::Flush { reply } => {
                self.flush();
                let _ = reply.send(());
            }
            Cmd::ApprovalDone { id, outcome } => self.on_approval_done(id, outcome),
            other => self.deferred.push_back(other),
        }
    }

    async fn on_send(&mut self, input: UserInput, mode: SendMode, origin: TurnOrigin, reply: Reply<Result<(), ChatError>>) {
        self.pump = true;
        if self.adapter.is_some() {
            if self.turn.is_some() {
                let steer = mode == SendMode::Steer && self.session.as_ref().is_some_and(|s| s.caps.steer);
                if !steer {
                    self.enqueue(input);
                    let _ = reply.send(Ok(()));
                    return;
                }
                let item_id = self.turn.as_mut().map(OpenTurn::next_id).expect("a turn is open");
                self.emit(ThreadEvent::UserMessage { item_id, text: input.text.clone(), attachments: input.attachments.clone() });
                let _ = reply.send(Ok(()));
                let result = self.adapter.as_mut().expect("a session is live").send(input, SendMode::Steer).await;
                if let Err(e) = result {
                    self.notice(NoticeLevel::Error, &e.message);
                }
            } else if !self.queue.is_empty() {
                self.enqueue(input);
                let _ = reply.send(Ok(()));
            } else {
                let _ = reply.send(Ok(()));
                self.dispatch_turn(input, origin).await;
            }
            return;
        }
        // No session: the gates answer the caller, the start itself runs while later messages queue up.
        let prepared = match self.prepare_start() {
            Ok(p) => p,
            Err(e) => {
                let _ = reply.send(Err(e));
                return;
            }
        };
        let first = if self.queue.is_empty() {
            Some((input, origin))
        } else {
            self.enqueue(input);
            None
        };
        let _ = reply.send(Ok(()));
        if self.run_start(prepared).await.is_err() {
            if let Some((input, _)) = first {
                self.requeue_front(input);
            }
            return;
        }
        if let Some((input, origin)) = first {
            self.open_turn(input, origin).await;
        }
    }

    /// Starts a turn, first applying a model or permission change (a session that cannot switch is restarted with
    /// resume) and starting a session when none lives.
    async fn dispatch_turn(&mut self, input: UserInput, origin: TurnOrigin) {
        if let Some(model) = self.pending_model.take()
            && let Some(adapter) = self.adapter.as_mut()
        {
            match adapter.set_model(model.clone()).await {
                Ok(true) => {
                    if let Some(session) = self.session.as_mut() {
                        session.model = model;
                    }
                }
                _ => self.stop_session().await,
            }
        }
        if std::mem::take(&mut self.restart_for_permission) && self.adapter.is_some() {
            self.stop_session().await;
        }
        if self.adapter.is_none() {
            let started = match self.prepare_start() {
                Ok(prepared) => self.run_start(prepared).await.is_ok(),
                Err(e) => {
                    self.start_failed(&e);
                    false
                }
            };
            if !started {
                self.requeue_front(input);
                return;
            }
        }
        self.open_turn(input, origin).await;
    }

    async fn pump_queue(&mut self) {
        while self.pump && self.turn.is_none() && !matches!(self.phase, Phase::Starting { .. }) {
            let Some(next) = self.queue.pop_front() else { break };
            self.emit_queue();
            self.dispatch_turn(UserInput { text: next.text, attachments: next.attachments }, TurnOrigin::Queue).await;
        }
    }

    /// Builds the session spec and the adapter; checks run here answer `send` directly.
    fn prepare_start(&mut self) -> Result<Prepared, ChatError> {
        let thread = self.shared.index.get(&self.thread).ok_or_else(|| unknown_thread(&self.thread))?;
        let deps = self.shared.deps.clone();
        let provider = thread.provider.clone();
        let binary = deps
            .provider_binary(&provider)
            .ok_or_else(|| ChatError::new(ChatErrorCode::NotInstalled, format!("{} is not installed", provider.as_str())))?;
        let descriptor = deps.descriptor(&provider);
        let transport = descriptor
            .as_ref()
            .and_then(|d| d.agent.as_ref())
            .map(|a| a.transport)
            .ok_or_else(|| ChatError::new(ChatErrorCode::Refused, format!("{} has no Agent mode", provider.as_str())))?;
        let mut env = deps.spawn_env(&provider);
        if let Some(name) = descriptor.as_ref().and_then(|d| d.account_home_env.clone())
            && let Some(home) = deps.account_home(&provider)
        {
            env.retain(|(k, _)| *k != name);
            env.push((name, home.to_string_lossy().into_owned()));
        }
        let agent = deps.agent_spec(&thread.agent_ref, &thread.project_id);
        let resume = thread.provider_session_id.clone();
        if let Some(id) = &resume {
            self.claims.claim(id, self.owner.clone()).map_err(|holder| owned_elsewhere(id, &holder))?;
        }
        let ctx = AdapterContext { data_dir: self.shared.data_dir.clone(), deps: deps.clone(), pools: self.shared.pools.clone() };
        let adapter = match self.shared.factory.create(transport, &ctx) {
            Ok(adapter) => adapter,
            Err(e) => {
                if let Some(id) = &resume {
                    self.claims.release(id, &self.owner);
                }
                return Err(e);
            }
        };
        let spec = SessionSpec {
            thread: self.thread.clone(),
            provider,
            binary,
            cwd: PathBuf::from(&thread.cwd),
            extra_roots: Vec::new(),
            model: thread.model.clone(),
            permission: thread.permission,
            resume: resume.clone(),
            fork: false,
            instructions: agent.as_ref().map(|a| a.instructions.clone()).filter(|i| !i.trim().is_empty()),
            mcp: deps.issue_mcp(&self.thread, client_kind(transport)),
            env,
            agents_json: agent.and_then(|a| a.agents_json),
            strict_mcp: false,
        };
        self.pending_model = None;
        self.restart_for_permission = false;
        Ok(Prepared { adapter, spec, claimed: resume })
    }

    /// Starts the adapter while the actor keeps taking commands (messages sent meanwhile are queued in order).
    async fn run_start(&mut self, prepared: Prepared) -> Result<(), ()> {
        let Prepared { mut adapter, spec, claimed } = prepared;
        self.generation += 1;
        self.ready_sent = None;
        self.died_while_starting = false;
        self.phase = Phase::Starting { resume: spec.resume.is_some() };
        self.refresh_status();
        let cwd = spec.cwd.to_string_lossy().into_owned();
        let (model, permission) = (spec.model.clone(), spec.permission);
        let sink: Arc<dyn EventSink> = Arc::new(ActorSink { tx: self.tx.clone(), generation: self.generation });
        let result = {
            let start = adapter.start(spec, sink);
            tokio::pin!(start);
            loop {
                tokio::select! {
                    biased;
                    result = &mut start => break result,
                    Some(cmd) = self.rx.recv() => self.handle_while_starting(cmd),
                }
            }
        };
        let result = match result {
            Ok(_) if self.died_while_starting => {
                Err(ChatError::new(ChatErrorCode::ProcessExited, "the provider process ended while starting"))
            }
            other => other,
        };
        let started = match result {
            Ok(started) => started,
            Err(e) => {
                drop(adapter);
                self.generation += 1;
                if let Some(id) = &claimed {
                    self.claims.release(id, &self.owner);
                }
                self.start_failed(&e);
                return Err(());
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
                self.start_failed(&owned_elsewhere(&started.provider_session_id, &holder));
                return Err(());
            }
        }
        let model = started.model.clone().or(model);
        self.adapter = Some(adapter);
        self.session = Some(Session {
            provider_session_id: started.provider_session_id.clone(),
            model: model.clone(),
            caps: started.caps,
            permission,
        });
        self.phase = Phase::Live;
        let session_id = started.provider_session_id.clone();
        self.update_thread(|t| t.provider_session_id = Some(session_id));
        if self.ready_sent.as_ref() != Some(&(started.provider_session_id.clone(), model.clone())) {
            self.ready_sent = Some((started.provider_session_id.clone(), model.clone()));
            self.emit(ThreadEvent::SessionReady {
                provider_session_id: started.provider_session_id,
                model,
                cwd,
                capabilities: started.caps,
            });
        }
        self.refresh_status();
        Ok(())
    }

    fn start_failed(&mut self, e: &ChatError) {
        self.phase = Phase::Down(ThreadStatus::Error);
        self.pump = false;
        self.notice(NoticeLevel::Error, &e.message);
        self.refresh_status();
    }

    /// Stops the live session (no event; callers end the turn and report the end themselves).
    async fn stop_session(&mut self) {
        let Some(mut adapter) = self.adapter.take() else { return };
        self.generation += 1;
        adapter.stop().await;
        drop(adapter);
        self.session_gone(ThreadStatus::Stopped);
    }

    /// Releases what a session held once its adapter is gone.
    fn session_gone(&mut self, status: ThreadStatus) {
        if let Some(session) = self.session.take() {
            self.claims.release(&session.provider_session_id, &self.owner);
        }
        self.ready_sent = None;
        self.pending_model = None;
        self.restart_for_permission = false;
        if !self.approvals.is_empty() {
            self.shared.broker.deny_all(&self.thread, "the session stopped");
        }
        self.phase = Phase::Down(status);
        self.refresh_status();
    }

    /// The adapter reported its process ending.
    fn session_died(&mut self, reason: SessionEndReason) {
        let Some(adapter) = self.adapter.take() else { return };
        drop(adapter);
        self.generation += 1;
        self.session_gone(ThreadStatus::Stopped);
        if self.turn.is_some() {
            self.end_turn(TurnStatus::Failed {
                kind: FailKind::ProcessExited,
                message: "the provider process ended during the turn".into(),
            });
        }
        self.emit(ThreadEvent::SessionEnded { reason });
        self.pump = false;
        self.flush();
    }

    async fn on_interrupt(&mut self) {
        if self.turn.is_none() {
            return;
        }
        let can_interrupt = self.session.as_ref().is_some_and(|s| s.caps.interrupt);
        if can_interrupt
            && let Some(adapter) = self.adapter.as_mut()
            && adapter.interrupt().await.is_ok()
        {
            return;
        }
        self.stop_session().await;
        self.end_turn(TurnStatus::Interrupted);
    }

    async fn on_close(&mut self) {
        self.shared.broker.deny_all(&self.thread, "the thread was closed");
        if !self.queue.is_empty() {
            self.queue.clear();
            self.emit_queue();
        }
        self.deferred.clear();
        let had_session = self.adapter.is_some();
        self.stop_session().await;
        self.end_turn(TurnStatus::Interrupted);
        if had_session {
            self.emit(ThreadEvent::SessionEnded { reason: SessionEndReason::Closed });
        }
        self.pump = false;
        self.flush();
    }

    fn rename(&mut self, title: String) {
        let title = title.trim().to_string();
        self.update_thread(|t| {
            t.title = title.clone();
            t.title_source = TitleSource::User;
        });
        self.emit(ThreadEvent::TitleChanged { title, source: TitleSource::User });
    }

    /// Opens a turn and sends its first message.
    async fn open_turn(&mut self, input: UserInput, origin: TurnOrigin) {
        let turn_id = self.begin_turn(origin);
        self.emit(ThreadEvent::UserMessage {
            item_id: ItemId::of(&turn_id, 0),
            text: input.text.clone(),
            attachments: input.attachments.clone(),
        });
        let title = auto_title(&input.text);
        if !title.is_empty() {
            self.update_thread(|t| {
                if t.title.is_empty() && t.title_source == TitleSource::Auto {
                    t.title = title;
                }
            });
        }
        let result = match self.adapter.as_mut() {
            Some(adapter) => adapter.send(input, SendMode::Queue).await,
            None => Err(ChatError::new(ChatErrorCode::ProcessExited, "no provider session")),
        };
        if let Err(e) = result
            && self.turn.as_ref().is_some_and(|t| t.id == turn_id)
        {
            self.end_turn(TurnStatus::Failed { kind: fail_kind(e.code), message: e.message });
        }
    }

    fn begin_turn(&mut self, origin: TurnOrigin) -> TurnId {
        self.turn_seq += 1;
        let id = TurnId::of(&self.thread, self.turn_seq);
        self.turn = Some(OpenTurn { id: id.clone(), started_ms: self.now(), next_item: 1, locals: HashMap::new() });
        self.last_turn = Some(id.clone());
        self.emit(ThreadEvent::TurnStarted { turn_id: id.clone(), origin });
        self.refresh_status();
        id
    }

    /// Ends the open turn with `status` (the actor's own end: interrupt without the capability, a failed send).
    fn end_turn(&mut self, status: TurnStatus) {
        let Some(turn) = self.turn.take() else { return };
        let duration_ms = u64::try_from(self.now() - turn.started_ms).unwrap_or(0);
        self.emit(ThreadEvent::TurnEnded { turn_id: turn.id, status, duration_ms });
        self.turn_done();
    }

    fn turn_done(&mut self) {
        self.flush();
        self.pump = true;
        self.refresh_status();
    }

    fn enqueue(&mut self, input: UserInput) {
        self.queue.push_back(QueuedMessage {
            id: uuid::Uuid::new_v4().to_string(),
            text: input.text,
            attachments: input.attachments,
            created_at: self.now(),
        });
        self.emit_queue();
    }

    /// Puts a message that could not start its turn back at the head of the queue (the next send retries it).
    fn requeue_front(&mut self, input: UserInput) {
        self.queue.push_front(QueuedMessage {
            id: uuid::Uuid::new_v4().to_string(),
            text: input.text,
            attachments: input.attachments,
            created_at: self.now(),
        });
        self.pump = false;
        self.emit_queue();
    }

    fn emit_queue(&mut self) {
        let items = self.queue.iter().cloned().collect();
        self.emit(ThreadEvent::QueueChanged { items });
    }

    fn notice(&mut self, level: NoticeLevel, key: &str) {
        self.emit(ThreadEvent::Notice { level, key: key.to_string(), params: Default::default() });
    }

    fn on_adapter_event(&mut self, event: ThreadEvent) {
        match event {
            ThreadEvent::SessionReady { provider_session_id, model, cwd, capabilities } => {
                let ready = (provider_session_id.clone(), model.clone());
                if self.ready_sent.as_ref() == Some(&ready) {
                    return;
                }
                if let Some(session) = self.session.as_mut() {
                    if session.provider_session_id != provider_session_id {
                        self.claims.release(&session.provider_session_id, &self.owner);
                        let _ = self.claims.claim(&provider_session_id, self.owner.clone());
                        session.provider_session_id = provider_session_id.clone();
                    }
                    session.model = model.clone();
                    session.caps = capabilities;
                }
                self.ready_sent = Some(ready);
                let id = provider_session_id.clone();
                self.update_thread(|t| t.provider_session_id = Some(id));
                self.emit(ThreadEvent::SessionReady { provider_session_id, model, cwd, capabilities });
            }
            ThreadEvent::TurnStarted { origin, .. } => {
                // The actor opens turns itself; a turn the provider starts on its own is opened here.
                if self.turn.is_none() && self.phase == Phase::Live {
                    self.begin_turn(origin);
                }
            }
            ThreadEvent::TurnEnded { status, duration_ms, .. } => {
                let Some(turn) = self.turn.take() else { return };
                let duration_ms =
                    if duration_ms > 0 { duration_ms } else { u64::try_from(self.now() - turn.started_ms).unwrap_or(0) };
                self.emit(ThreadEvent::TurnEnded { turn_id: turn.id, status, duration_ms });
                self.turn_done();
            }
            ThreadEvent::Approval { request } => self.open_approval(request),
            // The broker reports settled requests; the actor owns the queue.
            ThreadEvent::ApprovalDone { .. } | ThreadEvent::QueueChanged { .. } => {}
            ThreadEvent::SessionEnded { reason } => self.session_died(reason),
            ThreadEvent::Limits { provider, windows } => {
                self.shared.set_limits(&provider, &windows);
                self.emit(ThreadEvent::Limits { provider, windows });
            }
            ThreadEvent::TitleChanged { title, source } => {
                let mut applied = false;
                self.update_thread(|t| {
                    if t.title_source != TitleSource::User {
                        t.title = title.clone();
                        t.title_source = source;
                        applied = true;
                    }
                });
                if applied {
                    self.emit(ThreadEvent::TitleChanged { title, source });
                }
            }
            mut other => {
                self.stamp(&mut other);
                self.emit(other);
            }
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

    fn open_approval(&mut self, request: ApprovalRequest) {
        let adapter_id = request.request_id.clone();
        let minutes = u64::from(self.shared.deps.settings().approval_timeout_minutes);
        let (id, decided) = self.shared.broker.open(&self.thread, request.clone(), Duration::from_secs(minutes * 60));
        self.approvals.insert(id.clone());
        let (tx, generation) = (self.tx.clone(), self.generation);
        tokio::spawn(async move {
            if let Ok(decision) = decided.await {
                let _ = tx.send(Cmd::Decided { generation, adapter_id, decision });
            }
        });
        let mut request = request;
        request.request_id = id;
        self.emit(ThreadEvent::Approval { request });
        self.refresh_status();
    }

    fn on_approval_done(&mut self, id: RequestId, outcome: ApprovalOutcome) {
        self.approvals.remove(&id);
        self.emit(ThreadEvent::ApprovalDone { request_id: id, decision: outcome });
        self.refresh_status();
    }

    /// The status the thread shows now.
    fn current_status(&self) -> ThreadStatus {
        match self.phase {
            Phase::Down(status) => status,
            Phase::Starting { resume: false } => ThreadStatus::Starting,
            Phase::Starting { resume: true } => ThreadStatus::Resuming,
            Phase::Live if !self.approvals.is_empty() => ThreadStatus::NeedsYou,
            Phase::Live if self.turn.is_some() => ThreadStatus::Working,
            Phase::Live => ThreadStatus::Idle,
        }
    }

    fn refresh_status(&mut self) {
        let status = self.current_status();
        let needs_you = !self.approvals.is_empty();
        let changed = status != self.status
            || self.shared.index.get(&self.thread).is_some_and(|t| t.status != status || t.needs_you != needs_you);
        if !changed {
            return;
        }
        self.status = status;
        self.update_thread(|t| {
            t.status = status;
            t.needs_you = needs_you;
        });
        self.shared.wire.push_status(&self.thread, status);
    }

    /// Changes the thread in the index (with `updated_at`) and schedules a save.
    fn update_thread(&self, change: impl FnOnce(&mut ChatThread)) {
        let now = self.now();
        let changed = self.shared.index.update(&self.thread, |t| {
            change(t);
            t.updated_at = now;
        });
        if changed.is_some() {
            self.shared.index.schedule_save();
        }
    }

    /// Delivers one stamped event: catch-up text, the log, the index and the wire.
    fn emit(&mut self, event: ThreadEvent) {
        let now = self.now();
        if self.log.append(now, &event).is_some() && self.flush_at.is_none() {
            self.flush_at = Some(Instant::now() + FLUSH_EVERY);
        }
        match &event {
            ThreadEvent::ItemCompleted { item }
                if matches!(item.body, ItemBody::AgentMessage { .. }) && !self.shared.is_visible(&self.thread) =>
            {
                self.update_thread(|t| t.unread += 1);
            }
            ThreadEvent::Usage { tokens, reported_cost_usd, .. } => {
                let (tokens, cost) = (*tokens, *reported_cost_usd);
                self.update_thread(|t| {
                    t.tokens = Some(add_tokens(t.tokens, &tokens));
                    if let Some(cost) = cost {
                        t.cost_usd = Some(t.cost_usd.unwrap_or(0.0) + cost);
                    }
                });
            }
            _ => {}
        }
        // Under the stream lock, so `set_visible` sees either the catch-up with this text or this delta on the wire.
        let mut open = self.open.lock();
        open.on_event(&event);
        self.shared.wire.push(&self.thread, event, None);
    }
}

fn owned_elsewhere(session_id: &str, holder: &SessionOwner) -> ChatError {
    let by = match holder {
        SessionOwner::Cell(id) => format!("terminal cell {id}"),
        SessionOwner::Thread(id) => format!("thread {id}"),
    };
    ChatError::new(ChatErrorCode::OwnedElsewhere, format!("session {session_id} is open in {by}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn auto_title_takes_the_first_line_and_60_chars() {
        assert_eq!(auto_title("\n  fix the build  \nmore"), "fix the build");
        assert_eq!(auto_title(&"x".repeat(100)).chars().count(), TITLE_CHARS);
        assert_eq!(auto_title(&"ż".repeat(70)), "ż".repeat(60));
    }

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
}
