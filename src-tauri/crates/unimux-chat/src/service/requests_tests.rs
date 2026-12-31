//! What one word of the user leads to over several agents, over the scripted adapter.
use std::time::Duration;

use super::*;
use crate::adapter::{AdapterCaps, PermissionLevel, SendMode};
use crate::event::{FileChangeEntry, FileChangeKind, FileStats, ItemBody, ThreadEvent, TurnOrigin, TurnStatus};
use crate::talk::message_text;
use crate::testing::{Harness, ScriptStep, agent_message_local, completed_local, harness, harness_with, input, pid};
use crate::thread::{SpawnInfo, StartThreadRequest};

const DONE: TurnStatus = TurnStatus::Completed;

/// The message `id` of `by`, as `agents send` has it.
fn owed(h: &Harness, id: &str, by: &ThreadId) -> Owed {
    let batch = h.svc.running_turn(by).map_or_else(|| id.to_string(), |turn| turn.0);
    let root = Some(h.svc.request_of(by));
    Owed { id: id.into(), to: by.clone(), batch, at: 1, chain: 1, state: OwedState::Sending, root }
}

fn text(id: &str, by: &ThreadId) -> String {
    message_text(id, &format!("thread:{}", by.0), "Ann", true, "Do it")
}

async fn asks(h: &Harness, by: &ThreadId, asked: &ThreadId, id: &str) {
    h.svc.send_from_agent(asked, text(id, by), Some(owed(h, id, by)), PermissionLevel::Ask).await.unwrap();
    h.settle().await;
}

/// The agent of `by` starts another one, whose turn goes as the script says.
async fn starts(h: &Harness, by: &ThreadId, id: &str) -> ThreadId {
    starts_in(h, by, id, false).await
}

async fn starts_in(h: &Harness, by: &ThreadId, id: &str, worktree: bool) -> ThreadId {
    let request = StartThreadRequest {
        worktree,
        project_id: "p1".into(),
        provider: Some(pid("claude")),
        origin: Some(TurnOrigin::Agent),
        spawn: Some(SpawnInfo { by_thread_id: Some(by.0.clone()), by_cell_id: None, depth: 1 }),
        initial_message: Some(input(&text(id, by))),
        owed: Some(owed(h, id, by)),
        ..Default::default()
    };
    let started = h.svc.start(request).await.unwrap().id;
    h.settle().await;
    started
}

/// A chat of the user whose turn runs until the script ends it.
async fn works(h: &Harness) -> ThreadId {
    let id = h.started_thread().await.id;
    h.factory.push_turn(vec![ScriptStep::Hold]);
    h.svc.send(&id, input("do it"), SendMode::Queue).await.unwrap();
    h.settle().await;
    id
}

fn holds(h: &Harness) {
    h.factory.push_turn(vec![ScriptStep::Hold]);
}

fn runs(h: &Harness, thread: &ThreadId) -> bool {
    h.svc.running_turn(thread).is_some()
}

fn notices(h: &Harness, thread: &ThreadId) -> usize {
    h.events(thread).iter().filter(|e| matches!(e, ThreadEvent::Notice { key, .. } if key == REQUEST_LIMIT)).count()
}

/// The user's chat starts an agent, that one another: all they do counts for the same word of the user, and the next one is new.
#[tokio::test(start_paused = true)]
async fn what_agents_do_counts_over_every_level_until_the_user_writes() {
    let h = harness(AdapterCaps::all());
    let main = works(&h).await;
    holds(&h);
    let child = starts(&h, &main, "s1").await;
    h.svc.count_order(&main);
    holds(&h);
    let grandchild = starts(&h, &child, "s2").await;
    h.svc.count_order(&child);
    assert!(h.svc.is_request_done(&main, 2) && h.svc.is_request_done(&grandchild, 2) && !h.svc.is_request_done(&grandchild, 3));
    // Told once, and where the user wrote.
    h.svc.tell_request_done(&grandchild, 2);
    h.svc.tell_request_done(&main, 2);
    h.settle().await;
    assert_eq!([&main, &child, &grandchild].map(|id| notices(&h, id)), [1, 0, 0]);

    // Another chat has a count of its own.
    let other = works(&h).await;
    assert!(!h.svc.is_request_done(&other, 1));
    // An answer goes on with the same one.
    h.factory.release_hold(DONE);
    h.settle().await;
    assert!(h.svc.is_request_done(&main, 2));
    h.svc.stop_helpers(&main, None).await;
    h.svc.interrupt(&main).await.unwrap();
    h.settle().await;
    holds(&h);
    h.svc.send(&main, input("go on"), SendMode::Queue).await.unwrap();
    h.settle().await;
    assert!(!h.svc.is_request_done(&main, 1));
    h.svc.count_order(&main);
    // The same turn, and a word of the user in it.
    h.svc.send(&main, input("and this"), SendMode::Steer).await.unwrap();
    h.settle().await;
    assert!(!h.svc.is_request_done(&main, 1));
}

