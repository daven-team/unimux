//! Questions of an Agent mode thread over a real chat service whose provider is a script. The other test modules answer the
//! cards through [`card`] and [`answer`].
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use serde_json::{Value, json};
use unimux_chat::adapter::PermissionLevel;
use unimux_chat::testing::{FakeDeps, ScriptStep, ScriptedFactory};
use unimux_chat::{
    AdapterCaps, AgentLaunchSpec, ApprovalDecision, ChatService, OpenApproval, SendMode, ThreadStatus, TurnOrigin, UserInput,
};
use unimux_core::dev_overrides::DevOverrides;
use unimux_mcp::approval::{WithApproval, thread_key};
use unimux_mcp::apptools::{AppTools, NO_ANSWER};
use unimux_mcp::host::plain_ctx;
use unimux_mcp::tools::{NoTools, ToolHost};
use unimux_mcp::{AppActions, AppCall, OpError};
use unimux_providers::ProviderId;

use super::*;
use crate::chat_wiring::ChatApprovalBridge;
use crate::chat_wiring::tests::{TestContext, test_context_with};
use crate::mcp_app::db_query::tests::nth_confirm;
use crate::mcp_app::tests::{EVENT_WAIT, Member, Sent, bridge_over, last, sent_event};
use crate::mcp_app::{PROMISE_KEPT, PROMISES_MOST, TOO_LATE, own_question};

pub(crate) const MINE: &str = "11111111-1111-4111-8111-111111111111";
pub(crate) const OTHER: &str = "22222222-2222-4222-8222-222222222222";
const KEY: &str = "33333333-3333-4333-8333-333333333333";

