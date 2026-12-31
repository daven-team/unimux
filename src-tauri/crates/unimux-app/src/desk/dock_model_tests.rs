use serde_json::{Value, json};
use unimux_platform::screen::{Monitor, Rect};

use super::super::service::BusyCell;
use super::super::small_chat::OpenChat;
use super::super::store::Edge;
use super::*;

fn agent(agent_ref: &str) -> Agent {
    let is_built_in = agent_ref.starts_with("builtin:");
    let (name, project) = (agent_ref.rsplit(':').next().unwrap(), agent_ref.split(':').nth(1).unwrap());
    let (face, shade) = super::super::faces::built_in(if is_built_in { name } else { "x" });
    Agent {
        agent_ref: agent_ref.into(),
        name: name.into(),
        provider: if is_built_in { name.into() } else { "claude".into() },
        face: face.into(),
        shade: shade.into(),
        is_built_in,
        place: (!is_built_in).then(|| project.to_string()),
        ..Agent::default()
    }
}

/// A chat of an agent the user wrote in at `at`, with what `more` says about it.
fn chat(id: &str, agent_ref: &str, at: i64, more: Value) -> ChatThread {
    let mut thread = json!({
        "id": id, "agentRef": agent_ref, "projectId": "p1", "cwd": "C:/p", "title": id, "titleSource": "auto", "provider": "claude",
        "model": null, "permission": "ask", "status": "idle", "createdAt": at, "updatedAt": at, "unread": 0, "needsYou": false,
        "userWrote": true,
    });
    for (key, value) in more.as_object().unwrap() {
        thread[key] = value.clone();
    }
    serde_json::from_value(thread).unwrap()
}
fn asks(text: &str) -> Value {
    json!({ "status": "needsYou", "needsYou": true, "asks": { "kind": "permission", "text": text } })
}
fn works() -> Value {
    json!({ "status": "working" })
}

/// A dock with a clock, on a free place of a large screen, that the user has seen before.
struct Lab {
    dock: Dock,
    facts: Facts,
    spot: Spotted,
}

const ALL: [&str; 6] = ["builtin:claude", "builtin:codex", "unimux:anna", "unimux:ola", "project:p1:bada", "project:p2:bada"];

impl Lab {
    fn new(threads: Vec<ChatThread>) -> Lab {
        let mut facts = Facts { now: 1_000_000, language: "pl".into(), threads, ..Facts::default() };
        facts.agents = ALL.map(agent).into();
        facts.behaviour.dock_notice_seen = true;
        Lab { dock: Dock::default(), facts, spot: Spotted { covered: false, free: true, shown: true, room: 20 } }
    }
    fn view(&mut self) -> DockView {
        self.dock.view(&self.facts, self.spot).expect("a dock")
    }
    fn none(&mut self) -> bool {
        self.dock.view(&self.facts, self.spot).is_none()
    }
    fn keys(&mut self) -> Vec<String> {
        self.view().seats.into_iter().map(|seat| seat.key).collect()
    }
    fn act(&mut self, word: Value) -> Option<Deed> {
        let word = super::super::view::dock_word(&word.to_string()).expect("a word of the dock");
        self.done(|dock, facts| dock.act(facts, word))
    }
    fn pick(&mut self, row: Option<usize>) -> Option<Deed> {
        self.done(|dock, facts| dock.picked(facts, row))
    }
    /// What the service does with a deed that changes the choices.
    fn done(&mut self, act: impl FnOnce(&mut Dock, &Facts) -> Option<Deed>) -> Option<Deed> {
        let deed = act(&mut self.dock, &self.facts);
        self.take(deed.as_ref());
        deed
    }
    fn take(&mut self, deed: Option<&Deed>) {
        if let Some(Deed::Behave(patch)) = deed {
            let dock = &patch["dock"];
            if let Some(pins) = dock.get("pins") {
                self.facts.behaviour.dock.pins = serde_json::from_value(pins.clone()).unwrap();
            }
            self.facts.behaviour.dock.on &= dock["on"] != false;
            self.facts.behaviour.dock_notice_seen |= patch["dockNoticeSeen"] == true;
        }
    }
    fn hover(&mut self, on: bool) {
        self.act(json!({ "what": "hover", "on": on }));
    }
    fn wait(&mut self, ms: i64) {
        self.facts.now += ms;
    }
    fn set(&mut self, thread: ChatThread) {
        self.facts.threads.retain(|old| old.id != thread.id);
        self.facts.threads.push(thread);
    }
    /// The rows of the menu a word opens.
    fn menu(&mut self, word: Value) -> Vec<String> {
        match self.act(word) {
            Some(Deed::Menu(rows)) => rows.into_iter().map(|row| row.unwrap_or_else(|| "-".into())).collect(),
            other => panic!("{other:?}"),
        }
    }
}

fn thread_of(deed: Option<Deed>) -> String {
    match deed {
        Some(Deed::Open(NoticeTarget::Thread { thread_id }) | Deed::Seat { target: NoticeTarget::Thread { thread_id }, .. }) => {
            thread_id
        }
        other => panic!("{other:?}"),
    }
}

fn seat(key: &str, is_open: bool, target: NoticeTarget) -> Option<Deed> {
    Some(Deed::Seat { key: key.into(), is_open, target })
}

#[test]
fn until_somebody_is_pinned_the_three_used_last_have_a_seat() {
    let threads = ALL[..4].iter().enumerate().map(|(i, who)| chat(who, who, 10 + i as i64, json!({}))).collect();
    let mut lab = Lab::new(threads);
    assert_eq!(lab.keys(), ALL[1..4]);
    let view = lab.view();
    assert!(view.seats.iter().all(|seat| seat.pinned && seat.state == State::Rest && seat.label == seat.name));
    // The order is that of their first chat, so a new message moves nobody.
    lab.set(chat("again", ALL[1], 90, json!({})));
    assert_eq!(lab.keys(), ALL[1..4]);
    // Somebody else is used: the one used longest ago makes room.
    lab.set(chat("back", ALL[0], 95, json!({})));
    assert_eq!(lab.keys(), [ALL[0], ALL[1], ALL[3]]);
}

#[test]
fn without_a_chat_there_is_no_dock() {
    let mut lab = Lab::new(vec![]);
    lab.facts.cells = vec![BusyCell { id: "c".into(), waits: true }];
    assert!(lab.none(), "somebody who only uses terminals never gets it");
    lab.set(chat("old", ALL[0], 1, json!({ "archived": true })));
    assert!(lab.none());
    lab.set(chat("a", ALL[0], 1, json!({})));
    lab.facts.behaviour.dock.on = false;
    assert!(lab.none());
}

