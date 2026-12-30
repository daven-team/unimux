//! The one timer that lets a chat go on by itself: the user arms it on the row of a turn that ended at a usage limit, or lets the
//! agent do so at every limit (`ChatDeps::resumes_by_itself`), and it sends once what their click would send, a minute after the
//! limit is over (`ChatThread::resume_at`, with `resume_by_setting` for one the user did not click).
use std::sync::Arc;
use std::sync::Weak;
use std::sync::atomic::Ordering;
use std::time::Duration;

use crate::actor::Cmd;
use crate::adapter::{Attachment, ChatError, ChatErrorCode, UserInput};
use crate::event::{FailKind, ItemBody, LimitWindow, QueuedMessage, ThreadEvent, TurnStatus};
use crate::ids::{ItemId, ThreadId, TurnId};
use crate::notices;
use crate::policy::CONTINUE_TEXT;
use crate::service::{ChatService, Shared, unknown_thread};
use crate::store::is_live;
use crate::thread::{ChatThread, PersistedEvent};

/// How long after the reset it goes on: the clocks of both sides differ a little.
const AFTER_RESET_MS: i64 = 60_000;
/// One that comes later than this, because unimux was closed or the computer slept, is dropped: the user has moved on.
const TOO_LATE_MS: i64 = 12 * 60 * 60 * 1000;
/// How often the clock of the computer is looked at: it stands still for the timers while the computer sleeps.
const LOOK_EVERY: Duration = Duration::from_secs(30);
/// A turn that unimux itself began and that met a limit again waits by itself only for an end this far away: a provider that says
/// it is over, and refuses, is not asked again and again.
const NEXT_END_MS: i64 = 10 * 60_000;
/// After so many turns in a row that met a limit before the agent did anything, unimux asks the user instead of trying once more.
const MAX_IN_VAIN: usize = 3;
/// What a start of unimux gets first, before the chats go on.
const START_FIRST: Duration = Duration::from_secs(5);

/// The limit windows of the account that the chats of a provider use, as the app read them.
#[derive(Debug, Clone, PartialEq)]
pub struct AccountWindows {
    pub windows: Vec<LimitWindow>,
    /// When (ms); `None` when they are not of the last reading.
    pub read_at: Option<i64>,
}

/// The windows that count one model only.
fn model_of(window: &LimitWindow) -> Option<&'static str> {
    match window.kind.as_str() {
        "7d-opus" => Some("opus"),
        "7d-sonnet" => Some("sonnet"),
        _ => None,
    }
}

/// The word in the name of a model that tells its family.
fn family_of(model: &str) -> Option<&'static str> {
    let name = model.to_ascii_lowercase();
    let known = ["opus", "sonnet", "haiku", "fable", "mythos"].into_iter();
    known.filter_map(|family| name.find(family).map(|at| (at, family))).min().map(|(_, family)| family)
}

/// When (ms) the provider answers `model` again: every window that is used up has to start anew. The window shows the same time
/// (`limitResetAt` in `nextStep.ts`).
fn reset_at(windows: &[LimitWindow], now: i64, model: Option<&str>) -> Option<i64> {
    let full: Vec<_> = windows.iter().filter(|w| w.used_percent >= 100.0 && w.resets_at.saturating_mul(1000) > now).collect();
    let family = model.and_then(family_of);
    let is_general_full = full.iter().any(|w| model_of(w).is_none());
    let counts = |w: &&&LimitWindow| match (model_of(w), family) {
        (None, _) => true,
        (Some(of), Some(family)) => of == family,
        (Some(_), None) => !is_general_full,
    };
    full.iter().filter(counts).map(|w| w.resets_at.saturating_mul(1000)).max()
}

/// What the sessions `reported` at `heard_at`, with what the account says: they know only the windows they heard of. An account
/// that was read later knows better: they may have reported those of another one.
fn windows_now(account: Option<AccountWindows>, reported: Vec<LimitWindow>, heard_at: i64) -> Vec<LimitWindow> {
    let Some(account) = account else { return reported };
    match account.read_at {
        Some(at) if at > heard_at && !account.windows.is_empty() => account.windows,
        _ => reported.into_iter().chain(account.windows).collect(),
    }
}

