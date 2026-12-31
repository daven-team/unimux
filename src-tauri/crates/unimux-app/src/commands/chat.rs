//! Commands of the `chat` domain (chat:*): owned by plan 05 (agent backend); plans 06 and 10 implement the channels marked for them.
//!
//! AG-1.11: the channels of the backend over [`ChatService`], the `chat:threads` and `chat:limits` events and the owner of
//! the `chat` port (`mc:chat-port`). The service is made by the first call that needs it and only with the `agentMode`
//! switch on; with it off the reads answer an empty value, everything else a `refused` result, and nothing is started. The
//! streaming goes over the port, never over events.

use std::collections::{HashMap, HashSet};
use std::future::Future;
use std::sync::{Arc, Weak};
use std::time::Duration;

use futures::FutureExt;
use futures::future::BoxFuture;
use parking_lot::Mutex;
use serde::Serialize;
use serde_json::{Value, json};
use tauri::{Manager, WebviewWindow, WindowEvent};
use unimux_agents::hooks::route::cell_cli;
use unimux_agents::sessions::state::{cell_cwd, find_cell_in};
use unimux_catalog::{AgentScope, CatalogErrorCode, parse_agent_ref};
use unimux_chat::handoff::{AdoptRequest, hand_over_allowed};
use unimux_chat::store::ChatDirs;
use unimux_chat::{
    AutomationOrigin, ChannelStore, ChatError, ChatErrorCode, ChatService, ChatThread, ChatWireBatch, ConductorChannel,
    ConductorRequest, FolderTrust, ItemId, ModelList, RemovalChoice, RemovalTarget, ThreadFilter, ThreadId, ThreadStatus, TurnId,
    UserInput, WireSink, normalize_channel,
};
use unimux_core::features::FeatureId;
use unimux_core::i18n::translate;
use unimux_ipc::{Call, IpcError, PortOwner, PortSink, RouterBuilder, Scope};
use unimux_providers::ProviderId;
use unimux_state::normalize::js::truthy;

use super::chat_pictures::{SendOrder, bring};
use super::pty::spawn::is_plain_session_id;
use crate::catalog_wiring::{ensure_catalog, name_of_agent, resolve_launch};
use crate::chat_wiring::{chat_if_running, ensure_chat, folder_trust};
use crate::context::AppContext;
use crate::orchestration::conductor::{
    CANNOT_LEAD, CHANNELS_READ_ONLY, INVALID_CHANNEL, NO_NAMED_AGENT, NO_PROJECT, has_team_tools,
};
use crate::orchestration::stop_all::stop_all;
use crate::orchestration::worktrees::{HelperKind, helper_worktree, open_threads};
use crate::saved_data::tell_partly;

/// `chat:threads` leaves at most once per this long.
const THREADS_EVERY: Duration = Duration::from_millis(100);

// ---- the chat port ----

/// One window's end of the `chat` port: every batch is one JSON message.
struct PortWire {
    #[cfg_attr(not(feature = "test-bridge"), allow(dead_code))]
    label: String,
    sink: Arc<dyn PortSink>,
}

impl PortWire {
    fn new(label: &str, sink: Arc<dyn PortSink>) -> Arc<PortWire> {
        Arc::new(PortWire { label: label.to_string(), sink })
    }
}

impl WireSink for PortWire {
    fn post(&self, batch: &ChatWireBatch) {
        #[cfg(feature = "test-bridge")]
        sent::note(&self.label);
        if let Ok(message) = serde_json::to_value(batch) {
            self.sink.post_json(&message);
        }
    }
}

/// When the host posted on the `chat` port, for the check build: a busy page gets messages closer together than they left.
#[cfg(feature = "test-bridge")]
pub mod sent {
    use std::collections::HashMap;
    use std::time::Instant;

    use parking_lot::Mutex;

    struct Record {
        from: Instant,
        posts: HashMap<String, Vec<u64>>,
    }

    static RECORD: Mutex<Option<Record>> = Mutex::new(None);

    /// Forgets what was recorded and records from now on.
    pub fn start() {
        *RECORD.lock() = Some(Record { from: Instant::now(), posts: HashMap::new() });
    }

    pub(super) fn note(label: &str) {
        if let Some(record) = RECORD.lock().as_mut() {
            let at = u64::try_from(record.from.elapsed().as_micros()).unwrap_or(u64::MAX);
            record.posts.entry(label.to_string()).or_default().push(at);
        }
    }

    /// The posts of each window since `start`, in microseconds after it; records no more.
    pub fn stop() -> HashMap<String, Vec<u64>> {
        RECORD.lock().take().map(|record| record.posts).unwrap_or_default()
    }
}

#[derive(Default)]
struct PortState {
    sinks: HashMap<String, Arc<dyn PortSink>>,
    chat: Option<Arc<ChatService>>,
    /// What the windows said of their drafts while there was no service.
    drafts: HashMap<String, Vec<ThreadId>>,
    /// The windows whose focus the service is told of.
    followed: HashSet<String>,
}

/// The owner of the `chat` port. A page attaches on every load, whatever the switch says, so an attach never makes the
/// service: the sink waits here until [`connect`] hands the service over. One lock covers both, so a window that attaches
/// while the service is being made reaches it either way.
#[derive(Default)]
pub struct ChatPort(Mutex<PortState>);

impl ChatPort {
    fn connect(&self, chat: &Arc<ChatService>) {
        let mut state = self.0.lock();
        for (label, sink) in &state.sinks {
            chat.attach_window(label, PortWire::new(label, sink.clone()));
        }
        state.chat = Some(chat.clone());
        let drafts = std::mem::take(&mut state.drafts);
        drop(state);
        for (label, threads) in drafts {
            chat.draft_threads(&label, threads);
        }
    }

    /// A window that only has a composer loaded is no reason to make the service: its word waits here.
    fn draft_threads(&self, label: &str, threads: Vec<ThreadId>) {
        let mut state = self.0.lock();
        match state.chat.clone() {
            Some(chat) => {
                drop(state);
                chat.draft_threads(label, threads);
            }
            None => drop(state.drafts.insert(label.to_string(), threads)),
        }
    }

