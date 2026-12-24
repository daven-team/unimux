//! The newest page of a thread while its turn runs: the streamed text so far and the point of the wire it covers.
use std::sync::Arc;
use std::time::Duration;

use parking_lot::Mutex;
use unimux_chat::testing::{
    FakeDeps, ScriptStep, ScriptedFactory, agent_message_local, command_request, input, pid, text_delta_local,
};
use unimux_chat::{
    AdapterCaps, ApprovalDecision, ChatItem, ChatService, ChatThread, ChatWireBatch, ItemBody, ItemId, PersistedEvent, SendMode,
    StartThreadRequest, ThreadEvent, ThreadPage, TurnId, TurnStatus, WireSink,
};

/// Keeps every batch the window `main` got.
#[derive(Default)]
struct Rec(Mutex<Vec<ChatWireBatch>>);

impl WireSink for Rec {
    fn post(&self, batch: &ChatWireBatch) {
        self.0.lock().push(batch.clone());
    }
}

struct Harness {
    service: Arc<ChatService>,
    factory: Arc<ScriptedFactory>,
    rec: Arc<Rec>,
    _dir: tempfile::TempDir,
}

impl Harness {
    fn new() -> Harness {
        let dir = tempfile::tempdir().unwrap();
        let factory = ScriptedFactory::new(AdapterCaps::all());
        let service = ChatService::with_factory(Arc::new(FakeDeps::default()), dir.path().to_path_buf(), factory.clone());
        let rec = Arc::new(Rec::default());
        service.attach_window("main", rec.clone());
        Harness { service, factory, rec, _dir: dir }
    }

    /// A thread on screen whose turn plays `steps`.
    async fn start_and_send(&self, steps: Vec<ScriptStep>) -> ChatThread {
        self.factory.push_turn(steps);
        let request = StartThreadRequest { project_id: "p1".into(), provider: Some(pid("claude")), ..Default::default() };
        let thread = self.service.start(request).await.unwrap();
        self.service.set_visible("main", Some(thread.id.clone()));
        self.service.send(&thread.id, input("hello"), SendMode::Queue).await.unwrap();
        self.settle().await;
        thread
    }

    async fn settle(&self) {
        tokio::time::sleep(Duration::from_millis(100)).await;
    }

    fn last_wire_seq(&self) -> u64 {
        self.rec.0.lock().last().map_or(0, |b| b.seq)
    }

    /// The events of the batches after `seq`.
    fn events_after(&self, seq: u64) -> Vec<ThreadEvent> {
        let batches = self.rec.0.lock();
        batches.iter().filter(|b| b.seq > seq).flat_map(|b| &b.threads).flat_map(|t| t.events.clone()).collect()
    }
}

fn message_started(key: &str) -> ThreadEvent {
    ThreadEvent::ItemStarted {
        item: ChatItem {
            id: ItemId(format!("local:{key}")),
            turn_id: TurnId(String::new()),
            started_at: 1,
            ended_at: None,
            body: ItemBody::AgentMessage { text: String::new(), media: Vec::new() },
        },
    }
}

fn running_text(event: &ThreadEvent) -> Option<&str> {
    match event {
        ThreadEvent::ItemStarted { item: ChatItem { body: ItemBody::AgentMessage { text, .. }, .. } } => Some(text),
        _ => None,
    }
}

/// The texts of the messages the page shows as running.
fn running_texts(page: &ThreadPage) -> Vec<&str> {
    page.events.iter().filter_map(|e| running_text(&e.event)).collect()
}

#[tokio::test(start_paused = true)]
async fn tail_page_includes_the_live_turn_and_its_wire_seq() {
    let h = Harness::new();
    let steps =
        [message_started("m"), text_delta_local("m", "Hel"), text_delta_local("m", "lo")].map(ScriptStep::Emit).into_iter();
    let thread = h.start_and_send(steps.chain([ScriptStep::Hold]).collect()).await;

    let page = h.service.read(&thread.id, None).await.unwrap();
    assert_eq!(page.wire_seq, Some(h.last_wire_seq()));
    assert_eq!(running_texts(&page), ["Hello"], "the in-flight message carries the text so far");
    let types: Vec<_> = page.events.iter().map(|e| e.event.type_name()).collect();
    assert_eq!(types, ["sessionReady", "turnStarted", "userMessage", "itemStarted"]);

    h.factory.release_hold(TurnStatus::Completed);
    h.settle().await;
    let page = h.service.read(&thread.id, None).await.unwrap();
    assert_eq!(page.events.last().unwrap().event.type_name(), "turnEnded");
    assert_eq!(page.wire_seq, Some(h.last_wire_seq()));
}

