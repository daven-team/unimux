//! The one question about the pause of automation. An agent of the user wants to start work while everything is paused, or made
//! something that would now run by itself: the user is asked there and then, and with a yes the same call goes on. An agent never
//! ends a pause itself.
//!
//! Nobody is asked twice in a turn: not after a no, and not when the user paused everything while the agent worked. What a
//! routine, a workflow or another agent started asks nothing: it hears that automation is paused.

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Weak};

use parking_lot::Mutex;
use serde_json::{Value, json};
use unimux_chat::orchestration::{ThreadObserver, TurnEnd};
use unimux_chat::{AutomationOrigin, ThreadId, TurnOrigin};
use unimux_mcp::approval::thread_key;
use unimux_mcp::apptools::{Said, THREAD_ACTOR_PREFIX};
use unimux_mcp::service::model::{self, Stand};
use unimux_mcp::service::{AutomationService, PAUSED};
use unimux_mcp::{AppCall, ConfirmText, OpError};

use super::AppBridge;
use super::caller::{CallerKind, caller_of};
use super::routines::WAKES;
use crate::context::AppContext;
use crate::routines::routines_on;

// Polish keys of `src/shared/automationsMessages.ts`.
const RESUME_ASK: &str = "Wznowić automatyzacje?";
const HELD_NOW: &str = "Są wstrzymane, więc to teraz nie ruszy.";
const HELD_LATER: &str = "Zapisane, ale automatyzacje są wstrzymane, więc samo nie ruszy.";
const RESUME: &str = "Wznów";
const NOT_NOW: &str = "Nie teraz";

/// What the agent hears when the pause stays.
pub const KEPT: &str =
    "The automations stay paused, so this did not start. Go on without it; do not send the user anywhere to resume them.";

/// What has to go on.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Needs {
    /// The work of an agent that was asked for now.
    Start,
    /// An automation that starts by itself.
    Clock,
    /// The refresh of a card.
    Refresh,
    /// A wait that wakes an agent.
    Wake,
}

impl Needs {
    pub fn held(self, state: &Value) -> bool {
        match self {
            Needs::Clock => model::paused(state) || !routines_on(state),
            Needs::Start | Needs::Refresh | Needs::Wake => model::paused(state),
        }
    }

    /// What stands below the question: what was made is there already, only work that was asked for now does not start.
    fn text(self) -> &'static str {
        if self == Needs::Start { HELD_NOW } else { HELD_LATER }
    }
}

/// Who was asked, and in which turn.
#[derive(Default)]
pub struct Pauses {
    book: Mutex<Book>,
}

#[derive(Default)]
struct Book {
    last_turn: u64,
    /// The turns of the threads that work, and who began them.
    turns: HashMap<String, (u64, By)>,
    /// Who began the last turn of each thread, also once it is over.
    last: HashMap<String, By>,
    /// The threads whose next turn unimux itself goes on with.
    goes_on: HashSet<String>,
    /// The cells that got their prompt from an automation: the turn of it, and the id of the run.
    alone: HashMap<String, (u64, String)>,
    /// Who is not asked any more in this turn.
    kept: HashMap<String, u64>,
    /// Held while an agent waits for the answer: its other calls wait for the same one.
    asking: HashMap<String, Arc<tokio::sync::Mutex<()>>>,
}

/// Who began a turn, or wrote into it last.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum By {
    User,
    /// Another agent, whose words are none of the user, also in a chat of theirs.
    Agent,
    Other,
}

impl Pauses {
    /// `by`: `None` when nobody wrote for the turn, so it belongs to whoever began the one before it. `before` says that of a
    /// turn of an earlier run.
    fn begins(&self, thread: &str, by: Option<By>, before: impl FnOnce() -> By) {
        let mut book = self.book.lock();
        let actor = thread_key(thread);
        let goes_on = book.goes_on.remove(&actor);
        let by = by.filter(|_| !goes_on).or_else(|| book.last.get(&actor).copied()).unwrap_or_else(before);
        book.last_turn += 1;
        let turn = book.last_turn;
        book.last.insert(actor.clone(), by);
        book.turns.insert(actor, (turn, by));
    }

    fn ends(&self, thread: &str) {
        let mut book = self.book.lock();
        let actor = thread_key(thread);
        book.turns.remove(&actor);
        book.kept.remove(&actor);
        book.asking.remove(&actor);
    }

    pub(crate) fn turn_of(&self, actor: &str, team: Option<&AutomationService>) -> Option<u64> {
        match actor.starts_with(THREAD_ACTOR_PREFIX) {
            true => self.book.lock().turns.get(actor).map(|(turn, _)| *turn),
            false => Some(team.map_or(0, |team| team.statuses.rests(actor))),
        }
    }