    /// Tells the service whether window `label` has the focus, from the first chat it shows until it is gone. `has_focus` is
    /// asked once, for what the window said before; from then on `listen` hears every change.
    fn follow_focus(
        self: &Arc<Self>,
        chat: &Arc<ChatService>,
        label: &str,
        has_focus: impl FnOnce() -> bool,
        listen: impl FnOnce(Box<dyn Fn(&WindowEvent) + Send>),
    ) {
        if !self.0.lock().followed.insert(label.to_string()) {
            return;
        }
        let (port, of_chat, of) = (Arc::downgrade(self), Arc::downgrade(chat), label.to_string());
        listen(Box::new(move |event| {
            let has_focus = match event {
                WindowEvent::Focused(has_focus) => *has_focus,
                WindowEvent::Destroyed => {
                    if let Some(port) = port.upgrade() {
                        port.0.lock().followed.remove(&of);
                    }
                    false
                }
                _ => return,
            };
            if let Some(chat) = of_chat.upgrade() {
                chat.set_focus(&of, has_focus);
            }
        }));
        chat.set_focus(label, has_focus());
    }
}

impl PortOwner for ChatPort {
    fn attach(&self, label: &str, sink: Arc<dyn PortSink>) {
        let mut state = self.0.lock();
        state.sinks.insert(label.to_string(), sink.clone());
        if let Some(chat) = &state.chat {
            chat.attach_window(label, PortWire::new(label, sink));
        }
    }

    /// The page only listens on this port.
    fn post(&self, _label: &str, _message: Value) {}

    fn detach(&self, label: &str) {
        let mut state = self.0.lock();
        state.sinks.remove(label);
        if let Some(chat) = &state.chat {
            chat.detach_window(label);
        }
    }
}

// ---- events ----

#[derive(Default)]
struct PendingThreads {
    upserts: Vec<ChatThread>,
    removed: Vec<String>,
    running: bool,
}

/// Merges the changes of the thread index into `{ upserts, removed }` payloads, at most one per [`THREADS_EVERY`]: the first
/// change after a pause leaves at once, the newest version of a thread wins. Its task ends when nothing waits.
struct ThreadsFeed {
    pending: Mutex<PendingThreads>,
    emit: Box<dyn Fn(Value) + Send + Sync>,
}

impl ThreadsFeed {
    fn new(emit: impl Fn(Value) + Send + Sync + 'static) -> Arc<Self> {
        Arc::new(Self { pending: Mutex::default(), emit: Box::new(emit) })
    }

    /// Must run inside a tokio runtime (like every change of the chat service).
    fn changed(self: &Arc<Self>, threads: &[ChatThread], removed: &[String]) {
        let mut pending = self.pending.lock();
        for thread in threads {
            pending.removed.retain(|id| *id != thread.id.0);
            match pending.upserts.iter_mut().find(|t| t.id == thread.id) {
                Some(waiting) => *waiting = thread.clone(),
                None => pending.upserts.push(thread.clone()),
            }
        }
        for id in removed {
            pending.upserts.retain(|t| t.id.0 != *id);
            if !pending.removed.contains(id) {
                pending.removed.push(id.clone());
            }
        }
        if !pending.running {
            pending.running = true;
            tokio::spawn(self.clone().run());
        }
    }

    async fn run(self: Arc<Self>) {
        while let Some(change) = self.take() {
            (self.emit)(change);
            tokio::time::sleep(THREADS_EVERY).await;
        }
    }

    /// What waits; `None` ends the task, under the lock `changed` starts a new one with.
    fn take(&self) -> Option<Value> {
        let mut pending = self.pending.lock();
        if pending.upserts.is_empty() && pending.removed.is_empty() {
            pending.running = false;
            return None;
        }
        let (upserts, removed) = (std::mem::take(&mut pending.upserts), std::mem::take(&mut pending.removed));
        Some(json!({ "upserts": upserts, "removed": removed }))
    }
}

/// Connects a new chat service to the windows: the ports attached so far and the events (`ensure_chat` calls it once).
pub fn connect(ctx: &Arc<AppContext>, chat: &Arc<ChatService>) {
    let weak = Arc::downgrade(ctx);
    let feed = ThreadsFeed::new(move |change| {
        if let Some(ctx) = weak.upgrade() {
            ctx.events.emit(Scope::Broadcast, "chat:threads", vec![change]);
        }
    });
    chat.on_threads(Arc::new(move |threads, removed| feed.changed(threads, removed)));
    let weak = Arc::downgrade(ctx);
    chat.on_limits(Arc::new(move |provider, windows| {
        if let Some(ctx) = weak.upgrade() {
            ctx.events.emit(Scope::Broadcast, "chat:limits", vec![json!(provider), json!(windows)]);
        }
    }));
    let weak = Arc::downgrade(ctx);
    chat.on_models(Arc::new(move |provider| {
        if let Some(ctx) = weak.upgrade() {
            ctx.events.emit(Scope::Broadcast, "chat:models", vec![json!({ "provider": provider })]);
        }
    }));
    let weak = Arc::downgrade(ctx);
    chat.media().on_removed(Arc::new(move |thread| {
        if let Some(ctx) = weak.upgrade() {
            ctx.events.emit(Scope::Broadcast, "chat:mediaRemoved", vec![json!(thread)]);
        }
    }));
    let weak = Arc::downgrade(ctx);
    chat.on_files_changed(Arc::new(move || {
        if let Some(ctx) = weak.upgrade() {
            ctx.events.emit(Scope::Broadcast, "agentFiles:changed", Vec::new());
        }
    }));
    ctx.chat_port.connect(chat);
}

// ---- channels ----

/// The chat service, made now when nothing made it yet (off the async workers: it reads the thread index). An error while
/// the `agentMode` switch is off.
pub(super) async fn chat_of(ctx: &Weak<AppContext>) -> Result<Arc<ChatService>, ChatError> {
    let failed = |message: &str| ChatError::new(ChatErrorCode::Failed, message);
    let ctx = ctx.upgrade().ok_or_else(|| failed("the app is closing"))?;
    if !ctx.features.on(FeatureId::AgentMode) {
        return Err(ChatError::new(ChatErrorCode::Refused, "agentMode off"));
    }
    if let Some(chat) = chat_if_running(&ctx) {
        return Ok(chat);
    }
    tokio::task::spawn_blocking(move || ensure_chat(&ctx)).await.map_err(|_| failed("the chat service did not start"))
}