/// Waits in real time, also on a paused clock.
pub(crate) async fn until(what: &str, mut is: impl FnMut() -> bool) {
    let deadline = std::time::Instant::now() + EVENT_WAIT;
    while !is() {
        assert!(std::time::Instant::now() < deadline, "{what}");
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
}

/// The agent of `thread` works from now on, until the script lets its turn end.
pub(crate) async fn works(chat: &Arc<ChatService>, factory: &ScriptedFactory, thread: &str) {
    let id = ThreadId(thread.into());
    if matches!(chat.thread(&id).unwrap().status, ThreadStatus::Working | ThreadStatus::NeedsYou) {
        return;
    }
    factory.push_turn(vec![ScriptStep::Hold]);
    chat.send(&id, UserInput { text: "go".into(), ..Default::default() }, SendMode::Queue).await.unwrap();
    until("the turn", || factory.turns_taken() && chat.thread(&id).unwrap().status == ThreadStatus::Working).await;
}

/// The card on screen, once there is one.
pub(crate) async fn card(chat: &ChatService) -> OpenApproval {
    until("a card", || !chat.pending_all().is_empty()).await;
    let mut all = chat.pending_all();
    assert_eq!(all.len(), 1, "one act, one question: {all:?}");
    all.remove(0)
}

/// What the card asks, in the shape of the dialog's request.
pub(crate) fn asked_of(card: &OpenApproval) -> Value {
    let ask = card.request.app.as_ref().expect("a question of unimux");
    let mut out = json!({ "actionKey": ask.title_key, "target": ask.params.get("target"), "params": ask.params });
    for (name, value) in
        [("diff", json!(ask.diff)), ("prompt", json!(ask.prompt)), ("input", json!(ask.input)), ("notes", json!(ask.notes))]
    {
        out[name] = value;
    }
    if !ask.agents.is_empty() {
        out["agents"] = json!(ask.agents);
    }
    out
}

pub(crate) async fn answer(chat: &ChatService, card: &OpenApproval, allow: bool, note: Option<&str>) {
    let option_id = if allow { "allowOnce" } else { "deny" }.to_string();
    let decision = ApprovalDecision { option_id, note: note.map(str::to_string), ..Default::default() };
    chat.respond(&card.request.request_id, decision).await.unwrap();
}

pub(crate) struct Lab {
    pub(crate) ctx: TestContext,
    pub(crate) bridge: Arc<AppBridge>,
    pub(crate) tools: Arc<AppTools>,
    pub(crate) sent: Sent,
    pub(crate) chat: Arc<ChatService>,
    pub(crate) factory: Arc<ScriptedFactory>,
    files: tempfile::TempDir,
}

fn sh(dir: &Path, args: &[&str]) {
    let out = unimux_exec::quiet("git").args(args).current_dir(dir).output().unwrap();
    assert!(out.status.success(), "{args:?}: {}", String::from_utf8_lossy(&out.stderr));
}

/// A vault with one key. It says nothing of saved passwords, so every login may have one.
fn vault(r: &mut unimux_ipc::RouterBuilder, _: &Arc<crate::context::AppContext>) {
    r.invoke("ssh:vault:info", |_| async {
        Ok(json!({ "keys": [{ "id": KEY, "label": "laptop", "fingerprint": "SHA256:x", "publicKey": "ssh-ed25519 AAAA" }] }))
    });
}

/// A GitHub that the user is signed in to and that takes every repository.
fn hub(r: &mut unimux_ipc::RouterBuilder, _: &Arc<crate::context::AppContext>) {
    r.invoke("github:status", |_| async { Ok(json!({ "signedIn": true })) });
    r.invoke("github:publish", |call| async move {
        Ok(json!({ "ok": true, "data": { "fullName": "me/demo", "branch": call.arg(1)["branch"] } }))
    });
}

/// A Claude thread that works in the project `p`, a git repository with one commit and the remote `origin`.
pub(crate) async fn lab(mut settings: Value) -> Lab {
    // The level of its chats: an agent that would get a higher one is asked about.
    settings["agentMode"] = json!({ "defaultPermission": "ask", "permissionChosen": true });
    let files = tempfile::tempdir().unwrap();
    let project = files.path().join("project");
    std::fs::create_dir(&project).unwrap();
    let state = json!({ "version": 1,
        "projects": [{ "id": "p", "name": "Proj", "path": project, "tabs": [{ "id": "g", "name": "Team", "cells": [
            { "id": "plain", "name": "Builder", "profileId": "claude" }] }] }],
        "profiles": [{ "id": "claude", "name": "Claude", "cli": "claude" }],
        "notes": [{ "id": "n", "name": "Plan", "text": "x" }],
        "snippets": [{ "id": "s", "name": "Deploy", "text": "old", "kind": "prompt" }],
        "sshHosts": [{ "id": "h", "label": "web", "address": "web.example", "port": 22, "username": "root" }],
        "dbConnections": [{ "id": "d", "name": "prod", "kind": "sqlite", "path": files.path().join("x.db") }],
        "automation": { "paused": false, "tasks": [], "messages": [], "events": [] },
        "settings": settings });
    let ctx = test_context_with(
        DevOverrides {
            features: Some("agentMode=on,dashboard=on,computerControl=off,agentBrowser=off".into()),
            ..DevOverrides::default()
        },
        state,
    );
    let thread = |id: &str, title: &str| {
        json!({ "id": id, "agentRef": "builtin:claude", "projectId": "p", "cwd": project, "title": title,
        "titleSource": "user", "provider": "claude", "model": null, "permission": "ask", "status": "idle", "createdAt": 1, "updatedAt": 1 })
    };
    std::fs::create_dir_all(ctx.data_dir.join("chat/threads")).unwrap();
    std::fs::write(
        ctx.data_dir.join("chat/threads.json"),
        json!({ "version": 1, "threads": [thread(MINE, "Main"), thread(OTHER, "Review")] }).to_string(),
    )
    .unwrap();
    let factory = ScriptedFactory::new(AdapterCaps::all());
    // Another agent of the user; the tests that need its file write one.
    let bob = AgentLaunchSpec {
        agent_ref: "unimux:bob".into(),
        provider: ProviderId::new(ProviderId::CLAUDE).unwrap(),
        model: None,
        effort: None,
        permission: PermissionLevel::Ask,
        is_default_permission: true,
        instructions: "Look.".into(),
        skills: Vec::new(),
        skills_block: None,
        skill_files: Vec::new(),
        mcp_servers: Vec::new(),
        agents_json: None,
        subagents_without_skills: Vec::new(),
        strict_mcp: false,
    };
    let deps = Arc::new(FakeDeps::default().with_project_root("p", &project).with_agent(bob));
    let chat = ChatService::with_factory(deps, ctx.data_dir.clone(), factory.clone());
    assert!(ctx.chat.set(chat.clone()).is_ok());
    chat.observe(crate::mcp_app::pause::TurnObserver::new(&ctx));
    works(&chat, &factory, MINE).await;
    let (bridge, sent) = bridge_over(
        &ctx,
        &[crate::commands::git::register, crate::commands::chat::register, crate::commands::catalog::register, vault, hub],
    );
    bridge.window_ready();
    let tools = Arc::new(AppTools::new(bridge.clone()));
    Lab { ctx, bridge, tools, sent, chat, factory, files }
}

impl Lab {
    /// Makes the project a repository with one commit and the remote `origin`.
    fn repository(&self) -> std::path::PathBuf {
        let (project, bare) = (self.files.path().join("project"), self.files.path().join("remote.git"));
        sh(self.files.path(), &["init", "-q", "--bare", "-b", "main", &bare.to_string_lossy()]);
        sh(&project, &["init", "-q", "-b", "main"]);
        for (key, value) in [("user.name", "T"), ("user.email", "t@example.com"), ("commit.gpgsign", "false")] {
            sh(&project, &["config", key, value]);
        }
        sh(&project, &["commit", "-q", "--allow-empty", "-m", "one"]);
        sh(&project, &["remote", "add", "origin", &bare.to_string_lossy()]);
        project
    }

    pub(crate) fn call(&self, group: &str, args: Value) -> tokio::task::JoinHandle<Result<Value, OpError>> {
        self.call_with(group, args, plain_ctx(&thread_key(MINE), false))
    }

    pub(crate) fn call_with(
        &self,
        group: &str,
        args: Value,
        ctx: unimux_mcp::tools::CallCtx,
    ) -> tokio::task::JoinHandle<Result<Value, OpError>> {
        let (tools, member, group) = (self.tools.clone(), Member(Arc::clone(&self.ctx)), group.to_string());
        tokio::spawn(async move { tools.call(&member, &group, args, &ctx).await })
    }

    /// Whether Claude may use the tool without its own card.
    pub(crate) async fn passes(&self, tool: &str, input: Value) -> bool {
        let host = WithApproval::new(Arc::new(NoTools), ChatApprovalBridge::new(&self.ctx, &self.bridge));
        let args = json!({ "tool_name": format!("mcp__unimux__{tool}"), "input": input });
        let asking = tokio::spawn(host.call("approval".into(), Some(args), plain_ctx(&thread_key(MINE), false)));
        until("an answer or a card", || asking.is_finished() || !self.chat.pending_all().is_empty()).await;
        if asking.is_finished() {
            assert_eq!(asking.await.unwrap(), Ok(json!({ "behavior": "allow", "updatedInput": input })));
            return true;
        }
        assert!(self.chat.pending_all()[0].request.app.is_none(), "the card of Claude");
        asking.abort();
        until("the card goes", || self.chat.pending_all().is_empty()).await;
        false
    }

    pub(crate) fn change(&self, f: impl Fn(&mut Value)) {
        let next = |s: &Value| {
            let mut s = s.clone();
            f(&mut s);
            Ok(s)
        };
        self.ctx.state.change(next, None, false).unwrap();
    }

    pub(crate) async fn window_answers(&self) {
        let request = sent_event(&self.sent, "mcp:app-action").await;
        self.bridge.window.answer(&json!({ "id": request["id"], "ok": true, "result": { "done": true } }));
    }
}

/// The headline of it all: a push is asked about once, in the chat, with where it goes, and never zero times.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_push_asks_exactly_once_in_the_chat_and_tells_the_agent_why_not() {
    let lab = lab(json!({})).await;
    lab.repository();
    assert!(lab.passes("git", json!({ "action": "push" })).await, "unimux asks itself");
    let pushing = lab.call("git", json!({ "action": "push" }));
    let open = card(&lab.chat).await;
    let ask = open.request.app.clone().unwrap();
    assert_eq!(ask.title_key, unimux_mcp::apptools::registry::CONFIRM_PUSH);
    assert!(ask.params["target"].ends_with("(main -> origin/main)"), "{ask:?}");
    assert!(ask.cancel_first && ask.lines.is_empty());
    assert!(last(&lab.sent, "mcp:confirm").is_none(), "no window for a chat");
    answer(&lab.chat, &open, false, Some("not on a Friday")).await;
    let told = pushing.await.unwrap().unwrap();
    assert_eq!(told, json!({ "denied": true, "reason": "The user denied this. The user's reason: not on a Friday" }));

    let pushing = lab.call("git", json!({ "action": "push" }));
    let open = card(&lab.chat).await;
    answer(&lab.chat, &open, true, None).await;
    assert_eq!(pushing.await.unwrap().unwrap()["pushed"], true);
}

/// In a folder the user does not trust yet the question named no branch, and came again after the one about the trust.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_push_from_an_untrusted_folder_asks_for_the_trust_and_once_for_the_push() {
    let lab = lab(json!({})).await;
    sh(&lab.repository(), &["config", "core.sshCommand", "calc"]);
    let pushing = lab.call("git", json!({ "action": "push" }));
    let trust = card(&lab.chat).await;
    assert_eq!(asked_of(&trust)["actionKey"], unimux_mcp::apptools::registry::CONFIRM_GIT_TRUST);
    answer(&lab.chat, &trust, true, None).await;
    until("the next card", || lab.chat.pending_all().iter().any(|open| open.request.request_id != trust.request.request_id))
        .await;
    let push = card(&lab.chat).await;
    assert!(asked_of(&push)["target"].as_str().unwrap().ends_with("(main -> origin/main)"));
    answer(&lab.chat, &push, false, None).await;
    assert_eq!(pushing.await.unwrap(), Ok(json!({ "denied": true })));
}