#[tokio::test(start_paused = true)]
async fn a_page_and_the_batches_after_it_hold_every_event_once() {
    let h = Harness::new();
    let thread = h.start_and_send(vec![ScriptStep::Hold]).await;
    h.service.rename(&thread.id, "one".into()).await.unwrap();
    // The first title still waits in the wire: its batch must not take the second one along.
    let page = h.service.read(&thread.id, None).await.unwrap();
    h.service.rename(&thread.id, "two".into()).await.unwrap();
    h.settle().await;

    let title = |e: &ThreadEvent| match e {
        ThreadEvent::TitleChanged { title, .. } => Some(title.clone()),
        _ => None,
    };
    assert_eq!(page.events.iter().filter_map(|e| title(&e.event)).collect::<Vec<_>>(), ["one"]);
    let later = h.events_after(page.wire_seq.unwrap());
    assert_eq!(later.iter().filter_map(title).collect::<Vec<_>>(), ["two"]);
}

#[tokio::test(start_paused = true)]
async fn an_item_that_started_before_the_page_is_still_on_it() {
    let h = Harness::new();
    let mut steps = vec![ScriptStep::Emit(message_started("m")), ScriptStep::Emit(text_delta_local("m", "long"))];
    steps.extend((0..250).map(|i| ScriptStep::Emit(agent_message_local(&format!("n{i}"), "x"))));
    steps.push(ScriptStep::Hold);
    let thread = h.start_and_send(steps).await;

    let page = h.service.read(&thread.id, None).await.unwrap();
    assert!(page.has_older);
    assert_eq!(running_text(&page.events[0].event), Some("long"));
    assert_eq!(page.events[0].seq, page.events[1].seq);
    let older = h.service.read(&thread.id, page.cursor).await.unwrap();
    assert_eq!(older.wire_seq, None);
    assert_eq!(older.events.last().unwrap().seq + 1, page.events[1].seq);
}

#[tokio::test(start_paused = true)]
async fn a_long_turn_does_not_push_the_session_and_the_queue_off_the_page() {
    let h = Harness::new();
    let mut steps = vec![ScriptStep::Approval(command_request())];
    steps.extend((0..250).map(|i| ScriptStep::Emit(agent_message_local(&format!("n{i}"), "x"))));
    steps.push(ScriptStep::Hold);
    let thread = h.start_and_send(steps).await;
    h.service.send(&thread.id, input("later"), SendMode::Queue).await.unwrap();
    let approval = |e: &PersistedEvent| match &e.event {
        ThreadEvent::Approval { request } => Some(request.request_id.clone()),
        _ => None,
    };
    let request = h.service.read(&thread.id, None).await.unwrap().events.iter().find_map(approval).unwrap();
    let decision = ApprovalDecision { option_id: "allow".into(), note: None, answers: None, updated_input: None };
    h.service.respond(&request, decision).await.unwrap();
    h.settle().await;

    let page = h.service.read(&thread.id, None).await.unwrap();
    assert!(page.has_older);
    let count = |name: &str| page.events.iter().filter(|e| e.event.type_name() == name).count();
    assert_eq!((count("sessionReady"), count("queueChanged")), (1, 1));
    let queued = page.events.iter().find_map(|e| match &e.event {
        ThreadEvent::QueueChanged { items } => Some(items.iter().map(|m| m.text.clone()).collect::<Vec<_>>()),
        _ => None,
    });
    assert_eq!(queued, Some(vec!["later".to_string()]));
    let older = h.service.read(&thread.id, page.cursor).await.unwrap();
    assert_eq!(older.events.last().unwrap().seq + 1, page.events[0].seq, "the first event keeps the place of the page");
}

#[tokio::test(start_paused = true)]
async fn a_window_that_comes_back_gets_the_whole_text_so_far() {
    let h = Harness::new();
    let steps = [message_started("m"), text_delta_local("m", "Hello")].map(ScriptStep::Emit).into_iter();
    let thread = h.start_and_send(steps.chain([ScriptStep::Hold]).collect()).await;
    h.service.set_visible("main", None);
    let before = h.last_wire_seq();
    h.service.set_visible("main", Some(thread.id.clone()));
    h.settle().await;
    let caught_up = h.events_after(before);
    assert_eq!(caught_up.iter().map(running_text).collect::<Vec<_>>(), [Some("Hello")], "a start replaces, a delta would repeat");
}
