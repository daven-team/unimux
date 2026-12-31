//! What the dock shows and what a click on it means. It has the pinned agents (until the user pins some, the three used last),
//! a line, those who work, need the user, failed or have an answer nobody read, one seat for the agents in terminals, and the
//! plus. No call of the system: [`Dock::view`] gets what is true now and says in [`Dock::due`] when it wants to be asked again.
//!
//! What stands on the dock never moves under the pointer: nobody comes, goes or changes places until it has left.

use std::collections::{HashMap, HashSet};

use serde_json::json;
use unimux_accounts::localtime::local_fields;
use unimux_accounts::notice_text::{locale_day, locale_time};
use unimux_chat::attention::{Seen, ThreadState, of_thread};
use unimux_chat::mains::main_chat_of;
use unimux_chat::{AskKind, ChatThread, FailKind, Standstill, ThreadId, ThreadStatus};
use unimux_core::i18n::translate;
use unimux_platform::screen::Monitor;

use super::island_model::tomorrow;
use super::life::{Kind, Spotted};
use super::place;
use super::service::{Agent, Deed, Facts};
use super::store::DockChoice;
use super::view::{DockView, DockWord, Face, Labels, Mood, NEW, Note, Seat, State, TERMINALS, Terminals};
use crate::commands::os::NoticeTarget;

/// More faces than this are a number.
const MOST: usize = 8;
/// The seats of somebody who has pinned nobody.
const USED_LAST: usize = 3;
/// A visitor stays this long after there is nothing more to say.
const LEAVES_MS: i64 = 10_000;
/// The pointer rests on the handle this long before the dock comes out, and is gone for so long before it goes back.
const REST_MS: i64 = 150;
const AWAY_MS: i64 = 700;
/// The way behind the edge (`--slide` of dock.css), before the window is cut to what is left.
const SLIDE_MS: i64 = 160;
/// The line beside a dock that shows up for the first time, and the one in the place of a dock the user has just hidden.
const FIRST_MS: i64 = 6_000;
/// A pointer that lies there keeps the first line no longer than this.
const FIRST_MOST_MS: i64 = 12_000;
const GOODBYE_MS: i64 = 4_000;
/// The dock the user has just asked for stays so long over a window, so they see where it goes.
const ASKED_MS: i64 = 5_000;
const HOUR_MS: i64 = 3_600_000;

/// An agent that has something on the dock: its chats, and those it started as copies of itself that wait for the user.
struct Group<'a> {
    agent: &'a Agent,
    chats: Vec<&'a ChatThread>,
    copies: Vec<&'a ChatThread>,
    /// The user has worked with it: an automation alone does not make it one of those used last.
    is_used: bool,
}

fn needs(thread: &ChatThread, seen: Seen) -> bool {
    of_thread(&ThreadState::from(thread), seen).counts
}

fn waits_since(thread: &ChatThread) -> i64 {
    thread.missed.as_ref().map_or(thread.updated_at, |missed| missed.at)
}

fn is_working(thread: &ChatThread) -> bool {
    matches!(thread.status, ThreadStatus::Working | ThreadStatus::Starting | ThreadStatus::Resuming)
}

fn state_of(thread: &ChatThread) -> State {
    if thread.needs_you || thread.asks.is_some() || thread.status == ThreadStatus::NeedsYou {
        let is_question = thread.asks.as_ref().is_some_and(|ask| ask.kind == AskKind::Question);
        return if is_question { State::Question } else { State::Permission };
    }
    let is_limited = thread.standstill == Some(Standstill::Limit) || thread.unseen_failure == Some(FailKind::Limit);
    match () {
        () if thread.unseen_failure.is_some() && !is_limited => State::Failed,
        () if is_working(thread) => State::Working,
        () if thread.missed.is_some() => State::Missed,
        () if is_limited || thread.resume_at.is_some() => State::Limit,
        () if thread.standstill.is_some() => State::CutOff,
        () if thread.letters() > 0 => State::Done,
        () => State::Rest,
    }
}

/// The most urgent first (`urgency` of chatList.ts). A limit passes by itself and may stand in one chat for days: it hides
/// nothing that another chat has to say.
fn urgency(state: State) -> u8 {
    match state {
        State::Question | State::Permission => 0,
        State::Failed => 1,
        State::Working => 2,
        State::Missed | State::CutOff => 3,
        State::Done => 4,
        State::Limit => 5,
        State::Rest => 6,
    }
}

/// One thing a chat has to say: its state, how many answers nobody read, and since when it waits for the user.
type News = (ThreadId, State, u32, i64);

fn news_of(thread: &ChatThread) -> Option<News> {
    let state = state_of(thread);
    let since = if needs(thread, Seen::default()) { waits_since(thread) } else { 0 };
    (!matches!(state, State::Rest | State::Limit)).then(|| (thread.id.clone(), state, thread.letters(), since))
}

fn mood_of(state: State) -> Mood {
    match state {
        State::Working => Mood::Working,
        State::Question | State::Permission | State::Missed | State::CutOff => Mood::Waiting,
        State::Done => Mood::Done,
        State::Failed => Mood::Worried,
        State::Limit => Mood::Asleep,
        State::Rest => Mood::Idle,
    }
}

