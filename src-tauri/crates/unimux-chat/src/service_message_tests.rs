//! What the user does with single messages of a thread: marks, unread, deleting one, and the trace of a turn.
use super::tests::next_run;
use crate::adapter::{AdapterCaps, ChatErrorCode, SendMode};
use crate::event::{QueuedMessage, ThreadEvent, TurnStatus};
use crate::ids::{ItemId, ThreadId, TurnId};
use crate::marks::{MarkPatch, Reaction};
use crate::notices;
use crate::store::ChatDirs;
use crate::testing::{FakeDeps, Harness, ScriptStep, agent_message_local, command_completed_local, harness, harness_deps, input};
use crate::thread::Speaker;
use crate::trace::TraceKind;

async fn say(h: &Harness, t: &ThreadId, text: &str) {
    h.svc.send(t, input(text), SendMode::Queue).await.unwrap();
    h.settle().await;
}

/// The next turn says `text`.
fn answers(h: &Harness, text: &str) {
    h.factory.push_turn(vec![ScriptStep::Emit(agent_message_local("a", text)), ScriptStep::EndTurn(TurnStatus::Completed)]);
}

fn item(t: &ThreadId, turn: u32, n: u32) -> ItemId {
    ItemId::of(&TurnId::of(t, turn), n)
}

fn pin() -> MarkPatch {
    MarkPatch { pinned: Some(true), reaction: None }
}

fn react(reaction: Option<Reaction>) -> MarkPatch {
    MarkPatch { pinned: None, reaction: Some(reaction) }
}

/// The ids of the messages the chat shows.
async fn messages(h: &Harness, t: &ThreadId) -> Vec<ItemId> {
    let page = h.svc.read(t, None).await.unwrap();
    let id = |event: ThreadEvent| match event {
        ThreadEvent::UserMessage { item_id, .. } => Some(item_id),
        ThreadEvent::ItemCompleted { item } => Some(item.id),
        _ => None,
    };
    page.events.into_iter().filter_map(|e| id(e.event)).collect()
}

/// Whether any file of the chats has `text`.
fn is_on_disk(h: &Harness, text: &str) -> bool {
    let mut folders = vec![h.dir.path().join("chat")];
    while let Some(folder) = folders.pop() {
        for entry in std::fs::read_dir(folder).into_iter().flatten().flatten() {
            if entry.path().is_dir() {
                folders.push(entry.path());
            } else if String::from_utf8_lossy(&std::fs::read(entry.path()).unwrap_or_default()).contains(text) {
                return true;
            }
        }
    }
    false
}

#[tokio::test(start_paused = true)]
async fn a_deleted_message_is_nowhere_any_more_and_the_chat_goes_on() {
    let h = harness(AdapterCaps::all());
    let t = h.started_thread().await.id;
    h.svc.rename(&t, "A chat".into()).await.unwrap();
    answers(&h, "the first answer");
    say(&h, &t, "the first words").await;
    answers(&h, "the last answer");
    say(&h, &t, "the last words").await;
    let last = item(&t, 2, 1);
    h.svc.set_mark(&t, &last, pin()).await.unwrap();
    h.svc.mark_unread(&t, Some(last.clone())).unwrap();

    h.svc.delete_message(&t, &last).await.unwrap();
    assert_eq!(messages(&h, &t).await, [item(&t, 1, 0), item(&t, 1, 1), item(&t, 2, 0)]);
    let thread = h.thread(&t);
    assert_eq!(thread.last_message.map(|m| (m.from, m.text)), Some((Speaker::User, "the last words".into())));
    assert_eq!((thread.unread, thread.unread_from), (0, None));
    assert!(h.svc.marks(&t).await.items.is_empty());
    let again = h.svc.delete_message(&t, &last).await.unwrap_err();
    assert_eq!((again.code, again.key.as_deref()), (ChatErrorCode::Refused, Some(notices::MESSAGE_GONE)));

    h.svc.delete_message(&t, &item(&t, 2, 0)).await.unwrap();
    assert_eq!(h.thread(&t).last_message.map(|m| m.text).as_deref(), Some("the first answer"));
    // The index is written a little later.
    h.settle_for(std::time::Duration::from_secs(2)).await;
    assert!(!is_on_disk(&h, "the last answer") && !is_on_disk(&h, "the last words"));

    // The same session goes on, and so does the next run.
    answers(&h, "later");
    say(&h, &t, "go on").await;
    let left = [item(&t, 1, 0), item(&t, 1, 1), item(&t, 3, 0), item(&t, 3, 1)];
    assert_eq!(messages(&h, &t).await, left);
    let h = next_run(h, false).await;
    let page = h.svc.read(&t, None).await.unwrap();
    assert!(page.events.windows(2).all(|two| two[0].seq < two[1].seq));
}

