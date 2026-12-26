//! The app side of the app tools: the main window round trip and its timeouts, the dialogs, the core invoke and Activity.
//! The group modules keep their own tests next to their code and reuse [`bridge`], [`call`], [`last`] and [`sent_event`].

use std::sync::Arc;
use std::time::Duration;

use parking_lot::Mutex;
use serde_json::{Value, json};
use tokio_util::sync::CancellationToken;
use unimux_ipc::{Call, Caller, Contract, Reply, RouterBuilder};
use unimux_mcp::apptools::Gate;
use unimux_mcp::apptools::{NO_ANSWER, Said};
use unimux_mcp::{AppActions, AppCall, ConfirmText, OpError};

use super::window::NOT_READY;
use super::{AppBridge, Attention, Emit, Unanswered};
use crate::commands::os::NoticeTarget;

pub(crate) type Sent = Arc<Mutex<Vec<(String, Value)>>>;

pub(crate) fn state() -> Value {
    json!({ "version": 1,
        "projects": [{ "id": "p", "name": "Proj", "path": "/p", "tabs": [{ "id": "g", "name": "Team", "cells": [
            { "id": "plain", "name": "Builder", "color": "#22aa66", "profileId": "claude" }] }] }],
        "profiles": [{ "id": "claude", "name": "Claude", "cli": "claude" }],
        "settings": {} })
}

/// A bridge over a test context of [`state`] (`ctx.router` is not set: set it to use `core`), with the events it sends.
pub(crate) fn bridge() -> (tempfile::TempDir, Arc<crate::context::AppContext>, unimux_ipc::Router, Arc<AppBridge>, Sent) {
    let (dir, ctx, router) = crate::cells::test_ctx(state());
    let sent: Sent = Arc::default();
    let s = sent.clone();
    let emit: Emit = Arc::new(move |event, payload| s.lock().push((event.to_string(), payload)));
    let attention: Attention = Arc::new(|_| {});
    let bridge = AppBridge::new(&ctx, None, emit, attention);
    (dir, ctx, router, bridge, sent)
}

/// A bridge whose `core` reaches the commands of `register` over an app context of the test, with the events it sends.
pub(crate) fn bridge_over(
    ctx: &Arc<crate::context::AppContext>,
    register: &[fn(&mut RouterBuilder, &Arc<crate::context::AppContext>)],
) -> (Arc<AppBridge>, Sent) {
    let mut builder = RouterBuilder::new(Contract::embedded());
    for domain in register {
        domain(&mut builder, ctx);
    }
    assert!(builder.errors().is_empty(), "{:?}", builder.errors());
    let _ = ctx.router.set(Arc::new(builder.build(ctx.guard.clone())));
    let sent: Sent = Arc::default();
    let s = sent.clone();
    let emit: Emit = Arc::new(move |event, payload| s.lock().push((event.to_string(), payload)));
    (AppBridge::new(ctx, None, emit, Arc::new(|_| {})), sent)
}

/// A call of the cell `plain`.
pub(crate) fn call(group: &str, action: &str, args: Value) -> AppCall {
    AppCall {
        cell: "plain".into(),
        group: group.into(),
        action: action.into(),
        args,
        cancel: CancellationToken::new(),
        progress: None,
        pinned: Value::Null,
        unanswered: Arc::default(),
        refusal: Arc::default(),
        gone: CancellationToken::new(),
        owed: Default::default(),
    }
}

/// Runs a call that owes a question about something the handler asks nothing about: the user says no to the question that comes
/// all the same.
pub(crate) async fn owes_and_asks(bridge: &Arc<AppBridge>, sent: &Sent, call: AppCall) {
    use unimux_mcp::apptools::{find, registry::CONFIRM_ANY};
    call.owed.store(true, std::sync::atomic::Ordering::SeqCst);
    let (def, name) = (find(&call.group, &call.action).unwrap(), format!("{} {}", call.group, call.action));
    sent.lock().clear();
    let answer = async {
        let question = sent_event(sent, "mcp:confirm").await;
        assert_eq!((&question["actionKey"], &question["params"]["name"]), (&json!(CONFIRM_ANY), &json!(name)));
        bridge.dialogs.answer_confirm(question["id"].as_str().unwrap(), false);
    };
    let (result, ()) = tokio::join!(AppActions::run(&**bridge, call, def), answer);
    assert_eq!(result, Ok(json!({ "denied": true })), "{name}");
}

