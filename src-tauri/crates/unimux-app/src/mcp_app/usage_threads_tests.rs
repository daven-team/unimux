//! The `usage` and `threads` groups and who calls them: the chat channels run over a real chat service on scratch thread
//! files; the accounts and the ledger are stand-ins that remember what they were asked.

use std::path::Path;
use std::sync::Arc;

use parking_lot::Mutex;
use serde_json::{Value, json};
use tokio_util::sync::CancellationToken;
use unimux_chat::adapter::PermissionLevel;
use unimux_core::js_json::stringify;
use unimux_core::utf16;
use unimux_ipc::{Contract, RouterBuilder};
use unimux_mcp::apptools::find;
use unimux_mcp::{AppActions, AppCall, OpError};
use unimux_usage::report::BreakdownRow;

use super::caller::{CallerKind, caller_of};
use super::tests::{Sent, sent_event};
use super::{AppBridge, Attention, Emit};
use crate::chat_wiring::tests::{TestContext, test_context_with};

/// Threads of the lab: started by the user, started by an agent, of another project.
const MINE: &str = "11111111-1111-4111-8111-111111111111";
const SPAWNED: &str = "22222222-2222-4222-8222-222222222222";
const FOREIGN: &str = "33333333-3333-4333-8333-333333333333";

const ALL_ON: &str = "agentMode=on,usageLedger=on";

struct Lab {
    ctx: TestContext,
    bridge: Arc<AppBridge>,
    sent: Sent,
    /// The queries the ledger stand-ins got.
    asked: Arc<Mutex<Vec<Value>>>,
}

fn state() -> Value {
    json!({ "version": 1,
        "projects": [
            { "id": "p", "name": "Proj", "path": "/p", "tabs": [{ "id": "g", "name": "Team", "cells": [
                { "id": "plain", "name": "Builder", "color": "#22aa66", "profileId": "claude", "agentRef": "unimux:builder",
                    "session": { "id": "s1", "cli": "claude" } },
                { "id": "new", "profileId": "codex" }] }] },
            { "id": "q", "name": "Other", "path": "/q", "tabs": [] }],
        "profiles": [{ "id": "claude", "name": "Claude", "cli": "claude" }, { "id": "codex", "name": "Codex", "cli": "codex" }],
        "automation": { "paused": false, "tasks": [], "messages": [], "events": [] },
        "settings": {} })
}

fn thread(id: &str, project: &str, updated: i64) -> Value {
    json!({ "id": id, "agentRef": "builtin:claude", "projectId": project, "cwd": "/p", "title": format!("Thread {id}"),
        "titleSource": "user", "provider": "claude", "model": null, "providerSessionId": "s9", "permission": "ask",
        "status": "idle", "createdAt": 1, "updatedAt": updated, "archived": false, "unread": 0, "needsYou": false })
}

fn lab_threads() -> Vec<Value> {
    let mut spawned = thread(SPAWNED, "p", 2);
    spawned["spawn"] = json!({ "byThreadId": MINE, "depth": 1, "at": 1 });
    vec![thread(MINE, "p", 3), spawned, thread(FOREIGN, "q", 1)]
}

fn user(text: &str) -> Value {
    json!({ "type": "userMessage", "itemId": "u", "text": text, "attachments": [] })
}

fn item(kind: &str, fields: Value) -> Value {
    let mut item = json!({ "id": "i", "turnId": "t:1", "startedAt": 1, "endedAt": 2, "kind": kind });
    item.as_object_mut().unwrap().extend(fields.as_object().unwrap().clone());
    json!({ "type": "itemCompleted", "item": item })
}

fn agent(text: &str) -> Value {
    item("agentMessage", json!({ "text": text }))
}

/// A file the chat shows, with a place that no other agent learns.
fn shown_file(name: &str, size: u64) -> Value {
    json!({ "id": "m", "name": name, "mime": "x/y", "size": size, "sha256": "0f", "kind": "file", "origin": "handedOver", "sourcePath": "C:\\SECRET\\x" })
}

fn write_threads(dir: &Path, threads: &[Value]) {
    std::fs::create_dir_all(dir.join("chat/threads")).unwrap();
    std::fs::write(dir.join("chat/threads.json"), json!({ "version": 1, "threads": threads }).to_string()).unwrap();
}

fn write_log(dir: &Path, id: &str, events: &[Value]) {
    let lines: String =
        events.iter().enumerate().map(|(i, e)| json!({ "seq": i + 1, "at": 1, "event": e }).to_string() + "\n").collect();
    std::fs::write(dir.join(format!("chat/threads/{id}.jsonl")), lines).unwrap();
}

