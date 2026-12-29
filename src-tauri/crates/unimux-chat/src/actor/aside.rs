//! What the user asks of the agent outside of the messages: a summary of the conversation, and a question at its side. A
//! sleeping session wakes for both without a message, so the thread keeps its place in the lists.
use std::sync::atomic::Ordering;

use futures::future::BoxFuture;
use tokio::time::Instant;
use unimux_providers::AgentTransport;

use super::{Actor, Ended, OpenTurn, Phase, Reply, closing, working};
use crate::adapter::{ChatError, ChatErrorCode};
use crate::answer_media::Shown;
use crate::aside::{compact_failed, compacted, is_compact_failure, is_compact_notice, stopped};
use crate::event::{Activity, ContextUse, FailKind, ItemBody, ThreadEvent, TurnOrigin, TurnStatus};
use crate::ids::TurnId;
use crate::notices;
use crate::policy::LiveState;
use crate::redact::redact;
use crate::service::unknown_thread;
use crate::thread::ModelChoice;

/// The answer to a side question, still on its way.
pub(crate) type AsideAnswer = BoxFuture<'static, Result<String, ChatError>>;

/// How the session came to live without a message.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Waking {
    /// The windows show that it starts.
    Seen,
    /// They show what they showed before.
    Hidden,
}

fn refused(message: &str) -> ChatError {
    ChatError::new(ChatErrorCode::Refused, message)
}

/// A part of what the agent says.
fn is_text(event: &ThreadEvent) -> bool {
    match event {
        ThreadEvent::TextDelta { .. } | ThreadEvent::ReasoningDelta { .. } => true,
        ThreadEvent::ItemStarted { item } | ThreadEvent::ItemCompleted { item } => {
            matches!(item.body, ItemBody::AgentMessage { .. } | ItemBody::Reasoning { .. })
        }
        _ => false,
    }
}

impl Actor {
    /// Starts the session of a thread that sleeps. What stands in the way is told to the caller and not in the thread, which
    /// shows after it what it showed before.
    async fn wake(&mut self, how: Waking) -> Result<(), ChatError> {
        self.bury().await;
        if self.adapter.is_some() {
            return Ok(());
        }
        self.forgive_crashes();
        let phase = self.phase;
        let quiet = std::mem::replace(&mut self.quiet, true);
        (self.waking, self.keeps_place) = (Some(how), true);
        let started = match self.prepare_start().await {
            Ok(prepared) => self.try_start(prepared).await,
            Err(e) => Err(e),
        };
        self.waking = None;
        if started.is_err() {
            self.phase = phase;
            // As after a start for a message: what came meanwhile waits for the user.
            self.pump &= !self.stop_waits() && !self.shared.shutting_down.load(Ordering::SeqCst);
        }
        self.refresh_status();
        (self.quiet, self.keeps_place) = (quiet, false);
        self.woke_alone = started.is_ok();
        started
    }

    /// A message came while the session wakes: the start is for it now.
    pub(super) fn wakes_for_message(&mut self) {
        if self.waking.is_some() {
            self.waking = Some(Waking::Seen);
            self.keeps_place = false;
            self.refresh_status();
        }
    }

    /// Whether the thread has a conversation that its agent knows; else the error.
    fn check_conversation(&self) -> Result<(), ChatError> {
        if self.shared.shutting_down.load(Ordering::SeqCst) {
            return Err(closing());
        }
        let thread = self.shared.index.get(&self.thread).ok_or_else(|| unknown_thread(&self.thread))?;
        if thread.archived {
            return Err(refused("the chat is archived"));
        }
        // The session of a branch without an answer does not hold the conversation.
        if thread.provider_session_id.is_none() || self.branch.is_some() {
            return Err(refused("the agent has no conversation yet").with_key(notices::NOTHING_TO_COMPACT));
        }
        Ok(())
    }

