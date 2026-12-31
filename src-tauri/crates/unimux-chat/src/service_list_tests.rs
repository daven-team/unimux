//! What the lists know about a thread: its last message, what it asks, unread answers, what ran out, drafts, the archive and
//! the questions of unimux itself.
use std::collections::BTreeMap;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

use super::tests::next_run;
use crate::adapter::{AdapterCaps, ApprovalDecision, ChatErrorCode, SendMode};
use crate::approvals::AppAnswer;
use crate::attention::{Section, Seen, ThreadState, of_thread};
use crate::event::{ApprovalKind, ApprovalQuestion, ApprovalRequest, FailKind, ThreadEvent, TurnOrigin, TurnStatus};
use crate::ids::ThreadId;
use crate::service::ChatService;
use crate::store::test_support::{text_done, thread};
use crate::store::{ChatDirs, EventLog, ThreadIndex};
use crate::testing::{
    FakeDeps, Harness, ScriptStep, ScriptedFactory, agent_message_local, command_request, harness, harness_deps, harness_with,
    input, pid, text_delta_local,
};
use crate::thread::{
    AppAsk, AppAskLine, AskKind, ChatThread, LastMessage, MissedAsk, Speaker, Standstill, StartThreadRequest, ThreadStatus,
};
use crate::thread_rules::{MAX_OPEN_AGENT_STARTED, MAX_OPEN_PER_AGENT};

const DAY: i64 = 86_400_000;
const HOUR: Duration = Duration::from_secs(60 * 60);

async fn say(h: &Harness, t: &ThreadId, text: &str) {
    h.svc.send(t, input(text), SendMode::Queue).await.unwrap();
    h.settle().await;
}

fn says(key: &str, text: &str) -> ScriptStep {
    ScriptStep::Emit(agent_message_local(key, text))
}

fn done() -> ScriptStep {
    ScriptStep::EndTurn(TurnStatus::Completed)
}

fn said(t: &ChatThread) -> (Speaker, &str) {
    t.last_message.as_ref().map(|m| (m.from, m.text.as_str())).expect("a last message")
}

fn allow() -> ApprovalDecision {
    ApprovalDecision { option_id: "allow".into(), ..Default::default() }
}

#[tokio::test(start_paused = true)]
async fn a_turn_with_five_remarks_is_one_unread_answer() {
    let h = harness(AdapterCaps::all());
    let t = h.started_thread().await.id;
    h.svc.set_visible("main", None);
    let remarks = (1..=5).map(|n| says(&n.to_string(), &format!("remark **{n}**")));
    h.factory.push_turn(remarks.chain([ScriptStep::Hold]).collect());
    say(&h, &t, "go").await;
    assert_eq!((h.thread(&t).unread, said(&h.thread(&t))), (0, (Speaker::Agent, "remark 5")), "it still works");
    h.factory.release_hold(TurnStatus::Completed);
    h.settle().await;
    assert_eq!(h.thread(&t).unread, 1);
    // A turn without a word is no answer.
    say(&h, &t, "again").await;
    assert_eq!((h.thread(&t).unread, said(&h.thread(&t))), (1, (Speaker::User, "again")));
    // One that breaks off in the middle of a text is one.
    h.factory.push_turn(vec![ScriptStep::Emit(text_delta_local("a", "half")), done()]);
    say(&h, &t, "more").await;
    assert_eq!((h.thread(&t).unread, said(&h.thread(&t))), (2, (Speaker::Agent, "half")));
    h.svc.set_visible("main", Some(t.clone()));
    assert_eq!(h.thread(&t).unread, 0);
    h.svc.set_focus("main", true);
    h.factory.push_turn(vec![says("a", "seen"), done()]);
    say(&h, &t, "and now").await;
    assert_eq!(h.thread(&t).unread, 0, "the user reads it");
}

/// The user works in another program: the chat is on the screen, and they do not look at it.
#[tokio::test(start_paused = true)]
async fn what_comes_in_a_window_in_the_background_is_new_until_the_user_is_back() {
    let h = harness(AdapterCaps::all());
    let t = h.started_thread().await.id;
    let state = |h: &Harness| {
        let thread = h.thread(&t);
        let seen = Seen { shown: h.svc.watched().contains(&t), ..Seen::default() };
        let rule = of_thread(&ThreadState::from(&thread), seen);
        (thread.unread, thread.unseen_failure, rule.section.unwrap(), rule.counts)
    };
    h.svc.set_focus("main", false);
    h.factory.push_turn(vec![says("a", "yes"), done()]);
    say(&h, &t, "go").await;
    assert_eq!(state(&h), (1, None, Section::Unread, false));
    h.svc.set_focus("main", true);
    assert_eq!(state(&h), (0, None, Section::Done, false));
    h.svc.set_focus("main", false);
    let failed = TurnStatus::Failed { kind: FailKind::Auth, message: "signed out".into(), model_refused: false };
    h.factory.push_turn(vec![ScriptStep::EndTurn(failed)]);
    say(&h, &t, "go").await;
    assert_eq!(state(&h), (0, Some(FailKind::Auth), Section::NeedsYou, true));
    h.svc.set_focus("main", true);
    assert_eq!(state(&h), (0, None, Section::Done, false));
}

