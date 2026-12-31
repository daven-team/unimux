use serde_json::{Value, json};
use unimux_accounts::notice_text::{locale_day, locale_time};
use unimux_chat::{LimitWindow, OpenApproval};

use super::*;
use crate::desk::service::Run;

/// A Tuesday at noon in UTC.
pub const NOON: i64 = 1_798_545_600_000;

pub struct Lab {
    pub island: Island,
    pub facts: Facts,
    /// The main display, unless a test has more.
    displays: [Display; ISLANDS],
}

impl Lab {
    pub fn new() -> Self {
        let mut facts = Facts { now: NOON, language: "pl".into(), ..Facts::default() };
        facts.behaviour.island.on = true;
        facts.projects.insert("p".into(), "Atlas".into());
        facts.names.insert("builtin:claude".into(), "Claude Code".into());
        facts.names.insert("user:recenzent".into(), "Recenzent".into());
        let displays = [Display { is_there: true, is_main: true }, Display::default(), Display::default()];
        Lab { island: Island::default(), facts, displays }
    }
    pub fn follow(&mut self) {
        self.island.follow(&self.facts);
    }
    /// One look: what all displays show then.
    fn look(&mut self, is_shown: bool) -> Shows {
        let shows = self.island.views(&self.facts, self.displays);
        self.island.on_screen(shows.islands.each_ref().map(|view| is_shown && view.is_some()), self.facts.now);
        shows
    }
    /// The same of the main display alone.
    pub fn round(&mut self, is_shown: bool) -> Option<IslandView> {
        let [main, ..] = self.look(is_shown).islands;
        main
    }
    /// The pointer comes, or goes.
    pub fn hover(&mut self, on: bool) {
        self.act(IslandWord::Hover { on, moved: on });
    }
    /// The panel appears under a pointer that nobody moves.
    fn lies_there(&mut self) {
        self.act(IslandWord::Hover { on: true, moved: false });
    }
    fn act(&mut self, word: IslandWord) -> Option<Deed> {
        self.act_on(0, word)
    }
    fn act_on(&mut self, on: u8, word: IslandWord) -> Option<Deed> {
        self.island.act(&self.facts, on, word)
    }
    /// The app says something new.
    fn hears(&mut self, change: impl FnOnce(&mut Facts)) -> Option<IslandView> {
        change(&mut self.facts);
        self.follow();
        self.round(true)
    }
    fn after(&mut self, ms: i64) -> Option<IslandView> {
        self.facts.now += ms;
        self.round(true)
    }
    fn kind(&mut self) -> Option<IslandKind> {
        self.round(true).map(|view| view.kind)
    }
    /// A second display beside the main one.
    fn with_two(mut self) -> Self {
        self.displays[1].is_there = true;
        self
    }
    /// The pointer rests on it, and the card is on the screen for a second.
    fn opened(&mut self) -> IslandView {
        self.hover(true);
        let view = self.after(REST_MS).unwrap();
        self.island.drawn(self.facts.now);
        self.facts.now += 1_000;
        assert!(view.open, "{view:?}");
        view
    }
    fn press(&mut self, view: &IslandView, label: &str) -> Option<Deed> {
        let card = view.card.as_ref().unwrap();
        let n = card.buttons.iter().find(|b| b.label == label).unwrap_or_else(|| panic!("no {label} in {card:?}")).n;
        self.act(IslandWord::Click { ticket: card.ticket.clone(), n })
    }
}

/// Its faces with their signs, and how many more there are.
fn row(view: &IslandView) -> (Vec<Option<Sign>>, u32) {
    (view.faces.iter().map(|face| face.sign).collect(), view.more)
}
/// The same chat of an agent with another face.
fn of(agent: &str, thread: ChatThread) -> ChatThread {
    ChatThread { agent_ref: agent.into(), ..thread }
}

fn thread(id: &str, status: &str) -> ChatThread {
    let all = json!({
        "id": id, "agentRef": "user:recenzent", "projectId": "p", "cwd": "C:/atlas", "title": "Koszyk", "titleSource": "user",
        "provider": "claude", "model": null, "permission": "ask", "status": status, "createdAt": 1, "updatedAt": 1,
        "lastMessage": { "from": "user", "text": "Zrób to", "at": NOON - 1_000 },
    });
    serde_json::from_value(all).unwrap()
}
fn answered(id: &str, at: i64) -> ChatThread {
    let mut thread = thread(id, "idle");
    thread.unread = 1;
    thread.last_message = serde_json::from_value(json!({ "from": "agent", "text": "Zrobione.", "at": at })).unwrap();
    thread
}
fn json_of<T: serde::de::DeserializeOwned>(value: Value) -> T {
    serde_json::from_value(value).unwrap()
}
fn ask(thread: &str, id: &str, command: &str) -> OpenApproval {
    let options = json!([
        { "id": "allowOnce", "label": "Zezwól raz", "kind": "allowOnce" },
        { "id": "deny", "label": "Odmów", "kind": "deny" },
    ]);
    let details = json!({ "command": command, "cwd": "C:/atlas" });
    let request = json!({ "requestId": id, "kind": "command", "summary": command, "details": details, "options": options });
    OpenApproval { thread: unimux_chat::ThreadId(thread.into()), request: serde_json::from_value(request).unwrap() }
}
fn asking(facts: &mut Facts, asks: Vec<OpenApproval>) {
    facts.threads = asks.iter().map(|ask| thread(&ask.thread.0, "needsYou")).collect();
    facts.threads.dedup_by(|a, b| a.id == b.id);
    facts.asks = asks;
}
/// As the service tells it: only a run that waits or failed.
fn run(waits: bool) -> Run {
    Run { id: "r".into(), name: "Wydanie".into(), project_id: "p".into(), waits, ..Run::default() }
}
fn limit(kind: &str, resets_at: i64) -> LimitWindow {
    LimitWindow { kind: kind.into(), used_percent: 100.0, resets_at: resets_at / 1_000, label: None }
}
pub fn cell(status: &str, reason: Option<&str>) -> Cell {
    Cell {
        id: "c".into(),
        name: "Claude Code".into(),
        place: "Atlas".into(),
        provider: "claude".into(),
        status: status.into(),
        reason: reason.map(str::to_string),
        has_worked: true,
        episode: status.len() as u64 + reason.map_or(0, |reason| 100 + reason.len() as u64),
        ..Cell::default()
    }
}

// ---- when it shows ----

/// Also before the first chat: then it has nobody's face and the way to begin one.
#[test]
fn it_is_there_until_the_user_hides_it() {
    let mut lab = Lab::new();
    assert_eq!(lab.round(true).map(|view| (view.kind, view.faces.len())), Some((IslandKind::Rest, 0)));
    assert_eq!(lab.opened().tools.len(), 2);
    let gone: [fn(&mut Facts); 2] =
        [|facts| facts.behaviour.island.on = false, |facts| facts.behaviour.island.hidden_until = facts.now + 1];
    for change in gone {
        let mut lab = Lab::new();
        assert_eq!(lab.hears(|facts| facts.threads = vec![thread("t", "idle")]).map(|view| view.kind), Some(IslandKind::Rest));
        assert!(lab.hears(change).is_none());
        assert!(!Island::waits(&lab.facts));
        // The hour is over.
        lab.facts.behaviour.island.on = true;
        assert!(lab.after(1).is_some());
    }
}

#[test]
fn at_rest_it_has_the_face_of_the_agent_used_last_and_sleeps_after_ten_minutes() {
    let mut lab = Lab::new();
    let view = lab.hears(|facts| facts.threads = vec![thread("t", "idle")]).unwrap();
    assert_eq!((view.kind, view.faces[0].mood, view.title.as_str()), (IslandKind::Rest, Mood::Idle, ""));
    assert_eq!(view.faces[0].face, "owl", "a reviewer");
    assert_eq!(lab.after(ASLEEP_MS).unwrap().faces[0].mood, Mood::Asleep);
    assert!(!lab.after(60 * 60_000).unwrap().open, "nothing opens by itself");
}

/// Always something to do in it, also when nobody works.
#[test]
fn under_the_pointer_it_has_the_last_chats_and_a_new_one() {
    let mut lab = Lab::new();
    let at = |id: &str, at: i64| ChatThread { updated_at: at, ..answered(id, at) };
    let read = |id: &str, when: i64| ChatThread { unread: 0, ..at(id, when) };
    let own = ChatThread {
        user_wrote: false,
        automation: Some(json_of(json!({ "kind": "routine", "routineId": "r", "runId": "1" }))),
        ..at("auto", NOON)
    };
    lab.facts.threads = vec![read("a", 10), read("b", 40), read("c", 30), at("d", 5), read("e", 20)];
    lab.facts.threads.push(own);
    lab.follow();
    lab.round(true);
    // What was ready before the start is no news, but it is still not read.
    lab.after(LATEST_MS);
    assert_eq!(lab.round(true).unwrap().count, Some(1));
    let card = lab.opened();
    let opens = |lab: &mut Lab, row: u32| lab.act(IslandWord::Open { row: Some(row) });
    let chat = |id: &str| Some(Deed::Open(NoticeTarget::Thread { thread_id: id.into() }));
    let last = card.rows.len() as u32;
    assert!(last <= 5 && card.rows.iter().all(|row| row.stop.is_none()));
    assert_eq!(
        card.tools.iter().map(|tool| (tool.row, tool.title.as_str())).collect::<Vec<_>>(),
        [(last, "Nowy czat"), (last + 1, "Otwórz unimux")]
    );
    assert_eq!(opens(&mut lab, last), Some(Deed::Open(NoticeTarget::NewChat { agent_ref: None, project_id: None })));
    assert_eq!(opens(&mut lab, last + 1), Some(Deed::Open(NoticeTarget::Window)));
    let named: Vec<_> = (0..last).map(|row| opens(&mut lab, row)).collect();
    assert!(!named.contains(&chat("auto")), "{named:?}");
    assert!(named.contains(&chat("b")) || named.contains(&chat("d")), "{named:?}");
}

