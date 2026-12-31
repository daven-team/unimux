use unimux_chat::StartThreadRequest;
use unimux_chat::testing::FakeDeps;
use unimux_core::dev_overrides::DevOverrides;
use unimux_ipc::{Caller, Contract, Router};
use unimux_providers::ProviderId;

use super::*;
use crate::chat_wiring::tests::{TestContext, test_context_with};

/// A PNG of 1 x 1 pixels, as far as anybody reads it here.
pub(in crate::commands) const PNG: &[u8] = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR\0\0\0\x01\0\0\0\x01\x08\0\0\0\0";

pub(in crate::commands) struct App {
    pub ctx: TestContext,
    router: Router,
    pub thread: ThreadId,
    dir: tempfile::TempDir,
    pub project: PathBuf,
}

/// The app without a screen: one project with one thread.
pub(in crate::commands) async fn app() -> App {
    let dir = tempfile::tempdir().unwrap();
    let project = dir.path().join("project");
    std::fs::create_dir(&project).unwrap();
    let overrides = DevOverrides { features: Some("agentMode=on".into()), offscreen: true, ..DevOverrides::default() };
    let state = json!({ "version": 1, "projects": [{ "id": "p1", "name": "p1", "path": project, "tabs": [], "archive": [] }] });
    let ctx = test_context_with(overrides, state);
    assert!(ctx.os.set(OsService::new(&ctx)).is_ok());
    let deps = FakeDeps::default().with_project_root("p1", &project);
    let chat = ChatService::new(Arc::new(deps), ctx.data_dir.clone());
    let thread = ThreadId::new();
    let request = StartThreadRequest {
        thread_id: Some(thread.clone()),
        project_id: "p1".into(),
        provider: ProviderId::new("claude"),
        ..StartThreadRequest::default()
    };
    chat.start(request).await.unwrap();
    assert!(ctx.chat.set(chat).is_ok());
    let mut builder = RouterBuilder::new(Contract::embedded());
    register(&mut builder, &ctx);
    assert!(builder.errors().is_empty(), "{:?}", builder.errors());
    let router = builder.build(ctx.guard.clone());
    App { ctx, router, thread, dir, project }
}

impl App {
    async fn reply(&self, channel: &str, args: Vec<Value>, body: Option<&[u8]>) -> Result<Reply, IpcError> {
        let mut call = Call::new(channel, Caller::new("main", "http://tauri.localhost/index.html"), args);
        call.body = body.map(<[u8]>::to_vec);
        self.router.invoke(call).await
    }

    pub async fn ask(&self, channel: &str, args: Vec<Value>) -> Value {
        match self.reply(channel, args, None).await.unwrap() {
            Reply::Json(value) => value,
            other => panic!("{channel} answered {other:?}"),
        }
    }

    async fn add(&self, owner: &Value, name: &str, bytes: &[u8]) -> Value {
        match self.reply("chat:media:add", vec![owner.clone(), Value::Null, json!(name)], Some(bytes)).await.unwrap() {
            Reply::Json(value) => value,
            other => panic!("{other:?}"),
        }
    }

    pub fn owner(&self) -> Value {
        json!({ "thread": self.thread })
    }

    pub fn write(&self, name: &str, bytes: &[u8]) -> String {
        let path = self.project.join(name);
        std::fs::write(&path, bytes).unwrap();
        path.to_str().unwrap().to_string()
    }

    /// What the desktop was asked to do since the last look.
    pub fn desktop(&self) -> Vec<Value> {
        self.ctx.os.get().unwrap().recorder.as_ref().unwrap().log(true)
    }
}

fn draft() -> Value {
    json!({ "draft": MediaId::new() })
}

#[tokio::test]
async fn a_pasted_picture_is_kept_read_and_removed() {
    let app = app().await;
    let owner = draft();
    let added = app.add(&owner, r"C:\x\shot.png", PNG).await;
    assert_eq!(
        (&added["ok"], &added["media"]["mime"], &added["media"]["origin"]),
        (&json!(true), &json!("image/png"), &json!("user"))
    );
    assert!(!added["media"]["name"].as_str().unwrap().contains(['\\', '/', ':']), "{added}");
    let ids = vec![owner.clone(), added["media"]["id"].clone()];
    let Reply::Binary { value, parts } = app.reply("chat:media:read", ids.clone(), None).await.unwrap() else {
        panic!("no bytes")
    };
    assert_eq!((&value["media"], parts), (&added["media"], vec![PNG.to_vec()]));
    // The page never learns where the copy lies.
    let data = app.ctx.data_dir.file_name().unwrap().to_str().unwrap();
    assert!(!added.to_string().contains(data) && !value.to_string().contains(data));
    // Another owner has no such picture.
    assert_eq!(app.ask("chat:media:read", vec![app.owner(), ids[1].clone()]).await["key"], json!(GONE));
    assert_eq!(app.ask("chat:media:remove", ids.clone()).await, json!({ "ok": true, "removed": true }));
    assert_eq!(app.ask("chat:media:read", ids).await["key"], json!(GONE));

    assert_eq!(app.add(&owner, "a.png", b"text").await["key"], json!(NOT_A_PICTURE));
    let mut large = PNG.to_vec();
    large.resize(unimux_chat::media::PICTURE_BYTES as usize + 1, 0);
    assert_eq!(app.add(&owner, "a.png", &large).await["key"], json!(PICTURE_TOO_LARGE));
    assert!(app.reply("chat:media:add", vec![owner, Value::Null, json!("a")], None).await.is_err(), "no body");
    for owner in [json!({ "thread": ThreadId::new() }), json!({ "draft": "../x" })] {
        assert_eq!(app.add(&owner, "a.png", PNG).await["ok"], json!(false), "{owner}");
    }
}