#[tokio::test(start_paused = true)]
async fn read_chats_keep_their_place() {
    let h = harness(AdapterCaps::all());
    let (a, b) = (h.started_thread().await.id, h.started_thread().await.id);
    h.svc.set_visible("main", None);
    for t in [&a, &b] {
        h.factory.push_turn(vec![says("a", "yes"), done()]);
        say(&h, t, "go").await;
    }
    let before = h.thread(&a);
    h.svc.mark_read(&[a.clone(), ThreadId("gone".into())]);
    let after = h.thread(&a);
    assert_eq!((before.unread, after.unread, h.thread(&b).unread), (1, 0, 1));
    assert_eq!((after.updated_at, after.ordered_at()), (before.updated_at, before.ordered_at()));
}

#[tokio::test(start_paused = true)]
async fn read_chats_keep_only_a_failure_that_the_user_has_to_clear() {
    let h = harness(AdapterCaps::all());
    for (kind, left, section) in
        [(FailKind::Provider, None, Section::Done), (FailKind::Auth, Some(FailKind::Auth), Section::NeedsYou)]
    {
        let t = h.started_thread().await.id;
        h.svc.set_visible("main", None);
        let failed = TurnStatus::Failed { kind, message: "no".into(), model_refused: false };
        h.factory.push_turn(vec![says("a", "I begin"), ScriptStep::EndTurn(failed)]);
        say(&h, &t, "go").await;
        assert_eq!((h.thread(&t).unread, h.thread(&t).unseen_failure), (1, Some(kind)));
        h.svc.mark_read(std::slice::from_ref(&t));
        let read = h.thread(&t);
        assert_eq!((read.unread, read.unseen_failure), (0, left));
        assert_eq!(of_thread(&ThreadState::from(&read), Seen::default()).section, Some(section));
    }
}

#[tokio::test(start_paused = true)]
async fn a_rename_does_not_move_a_chat() {
    let h = harness(AdapterCaps::all());
    let t = h.started_thread().await.id;
    say(&h, &t, "go").await;
    let before = h.thread(&t);
    h.settle_for(HOUR).await;
    h.svc.rename(&t, "Prices".into()).await.unwrap();
    let after = h.thread(&t);
    assert!(after.updated_at > before.updated_at);
    assert_eq!((after.title.as_str(), after.ordered_at()), ("Prices", before.ordered_at()));
    let new = ChatThread { last_message: None, ..after };
    assert_eq!(new.ordered_at(), new.updated_at);
}

/// Every change of the index writes the whole file, and a text comes in thousands of parts.
#[tokio::test(start_paused = true)]
async fn the_parts_of_a_text_do_not_touch_the_index() {
    let h = harness(AdapterCaps::all());
    let t = h.started_thread().await.id;
    h.svc.set_visible("main", None);
    h.factory.push_turn(vec![ScriptStep::Hold]);
    say(&h, &t, "go").await;
    let changes = Arc::new(AtomicUsize::new(0));
    let count = changes.clone();
    h.svc.on_threads(Arc::new(move |_, _| {
        count.fetch_add(1, Ordering::SeqCst);
    }));
    h.factory.release_hold(TurnStatus::Completed);
    h.settle().await;
    let of_empty = changes.swap(0, Ordering::SeqCst);
    let parts = (0..500).map(|n| ScriptStep::Emit(text_delta_local("a", &format!("{n} "))));
    h.factory.push_turn(parts.chain([says("a", "done"), done()]).collect());
    say(&h, &t, "go").await;
    h.settle().await;
    let of_long = changes.load(Ordering::SeqCst);
    assert!(of_long < of_empty + 12, "{of_long} changes");
}

#[tokio::test(start_paused = true)]
async fn no_line_of_the_list_holds_a_secret() {
    let h = harness_deps(FakeDeps::default().with_env("API_KEY", "s3cr3t-value"), AdapterCaps::all());
    let t = h.started_thread().await.id;
    say(&h, &t, "go").await;
    let mut request = command_request();
    request.details = serde_json::json!({ "command": "curl -H 'X-Key: s3cr3t-value' --token abc" });
    h.factory.push_turn(vec![says("a", "It is `s3cr3t-value`."), ScriptStep::Approval(request), done()]);
    say(&h, &t, "use s3cr3t-value").await;
    let asks = h.thread(&t).asks.unwrap();
    assert_eq!(asks.kind, AskKind::Permission);
    assert!(asks.text.starts_with("curl -H") && !asks.text.contains("s3cr3t") && !asks.text.contains("abc"), "{}", asks.text);
    assert_eq!(said(&h.thread(&t)), (Speaker::Agent, "It is ***."));
    h.settle_for(Duration::from_secs(1)).await;
    let saved = std::fs::read_to_string(ChatDirs::in_data_dir(h.dir.path()).threads_json()).unwrap();
    assert!(!saved.contains("s3cr3t") && saved.contains("\"asks\""), "{saved}");
}

