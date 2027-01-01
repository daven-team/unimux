//! Two followers at once, with cells, chats and their helpers. What a turn of the user is worth to the control is in
//! `control/tests.rs`.

use std::path::Path;

use serde_json::{Value, json};
use unimux_agents::hooks::payload::parse_codex_notify;
use unimux_chat::TurnStatus;
use unimux_chat::testing::{FakeDeps, ScriptedFactory};
use unimux_core::dev_overrides::DevOverrides;

use super::*;
use crate::chat_wiring::tests::{TestContext, test_context_with};

/// Keeps its own stops, like the control does, and writes down what it hears.
#[derive(Default)]
struct Notes {
    nos: Mutex<u64>,
    /// Who is stopped, and by which no.
    stopped: Mutex<HashMap<String, u64>>,
    heard: Mutex<Vec<String>>,
}

impl Notes {
    fn hears(&self, what: String) {
        self.heard.lock().push(what);
    }
    fn takes(&self) -> Vec<String> {
        std::mem::take(&mut self.heard.lock())
    }
}

impl Follower for Notes {
    fn nos(&self) -> u64 {
        *self.nos.lock()
    }
    fn is_stopped(&self, actor: &str) -> bool {
        self.stopped.lock().contains_key(actor)
    }
    fn stands_on(&self, actor: &str, chain: Vec<String>) {
        self.hears(format!("{actor} stands on {}", chain.join(", ")));
    }
    fn turn_began(&self, actor: &str, written: u64) {
        self.stopped.lock().retain(|stopped, at| stopped != actor || *at > written);
        self.hears(format!("{actor} began {written}"));
    }
    fn withdraw(&self, actor: &str) {
        self.hears(format!("{actor} withdrawn"));
    }
    fn turn_ended(&self, actor: &str) {
        self.hears(format!("{actor} ended"));
    }
    fn stop_actor(&self, actor: &str) {
        *self.nos.lock() += 1;
        self.stopped.lock().insert(actor.into(), self.nos());
    }
    fn stop_chat(&self, actor: &str) {
        self.stop_actor(actor);
    }
    fn closed(&self, actor: &str) {
        self.hears(format!("{actor} closed"));
    }
}

fn lab() -> (TestContext, Arc<Attended>, [Arc<Notes>; 2]) {
    let state = json!({ "version": 1, "settings": {}, "profiles": [], "projects": [{ "id": "p", "name": "P", "path": "C:/p",
        "tabs": [{ "id": "g", "name": "G", "cells": [{ "id": "a", "name": "A", "profileId": "claude" },
            { "id": "gone", "name": "B", "profileId": "claude" }, { "id": "again", "name": "C", "profileId": "claude" },
            { "id": "lost", "name": "D", "profileId": "claude" }] }] }] });
    // Nothing of what follows it is switched on.
    let ctx = test_context_with(DevOverrides::default(), state);
    let attended = start(&ctx);
    let notes = [Arc::<Notes>::default(), Arc::<Notes>::default()];
    for one in &notes {
        let follower: Weak<dyn Follower> = Arc::<Notes>::downgrade(one);
        attended.follow(follower);
    }
    (ctx, attended, notes)
}

#[tokio::test]
async fn there_is_one_whatever_is_switched_on() {
    let (ctx, attended, _notes) = lab();
    assert!(Arc::ptr_eq(&start(&ctx), &attended) && Arc::ptr_eq(&of(&ctx).unwrap(), &attended));
}

/// What the user stopped in one is not stopped in the other, and a word of theirs takes back only what came before it.
#[tokio::test]
async fn each_follower_has_its_own_stops() {
    let (_ctx, attended, [one, other]) = lab();
    let (turns, chat, actor) = (Turns(Arc::downgrade(&attended)), ThreadId("t".into()), thread_key("t"));
    other.stop_actor("somebody else");
    turns.user_wrote(&chat);
    one.stop_actor(&actor);
    assert!(one.is_stopped(&actor) && !other.is_stopped(&actor));
    turns.turn_started(&chat, TurnOrigin::Queue, "it waited");
    assert!(one.is_stopped(&actor), "written before the stop");
    assert!(one.takes().contains(&format!("{actor} began 0")) && other.takes().contains(&format!("{actor} began 1")));
    turns.user_wrote(&chat);
    turns.message_joined(&chat, "go on");
    assert!(!one.is_stopped(&actor));
}