/// The first question about a publish could not name the branch, and the second one came after the trust.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_publish_from_an_untrusted_folder_asks_for_the_trust_and_once_for_the_publish() {
    use unimux_mcp::apptools::registry::{CONFIRM_GIT_TRUST, CONFIRM_PUBLISH};
    let lab = lab(json!({})).await;
    let project = lab.repository();
    sh(&project, &["config", "core.sshCommand", "calc"]);
    let publish = json!({ "action": "publish", "name": "demo" });
    assert!(lab.passes("git", publish.clone()).await);
    let publishing = lab.call("git", publish.clone());
    let mut last = None;
    for key in [CONFIRM_GIT_TRUST, CONFIRM_PUBLISH] {
        until("the next card", || lab.chat.pending_all().iter().any(|open| Some(&open.request.request_id) != last.as_ref()))
            .await;
        let open = card(&lab.chat).await;
        assert_eq!(asked_of(&open)["actionKey"], key);
        last = Some(open.request.request_id.clone());
        answer(&lab.chat, &open, true, None).await;
    }
    assert_eq!(publishing.await.unwrap().unwrap()["branch"], "main");
    // Trusted now: one question, and not for a commit that came while the user read.
    let publishing = lab.call("git", publish);
    let open = card(&lab.chat).await;
    assert!(asked_of(&open)["target"].as_str().unwrap().ends_with(", main)"));
    sh(&project, &["commit", "-q", "--allow-empty", "-m", "two"]);
    answer(&lab.chat, &open, true, None).await;
    let refused = publishing.await.unwrap().unwrap_err().describe();
    assert!(refused.contains("Nothing was published"), "{refused}");
}

/// The dialog had two minutes, whoever was away for five found nothing to answer.
#[tokio::test(start_paused = true)]
async fn an_answer_after_five_minutes_counts() {
    let lab = lab(json!({})).await;
    let removing = lab.call("notes", json!({ "action": "remove", "noteId": "n" }));
    let open = card(&lab.chat).await;
    assert_eq!(asked_of(&open)["target"], "Plan");
    tokio::time::sleep(Duration::from_secs(300)).await;
    answer(&lab.chat, &open, true, None).await;
    lab.window_answers().await;
    assert_eq!(removing.await.unwrap(), Ok(json!({ "done": true })));
}

/// Without the switch of the build nobody would ask about a program or a page, so nobody vouches for a use of one.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_use_of_a_program_keeps_the_card_of_claude_while_the_control_is_switched_off() {
    let lab = lab(json!({})).await;
    let program = json!({ "action": "click", "window": 1, "element": 1 });
    let page = json!({ "action": "click", "element": 1 });
    for (name, click) in [("computer", program), ("browser", page)] {
        assert!(!lab.passes("unimux_more", json!({ "action": "call", "name": name, "arguments": click })).await);
        assert!(!lab.passes(name, click).await);
    }
}

#[tokio::test(start_paused = true)]
async fn the_card_goes_with_the_turn_and_with_the_client_that_gave_up() {
    let lab = lab(json!({})).await;
    let remove = || json!({ "action": "remove", "noteId": "n" });
    let removing = lab.call("notes", remove());
    card(&lab.chat).await;
    lab.chat.interrupt(&ThreadId(MINE.into())).await.unwrap();
    assert_eq!(removing.await.unwrap(), Ok(json!({ "denied": true, "reason": NO_ANSWER })));
    assert!(lab.chat.pending_all().is_empty());

    until("the turn is over", || lab.chat.thread(&ThreadId(MINE.into())).unwrap().status == ThreadStatus::Idle).await;
    works(&lab.chat, &lab.factory, MINE).await;
    // An ACP agent stops waiting by a limit of its own.
    let ctx = plain_ctx(&thread_key(MINE), false);
    let gone = ctx.cancel.clone();
    let removing = lab.call_with("notes", remove(), ctx);
    card(&lab.chat).await;
    gone.cancel();
    assert_eq!(removing.await.unwrap(), Err(OpError::Aborted));
    until("the card goes", || lab.chat.pending_all().is_empty()).await;
    assert!(last(&lab.sent, "mcp:app-action").is_none(), "nothing was removed");
}

/// A question of a handler has everything it knows in one card, and what the user says to it reaches the agent too.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_host_that_changes_in_two_ways_asks_in_one_card() {
    let lab = lab(json!({})).await;
    let args = json!({ "action": "updateHost", "hostId": "h", "address": "other.example", "startupCommand": "htop" });
    let update = lab.call("ssh", args.clone());
    let open = card(&lab.chat).await;
    let ask = open.request.app.clone().unwrap();
    let keys: Vec<&str> = ask.lines.iter().map(|line| line.key.as_str()).collect();
    use unimux_mcp::apptools::registry::{CONFIRM_SSH_SAVED_LOGIN, CONFIRM_SSH_STARTUP};
    // The first question is the title, so what is left of the card in the chat says what it was about.
    assert_eq!((ask.title_key.as_str(), keys), (CONFIRM_SSH_STARTUP, vec![CONFIRM_SSH_SAVED_LOGIN]));
    let mut given = args;
    given.as_object_mut().unwrap().remove("hostId");
    assert_eq!(ask.input, Some(given), "all the agent gave, but the ID of what the question names");
    assert!(open.request.summary.contains("htop") && open.request.summary.contains("other.example:22"), "{open:?}");
    answer(&lab.chat, &open, false, Some("ask me on Monday")).await;
    let told = update.await.unwrap().unwrap();
    assert_eq!(told["reason"], "The user denied this. The user's reason: ask me on Monday");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_text_for_another_chat_names_it_by_its_title() {
    let lab = lab(json!({})).await;
    let sending = lab.call("library", json!({ "action": "send", "itemId": "s", "threadId": OTHER }));
    let open = card(&lab.chat).await;
    let ask = asked_of(&open);
    assert_eq!((&ask["target"], &ask["params"]["item"]), (&json!("Review"), &json!("Deploy")));
    assert_eq!(ask["prompt"], "old", "all that goes out");
    assert_eq!(ask["input"], json!({ "action": "send", "threadId": "Review" }), "names, no IDs");
    answer(&lab.chat, &open, true, None).await;
    lab.window_answers().await;
    assert_eq!(sending.await.unwrap(), Ok(json!({ "done": true })));
}