#[tokio::test(start_paused = true)]
async fn nothing_is_deleted_while_the_chat_works() {
    let h = harness(AdapterCaps::all());
    let t = h.started_thread().await.id;
    answers(&h, "one");
    say(&h, &t, "first").await;
    h.factory.push_turn(vec![ScriptStep::Emit(agent_message_local("a", "so far")), ScriptStep::Hold]);
    say(&h, &t, "second").await;
    for message in [item(&t, 1, 1), item(&t, 2, 0), item(&t, 2, 1)] {
        let refused = h.svc.delete_message(&t, &message).await.unwrap_err();
        assert_eq!((refused.code, refused.key.as_deref()), (ChatErrorCode::Busy, Some(notices::DELETE_LATER)));
    }
    assert_eq!(messages(&h, &t).await.len(), 4);
    h.factory.release_hold(TurnStatus::Completed);
    h.settle().await;
    h.svc.delete_message(&t, &item(&t, 2, 0)).await.unwrap();
    assert_eq!(messages(&h, &t).await, [item(&t, 1, 0), item(&t, 1, 1), item(&t, 2, 1)]);
}

/// The user stopped the turn before it, so the message waits. It says the same as the one that goes.
#[tokio::test(start_paused = true)]
async fn a_message_that_waits_in_the_queue_stays() {
    let h = harness(AdapterCaps::all());
    let t = h.started_thread().await.id;
    h.factory.push_turn(vec![ScriptStep::Hold]);
    say(&h, &t, "go on").await;
    say(&h, &t, "go on").await;
    h.svc.stop_turn(&t).await.unwrap();
    h.settle().await;
    let queue = |h: &Harness| {
        let changed = |e: ThreadEvent| if let ThreadEvent::QueueChanged { items } = e { Some(items) } else { None };
        h.events(&t).into_iter().filter_map(changed).next_back().unwrap_or_default()
    };
    let waiting: Vec<QueuedMessage> = queue(&h);
    assert_eq!(waiting.len(), 1);
    h.svc.delete_message(&t, &item(&t, 1, 0)).await.unwrap();
    let page = h.svc.read(&t, None).await.unwrap();
    let kept = page.events.iter().rev().find_map(|e| match &e.event {
        ThreadEvent::QueueChanged { items } => Some(items.clone()),
        _ => None,
    });
    assert_eq!(kept.unwrap().iter().map(|m| &m.id).collect::<Vec<_>>(), [&waiting[0].id]);
}

#[tokio::test(start_paused = true)]
async fn a_branch_reads_on_from_what_stood_before_the_deleted_message() {
    let h = harness(AdapterCaps::all());
    let t = h.started_thread().await.id;
    answers(&h, "one");
    say(&h, &t, "first").await;
    let branch = h.svc.branch(&t, Some(item(&t, 1, 1))).await.unwrap();
    h.svc.delete_message(&t, &item(&t, 1, 1)).await.unwrap();
    assert_eq!(h.thread(&branch.id).branch_from_item_id, Some(item(&t, 1, 0).0));
}

#[tokio::test(start_paused = true)]
async fn pins_and_reactions_are_kept_with_what_the_message_says() {
    let h = harness_deps(FakeDeps::default().with_env("API_KEY", "s3cr3t-value"), AdapterCaps::all());
    let t = h.started_thread().await.id;
    answers(&h, "**Done**, with s3cr3t-value");
    say(&h, &t, "go").await;
    let (asked, answer) = (item(&t, 1, 0), item(&t, 1, 1));
    h.svc.set_mark(&t, &answer, pin()).await.unwrap();
    let marks = h.svc.set_mark(&t, &asked, react(Some(Reaction::Done))).await.unwrap();
    assert_eq!(marks.items[&answer].said.as_ref().map(|m| (m.from, m.text.as_str())), Some((Speaker::Agent, "Done, with ***")));
    assert_eq!(marks.items[&asked].said.as_ref().map(|m| (m.from, m.text.as_str())), Some((Speaker::User, "go")));
    let h = next_run(h, false).await;
    assert_eq!(h.svc.marks(&t).await, marks);
    let unpinned = h.svc.set_mark(&t, &answer, MarkPatch { pinned: Some(false), reaction: None }).await.unwrap();
    assert_eq!(unpinned.items.keys().collect::<Vec<_>>(), [&asked]);
    for (thread, message, code) in
        [(t.clone(), item(&t, 9, 1), ChatErrorCode::Refused), (ThreadId("gone".into()), asked, ChatErrorCode::UnknownThread)]
    {
        assert_eq!(h.svc.set_mark(&thread, &message, pin()).await.unwrap_err().code, code);
    }
}

#[tokio::test(start_paused = true)]
async fn the_head_of_a_chat_has_room_for_fifty_pins() {
    let h = harness(AdapterCaps::all());
    let t = h.started_thread().await.id;
    for _ in 0..26 {
        answers(&h, "yes");
        say(&h, &t, "go").await;
    }
    for n in 0..50 {
        h.svc.set_mark(&t, &item(&t, 1 + n / 2, n % 2), pin()).await.unwrap();
    }
    let full = h.svc.set_mark(&t, &item(&t, 26, 0), pin()).await.unwrap_err();
    assert_eq!(full.key.as_deref(), Some(notices::TOO_MANY_PINS));
    h.svc.set_mark(&t, &item(&t, 1, 0), pin()).await.unwrap();
    h.svc.set_mark(&t, &item(&t, 26, 0), react(Some(Reaction::Yes))).await.unwrap();
}