#[test]
fn a_built_in_agent_has_a_face_of_ours_and_the_mark_of_its_provider() {
    let mut lab = Lab::new(vec![chat("a", ALL[0], 1, json!({})), chat("b", "unimux:anna", 2, json!({}))]);
    let view = lab.view();
    assert_eq!((view.seats[0].face.face.as_str(), view.seats[0].provider.as_deref()), ("cat", Some("claude")));
    assert_eq!(view.seats[1].provider, None);
}

#[test]
fn who_has_something_to_say_comes_after_the_line_and_goes_after_ten_seconds() {
    let mut lab = Lab::new(vec![chat("a", ALL[0], 1, json!({}))]);
    lab.facts.behaviour.dock.pins = Some(vec![ALL[0].into()]);
    for (state, news) in [
        (State::Working, works()),
        (State::Permission, asks("npm")),
        (State::Failed, json!({ "status": "error", "unseenFailure": "provider" })),
        (State::Done, json!({ "unread": 2 })),
    ] {
        lab.set(chat("b", "unimux:anna", 2, news));
        let view = lab.view();
        assert_eq!((view.seats.len(), view.seats[1].state, view.line()), (2, state, Some(1)), "{state:?}");
        assert_eq!(view.seats[1].count, (state == State::Done).then_some(2));
    }
    lab.set(chat("b", "unimux:anna", 2, json!({})));
    assert_eq!(lab.keys().len(), 2);
    assert_eq!(lab.dock.due(), Some(lab.facts.now + LEAVES_MS));
    lab.wait(LEAVES_MS - 1);
    assert_eq!(lab.keys().len(), 2);
    // News in the meantime: the time starts anew.
    lab.set(chat("b", "unimux:anna", 2, works()));
    lab.view();
    lab.set(chat("b", "unimux:anna", 2, json!({})));
    lab.view();
    lab.wait(LEAVES_MS - 1);
    assert_eq!(lab.keys().len(), 2);
    lab.wait(1);
    assert_eq!((lab.keys(), lab.dock.due()), (vec![ALL[0].to_string()], None));
    // A usage limit passes by itself and brings nobody.
    lab.set(chat("b", "unimux:anna", 2, json!({ "standstill": "limit" })));
    assert_eq!(lab.keys().len(), 1);
}

#[test]
fn nothing_moves_under_the_pointer() {
    let mut lab = Lab::new(vec![chat("a", ALL[0], 1, json!({})), chat("b", ALL[1], 2, works())]);
    lab.facts.behaviour.dock.pins = Some(vec![ALL[0].into()]);
    assert_eq!(lab.keys(), ALL[..2]);
    lab.hover(true);
    lab.set(chat("b", ALL[1], 2, json!({ "unread": 1 })));
    lab.set(chat("c", "unimux:anna", 3, works()));
    lab.facts.cells = vec![BusyCell { id: "c".into(), waits: false }];
    let view = lab.view();
    assert_eq!((view.seats.len(), view.seats[1].state, view.terminals), (2, State::Done, None), "only the mark is another one");
    lab.set(chat("b", ALL[1], 2, json!({})));
    lab.wait(60_000);
    assert_eq!(lab.keys(), ALL[..2], "and nobody goes");
    lab.hover(false);
    let view = lab.view();
    assert_eq!(view.seats.iter().map(|seat| seat.key.as_str()).collect::<Vec<_>>(), [ALL[0], ALL[1], "unimux:anna"]);
    assert!(view.terminals.is_some());
}

#[test]
fn at_most_eight_faces_and_the_rest_is_a_number_with_their_names() {
    let refs: Vec<String> = (0..11).map(|n| format!("unimux:a{n:02}")).collect();
    let mut lab = Lab::new(refs.iter().enumerate().map(|(n, who)| chat(who, who, n as i64, works())).collect());
    lab.facts.agents = refs.iter().map(|who| agent(who)).collect();
    lab.facts.behaviour.dock.pins = Some(refs[..9].to_vec());
    let view = lab.view();
    assert_eq!((view.seats.len(), view.more, view.labels.more.as_deref()), (8, 3, Some("a08, a09, a10")));
    // Who needs the user has a seat before anybody else, at its own place.
    lab.set(chat(&refs[10], &refs[10], 50, asks("x")));
    let view = lab.view();
    assert_eq!((view.seats[7].name.as_str(), view.more), ("a10", 3));
    assert_eq!(lab.menu(json!({ "what": "more" })), ["a07", "a08", "a09"]);
    assert_eq!(thread_of(lab.pick(Some(1))), refs[8]);
    // A small screen: the plus, the number and the terminals count too.
    lab.facts.cells = vec![BusyCell { id: "c".into(), waits: false }];
    lab.spot.room = 6;
    let view = lab.view();
    assert_eq!((view.seats.len(), view.more), (3, 8));
    lab.spot.room = 1;
    assert_eq!(lab.view().seats.len(), 0);
}

#[test]
fn a_click_opens_the_chat_that_matters_most() {
    let who = "unimux:anna";
    let open = |lab: &mut Lab| {
        lab.view();
        thread_of(lab.act(json!({ "what": "open", "key": who })))
    };
    let mut lab = Lab::new(vec![chat("old", who, 1, json!({})), chat("new", who, 9, json!({}))]);
    assert_eq!(open(&mut lab), "new", "the one used last");
    lab.facts.watched = [ThreadId("old".into())].into();
    lab.view();
    lab.facts.watched.clear();
    assert_eq!(open(&mut lab), "old", "the one shown last in this run");
    lab.set(chat("main", who, 3, json!({ "isMain": true })));
    assert_eq!(open(&mut lab), "main", "the main chat, as in the window");
    lab.set(chat("at home", who, 2, json!({ "isMain": true, "projectId": "p2" })));
    lab.facts.agents.iter_mut().find(|agent| agent.agent_ref == who).unwrap().home = Some("p2".into());
    assert_eq!(open(&mut lab), "at home", "the one in the project its file names");
    lab.set(chat("read me", who, 5, json!({ "unread": 1 })));
    lab.set(chat("read me first", who, 6, json!({ "unread": 1 })));
    assert_eq!(open(&mut lab), "read me first", "the newest answer nobody read");
    lab.set(chat("late", who, 8, asks("x")));
    lab.set(chat("early", who, 7, asks("x")));
    assert_eq!(open(&mut lab), "early", "who waits the longest");
    // A copy of itself that nobody wrote to asks through the chat that started it.
    lab.set(chat("copy", who, 2, started_by("new", asks("x"))));
    assert_eq!(open(&mut lab), "copy");
}