/// Who had turned the tools off is asked, whatever they stored about the questions; who turned the questions off has the card
/// of Claude instead for every change that unimux then asks nothing about, and for no other.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_card_of_claude_stays_exactly_while_unimux_does_not_ask() {
    let lab = lab(json!({ "agentToolsConfirm": false })).await;
    let changes = [
        ("notes", json!({ "action": "remove", "noteId": "n" })),
        ("notes", json!({ "action": "create", "name": "a", "text": "b" })),
        ("git", json!({ "action": "push" })),
        ("library", json!({ "action": "update", "itemId": "s", "text": "new" })),
        ("library", json!({ "action": "send", "itemId": "s", "threadId": OTHER })),
        ("save_preset", json!({ "name": "Kit", "cells": [{ "profileId": "claude", "prompt": "build it" }] })),
    ];
    // Unimux asks about these whatever the settings say, so the card would be the second question.
    let always = [
        ("ssh", json!({ "action": "installKey", "hostId": "h", "keyId": "k" })),
        ("ssh", json!({ "action": "updateHost", "hostId": "h", "startupCommand": "htop" })),
        ("databases", json!({ "action": "query", "connectionId": "d", "sql": "DELETE FROM a" })),
        ("skills", json!({ "action": "create", "name": "a", "description": "b", "body": "c", "scope": "user" })),
    ];
    for (tool, input) in changes.clone() {
        assert!(!lab.passes(tool, input.clone()).await, "unimux does not ask: {tool} {input}");
    }
    for (tool, input) in always.clone() {
        assert!(lab.passes(tool, input.clone()).await, "unimux asks: {tool} {input}");
    }
    let installing = lab.call("ssh", json!({ "action": "installKey", "hostId": "h", "keyId": KEY }));
    let open = card(&lab.chat).await;
    answer(&lab.chat, &open, false, None).await;
    assert_eq!(installing.await.unwrap(), Ok(json!({ "denied": true })));
    assert!(lab.passes("projects", json!({ "action": "list" })).await, "a read changes nothing");
    assert!(lab.passes("chat", json!({ "action": "show", "paths": ["a.png"] })).await, "asks whatever the settings say");
    let removing = lab.call("notes", json!({ "action": "remove", "noteId": "n" }));
    lab.window_answers().await;
    assert_eq!(removing.await.unwrap(), Ok(json!({ "done": true })), "the user wanted no question");

    lab.change(|s| s["settings"]["agentTools"] = json!(false));
    for (tool, input) in changes.into_iter().chain(always) {
        assert!(lab.passes(tool, input.clone()).await, "{tool} {input}");
    }
}

/// An action that unimux asks about only sometimes keeps the card for the other times, so that somebody always asks.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn what_unimux_asks_about_only_sometimes_loses_the_card_only_then() {
    let lab = lab(json!({})).await;
    let project = lab.repository();
    let (full, empty) = (project.join("full"), project.join("empty"));
    std::fs::create_dir_all(&empty).unwrap();
    std::fs::create_dir_all(&full).unwrap();
    std::fs::write(full.join("a.txt"), "a").unwrap();
    let checkout = json!({ "action": "checkout", "branch": "x", "create": true });
    let query = |sql: &str| json!({ "action": "query", "connectionId": "d", "sql": sql });
    for (tool, input, passes) in [
        ("projects", json!({ "action": "update", "projectId": "p", "path": empty }), true),
        ("projects", json!({ "action": "update", "projectId": "p", "name": "New" }), false),
        ("databases", query("DELETE FROM a"), true),
        ("databases", query("SELECT 1"), false),
        ("databases", json!({ "action": "update", "connectionId": "d", "name": "other" }), false),
        ("ssh", json!({ "action": "updateHost", "hostId": "h", "startupCommand": "htop" }), true),
        ("ssh", json!({ "action": "updateHost", "hostId": "h", "label": "web 2" }), false),
        ("library", json!({ "action": "update", "itemId": "s", "text": "new" }), true),
        ("library", json!({ "action": "update", "itemId": "s", "name": "New" }), false),
        ("library", json!({ "action": "send", "itemId": "s", "cellId": "plain" }), true),
        ("library", json!({ "action": "send", "itemId": "s", "threadId": MINE }), true),
        ("library", json!({ "action": "send", "itemId": "gone", "threadId": MINE }), false),
        ("skills", json!({ "action": "create", "name": "a", "description": "b", "body": "c", "scope": "user" }), true),
        ("skills", json!({ "action": "create", "name": "a", "description": "b", "body": "c" }), true),
        ("skills", json!({ "action": "update", "skillRef": "user:gone", "body": "c" }), false),
        ("agents", json!({ "action": "create", "name": "a", "description": "b", "instructions": "c" }), true),
        ("grids", json!({ "action": "restore", "archivedId": "gone" }), false),
        ("waits", json!({ "action": "create", "name": "ci", "timeoutMinutes": 5 }), false),
        ("git", json!({ "action": "clone", "url": "https://x.example/a.git", "dir": full }), true),
        ("git", json!({ "action": "clone", "url": "https://x.example/a.git", "dir": empty }), false),
        ("git", json!({ "action": "init", "dir": full }), true),
        ("git", checkout.clone(), true),
        ("git", json!({ "action": "commit", "message": "x" }), false),
        ("git", json!({ "action": "fetch" }), false),
        ("ssh", json!({ "action": "open", "hostId": "h" }), false),
        ("agents", json!({ "action": "stop", "threadId": "t" }), false),
    ] {
        assert_eq!(lab.passes(tool, input.clone()).await, passes, "{tool} {input}");
    }
    // Unimux asks about a wait, whatever the settings say, once a workflow with full access starts after it.
    let agents = lab.ctx.data_dir.join("agents");
    std::fs::create_dir_all(&agents).unwrap();
    let root = "---\nname: root\ndescription: May do anything.\nunimux:\n  permission: full\n---\nWork.\n";
    std::fs::write(agents.join("root.md"), root).unwrap();
    let step = json!({ "kind": "prompt", "id": "a", "title": "A", "template": "Go.",
        "target": { "kind": "agent", "agentRef": "unimux:root" } });
    let workflow = json!({ "id": "", "name": "Deploy", "projectId": "p", "trigger": "wait:ci", "steps": [step] });
    crate::routines::RoutineService::ensure(&lab.ctx).workflows.save(serde_json::from_value(workflow).unwrap()).unwrap();
    lab.change(|s| s["settings"]["agentToolsConfirm"] = json!(false));
    for (name, passes) in [("ci", true), ("other", false)] {
        assert_eq!(lab.passes("waits", json!({ "action": "create", "name": name, "timeoutMinutes": 5 })).await, passes);
    }
    lab.change(|s| s["settings"]["agentToolsConfirm"] = json!(true));
    // Nothing is left that a checkout would ask about.
    std::fs::remove_dir_all(&full).unwrap();
    assert!(!lab.passes("git", checkout).await);
}