/// The last event of a name.
pub(crate) fn last(sent: &Sent, event: &str) -> Option<Value> {
    sent.lock().iter().rev().find(|(e, _)| e == event).map(|(_, p)| p.clone())
}

/// How long the tests wait for an event, in real time: a question may follow real git or vault work (git::describe reads
/// the status before the push question), which takes seconds on a busy machine; a paused clock would skip a tokio limit.
pub(crate) const EVENT_WAIT: Duration = Duration::from_secs(30);

/// Waits (on the paused clock too) until an event of the name was sent.
pub(crate) async fn sent_event(sent: &Sent, event: &str) -> Value {
    let deadline = std::time::Instant::now() + EVENT_WAIT;
    while std::time::Instant::now() < deadline {
        if let Some(p) = last(sent, event) {
            return p;
        }
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    panic!("no {event}");
}

/// The registry's view of the app: every cell is a member over the app's state.
pub(crate) struct Member(pub Arc<crate::context::AppContext>);

impl unimux_mcp::Automation for Member {
    fn state(&self) -> Arc<Value> {
        self.0.state.get()
    }
    fn role_of(&self, _cell: &str) -> Option<unimux_mcp::Role> {
        Some(unimux_mcp::Role::Member)
    }
    fn prompts_shown(&self, _cell: &str) -> Arc<parking_lot::Mutex<std::collections::HashSet<String>>> {
        Arc::default()
    }
    fn execute(
        &self,
        _op: &str,
        _args: Value,
        _actor: &str,
        _cancel: Option<tokio_util::sync::CancellationToken>,
    ) -> unimux_mcp::tools::BoxFuture<'static, Result<Value, OpError>> {
        Box::pin(async { Err(OpError::message("no team operations here")) })
    }
}

#[tokio::test]
async fn window_action_round_trip() {
    let (_dir, _ctx, _router, bridge, sent) = bridge();
    bridge.window_ready();
    let running = tokio::spawn({
        let b = bridge.clone();
        async move { b.window(&call("notes", "list", json!({ "action": "list" }))).await }
    });
    let request = sent_event(&sent, "mcp:app-action").await;
    assert_eq!(request["cell"], "plain");
    assert_eq!(request["projectId"], "p");
    assert_eq!((request["group"].as_str(), request["action"].as_str()), (Some("notes"), Some("list")));
    let id = request["id"].clone();
    assert!(bridge.window.answer(&json!({ "id": id, "ok": true, "result": { "x": 1 } })));
    assert_eq!(running.await.unwrap(), Ok(json!({ "x": 1 })));
    // A second answer to the same ID finds nothing waiting.
    assert!(!bridge.window.answer(&json!({ "id": id, "ok": true })));
    // A handler's error comes back as its text.
    let running = tokio::spawn({
        let b = bridge.clone();
        async move { b.window(&call("notes", "get", json!({ "action": "get", "noteId": "x" }))).await }
    });
    tokio::time::sleep(Duration::from_millis(20)).await;
    let id = last(&sent, "mcp:app-action").unwrap()["id"].clone();
    bridge.window.answer(&json!({ "id": id, "ok": false, "error": "Note not found." }));
    assert_eq!(running.await.unwrap(), Err(unimux_mcp::OpError::message("Note not found.")));
}

#[tokio::test(start_paused = true)]
async fn window_action_times_out_when_no_answer() {
    let (_dir, _ctx, _router, bridge, sent) = bridge();
    // The window never said it listens: the action waits 15 s for it, then fails readably.
    let started = tokio::time::Instant::now();
    let r = bridge.window(&call("projects", "list", json!({ "action": "list" }))).await;
    assert_eq!(r, Err(unimux_mcp::OpError::message(NOT_READY)));
    assert!(started.elapsed() >= Duration::from_secs(15));
    assert!(last(&sent, "mcp:app-action").is_none());
    // Listening, but the answer never comes.
    bridge.window_ready();
    let r = bridge.window(&call("projects", "list", json!({ "action": "list" }))).await;
    assert_eq!(r, Err(unimux_mcp::OpError::message(NOT_READY)));
    // A reload while an action runs fails it at once instead of after the timeout.
    let running = tokio::spawn({
        let b = bridge.clone();
        async move { b.window(&call("projects", "list", json!({ "action": "list" }))).await }
    });
    tokio::task::yield_now().await;
    let before = tokio::time::Instant::now();
    bridge.window.set_ready(false);
    assert_eq!(running.await.unwrap(), Err(unimux_mcp::OpError::message(NOT_READY)));
    assert!(before.elapsed() < Duration::from_secs(1));
}