impl<'a> Group<'a> {
    /// The chat of it that has waited for the user the longest.
    fn longest_wait(&self, watched: &HashSet<ThreadId>) -> Option<&'a ChatThread> {
        let waits = |thread: &&&ChatThread| needs(thread, Seen { shown: watched.contains(&thread.id), ..Seen::default() });
        self.chats.iter().chain(&self.copies).filter(waits).min_by_key(|thread| waits_since(thread)).copied()
    }

    /// The chat whose state is that of the agent.
    fn spoken_for(&self) -> Option<&'a ChatThread> {
        let urgent = || self.chats.iter().min_by_key(|t| (urgency(state_of(t)), std::cmp::Reverse(t.ordered_at()))).copied();
        self.longest_wait(&HashSet::new()).or_else(urgent)
    }

    fn state(&self) -> State {
        self.spoken_for().map_or(State::Rest, state_of)
    }

    /// With something of it the agent is on the dock without a pin.
    fn news(&self) -> Vec<News> {
        self.chats.iter().chain(&self.copies).filter_map(|thread| news_of(thread)).collect()
    }

    fn unread(&self) -> u32 {
        self.chats.iter().map(|thread| thread.letters()).sum()
    }

    fn used_at(&self) -> i64 {
        self.chats.iter().map(|thread| thread.ordered_at()).max().unwrap_or(0)
    }

    /// Which chat a click opens: the longest wait, else the newest news, else the last words when the user has not seen them (an
    /// answer to another agent), else the main chat of the agent as in the window, else the one shown last in this run, else the
    /// one used last. The news come first here: they are the number on the seat, which says nothing of the last words. `shown`:
    /// the latest first.
    fn chat_to_open(&self, shown: &[ThreadId]) -> Option<&'a ChatThread> {
        let mut newest: Vec<&'a ChatThread> = self.chats.clone();
        newest.sort_by(|a, b| b.ordered_at().cmp(&a.ordered_at()).then_with(|| a.id.0.cmp(&b.id.0)));
        let failed = |t: &&&ChatThread| t.unseen_failure.is_some_and(|kind| kind != FailKind::Limit);
        self.longest_wait(&HashSet::new())
            .or_else(|| newest.iter().find(failed).copied())
            .or_else(|| newest.iter().find(|t| t.letters() > 0).copied())
            .or_else(|| newest.first().filter(|t| t.unread > 0).copied())
            .or_else(|| main_chat_of(newest.iter().copied(), &self.agent.agent_ref, None, self.agent.home.as_deref()))
            .or_else(|| shown.iter().find_map(|id| newest.iter().find(|t| t.id == *id).copied()))
            .or_else(|| newest.first().copied())
    }
}

/// Where a chat stands (`makerOf` of chatList.ts): a copy of an agent that the user never wrote to with the chat that started it,
/// or with the one that started that; every other chat by itself, whoever started it.
fn host_of<'a>(thread: &'a ChatThread, threads: &HashMap<&str, &'a ChatThread>) -> &'a ChatThread {
    let mut host = thread;
    // As many steps as there can be; a circle ends too.
    for _ in 0..threads.len() {
        let parent = host.spawn.as_ref().filter(|_| !host.user_wrote).and_then(|spawn| spawn.by_thread_id.as_deref());
        match parent.and_then(|id| threads.get(id)).filter(|parent| !parent.archived && parent.agent_ref == host.agent_ref) {
            Some(parent) => host = parent,
            None => break,
        }
    }
    host
}

/// A copy of an agent whose first chat was put away: that brings no chat into the open that was in none before.
fn lost_its_maker(facts: &Facts, thread: &ChatThread) -> bool {
    let maker = thread.spawn.as_ref().and_then(|spawn| spawn.by_thread_id.as_ref());
    maker.and_then(|id| facts.archived.get(id)).is_some_and(|agent_ref| *agent_ref == thread.agent_ref)
}

/// The user has worked in it: they began it or wrote in it.
fn is_used(thread: &ChatThread) -> bool {
    thread.user_wrote || thread.spawn.is_none() && thread.automation.is_none() && thread.channel_id.is_none()
}

/// The agents with chats, by the rules of the list (`isListed` of chatList.ts): a chat that another agent started is one of its
/// own agent, and a copy or one of an automation or a group shows only what nobody else would tell.
fn groups(facts: &Facts) -> Vec<Group<'_>> {
    let agents: HashMap<&str, &Agent> = facts.agents.iter().map(|agent| (agent.agent_ref.as_str(), agent)).collect();
    let threads: HashMap<&str, &ChatThread> = facts.threads.iter().map(|thread| (thread.id.0.as_str(), thread)).collect();
    let mut found: Vec<Group> = Vec::new();
    for thread in facts.threads.iter().filter(|thread| !thread.archived) {
        let host = host_of(thread, &threads);
        let is_copy = host.id != thread.id;
        let is_by_itself = thread.automation.is_none() && thread.channel_id.is_none();
        let is_used = is_used(thread);
        let waits = needs(thread, Seen::default());
        let is_told = if is_copy {
            waits
        } else {
            is_used || is_by_itself && !lost_its_maker(facts, thread) || waits || thread.unseen_failure.is_some()
        };
        let Some(agent) = agents.get(host.agent_ref.as_str()).filter(|_| is_told) else { continue };
        let at = found.iter().position(|group| group.agent.agent_ref == agent.agent_ref).unwrap_or_else(|| {
            found.push(Group { agent, chats: Vec::new(), copies: Vec::new(), is_used: false });
            found.len() - 1
        });
        let group = &mut found[at];
        if is_copy {
            group.copies.push(thread);
        } else {
            group.chats.push(thread);
            group.is_used |= is_used;
        }
    }
    found
}

/// One agent on the dock. Its key in the messages of the page is its `agent_ref`.
#[derive(Debug, Clone, PartialEq)]
struct Held {
    key: String,
    is_pinned: bool,
    /// When a visitor goes that has nothing to say any more.
    leaves: Option<i64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Default)]
