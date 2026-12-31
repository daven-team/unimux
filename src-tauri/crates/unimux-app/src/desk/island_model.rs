//! What the islands show. Pure: [`Island::follow`] reads the app, [`Island::views`] says what stands at the top of every display
//! now, the rest is what the user does there. The clock comes in with every call, in epoch ms. Whether a display has its
//! island now is no question of this module ([`super::presence`]).
//!
//! All displays tell the same. News are the four things that call for the user: a request, a failure, a limit, an answer. One
//! of them at a time is told in words, once; then it stands in the small row with its sign, before those who work. A card, a
//! menu and a chat are only on the display with the pointer. Nothing here opens by itself, and a pointer that rests there
//! always opens the card: with nothing to tell it has the chats used last.

use std::collections::{HashMap, HashSet};

use serde_json::json;
use unimux_accounts::localtime::{local_fields, local_to_utc, utc_fields};
use unimux_chat::attention::{self, Seen, ThreadState};
use unimux_chat::redact::mask;
use unimux_chat::{ApprovedBy, AskKind, ChatThread, Doing, FailKind, RequestId, Speaker, Standstill, ThreadId, ThreadStatus};
use unimux_core::i18n::translate;
use unimux_mcp::approval::thread_of;

use super::cells::Cell;
use super::cuts::BACK_MS;
use super::island_card::{self, Drawn, Press, one_line};
use super::island_faces as faces;
use super::island_tickets::Tickets;
use super::life::Kind;
use super::limits;
use super::place::ISLANDS;
use super::service::{Deed, Facts};

use super::view::{
    Button, ButtonKind, Card, CardState, Face, Fact, IslandKind, IslandView, IslandWord, Mood, Row, Sign, State, Stop,
};
use crate::commands::os::NoticeTarget;
use crate::control::Pill;

/// The pointer rests so long before the card opens, and is away so long before it closes. One on its way to a window below
/// opens nothing.
const REST_MS: i64 = 180;
const LEAVE_MS: i64 = 250;

/// How long one of the news is told in words.
const ASK_MS: i64 = 12_000;
const READY_MS: i64 = 8_000;
const FAILED_MS: i64 = 10_000;
/// A failure, an answer and a request nobody answered in time stand in the small row until somebody saw them, and no longer.
const LATEST_MS: i64 = 10 * 60_000;
/// The sign of what an agent does stays at least so long.
const SIGN_MS: i64 = 2_000;
/// A short turn is no work to show.
const WORK_MS: i64 = 2_000;
/// Without work the face falls asleep.
const ASLEEP_MS: i64 = 10 * 60_000;
/// The word after the island was switched off.
const GOODBYE_MS: i64 = 4_000;
/// An answer that went nowhere.
const SENT_MS: i64 = 6_000;
/// A card that was opened without a pointer, by a screen reader.
const READ_MS: i64 = 20_000;
/// A card that says something else now may be smaller, and the pointer beside it: it waits for the pointer to come.
const HOLD_MS: i64 = 4_000;
/// How long it is known that something is over: the notification about it may be on its way.
const GONE_MS: i64 = 15_000;
/// An agent that goes on and is ready again so soon is not told in words once more: its sign says it.
const AGAIN_MS: i64 = 60_000;
/// Between two steps of an agent in a program nothing says for a moment that it uses one.
const HEAD_MS: i64 = 1_000;
const FACES: usize = 3;
const ROWS: usize = 5;
const ROWS_OF_ASK: usize = 4;
/// The chats used last, when nobody works and nothing calls.
const RECENT: usize = 3;
/// A limit is told from this part of it on, in percent.
const NEAR_LIMIT: f64 = 80.0;
/// A card that has just opened under the pointer stops nobody: the click may have been for the pill.
const FIRM_MS: i64 = 500;

const HOUR: i64 = 3_600_000;

/// Where something happened. Two of one agent are two.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub enum Source {
    Thread(String),
    Cell(String),
    Run(String),
}

/// What a notification and the island both can say about a source.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Class {
    Asks,
    /// Failed, or stopped at a limit.
    Failed,
    Ready,
}

fn class_of(kind: IslandKind) -> Class {
    match kind {
        IslandKind::Ask => Class::Asks,
        IslandKind::Ready => Class::Ready,
        _ => Class::Failed,
    }
}

/// One thing that calls for the user, as the app says it now.
#[derive(Debug, Clone, PartialEq)]
struct Signal {
    /// The same while it is the same event.
    key: String,
    source: Source,
    kind: IslandKind,
    state: State,
    face: Option<Face>,
    name: String,
    place: String,
    /// The word beside the name.
    word: String,
    drawn: Drawn,
    target: NoticeTarget,
    /// It lasts until somebody answers.
    stays: bool,
    /// The user wants no notifications of this agent.
    is_quiet: bool,
}

struct Item {
    signal: Signal,
    since: i64,
    /// Since when it is told in words for all to see.
    told_at: Option<i64>,
    /// It is told no more: its time is up, something told more, or it was there before anybody could tell.
    is_told: bool,
    /// The pointer was on it, or the user has its chat in front of them.
    is_seen: bool,
}

impl Item {
    /// How long it is told in words.
    fn takes(&self) -> i64 {
        match self.signal.kind {
            IslandKind::Ask => ASK_MS,
            IslandKind::Ready => READY_MS,
            _ => FAILED_MS,
        }
    }
    /// What stands first: a request before a failure, a failure before a limit, a limit before an answer.
    fn rank(&self) -> u8 {
        match self.signal.kind {
            IslandKind::Ask => 0,
            IslandKind::Failed => 1,
            IslandKind::Limit => 2,
            _ => 3,
        }
    }
}

/// A display, by its number in [`Island::views`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Display {
    pub is_there: bool,
    pub is_main: bool,
}

/// What the displays are to show.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Shows {
    pub islands: [Option<IslandView>; ISLANDS],
    /// Something is told in words, or would be if anybody could see it.
    pub is_news: bool,
}

/// Something that called for the user a moment ago.
struct Gone {
    source: Source,
    class: Class,
    at: i64,
    is_seen: bool,
}

/// How the request on the open card ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum End {
    Answered,
    /// Nobody answered in time.
    Missed,
    /// Nobody answered in time, and the agent went on with its question open in the chat.
    StillAsks,
    /// Whoever asked was stopped.
    Stopped,
}

impl End {
    fn word(self) -> &'static str {
        match self {
            End::Answered => "Już odpowiedziano",
            End::Missed => "Nie doczekał się zgody",
            End::StillAsks => "Ma pytanie",
            End::Stopped => "Przerwane",
        }
    }
}

/// An answer that was given here.
struct Sending {
    about: String,
    n: u32,
    since: i64,
    /// It got to the agent.
    is_sent: bool,
    /// It did not.
    has_failed: bool,
}

/// What a row of the card does.
#[derive(Debug, Clone)]
enum RowDeed {
    Open(NoticeTarget),
    Menu(MenuItem),
}

/// The card, from its opening to its closing: what is on it does not change under the pointer.
struct Opened {
    view: IslandView,
    /// The key of the item it is about.
    about: Option<String>,
    /// What that opens, also when the item is gone.
    target: Option<NoticeTarget>,
    /// How that ended, once somebody told.
    end: Option<End>,
    drawn: Drawn,
    rows: Vec<RowDeed>,
    /// The rows whose agents were told to stop here.
    halted: Vec<(u32, Source)>,
    since: i64,
    /// It stays until then without a pointer on it.
    until: Option<i64>,
}

#[derive(Default)]
pub struct Island {
    items: Vec<Item>,
    gone: Vec<Gone>,
    /// The sources that were looked at before: what they say the first time is no news.
    known: HashSet<Source>,
    /// Who works, and since when.
    works: Vec<(Source, i64)>,
    last_work: i64,
    tickets: Tickets,
    sending: Option<Sending>,
    opened: Option<Opened>,
    /// How the requests of the chats ended a moment ago, by the keys of their items.
    ends: Vec<(String, ApprovedBy, i64)>,
    /// What every agent that works does, as its sign says it, and since when.
    signs: Vec<(Source, Option<Doing>, i64)>,
    /// The key of the item that is told in words.
    wide: Option<String>,
    /// The display the pointer is on, or was last.
    on: usize,
    /// Since when the pointer is there.
    pointer: Option<i64>,
    /// Since when it rests on what the pill says now. One that lay there before the pill said it does not count.
    rests: Option<i64>,
    left_at: Option<i64>,
    /// What the pill is about.
    pill: Option<(IslandKind, Option<String>)>,
    /// The last view of every display, which the menu takes the place of.
    last: [Option<IslandView>; ISLANDS],
    /// The user hid it until then.
    hidden_until: i64,
    /// After an answer the pointer has to leave before the card opens again.
    is_done: bool,
    goodbye: Option<i64>,
    /// Until when it says that the control was stopped.
    control_until: Option<i64>,
    /// Who used a program last while a chat was open here, and until when that still stands above it.
    head: Option<(IslandView, i64)>,
    /// A chat is open in this one. After that it goes back into the pill until then, also when it is switched off.
    grown_on: Option<usize>,
    back_until: Option<(usize, i64)>,
    /// What the view shows, for the notifications.
    says: Vec<(Source, Class)>,
    /// Whose answer was told in words, and when last.
    told: HashMap<Source, i64>,
}