#[tokio::test]
async fn a_turn_that_is_over_is_over_for_all() {
    let (_ctx, attended, [one, other]) = lab();
    assert_eq!(attended.stand(&*one, "a"), Err(Watched::NoTurn));
    assert_eq!(attended.stand(&*one, "nobody"), Err(Watched::No));
    attended.entered("a", true);
    let basis = attended.stand(&*one, "a").unwrap();
    assert!(attended.runs(&basis));
    for notes in [&one, &other] {
        assert_eq!(notes.takes(), ["a began 0", "a stands on a"]);
    }
    attended.entered("a", false);
    assert!(!attended.runs(&basis));
    assert_eq!(attended.stand(&*other, "a"), Err(Watched::No), "unimux wrote it");
    for notes in [&one, &other] {
        assert_eq!(notes.takes(), ["a withdrawn"]);
    }
}

// ── the turns of a cell ──────────────────────────────────────────────────────

fn hook(event: &str) -> HookSignal {
    HookSignal::Hook { cell: "a".into(), event: event.into(), info: None }
}

fn codex() -> HookSignal {
    let notice = parse_codex_notify(&json!({ "type": "agent-turn-complete" }).to_string()).unwrap();
    HookSignal::Codex { cell: "a".into(), notice }
}

/// The user writes to the cell, and its CLI says that it got it.
fn prompts(attended: &Attended) {
    attended.entered("a", true);
    attended.hears(&hook("prompt"));
}

/// A CLI that tells its turns: only a prompt right after the Enter of the user is theirs, and it ends when the CLI says so, or
/// when the next one begins.
#[tokio::test]
async fn a_turn_of_a_cell_is_the_users_from_their_prompt_to_its_end() {
    let (_ctx, attended, [one, _]) = lab();
    let stands = || attended.stand(&*one, "a");
    // A prompt that unimux gave the CLI, at its start or later.
    attended.hears(&hook("prompt"));
    assert_eq!(stands(), Err(Watched::No));
    attended.hears(&hook("stop"));
    attended.entered("a", true);
    attended.entered("a", false);
    attended.hears(&hook("prompt"));
    assert_eq!(stands(), Err(Watched::No));
    // What goes on in the background after a turn has nobody who watches it either.
    for end in ["stop", "stopbg", "fail"] {
        prompts(&attended);
        let basis = stands().unwrap();
        one.takes();
        attended.hears(&hook(end));
        assert!(!attended.runs(&basis) && one.takes().contains(&"a withdrawn".to_string()), "{end}");
        assert_eq!(stands(), Err(Watched::NoTurn), "{end}");
    }
    // Broken off with Esc, which nobody tells: the next prompt says that the turn before is over.
    prompts(&attended);
    let basis = stands().unwrap();
    one.takes();
    prompts(&attended);
    assert!(!attended.runs(&basis) && one.takes().contains(&"a withdrawn".to_string()));
    // Codex tells only the end, other CLIs nothing: there the Enter of the user is the beginning.
    attended.hears(&HookSignal::CliExit { cell: "a".into(), code: Some(0) });
    attended.entered("a", true);
    assert!(stands().is_ok());
    attended.hears(&codex());
    assert_eq!(stands(), Err(Watched::NoTurn));
}

/// Its process is killed or started again, and no CLI says a word of that: the turn is gone.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_cell_whose_process_is_gone_has_no_turn() {
    let (ctx, attended, [one, _]) = lab();
    let app: Arc<AppContext> = Arc::clone(&ctx);
    for cell in ["gone", "again", "lost"] {
        ctx.cells.set_alive(cell, true);
        attended.entered(cell, true);
        let basis = attended.stand(&*one, cell).unwrap();
        one.takes();
        match cell {
            "gone" => crate::commands::pty::kill_cells_and_wait(&app, &[cell.to_string()]).await,
            // One that takes the place of the process that runs.
            "again" => crate::commands::pty::host().spawning(cell),
            _ => crate::commands::pty::host().spawn_refused(&app, cell),
        }
        assert!(!attended.runs(&basis) && one.takes().contains(&format!("{cell} withdrawn")), "{cell}");
        assert_eq!(attended.stand(&*one, cell), Err(Watched::NoTurn), "{cell}");
        // The next process begins with a prompt of unimux.
        ctx.cells.cli_starts(cell, true, true);
        ctx.cells.set_alive(cell, true);
        assert_eq!(attended.stand(&*one, cell), Err(Watched::No), "{cell}");
    }
}