/// What a chat says that the chat `by` started and the user never wrote to.
fn started_by(by: &str, mut more: Value) -> Value {
    (more["userWrote"], more["spawn"]) = (json!(false), json!({ "byThreadId": by, "depth": 1, "at": 1 }));
    more
}

#[test]
fn a_chat_that_another_agent_started_is_one_of_its_own_agent() {
    let ola = "unimux:ola";
    let mut lab = Lab::new(vec![chat("a", ALL[0], 1, json!({})), chat("h", ola, 2, started_by("a", asks("x")))]);
    let view = lab.view();
    let seats: Vec<_> = view.seats.iter().map(|seat| (seat.key.as_str(), seat.state, seat.pinned)).collect();
    assert_eq!(seats, [(ALL[0], State::Rest, true), (ola, State::Permission, false)]);
    let click = json!({ "what": "open", "key": ola });
    assert_eq!(thread_of(lab.act(click.clone())), "h");
    lab.set(chat("h", ola, 2, started_by("a", works())));
    assert_eq!(lab.view().seats[1].state, State::Working);
    // The answer was for the agent that asked. It goes, and the chat is there when the user looks for it.
    lab.set(chat("h", ola, 3, started_by("a", json!({ "unread": 1 }))));
    let view = lab.view();
    assert_eq!((view.seats[1].state, view.seats[1].count), (State::Rest, None));
    lab.wait(LEAVES_MS);
    assert_eq!(lab.keys(), [ALL[0]]);
    assert_eq!(thread_of(lab.act(click)), "h");
    // Once the user wrote there it is a letter to them.
    lab.set(chat("h", ola, 4, json!({ "unread": 1, "spawn": { "byThreadId": "a", "depth": 1, "at": 1 } })));
    assert_eq!(lab.view().seats[1].count, Some(1));
}

#[test]
fn a_click_opens_the_last_words_nobody_saw_but_first_the_letter_the_seat_counts() {
    let who = ALL[0];
    let quiet = |id, at| chat(id, who, at, started_by("gone", json!({ "unread": 1 })));
    let mut lab = Lab::new(vec![chat("own", who, 5, json!({})), quiet("answer", 9)]);
    lab.facts.watched = [ThreadId("own".into())].into();
    lab.view();
    lab.facts.watched.clear();
    let click = json!({ "what": "open", "key": who });
    assert_eq!(thread_of(lab.act(click.clone())), "answer");
    lab.set(chat("own", who, 5, json!({ "unread": 1 })));
    assert_eq!((lab.view().seats[0].count, thread_of(lab.act(click.clone()))), (Some(1), "own".into()));
    // An old one stands under a newer chat.
    lab.set(chat("own", who, 10, json!({})));
    assert_eq!(thread_of(lab.act(click)), "own");
}

#[test]
fn chats_of_other_agents_alone_bring_a_dock_only_while_they_have_something_to_say() {
    let who = "unimux:ola";
    let of = |more| chat("h", who, 2, started_by("gone", more));
    let mut lab = Lab::new(vec![of(json!({ "unread": 1 }))]);
    assert!(lab.none() && !has_somebody(&lab.facts));
    lab.set(of(works()));
    assert!(has_somebody(&lab.facts));
    assert_eq!(lab.keys(), [who]);
    lab.set(of(json!({ "unread": 1 })));
    assert_eq!(lab.keys(), [who], "it goes after its last seconds");
    lab.hover(true);
    lab.wait(LEAVES_MS);
    assert_eq!(lab.keys(), [who], "and never under the pointer");
    lab.hover(false);
    assert!(lab.none());
    // Its chat is open beside the dock.
    lab.set(of(works()));
    lab.view();
    lab.set(of(json!({})));
    lab.talks(at("h"));
    lab.wait(2 * LEAVES_MS);
    assert_eq!(lab.keys(), [who]);
    // Whoever takes everybody off keeps the dock for a chat of their own.
    lab.talks(None);
    lab.view();
    lab.wait(LEAVES_MS);
    lab.facts.behaviour.dock.pins = Some(vec![]);
    lab.set(chat("mine", ALL[0], 3, json!({})));
    assert_eq!(lab.keys().len(), 0);
}

#[test]
fn whoever_the_user_writes_to_is_used_whoever_began_the_chat() {
    let talked = |by: Value| chat("h", "unimux:ola", 9, json!({ "spawn": by }));
    let by = json!({ "byThreadId": "a", "depth": 1, "at": 1 });
    let threads = [chat("a", ALL[0], 1, json!({})), talked(by), chat("q", ALL[1], 99, started_by("a", json!({})))];
    assert_eq!(used_last(threads.iter()), [ALL[0], "unimux:ola"]);
    assert_eq!(Lab::new(threads.into()).keys(), [ALL[0], "unimux:ola"]);
}

#[test]
fn a_copy_of_an_agent_stays_with_the_chat_that_started_it() {
    let mut lab = Lab::new(vec![chat("a", ALL[0], 1, json!({})), chat("copy", ALL[0], 9, started_by("a", works()))]);
    let click = json!({ "what": "open", "key": ALL[0] });
    assert_eq!(lab.view().seats[0].state, State::Rest);
    assert_eq!(thread_of(lab.act(click.clone())), "a");
    // Also once that one was put away, until nobody else would tell that it asks.
    lab.set(chat("b", ALL[0], 2, json!({})));
    lab.facts.threads.retain(|thread| thread.id.0 != "a");
    lab.facts.archived.insert("a".into(), ALL[0].into());
    assert_eq!(thread_of(lab.act(click.clone())), "b");
    lab.set(chat("copy", ALL[0], 9, started_by("a", asks("x"))));
    assert_eq!(thread_of(lab.act(click)), "copy");
}

#[test]
fn what_a_machine_started_shows_only_what_nobody_else_would_tell() {
    let run = |more: Value| {
        let mut all = json!({ "userWrote": false, "automation": { "kind": "routine", "routineId": "r", "runId": "x" } });
        more.as_object().unwrap().iter().for_each(|(key, value)| all[key] = value.clone());
        all
    };
    let mut lab = Lab::new(vec![chat("a", ALL[0], 1, json!({})), chat("r", "unimux:ola", 9, run(works()))]);
    assert_eq!(lab.keys(), [ALL[0]]);
    lab.set(chat("r", "unimux:ola", 9, run(asks("x"))));
    let view = lab.view();
    assert_eq!((view.seats.len(), view.seats[1].pinned), (2, false), "and it is none of those the user works with");
}