/// The key of a request of a chat, before its id.
const REQUEST: &str = "request:";

/// The chat or the cell with the question. It is only shown: a consent is never given on the desktop.
fn asked_at(pill: &Pill) -> Option<NoticeTarget> {
    let actor = match pill {
        Pill::Begins { actor, .. } | Pill::Asks { actor, .. } | Pill::Uses { actor, .. } => actor,
        Pill::Stopped { .. } => return None,
    };
    Some(match thread_of(actor) {
        Some(thread) => NoticeTarget::Thread { thread_id: thread.to_string() },
        // The question of a cell is a dialog of the main window.
        None if matches!(pill, Pill::Asks { .. }) => NoticeTarget::Window,
        None => NoticeTarget::Cell { cell_id: actor.clone() },
    })
}

fn stopped_until(pill: &Pill) -> Option<i64> {
    match pill {
        Pill::Stopped { until } => Some(*until),
        _ => None,
    }
}

/// Who uses which program, and the way to stop it.
fn control_view(facts: &Facts, pill: &Pill) -> IslandView {
    let words = Words(&facts.language);
    let stop = |key: &Option<&'static str>| Some(Stop { label: words.say("Zatrzymaj"), key: key.map(str::to_string) });
    let (title, stop) = match pill {
        Pill::Begins { name, key, .. } => (words.with("{name} chce użyć programu", &[("name", name)]), stop(key)),
        Pill::Asks { name, .. } => (words.with("{name} pyta o zgodę", &[("name", name)]), None),
        Pill::Uses { name, program, key, .. } => {
            (words.with("{name} używa: „{program}”", &[("name", name), ("program", program)]), stop(key))
        }
        Pill::Stopped { .. } => (words.say("Zatrzymano sterowanie. Wróci, gdy napiszesz do agenta."), None),
    };
    IslandView { kind: IslandKind::Control, title, stop, ..IslandView::default() }
}

/// Every text of a signal in one place.
struct Words<'a>(&'a str);

impl Words<'_> {
    fn say(&self, key: &str) -> String {
        self.with(key, &[])
    }
    fn with(&self, key: &str, params: &[(&str, &str)]) -> String {
        translate(self.0, key, params)
    }
}

fn is_busy(thread: &ChatThread) -> bool {
    matches!(thread.status, ThreadStatus::Working | ThreadStatus::Starting | ThreadStatus::Resuming)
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

/// A phrase as a sentence of its own.
fn sentence(phrase: &str) -> String {
    let mut letters = phrase.chars();
    let first = letters.next().map(|c| c.to_uppercase().to_string()).unwrap_or_default();
    format!("{first}{}.", letters.as_str())
}

/// `errorPhrase` of src/shared/alerts.ts.
fn error_phrase(code: &str) -> &'static str {
    match code {
        "overloaded" => "serwer przeciążony",
        "authentication_failed" => "błąd uwierzytelniania",
        "oauth_org_not_allowed" => "organizacja bez dostępu",
        "account_on_hold" => "konto wstrzymane",
        "billing_error" => "problem z rozliczeniem",
        "invalid_request" => "nieprawidłowe żądanie",
        "model_not_found" => "nie znaleziono modelu",
        "server_error" => "błąd serwera",
        "max_output_tokens" => "limit tokenów odpowiedzi",
        "cloud_credential_error" => "błąd poświadczeń chmury",
        "cli-exited" => "CLI zakończył działanie",
        _ => "nieznany błąd",
    }
}

fn is_limit(code: &str) -> bool {
    matches!(code, "rate_limit" | "usage-limit")
}

fn name_of(facts: &Facts, thread: &ChatThread) -> String {
    let own = facts.agents.iter().find(|a| a.agent_ref == thread.agent_ref).map(|a| a.name.clone());
    let name = own.or_else(|| facts.names.get(&thread.agent_ref).cloned());
    one_line(&name.unwrap_or_else(|| thread.agent_ref.rsplit(':').next().unwrap_or_default().to_string()), 80)
}

fn place_of(facts: &Facts, project: &str) -> String {
    one_line(facts.projects.get(project).map_or("", String::as_str), 60)
}

fn cell_face(facts: &Facts, cell: &Cell, mood: Mood) -> Face {
    match &cell.agent_ref {
        Some(agent) => faces::face(&facts.agents, agent, mood),
        None => faces::of_cli(&cell.provider, mood),
    }
}

/// When the limit is over at which a chat stands: what its provider said there, and what its account says.
fn limit_of_chat(facts: &Facts, thread: &ChatThread) -> Option<i64> {
    let provider = thread.provider.as_str();
    let all: Vec<_> = [&facts.limits, &facts.accounts].into_iter().filter_map(|of| of.get(provider)).flatten().cloned().collect();
    limits::reset_at(&all, facts.now, thread.model.as_deref())
}

/// The same for a cell: only its account knows.
fn limit_of_cell(facts: &Facts, cell: &Cell) -> Option<i64> {
    limits::reset_at(facts.accounts.get(&cell.provider)?, facts.now, cell.model.as_deref())
}

/// The card of a limit: until when, and that nobody has to do anything only when that is so.
fn limit_card(words: &Words, ends: Option<String>, goes_on: bool) -> Drawn {
    let text = match ends {
        Some(time) => words.with("Limit do {time}.", &[("time", &time)]),
        None => sentence(&words.say("Osiągnięto limit użycia")),
    };
    let text = if goes_on { format!("{text} {}", words.say("Ruszy sam.")) } else { text };
    Drawn::shown(&|key, params| words.with(key, params), None, &text, false)
}

fn limit_word(words: &Words, ends: Option<&str>) -> String {
    match ends {
        Some(time) => words.with("Limit do {time}", &[("time", time)]),
        None => words.say("Osiągnięto limit użycia"),
    }
}

/// The user wants to hear nothing of this chat, as `isQuiet` of the page has it. The conversation of a group goes by the switch
/// of the group alone, as its settings show no other; the chat in which a member does its part goes by both.
fn is_quiet(facts: &Facts, thread: &ChatThread) -> bool {
    let is = |key: &str| facts.quiet_agents.contains(key);
    let Some(channel) = &thread.channel_id else { return is(&thread.agent_ref) };
    is(&format!("channel:{channel}")) || facts.leads.get(channel) != Some(&thread.agent_ref) && is(&thread.agent_ref)
}