#[tokio::test(start_paused = true)]
async fn a_chat_says_what_it_asks_until_it_has_the_answer() {
    let h = harness(AdapterCaps::all());
    let t = h.thread_waiting_for_approval().await;
    let asks = t.asks.clone().unwrap();
    assert_eq!((asks.kind, asks.text.as_str(), t.needs_you), (AskKind::Permission, "ls", true));
    h.svc.respond(&h.pending_request(&t.id), allow()).await.unwrap();
    h.settle().await;
    assert_eq!((h.thread(&t.id).asks, h.thread(&t.id).needs_you), (None, false));
}

fn question(secret: bool) -> ScriptStep {
    let question = ApprovalQuestion { secret, ..ApprovalQuestion::new("q", "The **key** of the shop?") };
    let kind = ApprovalKind::Question;
    ScriptStep::Approval(ApprovalRequest { kind, questions: Some(vec![question]), ..command_request() })
}

#[tokio::test(start_paused = true)]
async fn a_question_with_a_secret_answer_is_not_told() {
    for secret in [false, true] {
        let h = harness_with(|s| s.approval_timeout_minutes = 30, AdapterCaps::all());
        h.factory.push_turn(vec![question(secret), done()]);
        let t = h.started_thread().await.id;
        say(&h, &t, "go").await;
        let asked = h.thread(&t);
        let text = asked.asks.map(|ask| (ask.kind, ask.text));
        assert_eq!(text, (!secret).then(|| (AskKind::Question, "The key of the shop?".to_string())));
        assert!(asked.needs_you);
        h.settle_for(HOUR).await;
        let late = h.thread(&t);
        // A question that may be shown stays open; a secret one is over, and nothing says what it was about.
        assert_eq!((late.asks.is_some(), late.needs_you), (!secret, !secret));
        assert_eq!(late.missed.map(|m| m.text), secret.then(String::new));
    }
}

#[tokio::test(start_paused = true)]
async fn what_nobody_answered_stays_until_the_user_comes() {
    let h = harness(AdapterCaps::all());
    for way in ["opens", "writes", "comes back to the window", "goes on to another chat"] {
        h.svc.set_focus("main", false);
        let t = h.thread_waiting_for_approval().await.id;
        h.settle_for(HOUR).await;
        let missed = h.thread(&t).missed.expect("nobody answered");
        assert_eq!((missed.text.as_str(), h.thread(&t).asks), ("ls", None), "{way}");
        match way {
            "opens" => h.svc.set_visible("main", Some(t.clone())),
            "writes" => say(&h, &t, "go on").await,
            "comes back to the window" => h.svc.set_focus("main", true),
            _ => {
                h.svc.set_visible("main", None);
                assert!(h.thread(&t).missed.is_some(), "the window was in the background");
                h.svc.set_visible("main", Some(t.clone()));
            }
        }
        assert_eq!(h.thread(&t).missed, None, "{way}");
    }
}

/// A message from the evening goes out by itself after the request ran out: nobody was there.
#[tokio::test(start_paused = true)]
async fn a_message_queued_before_a_request_ran_out_does_not_answer_it() {
    let h = harness(AdapterCaps::all());
    let t = h.thread_waiting_for_approval().await.id;
    say(&h, &t, "then update the docs").await;
    h.svc.set_visible("main", None);
    h.settle_for(HOUR).await;
    assert_eq!(said(&h.thread(&t)), (Speaker::User, "then update the docs"), "its turn was there");
    assert_eq!(h.thread(&t).missed.map(|m| m.text).as_deref(), Some("ls"));
    // One they write now does.
    say(&h, &t, "go on").await;
    assert_eq!(h.thread(&t).missed, None);
}

/// From the island or a notification, without opening the chat.
#[tokio::test(start_paused = true)]
async fn an_answer_to_the_next_request_ends_what_ran_out_before() {
    let h = harness(AdapterCaps::all());
    let t = h.thread_waiting_for_approval().await.id;
    h.svc.set_visible("main", None);
    h.settle_for(HOUR).await;
    assert!(h.thread(&t).missed.is_some());
    h.factory.push_turn(vec![ScriptStep::Approval(command_request()), done()]);
    h.svc.send_as(&t, input("again"), SendMode::Queue, TurnOrigin::Routine).await.unwrap();
    h.settle().await;
    assert!(h.thread(&t).missed.is_some());
    h.svc.respond(&h.pending_request(&t), allow()).await.unwrap();
    h.settle().await;
    assert_eq!((h.thread(&t).asks, h.thread(&t).missed), (None, None));
}

/// It ran out before the eyes of nobody: the chat was open in front all night.
#[tokio::test(start_paused = true)]
async fn a_request_that_runs_out_in_the_chat_in_front_is_noted_too() {
    let h = harness(AdapterCaps::all());
    h.svc.set_focus("main", true);
    let t = h.thread_waiting_for_approval().await.id;
    h.settle_for(HOUR).await;
    assert!(h.thread(&t).missed.is_some());
    h.svc.set_focus("main", false);
    assert!(h.thread(&t).missed.is_some(), "a screen that locks is no reader");
    h.svc.set_focus("main", true);
    assert_eq!(h.thread(&t).missed, None);
}