/// Two Claude accounts (the signed-in one and a saved one) and Codex, as `usage:get` answers them.
fn accounts() -> Value {
    json!({ "providers": [
        { "accountId": "claude:acc-2", "provider": "claude", "status": "ok", "plan": "Max 20x", "email": "saved@b.c", "org": "org-2",
            "managed": true, "windows": [{ "id": "5h", "usedPercent": 99, "resetsAt": 9 }], "fetchedAt": 1, "source": "live" },
        { "accountId": "claude:main", "provider": "claude", "status": "ok", "plan": "Max 5x", "email": "a@b.c", "org": "org-1",
            "orgId": "org-1", "accountName": "x", "active": true, "fetchedAt": 1, "source": "live",
            "windows": [{ "id": "5h", "usedPercent": 40, "resetsAt": 100, "label": "a@b.c" }, { "id": "7d", "usedPercent": 10, "resetsAt": 200 }],
            "extraWindows": [{ "id": "7d-opus", "usedPercent": 5, "resetsAt": 200 }],
            "extra": { "overage": { "enabled": true, "monthlyLimit": 5, "usedCredits": 1, "utilization": 2 } } },
        { "accountId": "codex:main", "provider": "codex", "status": "signedOut", "windows": [], "fetchedAt": 1, "source": "live" }],
        "switchOffer": { "provider": "claude", "email": "saved@b.c" }, "switchAway": { "claude": "a@b.c" } })
}

fn row(key: &str, label: &str, usd: f64, tokens: u64) -> BreakdownRow {
    BreakdownRow { key: key.into(), label: label.into(), usd: Some(usd), share: 0.5, tokens, cache_hit_rate: None }
}

/// The report of the ledger stand-in: 25 models, two projects, an account and two days with usage.
fn report(days: u32) -> Value {
    let mut r = crate::commands::ledger::empty_report(days, "2026-12-21");
    (r.totals.api_usd, r.totals.tokens, r.totals.cache_hit_rate) = (Some(1.23456789), 1000, Some(0.987654));
    r.by_provider = vec![row("claude", "claude", 1.0, 900), row("codex", "codex", 0.23456789, 100)];
    r.by_model = (0..25).map(|i| row(&format!("m{i:02}"), &format!("m{i:02}"), 1.0, 1)).collect();
    r.by_project = vec![row("p", "Proj", 1.0, 1000)];
    r.by_account = vec![row("acct-0123456789abcdef", "a@b.c", 1.0, 1000)];
    let mut r = serde_json::to_value(r).unwrap();
    let usage = |usd: Value, tokens: u64| json!({ "usd": usd, "tokens": tokens });
    r["series"] = json!([
        { "day": "2026-12-19", "byProvider": { "claude": usage(json!(0.5), 10), "codex": usage(Value::Null, 5) } },
        { "day": "2026-12-20", "byProvider": {} },
        { "day": "2026-12-21", "byProvider": { "codex": usage(Value::Null, 7) } }]);
    r
}

fn cost() -> Value {
    json!({ "usd": 0.5, "source": "estimate", "cacheHitRate": 0.25, "model": "claude-x",
        "tokens": { "inputUncached": 10, "inputCached": 100, "cacheWrite5m": 5, "cacheWrite1h": null, "output": 20, "reasoning": null } })
}