/// What a chat calls the user for; more than one when it waits for more than one answer.
fn of_thread(facts: &Facts, words: &Words, thread: &ChatThread) -> Vec<Signal> {
    let id = &thread.id.0;
    let say = |key: &str, params: &[(&str, &str)]| words.with(key, params);
    let source = Source::Thread(id.clone());
    let make = |key: String, kind, state, mood, word: String, drawn| Signal {
        key,
        source: source.clone(),
        kind,
        state,
        face: Some(faces::face(&facts.agents, &thread.agent_ref, mood)),
        name: name_of(facts, thread),
        place: place_of(facts, &thread.project_id),
        word,
        drawn,
        target: NoticeTarget::Thread { thread_id: id.clone() },
        stays: true,
        is_quiet: is_quiet(facts, thread),
    };
    let open: Vec<_> = facts.asks.iter().filter(|ask| ask.thread == thread.id).collect();
    if !open.is_empty() {
        let folders: Vec<&str> =
            [Some(thread.cwd.as_str()), thread.worktree.as_ref().map(|w| w.path.as_str())].into_iter().flatten().collect();
        let card = |ask: &&unimux_chat::OpenApproval| {
            let is_question = ask.request.kind == unimux_chat::ApprovalKind::Question;
            let (state, word) =
                if is_question { (State::Question, "Ma pytanie") } else { (State::Permission, "Czeka na zgodę") };
            let drawn = island_card::of_request(ask, &folders, &say);
            make(format!("{REQUEST}{}", ask.request.request_id), IslandKind::Ask, state, Mood::Waiting, words.say(word), drawn)
        };
        return open.iter().map(card).collect();
    }
    let state = ThreadState::from(thread);
    if attention::of_thread(&state, Seen::default()).section.is_none() {
        return vec![];
    }
    if state.needs_you || thread.status == ThreadStatus::NeedsYou {
        // A request that was settled a moment ago: the chat has not heard of it yet.
        let is_settled = thread.asks.is_some() && thread.open_questions == 0;
        if thread.status == ThreadStatus::NeedsYou || is_settled {
            return vec![];
        }
        let kind = thread.asks.as_ref().map_or(AskKind::Question, |ask| ask.kind);
        let (state, word) =
            if kind == AskKind::Question { (State::Question, "Ma pytanie") } else { (State::Permission, "Czeka na zgodę") };
        let text = thread.asks.as_ref().map_or("", |ask| ask.text.as_str());
        let drawn = Drawn::shown(&say, Some(words.say(word)), text, kind == AskKind::Permission);
        return vec![make(format!("open:{id}"), IslandKind::Ask, state, Mood::Waiting, words.say(word), drawn)];
    }
    if is_busy(thread) {
        return vec![];
    }
    if let Some(missed) = &thread.missed {
        // The pill has no room for what it was about.
        let word = words.say("Nie doczekał się zgody");
        let text = match island_card::what_text(&one_line(&mask(&missed.text), 200), &say).as_str() {
            "" => word.clone(),
            what => words.with("Nie doczekał się zgody: {what}", &[("what", what)]),
        };
        let drawn = Drawn::shown(&say, None, &text, false);
        let signal = make(format!("missed:{id}:{}", missed.at), IslandKind::Ask, State::Missed, Mood::Waiting, word, drawn);
        return vec![Signal { stays: false, ..signal }];
    }
    let is_limited = thread.standstill == Some(Standstill::Limit)
        || thread.unseen_failure == Some(FailKind::Limit)
        || thread.resume_at.is_some();
    if is_limited {
        let ends = thread.resume_at.or_else(|| limit_of_chat(facts, thread));
        let ends = ends.map(|at| limits::time_text(at, facts.now, &facts.language));
        let (word, drawn) = (limit_word(words, ends.as_deref()), limit_card(words, ends, thread.resume_at.is_some()));
        let signal = make(format!("limit:{id}"), IslandKind::Limit, State::Limit, Mood::Asleep, word, drawn);
        return vec![Signal { stays: false, ..signal }];
    }
    if let Some(kind) = thread.unseen_failure {
        let drawn = Drawn::shown(&say, None, &sentence(&words.say(fail_text(kind))), false);
        let signal = make(format!("failed:{id}"), IslandKind::Failed, State::Failed, Mood::Worried, words.say("Błąd"), drawn);
        return vec![Signal { stays: false, ..signal }];
    }
    // Only an answer to the user: what an agent or an automation started tells whoever started it, until the user writes there.
    let letters = if thread.channel_id.is_none() { thread.letters() } else { 0 };
    match &thread.last_message {
        Some(last) if letters > 0 && last.from == Speaker::Agent => {
            let drawn = Drawn::answer(&say, &last.text);
            let signal =
                make(format!("ready:{id}:{}", last.at), IslandKind::Ready, State::Done, Mood::Done, words.say("Gotowe"), drawn);
            vec![Signal { stays: false, ..signal }]
        }
        _ => vec![],
    }
}

fn of_cell(facts: &Facts, words: &Words, cell: &Cell) -> Option<Signal> {
    if cell.muted || cell.status != "waiting" {
        return None;
    }
    let say = |key: &str, params: &[(&str, &str)]| words.with(key, params);
    let key = |kind: &str| format!("{kind}:{}:{}", cell.id, cell.episode);
    let (kind, state, mood, word, drawn, key) = match cell.reason.as_deref() {
        Some("attention") => {
            let is_consent = cell.need.as_deref() == Some("permission");
            let (state, word) = if is_consent { (State::Permission, "Czeka na zgodę") } else { (State::Question, "Ma pytanie") };
            (IslandKind::Ask, state, Mood::Waiting, words.say(word), cell_card(cell, &say, word), key("ask"))
        }
        Some("error") => {
            let code = cell.error.as_deref().unwrap_or("unknown");
            if is_limit(code) {
                let ends = limit_of_cell(facts, cell).map(|at| limits::time_text(at, facts.now, &facts.language));
                let word = limit_word(words, ends.as_deref());
                (IslandKind::Limit, State::Limit, Mood::Asleep, word, limit_card(words, ends, false), key("limit"))
            } else {
                let card = Drawn::shown(&say, None, &sentence(&words.say(error_phrase(code))), false);
                (IslandKind::Failed, State::Failed, Mood::Worried, words.say("Błąd"), card, key("failed"))
            }
        }
        _ if cell.has_worked => (IslandKind::Ready, State::Done, Mood::Done, words.say("Gotowe"), Drawn::default(), key("ready")),
        _ => return None,
    };
    Some(Signal {
        key,
        source: Source::Cell(cell.id.clone()),
        kind,
        state,
        face: Some(cell_face(facts, cell, mood)),
        name: one_line(&cell.name, 80),
        place: one_line(&cell.place, 60),
        word,
        drawn,
        target: NoticeTarget::Cell { cell_id: cell.id.clone() },
        stays: kind == IslandKind::Ask,
        is_quiet: cell.agent_ref.as_ref().is_some_and(|agent| facts.quiet_agents.contains(agent)),
    })
}

/// The question of a CLI. Only a command its hook told us whole can be answered; the rest stands in the terminal.
fn cell_card(cell: &Cell, say: island_card::Say, word: &str) -> Drawn {
    let command = cell.command.as_ref().and_then(|input| island_card::plain_command(input, say));
    if let (Some((text, note)), Some(token)) = (command, &cell.token) {
        let press = |allow| Press::Cell { cell: cell.id.clone(), token: token.clone(), allow, command: text.clone() };
        let choices = island_card::consent(say, press(true), press(false));
        return Drawn { lead: Some(say("Chce uruchomić polecenie", &[])), text, mono: true, cut: false, note, choices };
    }
    let text = cell.command.as_ref().and_then(|input| input["command"].as_str()).unwrap_or_default();
    let lead = match cell.tool.as_deref() {
        _ if !text.is_empty() => say("Chce uruchomić polecenie", &[]),
        Some(tool) if cell.need.as_deref() == Some("permission") => island_card::tool_lead(&one_line(tool, 60), say),
        _ => say(word, &[]),
    };
    Drawn::shown(say, Some(lead), text, true)
}

fn signals(facts: &Facts) -> Vec<Signal> {
    let words = Words(&facts.language);
    let mut all: Vec<Signal> = facts.threads.iter().flat_map(|thread| of_thread(facts, &words, thread)).collect();
    all.extend(facts.clis.iter().filter_map(|cell| of_cell(facts, &words, cell)));
    let say = |key: &str, params: &[(&str, &str)]| words.with(key, params);
    all.extend(facts.runs.iter().filter(|run| run.waits || run.failed).map(|run| {
        let (kind, state, word) = if run.waits {
            (IslandKind::Ask, State::Permission, "Czeka na zgodę")
        } else {
            (IslandKind::Failed, State::Failed, "Błąd")
        };
        let text = run.text.as_deref().map(mask).unwrap_or_default();
        Signal {
            key: format!("run:{}:{word}:{}", run.id, run.step),
            source: Source::Run(run.id.clone()),
            kind,
            state,
            face: None,
            name: one_line(&run.name, 80),
            place: place_of(facts, &run.project_id),
            word: words.say(word),
            drawn: Drawn::shown(&say, Some(words.say(word)), &text, false),
            target: NoticeTarget::Workflow {
                project_id: run.project_id.clone(),
                workflow_id: run.workflow_id.clone(),
                run_id: Some(run.id.clone()),
            },
            stays: run.waits,
            is_quiet: false,
        }
    }));
    all
}

/// Who works: the source, the face, the name, what it is about, and what a click opens.
struct Worker {
    source: Source,
    face: Face,
    name: String,
    line: String,
    target: NoticeTarget,
    doing: Option<Doing>,
}