    pub(crate) fn is_by_user(&self, actor: &str) -> bool {
        self.book.lock().turns.get(actor).is_some_and(|(_, by)| *by == By::User)
    }

    /// Between two turns too: what the last one left in the background still calls.
    fn is_by_agent(&self, actor: &str) -> bool {
        let book = self.book.lock();
        let by = book.turns.get(actor).map(|(_, by)| by).or_else(|| book.last.get(actor));
        by == Some(&By::Agent)
    }

    /// The CLI of a cell took the prompt of a run: until its turn ends, or the user writes there, it works for that run.
    pub fn works_alone(&self, cell: &str, run_id: &str, team: &AutomationService) {
        // Its turn was over before anybody looked.
        if team.statuses.get(cell).as_deref() != Some("ready") {
            self.book.lock().alone.insert(cell.to_string(), (team.statuses.rests(cell), run_id.to_string()));
        }
    }

    /// The user sent something to the agent of the cell.
    pub fn user_wrote(&self, cell: &str) {
        self.book.lock().alone.remove(cell);
    }

    /// The run a cell works for now.
    fn run_in(&self, cell: &str, team: &AutomationService) -> Option<String> {
        let book = self.book.lock();
        book.alone.get(cell).filter(|(turn, _)| *turn == team.statuses.rests(cell)).map(|(_, run)| run.clone())
    }

    fn keep(&self, actor: &str, turn: Option<u64>) {
        if let Some(turn) = turn {
            self.book.lock().kept.insert(actor.to_string(), turn);
        }
    }

    fn is_kept(&self, actor: &str, turn: Option<u64>) -> bool {
        turn.is_some() && self.book.lock().kept.get(actor).copied() == turn
    }

    fn asking(&self, actor: &str) -> Arc<tokio::sync::Mutex<()>> {
        self.book.lock().asking.entry(actor.to_string()).or_default().clone()
    }

    /// The user began or ended a pause. Whoever works at its begin is not to ask at once whether to end it.
    pub(super) fn follow(&self, previous: &Value, next: &Value, team: Option<&AutomationService>) {
        if model::paused(previous) == model::paused(next) {
            return;
        }
        let cells = team.filter(|_| model::paused(next)).map(|team| (team.statuses.working(), team));
        let cells = cells.into_iter().flat_map(|(cells, team)| cells.into_iter().map(|cell| (team.statuses.rests(&cell), cell)));
        let cells: Vec<_> = cells.collect();
        let book = &mut *self.book.lock();
        book.kept.clear();
        if model::paused(next) {
            book.kept.extend(book.turns.iter().map(|(actor, (turn, _))| (actor.clone(), *turn)));
            book.kept.extend(cells.into_iter().map(|(turn, cell)| (cell, turn)));
        }
    }
}

/// Tells the turns of the chats to [`Pauses`].
pub struct TurnObserver(Weak<AppContext>);

impl TurnObserver {
    pub fn new(ctx: &Arc<AppContext>) -> Arc<Self> {
        Arc::new(Self(Arc::downgrade(ctx)))
    }
}

impl ThreadObserver for TurnObserver {
    fn begins_alone(&self, thread: &ThreadId) {
        if let Some(ctx) = self.0.upgrade() {
            ctx.pauses.book.lock().goes_on.insert(thread_key(&thread.0));
        }
    }

    fn turn_started(&self, thread: &ThreadId, origin: TurnOrigin, text: &str) {
        if let Some(ctx) = self.0.upgrade() {
            let by = match origin {
                TurnOrigin::User | TurnOrigin::Queue => Some(By::User),
                // Without a text the CLI began the turn itself, after a command of the turn before. What an agent waited for goes
                // on with the turn that set the wait.
                TurnOrigin::Agent => (!text.is_empty()).then_some(By::Agent),
                TurnOrigin::Wait => None,
                _ => Some(By::Other),
            };
            let before = || {
                let thread = crate::chat_wiring::chat_if_running(&ctx).and_then(|chat| chat.thread(thread));
                if thread.is_some_and(|t| t.talk.chain > 0) { By::Agent } else { By::Other }
            };
            ctx.pauses.begins(&thread.0, by, before);
        }
    }

    /// New words of the user may be about just that.
    fn message_joined(&self, thread: &ThreadId, text: &str) {
        self.turn_started(thread, TurnOrigin::User, text);
    }

    fn turn_ended(&self, end: &TurnEnd) {
        if let Some(ctx) = self.0.upgrade() {
            ctx.pauses.ends(&end.thread.id.0);
        }
    }
}