fn lab_with(features: &str, threads: &[Value], logs: &[(&str, Vec<Value>)]) -> Lab {
    let overrides = unimux_core::dev_overrides::DevOverrides { features: Some(features.into()), ..Default::default() };
    let ctx = test_context_with(overrides, state());
    write_threads(&ctx.data_dir, threads);
    for (id, events) in logs {
        write_log(&ctx.data_dir, id, events);
    }
    let asked: Arc<Mutex<Vec<Value>>> = Arc::default();
    let mut builder = RouterBuilder::new(Contract::embedded());
    crate::commands::chat::register(&mut builder, &ctx);
    builder.invoke("usage:get", |_| async { Ok(accounts()) });
    // The git and database engines are not here: a folder git knows nothing about, and a file that is always made.
    builder.invoke("git:status", |_| async { Ok(json!({ "ok": false, "code": "failed", "error": "" })) });
    builder.invoke("db:sqlite:create", |call| {
        let path = call.arg(0).clone();
        async move { Ok(json!({ "ok": true, "path": path })) }
    });
    let a = asked.clone();
    builder.invoke("ledger:report", move |call| {
        let q = call.arg(0).clone();
        a.lock().push(q.clone());
        async move { Ok(report(q["days"].as_u64().unwrap() as u32)) }
    });
    let a = asked.clone();
    builder.invoke("ledger:costs", move |call| {
        let q = call.arg(0).clone();
        a.lock().push(q.clone());
        async move {
            // The ledger knows the session of `plain` and the user's thread.
            let known = |key: &str, id: &str| q[key].as_array().is_some_and(|l| l.contains(&json!(id)));
            let id = [("sessionIds", "s1"), ("threadIds", MINE)].into_iter().find(|(k, id)| known(k, id));
            Ok(id.map_or(json!({}), |(_, id)| json!({ id: cost() })))
        }
    });
    assert!(builder.errors().is_empty(), "{:?}", builder.errors());
    let _ = ctx.router.set(Arc::new(builder.build(ctx.guard.clone())));
    let sent: Sent = Arc::default();
    let s = sent.clone();
    let emit: Emit = Arc::new(move |event, payload| s.lock().push((event.to_string(), payload)));
    let attention: Attention = Arc::new(|_| {});
    let bridge = AppBridge::new(&ctx, None, emit, attention);
    Lab { ctx, bridge, sent, asked }
}

fn lab() -> Lab {
    lab_with(ALL_ON, &lab_threads(), &[])
}

fn actor(thread: &str) -> String {
    format!("thread:{thread}")
}

fn call_of(actor: &str, group: &str, args: Value) -> AppCall {
    AppCall {
        cell: actor.into(),
        group: group.into(),
        action: args["action"].as_str().unwrap().into(),
        args,
        cancel: CancellationToken::new(),
        progress: None,
        pinned: Value::Null,
        unanswered: Arc::default(),
        refusal: Arc::default(),
        gone: Default::default(),
        owed: Default::default(),
    }
}

async fn run_as(lab: &Lab, actor: &str, group: &str, args: Value) -> Result<Value, OpError> {
    let call = call_of(actor, group, args);
    let def = find(group, &call.action).expect("the action is registered");
    lab.bridge.run(call, def).await
}

async fn run(lab: &Lab, group: &str, args: Value) -> Result<Value, OpError> {
    run_as(lab, "plain", group, args).await
}

#[tokio::test]
async fn limits_never_return_emails_or_org_ids() {
    let lab = lab();
    let answer = run(&lab, "usage", json!({ "action": "limits" })).await.unwrap();
    let out = stringify(&answer);
    assert!(!out.contains('@') && !out.contains("org-1") && !out.contains("accountName"), "{out}");
    // The signed-in account of each provider only: a saved Claude account is not for agents.
    assert_eq!(
        answer,
        json!({ "providers": [
            { "provider": "claude", "windows": [
                { "kind": "5h", "usedPercent": 40, "resetsAt": 100 },
                { "kind": "7d", "usedPercent": 10, "resetsAt": 200 },
                { "kind": "7d-opus", "usedPercent": 5, "resetsAt": 200 }], "plan": "Max 5x" },
            { "provider": "codex", "windows": [] }] })
    );
}

#[tokio::test]
async fn summary_scope_all_needs_a_user_started_caller() {
    let lab = lab();
    let all = json!({ "action": "summary", "scope": "all" });
    let r = run_as(&lab, &actor(SPAWNED), "usage", all.clone()).await.unwrap();
    assert_eq!(r["scope"], "project");
    assert_eq!(lab.asked.lock().last().unwrap()["projectId"], "p");
    for user_started in ["plain".to_string(), actor(MINE)] {
        let r = run_as(&lab, &user_started, "usage", all.clone()).await.unwrap();
        assert_eq!(r["scope"], "all", "{user_started}");
        assert!(lab.asked.lock().last().unwrap().get("projectId").is_none_or(Value::is_null));
        // Everyone gets their own project unless they ask for more.
        let r = run_as(&lab, &user_started, "usage", json!({ "action": "summary" })).await.unwrap();
        assert_eq!((r["scope"].as_str(), r["days"].as_u64()), (Some("project"), Some(30)));
        assert_eq!(lab.asked.lock().last().unwrap()["projectId"], "p");
    }
    // A caller nobody knows gets nothing, never everything.
    let asked = lab.asked.lock().len();
    assert!(run_as(&lab, "thread:gone", "usage", all).await.is_err());
    assert_eq!(lab.asked.lock().len(), asked);
}