enum Tuck {
    /// Nothing was shown yet.
    #[default]
    New,
    Out,
    Leaving {
        until: i64,
    },
    In,
}

/// What a row of an open menu does.
#[derive(Debug, Clone, PartialEq)]
enum Choice {
    Line,
    Main(String),
    NewChat(String),
    Pin(String),
    Unpin(String),
    Open(String),
    HideHour,
    HideDay,
    Off,
    Settings,
}

#[derive(Default)]
pub struct Dock {
    /// Everybody who belongs on the dock, in their order, and the keys of those with a seat.
    all: Vec<Held>,
    seated: Vec<String>,
    /// The seat of the terminals is there; it goes at this time.
    has_terminals: bool,
    terminals_leave: Option<i64>,
    /// The pointer came at, and left at.
    over: Option<i64>,
    left: Option<i64>,
    tuck: Tuck,
    /// The rows of the menu that is open.
    menu: Vec<Choice>,
    is_dragged: bool,
    pulled: Option<DockChoice>,
    /// The user has just changed the seats: that counts under the pointer too.
    is_changed: bool,
    /// What those had to say whom the user took off the dock. Until they have something else to say they stay away.
    removed: HashMap<String, Vec<News>>,
    /// The chats the user looked at in this run, the latest first.
    shown: Vec<ThreadId>,
    /// Since when the cells wait.
    cells: HashMap<String, i64>,
    /// The cell a click on their seat opens, also while the seat only stands on for its last seconds.
    cell: Option<String>,
    /// Until when the first line stands beside the dock, and the latest time a pointer can keep it.
    first: Option<i64>,
    first_most: i64,
    /// The seat whose chat is open.
    open: Option<String>,
    /// It was switched off when it was looked at last. The user asked for it, and until when it stays out because of that.
    was_off: bool,
    is_asked: bool,
    asked: Option<i64>,
    /// Until when it says where it went, and what.
    goodbye: Option<(i64, &'static str)>,
    due: Option<i64>,
    deeds: Vec<Deed>,
}

impl Dock {
    /// `None`: no dock.
    pub fn view(&mut self, facts: &Facts, spot: Spotted) -> Option<DockView> {
        self.due = None;
        self.remember(facts);
        if !spot.shown {
            // Nothing says any more that the pointer left it, that its button is up or that its menu closed.
            (self.over, self.left, self.is_dragged, self.pulled) = (None, None, false, None);
            self.menu.clear();
        }
        let is_on = is_on(facts);
        self.is_asked |= is_on && self.was_off;
        self.was_off = !is_on;
        if is_on {
            self.goodbye = None;
        }
        if facts.behaviour.dock.on && !is_on {
            self.ask_again(facts.behaviour.dock.hidden_until);
        }
        if let Some((until, key)) = self.goodbye.filter(|(until, _)| facts.now < *until) {
            self.ask_again(until);
            let text = say(facts, key);
            return Some(DockView { note: Some(Note { text, hide: None, alone: true }), ..empty(facts) });
        }
        let groups = groups(facts);
        let open = open_seat(facts, &groups);
        if open.is_some() {
            self.end_note(facts.now);
        } else if self.open.is_some() && self.over.is_none() {
            // As after the pointer: it stays for a moment.
            self.left = Some(facts.now);
        }
        self.open = open;
        let pins = pins_of(facts, &groups);
        if !is_on || !has_face(&groups, &pins) && !self.has_visitor(facts.now) {
            (self.all, self.seated, self.tuck) = (Vec::new(), Vec::new(), Tuck::New);
            return None;
        }
        let is_first = !facts.behaviour.dock_notice_seen && self.first.is_none();
        if is_first && spot.shown {
            self.first = Some(facts.now + FIRST_MS);
            self.first_most = facts.now + FIRST_MOST_MS;
            self.deeds.push(Deed::Behave(json!({ "dockNoticeSeen": true })));
        }
        if self.over.is_some() {
            let latest = (facts.now + AWAY_MS).min(self.first_most);
            self.first = self.first.map(|until| if facts.now <= until { until.max(latest) } else { until });
        }
        let has_note = is_first || self.first.is_some_and(|until| facts.now < until);
        if let Some(until) = self.first.filter(|_| has_note) {
            self.ask_again(until);
        }
        if spot.shown && std::mem::take(&mut self.is_asked) {
            self.asked = Some(facts.now + ASKED_MS);
        }
        self.asked = self.asked.filter(|until| facts.now < *until);
        if let Some(until) = self.asked {
            self.ask_again(until);
        }
        self.settle(facts, &groups, &pins, spot.room);
        self.tuck(facts.now, spot, has_note || self.is_asked || self.asked.is_some() || self.open.is_some());

        let mut view = self.compose(facts, &groups);
        view.note = has_note.then(|| Note {
            text: say(facts, "Twoi agenci są też tutaj"),
            hide: Some(say(facts, "Wyłącz dok")),
            alone: false,
        });
        view.tucked = matches!(self.tuck, Tuck::In | Tuck::Leaving { .. });
        view.leaving = matches!(self.tuck, Tuck::Leaving { .. });
        if view.tucked || spot.covered {
            self.peek(facts, &groups, &mut view);
        }
        Some(view)
    }

    /// Whoever uses the dock knows that it is there: the first line goes.
    fn end_note(&mut self, now: i64) {
        self.first = self.first.map(|until| until.min(now));
        self.first_most = self.first_most.min(now);
    }

    /// The user wants to see it now, also over a window that covers its place.
    pub fn ask(&mut self) {
        self.is_asked = true;
    }