#[tokio::test(start_paused = true)]
async fn the_word_of_a_program_is_not_the_word_of_the_user() {
    let h = harness(AdapterCaps::all());
    let t = h.started_thread().await.id;
    h.svc.send_as(&t, input("run the report"), SendMode::Queue, TurnOrigin::Routine).await.unwrap();
    h.settle().await;
    assert_eq!((h.thread(&t).last_message, h.thread(&t).user_wrote), (None, false));
    say(&h, &t, "> The report\n\nthanks").await;
    assert!(h.thread(&t).user_wrote);
    assert_eq!(said(&h.thread(&t)), (Speaker::User, "thanks"));
    say(&h, &t, "continue").await;
    assert_eq!(said(&h.thread(&t)), (Speaker::User, "thanks"), "a button says nothing");
}

#[tokio::test(start_paused = true)]
async fn a_greeting_leaves_the_title_to_the_next_message() {
    let h = harness(AdapterCaps::all());
    let t = h.started_thread().await.id;
    say(&h, &t, "hej").await;
    assert_eq!(h.thread(&t).title, "");
    h.factory.push_turn(vec![ScriptStep::Hold]);
    say(&h, &t, "Cześć!").await;
    // Into the running turn.
    h.svc.send(&t, input("Napraw logowanie. Potem koszyk."), SendMode::Steer).await.unwrap();
    h.settle().await;
    assert_eq!(h.thread(&t).title, "Napraw logowanie");
    h.svc.rename(&t, "hej".into()).await.unwrap();
    say(&h, &t, "Something else").await;
    assert_eq!(h.thread(&t).title, "hej", "the word of the user is final");
}

// ---- the archive ----

/// A service on `dir` with old threads, as `change` makes them.
fn with_old_threads(dir: &std::path::Path, ids: &[&str], change: impl Fn(&mut ChatThread)) -> Arc<ChatService> {
    let deps = Arc::new(FakeDeps::default().with_settings(|s| s.archive_after_days = 14));
    let now = crate::service::ChatDeps::now_ms(&*deps);
    let index = ThreadIndex::load(&ChatDirs::in_data_dir(dir));
    for id in ids {
        let mut t = thread(id);
        t.updated_at = now - 20 * DAY;
        change(&mut t);
        index.upsert(t);
    }
    index.flush().unwrap();
    ChatService::with_factory(deps, dir.to_path_buf(), ScriptedFactory::new(AdapterCaps::all()))
}

fn is_archived(svc: &ChatService, id: &str) -> bool {
    svc.thread(&ThreadId(id.into())).unwrap().archived
}

#[tokio::test(start_paused = true)]
async fn nothing_is_archived_by_itself_that_waits_for_the_user() {
    let dir = tempfile::tempdir().unwrap();
    let ids = ["plain", "unread", "failed", "cut off", "resumes", "missed", "draft", "shown"];
    let svc = with_old_threads(dir.path(), &ids, |t| match t.id.0.as_str() {
        "unread" => t.unread = 1,
        "failed" => t.unseen_failure = Some(FailKind::Provider),
        "cut off" => t.standstill = Some(Standstill::CutOff),
        "resumes" => t.resume_at = Some(t.updated_at + 60 * DAY),
        "missed" => t.missed = Some(MissedAsk { text: "ls".into(), at: 1 }),
        _ => {}
    });
    svc.startup_sweep();
    svc.set_visible("main", Some(ThreadId("shown".into())));
    tokio::time::sleep(Duration::from_secs(25 * 60 * 60)).await;
    assert!(ids.iter().all(|id| !is_archived(&svc, id)), "no window has told what is written in it");
    svc.draft_threads("main", vec![ThreadId("draft".into())]);
    let archived: Vec<_> = ids.iter().filter(|id| is_archived(&svc, id)).collect();
    assert_eq!(archived, [&"plain"]);
    // The draft was sent or thrown away: the next daily pass takes the chat.
    svc.draft_threads("main", Vec::new());
    assert!(!is_archived(&svc, "draft"));
    tokio::time::sleep(Duration::from_secs(25 * 60 * 60)).await;
    assert!(is_archived(&svc, "draft") && !is_archived(&svc, "shown"));
}

fn new_chat() -> StartThreadRequest {
    StartThreadRequest { project_id: "p1".into(), provider: Some(pid("claude")), ..Default::default() }
}

#[tokio::test(start_paused = true)]
async fn the_51st_chat_puts_the_oldest_finished_one_away() {
    let h = harness(AdapterCaps::all());
    let with_worktree = StartThreadRequest { worktree: true, ..new_chat() };
    let worktree = h.svc.start(with_worktree).await.unwrap().id;
    let mut ids = Vec::new();
    for _ in 1..MAX_OPEN_PER_AGENT {
        h.settle().await;
        ids.push(h.svc.start(new_chat()).await.unwrap().id);
    }
    assert_eq!(h.svc.start(new_chat()).await.unwrap_err().code, ChatErrorCode::CapReached, "no window has told its drafts");
    h.svc.draft_threads("main", vec![ids[0].clone()]);
    h.svc.start(new_chat()).await.unwrap();
    let gone = |h: &Harness| ids.iter().filter(|id| h.thread(id).archived).cloned().collect::<Vec<_>>();
    assert_eq!(gone(&h), [ids[1].clone()]);
    assert!(!h.thread(&worktree).archived && h.thread(&worktree).worktree.is_some());
    // One that comes back makes room in the same way.
    h.svc.archive(&ids[1], false).await.unwrap();
    assert_eq!(gone(&h), [ids[2].clone()]);
}