/// A turn that ended at a usage limit and is the last word of its thread.
#[derive(Debug, PartialEq)]
struct Limited {
    turn: TurnId,
    /// Its message once more when the agent did nothing yet, else the word to go on (`nextInput` in `nextStep.ts`).
    input: UserInput,
    /// The model it says it used.
    model: Option<String>,
}

fn limited_turn(events: &[PersistedEvent]) -> Option<Limited> {
    let newest = events.iter().rev();
    let queue: &[QueuedMessage] = newest
        .clone()
        .find_map(|event| if let ThreadEvent::QueueChanged { items } = &event.event { Some(items) } else { None })
        .map_or(&[], Vec::as_slice);
    let mut end = None;
    for event in newest.clone() {
        match &event.event {
            ThreadEvent::TurnEnded { turn_id, status: TurnStatus::Failed { kind: FailKind::Limit, .. }, .. } => {
                end = Some(turn_id.clone());
                break;
            }
            ThreadEvent::TurnEnded { .. }
            | ThreadEvent::TurnStarted { .. }
            | ThreadEvent::Starting { .. }
            | ThreadEvent::UserMessage { .. } => return None,
            _ => {}
        }
    }
    let turn = end?;
    let (first, own) = (ItemId::of(&turn, 0), format!("{turn}:", turn = turn.as_str()));
    let (mut has_worked, mut is_whole, mut model) = (false, false, None);
    let (mut texts, mut attachments): (Vec<&str>, Vec<&Attachment>) = (Vec::new(), Vec::new());
    for event in newest {
        match &event.event {
            // Thinking alone changed nothing.
            ThreadEvent::ItemStarted { item } | ThreadEvent::ItemCompleted { item } if item.turn_id == turn => {
                has_worked |= !matches!(item.body, ItemBody::Reasoning { .. });
            }
            ThreadEvent::Usage { turn_id, model: used, .. } if *turn_id == turn => model = model.or_else(|| Some(used.clone())),
            ThreadEvent::UserMessage { item_id, text, attachments: files } if item_id.as_str().starts_with(&own) => {
                // One the agent never took is back in the queue, and goes out from there.
                let is_queued = || queue.iter().any(|m| m.text == *text);
                if *item_id == first || !is_queued() {
                    texts.splice(0..0, Some(text.as_str()).filter(|text| !text.is_empty()));
                    attachments.splice(0..0, files);
                }
                is_whole |= *item_id == first;
            }
            ThreadEvent::TurnStarted { turn_id, .. } if *turn_id == turn => break,
            _ => {}
        }
    }
    let input = if has_worked || !is_whole || texts.is_empty() && attachments.is_empty() {
        UserInput { text: CONTINUE_TEXT.into(), attachments: Vec::new() }
    } else {
        UserInput { text: texts.join("\n\n"), attachments: attachments.into_iter().cloned().collect() }
    };
    Some(Limited { turn, input, model })
}

/// How many of the last turns ended at a limit before the agent did anything.
fn tries_in_vain(events: &[PersistedEvent]) -> usize {
    let (mut tries, mut last) = (0, None);
    for event in events.iter().rev() {
        match &event.event {
            ThreadEvent::TurnEnded { turn_id, status: TurnStatus::Failed { kind: FailKind::Limit, .. }, .. } => {
                last = Some(turn_id)
            }
            ThreadEvent::TurnEnded { .. } => break,
            ThreadEvent::ItemStarted { item } | ThreadEvent::ItemCompleted { item }
                if last == Some(&item.turn_id) && !matches!(item.body, ItemBody::Reasoning { .. }) =>
            {
                break;
            }
            ThreadEvent::TurnStarted { turn_id, .. } if last == Some(turn_id) => tries += 1,
            _ => {}
        }
    }
    tries
}

/// The refusal with the message key `why`.
fn refused(why: &str) -> ChatError {
    ChatError::new(ChatErrorCode::Refused, why).with_key(why)
}

