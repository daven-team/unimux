use super::*;

use unimux_chat::testing::{FakeDeps, ScriptStep, ScriptedFactory, agent_message_local, text_delta_local};
use unimux_chat::{AdapterCaps, TurnStatus};
use unimux_core::dev_overrides::DevOverrides;
use unimux_ipc::{Caller, Contract, Reply, Router};

use crate::chat_wiring::tests::{TestContext, test_context_with};

struct TestRouter(Router);

impl TestRouter {
    async fn invoke_json(&self, channel: &str, args: Vec<Value>) -> Result<Value, IpcError> {
        match self.0.invoke(call(channel, args)).await? {
            Reply::Json(v) => Ok(v),
            other => panic!("{channel} answered {other:?}"),
        }
    }
}

fn call(channel: &str, args: Vec<Value>) -> Call {
    Call::new(channel, Caller::new("main", "http://tauri.localhost/index.html"), args)
}

/// The chat domain on a scratch app context whose environment holds `env`.
fn router_for(env: &[(&str, &str)]) -> (TestContext, TestRouter) {
    let get = |name: &str| env.iter().find(|(k, _)| *k == name).map(|(_, v)| v.to_string());
    let ctx = test_context_with(DevOverrides::from_lookup_enabled(true, get), json!({ "version": 1, "projects": [] }));
    let mut builder = RouterBuilder::new(Contract::embedded());
    register(&mut builder, &ctx);
    assert!(builder.errors().is_empty(), "{:?}", builder.errors());
    let router = TestRouter(builder.build(ctx.guard.clone()));
    (ctx, router)
}

fn seed_project(ctx: &AppContext, id: &str) {
    let seed = |state: &Value| {
        let mut next = state.clone();
        next["projects"] = json!([{ "id": id, "name": id, "path": "C:/work/p1", "tabs": [], "archive": [] }]);
        Ok(next)
    };
    ctx.state.change(seed, None, false).unwrap();
}

#[tokio::test]
async fn chat_channels_refuse_while_agent_mode_is_off() {
    let (ctx, router) = router_for(&[]);
    assert_eq!(router.invoke_json("chat:list", vec![]).await.unwrap(), json!([]));
    let r = router.invoke_json("chat:start", vec![json!({ "projectId": "p1" })]).await.unwrap();
    assert_eq!((r["ok"].clone(), r["code"].clone()), (json!(false), json!("refused")));
    assert!(chat_if_running(&ctx).is_none());
}

#[tokio::test]
async fn chat_start_list_and_read_round_trip() {
    let (ctx, router) = router_for(&[("MC_FEATURES", "agentMode=on")]);
    seed_project(&ctx, "p1");
    let r = router.invoke_json("chat:start", vec![json!({ "projectId": "p1", "provider": "claude" })]).await.unwrap();
    assert_eq!(r["ok"], true);
    let id = r["thread"]["id"].as_str().unwrap().to_string();
    assert_eq!(router.invoke_json("chat:list", vec![]).await.unwrap()[0]["id"], json!(id));
    let page = router.invoke_json("chat:read", vec![json!(id), Value::Null]).await.unwrap();
    assert_eq!((page["ok"].clone(), page["page"]["events"].clone()), (json!(true), json!([])));
}

#[tokio::test]
async fn every_chat_channel_answers_while_agent_mode_is_off() {
    let (ctx, router) = router_for(&[]);
    for (channel, value) in [("list", json!([])), ("limits", json!({})), ("models", json!([])), ("diagnostics", json!(""))] {
        assert_eq!(router.invoke_json(&format!("chat:{channel}"), vec![]).await.unwrap(), value, "{channel}");
    }
    let refused = json!({ "ok": false, "code": "refused", "message": "agentMode off" });
    for channel in [
        "start",
        "branch",
        "send",
        "queue",
        "interrupt",
        "respond",
        "close",
        "setModel",
        "setPermission",
        "read",
        "rename",
        "archive",
    ] {
        assert_eq!(router.invoke_json(&format!("chat:{channel}"), vec![]).await.unwrap(), refused, "{channel}");
    }
    router.0.run_send(call("chat:visible", vec![json!("t1")])).await;
    assert!(chat_if_running(&ctx).is_none());
}

#[tokio::test]
async fn service_errors_are_results_and_wrong_arguments_are_rejected() {
    let (_ctx, router) = router_for(&[("MC_FEATURES", "agentMode=on")]);
    let r = router.invoke_json("chat:interrupt", vec![json!("gone")]).await.unwrap();
    assert_eq!((r["ok"].clone(), r["code"].clone()), (json!(false), json!("unknownThread")));
    assert_eq!(router.invoke_json("chat:diagnostics", vec![json!("gone")]).await.unwrap(), json!(""));
    assert_eq!(router.invoke_json("chat:models", vec![json!("nope")]).await.unwrap(), json!([]));
    assert_eq!(router.invoke_json("chat:send", vec![json!("gone")]).await.unwrap_err().code(), "MC_BAD_ARGS");
}

/// The page's end of the port.
#[derive(Default)]
struct Page(Mutex<Vec<Value>>);

