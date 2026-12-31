//! The main chat of an agent, its threads, and threads that wait for a free session.
use super::tests::next_run;
use crate::adapter::{AdapterCaps, ChatErrorCode, SendMode};
use crate::event::{QueuedMessage, ThreadEvent, TurnOrigin, TurnStatus};
use crate::ids::ThreadId;
use crate::testing::{FakeDeps, Harness, ScriptStep, agent_message_local, harness, harness_deps, input, pid};
use crate::thread::{ChatThread, Standstill, StartPlace, StartThreadRequest, ThreadFilter, WhenFull};

fn wanted(text: &str) -> StartThreadRequest {
    let first = (!text.is_empty()).then(|| input(text));
    StartThreadRequest { project_id: "p1".into(), provider: Some(pid("claude")), initial_message: first, ..Default::default() }
}

async fn main_chat(h: &Harness, text: &str) -> ChatThread {
    h.svc.start(StartThreadRequest { place: StartPlace::Main, ..wanted(text) }).await.unwrap()
}

/// A thread that may wait for a free session.
async fn waiting(h: &Harness, text: &str) -> ThreadId {
    h.deps.advance_clock(1);
    h.svc.start(StartThreadRequest { when_full: WhenFull::Wait, ..wanted(text) }).await.unwrap().id
}

fn sent(h: &Harness) -> Vec<String> {
    h.calls().iter().filter_map(|c| c.strip_prefix("send:queue:")).map(str::to_string).collect()
}

fn queue(h: &Harness, t: &ThreadId) -> Vec<QueuedMessage> {
    let items = |e| if let ThreadEvent::QueueChanged { items } = e { Some(items) } else { None };
    h.events(t).into_iter().rev().find_map(items).unwrap_or_default()
}

fn one_session() -> Harness {
    harness_deps(FakeDeps::default().with_settings(|s| s.max_live_sessions = 1), AdapterCaps::all())
}

/// A thread that works and takes the only session.
async fn busy(h: &Harness) -> ThreadId {
    h.factory.push_turn(vec![ScriptStep::Hold]);
    let t = h.svc.start(wanted("long")).await.unwrap().id;
    h.settle().await;
    t
}

#[tokio::test(start_paused = true)]
async fn an_agent_has_one_main_chat_in_a_project_and_only_the_user_makes_it() {
    let h = harness(AdapterCaps::all());
    let (first, second) = tokio::join!(main_chat(&h, ""), main_chat(&h, ""));
    assert_eq!([first.is_main, second.is_main].iter().filter(|is_main| **is_main).count(), 1);
    let of_agent = StartThreadRequest {
        place: StartPlace::Main,
        origin: Some(TurnOrigin::Agent),
        provider: Some(pid("codex")),
        ..wanted("")
    };
    assert!(!h.svc.start(of_agent).await.unwrap().is_main);

    // It begins anew: the old one goes to the archive, and brought back it is a thread.
    let old = if first.is_main { first } else { second };
    h.svc.archive(&old.id, true).await.unwrap();
    assert!(main_chat(&h, "").await.is_main);
    h.svc.archive(&old.id, false).await.unwrap();
    let back = h.thread(&old.id);
    assert!(!back.archived && !back.is_main);
}

#[tokio::test(start_paused = true)]
async fn a_main_chat_is_never_archived_by_its_age_nor_to_make_room() {
    use crate::thread_rules::MAX_OPEN_PER_AGENT;

    let h = harness_deps(FakeDeps::default().with_settings(|s| s.archive_after_days = 1), AdapterCaps::all());
    let main = main_chat(&h, "").await.id;
    h.deps.advance_clock(10);
    let old = h.svc.start(wanted("")).await.unwrap().id;
    h.svc.draft_threads("main", Default::default());
    for _ in 0..MAX_OPEN_PER_AGENT - 1 {
        h.deps.advance_clock(10);
        h.svc.start(wanted("")).await.unwrap();
    }
    assert!(h.thread(&old).archived && !h.thread(&main).archived);
    h.deps.advance_clock(5 * 86_400_000);
    h.svc.shared.archive_idle();
    let open = h.svc.list(&ThreadFilter::default());
    assert_eq!(open.into_iter().map(|t| t.id).collect::<Vec<_>>(), [main]);
}

