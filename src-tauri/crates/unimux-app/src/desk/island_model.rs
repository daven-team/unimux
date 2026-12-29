//! What the island shows (plan, section 2.8). Pure: [`Island::follow`] reads the app, [`Island::view`] says what stands at the
//! top of the desktop now, the rest is what the user does there. The clock comes in with every call, in epoch ms.
//!
//! News are the four things that call for the user: a request, a failure, a limit, an answer. They come also over a window
//! of another program, for their time. Work and rest show only on a free place. Nothing here opens by itself.

use std::collections::{HashMap, HashSet};

use serde_json::json;
use unimux_accounts::localtime::{local_fields, local_to_utc, utc_fields};
use unimux_chat::attention::{self, Seen, ThreadState};
use unimux_chat::redact::mask;
use unimux_chat::{ApprovedBy, AskKind, ChatThread, FailKind, RequestId, Speaker, Standstill, ThreadStatus};
use unimux_core::i18n::translate;
use unimux_mcp::approval::thread_of;

use super::cells::Cell;
use super::cuts::BACK_MS;
use super::island_card::{self, Drawn, Press, one_line};
use super::island_faces as faces;
use super::island_tickets::Tickets;
use super::life::{Kind, Spotted};
use super::limits;
use super::service::{Deed, Facts};
use super::store::Behaviour;
use super::view::{Button, ButtonKind, Card, CardState, Face, IslandKind, IslandView, IslandWord, Mood, Row, State, Stop};
use crate::commands::os::NoticeTarget;
use crate::control::Pill;

/// The pointer rests so long before the card opens, and is away so long before it closes.
const REST_MS: i64 = 300;
const LEAVE_MS: i64 = 250;
/// A window of unimux in front: whoever looks at it needs no news.
const FRONT_MS: i64 = 300;
/// How long the news stand over other windows.
const READY_MS: i64 = 8_000;
const LIMIT_MS: i64 = 10_000;
/// A failure, an answer and a request nobody answered in time.
const LATEST_MS: i64 = 10 * 60_000;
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
/// Between two steps of an agent in a program nothing says for a moment that it uses one.
const HEAD_MS: i64 = 1_000;
const FACES: usize = 3;
const ROWS: usize = 4;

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
    unread: Option<u32>,
    /// It lasts until somebody answers.
    stays: bool,
}

struct Item {
    signal: Signal,
    since: i64,
    /// Since when it stands on the island for all to see.
    shown_at: Option<i64>,
    /// Its time over other windows is up, or it was there before anybody could tell.
    is_old: bool,
    /// The pointer was on it, or the user had unimux in front.
    is_seen: bool,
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
    /// Since when the pointer is there.
    pointer: Option<i64>,
    /// Since when it rests on what the pill says now. One that lay there before the pill said it does not count.
    rests: Option<i64>,
    left_at: Option<i64>,
    /// What the pill is about.
    pill: Option<(IslandKind, Option<String>)>,
    /// The last view, which the menu takes the place of.
    last: Option<IslandView>,
    /// The user hid it until then.
    hidden_until: i64,
    /// After an answer the pointer has to leave before the card opens again.
    is_done: bool,
    front_since: Option<i64>,
    goodbye: Option<i64>,
    /// Until when it says that the control was stopped.
    control_until: Option<i64>,
    /// Who used a program last while a chat was open here, and until when that still stands above it.
    head: Option<(IslandView, i64)>,
    /// A chat is open in it. After that it goes back into the pill until then, also where there is no place for one.
    is_grown: bool,
    back_until: Option<i64>,
    /// What the view shows, for the notifications.
    says: Vec<(Source, Class)>,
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
        unread: None,
        stays: true,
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
            let drawn = Drawn { text: one_line(&last.text, 150), ..Drawn::default() };
            let signal =
                make(format!("ready:{id}:{}", last.at), IslandKind::Ready, State::Done, Mood::Done, words.say("Gotowe"), drawn);
            vec![Signal { stays: false, unread: Some(letters), ..signal }]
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
        unread: None,
        stays: kind == IslandKind::Ask,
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
            unread: None,
            stays: run.waits,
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
}