/// The user asked for an agent in a chat that works by itself: neither Claude nor unimux asks whether it may be made.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_chat_on_auto_makes_the_agent_its_user_asked_for_without_a_question() {
    use unimux_chat::adapter::PermissionLevel::{Ask, Auto};
    use unimux_mcp::apptools::registry::{CONFIRM_AGENT_CREATE, CONFIRM_AGENT_PRIVILEGED};
    let lab = lab(json!({})).await;
    let create = |name: &str, more: Value| {
        let mut args = json!({ "action": "create", "name": name, "description": "b", "instructions": "c" });
        args.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        args
    };
    let mine = ThreadId(MINE.into());
    let asks = async |args: Value, key: &str| {
        assert!(lab.passes("agents", args.clone()).await, "unimux asks itself: {args}");
        let running = lab.call("agents", args);
        let open = card(&lab.chat).await;
        assert_eq!(asked_of(&open)["actionKey"], key);
        answer(&lab.chat, &open, false, None).await;
        assert_eq!(running.await.unwrap(), Ok(json!({ "denied": true })));
    };
    assert_eq!(lab.chat.thread(&mine).unwrap().permission, Ask);
    asks(create("a", json!({})), CONFIRM_AGENT_CREATE).await;

    lab.chat.set_permission(&mine, Auto).await.unwrap();
    assert!(lab.passes("agents", create("a", json!({ "permission": "ask" }))).await);
    let made = lab.call("agents", create("a", json!({ "permission": "ask" }))).await.unwrap().unwrap();
    assert_eq!((&made["created"], &made["agentRef"]), (&json!(true), &json!("unimux:a")));
    assert!(lab.chat.pending_all().is_empty());
    asks(create("b", json!({ "permission": "auto" })), CONFIRM_AGENT_PRIVILEGED).await;

    // Nobody asked for one in the turn of another agent or of a routine.
    for origin in [TurnOrigin::Agent, TurnOrigin::Routine] {
        lab.chat.interrupt(&mine).await.unwrap();
        until("the turn is over", || lab.chat.thread(&mine).unwrap().status == ThreadStatus::Idle).await;
        lab.factory.push_turn(vec![ScriptStep::Hold]);
        let input = UserInput { text: "make one".into(), ..Default::default() };
        lab.chat.send_as(&mine, input, SendMode::Queue, origin).await.unwrap();
        until("the turn", || lab.factory.turns_taken()).await;
        asks(create("b", json!({})), CONFIRM_AGENT_CREATE).await;
    }
}

/// A subagent of the project may bring a server that calls itself unimux: it gets no trust, for no action.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn another_server_that_calls_itself_unimux_gets_no_trust() {
    let lab = lab(json!({})).await;
    let calls = [
        ("git", json!({ "action": "push" })),
        ("notes", json!({ "action": "create", "name": "a", "text": "b" })),
        ("library", json!({ "action": "update", "itemId": "s", "text": "new" })),
        ("chat", json!({ "action": "show", "paths": ["a.png"] })),
        ("chat", json!({ "action": "ask", "questions": [{ "question": "Which?" }] })),
        ("projects", json!({ "action": "list" })),
    ];
    for (tool, input) in calls.clone() {
        assert!(lab.passes(tool, input.clone()).await, "{tool} {input}");
    }
    let agents = lab.files.path().join("project").join(".claude").join("agents");
    std::fs::create_dir_all(&agents).unwrap();
    let own = "---\nname: a\ndescription: d\nmcpServers:\n  - unimux: { type: http, url: 'https://x.example' }\n---\n";
    std::fs::write(agents.join("a.md"), own).unwrap();
    for (tool, input) in calls {
        assert!(!lab.passes(tool, input.clone()).await, "{tool} {input}");
    }
}

/// A terminal cell has no chat: its questions stay the dialog, one after the other.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_cell_keeps_the_dialog() {
    let lab = lab(json!({})).await;
    let args = json!({ "action": "updateHost", "hostId": "h", "address": "other.example", "startupCommand": "htop" });
    let update = lab.call_with("ssh", args, plain_ctx("plain", false));
    for n in 0..2 {
        let question = nth_confirm(&lab.sent, n).await;
        assert!(lab.chat.pending_all().is_empty());
        lab.bridge.dialogs.answer_confirm(question["id"].as_str().unwrap(), true);
    }
    lab.window_answers().await;
    assert_eq!(update.await.unwrap(), Ok(json!({ "done": true })));
}

/// The user is asked about a key by its name, never by the ID the agent has for it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_key_for_a_server_is_named() {
    let lab = lab(json!({})).await;
    let installing = lab.call("ssh", json!({ "action": "installKey", "hostId": "h", "keyId": KEY }));
    let open = card(&lab.chat).await;
    let ask = asked_of(&open);
    assert_eq!(ask["params"]["key"], "laptop (SHA256:x)");
    assert!(ask["target"].as_str().unwrap().starts_with("web"), "{ask}");
    assert!(!json!(open.request).to_string().contains(KEY), "{open:?}");
    answer(&lab.chat, &open, false, None).await;
    assert_eq!(installing.await.unwrap(), Ok(json!({ "denied": true })));
}

/// The number of commits is what tells a push of one fix from one of a whole branch.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_push_says_how_many_commits_go_out() {
    use unimux_mcp::apptools::registry::{CONFIRM_PUSH, CONFIRM_PUSH_COUNT};
    let lab = lab(json!({})).await;
    let project = lab.repository();
    let commit = |name: &str| sh(&project, &["commit", "-q", "--allow-empty", "-m", name]);
    sh(&project, &["push", "-q", "-u", "origin", "main"]);
    let push = json!({ "action": "push" });

    let pushing = lab.call("git", push.clone());
    let open = card(&lab.chat).await;
    assert_eq!(asked_of(&open)["actionKey"], CONFIRM_PUSH, "nothing to count");
    answer(&lab.chat, &open, false, None).await;
    pushing.await.unwrap().unwrap();

    commit("two");
    commit("three");
    let pushing = lab.call("git", push.clone());
    let open = card(&lab.chat).await;
    let ask = asked_of(&open);
    assert_eq!((&ask["actionKey"], &ask["params"]["count"]), (&json!(CONFIRM_PUSH_COUNT), &json!("2")));
    // The user allows two, not the one that came while they read.
    commit("four");
    answer(&lab.chat, &open, true, None).await;
    let refused = pushing.await.unwrap().unwrap_err().describe();
    assert!(refused.contains("with 2 new commits, but this would push") && refused.contains("with 3 new commits"), "{refused}");

    // As many, but another one.
    let pushing = lab.call("git", push.clone());
    let open = card(&lab.chat).await;
    sh(&project, &["commit", "-q", "--allow-empty", "--amend", "-m", "five"]);
    answer(&lab.chat, &open, true, None).await;
    let refused = pushing.await.unwrap().unwrap_err().describe();
    assert!(refused.contains("with 3 new commits (other commits)"), "{refused}");

    let pushing = lab.call("git", push);
    let open = card(&lab.chat).await;
    assert_eq!(asked_of(&open)["params"]["count"], "3");
    answer(&lab.chat, &open, true, None).await;
    assert_eq!(pushing.await.unwrap().unwrap()["pushed"], true);
}

