use unimux_chat::testing::{FakeDeps, ScriptStep, ScriptedFactory};
use unimux_chat::{AdapterCaps, ThreadEvent};
use unimux_core::dev_overrides::DevOverrides;
use unimux_ipc::{Call, Caller, Contract, Reply, Router, RouterBuilder};

use super::*;
use crate::chat_wiring::tests::{TestContext, test_context_with};

/// A PNG of 1 x 1 pixels, as far as anybody reads it here.
const PNG: &[u8] = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR\0\0\0\x01\0\0\0\x01\x08\0\0\0\0";

struct App {
    ctx: TestContext,
    router: Router,
    factory: Arc<ScriptedFactory>,
    project: PathBuf,
    _dir: tempfile::TempDir,
}

fn app() -> App {
    let dir = tempfile::tempdir().unwrap();
    let project = dir.path().join("project");
    std::fs::create_dir(&project).unwrap();
    let overrides = DevOverrides { features: Some("agentMode=on".into()), ..DevOverrides::default() };
    let state = json!({ "version": 1, "projects": [{ "id": "p1", "name": "p1", "path": project, "tabs": [], "archive": [] }] });
    let ctx = test_context_with(overrides, state);
    let factory = ScriptedFactory::new(AdapterCaps::all());
    let deps = FakeDeps::default().with_project_root("p1", &project);
    assert!(ctx.chat.set(ChatService::with_factory(Arc::new(deps), ctx.data_dir.clone(), factory.clone())).is_ok());
    let mut builder = RouterBuilder::new(Contract::embedded());
    super::super::chat::register(&mut builder, &ctx);
    super::super::chat_media::register(&mut builder, &ctx);
    let router = builder.build(ctx.guard.clone());
    App { ctx, router, factory, project, _dir: dir }
}

impl App {
    async fn ask(&self, channel: &str, args: Vec<Value>, body: Option<&[u8]>) -> Value {
        let mut call = Call::new(channel, Caller::new("main", "http://tauri.localhost/index.html"), args);
        call.body = body.map(<[u8]>::to_vec);
        match self.router.invoke(call).await.unwrap() {
            Reply::Json(value) => value,
            other => panic!("{channel} answered {other:?}"),
        }
    }

    fn store(&self) -> Arc<MediaStore> {
        self.ctx.chat.get().unwrap().media()
    }

    /// An attachment as the composer sends it, with its picture in a new draft.
    async fn pasted(&self, name: &str) -> (MediaOwner, Value) {
        let draft = MediaId::new().0;
        let owner = json!({ "draft": draft });
        let added = self.ask("chat:media:add", vec![owner, Value::Null, json!(name)], Some(PNG)).await;
        let attachment = json!({ "kind": "image", "path": name, "mime": "image/png", "media": added["media"], "draft": draft });
        (MediaOwner::Draft(draft), attachment)
    }

    fn has(&self, owner: &MediaOwner, attachment: &Value) -> bool {
        let id = MediaId(attachment["media"]["id"].as_str().unwrap().to_string());
        self.store().get(owner, &id).is_some_and(|stored| stored.path.is_some())
    }
}

fn message(attachment: &Value) -> Value {
    json!({ "text": "look", "attachments": [attachment] })
}