/// A `ChatResult`: `{ ok: true, ...value }` (`value` is an object) or `{ ok: false, code, message }`.
pub(super) fn chat_result(result: Result<Value, ChatError>) -> Value {
    match result {
        Ok(mut value) => {
            value["ok"] = json!(true);
            value
        }
        Err(e) => {
            let mut answer = json!({ "ok": false, "code": e.code, "message": e.message });
            if let Some(key) = e.key {
                answer["key"] = key.into();
            }
            if let Some(folder) = e.folder {
                answer["folder"] = json!(folder);
            }
            answer
        }
    }
}

/// An argument of the page that was changed on its way.
fn from_page<T: serde::de::DeserializeOwned>(call: &Call, i: usize, value: Value) -> Result<T, IpcError> {
    let bad = |e: serde_json::Error| IpcError::BadArgs { command: call.command.clone(), message: format!("argument {i}: {e}") };
    serde_json::from_value(value).map_err(bad)
}

pub(super) fn empty(_: ()) -> Value {
    json!({})
}

/// A channel answering a `ChatResult`; `run` reads its arguments and calls the service.
fn action<F, Fut>(r: &mut RouterBuilder, ctx: &Arc<AppContext>, channel: &str, run: F)
where
    F: Fn(Arc<ChatService>, Call) -> Fut + Send + Sync + 'static,
    Fut: Future<Output = Result<Result<Value, ChatError>, IpcError>> + Send + 'static,
{
    let (ctx, run) = (Arc::downgrade(ctx), Arc::new(run));
    r.invoke(channel, move |call| {
        let (ctx, run) = (ctx.clone(), run.clone());
        async move {
            match chat_of(&ctx).await {
                Ok(chat) => run(chat, call).await.map(chat_result),
                Err(e) => Ok(chat_result(Err(e))),
            }
        }
    });
}

/// A channel answering a plain value, `T::default()` while there is no service.
pub(super) fn read<T, F, Fut>(r: &mut RouterBuilder, ctx: &Arc<AppContext>, channel: &str, run: F)
where
    T: Default + Serialize + 'static,
    F: Fn(Arc<ChatService>, Call) -> Fut + Send + Sync + 'static,
    Fut: Future<Output = Result<T, IpcError>> + Send + 'static,
{
    let (ctx, run) = (Arc::downgrade(ctx), Arc::new(run));
    r.invoke(channel, move |call| {
        let (ctx, run) = (ctx.clone(), run.clone());
        async move {
            let command = call.command.clone();
            let value = match chat_of(&ctx).await {
                Ok(chat) => run(chat, call).await?,
                Err(_) => T::default(),
            };
            serde_json::to_value(value).map_err(|e| IpcError::failed(&command, e.to_string()))
        }
    });
}

pub fn register(r: &mut RouterBuilder, ctx: &Arc<AppContext>) {
    ctx.ports.register("chat", ctx.chat_port.clone());
    crate::cells::ownership::wire(ctx);
    crate::removal::wire(ctx);
    crate::agent_work::wire(ctx);
    register_threads(r, ctx);
    register_handover(r, ctx);
    register_turns(r, ctx);
    register_reads(r, ctx);
    register_conductor(r, ctx);
    register_trust(r, ctx);
    register_consents(r, ctx);
    register_main_chat(r, ctx);
    register_messages(r, ctx);
    register_removal(r, ctx);
}

/// The folders the user trusts. They need no chat service and answer with the switch off too.
fn register_trust(r: &mut RouterBuilder, ctx: &Arc<AppContext>) {
    fn channel<T: Serialize + Send + 'static>(
        r: &mut RouterBuilder,
        ctx: &Arc<AppContext>,
        name: &str,
        run: impl Fn(&FolderTrust, String) -> T + Clone + Send + Sync + 'static,
    ) {
        let ctx = Arc::downgrade(ctx);
        r.invoke(name, move |call| {
            let (ctx, run) = (ctx.upgrade(), run.clone());
            async move {
                let ctx = ctx.ok_or_else(|| call.fail("the app is closing"))?;
                let path = call.arg_as::<Option<String>>(0)?.unwrap_or_default();
                // Reads and writes files.
                let answer = tokio::task::spawn_blocking(move || json!(run(&folder_trust(&ctx), path))).await;
                answer.map_err(|e| call.fail(e.to_string()))
            }
        });
    }
    let done = |result: std::io::Result<()>| {
        chat_result(result.map(empty).map_err(|e| ChatError::new(ChatErrorCode::Failed, e.to_string())))
    };
    channel(r, ctx, "chat:trust:list", |trust, _| trust.list());
    channel(r, ctx, "chat:trust:add", move |trust, path| done(trust.trust(&path)));
    channel(r, ctx, "chat:trust:remove", move |trust, path| done(trust.remove(&path)));
}

/// What the user allowed agents for good.
fn register_consents(r: &mut RouterBuilder, ctx: &Arc<AppContext>) {
    read(r, ctx, "chat:consents:list", |chat, _| async move { Ok(chat.consents()) });
    action(r, ctx, "chat:consents:remove", |chat, call| async move {
        let id: String = call.arg_as(0)?;
        Ok(chat.remove_consent(id).await.map(empty))
    });
}

/// The main chat of an agent, its threads and the agents that work for them.
fn register_main_chat(r: &mut RouterBuilder, ctx: &Arc<AppContext>) {
    read(r, ctx, "chat:stopHelpers", |chat, call| async move {
        let (thread, only): (ThreadId, Option<ThreadId>) = (call.arg_as(0)?, call.arg_as(1)?);
        Ok(chat.stop_helpers(&thread, only.as_ref()).await)
    });
    action(r, ctx, "chat:passOn", |chat, call| async move {
        let thread: ThreadId = call.arg_as(0)?;
        Ok(chat.pass_on(&thread).await.map(|main| json!({ "threadId": main })))
    });
    action(r, ctx, "chat:markUnread", |chat, call| async move {
        let (thread, item): (ThreadId, _) = (call.arg_as(0)?, call.arg_as(1)?);
        Ok(chat.mark_unread(&thread, item).map(empty))
    });
}