#[tokio::test(start_paused = true)]
async fn after_two_teams_the_user_said_no_to_nobody_asks_until_they_write() {
    let h = harness(AdapterCaps::all());
    let main = works(&h).await;
    h.svc.count_team_refusal(&main);
    assert!(!h.svc.is_team_refused(&main));
    holds(&h);
    let child = starts(&h, &main, "s1").await;
    h.svc.count_team_refusal(&child);
    assert!(h.svc.is_team_refused(&main) && h.svc.is_team_refused(&child));
    h.svc.send(&main, input("make them"), SendMode::Steer).await.unwrap();
    h.settle().await;
    assert!(!h.svc.is_team_refused(&main));
}

#[test]
fn only_the_last_requests_are_remembered() {
    let root = |i: usize| TalkRoot { thread_id: ThreadId("a".into()), turn_id: TurnId(format!("a:{i}")) };
    let mut known = Requests::default();
    for i in 0..=KNOWN {
        known.of(&root(i)).orders += 1;
        known.of(&root(1)).orders += 1;
    }
    assert_eq!((known.0.len(), known.of(&root(0)).orders), (KNOWN, 0));
    assert_eq!(known.of(&root(1)).orders as usize, KNOWN + 2);
}

/// main -> child -> grandchild, main -> mine (a chat of the user), and a chat with an agent of its own.
#[tokio::test(start_paused = true)]
async fn stopping_the_helpers_of_a_chat_ends_the_whole_tree_and_nothing_else() {
    let h = harness_with(|s| s.max_live_sessions = 20, AdapterCaps::all());
    let main = works(&h).await;
    holds(&h);
    let child = starts(&h, &main, "s1").await;
    holds(&h);
    let grandchild = starts(&h, &child, "s2").await;
    let mine = h.started_thread().await.id;
    holds(&h);
    asks(&h, &main, &mine, "m1").await;
    let busy = works(&h).await;
    asks(&h, &main, &busy, "m2").await;
    let other = works(&h).await;
    holds(&h);
    let others = starts(&h, &other, "s3").await;
    let turns = h.factory.inputs().len();

    assert_eq!(h.svc.stop_helpers(&main, None).await, 4);
    h.settle().await;
    assert!([&child, &grandchild, &mine].iter().all(|id| !runs(&h, id)));
    assert!([&main, &busy, &other, &others].iter().all(|id| runs(&h, id)), "the rest goes on");
    assert!(!h.svc.has_queued(&busy).await, "only the message of the tree is gone");
    // Nobody hears of it: that would be the next turn.
    assert!(h.svc.answers_due().is_empty());
    assert!([&child, &grandchild, &mine, &busy].iter().all(|id| h.thread(id).talk.owed.is_empty()));
    assert_eq!(h.thread(&others).talk.owed.len(), 1);
    assert_eq!(h.factory.inputs().len(), turns);
    assert_eq!(h.svc.stop_helpers(&main, None).await, 0);
}

/// What a chat of the user asked others for the user does not belong to the chat that wrote to it.
#[tokio::test(start_paused = true)]
async fn of_a_chat_that_only_has_a_message_of_the_tree_the_rest_goes_on() {
    let h = harness(AdapterCaps::all());
    let mine = works(&h).await;
    let friend = h.started_thread().await.id;
    holds(&h);
    asks(&h, &mine, &friend, "m1").await;
    let main = works(&h).await;
    asks(&h, &main, &mine, "m2").await;
    assert_eq!(h.svc.stop_helpers(&main, None).await, 1);
    h.settle().await;
    assert!(runs(&h, &mine) && runs(&h, &friend) && !h.svc.has_queued(&mine).await);
    assert_eq!(h.thread(&friend).talk.owed.len(), 1);
}

#[tokio::test(start_paused = true)]
async fn one_of_them_goes_with_those_below_it_and_the_one_that_waits_hears_of_it() {
    let h = harness(AdapterCaps::all());
    let main = works(&h).await;
    holds(&h);
    let child = starts(&h, &main, "s1").await;
    holds(&h);
    let grandchild = starts(&h, &child, "s2").await;
    holds(&h);
    let second = starts(&h, &main, "s3").await;
    assert_eq!(h.svc.stop_helpers(&main, Some(&ThreadId("x".into()))).await, 0);
    assert_eq!(h.svc.stop_helpers(&main, Some(&child)).await, 2);
    h.settle().await;
    assert!(!runs(&h, &child) && !runs(&h, &grandchild) && runs(&h, &second) && runs(&h, &main));
    assert!(h.thread(&grandchild).talk.owed.is_empty());
    let states: Vec<_> = h.thread(&child).talk.owed.into_iter().map(|o| o.state).collect();
    assert_eq!(states, [OwedState::Ended { how: Ending::Stopped }]);
    // The lists say so until it works again.
    assert_eq!([&child, &grandchild, &second].map(|id| h.thread(id).stopped), [true, true, false]);
    h.svc.send(&child, input("go on"), SendMode::Queue).await.unwrap();
    h.settle().await;
    assert!(!h.thread(&child).stopped);
}