#[tokio::test(start_paused = true)]
async fn confirm_times_out_as_deny() {
    let (_dir, _ctx, _router, bridge, sent) = bridge();
    let text = unimux_mcp::ConfirmText::new("usunąć notatkę {target}", "Plan");
    let started = tokio::time::Instant::now();
    assert_eq!(bridge.confirm("plain", text).await, Said::Nothing);
    assert!(started.elapsed() >= Duration::from_secs(120));
    let shown = sent.lock().iter().filter(|(e, _)| e == "mcp:confirm").map(|(_, p)| p.clone()).collect::<Vec<_>>();
    assert_eq!(shown.len(), 2);
    assert_eq!(shown[0]["cellName"], "Builder");
    assert_eq!(shown[0]["cellColor"], "#22aa66");
    assert_eq!(shown[0]["actionKey"], "usunąć notatkę {target}");
    assert_eq!(shown[0]["target"], "Plan");
    // The dialog is taken back when the time is up.
    assert_eq!(shown[1], json!({ "id": shown[0]["id"], "done": true, "expired": true }));
}

/// The handlers that ask on their own answer the same for a no and for no answer, so the bridge tells them apart.
#[tokio::test(start_paused = true)]
async fn an_action_whose_own_question_ran_out_says_that_nobody_answered() {
    let (_dir, ctx, _router, bridge, sent) = bridge();
    set(&ctx, |s| s["snippets"] = json!([{ "id": "s", "name": "Deploy", "text": "old", "kind": "prompt" }]));
    let update = |b: &Arc<AppBridge>| {
        let def = unimux_mcp::apptools::find("library", "update").unwrap();
        let args = json!({ "action": "update", "itemId": "s", "text": "new" });
        AppActions::run(&**b, call("library", "update", args), def)
    };
    assert_eq!(update(&bridge).await, Ok(json!({ "denied": true, "reason": NO_ANSWER })));
    sent.lock().clear();
    let running = tokio::spawn(update(&bridge));
    let id = sent_event(&sent, "mcp:confirm").await["id"].as_str().unwrap().to_string();
    bridge.dialogs.answer_confirm(&id, false);
    assert_eq!(running.await.unwrap(), Ok(json!({ "denied": true })));
}

#[tokio::test(start_paused = true)]
async fn a_password_question_that_ran_out_is_no_cancel() {
    let (_dir, _ctx, _router, bridge, sent) = bridge();
    assert_eq!(bridge.secret("plain", "web", json!({ "id": "q" })).await, Err(Unanswered));
    assert_eq!(last(&sent, "mcp:secret").unwrap()["expired"], true);
    sent.lock().clear();
    let asking = tokio::spawn({
        let b = bridge.clone();
        async move { b.secret("plain", "web", json!({ "id": "q" })).await }
    });
    let id = sent_event(&sent, "mcp:secret").await["id"].as_str().unwrap().to_string();
    bridge.dialogs.answer_secret(&id, None);
    assert_eq!(asking.await.unwrap(), Ok(None));
}

fn set(ctx: &crate::context::AppContext, edit: impl Fn(&mut Value)) {
    let change = |state: &Value| {
        let mut state = state.clone();
        edit(&mut state);
        Ok(state)
    };
    ctx.state.change(change, None, false).unwrap();
}