/// What the user does with single messages. The windows hear of every change.
fn register_messages(r: &mut RouterBuilder, ctx: &Arc<AppContext>) {
    read(r, ctx, "chat:marks", |chat, call| async move {
        let thread: ThreadId = call.arg_as(0)?;
        Ok(chat.marks(&thread).await)
    });
    let weak = Arc::downgrade(ctx);
    action(r, ctx, "chat:setMark", move |chat, call| {
        let ctx = weak.clone();
        async move {
            let (thread, item, patch): (ThreadId, ItemId, _) = (call.arg_as(0)?, call.arg_as(1)?, call.arg_as(2)?);
            let marks = match chat.set_mark(&thread, &item, patch).await {
                Ok(marks) => json!(marks),
                Err(e) => return Ok(Err(e)),
            };
            if let Some(ctx) = ctx.upgrade() {
                let change = json!({ "threadId": thread, "marks": marks });
                ctx.events.emit(Scope::Broadcast, "chat:marksChanged", vec![change]);
            }
            Ok(Ok(json!({ "marks": marks })))
        }
    });
    let weak = Arc::downgrade(ctx);
    action(r, ctx, "chat:deleteMessage", move |chat, call| {
        let ctx = weak.clone();
        async move {
            let (thread, item): (ThreadId, ItemId) = (call.arg_as(0)?, call.arg_as(1)?);
            let deleted = chat.delete_message(&thread, &item).await;
            if let Some(ctx) = ctx.upgrade().filter(|_| deleted.is_ok()) {
                let change = json!({ "threadId": thread, "itemId": item });
                ctx.events.emit(Scope::Broadcast, "chat:messageDeleted", vec![change]);
            }
            Ok(deleted.map(empty))
        }
    });
    action(r, ctx, "chat:trace", |chat, call| async move {
        let (thread, turn): (ThreadId, TurnId) = (call.arg_as(0)?, call.arg_as(1)?);
        Ok(chat.trace(&thread, &turn).await.map(|trace| json!({ "trace": trace })))
    });
}

/// Removing an agent or a chat for good.
fn register_removal(r: &mut RouterBuilder, ctx: &Arc<AppContext>) {
    let weak = Arc::downgrade(ctx);
    action(r, ctx, "chat:removalFacts", move |chat, call| {
        let ctx = weak.upgrade();
        async move {
            let (what, ctx): (RemovalTarget, _) = (call.arg_as(0)?, ctx.ok_or_else(|| call.fail("The app is closing."))?);
            Ok(crate::removal::facts(&ctx, &chat, &what).await.map(|facts| json!({ "facts": facts })))
        }
    });
    let weak = Arc::downgrade(ctx);
    action(r, ctx, "chat:removeForGood", move |chat, call| {
        let ctx = weak.upgrade();
        async move {
            let (what, choice): (RemovalTarget, RemovalChoice) = (call.arg_as(0)?, call.arg_as(1)?);
            let ctx = ctx.ok_or_else(|| call.fail("The app is closing."))?;
            Ok(crate::removal::remove(&ctx, &chat, &what, &choice).await.map(|answer| json!({ "answer": answer })))
        }
    });
}

/// The threads themselves: start, branch, close, model, permission, title, archive.
fn register_threads(r: &mut RouterBuilder, ctx: &Arc<AppContext>) {
    let weak = Arc::downgrade(ctx);
    action(r, ctx, "chat:start", move |chat, call| {
        let weak = weak.clone();
        async move {
            let mut request: Value = call.arg_as(0)?;
            if call.caller.label == unimux_ipc::guard::DESK_CHAT {
                crate::desk::chat_window::limit_start(&mut request);
                if let Some(ctx) = weak.upgrade() {
                    crate::desk::small_chat::add_choice(&ctx, &mut request);
                }
            }
            let mut brought = None;
            if request["initialMessage"]["attachments"].as_array().is_some_and(|all| !all.is_empty()) {
                // The pictures go into the thread before there is one.
                let thread = match serde_json::from_value(request["threadId"].clone()) {
                    Ok(thread) => thread,
                    Err(_) => ThreadId::new(),
                };
                request["threadId"] = json!(thread);
                match bring(&chat, &thread, &mut request["initialMessage"]).await {
                    Ok(pictures) => brought = Some(pictures),
                    Err(e) => return Ok(Err(e)),
                }
            }
            let started = match from_page(&call, 0, request) {
                Ok(request) => Ok(chat.start(request).await),
                Err(e) => Err(e),
            };
            if let Some(brought) = brought {
                brought.settle(matches!(started, Ok(Ok(_)))).await;
            }
            Ok(started?.map(|thread| json!({ "thread": thread })))
        }
    });
    action(r, ctx, "chat:branch", |chat, call| async move {
        let (thread, from_item) = (call.arg_as(0)?, call.arg_as(1)?);
        Ok(chat.branch(&thread, from_item).await.map(|thread| json!({ "thread": thread })))
    });
    action(r, ctx, "chat:close", |chat, call| async move {
        let thread = call.arg_as(0)?;
        Ok(chat.close(&thread).await.map(empty))
    });
    action(r, ctx, "chat:setModel", |chat, call| async move {
        let (thread, choice) = (call.arg_as(0)?, call.arg_as(1)?);
        Ok(chat.set_model(&thread, choice).await.map(empty))
    });
    action(r, ctx, "chat:setPermission", |chat, call| async move {
        let (thread, level) = (call.arg_as(0)?, call.arg_as(1)?);
        Ok(chat.set_permission(&thread, level).await.map(empty))
    });
    action(r, ctx, "chat:setAccountGroup", |chat, call| async move {
        let (thread, group) = (call.arg_as(0)?, call.arg_as::<Option<String>>(1)?);
        Ok(chat.set_account_group(&thread, group.filter(|id| !id.is_empty())).await.map(empty))
    });
    action(r, ctx, "chat:rename", |chat, call| async move {
        let (thread, title) = (call.arg_as(0)?, call.arg_as(1)?);
        Ok(chat.rename(&thread, title).await.map(empty))
    });
    let weak = Arc::downgrade(ctx);
    action(r, ctx, "chat:archive", move |chat, call| {
        let ctx = weak.upgrade();
        async move {
            let (thread, archived) = (call.arg_as(0)?, call.arg_as(1)?);
            let done = match (archived, &ctx) {
                (false, Some(ctx)) => bring_back(ctx, &chat, &thread).await,
                _ => chat.archive(&thread, archived).await,
            };
            Ok(done.map(empty))
        }
    });
    action(r, ctx, "chat:markRead", |chat, call| async move {
        chat.mark_read(&call.arg_as::<Vec<ThreadId>>(0)?);
        Ok(Ok(json!({})))
    });
    let weak = Arc::downgrade(ctx);
    r.invoke("chat:draftThreads", move |call| {
        let ctx = weak.upgrade().filter(|ctx| ctx.features.on(FeatureId::AgentMode));
        async move {
            let threads = call.arg_as::<Vec<ThreadId>>(0)?;
            let Some(ctx) = ctx else {
                return Ok(chat_result(Err(ChatError::new(ChatErrorCode::Refused, "agentMode off"))));
            };
            ctx.chat_port.draft_threads(&call.caller.label, threads);
            Ok(chat_result(Ok(json!({}))))
        }
    });
}