#[tokio::test]
async fn the_page_names_only_paths_it_was_given_or_paths_of_a_project() {
    let app = app().await;
    let owner = draft();
    let add = |path: &str| app.ask("chat:media:addPath", vec![owner.clone(), json!(path)]);
    let inside = app.write("notes.txt", b"notes");
    assert_eq!(add(&inside).await["media"]["name"], json!("notes.txt"));

    let secret = app.dir.path().join("secret.txt");
    std::fs::write(&secret, "secret").unwrap();
    let secret = secret.to_str().unwrap();
    assert_eq!(add(secret).await["key"], json!(NOT_GIVEN));
    let around = format!("{}/../secret.txt", app.project.to_str().unwrap());
    assert_eq!(add(&around).await["key"], json!(NOT_GIVEN));
    // Dropped on the window: good once.
    app.ctx.given_paths.give(&[secret.to_string()]);
    assert_eq!(add(secret).await["ok"], json!(true));
    assert_eq!(add(secret).await["key"], json!(NOT_GIVEN));

    // One that could not be added was not used up, as the user is told to try again.
    let late = app.dir.path().join("late.txt");
    let late = late.to_str().unwrap();
    app.ctx.given_paths.give(&[late.to_string()]);
    assert_eq!(add(late).await["key"], json!(GONE));
    std::fs::write(late, "late").unwrap();
    assert_eq!(add(late).await["ok"], json!(true));
    assert_eq!(add(late).await["key"], json!(NOT_GIVEN));

    // The data of the app stays private, however it is reached.
    let state = app.ctx.data_dir.join("state.json");
    std::fs::write(&state, "{}").unwrap();
    app.ctx.given_paths.give(&[state.to_str().unwrap().to_string()]);
    assert_eq!(add(state.to_str().unwrap()).await["key"], json!(PRIVATE));
    let folder = app.dir.path().to_str().unwrap().to_string();
    app.ctx.given_paths.give(std::slice::from_ref(&folder));
    assert_eq!(add(&folder).await["key"], json!(NOT_A_FILE));
    let elsewhere = if cfg!(windows) { r"\\host.invalid\s\a.png" } else { "//host.invalid/s/a.png" };
    app.ctx.given_paths.give(&[elsewhere.to_string()]);
    assert_eq!(add(elsewhere).await["key"], json!(ELSEWHERE));
    for path in ["notes.txt", "", "//host.invalid/s/a.png", r"\\host.invalid\s\a.png", "file:///C:/a.png"] {
        assert_eq!(add(path).await["ok"], json!(false), "{path}");
    }
    assert_eq!(add(&format!("{inside}.gone")).await["key"], json!(GONE));
}

/// Worktrees lie beside the project, and the file tree of a chat that works in one gives its paths. A draft names no thread.
#[tokio::test]
async fn a_file_of_a_worktree_can_be_added() {
    let app = app().await;
    let folder = |name: &str| {
        let folder = app.dir.path().join(name);
        std::fs::create_dir(&folder).unwrap();
        std::fs::write(folder.join("shot.png"), PNG).unwrap();
        folder.to_str().unwrap().to_string()
    };
    let (of_thread, of_cell, foreign) = (folder("project-wt-chat"), folder("project-wt-cell"), folder("other"));
    let request = StartThreadRequest {
        project_id: "p1".into(),
        provider: ProviderId::new("claude"),
        cwd: Some(of_thread.clone()),
        ..StartThreadRequest::default()
    };
    app.ctx.chat.get().unwrap().start(request).await.unwrap();
    let with_cell = |state: &Value| {
        let mut next = state.clone();
        next["projects"][0]["tabs"] = json!([{ "id": "t1", "cells": [{ "worktree": { "path": of_cell, "branch": "b" } }] }]);
        Ok(next)
    };
    app.ctx.state.change(with_cell, None, false).unwrap();
    for (folder, is_added) in [(&of_thread, true), (&of_cell, true), (&foreign, false)] {
        let path = Path::new(folder).join("shot.png").to_str().unwrap().to_string();
        for owner in [draft(), app.owner()] {
            assert_eq!(app.ask("chat:media:addPath", vec![owner, json!(path)]).await["ok"], json!(is_added), "{path}");
        }
    }
}