fn workers(facts: &Facts) -> Vec<Worker> {
    let threads = facts.threads.iter().filter(|t| is_busy(t) && !facts.asks.iter().any(|ask| ask.thread == t.id));
    let threads = threads.map(|thread| Worker {
        source: Source::Thread(thread.id.0.clone()),
        face: faces::face(&facts.agents, &thread.agent_ref, Mood::Working),
        name: name_of(facts, thread),
        line: one_line(unimux_chat::thread_rules::shown_title(thread), 90),
        target: NoticeTarget::Thread { thread_id: thread.id.0.clone() },
    });
    let cells = facts.clis.iter().filter(|cell| cell.status == "working").map(|cell| Worker {
        source: Source::Cell(cell.id.clone()),
        face: cell_face(facts, cell, Mood::Working),
        name: one_line(&cell.name, 80),
        line: one_line(&cell.place, 60),
        target: NoticeTarget::Cell { cell_id: cell.id.clone() },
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

/// Whether an agent works now: the first time makes the island and the dock show themselves.
pub fn somebody_works(facts: &Facts) -> bool {
    facts.threads.iter().any(is_busy) || facts.clis.iter().any(|cell| cell.status == "working")
}

fn unread_of(ready: &[&Item]) -> u32 {
    ready.iter().map(|item| item.signal.unread.unwrap_or(1)).sum()
}

/// Whose answers they are and how many: the pill shows faces and a number.
fn ready_label(words: &Words, ready: &[&Item]) -> String {
    let mut names: Vec<&str> = Vec::new();
    for item in ready {
        if !names.contains(&item.signal.name.as_str()) {
            names.push(&item.signal.name);
        }
    }
    let hidden = names.len().saturating_sub(FACES);
    let mut said: Vec<String> = names.into_iter().take(FACES).map(str::to_string).collect();
    said.extend((hidden > 0).then(|| words.with("i jeszcze {n}", &[("n", &hidden.to_string())])));
    said.push(words.say("Gotowe"));
    said.extend(Some(unread_of(ready)).filter(|n| *n > 1).map(|n| n.to_string()));
    said.join(", ")
}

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
        let is_front = self.front_since.is_some();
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
                    let is_old = is_first || (facts.is_quiet && !signal.stays);
                    Item { signal, since: now, shown_at: None, is_old, is_seen: is_old || is_front }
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

    /// Whether the user is in unimux, and has been for a moment.
    fn is_front(&self, now: i64) -> bool {
        self.front_since.is_some_and(|since| now - since >= FRONT_MS)
    }

    /// `None`: no island. The number of the view is given later.
    pub fn view(&mut self, facts: &Facts, spot: Spotted) -> Option<IslandView> {
        let now = facts.now;
        let mut view = self.view_now(facts, spot);
        let is_grown = view.as_ref().is_some_and(|view| view.chat);
        if std::mem::replace(&mut self.is_grown, is_grown) && !is_grown {
            self.back_until = Some(now + BACK_MS);
        }
        self.back_until = self.back_until.filter(|until| !is_grown && now < *until);
        if view.is_none() && self.back_until.is_some() {
            view = Some(self.at_rest(facts, &Words(&facts.language), false));
        }
        let view = view.map(|view| IslandView { lang: facts.language.clone(), ..view });
        self.last = view.clone();
        view
    }

    /// It has grown into the chat that is open in it: nothing else stands there until the user closes that, whatever an agent
    /// does. While a program of the computer is used the pill of the control is the first line above the chat, with the way to
    /// stop it. Between two steps of an agent it stays there, so the chat does not go up and down.
    fn grown(&mut self, facts: &Facts) -> Option<IslandView> {
        facts.chat_in(Kind::Island)?;
        let now = facts.now;
        self.says.clear();
        self.close();
        self.control_until = facts.control.as_ref().and_then(stopped_until);
        // Then it is the pill again, also under a pointer that is there.
        self.is_done = self.pointer.is_some();
        match &facts.control {
            Some(pill) => self.head = Some((control_view(facts, pill), now + HEAD_MS)),
            None => self.head = self.head.take().filter(|(_, until)| now < *until),
        }
        let head = self.head.as_ref().map(|(view, _)| view.clone());
        Some(IslandView { chat: true, ..head.unwrap_or_default() })
    }

    fn view_now(&mut self, facts: &Facts, spot: Spotted) -> Option<IslandView> {
        let now = facts.now;
        if let Some(view) = self.grown(facts) {
            return Some(view);
        }
        if let Some(pill) = &facts.control {
            // The news wait, and no card stays open below it.
            self.says.clear();
            self.close();
            self.control_until = stopped_until(pill);
            return Some(control_view(facts, pill));
        }
        self.control_until = None;
        self.hidden_until = if facts.behaviour.island.on { facts.behaviour.island.hidden_until } else { 0 };
        self.says.clear();
        let words = Words(&facts.language);
        if let Some(until) = self.goodbye {
            if now < until {
                let title = words.say("Wyspa jest wyłączona. Włączysz ją w menu Widok.");
                return Some(IslandView { title, ..IslandView::default() });
            }
            self.goodbye = None;
        }
        self.follow_front(facts);
        if !Self::waits(facts) {
            self.close();
            return None;
        }
        self.expire(now);
        let may_tell = !facts.is_quiet && !self.is_front(now);
        if let Some(view) = self.card(facts, &words, may_tell) {
            return Some(view);
        }
        if let Some(view) = may_tell.then(|| self.news(&words)).flatten() {
            return self.opens(facts, &words, now, view);
        }
        if !spot.free || spot.covered {
            self.close();
            return None;
        }
        let quiet = self.at_rest(facts, &words, may_tell);
        self.opens(facts, &words, now, quiet)
    }

    fn follow_front(&mut self, facts: &Facts) {
        if !facts.is_in_front {
            self.front_since = None;
            return;
        }
        self.front_since.get_or_insert(facts.now);
        if self.is_front(facts.now) {
            // The list and the cards are there: what ended was told, a request still waits.
            for item in &mut self.items {
                item.is_seen = true;
                item.is_old |= item.signal.kind != IslandKind::Ask;
            }
        }
    }

    /// The time of the news.
    fn expire(&mut self, now: i64) {
        for item in &mut self.items {
            let shown = |ms: i64| item.shown_at.is_some_and(|at| now - at >= ms);
            item.is_old |= match item.signal.kind {
                IslandKind::Ready => shown(READY_MS) || now - item.since >= LATEST_MS,
                IslandKind::Limit => shown(LIMIT_MS) || now - item.since >= LATEST_MS,
                _ => !item.signal.stays && now - item.since >= LATEST_MS,
            };
        }
        if let Some(sending) = &mut self.sending
            && !sending.has_failed
            && now - sending.since >= SENT_MS
        {
            sending.has_failed = true;
            self.tickets.clear();
        }
    }

    /// The news that stands first: a request before a failure, a failure before a limit, a limit before an answer; the one
    /// that waits longest first.
    fn first(&self) -> Option<usize> {
        let order = |kind: IslandKind| match kind {
            IslandKind::Ask => 0,
            IslandKind::Failed => 1,
            IslandKind::Limit => 2,
            _ => 3,
        };
        let live = self.items.iter().enumerate().filter(|(_, item)| !item.is_old);
        live.min_by_key(|(at, item)| (order(item.signal.kind), item.since, *at)).map(|(at, _)| at)
    }

    /// All items of the kind of the first, in the order they came.
    fn alike(&self, first: usize) -> Vec<usize> {
        let kind = self.items[first].signal.kind;
        let mut all: Vec<usize> =
            (0..self.items.len()).filter(|at| self.items[*at].signal.kind == kind && !self.items[*at].is_old).collect();
        all.sort_by_key(|at| self.items[*at].since);
        all
    }

    /// The pill of the news.
    fn news(&mut self, words: &Words) -> Option<IslandView> {
        let first = self.first()?;
        let alike = self.alike(first);
        self.says = alike.iter().map(|at| &self.items[*at].signal).map(|s| (s.source.clone(), class_of(s.kind))).collect();
        let Signal { kind, state, face, name, word, unread, .. } = &self.items[first].signal;
        let mut view = IslandView {
            kind: *kind,
            faces: face.iter().cloned().collect(),
            title: name.clone(),
            word: Some(word.clone()),
            state: Some(*state),
            unread: *unread,
            ..IslandView::default()
        };
        if *kind == IslandKind::Ready && alike.len() > 1 {
            // Several answers are one line: who, and how many.
            let all = different(alike.iter().filter_map(|at| self.items[*at].signal.face.clone()));
            view.more = all.len().saturating_sub(FACES) as u32;
            view.faces = all.into_iter().take(FACES).collect();
            view.title = words.say("Gotowe");
            view.word = None;
            let ready: Vec<&Item> = alike.iter().map(|at| &self.items[*at]).collect();
            view.unread = Some(unread_of(&ready));
            view.label = Some(ready_label(words, &ready));
        } else if *kind == IslandKind::Ready {
            view.label = Some(ready_label(words, &[&self.items[first]]));
        } else if alike.len() > 1 {
            view.count = Some(words.with("{n} z {total}", &[("n", "1"), ("total", &alike.len().to_string())]));
        }
        Some(view)
    }

    /// The window with the last view is on the screen, or is not: the news have their time only from then on.
    pub fn on_screen(&mut self, is_shown: bool, now: i64) {
        if !is_shown {
            self.says.clear();
            return;
        }
        for item in &mut self.items {
            if self.says.contains(&(item.signal.source.clone(), class_of(item.signal.kind))) {
                item.shown_at.get_or_insert(now);
                // The pointer on the pill is on all it counts. A small one stays what it is until the pointer leaves, so a click
                // still opens what it shows.
                item.is_seen |= self.rests.is_some() && !item.is_old;
            }
        }
    }

    /// Nothing to tell: answers nobody read yet, work, or the agent used last.
    fn at_rest(&mut self, facts: &Facts, words: &Words, may_tell: bool) -> IslandView {
        let now = facts.now;
        let unread = |item: &&Item| {
            item.signal.kind == IslandKind::Ready && item.shown_at.is_some() && !item.is_seen && now - item.since < LATEST_MS
        };
        let unread: Vec<&Item> = self.items.iter().filter(unread).filter(|_| may_tell).collect();
        if !unread.is_empty() {
            let faces = different(unread.iter().filter_map(|item| item.signal.face.clone()));
            self.says = unread.iter().map(|item| (item.signal.source.clone(), Class::Ready)).collect();
            return IslandView {
                kind: IslandKind::Ready,
                more: faces.len().saturating_sub(FACES) as u32,
                faces: faces.into_iter().take(FACES).collect(),
                label: Some(ready_label(words, &unread)),
                state: Some(State::Done),
                unread: Some(unread_of(&unread)),
                ..IslandView::default()
            };
        }
        let started = |source: &Source| self.works.iter().any(|(who, since)| who == source && now - since >= WORK_MS);
        let busy: Vec<Worker> = workers(facts).into_iter().filter(|worker| started(&worker.source)).collect();
        if !busy.is_empty() && !facts.is_quiet {
            let faces = different(busy.into_iter().map(|worker| worker.face));
            return IslandView {
                kind: IslandKind::Working,
                more: faces.len().saturating_sub(FACES) as u32,
                faces: faces.into_iter().take(FACES).collect(),
                label: Some(words.say("Pracuje")),
                state: Some(State::Working),
                ..IslandView::default()
            };
        }
        let mood = if facts.is_quiet || now - self.last_work >= ASLEEP_MS { Mood::Asleep } else { Mood::Idle };
        IslandView {
            faces: last_used(facts, mood).into_iter().collect(),
            label: Some(words.say("Otwórz unimux")),
            ..IslandView::default()
        }
    }

    /// The pill, or the card when the pointer rested on it long enough.
    fn opens(&mut self, facts: &Facts, words: &Words, now: i64, pill: IslandView) -> Option<IslandView> {
        let is_news = !matches!(pill.kind, IslandKind::Rest | IslandKind::Working) && !pill.title.is_empty();
        let about = is_news.then(|| self.first()).flatten().map(|at| self.items[at].signal.key.clone());
        let about = Some((pill.kind, about));
        if self.pill != about {
            // Nothing opens under a pointer that only lies there.
            (self.pill, self.rests) = (about, None);
        }
        let has_rested = self.rests.is_some_and(|since| now - since >= REST_MS);
        if !has_rested || self.is_done {
            return Some(pill);
        }
        if self.has_card(&pill) {
            return Some(self.open(facts, words, pill, None));
        }
        // The way to hide it.
        Some(IslandView { menu: Some(words.say("Więcej")), ..pill })
    }

    /// Whether a card would say more than the pill. Where not, a click goes to unimux.
    fn has_card(&self, pill: &IslandView) -> bool {
        match pill.kind {
            IslandKind::Rest => false,
            IslandKind::Ready if pill.title.is_empty() => false,
            IslandKind::Ready => {
                self.first().is_some_and(|at| self.alike(at).len() > 1 || !self.items[at].signal.drawn.text.is_empty())
            }
            _ => true,
        }
    }

    fn open(&mut self, facts: &Facts, words: &Words, pill: IslandView, until: Option<i64>) -> IslandView {
        let first = (pill.kind != IslandKind::Working).then(|| self.first()).flatten();
        let mut view = IslandView { open: true, word: None, label: None, menu: Some(words.say("Więcej")), ..pill };
        if view.kind == IslandKind::Working {
            view.title = words.say("Pracuje");
        }
        let (mut about, mut target, mut drawn, mut rows) = (None, None, Drawn::default(), Vec::new());
        if let Some(at) = first {
            let item = &mut self.items[at];
            item.is_seen = true;
            view.faces = item.signal.face.iter().cloned().collect();
            view.more = 0;
            view.title = item.signal.name.clone();
            view.place = Some(item.signal.place.clone()).filter(|place| !place.is_empty());
            view.unread = item.signal.unread;
            about = Some(item.signal.key.clone());
            target = Some(item.signal.target.clone());
            drawn = item.signal.drawn.clone();
        }
        let others: Vec<(Option<Face>, String, String, NoticeTarget)> = if view.kind == IslandKind::Working {
            workers(facts).into_iter().map(|w| (Some(w.face), w.name, w.line, w.target)).collect()
        } else if view.kind == IslandKind::Ready {
            let ready = |at: &usize| self.items[*at].signal.kind == IslandKind::Ready && Some(*at) != first;
            let live = (0..self.items.len()).filter(ready).filter(|at| !self.items[*at].is_old);
            let row = |at: usize| {
                let Signal { face, name, place, target, .. } = &self.items[at].signal;
                (face.clone(), name.clone(), place.clone(), target.clone())
            };
            live.map(row).collect()
        } else {
            vec![]
        };
        let hidden = others.len().saturating_sub(ROWS);
        view.rest = (hidden > 0).then(|| words.with("i jeszcze {n}", &[("n", &hidden.to_string())]));
        for (n, (face, title, line, target)) in others.into_iter().take(ROWS).enumerate() {
            view.rows.push(Row { row: n as u32, face, title, line: Some(line).filter(|line| !line.is_empty()) });
            rows.push(RowDeed::Open(target));
        }
        self.tickets.clear();
        self.sending = None;
        self.opened = Some(Opened { view, about, target, end: None, drawn, rows, until });
        self.drawn_card(words)
    }

    /// The open card with the state of its answer.
    fn drawn_card(&mut self, words: &Words) -> IslandView {
        let Some(opened) = &self.opened else { return IslandView::default() };
        let mut view = opened.view.clone();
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
    fn card(&mut self, facts: &Facts, words: &Words, may_tell: bool) -> Option<IslandView> {
        let now = facts.now;
        let opened = self.opened.as_ref()?;
        let is_held = self.pointer.is_some()
            || match (opened.until, self.left_at) {
                (None, None) => true,
                (until, left) => until.is_some_and(|until| now < until) || left.is_some_and(|left| now - left < LEAVE_MS),
            };
        if !is_held || (!may_tell && opened.about.is_some()) {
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
            let next = self.first().filter(|at| self.items[*at].signal.kind == IslandKind::Ask);
            if self.pointer.is_some() && next.is_some() {
                let pill = self.news(words)?;
                return Some(self.open(facts, words, pill, Some(now + HOLD_MS)));
            }
            self.is_done = true;
            return None;
        }
        if let Some(at) = item {
            // The agent words it otherwise now: a new ticket, and time to read it.
            let drawn = self.items[at].signal.drawn.clone();
            // The others of its kind are next.
            for other in self.alike(at).into_iter().chain([at]) {
                let Item { signal, .. } = &self.items[other];
                self.says.push((signal.source.clone(), class_of(signal.kind)));
            }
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
    pub fn act(&mut self, facts: &Facts, word: IslandWord) -> Option<Deed> {
        let now = facts.now;
        match word {
            // A button that is a moment too old stops whoever is there now.
            IslandWord::Stop => return Some(Deed::StopControl),
            IslandWord::Open { .. } | IslandWord::Click { .. } | IslandWord::Menu if facts.control.is_some() => {
                return facts.control.as_ref().and_then(asked_at).map(Deed::Open);
            }
            // A line above the chat that is over.
            IslandWord::Open { .. } | IslandWord::Click { .. } | IslandWord::Menu if self.is_grown => return None,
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
                for item in self.items.iter_mut().filter(|_| self.rests.is_some()) {
                    item.is_seen |= self.says.contains(&(item.signal.source.clone(), class_of(item.signal.kind)));
                }
                (self.pointer, self.rests) = (None, None);
                self.is_done = false;
                self.left_at = Some(now);
                None
            }
            IslandWord::Open { row } => self.open_by_click(facts, row),
            IslandWord::Click { ticket, n } => self.click(&ticket, n, now),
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
        let first = self.first().filter(|_| !facts.is_quiet && !self.is_front(facts.now));
        match first.map(|at| &self.items[at].signal) {
            Some(signal) if signal.kind == IslandKind::Ready => Some(Deed::Open(signal.target.clone())),
            Some(_) => {
                let words = Words(&facts.language);
                if let Some(pill) = self.news(&words) {
                    self.open_now(facts, pill);
                }
                None
            }
            None => {
                let unread = self.items.iter().rfind(|item| item.signal.kind == IslandKind::Ready && !item.is_seen);
                if let Some(item) = unread {
                    return Some(Deed::Open(item.signal.target.clone()));
                }
                let pill = self.at_rest(facts, &Words(&facts.language), false);
                if pill.kind == IslandKind::Working {
                    self.open_now(facts, pill);
                    return None;
                }
                Some(Deed::Open(NoticeTarget::Window))
            }
        }
    }

    /// A click on the pill does not wait for the pointer to rest.
    fn open_now(&mut self, facts: &Facts, pill: IslandView) {
        self.is_done = false;
        let until = self.pointer.is_none().then_some(facts.now + READ_MS);
        self.open(facts, &Words(&facts.language), pill, until);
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
        let row = |(n, (_, key)): (usize, &(MenuItem, &str))| Row {
            row: n as u32,
            face: None,
            title: translate(&facts.language, key, &[]),
            line: None,
        };
        let mut view = IslandView { open: true, rows: MENU.iter().enumerate().map(row).collect(), ..IslandView::default() };
        // As wide as the card, so nothing gets away from the pointer, and with the button that opened it in its place.
        if let Some(last) = self.last.take().filter(|last| !last.title.is_empty()) {
            view.faces = if last.kind == IslandKind::Working { vec![] } else { last.faces };
            (view.title, view.place, view.more) = (last.title, last.place, last.more);
            view.menu = Some(translate(&facts.language, "Więcej", &[]));
        }
        let rows = MENU.iter().map(|(item, _)| RowDeed::Menu(*item)).collect();
        let until = facts.now + if self.pointer.is_some() { HOLD_MS } else { READ_MS };
        self.is_done = false;
        let (about, target, end) = (None, None, None);
        self.opened = Some(Opened { view, about, target, end, drawn: Drawn::default(), rows, until: Some(until) });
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

    /// Whether it would show something if its place were free or no window of unimux were in front: then the windows of other
    /// programs are watched.
    pub fn waits(facts: &Facts) -> bool {
        let Behaviour { has_worked, island, .. } = &facts.behaviour;
        *has_worked && island.on && island.hidden_until <= facts.now
    }

    /// It is switched off, and says so for a moment.
    pub fn says_goodbye(&self, now: i64) -> bool {
        self.goodbye.is_some_and(|until| now < until)
    }

    /// The chat in it was closed a moment ago, and the page still draws the way back.
    pub fn goes_back(&self, now: i64) -> bool {
        self.is_grown || self.back_until.is_some_and(|until| now < until)
    }

    /// The window is gone or out of sight: nothing is under the pointer.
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
        at.extend(self.back_until);
        at.extend(self.goodbye);
        at.push(self.hidden_until);
        at.extend(self.rests.map(|since| since + REST_MS));
        at.extend(self.left_at.filter(|_| self.opened.is_some()).map(|left| left + LEAVE_MS));
        at.extend(self.opened.as_ref().and_then(|opened| opened.until));
        at.extend(self.front_since.map(|since| since + FRONT_MS));
        at.extend(self.sending.as_ref().map(|sending| sending.since + SENT_MS));
        at.extend(self.works.iter().map(|(_, since)| since + WORK_MS));
        at.push(self.last_work + ASLEEP_MS);
        for item in self.items.iter().filter(|item| !item.is_old || !item.is_seen) {
            at.push(item.since + LATEST_MS);
            let ms = if item.signal.kind == IslandKind::Limit { LIMIT_MS } else { READY_MS };
            at.extend(item.shown_at.map(|shown| shown + ms));
        }
        at.into_iter().filter(|at| *at > now).min()
    }

    // ---- for the notifications ----

    /// What the view of now tells the user.
    pub fn says(&self) -> &[(Source, Class)] {
        &self.says
    }

    /// Whether it still has its time, though something else may stand on the island now.
    pub fn is_news(&self, source: &Source, class: Class) -> bool {
        let is = |item: &&Item| item.signal.source == *source && class_of(item.signal.kind) == class;
        self.items.iter().filter(is).any(|item| !item.is_old)
    }

    /// Whether the user has noticed it: the pointer was on it, they answered here, or unimux came to the front.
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

    /// A notification has told it: the island does not say it once more over other windows.
    pub fn was_told(&mut self, source: &Source, class: Class) {
        for item in self.items.iter_mut().filter(|item| item.signal.source == *source && class_of(item.signal.kind) == class) {
            if item.signal.kind != IslandKind::Ask {
                item.is_old = true;
                item.shown_at.get_or_insert(item.since);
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
fn tomorrow(now: i64) -> i64 {
    const DAY: i64 = 24 * HOUR;
    let today = local_fields(now as f64);
    let is_today = |day: &i64| {
        let day = utc_fields((day * DAY) as f64);
        (day.year, day.month, day.day) == (today.year, today.month, today.day)
    };
    let day = (now.div_euclid(DAY) - 1..=now.div_euclid(DAY) + 1).find(is_today).unwrap_or(now.div_euclid(DAY));
    local_to_utc(((day + 1) * DAY + 5 * HOUR) as f64) as i64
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
