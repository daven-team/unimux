//! The chat wire (contract 4.5, 5.3): events of every thread go to every attached window, at most one
//! `ChatWireBatch` per window per `WIRE_WINDOW`.
//!
//! Rules: a window gets the streaming deltas (`textDelta`, `reasoningDelta`, `itemDelta`) of its visible thread only;
//! items, statuses and every other event go to all windows. Adjacent `textDelta` / `reasoningDelta` of one item in a
//! batch are concatenated and the latest status of a thread wins. One flush task runs while something is queued: it
//! posts after `WIRE_WINDOW`, sleeps a full window after every post and ends on the first tick that leaves nothing
//! queued, so no timer runs at idle and a sink never gets two posts within `WIRE_WINDOW`. Catch-up events given to
//! `set_visible` go into that window's next batch, before every other thread and before everything queued later.
//!
//! Batches of all windows take their `seq` from one count, so `cut` can name one point in the stream for every window:
//! what was queued before it leaves with a `seq` up to the answer, what comes later with a higher one. A window's half
//! full batch is sealed for that and leaves on the next tick, the newer events one tick later.

use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Weak};
use std::time::Duration;

use parking_lot::Mutex;
use tokio::time::Instant;

use crate::event::ThreadEvent;
use crate::footprint::serialized;
use crate::ids::ThreadId;
use crate::thread::{ChatWireBatch, ThreadStatus, WireThread};

/// The coalescing window: at most one post per window per 16 ms.
pub const WIRE_WINDOW: Duration = Duration::from_millis(16);

/// One window's end of the `chat` port.
pub trait WireSink: Send + Sync {
    fn post(&self, batch: &ChatWireBatch);
}

struct Window {
    /// `None` while `set_visible` came before the window's port was attached.
    sink: Option<Arc<dyn WireSink>>,
    visible: Option<ThreadId>,
    /// Batches closed by `cut`, oldest first; one leaves per tick, before `pending`.
    sealed: VecDeque<ChatWireBatch>,
    /// Threads in order of their first event in this batch.
    pending: Vec<WireThread>,
}

impl Window {
    fn new(sink: Option<Arc<dyn WireSink>>) -> Window {
        Window { sink, visible: None, sealed: VecDeque::new(), pending: Vec::new() }
    }

    fn has_work(&self) -> bool {
        self.sink.is_some() && !(self.sealed.is_empty() && self.pending.is_empty())
    }

    fn entry(&mut self, thread: &ThreadId) -> &mut WireThread {
        let index = match self.pending.iter().position(|w| &w.thread_id == thread) {
            Some(index) => index,
            None => {
                self.pending.push(WireThread { thread_id: thread.clone(), events: Vec::new(), status: None });
                self.pending.len() - 1
            }
        };
        &mut self.pending[index]
    }

    /// Queues one event (and status); `false` when nothing was queued (a delta of a thread this window does not show).
    fn queue(&mut self, thread: &ThreadId, event: Option<&ThreadEvent>, status: Option<ThreadStatus>) -> bool {
        if self.sink.is_none() {
            return false;
        }
        let event = event.filter(|e| !e.is_delta() || self.visible.as_ref() == Some(thread));
        if event.is_none() && status.is_none() {
            return false;
        }
        let entry = self.entry(thread);
        if let Some(event) = event {
            append(&mut entry.events, event.clone());
        }
        if status.is_some() {
            entry.status = status;
        }
        true
    }

    /// The next batch to post; `seq` is for the one still open.
    fn take_batch(&mut self, seq: u64) -> Option<(Arc<dyn WireSink>, ChatWireBatch)> {
        let sink = self.sink.clone()?;
        let batch = match self.sealed.pop_front() {
            Some(batch) => batch,
            None if self.pending.is_empty() => return None,
            None => ChatWireBatch { seq, threads: std::mem::take(&mut self.pending) },
        };
        Some((sink, batch))
    }
}

