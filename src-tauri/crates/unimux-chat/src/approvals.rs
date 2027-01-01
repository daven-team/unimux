//! The approval broker (contract 4.5): open approval requests of every thread, answered by the user, by a timeout or
//! by closing the thread. Each request is settled exactly once: the decision goes to the adapter waiting on the
//! receiver and the outcome to `on_done` (the thread actor turns it into an `approvalDone` event).

use std::collections::{BTreeMap, HashMap};
use std::sync::{Arc, Weak};
use std::time::Duration;

use parking_lot::Mutex;
use tokio::sync::{mpsc, oneshot};
use tokio::task::JoinHandle;

use crate::adapter::ApprovalDecision;
use crate::claude::approval::DENIED;
use crate::event::{ApprovalKind, ApprovalOption, ApprovalOutcome, ApprovalRequest, ApprovedBy, OptionKind};
use crate::ids::{RequestId, ThreadId};
use crate::thread::{AppAsk, AppAskLine};
use crate::{expired, notices, typed};

/// Called once per settled request, outside the broker's lock.
pub type ApprovalDone = Arc<dyn Fn(&ThreadId, &RequestId, &ApprovalOutcome) + Send + Sync>;

/// A request that waits for the user, with its thread.
#[derive(Debug, Clone, PartialEq)]
pub struct OpenApproval {
    pub thread: ThreadId,
    pub request: ApprovalRequest,
}

/// What the user said to a question of unimux itself ([`crate::ChatService::ask_app`]).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AppAnswer {
    Allowed,
    /// Also all of the same until the turn ends ([`AppAsk::turn_key`]).
    AllowedForTurn,
    /// `note`: their reason, in words for the agent.
    Denied {
        note: Option<String>,
    },
    /// Nobody answered in time, which is no decision of the user.
    Expired,
    /// The turn or the session that asked ended first.
    Closed,
}

impl AppAnswer {
    /// `has_turn`: the question had the button for the whole turn. An answer that it did not offer is no yes.
    pub(crate) fn of(decision: Option<ApprovalDecision>, has_turn: bool) -> AppAnswer {
        let Some(decision) = decision else { return AppAnswer::Closed };
        match decision.by {
            Some(ApprovedBy::User) if decision.option_id == APP_ALLOWS => AppAnswer::Allowed,
            Some(ApprovedBy::User) if has_turn && decision.option_id == APP_ALLOWS_TURN => AppAnswer::AllowedForTurn,
            Some(ApprovedBy::User) => AppAnswer::Denied { note: decision.note },
            Some(ApprovedBy::Timeout) => AppAnswer::Expired,
            Some(ApprovedBy::Closed) | None => AppAnswer::Closed,
        }
    }
}

const APP_ALLOWS: &str = "allowOnce";
/// The button of [`AppAsk::turn_key`].
const APP_ALLOWS_TURN: &str = "allowTurn";

/// How many minutes a call of our tools may take when the user has `minutes` for a question: one call may ask two, one after the
/// other (whether to trust a folder, then the act itself), and a minute more.
pub(crate) fn question_minutes(minutes: u32) -> u64 {
    2 * u64::from(minutes) + 1
}

/// The card of a question of unimux. `tr` translates a key with its values, for windows and builds that draw only the summary.
pub(crate) fn app_request(mut ask: AppAsk, tr: impl Fn(&str, &[(&str, &str)]) -> String) -> ApprovalRequest {
    let (summary, details) = sentences(&ask, &tr);
    ask.masked = (ask.may_be_secret || ask.is_from_screen).then(|| Box::new(sentences(&typed::masked(&ask), &tr)));
    let option =
        |id: &str, label: &str, kind| ApprovalOption { id: id.into(), label: label.into(), kind, label_params: BTreeMap::new() };
    let (allow, deny) = (ask.allow_key.as_deref(), ask.deny_key.as_deref());
    let for_turn = ask.turn_key.as_deref().map(|label| option(APP_ALLOWS_TURN, label, OptionKind::AllowSession));
    let options = [option(APP_ALLOWS, allow.unwrap_or(notices::ALLOW), OptionKind::AllowOnce)]
        .into_iter()
        .chain(for_turn)
        .chain([option("deny", deny.unwrap_or(notices::DENY), OptionKind::Deny)])
        .collect();
    ApprovalRequest {
        request_id: RequestId(String::new()),
        kind: ApprovalKind::Tool,
        summary,
        details,
        options,
        questions: None,
        app: Some(Box::new(ask)),
    }
}

