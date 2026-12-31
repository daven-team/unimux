//! Whether the user is there for what an agent does. Every chat and every cell is heard here, always: what an agent does with a
//! program of this computer (`crate::control`) or with the browser needs a turn that the user watches ([`turns`]).
//!
//! Who acts for an agent is a [`Follower`]: it keeps its own consents, stops and refusals, and hears from here when a turn that
//! they stand on is over and when the user wrote. It asks [`Attended::stand`] before each act.

pub mod turns;

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Weak};
use std::time::Instant;

use parking_lot::{Mutex, RwLock};
use unimux_agents::hooks::HookSignal;
use unimux_chat::{AutomationOrigin, ChatService, ChatThread, ThreadId, ThreadObserver, TurnEnd, TurnOrigin};
use unimux_mcp::approval::{thread_key, thread_of};
use unimux_mcp::service::model;

use self::turns::{Cells, Turn};
use crate::cells::CellReport;
use crate::commands::pty::CellEvent;
use crate::context::AppContext;

/// So many agents may stand between the user and the one that acts.
const MAX_CHAIN: usize = 8;

/// Who acts for agents and asks the user first: `unimux_control::Control` has the words of each method. Called without a lock
/// of [`Attended`], and never waits.
pub trait Follower: Send + Sync {
    /// The stops and the refusals of the user so far.
    fn nos(&self) -> u64;
    /// The user stopped `actor` and did not write to it since.
    fn is_stopped(&self, actor: &str) -> bool;
    /// `actor` works for the others of `chain`: itself first, the one the user talks to last.
    fn stands_on(&self, actor: &str, chain: Vec<String>);
    /// The turn of a message of the user began, who had said no `written` times when they wrote it.
    fn turn_began(&self, actor: &str, written: u64);
    /// Nobody watches `actor` any more: what it was allowed goes, and what runs of it ends. A stop and a no stay.
    fn withdraw(&self, actor: &str);
    /// The turn is over, and no other one began.
    fn turn_ended(&self, actor: &str);
    /// The user stops what `actor` does, and with it whoever works on the same.
    fn stop_actor(&self, actor: &str);
    /// Only this one, and the ones that work for it (the Stop of the chat).
    fn stop_chat(&self, actor: &str);
    /// The chat or the cell is gone for good.
    fn closed(&self, actor: &str);
}

/// [`Follower::nos`] of each follower, in the order of [`Attended::follow`].
type Nos = Vec<u64>;

/// Whether the user is there for what an agent does.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Watched {
    Yes,
    /// Nobody, or nobody can tell.
    No,
    /// No turn runs.
    NoTurn,
    /// The user stopped an agent that this one works for.
    Stopped,
}

/// The turns between an agent and the user, its own first, each by its chat or cell and its number.
pub type Basis = Vec<(String, u64)>;

#[derive(Default)]
pub(crate) struct Now {
    /// The chats whose turn runs.
    pub(crate) turns: HashMap<String, Turn>,
    /// The number of the turn that began last in any chat.
    last_turn: u64,
    /// The turns that made the user be there for each agent when it did something last ([`Attended::watched_by`]): what it
    /// was allowed holds as long as every one of them runs.
    basis: HashMap<String, Basis>,
    /// The chats whose next turn unimux begins by itself.
    alone: HashSet<String>,
    /// What the user had stopped and refused in a chat when they wrote to it last ([`Follower::nos`]).
    written: HashMap<String, Nos>,
    cells: Cells<Nos>,
}

impl Now {
    /// Whether all of these turns still run.
    fn runs(&self, basis: &Basis) -> bool {
        basis.iter().all(|(actor, number)| match thread_of(actor) {
            Some(_) => self.turns.get(actor).is_some_and(|turn| turn.number == *number),
            None => self.cells.number(actor) == *number,
        })
    }