#[test]
fn an_agent_that_is_gone_has_no_seat_and_no_click() {
    let mut lab = Lab::new(vec![chat("a", ALL[0], 1, json!({})), chat("b", "unimux:anna", 2, works())]);
    lab.facts.behaviour.dock.pins = Some(["unimux:anna", ALL[0], "unimux:gone"].map(String::from).into());
    assert_eq!(lab.keys(), ["unimux:anna", ALL[0]]);
    lab.hover(true);
    lab.facts.agents.retain(|agent| agent.agent_ref != "unimux:anna");
    assert_eq!(lab.keys(), [ALL[0]], "also under the pointer: a click there would lead nowhere");
    lab.menu(json!({ "what": "menu", "key": ALL[0] }));
    lab.pick(Some(2));
    assert_eq!(lab.keys(), Vec::<String>::new());
    assert_eq!(lab.act(json!({ "what": "open", "key": "unimux:anna" })), None);
}

#[test]
fn two_agents_of_one_name_say_where_they_are_from() {
    let mut lab = Lab::new(vec![chat("a", "project:p1:bada", 1, json!({})), chat("b", "project:p2:bada", 2, asks("x"))]);
    let names = |lab: &mut Lab| lab.view().seats.into_iter().map(|seat| seat.label).collect::<Vec<_>>();
    assert_eq!(names(&mut lab), ["bada (p1)", "bada (p2) czeka na Ciebie"]);
    lab.facts.threads.pop();
    assert_eq!(names(&mut lab), ["bada"]);
}

#[test]
fn the_words_of_a_seat_say_its_name_and_its_state() {
    let label = |more: Value, language: &str| {
        let mut lab = Lab::new(vec![chat("a", "unimux:anna", 1, more)]);
        lab.facts.language = language.into();
        lab.view().seats[0].label.clone()
    };
    assert_eq!(label(works(), "pl"), "anna: Pracuje");
    assert_eq!(label(works(), "de"), "anna: Arbeitet");
    assert_eq!(label(json!({ "unread": 3 }), "pl"), "Gotowe: anna");
    assert_eq!(label(asks("npm"), "en"), "anna is waiting for you");
    assert_eq!(label(json!({ "standstill": "cut-off" }), "pl"), "anna czeka na Ciebie");
    let failed = |kind: &str| json!({ "status": "error", "unseenFailure": kind });
    assert_eq!(label(failed("process-exited"), "pl"), "anna: Agent niespodziewanie się zamknął");
    assert_eq!(label(failed("provider"), "de"), "anna: Anbieterfehler");
}

/// A limit says until when, once a time is set, in the words of the list of agents.
#[test]
fn a_limit_says_until_when() {
    let label = |more: Value| Lab::new(vec![chat("a", "unimux:anna", 1, more)]).view().seats[0].label.clone();
    assert_eq!(label(json!({ "standstill": "limit" })), "anna: Osiągnięto limit użycia");
    let (now, later) = (1_000_000, 1_000_000 + 3 * 86_400_000);
    let limited = |at: i64| label(json!({ "standstill": "limit", "resumeAt": at }));
    assert_eq!(limited(now), format!("anna: Limit do {}", locale_time(now as f64, "pl")));
    let day = locale_day(later as f64, "pl");
    assert_eq!(limited(later), format!("anna: Limit do {day}, {}", locale_time(later as f64, "pl")));
}

#[test]
fn a_limit_in_one_chat_hides_nothing_of_the_others() {
    let who = "unimux:anna";
    let limited = || chat("old", who, 1, json!({ "standstill": "limit" }));
    let mut lab = Lab::new(vec![limited(), chat("new", who, 2, json!({ "unread": 2 })), chat("c", ALL[0], 3, json!({}))]);
    for pins in [vec![ALL[0].to_string()], vec![who.to_string()]] {
        lab = Lab::new(lab.facts.threads);
        lab.facts.behaviour.dock.pins = Some(pins);
        let view = lab.view();
        let seat = view.seats.iter().find(|seat| seat.key == who).expect("a seat for an answer nobody read");
        assert_eq!((seat.state, seat.count, seat.label.as_str()), (State::Done, Some(2), "Gotowe: anna"));
    }
    lab.set(chat("new", who, 2, json!({})));
    assert_eq!(lab.view().seats[0].state, State::Limit);
}

#[test]
fn all_terminals_are_one_seat_that_opens_the_one_that_waits_the_longest() {
    let cell = |id: &str, waits| BusyCell { id: id.into(), waits };
    let mut lab = Lab::new(vec![chat("a", ALL[0], 1, json!({}))]);
    assert_eq!(lab.view().terminals, None);
    lab.facts.cells = vec![cell("w", false), cell("late", false)];
    let terminals = lab.view().terminals.unwrap();
    assert_eq!((terminals.waiting, terminals.working, terminals.label.as_str()), (0, 2, "Terminale pracują: 2"));
    lab.facts.cells = vec![cell("w", false), cell("late", false), cell("early", true)];
    lab.view();
    lab.wait(5);
    lab.facts.cells = vec![cell("w", false), cell("late", true), cell("early", true)];
    assert_eq!(lab.view().terminals.unwrap().label, "Terminale czekają na Ciebie: 2");
    assert_eq!(lab.act(json!({ "what": "terminals" })), Some(Deed::Open(NoticeTarget::Cell { cell_id: "early".into() })));
    // All of them end: the seat stands for a moment, and a click there still finds the one that was last.
    lab.facts.cells = vec![cell("late", true)];
    lab.view();
    lab.facts.cells.clear();
    assert!(lab.view().terminals.is_some());
    assert_eq!(lab.dock.due(), Some(lab.facts.now + LEAVES_MS));
    assert_eq!(lab.act(json!({ "what": "terminals" })), Some(Deed::Open(NoticeTarget::Cell { cell_id: "late".into() })));
    lab.wait(LEAVES_MS);
    assert_eq!(lab.view().terminals, None);
}

#[test]
fn a_window_over_it_and_nobody_waiting_leaves_a_handle() {
    let mut lab = Lab::new(vec![chat("a", ALL[0], 1, works())]);
    assert!(!lab.view().tucked);
    (lab.spot.covered, lab.spot.free) = (true, false);
    let view = lab.view();
    assert!(view.tucked && view.leaving && view.peek.is_none());
    assert_eq!(lab.dock.due(), Some(lab.facts.now + SLIDE_MS));
    lab.wait(SLIDE_MS);
    let view = lab.view();
    assert!(view.tucked && !view.leaving);
    // The pointer passes over the handle, and rests on it.
    lab.hover(true);
    assert!(lab.view().tucked);
    assert_eq!(lab.dock.due(), Some(lab.facts.now + REST_MS));
    lab.wait(REST_MS);
    assert!(!lab.view().tucked);
    lab.wait(60_000);
    assert!(!lab.view().tucked);
    lab.hover(false);
    assert!(!lab.view().tucked);
    lab.wait(AWAY_MS - 1);
    assert!(!lab.view().tucked);
    lab.wait(1);
    assert!(lab.view().leaving);
    // On its way the pointer comes back.
    lab.hover(true);
    assert!(!lab.view().tucked);
    lab.hover(false);
    lab.wait(AWAY_MS);
    lab.view();
    lab.wait(SLIDE_MS);
    assert!(lab.view().tucked);
    // The window goes: the dock comes back once its place stays free.
    lab.spot.covered = false;
    assert!(lab.view().tucked);
    lab.spot.free = true;
    assert!(!lab.view().tucked);
}