/// The summary and the details of the card of `ask`.
fn sentences(ask: &AppAsk, tr: &impl Fn(&str, &[(&str, &str)]) -> String) -> (String, serde_json::Value) {
    let say = |key: &str, params: &BTreeMap<String, String>| {
        tr(key, &params.iter().map(|(name, value)| (name.as_str(), value.as_str())).collect::<Vec<_>>())
    };
    let lines = |lines: &[AppAskLine]| lines.iter().map(|line| say(&line.key, &line.params)).collect::<Vec<String>>();
    let questions: Vec<String> = [say(&ask.title_key, &ask.params)].into_iter().chain(lines(&ask.lines)).collect();
    (questions.join("; "), serde_json::json!({ "input": lines(&ask.notes) }))
}

/// See [`ApprovalBroker::watch`].
#[derive(Debug, Clone, PartialEq)]
pub enum ApprovalNews {
    Asked(Box<OpenApproval>),
    /// The request is settled, however that came.
    Over {
        thread: ThreadId,
        id: RequestId,
        by: ApprovedBy,
    },
}

struct Pending {
    seq: u64,
    thread: ThreadId,
    request: ApprovalRequest,
    reply: oneshot::Sender<ApprovalDecision>,
    timer: Option<JoinHandle<()>>,
}

#[derive(Default)]
struct Inner {
    next_seq: u64,
    open: HashMap<RequestId, Pending>,
    watchers: Vec<mpsc::UnboundedSender<ApprovalNews>>,
}

impl Inner {
    fn pending_all(&self) -> Vec<OpenApproval> {
        let mut open: Vec<&Pending> = self.open.values().collect();
        open.sort_by_key(|p| p.seq);
        open.into_iter().map(|p| OpenApproval { thread: p.thread.clone(), request: p.request.clone() }).collect()
    }

    /// One that listens no more is forgotten.
    fn tell(&mut self, news: impl Fn() -> ApprovalNews) {
        self.watchers.retain(|watcher| watcher.send(news()).is_ok());
    }
}

/// Open approval requests of all threads.
pub struct ApprovalBroker {
    me: Weak<ApprovalBroker>,
    on_done: ApprovalDone,
    inner: Mutex<Inner>,
}

impl ApprovalBroker {
    pub fn new(on_done: ApprovalDone) -> Arc<ApprovalBroker> {
        Arc::new_cyclic(|me| ApprovalBroker { me: me.clone(), on_done, inner: Mutex::new(Inner::default()) })
    }

    /// Registers a request of `thread` under a fresh id (written into `req.request_id`). Unanswered after `timeout`,
    /// it is denied with `by: timeout`. Must run inside a tokio runtime (the timeout is a spawned sleep).
    pub fn open(
        &self,
        thread: &ThreadId,
        mut req: ApprovalRequest,
        timeout: Duration,
    ) -> (RequestId, oneshot::Receiver<ApprovalDecision>) {
        let id = RequestId::new();
        req.request_id = id.clone();
        let (reply, rx) = oneshot::channel();
        let me = self.me.clone();
        let timer_id = id.clone();
        let timer = tokio::spawn(async move {
            tokio::time::sleep(timeout).await;
            if let Some(broker) = me.upgrade() {
                broker.settle_automatically(&timer_id, ApprovedBy::Timeout, None);
            }
        });
        let mut inner = self.inner.lock();
        let seq = inner.next_seq;
        inner.next_seq += 1;
        inner.tell(|| ApprovalNews::Asked(Box::new(OpenApproval { thread: thread.clone(), request: req.clone() })));
        inner.open.insert(id.clone(), Pending { seq, thread: thread.clone(), request: req, reply, timer: Some(timer) });
        (id, rx)
    }