#[test]
fn the_card_says_which_limit_ends_and_what_runs_next() {
    let mut lab = Lab::new();
    let window = |kind: &str, used_percent: f64, at: i64| LimitWindow { used_percent, ..limit(kind, at) };
    let soon = NOON + 3_600_000;
    lab.facts.outlook.limits = vec![
        ("Claude Code".into(), vec![window("5h", 86.4, soon), window("7d", 91.7, soon + 60_000)]),
        ("Codex".into(), vec![window("5h", 79.9, soon), window("7d", 99.0, NOON - 1_000)]),
    ];
    lab.facts.outlook.planned = Some(("Przegląd zmian".into(), soon));
    lab.round(true);
    let facts = lab.opened().facts;
    let time = |at: i64| locale_time(at as f64, "pl");
    let said: Vec<_> = facts.iter().map(|fact| (fact.title.as_str(), fact.line.clone())).collect();
    assert_eq!(
        said,
        [
            ("Limit Claude Code", format!("91%, do {}", time(soon + 60_000))),
            ("Zaplanowane", format!("Przegląd zmian, {}", time(soon)))
        ]
    );
}

#[test]
fn an_agent_can_be_stopped_from_its_row() {
    let mut lab = Lab::new();
    lab.hears(|facts| facts.threads = vec![thread("t", "working")]);
    lab.after(WORK_MS);
    lab.hover(true);
    let card = lab.after(REST_MS).unwrap();
    assert_eq!(card.rows[0].stop.as_deref(), Some("Zatrzymaj"));
    // The click was still for the pill below it.
    assert_eq!(lab.act(IslandWord::Halt { row: 0 }), None);
    lab.facts.now += FIRM_MS;
    assert_eq!(lab.act(IslandWord::Halt { row: 7 }), None);
    assert_eq!(lab.act(IslandWord::Halt { row: 0 }), Some(Deed::StopTurn(ThreadId("t".into()))));
    assert_eq!(lab.act(IslandWord::Halt { row: 0 }), None, "once");
    let stops = lab.round(true).unwrap();
    assert_eq!((stops.rows[0].line.as_deref(), &stops.rows[0].stop), (Some("Zatrzymuję..."), &None));
    let over = lab.hears(|facts| facts.threads = vec![thread("t", "idle")]).unwrap();
    assert_eq!(over.rows[0].line.as_deref(), Some("Przerwane"));
}

#[test]
fn work_shows_after_two_seconds() {
    let mut lab = Lab::new();
    let busy = |facts: &mut Facts| facts.threads = vec![thread("t", "working"), thread("u", "working")];
    assert_eq!(lab.hears(busy).unwrap().kind, IslandKind::Rest);
    let view = lab.after(WORK_MS).unwrap();
    assert_eq!((view.kind, row(&view), view.title.as_str()), (IslandKind::Working, (vec![None], 0), "Recenzent"), "one agent");
    let card = lab.opened();
    let rows: Vec<(&str, Option<&str>)> = card.rows.iter().map(|row| (row.title.as_str(), row.line.as_deref())).collect();
    assert_eq!(rows, [("Recenzent", Some("Koszyk")), ("Recenzent", Some("Koszyk"))]);
    assert_eq!(lab.act(IslandWord::Open { row: Some(1) }), Some(Deed::Open(NoticeTarget::Thread { thread_id: "u".into() })));
}

/// Up to three faces, each with its sign beside it, and a number for the rest: whoever has something to say stands first.
#[test]
fn the_small_pill_says_who_does_what() {
    let mut lab = Lab::new();
    let agents = ["user:recenzent", "builtin:claude", "builtin:codex", "user:d", "user:e"];
    let busy = |facts: &mut Facts, all: &[&str]| {
        let known = facts.threads.iter().filter(|thread| thread.status != ThreadStatus::Working).cloned().collect::<Vec<_>>();
        facts.threads = all.iter().map(|agent| of(agent, thread(agent, "working"))).chain(known).collect();
    };
    let doing = |facts: &mut Facts, all: &[Doing]| {
        facts.doing = agents.iter().zip(all).map(|(agent, doing)| (ThreadId((*agent).into()), *doing)).collect();
    };
    let names = [("builtin:codex", "Codex"), ("user:d", "Dorota"), ("user:e", "Ewa")];
    lab.facts.names.extend(names.map(|(agent, name)| (agent.into(), name.into())));
    lab.hears(|facts| {
        busy(facts, &agents[..1]);
        doing(facts, &[Doing::Think]);
    });
    let one = lab.after(WORK_MS).unwrap();
    assert_eq!((one.title.as_str(), row(&one)), ("Recenzent", (vec![Some(Sign::Doing(Doing::Think))], 0)));
    assert_eq!(one.label.as_deref(), Some("Recenzent, Myśli"));
    let all = [Doing::Read, Doing::Write, Doing::Run, Doing::Web];
    lab.hears(|facts| {
        busy(facts, &agents);
        doing(facts, &all);
    });
    let many = lab.after(WORK_MS).unwrap();
    let signs = |all: &[Doing]| all.iter().map(|doing| Some(Sign::Doing(*doing))).collect::<Vec<_>>();
    assert_eq!((many.title.as_str(), row(&many)), ("", (signs(&all[..3]), 2)));
    let label = "Recenzent, Czyta pliki; Claude Code, Zmienia pliki; Codex, Uruchamia polecenie; i jeszcze 2";
    assert_eq!(many.label.as_deref(), Some(label));
    // Somebody asks and somebody is done: they stand first, the request before the answer.
    let answer = of("user:d", answered("z", NOON));
    lab.hears(|facts| facts.threads.push(of("user:d", thread("z", "idle"))));
    lab.hears(|facts| {
        facts.threads.last_mut().unwrap().clone_from(&answer);
        facts.clis = vec![cell("waiting", Some("attention"))];
    });
    let after = lab.after(ASK_MS).unwrap();
    assert_eq!((after.kind, row(&after).0), (IslandKind::Ask, vec![Some(Sign::Ask), Some(Sign::Done), signs(&all)[0]]));
}

#[test]
fn a_sign_stays_for_two_seconds() {
    let mut lab = Lab::new();
    let does = |lab: &mut Lab, doing| {
        lab.hears(|facts| facts.doing = HashMap::from([(ThreadId("t".into()), doing)])).unwrap().faces[0].sign
    };
    lab.hears(|facts| facts.threads = vec![thread("t", "working")]);
    lab.after(WORK_MS);
    assert_eq!(does(&mut lab, Doing::Read), Some(Sign::Doing(Doing::Read)));
    let mut changes = 0;
    let (mut shown, mut at) = (Sign::Doing(Doing::Read), lab.facts.now);
    // Ten a second for half a minute.
    for n in 0..300 {
        lab.facts.now += 100;
        let sign = does(&mut lab, [Doing::Run, Doing::Think, Doing::Read, Doing::Write][n % 4]).unwrap();
        if sign != shown {
            assert!(lab.facts.now - at >= SIGN_MS);
            (shown, at, changes) = (sign, lab.facts.now, changes + 1);
        }
    }
    assert!((10..=15).contains(&changes), "{changes}");
    // The last one is not lost, and nothing has to happen for it.
    let last = does(&mut lab, Doing::Web);
    let due = lab.island.due(lab.facts.now).unwrap();
    assert!(last == Some(Sign::Doing(Doing::Web)) || due <= lab.facts.now + SIGN_MS);
    lab.facts.now = due;
    assert_eq!(lab.round(true).unwrap().faces[0].sign, Some(Sign::Doing(Doing::Web)));
}

#[test]
fn only_five_of_those_who_work_have_a_row() {
    let mut lab = Lab::new();
    lab.hears(|facts| facts.threads = (0..7).map(|n| thread(&n.to_string(), "working")).collect());
    lab.after(WORK_MS);
    let card = lab.opened();
    assert_eq!((card.rows.len(), card.rest.as_deref()), (5, Some("i jeszcze 2")));
}