/// A window that was used up starts anew by now.
fn is_over(windows: &[LimitWindow], now: i64) -> bool {
    windows.iter().any(|w| w.used_percent >= 100.0 && w.resets_at.saturating_mul(1000) <= now)
}

impl ChatService {
    /// The user lets `thread` go on by itself once the usage limit that ended its last turn is over.
    pub async fn resume_at_reset(&self, thread: &ThreadId) -> Result<(), ChatError> {
        self.arm_at_reset(thread, false, false).await
    }

    /// `by_setting`: no click of the user. `is_again`: unimux itself began the turn that met the limit, so this may be one try
    /// after another.
    async fn arm_at_reset(&self, thread: &ThreadId, by_setting: bool, is_again: bool) -> Result<(), ChatError> {
        let known = self.thread(thread).ok_or_else(|| unknown_thread(thread))?;
        let events = self.read(thread, None).await?.events;
        let limited = limited_turn(&events).filter(|_| !known.archived);
        let limited = limited.ok_or_else(|| refused(notices::GOES_ON_ALREADY))?;
        let at = self.shared().reset_for(&known, limited.model.as_deref())?;
        let is_near = || at - self.shared().deps.now_ms() < NEXT_END_MS;
        if is_again && (is_near() || tries_in_vain(&events) >= MAX_IN_VAIN) {
            return Err(refused(notices::LIMIT_IS_OVER));
        }
        self.shared().arm(thread, at + AFTER_RESET_MS, by_setting)
    }

    pub fn cancel_resume(&self, thread: &ThreadId) -> Result<(), ChatError> {
        self.thread(thread).ok_or_else(|| unknown_thread(thread))?;
        self.shared().forget_resume(thread);
        Ok(())
    }

    /// The user may have taken back that an agent goes on by itself: the timers this choice armed end with it.
    pub fn agent_prefs_changed(&self) {
        let shared = self.shared();
        for thread in shared.index.all() {
            if thread.resume_by_setting && !shared.deps.resumes_by_itself(&thread.agent_ref) {
                shared.forget_resume(&thread.id);
            }
        }
    }

    /// As the windows read the end of the thread.
    async fn limited(&self, thread: &ThreadId) -> Result<Option<Limited>, ChatError> {
        Ok(limited_turn(&self.read(thread, None).await?.events))
    }

    /// The time has come: sends what a click on the row would send. Nothing when the thread went on meanwhile.
    async fn resume(&self, thread: &ThreadId) -> Result<(), ChatError> {
        match self.limited(thread).await? {
            Some(Limited { turn, input, .. }) => self.go_on_by_itself(thread, turn, input).await,
            None => Ok(()),
        }
    }
}

impl Shared {
    /// A turn in a chat of the user ended at a limit; `has_user`: they wrote into it. When they let its agent go on by itself, the
    /// timer is armed as with their click.
    pub(crate) fn arm_by_itself(self: &Arc<Self>, thread: &ChatThread, has_user: bool) {
        if !thread.is_the_users() || !self.deps.resumes_by_itself(&thread.agent_ref) {
            return;
        }
        let (service, thread) = (ChatService::over(self.clone()), thread.id.clone());
        tokio::spawn(async move {
            // Refused when nobody knows the end of the limit or the thread went on: the row asks, as without the choice.
            let _ = service.arm_at_reset(&thread, true, !has_user).await;
        });
    }

    fn reset_for(&self, thread: &ChatThread, used: Option<&str>) -> Result<i64, ChatError> {
        let provider = &thread.provider;
        let (reported, heard_at) = self.limits_heard(provider);
        let windows = windows_now(self.deps.account_windows(provider), reported, heard_at);
        let now = self.deps.now_ms();
        let why = if is_over(&windows, now) { notices::LIMIT_IS_OVER } else { notices::LIMIT_WITHOUT_END };
        reset_at(&windows, now, thread.model.as_deref().or(used)).ok_or_else(|| refused(why))
    }