/// A stop stays until the user writes to the agent, whatever else happens in the cell. An Enter that no prompt follows is no
/// word to it: they answered a question of the CLI, or picked something in a menu.
#[tokio::test]
async fn only_the_user_takes_a_stop_back() {
    let (_ctx, attended, [one, _]) = lab();
    attended.broken_off("a");
    assert!(!one.is_stopped("a"), "there was nothing to break off");
    prompts(&attended);
    // Written before the stop, and read after it.
    attended.entered("a", true);
    attended.broken_off("a");
    assert!(one.is_stopped("a"), "the key does what the stop of a chat does");
    for signal in [codex(), hook("prompt"), hook("stop"), HookSignal::CliExit { cell: "a".into(), code: Some(0) }, hook("prompt")]
    {
        attended.hears(&signal);
        assert!(one.is_stopped("a"), "{signal:?}");
    }
    for (status, cli_ended) in [("idle", false), ("working", false), ("idle", true), ("exited", false)] {
        let (cell, status) = ("a".to_string(), status.to_string());
        let quiet = CellReport { cell, status, reason: None, hooked: false, cli_ended, exit_code: None, error: None, ask: None };
        attended.cell_is(&quiet);
        assert!(one.is_stopped("a"), "{quiet:?}");
    }
    attended.entered("a", false);
    attended.cell_over("a");
    prompts(&attended);
    assert!(!one.is_stopped("a"), "they wrote to it");
    one.stop_actor("a");
    attended.entered("a", true);
    assert!(one.is_stopped("a"), "the prompt is not there yet");
    attended.hears(&hook("prompt"));
    assert!(!one.is_stopped("a"));
}

// ── helpers ──────────────────────────────────────────────────────────────────

/// Threads of a chat service, each with who made it.
fn with_chats(ctx: &TestContext, attended: &Arc<Attended>) -> Arc<ChatService> {
    let thread = |id: &str, more: Value| {
        let mut one = json!({ "id": id, "agentRef": "builtin:claude", "projectId": "p", "cwd": ctx.data_dir, "title": id,
            "titleSource": "user", "provider": "claude", "model": null, "permission": "full", "status": "idle",
            "createdAt": 1, "updatedAt": 1 });
        one.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        one
    };
    let made = |id: &str, mut by: Value| {
        (by["depth"], by["at"]) = (json!(1), json!(1));
        thread(id, json!({ "spawn": by }))
    };
    let routine = json!({ "automation": { "kind": "routine", "routineId": "r", "runId": "u" } });
    let threads = [
        thread("mine", json!({})),
        thread("routine", routine),
        made("child", json!({ "byThreadId": "mine" })),
        made("grandchild", json!({ "byThreadId": "child" })),
        // The one that made it is gone, or its chat does not name it.
        made("orphan", json!({ "byThreadId": "gone" })),
        made("of-nobody", json!({})),
        made("of-routine", json!({ "byThreadId": "routine" })),
        made("deep-of-routine", json!({ "byThreadId": "of-routine" })),
        made("of-cell", json!({ "byCellId": "a" })),
        made("of-itself", json!({ "byThreadId": "of-itself" })),
    ];
    let folder: &Path = &ctx.data_dir;
    std::fs::create_dir_all(folder.join("chat/threads")).unwrap();
    std::fs::write(folder.join("chat/threads.json"), json!({ "version": 1, "threads": threads }).to_string()).unwrap();
    let factory = ScriptedFactory::new(unimux_chat::AdapterCaps::all());
    let chat = ChatService::with_factory(Arc::new(FakeDeps::default()), ctx.data_dir.clone(), factory);
    attended.follow_chats(&chat);
    assert!(ctx.chat.set(chat.clone()).is_ok());
    chat
}

fn begins(turns: &Turns, thread: &str, origin: TurnOrigin) {
    if origin == TurnOrigin::User {
        turns.user_wrote(&ThreadId(thread.into()));
    }
    turns.turn_started(&ThreadId(thread.into()), origin, "go");
}