/// Drops the queued deltas of every thread but `keep`, and the threads left with nothing to send.
fn drop_deltas(threads: &mut Vec<WireThread>, keep: Option<&ThreadId>) {
    threads.retain_mut(|w| {
        if keep != Some(&w.thread_id) {
            w.events.retain(|e| !e.is_delta());
        }
        !w.events.is_empty() || w.status.is_some()
    });
}

/// Appends `event`, concatenating it onto a preceding text or reasoning delta of the same item.
fn append(events: &mut Vec<ThreadEvent>, event: ThreadEvent) {
    match (events.last_mut(), event) {
        (Some(ThreadEvent::TextDelta { item_id: last_item, text: last_text }), ThreadEvent::TextDelta { item_id, text })
        | (
            Some(ThreadEvent::ReasoningDelta { item_id: last_item, text: last_text }),
            ThreadEvent::ReasoningDelta { item_id, text },
        ) if *last_item == item_id => last_text.push_str(&text),
        (_, event) => events.push(event),
    }
}

#[derive(Default)]
struct Inner {
    windows: HashMap<String, Window>,
    /// The `seq` of the newest batch of any window.
    last_seq: u64,
    timer: bool,
}

impl Inner {
    fn has_work(&self) -> bool {
        self.windows.values().any(Window::has_work)
    }
}

/// Coalesces thread events per window (at most one post per window per 16 ms).
pub struct Coalescer {
    me: Weak<Coalescer>,
    inner: Mutex<Inner>,
}

impl Coalescer {
    #[allow(clippy::new_ret_no_self)]
    pub fn new() -> Arc<Coalescer> {
        Arc::new_cyclic(|me| Coalescer { me: me.clone(), inner: Mutex::new(Inner::default()) })
    }

    /// Attaches the port of window `label`. A window that was attached before (a reload) gets the new sink, shows no
    /// thread until its next `set_visible` and loses what was queued for the old page.
    pub fn attach(&self, label: &str, sink: Arc<dyn WireSink>) {
        let mut inner = self.inner.lock();
        match inner.windows.get_mut(label) {
            Some(window) if window.sink.is_none() => window.sink = Some(sink),
            _ => {
                inner.windows.insert(label.to_string(), Window::new(Some(sink)));
            }
        }
        self.ensure_timer(&mut inner);
    }

    /// Forgets window `label` and whatever was queued for it.
    pub fn detach(&self, label: &str) {
        self.inner.lock().windows.remove(label);
    }

    /// Sets the thread window `label` shows; `catch_up` (the open streaming text of that thread) goes behind what is
    /// queued for the thread already and before everything newer. Queued deltas of every other thread are dropped, and so
    /// are those of `thread` when a catch-up is given, because the catch-up already holds their text.
    pub fn set_visible(&self, label: &str, thread: Option<ThreadId>, catch_up: Vec<ThreadEvent>) {
        let mut inner = self.inner.lock();
        let window = inner.windows.entry(label.to_string()).or_insert_with(|| Window::new(None));
        let keep = thread.as_ref().filter(|_| catch_up.is_empty());
        drop_deltas(&mut window.pending, keep);
        window.sealed.retain_mut(|batch| {
            drop_deltas(&mut batch.threads, keep);
            !batch.threads.is_empty()
        });
        window.visible = thread.clone();
        if let Some(thread) = thread.filter(|_| !catch_up.is_empty()) {
            let mut first = match window.pending.iter().position(|w| w.thread_id == thread) {
                Some(index) => window.pending.remove(index),
                None => WireThread { thread_id: thread, events: Vec::new(), status: None },
            };
            for event in catch_up {
                append(&mut first.events, event);
            }
            window.pending.insert(0, first);
        }
        self.ensure_timer(&mut inner);
    }

    /// Queues an event of `thread` (and its new status) for every window.
    pub fn push(&self, thread: &ThreadId, event: ThreadEvent, status: Option<ThreadStatus>) {
        self.queue(thread, Some(&event), status);
    }