    /// The agents that work for `actor` in the turn that runs there.
    fn helpers_of(&self, actor: &str) -> Vec<String> {
        let leans = |basis: &Basis| basis.iter().skip(1).any(|(at, _)| at == actor);
        self.basis.iter().filter(|(_, basis)| leans(basis)).map(|(helper, _)| helper.clone()).collect()
    }

    /// See [`Now::written`]. Of a message from before this start nobody knows, and then nothing is stopped yet.
    fn written_to(&self, actor: &str) -> Nos {
        self.written.get(actor).cloned().unwrap_or_default()
    }
}

pub struct Attended {
    ctx: Weak<AppContext>,
    pub(crate) now: Mutex<Now>,
    /// Never fewer: the place of each is the one of its number in [`Nos`].
    followers: RwLock<Vec<Weak<dyn Follower>>>,
}

/// The one of this run; `None` before [`start`].
pub fn of(ctx: &AppContext) -> Option<Arc<Attended>> {
    ctx.attended.get().cloned()
}

/// Makes the one of this run, and only once: whatever is switched on, it hears from the first turn on.
pub fn start(ctx: &Arc<AppContext>) -> Arc<Attended> {
    let make = || {
        let made = Arc::new(Attended { ctx: Arc::downgrade(ctx), now: Mutex::default(), followers: RwLock::default() });
        made.follow_cells(ctx);
        made
    };
    ctx.attended.get_or_init(make).clone()
}

impl Attended {
    /// `who` hears of every turn from now on.
    pub fn follow(&self, who: Weak<dyn Follower>) {
        self.followers.write().push(who);
    }

    fn tell(&self, tell: impl Fn(&dyn Follower)) {
        let followers = self.followers.read().clone();
        followers.iter().filter_map(Weak::upgrade).for_each(|follower| tell(&*follower));
    }

    fn nos(&self) -> Nos {
        let followers = self.followers.read().clone();
        followers.iter().map(|follower| follower.upgrade().map_or(0, |follower| follower.nos())).collect()
    }

    /// The user wrote to `actor`; `written`: [`Self::nos`] when they did. Who follows only since then stopped nothing by then.
    fn tell_written(&self, actor: &str, written: &Nos) {
        let followers = self.followers.read().clone();
        for (at, follower) in followers.iter().enumerate() {
            if let Some(follower) = follower.upgrade() {
                follower.turn_began(actor, written.get(at).copied().unwrap_or_default());
            }
        }
    }

    fn follow_cells(self: &Arc<Self>, ctx: &AppContext) {
        let me = Arc::downgrade(self);
        let told = |tell: fn(&Self, &str)| {
            let me = me.clone();
            move |cell: &str| _ = me.upgrade().map(|me| tell(&me, cell))
        };
        ctx.cells.on_revoke("attended", told(Self::cell_over));
        ctx.cells.on_forget(
            "attended",
            told(|me, cell| {
                me.cell_over(cell);
                me.closed(cell);
            }),
        );
        // Only the process itself is gone when a cell is killed or started again: no CLI says so any more.
        let of_process = told(Self::cell_over);
        crate::commands::pty::host().on_cell("attended", move |event| match event {
            CellEvent::Spawning { cell }
            | CellEvent::Exited { cell, .. }
            | CellEvent::SpawnFailed { cell }
            | CellEvent::Killed { cell }
            | CellEvent::Lost { cell } => of_process(cell),
            CellEvent::Started { .. } => {}
        });
        // That turn is nobody's, whatever its CLI tells later.
        ctx.cells.on_prompted("attended", told(|me, cell| me.entered(cell, false)));
        let of_cell = me.clone();
        ctx.cells.on_runtime("attended", move |report| {
            if let Some(me) = of_cell.upgrade() {
                me.cell_is(report);
            }
        });
        ctx.hooks.observe(move |signal| {
            if let Some(me) = me.upgrade() {
                me.hears(signal);
            }
        });
    }