    fn arm(self: &Arc<Self>, thread: &ThreadId, at: i64, by_setting: bool) -> Result<(), ChatError> {
        let mut is_armed = false;
        // A message may have come since the end of the thread was read.
        self.index.update(thread, |t| {
            is_armed = !is_live(t.status) && !t.archived;
            if is_armed {
                (t.resume_at, t.resume_by_setting) = (Some(at), by_setting);
            }
        });
        if !is_armed {
            return Err(refused(notices::GOES_ON_ALREADY));
        }
        self.index.schedule_save();
        self.watch_resumes(Duration::ZERO);
        Ok(())
    }

    /// The timer of `thread` ends: the user stopped it, or the thread goes on in another way. It keeps its place in the lists.
    pub fn forget_resume(&self, thread: &ThreadId) {
        if self.index.get(thread).is_some_and(|t| t.resume_at.is_some()) {
            self.index.update(thread, |t| (t.resume_at, t.resume_by_setting) = (None, false));
            self.index.schedule_save();
        }
    }

    /// "Stop all agents" also ends the timers of what agents started.
    pub fn forget_resumes_of_agents(&self) {
        for thread in self.index.all().into_iter().filter(|t| t.spawn.is_some()) {
            self.forget_resume(&thread.id);
        }
    }

    /// The timers of the last run: those that are too late end now, and the others go on.
    pub fn take_up_resumes(self: &Arc<Self>) {
        self.take_due(|late| late > TOO_LATE_MS);
        self.watch_resumes(START_FIRST);
    }

    fn has_resumes(&self) -> bool {
        self.index.all().iter().any(|t| t.resume_at.is_some())
    }

    /// Looks at the clock while a timer is armed.
    fn watch_resumes(self: &Arc<Self>, first: Duration) {
        let mut watching = self.watches_resumes.lock();
        if *watching || !self.has_resumes() {
            return;
        }
        *watching = true;
        tokio::spawn(watch(Arc::downgrade(self), first));
    }

    /// The threads as they were when their time had come and `is_it` by as many milliseconds, which stand beside them. Their timer
    /// has ended: each goes off once.
    fn take_due(&self, is_it: impl Fn(i64) -> bool) -> Vec<(ChatThread, i64)> {
        let now = self.deps.now_ms();
        let mut due = Vec::new();
        for thread in self.index.all().into_iter().filter(|t| t.resume_at.is_some()) {
            let mut late = None;
            self.index.update(&thread.id, |t| {
                late = t.resume_at.take_if(|at| *at <= now && is_it(now - *at)).map(|at| now - at);
                t.resume_by_setting &= late.is_none();
            });
            due.extend(late.map(|late| (thread, late)));
        }
        if !due.is_empty() {
            self.index.schedule_save();
        }
        due
    }

    fn fire_resumes(self: &Arc<Self>) {
        for (thread, late) in self.take_due(|_| true) {
            // The choice may have gone just while it armed the timer.
            let is_wanted = !thread.resume_by_setting || self.deps.resumes_by_itself(&thread.agent_ref);
            if late <= TOO_LATE_MS && is_wanted {
                let (service, thread) = (ChatService::over(self.clone()), thread.id);
                tokio::spawn(async move {
                    // No window made this call: the thread itself has to say what kept it from starting. A stop is no failure.
                    if let Err(error) = service.resume(&thread).await
                        && error.key.as_deref() != Some(notices::STOPPED)
                    {
                        let _ = service.shared().dispatch(&thread, Cmd::NotResumed { error });
                    }
                });
            }
        }
    }
}

async fn watch(shared: Weak<Shared>, first: Duration) {
    tokio::time::sleep(first).await;
    loop {
        {
            let Some(shared) = shared.upgrade().filter(|shared| !shared.shutting_down.load(Ordering::SeqCst)) else { return };
            shared.fire_resumes();
            let mut watching = shared.watches_resumes.lock();
            if !shared.has_resumes() {
                *watching = false;
                return;
            }
        }
        tokio::time::sleep(LOOK_EVERY).await;
    }
}

#[cfg(test)]
#[path = "resume_tests.rs"]
mod tests;