    /// Queues a status change of `thread` for every window.
    pub fn push_status(&self, thread: &ThreadId, status: ThreadStatus) {
        self.queue(thread, None, Some(status));
    }

    /// The point in the stream reached now: everything queued so far, in every window, leaves in batches with a `seq` up to
    /// the answer, everything later in batches with a higher one.
    pub fn cut(&self) -> u64 {
        let mut inner = self.inner.lock();
        let seq = inner.last_seq + 1;
        let mut sealed = false;
        for window in inner.windows.values_mut().filter(|w| !w.pending.is_empty()) {
            window.sealed.push_back(ChatWireBatch { seq, threads: std::mem::take(&mut window.pending) });
            sealed = true;
        }
        if sealed {
            inner.last_seq = seq;
        }
        inner.last_seq
    }

    /// The serialized length of what waits for `thread`, in every window.
    pub fn pending_bytes(&self, thread: &ThreadId) -> usize {
        let inner = self.inner.lock();
        let waiting = inner.windows.values().flat_map(|w| w.sealed.iter().flat_map(|b| &b.threads).chain(&w.pending));
        waiting.filter(|w| &w.thread_id == thread).map(serialized).sum()
    }

    /// Whether the flush task is running (test hook).
    pub fn timer_running(&self) -> bool {
        self.inner.lock().timer
    }

    fn queue(&self, thread: &ThreadId, event: Option<&ThreadEvent>, status: Option<ThreadStatus>) {
        let mut inner = self.inner.lock();
        let mut queued = false;
        for window in inner.windows.values_mut() {
            queued |= window.queue(thread, event, status);
        }
        if queued {
            self.ensure_timer(&mut inner);
        }
    }

    /// Starts the flush task when something is queued and none runs. Must run inside a tokio runtime.
    fn ensure_timer(&self, inner: &mut Inner) {
        if inner.timer || !inner.has_work() {
            return;
        }
        inner.timer = true;
        // The first deadline is taken now, not when the task first runs, so a window never waits longer than one tick.
        let first = Instant::now() + WIRE_WINDOW;
        tokio::spawn(flush_loop(self.me.clone(), first));
    }

    /// Takes one batch per window with something queued.
    fn take_batches(&self) -> Vec<(Arc<dyn WireSink>, ChatWireBatch)> {
        let mut inner = self.inner.lock();
        let seq = inner.last_seq + 1;
        let batches: Vec<_> = inner.windows.values_mut().filter_map(|w| w.take_batch(seq)).collect();
        if batches.iter().any(|(_, batch)| batch.seq == seq) {
            inner.last_seq = seq;
        }
        batches
    }

    /// Ends the flush task when nothing is queued (`true`), atomically with `queue` starting a new one.
    fn finish_tick(&self) -> bool {
        let mut inner = self.inner.lock();
        if inner.has_work() {
            return false;
        }
        inner.timer = false;
        true
    }
}