#[tokio::test(start_paused = true)]
async fn the_51st_chat_is_refused_when_every_other_one_has_something_to_keep() {
    let h = harness(AdapterCaps::all());
    let mut ids = Vec::new();
    for _ in 0..MAX_OPEN_PER_AGENT {
        ids.push(h.svc.start(new_chat()).await.unwrap().id);
    }
    h.svc.draft_threads("main", ids.clone());
    let refused = h.svc.start(new_chat()).await.unwrap_err();
    assert_eq!((refused.code, refused.key.as_deref()), (ChatErrorCode::CapReached, Some(crate::notices::OPEN_THREADS)));
    assert!(ids.iter().all(|id| !h.thread(id).archived));
}

#[tokio::test(start_paused = true)]
async fn nothing_makes_room_when_the_user_wants_no_archive_by_itself() {
    let h = harness_with(|s| s.archive_after_days = 0, AdapterCaps::all());
    let ids = full_agent(&h, 0).await;
    assert_eq!(h.svc.start(new_chat()).await.unwrap_err().code, ChatErrorCode::CapReached);
    assert!(ids.iter().all(|id| !h.thread(id).archived));
}

/// An agent with as many open threads as it may have, the last `helpers` of them started by agents.
async fn full_agent(h: &Harness, helpers: usize) -> Vec<ThreadId> {
    h.svc.draft_threads("main", Vec::new());
    let mut ids = Vec::new();
    for n in 0..MAX_OPEN_PER_AGENT {
        let origin = (n >= MAX_OPEN_PER_AGENT - helpers).then_some(TurnOrigin::Agent);
        ids.push(h.svc.start(StartThreadRequest { origin, ..new_chat() }).await.unwrap().id);
        h.settle().await;
    }
    ids
}

#[tokio::test(start_paused = true)]
async fn a_start_that_is_refused_archives_nothing() {
    let archived = |h: &Harness, ids: &[ThreadId]| ids.iter().filter(|id| h.thread(id).archived).count();
    // The agents have their eight.
    let h = harness(AdapterCaps::all());
    let ids = full_agent(&h, MAX_OPEN_AGENT_STARTED).await;
    let helper = StartThreadRequest { origin: Some(TurnOrigin::Agent), ..new_chat() };
    assert_eq!(h.svc.start(helper).await.unwrap_err().code, ChatErrorCode::Refused);
    assert_eq!(archived(&h, &ids), 0);
    // The program is not there.
    let h = harness_deps(FakeDeps::default().without_binary(), AdapterCaps::all());
    let ids = full_agent(&h, 0).await;
    let before = h.thread(&ids[0]);
    let first = StartThreadRequest { initial_message: Some(input("go")), ..new_chat() };
    assert_eq!(h.svc.start(first).await.unwrap_err().code, ChatErrorCode::NotInstalled);
    assert_eq!((archived(&h, &ids), h.thread(&ids[0])), (0, before));
    // Git still removes the worktree of the one that is to come back.
    let h = harness(AdapterCaps::all());
    let back = h.svc.start(StartThreadRequest { worktree: true, ..new_chat() }).await.unwrap();
    h.svc.shared.index.update(&back.id, |t| t.archived = true);
    let ids = full_agent(&h, 0).await;
    let folder = back.worktree.unwrap().path;
    h.svc.shared.removing.lock().insert(folder.clone());
    assert_eq!(h.svc.shared.reopen(&back.id, None).unwrap_err().code, ChatErrorCode::Busy);
    assert_eq!(archived(&h, &ids), 0);
    h.svc.shared.removing.lock().remove(&folder);
    h.svc.shared.reopen(&back.id, None).unwrap();
    assert_eq!(archived(&h, &ids), 1);
}

/// More than fit, as when a refused start gave its room back while another one took it: all or none go.
#[tokio::test(start_paused = true)]
async fn as_many_go_to_the_archive_as_it_takes() {
    let dir = tempfile::tempdir().unwrap();
    let ids: Vec<String> = (0..MAX_OPEN_PER_AGENT + 1).map(|n| format!("t{n:02}")).collect();
    let ids: Vec<&str> = ids.iter().map(String::as_str).collect();
    let svc = with_old_threads(dir.path(), &ids, |t| {
        t.agent_ref = "builtin:claude".into();
        t.unread = u32::from(t.id.0 != "t07" && t.id.0 != "t09");
    });
    let archived = |svc: &ChatService| ids.iter().filter(|id| is_archived(svc, id)).copied().collect::<Vec<_>>();
    // Told while the archive by itself has nothing to do.
    svc.draft_threads("main", vec![ThreadId("t07".into()), ThreadId("t09".into())]);
    svc.draft_threads("main", vec![ThreadId("t07".into())]);
    assert_eq!(svc.start(new_chat()).await.unwrap_err().code, ChatErrorCode::CapReached);
    assert_eq!(archived(&svc), [""; 0]);
    svc.draft_threads("main", Vec::new());
    svc.start(new_chat()).await.unwrap();
    assert_eq!(archived(&svc), ["t07", "t09"]);
}

// ---- data of earlier builds ----