/// Brings a thread back from the archive.
async fn bring_back(ctx: &Arc<AppContext>, chat: &ChatService, thread: &ThreadId) -> Result<(), ChatError> {
    if comes_back_in_worktree(ctx, chat, thread).await {
        return chat.bring_back_in_worktree(thread).await;
    }
    chat.archive(thread, false).await
}

/// A thread the user writes in is an open one: nobody would see an archived thread work or ask. `Some` when Git may have to
/// make a worktree first: a part of the start then, else the thread is open again already.
async fn reopen(
    ctx: &Weak<AppContext>,
    chat: &Arc<ChatService>,
    id: &ThreadId,
) -> Result<Option<BoxFuture<'static, Result<(), ChatError>>>, ChatError> {
    let (Some(ctx), Some(thread)) = (ctx.upgrade(), chat.thread(id).filter(|t| t.archived)) else { return Ok(None) };
    if helper_kind(&thread).is_none() {
        return chat.archive(id, false).await.map(|()| None);
    }
    let (chat, id) = (chat.clone(), id.clone());
    Ok(Some(async move { bring_back(&ctx, &chat, &id).await }.boxed()))
}

/// The threads that work in a git worktree of their own.
fn helper_kind(thread: &ChatThread) -> Option<HelperKind> {
    match (&thread.automation, &thread.spawn) {
        (Some(AutomationOrigin::Conductor { .. }), _) => Some(HelperKind::ConductorMember),
        (_, Some(_)) => Some(HelperKind::AgentHelper),
        _ => None,
    }
}

/// Whether a thread that is brought back works in a worktree of its own, as when it was started: a helper of an agent or a
/// member of a channel would else change the files of the project itself.
async fn comes_back_in_worktree(ctx: &Arc<AppContext>, chat: &ChatService, thread: &ThreadId) -> bool {
    let Some(thread) = chat.thread(thread).filter(|t| t.archived) else { return false };
    match helper_kind(&thread) {
        Some(kind) => helper_worktree(ctx, kind, &thread.project_id).await,
        None => false,
    }
}

/// One conversation in a thread or in a terminal cell.
fn register_handover(r: &mut RouterBuilder, ctx: &Arc<AppContext>) {
    action(r, ctx, "chat:openInTerminal", |chat, call| async move {
        let thread = call.arg_as(0)?;
        Ok(chat.release_for_terminal(&thread).await.map(|handoff| json!({ "handoff": handoff })))
    });
    let weak = Arc::downgrade(ctx);
    action(r, ctx, "chat:adoptCell", move |chat, call| {
        let ctx = weak.upgrade();
        async move {
            let cell: String = call.arg_as(0)?;
            let Some(ctx) = ctx else { return Ok(Err(ChatError::new(ChatErrorCode::Failed, "the app is closing"))) };
            Ok(adopt_cell(&ctx, &chat, &cell).await.map(|thread| json!({ "thread": thread })))
        }
    });
}

/// Goes on with the conversation of a stopped cell in a thread. The cell loses it: its next start is a new conversation.
async fn adopt_cell(ctx: &AppContext, chat: &ChatService, cell_id: &str) -> Result<ChatThread, ChatError> {
    let state = ctx.state.get();
    let request = adopt_request(&state, cell_id)
        .ok_or_else(|| ChatError::new(ChatErrorCode::Refused, "the cell has no conversation a thread can go on with"))?;
    if ctx.cells.is_alive(cell_id) {
        return Err(ChatError::new(ChatErrorCode::Busy, "the agent of the cell is running"));
    }
    // A cell that began the conversation itself never claimed it.
    let same = |c: &Value| c.pointer("/session/id").and_then(Value::as_str) == Some(request.session_id.as_str());
    let running = crate::cells::cell_ids_of(&state, true, same).into_iter().find(|id| ctx.cells.is_alive(id));
    if let Some(other) = running {
        return Err(ChatError::new(ChatErrorCode::OwnedElsewhere, format!("the session is open in terminal cell {other}")));
    }
    let session = request.session_id.clone();
    let thread = chat.adopt_session(request).await?;
    let forget = |state: &Value| {
        let mut next = state.clone();
        let cell = cell_mut(&mut next, cell_id).filter(|c| c.pointer("/session/id") == Some(&json!(session)));
        cell.and_then(Value::as_object_mut).and_then(|c| c.remove("session")).ok_or("unchanged")?;
        Ok(next)
    };
    let _ = ctx.state.change(forget, None, false);
    Ok(thread)
}

/// What a thread needs to take over from the cell; `None` for a cell without a Claude or Codex conversation.
fn adopt_request(state: &Value, cell_id: &str) -> Option<AdoptRequest> {
    let (project, cell) = find_cell_in(state, cell_id)?;
    let cli = cell_cli(state, cell).filter(|cli| hand_over_allowed(cli) && !truthy(cell.get("ssh")))?;
    let session = cell.get("session").filter(|s| s.get("cli").and_then(Value::as_str) == Some(cli))?;
    Some(AdoptRequest {
        cell_id: cell_id.to_string(),
        provider: ProviderId::new(cli)?,
        session_id: session.get("id")?.as_str().filter(|id| is_plain_session_id(id))?.to_string(),
        cwd: cell_cwd(project, cell)?.as_str()?.into(),
        project_id: project.get("id")?.as_str()?.to_string(),
        title: cell.get("name").and_then(Value::as_str).map(str::to_string),
        agent_ref: cell.get("agentRef").and_then(Value::as_str).map(str::to_string),
    })
}