#[tokio::test]
async fn a_running_thread_names_its_project() {
    let lab = lab();
    // The first call of a thread makes the chat service, as its session does in the app.
    run_as(&lab, &actor(MINE), "usage", json!({ "action": "summary" })).await.unwrap();
    assert_eq!(lab.bridge.thread_project(&actor(MINE)).as_deref(), Some("p"));
    assert_eq!(lab.bridge.thread_project("thread:gone"), None);
    assert_eq!(lab.bridge.thread_project("plain"), None);
}

#[tokio::test]
async fn summary_rows_are_short_and_never_name_an_account() {
    let lab = lab();
    let summary = |by: &str| json!({ "action": "summary", "days": 7, "by": by });
    let r = run(&lab, "usage", summary("provider")).await.unwrap();
    assert_eq!(
        r,
        json!({ "days": 7, "scope": "project", "totals": { "apiUsd": 1.2346, "tokens": 1000, "cacheHitRate": 0.988 }, "rows": [
            { "key": "claude", "label": "claude", "usd": 1.0, "tokens": 900 },
            { "key": "codex", "label": "codex", "usd": 0.2346, "tokens": 100 }] })
    );
    assert_eq!(run(&lab, "usage", summary("model")).await.unwrap()["rows"].as_array().unwrap().len(), 20);
    assert_eq!(run(&lab, "usage", summary("project")).await.unwrap()["rows"][0]["label"], "Proj");
    assert_eq!(run(&lab, "usage", summary("agent")).await.unwrap()["rows"], json!([]));
    // Days without usage are left out; a day without any price has no cost (not $0).
    let days = run(&lab, "usage", summary("day")).await.unwrap()["rows"].clone();
    assert_eq!(
        days,
        json!([{ "key": "2026-12-19", "label": "2026-12-19", "usd": 0.5, "tokens": 15 },
            { "key": "2026-12-21", "label": "2026-12-21", "usd": null, "tokens": 7 }])
    );
    for by in ["provider", "model", "project", "agent", "day"] {
        let out = stringify(&run(&lab, "usage", summary(by)).await.unwrap());
        assert!(!out.contains('@') && !out.contains("acct-"), "{by}: {out}");
    }
    let r = run(&lab, "usage", json!({ "action": "summary", "days": 14 })).await;
    assert_eq!(r, Err(OpError::message("days must be 7, 30 or 90.")));
}

#[tokio::test]
async fn session_cost_of_a_cell() {
    let lab = lab();
    let session = json!({ "action": "session" });
    let want = json!({ "usd": 0.5, "tokens": 35, "cacheHitRate": 0.25, "model": "claude-x", "source": "estimate" });
    assert_eq!(run(&lab, "usage", session.clone()).await.unwrap(), want);
    assert_eq!(*lab.asked.lock().last().unwrap(), json!({ "sessionIds": ["s1"] }));
    // A thread is looked up by its own ID.
    assert_eq!(run_as(&lab, &actor(MINE), "usage", session.clone()).await.unwrap(), want);
    assert_eq!(*lab.asked.lock().last().unwrap(), json!({ "threadIds": [MINE] }));
    // Nothing recorded yet, and a cell without a session.
    assert_eq!(run_as(&lab, &actor(SPAWNED), "usage", session.clone()).await.unwrap(), json!({ "unknown": true }));
    assert_eq!(run_as(&lab, "new", "usage", session).await.unwrap(), json!({ "unknown": true }));
}

#[tokio::test]
async fn threads_search_is_capped() {
    let ids: Vec<String> = (0..10).map(|i| format!("44444444-4444-4444-8444-44444444444{i}")).collect();
    let threads: Vec<Value> = ids.iter().enumerate().map(|(i, id)| thread(id, "p", 100 + i as i64)).collect();
    // Quotes and line ends double in JSON, so the texts alone do not hold the answer's cap.
    let long = format!("{} The NEEDLE is here. {}", "\"\n".repeat(500), "\u{1}ż".repeat(500));
    let logs: Vec<(&str, Vec<Value>)> = ids.iter().map(|id| (id.as_str(), vec![user("start"), agent(&long)])).collect();
    let lab = lab_with(ALL_ON, &threads, &logs);
    let r = run(&lab, "threads", json!({ "action": "search", "query": "needle" })).await.unwrap();
    assert!(utf16::len(&stringify(&r)) <= 8000);
    let results = r["results"].as_array().unwrap();
    assert!(!results.is_empty() && results.len() <= 5);
    assert_eq!(results[0]["threadId"], ids[9].as_str(), "the newest thread first");
    for x in results {
        let excerpt = x["excerpt"].as_str().unwrap();
        assert!(excerpt.chars().count() <= 400 && excerpt.contains("NEEDLE"), "{excerpt}");
    }
    // Plain texts fill all five places.
    let logs: Vec<(&str, Vec<Value>)> =
        ids.iter().map(|id| (id.as_str(), vec![user(&format!("{} needle {}", "a ".repeat(600), "b ".repeat(600)))])).collect();
    let lab = lab_with(ALL_ON, &threads, &logs);
    let r = run(&lab, "threads", json!({ "action": "search", "query": "needle" })).await.unwrap();
    assert_eq!(r["results"].as_array().unwrap().len(), 5);
    let first = r["results"][0].as_object().unwrap();
    assert_eq!(first.keys().collect::<Vec<_>>(), ["threadId", "title", "agentRef", "updatedAt", "excerpt"]);
}