#[test]
fn behind_a_window_who_waits_the_longest_looks_out_until_it_is_answered() {
    let mut lab = Lab::new(vec![chat("a", ALL[0], 1, works()), chat("b", ALL[1], 2, json!({}))]);
    (lab.spot.covered, lab.spot.free) = (true, false);
    lab.view();
    lab.wait(SLIDE_MS);
    assert_eq!(lab.view().peek, None);
    lab.set(chat("b", ALL[1], 9, asks("npm")));
    let view = lab.view();
    assert_eq!((view.peek.as_deref(), view.leaving), (Some(ALL[1]), false));
    assert_eq!(view.seats.iter().find(|seat| seat.key == ALL[1]).unwrap().label, "codex czeka na Ciebie");
    lab.set(chat("c", "unimux:anna", 5, asks("npm")));
    lab.set(chat("d", "unimux:anna", 8, asks("npm")));
    let view = lab.view();
    assert_eq!(view.peek.as_deref(), Some("unimux:anna"));
    assert_eq!(view.seats.iter().find(|seat| seat.key == "unimux:anna").unwrap().label, "anna czeka na Ciebie, +1");
    lab.wait(3_600_000);
    assert!(lab.view().peek.is_some(), "it stays");
    // A pointer that rests on it brings the whole dock, and the words under the pointer stay.
    lab.hover(true);
    lab.wait(REST_MS);
    let view = lab.view();
    assert_eq!((view.tucked, view.peek.is_none()), (false, true));
    assert_eq!(view.seats.iter().find(|seat| seat.key == "unimux:anna").unwrap().label, "anna czeka na Ciebie, +1");
    lab.hover(false);
    lab.wait(AWAY_MS);
    assert!(lab.view().leaving);
    lab.wait(SLIDE_MS);
    // The user has the chat in front of them: it does not call for them over it.
    lab.facts.watched = ["b", "c", "d"].map(|id| ThreadId(id.into())).into();
    assert_eq!(lab.view().peek, None);
    lab.facts.watched.clear();
    for (id, who) in [("b", ALL[1]), ("c", "unimux:anna"), ("d", "unimux:anna")] {
        assert!(lab.view().peek.is_some());
        lab.set(chat(id, who, 10, works()));
    }
    assert_eq!(lab.view().peek, None);
}

/// A terminal that asks calls like an agent that does: the grey handle means that nobody needs the user.
#[test]
fn behind_a_window_a_waiting_terminal_looks_out_too() {
    let mut lab = Lab::new(vec![chat("a", ALL[0], 1, json!({}))]);
    (lab.spot.covered, lab.spot.free) = (true, false);
    lab.facts.cells = vec![BusyCell { id: "w".into(), waits: false }];
    lab.view();
    lab.wait(SLIDE_MS);
    assert_eq!(lab.view().peek, None, "one that works does not");
    lab.facts.cells = vec![BusyCell { id: "w".into(), waits: true }];
    let view = lab.view();
    assert_eq!(
        (view.peek.as_deref(), view.terminals.unwrap().label.as_str()),
        (Some(TERMINALS), "Terminale czekają na Ciebie: 1")
    );
    // Who has waited longer is the one that looks out, and counts the other.
    lab.set(chat("a", ALL[0], lab.facts.now - 5_000, asks("npm")));
    let view = lab.view();
    assert_eq!((view.peek.as_deref(), view.seats[0].label.as_str()), (Some(ALL[0]), "claude czeka na Ciebie, +1"));
    lab.set(chat("a", ALL[0], lab.facts.now + 5_000, asks("npm")));
    let view = lab.view();
    assert_eq!(view.terminals.unwrap().label, "Terminale czekają na Ciebie: 1, +1");
    lab.facts.cells.clear();
    lab.set(chat("a", ALL[0], 1, json!({})));
    assert_eq!(lab.view().peek, None);
}

#[test]
fn switched_on_it_stays_out_for_a_moment_over_the_window_that_covers_it() {
    let mut lab = Lab::new(vec![chat("a", ALL[0], 1, json!({}))]);
    (lab.spot.covered, lab.spot.free, lab.facts.is_in_front) = (true, false, true);
    lab.facts.behaviour.dock.on = false;
    assert!(lab.none());
    lab.facts.behaviour.dock.on = true;
    // Its window is only being built: the time counts from when it is there.
    lab.spot.shown = false;
    assert!(!lab.view().tucked);
    lab.wait(9_000);
    lab.spot.shown = true;
    assert!(!lab.view().tucked);
    assert_eq!(lab.dock.due(), Some(lab.facts.now + ASKED_MS));
    lab.wait(ASKED_MS - 1);
    assert!(!lab.view().tucked);
    lab.wait(1);
    assert!(lab.view().leaving, "then it slides to the handle, so the user sees where it went");
    // The same for one that was on and only not there yet.
    let mut lab = Lab::new(vec![chat("a", ALL[0], 1, json!({}))]);
    (lab.spot.covered, lab.spot.free, lab.spot.shown) = (true, false, false);
    assert!(lab.view().tucked, "a start with the switch on begins behind the window");
    lab.dock.ask();
    lab.view();
    lab.spot.shown = true;
    assert!(!lab.view().tucked);
    // Who looks for it before its first time gets it now, with the line that says what it is.
    let mut lab = Lab::new(vec![chat("a", ALL[0], 1, json!({}))]);
    (lab.facts.behaviour.dock_notice_seen, lab.facts.is_in_front, lab.spot.shown) = (false, true, false);
    lab.dock.ask();
    assert!(lab.view().note.is_some() && lab.dock.take_deeds().is_empty());
    lab.spot.shown = true;
    assert!(lab.view().note.is_some());
    assert_eq!(lab.dock.take_deeds(), [Deed::Behave(json!({ "dockNoticeSeen": true }))]);
}