#[tokio::test(start_paused = true)]
async fn the_index_of_an_earlier_build_is_filled_once_from_the_logs() {
    let dir = tempfile::tempdir().unwrap();
    let dirs = ChatDirs::in_data_dir(dir.path());
    let ids: Vec<String> = (0..9).map(|n| format!("t{n}")).collect();
    for id in &ids {
        let id = ThreadId(id.clone());
        let mut log = EventLog::open(&dirs, &id);
        log.append(5, &text_done(&id, 1, &format!("**Answer** of {id}")));
        log.flush().unwrap();
    }
    let ids: Vec<&str> = ids.iter().map(String::as_str).chain(["empty"]).collect();
    // The service of a test ends without a word: the log says so in the thread, so the file has none of the new fields.
    let svc = with_old_threads(dir.path(), &ids, |t| t.archived = t.id.0 == "t8");
    let saved = || std::fs::read_to_string(dirs.threads_json()).unwrap();
    assert!(!saved().contains("lastMessage"));
    let before = svc.thread(&ThreadId("t0".into())).unwrap().updated_at;
    svc.startup_sweep();
    for _ in 0..200 {
        tokio::task::yield_now().await;
        std::thread::sleep(Duration::from_millis(2));
    }
    tokio::time::sleep(Duration::from_secs(2)).await;
    for id in &ids[..9] {
        let t = svc.thread(&ThreadId((*id).into())).unwrap();
        assert_eq!((said(&t), t.updated_at), ((Speaker::Agent, format!("Answer of {id}").as_str()), before));
    }
    assert_eq!(svc.thread(&ThreadId("empty".into())).unwrap().last_message, None);
    assert!(saved().contains("\"version\": 1") && saved().matches("lastMessage").count() == 9);
}

#[tokio::test(start_paused = true)]
async fn what_a_chat_asked_ends_with_unimux_but_an_open_question_does_not() {
    let h = harness(AdapterCaps::all());
    let t = h.thread_waiting_for_approval().await.id;
    h.svc.set_visible("main", None);
    h.settle_for(Duration::from_secs(1)).await;
    // As after the end of the process: the file still has the request.
    let index = ThreadIndex::load(&ChatDirs::in_data_dir(h.dir.path()));
    assert_eq!(index.get(&t).unwrap().asks, None);

    let h = harness(AdapterCaps::all());
    h.factory.push_turn(vec![question(false), done()]);
    let t = h.started_thread().await.id;
    say(&h, &t, "go").await;
    h.settle_for(Duration::from_secs(10)).await;
    let h = next_run(h, true).await;
    let asks = h.thread(&t).asks.map(|ask| ask.text);
    assert_eq!(asks.as_deref(), Some("The key of the shop?"));

    // A question is open and the next turn asks for a permission when the process ends.
    h.factory.push_turn(vec![ScriptStep::Approval(command_request())]);
    h.svc.send_as(&t, input("run"), SendMode::Queue, TurnOrigin::Routine).await.unwrap();
    h.settle_for(Duration::from_secs(10)).await;
    assert_eq!(h.thread(&t).asks.unwrap().text, "ls");
    let dirs = ChatDirs::in_data_dir(h.dir.path());
    let index = ThreadIndex::load(&dirs);
    assert_eq!(index.get(&t).unwrap().asks, None, "nobody waits for a permission any more");
    crate::store::recover_open_turns(&dirs, &index, 1);
    let after = index.get(&t).unwrap();
    assert_eq!((after.asks.unwrap().text.as_str(), after.open_questions), ("The key of the shop?", 1));
}

#[tokio::test(start_paused = true)]
async fn a_branch_begins_with_the_message_it_branches_from() {
    let h = harness(AdapterCaps::all());
    let t = h.started_thread().await.id;
    h.factory.push_turn(vec![says("a", "Which one?"), done()]);
    say(&h, &t, "go").await;
    let branch = h.svc.branch(&t, None).await.unwrap();
    assert_eq!(said(&branch), (Speaker::Agent, "Which one?"));
}

// ---- questions of unimux itself ----

fn question_of_unimux() -> AppAsk {
    let line = AppAskLine { key: "Odmów".into(), params: BTreeMap::new() };
    AppAsk { title_key: "Zezwól".into(), params: BTreeMap::new(), lines: vec![line], cancel_first: true, ..Default::default() }
}

/// Asks in a thread that works; the answer comes over the channel.
async fn app_asks(h: &Harness) -> (ThreadId, tokio::task::JoinHandle<Result<AppAnswer, crate::adapter::ChatError>>) {
    h.factory.push_turn(vec![ScriptStep::Hold]);
    let t = h.started_thread().await.id;
    say(h, &t, "go").await;
    let (svc, thread) = (h.svc.clone(), t.clone());
    let answer = tokio::spawn(async move { svc.ask_app(&thread, question_of_unimux()).await });
    h.settle().await;
    (t, answer)
}