    /// See [`crate::service::ChatService::compact`].
    pub(super) async fn on_compact(&mut self) -> Result<(), ChatError> {
        self.bury().await;
        self.check_conversation()?;
        if self.turn.is_some() || !self.approvals.is_empty() {
            return Err(working());
        }
        self.wake(Waking::Seen).await?;
        let can = self.session.as_ref().is_some_and(|s| s.caps.compact != Some(false));
        let Some(adapter) = self.adapter.as_mut().filter(|_| can) else {
            return Err(refused("this agent does not compact by itself"));
        };
        if let Err(e) = adapter.compact().await {
            if e.code == ChatErrorCode::ProcessExited {
                // `sessionEnded` is on its way.
                (self.pump, self.dying) = (false, true);
            }
            return Err(e);
        }
        self.begin_compaction();
        Ok(())
    }

    /// The provider sums up in a turn of its own. The windows see it work and can stop it, but it is no turn of the
    /// conversation: the log has only what the notice says, and no number of a turn goes to it.
    fn begin_compaction(&mut self) {
        self.end_late_texts();
        let id = TurnId(format!("{}:compact:{}", self.thread.0, uuid::Uuid::new_v4()));
        self.turn = Some(OpenTurn {
            id: id.clone(),
            origin: TurnOrigin::User,
            has_user: false,
            is_stopping: false,
            started_ms: self.now(),
            last_text: None,
            has_handed_over: false,
            owes: Vec::new(),
            is_for_agent: false,
            shown: Shown::default(),
            next_item: 1,
            locals: Default::default(),
            compaction: Some(false),
        });
        self.keeps_place = true;
        self.show(ThreadEvent::TurnStarted { turn_id: id, origin: TurnOrigin::User });
        self.show(ThreadEvent::Activity { activity: Activity::Compacting });
        self.refresh_status();
    }

    /// Whether the turn that runs only sums up.
    pub(super) fn is_compacting(&self) -> bool {
        self.turn.as_ref().is_some_and(|turn| turn.compaction.is_some())
    }

    /// Whether `event` is what the agent says while it sums up: that is no message of the conversation.
    pub(super) fn is_said_in_compaction(&self, event: &ThreadEvent) -> bool {
        self.is_compacting() && is_text(event)
    }

    /// The provider says how a summary went, one the user asked for or one of its own.
    pub(super) fn on_notice(&mut self, event: ThreadEvent) {
        let ThreadEvent::Notice { key, .. } = &event else { return };
        if !is_compact_notice(key) {
            return self.show_item(event, &[]);
        }
        if let Some(turn) = self.turn.as_mut() {
            // What the user stopped has not failed.
            let is_stopped = turn.is_stopping && is_compact_failure(key);
            if let Some(is_told) = turn.compaction.as_mut() {
                *is_told = true;
                if is_stopped {
                    return;
                }
            }
        }
        self.tell(event);
        self.take_context();
    }

    fn tell(&mut self, notice: ThreadEvent) {
        if let ThreadEvent::Notice { level, key, params } = notice {
            self.post_notice(level, key, params);
        }
    }

    /// The end of [`Actor::begin_compaction`]. The queue and what the last turn left behind stay as they are.
    pub(super) fn compaction_over(&mut self, turn: OpenTurn, status: TurnStatus) {
        if status != TurnStatus::Completed && !self.approvals.is_empty() {
            self.shared.broker.deny_all(&self.thread, "the turn ended");
        }
        if turn.compaction == Some(false) {
            match &status {
                TurnStatus::Completed => self.tell(compacted(None, None)),
                TurnStatus::Failed { .. } if turn.is_stopping => {}
                TurnStatus::Failed { kind: FailKind::ProcessExited, .. } => {
                    let why = self.shared.deps.tr(notices::CRASHED, &[]);
                    self.tell(compact_failed(&why));
                }
                TurnStatus::Failed { message, .. } => self.tell(compact_failed(&redact(message, &self.secrets()))),
                TurnStatus::Interrupted => {}
            }
        }
        let duration_ms = u64::try_from(self.now() - turn.started_ms).unwrap_or(0);
        self.show(ThreadEvent::TurnEnded { turn_id: turn.id, status: TurnStatus::Completed, duration_ms });
        if let Some(after) = self.stopped.take() {
            self.park(&after);
        }
        self.refresh_status();
        self.keeps_place = false;
        self.snapshot_diagnostics();
        self.note_models();
        self.take_context();
        self.just_ended = Some(Ended::Beside);
        self.flush();
    }