/// `Ok` once nothing holds what the call `needs`, whoever ended the pause and wherever. An error says to the agent why it stays.
pub async fn resume(bridge: &AppBridge, call: &AppCall, needs: Needs) -> Result<(), OpError> {
    let goes = || !needs.held(&bridge.state());
    if goes() {
        return Ok(());
    }
    if !is_users(bridge, &call.cell).await {
        return Err(OpError::message(PAUSED));
    }
    let (ctx, team) = (bridge.ctx()?, bridge.automation());
    let stays = || Err(OpError::message(KEPT));
    let asking = ctx.pauses.asking(&call.cell);
    let _one = tokio::select! {
        one = asking.lock() => one,
        () = call.gone.cancelled() => return stays(),
    };
    let turn = ctx.pauses.turn_of(&call.cell, team.as_deref());
    // The answer to another call of the agent may be the one to this.
    if goes() {
        return Ok(());
    }
    if ctx.pauses.is_kept(&call.cell, turn) {
        return stays();
    }
    let mut changes = ctx.state.watch();
    let ended = async {
        while !goes() {
            if changes.changed().await.is_err() {
                std::future::pending::<()>().await;
            }
        }
    };
    let mut question = ConfirmText::new(RESUME_ASK, "").note(needs.text(), []);
    question.buttons = Some((RESUME, NOT_NOW));
    if needs == Needs::Clock && !routines_on(&bridge.state()) {
        question = question.note(WAKES, []);
    }
    let said = tokio::select! {
        biased;
        // The question goes with this.
        () = ended => return Ok(()),
        said = bridge.confirm_texts(&call.cell, vec![question]) => said,
        () = call.gone.cancelled() => return stays(),
    };
    match said {
        Said::Yes => end(&ctx, needs),
        Said::Refused(reason) => {
            ctx.pauses.keep(&call.cell, turn);
            Err(OpError::message(format!("{KEPT} {reason}")))
        }
        Said::YesForTurn | Said::No | Said::Nothing => {
            ctx.pauses.keep(&call.cell, turn);
            stays()
        }
    }
}

/// The user's yes. Automations that start by themselves are turned on only by a question that said so.
fn end(ctx: &AppContext, needs: Needs) -> Result<(), OpError> {
    let go_on = |state: &Value| {
        let mut next = state.clone();
        model::end_pause(&mut next);
        if needs == Needs::Clock
            && let Some(settings) = next.get_mut("settings").and_then(Value::as_object_mut)
        {
            settings.insert("routinesEnabled".into(), json!(true));
        }
        Ok(next)
    };
    ctx.state.change(go_on, None, false).map(|_| ()).map_err(OpError::message)
}

/// An agent that the user started, not one that a routine, a workflow or another agent did, unless the user writes to that now.
async fn is_users(bridge: &AppBridge, actor: &str) -> bool {
    let Some(caller) = caller_of(bridge, actor).await else { return false };
    match caller.kind {
        CallerKind::Thread => {
            let by_user = || bridge.ctx().is_ok_and(|ctx| ctx.pauses.is_by_user(actor));
            let by_agent = || bridge.ctx().is_ok_and(|ctx| ctx.pauses.is_by_agent(actor));
            caller.user_started && !caller.automated && !by_agent() || by_user()
        }
        CallerKind::Cell => {
            model::stand_in(&bridge.state(), actor) != Some(Stand::Started) && run_in_cell(bridge, actor).is_none()
        }
    }
}

fn run_in_cell(bridge: &AppBridge, cell: &str) -> Option<String> {
    bridge.ctx().ok()?.pauses.run_in(cell, &*bridge.automation()?)
}

/// Whether a pause does not concern what the agent does now: it works for the user, or in a run that they started themselves
/// during this pause.
pub async fn is_attended(bridge: &AppBridge, actor: &str) -> bool {
    if is_users(bridge, actor).await {
        return true;
    }
    let Ok(ctx) = bridge.ctx() else { return false };
    let Some(thread) = actor.strip_prefix(THREAD_ACTOR_PREFIX) else {
        let (Some(run), Some(service)) = (run_in_cell(bridge, actor), ctx.routines.get()) else { return false };
        return service.engine.is_by_hand(&run) || service.workflows.runner.is_by_hand(&run);
    };
    let id = thread;
    let thread = crate::chat_wiring::chat_if_running(&ctx).and_then(|chat| chat.thread(&ThreadId(id.to_string())));
    let (Some(origin), Some(service)) = (thread.and_then(|thread| thread.automation), ctx.routines.get()) else { return false };
    match origin {
        AutomationOrigin::Routine { run_id, .. } => service.is_by_hand(id, &run_id),
        AutomationOrigin::Workflow { run_id, .. } => service.workflows.runner.is_by_hand(&run_id),
        _ => false,
    }
}

#[cfg(test)]
#[path = "pause_tests.rs"]
mod tests;