/// The table line by line: what is told in words, and with which sign.
#[test]
fn every_state_has_its_word_and_its_mark() {
    let failed = |kind: &str| {
        let mut thread = thread("t", "error");
        thread.unseen_failure = serde_json::from_value(json!(kind)).unwrap();
        thread
    };
    let missed_tool = |text: &str| {
        let mut thread = thread("t", "idle");
        thread.missed = serde_json::from_value(json!({ "text": text, "at": NOON })).unwrap();
        thread
    };
    let missed = missed_tool("npm test");
    let mut limited = failed("limit");
    limited.resume_at = Some(NOON + HOUR);
    let clock = local_fields((NOON + HOUR) as f64);
    let clock = format!("{:02}:{:02}", clock.hour, clock.minute);
    let error = |code: &str| Cell { error: Some(code.into()), ..cell("waiting", Some("error")) };
    let consent = Cell { need: Some("permission".into()), tool: Some("Edit".into()), ..cell("waiting", Some("attention")) };
    let run = |waits: bool| Run { failed: !waits, ..run(waits) };
    type Change = Box<dyn FnOnce(&mut Facts)>;
    let with = |change: fn(&mut Facts)| -> Change { Box::new(change) };
    let chat = |thread: ChatThread| -> Change { Box::new(move |facts| facts.threads = vec![thread]) };
    let grid = |cell: Cell| -> Change { Box::new(move |facts| facts.clis = vec![cell]) };
    let flow = |run: Run| -> Change { Box::new(move |facts| facts.runs = vec![run]) };
    let until = format!("Limit do {clock}. Ruszy sam.");
    let cases: Vec<(Change, IslandKind, &str, String, &str)> = vec![
        (with(|facts| asking(facts, vec![ask("t", "1", "ls")])), IslandKind::Ask, "Recenzent", "Czeka na zgodę".into(), "ls"),
        (chat(failed("provider")), IslandKind::Failed, "Recenzent", "Błąd".into(), "Błąd dostawcy."),
        (chat(missed), IslandKind::Ask, "Recenzent", "Nie doczekał się zgody".into(), "Nie doczekał się zgody: npm test"),
        // No raw name of a tool: a chat that waits says the same in the window.
        (
            chat(missed_tool("WebFetch")),
            IslandKind::Ask,
            "Recenzent",
            "Nie doczekał się zgody".into(),
            "Nie doczekał się zgody: internet",
        ),
        (
            chat(missed_tool("github: create_issue")),
            IslandKind::Ask,
            "Recenzent",
            "Nie doczekał się zgody".into(),
            "Nie doczekał się zgody: narzędzie github",
        ),
        (
            chat(missed_tool("unimux: unimux_more")),
            IslandKind::Ask,
            "Recenzent",
            "Nie doczekał się zgody".into(),
            "Nie doczekał się zgody: działanie w unimux",
        ),
        (chat(limited), IslandKind::Limit, "Recenzent", format!("Limit do {clock}"), &until),
        (chat(answered("t", NOON)), IslandKind::Ready, "Recenzent", "Gotowe".into(), "Zrobione."),
        (grid(consent), IslandKind::Ask, "Claude Code", "Czeka na zgodę".into(), ""),
        (grid(cell("waiting", Some("attention"))), IslandKind::Ask, "Claude Code", "Ma pytanie".into(), ""),
        (grid(error("overloaded")), IslandKind::Failed, "Claude Code", "Błąd".into(), "Serwer przeciążony."),
        (
            grid(error("rate_limit")),
            IslandKind::Limit,
            "Claude Code",
            "Osiągnięto limit użycia".into(),
            "Osiągnięto limit użycia.",
        ),
        (flow(run(true)), IslandKind::Ask, "Wydanie", "Czeka na zgodę".into(), ""),
        (flow(run(false)), IslandKind::Failed, "Wydanie", "Błąd".into(), ""),
    ];
    for (change, kind, title, word, text) in cases {
        let mut lab = Lab::new();
        // It is known, and nothing is wrong with it.
        lab.hears(|facts| {
            facts.threads = vec![thread("t", "idle")];
            facts.clis = vec![Cell { status: "idle".into(), ..cell("idle", None) }];
        });
        let view = lab.hears(change).unwrap_or_else(|| panic!("nothing for {word}"));
        assert_eq!((view.kind, view.title.as_str(), view.word.as_deref()), (kind, title, Some(word.as_str())));
        assert!(!view.open, "nothing opens by itself");
        let sign = match kind {
            IslandKind::Ask => Sign::Ask,
            IslandKind::Failed => Sign::Error,
            IslandKind::Limit => Sign::Limit,
            _ => Sign::Done,
        };
        assert!(view.faces.iter().all(|face| face.sign == Some(sign)), "{word}: {:?}", view.faces);
        assert!(view.state.is_some(), "a workflow has no face, but its mark");
        let card = lab.opened().card.unwrap();
        assert_eq!(card.text, text, "{word}");
        assert!(card.buttons.iter().any(|button| button.kind == ButtonKind::Show) || kind == IslandKind::Ready);
    }
}

#[test]
fn what_was_there_before_is_no_news_but_a_request_is() {
    let mut lab = Lab::new();
    let old = lab.hears(|facts| facts.threads = vec![answered("t", 5)]).unwrap();
    assert_eq!((old.kind, old.faces[0].sign), (IslandKind::Rest, None));
    assert_eq!(lab.hears(|facts| facts.threads = vec![answered("t", 9)]).unwrap().title, "Recenzent", "a new answer");
    let mut lab = Lab::new();
    assert_eq!(lab.hears(|facts| asking(facts, vec![ask("t", "1", "ls")])).unwrap().kind, IslandKind::Ask);
}

/// In words for its time, then small with its sign until somebody saw it.
#[test]
fn an_answer_stands_eight_seconds_and_then_small_with_its_sign() {
    let mut lab = Lab::new();
    lab.hears(|facts| facts.threads = vec![thread("t", "working")]);
    let wide = lab.hears(|facts| facts.threads = vec![answered("t", NOON)]).unwrap();
    assert_eq!((wide.title.as_str(), wide.word.as_deref(), wide.more), ("Recenzent", Some("Gotowe"), 0));
    assert_eq!(lab.after(READY_MS - 1).unwrap().title, "Recenzent");
    let small = lab.after(1).unwrap();
    assert_eq!((small.kind, small.title.as_str(), row(&small)), (IslandKind::Ready, "", (vec![Some(Sign::Done)], 0)));
    assert_eq!(small.label.as_deref(), Some("Recenzent, Gotowe"));
    assert_eq!(lab.act(IslandWord::Open { row: None }), Some(Deed::Open(NoticeTarget::Thread { thread_id: "t".into() })));
    // unimux in front on the other display says nothing about it. Its chat in front of the user does.
    lab.facts.is_in_front = true;
    assert_eq!(lab.after(60_000).unwrap().kind, IslandKind::Ready);
    lab.facts.watched = [ThreadId("t".into())].into();
    assert_eq!(lab.after(1).unwrap().kind, IslandKind::Rest);
    lab.facts.watched.clear();
    assert_eq!(lab.after(1).unwrap().kind, IslandKind::Rest, "it was seen");
}

#[test]
fn what_nobody_looks_at_stands_there_for_ten_minutes() {
    let mut lab = Lab::new();
    lab.hears(|facts| facts.clis = vec![cell("working", None)]);
    lab.hears(|facts| facts.clis = vec![cell("waiting", Some("error"))]);
    assert_eq!(lab.after(FAILED_MS - 1).unwrap().word.as_deref(), Some("Błąd"));
    lab.facts.now = NOON + LATEST_MS - 1;
    let small = lab.round(true).unwrap();
    assert_eq!((small.kind, row(&small)), (IslandKind::Failed, (vec![Some(Sign::Error)], 0)));
    assert_eq!(lab.after(1).unwrap().kind, IslandKind::Rest);
    // A request waits as long as it takes.
    lab.hears(|facts| asking(facts, vec![ask("t", "1", "ls")]));
    assert_eq!(lab.after(ASK_MS - 1).unwrap().word.as_deref(), Some("Czeka na zgodę"));
    let small = lab.after(1).unwrap();
    assert_eq!((small.kind, small.word), (IslandKind::Ask, None));
    assert_eq!(lab.after(60 * 60_000).unwrap().kind, IslandKind::Ask);
}

/// One at a time, the most urgent. What only comes meanwhile is a number, and is not told after it.
#[test]
fn what_is_told_gives_way_only_to_something_more_urgent() {
    let mut lab = Lab::new();
    lab.hears(|facts| facts.threads = vec![thread("a", "working"), of("builtin:claude", thread("b", "working"))]);
    let done = answered("a", NOON);
    let first = lab.hears(|facts| facts.threads[0] = done).unwrap();
    assert_eq!((first.title.as_str(), first.more), ("Recenzent", 0));
    lab.facts.now += 3_000;
    let other = of("builtin:claude", answered("b", NOON + 3_000));
    let second = lab.hears(|facts| facts.threads[1] = other).unwrap();
    assert_eq!((second.title.as_str(), second.more), ("Recenzent", 1), "another answer does not take its place");
    assert_eq!(second.label.as_deref(), Some("Recenzent, Gotowe, i jeszcze 1"));
    // Its time is over, and that of the other one with it.
    let small = lab.after(READY_MS - 3_000).unwrap();
    assert_eq!((small.title.as_str(), row(&small)), ("", (vec![Some(Sign::Done); 2], 0)));
    // A failure comes at once, and a request takes its place.
    lab.hears(|facts| facts.clis = vec![cell("working", None)]);
    lab.hears(|facts| facts.clis = vec![cell("waiting", Some("error"))]);
    assert_eq!(lab.round(true).unwrap().kind, IslandKind::Failed);
    let asks = Cell { id: "d".into(), ..cell("waiting", Some("attention")) };
    let told = lab.hears(|facts| facts.clis.push(asks)).unwrap();
    assert_eq!((told.kind, told.more), (IslandKind::Ask, 3));
}

#[test]
fn the_small_pill_stays_under_the_pointer_and_opens_its_chat() {
    let mut lab = Lab::new();
    lab.hears(|facts| facts.threads = vec![thread("t", "working")]);
    lab.hears(|facts| facts.threads = vec![answered("t", NOON)]);
    lab.after(READY_MS);
    lab.hover(true);
    let touched = lab.after(REST_MS - 1).unwrap();
    assert_eq!((touched.kind, touched.open), (IslandKind::Ready, false));
    let opens = Some(Deed::Open(NoticeTarget::Thread { thread_id: "t".into() }));
    assert_eq!(lab.act(IslandWord::Open { row: None }), opens);
    lab.hover(false);
    lab.after(1);
    assert_eq!(lab.kind(), Some(IslandKind::Ready), "a pointer on its way read nothing");
    lab.opened();
    lab.hover(false);
    assert_eq!(lab.after(LEAVE_MS).unwrap().kind, IslandKind::Rest, "it was seen");
}