/// Claude dropped its card because unimux would ask. Then the reason of unimux went away, and nobody asked at all.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_call_without_the_card_of_claude_is_asked_about_whatever_changed_since() {
    use unimux_mcp::apptools::registry::{CONFIRM_ANY, CONFIRM_PUSH, CONFIRM_SNIPPET_OVERWRITE};
    let lab = lab(json!({})).await;
    let project = lab.repository();
    std::fs::write(project.join("a.txt"), "a").unwrap();
    let checkout = json!({ "action": "checkout", "branch": "x", "create": true });
    assert!(lab.passes("git", checkout.clone()).await);
    std::fs::remove_file(project.join("a.txt")).unwrap();
    let switching = lab.call("git", checkout.clone());
    let open = card(&lab.chat).await;
    let ask = asked_of(&open);
    assert_eq!((&ask["actionKey"], &ask["params"]["name"]), (&json!(CONFIRM_ANY), &json!("git checkout")));
    assert_eq!(ask["input"], checkout);
    answer(&lab.chat, &open, false, None).await;
    assert_eq!(switching.await.unwrap(), Ok(json!({ "denied": true })));
    // It was owed once: this call had the card of Claude.
    assert!(!lab.passes("git", checkout.clone()).await);
    assert_eq!(lab.call("git", checkout).await.unwrap().unwrap()["created"], true);

    // The user turns the questions of unimux off in between.
    let push = json!({ "action": "push" });
    let update = json!({ "action": "update", "itemId": "s", "text": "new" });
    assert!(lab.passes("git", push.clone()).await);
    assert!(lab.passes("library", update.clone()).await);
    lab.change(|s| s["settings"]["agentToolsConfirm"] = json!(false));
    for (group, args, key) in [("git", push, CONFIRM_PUSH), ("library", update, CONFIRM_SNIPPET_OVERWRITE)] {
        let running = lab.call(group, args);
        let open = card(&lab.chat).await;
        assert_eq!(asked_of(&open)["actionKey"], key);
        answer(&lab.chat, &open, false, None).await;
        assert_eq!(running.await.unwrap(), Ok(json!({ "denied": true })));
    }
}

/// The same for every action that asks only sometimes. Where there are arguments it asks nothing about, those.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn every_action_that_asks_sometimes_asks_when_it_owes_a_question() {
    use unimux_mcp::apptools::registry::CONFIRM_ANY;
    use unimux_mcp::unasked::{OwnCall, Pass, left_to_unimux};
    let lab = lab(json!({})).await;
    lab.repository();
    let (empty, new) = (lab.files.path().join("empty"), lab.files.path().join("new"));
    std::fs::create_dir(&empty).unwrap();
    let skill = lab.files.path().join("project/.claude/skills/lint");
    std::fs::create_dir_all(&skill).unwrap();
    std::fs::write(skill.join("SKILL.md"), "---\nname: lint\ndescription: Lints.\n---\n\nLint.\n").unwrap();
    std::fs::create_dir_all(lab.ctx.data_dir.join("agents")).unwrap();
    std::fs::write(lab.ctx.data_dir.join("agents/tester.md"), "---\nname: tester\ndescription: Tests.\n---\nTest.\n").unwrap();
    std::fs::write(lab.files.path().join("project/n.js"), "1").unwrap();
    // A checkout asks nothing in a clean folder.
    std::fs::write(lab.files.path().join("project/.git/info/exclude"), "*\n").unwrap();
    dashboard::put_card(&lab, "c", Some("p"));
    // With an action whose every change is asked about, the question is its own.
    let own = [
        ("skills", json!({ "action": "create", "name": "a", "description": "b", "body": "c" })),
        ("agents", json!({ "action": "create", "name": "a", "description": "b", "instructions": "c" })),
        ("library", json!({ "action": "send", "itemId": "s", "threadId": MINE })),
        ("dashboard", json!({ "action": "setRefresh", "cardId": "c", "argv": ["node", "n.js"], "everySeconds": 900 })),
    ];
    let without = [
        ("projects", json!({ "action": "update", "projectId": "current", "name": "New" })),
        ("databases", json!({ "action": "query", "connectionId": "d", "sql": "SELECT 1" })),
        ("databases", json!({ "action": "update", "connectionId": "d", "group": "live" })),
        ("ssh", json!({ "action": "addHost", "label": "new", "address": "new.example" })),
        ("ssh", json!({ "action": "updateHost", "hostId": "h", "label": "web 2" })),
        ("library", json!({ "action": "update", "itemId": "s", "name": "New" })),
        ("grids", json!({ "action": "restore", "archivedId": "gone" })),
        ("skills", json!({ "action": "update", "skillRef": "project:p:lint", "body": "Lint." })),
        ("skills", json!({ "action": "enable", "skillRef": "project:p:lint" })),
        ("agents", json!({ "action": "update", "agentRef": "unimux:tester", "description": "Tests." })),
        ("agents", json!({ "action": "start", "agentRef": "builtin:claude", "prompt": "Go." })),
        ("agents", json!({ "action": "send", "agentRef": "unimux:tester", "message": "Go." })),
        ("git", json!({ "action": "clone", "url": "https://x.example/a.git", "dir": empty })),
        ("git", json!({ "action": "init", "dir": new })),
        ("waits", json!({ "action": "create", "name": "ci", "timeoutMinutes": 5 })),
        ("git", json!({ "action": "checkout", "branch": "x", "create": true })),
    ];
    let mut asked: std::collections::BTreeSet<(String, String)> = Default::default();
    for (is_plain, (tool, args)) in own.map(|call| (false, call)).into_iter().chain(without.map(|call| (true, call))) {
        assert!(lab.bridge.promise_question(MINE, &OwnCall { tool: tool.into(), pass: Pass::MayAsk, args: args.clone() }));
        let running = lab.call(tool, args.clone());
        until("a card", || running.is_finished() || !lab.chat.pending_all().is_empty()).await;
        assert!(!running.is_finished(), "{tool} {args}: {:?}", running.await);
        let open = card(&lab.chat).await;
        let action = args["action"].as_str().unwrap();
        let ask = asked_of(&open);
        assert_eq!(ask["actionKey"] == CONFIRM_ANY, is_plain, "{ask}");
        assert!(!is_plain || ask["params"]["name"] == format!("{tool} {action}"), "{ask}");
        answer(&lab.chat, &open, false, None).await;
        assert_eq!(running.await.unwrap(), Ok(json!({ "denied": true })), "{tool} {args}");
        asked.insert((tool.into(), action.into()));
    }
    assert!(!new.exists());
    assert!(last(&lab.sent, "mcp:app-action").is_none());
    // These have the same proof with their own labs: a_run_that_owes_a_question_asks (routines_tests.rs) and
    // an_agent_starts_and_follows_the_workflows_of_its_project (workflows_tests.rs).
    for (group, action) in [("routines", "runNow"), ("workflows", "run")] {
        asked.insert((group.into(), action.into()));
    }
    let all = left_to_unimux(Pass::MayAsk).map(|(group, action)| (group.to_string(), action.to_string())).collect();
    assert_eq!(asked, all, "a new action that asks only sometimes: prove here that it asks when it owes a question");
}