impl PortSink for Page {
    fn post_json(&self, message: &Value) -> bool {
        self.0.lock().push(message.clone());
        true
    }
    fn post_bytes(&self, _: &[u8]) -> bool {
        false
    }
}

impl Page {
    /// The types of the events received for `thread`.
    fn event_types(&self, thread: &str) -> Vec<String> {
        let batches = self.0.lock();
        let threads = batches.iter().flat_map(|b| b["threads"].as_array().unwrap());
        let events = threads.filter(|t| t["threadId"] == thread).flat_map(|t| t["events"].as_array().unwrap());
        events.map(|e| e["type"].as_str().unwrap().to_string()).collect()
    }
}

#[tokio::test(start_paused = true)]
async fn the_chat_port_waits_for_the_service_and_streams_to_every_window() {
    let (ctx, router) = router_for(&[("MC_FEATURES", "agentMode=on")]);
    let (main, early, late) = (Arc::new(Page::default()), Arc::new(Page::default()), Arc::new(Page::default()));
    ctx.ports.attach("chat", "main", main.clone()).unwrap();
    ctx.ports.attach("chat", "detached-1", early.clone()).unwrap();
    assert!(chat_if_running(&ctx).is_none(), "an attach does not make the service");

    let factory = ScriptedFactory::new(AdapterCaps::all());
    let chat = ChatService::with_factory(Arc::new(FakeDeps::default()), ctx.data_dir.clone(), factory.clone());
    connect(&ctx, &chat);
    assert!(ctx.chat.set(chat).is_ok());
    ctx.ports.attach("chat", "detached-2", late.clone()).unwrap();
    let settle = || tokio::time::sleep(Duration::from_millis(100));

    let r = router.invoke_json("chat:start", vec![json!({ "projectId": "p1", "provider": "claude" })]).await.unwrap();
    let id = r["thread"]["id"].as_str().unwrap().to_string();
    router.0.run_send(call("chat:visible", vec![json!(id)])).await;
    let turn = |text: &str| {
        vec![
            ScriptStep::Emit(text_delta_local("a", text)),
            ScriptStep::Emit(agent_message_local("a", text)),
            ScriptStep::EndTurn(TurnStatus::Completed),
        ]
    };
    let message = |text: &str| vec![json!(id), json!({ "text": text, "attachments": [] }), json!("queue")];
    factory.push_turn(turn("one"));
    assert_eq!(router.invoke_json("chat:send", message("hi")).await.unwrap(), json!({ "ok": true }));
    settle().await;
    for (page, streams) in [(&main, true), (&early, false), (&late, false)] {
        let types = page.event_types(&id);
        assert!(types.contains(&"itemCompleted".to_string()), "{types:?}");
        assert_eq!(types.contains(&"textDelta".to_string()), streams, "the text goes to the window that shows the thread");
    }

    ctx.ports.detach_window("detached-1");
    let before = early.0.lock().len();
    factory.push_turn(turn("two"));
    router.invoke_json("chat:send", message("again")).await.unwrap();
    settle().await;
    assert_eq!(early.0.lock().len(), before, "a closed window gets nothing more");
    assert_eq!(late.event_types(&id).iter().filter(|t| *t == "turnEnded").count(), 2);
}

#[tokio::test(start_paused = true)]
async fn thread_changes_are_merged_into_one_event_per_100_ms() {
    let chat = ChatService::new(Arc::new(FakeDeps::default()), tempfile::tempdir().unwrap().path().to_path_buf());
    let request =
        |title: &str| serde_json::from_value(json!({ "projectId": "p1", "provider": "claude", "title": title })).unwrap();
    let (mut a, b) = (chat.start(request("a")).await.unwrap(), chat.start(request("b")).await.unwrap());
    let seen = Arc::new(Mutex::new(Vec::<Value>::new()));
    let count = || seen.lock().len();
    let sink = seen.clone();
    let feed = ThreadsFeed::new(move |change| sink.lock().push(change));
    let summary = |i: usize| {
        let change = seen.lock()[i].clone();
        let titles: Vec<Value> = change["upserts"].as_array().unwrap().iter().map(|t| t["title"].clone()).collect();
        (json!(titles), change["removed"].clone())
    };

    feed.changed(std::slice::from_ref(&a), &[]);
    tokio::time::sleep(Duration::from_millis(1)).await;
    assert_eq!((count(), summary(0)), (1, (json!(["a"]), json!([]))), "the first change leaves at once");
    a.title = "a2".into();
    feed.changed(&[a.clone(), b.clone()], &[]);
    a.title = "a3".into();
    feed.changed(std::slice::from_ref(&a), std::slice::from_ref(&b.id.0));
    tokio::time::sleep(Duration::from_millis(90)).await;
    assert_eq!(count(), 1);
    tokio::time::sleep(Duration::from_millis(20)).await;
    assert_eq!((count(), summary(1)), (2, (json!(["a3"]), json!([b.id.0]))));
    // Nothing waits: the task ends, and the next change starts a new one.
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert!(!feed.pending.lock().running);
    feed.changed(std::slice::from_ref(&b), &[]);
    tokio::time::sleep(Duration::from_millis(1)).await;
    assert_eq!(summary(2), (json!(["b"]), json!([])));
}
