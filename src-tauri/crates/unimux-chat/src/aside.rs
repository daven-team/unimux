//! What is asked of a chat outside of its messages: the summary of a long one, and a side question, whose answers only the
//! panel shows and nothing keeps.
use std::collections::{BTreeMap, HashMap};
use std::sync::Arc;

use futures::future::BoxFuture;
use parking_lot::Mutex;
use tokio::sync::{Notify, oneshot};

use crate::actor::Cmd;
use crate::adapter::{ChatError, ChatErrorCode, EventSink};
use crate::event::{ItemBody, NoticeLevel, ThreadEvent, TurnStatus};
use crate::ids::ThreadId;
use crate::notices;
use crate::redact::redact;
use crate::service::{ChatService, Shared};

/// The longest side question, in characters (`MAX_ASIDE` in `src/shared/contextUse.ts`).
const MAX_ASIDE: usize = 8_000;
/// How many earlier questions and answers a side question knows.
const MAX_PAIRS: usize = 20;
/// What a reason may take of a notice.
const REASON_CHARS: usize = 300;

/// The notices about a summary. They are no sentences: `cards/NoticeRow.tsx` has their texts.
const COMPACTED: &str = "chat.compacted";
const COMPACTED_PLAIN: &str = "chat.compacted.plain";
const COMPACT_FAILED: &str = "chat.compact.failed";
const COMPACT_NOTHING: &str = "chat.compact.nothing";

/// The conversation is a summary from here on. The numbers only when the provider tells both.
pub(crate) fn compacted(before: Option<u64>, after: Option<u64>) -> ThreadEvent {
    let numbers = before.zip(after).map(|(before, after)| [("before", before), ("after", after)]);
    let key = if numbers.is_some() { COMPACTED } else { COMPACTED_PLAIN };
    let params = numbers.into_iter().flatten().map(|(name, n)| (name.to_string(), n.to_string())).collect();
    ThreadEvent::Notice { level: NoticeLevel::Info, key: key.into(), params }
}

/// There is no summary, and `why` says what the provider says ([`shown_value`] makes it ready). One that finds too little to sum up is no failure.
pub(crate) fn compact_failed(why: &str) -> ThreadEvent {
    let why = why.trim().trim_end_matches('.');
    let said = why.to_lowercase();
    let is_nothing = ["nothing to compact", "no messages to compact", "not enough messages", "already compacted"]
        .iter()
        .any(|s| said.contains(s));
    if is_nothing {
        return ThreadEvent::Notice { level: NoticeLevel::Info, key: COMPACT_NOTHING.into(), params: BTreeMap::new() };
    }
    let params = BTreeMap::from([("reason".to_string(), if why.is_empty() { "?" } else { why }.to_string())]);
    ThreadEvent::Notice { level: NoticeLevel::Warning, key: COMPACT_FAILED.into(), params }
}

/// The provider is done and says nowhere that the conversation is shorter. `said` are the words of the agent, which alone know.
pub(crate) fn compact_unsure(said: &str) -> ThreadEvent {
    let said = said.split_whitespace().collect::<Vec<_>>().join(" ");
    let key = if said.is_empty() { notices::COMPACT_UNSURE } else { notices::COMPACT_SAID };
    let params = Some(said).filter(|said| !said.is_empty()).map(|said| ("said".to_string(), said)).into_iter().collect();
    ThreadEvent::Notice { level: NoticeLevel::Info, key: key.into(), params }
}

/// What a notice about a summary shows of a value: a program or an agent wrote it. The secrets go before the cut, which could
/// leave a part of one that nobody recognises.
pub(crate) fn shown_value(value: &str, secrets: &[String]) -> String {
    let value = redact(value, secrets);
    let mut shown: String = value.chars().take(REASON_CHARS).collect();
    if shown.len() < value.len() {
        shown.push_str("...");
    }
    shown
}