/// Its window is still built, or a film is on every display.
#[test]
fn the_time_of_the_news_begins_when_they_are_on_the_screen() {
    let mut lab = Lab::new();
    lab.hears(|facts| facts.threads = vec![thread("t", "working")]);
    lab.facts.threads = vec![answered("t", NOON)];
    lab.follow();
    for _ in 0..20 {
        assert_eq!(lab.round(false).unwrap().title, "Recenzent");
        lab.facts.now += 1_000;
    }
    lab.round(true);
    assert_eq!(lab.after(READY_MS - 1).unwrap().title, "Recenzent");
    assert_eq!(lab.after(1).unwrap().title, "");
}

#[test]
fn only_the_user_s_own_chats_say_that_they_are_ready() {
    let origins = [
        ("spawn", json!({ "byThreadId": "x", "depth": 1, "at": 1 })),
        ("automation", json!({ "kind": "routine", "routineId": "r", "runId": "1" })),
    ];
    for (key, origin) in origins {
        let mut lab = Lab::new();
        let of = |thread: ChatThread| -> Option<ChatThread> {
            let mut all: Value = json!(thread);
            all[key] = origin.clone();
            serde_json::from_value(all).ok()
        };
        let Some(before) = of(thread("t", "working")) else { panic!("{key} looks different now") };
        lab.hears(|facts| facts.threads = vec![before]);
        let view = lab.hears(|facts| facts.threads = vec![of(answered("t", NOON)).unwrap()]).unwrap();
        assert_eq!(view.kind, IslandKind::Rest, "{key}");
        // Once the user writes there its answers are for them.
        let theirs = |thread| ChatThread { user_wrote: true, ..of(thread).unwrap() };
        lab.hears(|facts| facts.threads = vec![theirs(thread("t", "working"))]);
        let view = lab.hears(|facts| facts.threads = vec![theirs(answered("t", NOON + 1))]).unwrap();
        assert_eq!((view.kind, view.title.as_str()), (IslandKind::Ready, "Recenzent"), "{key}");
    }
}

#[test]
fn the_face_at_rest_is_that_of_the_agent_the_user_wrote_to_last() {
    let mut lab = Lab::new();
    let spawn = json!({ "byThreadId": "own", "depth": 1, "at": 1 });
    let of = |id, agent: &str, wrote| {
        let mut thread = ChatThread { agent_ref: agent.into(), user_wrote: wrote, ..answered(id, NOON + i64::from(id != "own")) };
        thread.spawn = (id != "own").then(|| serde_json::from_value(spawn.clone()).unwrap());
        thread
    };
    let face = |lab: &Lab| last_used(&lab.facts, Mood::Idle).unwrap();
    let theirs = |lab: &Lab, agent| faces::face(&lab.facts.agents, agent, Mood::Idle);
    lab.facts.threads = vec![of("own", "builtin:claude", true), of("h", "builtin:codex", false)];
    assert_eq!(face(&lab), theirs(&lab, "builtin:claude"));
    lab.facts.threads[1].user_wrote = true;
    assert_eq!(face(&lab), theirs(&lab, "builtin:codex"));
}

#[test]
fn requests_come_before_failures_limits_and_answers_and_the_oldest_first() {
    let mut lab = Lab::new();
    lab.hears(|facts| facts.threads = ["a", "b", "c", "d"].map(|id| thread(id, "working")).into());
    let mut failed = thread("b", "error");
    failed.unseen_failure = Some(FailKind::Provider);
    let mut limited = thread("c", "error");
    limited.unseen_failure = Some(FailKind::Limit);
    let ended = vec![answered("a", NOON), failed, limited];
    assert_eq!(lab.hears(|facts| facts.threads = ended.clone()).unwrap().kind, IslandKind::Failed);
    lab.facts.now += 1_000;
    let mut all = ended;
    all.push(thread("d", "needsYou"));
    let view = lab.hears(|facts| (facts.threads, facts.asks) = (all, vec![ask("d", "2", "ls"), ask("d", "3", "pwd")])).unwrap();
    assert_eq!((view.kind, view.more), (IslandKind::Ask, 4));
    let rows: Vec<String> = lab.opened().rows.into_iter().filter_map(|row| row.line).collect();
    let limit = translate("pl", "Osiągnięto limit użycia", &[]);
    assert_eq!(rows, ["Czeka na zgodę", "Błąd", &limit, "Gotowe"]);
}

/// No words then: the pill stays small, and only its sign says that something waits.
#[test]
fn it_is_quiet_when_the_notifications_are() {
    for (name, is_quiet, agents) in [("off, or a quiet hour", true, None), ("of this agent", false, Some("user:recenzent"))] {
        let mut lab = Lab::new();
        (lab.facts.is_quiet, lab.facts.quiet_agents) = (is_quiet, agents.map(str::to_string).into_iter().collect());
        lab.hears(|facts| facts.threads = vec![thread("t", "working")]);
        let view = lab.hears(|facts| asking(facts, vec![ask("t", "1", "ls")])).unwrap();
        assert_eq!((view.kind, view.title.as_str(), row(&view)), (IslandKind::Ask, "", (vec![Some(Sign::Ask)], 0)), "{name}");
        assert!(!lab.look(true).is_news);
        lab.hears(|facts| (facts.threads, facts.asks) = (vec![answered("t", NOON)], vec![]));
        (lab.facts.is_quiet, lab.facts.quiet_agents) = (false, HashSet::new());
        let view = lab.round(true).unwrap();
        assert_eq!((view.kind, view.title.as_str()), (IslandKind::Ready, ""), "{name}: it is not told later");
        assert_eq!(lab.hears(|facts| asking(facts, vec![ask("t", "2", "ls")])).unwrap().title, "Recenzent", "{name}");
    }
}

#[test]
fn a_muted_cell_never_calls() {
    for reason in [None, Some("attention"), Some("error")] {
        let mut lab = Lab::new();
        lab.hears(|facts| facts.clis = vec![cell("working", None)]);
        let view = lab.hears(|facts| facts.clis = vec![Cell { muted: true, ..cell("waiting", reason) }]).unwrap();
        assert_eq!((view.kind, view.faces.first().and_then(|face| face.sign)), (IslandKind::Rest, None), "{reason:?}");
    }
}

/// With two displays unimux fills one, and the island of the other tells it.
#[test]
fn unimux_in_front_silences_nothing() {
    let mut lab = Lab::new();
    lab.facts.is_in_front = true;
    lab.hears(|facts| asking(facts, vec![ask("t", "1", "ls")]));
    assert_eq!(lab.after(ASK_MS - 1).unwrap().word.as_deref(), Some("Czeka na zgodę"));
    // Another chat in front of the user is not this one.
    lab.facts.watched = [ThreadId("u".into())].into();
    assert_eq!(lab.round(true).unwrap().word.as_deref(), Some("Czeka na zgodę"));
    lab.facts.watched.insert(ThreadId("t".into()));
    assert_eq!(lab.round(true).unwrap().word, None);
    assert_eq!(lab.kind(), Some(IslandKind::Ask), "it still waits");
}

// ---- several displays ----

#[test]
fn all_displays_tell_the_same_and_only_the_one_with_the_pointer_opens() {
    let mut lab = Lab::new().with_two();
    lab.facts.threads = vec![thread("t", "working")];
    lab.hears(|facts| asking(facts, vec![ask("t", "1", "ls")]));
    let shows = lab.look(true);
    assert_eq!((&shows.islands[0], &shows.islands[2]), (&shows.islands[1], &None));
    assert!(shows.is_news);
    lab.act_on(1, IslandWord::Hover { on: true, moved: true });
    lab.facts.now += REST_MS;
    let shows = lab.look(true);
    assert_eq!((shows.islands[0].as_ref().unwrap().open, shows.islands[1].as_ref().unwrap().open), (false, true));
    // The pointer goes to the other display, whose page says so first.
    lab.act_on(0, IslandWord::Hover { on: true, moved: true });
    lab.act_on(1, IslandWord::Hover { on: false, moved: false });
    lab.facts.now += REST_MS;
    let shows = lab.look(true);
    assert_eq!((shows.islands[0].as_ref().unwrap().open, shows.islands[1].as_ref().unwrap().open), (true, false));
    // One answer closes it everywhere.
    lab.island.drawn(lab.facts.now);
    lab.facts.now += 1_000;
    let Some(Deed::Answer { about, .. }) = lab.press(&shows.islands[0].clone().unwrap(), "Zezwól") else { panic!("no answer") };
    lab.island.answered(&about, true);
    lab.hears(|facts| (facts.asks, facts.threads) = (vec![], vec![thread("t", "working")]));
    assert!(lab.look(true).islands.iter().flatten().all(|view| !view.open && view.kind != IslandKind::Ask));
}

/// The display the pointer was on last is unplugged, and something happens before it comes to the other one.
#[test]
fn the_first_touch_of_another_display_opens_its_card() {
    let mut lab = Lab::new().with_two();
    lab.look(true);
    for on in [true, false] {
        lab.act_on(1, IslandWord::Hover { on, moved: on });
        lab.look(true);
    }
    lab.displays[1] = Display::default();
    lab.hears(|facts| asking(facts, vec![ask("a", "1", "npm test")]));
    lab.after(ASK_MS);
    assert!(lab.opened().card.is_some());
}