    /// They do just now, or it says where it went.
    pub fn is_looked_for(&self) -> bool {
        self.is_asked || self.asked.is_some() || self.goodbye.is_some()
    }

    /// When the last view would be another one without anything happening.
    pub fn due(&self) -> Option<i64> {
        self.due
    }

    /// What the last views decided by themselves.
    pub fn take_deeds(&mut self) -> Vec<Deed> {
        std::mem::take(&mut self.deeds)
    }

    /// The dock is switched off, and its last words still stand there.
    pub fn says_goodbye(&self, now: i64) -> bool {
        self.goodbye.is_some_and(|(until, _)| now < until)
    }

    /// Where it is: where the user chose, or under the pointer that drags it.
    pub fn choice(&self, chosen: &DockChoice) -> DockChoice {
        match &self.pulled {
            Some(pulled) => {
                let (screen, edge, offset) = (pulled.screen.clone(), pulled.edge, pulled.offset);
                DockChoice { screen, edge, offset, ..chosen.clone() }
            }
            None => chosen.clone(),
        }
    }

    fn ask_again(&mut self, at: i64) {
        self.due = Some(self.due.map_or(at, |due| due.min(at)));
    }

    fn remember(&mut self, facts: &Facts) {
        self.shown.retain(|id| !facts.watched.contains(id));
        self.shown.splice(0..0, facts.watched.iter().cloned());
        self.shown.truncate(50);
        self.cells.retain(|id, _| facts.cells.iter().any(|cell| cell.waits && cell.id == *id));
        for cell in facts.cells.iter().filter(|cell| cell.waits) {
            self.cells.entry(cell.id.clone()).or_insert(facts.now);
        }
        let longest = self.cells.iter().min_by_key(|(id, since)| (**since, id.as_str())).map(|(id, _)| id);
        if let Some(id) = longest.or_else(|| facts.cells.first().map(|cell| &cell.id)) {
            self.cell = Some(id.clone());
        }
    }

    /// It is on the dock without a pin.
    fn has_news(&self, group: &Group) -> bool {
        let known = self.removed.get(&group.agent.agent_ref);
        group.news().iter().any(|one| !known.is_some_and(|known| known.contains(one)))
    }

    /// Nobody goes under the pointer.
    fn is_held(&self) -> bool {
        self.over.is_some() || !self.menu.is_empty() || self.is_dragged
    }

    /// Somebody without a pin still has a seat, for the last seconds or because their chat is open.
    fn has_visitor(&self, now: i64) -> bool {
        let stays = |held: &Held| !held.is_pinned && held.leaves.is_none_or(|at| now < at);
        self.open.is_some() || !self.all.is_empty() && self.is_held() || self.all.iter().any(stays)
    }

    /// Who has a seat now.
    fn settle(&mut self, facts: &Facts, groups: &[Group], pins: &[String], room: usize) {
        let now = facts.now;
        let group_of = |key: &str| groups.iter().find(|group| group.agent.agent_ref == key);
        self.removed.retain(|key, known| {
            let news = group_of(key).map(Group::news).unwrap_or_default();
            known.retain(|one| news.contains(one));
            !known.is_empty()
        });
        self.all.retain(|held| agent_of(facts, &held.key).is_some());
        self.seated.retain(|key| agent_of(facts, key).is_some());
        let is_held = self.is_held();
        let is_changed = std::mem::take(&mut self.is_changed);
        if is_held && !is_changed && !self.all.is_empty() {
            return;
        }
        let mut next: Vec<Held> = pins.iter().map(|key| Held { key: key.clone(), is_pinned: true, leaves: None }).collect();
        for held in std::mem::take(&mut self.all) {
            if pins.contains(&held.key) {
                continue;
            }
            let is_open = self.open.as_ref() == Some(&held.key);
            let leaves = if is_open || group_of(&held.key).is_some_and(|group| self.has_news(group)) {
                None
            } else if held.is_pinned || self.removed.contains_key(&held.key) {
                continue;
            } else {
                // Never later than the whole time from now: the clock of the computer may be set back.
                Some(held.leaves.unwrap_or(i64::MAX).min(now + LEAVES_MS))
            };
            if leaves.is_none_or(|at| now < at) {
                next.push(Held { is_pinned: false, leaves, ..held });
            }
        }
        let mut come: Vec<&Group> =
            groups.iter().filter(|g| self.has_news(g) && !next.iter().any(|held| held.key == g.agent.agent_ref)).collect();
        come.sort_by_key(|group| group.used_at());
        next.extend(come.iter().map(|g| Held { key: g.agent.agent_ref.clone(), is_pinned: false, leaves: None }));
        // Whoever the user talks to has a seat, so one sees whose chat it is.
        let open = self.open.iter().filter(|key| agent_of(facts, key).is_some());
        let open: Vec<&String> = open.filter(|key| !next.iter().any(|held| held.key == **key)).collect();
        next.extend(open.into_iter().map(|key| Held { key: key.clone(), is_pinned: false, leaves: None }));
        self.all = next;

        if !facts.cells.is_empty() {
            (self.has_terminals, self.terminals_leave) = (true, None);
        } else if self.has_terminals {
            let at = self.terminals_leave.unwrap_or(i64::MAX).min(now + LEAVES_MS);
            (self.has_terminals, self.terminals_leave) = (now < at, Some(at));
        }
        let leaving = self.all.iter().filter_map(|held| held.leaves).chain(self.terminals_leave.filter(|_| self.has_terminals));
        if let Some(at) = leaving.min() {
            self.ask_again(at);
        }

        // Who needs the user has a seat before anybody else.
        let others = 1 + usize::from(self.has_terminals);
        let mut most = MOST.min(room.saturating_sub(others));
        if self.all.len() > most {
            most = MOST.min(room.saturating_sub(others + 1));
        }
        let waits = |held: &Held| {
            let is_open = self.open.as_ref() == Some(&held.key);
            is_open || group_of(&held.key).is_some_and(|g| g.longest_wait(&HashSet::new()).is_some())
        };
        let mut seats: Vec<(usize, &Held)> = self.all.iter().enumerate().collect();
        seats.sort_by_key(|(at, held)| (!waits(held), *at));
        seats.truncate(most);
        seats.sort_by_key(|(at, _)| *at);
        self.seated = seats.into_iter().map(|(_, held)| held.key.clone()).collect();
    }