/// The page died, the browser ended or the computer slept while the user pulled the dock or its menu was about to open.
#[test]
fn a_new_window_begins_without_the_pull_and_the_menu_of_the_old_one() {
    for word in [json!({ "what": "drag" }), json!({ "what": "menu" })] {
        let mut lab = Lab::new(vec![chat("a", ALL[0], 1, json!({}))]);
        lab.facts.behaviour.dock.pins = Some(vec![ALL[0].into()]);
        lab.view();
        lab.act(word.clone());
        lab.spot.shown = false;
        lab.view();
        (lab.spot.shown, lab.spot.covered, lab.spot.free) = (true, true, false);
        lab.set(chat("b", ALL[1], 2, asks("npm")));
        lab.view();
        lab.wait(SLIDE_MS);
        let view = lab.view();
        assert_eq!((view.tucked, view.seats.len(), view.peek.as_deref()), (true, 2, Some(ALL[1])), "{word}");
    }
}

#[test]
fn the_first_time_it_says_that_it_is_there() {
    let mut lab = Lab::new(vec![chat("a", ALL[0], 1, json!({}))]);
    (lab.facts.behaviour.dock_notice_seen, lab.facts.is_in_front, lab.spot.shown) = (false, true, false);
    // Its window is only being built, and the program over there covers the place.
    (lab.spot.covered, lab.spot.free) = (true, false);
    let view = lab.view();
    assert!(!view.tucked && lab.dock.take_deeds().is_empty());
    assert_eq!(view.note.unwrap().text, "Twoi agenci są też tutaj");
    lab.wait(9_000);
    lab.spot.shown = true;
    assert!(lab.view().note.is_some());
    let deeds = lab.dock.take_deeds();
    assert_eq!(deeds, [Deed::Behave(json!({ "dockNoticeSeen": true }))]);
    lab.take(deeds.first());
    assert_eq!(lab.dock.due(), Some(lab.facts.now + FIRST_MS));
    lab.facts.is_in_front = true;
    lab.wait(FIRST_MS - 1);
    let view = lab.view();
    assert!(!view.tucked && view.note.is_some());
    lab.wait(1);
    let view = lab.view();
    assert!(view.tucked && view.note.is_none(), "then it goes behind the window like any other time");
    // The next start shows it at once.
    let facts = lab.facts.clone();
    let mut next = Lab { dock: Dock::default(), facts, spot: Spotted { shown: false, ..lab.spot } };
    assert!(next.view().note.is_none());
}

#[test]
fn hidden_it_says_once_where_it_is_and_is_gone() {
    let mut lab = Lab::new(vec![chat("a", ALL[0], 1, json!({}))]);
    lab.view();
    assert_eq!(lab.menu(json!({ "what": "menu" })), HIDES);
    let off = json!({ "dock": { "on": false, "hiddenUntil": null }, "dockNoticeSeen": true });
    assert_eq!(lab.pick(Some(2)), Some(Deed::Behave(off)));
    let view = lab.view();
    let note = view.note.unwrap();
    assert!(note.alone && note.hide.is_none() && view.seats.is_empty());
    assert!(lab.dock.says_goodbye(lab.facts.now));
    lab.wait(GOODBYE_MS);
    assert!(lab.none() && !lab.dock.says_goodbye(lab.facts.now));
    // Switched on again in the menu of the window it is there at once.
    lab.act(json!({ "what": "hide" }));
    lab.facts.behaviour.dock.on = true;
    assert!(lab.view().note.is_none());
}

#[test]
fn hidden_for_an_hour_it_comes_back_by_itself() {
    let mut lab = Lab::new(vec![chat("a", ALL[0], 1, json!({}))]);
    lab.view();
    lab.menu(json!({ "what": "menu" }));
    let Some(Deed::Behave(patch)) = lab.pick(Some(0)) else { panic!("no deed") };
    let until = patch["dock"]["hiddenUntil"].as_i64().unwrap();
    assert_eq!(until - lab.facts.now, 3_600_000);
    lab.facts.behaviour.dock.hidden_until = until;
    let note = lab.view().note.unwrap();
    assert!(note.alone && note.text.starts_with("Dok jest ukryty."), "{}", note.text);
    lab.wait(GOODBYE_MS);
    assert!(lab.none());
    assert_eq!(lab.dock.due(), Some(until), "one time to wake up, and nothing before");
    lab.wait(until - lab.facts.now);
    assert!(lab.view().note.is_none());
}

/// The rows at the end of every menu.
const HIDES: [&str; 5] = ["Ukryj na godzinę", "Ukryj do jutra", "Wyłącz dok", "-", "Ustawienia"];

#[test]
fn the_menu_of_a_face_pins_opens_and_hides() {
    let mut lab = Lab::new(vec![chat("a", ALL[0], 1, json!({})), chat("b", ALL[1], 2, works())]);
    lab.facts.behaviour.dock.pins = Some(vec![ALL[0].into()]);
    lab.view();
    let menu = json!({ "what": "menu", "key": ALL[1] });
    assert_eq!(
        lab.menu(menu.clone()),
        ["Otwórz w głównym oknie", "Nowy czat", "Przypnij", "-"].into_iter().chain(HIDES).collect::<Vec<_>>()
    );
    assert_eq!(lab.pick(Some(0)), Some(Deed::Main(NoticeTarget::Thread { thread_id: "b".into() })));
    lab.act(menu.clone());
    let new = NoticeTarget::NewChat { agent_ref: Some(ALL[1].into()), project_id: Some("p1".into()) };
    assert_eq!(lab.pick(Some(1)), Some(Deed::Open(new)));
    lab.act(menu.clone());
    lab.pick(Some(2));
    assert!(lab.view().seats.iter().all(|seat| seat.pinned));
    assert_eq!(lab.menu(menu.clone())[2], "Usuń z doku");
    assert_eq!(lab.pick(None), None);
    // The first change of somebody who never pinned keeps the others that are there.
    lab.facts.behaviour.dock.pins = None;
    lab.wait(AWAY_MS);
    lab.view();
    lab.act(json!({ "what": "menu", "key": ALL[0] }));
    lab.pick(Some(2));
    assert_eq!(lab.facts.behaviour.dock.pins, Some(vec![ALL[1].into()]));
    assert_eq!(lab.menu(json!({ "what": "menu", "key": "nobody" })), HIDES);
    assert_eq!(lab.pick(Some(4)), Some(Deed::Main(NoticeTarget::Settings { row: "dock".into() })));
}