fn workers(facts: &Facts) -> Vec<Worker> {
    let threads = facts.threads.iter().filter(|t| is_busy(t) && !facts.asks.iter().any(|ask| ask.thread == t.id));
    let threads = threads.map(|thread| Worker {
        source: Source::Thread(thread.id.0.clone()),
        face: faces::face(&facts.agents, &thread.agent_ref, Mood::Working),
        name: name_of(facts, thread),
        line: one_line(unimux_chat::thread_rules::shown_title(thread), 90),
        target: NoticeTarget::Thread { thread_id: thread.id.0.clone() },
        doing: facts.doing.get(&thread.id).copied(),
    });
    let cells = facts.clis.iter().filter(|cell| cell.status == "working").map(|cell| Worker {
        source: Source::Cell(cell.id.clone()),
        face: cell_face(facts, cell, Mood::Working),
        name: one_line(&cell.name, 80),
        line: one_line(&cell.place, 60),
        target: NoticeTarget::Cell { cell_id: cell.id.clone() },
        doing: cell.doing,
    });
    threads.chain(cells).collect()
}

/// The providers of whoever stands at a limit now: only for them somebody asks when it is over.
pub fn at_a_limit(threads: &[ChatThread], cells: &[Cell]) -> HashSet<String> {
    let threads = threads.iter().filter(|t| t.standstill == Some(Standstill::Limit) || t.unseen_failure == Some(FailKind::Limit));
    let cells = cells.iter().filter(|cell| cell.error.as_deref().is_some_and(is_limit));
    threads.map(|t| t.provider.as_str().to_string()).chain(cells.map(|cell| cell.provider.clone())).collect()
}

/// How it ended, as far as the app tells. Of a request of a chat [`Island::settled`] hears.
fn end_of(facts: &Facts, signal: &Signal) -> Option<End> {
    let is_stopped = match &signal.source {
        Source::Cell(id) => !facts.clis.iter().any(|cell| cell.id == *id && cell.status == "working"),
        Source::Run(id) => facts.runs.iter().any(|run| run.id == *id && run.failed),
        Source::Thread(_) if signal.key.starts_with(REQUEST) || !signal.stays => return None,
        // Of its open question.
        Source::Thread(_) => false,
    };
    Some(if is_stopped { End::Stopped } else { End::Answered })
}

/// What an agent does, in words.
fn doing_word(doing: Option<Doing>) -> &'static str {
    match doing {
        Some(Doing::Think) => "Myśli",
        Some(Doing::Read) => "Czyta pliki",
        Some(Doing::Write) => "Zmienia pliki",
        Some(Doing::Run) => "Uruchamia polecenie",
        Some(Doing::Web) => "Szuka w internecie",
        None => "Pracuje",
    }
}

/// The sign of something that calls for the user.
fn sign_of(state: State) -> Option<Sign> {
    match state {
        State::Question | State::Permission | State::Missed | State::CutOff => Some(Sign::Ask),
        State::Failed => Some(Sign::Error),
        State::Limit => Some(Sign::Limit),
        State::Done => Some(Sign::Done),
        State::Working | State::Rest => None,
    }
}

impl Signal {
    /// Its face with the sign beside it.
    fn signed(&self) -> Option<Face> {
        self.face.clone().map(|face| Face { sign: sign_of(self.state), ..face })
    }
}

/// Every agent once, as it stands first.
fn different(all: impl Iterator<Item = Face>) -> Vec<Face> {
    let mut faces: Vec<Face> = Vec::new();
    for face in all {
        if !faces.iter().any(|f| f.face == face.face && f.color == face.color) {
            faces.push(face);
        }
    }
    faces
}

impl Island {
    /// Reads the app anew.
    pub fn follow(&mut self, facts: &Facts) {
        let now = facts.now;
        let signals = signals(facts);
        let items = std::mem::take(&mut self.items);
        let mut old: HashMap<String, Item> = items.into_iter().map(|item| (item.signal.key.clone(), item)).collect();
        for signal in signals {
            // An answer of this run is news also in a chat nobody looked at yet; one from before it is not. A run of a workflow
            // is only told when it waits or failed since the start.
            let is_run = matches!(signal.source, Source::Run(_));
            let is_first = !self.known.contains(&signal.source) && !signal.stays && !is_run;
            let item = match old.remove(&signal.key) {
                Some(item) => Item { signal, ..item },
                None => {
                    let is_again =
                        signal.kind == IslandKind::Ready && self.told.get(&signal.source).is_some_and(|at| now - at < AGAIN_MS);
                    let is_told = is_first || is_again || facts.is_quiet || signal.is_quiet;
                    Item { signal, since: now, told_at: None, is_told, is_seen: is_first }
                }
            };
            self.items.push(item);
        }
        let threads = facts.threads.iter().map(|thread| Source::Thread(thread.id.0.clone()));
        let cells = facts.clis.iter().map(|cell| Source::Cell(cell.id.clone()));
        self.known = threads.chain(cells).collect();
        for (_, item) in old {
            if let Some(opened) = self.opened.as_mut().filter(|opened| opened.about.as_ref() == Some(&item.signal.key)) {
                opened.end = end_of(facts, &item.signal);
            }
            self.over(item, now);
        }
        self.gone.retain(|gone| now - gone.at < GONE_MS);
        self.ends.retain(|(_, _, at)| now - at < GONE_MS);
        self.told.retain(|_, at| now - *at < AGAIN_MS);

        let works = workers(facts);
        let since = |source: &Source| self.works.iter().find(|(known, _)| known == source).map_or(now, |(_, since)| *since);
        let has_stopped = works.is_empty() && !self.works.is_empty();
        self.works = works.iter().map(|worker| (worker.source.clone(), since(&worker.source))).collect();
        let last = facts.threads.iter().filter_map(|t| t.last_message.as_ref()).map(|last| last.at).max().unwrap_or(0);
        self.last_work = self.last_work.max(if works.is_empty() && !has_stopped { last } else { now }).min(now);
    }

    /// The request `id` of a chat was settled, and by whom.
    pub fn settled(&mut self, id: &RequestId, by: ApprovedBy, now: i64) {
        self.ends.push((format!("{REQUEST}{id}"), by, now));
    }

    /// An item that calls no more.
    fn over(&mut self, item: Item, now: i64) {
        let class = class_of(item.signal.kind);
        self.gone.push(Gone { source: item.signal.source.clone(), class, at: now, is_seen: item.is_seen });
    }

    /// What every display shows. The numbers of the views are given later.
    pub fn views(&mut self, facts: &Facts, displays: [Display; ISLANDS]) -> Shows {
        let now = facts.now;
        let words = Words(&facts.language);
        let is_there = |n: &usize| displays[*n].is_there;
        let main = (0..ISLANDS).find(|n| displays[*n].is_there && displays[*n].is_main);
        let chat_on = (0..ISLANDS).filter(is_there).find(|n| facts.chat_in(Kind::Island(*n as u8)).is_some());
        // Whoever uses the computer is told on one display. With a chat open there it is a line above that.
        let control = facts.control.as_ref();
        self.control_until = control.and_then(stopped_until);
        match control {
            Some(pill) => self.head = chat_on.map(|_| (control_view(facts, pill), now + HEAD_MS)),
            None => self.head = self.head.take().filter(|(_, until)| now < *until && chat_on.is_some()),
        }
        let control_on = main.filter(|_| control.is_some());
        let is_taken = |n: &usize| chat_on == Some(*n) || control_on == Some(*n);
        if is_taken(&self.on) {
            // No card stays open below it.
            self.close();
        }
        if chat_on == Some(self.on) {
            // Then it is the pill again, also under a pointer that is there.
            self.is_done = self.pointer.is_some();
        }
        if self.grown_on != chat_on {
            self.back_until = self.grown_on.filter(|_| chat_on.is_none()).map(|on| (on, now + BACK_MS));
            self.grown_on = chat_on;
        }
        self.back_until = self.back_until.filter(|(_, until)| now < *until);

        self.says.clear();
        let has_room = (0..ISLANDS).filter(is_there).any(|n| !is_taken(&n));
        let pill = if has_room { self.pill(facts, &words) } else { None };
        let mut shows = Shows { is_news: self.wide.is_some(), ..Shows::default() };
        for n in (0..ISLANDS).filter(is_there) {
            let view = if chat_on == Some(n) {
                let head = self.head.as_ref().filter(|_| main == Some(n)).map(|(view, _)| view.clone());
                let (is_called, low) = facts.chat.as_ref().map_or((false, None), |chat| (chat.is_quick, chat.low));
                Some(IslandView { chat: true, is_called, low, ..head.unwrap_or_default() })
            } else if control_on == Some(n) {
                control.map(|pill| control_view(facts, pill))
            } else if let Some(pill) = &pill {
                Some(if n == self.on { self.under_the_pointer(facts, &words, pill.clone()) } else { pill.clone() })
            } else if self.says_goodbye(now) && n == self.on {
                Some(IslandView {
                    title: words.say("Wyspa jest wyłączona. Włączysz ją w menu Widok."), ..IslandView::default()
                })
            } else if self.back_until.is_some_and(|(on, _)| on == n) {
                Some(self.small(facts, &words))
            } else {
                None
            };
            shows.islands[n] = view.map(|view| IslandView { lang: facts.language.clone(), ..view });
        }
        self.last = shows.islands.clone();
        shows
    }

