//! The seams automation works through: who started a thread on its own ([`AutomationOrigin`]), a say in where the user's
//! messages to a channel go ([`SendInterceptor`]) and what happens in the threads ([`ThreadObserver`]).
use futures::future::BoxFuture;
use serde::{Deserialize, Serialize};

use crate::adapter::UserInput;
use crate::doing::Doing;
use crate::event::{TurnOrigin, TurnStatus};
use crate::ids::{ThreadId, TurnId};
use crate::thread::ChatThread;

/// The automation that started a thread; the TS mirror is in `src/shared/orchestration.ts`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum AutomationOrigin {
    Routine { routine_id: String, run_id: String },
    Workflow { run_id: String, step_id: String },
    Conductor { channel_id: String },
}

/// What becomes of a message of the user.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SendDecision {
    /// It goes to the agent of the thread.
    Continue,
    /// It went elsewhere: the thread only shows it, no turn starts.
    Handled,
}

/// What became of a message `ChatService::withdraw` asked about.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Withdrawal {
    /// A turn runs or starts, of this message or before it: the queue is as it was.
    Busy,
    /// No turn answers it: the thread does nothing on its own and the message is no longer queued.
    Gone {
        /// Why the session of the thread did not start or stopped, when the user has to do something about it.
        reason: Option<String>,
    },
}

/// Takes over a message that waited in the queue of a thread. The call must not block and keeps the order: of two messages the
/// one called first goes first. The future does the rest.
pub type HandOut = Box<dyn FnOnce() -> BoxFuture<'static, ()> + Send>;

/// Asked about every message the user sends to a thread of a channel, before the thread gets it.
pub trait SendInterceptor: Send + Sync {
    /// The thread shows and saves nothing of the message before the answer, so it must not wait for anything.
    fn intercept(&self, thread: &ChatThread, input: &UserInput) -> BoxFuture<'static, SendDecision>;
    /// What there is to do before the agent of the thread starts for a message of the user. It is a part of the start: the
    /// thread has the message by then, shows that it starts and can be stopped, which drops the future. An agent whose session
    /// lives does not wait for it.
    fn prepare(&self, _thread: &ChatThread) -> Option<BoxFuture<'static, ()>> {
        None
    }
    /// The thread shows a message that was [`SendDecision::Handled`]; the send is done when this is. What comes of the message
    /// happens here, so that it shows after the message.
    fn handled(&self, _thread: &ChatThread, _input: &UserInput) -> BoxFuture<'static, ()> {
        Box::pin(async {})
    }
    /// A message that was [`SendDecision::Handled`] does not go anywhere after all: its archived thread did not come back, or
    /// the user stopped the wait for it.
    fn refused(&self, _thread: &ChatThread, _input: &UserInput) {}
    /// Asked about a message of the user that waited in the queue of the thread, when it goes out: what there is to do when it
    /// is for others, by now. The thread shows the message first. `None`: its own agent gets it. Asked on the task of the
    /// thread, so an implementation must not block and must not ask the thread anything.
    fn hand_out(&self, _thread: &ChatThread, _input: &UserInput) -> Option<HandOut> {
        None
    }
    /// Whether a turn may still begin with `text`, which may have waited since the thread took it, also through a restart. A
    /// message that may not is gone. Asked on the task of the thread, so an implementation must not block.
    fn may_begin(&self, _thread: &ThreadId, _origin: TurnOrigin, _text: &str) -> bool {
        true
    }
}

/// A turn that ended.
#[derive(Debug, Clone, PartialEq)]
pub struct TurnEnd {
    /// The thread as the index has it after the turn.
    pub thread: ChatThread,
    pub turn_id: TurnId,
    pub origin: TurnOrigin,
    pub status: TurnStatus,
    /// The last message of the agent in the turn.
    pub last_text: Option<String>,
    /// The turn has something for the user: a message, a file it handed over, a question, or an answer it still waits for.
    pub has_word: bool,
}

/// Hears what happens in every thread. Called on the task of the thread, so an implementation must not block.
pub trait ThreadObserver: Send + Sync {
    /// A turn begins with the message `text`, which is empty when the provider began the turn on its own.
    fn turn_started(&self, _thread: &ThreadId, _origin: TurnOrigin, _text: &str) {}
    /// Said right before [`ThreadObserver::turn_started`]: unimux itself sends the message of this turn (the word to go on after a
    /// limit or with another account), or a message whose sender nobody knows any more. Its origin does not say so.
    fn begins_alone(&self, _thread: &ThreadId) {}
    /// The user sent a message, or one that waited: said at once, and its turn may begin much later. Not on the task of the thread.
    fn user_wrote(&self, _thread: &ThreadId) {}
    /// The user said `text` into the running turn.
    fn message_joined(&self, _thread: &ThreadId, _text: &str) {}
    /// The log of the thread holds everything of the turn.
    fn turn_ended(&self, end: &TurnEnd);
    /// Somebody stops the thread. Told before its provider is asked, which may take its time; not on the task of the thread.
    fn stop_ordered(&self, _thread: &ThreadId) {}
    /// The status or `needs_you` of the thread changed.
    fn status_changed(&self, _thread: &ChatThread) {}
    /// [`crate::ChatService::doing`] answers something else for the thread: at every step of a turn, so whoever shows it takes its
    /// time.
    fn doing_changed(&self, _thread: &ThreadId, _doing: Option<Doing>) {}
}

#[cfg(test)]
mod tests {
    use std::collections::{BTreeMap, HashSet};
    use std::sync::Arc;
    use std::time::Duration;

    use futures::FutureExt;
    use parking_lot::Mutex;

    use super::*;
    use crate::adapter::{AdapterCaps, SendMode};
    use crate::event::{ApprovalQuestion, FailKind, NoticeLevel, ThreadEvent};
    use crate::store::item_said;
    use crate::testing::{Harness, ScriptStep, agent_message_local, command_request, harness, input, pid, text_delta_local};
    use crate::thread::{StartThreadRequest, ThreadStatus};

    /// Answers every message the same way and keeps what it was asked about.
    struct Always(SendDecision, Mutex<Vec<String>>);

    /// Takes every message and writes a notice about it.
    struct Forwards(std::sync::Weak<crate::service::ChatService>);