#[test]
fn the_time_of_the_news_goes_on_when_one_display_shows_them() {
    let mut lab = Lab::new().with_two();
    lab.hears(|facts| facts.clis = vec![cell("working", None)]);
    lab.facts.clis = vec![cell("waiting", None)];
    lab.follow();
    for (n, is_told) in [(0, true), (1, true), (READY_MS - 1, true), (READY_MS, false)] {
        lab.facts.now = NOON + n;
        let shows = lab.island.views(&lab.facts, lab.displays);
        // unimux fills the main one.
        lab.island.on_screen([false, true, false], lab.facts.now);
        assert_eq!(shows.is_news, is_told, "{n}");
    }
}

/// The chat of one display leaves the island of the other as it is.
#[test]
fn a_chat_and_the_control_have_one_display() {
    let mut lab = Lab::new().with_two();
    lab.hears(|facts| facts.threads = vec![thread("t", "working")]);
    lab.after(WORK_MS);
    lab.hears(|facts| talks(facts, Kind::Island(1), "t"));
    let [main, beside, _] = lab.look(true).islands.map(|view| view.map(|view| (view.kind, view.chat)));
    assert_eq!((main, beside), (Some((IslandKind::Working, false)), Some((IslandKind::Rest, true))));
    lab.facts.control = Some(uses("Paint"));
    let [main, beside, _] = lab.look(true).islands.map(|view| view.map(|view| (view.kind, view.chat)));
    assert_eq!(
        (main, beside),
        (Some((IslandKind::Control, false)), Some((IslandKind::Rest, true))),
        "the line is on the main one"
    );
    lab.facts.chat = None;
    let shows = lab.look(true);
    assert_eq!(shows.islands[1].as_ref().map(|view| view.kind), Some(IslandKind::Working));
    // What the user does on the other one is about what stands there.
    assert_eq!(lab.act_on(1, IslandWord::Menu), None);
    assert!(lab.look(true).islands[1].as_ref().unwrap().open);
}

#[test]
fn a_limit_says_when_it_ends_and_that_it_goes_on_only_when_it_does() {
    const DAY: i64 = 24 * HOUR;
    let text = |windows: Vec<LimitWindow>, change: fn(&mut Facts, Vec<LimitWindow>)| {
        let mut lab = Lab::new();
        lab.hears(|facts| (facts.threads, facts.clis) = (vec![thread("t", "working")], vec![cell("working", None)]));
        let pill = lab.hears(|facts| change(facts, windows)).unwrap();
        let card = lab.opened().card.unwrap().text;
        lab.hover(false);
        lab.after(LEAVE_MS);
        assert_eq!(lab.after(FAILED_MS).unwrap().word, None);
        assert_eq!(format!("{}.", pill.word.unwrap()), card);
        card
    };
    let chat = |facts: &mut Facts, windows| {
        facts.limits.insert("claude".into(), windows);
        facts.threads[0].unseen_failure = Some(FailKind::Limit);
        facts.threads[0].status = ThreadStatus::Error;
    };
    // The provider said nothing in the chat, or there is no chat: the account knows.
    let account = |facts: &mut Facts, windows| {
        facts.accounts.insert("claude".into(), windows);
        facts.threads[0].unseen_failure = Some(FailKind::Limit);
        facts.threads[0].status = ThreadStatus::Error;
    };
    let grid = |facts: &mut Facts, windows| {
        facts.accounts.insert("claude".into(), windows);
        facts.threads[0].model = Some("claude-opus-5".into());
        facts.clis =
            vec![Cell { error: Some("rate_limit".into()), model: Some("sonnet".into()), ..cell("waiting", Some("error")) }];
    };
    let clock = |at: i64| locale_time(at as f64, "pl");
    let soon = format!("Limit do {}.", clock(NOON + HOUR));
    let late = format!("Limit do {}, {}.", locale_day((NOON + 5 * DAY) as f64, "pl"), clock(NOON + 5 * DAY));
    for change in [chat, account, grid] {
        assert_eq!(text(vec![limit("5h", NOON + HOUR)], change), soon);
        assert_eq!(text(vec![limit("5h", NOON + HOUR), limit("7d", NOON + 5 * DAY)], change), late);
    }
    assert_eq!(text(vec![limit("5h", NOON + HOUR), limit("7d-opus", NOON + 5 * DAY)], grid), soon, "of another model");
}

#[test]
fn the_accounts_are_asked_only_for_who_stands_at_a_limit() {
    let mut limited = thread("t", "error");
    assert!(at_a_limit(std::slice::from_ref(&limited), &[cell("waiting", Some("attention"))]).is_empty());
    limited.unseen_failure = Some(FailKind::Limit);
    assert!(at_a_limit(&[limited], &[]).contains("claude"));
    assert!(at_a_limit(&[], &[Cell { error: Some("rate_limit".into()), ..cell("waiting", Some("error")) }]).contains("claude"));
}

#[test]
fn it_falls_asleep_ten_minutes_after_the_last_work() {
    let mut lab = Lab::new();
    lab.hears(|facts| facts.clis = vec![Cell { at: 1, ..cell("working", None) }]);
    lab.facts.now += 15 * 60_000;
    let view = lab.hears(|facts| facts.clis = vec![Cell { at: 1, ..cell("idle", None) }]).unwrap();
    assert_eq!((view.kind, view.faces[0].mood), (IslandKind::Rest, Mood::Idle));
    assert_eq!(lab.after(ASLEEP_MS).unwrap().faces[0].mood, Mood::Asleep);
}

#[test]
fn it_comes_back_when_its_time_is_over() {
    let mut lab = Lab::new();
    lab.facts.behaviour.island.hidden_until = NOON + 5_000;
    assert!(lab.hears(|facts| facts.threads = vec![thread("t", "idle")]).is_none());
    assert_eq!(lab.island.due(NOON), Some(NOON + 5_000));
    assert_eq!(lab.after(5_000).unwrap().kind, IslandKind::Rest);
}

// ---- the card ----

#[test]
fn the_card_opens_after_a_rest_and_closes_a_moment_after_the_pointer_left() {
    let mut lab = Lab::new();
    lab.hears(|facts| asking(facts, vec![ask("t", "1", "ls")]));
    lab.hover(true);
    assert!(!lab.after(REST_MS - 1).unwrap().open);
    let card = lab.after(1).unwrap();
    assert!(card.open);
    assert_eq!((card.title.as_str(), card.place.as_deref()), ("Recenzent", Some("Atlas")));
    lab.hover(false);
    assert!(lab.after(LEAVE_MS - 1).unwrap().open);
    assert!(!lab.after(1).unwrap().open);
}

/// Whoever has their pointer there reads something else: nothing covers it by itself.
#[test]
fn nothing_opens_under_a_pointer_that_only_lies_there() {
    let request = |facts: &mut Facts| asking(facts, vec![ask("t", "1", "ls")]);
    let mut lab = Lab::new();
    lab.hears(request);
    lab.lies_there();
    assert!(!lab.after(5_000).unwrap().open);
    lab.hover(true);
    assert!(lab.after(REST_MS).unwrap().open);
    // It rested on the pill at rest, which says something else now.
    let mut lab = Lab::new();
    lab.hears(|facts| facts.threads = vec![thread("t", "idle")]);
    lab.hover(true);
    let card = lab.after(1_000).unwrap();
    assert_eq!((card.open, card.kind), (true, IslandKind::Rest));
    assert_eq!(lab.hears(request).unwrap().rows, card.rows, "the card under the pointer stays what it is");
    lab.after(1_000);
    lab.hover(false);
    let told = lab.after(LEAVE_MS).unwrap();
    assert_eq!((told.open, told.kind, told.word.as_deref()), (false, IslandKind::Ask, Some("Czeka na zgodę")));
    assert!(!lab.island.was_noticed(&Source::Thread("t".into()), Class::Asks));
    lab.hover(true);
    assert!(lab.after(REST_MS).unwrap().open);
}

#[test]
fn what_is_under_the_pointer_stays_there() {
    let mut lab = Lab::new();
    lab.hears(|facts| asking(facts, vec![ask("t", "1", "ls")]));
    let card = lab.opened();
    let same = lab.hears(|facts| asking(facts, vec![ask("a", "0", "rm x"), ask("t", "1", "ls")])).unwrap();
    assert_eq!(same.card, card.card);
}

#[test]
fn an_answer_goes_once_and_the_next_request_comes() {
    let mut lab = Lab::new();
    let (first, second) = (ask("t", "1", "ls"), ask("u", "2", "pwd"));
    lab.hears(|facts| asking(facts, vec![first.clone(), second.clone()]));
    let card = lab.opened();
    assert_eq!((card.rows.len(), card.rows[0].line.as_deref()), (1, Some("Czeka na zgodę")));
    let Some(Deed::Answer { about, press }) = lab.press(&card, "Zezwól") else { panic!("no answer") };
    let Press::Chat(asked, decision) = *press else { panic!("another way") };
    assert_eq!((*asked, decision.option_id.as_str()), (first, "allowOnce"));
    assert_eq!(lab.press(&card, "Zezwól"), None, "twice");
    assert_eq!(lab.press(&card, "Odmów"), None);
    let sending = lab.after(10).unwrap().card.unwrap();
    assert_eq!((sending.state, sending.buttons[2].label.as_str()), (CardState::Sending, "Wysyłam..."));
    lab.island.answered(&about, true);
    let next = lab.hears(|facts| asking(facts, vec![second])).unwrap();
    let now = next.card.as_ref().unwrap();
    assert_eq!((now.text.as_str(), now.state, next.rows.len()), ("pwd", CardState::Open, 0));
    // The second half of a double click lands on it.
    lab.island.drawn(lab.facts.now);
    lab.facts.now += 300;
    assert_eq!(lab.press(&next, "Zezwól"), None);
    lab.facts.now += 200;
    assert!(matches!(lab.press(&next, "Zezwól"), Some(Deed::Answer { .. })));
}