    /// `is_wanted`: it has something to say itself, or the user asked for it.
    fn tuck(&mut self, now: i64, spot: Spotted, is_wanted: bool) {
        let is_kept = !self.menu.is_empty() || self.is_dragged || is_wanted;
        let left = self.left.map(|at| at + AWAY_MS).filter(|at| now < *at);
        self.tuck = match self.tuck {
            Tuck::New if spot.covered && !is_kept => Tuck::In,
            Tuck::New => Tuck::Out,
            Tuck::Out if spot.covered && !is_kept && self.over.is_none() => match left {
                Some(at) => {
                    self.ask_again(at);
                    Tuck::Out
                }
                None if spot.shown => Tuck::Leaving { until: now + SLIDE_MS },
                None => Tuck::In,
            },
            Tuck::Leaving { .. } if is_kept || self.over.is_some() => Tuck::Out,
            Tuck::Leaving { until } if now >= until => Tuck::In,
            Tuck::In => {
                let rested = self.over.map(|at| at + REST_MS);
                if let Some(at) = rested.filter(|at| now < *at) {
                    self.ask_again(at);
                }
                let is_free = !spot.covered && spot.free;
                if is_free || is_kept || rested.is_some_and(|at| now >= at) { Tuck::Out } else { Tuck::In }
            }
            same => same,
        };
        if let Tuck::Leaving { until } = self.tuck {
            self.ask_again(until);
        }
    }

    /// Behind the edge the one that waits the longest looks out, an agent or the seat of the terminals; a chat the user has in
    /// front of them does not count. It says the same once the pointer has brought the dock back over the window.
    fn peek(&self, facts: &Facts, groups: &[Group], view: &mut DockView) {
        let is_here = |group: &&Group| self.all.iter().any(|held| held.key == group.agent.agent_ref);
        let mut waiting: Vec<(i64, &str)> = groups
            .iter()
            .filter(is_here)
            .filter_map(|group| Some((waits_since(group.longest_wait(&facts.watched)?), group.agent.agent_ref.as_str())))
            .collect();
        let cells = self.cells.values().min().filter(|_| view.terminals.is_some());
        waiting.extend(cells.map(|since| (*since, TERMINALS)));
        waiting.sort();
        for (_, key) in &waiting {
            let label = match &mut view.terminals {
                Some(terminals) if *key == TERMINALS => Some(&mut terminals.label),
                _ => view.seats.iter_mut().find(|seat| seat.key == *key).map(|seat| &mut seat.label),
            };
            let Some(label) = label else { continue };
            if waiting.len() > 1 {
                *label = format!("{label}, +{}", waiting.len() - 1);
            }
            view.peek = view.tucked.then(|| key.to_string());
            return;
        }
    }

    fn compose(&self, facts: &Facts, groups: &[Group]) -> DockView {
        let names: Vec<&Agent> = self.all.iter().filter_map(|held| agent_of(facts, &held.key)).collect();
        let seat = |key: &String| -> Option<Seat> {
            let agent = agent_of(facts, key)?;
            let group = groups.iter().find(|group| group.agent.agent_ref == *key);
            let state = group.map_or(State::Rest, Group::state);
            let name = name_among(agent, &names);
            let is_waiting = group.is_some_and(|group| group.longest_wait(&HashSet::new()).is_some());
            Some(Seat {
                key: key.clone(),
                face: Face { face: agent.face.clone(), color: agent.shade.clone(), mood: mood_of(state), sign: None },
                provider: agent.is_built_in.then(|| agent.provider.clone()),
                pinned: self.all.iter().any(|held| held.key == *key && held.is_pinned),
                state,
                count: group.map(Group::unread).filter(|unread| state == State::Done && *unread > 0),
                label: label_of(facts, &name, group.and_then(Group::spoken_for), is_waiting),
                name,
            })
        };
        let seats: Vec<Seat> = self.seated.iter().filter_map(seat).collect();
        let without = self.all.iter().filter(|held| !self.seated.contains(&held.key));
        let without: Vec<String> = without.filter_map(|held| Some(name_among(agent_of(facts, &held.key)?, &names))).collect();
        let mut view = empty(facts);
        view.seats = seats;
        view.pins = self.all.iter().filter(|held| held.is_pinned).count();
        view.more = without.len() as u32;
        view.labels.more = (!without.is_empty()).then(|| without.join(", "));
        view.terminals = self.has_terminals.then(|| terminals(facts));
        view.labels.open = self.open.is_some().then(|| say(facts, "Czat jest otwarty"));
        view.open = self.open.clone();
        view
    }

