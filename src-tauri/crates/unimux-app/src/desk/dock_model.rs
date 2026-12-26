//! What the dock shows and what a click on it means. It has the pinned agents (until the user pins some, the three used last),
//! a line, those who work, need the user, failed or have an answer nobody read, one seat for the agents in terminals, and the
//! plus. No call of the system: [`Dock::view`] gets what is true now and says in [`Dock::due`] when it wants to be asked again.
//!
//! What stands on the dock never moves under the pointer: nobody comes, goes or changes places until it has left.

use std::collections::{HashMap, HashSet};

use serde_json::json;
use unimux_chat::attention::{Seen, ThreadState, of_thread};
use unimux_chat::{AskKind, ChatThread, FailKind, Standstill, ThreadId, ThreadStatus};
use unimux_core::i18n::translate;
use unimux_platform::screen::Monitor;

use super::life::Spotted;
use super::place;
use super::service::{Agent, Deed, Facts};
use super::store::DockChoice;
use super::view::{DockView, DockWord, Face, Labels, Mood, Note, Seat, State, Terminals};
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
const GOODBYE_MS: i64 = 4_000;

/// An agent that has something on the dock: its chats, and those of its helpers that wait for the user.
struct Group<'a> {
    agent: &'a Agent,
    chats: Vec<&'a ChatThread>,
    helpers: Vec<&'a ChatThread>,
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
        () if thread.unread > 0 => State::Done,
        () => State::Rest,
    }
}

/// The most urgent first (`urgency` of chatList.ts).
fn urgency(state: State) -> u8 {
    match state {
        State::Question | State::Permission => 0,
        State::Failed => 1,
        State::Working => 2,
        State::Missed | State::CutOff | State::Limit => 3,
        State::Done => 4,
        State::Rest => 5,
    }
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
        self.chats.iter().chain(&self.helpers).filter(waits).min_by_key(|thread| waits_since(thread)).copied()
    }

    fn state(&self) -> State {
        let waiting = self.longest_wait(&HashSet::new()).map(state_of);
        waiting.or_else(|| self.chats.iter().map(|t| state_of(t)).min_by_key(|s| urgency(*s))).unwrap_or(State::Rest)
    }

    /// It is on the dock without a pin.
    fn has_news(&self) -> bool {
        !matches!(self.state(), State::Rest | State::Limit)
    }

    fn unread(&self) -> u32 {
        self.chats.iter().map(|thread| thread.unread).sum()
    }

    fn used_at(&self) -> i64 {
        self.chats.iter().map(|thread| thread.ordered_at()).max().unwrap_or(0)
    }

    fn first_at(&self) -> i64 {
        self.chats.iter().map(|thread| thread.created_at).min().unwrap_or(0)
    }

    /// Which chat a click opens (`chatToOpen` of chatList.ts): the longest wait, else the newest news, else the one shown last
    /// in this run, else the one used last. `shown`: the latest first.
    fn chat_to_open(&self, shown: &[ThreadId]) -> Option<&'a ChatThread> {
        let mut newest: Vec<&'a ChatThread> = self.chats.clone();
        newest.sort_by(|a, b| b.ordered_at().cmp(&a.ordered_at()).then_with(|| a.id.0.cmp(&b.id.0)));
        let failed = |t: &&&ChatThread| t.unseen_failure.is_some_and(|kind| kind != FailKind::Limit);
        self.longest_wait(&HashSet::new())
            .or_else(|| newest.iter().find(failed).copied())
            .or_else(|| newest.iter().find(|t| t.unread > 0).copied())
            .or_else(|| shown.iter().find_map(|id| newest.iter().find(|t| t.id == *id).copied()))
            .or_else(|| newest.first().copied())
    }
}

/// The chat that started a helper, or the chat that started that one.
fn host_of<'a>(thread: &'a ChatThread, threads: &HashMap<&str, &'a ChatThread>) -> &'a ChatThread {
    let mut host = thread;
    // As many steps as there can be; a circle ends too.
    for _ in 0..threads.len() {
        let parent = host.spawn.as_ref().filter(|_| !host.user_wrote).and_then(|spawn| spawn.by_thread_id.as_deref());
        match parent.and_then(|id| threads.get(id)).filter(|parent| !parent.archived) {
            Some(parent) => host = parent,
            None => break,
        }
    }
    host
}