#[test]
fn after_the_last_answer_the_card_closes_until_the_pointer_left() {
    let mut lab = Lab::new();
    lab.hears(|facts| asking(facts, vec![ask("t", "1", "ls")]));
    let card = lab.opened();
    let Some(Deed::Answer { about, .. }) = lab.press(&card, "Odmów") else { panic!("no answer") };
    lab.island.answered(&about, true);
    lab.hears(|facts| (facts.asks, facts.threads) = (vec![], vec![thread("t", "working")]));
    assert!(!lab.after(WORK_MS + REST_MS).unwrap().open);
}

/// The chat hears of the answer later than whoever asks for it.
#[test]
fn the_card_closes_though_the_chat_still_says_that_it_waits() {
    let mut lab = Lab::new();
    lab.hears(|facts| asking(facts, vec![ask("t", "1", "ls")]));
    let card = lab.opened();
    let Some(Deed::Answer { about, .. }) = lab.press(&card, "Zezwól") else { panic!("no answer") };
    lab.island.answered(&about, true);
    let after = lab.hears(|facts| facts.asks.clear()).unwrap();
    assert!(!after.open && after.kind != IslandKind::Ask, "{after:?}");
    lab.hears(|facts| facts.threads = vec![thread("t", "working")]);
    assert!(!lab.after(WORK_MS + REST_MS).unwrap().open);
}

#[test]
fn an_open_question_of_a_chat_that_goes_on_is_still_told() {
    let mut lab = Lab::new();
    let mut asked = thread("t", "idle");
    asked.asks = serde_json::from_value(json!({ "kind": "question", "text": "Który format?" })).unwrap();
    asked.open_questions = 1;
    let view = lab.hears(|facts| facts.threads = vec![asked]).unwrap();
    assert_eq!((view.kind, view.word.as_deref()), (IslandKind::Ask, Some("Ma pytanie")));
}

#[test]
fn an_answer_that_did_not_arrive_can_be_given_again_with_a_new_ticket() {
    let mut lab = Lab::new();
    lab.hears(|facts| asking(facts, vec![ask("t", "1", "ls")]));
    let card = lab.opened();
    let Some(Deed::Answer { about, .. }) = lab.press(&card, "Zezwól") else { panic!("no answer") };
    lab.island.answered(&about, false);
    let again = lab.round(true).unwrap();
    let state = again.card.as_ref().unwrap();
    assert_eq!((state.state, state.says.as_deref()), (CardState::Failed, Some("Nie wysłano. Spróbuj ponownie.")));
    lab.facts.now += 5_000;
    assert_eq!(lab.press(&card, "Zezwól"), None, "the old one");
    assert_eq!(lab.press(&again, "Zezwól"), None, "not seen yet");
    lab.island.drawn(lab.facts.now);
    lab.facts.now += 500;
    assert!(matches!(lab.press(&again, "Zezwól"), Some(Deed::Answer { .. })));
}

#[test]
fn somebody_was_faster() {
    let gone = |facts: &mut Facts| (facts.asks, facts.threads) = (vec![], vec![thread("t", "working")]);
    // Before the click, and at the same moment.
    for clicks in [false, true] {
        let mut lab = Lab::new();
        lab.hears(|facts| asking(facts, vec![ask("t", "1", "ls")]));
        let card = lab.opened();
        if clicks {
            let Some(Deed::Answer { about, .. }) = lab.press(&card, "Zezwól") else { panic!("no answer") };
            assert_eq!(lab.hears(gone).unwrap().card.unwrap().state, CardState::Sending);
            lab.island.answered(&about, false);
        }
        lab.island.settled(&RequestId("1".into()), ApprovedBy::User, lab.facts.now);
        let over = lab.hears(gone).unwrap();
        let state = over.card.as_ref().unwrap();
        assert_eq!((state.state, state.says.as_deref()), (CardState::Done, Some("Już odpowiedziano")), "{clicks}");
        assert_eq!(lab.press(&over, "Zezwól"), None);
        lab.hover(false);
        assert!(!lab.after(LEAVE_MS).unwrap().open);
    }
}

/// The words say how it ended, and "Pokaż" still opens what it was about.
#[test]
fn a_request_that_is_over_says_how_it_ended() {
    let opens = |id: &str| Some(Deed::Open(NoticeTarget::Thread { thread_id: id.into() }));
    let ends = [
        (Some(ApprovedBy::User), Some("Już odpowiedziano")),
        (Some(ApprovedBy::Timeout), Some("Nie doczekał się zgody")),
        (Some(ApprovedBy::Closed), Some("Przerwane")),
        (None, None),
    ];
    for (by, says) in ends {
        let mut lab = Lab::new();
        lab.hears(|facts| asking(facts, vec![ask("t", "1", "ls")]));
        lab.opened();
        if let Some(by) = by {
            lab.island.settled(&RequestId("1".into()), by, lab.facts.now);
        }
        let over = lab.hears(|facts| (facts.asks, facts.threads) = (vec![], vec![thread("t", "idle")])).unwrap();
        let card = over.card.as_ref().unwrap();
        assert_eq!((card.state, card.says.as_deref()), (CardState::Done, says), "{by:?}");
        lab.island.drawn(lab.facts.now);
        lab.facts.now += 1_000;
        assert_eq!(lab.press(&over, "Pokaż"), opens("t"));
    }
    // What a terminal or a workflow asked: it goes on, or it stopped.
    let asks = Cell { need: Some("permission".into()), ..cell("waiting", Some("attention")) };
    let after = |change: fn(&mut Facts)| {
        let mut lab = Lab::new();
        lab.hears(|facts| (facts.clis, facts.runs) = (vec![asks.clone()], vec![]));
        lab.opened();
        lab.hears(change).unwrap().card.unwrap().says.unwrap()
    };
    assert_eq!(after(|facts| facts.clis = vec![cell("working", None)]), "Już odpowiedziano");
    assert_eq!(after(|facts| facts.clis = vec![cell("idle", None)]), "Przerwane");
    assert_eq!(after(|facts| facts.clis.clear()), "Przerwane");
    for (failed, says) in [(false, "Już odpowiedziano"), (true, "Przerwane")] {
        let mut lab = Lab::new();
        lab.hears(|facts| facts.runs = vec![run(true)]);
        lab.opened();
        let over = lab.hears(|facts| facts.runs = if failed { vec![Run { failed, ..run(false) }] } else { vec![] }).unwrap();
        assert_eq!(over.card.unwrap().says.as_deref(), Some(says));
    }
}

#[test]
fn another_wording_is_another_ticket() {
    let mut lab = Lab::new();
    lab.hears(|facts| asking(facts, vec![ask("t", "1", "ls")]));
    let card = lab.opened();
    let other = lab.hears(|facts| asking(facts, vec![ask("t", "1", "rm x")])).unwrap();
    assert_eq!(other.card.as_ref().unwrap().text, "rm x");
    assert_eq!(lab.press(&card, "Zezwól"), None);
}

#[test]
fn a_cell_is_answered_only_with_a_whole_command_and_a_token() {
    let asks = Cell {
        need: Some("permission".into()),
        tool: Some("Bash".into()),
        token: Some("n.4".into()),
        command: Some(json!({ "command": "ls -la" })),
        ..cell("waiting", Some("attention"))
    };
    let mut lab = Lab::new();
    lab.hears(|facts| facts.clis = vec![asks.clone()]);
    let card = lab.opened();
    let Some(Deed::Answer { press, .. }) = lab.press(&card, "Zezwól") else { panic!("no answer") };
    assert_eq!(*press, Press::Cell { cell: "c".into(), token: "n.4".into(), allow: true, command: "ls -la".into() });
    let less = [
        Cell { token: None, ..asks.clone() },
        Cell { command: None, ..asks.clone() },
        Cell { command: Some(json!({ "command": "ls", "run_in_background": true })), ..asks.clone() },
        Cell { command: Some(json!({ "command": "x".repeat(400) })), ..asks.clone() },
    ];
    let shown = |cell: Cell| {
        let mut lab = Lab::new();
        lab.hears(|facts| facts.clis = vec![cell]);
        let card = lab.opened().card.unwrap();
        let kinds: Vec<ButtonKind> = card.buttons.iter().map(|button| button.kind).collect();
        assert_eq!(kinds, [ButtonKind::Show]);
        card.lead.unwrap()
    };
    for cell in less {
        assert_eq!(shown(cell), "Chce uruchomić polecenie");
    }
    // What the tool does, and not its name.
    assert_eq!(shown(Cell { command: None, tool: Some("Edit".into()), ..asks }), "Chce zmienić pliki");
}