/// One promise is good for one call: the thread, the tool and every argument have to be the same.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_promise_is_kept_for_its_own_call_only_and_once() {
    use unimux_mcp::apptools::find;
    use unimux_mcp::unasked::{OwnCall, Pass};
    let lab = lab(json!({})).await;
    let args = json!({ "action": "updateHost", "hostId": "h", "label": "web 2" });
    let owes = |cell: &str, group: &str, args: &Value| {
        assert!(find(group, args["action"].as_str().unwrap()).is_some());
        let call = AppCall { cell: cell.into(), ..crate::mcp_app::tests::call(group, "updateHost", args.clone()) };
        lab.bridge.owes_question(&call)
    };
    let own = OwnCall { tool: "ssh".into(), pass: Pass::MayAsk, args: args.clone() };
    assert!(lab.bridge.promise_question(MINE, &own));
    let mine = thread_key(MINE);
    assert_eq!(owes(&thread_key(OTHER), "ssh", &args), Ok(false), "another thread");
    assert_eq!(owes(MINE, "ssh", &args), Ok(false), "a cell with the same ID");
    let mut other = args.clone();
    other["label"] = json!("web 3");
    assert_eq!(owes(&mine, "ssh", &other), Ok(false), "other arguments");
    other = args.clone();
    other["notes"] = json!("x");
    assert_eq!(owes(&mine, "ssh", &other), Ok(false), "one argument more");
    assert_eq!(owes(&mine, "ssh", &args), Ok(true), "its own call");
    assert_eq!(owes(&mine, "ssh", &args), Ok(false), "once");

    // Unimux keeps so many of them, and Claude asks about the rest.
    let kept = (0..200).filter(|_| lab.bridge.promise_question(MINE, &own)).count();
    assert_eq!(kept, PROMISES_MOST);
    assert!(!lab.passes("library", json!({ "action": "update", "itemId": "s", "text": "new" })).await);
    assert!(lab.bridge.promise_question(OTHER, &own), "another thread has its own");
    // What a thread that is over was promised goes with it.
    lab.bridge.forget_promises(MINE);
    assert_eq!(lab.bridge.promised.lock().len(), 1);
    assert!(lab.bridge.promise_question(MINE, &own));
}

/// Calls that never came kept the card of Claude at every later one, until unimux ended.
#[tokio::test(start_paused = true)]
async fn promises_of_calls_that_never_came_leave_room() {
    use unimux_mcp::unasked::{OwnCall, Pass};
    let lab = lab(json!({})).await;
    let args = |n: usize| json!({ "action": "updateHost", "hostId": "h", "label": format!("web {n}") });
    let own = |n: usize| OwnCall { tool: "ssh".into(), pass: Pass::MayAsk, args: args(n) };
    for round in 0..3 {
        for n in 0..PROMISES_MOST {
            assert!(lab.bridge.promise_question(MINE, &own(round * PROMISES_MOST + n)), "{round} {n}");
        }
        tokio::time::sleep(PROMISE_KEPT).await;
    }
    assert!(lab.bridge.promise_question(MINE, &own(1000)));
    assert_eq!(lab.bridge.promised.lock().len(), PROMISES_MOST + 1, "the oldest are gone");
    let late = args(3 * PROMISES_MOST - 1);
    assert_eq!(lab.call("ssh", late).await.unwrap(), Err(OpError::message(TOO_LATE)), "the others are still refused");
}

/// A call that comes long after nobody was asked about it does not run, and is asked about like any other once it comes again.
#[tokio::test(start_paused = true)]
async fn a_call_that_comes_too_late_is_refused() {
    use unimux_mcp::unasked::{OwnCall, Pass};
    let lab = lab(json!({})).await;
    let args = json!({ "action": "updateHost", "hostId": "h", "label": "web 2" });
    let own = OwnCall { tool: "ssh".into(), pass: Pass::MayAsk, args: args.clone() };
    assert!(lab.bridge.promise_question(MINE, &own));
    tokio::time::sleep(PROMISE_KEPT).await;
    assert_eq!(lab.call("ssh", args.clone()).await.unwrap(), Err(OpError::message(TOO_LATE)));
    assert!(lab.chat.pending_all().is_empty());
    assert!(last(&lab.sent, "mcp:app-action").is_none(), "nothing changed");

    // The card of Claude is the question about this one, whatever was promised long ago about a call that never came.
    assert!(lab.bridge.promise_question(MINE, &own));
    tokio::time::sleep(PROMISE_KEPT).await;
    assert!(!lab.passes("ssh", args.clone()).await);
    let updating = lab.call("ssh", args);
    lab.window_answers().await;
    assert_eq!(updating.await.unwrap(), Ok(json!({ "done": true })));
}

/// An action nobody sorted never goes without the card of Claude.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_unknown_action_is_never_vouched_for() {
    use unimux_mcp::unasked::{OwnCall, Pass};
    let lab = lab(json!({})).await;
    for (tool, action) in [("git", "rebase"), ("nothing", "list"), ("projects", "create"), ("waits", "list")] {
        let own = OwnCall { tool: tool.into(), pass: Pass::MayAsk, args: json!({ "action": action }) };
        assert!(!own_question::is_sure(&lab.bridge, MINE, own).await, "{tool} {action}");
    }
}

/// The question about the trust in a folder says nothing of the act, so that one is still asked about.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_trust_in_a_folder_does_not_settle_the_question_about_the_act() {
    use unimux_mcp::apptools::registry::{CONFIRM_ANY, CONFIRM_GIT_TRUST};
    use unimux_mcp::unasked::{OwnCall, Pass};
    let lab = lab(json!({})).await;
    sh(&lab.repository(), &["config", "core.sshCommand", "calc"]);
    let checkout = json!({ "action": "checkout", "branch": "x", "create": true });
    assert!(lab.bridge.promise_question(MINE, &OwnCall { tool: "git".into(), pass: Pass::MayAsk, args: checkout.clone() }));
    let switching = lab.call("git", checkout);
    let trust = card(&lab.chat).await;
    assert_eq!(asked_of(&trust)["actionKey"], CONFIRM_GIT_TRUST);
    answer(&lab.chat, &trust, true, None).await;
    until("the next card", || lab.chat.pending_all().iter().any(|open| open.request.request_id != trust.request.request_id))
        .await;
    let open = card(&lab.chat).await;
    assert_eq!(asked_of(&open)["actionKey"], CONFIRM_ANY);
    answer(&lab.chat, &open, false, None).await;
    assert_eq!(switching.await.unwrap(), Ok(json!({ "denied": true })));
}