    /// The pill all displays have; `None`: it is switched off or hidden.
    fn pill(&mut self, facts: &Facts, words: &Words) -> Option<IslandView> {
        let now = facts.now;
        self.hidden_until = if facts.behaviour.island.on { facts.behaviour.island.hidden_until } else { 0 };
        self.goodbye = self.goodbye.filter(|until| now < *until);
        if self.goodbye.is_some() || !Self::waits(facts) {
            self.wide = None;
            self.close();
            return None;
        }
        self.pace(facts);
        self.expire(facts);
        self.choose();
        let calls = self.calls(now);
        self.says = calls.iter().map(|at| &self.items[*at].signal).map(|s| (s.source.clone(), class_of(s.kind))).collect();
        Some(self.news(words, &calls).unwrap_or_else(|| self.small(facts, words)))
    }

    /// The signs of those who work. One stays for a moment, so nothing flickers while an agent goes from one thing to the next.
    fn pace(&mut self, facts: &Facts) {
        let now = facts.now;
        let old = std::mem::take(&mut self.signs);
        self.signs = workers(facts)
            .into_iter()
            .map(|Worker { source, doing, .. }| match old.iter().find(|(known, ..)| *known == source) {
                Some((_, shown, since)) if *shown == doing || now - since < SIGN_MS && now >= *since => (source, *shown, *since),
                _ => (source, doing, now),
            })
            .collect();
    }

    fn doing(&self, source: &Source) -> Option<Doing> {
        self.signs.iter().find(|(known, ..)| known == source).and_then(|(_, doing, _)| *doing)
    }

    /// The time of the news.
    fn expire(&mut self, facts: &Facts) {
        let now = facts.now;
        for item in &mut self.items {
            // The chat in front of the user says it itself. Another window of unimux in front says nothing about it.
            if matches!(&item.signal.source, Source::Thread(id) if facts.watched.contains(&ThreadId(id.clone()))) {
                (item.is_seen, item.is_told) = (true, true);
            }
            item.is_told |= facts.is_quiet || !item.signal.stays && now - item.since >= LATEST_MS;
        }
        let is_over = |item: &Item| item.told_at.is_some_and(|at| now - at >= item.takes());
        if self.items.iter().any(|item| self.wide.as_ref() == Some(&item.signal.key) && is_over(item)) {
            // What came meanwhile was in its number: it is told with its sign.
            self.items.iter_mut().for_each(|item| item.is_told = true);
        }
        if let Some(sending) = &mut self.sending
            && !sending.has_failed
            && now - sending.since >= SENT_MS
        {
            sending.has_failed = true;
            self.tickets.clear();
        }
    }

    /// What is told in words now: one at a time, and only something more urgent takes the place of another.
    fn choose(&mut self) {
        let is_wide = |item: &Item| self.wide.as_ref() == Some(&item.signal.key);
        let new = self.items.iter().enumerate().filter(|(_, item)| !item.is_told && (!item.is_seen || is_wide(item)));
        let best = new.min_by_key(|(at, item)| (item.rank(), !is_wide(item), item.since, *at)).map(|(at, _)| at);
        let key = best.map(|at| self.items[at].signal.key.clone());
        if self.wide != key {
            for item in self.items.iter_mut().filter(|item| self.wide.as_ref() == Some(&item.signal.key)) {
                item.is_told = true;
            }
            self.wide = key;
        }
    }

    /// Whatever calls for the user now, the first one first: what is told, then the most urgent, then what waits longest.
    fn calls(&self, now: i64) -> Vec<usize> {
        let calls = |item: &Item| item.signal.stays || !item.is_seen && now - item.since < LATEST_MS;
        let is_wide = |item: &Item| self.wide.as_ref() == Some(&item.signal.key);
        let mut all: Vec<usize> =
            (0..self.items.len()).filter(|at| calls(&self.items[*at]) || is_wide(&self.items[*at])).collect();
        all.sort_by_key(|at| (!is_wide(&self.items[*at]), self.items[*at].rank(), self.items[*at].since));
        all
    }

    /// Those who work long enough to show it.
    fn busy(&self, facts: &Facts) -> Vec<Worker> {
        let started = |source: &Source| self.works.iter().any(|(who, since)| who == source && facts.now - since >= WORK_MS);
        workers(facts).into_iter().filter(|worker| started(&worker.source)).collect()
    }

    /// The pill that tells something in words.
    fn news(&mut self, words: &Words, calls: &[usize]) -> Option<IslandView> {
        let first = calls.first().filter(|_| self.wide.is_some())?;
        let signal = &self.items[*first].signal;
        let more = calls.len() - 1;
        let rest = (more > 0).then(|| words.with("i jeszcze {n}", &[("n", &more.to_string())]));
        let said: Vec<&str> = [signal.name.as_str(), signal.word.as_str()].into_iter().chain(rest.as_deref()).collect();
        Some(IslandView {
            kind: signal.kind,
            faces: signal.signed().into_iter().collect(),
            more: more as u32,
            title: signal.name.clone(),
            word: Some(signal.word.clone()),
            label: Some(said.join(", ")),
            state: Some(signal.state),
            ..IslandView::default()
        })
    }

    /// An island is on the screen, or none is: what is told has its time only from then on.
    pub fn on_screen(&mut self, is_shown: [bool; ISLANDS], now: i64) {
        let tells = |view: &Option<IslandView>| view.as_ref().is_some_and(|view| view.kind != IslandKind::Control && !view.chat);
        if !is_shown.into_iter().zip(&self.last).any(|(is_shown, view)| is_shown && tells(view)) {
            self.says.clear();
            return;
        }
        if let Some(item) = self.items.iter_mut().find(|item| self.wide.as_ref() == Some(&item.signal.key)) {
            item.told_at.get_or_insert(now);
            if item.signal.kind == IslandKind::Ready {
                self.told.insert(item.signal.source.clone(), now);
            }
        }
    }

    /// The pointer was on the island long enough to read it.
    fn see_all(&mut self) {
        // An open card stays as it is: what came meanwhile is not in it.
        let opened = self.opened.as_ref().map(|opened| (opened.since, opened.about.clone()));
        for item in &mut self.items {
            if opened.as_ref().is_some_and(|(at, about)| item.since >= *at && about.as_ref() != Some(&item.signal.key)) {
                continue;
            }
            item.is_seen |= self.says.contains(&(item.signal.source.clone(), class_of(item.signal.kind)));
        }
    }

    /// Nothing to tell in words: whoever has something to say, then those who work, else the agent used last.
    fn small(&self, facts: &Facts, words: &Words) -> IslandView {
        let calls: Vec<&Signal> = self.calls(facts.now).into_iter().map(|at| &self.items[at].signal).collect();
        let busy = self.busy(facts);
        let at_work = |worker: &Worker| {
            let doing = self.doing(&worker.source);
            (Face { sign: doing.map(Sign::Doing), ..worker.face.clone() }, words.say(doing_word(doing)))
        };
        if calls.is_empty() && busy.is_empty() {
            let mood = if facts.now - self.last_work >= ASLEEP_MS { Mood::Asleep } else { Mood::Idle };
            let count = Some(unread(facts).map(|thread| thread.letters()).sum()).filter(|count| *count > 0);
            let said = count.map(|count: u32| words.with("Nieprzeczytane: {count}", &[("count", &count.to_string())]));
            return IslandView {
                faces: last_used(facts, mood).into_iter().collect(),
                label: Some(said.unwrap_or_else(|| words.say("Nikt teraz nie pracuje"))),
                count,
                ..IslandView::default()
            };
        }
        let all = calls.iter().filter_map(|signal| signal.signed()).chain(busy.iter().map(|worker| at_work(worker).0));
        let faces = different(all);
        // Of a workflow, which has no face.
        let without = calls.iter().filter(|signal| signal.face.is_none()).count();
        let is_one = calls.is_empty() && faces.len() == 1;
        let mut said: Vec<String> = Vec::new();
        let who = calls.iter().map(|signal| (signal.name.clone(), signal.word.clone()));
        for (name, word) in who.chain(busy.iter().map(|worker| (worker.name.clone(), at_work(worker).1))) {
            said.push(format!("{name}, {word}"));
        }
        let hidden = said.len().saturating_sub(FACES);
        said.truncate(FACES);
        said.extend((hidden > 0).then(|| words.with("i jeszcze {n}", &[("n", &hidden.to_string())])));
        IslandView {
            kind: calls.first().map_or(IslandKind::Working, |signal| signal.kind),
            more: (faces.len().saturating_sub(FACES) + if faces.is_empty() { without - 1 } else { without }) as u32,
            title: if is_one { busy[0].name.clone() } else { String::new() },
            state: calls.first().filter(|_| faces.is_empty()).map(|signal| signal.state),
            faces: faces.into_iter().take(FACES).collect(),
            label: Some(said.join("; ")),
            ..IslandView::default()
        }
    }