/// One that is only being started has no place in the index yet.
#[tokio::test(start_paused = true)]
async fn one_that_is_only_being_started_does_not_start() {
    let h = harness(AdapterCaps::all());
    let main = works(&h).await;
    h.deps.delay_creation(Duration::from_secs(60));
    let request = |by: &ThreadId| StartThreadRequest {
        project_id: "p1".into(),
        provider: Some(pid("claude")),
        worktree: true,
        origin: Some(TurnOrigin::Agent),
        spawn: Some(SpawnInfo { by_thread_id: Some(by.0.clone()), by_cell_id: None, depth: 1 }),
        initial_message: Some(input("work")),
        ..Default::default()
    };
    let other = works(&h).await;
    let started = [&main, &other].map(|by| {
        let (svc, request) = (h.svc.clone(), request(by));
        tokio::spawn(async move { svc.start(request).await })
    });
    h.settle_for(Duration::from_secs(1)).await;
    let _ = h.svc.stop_helpers(&main, None).await;
    h.settle_for(Duration::from_secs(300)).await;
    let [ours, theirs] = started;
    let sent: Vec<String> = h.factory.inputs().iter().map(|input| input.text.clone()).collect();
    assert_eq!(sent.iter().filter(|text| text.contains("work")).count(), 1, "{sent:?}");
    assert!(theirs.await.unwrap().is_ok());
    let _ = ours.await.unwrap();
}

/// The answer names what the turn that took the message made, and nothing of the turns before.
#[tokio::test(start_paused = true)]
async fn an_answer_names_the_files_of_its_turn() {
    let h = harness(AdapterCaps::all());
    let (main, helper) = (works(&h).await, h.started_thread().await.id);
    let changes = |path: &str| {
        let change = FileChangeEntry {
            path: path.into(),
            kind: FileChangeKind::Edit,
            old_path: None,
            unified_diff: String::new(),
            stats: FileStats::default(),
            truncated: false,
        };
        ScriptStep::Emit(completed_local(path, ItemBody::FileChange { changes: vec![change] }))
    };
    h.factory.push_turn(vec![changes("before.rs"), ScriptStep::EndTurn(DONE)]);
    h.svc.send(&helper, input("mine"), SendMode::Queue).await.unwrap();
    h.settle().await;
    let says = ScriptStep::Emit(agent_message_local("a", "Done"));
    h.factory.push_turn(vec![changes("src/a.rs"), says, ScriptStep::EndTurn(DONE)]);
    asks(&h, &main, &helper, "m1").await;
    let owed = h.thread(&helper).talk.owed;
    let OwedState::Ended { how: Ending::Answered { text, made, .. } } = &owed[0].state else { panic!("{owed:?}") };
    let files: Vec<&str> = made.files.iter().map(|file| file.path.as_str()).collect();
    assert_eq!((text.as_str(), files, &made.branch), ("Done", vec!["src/a.rs"], &None));
}

/// Whoever worked in a copy of the files names its branch, not to one that works in the same copy.
#[tokio::test(start_paused = true)]
async fn an_answer_from_another_copy_of_the_files_names_the_branch() {
    let h = harness(AdapterCaps::all());
    let main = works(&h).await;
    let done = || vec![ScriptStep::Emit(agent_message_local("a", "Done")), ScriptStep::EndTurn(DONE)];
    h.factory.push_turn(done());
    let helper = starts_in(&h, &main, "s1", true).await;
    let branch = |thread: &ThreadId| match &h.thread(thread).talk.owed[0].state {
        OwedState::Ended { how: Ending::Answered { made, .. } } => made.branch.clone(),
        other => panic!("{other:?}"),
    };
    assert_eq!(branch(&helper), h.thread(&helper).worktree.map(|own| own.branch));
    assert!(branch(&helper).is_some());

    // One that began beside it, in the same folder.
    let beside = StartThreadRequest {
        project_id: "p1".into(),
        provider: Some(pid("claude")),
        cwd: Some(h.thread(&helper).cwd),
        ..Default::default()
    };
    let beside = h.svc.start(beside).await.unwrap().id;
    let friend = h.svc.start(StartThreadRequest {
        project_id: "p1".into(),
        provider: Some(pid("claude")),
        cwd: Some(h.thread(&helper).cwd),
        ..Default::default()
    });
    let friend = friend.await.unwrap().id;
    h.factory.push_turn(done());
    asks(&h, &beside, &friend, "m1").await;
    assert_eq!(branch(&friend), None);
}