    /// What the CLI of a cell says itself.
    pub(crate) fn hears(&self, signal: &HookSignal) {
        let now = Instant::now();
        match signal {
            HookSignal::Hook { cell, event, .. } if event == "prompt" => {
                let written = self.now.lock().cells.prompted(cell, now);
                // The turn before may have been broken off: of that one nothing holds.
                self.turn_over(cell);
                // Only the user takes back a stop or a no, with what they wrote after it.
                if let Some(written) = written {
                    self.tell_written(cell, &written);
                }
            }
            // What goes on in the background after it (`stopbg`) has nobody who watches it.
            HookSignal::Hook { cell, event, .. } if matches!(event.as_str(), "stop" | "stopbg" | "fail") => {
                self.cell_rests(cell, true);
            }
            HookSignal::Codex { cell, .. } => self.cell_rests(cell, false),
            HookSignal::CliExit { cell, .. } => self.cell_over(cell),
            _ => {}
        }
    }

    /// Something was sent to the terminal of a cell: the user wrote it and pressed Enter (`is_users`), or unimux did.
    pub fn entered(&self, cell: &str, is_users: bool) {
        if is_users {
            let nos = self.nos();
            let written = self.now.lock().cells.entered(cell, nos, Instant::now());
            if let Some(written) = written {
                self.tell_written(cell, &written);
            }
            return;
        }
        let is_users = {
            let mut now = self.now.lock();
            now.cells.delivered(cell);
            now.cells.turn(cell) == Some(true)
        };
        if !is_users {
            self.turn_over(cell);
        }
    }

    /// The user pressed Esc or Ctrl+C in the terminal of a cell, or stopped the agents of a grid: the same as the stop of a chat.
    /// Where it only closed a menu, the next word of the user makes up for it.
    pub fn broken_off(&self, cell: &str) {
        if self.now.lock().cells.broken_off(cell) {
            self.tell(|follower| follower.stop_actor(cell));
            self.helpers_rest(cell);
        }
    }

    /// The CLI says that its turn is over, and `all` that it tells every prompt too.
    fn cell_rests(&self, cell: &str, all: bool) {
        self.now.lock().cells.ended(cell, all, Instant::now());
        self.turn_over(cell);
    }

    /// The CLI of a cell ended, or the cell is closed: what the user stopped stays stopped until they write.
    pub(crate) fn cell_over(&self, cell: &str) {
        self.now.lock().cells.gone(cell);
        self.turn_over(cell);
    }

    /// What the window of a cell sees. Work after rest is no word of the user: a CLI goes on by itself too.
    pub(crate) fn cell_is(&self, report: &CellReport) {
        if report.status == "exited" || report.cli_ended {
            self.cell_over(&report.cell);
        }
    }

    /// What a call of `actor` stands on: the turns that make the user be there. What was allowed in other turns is gone, and a turn
    /// that ends from here on takes the call with it. `who` begins the call then, and looks at [`Self::runs`] right after: whatever
    /// of them ended before is seen there, and everything later withdraws `actor`. That `who` stopped `actor` itself is not said here,
    /// only that it stopped one of those it works for. An error is never [`Watched::Yes`].
    pub fn stand(&self, who: &dyn Follower, actor: &str) -> Result<Basis, Watched> {
        let mut basis = Basis::new();
        match self.watched_by(who, actor, &mut basis) {
            Watched::Yes => {}
            why => return Err(why),
        }
        let before = self.now.lock().basis.insert(actor.to_string(), basis.clone());
        if before.is_some_and(|before| before != basis) {
            self.tell(|follower| follower.withdraw(actor));
        }
        self.tell(|follower| follower.stands_on(actor, basis.iter().map(|(at, _)| at.clone()).collect()));
        Ok(basis)
    }

    /// Whether all of these turns still run.
    pub fn runs(&self, basis: &Basis) -> bool {
        self.now.lock().runs(basis)
    }