    /// What the user did there.
    pub fn act(&mut self, facts: &Facts, word: DockWord) -> Option<Deed> {
        if !matches!(word, DockWord::Ready | DockWord::Tip { .. } | DockWord::Hover { .. }) {
            self.end_note(facts.now);
        }
        match word {
            DockWord::Ready | DockWord::Tip { .. } => None,
            DockWord::Hover { on } => {
                (self.over, self.left) = if on { (Some(facts.now), None) } else { (None, Some(facts.now)) };
                None
            }
            DockWord::Open { key } => self.chat_of(facts, &key).map(|target| self.seat(facts, key, target)),
            DockWord::New => Some(self.seat(facts, NEW.into(), NoticeTarget::NewChat { agent_ref: None, project_id: None })),
            DockWord::Terminals => {
                let cell = self.cell.clone().map(|cell_id| NoticeTarget::Cell { cell_id });
                Some(Deed::Open(cell.unwrap_or(NoticeTarget::Window)))
            }
            DockWord::More => {
                let names: Vec<&Agent> = self.all.iter().filter_map(|held| agent_of(facts, &held.key)).collect();
                let without = self.all.iter().filter(|held| !self.seated.contains(&held.key));
                let rows = without
                    .filter_map(|held| {
                        let name = name_among(agent_of(facts, &held.key)?, &names);
                        Some((Choice::Open(held.key.clone()), name))
                    })
                    .collect();
                self.open_menu(rows)
            }
            DockWord::Menu { key } => {
                let line = || (Choice::Line, String::new());
                let row = |choice, text| (choice, say(facts, text));
                let agent = key.filter(|key| agent_of(facts, key).is_some());
                let away = || {
                    [
                        row(Choice::HideHour, "Ukryj na godzinę"),
                        row(Choice::HideDay, "Ukryj do jutra"),
                        row(Choice::Off, "Wyłącz dok"),
                        line(),
                        row(Choice::Settings, "Ustawienia"),
                    ]
                };
                let rows = match agent {
                    Some(key) => {
                        let is_pinned = self.all.iter().any(|held| held.key == key && held.is_pinned);
                        let own = [
                            row(Choice::Main(key.clone()), "Otwórz w głównym oknie"),
                            row(Choice::NewChat(key.clone()), "Nowy czat"),
                            if is_pinned { row(Choice::Unpin(key), "Usuń z doku") } else { row(Choice::Pin(key), "Przypnij") },
                            line(),
                        ];
                        own.into_iter().chain(away()).collect()
                    }
                    None => away().into(),
                };
                self.open_menu(rows)
            }
            DockWord::Move { key, to } => {
                let pinned = |held: &&Held| held.is_pinned && self.seated.contains(&held.key) && held.key != key;
                let before = self.all.iter().filter(pinned).nth(to as usize).map(|held| held.key.clone());
                let mut pins = self.pins_now(facts);
                if !pins.contains(&key) {
                    return None;
                }
                pins.retain(|pin| *pin != key);
                let last = self.all.iter().rfind(pinned).and_then(|held| pins.iter().position(|p| *p == held.key));
                let at = before.and_then(|before| pins.iter().position(|pin| *pin == before)).or(last.map(|at| at + 1));
                pins.insert(at.unwrap_or(pins.len()), key);
                Some(self.pin(pins))
            }
            DockWord::Drag => {
                self.is_dragged = true;
                Some(Deed::Drag)
            }
            DockWord::Hide => Some(self.off(facts)),
        }
    }

    /// The seat of the open chat closes it, unless another chat of its agent has something to say: the mark on the face is about
    /// that one, so it is the one to see.
    fn seat(&self, facts: &Facts, key: String, target: NoticeTarget) -> Deed {
        let calls = |thread: &&ChatThread| {
            let failed = thread.unseen_failure.is_some_and(|kind| kind != FailKind::Limit);
            needs(thread, Seen::default()) || failed || thread.letters() > 0
        };
        let other = match &target {
            NoticeTarget::Thread { thread_id } if facts.chat_in(Kind::Dock) != Some(&target) => {
                facts.threads.iter().filter(calls).any(|thread| thread.id.0 == *thread_id)
            }
            _ => false,
        };
        Deed::Seat { is_open: self.open.as_ref() == Some(&key) && !other, key, target }
    }

    /// The row of the menu that was picked; `None`: it was closed.
    pub fn picked(&mut self, facts: &Facts, row: Option<usize>) -> Option<Deed> {
        let menu = std::mem::take(&mut self.menu);
        self.left = Some(facts.now);
        match menu.into_iter().nth(row?)? {
            Choice::Line => None,
            Choice::Open(key) => self.chat_of(facts, &key).map(Deed::Open),
            Choice::Main(key) => self.chat_of(facts, &key).map(Deed::Main),
            Choice::NewChat(key) => {
                let groups = groups(facts);
                let chat = groups.iter().find(|g| g.agent.agent_ref == key).and_then(|g| g.chat_to_open(&self.shown));
                Some(Deed::Open(new_chat(agent_of(facts, &key)?, chat)))
            }
            Choice::Pin(key) => {
                let mut pins = self.pins_now(facts);
                pins.retain(|pin| *pin != key);
                self.removed.remove(&key);
                pins.push(key);
                Some(self.pin(pins))
            }
            Choice::Unpin(key) => {
                let mut pins = self.pins_now(facts);
                pins.retain(|pin| *pin != key);
                if let Some(group) = groups(facts).iter().find(|group| group.agent.agent_ref == key) {
                    self.removed.insert(key, group.news());
                }
                Some(self.pin(pins))
            }
            Choice::HideHour => Some(self.hide(facts, facts.now + HOUR_MS)),
            Choice::HideDay => Some(self.hide(facts, tomorrow(facts.now))),
            Choice::Off => Some(self.off(facts)),
            Choice::Settings => Some(Deed::Main(NoticeTarget::Settings { row: "dock".into() })),
        }
    }