#[tokio::test]
async fn threads_search_reads_messages_of_the_own_project_only() {
    let mut old: Vec<Value> = vec![user("Zażółć gęślą JAŹŃ, please")];
    old.extend((0..450).map(|i| agent(&format!("step {i}"))));
    let mut archived = thread(SPAWNED, "p", 2);
    archived["archived"] = json!(true);
    let threads = [thread(MINE, "p", 3), archived, thread(FOREIGN, "q", 9)];
    let logs = [
        (MINE, old),
        (
            SPAWNED,
            vec![item("reasoning", json!({ "text": "jaźń in a thought" })), user("curl -H 'Authorization: Bearer abc123' jaźń")],
        ),
        (FOREIGN, vec![user("jaźń of others")]),
    ];
    let lab = lab_with(ALL_ON, &threads, &logs);
    let search = |q: &str| json!({ "action": "search", "query": q });
    let r = run(&lab, "threads", search("  jaźń ")).await.unwrap();
    // Found three pages back, whatever the case; archived threads are history too.
    let found: Vec<&str> = r["results"].as_array().unwrap().iter().map(|x| x["threadId"].as_str().unwrap()).collect();
    assert_eq!(found, [MINE, SPAWNED]);
    assert_eq!(r["results"][0]["excerpt"], "Zażółć gęślą JAŹŃ, please");
    // A credential in a message does not go through MCP, nor can it be searched for.
    assert_eq!(r["results"][1]["excerpt"], "curl -H 'Authorization: Bearer ***' jaźń");
    assert_eq!(run(&lab, "threads", search("abc123")).await.unwrap(), json!({ "results": [] }));
    assert_eq!(run(&lab, "threads", search("a thought")).await.unwrap(), json!({ "results": [] }));
    assert!(run(&lab, "threads", search("  ")).await.is_err());
}

#[tokio::test]
async fn threads_read_answers_messages_and_short_tool_lines() {
    let events = vec![
        user("Fix the login"),
        item("reasoning", json!({ "text": "hidden" })),
        item(
            "command",
            json!({ "command": "npm test", "cwd": "/p", "exitCode": 1, "outputTail": "SECRET OUTPUT", "durationMs": 5 }),
        ),
        item(
            "fileChange",
            json!({ "changes": [{ "path": "src/a.ts", "kind": "edit", "unifiedDiff": "-x\n+y", "stats": { "added": 3, "removed": 1 }, "truncated": false }] }),
        ),
        item(
            "toolCall",
            json!({ "server": "github", "name": "list", "inputSummary": "repo x", "resultSummary": "ok", "isError": false }),
        ),
        item("media", json!({ "items": [shown_file("logo.png", 1500), shown_file("report.pdf", 3_000_000)], "caption": "Both" })),
        agent("Done."),
    ];
    let lab = lab_with(ALL_ON, &lab_threads(), &[(MINE, events)]);
    let r = run(&lab, "threads", json!({ "action": "read", "threadId": MINE })).await.unwrap();
    assert_eq!(
        r,
        json!({ "threadId": MINE, "title": format!("Thread {MINE}"), "items": [
            { "role": "user", "text": "Fix the login" },
            { "role": "tool", "text": "$ npm test (exit 1)" },
            { "role": "tool", "text": "edit src/a.ts (+3 -1)" },
            { "role": "tool", "text": "github.list: repo x" },
            { "role": "tool", "text": "showed the user logo.png (2 KB), report.pdf (2.9 MB): Both" },
            { "role": "assistant", "text": "Done." }], "cursor": null })
    );
}