/// No window takes the focus for a question: its notification follows the alert settings, and the open questions count with
/// what needs the user.
#[tokio::test]
async fn a_question_notifies_by_the_rules_and_counts_while_it_is_open() {
    let overrides = unimux_core::dev_overrides::DevOverrides { offscreen: true, ..Default::default() };
    let (_dir, ctx, _router) = crate::cells::test_ctx_with(overrides, state());
    set(&ctx, |s| s["settings"]["language"] = json!("en"));
    let os = crate::commands::os::tests::recording(&ctx);
    let sent: Sent = Arc::default();
    let s = sent.clone();
    let emit: Emit = Arc::new(move |event, payload| s.lock().push((event.to_string(), payload)));
    let bridge = AppBridge::new(&ctx, None, emit, super::ask_user(&ctx, "questions"));
    let ask = async || {
        sent.lock().clear();
        let b = bridge.clone();
        let asking =
            tokio::spawn(
                async move { b.confirm("plain", unimux_mcp::ConfirmText::new("usunąć notatkę {target}", "Plan")).await },
            );
        (sent_event(&sent, "mcp:confirm").await["id"].as_str().unwrap().to_string(), asking)
    };
    let waiting = || os.taskbar.counts().attention;

    let (first, asking) = ask().await;
    assert_eq!(os.told(), [("Agent question".to_string(), "Builder is waiting for your answer.".to_string())]);
    // A click shows the window with the dialog and answers nothing.
    assert_eq!(os.click_last(), Some(NoticeTarget::Window));
    let (_, withdrawn) = ask().await;
    assert_eq!((waiting(), os.told().len(), asking.is_finished()), (2, 2, false));
    // The agent is gone: its dialog leaves, and nothing expired.
    withdrawn.abort();
    assert!(withdrawn.await.is_err());
    let done = last(&sent, "mcp:confirm").unwrap();
    assert_eq!((waiting(), &done["done"], done.get("expired")), (1, &json!(true), None));
    bridge.dialogs.answer_confirm(&first, true);
    assert_eq!((asking.await.unwrap(), waiting()), (Said::Yes, 0));

    // A muted cell and the main switch keep it quiet; the dialog and the count stay.
    for quiet in ["/projects/0/tabs/0/cells/0/muted", "/settings/alerts"] {
        set(&ctx, |s| {
            s["projects"][0]["tabs"][0]["cells"][0]["muted"] = json!(quiet.ends_with("muted"));
            s["settings"]["alerts"] = json!({ "enabled": quiet.ends_with("muted") });
        });
        let (id, asking) = ask().await;
        assert_eq!((os.told().len(), waiting()), (2, 1), "{quiet}");
        bridge.dialogs.answer_confirm(&id, false);
        assert_eq!(asking.await.unwrap(), Said::No);
    }
    ctx.saver.stop();
}

#[tokio::test]
async fn confirm_request_carries_the_diff() {
    let (_dir, _ctx, _router, bridge, sent) = bridge();
    for diff in [Some("--- before\n+++ after\n@@ -1 +1 @@\n-a\n+b\n"), None] {
        let mut text = unimux_mcp::ConfirmText::new("usunąć notatkę {target}", "Plan");
        if let Some(diff) = diff {
            text = text.with_diff(diff);
        }
        sent.lock().clear();
        let asking = tokio::spawn({
            let b = bridge.clone();
            async move { b.confirm("plain", text).await }
        });
        let request = sent_event(&sent, "mcp:confirm").await;
        assert_eq!(request.get("diff").and_then(Value::as_str), diff);
        bridge.dialogs.answer_confirm(request["id"].as_str().unwrap(), true);
        assert_eq!(asking.await.unwrap(), Said::Yes);
    }
}

#[tokio::test]
async fn confirm_answer_true_allows() {
    let (_dir, _ctx, _router, bridge, sent) = bridge();
    let asking = tokio::spawn({
        let b = bridge.clone();
        async move { b.confirm("plain", unimux_mcp::ConfirmText::new("usunąć host SSH {target}", "web")).await }
    });
    let id = sent_event(&sent, "mcp:confirm").await["id"].as_str().unwrap().to_string();
    // A reloaded window gets the open dialog again.
    bridge.window_ready();
    assert_eq!(sent.lock().iter().filter(|(e, _)| e == "mcp:confirm").count(), 2);
    assert!(bridge.dialogs.answer_confirm(&id, true));
    assert_eq!(asking.await.unwrap(), Said::Yes);
    assert!(!bridge.dialogs.answer_confirm(&id, true));
}