#[test]
fn a_click_opens_what_it_is_about() {
    let mut lab = Lab::new();
    lab.hears(|facts| facts.threads = vec![thread("t", "working")]);
    lab.hears(|facts| facts.threads = vec![answered("t", NOON)]);
    let opens = Some(Deed::Open(NoticeTarget::Thread { thread_id: "t".into() }));
    assert_eq!(lab.act(IslandWord::Open { row: None }), opens, "an answer at once");
    let mut lab = Lab::new();
    lab.hears(|facts| asking(facts, vec![ask("t", "1", "ls")]));
    assert_eq!(lab.act(IslandWord::Open { row: None }), None, "a request is read first");
    let card = lab.round(true).unwrap();
    assert!(card.open);
    assert_eq!(lab.press(&card, "Pokaż"), opens);
}

/// The next card may be smaller, and the pointer beside it.
#[test]
fn what_changed_under_the_pointer_waits_for_it() {
    let mut lab = Lab::new();
    let (first, second) = (ask("t", "1", "ls"), ask("u", "2", "pwd"));
    lab.hears(|facts| asking(facts, vec![first, second.clone()]));
    let card = lab.opened();
    let Some(Deed::Answer { about, .. }) = lab.press(&card, "Zezwól") else { panic!("no answer") };
    lab.island.answered(&about, true);
    assert!(lab.hears(|facts| asking(facts, vec![second])).unwrap().open);
    lab.hover(false);
    assert!(lab.after(LEAVE_MS + 1_000).unwrap().open);
    // Once the pointer was on it, it closes like any other.
    lab.hover(true);
    lab.hover(false);
    assert!(!lab.after(LEAVE_MS).unwrap().open);
}

/// A click on the pill: a card as soon as it says more than a chat would.
#[test]
fn a_click_on_several_opens_the_card_and_a_row_its_chat() {
    let mut lab = Lab::new();
    lab.hears(|facts| facts.threads = vec![thread("t", "working"), of("builtin:claude", thread("u", "working"))]);
    let both = vec![answered("t", NOON), of("builtin:claude", answered("u", NOON))];
    let ready = lab.hears(|facts| facts.threads = both).unwrap();
    assert_eq!((ready.title.as_str(), ready.label.as_deref()), ("Recenzent", Some("Recenzent, Gotowe, i jeszcze 1")));
    assert_eq!(lab.act(IslandWord::Open { row: None }), Some(Deed::Open(NoticeTarget::Thread { thread_id: "t".into() })));
    let small = lab.after(READY_MS).unwrap();
    assert_eq!((small.title.as_str(), small.label.as_deref()), ("", Some("Recenzent, Gotowe; Claude Code, Gotowe")));
    assert_eq!(small.lang, "pl");
    assert_eq!(lab.act(IslandWord::Open { row: None }), None);
    let card = lab.round(true).unwrap();
    assert_eq!((card.open, card.title.as_str(), card.rows.len()), (true, "Recenzent", 1));
    let row = &card.rows[0];
    assert_eq!((row.title.as_str(), row.face.as_ref().unwrap().sign), ("Claude Code", Some(Sign::Done)));
    assert_eq!(lab.act(IslandWord::Open { row: Some(0) }), Some(Deed::Open(NoticeTarget::Thread { thread_id: "u".into() })));
}

// ---- hiding ----

/// It takes the place of what the card said: as wide, with the same head and the button under the pointer.
#[test]
fn the_menu_of_a_card_stays_where_the_pointer_is() {
    let mut lab = Lab::new();
    lab.hears(|facts| asking(facts, vec![ask("t", "1", "ls")]));
    let card = lab.opened();
    lab.act(IslandWord::Menu);
    let menu = lab.round(true).unwrap();
    assert_eq!((menu.kind, menu.open, menu.rows.len()), (IslandKind::Rest, true, 4));
    assert_eq!((&menu.title, &menu.place, &menu.faces, &menu.menu), (&card.title, &card.place, &card.faces, &card.menu));
    lab.hover(false);
    assert!(lab.after(LEAVE_MS).unwrap().open);
    assert!(!lab.after(HOLD_MS).unwrap().open);
}

fn menu(lab: &mut Lab, title: &str) -> Option<Deed> {
    lab.act(IslandWord::Menu);
    let view = lab.round(true).unwrap();
    let titles: Vec<&str> = view.rows.iter().map(|row| row.title.as_str()).collect();
    assert_eq!(titles, ["Otwórz unimux", "Ukryj na godzinę", "Ukryj do jutra", "Wyłącz wyspę"]);
    let row = view.rows.iter().find(|row| row.title == title).unwrap().row;
    lab.act(IslandWord::Open { row: Some(row) })
}

#[test]
fn the_menu_hides_it_and_switches_it_off() {
    let rest = |facts: &mut Facts| facts.threads = vec![thread("t", "idle")];
    let mut lab = Lab::new();
    lab.hears(rest);
    assert_eq!(menu(&mut lab, "Otwórz unimux"), Some(Deed::Open(NoticeTarget::Window)));
    assert_eq!(menu(&mut lab, "Ukryj na godzinę"), Some(Deed::Behave(json!({ "island": { "hiddenUntil": NOON + HOUR } }))));
    let Some(Deed::Behave(day)) = menu(&mut lab, "Ukryj do jutra") else { panic!("no choice") };
    let until = day["island"]["hiddenUntil"].as_i64().unwrap();
    let (now, then) = (local_fields(NOON as f64), local_fields(until as f64));
    assert_eq!((then.hour, then.minute), (5, 0));
    assert!(then.day != now.day && until > NOON && until - NOON < 48 * HOUR);
    assert_eq!(menu(&mut lab, "Wyłącz wyspę"), Some(Deed::Behave(json!({ "island": { "on": false } }))));
    lab.facts.behaviour.island.on = false;
    assert!(lab.island.says_goodbye(NOON));
    assert_eq!(lab.round(true).unwrap().title, "Wyspa jest wyłączona. Włączysz ją w menu Widok.");
    assert!(lab.after(GOODBYE_MS).is_none());
}

#[test]
fn the_same_button_closes_the_menu() {
    let mut lab = Lab::new();
    lab.hears(|facts| facts.threads = vec![thread("t", "idle")]);
    lab.act(IslandWord::Menu);
    assert!(lab.round(true).unwrap().open);
    lab.act(IslandWord::Menu);
    assert!(!lab.round(true).unwrap().open);
}

/// Ten minutes at rest ask for nothing in between.
#[test]
fn at_rest_it_waits_for_nothing() {
    let mut lab = Lab::new();
    lab.hears(|facts| facts.threads = vec![thread("t", "idle")]);
    let asleep = lab.island.due(lab.facts.now).unwrap();
    assert!(asleep - lab.facts.now > ASLEEP_MS - 60_000);
    lab.facts.now = asleep;
    lab.round(true);
    assert_eq!(lab.island.due(asleep), None);
}

#[test]
fn every_text_is_there_in_every_language() {
    for language in ["en", "de", "es", "fr", "pt"] {
        let mut lab = Lab::new();
        lab.facts.language = language.into();
        lab.hears(|facts| asking(facts, vec![ask("t", "1", "ls"), ask("t", "2", "ls")]));
        let card = lab.opened();
        assert!(!json!(card).to_string().contains("Chce"), "{language}");
        lab.act(IslandWord::Menu);
        assert!(!json!(lab.round(true)).to_string().contains("Ukryj"), "{language}");
    }
}

fn uses(program: &str) -> Pill {
    Pill::Uses { actor: "thread:t".into(), name: "Claude".into(), program: program.into(), key: Some("Ctrl+Alt+Esc") }
}

/// Nothing else is as urgent, and no choice about the island hides it: not the island switched off, not "hide for an hour", not a
/// user who has never worked with an agent.
#[test]
fn an_agent_in_a_program_is_before_everything_and_can_be_stopped() {
    let mut lab = Lab::new();
    lab.facts.behaviour.island.on = false;
    lab.facts.is_quiet = true;
    lab.facts.is_in_front = true;
    asking(&mut lab.facts, vec![ask("t", "a", "npm test")]);
    lab.facts.control = Some(uses("Notatnik"));
    lab.follow();
    let view = lab.round(true).unwrap();
    assert_eq!((view.kind, view.title.as_str(), view.open), (IslandKind::Control, "Claude używa: „Notatnik”", false));
    assert_eq!(view.stop, Some(Stop { label: "Zatrzymaj".into(), key: Some("Ctrl+Alt+Esc".into()) }));
    assert!(view.card.is_none(), "no request is answered beside it");
    assert_eq!(lab.act(IslandWord::Stop), Some(Deed::StopControl));
    // The pointer opens no card over it, and a click shows the chat.
    lab.hover(true);
    assert!(!lab.after(REST_MS * 2).unwrap().open);
    assert_eq!(lab.act(IslandWord::Open { row: None }), Some(Deed::Open(NoticeTarget::Thread { thread_id: "t".into() })));
}

/// The desktop never gives a consent: there is no button for it, and whatever its page says only opens the question.
#[test]
fn a_consent_for_a_program_is_not_given_on_the_desktop() {
    let mut lab = Lab::new();
    for (actor, target) in [("thread:t", NoticeTarget::Thread { thread_id: "t".into() }), ("cell", NoticeTarget::Window)] {
        lab.facts.control = Some(Pill::Asks { actor: actor.into(), name: "Claude".into() });
        let view = lab.round(true).unwrap();
        assert_eq!((view.kind, view.title.as_str()), (IslandKind::Control, "Claude pyta o zgodę"));
        assert!(view.stop.is_none() && view.card.is_none() && view.rows.is_empty() && view.menu.is_none());
        for word in [
            IslandWord::Open { row: None },
            IslandWord::Open { row: Some(0) },
            IslandWord::Click { ticket: "t1".into(), n: 1 },
            IslandWord::Menu,
        ] {
            assert_eq!(lab.act(word), Some(Deed::Open(target.clone())));
        }
    }
}