#[tokio::test]
async fn threads_read_leaves_code_and_masks_secrets() {
    let code = "The primary key: id (uuid).\nconst key = row.id; if (code === \"ENOENT\") return;\ncode: ERR_MODULE_NOT_FOUND";
    let command =
        json!({ "command": "DB_PASSWORD=hunter2 npm test", "cwd": "/p", "exitCode": null, "outputTail": "", "durationMs": 5 });
    let asked = json!({ "questions": [{ "id": "1", "text": "Is `tool --password hunter` right?" }], "state": "closed" });
    let events =
        vec![user("Use postgres://me:hunter2@db.test/app"), item("command", command), item("question", asked), agent(code)];
    let lab = lab_with(ALL_ON, &lab_threads(), &[(MINE, events)]);
    let r = run(&lab, "threads", json!({ "action": "read", "threadId": MINE })).await.unwrap();
    let texts: Vec<_> = r["items"].as_array().unwrap().iter().map(|item| item["text"].as_str().unwrap()).collect();
    let question = "asked the user: Is `tool --password ***` right?";
    assert_eq!(texts, ["Use postgres://***@db.test/app", "$ DB_PASSWORD=*** npm test", question, code]);
    let r = run(&lab, "threads", json!({ "action": "search", "query": "ERR_MODULE" })).await.unwrap();
    assert_eq!(r["results"][0]["excerpt"], code);
}

#[tokio::test]
async fn threads_read_pages_without_gaps() {
    // More events than a page of the chat holds, and one message longer than a whole answer.
    let mut events: Vec<Value> = (0..260).map(|i| agent(&format!("message {i:03} {}", "\"x\" ".repeat(20)))).collect();
    events.insert(100, user(&"\"long\"\n".repeat(3000)));
    let lab = lab_with(ALL_ON, &lab_threads(), &[(MINE, events)]);
    let (mut seen, mut long, mut cursor) = (Vec::new(), 0, Value::Null);
    for page in 0.. {
        assert!(page < 40, "the cursor does not move");
        let mut args = json!({ "action": "read", "threadId": MINE });
        if !cursor.is_null() {
            args["cursor"] = cursor.clone();
        }
        let r = run(&lab, "threads", args).await.unwrap();
        assert!(utf16::len(&stringify(&r)) <= 8000, "page {page}");
        let items = r["items"].as_array().unwrap();
        long += items.iter().filter(|i| i["role"] == "user").count();
        let texts = items.iter().filter(|i| i["role"] == "assistant").map(|i| i["text"].as_str().unwrap()[8..11].to_string());
        seen.splice(0..0, texts);
        cursor = r["cursor"].clone();
        if cursor.is_null() {
            break;
        }
    }
    assert_eq!(long, 1);
    assert_eq!(seen, (0..260).map(|i| format!("{i:03}")).collect::<Vec<_>>());
    for bad in ["nope", "|x", "../../secret:0|5", "33333333-3333-4333-8333-333333333333.jsonl:0|5"] {
        let r = run(&lab, "threads", json!({ "action": "read", "threadId": MINE, "cursor": bad })).await;
        assert_eq!(r, Err(OpError::message(super::threads::BAD_CURSOR)), "{bad}");
    }
}

#[tokio::test]
async fn threads_read_refuses_other_projects() {
    let lab = lab_with(ALL_ON, &lab_threads(), &[(FOREIGN, vec![user("private")])]);
    let refused = Err(OpError::message("Thread not found in your project."));
    for id in [FOREIGN, "nope", "../threads"] {
        let read = json!({ "action": "read", "threadId": id });
        assert_eq!(run(&lab, "threads", read.clone()).await, refused, "{id}");
        assert_eq!(run_as(&lab, &actor(MINE), "threads", read).await, refused, "{id}");
    }
    // Its own project's agent may read it.
    let r = run_as(&lab, &actor(FOREIGN), "threads", json!({ "action": "read", "threadId": FOREIGN })).await.unwrap();
    assert_eq!(r["items"], json!([{ "role": "user", "text": "private" }]));
}

