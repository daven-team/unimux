//! Commands of the `chat` domain (chat:*): owned by plan 05 (agent backend); plans 06 and 10 implement the channels marked for them.
//!
//! AG-1.11: the channels of the backend over [`ChatService`], the `chat:threads` and `chat:limits` events and the owner of
//! the `chat` port (`mc:chat-port`). The service is made by the first call that needs it and only with the `agentMode`
//! switch on; with it off the reads answer an empty value, everything else a `refused` result, and nothing is started. The
//! streaming goes over the port, never over events.

use std::collections::HashMap;
use std::future::Future;
use std::sync::{Arc, Weak};
use std::time::Duration;

use parking_lot::Mutex;
use serde::Serialize;
use serde_json::{Value, json};
use unimux_chat::{ChatError, ChatErrorCode, ChatService, ChatThread, ChatWireBatch, ThreadFilter, ThreadId, WireSink};
use unimux_core::features::FeatureId;
use unimux_ipc::{Call, IpcError, PortOwner, PortSink, RouterBuilder, Scope};
use unimux_providers::ProviderId;

use crate::chat_wiring::{chat_if_running, ensure_chat};
use crate::context::AppContext;

/// `chat:threads` leaves at most once per this long.
const THREADS_EVERY: Duration = Duration::from_millis(100);

// ---- the chat port ----

/// One window's end of the `chat` port: every batch is one JSON message.
struct PortWire(Arc<dyn PortSink>);

impl WireSink for PortWire {
    fn post(&self, batch: &ChatWireBatch) {
        if let Ok(message) = serde_json::to_value(batch) {
            self.0.post_json(&message);
        }
    }
}

#[derive(Default)]
struct PortState {
    sinks: HashMap<String, Arc<dyn PortSink>>,
    chat: Option<Arc<ChatService>>,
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
            chat.attach_window(label, Arc::new(PortWire(sink.clone())));
        }
        state.chat = Some(chat.clone());
    }
}

impl PortOwner for ChatPort {
    fn attach(&self, label: &str, sink: Arc<dyn PortSink>) {
        let mut state = self.0.lock();
        state.sinks.insert(label.to_string(), sink.clone());
        if let Some(chat) = &state.chat {
            chat.attach_window(label, Arc::new(PortWire(sink)));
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
    ctx.chat_port.connect(chat);
}

// ---- channels ----

/// The chat service, made now when nothing made it yet (off the async workers: it reads the thread index). An error while
/// the `agentMode` switch is off.
async fn chat_of(ctx: &Weak<AppContext>) -> Result<Arc<ChatService>, ChatError> {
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
fn chat_result(result: Result<Value, ChatError>) -> Value {
    match result {
        Ok(mut value) => {
            value["ok"] = json!(true);
            value
        }
        Err(e) => json!({ "ok": false, "code": e.code, "message": e.message }),
    }
}

fn empty(_: ()) -> Value {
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
fn read<T, F, Fut>(r: &mut RouterBuilder, ctx: &Arc<AppContext>, channel: &str, run: F)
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
    register_threads(r, ctx);
    register_turns(r, ctx);
    register_reads(r, ctx);
}

/// The threads themselves: start, branch, close, model, permission, title, archive.
fn register_threads(r: &mut RouterBuilder, ctx: &Arc<AppContext>) {
    action(r, ctx, "chat:start", |chat, call| async move {
        let request = call.arg_as(0)?;
        Ok(chat.start(request).await.map(|thread| json!({ "thread": thread })))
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
        let (thread, model) = (call.arg_as(0)?, call.arg_as(1)?);
        Ok(chat.set_model(&thread, model).await.map(empty))
    });
    action(r, ctx, "chat:setPermission", |chat, call| async move {
        let (thread, level) = (call.arg_as(0)?, call.arg_as(1)?);
        Ok(chat.set_permission(&thread, level).await.map(empty))
    });
    action(r, ctx, "chat:rename", |chat, call| async move {
        let (thread, title) = (call.arg_as(0)?, call.arg_as(1)?);
        Ok(chat.rename(&thread, title).await.map(empty))
    });
    action(r, ctx, "chat:archive", |chat, call| async move {
        let (thread, archived) = (call.arg_as(0)?, call.arg_as(1)?);
        Ok(chat.archive(&thread, archived).await.map(empty))
    });
}

/// The turns: messages, the queue, interrupt, approvals.
fn register_turns(r: &mut RouterBuilder, ctx: &Arc<AppContext>) {
    action(r, ctx, "chat:send", |chat, call| async move {
        let (thread, input, mode) = (call.arg_as(0)?, call.arg_as(1)?, call.arg_as(2)?);
        Ok(chat.send(&thread, input, mode).await.map(empty))
    });
    action(r, ctx, "chat:queue", |chat, call| async move {
        let (thread, items) = (call.arg_as(0)?, call.arg_as(1)?);
        Ok(chat.set_queue(&thread, items).await.map(empty))
    });
    action(r, ctx, "chat:interrupt", |chat, call| async move {
        let thread = call.arg_as(0)?;
        Ok(chat.interrupt(&thread).await.map(empty))
    });
    action(r, ctx, "chat:respond", |chat, call| async move {
        let (request, decision) = (call.arg_as(0)?, call.arg_as(1)?);
        Ok(chat.respond(&request, decision).await.map(empty))
    });
}

/// What the UI reads, and the thread a window shows.
fn register_reads(r: &mut RouterBuilder, ctx: &Arc<AppContext>) {
    read(r, ctx, "chat:list", |chat, call| async move {
        let filter: Option<ThreadFilter> = call.arg_as(0)?;
        Ok(chat.list(&filter.unwrap_or_default()))
    });
    action(r, ctx, "chat:read", |chat, call| async move {
        let (thread, cursor) = (call.arg_as(0)?, call.arg_as(1)?);
        Ok(chat.read(&thread, cursor).await.map(|page| json!({ "page": page })))
    });
    read(r, ctx, "chat:models", |chat, call| async move {
        let provider: String = call.arg_as(0)?;
        Ok(match ProviderId::new(&provider) {
            Some(provider) => chat.models(&provider).await,
            None => Vec::new(),
        })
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
                chat.set_visible(&call.caller.label, thread);
            }
        }
    });
}

#[cfg(test)]
#[path = "chat_tests.rs"]
mod tests;