    /// The user's answer (`chat:respond`), with [`Self::allow`] the only way to settle a request with `by: user`. `false` when the id is
    /// unknown or the request was already settled. The reason of a denial goes to the agent behind the fact that the user
    /// denied: alone it would read like the output of what was asked. A question without an answer was skipped, not denied.
    pub fn answer(&self, id: &RequestId, mut d: ApprovalDecision) -> bool {
        let Some(pending) = self.take(id) else {
            return false;
        };
        let kind =
            pending.request.options.iter().find(|o| o.id == d.option_id).map(|o| o.kind).unwrap_or(if d.answers.is_some() {
                OptionKind::Answer
            } else {
                OptionKind::Deny
            });
        let mut note = None;
        if matches!(kind, OptionKind::Deny | OptionKind::Cancel) {
            let why = d.note.as_deref().map(str::trim).filter(|why| !why.is_empty());
            note = why.map(str::to_string);
            // Without any choice or field a question is a yes or no, and its no is one.
            let is_skipped = pending.request.kind == ApprovalKind::Question
                && pending.request.questions.as_ref().is_some_and(|asked| !asked.is_empty());
            d.note = why
                .map(|why| format!("{DENIED} The user's reason: {why}"))
                .or_else(|| is_skipped.then(|| expired::SKIPPED.to_string()));
        }
        let answers = d.answers.clone().filter(|_| kind == OptionKind::Answer && !pending.request.has_secret());
        let outcome = ApprovalOutcome { option_id: d.option_id.clone(), kind, by: ApprovedBy::User, answers, note };
        self.finish(id, pending, d, outcome);
        true
    }

    /// What the user allowed for good with another request covers this one as well: settles it with the option that allows it
    /// once. Nothing for a request without one, or a settled one.
    pub fn allow(&self, id: &RequestId) {
        let mut inner = self.inner.lock();
        let option = |p: &Pending| p.request.options.iter().find(|o| o.kind == OptionKind::AllowOnce).map(|o| o.id.clone());
        let Some(option_id) = inner.open.get(id).and_then(option) else { return };
        let Some(pending) = inner.open.remove(id) else { return };
        drop(inner);
        let decision = ApprovalDecision { option_id: option_id.clone(), ..Default::default() };
        let outcome = ApprovalOutcome { option_id, kind: OptionKind::AllowOnce, by: ApprovedBy::User, answers: None, note: None };
        self.finish(id, pending, decision, outcome);
    }

    /// Denies every open request of `thread` with `by: closed` (thread stopped, archived or deleted). `reason` goes
    /// to the provider as the decision's note.
    pub fn deny_all(&self, thread: &ThreadId, reason: &str) {
        let mut ids: Vec<(u64, RequestId)> = {
            let inner = self.inner.lock();
            inner.open.iter().filter(|(_, p)| &p.thread == thread).map(|(id, p)| (p.seq, id.clone())).collect()
        };
        ids.sort();
        for (_, id) in ids {
            self.settle_automatically(&id, ApprovedBy::Closed, Some(reason));
        }
    }

    /// Settles one request with `by: closed`: whoever asked no longer waits. Nothing for a settled one.
    pub fn close(&self, id: &RequestId, reason: &str) {
        self.settle_automatically(id, ApprovedBy::Closed, Some(reason));
    }

    /// Open requests of `thread` in the order they were opened.
    pub fn pending(&self, thread: &ThreadId) -> Vec<ApprovalRequest> {
        let inner = self.inner.lock();
        let mut open: Vec<&Pending> = inner.open.values().filter(|p| &p.thread == thread).collect();
        open.sort_by_key(|p| p.seq);
        open.into_iter().map(|p| p.request.clone()).collect()
    }

    /// The open requests of all threads in the order they were opened.
    pub fn pending_all(&self) -> Vec<OpenApproval> {
        self.inner.lock().pending_all()
    }

    /// [`Self::pending_all`] and everything that is asked or settled from then on: nothing is missed between the two, and the
    /// news of a request come in their order.
    pub fn watch(&self) -> (Vec<OpenApproval>, mpsc::UnboundedReceiver<ApprovalNews>) {
        let (watcher, news) = mpsc::unbounded_channel();
        let mut inner = self.inner.lock();
        inner.watchers.push(watcher);
        (inner.pending_all(), news)
    }

    /// The thread of an open request.
    pub fn thread_of(&self, id: &RequestId) -> Option<ThreadId> {
        self.inner.lock().open.get(id).map(|p| p.thread.clone())
    }

    fn take(&self, id: &RequestId) -> Option<Pending> {
        self.inner.lock().open.remove(id)
    }