/// Whether the notice `key` says how a summary went.
pub(crate) fn is_compact_notice(key: &str) -> bool {
    let all = [COMPACTED, COMPACTED_PLAIN, COMPACT_FAILED, COMPACT_NOTHING, notices::COMPACT_UNSURE, notices::COMPACT_SAID];
    all.contains(&key)
}

/// Whether it says that there is none.
pub(crate) fn is_compact_failure(key: &str) -> bool {
    key == COMPACT_FAILED
}

fn refused(message: &str) -> ChatError {
    ChatError::new(ChatErrorCode::Refused, message)
}

/// The answer of a question that was stopped.
pub(crate) fn stopped() -> ChatError {
    refused("the side question was stopped")
}

/// `work` on a side question, which ends once the sender is gone.
pub(crate) fn until_stopped(
    work: impl Future<Output = Result<String, ChatError>> + Send + 'static,
) -> (oneshot::Sender<()>, BoxFuture<'static, Result<String, ChatError>>) {
    let (hold, gone) = oneshot::channel::<()>();
    let answer = async move {
        tokio::select! {
            biased;
            _ = gone => Err(stopped()),
            answer = work => answer,
        }
    };
    (hold, Box::pin(answer))
}

/// Hears the answer of a session that is there only for a side question: its last message. Its events reach nobody else.
pub(crate) struct Listener {
    said: Mutex<Option<String>>,
    asked: Mutex<Option<oneshot::Sender<Result<String, ChatError>>>>,
}

impl Listener {
    pub fn new() -> (Arc<Listener>, oneshot::Receiver<Result<String, ChatError>>) {
        let (asked, answer) = oneshot::channel();
        (Arc::new(Listener { said: Mutex::default(), asked: Mutex::new(Some(asked)) }), answer)
    }

    pub fn hear(&self, event: ThreadEvent) {
        let failed = |message: &str| Err(ChatError::new(ChatErrorCode::Failed, message));
        let answer = match event {
            ThreadEvent::ItemCompleted { item } => {
                if let ItemBody::AgentMessage { text, .. } = item.body
                    && !text.trim().is_empty()
                {
                    *self.said.lock() = Some(text.trim().to_string());
                }
                return;
            }
            ThreadEvent::TurnEnded { status, .. } => match status {
                TurnStatus::Completed => {
                    self.said.lock().take().map_or_else(|| failed("the agent gave no answer to the side question"), Ok)
                }
                TurnStatus::Failed { message, .. } => failed(&message),
                TurnStatus::Interrupted => Err(stopped()),
            },
            ThreadEvent::SessionEnded { .. } => Err(ChatError::new(ChatErrorCode::ProcessExited, "the agent ended")),
            _ => return,
        };
        if let Some(asked) = self.asked.lock().take() {
            let _ = asked.send(answer);
        }
    }
}

impl EventSink for Listener {
    fn emit(&self, _: &ThreadId, event: ThreadEvent) {
        self.hear(event);
    }
}

/// What the agent is told with a side question that goes to it as a message: in the question itself, so that the start of the
/// conversation stays the one the provider has in its cache.
pub(crate) fn as_message(question: &str, before: &[(String, String)]) -> String {
    let mut text = String::from(
        "This is a side question of the user about the conversation so far. Only answer it, briefly and in the language of the \
         question. Change nothing, run nothing that changes anything, and do not go on with the work: nothing of this becomes a \
         part of the conversation.\n\n",
    );
    for (question, answer) in before {
        text.push_str(&format!("Earlier side question: {question}\nYour answer: {answer}\n\n"));
    }
    text + "Side question: " + question
}

/// The side questions of all threads. In memory alone.
#[derive(Default)]
pub(crate) struct Asides(Mutex<HashMap<ThreadId, Aside>>);

#[derive(Default)]
struct Aside {
    /// The questions that were answered, the oldest first.
    pairs: Vec<(String, String)>,
    /// Stops the one under way.
    running: Option<Arc<Notify>>,
}