#[tokio::test(start_paused = true)]
async fn the_agent_hears_of_a_reaction_once_with_the_next_words_of_the_user() {
    let h = harness(AdapterCaps::all());
    let t = h.started_thread().await.id;
    answers(&h, "All tests pass.");
    say(&h, &t, "test it").await;
    h.svc.set_mark(&t, &item(&t, 1, 1), react(Some(Reaction::Yes))).await.unwrap();
    let sent = |h: &Harness| h.factory.inputs().last().unwrap().text.clone();
    // Nothing may stand before a command, nor is a routine the user.
    say(&h, &t, "/compact").await;
    assert_eq!(sent(&h), "/compact");
    h.svc.send_as(&t, input("nightly"), SendMode::Queue, crate::event::TurnOrigin::Routine).await.unwrap();
    h.settle().await;
    assert_eq!(sent(&h), "nightly");
    say(&h, &t, "and now?").await;
    let told = sent(&h);
    assert!(told.contains("a thumbs up on your message \"All tests pass.\"") && told.ends_with("]\n\nand now?"), "{told}");
    say(&h, &t, "go on").await;
    assert_eq!(sent(&h), "go on");
    assert!(h.svc.marks(&t).await.items[&item(&t, 1, 1)].reaction_told);
    // The chat shows only the words of the user.
    let is_told = |e: &ThreadEvent| matches!(e, ThreadEvent::UserMessage { text, .. } if text.contains("thumbs"));
    assert!(!h.events(&t).iter().any(is_told));
    h.svc.set_mark(&t, &item(&t, 1, 1), react(Some(Reaction::No))).await.unwrap();
    say(&h, &t, "hm").await;
    assert!(sent(&h).contains("a thumbs down"));
}

#[tokio::test(start_paused = true)]
async fn a_chat_marked_unread_stays_so_until_the_user_comes_back_to_it() {
    let h = harness(AdapterCaps::all());
    let t = h.started_thread().await.id;
    h.svc.set_focus("main", true);
    answers(&h, "yes");
    say(&h, &t, "go").await;
    let state = |h: &Harness| (h.thread(&t).unread, h.thread(&t).unread_from);
    assert_eq!(state(&h), (0, None));
    let moved = h.thread(&t).updated_at;
    h.svc.mark_unread(&t, None).unwrap();
    let marked = (1, Some(item(&t, 1, 1)));
    assert_eq!(state(&h), marked);
    assert_eq!(h.thread(&t).updated_at, moved, "its place in the list stays");
    h.svc.set_visible("main", Some(t.clone()));
    h.svc.set_focus("main", false);
    h.svc.set_focus("main", true);
    assert_eq!(state(&h), marked, "it was in front of them all the time");
    h.svc.set_visible("main", None);
    assert_eq!(state(&h), marked);
    h.svc.set_visible("main", Some(t.clone()));
    assert_eq!(state(&h), (0, None));
    h.svc.mark_unread(&t, Some(item(&t, 1, 0))).unwrap();
    h.svc.mark_read(std::slice::from_ref(&t));
    assert_eq!(state(&h), (0, None));
    assert_eq!(h.svc.mark_unread(&ThreadId("gone".into()), None).unwrap_err().code, ChatErrorCode::UnknownThread);
}

#[tokio::test(start_paused = true)]
async fn the_trace_has_what_is_not_written_yet_and_goes_on_with_the_turn() {
    let h = harness(AdapterCaps::all());
    let t = h.started_thread().await.id;
    h.factory.push_turn(vec![ScriptStep::Emit(command_completed_local("c", "ok")), ScriptStep::Hold]);
    say(&h, &t, "go").await;
    let turn = TurnId::of(&t, 1);
    let trace = h.svc.trace(&t, &turn).await.unwrap();
    assert_eq!((trace.tools, trace.ended_at), (1, None));
    assert!(trace.steps.iter().any(|step| step.kind == TraceKind::Tool && step.item_id == Some(item(&t, 1, 1))));
    h.factory.release_hold(TurnStatus::Completed);
    h.settle().await;
    assert!(h.svc.trace(&t, &turn).await.unwrap().ended_at.is_some());
    assert_eq!(h.svc.trace(&t, &TurnId::of(&t, 7)).await.unwrap_err().code, ChatErrorCode::Refused);
}

#[tokio::test(start_paused = true)]
async fn a_start_clears_what_a_deletion_left_when_unimux_ended_in_it() {
    let h = harness(AdapterCaps::all());
    let t = h.started_thread().await.id;
    say(&h, &t, "go").await;
    let log = ChatDirs::in_data_dir(h.dir.path()).log(&t);
    let left = log.with_file_name(format!("{}.jsonl.12.ab.tmp", t.0));
    std::fs::write(&left, "{}").unwrap();
    h.svc.startup_sweep();
    assert!(!left.exists() && log.exists());
}