#[tokio::test]
async fn caller_of_cell_and_thread() {
    let lab = lab();
    let c = caller_of(&lab.bridge, "plain").await.unwrap();
    assert_eq!(
        (c.kind, c.id.as_str(), c.name.as_str(), c.color.as_deref()),
        (CallerKind::Cell, "plain", "Builder", Some("#22aa66"))
    );
    assert_eq!(
        (c.project_id.as_deref(), c.provider.as_deref(), c.session_id.as_deref()),
        (Some("p"), Some("claude"), Some("s1"))
    );
    assert_eq!((c.depth, c.permission, c.user_started), (0, PermissionLevel::Ask, true));
    assert_eq!(c.agent_ref.as_deref(), Some("unimux:builder"));
    // A cell without a name goes by its profile.
    let c = caller_of(&lab.bridge, "new").await.unwrap();
    assert_eq!((c.name.as_str(), c.provider.as_deref(), c.session_id, c.agent_ref), ("Codex", Some("codex"), None, None));

    let c = caller_of(&lab.bridge, &actor(MINE)).await.unwrap();
    assert_eq!((c.kind, c.id.as_str(), c.color.as_deref()), (CallerKind::Thread, MINE, None));
    assert_eq!(c.name, format!("Thread {MINE}"));
    assert_eq!(
        (c.project_id.as_deref(), c.provider.as_deref(), c.session_id.as_deref()),
        (Some("p"), Some("claude"), Some("s9"))
    );
    assert_eq!((c.depth, c.permission, c.user_started), (0, PermissionLevel::Ask, true));
    assert_eq!(c.agent_ref.as_deref(), Some("builtin:claude"));
    let c = caller_of(&lab.bridge, &actor(SPAWNED)).await.unwrap();
    assert_eq!((c.depth, c.user_started), (1, false));
    // A question of a thread without a title names its agent as the user reads it, not by its ref.
    let mut nameless = thread(MINE, "p", 3);
    nameless["title"] = json!("");
    let untitled = lab_with(ALL_ON, &[nameless], &[]);
    assert_eq!(caller_of(&untitled.bridge, &actor(MINE)).await.unwrap().name, "Claude Code");

    // What get_context tells the thread about itself.
    let info = unimux_mcp::AppActions::thread_info(&*lab.bridge, SPAWNED).await.unwrap();
    assert_eq!((info["projectId"].as_str(), info["provider"].as_str()), (Some("p"), Some("claude")), "{info}");
    assert!(info["cwd"].is_string() && info["name"].is_string(), "{info}");
    assert!(unimux_mcp::AppActions::thread_info(&*lab.bridge, "gone").await.is_none());

    // A thread's ID alone is no thread, and nobody is made up.
    for unknown in ["gone", "thread:gone", MINE, "thread:plain", "thread:"] {
        assert!(caller_of(&lab.bridge, unknown).await.is_none(), "{unknown}");
    }
}

#[tokio::test]
async fn a_thread_is_named_in_dialogs_the_window_and_activity() {
    let lab = lab();
    let me = actor(MINE);
    let asking = tokio::spawn({
        let (b, me) = (lab.bridge.clone(), me.clone());
        async move { b.secret(&me, "web", json!({ "id": "q" })).await }
    });
    // A password is never asked for in the chat.
    let shown = sent_event(&lab.sent, "mcp:secret").await;
    assert_eq!(
        (shown["cell"].as_str(), shown["cellName"].as_str()),
        (Some(me.as_str()), Some(format!("Thread {MINE}").as_str()))
    );
    lab.bridge.dialogs.answer_secret(shown["id"].as_str().unwrap(), None);
    assert_eq!(asking.await.unwrap(), Ok(None));
    // Window actions get the thread's project as their default.
    lab.bridge.window_ready();
    let running = tokio::spawn({
        let (b, call) = (lab.bridge.clone(), call_of(&me, "notes", json!({ "action": "list" })));
        async move { b.window(&call).await }
    });
    let request = sent_event(&lab.sent, "mcp:app-action").await;
    assert_eq!(request["projectId"], "p");
    lab.bridge.window.answer(&json!({ "id": request["id"], "ok": true, "result": {} }));
    running.await.unwrap().unwrap();
    // Its changes are in the Activity of its project; those of an unknown thread belong to none.
    lab.bridge.record(&me, "ssh", "removeHost", "web", "denied");
    lab.bridge.record("thread:gone", "ssh", "removeHost", "web", "ok");
    let events = lab.ctx.state.get()["automation"]["events"].clone();
    assert_eq!(events.as_array().unwrap().len(), 1, "{events}");
    assert_eq!((events[0]["projectId"].as_str(), events[0]["cellId"].as_str()), (Some("p"), Some(me.as_str())));
}