/// The cell `id` of an open grid.
fn cell_mut<'a>(state: &'a mut Value, id: &str) -> Option<&'a mut Value> {
    fn list<'a>(v: &'a mut Value, key: &str) -> impl Iterator<Item = &'a mut Value> {
        v.get_mut(key).and_then(Value::as_array_mut).into_iter().flatten()
    }
    let cells = list(state, "projects").flat_map(|p| list(p, "tabs")).flat_map(|t| list(t, "cells"));
    cells.into_iter().find(|c| c.get("id").and_then(Value::as_str) == Some(id))
}

/// The turns: messages, the queue, interrupt, approvals.
fn register_turns(r: &mut RouterBuilder, ctx: &Arc<AppContext>) {
    let weak = Arc::downgrade(ctx);
    let order = Arc::new(SendOrder::default());
    action(r, ctx, "chat:send", move |chat, call| {
        let (ctx, order) = (weak.clone(), order.clone());
        async move {
            let (thread, mut message, mode): (ThreadId, Value, _) = (call.arg_as(0)?, call.arg_as(1)?, call.arg_as(2)?);
            // An agent sends a text of the library, and the user only agreed to it.
            let by_agent = call.arg(3) == &Value::Bool(true);
            from_page::<UserInput>(&call, 1, message.clone())?;
            let turn = order.wait(&thread).await;
            let brought = match bring(&chat, &thread, &mut message).await {
                Ok(brought) => brought,
                Err(e) => return Ok(Err(e)),
            };
            let input = from_page(&call, 1, message)?;
            let sent = match reopen(&ctx, &chat, &thread).await {
                Ok(before) if by_agent => turn.hand_over(chat.send_for_agent(&thread, input, before)).await,
                Ok(None) => turn.hand_over(chat.send(&thread, input, mode)).await,
                Ok(Some(before)) => turn.hand_over(chat.send_after(&thread, input, mode, before)).await,
                Err(refused) => Err(refused),
            };
            brought.settle(sent.is_ok()).await;
            Ok(sent.map(empty))
        }
    });
    action(r, ctx, "chat:queue", |chat, call| async move {
        let (thread, items) = (call.arg_as(0)?, call.arg_as(1)?);
        Ok(chat.set_queue(&thread, items).await.map(empty))
    });
    let weak = Arc::downgrade(ctx);
    action(r, ctx, "chat:sendQueued", move |chat, call| {
        let ctx = weak.clone();
        async move {
            let (thread, message) = (call.arg_as(0)?, call.arg_as(1)?);
            let sent = match reopen(&ctx, &chat, &thread).await {
                Ok(None) => chat.send_queued(&thread, message).await,
                Ok(Some(before)) => chat.send_queued_after(&thread, message, before).await,
                Err(refused) => Err(refused),
            };
            Ok(sent.map(empty))
        }
    });
    action(r, ctx, "chat:interrupt", |chat, call| async move {
        let thread: ThreadId = call.arg_as(0)?;
        Ok(chat.stop_turn(&thread).await.map(empty))
    });
    action(r, ctx, "chat:compact", |chat, call| async move {
        let thread: ThreadId = call.arg_as(0)?;
        Ok(chat.compact(&thread).await.map(empty))
    });
    action(r, ctx, "chat:askAside", |chat, call| async move {
        let (thread, question): (ThreadId, String) = (call.arg_as(0)?, call.arg_as(1)?);
        Ok(chat.ask_aside(&thread, question).await.map(|answer| json!({ "answer": answer })))
    });
    action(r, ctx, "chat:stopAside", |chat, call| async move {
        let thread: ThreadId = call.arg_as(0)?;
        Ok(chat.stop_aside(&thread).await.map(empty))
    });
    action(r, ctx, "chat:closeAside", |chat, call| async move {
        let thread: ThreadId = call.arg_as(0)?;
        Ok(chat.close_aside(&thread).await.map(empty))
    });
    let weak = Arc::downgrade(ctx);
    action(r, ctx, "chat:goOn", move |chat, call| {
        let ctx = weak.clone();
        async move {
            let (thread, turn, input) = (call.arg_as(0)?, call.arg_as(1)?, call.arg_as(2)?);
            let sent = match reopen(&ctx, &chat, &thread).await {
                Ok(None) => chat.go_on(&thread, turn, input).await,
                Ok(Some(before)) => chat.go_on_after(&thread, turn, input, before).await,
                Err(refused) => Err(refused),
            };
            Ok(sent.map(empty))
        }
    });
    action(r, ctx, "chat:resumeAtReset", |chat, call| async move {
        let thread = call.arg_as(0)?;
        Ok(chat.resume_at_reset(&thread).await.map(empty))
    });
    action(r, ctx, "chat:cancelResume", |chat, call| async move {
        let thread = call.arg_as(0)?;
        Ok(chat.cancel_resume(&thread).map(empty))
    });
    action(r, ctx, "chat:queue:hold", |chat, call| async move {
        let (thread, message) = (call.arg_as(0)?, call.arg_as(1)?);
        Ok(chat.hold_queued(&thread, message).await.map(empty))
    });
    action(r, ctx, "chat:respond", |chat, call| async move {
        let (request, decision) = (call.arg_as(0)?, call.arg_as(1)?);
        Ok(chat.respond(&request, decision).await.map(empty))
    });
    action(r, ctx, "chat:question:answer", |chat, call| async move {
        let (thread, item, answers) = (call.arg_as(0)?, call.arg_as(1)?, call.arg_as(2)?);
        Ok(chat.answer_question(&thread, item, answers).await.map(empty))
    });
}

/// `refresh`: the user opened a picker, so a program may start to tell its models. `if_unknown`: a chat that has not begun is on
/// the screen, so it may start once when nobody knows them. `project_id`: the answer also says which model that project names.
#[derive(Default, serde::Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct ModelOptions {
    refresh: bool,
    if_unknown: bool,
    project_id: Option<String>,
}