#[tokio::test]
async fn ask_follows_the_gate_and_the_settings() {
    let (_dir, ctx, _router, bridge, sent) = bridge();
    let c = call("databases", "query", json!({}));
    assert_eq!(bridge.ask_text(&c, Gate::Read, ConfirmText::new("x {target}", "db")).await, Ok(true));
    ctx.state
        .change(
            |s| {
                let mut s = s.clone();
                s["settings"]["agentToolsConfirm"] = json!(false);
                Ok(s)
            },
            None,
            false,
        )
        .unwrap();
    // Questions off: Confirm goes on without a dialog, AlwaysConfirm still asks.
    assert_eq!(bridge.ask_text(&c, Gate::Confirm, ConfirmText::new("x {target}", "db")).await, Ok(true));
    assert!(last(&sent, "mcp:confirm").is_none());
    let asking = tokio::spawn({
        let (b, c) = (bridge.clone(), c.clone());
        async move {
            let key = "wykonać w bazie {target} zapytanie, które zmienia dane: {command}";
            b.ask_text(&c, Gate::AlwaysConfirm, ConfirmText::new(key, "db")).await
        }
    });
    let id = sent_event(&sent, "mcp:confirm").await["id"].as_str().unwrap().to_string();
    bridge.dialogs.answer_confirm(&id, false);
    assert_eq!(asking.await.unwrap(), Ok(false));
}

#[tokio::test]
async fn secret_answer_never_logged() {
    let (dir, ctx, _router, bridge, sent) = bridge();
    let prompt =
        json!({ "id": "q1", "kind": "password", "user": "root", "endpoint": "10.0.0.5:22", "canSave": true, "retry": false });
    let asking = tokio::spawn({
        let (b, p) = (bridge.clone(), prompt.clone());
        async move { b.secret("plain", "web", p).await }
    });
    let request = sent_event(&sent, "mcp:secret").await;
    assert_eq!(request["prompt"], prompt);
    assert_eq!(request["target"], "web");
    let answer = json!({ "promptId": "q1", "values": ["hunter2-secret"], "remember": false });
    assert!(bridge.dialogs.answer_secret(request["id"].as_str().unwrap(), Some(answer.clone())));
    // The answer goes to the caller (the SSH coordinator) as the reply of the prompt.
    assert_eq!(asking.await.unwrap(), Ok(Some(answer)));
    bridge.record("plain", "ssh", "installKey", "web", "ok");
    bridge.record("plain", "ssh", "test", "web", "Authentication failed");
    bridge.record("plain", "ssh", "test", "web", "no answer");
    let events = ctx.state.get()["automation"]["events"].clone();
    assert_eq!(events.as_array().unwrap().len(), 3, "{events}");
    assert_eq!(events[0]["action"], "app_ok");
    assert_eq!(events[0]["detail"], "ssh installKey: web");
    assert_eq!(events[0]["cellId"], "plain");
    assert_eq!(events[1]["action"], "app_failed");
    assert_eq!(events[1]["detail"], "ssh test: web (Authentication failed)");
    assert_eq!((&events[2]["action"], &events[2]["detail"]), (&json!("app_denied"), &json!("ssh test: web (no answer)")));
    let everything = format!("{} {:?}", ctx.state.get(), sent.lock());
    assert!(!everything.contains("hunter2-secret"));
    ctx.saver.stop();
    let logs: String = std::fs::read_dir(dir.path())
        .unwrap()
        .filter_map(|e| e.ok())
        .filter(|e| e.path().is_file())
        .map(|e| std::fs::read_to_string(e.path()).unwrap_or_default())
        .collect();
    assert!(!logs.contains("hunter2-secret"));
}

#[tokio::test]
async fn core_invoke_uses_registered_command() {
    let (_dir, ctx, router, bridge, _sent) = bridge();
    let direct =
        router.invoke(Call::new("ssh:knownHosts:list", Caller::new("main", "http://tauri.localhost/"), vec![])).await.unwrap();
    let _ = ctx.router.set(Arc::new(router));
    let Reply::Json(direct) = direct else { panic!("binary") };
    assert_eq!(bridge.core("ssh:knownHosts:list", vec![]).await, Ok(direct));
    // An unknown command is a readable error.
    let e = bridge.core("nope:nope", vec![]).await.unwrap_err();
    assert_eq!(e.describe(), "unknown command nope:nope");
}

/// Review finding: a dialog of a cell the user never named showed its UUID; it names the cell by its profile then.
#[tokio::test]
async fn an_unnamed_cell_is_named_by_its_profile() {
    let (_dir, ctx, _router, bridge, sent) = bridge();
    ctx.state
        .change(
            |s| {
                let mut s = s.clone();
                s["projects"][0]["tabs"][0]["cells"][0].as_object_mut().unwrap().remove("name");
                Ok(s)
            },
            None,
            false,
        )
        .unwrap();
    let asking = tokio::spawn({
        let b = bridge.clone();
        async move { b.confirm("plain", unimux_mcp::ConfirmText::new("usunąć notatkę {target}", "Plan")).await }
    });
    let request = sent_event(&sent, "mcp:confirm").await;
    assert_eq!(request["cellName"], "Claude");
    assert_eq!(request["cell"], "plain");
    bridge.dialogs.answer_confirm(request["id"].as_str().unwrap(), false);
    assert_eq!(asking.await.unwrap(), Said::No);
}

