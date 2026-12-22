//! A `usage` event on its way through the service: its cost, the totals of the thread and what the ledger's sink gets.
use std::sync::Arc;
use std::time::Duration;

use parking_lot::Mutex;
use unimux_chat::testing::{FakeDeps, ScriptStep, ScriptedFactory, input, pid};
use unimux_chat::{
    AdapterCaps, ChatService, ChatThread, CostSource, SendMode, StartThreadRequest, ThreadEvent, ThreadId, TurnId, TurnStatus,
    UsageEventSource,
};
use unimux_core::usage::{TokenCounts, TurnActivity, UsageObservation, UsageSink};

/// Keeps what the ledger would get.
#[derive(Default)]
struct Sink {
    observations: Mutex<Vec<UsageObservation>>,
    activities: Mutex<Vec<TurnActivity>>,
}

impl UsageSink for Sink {
    fn observe(&self, batch: Vec<UsageObservation>) {
        self.observations.lock().extend(batch);
    }

    fn activity(&self, activity: TurnActivity) {
        self.activities.lock().push(activity);
    }
}

impl Sink {
    /// The turn number and `has_usage` of every activity, in order.
    fn turns(&self, thread: &ThreadId) -> Vec<(String, bool)> {
        let activities = self.activities.lock();
        assert!(activities.iter().all(|a| a.thread_id == thread.0));
        activities.iter().map(|a| (a.turn_id.rsplit(':').next().unwrap().to_string(), a.has_usage)).collect()
    }
}

struct Harness {
    service: Arc<ChatService>,
    deps: Arc<FakeDeps>,
    factory: Arc<ScriptedFactory>,
    sink: Arc<Sink>,
    _dir: tempfile::TempDir,
}

impl Harness {
    fn with_usage(estimate: Option<f64>) -> Harness {
        let dir = tempfile::tempdir().unwrap();
        let sink = Arc::new(Sink::default());
        let deps = Arc::new(FakeDeps::default().with_usage_sink(sink.clone()));
        deps.set_estimate(estimate);
        let factory = ScriptedFactory::new(AdapterCaps::all());
        let service = ChatService::with_factory(deps.clone(), dir.path().to_path_buf(), factory.clone());
        Harness { service, deps, factory, sink, _dir: dir }
    }

    async fn start(&self, provider: &str) -> ThreadId {
        let request = StartThreadRequest { project_id: "p1".into(), provider: Some(pid(provider)), ..Default::default() };
        self.service.start(request).await.unwrap().id
    }

    /// A turn of `thread` in which the provider sends `events`.
    async fn turn(&self, thread: &ThreadId, events: Vec<ThreadEvent>) {
        let end = ScriptStep::EndTurn(TurnStatus::Completed);
        self.factory.push_turn(events.into_iter().map(ScriptStep::Emit).chain([end]).collect());
        self.service.send(thread, input("hi"), SendMode::Queue).await.unwrap();
        tokio::time::sleep(Duration::from_millis(100)).await;
    }

    fn thread(&self, id: &ThreadId) -> ChatThread {
        self.service.list(&Default::default()).into_iter().find(|t| &t.id == id).unwrap()
    }

    /// The cost and its source of every `usage` event in the log of `thread`.
    async fn costs(&self, thread: &ThreadId) -> Vec<(Option<f64>, Option<CostSource>)> {
        let page = self.service.read(thread, None).await.unwrap();
        let cost = |e: &ThreadEvent| match e {
            ThreadEvent::Usage { cost_usd, cost_source, .. } => Some((*cost_usd, *cost_source)),
            _ => None,
        };
        page.events.iter().filter_map(|e| cost(&e.event)).collect()
    }
}

fn usage(output: u64, reported_cost_usd: Option<f64>) -> ThreadEvent {
    ThreadEvent::Usage {
        turn_id: TurnId(String::new()),
        model: "m".into(),
        tokens: TokenCounts { output: Some(output), ..Default::default() },
        reported_cost_usd,
        source: UsageEventSource::ProviderEvent,
        cost_usd: None,
        cost_source: None,
    }
}