    /// Whether the user is there for what `actor` does now. A helper has the turn of the agent that made it, up to the one the
    /// user talks to; nobody is there for a routine, a workflow, or an agent whose maker is gone. `basis` gets the turns that
    /// make it so, and `who` knows what the user stopped.
    pub(crate) fn watched_by(&self, who: &dyn Follower, actor: &str, basis: &mut Basis) -> Watched {
        let Some(ctx) = self.ctx.upgrade() else { return Watched::No };
        let (mut at, mut seen, mut is_there) = (actor.to_string(), HashSet::new(), false);
        while seen.len() < MAX_CHAIN && seen.insert(at.clone()) {
            let is_first = at == actor;
            if !is_first && !is_there && who.is_stopped(&at) {
                return Watched::Stopped;
            }
            let Some(thread) = thread_of(&at) else {
                let (turn, number) = {
                    let now = self.now.lock();
                    (now.cells.turn(&at), now.cells.number(&at))
                };
                if !is_there {
                    basis.push((at.clone(), number));
                }
                return match turn {
                    _ if model::find(&ctx.state.get(), &at).is_none() => Watched::No,
                    _ if is_there => Watched::Yes,
                    Some(true) => Watched::Yes,
                    None if is_first => Watched::NoTurn,
                    _ => Watched::No,
                };
            };
            let chat = crate::chat_wiring::chat_if_running(&ctx);
            let thread = chat.and_then(|chat| chat.thread(&ThreadId(thread.to_string()))).filter(|thread| !thread.archived);
            let Some(thread) = thread else { return Watched::No };
            if matches!(thread.automation, Some(AutomationOrigin::Routine { .. } | AutomationOrigin::Workflow { .. })) {
                return Watched::No;
            }
            let turn = self.now.lock().turns.get(&at).copied();
            if let Some(turn) = turn.filter(|_| !is_there) {
                basis.push((at.clone(), turn.number));
            }
            is_there |= turn.is_some_and(|turn| turn.is_users);
            if !is_there {
                match turn.map(|turn| turn.origin) {
                    None if is_first => return Watched::NoTurn,
                    // Of the agent that made it, or of its own CLI.
                    Some(TurnOrigin::Agent) => {}
                    _ => return Watched::No,
                }
            }
            at = match thread.spawn {
                Some(spawn) => match (spawn.by_thread_id, spawn.by_cell_id) {
                    (Some(thread), _) => thread_key(&thread),
                    (None, Some(cell)) => cell,
                    (None, None) => return Watched::No,
                },
                None if is_there => return Watched::Yes,
                None => return Watched::No,
            };
        }
        Watched::No
    }

    /// The agent of a chat has a word of the user, who had said no `written` times when they wrote it. Whom it works for is told
    /// first: what the user said to one of those meanwhile is for it too.
    fn user_said(&self, actor: &str, written: &Nos) {
        let chat = self.ctx.upgrade().and_then(|ctx| crate::chat_wiring::chat_if_running(&ctx));
        let mut chain = vec![actor.to_string()];
        while let Some(thread) = chain.last().filter(|_| chain.len() < MAX_CHAIN).and_then(|at| thread_of(at)) {
            let spawn = chat.as_ref().and_then(|chat| chat.thread(&ThreadId(thread.to_string()))).and_then(|thread| thread.spawn);
            let maker = spawn.and_then(|spawn| spawn.by_thread_id.map(|id| thread_key(&id)).or(spawn.by_cell_id));
            let Some(maker) = maker.filter(|maker| !chain.contains(maker)) else { break };
            chain.push(maker);
        }
        self.tell(|follower| follower.stands_on(actor, chain.clone()));
        self.tell_written(actor, written);
    }

    /// The turn of `actor` is over, also when the next one began already: what the user allowed in it is gone, for the agent and
    /// for the ones that work for it.
    fn turn_over(&self, actor: &str) {
        self.tell(|follower| follower.withdraw(actor));
        self.helpers_rest(actor);
    }

    /// The agents that work for `actor` have nobody any more.
    fn helpers_rest(&self, actor: &str) {
        let helpers = self.now.lock().helpers_of(actor);
        helpers.iter().for_each(|helper| self.tell(|follower| follower.withdraw(helper)));
    }