/// The agents with chats, by the rules of the list: a helper the user never wrote to belongs to the chat that started it, and
/// one that a machine started shows only what nobody else would tell.
fn groups(facts: &Facts) -> Vec<Group<'_>> {
    let agents: HashMap<&str, &Agent> = facts.agents.iter().map(|agent| (agent.agent_ref.as_str(), agent)).collect();
    let threads: HashMap<&str, &ChatThread> = facts.threads.iter().map(|thread| (thread.id.0.as_str(), thread)).collect();
    let mut found: Vec<Group> = Vec::new();
    for thread in facts.threads.iter().filter(|thread| !thread.archived) {
        let host = host_of(thread, &threads);
        let is_helper = host.id != thread.id;
        let is_plain = thread.user_wrote || thread.automation.is_none() && thread.spawn.is_none() && thread.channel_id.is_none();
        let waits = needs(thread, Seen::default());
        let is_told = if is_helper { waits } else { is_plain || waits || thread.unseen_failure.is_some() };
        let Some(agent) = agents.get(host.agent_ref.as_str()).filter(|_| is_told) else { continue };
        let at = found.iter().position(|group| group.agent.agent_ref == agent.agent_ref).unwrap_or_else(|| {
            found.push(Group { agent, chats: Vec::new(), helpers: Vec::new(), is_used: false });
            found.len() - 1
        });
        let group = &mut found[at];
        if is_helper {
            group.helpers.push(thread);
        } else {
            group.chats.push(thread);
            group.is_used |= is_plain;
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
    Hide,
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
    /// The chats the user looked at in this run, the latest first.
    shown: Vec<ThreadId>,
    /// Since when the cells wait.
    cells: HashMap<String, i64>,
    /// Until when the first line stands beside the dock.
    first: Option<i64>,
    goodbye: Option<i64>,
    waits: bool,
    due: Option<i64>,
    deeds: Vec<Deed>,
}

impl Dock {
    /// `None`: no dock.
    pub fn view(&mut self, facts: &Facts, spot: Spotted) -> Option<DockView> {
        (self.due, self.waits) = (None, false);
        self.remember(facts);
        if !spot.shown {
            // Nothing says any more that the pointer left it.
            (self.over, self.left) = (None, None);
        }
        let choice = &facts.behaviour.dock;
        if choice.on {
            self.goodbye = None;
        }
        if let Some(until) = self.goodbye.filter(|until| facts.now < *until) {
            self.ask_again(until);
            let text = say(facts, "Dok jest ukryty. Pokażesz go w menu Widok.");
            return Some(DockView { note: Some(Note { text, hide: None, alone: true }), ..empty(facts) });
        }
        let groups = groups(facts);
        let pins = pins_of(facts, &groups);
        if !choice.on || groups.is_empty() && pins.is_empty() {
            (self.all, self.seated, self.tuck) = (Vec::new(), Vec::new(), Tuck::New);
            return None;
        }
        // The first time it comes while the user is elsewhere, never into their work here.
        let is_first = !facts.behaviour.dock_notice_seen && self.first.is_none();
        self.waits = is_first;
        if is_first && facts.is_in_front {
            return None;
        }
        if is_first && spot.shown {
            self.first = Some(facts.now + FIRST_MS);
            self.deeds.push(Deed::Behave(json!({ "dockNoticeSeen": true })));
        }
        if self.over.is_some() {
            self.first = self.first.map(|until| until.max(facts.now + AWAY_MS));
        }
        let has_note = is_first || self.first.is_some_and(|until| facts.now < until);
        if let Some(until) = self.first.filter(|_| has_note) {
            self.ask_again(until);
        }
        self.settle(facts, &groups, &pins, spot.room);
        self.tuck(facts.now, spot, has_note);

        let mut view = self.compose(facts, &groups);
        view.note = has_note.then(|| Note {
            text: say(facts, "Twoi agenci są też tutaj"),
            hide: Some(say(facts, "Ukryj dok")),
            alone: false,
        });
        view.tucked = matches!(self.tuck, Tuck::In | Tuck::Leaving { .. });
        view.leaving = matches!(self.tuck, Tuck::Leaving { .. });
        if view.tucked || spot.covered {
            self.peek(facts, &groups, &mut view);
        }
        Some(view)
    }

    /// The first time waits for the user to go elsewhere: the windows of other programs are watched for that.
    pub fn waits(&self) -> bool {
        self.waits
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
        self.goodbye.is_some_and(|until| now < until)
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
    }

    /// Who has a seat now.
    fn settle(&mut self, facts: &Facts, groups: &[Group], pins: &[String], room: usize) {
        let now = facts.now;
        self.all.retain(|held| agent_of(facts, &held.key).is_some());
        self.seated.retain(|key| agent_of(facts, key).is_some());
        let is_held = self.over.is_some() || !self.menu.is_empty() || self.is_dragged;
        let is_changed = std::mem::take(&mut self.is_changed);
        if is_held && !is_changed && !self.all.is_empty() {
            return;
        }
        let group_of = |key: &str| groups.iter().find(|group| group.agent.agent_ref == key);
        let mut next: Vec<Held> = pins.iter().map(|key| Held { key: key.clone(), is_pinned: true, leaves: None }).collect();
        for held in std::mem::take(&mut self.all) {
            if pins.contains(&held.key) {
                continue;
            }
            let leaves = if group_of(&held.key).is_some_and(Group::has_news) {
                None
            } else if held.is_pinned {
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
            groups.iter().filter(|g| g.has_news() && !next.iter().any(|held| held.key == g.agent.agent_ref)).collect();
        come.sort_by_key(|group| group.used_at());
        next.extend(come.iter().map(|g| Held { key: g.agent.agent_ref.clone(), is_pinned: false, leaves: None }));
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
        let waits = |held: &Held| group_of(&held.key).is_some_and(|g| g.longest_wait(&HashSet::new()).is_some());
        let mut seats: Vec<(usize, &Held)> = self.all.iter().enumerate().collect();
        seats.sort_by_key(|(at, held)| (!waits(held), *at));
        seats.truncate(most);
        seats.sort_by_key(|(at, _)| *at);
        self.seated = seats.into_iter().map(|(_, held)| held.key.clone()).collect();
    }

    fn tuck(&mut self, now: i64, spot: Spotted, has_note: bool) {
        let is_kept = !self.menu.is_empty() || self.is_dragged || has_note;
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

    /// Behind the edge the one that waits the longest looks out; a chat the user has in front of them does not count. It says
    /// the same once the pointer has brought the dock back over the window.
    fn peek(&self, facts: &Facts, groups: &[Group], view: &mut DockView) {
        let mut waiting: Vec<(i64, &str)> = groups
            .iter()
            .filter_map(|group| Some((waits_since(group.longest_wait(&facts.watched)?), group.agent.agent_ref.as_str())))
            .collect();
        waiting.sort();
        let Some(seat) = waiting.first().and_then(|(_, key)| view.seats.iter_mut().find(|seat| seat.key == *key)) else {
            return;
        };
        if waiting.len() > 1 {
            seat.label = format!("{}, +{}", seat.label, waiting.len() - 1);
        }
        view.peek = view.tucked.then(|| seat.key.clone());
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
                face: Face { face: agent.face.clone(), color: agent.shade.clone(), mood: mood_of(state) },
                provider: agent.is_built_in.then(|| agent.provider.clone()),
                pinned: self.all.iter().any(|held| held.key == *key && held.is_pinned),
                state,
                count: group.map(Group::unread).filter(|unread| state == State::Done && *unread > 0),
                label: label_of(facts, &name, state, is_waiting),
                name,
            })
        };
        let seats: Vec<Seat> = self.seated.iter().filter_map(seat).collect();
        let without = self.all.iter().filter(|held| !self.seated.contains(&held.key));
        let without: Vec<String> = without.filter_map(|held| Some(name_among(agent_of(facts, &held.key)?, &names))).collect();
        let mut view = empty(facts);
        view.seats = seats;
        view.more = without.len() as u32;
        view.labels.more = (!without.is_empty()).then(|| without.join(", "));
        view.terminals = self.has_terminals.then(|| terminals(facts));
        view
    }

    /// What the user did there.
    pub fn act(&mut self, facts: &Facts, word: DockWord) -> Option<Deed> {
        match word {
            DockWord::Ready => None,
            DockWord::Hover { on } => {
                (self.over, self.left) = if on { (Some(facts.now), None) } else { (None, Some(facts.now)) };
                None
            }
            DockWord::Open { key } => self.chat_of(facts, &key).map(Deed::Open),
            DockWord::New => Some(Deed::Open(NoticeTarget::NewChat { agent_ref: None, project_id: None })),
            DockWord::Terminals => {
                let longest = self.cells.iter().min_by_key(|(id, since)| (**since, id.as_str())).map(|(id, _)| id);
                let cell_id = longest.or_else(|| facts.cells.first().map(|cell| &cell.id))?;
                Some(Deed::Open(NoticeTarget::Cell { cell_id: cell_id.clone() }))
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
                let rows = match agent {
                    Some(key) => {
                        let is_pinned = self.all.iter().any(|held| held.key == key && held.is_pinned);
                        vec![
                            row(Choice::Main(key.clone()), "Otwórz w głównym oknie"),
                            row(Choice::NewChat(key.clone()), "Nowy czat"),
                            line(),
                            if is_pinned { row(Choice::Unpin(key), "Usuń z doku") } else { row(Choice::Pin(key), "Przypnij") },
                            row(Choice::Hide, "Ukryj dok"),
                        ]
                    }
                    None => vec![row(Choice::Hide, "Ukryj dok"), row(Choice::Settings, "Ustawienia")],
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
            DockWord::Hide => Some(self.hide(facts)),
        }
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
                let project_id = chat.map(|chat| chat.project_id.clone());
                Some(Deed::Open(NoticeTarget::NewChat { agent_ref: Some(key), project_id }))
            }
            Choice::Pin(key) => {
                let mut pins = self.pins_now(facts);
                pins.retain(|pin| *pin != key);
                pins.push(key);
                Some(self.pin(pins))
            }
            Choice::Unpin(key) => {
                let mut pins = self.pins_now(facts);
                pins.retain(|pin| *pin != key);
                Some(self.pin(pins))
            }
            Choice::Hide => Some(self.hide(facts)),
            Choice::Settings => Some(Deed::Main(NoticeTarget::Settings { row: "dock".into() })),
        }
    }

    /// The pointer pulls the dock: it is at the nearer edge under it. `at` in pixels, `grab`: how far down it was taken.
    pub fn dragged(&mut self, monitors: &[Monitor], at: (f64, f64), grab: f64, height: f64, choice: &DockChoice) {
        if self.is_dragged {
            self.pulled = place::dragged(monitors, at, grab, height, choice).or(self.pulled.take());
        }
    }

    /// It was let go: there it stays.
    pub fn dropped(&mut self) -> Option<Deed> {
        self.is_dragged = false;
        let DockChoice { screen, edge, offset, .. } = self.pulled.take()?;
        Some(Deed::Behave(json!({ "dock": { "screen": screen, "edge": edge, "offset": offset } })))
    }

    /// The chat of an agent; a new one for an agent without any.
    fn chat_of(&self, facts: &Facts, key: &str) -> Option<NoticeTarget> {
        agent_of(facts, key)?;
        let groups = groups(facts);
        let chat = groups.iter().find(|group| group.agent.agent_ref == key).and_then(|group| group.chat_to_open(&self.shown));
        Some(match chat {
            Some(chat) => NoticeTarget::Thread { thread_id: chat.id.0.clone() },
            None => NoticeTarget::NewChat { agent_ref: Some(key.into()), project_id: None },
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

    /// The pins the user sees now, those that did not get a seat too.
    fn pins_now(&self, facts: &Facts) -> Vec<String> {
        let held: Vec<String> = self.all.iter().filter(|held| held.is_pinned).map(|held| held.key.clone()).collect();
        if held.is_empty() { pins_of(facts, &groups(facts)) } else { held }
    }

    fn pin(&mut self, pins: Vec<String>) -> Deed {
        self.is_changed = true;
        Deed::Behave(json!({ "dock": { "pins": pins } }))
    }

    fn hide(&mut self, facts: &Facts) -> Deed {
        *self = Dock { goodbye: Some(facts.now + GOODBYE_MS), shown: std::mem::take(&mut self.shown), ..Dock::default() };
        Deed::Behave(json!({ "dock": { "on": false }, "dockNoticeSeen": true }))
    }
}

fn agent_of<'a>(facts: &'a Facts, key: &str) -> Option<&'a Agent> {
    facts.agents.iter().find(|agent| agent.agent_ref == key)
}

/// Those with a fixed seat, in their order. An agent that is gone takes its pin with it.
fn pins_of(facts: &Facts, groups: &[Group]) -> Vec<String> {
    if let Some(pins) = &facts.behaviour.dock.pins {
        return pins.iter().filter(|key| agent_of(facts, key).is_some()).cloned().collect();
    }
    let mut used: Vec<&Group> = groups.iter().filter(|group| group.is_used).collect();
    used.sort_by_key(|group| std::cmp::Reverse(group.used_at()));
    used.truncate(USED_LAST);
    // In the order they came into the user's life, so the next message moves nobody.
    used.sort_by(|a, b| a.first_at().cmp(&b.first_at()).then_with(|| a.agent.agent_ref.cmp(&b.agent.agent_ref)));
    used.iter().map(|group| group.agent.agent_ref.clone()).collect()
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

fn label_of(facts: &Facts, name: &str, state: State, is_waiting: bool) -> String {
    let word = match state {
        _ if is_waiting => return translate(&facts.language, "{name} czeka na Ciebie", &[("name", name)]),
        State::Done => return translate(&facts.language, "Gotowe: {name}", &[("name", name)]),
        State::Working => "Pracuje",
        State::Failed => "Błąd",
        State::Limit => "Osiągnięto limit użycia",
        // They wait for the user, so they are above.
        State::Question | State::Permission | State::Missed | State::CutOff | State::Rest => return name.into(),
    };
    translate(&facts.language, "{name}: {state}", &[("name", name), ("state", &say(facts, word))])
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
        labels: Labels { plus: say(facts, "Nowy czat"), more: None, menu: say(facts, "Więcej") },
    }
}

#[cfg(test)]
#[path = "dock_model_tests.rs"]
mod tests;