#[tokio::test(start_paused = true)]
async fn the_usage_event_carries_the_turn_cost_and_reaches_the_sink() {
    let h = Harness::with_usage(Some(0.5));
    let thread = h.start("opencode").await;
    h.turn(&thread, vec![usage(10, None)]).await;

    assert_eq!(h.costs(&thread).await, [(Some(0.5), Some(CostSource::Estimate))]);
    let info = h.thread(&thread);
    assert_eq!((info.cost_usd, info.tokens.unwrap().output), (Some(0.5), Some(10)));
    let observations = h.sink.observations.lock();
    let [o] = &observations[..] else { panic!("{observations:?}") };
    assert_eq!(o.dedupe_key, format!("agent:opencode:{thread}:{thread}:1:1"));
    assert_eq!((&o.session_id, &o.project_id), (&info.provider_session_id, &Some("p1".into())));
    assert_eq!(h.sink.turns(&thread), [("1".into(), true)]);
}

#[tokio::test(start_paused = true)]
async fn the_thread_total_is_marked_partial_after_a_turn_without_a_price() {
    let h = Harness::with_usage(Some(0.5));
    let thread = h.start("opencode").await;
    h.turn(&thread, vec![usage(1, Some(0.25)), usage(2, None)]).await;
    assert_eq!(h.thread(&thread).cost_usd, Some(0.75));
    h.turn(&thread, Vec::new()).await;
    let info = h.thread(&thread);
    assert_eq!((info.cost_usd, info.cost_partial), (Some(0.75), false), "a turn without usage has nothing to price");

    h.deps.set_estimate(None);
    h.turn(&thread, vec![usage(4, None)]).await;
    let info = h.thread(&thread);
    assert_eq!((info.cost_usd, info.cost_partial), (Some(0.75), true));
    h.turn(&thread, vec![usage(8, Some(1.0))]).await;
    let info = h.thread(&thread);
    assert_eq!((info.cost_usd, info.cost_partial, info.tokens.unwrap().output), (Some(1.75), true, Some(15)));

    let expected = [
        (Some(0.25), Some(CostSource::Reported)),
        (Some(0.5), Some(CostSource::Estimate)),
        (None, None),
        (Some(1.0), Some(CostSource::Reported)),
    ];
    assert_eq!(h.costs(&thread).await, expected);
    let keys: Vec<String> = h.sink.observations.lock().iter().map(|o| o.dedupe_key.clone()).collect();
    let key = |end: &str| format!("agent:opencode:{thread}:{thread}:{end}");
    assert_eq!(keys, [key("1:1"), key("1:2"), key("3:1"), key("4:1")]);
    assert_eq!(h.sink.turns(&thread), [("1".into(), true), ("2".into(), false), ("3".into(), true), ("4".into(), true)]);
}

#[tokio::test(start_paused = true)]
async fn usage_of_a_provider_with_transcripts_is_priced_but_not_observed() {
    let h = Harness::with_usage(Some(0.5));
    let thread = h.start("claude").await;
    h.turn(&thread, vec![usage(10, None)]).await;
    assert_eq!(h.thread(&thread).cost_usd, Some(0.5));
    assert!(h.sink.observations.lock().is_empty());
    assert_eq!(h.sink.turns(&thread), [("1".into(), true)]);
}

#[tokio::test(start_paused = true)]
async fn usage_that_comes_after_the_turn_still_counts_for_it() {
    let h = Harness::with_usage(Some(0.5));
    let thread = h.start("opencode").await;
    let ended = ThreadEvent::TurnEnded { turn_id: TurnId(String::new()), status: TurnStatus::Completed, duration_ms: 1 };
    h.turn(&thread, vec![ended, usage(10, None)]).await;
    assert_eq!(h.sink.observations.lock()[0].dedupe_key, format!("agent:opencode:{thread}:{thread}:1:1"));
    assert_eq!(h.sink.turns(&thread), [("1".into(), false), ("1".into(), true)]);
}