#[tokio::test]
async fn a_message_takes_its_pictures_out_of_the_draft_only_when_it_was_taken() {
    let app = app();
    let (draft, attachment) = app.pasted("shot.png").await;
    let start = json!({ "projectId": "p1", "provider": "claude", "initialMessage": message(&attachment) });

    // Refused: the picture stays with the composer, and nothing is left of the thread.
    let mut unknown = start.clone();
    unknown["agentRef"] = json!("nobody");
    unknown["provider"] = Value::Null;
    unknown["threadId"] = json!(ThreadId::new());
    let refused = app.ask("chat:start", vec![unknown.clone()], None).await;
    assert_eq!(refused["ok"], false, "{refused}");
    assert!(app.has(&draft, &attachment));
    let of_refused = MediaOwner::Thread(serde_json::from_value(unknown["threadId"].clone()).unwrap());
    assert!(!app.has(&of_refused, &attachment));

    let started = app.ask("chat:start", vec![start], None).await;
    assert_eq!(started["ok"], true, "{started}");
    let thread: ThreadId = serde_json::from_value(started["thread"]["id"].clone()).unwrap();
    let owner = MediaOwner::from(&thread);
    assert!(app.has(&owner, &attachment) && !app.has(&draft, &attachment));

    // The same for the next message of the thread.
    let (draft, attachment) = app.pasted("next.png").await;
    let send = |thread: &str| vec![json!(thread), message(&attachment), json!("queue")];
    app.factory.push_turn(vec![ScriptStep::Hold]);
    assert_eq!(app.ask("chat:send", send(&ThreadId::new().0), None).await["ok"], false);
    assert!(app.has(&draft, &attachment) && !app.has(&owner, &attachment));
    assert_eq!(app.ask("chat:send", send(&thread.0), None).await["ok"], true);
    assert!(app.has(&owner, &attachment) && !app.has(&draft, &attachment));
    // Its draft has it no more, so it is not taken for a second message.
    let again = app.ask("chat:send", vec![json!(ThreadId::new()), message(&attachment), json!("queue")], None).await;
    assert_eq!(again["ok"], false);

    let page = app.ctx.chat.get().unwrap().read(&thread, None).await.unwrap();
    let shown = serde_json::to_string(&page).unwrap();
    assert!(!shown.contains("\"draft\""), "{shown}");
    let names = |e: &ThreadEvent| match e {
        ThreadEvent::UserMessage { attachments, .. } => attachments[0].media.as_ref().map(|m| m.name.clone()),
        _ => None,
    };
    let names: Vec<_> = page.events.iter().filter_map(|e| names(&e.event)).collect();
    assert!(names.contains(&"shot.png".to_string()), "{names:?}");
}

#[tokio::test]
async fn a_picture_is_saved_beside_what_the_project_has() {
    let app = app();
    let (draft, attachment) = app.pasted("shot.png").await;
    let id = &attachment["media"]["id"];
    let place = json!({ "project": "p1" });
    let save = || app.ask("chat:media:saveToProject", vec![json!(draft), id.clone(), place.clone()], None);
    for name in ["shot.png", "shot (2).png"] {
        let saved = save().await;
        assert!(saved["path"].as_str().unwrap_or_default().ends_with(name), "{saved}");
        assert_eq!(std::fs::read(app.project.join(name)).unwrap(), PNG);
    }
    let elsewhere = vec![json!(draft), id.clone(), json!({ "project": "p2" })];
    assert_eq!(app.ask("chat:media:saveToProject", elsewhere, None).await["key"], NO_FOLDER);
}

#[tokio::test]
async fn a_message_does_not_overtake_one_whose_pictures_are_still_copied() {
    let (order, thread) = (SendOrder::default(), ThreadId::new());
    let reached = Mutex::new(Vec::new());
    let (copied, copying) = tokio::sync::oneshot::channel::<()>();
    let (answered, answer) = tokio::sync::oneshot::channel::<()>();
    let pictures = async {
        let turn = order.wait(&thread).await;
        copying.await.unwrap();
        let sending = async {
            reached.lock().push("pictures");
            answer.await.unwrap();
        };
        turn.hand_over(sending).await;
    };
    let text = async {
        order.wait(&thread).await.hand_over(async { reached.lock().push("text") }).await;
        // It did not wait for the answer to the first one.
        answered.send(()).unwrap();
    };
    let other = async {
        order.wait(&ThreadId::new()).await.hand_over(async { reached.lock().push("other thread") }).await;
        copied.send(()).unwrap();
    };
    tokio::join!(pictures, text, other);
    assert_eq!(*reached.lock(), ["other thread", "pictures", "text"]);
    drop(order.wait(&thread).await);
    assert_eq!(order.0.lock().len(), 1, "a thread at rest is forgotten");
}