    /// The chat or the cell is gone for good, with all there is about it.
    fn closed(&self, actor: &str) {
        {
            let mut now = self.now.lock();
            now.written.remove(actor);
            now.alone.remove(actor);
            now.basis.remove(actor);
            now.cells.forget(actor);
        }
        self.tell(|follower| follower.closed(actor));
    }

    /// The session of a chat ended, or it is archived: nothing that runs of it counts. What the user stopped stays stopped.
    pub fn chat_rests(&self, actor: &str) {
        self.now.lock().turns.remove(actor);
        self.turn_over(actor);
    }

    /// The user stops the agents of many chats and cells: these may take their time to end, what they do ends now.
    pub fn stop_chat(&self, actor: &str) {
        self.tell(|follower| follower.stop_chat(actor));
    }

    /// Hears the turns of the chats.
    pub fn follow_chats(self: &Arc<Self>, chat: &Arc<ChatService>) {
        chat.observe(Arc::new(Turns(Arc::downgrade(self))));
        let me = Arc::downgrade(self);
        chat.on_threads(Arc::new(move |upserts, removed| {
            let Some(me) = me.upgrade() else { return };
            for thread in upserts.iter().filter(|thread| thread.archived) {
                me.chat_rests(&thread_key(&thread.id.0));
            }
            for thread in removed {
                let actor = thread_key(thread);
                me.chat_rests(&actor);
                me.closed(&actor);
            }
        }));
    }
}

pub(crate) struct Turns(pub(crate) Weak<Attended>);

impl ThreadObserver for Turns {
    fn begins_alone(&self, thread: &ThreadId) {
        if let Some(me) = self.0.upgrade() {
            me.now.lock().alone.insert(thread_key(&thread.0));
        }
    }

    fn turn_started(&self, thread: &ThreadId, origin: TurnOrigin, _text: &str) {
        let Some(me) = self.0.upgrade() else { return };
        let actor = thread_key(&thread.0);
        let written = {
            let mut now = me.now.lock();
            let is_users = !now.alone.remove(&actor) && matches!(origin, TurnOrigin::User | TurnOrigin::Queue);
            now.last_turn += 1;
            let number = now.last_turn;
            now.turns.insert(actor.clone(), Turn { origin, is_users, number });
            is_users.then(|| now.written_to(&actor))
        };
        // Only the user takes back a stop or a no, and what they allowed is for the one turn.
        me.turn_over(&actor);
        if let Some(written) = written {
            me.user_said(&actor, &written);
        }
    }

    fn user_wrote(&self, thread: &ThreadId) {
        if let Some(me) = self.0.upgrade() {
            let actor = thread_key(&thread.0);
            let nos = me.nos();
            me.now.lock().written.insert(actor, nos);
        }
    }

    fn message_joined(&self, thread: &ThreadId, _text: &str) {
        if let Some(me) = self.0.upgrade() {
            let actor = thread_key(&thread.0);
            let written = {
                let mut now = me.now.lock();
                if let Some(turn) = now.turns.get_mut(&actor) {
                    turn.is_users = true;
                }
                now.written_to(&actor)
            };
            me.user_said(&actor, &written);
        }
    }

    fn turn_ended(&self, end: &TurnEnd) {
        let Some(me) = self.0.upgrade() else { return };
        let actor = thread_key(&end.thread.id.0);
        me.now.lock().turns.remove(&actor);
        me.tell(|follower| follower.turn_ended(&actor));
        me.helpers_rest(&actor);
    }

    /// The provider may take its time to end the turn; what the agent does with a program ends now.
    fn stop_ordered(&self, thread: &ThreadId) {
        if let Some(me) = self.0.upgrade() {
            let actor = thread_key(&thread.0);
            // Maybe an agent stops the one it made.
            me.stop_chat(&actor);
            me.helpers_rest(&actor);
        }
    }

    fn status_changed(&self, _thread: &ChatThread) {}
}

#[cfg(test)]
#[path = "tests.rs"]
mod tests;