#[tokio::test(start_paused = true)]
async fn threads_wait_for_a_free_session_and_start_in_their_order() {
    let h = one_session();
    let working = busy(&h).await;
    let (one, two) = (waiting(&h, "one").await, waiting(&h, "two").await);
    h.settle().await;
    assert_eq!(sent(&h), ["long"]);
    for (t, text) in [(&one, "one"), (&two, "two")] {
        let thread = h.thread(t);
        assert_eq!((thread.waits_for_place, thread.standstill, thread.title.as_str()), (true, None, text));
        assert_eq!(queue(&h, t).len(), 1);
    }
    // What the user adds waits behind it.
    h.svc.send(&one, input("and this"), SendMode::Queue).await.unwrap();

    h.factory.push_turn(vec![ScriptStep::Hold]);
    h.factory.release_hold(TurnStatus::Completed);
    h.settle().await;
    assert_eq!(sent(&h), ["long", "one"]);
    assert_eq!((h.thread(&one).waits_for_place, h.thread(&two).waits_for_place), (false, true));
    h.factory.release_hold(TurnStatus::Completed);
    h.settle().await;
    assert_eq!(sent(&h), ["long", "one", "and this", "two"]);
    assert!(!h.thread(&two).waits_for_place && queue(&h, &two).is_empty());
    assert!(!h.thread(&working).archived);

    // Without the wish it is refused as before.
    h.factory.push_turn(vec![ScriptStep::Hold]);
    h.svc.send(&working, input("more"), SendMode::Queue).await.unwrap();
    h.settle().await;
    assert_eq!(h.svc.start(wanted("no")).await.unwrap_err().code, ChatErrorCode::CapReached);
}

#[tokio::test(start_paused = true)]
async fn a_thread_that_waits_starts_after_the_next_start_of_unimux() {
    let h = one_session();
    busy(&h).await;
    let (one, gone) = (waiting(&h, "one").await, waiting(&h, "gone").await);
    // The user took the message out, or put the thread away.
    h.svc.set_queue(&gone, Vec::new()).await.unwrap();
    h.settle().await;
    assert!(!h.thread(&gone).waits_for_place);
    let away = waiting(&h, "away").await;
    h.svc.archive(&away, true).await.unwrap();
    assert!(!h.thread(&away).waits_for_place);

    let next = next_run(h, true).await;
    let waits = next.svc.thread(&one).unwrap();
    assert_eq!((waits.waits_for_place, waits.standstill), (true, None));
    next.svc.startup_sweep();
    next.settle().await;
    assert_eq!(sent(&next), ["long", "one"]);
    assert!(!next.svc.thread(&one).unwrap().waits_for_place);
}

#[tokio::test(start_paused = true)]
async fn a_thread_that_waited_says_why_it_could_not_start() {
    let h = one_session();
    busy(&h).await;
    let t = waiting(&h, "one").await;
    h.deps.set_binary(None);
    h.factory.release_hold(TurnStatus::Completed);
    h.settle().await;
    let thread = h.thread(&t);
    assert_eq!((thread.waits_for_place, thread.standstill), (false, Some(Standstill::Queue)));
    assert_eq!(queue(&h, &t).len(), 1);
    assert!(h.events(&t).iter().any(|e| matches!(e, ThreadEvent::Notice { .. })));
}

#[tokio::test(start_paused = true)]
async fn the_answer_of_a_thread_goes_to_the_main_chat_only_when_the_user_passes_it_on() {
    let h = harness(AdapterCaps::all());
    h.factory.push_turn(vec![ScriptStep::Emit(agent_message_local("a", "It is **done**.\n\nTwo files."))]);
    let t = h.svc.start(wanted("look")).await.unwrap().id;
    h.settle().await;
    assert_eq!(sent(&h), ["look"]);
    let asked = "> It is **done**.\n>\n> Two files.\n\nWynik wątku „look”. Działaj dalej na jego podstawie.";
    // Without a main chat it makes one.
    let main = h.svc.pass_on(&t).await.unwrap();
    h.settle().await;
    assert!(main != t && h.thread(&main).is_main);
    assert_eq!(sent(&h), ["look", asked]);
    assert_eq!(h.svc.pass_on(&t).await.unwrap(), main);
    h.settle().await;
    assert_eq!(sent(&h), ["look", asked, asked]);

    let empty = h.svc.start(wanted("")).await.unwrap().id;
    for refused in [&main, &empty, &ThreadId("gone".into())] {
        assert_eq!(h.svc.pass_on(refused).await.unwrap_err().code, ChatErrorCode::Refused);
    }
}