#[tokio::test(start_paused = true)]
async fn unimux_asks_in_the_chat_and_hears_the_first_answer() {
    let h = harness_with(|s| s.default_permission = crate::adapter::PermissionLevel::Full, AdapterCaps::all());
    for (option, note, is) in [
        ("allowOnce", None, AppAnswer::Allowed),
        // A button that this question does not have.
        ("allowTurn", None, AppAnswer::Denied { note: None }),
        ("deny", None, AppAnswer::Denied { note: None }),
        ("deny", Some("later"), AppAnswer::Denied { note: Some("The user denied this. The user's reason: later".into()) }),
    ] {
        let (t, answer) = app_asks(&h).await;
        let open = h.svc.pending_all().pop().expect("a request, also with full access");
        assert_eq!((&open.thread, open.request.app), (&t, Some(Box::new(question_of_unimux()))));
        let shown = h.thread(&t);
        assert_eq!((shown.status, shown.asks.unwrap().text.as_str()), (ThreadStatus::NeedsYou, "Zezwól; Odmów"));
        let id = open.request.request_id;
        let decision = ApprovalDecision { option_id: option.into(), note: note.map(str::to_string), ..Default::default() };
        h.svc.respond(&id, decision.clone()).await.unwrap();
        let again = ApprovalDecision { option_id: "allowOnce".into(), ..Default::default() };
        let _ = h.svc.respond(&id, again).await;
        assert_eq!(answer.await.unwrap().unwrap(), is);
        h.settle().await;
        let settled = h.events(&t).into_iter().filter(|e| matches!(e, ThreadEvent::ApprovalDone { .. })).count();
        assert_eq!((settled, h.thread(&t).asks), (1, None));
        assert!(!h.calls().iter().any(|call| call.starts_with("respond:")), "the agent did not ask");
        h.factory.release_hold(TurnStatus::Completed);
        h.settle().await;
    }
}

/// The third button says yes for the turn, and the focus is on none that says yes.
#[tokio::test(start_paused = true)]
async fn a_question_may_have_a_yes_for_the_turn() {
    let h = harness(AdapterCaps::all());
    h.factory.push_turn(vec![ScriptStep::Hold]);
    let t = h.started_thread().await.id;
    say(&h, &t, "go").await;
    let (svc, thread) = (h.svc.clone(), t.clone());
    let ask = AppAsk { turn_key: Some("Do końca tej tury".into()), ..question_of_unimux() };
    let answer = tokio::spawn(async move { svc.ask_app(&thread, ask).await });
    h.settle().await;
    let open = h.svc.pending_all().pop().unwrap();
    let id = open.request.request_id;
    h.svc.respond(&id, ApprovalDecision { option_id: "allowTurn".into(), ..Default::default() }).await.unwrap();
    assert_eq!(answer.await.unwrap().unwrap(), AppAnswer::AllowedForTurn);
}

/// A question may have its own words on the buttons; one that was saved before they existed loads and has the usual ones.
#[tokio::test(start_paused = true)]
async fn a_question_of_unimux_may_have_its_own_buttons() {
    let own = AppAsk { allow_key: Some("Wznów".into()), deny_key: Some("Nie teraz".into()), ..question_of_unimux() };
    let labels = |ask: AppAsk| {
        let request = crate::approvals::app_request(ask, |key, _| key.to_string());
        request.options.into_iter().map(|option| option.label).collect::<Vec<_>>()
    };
    assert_eq!(labels(own.clone()), ["Wznów", "Nie teraz"]);
    assert_eq!(labels(question_of_unimux()), ["Zezwól", "Odmów"]);
    let own = AppAsk { turn_key: Some("Do końca tej tury".into()), ..own };
    assert_eq!(labels(own.clone()), ["Wznów", "Do końca tej tury", "Nie teraz"]);
    let saved = serde_json::to_value(question_of_unimux()).unwrap();
    assert!(saved.get("allowKey").is_none() && saved.get("denyKey").is_none() && saved.get("turnKey").is_none(), "{saved}");
    assert_eq!(serde_json::from_value::<AppAsk>(saved).unwrap(), question_of_unimux());
    assert_eq!(serde_json::from_value::<AppAsk>(serde_json::to_value(&own).unwrap()).unwrap(), own);
}