#[tokio::test]
async fn a_file_that_cannot_be_drawn_is_not_called_gone() {
    let app = app().await;
    let mut large = PNG.to_vec();
    large[16..24].copy_from_slice(&[10_000u32.to_be_bytes(), 6_000u32.to_be_bytes()].concat());
    let owner = draft();
    let added = app.add(&owner, "large.png", &large).await;
    assert_eq!(added["media"]["kind"], json!("file"));
    let read = |id: &Value| app.ask("chat:media:read", vec![owner.clone(), id.clone()]);
    assert_eq!(read(&added["media"]["id"]).await["key"], json!(TOO_LARGE_TO_SHOW));
    let path = app.write("notes.txt", b"notes");
    let note = app.ask("chat:media:addPath", vec![owner.clone(), json!(path)]).await;
    assert_eq!(read(&note["media"]["id"]).await["key"], json!(NOT_A_PICTURE));
}

#[test]
fn only_the_newest_given_paths_are_kept() {
    let given = GivenPaths::default();
    let paths: Vec<String> = (0..300).map(|i| i.to_string()).collect();
    given.give(&paths);
    assert!(!given.take("0") && given.take("299") && !given.take("299") && given.take("44"));
}

#[tokio::test]
async fn a_file_is_opened_shown_and_saved_by_its_id() {
    let app = app().await;
    let add = |name: &'static str, bytes: &'static [u8]| {
        let path = app.write(name, bytes);
        app.ask("chat:media:addPath", vec![app.owner(), json!(path)])
    };
    let note = add("notes.txt", b"notes").await["media"].clone();
    let page = add("page.html", b"<script></script>").await["media"].clone();
    let macros = add("report.xls", b"macros").await["media"].clone();
    let query = add("prices.iqy", b"WEB").await["media"].clone();
    let program = add("run.bat", b"echo").await["media"].clone();
    let ids = |media: &Value| vec![json!(app.thread), media["id"].clone()];

    assert_eq!(app.ask("chat:media:open", ids(&note)).await, json!({ "ok": true, "isCopy": false, "revealed": false }));
    assert_eq!(app.desktop(), [json!({ "op": "openPath", "path": note["sourcePath"] })]);
    #[cfg(windows)]
    let shown = [&page, &macros, &query, &program];
    #[cfg(not(windows))]
    let shown = [&page, &macros, &query];
    let _ = &program;
    for media in shown {
        assert_eq!(app.ask("chat:media:open", ids(media)).await["revealed"], json!(true), "{media}");
        assert_eq!(app.desktop(), [json!({ "op": "revealPath", "path": media["sourcePath"] })]);
    }
    std::fs::remove_file(app.project.join("notes.txt")).unwrap();
    assert_eq!(app.ask("chat:media:reveal", ids(&note)).await, json!({ "ok": true, "isCopy": true }));
    let copy = app.desktop()[0]["path"].as_str().unwrap().to_string();
    assert!(copy.ends_with("notes.txt") && std::fs::read(&copy).unwrap() == b"notes");

    let to = app.dir.path().join("saved.txt");
    let recorder = app.ctx.os.get().unwrap().recorder.clone().unwrap();
    recorder.queue_answer(None);
    assert_eq!(app.ask("chat:media:saveAs", ids(&note)).await, json!({ "ok": true, "saved": false }));
    recorder.queue_answer(Some(to.to_str().unwrap().to_string()));
    assert_eq!(app.ask("chat:media:saveAs", ids(&note)).await, json!({ "ok": true, "saved": true }));
    assert_eq!(std::fs::read(&to).unwrap(), b"notes");
    assert_eq!(app.desktop()[1]["defaultPath"], json!("notes.txt"));

    for channel in ["chat:media:open", "chat:media:reveal", "chat:media:saveAs"] {
        assert_eq!(app.ask(channel, vec![json!(app.thread), json!(MediaId::new())]).await["key"], json!(GONE), "{channel}");
        let other = app.ask(channel, vec![json!(ThreadId::new()), note["id"].clone()]).await;
        assert_eq!(other["ok"], json!(false), "{channel}");
    }
    assert_eq!(app.desktop(), Vec::<Value>::new());
}