    /// The pill of the display with the pointer, or the card when the pointer rested on it long enough.
    fn under_the_pointer(&mut self, facts: &Facts, words: &Words, pill: IslandView) -> IslandView {
        let now = facts.now;
        if let Some(view) = self.card(facts, words) {
            return view;
        }
        let first = self.calls(now).first().map(|at| self.items[*at].signal.key.clone());
        let about = Some((pill.kind, first));
        if self.pill != about {
            // Nothing opens under a pointer that only lies there.
            (self.pill, self.rests) = (about, None);
        }
        let has_rested = self.rests.is_some_and(|since| now - since >= REST_MS);
        if has_rested && !self.is_done { self.open(facts, words, None) } else { pill }
    }

    /// The first that calls for the user with what it says, and under it the others, those who work and the chats with answers
    /// nobody read. With none of them the chats used last.
    fn open(&mut self, facts: &Facts, words: &Words, until: Option<i64>) -> IslandView {
        let calls = self.calls(facts.now);
        let busy = self.busy(facts);
        let mut view = IslandView {
            kind: if busy.is_empty() { IslandKind::Rest } else { IslandKind::Working },
            open: true,
            title: words.say(if busy.is_empty() { "Nikt teraz nie pracuje" } else { "Pracuje" }),
            menu: Some(words.say("Więcej")),
            ..IslandView::default()
        };
        let (mut about, mut target, mut drawn, mut rows) = (None, None, Drawn::default(), Vec::new());
        if let Some(at) = calls.first() {
            let item = &mut self.items[*at];
            item.is_seen = true;
            view.kind = item.signal.kind;
            view.state = Some(item.signal.state);
            view.faces = item.signal.signed().into_iter().collect();
            view.title = item.signal.name.clone();
            view.place = Some(item.signal.place.clone()).filter(|place| !place.is_empty());
            about = Some(item.signal.key.clone());
            target = Some(item.signal.target.clone());
            drawn = item.signal.drawn.clone();
        }
        let mut others: Vec<(Row, NoticeTarget)> = Vec::new();
        for signal in calls.iter().skip(1).map(|at| &self.items[*at].signal) {
            let (title, line) = (signal.name.clone(), Some(signal.word.clone()));
            others.push((Row { face: signal.signed(), line, ..row_of(title) }, signal.target.clone()));
        }
        let is_quiet = calls.is_empty() && busy.is_empty();
        for Worker { source, face, name, line, target, .. } in busy {
            let doing = self.doing(&source);
            let face = Some(Face { sign: doing.map(Sign::Doing), ..face });
            let word = doing.map(|_| words.say(doing_word(doing)));
            // Only a chat can be told to stop; a terminal has its own keys for that.
            let stop = matches!(source, Source::Thread(_)).then(|| words.say("Zatrzymaj"));
            let line = Some(line).filter(|line| !line.is_empty());
            others.push((Row { face, line, word, stop, ..row_of(name) }, target));
        }
        let mut chats: Vec<&ChatThread> = unread(facts).collect();
        chats.sort_by_key(|thread| std::cmp::Reverse(thread.ordered_at()));
        if is_quiet {
            let mut used: Vec<&ChatThread> = facts.threads.iter().filter(|t| is_users(t) && t.letters() == 0).collect();
            used.sort_by_key(|thread| std::cmp::Reverse(thread.ordered_at()));
            let room = RECENT.saturating_sub(chats.len());
            chats.extend(used.into_iter().take(room));
        }
        let is_told = |thread: &ChatThread| {
            let source = Source::Thread(thread.id.0.clone());
            calls.iter().any(|at| self.items[*at].signal.source == source)
        };
        let chats = chats.into_iter().filter(|thread| !is_told(thread)).map(|thread| {
            let line = thread.last_message.as_ref().map(|last| one_line(&mask(&last.text), 90)).filter(|line| !line.is_empty());
            let mood = if thread.letters() > 0 { Mood::Done } else { Mood::Idle };
            let count = Some(thread.letters()).filter(|count| *count > 0);
            let word = count.map(|count| words.with("Nieprzeczytane: {count}", &[("count", &count.to_string())]));
            let face = Some(faces::face(&facts.agents, &thread.agent_ref, mood));
            let row = Row { face, line, word, count, ..row_of(name_of(facts, thread)) };
            (row, NoticeTarget::Thread { thread_id: thread.id.0.clone() })
        });
        others.extend(chats);
        // A request comes first and needs its room.
        let is_asked = view.kind == IslandKind::Ask;
        let most = if is_asked { ROWS_OF_ASK } else { ROWS };
        let hidden = others.len().saturating_sub(most);
        view.rest = (hidden > 0).then(|| words.with("i jeszcze {n}", &[("n", &hidden.to_string())]));
        for (n, (row, target)) in others.into_iter().take(most).enumerate() {
            view.rows.push(Row { row: n as u32, ..row });
            rows.push(RowDeed::Open(target));
        }
        if !is_asked {
            view.facts = outlook(facts, words);
            let new = NoticeTarget::NewChat { agent_ref: None, project_id: None };
            for (title, target) in [("Nowy czat", new), ("Otwórz unimux", NoticeTarget::Window)] {
                view.tools.push(Row { row: rows.len() as u32, ..row_of(words.say(title)) });
                rows.push(RowDeed::Open(target));
            }
        }
        self.tickets.clear();
        self.sending = None;
        let (end, halted, since) = (None, vec![], facts.now);
        self.opened = Some(Opened { view, about, target, end, drawn, rows, halted, since, until });
        self.drawn_card(words)
    }

    /// The open card with the state of its answer.
    fn drawn_card(&mut self, words: &Words) -> IslandView {
        let Some(opened) = &self.opened else { return IslandView::default() };
        let mut view = opened.view.clone();
        for (row, source) in &opened.halted {
            let is_over = !self.works.iter().any(|(who, _)| who == source);
            if let Some(row) = view.rows.get_mut(*row as usize) {
                (row.stop, row.word) = (None, None);
                row.line = Some(words.say(if is_over { "Przerwane" } else { "Zatrzymuję..." }));
            }
        }
        let Some(about) = &opened.about else { return view };
        let waits = self.items.iter().any(|item| item.signal.key == *about);
        let Drawn { lead, text, mono, cut, note, choices } = opened.drawn.clone();
        if text.is_empty() && lead.is_none() && choices.is_empty() {
            return view;
        }
        let sending = self.sending.as_ref().filter(|sending| sending.about == *about);
        let settled = self.ends.iter().rfind(|(key, _, _)| key == about).map(|(_, by, _)| match by {
            ApprovedBy::User => End::Answered,
            ApprovedBy::Timeout if view.state == Some(State::Question) => End::StillAsks,
            ApprovedBy::Timeout => End::Missed,
            ApprovedBy::Closed => End::Stopped,
        });
        let is_answer = choices.iter().any(|choice| choice.kind != ButtonKind::Show);
        let (state, says) = match sending {
            Some(sending) if !sending.has_failed => (CardState::Sending, None),
            // Somebody was faster, or it ended by itself.
            _ if !waits && view.kind == IslandKind::Ask => (CardState::Done, settled.or(opened.end).map(End::word)),
            Some(_) if is_answer => (CardState::Failed, Some("Nie wysłano. Spróbuj ponownie.")),
            _ => (CardState::Open, None),
        };
        let pressed = sending.filter(|_| state == CardState::Sending).map(|sending| sending.n);
        let label = |n: u32, label: String| if pressed == Some(n) { words.say("Wysyłam...") } else { label };
        let buttons = choices.into_iter().enumerate();
        let buttons = buttons.map(|(n, c)| Button { n: n as u32, label: label(n as u32, c.label), hint: c.hint, kind: c.kind });
        let ticket = self.tickets.of(about, &opened.drawn);
        let says = says.map(|key| words.say(key));
        view.card = Some(Card { ticket, lead, text, mono, cut, note, state, says, buttons: buttons.collect() });
        view
    }