/// What the UI reads, and the thread a window shows.
fn register_reads(r: &mut RouterBuilder, ctx: &Arc<AppContext>) {
    read(r, ctx, "chat:list", |chat, call| async move {
        let filter: Option<ThreadFilter> = call.arg_as(0)?;
        Ok(chat.list(&filter.unwrap_or_default()))
    });
    // Not `read`: also with the switch off.
    let weak = Arc::downgrade(ctx);
    r.invoke("chat:saved", move |call| {
        let ctx = weak.upgrade();
        async move {
            let ctx = ctx.ok_or_else(|| call.fail("the app is closing"))?;
            let threads = open_threads(&ctx, &crate::lifecycle::language(&ctx)).await.map_err(|e| call.fail(e))?;
            serde_json::to_value(threads).map_err(|e| call.fail(e.to_string()))
        }
    });
    action(r, ctx, "chat:read", |chat, call| async move {
        let (thread, cursor) = (call.arg_as(0)?, call.arg_as(1)?);
        Ok(chat.read(&thread, cursor).await.map(|page| json!({ "page": page })))
    });
    read(r, ctx, "chat:trust:check", |chat, call| async move { Ok(chat.folder_to_trust(call.arg_as(0)?).await) });
    read(r, ctx, "chat:models", |chat, call| async move {
        let provider: String = call.arg_as(0)?;
        let options: Option<ModelOptions> = call.arg_as(1)?;
        let ModelOptions { refresh, if_unknown, project_id } = options.unwrap_or_default();
        let Some(provider) = ProviderId::new(&provider) else { return Ok(ModelList::default()) };
        let project_model = project_id.and_then(|project| chat.model_of_project(&provider, &project));
        let list =
            if if_unknown && !refresh { chat.first_models(&provider).await } else { chat.models(&provider, refresh).await };
        Ok(ModelList { project_model, ..list })
    });
    read(r, ctx, "chat:limits", |chat, _| async move { Ok(chat.limits()) });
    read(r, ctx, "chat:diagnostics", |chat, call| async move {
        let thread = call.arg_as(0)?;
        Ok(chat.diagnostics(&thread).unwrap_or_default())
    });
    let weak = Arc::downgrade(ctx);
    r.send("chat:visible", move |call| {
        let ctx = weak.clone();
        async move {
            let Ok(thread) = call.arg_as::<Option<ThreadId>>(0) else { return };
            // Showing nothing is no reason to make the service.
            let chat = match &thread {
                Some(_) => chat_of(&ctx).await.ok(),
                None => ctx.upgrade().and_then(|c| chat_if_running(&c)),
            };
            if let Some(chat) = chat {
                let label = &call.caller.label;
                chat.set_visible(label, thread);
                let Some(ctx) = ctx.upgrade() else { return };
                let Some(window) = ctx.app().and_then(|app| app.get_webview_window(label)) else { return };
                ctx.chat_port.follow_focus(&chat, label, || has_focus(&window), |heard| window.on_window_event(heard));
            }
        }
    });
}

/// Whether the user works in `window` now.
#[cfg(windows)]
fn has_focus(window: &WebviewWindow) -> bool {
    // `is_focused` is false here while the keyboard is in the page, which is a window inside the window.
    // SAFETY: it takes and changes nothing.
    let in_front = unsafe { windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow() };
    window.hwnd().is_ok_and(|hwnd| hwnd == in_front)
}

#[cfg(not(windows))]
fn has_focus(window: &WebviewWindow) -> bool {
    window.is_focused().unwrap_or(false)
}

// ---- conductor and stop-all (10) ----

/// The conductor channels of this run; the first call reads the file.
pub fn channel_store(ctx: &AppContext) -> &ChannelStore {
    ctx.channels.get_or_init(|| {
        let store = ChannelStore::open(ChatDirs::in_data_dir(&ctx.data_dir).channels_json());
        tell_partly(ctx, store.damaged_copy());
        store
    })
}

fn register_conductor(r: &mut RouterBuilder, ctx: &Arc<AppContext>) {
    let weak = Arc::downgrade(ctx);
    read(r, ctx, "chat:channels:list", move |_, call| {
        let ctx = weak.clone();
        async move {
            let project: Option<String> = call.arg_as(0)?;
            Ok(with_channels(&ctx, move |ctx| Ok(channel_store(ctx).list(project.as_deref()))).await.unwrap_or_default())
        }
    });
    let weak = Arc::downgrade(ctx);
    action(r, ctx, "chat:channels:save", move |_, call| {
        let ctx = weak.clone();
        async move {
            let saved = with_channels(&ctx, move |ctx| save_channel(ctx, call.arg(0))).await;
            if let Some(conductor) = ctx.upgrade().and_then(|ctx| ctx.conductor.get().cloned()).filter(|_| saved.is_ok()) {
                // A member that was taken out does not start. Others may start in its place, which takes a while.
                tokio::spawn(async move { conductor.tasks_changed().await });
            }
            Ok(saved.map(|channel| json!({ "channel": channel })))
        }
    });
    let weak = Arc::downgrade(ctx);
    action(r, ctx, "chat:channels:remove", move |chat, call| {
        let ctx = weak.clone();
        async move {
            let id: String = call.arg_as(0)?;
            Ok(remove_channel(&ctx, &chat, id).await.map(empty))
        }
    });
    let weak = Arc::downgrade(ctx);
    action(r, ctx, "chat:channels:reroute", move |_, call| {
        let conductor = weak.upgrade().and_then(|ctx| ctx.conductor.get().cloned());
        async move {
            let (channel, request, members): (String, String, _) = (call.arg_as(0)?, call.arg_as(1)?, call.arg_as(2)?);
            let Some(conductor) = conductor else {
                return Ok(Err(ChatError::new(ChatErrorCode::Failed, "the conductor is not running")));
            };
            Ok(conductor.reroute(&channel, &request, members).await.map(empty))
        }
    });
    let weak = Arc::downgrade(ctx);
    action(r, ctx, "chat:channels:stopTask", move |_, call| {
        let conductor = weak.upgrade().and_then(|ctx| ctx.conductor.get().cloned());
        async move {
            let (channel, request, member): (String, String, String) = (call.arg_as(0)?, call.arg_as(1)?, call.arg_as(2)?);
            let Some(conductor) = conductor else {
                return Ok(Err(ChatError::new(ChatErrorCode::Failed, "the conductor is not running")));
            };
            Ok(conductor.stop_task(&channel, &request, &member).await.map(empty))
        }
    });
    let weak = Arc::downgrade(ctx);
    read(r, ctx, "chat:channels:requests", move |_, call| {
        let conductor = weak.upgrade().and_then(|ctx| ctx.conductor.get().cloned());
        async move {
            let channel: String = call.arg_as(0)?;
            let requests = conductor.map(|c| c.requests(&channel)).unwrap_or_default();
            Ok(requests.iter().map(request_view).collect::<Vec<Value>>())
        }
    });
    // Also with the switch off: agents start cells too.
    let weak = Arc::downgrade(ctx);
    r.invoke("chat:stopAll", move |_| {
        let ctx = weak.upgrade();
        async move {
            Ok(json!(match ctx {
                Some(ctx) => stop_all(&ctx).await,
                None => 0,
            }))
        }
    });
}