    /// The pointer pulls the dock: it is at the nearer edge under it. `at` in pixels, `grab`: how far down it was taken,
    /// `height`: its own and that of its part that never moves.
    pub fn dragged(&mut self, monitors: &[Monitor], at: (f64, f64), grab: f64, height: (f64, f64), choice: &DockChoice) {
        if self.is_dragged {
            self.pulled = place::dragged(monitors, at, grab, height, choice).or(self.pulled.take());
        }
    }

    /// The pointer pulls it.
    #[cfg_attr(not(windows), allow(dead_code))]
    pub fn is_pulled(&self) -> bool {
        self.is_dragged
    }

    /// It was let go: there it stays.
    pub fn dropped(&mut self) -> Option<Deed> {
        self.is_dragged = false;
        let DockChoice { screen, edge, offset, .. } = self.pulled.take()?;
        Some(Deed::Behave(json!({ "dock": { "screen": screen, "edge": edge, "offset": offset } })))
    }

    /// The chat of an agent; a new one for an agent without any.
    fn chat_of(&self, facts: &Facts, key: &str) -> Option<NoticeTarget> {
        let agent = agent_of(facts, key)?;
        let groups = groups(facts);
        let chat = groups.iter().find(|group| group.agent.agent_ref == key).and_then(|group| group.chat_to_open(&self.shown));
        Some(match chat {
            Some(chat) => NoticeTarget::Thread { thread_id: chat.id.0.clone() },
            None => new_chat(agent, None),
        })
    }

    fn open_menu(&mut self, rows: Vec<(Choice, String)>) -> Option<Deed> {
        if rows.is_empty() {
            return None;
        }
        let (menu, texts): (Vec<Choice>, Vec<String>) = rows.into_iter().unzip();
        let texts = menu.iter().zip(texts).map(|(choice, text)| (*choice != Choice::Line).then_some(text)).collect();
        self.menu = menu;
        Some(Deed::Menu(texts))
    }

    /// The pins as the user chose them, also of an agent that is away for a moment (its file is on another branch). Before
    /// the first choice those they see now.
    fn pins_now(&self, facts: &Facts) -> Vec<String> {
        if let Some(pins) = &facts.behaviour.dock.pins {
            return pins.clone();
        }
        let held: Vec<String> = self.all.iter().filter(|held| held.is_pinned).map(|held| held.key.clone()).collect();
        if held.is_empty() { pins_of(facts, &groups(facts)) } else { held }
    }

    fn pin(&mut self, pins: Vec<String>) -> Deed {
        self.is_changed = true;
        Deed::Behave(json!({ "dock": { "pins": pins } }))
    }

    fn says(&mut self, facts: &Facts, goodbye: &'static str) {
        let goodbye = Some((facts.now + GOODBYE_MS, goodbye));
        *self = Dock { goodbye, shown: std::mem::take(&mut self.shown), was_off: true, ..Dock::default() };
    }

    fn off(&mut self, facts: &Facts) -> Deed {
        self.says(facts, "Dok jest wyłączony. Włączysz go w menu Widok.");
        Deed::Behave(json!({ "dock": { "on": false, "hiddenUntil": null }, "dockNoticeSeen": true }))
    }

    /// It comes back by itself then.
    fn hide(&mut self, facts: &Facts, until: i64) -> Deed {
        self.says(facts, "Dok jest ukryty. Wcześniej pokażesz go w menu Widok.");
        Deed::Behave(json!({ "dock": { "hiddenUntil": until }, "dockNoticeSeen": true }))
    }
}

/// The user wants it, and did not hide it for a while.
pub fn is_on(facts: &Facts) -> bool {
    let choice = &facts.behaviour.dock;
    choice.on && choice.hidden_until <= facts.now
}

/// The seat of the chat that is open beside the dock: that of its agent, or the plus while an agent is still to be chosen.
fn open_seat(facts: &Facts, groups: &[Group]) -> Option<String> {
    let agent = match facts.chat_in(Kind::Dock)? {
        NoticeTarget::Thread { thread_id } => {
            let has = |group: &&Group| group.chats.iter().chain(&group.copies).any(|thread| thread.id.0 == *thread_id);
            let of_group = groups.iter().find(has).map(|group| group.agent.agent_ref.clone());
            let own = || facts.threads.iter().find(|thread| thread.id.0 == *thread_id).map(|thread| thread.agent_ref.clone());
            of_group.or_else(own)
        }
        NoticeTarget::NewChat { agent_ref, .. } => agent_ref.clone(),
        _ => None,
    };
    Some(agent.unwrap_or_else(|| NEW.into()))
}

fn agent_of<'a>(facts: &'a Facts, key: &str) -> Option<&'a Agent> {
    facts.agents.iter().find(|agent| agent.agent_ref == key)
}

/// A new chat with an agent: one of a project works there, one whose file names a project in that, any other where its chats are.
fn new_chat(agent: &Agent, beside: Option<&ChatThread>) -> NoticeTarget {
    let own =
        agent.agent_ref.strip_prefix("project:").and_then(|rest| rest.rsplit_once(':')).map(|(project, _)| project.to_string());
    let project_id = own.or_else(|| agent.home.clone()).or_else(|| beside.map(|chat| chat.project_id.clone()));
    NoticeTarget::NewChat { agent_ref: Some(agent.agent_ref.clone()), project_id }
}