#[tokio::test]
async fn the_user_sees_and_deletes_what_the_chats_keep() {
    let app = app().await;
    let kept = app.add(&app.owner(), "shot.png", PNG).await["media"].clone();
    let path = app.write("notes.txt", b"notes");
    let note = app.ask("chat:media:addPath", vec![app.owner(), json!(path)]).await["media"].clone();
    let size = PNG.len() + 5;
    let thread = || json!(app.thread);
    let all = json!({ "ok": true, "usage": { "bytes": size, "waitingBytes": 0, "lostBytes": 0 } });
    assert_eq!(app.ask("chat:media:usage", vec![]).await, all);
    assert_eq!(app.ask("chat:media:usage", vec![thread()]).await, all);
    for channel in ["chat:media:usage", "chat:media:clear", "chat:media:removed"] {
        assert_eq!(app.ask(channel, vec![json!(ThreadId::new())]).await["code"], json!("unknownThread"), "{channel}");
    }
    assert_eq!(app.ask("chat:media:removed", vec![thread()]).await, json!({ "ok": true, "removed": {} }));

    assert_eq!(app.ask("chat:media:keepDrafts", vec![json!([MediaId::new()])]).await, json!({ "ok": true }));

    let told = Arc::new(Mutex::new(Vec::new()));
    let hears = told.clone();
    app.ctx.chat.get().unwrap().media().on_removed(Arc::new(move |thread| hears.lock().push(thread.clone())));
    assert_eq!(app.ask("chat:media:clear", vec![thread()]).await, json!({ "ok": true, "freed": size }));
    assert_eq!(*told.lock(), std::slice::from_ref(&app.thread));
    let ids = [&kept, &note].map(|media| media["id"].as_str().unwrap());
    let removed = app.ask("chat:media:removed", vec![thread()]).await["removed"].clone();
    assert_eq!(removed, json!({ ids[0]: "user", ids[1]: "user" }));

    // Every way to the picture says why it is gone; a file with its original still opens.
    let gone = vec![thread(), kept["id"].clone()];
    for channel in ["chat:media:open", "chat:media:reveal", "chat:media:saveAs"] {
        assert_eq!(app.ask(channel, gone.clone()).await["key"], json!(REMOVED_BY_USER), "{channel}");
    }
    let read = app.ask("chat:media:read", vec![app.owner(), kept["id"].clone()]).await;
    assert_eq!(read["key"], json!(REMOVED_BY_USER));
    assert_eq!(app.ask("chat:media:open", vec![thread(), note["id"].clone()]).await["isCopy"], json!(false));
    assert_eq!(app.ask("chat:media:clear", vec![]).await["freed"], json!(0));
}

#[test]
fn a_file_without_room_is_refused_with_the_reason() {
    let key = |e| media_error(e).key.unwrap();
    assert_eq!(key(MediaError::NoRoom), NO_ROOM);
    assert_eq!(key(MediaError::DiskFull), DISK_FULL);
    assert_eq!(key(MediaError::Io(std::io::ErrorKind::StorageFull.into())), DISK_FULL);
    assert_eq!(key(MediaError::Removed(Removal::Space)), REMOVED_FOR_SPACE);
    // The texts name the limits.
    assert!(NO_ROOM.contains(&format!("{} GB", unimux_chat::media::CHATS_BYTES >> 30)));
    assert!(DISK_FULL.contains(&format!("{} GB", unimux_chat::media::DISK_FREE_BYTES >> 30)));
}

#[tokio::test]
async fn a_link_leads_into_the_project_or_is_named_as_what_it_is() {
    let app = app().await;
    app.write("a.rs", b"x");
    std::fs::write(app.dir.path().join("b.rs"), "x").unwrap();
    let resolve = |text: &str| app.ask("chat:link:resolve", vec![json!(app.thread), json!(text)]);
    // As the project writes it, so the window finds the project of the file.
    let inside = app.project.join("a.rs");
    assert_eq!(resolve("a.rs:12").await["target"], json!({ "kind": "inside", "path": inside, "line": 12 }));
    assert_eq!(resolve("./a.rs").await["target"], json!({ "kind": "inside", "path": inside }));
    let outside = shown_path(&std::fs::canonicalize(app.dir.path().join("b.rs")).unwrap());
    assert_eq!(resolve("../b.rs").await["target"], json!({ "kind": "outside", "path": outside }));
    assert_eq!(resolve("none.rs").await["target"], json!({ "kind": "refused", "reason": "notFound" }));
    assert_eq!(resolve(r"//host.invalid/s/a").await["target"], json!({ "kind": "refused", "reason": "network" }));
    let unknown = app.ask("chat:link:resolve", vec![json!(ThreadId::new()), json!("a.rs")]).await;
    assert_eq!(unknown["code"], json!("unknownThread"));
}