/// The one who works, fails or shows a number is the one that somebody wants to be rid of.
#[test]
fn an_agent_taken_off_stays_away_until_it_says_something_new() {
    for (news, next) in [
        (works(), json!({ "unread": 1 })),
        (json!({ "unread": 2 }), json!({ "unread": 3 })),
        (json!({ "status": "error", "unseenFailure": "provider" }), works()),
        (asks("npm"), json!({ "status": "needsYou", "needsYou": true, "updatedAt": 9 })),
    ] {
        let mut lab = Lab::new(vec![chat("a", ALL[0], 1, json!({})), chat("b", ALL[1], 2, news.clone())]);
        assert_eq!(lab.keys(), ALL[..2]);
        lab.hover(true);
        lab.act(json!({ "what": "menu", "key": ALL[1] }));
        lab.pick(Some(2));
        assert_eq!(lab.keys(), [ALL[0]], "{news}");
        lab.hover(false);
        lab.wait(60_000);
        assert_eq!(lab.keys(), [ALL[0]], "{news} a minute later");
        (lab.spot.covered, lab.spot.free) = (true, false);
        lab.view();
        lab.wait(SLIDE_MS);
        assert_eq!(lab.view().peek, None, "{news}: nor does it look out");
        lab.set(chat("b", ALL[1], 2, next.clone()));
        assert_eq!(lab.keys(), ALL[..2], "{next}");
    }
    // The same work once more, after a rest, is new too.
    let mut lab = Lab::new(vec![chat("a", ALL[0], 1, json!({})), chat("b", ALL[1], 2, works())]);
    lab.view();
    lab.act(json!({ "what": "menu", "key": ALL[1] }));
    lab.pick(Some(2));
    lab.set(chat("b", ALL[1], 2, json!({})));
    assert_eq!(lab.keys(), [ALL[0]]);
    lab.set(chat("b", ALL[1], 2, works()));
    assert_eq!(lab.keys(), ALL[..2]);
}

/// Its file is on another branch, or is just being written.
#[test]
fn a_pin_waits_for_an_agent_that_is_away_for_a_moment() {
    let bada = "project:p1:bada";
    let mut lab = Lab::new(vec![]);
    lab.facts.behaviour.dock.pins = Some([bada, ALL[0], ALL[1]].map(String::from).into());
    lab.view();
    let agents = std::mem::take(&mut lab.facts.agents);
    lab.facts.agents = agents.iter().filter(|agent| agent.agent_ref != bada).cloned().collect();
    assert_eq!(lab.keys(), ALL[..2]);
    lab.act(json!({ "what": "move", "key": ALL[0], "to": 1 }));
    assert_eq!(lab.keys(), [ALL[1], ALL[0]]);
    lab.act(json!({ "what": "menu", "key": ALL[0] }));
    lab.pick(Some(2));
    lab.facts.agents = agents;
    assert_eq!(lab.keys(), [bada, ALL[1]]);
}

/// The chats of a pinned agent were put away, and another project is open.
#[test]
fn a_new_chat_with_an_agent_of_a_project_is_in_that_project() {
    let who = "project:p2:bada";
    let mut lab = Lab::new(vec![]);
    lab.facts.behaviour.dock.pins = Some(vec![who.into()]);
    lab.view();
    let new = NoticeTarget::NewChat { agent_ref: Some(who.into()), project_id: Some("p2".into()) };
    assert_eq!(lab.act(json!({ "what": "open", "key": who })), seat(who, false, new.clone()));
    lab.act(json!({ "what": "menu", "key": who }));
    assert_eq!(lab.pick(Some(0)), Some(Deed::Main(new.clone())));
    lab.act(json!({ "what": "menu", "key": who }));
    assert_eq!(lab.pick(Some(1)), Some(Deed::Open(new)));
}

#[test]
fn a_dragged_face_keeps_its_new_place_under_the_pointer() {
    let mut lab = Lab::new(ALL[..4].iter().map(|who| chat(who, who, 1, json!({}))).collect());
    lab.facts.behaviour.dock.pins = Some(ALL[..4].iter().map(|who| who.to_string()).collect());
    lab.view();
    lab.hover(true);
    lab.act(json!({ "what": "move", "key": ALL[0], "to": 2 }));
    assert_eq!(lab.keys(), [ALL[1], ALL[2], ALL[0], ALL[3]]);
    lab.act(json!({ "what": "move", "key": ALL[3], "to": 0 }));
    assert_eq!(lab.keys(), [ALL[3], ALL[1], ALL[2], ALL[0]]);
    lab.act(json!({ "what": "move", "key": ALL[3], "to": 9 }));
    assert_eq!(lab.keys(), [ALL[1], ALL[2], ALL[0], ALL[3]]);
    assert_eq!(lab.act(json!({ "what": "move", "key": "project:p1:bada", "to": 0 })), None);
}

#[test]
fn the_free_part_pulls_the_dock_and_where_it_is_let_go_it_stays() {
    let mut lab = Lab::new(vec![chat("a", ALL[0], 1, json!({}))]);
    let bounds = Rect::new(0.0, 0.0, 1000.0, 800.0);
    let screens = [Monitor { name: "A".into(), bounds, work_area: bounds, scale: 1.0, primary: true }];
    let chosen = lab.facts.behaviour.dock.clone();
    lab.dock.dragged(&screens, (10.0, 0.0), 0.5, (200.0, 200.0), &chosen);
    assert_eq!(lab.dock.choice(&chosen), chosen, "nobody pulls");
    assert_eq!(lab.act(json!({ "what": "drag" })), Some(Deed::Drag));
    lab.dock.dragged(&screens, (10.0, 400.0), 0.5, (200.0, 200.0), &chosen);
    assert_eq!((lab.dock.choice(&chosen).edge, lab.dock.choice(&chosen).offset), (Edge::Left, 0.5));
    let patch = json!({ "dock": { "screen": null, "edge": "left", "offset": 0.5 } });
    assert_eq!(lab.dock.dropped(), Some(Deed::Behave(patch)));
    assert_eq!((lab.dock.dropped(), lab.dock.choice(&chosen)), (None, chosen));
}

#[test]
fn the_plus_asks_with_whom_and_pins_nobody() {
    let mut lab = Lab::new(vec![chat("a", ALL[0], 1, json!({}))]);
    let deed = lab.act(json!({ "what": "new" }));
    assert_eq!(deed, seat("new", false, NoticeTarget::NewChat { agent_ref: None, project_id: None }));
    // A pinned agent without a chat gets its first one.
    lab.facts.behaviour.dock.pins = Some(vec!["unimux:anna".into()]);
    assert_eq!(lab.keys(), ["unimux:anna"]);
    let deed = lab.act(json!({ "what": "open", "key": "unimux:anna" }));
    let new = NoticeTarget::NewChat { agent_ref: Some("unimux:anna".into()), project_id: None };
    assert_eq!(deed, seat("unimux:anna", false, new));
}

