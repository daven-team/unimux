//! Two followers at once, with cells: the chats and their helpers are in `control/tests.rs`, over the real control.

use serde_json::json;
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
        "tabs": [{ "id": "g", "name": "G", "cells": [{ "id": "a", "name": "A", "profileId": "claude" }] }] }] });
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
    assert_eq!(attended.stand(&*one, "gone"), Err(Watched::No));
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