/// Review findings: removing a key showed its ID; publishing a public repository showed the local project, not the
/// repository and not that everyone would see it.
#[tokio::test(flavor = "multi_thread")]
async fn the_dialog_names_keys_and_public_repositories() {
    use unimux_mcp::apptools::find;
    use unimux_mcp::apptools::registry::CONFIRM_PUBLISH_PUBLIC;
    let (_dir, ctx, router, bridge, _sent) = bridge();
    let _ = ctx.router.set(Arc::new(router));
    let made = bridge
        .core("ssh:key:generate", vec![json!({ "label": "deploy", "type": "ed25519", "savePassphrase": false })])
        .await
        .unwrap();
    let key_id = made["key"]["id"].as_str().unwrap().to_string();
    let fingerprint = made["key"]["fingerprint"].as_str().unwrap().to_string();
    let def = find("ssh", "removeKey").unwrap();
    let c = call("ssh", "removeKey", json!({ "action": "removeKey", "keyId": key_id }));
    let text = bridge.describe(&c, def, unimux_mcp::ConfirmText::new(def.confirm.unwrap(), key_id.clone())).await.unwrap();
    assert_eq!(text.action_key, def.confirm.unwrap());
    assert_eq!(text.target, format!("deploy ({fingerprint})"));
    // An unknown key keeps what it was given.
    let c = call("ssh", "removeKey", json!({ "action": "removeKey", "keyId": "nope" }));
    let text = bridge.describe(&c, def, unimux_mcp::ConfirmText::new(def.confirm.unwrap(), "nope")).await.unwrap();
    assert_eq!(text.target, "nope");
    // installKey: the server by its address and the user the login signs in with, not the label alone.
    let host = "00000000-0000-4000-8000-0000000000a1";
    ctx.state
        .change(
            |st| {
                let mut st = st.clone();
                st["sshHosts"] = json!([{ "id": host, "label": "web", "address": "10.0.0.5", "port": 2222, "username": "root",
                    "createdAt": 1, "updatedAt": 1 }]);
                Ok(st)
            },
            None,
            false,
        )
        .unwrap();
    let def = find("ssh", "installKey").unwrap();
    let c = call("ssh", "installKey", json!({ "action": "installKey", "hostId": host, "keyId": key_id }));
    let text = bridge.describe(&c, def, unimux_mcp::ConfirmText::new(def.confirm.unwrap(), "web")).await.unwrap();
    assert_eq!(text.target, "web (root@10.0.0.5:2222)");
    assert_eq!(text.pinned["endpoint"], "web (root@10.0.0.5:2222)", "the run installs nowhere else");
    ctx.saver.stop();
    // Signed in to GitHub, as nobody else is asked about a publish.
    let ctx = crate::chat_wiring::tests::test_context_with(Default::default(), state());
    let (bridge, _sent) = bridge_over(
        &ctx,
        &[crate::commands::git::register, |r, _| {
            r.invoke("github:status", |_| async { Ok(json!({ "signedIn": true })) });
        }],
    );
    let def = find("git", "publish").unwrap();
    let publish = |private: Option<bool>| {
        let mut args = json!({ "action": "publish", "projectId": "p", "name": "acme-internal" });
        if let Some(p) = private {
            args["private"] = json!(p);
        }
        call("git", "publish", args)
    };
    // The repository and the folder it is published from (the project's: the cell has no worktree).
    let shown =
        bridge.describe(&publish(Some(false)), def, unimux_mcp::ConfirmText::new(def.confirm.unwrap(), "Proj")).await.unwrap();
    assert_eq!((shown.action_key, shown.target.as_str()), (CONFIRM_PUBLISH_PUBLIC, "acme-internal (/p)"));
    for private in [None, Some(true)] {
        let shown =
            bridge.describe(&publish(private), def, unimux_mcp::ConfirmText::new(def.confirm.unwrap(), "Proj")).await.unwrap();
        assert_eq!((shown.action_key, shown.target.as_str()), (def.confirm.unwrap(), "acme-internal (/p)"));
    }
}