    impl SendInterceptor for Forwards {
        fn intercept(&self, _thread: &ChatThread, _input: &UserInput) -> BoxFuture<'static, SendDecision> {
            async { SendDecision::Handled }.boxed()
        }

        fn handled(&self, thread: &ChatThread, input: &UserInput) -> BoxFuture<'static, ()> {
            let params = BTreeMap::from([("text".to_string(), input.text.clone())]);
            self.0.upgrade().unwrap().post_notice(&thread.id, NoticeLevel::Info, "forwarded", params);
            async {}.boxed()
        }
    }

    impl Always {
        fn new(decision: SendDecision) -> Arc<Always> {
            Arc::new(Always(decision, Mutex::default()))
        }

        fn asked(&self) -> Vec<String> {
            self.1.lock().clone()
        }
    }

    impl SendInterceptor for Always {
        fn intercept(&self, _thread: &ChatThread, input: &UserInput) -> BoxFuture<'static, SendDecision> {
            self.1.lock().push(input.text.clone());
            let decision = self.0;
            async move { decision }.boxed()
        }
    }

    #[derive(Default)]
    struct Recorder {
        starts: Mutex<Vec<(TurnOrigin, String)>>,
        /// How many turns had begun when it was said that the next one begins alone, or that the thread is stopped.
        alone: Mutex<Vec<usize>>,
        stops: Mutex<Vec<ThreadId>>,
        /// How many turns had begun when the user wrote.
        wrote: Mutex<Vec<usize>>,
        joins: Mutex<Vec<String>>,
        ends: Mutex<Vec<TurnEnd>>,
        statuses: Mutex<Vec<ThreadStatus>>,
    }

    impl ThreadObserver for Recorder {
        fn turn_started(&self, _thread: &ThreadId, origin: TurnOrigin, text: &str) {
            self.starts.lock().push((origin, text.to_string()));
        }

        fn begins_alone(&self, _thread: &ThreadId) {
            self.alone.lock().push(self.starts.lock().len());
        }

        fn user_wrote(&self, _thread: &ThreadId) {
            self.wrote.lock().push(self.starts.lock().len());
        }

        fn stop_ordered(&self, thread: &ThreadId) {
            self.stops.lock().push(thread.clone());
        }

        fn message_joined(&self, _thread: &ThreadId, text: &str) {
            self.joins.lock().push(text.to_string());
        }

        fn turn_ended(&self, end: &TurnEnd) {
            self.ends.lock().push(end.clone());
        }

        fn status_changed(&self, thread: &ChatThread) {
            self.statuses.lock().push(thread.status);
        }
    }

    impl Recorder {
        /// The origin, the status and the last text of every turn that ended.
        fn ends(&self) -> Vec<(TurnOrigin, TurnStatus, Option<String>)> {
            self.ends.lock().iter().map(|e| (e.origin, e.status.clone(), e.last_text.clone())).collect()
        }
    }

    fn channel_request() -> StartThreadRequest {
        StartThreadRequest {
            project_id: "p1".into(),
            provider: Some(pid("claude")),
            channel_id: Some("c1".into()),
            ..Default::default()
        }
    }

    async fn channel_thread(h: &Harness) -> ChatThread {
        h.svc.start(channel_request()).await.unwrap()
    }

    async fn log_of(h: &Harness, thread: &ThreadId) -> Vec<ThreadEvent> {
        h.svc.read(thread, None).await.unwrap().events.into_iter().map(|e| e.event).collect()
    }

    fn user_texts(events: &[ThreadEvent]) -> Vec<&str> {
        fn text(e: &ThreadEvent) -> Option<&str> {
            match e {
                ThreadEvent::UserMessage { text, .. } => Some(text.as_str()),
                _ => None,
            }
        }
        events.iter().filter_map(text).collect()
    }

    fn origins(events: &[ThreadEvent]) -> Vec<TurnOrigin> {
        let origin = |e: &ThreadEvent| match e {
            ThreadEvent::TurnStarted { origin, .. } => Some(*origin),
            _ => None,
        };
        events.iter().filter_map(origin).collect()
    }

    #[test]
    fn automation_origin_json_names() {
        let o = AutomationOrigin::Routine { routine_id: "r".into(), run_id: "u".into() };
        assert_eq!(serde_json::to_value(&o).unwrap(), serde_json::json!({"kind":"routine","routineId":"r","runId":"u"}));
        let w: AutomationOrigin =
            serde_json::from_value(serde_json::json!({"kind":"workflow","runId":"a","stepId":"b"})).unwrap();
        assert_eq!(w, AutomationOrigin::Workflow { run_id: "a".into(), step_id: "b".into() });
        let c = AutomationOrigin::Conductor { channel_id: "c".into() };
        assert_eq!(serde_json::to_value(&c).unwrap(), serde_json::json!({"kind":"conductor","channelId":"c"}));
    }

    #[tokio::test(start_paused = true)]
    async fn interceptor_handled_records_the_message_without_a_turn() {
        let h = harness(AdapterCaps::all());
        let t = channel_thread(&h).await;
        h.svc.set_interceptor(Always::new(SendDecision::Handled));
        h.svc.send(&t.id, input("@Reviewer look"), SendMode::Queue).await.unwrap();
        h.svc.send(&t.id, input("@Reviewer again"), SendMode::Queue).await.unwrap();
        let events = log_of(&h, &t.id).await;
        assert_eq!(user_texts(&events), ["@Reviewer look", "@Reviewer again"]);
        assert!(origins(&events).is_empty());
        let ids: HashSet<_> = events.iter().filter_map(item_said).collect();
        assert_eq!(ids.len(), 2, "every message has an id of its own");
        assert!(h.calls().is_empty(), "no session starts");
        assert_eq!(h.thread(&t.id).title, "@Reviewer look");
    }

    #[tokio::test(start_paused = true)]
    async fn a_message_handled_during_a_start_or_a_turn_does_not_wait_for_it() {
        let h = harness(AdapterCaps::all());
        h.factory.delay_start(Duration::from_secs(60));
        h.factory.push_turn(vec![ScriptStep::Hold]);
        let t = channel_thread(&h).await;
        h.svc.send(&t.id, input("lead"), SendMode::Queue).await.unwrap();
        h.svc.set_interceptor(Always::new(SendDecision::Handled));
        let before = tokio::time::Instant::now();
        h.svc.send(&t.id, input("@a one"), SendMode::Queue).await.unwrap();
        h.svc.post_notice(&t.id, NoticeLevel::Info, "k", BTreeMap::new());
        let events = log_of(&h, &t.id).await;
        assert_eq!(user_texts(&events), ["@a one"]);
        assert!(events.iter().any(|e| matches!(e, ThreadEvent::Notice { key, .. } if key == "k")));
        assert_eq!(before.elapsed(), Duration::ZERO);

        h.settle_for(Duration::from_secs(61)).await;
        h.svc.send(&t.id, input("@a two"), SendMode::Queue).await.unwrap();
        let events = log_of(&h, &t.id).await;
        assert_eq!(user_texts(&events), ["@a one", "lead", "@a two"]);
        assert_eq!(origins(&events), [TurnOrigin::User]);
        assert_eq!(h.calls(), ["start", "send:queue:lead"]);
    }

    /// Takes the messages that begin with `@`, also from the queue.
    #[derive(Default)]
    struct Members(Arc<Mutex<Vec<String>>>);

    impl SendInterceptor for Members {
        fn intercept(&self, _thread: &ChatThread, input: &UserInput) -> BoxFuture<'static, SendDecision> {
            let decision = if input.text.starts_with('@') { SendDecision::Handled } else { SendDecision::Continue };
            async move { decision }.boxed()
        }

        fn hand_out(&self, _thread: &ChatThread, input: &UserInput) -> Option<HandOut> {
            let (handed, text) = (self.0.clone(), input.text.clone());
            let work = move || async move { handed.lock().push(text) }.boxed();
            input.text.starts_with('@').then(|| Box::new(work) as HandOut)
        }
    }

    #[tokio::test(start_paused = true)]
    async fn a_message_for_the_members_never_goes_into_the_turn_of_the_lead() {
        let h = harness(AdapterCaps::all());
        h.factory.delay_start(Duration::from_secs(60));
        h.factory.push_turn(vec![ScriptStep::Hold]);
        let t = channel_thread(&h).await;
        let members = Members::default();
        let handed = members.0.clone();
        h.svc.set_interceptor(Arc::new(members));
        let recorder = Arc::new(Recorder::default());
        h.svc.observe(recorder.clone());
        for text in ["lead", "@a one", "for a", "also this"] {
            h.svc.send(&t.id, input(text), SendMode::Steer).await.unwrap();
        }
        h.settle_for(Duration::from_secs(1)).await;
        // The user says in the queue whom the message is for.
        let queue = |e| if let ThreadEvent::QueueChanged { items } = e { Some(items) } else { None };
        let mut items = h.events(&t.id).into_iter().rev().find_map(queue).unwrap();
        assert_eq!(items.iter().map(|m| m.text.as_str()).collect::<Vec<_>>(), ["for a", "also this"]);
        items[0].text = "@a two".into();
        h.svc.set_queue(&t.id, items).await.unwrap();
        h.settle_for(Duration::from_secs(61)).await;
        h.svc.send(&t.id, input("@a three"), SendMode::Steer).await.unwrap();
        h.svc.send(&t.id, input("and that"), SendMode::Steer).await.unwrap();
        h.settle().await;
        assert_eq!(h.calls(), ["start", "send:queue:lead", "send:steer:also this", "send:steer:and that"]);
        assert_eq!(*handed.lock(), ["@a two"]);
        assert_eq!(user_texts(&log_of(&h, &t.id).await), ["@a one", "lead", "@a two", "also this", "@a three", "and that"]);
        assert_eq!(*recorder.joins.lock(), ["also this", "and that"]);
    }

    #[tokio::test(start_paused = true)]
    async fn only_messages_of_the_user_to_a_channel_are_intercepted() {
        let h = harness(AdapterCaps::all());
        let always = Always::new(SendDecision::Continue);
        h.svc.set_interceptor(Always::new(SendDecision::Handled));
        h.svc.set_interceptor(always.clone());
        let plain = h.started_thread().await;
        h.svc.send(&plain.id, input("no channel"), SendMode::Queue).await.unwrap();
        let first = StartThreadRequest { initial_message: Some(input("first")), ..channel_request() };
        let t = h.svc.start(first).await.unwrap();
        h.settle().await;
        h.svc.send(&t.id, input("second"), SendMode::Queue).await.unwrap();
        h.settle().await;
        let by_conductor =
            StartThreadRequest { initial_message: Some(input("task")), origin: Some(TurnOrigin::Conductor), ..channel_request() };
        h.svc.start(by_conductor).await.unwrap();
        h.settle().await;
        assert_eq!(always.asked(), ["first", "second"]);
        assert_eq!(user_texts(&log_of(&h, &t.id).await), ["first", "second"]);
        assert_eq!(origins(&log_of(&h, &t.id).await), [TurnOrigin::User, TurnOrigin::User]);
    }

    #[tokio::test(start_paused = true)]
    async fn what_comes_of_a_handled_message_shows_after_it() {
        let h = harness(AdapterCaps::all());
        let t = channel_thread(&h).await;
        h.svc.set_interceptor(Arc::new(Forwards(Arc::downgrade(&h.svc))));
        h.svc.send(&t.id, input("look"), SendMode::Queue).await.unwrap();
        h.settle().await;
        let log = log_of(&h, &t.id).await;
        assert!(matches!(&log[..], [ThreadEvent::UserMessage { .. }, ThreadEvent::Notice { .. }]), "{log:?}");
    }

    #[tokio::test(start_paused = true)]
    async fn send_as_skips_the_interceptor_and_tags_the_origin() {
        let h = harness(AdapterCaps::all());
        let t = channel_thread(&h).await;
        h.svc.set_interceptor(Always::new(SendDecision::Handled));
        h.svc.send_as(&t.id, input("go"), SendMode::Queue, TurnOrigin::Routine).await.unwrap();
        h.settle().await;
        assert_eq!(origins(&log_of(&h, &t.id).await), [TurnOrigin::Routine]);
    }

    #[tokio::test(start_paused = true)]
    async fn a_queued_message_of_automation_keeps_its_origin() {
        let h = harness(AdapterCaps::all());
        h.factory.delay_start(Duration::from_secs(1));
        h.factory.push_turn(vec![ScriptStep::Hold]);
        let t = h.started_thread().await;
        let send = |text: &str, origin| h.svc.send_as(&t.id, input(text), SendMode::Queue, origin);
        send("one", TurnOrigin::User).await.unwrap();
        send("while starting", TurnOrigin::Wait).await.unwrap();
        h.settle_for(Duration::from_secs(2)).await;
        send("while working", TurnOrigin::Conductor).await.unwrap();
        send("typed", TurnOrigin::User).await.unwrap();
        h.factory.release_hold(TurnStatus::Completed);
        h.settle().await;
        let expected = [TurnOrigin::User, TurnOrigin::Wait, TurnOrigin::Conductor, TurnOrigin::Queue];
        assert_eq!(origins(&log_of(&h, &t.id).await), expected);
    }

    #[tokio::test(start_paused = true)]
    async fn observers_hear_turn_end_with_the_last_text() {
        let h = harness(AdapterCaps::all());
        let failed = TurnStatus::Failed { kind: FailKind::Limit, message: "limit".into(), model_refused: false };
        h.factory.push_turn(vec![
            ScriptStep::Emit(agent_message_local("a", "first")),
            ScriptStep::Emit(agent_message_local("b", "done")),
            ScriptStep::EndTurn(TurnStatus::Completed),
        ]);
        h.factory.push_turn(vec![ScriptStep::EndTurn(failed.clone())]);
        h.factory.push_turn(vec![ScriptStep::Emit(agent_message_local("a", "half")), ScriptStep::Crash]);
        let t = h.started_thread().await;
        let (seen, second) = (Arc::new(Recorder::default()), Arc::new(Recorder::default()));
        h.svc.observe(seen.clone());
        h.svc.observe(second.clone());
        for origin in [TurnOrigin::User, TurnOrigin::Routine, TurnOrigin::Workflow] {
            h.svc.send_as(&t.id, input("hi"), SendMode::Queue, origin).await.unwrap();
            h.settle().await;
        }
        let starts = [TurnOrigin::User, TurnOrigin::Routine, TurnOrigin::Workflow].map(|origin| (origin, "hi".to_string()));
        assert_eq!(*seen.starts.lock(), starts);
        let ends = seen.ends();
        assert_eq!(ends[0], (TurnOrigin::User, TurnStatus::Completed, Some("done".into())));
        assert_eq!(ends[1], (TurnOrigin::Routine, failed, None));
        assert_eq!((ends[2].0, ends[2].2.as_deref()), (TurnOrigin::Workflow, Some("half")));
        assert!(matches!(ends[2].1, TurnStatus::Failed { kind: FailKind::ProcessExited, .. }));
        assert_eq!((ends.len(), second.ends().len()), (3, 3));
        let ends = seen.ends.lock();
        assert_eq!((ends[0].thread.id.clone(), ends[0].turn_id.0.clone()), (t.id.clone(), format!("{}:1", t.id)));
        assert_eq!(ends[0].thread.status, ThreadStatus::Idle);
        let statuses = seen.statuses.lock();
        let first_turn = [ThreadStatus::Starting, ThreadStatus::Idle, ThreadStatus::Working, ThreadStatus::Idle];
        assert_eq!(statuses[..4], first_turn);
        assert_eq!(statuses.last(), Some(&ThreadStatus::Stopped));
    }

    /// What a run of an automation is measured by: a turn that ends in silence did not do its work.
    #[tokio::test(start_paused = true)]
    async fn the_end_of_a_turn_says_whether_it_has_a_word_for_the_user() {
        let h = harness(AdapterCaps::all());
        let end = || ScriptStep::EndTurn(TurnStatus::Completed);
        h.factory.push_turn(vec![end()]);
        h.factory.push_turn(vec![ScriptStep::Emit(agent_message_local("a", " \n")), end()]);
        h.factory.push_turn(vec![ScriptStep::Emit(agent_message_local("b", "done")), end()]);
        // A file or a question it leaves behind is a word too.
        h.factory.push_turn(vec![ScriptStep::Hold]);
        h.factory.push_turn(vec![ScriptStep::Hold]);
        let t = h.started_thread().await;
        let seen = Arc::new(Recorder::default());
        h.svc.observe(seen.clone());
        let send = async || {
            h.svc.send_as(&t.id, input("go"), SendMode::Queue, TurnOrigin::Routine).await.unwrap();
            h.settle().await;
        };
        for _ in 0..4 {
            send().await;
        }
        h.svc.show_media(&t.id, Vec::new(), None).await.unwrap();
        h.factory.release_hold(TurnStatus::Completed);
        h.settle().await;
        send().await;
        h.svc.ask_later(&t.id, vec![ApprovalQuestion::new("db", "Which database?")]).await.unwrap();
        h.factory.release_hold(TurnStatus::Completed);
        h.settle().await;
        assert_eq!(seen.ends.lock().iter().map(|end| end.has_word).collect::<Vec<_>>(), [false, false, true, true, true]);
    }

    #[tokio::test(start_paused = true)]
    async fn observers_hear_every_cut_turn_once_with_what_it_said() {
        let cut = ["interrupt", "interrupt by a stop", "close", "archive", "shutdown", "crash"];
        for how in cut {
            let h = harness(AdapterCaps { interrupt: how != "interrupt by a stop", ..AdapterCaps::all() });
            let last = if how == "crash" { ScriptStep::Crash } else { ScriptStep::Hold };
            h.factory.push_turn(vec![ScriptStep::Emit(text_delta_local("a", "half")), last]);
            let t = h.started_thread().await;
            let seen = Arc::new(Recorder::default());
            h.svc.observe(seen.clone());
            h.svc.send_as(&t.id, input("hi"), SendMode::Queue, TurnOrigin::Conductor).await.unwrap();
            h.settle().await;
            match how {
                "close" => h.svc.close(&t.id).await.unwrap(),
                "archive" => h.svc.archive(&t.id, true).await.unwrap(),
                "shutdown" => h.svc.shutdown(Duration::from_secs(5)).await,
                "crash" => {}
                _ => h.svc.interrupt(&t.id).await.unwrap(),
            }
            h.settle_for(Duration::from_secs(1)).await;
            let ends = seen.ends();
            assert_eq!(ends.len(), 1, "{how}: {ends:?}");
            assert_eq!((ends[0].0, ends[0].2.as_deref()), (TurnOrigin::Conductor, Some("half")), "{how}");
            let failed = matches!(ends[0].1, TurnStatus::Failed { kind: FailKind::ProcessExited, .. });
            assert!(if how == "crash" { failed } else { ends[0].1 == TurnStatus::Interrupted }, "{how}: {ends:?}");
        }
    }

    fn at_limit() -> TurnStatus {
        TurnStatus::Failed { kind: FailKind::Limit, message: "limit".into(), model_refused: false }
    }

    /// The word to go on after a change of the account, also when it waited in the queue over a restart of unimux.
    #[tokio::test(start_paused = true)]
    async fn a_turn_that_unimux_itself_begins_is_told_as_such() {
        let h = harness(AdapterCaps::all());
        h.factory.push_turn(vec![ScriptStep::Hold]);
        let t = h.started_thread().await;
        let seen = Arc::new(Recorder::default());
        h.svc.observe(seen.clone());
        h.svc.send(&t.id, input("work"), SendMode::Queue).await.unwrap();
        h.settle().await;
        h.svc.account_changed(&pid("claude"));
        h.settle().await;
        h.factory.release_hold(at_limit());
        h.settle_for(Duration::from_secs(5)).await;
        h.svc.send(&t.id, input("mine"), SendMode::Queue).await.unwrap();
        h.settle().await;
        let texts: Vec<String> = seen.starts.lock().iter().map(|(_, text)| text.clone()).collect();
        assert_eq!(texts, ["work", crate::policy::CONTINUE_TEXT, "mine"]);
        assert_eq!(*seen.alone.lock(), [1], "only the second one");
    }

    #[tokio::test(start_paused = true)]
    async fn the_timer_of_a_limit_is_nobody_and_a_click_on_its_row_is_the_user() {
        for by_click in [false, true] {
            let h = harness(AdapterCaps::all());
            let resets_at = (crate::service::ChatDeps::now_ms(&*h.deps) + 60 * 60_000) / 1000;
            let window = crate::event::LimitWindow { kind: "5h".into(), used_percent: 100.0, resets_at, label: None };
            let limits = ThreadEvent::Limits { provider: pid("claude"), windows: vec![window] };
            h.factory.push_turn(vec![ScriptStep::Emit(limits), ScriptStep::EndTurn(at_limit())]);
            let t = h.started_thread().await;
            let seen = Arc::new(Recorder::default());
            h.svc.observe(seen.clone());
            h.svc.send(&t.id, input("one"), SendMode::Queue).await.unwrap();
            h.settle().await;
            if by_click {
                let turn = seen.ends.lock()[0].turn_id.clone();
                h.svc.go_on(&t.id, turn, input("one")).await.unwrap();
            } else {
                h.svc.resume_at_reset(&t.id).await.unwrap();
                h.deps.advance_clock(62 * 60_000);
            }
            h.settle_for(Duration::from_secs(40)).await;
            assert_eq!(seen.starts.lock().len(), 2);
            assert_eq!(*seen.alone.lock(), if by_click { vec![] } else { vec![1] });
        }
    }

    /// Queued messages that the CLI reads in a turn of its own: the user's when it was they who said them into the turn before.
    #[tokio::test(start_paused = true)]
    async fn a_turn_the_cli_begins_for_a_queue_is_the_users_only_when_they_spoke() {
        for spoke in [true, false] {
            let h = harness(AdapterCaps::all());
            let own = ThreadEvent::TurnStarted { turn_id: TurnId(String::new()), origin: TurnOrigin::Queue };
            let end = ThreadEvent::TurnEnded { turn_id: TurnId(String::new()), status: TurnStatus::Completed, duration_ms: 0 };
            // The second one is about something else: what they said was for one turn.
            let own =
                [ScriptStep::Emit(end.clone()), ScriptStep::Emit(own.clone()), ScriptStep::Emit(end), ScriptStep::Emit(own)];
            let steps = [ScriptStep::Approval(command_request())].into_iter().chain(own);
            h.factory.push_turn(steps.chain([ScriptStep::EndTurn(TurnStatus::Completed)]).collect());
            let t = h.started_thread().await;
            let seen = Arc::new(Recorder::default());
            h.svc.observe(seen.clone());
            h.svc.send(&t.id, input("one"), SendMode::Queue).await.unwrap();
            h.settle().await;
            if spoke {
                h.svc.send(&t.id, input("two"), SendMode::Steer).await.unwrap();
                h.settle().await;
                assert_eq!(*seen.joins.lock(), ["two"]);
            }
            let yes = crate::ApprovalDecision { option_id: "allow".into(), ..Default::default() };
            h.svc.respond(&h.pending_request(&t.id), yes).await.unwrap();
            h.settle().await;
            assert_eq!(seen.starts.lock().last(), Some(&(TurnOrigin::Queue, String::new())));
            assert_eq!(*seen.alone.lock(), if spoke { vec![2] } else { vec![1, 2] });
        }
    }

    /// An agent sends a text of the library into a chat: with the word of the user, and yet no turn of theirs, wherever it waits
    /// until then. What the user sends is told at once, before its turn.
    #[tokio::test(start_paused = true)]
    async fn a_text_that_an_agent_sends_begins_no_turn_of_the_user() {
        let h = harness(AdapterCaps::all());
        let seen = Arc::new(Recorder::default());
        h.svc.observe(seen.clone());
        h.factory.push_turn(vec![ScriptStep::Hold]);
        let t = h.started_thread().await;
        // Without a session, into a turn that runs, and behind it.
        h.svc.send_for_agent(&t.id, input("agent 1"), None).await.unwrap();
        h.settle().await;
        h.svc.send_for_agent(&t.id, input("agent 2"), None).await.unwrap();
        h.svc.send(&t.id, input("mine"), SendMode::Queue).await.unwrap();
        assert_eq!(*seen.wrote.lock(), [1]);
        h.factory.release_hold(TurnStatus::Completed);
        h.settle_for(Duration::from_secs(5)).await;
        let texts: Vec<String> = seen.starts.lock().iter().map(|(_, text)| text.clone()).collect();
        assert_eq!(texts, ["agent 1", "agent 2", "mine"]);
        assert_eq!(*seen.alone.lock(), [0, 1]);
        // At rest with a session.
        h.svc.send_for_agent(&t.id, input("agent 3"), None).await.unwrap();
        h.settle().await;
        h.svc.send(&t.id, input("mine too"), SendMode::Queue).await.unwrap();
        h.settle().await;
        assert_eq!((seen.starts.lock().len(), seen.alone.lock().clone()), (5, vec![0, 1, 3]));
        assert_eq!(*seen.wrote.lock(), [1, 4]);

        // While a session starts, and while a stop waits for a slow provider.
        for is_starting in [true, false] {
            let h = harness(AdapterCaps::all());
            let slow = Duration::from_secs(5);
            if is_starting {
                h.factory.delay_start(slow)
            } else {
                h.factory.delay_stop(slow)
            }
            h.factory.push_turn(vec![ScriptStep::Hold]);
            let t = h.started_thread().await.id;
            let seen = Arc::new(Recorder::default());
            h.svc.observe(seen.clone());
            h.svc.send(&t, input("mine"), SendMode::Queue).await.unwrap();
            h.settle_for(Duration::from_secs(1)).await;
            let stop = async {
                if !is_starting {
                    h.svc.stop_turn(&t).await.unwrap()
                }
            };
            let send = async {
                tokio::time::sleep(Duration::from_secs(1)).await;
                assert_eq!((h.factory.specs().len(), seen.ends.lock().len()), (usize::from(!is_starting), 0));
                h.svc.send_for_agent(&t, input("agent"), None).await.unwrap();
            };
            tokio::join!(stop, send);
            h.settle_for(Duration::from_secs(20)).await;
            h.factory.release_hold(TurnStatus::Completed);
            h.settle_for(Duration::from_secs(20)).await;
            if !seen.starts.lock().iter().any(|(_, text)| text == "agent") {
                // The user lets the queue go on after a stop.
                h.svc.send(&t, input("go"), SendMode::Queue).await.unwrap();
                h.settle_for(Duration::from_secs(20)).await;
            }
            let texts: Vec<String> = seen.starts.lock().iter().map(|(_, text)| text.clone()).collect();
            let at = texts.iter().position(|text| text == "agent").unwrap_or_else(|| panic!("{texts:?}"));
            assert_eq!(*seen.alone.lock(), [at], "{is_starting}: {texts:?}");
        }
    }

    /// The id of a message in the queue.
    fn queued_id(h: &Harness, thread: &ThreadId, text: &str) -> String {
        let queue = |e| if let ThreadEvent::QueueChanged { items } = e { Some(items) } else { None };
        let items = h.events(thread).into_iter().rev().find_map(queue).unwrap();
        items.into_iter().find(|message| message.text == text).unwrap().id
    }

    /// The disk says whose message it is.
    #[tokio::test(start_paused = true)]
    async fn the_message_of_an_agent_is_still_one_in_the_next_run() {
        let h = harness(AdapterCaps::all());
        h.factory.push_turn(vec![ScriptStep::Hold]);
        let t = h.started_thread().await.id;
        h.svc.send(&t, input("one"), SendMode::Queue).await.unwrap();
        h.settle().await;
        h.svc.send_for_agent(&t, input("agent"), None).await.unwrap();
        h.svc.send(&t, input("mine"), SendMode::Queue).await.unwrap();
        h.settle().await;
        let h = crate::service::tests::next_run(h, false).await;
        let seen = Arc::new(Recorder::default());
        h.svc.observe(seen.clone());
        // The user lets the queue go on.
        h.svc.send(&t, input("go"), SendMode::Queue).await.unwrap();
        h.settle_for(Duration::from_secs(5)).await;
        let texts: Vec<String> = seen.starts.lock().iter().map(|(_, text)| text.clone()).collect();
        let at = texts.iter().position(|text| text == "agent").unwrap_or_else(|| panic!("{texts:?}"));
        assert!(texts.iter().any(|text| text == "mine"), "{texts:?}");
        assert_eq!(*seen.alone.lock(), [at], "only the one of the agent: {texts:?}");
    }

    /// Said into a turn that never took it, it begins a turn of its own later.
    #[tokio::test(start_paused = true)]
    async fn a_message_the_turn_never_took_stays_whose_it_was() {
        for origin in [TurnOrigin::User, TurnOrigin::Wait] {
            let h = harness(AdapterCaps::all());
            h.factory.defer_steers();
            h.factory.push_turn(vec![ScriptStep::Hold]);
            let t = h.started_thread().await.id;
            let seen = Arc::new(Recorder::default());
            h.svc.observe(seen.clone());
            h.svc.send(&t, input("one"), SendMode::Queue).await.unwrap();
            h.settle().await;
            h.svc.send_as(&t, input("two"), SendMode::Steer, origin).await.unwrap();
            h.settle().await;
            assert!(h.calls().contains(&"send:steer:two".to_string()), "{origin:?}");
            h.factory.release_hold(TurnStatus::Completed);
            h.settle_for(Duration::from_secs(5)).await;
            assert_eq!(seen.starts.lock().last(), Some(&(TurnOrigin::Queue, "two".to_string())), "{origin:?}");
            assert_eq!(*seen.alone.lock(), if origin == TurnOrigin::User { vec![] } else { vec![1] }, "{origin:?}");
        }
    }

    /// Who sends a waiting message decides, and not who wrote it.
    #[tokio::test(start_paused = true)]
    async fn a_waiting_message_is_of_whoever_sends_it() {
        // The timer of a limit finds the message of the turn in the queue.
        let h = harness(AdapterCaps::all());
        let resets_at = (crate::service::ChatDeps::now_ms(&*h.deps) + 60 * 60_000) / 1000;
        let window = crate::event::LimitWindow { kind: "5h".into(), used_percent: 100.0, resets_at, label: None };
        let limits = ThreadEvent::Limits { provider: pid("claude"), windows: vec![window] };
        h.factory.push_turn(vec![ScriptStep::Emit(limits), ScriptStep::Hold]);
        let t = h.started_thread().await.id;
        let seen = Arc::new(Recorder::default());
        h.svc.observe(seen.clone());
        for _ in 0..2 {
            h.svc.send(&t, input("one"), SendMode::Queue).await.unwrap();
        }
        h.settle().await;
        h.factory.release_hold(at_limit());
        h.settle().await;
        assert_eq!(seen.starts.lock().len(), 1, "the queue waits");
        h.svc.resume_at_reset(&t).await.unwrap();
        h.deps.advance_clock(62 * 60_000);
        h.settle_for(Duration::from_secs(40)).await;
        assert_eq!((seen.starts.lock().len(), seen.alone.lock().clone()), (2, vec![1]));

        // The user sends the message of an agent: at rest, while the session starts and while a turn stops.
        for when in ["rest", "start", "stop"] {
            let h = harness(AdapterCaps::all());
            if when == "start" {
                h.factory.delay_start(Duration::from_secs(60));
            }
            h.factory.delay_stop(Duration::from_secs(if when == "stop" { 5 } else { 0 }));
            h.factory.push_turn(vec![ScriptStep::Hold]);
            let t = h.started_thread().await.id;
            let seen = Arc::new(Recorder::default());
            h.svc.observe(seen.clone());
            h.svc.send(&t, input("one"), SendMode::Queue).await.unwrap();
            h.settle_for(Duration::from_secs(1)).await;
            h.svc.send_for_agent(&t, input("agent"), None).await.unwrap();
            h.settle_for(Duration::from_secs(1)).await;
            let id = queued_id(&h, &t, "agent");
            match when {
                "rest" => {
                    h.svc.stop_turn(&t).await.unwrap();
                    h.settle().await;
                    h.svc.send_queued(&t, id).await.unwrap();
                }
                "start" => h.svc.send_queued(&t, id).await.unwrap(),
                _ => {
                    let sends = async {
                        tokio::time::sleep(Duration::from_secs(1)).await;
                        h.svc.send_queued(&t, id).await
                    };
                    let (stopped, sent) = tokio::join!(h.svc.stop_turn(&t), sends);
                    stopped.unwrap();
                    sent.unwrap();
                }
            }
            h.settle_for(Duration::from_secs(90)).await;
            h.factory.release_hold(TurnStatus::Completed);
            h.settle_for(Duration::from_secs(5)).await;
            assert!(seen.starts.lock().iter().any(|(_, text)| text == "agent"), "{when}");
            assert!(seen.alone.lock().is_empty(), "{when}");
        }
    }

    #[tokio::test(start_paused = true)]
    async fn a_stop_is_told_before_the_provider_is_asked() {
        let h = harness(AdapterCaps::all());
        h.factory.push_turn(vec![ScriptStep::Hold]);
        h.factory.push_turn(vec![ScriptStep::Hold]);
        let (own, spawned) = (h.started_thread().await, h.started_thread().await);
        for t in [&own, &spawned] {
            h.svc.send(&t.id, input("one"), SendMode::Queue).await.unwrap();
        }
        h.settle().await;
        let spawn = crate::thread::ThreadSpawn { by_thread_id: Some(own.id.0.clone()), by_cell_id: None, depth: 1, at: 1 };
        h.svc.shared().index.update(&spawned.id, |t| t.spawn = Some(spawn.clone()));
        let seen = Arc::new(Recorder::default());
        h.svc.observe(seen.clone());
        let polled = |stop: BoxFuture<'_, ()>| _ = stop.now_or_never();
        polled(async { _ = h.svc.stop_agent_started().await }.boxed());
        polled(async { _ = h.svc.interrupt(&own.id).await }.boxed());
        polled(async { _ = h.svc.stop_turn(&own.id).await }.boxed());
        assert_eq!(*seen.stops.lock(), [spawned.id.clone(), own.id.clone(), own.id.clone()]);
        assert!(seen.ends.lock().is_empty(), "no turn ended yet");
    }

    /// The end of the turn comes from the failed send, the end of the process later or never.
    #[tokio::test(start_paused = true)]
    async fn observers_hear_a_send_to_a_dead_process_once_and_the_queue_keeps_its_origins() {
        for early in [true, false] {
            let h = harness(AdapterCaps::all());
            h.factory.push_turn(vec![ScriptStep::Hold]);
            h.factory.push_turn(vec![ScriptStep::DieOnSend]);
            let t = h.started_thread().await;
            let seen = Arc::new(Recorder::default());
            h.svc.observe(seen.clone());
            let send = |text: &str, origin| h.svc.send_as(&t.id, input(text), SendMode::Queue, origin);
            send("one", TurnOrigin::User).await.unwrap();
            send("two", TurnOrigin::Conductor).await.unwrap();
            send("three", TurnOrigin::Routine).await.unwrap();
            h.settle().await;
            h.factory.release_hold(TurnStatus::Completed);
            h.settle_for(Duration::from_millis(if early { 10 } else { 500 })).await;
            send("four", TurnOrigin::User).await.unwrap();
            h.settle_for(Duration::from_secs(1)).await;
            let starts: Vec<_> = seen.starts.lock().iter().map(|(origin, text)| (*origin, text.clone())).collect();
            let sent = [
                (TurnOrigin::User, "one"),
                (TurnOrigin::Conductor, "two"),
                (TurnOrigin::Routine, "three"),
                (TurnOrigin::Queue, "four"),
            ];
            assert_eq!(starts, sent.map(|(origin, text)| (origin, text.to_string())), "early: {early}");
            let ends = seen.ends();
            assert_eq!(ends.iter().map(|e| e.0).collect::<Vec<_>>(), sent.map(|(origin, _)| origin), "early: {early}");
            let failed: Vec<_> = ends.iter().map(|e| matches!(e.1, TurnStatus::Failed { .. })).collect();
            assert_eq!(failed, [false, true, false, false], "early: {early}");
        }
    }

    #[tokio::test(start_paused = true)]
    async fn observers_hear_a_turn_the_provider_begins() {
        let h = harness(AdapterCaps::all());
        let own = ThreadEvent::TurnStarted { turn_id: TurnId(String::new()), origin: TurnOrigin::Agent };
        let end = ThreadEvent::TurnEnded { turn_id: TurnId(String::new()), status: TurnStatus::Completed, duration_ms: 0 };
        h.factory.push_turn(vec![ScriptStep::Emit(end), ScriptStep::Emit(own), ScriptStep::EndTurn(TurnStatus::Completed)]);
        let t = h.started_thread().await;
        let seen = Arc::new(Recorder::default());
        h.svc.observe(seen.clone());
        h.svc.send(&t.id, input("hi"), SendMode::Queue).await.unwrap();
        h.settle().await;
        assert_eq!(*seen.starts.lock(), [(TurnOrigin::User, "hi".to_string()), (TurnOrigin::Agent, String::new())]);
        assert_eq!(seen.ends().len(), 2);
    }

    #[tokio::test(start_paused = true)]
    async fn a_message_is_withdrawn_only_from_a_thread_at_rest() {
        let h = harness(AdapterCaps::all());
        let gone = |reason: Option<&str>| Withdrawal::Gone { reason: reason.map(str::to_string) };
        let withdraw = async |t: &ChatThread| h.svc.withdraw(&t.id, "task".into()).await.unwrap();
        let send = async |t: &ChatThread, text: &str| {
            h.svc.send_as(&t.id, input(text), SendMode::Queue, TurnOrigin::Conductor).await.unwrap();
        };
        let queue = async |t: &ChatThread| {
            let queued = |e: ThreadEvent| if let ThreadEvent::QueueChanged { items } = e { Some(items) } else { None };
            let items = log_of(&h, &t.id).await.into_iter().rev().find_map(queued).unwrap_or_default();
            items.into_iter().map(|m| m.text).collect::<Vec<_>>()
        };
        // The session starts, then the turn runs, with one more task behind it.
        h.factory.delay_start(Duration::from_secs(1));
        h.factory.push_turn(vec![ScriptStep::Hold]);
        h.factory.push_turn(vec![ScriptStep::Hold]);
        let t = channel_thread(&h).await;
        send(&t, "task 1").await;
        assert_eq!(withdraw(&t).await, Withdrawal::Busy);
        h.settle_for(Duration::from_secs(2)).await;
        send(&t, "task 2").await;
        assert_eq!(withdraw(&t).await, Withdrawal::Busy);
        h.factory.release_hold(TurnStatus::Completed);
        h.settle().await;
        assert_eq!(withdraw(&t).await, Withdrawal::Busy, "the queue went on");
        h.factory.release_hold(TurnStatus::Completed);
        h.settle().await;
        assert_eq!(withdraw(&t).await, gone(None));

        // A start that fails leaves its message queued.
        let holder = crate::caps::SessionOwner::Cell("w1".into());
        crate::service::SessionClaims::claim(&*h.deps.claims, "held", holder).unwrap();
        h.factory.set_session_id("held");
        let t = channel_thread(&h).await;
        send(&t, "task 3").await;
        send(&t, "mine").await;
        h.settle_for(Duration::from_secs(2)).await;
        assert_eq!(h.thread(&t.id).status, ThreadStatus::Error);
        assert_eq!(queue(&t).await, ["task 3", "mine"]);
        assert_eq!(withdraw(&t).await, gone(Some("session held is open in terminal cell w1")));
        assert_eq!(queue(&t).await, ["mine"]);
        // The next send starts what is left.
        send(&t, "again").await;
        h.settle_for(Duration::from_secs(2)).await;
        assert_eq!(user_texts(&log_of(&h, &t.id).await), ["mine", "again"]);
        assert_eq!(withdraw(&t).await, gone(None));
    }

    #[tokio::test(start_paused = true)]
    async fn a_queued_message_is_taken_back_behind_a_running_turn() {
        let h = harness(AdapterCaps::all());
        let take = async |t: &ChatThread| h.svc.unqueue(&t.id, "task".into()).await.unwrap();
        let send = async |t: &ChatThread, text: &str| {
            h.svc.send_as(&t.id, input(text), SendMode::Queue, TurnOrigin::Conductor).await.unwrap();
        };
        h.factory.delay_start(Duration::from_secs(1));
        h.factory.push_turn(vec![ScriptStep::Hold]);
        let t = channel_thread(&h).await;
        send(&t, "task 1").await;
        send(&t, "task 2").await;
        assert!(take(&t).await, "the session still starts for the first one");
        h.settle_for(Duration::from_secs(2)).await;
        send(&t, "task 3").await;
        assert!(take(&t).await);
        assert!(!take(&t).await, "the one its turn is about stays");
        h.factory.release_hold(TurnStatus::Completed);
        h.settle().await;
        assert_eq!(user_texts(&log_of(&h, &t.id).await), ["task 1"]);
    }

    #[tokio::test(start_paused = true)]
    async fn post_notice_is_persisted() {
        let h = harness(AdapterCaps::all());
        let t = h.started_thread().await;
        let params: BTreeMap<String, String> = [("names".into(), "Reviewer".into())].into();
        h.svc.post_notice(&t.id, NoticeLevel::Info, "Przekazuję do: {names}", params.clone());
        h.svc.post_notice(&ThreadId("gone".into()), NoticeLevel::Info, "nobody", BTreeMap::new());
        let notice = ThreadEvent::Notice { level: NoticeLevel::Info, key: "Przekazuję do: {names}".into(), params };
        assert_eq!(log_of(&h, &t.id).await, [notice]);
    }

    #[tokio::test(start_paused = true)]
    async fn the_origin_of_a_thread_reaches_its_mcp_grant_but_not_its_branches() {
        let h = harness(AdapterCaps::all());
        let origin = AutomationOrigin::Routine { routine_id: "r".into(), run_id: "u".into() };
        let request = StartThreadRequest {
            automation: Some(origin.clone()),
            origin: Some(TurnOrigin::Routine),
            initial_message: Some(input("go")),
            ..channel_request()
        };
        let t = h.svc.start(request).await.unwrap();
        h.settle().await;
        assert_eq!(h.thread(&t.id).automation, Some(origin.clone()));
        assert_eq!(h.deps.granted_for.lock()[..], [Some(origin)]);
        assert_eq!(h.svc.branch(&t.id, None).await.unwrap().automation, None);
    }
}