/// Review finding: a thread had no project for `git` and `databases`, which looked for a cell of the state.
#[tokio::test]
async fn git_and_databases_use_the_threads_own_folder() {
    let folder = |name: &str| std::path::absolute(name).unwrap().to_string_lossy().into_owned();
    let (project, worktree) = (folder("/p"), folder("/p-wt"));
    let mut in_worktree = thread(SPAWNED, "p", 2);
    in_worktree["cwd"] = json!(worktree);
    in_worktree["worktree"] = json!({ "path": worktree, "branch": "mc/x" });
    let mut in_project = thread(MINE, "p", 3);
    in_project["cwd"] = json!(project);
    let lab = lab_with(ALL_ON, &[in_project, in_worktree], &[]);
    let set_path = |s: &Value| {
        let mut s = s.clone();
        s["projects"][0]["path"] = json!(project);
        Ok(s)
    };
    lab.ctx.state.change(set_path, None, false).unwrap();
    for (id, own) in [(MINE, &project), (SPAWNED, &worktree)] {
        let call = call_of(&actor(id), "git", json!({ "action": "publish", "name": "shop" }));
        let text = unimux_mcp::ConfirmText::new("x {target}", "");
        let text = lab.bridge.describe(&call, find("git", "publish").unwrap(), text).await.unwrap();
        assert_eq!(text.target, format!("shop ({own})"));
        let made = run_as(&lab, &actor(id), "databases", json!({ "action": "createSqlite", "path": "app.db" })).await.unwrap();
        assert_eq!(made["path"], json!(Path::new(&project).join("app.db")));
    }
    let call = call_of("thread:gone", "git", json!({ "action": "publish", "name": "shop" }));
    let text = unimux_mcp::ConfirmText::new("x {target}", "");
    assert!(lab.bridge.describe(&call, find("git", "publish").unwrap(), text).await.is_err());
}

/// `library send` of a thread: to itself without a question, to another thread never without the user, who is asked in the chat
/// that nobody has open here.
#[tokio::test]
async fn library_send_to_another_thread_asks_and_to_itself_does_not() {
    let lab = lab();
    lab.bridge.window_ready();
    let send = |target: Value| {
        let mut args = json!({ "action": "send", "itemId": "s1" });
        args.as_object_mut().unwrap().extend(target.as_object().unwrap().clone());
        let (b, call) = (lab.bridge.clone(), call_of(&actor(MINE), "library", args));
        tokio::spawn(async move { b.run(call, find("library", "send").unwrap()).await })
    };
    let own = send(json!({ "threadId": MINE }));
    let request = sent_event(&lab.sent, "mcp:app-action").await;
    assert_eq!(request["args"]["threadId"], MINE);
    lab.bridge.window.answer(&json!({ "id": request["id"], "ok": true, "result": {} }));
    assert_eq!(own.await.unwrap(), Ok(json!({})));
    assert!(lab.sent.lock().iter().all(|(e, _)| e != "mcp:confirm"));
    lab.sent.lock().clear();
    let other = send(json!({ "threadId": SPAWNED }));
    assert_eq!(other.await.unwrap(), Ok(json!({ "denied": true, "reason": unimux_mcp::apptools::NO_ANSWER })));
    assert!(lab.sent.lock().is_empty());
}

#[tokio::test]
async fn groups_say_when_their_feature_is_off() {
    let lab = lab_with("agentMode=off,usageLedger=off", &lab_threads(), &[]);
    let no_usage = Err(OpError::message("Usage history is not available in this build."));
    assert_eq!(run(&lab, "usage", json!({ "action": "summary" })).await, no_usage);
    assert_eq!(run(&lab, "usage", json!({ "action": "session" })).await, no_usage);
    let no_threads = Err(OpError::message("Threads are not available in this build."));
    assert_eq!(run(&lab, "threads", json!({ "action": "search", "query": "x" })).await, no_threads);
    assert_eq!(run(&lab, "threads", json!({ "action": "read", "threadId": MINE })).await, no_threads);
    assert!(lab.asked.lock().is_empty());
    // The limits do not need the ledger, and no chat service was made for any of this.
    assert!(run(&lab, "usage", json!({ "action": "limits" })).await.is_ok());
    assert!(crate::chat_wiring::chat_if_running(&lab.ctx).is_none());
}

/// Every action of the two groups has its handler.
#[tokio::test]
async fn every_usage_and_threads_action_has_a_handler() {
    let lab = lab();
    for d in unimux_mcp::apptools::APP_ACTIONS.iter().filter(|d| ["usage", "threads"].contains(&d.group)) {
        let r = lab.bridge.run(call_of("plain", d.group, json!({ "action": d.action })), d).await;
        assert_ne!(r, Err(super::not_implemented()), "{}.{}", d.group, d.action);
    }
}