// ── the chat that is open in it ──────────────────────────────────────────────

impl Lab {
    fn talks(&mut self, target: Option<NoticeTarget>) {
        self.facts.chat = target.map(|target| OpenChat { host: Kind::Dock, target, asked: 1, is_quick: false, low: None });
    }
}
fn at(thread: &str) -> Option<NoticeTarget> {
    Some(NoticeTarget::Thread { thread_id: thread.into() })
}

#[test]
fn the_seat_of_the_open_chat_is_marked_and_a_click_on_it_says_so() {
    let (copy, other) = (started_by("a", asks("x")), started_by("a", json!({})));
    let chats = [("a", ALL[0], json!({})), ("b", ALL[1], json!({})), ("copy", ALL[0], copy), ("h", ALL[2], other)];
    let mut lab = Lab::new(chats.into_iter().zip(1..).map(|((id, who, more), at)| chat(id, who, at, more)).collect());
    let view = lab.view();
    assert_eq!((view.open, view.labels.open), (None, None));
    let new = |agent: Option<&str>| Some(NoticeTarget::NewChat { agent_ref: agent.map(String::from), project_id: None });
    // The chat that another agent started lies under its own agent.
    for (target, key) in
        [(at("b"), ALL[1]), (at("copy"), ALL[0]), (at("h"), ALL[2]), (new(Some(ALL[1])), ALL[1]), (new(None), "new")]
    {
        lab.talks(target);
        let view = lab.view();
        assert_eq!((view.open.as_deref(), view.labels.open.as_deref()), (Some(key), Some("Czat jest otwarty")));
        for word in [json!({ "what": "open", "key": ALL[0] }), json!({ "what": "open", "key": ALL[1] }), json!({ "what": "new" })]
        {
            let Some(Deed::Seat { key: clicked, is_open, .. }) = lab.act(word) else { panic!() };
            assert_eq!(is_open, clicked == key, "{clicked} while {key}");
        }
    }
    // In the island it is no matter of the dock.
    lab.facts.chat = Some(OpenChat { host: Kind::Island(0), target: at("b").unwrap(), asked: 1, is_quick: false, low: None });
    assert_eq!(lab.view().open, None);
}

/// The mark on the face is about the other chat: a click shows that one, and closes nothing.
#[test]
fn a_click_on_the_face_of_the_open_chat_shows_another_one_that_calls() {
    for news in [asks("npm test"), json!({ "unread": 1 }), json!({ "unseenFailure": "provider", "status": "error" })] {
        let mut lab = Lab::new(vec![chat("a", ALL[0], 5, json!({})), chat("b", ALL[0], 2, news.clone())]);
        lab.talks(at("a"));
        lab.view();
        let click = json!({ "what": "open", "key": ALL[0] });
        assert_eq!(lab.act(click.clone()), seat(ALL[0], false, at("b").unwrap()), "{news}");
        // That one is open now: the next click closes it, whatever it still says.
        lab.talks(at("b"));
        lab.view();
        assert_eq!(lab.act(click.clone()), seat(ALL[0], true, at("b").unwrap()), "{news}");
        // Nobody calls: the open one closes, also when the agent has another one that is newer.
        lab.set(chat("b", ALL[0], 9, json!({})));
        lab.dock.shown.clear();
        lab.talks(at("a"));
        lab.view();
        assert_eq!(lab.act(click), seat(ALL[0], true, at("b").unwrap()));
    }
}

#[test]
fn whoever_the_user_talks_to_has_a_seat_as_long_as_the_chat_is_open() {
    let mut lab = Lab::new(vec![chat("a", ALL[0], 1, json!({})), chat("b", ALL[1], 2, json!({}))]);
    lab.facts.behaviour.dock.pins = Some(vec![ALL[0].into()]);
    assert_eq!(lab.keys(), [ALL[0]]);
    lab.talks(at("b"));
    assert_eq!(lab.keys(), ALL[..2]);
    lab.wait(60_000);
    assert_eq!(lab.keys(), ALL[..2]);
    // Also on a crowded one.
    lab.spot.room = 3;
    lab.set(chat("c", ALL[2], 3, works()));
    assert_eq!(lab.keys(), [ALL[1]]);
    lab.spot.room = 20;
    lab.set(chat("c", ALL[2], 3, json!({})));
    lab.talks(None);
    assert!(lab.keys().contains(&ALL[1].to_string()), "a moment longer, like every visitor");
    lab.wait(LEAVES_MS);
    assert_eq!(lab.keys(), [ALL[0]]);
}

#[test]
fn over_a_window_it_stays_out_as_long_as_its_chat() {
    let mut lab = Lab::new(vec![chat("a", ALL[0], 1, json!({}))]);
    lab.view();
    lab.talks(at("a"));
    lab.view();
    (lab.spot.covered, lab.spot.free) = (true, false);
    lab.wait(60_000);
    assert!(!lab.view().tucked);
    lab.talks(None);
    assert!(!lab.view().tucked);
    lab.wait(AWAY_MS - 1);
    assert!(!lab.view().tucked, "it does not run away at once");
    lab.wait(1);
    assert!(lab.view().leaving);
}

/// The line lay over the chats: whoever uses the dock knows that it is there.
#[test]
fn the_first_line_goes_when_the_dock_is_used_and_never_stands_for_long() {
    let first = || {
        let mut lab = Lab::new(vec![chat("a", ALL[0], 1, json!({}))]);
        lab.facts.behaviour.dock_notice_seen = false;
        assert!(lab.view().note.is_some());
        lab.take(Some(&Deed::Behave(json!({ "dockNoticeSeen": true }))));
        lab.hover(true);
        assert!(lab.view().note.is_some(), "a pointer that only comes by is no use");
        lab
    };
    let mut lab = first();
    lab.talks(at("a"));
    assert!(lab.view().note.is_none(), "a chat, with the pointer still there");
    lab.talks(None);
    assert!(lab.view().note.is_none(), "it does not come back");
    for word in
        [json!({ "what": "open", "key": ALL[0] }), json!({ "what": "new" }), json!({ "what": "menu" }), json!({ "what": "drag" })]
    {
        let mut lab = first();
        lab.act(word.clone());
        assert!(lab.view().note.is_none(), "{word}");
    }
    let mut lab = first();
    lab.wait(FIRST_MS);
    assert!(lab.view().note.is_some(), "somebody reads it");
    for _ in 0..20 {
        lab.wait(500);
        lab.view();
    }
    assert!(lab.view().note.is_none(), "a pointer that was left there keeps nothing");
    lab.hover(false);
    lab.wait(60_000);
    lab.hover(true);
    assert!(lab.view().note.is_none(), "and none brings it back");
}