    /// Settles a request with its first `deny` option, else its first `cancel` option (else a bare `deny`). One that ran out
    /// has its own note: the agent must not take it for the user's word.
    fn settle_automatically(&self, id: &RequestId, by: ApprovedBy, note: Option<&str>) {
        let Some(pending) = self.take(id) else {
            return;
        };
        let options = &pending.request.options;
        let (option_id, kind) = options
            .iter()
            .find(|o| o.kind == OptionKind::Deny)
            .or_else(|| options.iter().find(|o| o.kind == OptionKind::Cancel))
            .map(|o| (o.id.clone(), o.kind))
            .unwrap_or_else(|| ("deny".to_string(), OptionKind::Deny));
        let note = note.map(str::to_string);
        let note = note.or_else(|| (by == ApprovedBy::Timeout).then(|| expired::note_for(&pending.request)));
        let decision = ApprovalDecision { option_id: option_id.clone(), note, ..Default::default() };
        let outcome = ApprovalOutcome { option_id, kind, by, answers: None, note: None };
        self.finish(id, pending, decision, outcome);
    }

    fn finish(&self, id: &RequestId, mut pending: Pending, mut decision: ApprovalDecision, outcome: ApprovalOutcome) {
        if let Some(timer) = pending.timer.take() {
            timer.abort();
        }
        decision.by = Some(outcome.by);
        let over = || ApprovalNews::Over { thread: pending.thread.clone(), id: id.clone(), by: outcome.by };
        self.inner.lock().tell(over);
        // The adapter may have gone away (process exited); the outcome is still reported.
        let _ = pending.reply.send(decision);
        (self.on_done)(&pending.thread, id, &outcome);
    }
}

impl Drop for ApprovalBroker {
    fn drop(&mut self) {
        for pending in self.inner.get_mut().open.values_mut() {
            if let Some(timer) = pending.timer.take() {
                timer.abort();
            }
        }
    }
}

/// An open request with somebody waiting for its answer. Dropped before the answer, it closes the request, so no card stays
/// for a call that ended.
pub struct WaitingRequest {
    broker: Arc<ApprovalBroker>,
    id: RequestId,
    decided: oneshot::Receiver<ApprovalDecision>,
}

impl WaitingRequest {
    pub fn new(broker: Arc<ApprovalBroker>, id: RequestId, decided: oneshot::Receiver<ApprovalDecision>) -> WaitingRequest {
        WaitingRequest { broker, id, decided }
    }

    /// The decision; `None` when the broker is gone.
    pub async fn decision(mut self) -> Option<ApprovalDecision> {
        (&mut self.decided).await.ok()
    }
}