    /// The open card while the pointer is on it. What it is about keeps its place, whatever comes meanwhile.
    fn card(&mut self, facts: &Facts, words: &Words) -> Option<IslandView> {
        let now = facts.now;
        let opened = self.opened.as_ref()?;
        let is_held = self.pointer.is_some()
            || match (opened.until, self.left_at) {
                (None, None) => true,
                (until, left) => until.is_some_and(|until| now < until) || left.is_some_and(|left| now - left < LEAVE_MS),
            };
        if !is_held {
            self.close();
            return None;
        }
        let about = opened.about.clone();
        let item = about.as_ref().and_then(|about| self.items.iter().position(|item| item.signal.key == *about));
        if let (Some(about), None) = (&about, item)
            && self.sending.as_ref().is_some_and(|sending| sending.about == *about && sending.is_sent)
        {
            // Our answer went through: the next request takes its place, or the card closes.
            self.close();
            let next = self.calls(now).first().is_some_and(|at| self.items[*at].signal.kind == IslandKind::Ask);
            if self.pointer.is_some() && next {
                return Some(self.open(facts, words, Some(now + HOLD_MS)));
            }
            self.is_done = true;
            return None;
        }
        if let Some(at) = item {
            // The agent words it otherwise now: a new ticket, and time to read it.
            let drawn = self.items[at].signal.drawn.clone();
            if let Some(opened) = &mut self.opened
                && opened.drawn != drawn
            {
                opened.drawn = drawn;
                opened.until = Some(now + HOLD_MS);
                self.sending = None;
            }
        }
        Some(self.drawn_card(words))
    }

    fn close(&mut self) {
        self.opened = None;
        self.sending = None;
        self.tickets.clear();
    }

    /// The last view is on the screen: its buttons count from half a second later on.
    pub fn drawn(&mut self, now: i64) {
        self.tickets.seen(now);
    }

    /// What the user did there.
    /// `on`: the number of the display.
    pub fn act(&mut self, facts: &Facts, on: u8, word: IslandWord) -> Option<Deed> {
        let (now, on) = (facts.now, usize::from(on));
        let is = |what: fn(&IslandView) -> bool| self.last[on].as_ref().is_some_and(what);
        match word {
            // A button that is a moment too old stops whoever is there now.
            IslandWord::Stop => return Some(Deed::StopControl),
            IslandWord::Open { .. } | IslandWord::Click { .. } | IslandWord::Halt { .. } | IslandWord::Menu
                if facts.control.is_some() && is(|view| view.kind == IslandKind::Control) =>
            {
                return facts.control.as_ref().and_then(asked_at).map(Deed::Open);
            }
            // A line above the chat that is over.
            IslandWord::Open { .. } | IslandWord::Click { .. } | IslandWord::Halt { .. } | IslandWord::Menu
                if is(|view| view.chat) =>
            {
                return None;
            }
            // The pointer has left the other island, or its page will say so in a moment.
            IslandWord::Hover { on: false, .. } if on != self.on => return None,
            _ if on != self.on => {
                self.left();
                self.on = on;
                // It has said this for as long as the other one.
                let first = self.calls(now).first().map(|at| self.items[*at].signal.key.clone());
                self.pill = self.last[on].as_ref().map(|view| (view.kind, first));
            }
            _ => {}
        }
        match word {
            IslandWord::Hover { on: true, moved } => {
                self.pointer.get_or_insert(now);
                self.left_at = None;
                if moved {
                    self.rests.get_or_insert(now);
                    if let Some(opened) = &mut self.opened {
                        opened.until = None;
                    }
                }
                None
            }
            IslandWord::Hover { on: false, .. } => {
                // One that only crosses it on the way to a window has read nothing.
                if self.rests.is_some_and(|since| now - since >= REST_MS) {
                    self.see_all();
                }
                (self.pointer, self.rests) = (None, None);
                self.is_done = false;
                self.left_at = Some(now);
                None
            }
            IslandWord::Open { row } => self.open_by_click(facts, row),
            IslandWord::Click { ticket, n } => self.click(&ticket, n, now),
            IslandWord::Halt { row } => self.halt(row, now),
            IslandWord::Menu => {
                self.open_menu(facts);
                None
            }
            _ => None,
        }
    }

    fn open_by_click(&mut self, facts: &Facts, row: Option<u32>) -> Option<Deed> {
        if let Some(opened) = &self.opened {
            if let Some(row) = row {
                return match opened.rows.get(row as usize).cloned()? {
                    RowDeed::Open(target) => Some(Deed::Open(target)),
                    RowDeed::Menu(item) => Some(self.chosen(item, facts.now)),
                };
            }
            return opened.target.clone().filter(|_| opened.view.kind == IslandKind::Ready).map(Deed::Open);
        }
        if row.is_some() || self.goodbye.is_some() {
            return None;
        }
        // The answer that is told in words, or the only thing there is.
        let calls = self.calls(facts.now);
        let has_one = self.wide.is_some() || calls.len() == 1 && self.busy(facts).is_empty();
        match calls.first().map(|at| &self.items[*at].signal) {
            Some(signal) if signal.kind == IslandKind::Ready && has_one => Some(Deed::Open(signal.target.clone())),
            _ => {
                self.open_now(facts);
                None
            }
        }
    }

    /// The agent of a row stops. The row stays and says so.
    fn halt(&mut self, row: u32, now: i64) -> Option<Deed> {
        let opened = self.opened.as_mut().filter(|opened| now - opened.since >= FIRM_MS)?;
        opened.view.rows.get(row as usize)?.stop.as_ref()?;
        let Some(RowDeed::Open(NoticeTarget::Thread { thread_id })) = opened.rows.get(row as usize) else { return None };
        let (source, thread) = (Source::Thread(thread_id.clone()), ThreadId(thread_id.clone()));
        if opened.halted.iter().any(|(known, _)| *known == row) {
            return None;
        }
        opened.halted.push((row, source));
        Some(Deed::StopTurn(thread))
    }

    /// A click on the pill does not wait for the pointer to rest.
    fn open_now(&mut self, facts: &Facts) {
        self.is_done = false;
        let until = self.pointer.is_none().then_some(facts.now + READ_MS);
        self.open(facts, &Words(&facts.language), until);
    }

    fn click(&mut self, ticket: &str, n: u32, now: i64) -> Option<Deed> {
        let (about, press) = self.tickets.take(ticket, n, now)?;
        match press {
            // Also of one that is over.
            Press::Show => self.opened.as_ref().and_then(|opened| opened.target.clone()).map(Deed::Open),
            press => {
                self.items.iter().find(|item| item.signal.key == about)?;
                self.sending = Some(Sending { about: about.clone(), n, since: now, is_sent: false, has_failed: false });
                Some(Deed::Answer { about, press: Box::new(press) })
            }
        }
    }

    /// Whether the answer about `about` got to the agent. If not and it still waits, the card can be tried once more, with
    /// another ticket.
    pub fn answered(&mut self, about: &str, is_sent: bool) {
        if let Some(sending) = self.sending.as_mut().filter(|sending| sending.about == about) {
            sending.is_sent = is_sent;
            sending.has_failed = !is_sent;
            if !is_sent {
                self.tickets.clear();
            }
        }
    }

    /// The menu takes the place of what the card says, under the same head, or goes again.
    fn open_menu(&mut self, facts: &Facts) {
        if self.goodbye.is_some() {
            return;
        }
        let was_menu = self.opened.as_ref().is_some_and(|opened| matches!(opened.rows.first(), Some(RowDeed::Menu(_))));
        self.close();
        if was_menu {
            return;
        }
        let row =
            |(n, (_, key)): (usize, &(MenuItem, &str))| Row { row: n as u32, ..row_of(translate(&facts.language, key, &[])) };
        let mut view = IslandView { open: true, rows: MENU.iter().enumerate().map(row).collect(), ..IslandView::default() };
        // As wide as the card, so nothing gets away from the pointer, and with the button that opened it in its place.
        if let Some(last) = self.last[self.on].take().filter(|last| !last.title.is_empty()) {
            view.faces =
                if matches!(last.kind, IslandKind::Working | IslandKind::Rest) && last.open { vec![] } else { last.faces };
            (view.title, view.place) = (last.title, last.place);
            view.menu = Some(translate(&facts.language, "Więcej", &[]));
        }
        let rows = MENU.iter().map(|(item, _)| RowDeed::Menu(*item)).collect();
        let until = facts.now + if self.pointer.is_some() { HOLD_MS } else { READ_MS };
        self.is_done = false;
        let (about, target, end, halted, since) = (None, None, None, vec![], facts.now);
        self.opened = Some(Opened { view, about, target, end, drawn: Drawn::default(), rows, halted, since, until: Some(until) });
    }