async fn flush_loop(me: Weak<Coalescer>, first: Instant) {
    let mut deadline = first;
    loop {
        tokio::time::sleep_until(deadline).await;
        let Some(coalescer) = me.upgrade() else {
            return;
        };
        // Posted outside the lock: a sink may call back into the coalescer.
        for (sink, batch) in coalescer.take_batches() {
            sink.post(&batch);
        }
        if coalescer.finish_tick() {
            return;
        }
        // A full window after the post, so a late tick never lets two posts follow each other closely.
        deadline = Instant::now() + WIRE_WINDOW;
    }
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use parking_lot::Mutex;

    use super::*;
    use crate::event::{ChatItem, ItemBody, ThreadEvent};
    use crate::ids::{ItemId, ThreadId, TurnId};
    use crate::thread::{ChatWireBatch, ThreadStatus};

    /// Records every batch posted to it.
    struct Rec(Mutex<Vec<ChatWireBatch>>);

    impl Rec {
        fn new() -> Arc<Rec> {
            Arc::new(Rec(Mutex::new(Vec::new())))
        }

        fn len(&self) -> usize {
            self.0.lock().len()
        }

        fn batch(&self, i: usize) -> ChatWireBatch {
            self.0.lock()[i].clone()
        }
    }

    impl WireSink for Rec {
        fn post(&self, batch: &ChatWireBatch) {
            self.0.lock().push(batch.clone());
        }
    }

    fn item_of(t: &ThreadId) -> ItemId {
        ItemId::of(&TurnId::of(t, 1), 1)
    }

    fn delta(t: &ThreadId, text: &str) -> ThreadEvent {
        ThreadEvent::TextDelta { item_id: item_of(t), text: text.to_string() }
    }

    fn completed_message(t: &ThreadId, text: &str) -> ThreadEvent {
        ThreadEvent::ItemCompleted {
            item: ChatItem {
                id: item_of(t),
                turn_id: TurnId::of(t, 1),
                started_at: 1,
                ended_at: Some(2),
                body: ItemBody::AgentMessage { text: text.to_string(), media: Vec::new() },
            },
        }
    }

    /// A coalescer with window `label` attached and showing a fresh thread.
    fn setup_visible(label: &str) -> (Arc<Coalescer>, Arc<Rec>, ThreadId) {
        let c = Coalescer::new();
        let rec = Rec::new();
        c.attach(label, rec.clone());
        let t = ThreadId::new();
        c.set_visible(label, Some(t.clone()), vec![]);
        (c, rec, t)
    }

    /// Lets one wire window pass and the flush task run.
    async fn settle() {
        tokio::time::advance(WIRE_WINDOW).await;
        for _ in 0..3 {
            tokio::task::yield_now().await;
        }
    }

    #[tokio::test(start_paused = true)]
    async fn at_most_one_post_per_window_per_16ms() {
        let (c, rec, t) = setup_visible("main");
        for _ in 0..100 {
            c.push(&t, delta(&t, "a"), None);
        }
        tokio::time::advance(Duration::from_millis(16)).await;
        tokio::task::yield_now().await;
        assert_eq!(rec.len(), 1);
        assert_eq!(rec.batch(0).threads[0].events, vec![delta(&t, &"a".repeat(100))]);
        c.push(&t, delta(&t, "b"), Some(ThreadStatus::Working));
        tokio::time::advance(Duration::from_millis(5)).await;
        assert_eq!(rec.len(), 1);
        tokio::time::advance(Duration::from_millis(11)).await;
        tokio::task::yield_now().await;
        assert_eq!((rec.len(), rec.batch(1).seq, rec.batch(1).threads[0].status), (2, 2, Some(ThreadStatus::Working)));
    }

    #[tokio::test(start_paused = true)]
    async fn hidden_thread_deltas_are_dropped_but_items_arrive() {
        let (c, rec, _visible) = setup_visible("main");
        let hidden = ThreadId::new();
        c.push(&hidden, delta(&hidden, "x"), None);
        c.push(&hidden, completed_message(&hidden, "done"), None);
        settle().await;
        assert_eq!(rec.batch(0).threads[0].events, vec![completed_message(&hidden, "done")]);
    }

    #[tokio::test(start_paused = true)]
    async fn catch_up_is_sent_first_when_a_thread_becomes_visible() {
        let (c, rec, _) = setup_visible("main");
        let t = ThreadId::new();
        c.set_visible("main", Some(t.clone()), vec![delta(&t, "so far")]);
        c.push(&t, delta(&t, " more"), None);
        settle().await;
        assert_eq!(rec.batch(0).threads[0].events, vec![delta(&t, "so far more")]);
    }

    #[tokio::test(start_paused = true)]
    async fn repeated_catch_up_within_one_window_is_sent_once() {
        let (c, rec, _) = setup_visible("main");
        let t = ThreadId::new();
        c.set_visible("main", Some(t.clone()), vec![delta(&t, "so far")]);
        c.set_visible("main", Some(t.clone()), vec![delta(&t, "so far")]);
        settle().await;
        assert_eq!(rec.len(), 1);
        assert_eq!(rec.batch(0).threads.len(), 1);
        assert_eq!(rec.batch(0).threads[0].events, vec![delta(&t, "so far")]);
    }

    #[tokio::test(start_paused = true)]
    async fn a_catch_up_goes_behind_the_items_already_queued() {
        let (c, rec, _) = setup_visible("main");
        let t = ThreadId::new();
        c.push(&t, completed_message(&t, "queued"), None);
        c.set_visible("main", Some(t.clone()), vec![delta(&t, "so far")]);
        settle().await;
        assert_eq!(rec.batch(0).threads[0].events, vec![completed_message(&t, "queued"), delta(&t, "so far")]);
    }

    #[tokio::test(start_paused = true)]
    async fn a_cut_separates_what_was_queued_from_what_comes_later() {
        let (c, rec, t) = setup_visible("main");
        let late = Rec::new();
        assert_eq!(c.cut(), 0, "nothing was queued yet");
        c.push(&t, delta(&t, "a"), None);
        let cut = c.cut();
        assert_eq!((cut, c.cut()), (1, 1), "a cut with nothing new names the same point");
        c.attach("late", late.clone());
        c.push(&t, completed_message(&t, "ab"), None);
        settle().await;
        assert_eq!((rec.len(), rec.batch(0).seq), (1, cut), "still one post per tick");
        assert_eq!(rec.batch(0).threads[0].events, vec![delta(&t, "a")]);
        settle().await;
        assert_eq!(rec.batch(1).threads[0].events, vec![completed_message(&t, "ab")]);
        assert!(rec.batch(1).seq > cut && late.batch(0).seq > cut);
        assert!(!c.timer_running());
    }

    #[tokio::test(start_paused = true)]
    async fn queued_deltas_of_a_thread_are_dropped_when_it_is_hidden() {
        let (c, rec, a) = setup_visible("main");
        c.push(&a, delta(&a, "old"), Some(ThreadStatus::Working));
        let b = ThreadId::new();
        c.set_visible("main", Some(b.clone()), vec![]);
        c.push(&b, delta(&b, "new"), None);
        settle().await;
        assert_eq!(rec.len(), 1);
        let batch = rec.batch(0);
        let of_a = batch.threads.iter().find(|w| w.thread_id == a).expect("status of a");
        assert_eq!((of_a.events.len(), of_a.status), (0, Some(ThreadStatus::Working)));
        let of_b = batch.threads.iter().find(|w| w.thread_id == b).expect("delta of b");
        assert_eq!(of_b.events, vec![delta(&b, "new")]);
    }

    #[tokio::test(start_paused = true)]
    async fn reattach_replaces_sink_and_other_windows_keep_receiving() {
        let (c, main_rec, t) = setup_visible("main");
        let (old, new, other) = (Rec::new(), Rec::new(), Rec::new());
        c.attach("detached-1", old.clone());
        c.attach("detached-2", other.clone());
        c.attach("detached-1", new.clone());
        c.push(&t, completed_message(&t, "x"), None);
        settle().await;
        assert_eq!((old.len(), new.len(), other.len(), main_rec.len()), (0, 1, 1, 1));
        assert_eq!(new.batch(0).seq, 1);
    }

    #[tokio::test(start_paused = true)]
    async fn no_timer_runs_when_idle() {
        let (c, _rec, t) = setup_visible("main");
        assert!(!c.timer_running());
        c.push(&t, delta(&t, "a"), None);
        assert!(c.timer_running());
        tokio::time::advance(Duration::from_millis(100)).await;
        tokio::task::yield_now().await;
        assert!(!c.timer_running());
    }
}