impl Asides {
    fn stop(&self, thread: &ThreadId) {
        if let Some(stop) = self.0.lock().get(thread).and_then(|aside| aside.running.as_ref()) {
            stop.notify_one();
        }
    }

    /// Stops, and forgets what was asked and answered.
    pub fn forget(&self, thread: &ThreadId) {
        self.stop(thread);
        let mut asides = self.0.lock();
        if let Some(aside) = asides.get_mut(thread) {
            aside.pairs.clear();
            if aside.running.is_none() {
                asides.remove(thread);
            }
        }
    }
}

/// The place of the one question under way in `thread`.
struct Running<'a> {
    shared: &'a Shared,
    thread: &'a ThreadId,
    stop: Arc<Notify>,
}

impl<'a> Running<'a> {
    /// With the questions before it. `None`: another one is under way.
    fn begin(shared: &'a Shared, thread: &'a ThreadId) -> Option<(Running<'a>, Vec<(String, String)>)> {
        let mut asides = shared.asides.0.lock();
        let aside = asides.entry(thread.clone()).or_default();
        if aside.running.is_some() {
            return None;
        }
        let stop = Arc::new(Notify::new());
        aside.running = Some(stop.clone());
        Some((Running { shared, thread, stop }, aside.pairs.clone()))
    }
}

impl Drop for Running<'_> {
    fn drop(&mut self) {
        // Before the place is free: the next question comes after it.
        if let Some(actor) = self.shared.actors.lock().get(self.thread) {
            let _ = actor.tx.send(Cmd::AsideOver);
        }
        let mut asides = self.shared.asides.0.lock();
        if let Some(aside) = asides.get_mut(self.thread) {
            aside.running = None;
            if aside.pairs.is_empty() {
                asides.remove(self.thread);
            }
        }
    }
}

impl ChatService {
    /// The agent sums the chat up, so that more fits in. The answer comes once it has begun; how it went is a notice of the
    /// chat. `Busy` while a turn runs; a sleeping chat starts first.
    pub async fn compact(&self, thread: &ThreadId) -> Result<(), ChatError> {
        self.ask(thread, |reply| Cmd::Compact { reply }).await?
    }

    /// One at a time (`Busy`); at most 8000 characters. It may run while the agent works. The messages, the unread mark and the
    /// place in the list stay; a sleeping chat starts first.
    pub async fn ask_aside(&self, thread: &ThreadId, question: String) -> Result<String, ChatError> {
        let question = question.trim().to_string();
        if question.is_empty() || question.chars().count() > MAX_ASIDE {
            return Err(refused("a side question has 1 to 8000 characters"));
        }
        if self.shared().index.get(thread).is_none() {
            return Err(crate::service::unknown_thread(thread));
        }
        let busy = || ChatError::new(ChatErrorCode::Busy, "another side question is under way");
        let (running, before) = Running::begin(self.shared(), thread).ok_or_else(busy)?;
        let asked = question.clone();
        let work = async {
            let answer = self.ask(thread, |reply| Cmd::AskAside { question: asked, before, reply }).await??;
            answer.await
        };
        let answer = tokio::select! {
            biased;
            () = running.stop.notified() => return Err(stopped()),
            answer = work => answer?,
        };
        let mut asides = self.shared().asides.0.lock();
        let pairs = &mut asides.entry(thread.clone()).or_default().pairs;
        pairs.push((question, answer.clone()));
        let old = pairs.len().saturating_sub(MAX_PAIRS);
        pairs.drain(..old);
        Ok(answer)
    }

    /// The question under way answers `Refused`.
    pub async fn stop_aside(&self, thread: &ThreadId) -> Result<(), ChatError> {
        self.shared().asides.stop(thread);
        Ok(())
    }

    /// Stops, and forgets what was asked and answered.
    pub async fn close_aside(&self, thread: &ThreadId) -> Result<(), ChatError> {
        self.shared().asides.forget(thread);
        Ok(())
    }
}

#[cfg(test)]
#[path = "aside_tests.rs"]
mod tests;