/// A helper has the turn of the agent that made it, as far as the user is there.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_helper_is_watched_only_with_the_one_it_works_for() {
    let (ctx, attended, [one, _]) = lab();
    let chat = with_chats(&ctx, &attended);
    let turns = Turns(Arc::downgrade(&attended));
    let watched = |thread: &str| attended.watched_by(&*one, &thread_key(thread), &mut Basis::new());
    let helpers = ["child", "grandchild", "of-cell", "orphan", "of-nobody", "of-routine", "deep-of-routine", "of-itself"];
    for helper in helpers {
        begins(&turns, helper, TurnOrigin::Agent);
        assert_eq!(watched(helper), Watched::No, "{helper}: nobody is at the one it works for");
    }
    begins(&turns, "routine", TurnOrigin::User);
    begins(&turns, "mine", TurnOrigin::User);
    attended.entered("a", true);
    for (nth, helper) in helpers.into_iter().enumerate() {
        assert_eq!(watched(helper), if nth < 3 { Watched::Yes } else { Watched::No }, "{helper}");
    }
    // Their own word helps where the chain is sound, and not under a routine or a maker that is gone.
    for helper in ["orphan", "of-nobody", "of-routine", "deep-of-routine"] {
        begins(&turns, helper, TurnOrigin::User);
        assert_eq!(watched(helper), Watched::No, "{helper}");
    }
    begins(&turns, "mine", TurnOrigin::Wait);
    assert_eq!((watched("child"), watched("grandchild")), (Watched::No, Watched::No));
    // The helper of an agent that the user stopped, until they write to that one.
    begins(&turns, "mine", TurnOrigin::User);
    one.stop_actor(&thread_key("mine"));
    assert_eq!((watched("child"), watched("grandchild")), (Watched::Stopped, Watched::Stopped));
    begins(&turns, "mine", TurnOrigin::User);
    assert_eq!(watched("grandchild"), Watched::Yes);
    chat.archive(&ThreadId("child".into()), true).await.unwrap();
    assert_eq!(watched("grandchild"), Watched::No, "the one between is archived");
}

/// A helper may be in the middle of something when the turn it works for is over: that ends at once, and it keeps nothing of it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_helper_is_withdrawn_with_the_turn_it_works_for() {
    let (ctx, attended, [one, _]) = lab();
    let chat = with_chats(&ctx, &attended);
    let turns = Turns(Arc::downgrade(&attended));
    let mine = ThreadId("mine".into());
    let ends = |thread: &str| {
        let thread = chat.thread(&ThreadId(thread.into())).unwrap();
        let (origin, status) = (TurnOrigin::User, TurnStatus::Completed);
        turns.turn_ended(&TurnEnd {
            thread,
            turn_id: unimux_chat::TurnId("t".into()),
            origin,
            status,
            last_text: None,
            has_word: false,
        });
    };
    let ways: [(&str, &str, &dyn Fn()); 6] = [
        ("the end of a chat", "grandchild", &|| ends("mine")),
        ("the next turn", "grandchild", &|| turns.turn_started(&mine, TurnOrigin::Queue, "it waited")),
        ("the stop of a chat", "grandchild", &|| turns.stop_ordered(&mine)),
        ("the end of a cell", "of-cell", &|| attended.hears(&hook("stopbg"))),
        ("the next prompt of a cell", "of-cell", &|| prompts(&attended)),
        ("Esc in a cell", "of-cell", &|| attended.broken_off("a")),
    ];
    for (way, helper, over) in ways {
        prompts(&attended);
        begins(&turns, "mine", TurnOrigin::User);
        for thread in ["child", "grandchild", "of-cell"] {
            begins(&turns, thread, TurnOrigin::Agent);
        }
        let helper = thread_key(helper);
        let basis = attended.stand(&*one, &helper).unwrap_or_else(|why| panic!("{way}: {why:?}"));
        one.takes();
        over();
        assert!(one.takes().contains(&format!("{helper} withdrawn")), "{way}");
        // The turn of a chat that was stopped still runs, and its helper has nothing of it.
        assert!(!attended.runs(&basis) || attended.stand(&*one, &helper).is_err(), "{way}");
    }
}

/// A message that waited while the user said stop is no answer to that: only what they write after it is.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn what_waited_during_a_stop_does_not_lift_it() {
    let (ctx, attended, [one, _]) = lab();
    with_chats(&ctx, &attended);
    let turns = Turns(Arc::downgrade(&attended));
    let (child, actor) = (ThreadId("child".into()), thread_key("child"));
    begins(&turns, "mine", TurnOrigin::User);
    begins(&turns, "child", TurnOrigin::Agent);
    turns.user_wrote(&child);
    one.stop_actor(&actor);
    one.takes();
    turns.turn_started(&child, TurnOrigin::Queue, "it waited");
    turns.message_joined(&child, "it waited too");
    assert!(one.is_stopped(&actor));
    // Whom it works for is told first.
    let chain = format!("{actor} stands on {actor}, {}", thread_key("mine"));
    assert!(one.takes().contains(&chain));
    turns.user_wrote(&child);
    turns.message_joined(&child, "go on");
    assert!(!one.is_stopped(&actor));
}
