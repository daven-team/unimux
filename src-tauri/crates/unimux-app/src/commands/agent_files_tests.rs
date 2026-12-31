use unimux_ipc::{Caller, Contract};

use super::super::chat_media::tests::{App, PNG, app};
use super::*;

struct Files {
    app: App,
    router: unimux_ipc::Router,
}

async fn files() -> Files {
    let app = app().await;
    let mut builder = RouterBuilder::new(Contract::embedded());
    register(&mut builder, &app.ctx);
    assert!(builder.errors().is_empty(), "{:?}", builder.errors());
    let router = builder.build(app.ctx.guard.clone());
    Files { app, router }
}

impl Files {
    async fn reply(&self, channel: &str, args: Vec<Value>) -> Reply {
        self.router.invoke(Call::new(channel, Caller::new("main", "http://tauri.localhost/index.html"), args)).await.unwrap()
    }

    async fn ask(&self, channel: &str, args: Vec<Value>) -> Value {
        match self.reply(channel, args).await {
            Reply::Json(value) => value,
            other => panic!("{channel} answered {other:?}"),
        }
    }

    /// Gives the chat a file of the project.
    async fn add(&self, name: &str, bytes: &[u8]) {
        let path = self.app.write(name, bytes);
        let added = self.app.ask("chat:media:addPath", vec![self.app.owner(), json!(path)]).await;
        assert_eq!(added["ok"], json!(true), "{added}");
    }

    async fn id_of(&self, name: &str) -> Value {
        let list = self.ask("agentFiles:list", vec![json!({ "text": name, "all": true })]).await;
        assert_eq!(list["total"], json!(1), "{list}");
        list["files"][0]["id"].clone()
    }
}

#[tokio::test]
async fn a_file_is_found_put_into_a_folder_and_taken_off_the_list() {
    let files = files().await;
    files.add("umowa.txt", b"umowa").await;
    let id = files.id_of("umowa").await;
    let folder = files.ask("agentFiles:saveFolder", vec![json!({ "name": "Umowy" })]).await["folder"]["id"].clone();
    assert_eq!(files.ask("agentFiles:move", vec![json!([id]), folder.clone()]).await, json!({ "ok": true }));
    let list = files.ask("agentFiles:folders", vec![]).await;
    assert_eq!((&list["counts"][folder.as_str().unwrap()], &list["loose"], &list["total"]), (&json!(1), &json!(0), &json!(1)));
    // The page gets the key of a text it can show.
    let same = files.ask("agentFiles:saveFolder", vec![json!({ "name": "umowy" })]).await;
    assert_eq!(same, json!({ "ok": false, "error": "W tym miejscu jest już folder o tej nazwie." }));
    assert_eq!(files.ask("agentFiles:removeFolder", vec![folder]).await, json!({ "ok": true }));
    assert_eq!(files.ask("agentFiles:forget", vec![json!([id])]).await, json!({ "ok": true }));
    assert_eq!(files.ask("agentFiles:list", vec![json!({})]).await["total"], json!(0));
    assert!(files.app.project.join("umowa.txt").exists());
}

#[tokio::test]
async fn a_file_is_opened_by_its_id_and_one_that_could_run_something_is_only_shown() {
    let files = files().await;
    let runs: &[&str] = if cfg!(windows) {
        &["page.html", "drawing.svg", "macros.docm", "run.bat", "run.ps1", "link.lnk", "tool.exe", "script.py", "site.url"]
    } else {
        &["page.html", "drawing.svg", "macros.docm"]
    };
    files.add("notes.txt", b"notes").await;
    for name in runs {
        files.add(name, name.as_bytes()).await;
    }
    let note = files.id_of("notes").await;
    assert_eq!(files.ask("agentFiles:open", vec![note.clone()]).await, json!({ "ok": true, "isCopy": false, "revealed": false }));
    let [opened] = &files.app.desktop()[..] else { panic!() };
    assert!(opened["op"] == "openPath" && opened["path"].as_str().unwrap().ends_with("notes.txt"));
    assert_eq!(files.ask("agentFiles:reveal", vec![note.clone()]).await["revealed"], json!(false));
    assert_eq!(files.app.desktop()[0]["op"], json!("revealPath"));
    for name in runs {
        let id = files.id_of(name).await;
        assert_eq!(files.ask("agentFiles:open", vec![id]).await["revealed"], json!(true), "{name}");
        let [shown] = &files.app.desktop()[..] else { panic!("{name}") };
        assert_eq!(shown["op"], json!("revealPath"), "{name}");
    }
    // A path is no id.
    let path = files.app.project.join("notes.txt");
    for id in [json!(path), json!(format!("{}/{}", files.app.thread, path.display())), json!("x/y")] {
        for channel in ["agentFiles:open", "agentFiles:reveal", "agentFiles:preview"] {
            assert_eq!(files.ask(channel, vec![id.clone()]).await["ok"], json!(false), "{channel} {id}");
        }
    }
    assert_eq!(files.app.desktop(), Vec::<Value>::new());
}

#[tokio::test]
async fn a_preview_is_a_text_or_a_picture_and_never_a_page() {
    let files = files().await;
    files.add("page.html", b"<script>alert(1)</script>").await;
    files.add("shot.png", PNG).await;
    let page = files.ask("agentFiles:preview", vec![files.id_of("page").await]).await;
    assert_eq!((&page["preview"]["kind"], &page["preview"]["text"]), (&json!("text"), &json!("<script>alert(1)</script>")));
    let shot = files.ask("agentFiles:preview", vec![files.id_of("shot").await]).await;
    assert_eq!((&shot["preview"]["kind"], &shot["preview"]["original"]), (&json!("image"), &json!("same")));
}