/// There is somebody to show: without a chat and without a pin there is no dock.
pub fn has_somebody(facts: &Facts) -> bool {
    let groups = groups(facts);
    has_face(&groups, &pins_of(facts, &groups))
}

/// A chat that another agent started has a seat only while it has something to say: such chats alone bring no dock.
fn has_face(groups: &[Group], pins: &[String]) -> bool {
    !pins.is_empty() || groups.iter().any(|group| group.is_used || !group.news().is_empty())
}

/// Those with a fixed seat, in their order. The pin of an agent that is not there now waits for it.
fn pins_of(facts: &Facts, groups: &[Group]) -> Vec<String> {
    if let Some(pins) = &facts.behaviour.dock.pins {
        return pins.iter().filter(|key| agent_of(facts, key).is_some()).cloned().collect();
    }
    used_last(groups.iter().flat_map(|group| group.chats.iter().copied()))
}

/// Those the user worked with last, in the order they came into their life, so the next message moves nobody.
pub(super) fn used_last<'a>(threads: impl Iterator<Item = &'a ChatThread>) -> Vec<String> {
    let mut used: HashMap<&str, (i64, i64)> = HashMap::new();
    for thread in threads.filter(|thread| !thread.archived && is_used(thread)) {
        let (last, first) = used.entry(&thread.agent_ref).or_insert((i64::MIN, i64::MAX));
        (*last, *first) = ((*last).max(thread.ordered_at()), (*first).min(thread.created_at));
    }
    let mut used: Vec<(&str, (i64, i64))> = used.into_iter().collect();
    used.sort_by_key(|(agent_ref, (last, _))| (std::cmp::Reverse(*last), *agent_ref));
    used.truncate(USED_LAST);
    used.sort_by_key(|(agent_ref, (_, first))| (*first, *agent_ref));
    used.into_iter().map(|(agent_ref, _)| agent_ref.to_string()).collect()
}

/// The name, and where the agent is from when another one there has the same (`agentLabel` of agentNames.ts).
fn name_among(agent: &Agent, all: &[&Agent]) -> String {
    let name = agent.name.to_lowercase();
    let is_double = all.iter().any(|other| other.agent_ref != agent.agent_ref && other.name.to_lowercase() == name);
    match &agent.place {
        Some(place) if is_double => format!("{} ({place})", agent.name),
        _ => agent.name.clone(),
    }
}

fn say(facts: &Facts, key: &str) -> String {
    translate(&facts.language, key, &[])
}

/// `failText` of src/shared/chatList.ts.
fn fail_text(kind: FailKind) -> &'static str {
    match kind {
        FailKind::ProcessExited => "Agent niespodziewanie się zamknął",
        FailKind::Limit => "Osiągnięto limit użycia",
        FailKind::Auth => "Wymagane logowanie u dostawcy",
        FailKind::Version => "Ta wersja dostawcy nie działa w trybie Agent",
        FailKind::Protocol | FailKind::Provider => "Błąd dostawcy",
    }
}

/// A time as the list of agents has it (`limitTimeText`): with its day when that is another one.
fn time_text(facts: &Facts, at: i64) -> String {
    let (at, now) = (at as f64, facts.now as f64);
    let time = locale_time(at, &facts.language);
    if local_fields(at).same_day(&local_fields(now)) {
        return time;
    }
    format!("{}, {time}", locale_day(at, &facts.language))
}

/// The words of a seat, those of the list of agents (`lineOf` of chatList.ts). `chat`: the one that gives the state.
fn label_of(facts: &Facts, name: &str, chat: Option<&ChatThread>, is_waiting: bool) -> String {
    let with = |key: &str, param: &str, value: &str| translate(&facts.language, key, &[(param, value)]);
    if is_waiting {
        return with("{name} czeka na Ciebie", "name", name);
    }
    let Some(chat) = chat else { return name.into() };
    let word = match state_of(chat) {
        State::Done => return with("Gotowe: {name}", "name", name),
        State::Working => say(facts, "Pracuje"),
        State::Failed => say(facts, chat.unseen_failure.map_or("Błąd", fail_text)),
        State::Limit => match chat.resume_at {
            Some(at) => with("Limit do {time}", "time", &time_text(facts, at)),
            None => say(facts, "Osiągnięto limit użycia"),
        },
        // They wait for the user, so they are above.
        State::Question | State::Permission | State::Missed | State::CutOff | State::Rest => return name.into(),
    };
    translate(&facts.language, "{name}: {state}", &[("name", name), ("state", &word)])
}

fn terminals(facts: &Facts) -> Terminals {
    let waiting = facts.cells.iter().filter(|cell| cell.waits).count() as u32;
    let working = facts.cells.len() as u32 - waiting;
    let count = |key: &str, n: u32| translate(&facts.language, key, &[("n", &n.to_string())]);
    let label = match (waiting, working) {
        (0, 0) => say(facts, "Terminale"),
        (0, n) => count("Terminale pracują: {n}", n),
        (n, _) => count("Terminale czekają na Ciebie: {n}", n),
    };
    Terminals { waiting, working, label }
}

fn empty(facts: &Facts) -> DockView {
    DockView {
        edge: facts.behaviour.dock.edge,
        tucked: false,
        leaving: false,
        peek: None,
        seats: Vec::new(),
        more: 0,
        terminals: None,
        note: None,
        pins: 0,
        open: None,
        labels: Labels { plus: say(facts, "Nowy czat"), more: None, menu: say(facts, "Więcej"), open: None },
    }
}

#[cfg(test)]
#[path = "dock_model_tests.rs"]
mod tests;