    fn chosen(&mut self, item: MenuItem, now: i64) -> Deed {
        self.close();
        match item {
            MenuItem::Open => Deed::Open(NoticeTarget::Window),
            MenuItem::HideHour => Deed::Behave(json!({ "island": { "hiddenUntil": now + HOUR } })),
            MenuItem::HideDay => Deed::Behave(json!({ "island": { "hiddenUntil": tomorrow(now) } })),
            MenuItem::Off => {
                // The window says where the switch is before it goes.
                self.goodbye = Some(now + GOODBYE_MS);
                Deed::Behave(json!({ "island": { "on": false } }))
            }
        }
    }

    /// The pointer is on one of them.
    pub fn is_touched(&self) -> bool {
        self.pointer.is_some()
    }

    /// The number of the display the pointer is on, or was last.
    pub fn is_on(&self) -> u8 {
        self.on as u8
    }

    /// Whether the user wants it now: then it is there, if only with a face that sleeps.
    pub fn waits(facts: &Facts) -> bool {
        facts.behaviour.island.on && facts.behaviour.island.hidden_until <= facts.now
    }

    /// It is switched off, and says so for a moment.
    pub fn says_goodbye(&self, now: i64) -> bool {
        self.goodbye.is_some_and(|until| now < until)
    }

    /// The chat in it was closed a moment ago, and the page still draws the way back.
    pub fn goes_back(&self, now: i64) -> bool {
        self.grown_on.is_some() || self.back_until.is_some_and(|(_, until)| now < until)
    }

    /// The window with the pointer is gone or out of sight: nothing is under it.
    pub fn left(&mut self) {
        (self.pointer, self.rests, self.left_at) = (None, None, None);
        self.is_done = false;
        self.close();
    }

    /// When the view may be another one though nothing happens.
    pub fn due(&self, now: i64) -> Option<i64> {
        let mut at: Vec<i64> = Vec::new();
        at.extend(self.control_until);
        at.extend(self.head.as_ref().map(|(_, until)| *until));
        at.extend(self.back_until.map(|(_, until)| until));
        at.extend(self.goodbye);
        at.push(self.hidden_until);
        at.extend(self.rests.map(|since| since + REST_MS));
        at.extend(self.left_at.filter(|_| self.opened.is_some()).map(|left| left + LEAVE_MS));

        at.extend(self.opened.as_ref().and_then(|opened| opened.until));
        at.extend(self.signs.iter().map(|(_, _, since)| since + SIGN_MS));
        at.extend(self.sending.as_ref().map(|sending| sending.since + SENT_MS));
        at.extend(self.works.iter().map(|(_, since)| since + WORK_MS));
        at.push(self.last_work + ASLEEP_MS);
        for item in self.items.iter().filter(|item| !item.is_told || !item.is_seen) {
            at.push(item.since + LATEST_MS);
            at.extend(item.told_at.map(|told| told + item.takes()));
        }
        at.into_iter().filter(|at| *at > now).min()
    }

    // ---- for the notifications ----

    /// What the view of now tells the user.
    pub fn says(&self) -> &[(Source, Class)] {
        &self.says
    }

    /// Whether it is still to be told, though something else may stand on the island now.
    pub fn is_news(&self, source: &Source, class: Class) -> bool {
        let is = |item: &&Item| item.signal.source == *source && class_of(item.signal.kind) == class;
        self.items.iter().filter(is).any(|item| !item.is_told)
    }

    /// Whether the user has noticed it: the pointer was on it, they answered here, or they have its chat in front of them.
    pub fn was_noticed(&self, source: &Source, class: Class) -> bool {
        let here = self.items.iter().filter(|item| item.signal.source == *source && class_of(item.signal.kind) == class);
        let gone = self.gone.iter().filter(|gone| gone.source == *source && gone.class == class).map(|gone| gone.is_seen);
        here.map(|item| item.is_seen).chain(gone).any(|seen| seen)
    }

    /// Whether it ended a moment ago, whoever did it.
    pub fn is_over(&self, source: &Source, class: Class) -> bool {
        let is = |s: &Source, c: Class| s == source && c == class;
        self.gone.iter().any(|gone| is(&gone.source, gone.class))
            && !self.items.iter().any(|item| is(&item.signal.source, class_of(item.signal.kind)))
    }

    /// A notification has told it: the island does not tell it in words once more.
    pub fn was_told(&mut self, source: &Source, class: Class) {
        for item in self.items.iter_mut().filter(|item| item.signal.source == *source && class_of(item.signal.kind) == class) {
            if item.signal.kind != IslandKind::Ask {
                item.is_told = true;
            }
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum MenuItem {
    Open,
    HideHour,
    HideDay,
    Off,
}

const MENU: [(MenuItem, &str); 4] = [
    (MenuItem::Open, "Otwórz unimux"),
    (MenuItem::HideHour, "Ukryj na godzinę"),
    (MenuItem::HideDay, "Ukryj do jutra"),
    (MenuItem::Off, "Wyłącz wyspę"),
];

/// Five in the morning of the next day by the clock of the computer.
pub(super) fn tomorrow(now: i64) -> i64 {
    const DAY: i64 = 24 * HOUR;
    let today = local_fields(now as f64);
    let is_today = |day: &i64| {
        let day = utc_fields((day * DAY) as f64);
        (day.year, day.month, day.day) == (today.year, today.month, today.day)
    };
    let day = (now.div_euclid(DAY) - 1..=now.div_euclid(DAY) + 1).find(is_today).unwrap_or(now.div_euclid(DAY));
    local_to_utc(((day + 1) * DAY + 5 * HOUR) as f64) as i64
}

fn row_of(title: String) -> Row {
    Row { row: 0, face: None, title, line: None, word: None, count: None, stop: None }
}

/// A chat of the user, not one an automation, a group or another agent has for itself.
fn is_users(thread: &ChatThread) -> bool {
    thread.user_wrote || thread.spawn.is_none() && thread.automation.is_none() && thread.channel_id.is_none()
}

/// The chats of the user with answers nobody read, but for those in front of them now.
fn unread(facts: &Facts) -> impl Iterator<Item = &ChatThread> {
    facts.threads.iter().filter(|t| is_users(t) && !is_busy(t) && t.letters() > 0 && !facts.watched.contains(&t.id))
}

/// The limits near their end, each account by the one that is nearest, and what is planned next.
fn outlook(facts: &Facts, words: &Words) -> Vec<Fact> {
    let time = |at: i64| limits::time_text(at, facts.now, &facts.language);
    let near = |(name, windows): &(String, Vec<unimux_chat::LimitWindow>)| {
        let counts = |w: &&unimux_chat::LimitWindow| w.used_percent >= NEAR_LIMIT && w.resets_at * 1_000 > facts.now;
        let most = windows.iter().filter(counts).max_by(|a, b| a.used_percent.total_cmp(&b.used_percent))?;
        let used = format!("{}", most.used_percent.min(100.0).floor());
        let line = words.with("{n}%, do {time}", &[("n", &used), ("time", &time(most.resets_at * 1_000))]);
        Some(Fact { title: words.with("Limit {name}", &[("name", name)]), line })
    };
    let planned = facts.outlook.planned.as_ref();
    let planned = planned
        .map(|(name, at)| Fact { title: words.say("Zaplanowane"), line: format!("{}, {}", one_line(name, 60), time(*at)) });
    facts.outlook.limits.iter().filter_map(near).chain(planned).collect()
}

/// The face of the agent the user worked with last.
fn last_used(facts: &Facts, mood: Mood) -> Option<Face> {
    let thread = facts.threads.iter().filter(|t| t.user_wrote || t.spawn.is_none()).max_by_key(|t| t.ordered_at());
    let cell = facts.clis.iter().filter(|cell| cell.at > 0).max_by_key(|cell| cell.at);
    match (thread, cell) {
        (Some(thread), Some(cell)) if cell.at > thread.ordered_at() => Some(cell_face(facts, cell, mood)),
        (Some(thread), _) => Some(faces::face(&facts.agents, &thread.agent_ref, mood)),
        (None, Some(cell)) => Some(cell_face(facts, cell, mood)),
        (None, None) => None,
    }
}

#[cfg(test)]
#[path = "island_tests.rs"]
pub mod tests;