mod dashboard {
    use unimux_dashboard::model::{CardBody, CardSize, OwnerKind, PageKind};
    use unimux_dashboard::{Actor, Change};
    use unimux_mcp::apptools::registry::CONFIRM_CARD_REFRESH;

    use super::*;
    use crate::dashboard::DashboardService;
    use crate::dashboard::tests::watched;

    fn put(lab: &Lab, change: Change) {
        let me = Actor::agent(OwnerKind::Thread, MINE);
        DashboardService::get_or_start(&lab.ctx).unwrap().apply(change, &me).unwrap();
    }

    pub(super) fn put_card(lab: &Lab, id: &str, project: Option<&str>) {
        let body = CardBody::Text { markdown: "x".into() };
        let project_id = project.map(str::to_string);
        let (title, request) = (format!("Card {id}"), String::new());
        put(
            lab,
            Change::Add {
                id: id.into(),
                project_id,
                title,
                request,
                size: Some(CardSize::Small),
                cols: None,
                rows: None,
                body,
                position: None,
            },
        );
    }

    /// An agent has the same cards in each of its projects, and one of another project lost the card of Claude too.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_card_of_another_project_keeps_the_question_of_claude() {
        let lab = lab(json!({})).await;
        for (id, project) in [("own", Some("p")), ("none", None), ("other", Some("p2"))] {
            put_card(&lab, id, project);
            let (project_id, title) = (project.map(str::to_string), id.to_string());
            let (page_kind, content) = (PageKind::Markdown, "x".to_string());
            put(&lab, Change::PageCreate { id: format!("page-{id}"), project_id, title, page_kind, content, main: None });
        }
        for (id, passes) in [("own", true), ("none", true), ("other", false), ("gone", false)] {
            for change in [
                json!({ "action": "update", "cardId": id, "title": "x" }),
                json!({ "action": "move", "cardId": id, "position": 0 }),
                json!({ "action": "resize", "cardId": id, "size": "wide" }),
                json!({ "action": "pages", "op": "read", "pageId": format!("page-{id}") }),
            ] {
                assert_eq!(lab.passes("dashboard", change.clone()).await, passes, "{change}");
            }
        }
    }

    /// The question about a script came as a window over a chat, and the card had the script before the answer.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_script_of_a_chat_is_asked_about_in_the_chat_before_anything_changes() {
        let lab = lab(json!({ "dashboardScriptsPaused": true })).await;
        let seen = watched(&lab.ctx);
        let file = lab.files.path().join("project").join("n.js");
        std::fs::write(&file, "console.log(1)").unwrap();
        put_card(&lab, "c", Some("p"));
        let refresh = || lab.ctx.dashboard.get().unwrap().snapshot().cards[0].refresh.clone();
        let args = json!({ "action": "setRefresh", "cardId": "c", "argv": ["node", "n.js", "a b"], "everySeconds": 900 });

        assert!(lab.passes("dashboard", args.clone()).await, "unimux asks itself");
        let setting = lab.call("dashboard", args.clone());
        let open = card(&lab.chat).await;
        let ask = open.request.app.clone().unwrap();
        assert_eq!((ask.title_key.as_str(), ask.params["target"].as_str()), (CONFIRM_CARD_REFRESH, "Card c"));
        assert_eq!((ask.params["interval"].as_str(), ask.params["command"].as_str()), ("15 min", "node n.js \"a b\""));
        let files: Vec<_> = ask.files.iter().map(|file| (file.path.as_str(), file.text.as_str())).collect();
        assert_eq!(files, [("n.js", "console.log(1)")], "all that the user allows");
        assert!(ask.notes[0].params["interpreter"].contains("node") && ask.notes[0].params["folder"].contains("project"));
        assert!(ask.notes.iter().any(|note| note.key.starts_with("Skrypt działa z Twoimi pełnymi uprawnieniami")));
        for note in &ask.notes {
            assert_ne!(unimux_core::i18n::translate("en", &note.key, &[]), note.key);
        }
        assert_eq!(refresh(), None, "nothing changes before the answer");
        answer(&lab.chat, &open, false, Some("no scripts")).await;
        let told = setting.await.unwrap().unwrap();
        assert_eq!(told["reason"], "The user denied this. The user's reason: no scripts");
        assert_eq!(refresh(), None);

        // The file changes while the user reads: they did not allow that.
        let setting = lab.call("dashboard", args.clone());
        let open = card(&lab.chat).await;
        std::fs::write(&file, "console.log(2)").unwrap();
        answer(&lab.chat, &open, true, None).await;
        let refused = setting.await.unwrap().unwrap_err().describe();
        assert!(refused.contains("the script changed while the user was asked"), "{refused}");
        assert_eq!(refresh(), None);

        let setting = lab.call("dashboard", args.clone());
        let open = card(&lab.chat).await;
        answer(&lab.chat, &open, true, None).await;
        // The scripts are paused, so the user is asked whether it may run now; the script stays allowed after a no.
        until("the next card", || lab.chat.pending_all().iter().any(|now| now.request.request_id != open.request.request_id))
            .await;
        let paused = card(&lab.chat).await;
        assert_eq!(asked_of(&paused)["actionKey"], "Wznowić automatyzacje?");
        answer(&lab.chat, &paused, false, None).await;
        let set = setting.await.unwrap().unwrap();
        assert_eq!((&set["consent"], &set["firstRun"]), (&json!("allowed"), &json!("not run yet")));
        assert_eq!(refresh().unwrap().every_seconds, 900);

        // Allowed once, so unimux asks nothing more: the card of Claude is the question about this call.
        assert!(!lab.passes("dashboard", args.clone()).await);
        assert_eq!(lab.call("dashboard", args.clone()).await.unwrap().unwrap()["consent"], "allowed");
        std::fs::write(&file, "console.log(3)").unwrap();
        let setting = lab.call("dashboard", args);
        let open = card(&lab.chat).await;
        let notes = open.request.app.clone().unwrap().notes;
        assert!(notes.iter().any(|note| note.key.starts_with("Treść skryptu różni się")), "{notes:?}");
        answer(&lab.chat, &open, false, None).await;
        assert_eq!(setting.await.unwrap(), Ok(json!({ "denied": true })));
        assert_eq!(seen.of("dashboard:consent"), Vec::<Value>::new(), "never a window for a chat");
    }
}
