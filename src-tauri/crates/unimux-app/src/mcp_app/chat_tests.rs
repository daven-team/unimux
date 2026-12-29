//! `chat` over a real chat service whose provider is a script; the files are real ones.
use std::path::PathBuf;

use unimux_chat::testing::{FakeDeps, ScriptStep, ScriptedFactory};
use unimux_chat::{AdapterCaps, ItemBody, SendMode, ThreadEvent, TurnOrigin, TurnStatus, UserInput};
use unimux_core::dev_overrides::DevOverrides;
use unimux_mcp::AppActions;
use unimux_mcp::apptools::{NO_ANSWER, find};

use super::*;
use crate::chat_wiring::tests::{TestContext, test_context_with};
use crate::mcp_app::in_chat;
use crate::mcp_app::tests::{Sent, bridge_over, last};

const MINE: &str = "11111111-1111-4111-8111-111111111111";
const ROUTINE: &str = "22222222-2222-4222-8222-222222222222";

/// A picture of one pixel; `mark` makes its content another.
fn png(mark: u8) -> Vec<u8> {
    [b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR\0\0\0\x01\0\0\0\x01\x08\x06\0\0\0".as_slice(), &[mark]].concat()
}

struct Lab {
    ctx: TestContext,
    bridge: Arc<AppBridge>,
    sent: Sent,
    chat: Arc<ChatService>,
    /// `project`, the folder of the threads, and `other` next to it.
    files: tempfile::TempDir,
    factory: Arc<ScriptedFactory>,
}

/// Two threads whose agents work: the user's, and one of a routine, each for a message of its own.
async fn lab() -> Lab {
    lab_of("claude").await
}

async fn lab_of(provider: &str) -> Lab {
    let state = json!({ "version": 1,
        "projects": [{ "id": "p", "name": "Proj", "path": "/p", "tabs": [{ "id": "g", "name": "Team", "cells": [
            { "id": "plain", "name": "Builder", "profileId": "claude" }] }] }],
        "profiles": [{ "id": "claude", "name": "Claude", "cli": "claude" }],
        "automation": { "paused": false, "tasks": [], "messages": [], "events": [] },
        "settings": { "agentToolsConfirm": false } });
    let ctx = test_context_with(DevOverrides { features: Some("agentMode=on".into()), ..DevOverrides::default() }, state);
    // Not below the temp folder of the system for the rules: that one takes pictures from everywhere in it.
    let files = tempfile::tempdir_in(env!("CARGO_MANIFEST_DIR")).unwrap();
    let project = files.path().join("project");
    for folder in ["project", "other", "home"] {
        std::fs::create_dir(files.path().join(folder)).unwrap();
    }
    let thread = |id: &str| {
        json!({ "id": id, "agentRef": format!("builtin:{provider}"), "projectId": "p", "cwd": project, "title": "T",
            "titleSource": "user", "provider": provider, "model": null, "permission": "ask", "status": "idle", "createdAt": 1, "updatedAt": 1 })
    };
    let mut routine = thread(ROUTINE);
    routine["automation"] = json!({ "kind": "routine", "routineId": "r", "runId": "u" });
    std::fs::create_dir_all(ctx.data_dir.join("chat/threads")).unwrap();
    let index = json!({ "version": 1, "threads": [thread(MINE), routine] });
    std::fs::write(ctx.data_dir.join("chat/threads.json"), index.to_string()).unwrap();
    let factory = ScriptedFactory::new(AdapterCaps::all());
    let chat = ChatService::with_factory(
        Arc::new(FakeDeps::default().with_project_root("p", &project)),
        ctx.data_dir.clone(),
        factory.clone(),
    );
    assert!(ctx.chat.set(chat.clone()).is_ok());
    for id in [MINE, ROUTINE] {
        factory.push_turn(vec![ScriptStep::Hold]);
        let origin = if id == ROUTINE { TurnOrigin::Routine } else { TurnOrigin::User };
        chat.send_as(&ThreadId(id.into()), said("go"), SendMode::Queue, origin).await.unwrap();
    }
    for _ in 0..2000 {
        if factory.turns_taken() {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(5)).await;
    }
    let (bridge, sent) = bridge_over(&ctx, &[]);
    Lab { ctx, bridge, sent, chat, files, factory }
}

fn said(text: &str) -> UserInput {
    UserInput { text: text.into(), ..Default::default() }
}

impl Lab {
    fn write(&self, name: &str, content: impl AsRef<[u8]>) -> PathBuf {
        let path = self.files.path().join(name);
        std::fs::write(&path, content).unwrap();
        path
    }

    fn call(&self, actor: &str, args: Value) -> AppCall {
        let mut args = args;
        args["action"] = json!("show");
        AppCall { cell: actor.into(), ..crate::mcp_app::tests::call("chat", "show", args) }
    }

    async fn show(&self, paths: Value) -> Result<Value, OpError> {
        self.show_as(&actor(MINE), paths).await
    }

    async fn show_as(&self, actor: &str, paths: Value) -> Result<Value, OpError> {
        let call = self.call(actor, json!({ "paths": paths, "caption": "Two\nlines" }));
        self.bridge.run(call, find("chat", "show").unwrap()).await
    }

    /// Shows files that need a question: the question and the outcome after `allow`; `meanwhile` runs before the answer.
    async fn asked(&self, paths: Value, allow: bool, meanwhile: impl FnOnce()) -> (Value, Result<Value, OpError>) {
        self.asked_as(MINE, paths, allow, meanwhile).await
    }

    async fn asked_as(
        &self,
        thread: &str,
        paths: Value,
        allow: bool,
        meanwhile: impl FnOnce(),
    ) -> (Value, Result<Value, OpError>) {
        self.sent.lock().clear();
        let (bridge, call) = (self.bridge.clone(), self.call(&actor(thread), json!({ "paths": paths })));
        let running = tokio::spawn(async move { bridge.run(call, find("chat", "show").unwrap()).await });
        let card = in_chat::tests::card(&self.chat).await;
        meanwhile();
        in_chat::tests::answer(&self.chat, &card, allow, None).await;
        let result = running.await.unwrap();
        assert!(self.chat.pending_all().is_empty() && !self.was_asked());
        (in_chat::tests::asked_of(&card), result)
    }

    /// The names in every entry the user's thread shows, with its caption.
    async fn entries(&self) -> Vec<(Vec<String>, Option<String>)> {
        let page = self.chat.read(&ThreadId(MINE.into()), None).await.unwrap();
        let entry = |event: ThreadEvent| match event {
            ThreadEvent::ItemCompleted { item } => match item.body {
                ItemBody::Media { items, caption } => Some((items.into_iter().map(|m| m.name).collect(), caption)),
                _ => None,
            },
            _ => None,
        };
        page.events.into_iter().filter_map(|e| entry(e.event)).collect()
    }

    /// How many files the store has for the user's thread, without its list of them.
    fn kept(&self) -> usize {
        let folder = self.ctx.data_dir.join("chat/media").join(MINE);
        let is_list = |path: &std::path::Path| path.extension().is_some_and(|ending| ending == "json");
        std::fs::read_dir(folder).map_or(0, |files| files.flatten().filter(|file| !is_list(&file.path())).count())
    }

    fn was_asked(&self) -> bool {
        last(&self.sent, "mcp:confirm").is_some() || !self.chat.pending_all().is_empty()
    }
}

fn actor(thread: &str) -> String {
    format!("thread:{thread}")
}

fn error(result: Result<Value, OpError>) -> String {
    result.unwrap_err().describe()
}

fn names(result: &Value) -> Vec<&str> {
    result["shown"].as_array().unwrap().iter().map(|row| row["name"].as_str().unwrap()).collect()
}

#[tokio::test]
async fn files_of_the_project_show_without_a_question() {
    let lab = lab().await;
    let shot = lab.write("project/shot.png", png(1));
    lab.write("project/report.pdf", "%PDF");
    let shown = lab.show(json!([shot, "report.pdf"])).await.unwrap();
    assert_eq!(names(&shown), ["shot.png", "report.pdf"]);
    assert!(shown["note"].as_str().unwrap().contains("sees it"), "{shown}");
    assert_eq!(lab.entries().await, [(vec!["shot.png".into(), "report.pdf".into()], Some("Two lines".into()))]);
    let kept = lab.kept();

    // Again in the same turn: the answer is the same, and neither the chat nor the disk has it twice.
    assert_eq!(lab.show(json!(["report.pdf"])).await.unwrap()["shown"][0], shown["shown"][1]);
    assert_eq!((lab.entries().await.len(), lab.kept()), (1, kept));
    assert!(!lab.was_asked());
}

#[tokio::test]
async fn a_file_from_elsewhere_and_one_with_a_secret_ask_once_with_the_full_path() {
    let lab = lab().await;
    lab.write("project/a.txt", "a");
    let other = lab.write("other/notes.txt", "x");
    let (question, result) = lab.asked(json!(["a.txt", other]), true, || ()).await;
    assert_eq!(question["actionKey"], CONFIRM_OUTSIDE);
    let target = question["target"].as_str().unwrap();
    assert!(target.ends_with("notes.txt") && target.contains("other") && !target.contains("a.txt"), "{target}");
    assert_eq!(names(&result.unwrap()), ["a.txt", "notes.txt"]);

    let env = lab.write("project/.env", "KEY=1");
    let (question, result) = lab.asked(json!([env, other]), false, || ()).await;
    assert_eq!(question["actionKey"], CONFIRM_SECRET);
    assert!(question["target"].as_str().unwrap().contains(".env"), "{question}");
    assert_eq!(result.unwrap(), json!({ "denied": true }));
    // A yes is good for one call.
    let (_, result) = lab.asked(json!([other]), false, || ()).await;
    assert_eq!(result.unwrap(), json!({ "denied": true }));
    assert_eq!(lab.entries().await.len(), 1);
}

#[tokio::test]
async fn a_file_that_changes_during_the_question_is_not_shown() {
    let lab = lab().await;
    let other = lab.write("other/notes.txt", "harmless");
    let (_, result) = lab.asked(json!([other]), true, || std::fs::write(&other, "something else entirely").unwrap()).await;
    assert_eq!(error(result), CHANGED);
    assert_eq!((lab.entries().await.len(), lab.kept()), (0, 0));
}

#[tokio::test]
async fn one_file_that_cannot_be_shown_stops_the_whole_call() {
    let lab = lab().await;
    let good = lab.write("project/a.txt", "a");
    std::fs::write(lab.ctx.data_dir.join("state.txt"), "x").unwrap();
    for (bad, why) in [
        (json!("gone.png"), "gone.png: not found"),
        (json!(lab.files.path().join("project")), "not a file"),
        (json!(lab.ctx.data_dir.join("state.txt")), "data of unimux"),
        (json!("//server/share/a.png"), "another computer"),
    ] {
        let error = error(lab.show(json!([good, bad, good])).await);
        assert!(error.contains(why) && error.ends_with("Nothing was shown."), "{error}");
    }
    // Too large to show, so nobody is asked about it either.
    let huge = lab.write("other/huge.bin", "");
    std::fs::File::options().write(true).open(&huge).unwrap().set_len(101 * 1024 * 1024).unwrap();
    assert!(error(lab.show(json!([good, huge])).await).contains("huge.bin"));
    assert_eq!((lab.entries().await.len(), lab.kept()), (0, 0));
    assert!(!lab.was_asked());
}

#[tokio::test]
async fn too_many_files_none_and_a_cell_are_refused() {
    let lab = lab().await;
    let good = lab.write("project/a.txt", "a");
    assert_eq!(error(lab.show(json!(vec![&good; 11])).await), PATHS);
    assert_eq!(error(lab.show(json!([])).await), PATHS);
    assert_eq!(error(lab.show_as("plain", json!([good])).await), NOT_A_CHAT);
    assert_eq!(error(lab.show_as("thread:none", json!([good])).await), NOT_A_CHAT);
}

#[tokio::test]
async fn a_run_nobody_watches_is_refused_instead_of_asked() {
    let lab = lab().await;
    let (own, other) = (lab.write("project/a.txt", "a"), lab.write("other/b.txt", "b"));
    assert_eq!(error(lab.show_as(&actor(ROUTINE), json!([other])).await), NOBODY_THERE);
    assert_eq!(names(&lab.show_as(&actor(ROUTINE), json!([own])).await.unwrap()), ["a.txt"]);
    assert!(!lab.was_asked());

    // In the morning the user goes on in the thread of the run, and is there to answer.
    lab.factory.push_turn(vec![ScriptStep::Hold]);
    for _ in [MINE, ROUTINE] {
        lab.factory.release_hold(TurnStatus::Completed);
    }
    lab.chat.send(&ThreadId(ROUTINE.into()), said("give me that report"), SendMode::Queue).await.unwrap();
    for _ in 0..2000 {
        if lab.chat.is_user_turn(&ThreadId(ROUTINE.into())).await {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(5)).await;
    }
    let (_, result) = lab.asked_as(ROUTINE, json!([other]), true, || ()).await;
    assert_eq!(names(&result.unwrap()), ["b.txt"]);
}

#[tokio::test]
async fn a_question_nobody_answered_is_not_told_as_the_users_no() {
    let lab = lab().await;
    let other = lab.write("other/notes.txt", "x");
    let (bridge, call) = (lab.bridge.clone(), lab.call(&actor(MINE), json!({ "paths": [other] })));
    let running = tokio::spawn(async move { bridge.run(call, find("chat", "show").unwrap()).await });
    in_chat::tests::card(&lab.chat).await;
    // Nothing else is left to do, so the clock goes on to the end of the wait by itself.
    tokio::time::pause();
    let told = running.await.unwrap().unwrap();
    assert_eq!(told, json!({ "denied": true, "reason": NO_ANSWER, "note": SHOW_LATER }), "the words of every such question");
    assert_eq!((lab.entries().await.len(), lab.kept()), (0, 0));
}

/// The pause is about the team; the user goes on in the chat and sees what the agent shows there.
#[tokio::test]
async fn files_show_through_the_tools_while_automation_is_paused() {
    let lab = lab().await;
    let paused = |state: &Value| {
        let mut state = state.clone();
        state["automation"]["paused"] = json!(true);
        Ok(state)
    };
    lab.ctx.state.change(paused, None, false).unwrap();
    let tools = unimux_mcp::apptools::AppTools::new(lab.bridge.clone());
    let member = crate::mcp_app::tests::Member(Arc::clone(&lab.ctx));
    let ctx = unimux_mcp::host::plain_ctx(&actor(MINE), false);
    let (shot, other) = (lab.write("project/shot.png", png(1)), lab.write("other/notes.txt", "x"));
    let show = |path: &PathBuf| json!({ "action": "show", "paths": [path] });
    let shown = tools.call(&member, "chat", show(&shot), &ctx).await.unwrap();
    assert_eq!(names(&shown), ["shot.png"]);
    assert!(!lab.was_asked());
    // One that needs the user asks as at any other time.
    let answer = async {
        let card = in_chat::tests::card(&lab.chat).await;
        in_chat::tests::answer(&lab.chat, &card, true, None).await;
    };
    let (shown, ()) = tokio::join!(tools.call(&member, "chat", show(&other), &ctx), answer);
    assert_eq!(names(&shown.unwrap()), ["notes.txt"]);
}

impl Lab {
    /// The providers of these threads count as others than Claude, which has a tool of its own.
    async fn ask_as(&self, actor: &str, questions: Value) -> Result<Value, OpError> {
        let args = json!({ "action": "ask", "questions": questions });
        let call = AppCall { cell: actor.into(), ..crate::mcp_app::tests::call("chat", "ask", args) };
        self.bridge.run(call, find("chat", "ask").unwrap()).await
    }

    fn open(&self, thread: &str) -> u32 {
        self.chat.thread(&ThreadId(thread.into())).unwrap().open_questions
    }
}

#[tokio::test]
async fn a_question_stays_open_in_the_chat_and_holds_nobody() {
    let lab = lab_of("gemini").await;
    let mine = actor(MINE);
    let asked =
        lab.ask_as(&mine, json!([{ "text": " Which one? ", "choices": ["a", "b, c"], "multiSelect": true, "header": null }]));
    assert!(asked.await.unwrap()["note"].as_str().unwrap().contains("End your turn"));
    assert_eq!((lab.open(MINE), lab.chat.thread(&ThreadId(MINE.into())).unwrap().needs_you), (1, true));
    let page = lab.chat.read(&ThreadId(MINE.into()), None).await.unwrap();
    let shown = page.events.into_iter().find_map(|e| match e.event {
        ThreadEvent::ItemStarted { item } => match item.body {
            ItemBody::Question { questions, .. } => Some(questions),
            _ => None,
        },
        _ => None,
    });
    let question = shown.unwrap().remove(0);
    assert_eq!((question.text.as_str(), question.multi_select, question.allow_other), ("Which one?", true, true));
    assert_eq!(question.choices.unwrap(), ["a", "b, c"]);
    assert!(question.choice_descriptions.is_empty());
    let second = error(lab.ask_as(&mine, json!([{ "text": "And this?" }])).await);
    assert!(second.contains("still open"), "{second}");
    assert!(!lab.was_asked());
}

#[test]
fn the_options_of_a_question_say_what_they_mean() {
    let read = |question: Value| {
        questions(&crate::mcp_app::tests::call("chat", "ask", json!({ "action": "ask", "questions": [question] })))
    };
    let options = json!([{ "label": " Tests ", "description": "Two are missing" }, { "label": "Docs", "description": " " }, { "label": "Stop", "description": null }]);
    let question = read(json!({ "text": "What next?", "options": options, "choices": [] })).unwrap().remove(0);
    assert_eq!(question.choices.unwrap(), ["Tests", "Docs", "Stop"]);
    assert_eq!(question.choice_descriptions, [("Tests".to_string(), "Two are missing".to_string())].into());
    let many = |n: usize| (0..n).map(|i| json!({ "label": i.to_string() })).collect::<Vec<_>>();
    assert!(read(json!({ "text": "Which?", "options": many(6), "multiSelect": true })).unwrap()[0].multi_select);
    for bad in [
        json!({ "options": many(7) }),
        json!({ "options": [{ "label": "a" }, { "label": "a " }] }),
        json!({ "options": ["a"] }),
        json!({ "options": [{ "description": "no label" }] }),
        json!({ "options": [{ "label": "a", "preview": "b" }] }),
        json!({ "options": [{ "label": "a", "description": 1 }] }),
        json!({ "options": [{ "label": "x".repeat(201) }] }),
        json!({ "options": [{ "label": "a", "description": "x".repeat(301) }] }),
        json!({ "options": [{ "label": "a" }], "choices": ["b"] }),
        json!({ "choices": [{ "label": "a" }] }),
    ] {
        let mut question = bad.clone();
        question["text"] = json!("Which?");
        assert!(read(question).is_none(), "{bad}");
    }
}

#[tokio::test]
async fn an_ask_that_is_not_as_described_opens_nothing() {
    let lab = lab_of("gemini").await;
    let one = json!({ "text": "Which?" });
    for bad in [
        json!([]),
        json!(vec![&one; 5]),
        json!([{ "text": " " }]),
        json!([{ "header": "No text" }]),
        json!([{ "text": "Which key?", "secret": true }]),
        json!([{ "text": "Which?", "choices": ["1", "2", "3", "4", "5", "6", "7"] }]),
        json!([{ "text": "Which?", "choices": ["a", "a"] }]),
        json!([{ "text": "Which?", "multiSelect": "yes" }]),
        json!(["Which?"]),
    ] {
        assert_eq!(error(lab.ask_as(&actor(MINE), bad.clone()).await), QUESTIONS, "{bad}");
    }
    assert_eq!(error(lab.ask_as("plain", json!([one])).await), NOT_A_CHAT);
    assert_eq!(lab.open(MINE), 0);
}

#[tokio::test]
async fn claude_asks_with_its_own_tool() {
    let lab = lab().await;
    assert_eq!(error(lab.ask_as(&actor(MINE), json!([{ "text": "Which?" }])).await), OWN_TOOL);
}

#[tokio::test]
async fn nobody_is_asked_in_a_quiet_routine_or_a_workflow() {
    let lab = lab_of("gemini").await;
    let service = crate::routines::RoutineService::ensure(&lab.ctx);
    let routine = |quiet: bool| {
        serde_json::from_value(json!({ "id": "", "name": "Report", "enabled": true, "prompt": "Write it.", "quiet": quiet,
            "target": { "kind": "agent", "agentRef": "builtin:claude", "projectId": "p" },
            "schedule": { "kind": "daily", "time": "08:00" } }))
        .unwrap()
    };
    let (quiet, loud) = (service.save(routine(true)).unwrap(), service.save(routine(false)).unwrap());
    let about = |automation: AutomationOrigin| {
        let thread = lab.chat.thread(&ThreadId(ROUTINE.into())).unwrap();
        is_unwatched(&lab.bridge, &ChatThread { automation: Some(automation), ..thread }).unwrap()
    };
    let run = |id: &str| AutomationOrigin::Routine { routine_id: id.into(), run_id: "u".into() };
    assert_eq!((about(run(&quiet.id)), about(run(&loud.id))), (true, false));
    // The user of a loud routine reads its runs, so a question waits there for the morning.
    lab.ask_as(&actor(ROUTINE), json!([{ "text": "Which?" }])).await.unwrap();
    assert_eq!(lab.open(ROUTINE), 1);
}

#[test]
fn activity_names_the_files() {
    let call = crate::mcp_app::tests::call("chat", "ask", json!({ "action": "ask", "questions": [{ "text": "Which\none?" }] }));
    assert_eq!(named(&call), "Which one?");
    let call = crate::mcp_app::tests::call("chat", "show", json!({ "paths": ["C:\\a\\b.png", "out/c.pdf", " "] }));
    assert_eq!(named(&call), "b.png, c.pdf");
}

#[test]
fn the_questions_are_translated() {
    let table = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../../gen/messages.json")).unwrap();
    for key in [CONFIRM_OUTSIDE, CONFIRM_SECRET] {
        assert!(table.contains(key), "{key}");
    }
}