impl Drop for WaitingRequest {
    fn drop(&mut self) {
        self.broker.close(&self.id, "the call was cancelled");
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::event::{Answer, ApprovalQuestion};

    type Done = Arc<Mutex<Vec<(ThreadId, RequestId, ApprovalOutcome)>>>;

    fn broker() -> (Arc<ApprovalBroker>, Done) {
        let done: Done = Arc::new(Mutex::new(Vec::new()));
        let sink = done.clone();
        let b = ApprovalBroker::new(Arc::new(move |t: &ThreadId, r: &RequestId, o: &ApprovalOutcome| {
            sink.lock().push((t.clone(), r.clone(), o.clone()));
        }));
        (b, done)
    }

    fn option(id: &str, kind: OptionKind) -> ApprovalOption {
        ApprovalOption { id: id.into(), label: id.into(), kind, label_params: Default::default() }
    }

    fn request_with(options: Vec<ApprovalOption>) -> ApprovalRequest {
        ApprovalRequest {
            request_id: RequestId(String::new()),
            kind: ApprovalKind::Command,
            summary: "run ls".into(),
            details: serde_json::Value::Null,
            options,
            questions: None,
            app: None,
        }
    }

    fn request() -> ApprovalRequest {
        request_with(vec![option("allow", OptionKind::AllowOnce), option("deny", OptionKind::Deny)])
    }

    fn decision(option_id: &str) -> ApprovalDecision {
        ApprovalDecision { option_id: option_id.into(), ..Default::default() }
    }

    #[tokio::test(start_paused = true)]
    async fn answer_delivers_once() {
        let (b, done) = broker();
        let t = ThreadId::new();
        let (id, rx) = b.open(&t, request(), Duration::from_secs(60));
        assert!(b.answer(&id, decision("allow")));
        assert!(!b.answer(&id, decision("allow")));
        assert_eq!(rx.await.unwrap().option_id, "allow");
        assert_eq!(done.lock()[0].2.by, ApprovedBy::User);
        assert!(b.pending(&t).is_empty());
    }

    #[tokio::test(start_paused = true)]
    async fn the_outcome_says_what_was_answered_but_never_beside_a_secret() {
        let (b, done) = broker();
        for secret in [false, true] {
            let question = |id: &str, secret| ApprovalQuestion {
                secret,
                ..ApprovalQuestion::with_options(id, id, &serde_json::Value::Null)
            };
            let mut request = request_with(vec![option("answer", OptionKind::Answer)]);
            (request.kind, request.questions) =
                (ApprovalKind::Question, Some(vec![question("db", false), question("key", secret)]));
            let (id, _rx) = b.open(&ThreadId::new(), request, Duration::from_secs(60));
            let answers = BTreeMap::from([("db".to_string(), Answer::One("sqlite".into()))]);
            b.answer(&id, ApprovalDecision { answers: Some(answers.clone()), ..decision("answer") });
            assert_eq!(done.lock().last().unwrap().2.answers, (!secret).then_some(answers));
        }
    }

    #[tokio::test(start_paused = true)]
    async fn timeout_denies_with_the_first_deny_option() {
        let (b, done) = broker();
        let (_, rx) = b.open(&ThreadId::new(), request(), Duration::from_secs(1800));
        tokio::time::advance(Duration::from_secs(1801)).await;
        assert_eq!(rx.await.unwrap().option_id, "deny");
        assert_eq!(done.lock()[0].2.by, ApprovedBy::Timeout);
    }

    #[tokio::test(start_paused = true)]
    async fn only_a_request_that_ran_out_says_that_nobody_answered() {
        let (b, _) = broker();
        let t = ThreadId::new();
        let question =
            ApprovalRequest { kind: ApprovalKind::Question, ..request_with(vec![option("cancel", OptionKind::Cancel)]) };
        let (_, command) = b.open(&t, request(), Duration::from_secs(60));
        let (_, question) = b.open(&t, question, Duration::from_secs(60));
        let (by_user, denied) = b.open(&t, request(), Duration::from_secs(60));
        b.answer(&by_user, decision("deny"));
        tokio::time::advance(Duration::from_secs(61)).await;
        let (command, question) = (command.await.unwrap().note.unwrap(), question.await.unwrap().note.unwrap());
        assert!(command.contains("Nobody answered") && command.contains("not a decision of the user"), "{command}");
        assert!(question.contains("Nobody answered") && question.contains("easy to undo"), "{question}");
        assert_eq!(denied.await.unwrap().note, None);
    }

    #[tokio::test]
    async fn the_reason_of_a_denial_stands_behind_the_fact_that_the_user_denied() {
        let (b, _) = broker();
        for kind in [ApprovalKind::Command, ApprovalKind::Plan] {
            let note_of = async |option: &str, note: &str| {
                let (id, rx) = b.open(&ThreadId::new(), ApprovalRequest { kind, ..request() }, Duration::from_secs(60));
                b.answer(&id, ApprovalDecision { note: Some(note.into()), ..decision(option) });
                rx.await.unwrap().note
            };
            let told = note_of("deny", " use pnpm\n").await.unwrap();
            assert_eq!(told, "The user denied this. The user's reason: use pnpm");
            assert_eq!(note_of("deny", "  ").await, None);
            assert_eq!(note_of("allow", "fine").await.as_deref(), Some("fine"));
        }
    }

    #[tokio::test]
    async fn the_log_keeps_the_words_of_a_refusal_and_no_others() {
        for (option, note, kept) in [("deny", " use pnpm\n", Some("use pnpm")), ("deny", "  ", None), ("allow", "fine", None)] {
            let (b, done) = broker();
            let (id, _rx) = b.open(&ThreadId::new(), request(), Duration::from_secs(60));
            b.answer(&id, ApprovalDecision { note: Some(note.into()), ..decision(option) });
            assert_eq!(done.lock()[0].2.note.as_deref(), kept);
        }
    }

    #[tokio::test(start_paused = true)]
    async fn deny_all_closes_one_thread_only() {
        let (b, _) = broker();
        let (t1, t2) = (ThreadId::new(), ThreadId::new());
        let (_, rx1) = b.open(&t1, request(), Duration::from_secs(60));
        let (id2, _rx2) = b.open(&t2, request(), Duration::from_secs(60));
        b.deny_all(&t1, "closed");
        assert_eq!(rx1.await.unwrap().option_id, "deny");
        assert_eq!(b.pending(&t2).len(), 1);
        assert_eq!(b.thread_of(&id2), Some(t2));
    }

    #[tokio::test(start_paused = true)]
    async fn open_fills_the_request_id_and_pending_keeps_the_open_order() {
        let (b, _) = broker();
        let t = ThreadId::new();
        let (first, _rx1) = b.open(&t, request(), Duration::from_secs(60));
        let (second, _rx2) = b.open(&t, request(), Duration::from_secs(60));
        let ids: Vec<RequestId> = b.pending(&t).into_iter().map(|r| r.request_id).collect();
        assert_eq!(ids, vec![first, second]);
        assert!(uuid::Uuid::parse_str(ids[0].as_str()).is_ok());
    }

    #[tokio::test(start_paused = true)]
    async fn closing_without_a_deny_option_uses_the_first_cancel_option() {
        let (b, done) = broker();
        let t = ThreadId::new();
        let req = request_with(vec![option("yes", OptionKind::AllowOnce), option("stop", OptionKind::Cancel)]);
        let (id, rx) = b.open(&t, req, Duration::from_secs(60));
        b.deny_all(&t, "thread archived");
        let d = rx.await.unwrap();
        assert_eq!(d.option_id, "stop");
        let done = done.lock();
        assert_eq!((done[0].0.clone(), done[0].1.clone()), (t, id.clone()));
        assert_eq!(
            done[0].2,
            ApprovalOutcome {
                option_id: "stop".into(),
                kind: OptionKind::Cancel,
                by: ApprovedBy::Closed,
                answers: None,
                note: None
            }
        );
        assert!(!b.answer(&id, decision("yes")));
        assert_eq!(b.thread_of(&id), None);
    }

    #[tokio::test(start_paused = true)]
    async fn a_consent_given_elsewhere_allows_once_only_a_request_that_can_be_allowed() {
        let (b, done) = broker();
        let t = ThreadId::new();
        let with = request_with(vec![option("once", OptionKind::AllowOnce), option("deny", OptionKind::Deny)]);
        let (id, rx) = b.open(&t, with, Duration::from_secs(60));
        let (other, _rx) = b.open(&t, request_with(vec![option("deny", OptionKind::Deny)]), Duration::from_secs(60));
        for id in [&id, &other, &id] {
            b.allow(id);
        }
        assert_eq!(rx.await.unwrap().option_id, "once");
        assert_eq!(b.pending(&t).into_iter().map(|r| r.request_id).collect::<Vec<_>>(), [other]);
        let done = done.lock();
        assert_eq!(done.len(), 1);
        assert_eq!((done[0].2.kind, done[0].2.by), (OptionKind::AllowOnce, ApprovedBy::User));
    }

    #[tokio::test(start_paused = true)]
    async fn a_watcher_hears_of_every_request_once_and_in_order() {
        let (b, _) = broker();
        let (t1, t2) = (ThreadId::new(), ThreadId::new());
        let (first, _rx) = b.open(&t1, request(), Duration::from_secs(5));
        let (open, mut news) = b.watch();
        assert_eq!(open.iter().map(|o| (&o.thread, &o.request.request_id)).collect::<Vec<_>>(), [(&t1, &first)]);
        let (second, _rx) = b.open(&t2, request(), Duration::from_secs(60));
        assert_eq!(b.pending_all().iter().map(|o| &o.thread).collect::<Vec<_>>(), [&t1, &t2]);
        b.answer(&second, decision("allow"));
        b.answer(&second, decision("deny"));
        tokio::time::sleep(Duration::from_secs(6)).await;
        let heard: Vec<ApprovalNews> = std::iter::from_fn(|| news.try_recv().ok()).collect();
        let asked = OpenApproval { thread: t2.clone(), request: ApprovalRequest { request_id: second.clone(), ..request() } };
        let over = |thread, id, by| ApprovalNews::Over { thread, id, by };
        assert_eq!(
            heard,
            [ApprovalNews::Asked(Box::new(asked)), over(t2, second, ApprovedBy::User), over(t1, first, ApprovedBy::Timeout)]
        );
        assert!(b.pending_all().is_empty());
        drop(news);
        b.open(&ThreadId::new(), request(), Duration::from_secs(5));
        assert!(b.inner.lock().watchers.is_empty());
    }

    #[tokio::test(start_paused = true)]
    async fn an_answered_request_does_not_time_out_later() {
        let (b, done) = broker();
        let (id, _rx) = b.open(&ThreadId::new(), request(), Duration::from_secs(5));
        assert!(b.answer(&id, decision("allow")));
        tokio::time::advance(Duration::from_secs(10)).await;
        tokio::task::yield_now().await;
        assert_eq!(done.lock().len(), 1);
    }
}