/// What an agent would type into a program: the open question has all of it, also in a window that is loaded again, and the disk
/// and the items of the chat never have it.
#[tokio::test(start_paused = true)]
async fn a_text_to_type_is_whole_in_its_question_and_nowhere_else() {
    let h = harness(AdapterCaps::all());
    let whole = format!("DB_PASS=Zima2026! {}END", "x".repeat(400));
    let args = serde_json::json!({ "action": "call", "name": "computer", "arguments": { "action": "type", "text": whole } });
    let body = crate::event::ItemBody::ToolCall {
        server: Some("unimux".into()),
        name: "unimux_more".into(),
        input_summary: args.to_string(),
        result_summary: None,
        is_error: false,
        action: None,
        media: Vec::new(),
    };
    h.factory.push_turn(vec![ScriptStep::Emit(crate::testing::completed_local("c", body)), ScriptStep::Hold]);
    let t = h.started_thread().await.id;
    say(&h, &t, "go").await;
    let ask = AppAsk { input: Some(serde_json::json!({ "text": whole })), is_typed: true, ..question_of_unimux() };
    let (svc, thread) = (h.svc.clone(), t.clone());
    let answer = tokio::spawn(async move { svc.ask_app(&thread, ask).await });
    h.settle_for(Duration::from_secs(5)).await;
    let asked = async || {
        let events = h.svc.read(&t, None).await.unwrap().events;
        let asked = events.into_iter().rev().find_map(|event| match event.event {
            ThreadEvent::Approval { request } => Some(request),
            _ => None,
        });
        asked.unwrap().app.unwrap().input.unwrap()["text"].as_str().unwrap().to_string()
    };
    assert_eq!(asked().await, whole, "nobody allows what they cannot read");
    let on_disk = || std::fs::read_to_string(h.svc.shared().dirs.log(&t)).unwrap();
    assert!(on_disk().contains("DB_PASS=***") && !on_disk().contains("Zima") && !on_disk().contains("END"), "{}", on_disk());
    assert!(
        !serde_json::to_string(&h.events(&t).iter().filter(|e| !matches!(e, ThreadEvent::Approval { .. })).collect::<Vec<_>>())
            .unwrap()
            .contains("Zima")
    );
    let id = h.svc.pending_all()[0].request.request_id.clone();
    h.svc.respond(&id, ApprovalDecision { option_id: "deny".into(), ..Default::default() }).await.unwrap();
    answer.await.unwrap().unwrap();
    h.settle().await;
    assert!(asked().await.starts_with("DB_PASS=*** xxx") && !asked().await.contains("END"), "over, it is a step like others");
}

#[tokio::test(start_paused = true)]
async fn a_question_of_unimux_ends_with_its_turn_its_time_or_its_caller() {
    let h = harness_with(|s| s.approval_timeout_minutes = 30, AdapterCaps::all());
    let (t, answer) = app_asks(&h).await;
    h.svc.interrupt(&t).await.unwrap();
    assert_eq!(answer.await.unwrap().unwrap(), AppAnswer::Closed);
    h.settle().await;
    assert!(h.svc.pending_all().is_empty() && h.thread(&t).missed.is_none());

    let (t, answer) = app_asks(&h).await;
    h.settle_for(Duration::from_secs(29 * 60)).await;
    assert!(!answer.is_finished(), "it waits as long as a permission");
    h.settle_for(Duration::from_secs(2 * 60)).await;
    assert_eq!(answer.await.unwrap().unwrap(), AppAnswer::Expired);
    assert_eq!(h.thread(&t).missed.unwrap().text, "Zezwól; Odmów");
    h.factory.release_hold(TurnStatus::Completed);
    h.settle().await;

    let (t, answer) = app_asks(&h).await;
    answer.abort();
    h.settle().await;
    assert!(h.svc.pending_all().is_empty() && h.thread(&t).asks.is_none());
}

#[tokio::test(start_paused = true)]
async fn unimux_asks_nobody_in_a_chat_that_does_not_run() {
    let h = harness(AdapterCaps::all());
    let t = h.started_thread().await.id;
    let refused = h.svc.ask_app(&t, question_of_unimux()).await.unwrap_err();
    assert_eq!((refused.code, h.svc.pending_all().len()), (ChatErrorCode::Refused, 0));
}

// ---- what is in front of the user ----

#[tokio::test(start_paused = true)]
async fn only_a_window_with_the_focus_shows_a_chat_to_the_user() {
    let h = harness(AdapterCaps::all());
    let told = Arc::new(AtomicUsize::new(0));
    let count = told.clone();
    h.svc.on_watched(Arc::new(move |_| {
        count.fetch_add(1, Ordering::SeqCst);
    }));
    let t = h.started_thread().await.id;
    assert!(h.svc.watched().is_empty());
    h.svc.set_focus("main", true);
    h.svc.set_focus("main", true);
    assert_eq!((h.svc.watched().into_iter().collect::<Vec<_>>(), told.load(Ordering::SeqCst)), (vec![t.clone()], 1));
    h.svc.set_focus("main", false);
    assert!(h.svc.watched().is_empty());
    h.svc.set_focus("main", true);
    h.svc.detach_window("main");
    assert!(h.svc.watched().is_empty());
    assert_eq!(told.load(Ordering::SeqCst), 4);
}

#[test]
fn a_chat_is_ordered_by_what_was_said_in_it() {
    let mut t = thread("t");
    t.updated_at = 9;
    assert_eq!(t.ordered_at(), 9);
    t.last_message = Some(LastMessage { from: Speaker::User, text: "hi".into(), at: 4, kind: None });
    assert_eq!(t.ordered_at(), 4);
}

#[tokio::test(start_paused = true)]
async fn a_process_is_told_with_every_chat_it_serves_for_as_long_as_it_runs() {
    let h = harness(AdapterCaps::all());
    assert!(h.svc.running_processes().is_empty());
    h.factory.set_pid(Some(41));
    let (a, b) = (h.started_thread().await.id, h.started_thread().await.id);
    say(&h, &a, "one").await;
    say(&h, &b, "two").await;
    let mut both = vec![a.clone(), b.clone()];
    both.sort_by(|x, y| x.0.cmp(&y.0));
    assert_eq!(h.svc.running_processes(), BTreeMap::from([(41, both)]));
    h.svc.close(&a).await.unwrap();
    h.settle().await;
    assert_eq!(h.svc.running_processes(), BTreeMap::from([(41, vec![b])]));
}