/// A request as the window shows it (`ConductorRequestView` in `src/shared/conductor.ts`).
fn request_view(r: &ConductorRequest) -> Value {
    json!({
        "id": r.id, "text": r.text, "routedTo": r.routed_to, "queued": r.queued, "tasks": r.tasks, "byLead": r.by_lead,
        "createdAt": r.created_at, "done": r.done, "held": r.held,
    })
}

/// Runs `f` on the blocking pool: it reads and writes files.
async fn with_channels<T: Send + 'static>(
    ctx: &Weak<AppContext>,
    f: impl FnOnce(&Arc<AppContext>) -> Result<T, ChatError> + Send + 'static,
) -> Result<T, ChatError> {
    let failed = |message: &str| ChatError::new(ChatErrorCode::Failed, message);
    let ctx = ctx.upgrade().ok_or_else(|| failed("the app is closing"))?;
    tokio::task::spawn_blocking(move || f(&ctx)).await.map_err(|_| failed("the channel store stopped"))?
}

/// Saves a channel whose project and agents exist. An agent whose file went while it was in the channel is no reason to refuse:
/// the others could not be changed any more.
fn save_channel(ctx: &Arc<AppContext>, channel: &Value) -> Result<ConductorChannel, ChatError> {
    let refused = |key: &str, params: &[(&str, &str)]| channel_refusal(ctx, key, params);
    let channel = normalize_channel(channel).ok_or_else(|| refused(INVALID_CHANNEL, &[]))?;
    let state = ctx.state.get();
    let mut projects = state.get("projects").and_then(Value::as_array).into_iter().flatten();
    if !projects.any(|p| p.get("id").and_then(Value::as_str) == Some(channel.project_id.as_str())) {
        return Err(refused(NO_PROJECT, &[]));
    }
    let catalog = ensure_catalog(ctx);
    let before = channel_store(ctx).get(&channel.id);
    let was_in =
        |agent: &String| before.as_ref().is_some_and(|c| c.lead_agent_ref == *agent || c.member_agent_refs.contains(agent));
    for agent in std::iter::once(&channel.lead_agent_ref).chain(&channel.member_agent_refs).filter(|agent| !was_in(agent)) {
        // The catalog lists the built-in agents of the enabled providers only; a channel may keep the others.
        if parse_agent_ref(agent).is_some_and(|(scope, ..)| scope == AgentScope::Builtin) {
            continue;
        }
        catalog.read_agent(agent).map_err(|e| match e.code {
            CatalogErrorCode::NotFound => refused(NO_NAMED_AGENT, &[("name", &name_of_agent(ctx, agent))]),
            _ => ChatError::new(ChatErrorCode::Failed, e.message),
        })?;
    }
    let lead = &channel.lead_agent_ref;
    let provider = lead.strip_prefix("builtin:").map(str::to_string);
    let provider = provider.or_else(|| Some(resolve_launch(ctx, lead, None).ok()?.provider.as_str().to_string()));
    if provider.is_some_and(|provider| !has_team_tools(&state, &provider)) {
        return Err(refused(CANNOT_LEAD, &[("name", &name_of_agent(ctx, lead))]));
    }
    channel_store(ctx).save(channel).map_err(|e| read_only_channels(ctx, e))
}

/// Why a change of a channel is refused, in the language of the app: the window shows it as it is.
fn channel_refusal(ctx: &AppContext, key: &str, params: &[(&str, &str)]) -> ChatError {
    ChatError::new(ChatErrorCode::Refused, translate(&crate::lifecycle::language(ctx), key, params))
}

/// An error of the store, which refuses only when its file must stay as it is.
fn read_only_channels(ctx: &AppContext, error: ChatError) -> ChatError {
    if error.code == ChatErrorCode::Refused { channel_refusal(ctx, CHANNELS_READ_ONLY, &[]) } else { error }
}

/// Removes a channel and archives its threads. When a thread could not be archived, another call finishes the rest.
async fn remove_channel(ctx: &Weak<AppContext>, chat: &ChatService, id: String) -> Result<(), ChatError> {
    let threads = chat.list(&ThreadFilter::default()).into_iter().filter(|t| t.channel_id.as_deref() == Some(id.as_str()));
    let threads: Vec<ChatThread> = threads.collect();
    // An agent that starts or waits for an answer is in the middle of its work too.
    let works = |t: &ChatThread| !matches!(t.status, ThreadStatus::Idle | ThreadStatus::Stopped | ThreadStatus::Error);
    if threads.iter().any(works) {
        return Err(ChatError::new(ChatErrorCode::Busy, "an agent of the channel is working"));
    }
    let channel = id.clone();
    with_channels(ctx, move |ctx| channel_store(ctx).remove(&id).map_err(|e| read_only_channels(ctx, e))).await?;
    if let Some(ctx) = ctx.upgrade() {
        crate::catalog_wiring::forget_prefs(&ctx, &format!("channel:{channel}"));
    }
    if let Some(conductor) = ctx.upgrade().and_then(|ctx| ctx.conductor.get().cloned()) {
        conductor.forget_channel(&channel).await;
    }
    for thread in threads {
        chat.archive(&thread.id, true).await?;
    }
    Ok(())
}

#[cfg(test)]
#[path = "chat_tests.rs"]
mod tests;