    /// Keeps how full the conversation is, when the adapter knows it anew.
    pub(super) fn take_context(&mut self) {
        if let Some(context) = self.adapter.as_mut().and_then(|adapter| adapter.take_context()) {
            self.note_context(context);
        }
    }

    pub(super) fn note_context(&mut self, context: Option<ContextUse>) {
        // The user took another model: what this one says is not about its window.
        let model = |choice: &ModelChoice| choice.model.clone();
        let is_old =
            self.pending_model.as_ref().is_some_and(|next| self.session.as_ref().is_some_and(|s| model(&s.asked) != model(next)));
        if context.is_none() || !is_old {
            self.shared.set_context(&self.thread, context);
        }
    }

    /// See [`crate::service::ChatService::ask_aside`].
    pub(super) async fn on_ask_aside(
        &mut self,
        question: String,
        before: Vec<(String, String)>,
        reply: Reply<Result<AsideAnswer, ChatError>>,
    ) {
        // Stopped before its time came: no session starts for it.
        if reply.is_closed() {
            return;
        }
        if let Err(e) = self.ready_for_aside().await {
            let _ = reply.send(Err(e));
            return;
        }
        if reply.is_closed() {
            return;
        }
        // An adapter that hands the conversation over reads the log.
        self.flush();
        let Some(adapter) = self.adapter.as_mut() else { return };
        let answer = adapter.ask_aside(question, before);
        self.has_aside = true;
        self.refresh_status();
        if reply.send(Ok(answer)).is_err() {
            self.aside_over();
        }
    }

    async fn ready_for_aside(&mut self) -> Result<(), ChatError> {
        let cannot = || refused("this agent takes no side question");
        self.check_conversation().map_err(|e| ChatError { key: None, ..e })?;
        let provider = self.shared.index.get(&self.thread).map(|t| t.provider);
        let agent = provider.and_then(|p| self.shared.deps.descriptor(&p)).and_then(|d| d.agent);
        if agent.is_none_or(|agent| agent.transport == AgentTransport::Acp) {
            return Err(cannot());
        }
        self.wake(Waking::Hidden).await?;
        match &self.session {
            Some(session) if session.caps.side != Some(false) => Ok(()),
            Some(_) => Err(cannot()),
            None => Err(stopped()),
        }
    }

    /// The side question has its answer, or nobody waits for it any more.
    pub(super) fn aside_over(&mut self) {
        if !std::mem::take(&mut self.has_aside) {
            return;
        }
        if let Some(adapter) = self.adapter.as_mut() {
            adapter.stop_aside();
        }
        self.refresh_status();
        if self.restart.is_some() && self.just_ended.is_none() {
            self.just_ended = Some(Ended::Beside);
        }
    }

    /// Whether the session does something, so that it must not stop now.
    pub(super) fn is_busy(&self) -> bool {
        self.turn.is_some() || !self.approvals.is_empty() || self.has_aside
    }

    /// What the cap and the idle sweep know of the session.
    pub(super) fn live_state(&self) -> Option<LiveState> {
        match self.phase {
            // A search has no session slot yet.
            Phase::Down(_) | Phase::Searching { .. } => None,
            Phase::Starting { .. } => Some(LiveState::Starting),
            Phase::Live if self.is_busy() => Some(LiveState::Busy),
            Phase::Live => Some(LiveState::Idle { since: Instant::now() }),
        }
    }
}