/// The question itself is a card in the chat: as one of the island it would have a yes.
#[test]
fn the_question_about_a_program_is_no_card_of_the_island() {
    let mut lab = Lab::new();
    let mut open = ask("t", "a", "x");
    let app =
        json!({ "titleKey": "{name} chce używać programu „{program}”", "params": { "name": "Claude", "program": "Notatnik" } });
    let mut request = json!(open.request);
    request["app"] = app;
    open.request = serde_json::from_value(request).unwrap();
    asking(&mut lab.facts, vec![open]);
    lab.follow();
    lab.round(true);
    lab.hover(true);
    let view = lab.after(REST_MS).unwrap();
    let buttons = view.card.map(|card| card.buttons).unwrap_or_default();
    assert!(buttons.iter().all(|button| button.kind == ButtonKind::Show), "{buttons:?}");
}

#[test]
fn a_stopped_control_says_so_for_a_moment() {
    let mut lab = Lab::new();
    let until = NOON + 4_000;
    lab.facts.control = Some(Pill::Stopped { until });
    let view = lab.round(true).unwrap();
    assert_eq!((view.title.as_str(), view.stop), ("Zatrzymano sterowanie. Wróci, gdy napiszesz do agenta.", None));
    assert_eq!(lab.island.due(NOON), Some(until), "it looks again when that is over");
    lab.facts.control = None;
    lab.facts.now = until;
    assert_ne!(lab.round(true).map(|view| view.kind), Some(IslandKind::Control));
}

// ---- a chat in it ----

fn talks(facts: &mut Facts, host: Kind, id: &str) {
    let target = NoticeTarget::Thread { thread_id: id.into() };
    facts.chat = Some(crate::desk::small_chat::OpenChat { host, target, asked: 1, is_quick: false, low: None });
}

#[test]
fn shown_whole_it_grows_into_the_chat_and_is_a_pill_again() {
    let mut lab = Lab::new();
    lab.follow();
    lab.hears(|facts| asking(facts, vec![ask("t", "r1", "npm test")]));
    let view = lab.opened();
    assert_eq!(lab.press(&view, "Pokaż"), Some(Deed::Open(NoticeTarget::Thread { thread_id: "t".into() })));
    let grown = lab.hears(|facts| talks(facts, Kind::Island(0), "t")).unwrap();
    assert!(grown.chat && !grown.open && grown.card.is_none() && grown.title.is_empty(), "{grown:?}");
    // Whatever happens elsewhere stays out of it.
    let still = lab.hears(|facts| facts.asks.push(ask("u", "r2", "npm run build"))).unwrap();
    assert!(still.chat);
    // Closed, no card jumps open under the pointer.
    let view = lab.hears(|facts| facts.chat = None).unwrap();
    assert!(!view.chat && !view.open);
    assert!(!lab.after(60_000).unwrap().open);
    lab.hover(false);
    lab.after(1_000);
    assert!(lab.opened().open, "the next time it opens as ever");
}

#[test]
fn a_chat_in_the_dock_changes_nothing_on_the_island() {
    let mut lab = Lab::new();
    lab.follow();
    let view = lab.hears(|facts| talks(facts, Kind::Dock, "t")).unwrap();
    assert!(!view.chat);
}

/// The island was switched off while its chat was open.
#[test]
fn a_chat_that_is_closed_goes_back_into_the_pill_also_when_it_is_switched_off() {
    let mut lab = Lab::new();
    lab.follow();
    lab.hears(|facts| asking(facts, vec![ask("t", "r1", "npm test")]));
    lab.hears(|facts| talks(facts, Kind::Island(0), "t"));
    // The question was answered there.
    let idle = |facts: &mut Facts| (facts.threads, facts.asks) = (vec![thread("t", "idle")], vec![]);
    assert!(lab.hears(idle).unwrap().chat);
    lab.facts.now += 60_000;
    lab.facts.behaviour.island.on = false;
    assert!(lab.island.goes_back(lab.facts.now));
    let pill = lab.hears(|facts| facts.chat = None).unwrap();
    assert!(!pill.chat && !pill.open && pill.kind == IslandKind::Rest);
    let over = lab.facts.now + BACK_MS;
    assert_eq!(lab.island.due(lab.facts.now), Some(over));
    assert!(lab.after(BACK_MS - 1).is_some());
    assert!(lab.after(1).is_none() && !lab.island.goes_back(over));
    assert!(lab.after(1_000).is_none());
}

/// What is half written there would be gone, and its keys would go on in another program.
#[test]
fn only_the_user_closes_the_chat_on_the_island() {
    let mut lab = Lab::new();
    lab.follow();
    lab.hears(|facts| talks(facts, Kind::Island(0), "t"));
    lab.facts.behaviour.island.on = false;
    assert!(lab.round(true).unwrap().chat, "the switch counts from the closing on");
}

/// Between all of it the chat with the user stands still: from the first act to the last, whoever uses the program.
#[test]
fn while_a_program_is_used_the_way_to_stop_it_stands_above_the_chat() {
    let actor = unimux_mcp::approval::thread_key("t");
    let begins = Pill::Begins { actor: actor.clone(), name: "Claude".into(), key: Some("Ctrl+Alt+Esc") };
    let asks = |id: &str| Pill::Asks { actor: unimux_mcp::approval::thread_key(id), name: "Claude".into() };
    let mut lab = Lab::new();
    lab.follow();
    lab.hears(|facts| talks(facts, Kind::Island(0), "t"));
    let mut line = |control: Option<Pill>| {
        let view = lab.hears(|facts| facts.control = control).unwrap();
        assert!(view.chat, "{view:?}");
        (view.kind, view.title, view.stop.is_some())
    };
    let control = |title: &str, stop| (IslandKind::Control, title.to_string(), stop);
    assert_eq!(line(Some(begins)), control("Claude chce użyć programu", true));
    assert_eq!(line(None), control("Claude chce użyć programu", true), "between two steps nobody says anything");
    assert_eq!(line(Some(asks("t"))), control("Claude pyta o zgodę", false));
    assert_eq!(line(Some(uses("Paint"))), control("Claude używa: „Paint”", true));
    // Another agent: a click on the line shows its question here.
    assert_eq!(line(Some(asks("u"))), control("Claude pyta o zgodę", false));
    let open = Deed::Open(NoticeTarget::Thread { thread_id: "u".into() });
    assert_eq!(lab.act(IslandWord::Open { row: None }), Some(open));
    // It is over: the line stands a moment longer, and does nothing any more.
    lab.facts.control = None;
    assert_eq!(lab.round(true).unwrap().kind, IslandKind::Control);
    assert_eq!(lab.act(IslandWord::Open { row: None }), None);
    assert_eq!(lab.after(HEAD_MS).map(|view| (view.kind, view.chat, view.title)), Some((IslandKind::Rest, true, String::new())));
}

/// It writes, stops, writes again: every stop is an answer, and only the first is told in words.
#[test]
fn an_agent_that_swaps_between_work_and_ready_is_told_once() {
    let mut lab = Lab::new();
    let mut words = Vec::new();
    lab.hears(|facts| facts.threads = vec![thread("t", "working")]);
    for n in 0..5 {
        let at = lab.facts.now;
        lab.hears(|facts| facts.threads = vec![answered("t", at)]);
        lab.island.on_screen([true, false, false], lab.facts.now);
        let view = lab.after(500).unwrap();
        words.push(view.title);
        assert_eq!(view.kind, IslandKind::Ready, "{n}: its sign says it all the same");
        lab.hears(|facts| facts.threads = vec![thread("t", "working")]);
        lab.after(3_000);
    }
    assert_eq!(words, ["Recenzent", "", "", "", ""]);
    // A request is always told.
    lab.hears(|facts| asking(facts, vec![ask("t", "1", "ls")]));
    assert_eq!(lab.after(100).unwrap().title, "Recenzent");
    lab.hears(|facts| (facts.asks, facts.threads) = (vec![], vec![thread("t", "working")]));
    lab.after(AGAIN_MS);
    let at = lab.facts.now;
    lab.hears(|facts| facts.threads = vec![answered("t", at)]);
    assert_eq!(lab.after(100).unwrap().title, "Recenzent", "a minute later it is news again");
}

/// As `isQuiet` of the page: the conversation of a group has the switch of the group alone.
#[test]
fn a_group_is_as_quiet_as_its_own_switch_says() {
    let of_group = |agent: &str| ChatThread { channel_id: Some("g".into()), agent_ref: agent.into(), ..thread("t", "idle") };
    let leads = || std::collections::HashMap::from([("g".to_string(), "user:lead".to_string())]);
    let is = |quiet: &str, thread: &ChatThread| {
        let quiet_agents = [quiet.to_string()].into();
        is_quiet(&Facts { quiet_agents, leads: leads(), ..Facts::default() }, thread)
    };
    let (lead, member) = (of_group("user:lead"), of_group("user:member"));
    assert!(is("channel:g", &lead) && is("channel:g", &member));
    assert!(!is("user:lead", &lead), "its settings show no such switch");
    assert!(is("user:member", &member) && !is("user:lead", &member));
    let alone = ChatThread { channel_id: None, ..lead };
    assert!(is("user:lead", &alone) && !is("channel:g", &alone));
}
