//! The whole removal over a prepared data folder: what goes, what stays, and an end of unimux at every step.
use std::collections::BTreeMap;
use std::path::Path;
use std::process::Command;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

use super::*;
use crate::chat_wiring::ensure_chat;
use crate::chat_wiring::tests::context_in;
use crate::commands::chat::channel_store;
use crate::routines::RoutineService;
use serde_json::{Value, json};
use unimux_chat::ThreadId;
use unimux_core::dev_overrides::DevOverrides;

const AGENT: &str = "unimux:reviewer";
/// Its chats: an open and an archived one.
const OWN: [&str; 2] = ["0a0a0a0a-0000-4000-8000-000000000001", "0a0a0a0a-0000-4000-8000-000000000002"];
/// After the files of these tests were written.
const LONG_AFTER: i64 = 4_102_444_800_000;
const OTHER: &str = "0b0b0b0b-0000-4000-8000-000000000003";

fn state() -> Value {
    json!({
        "version": 1, "projects": [{ "id": "p1", "name": "P", "path": "C:/work/p1", "tabs": [], "archive": [] }],
        "settings": { "agentMode": { "agents": { AGENT: { "isQuiet": true }, "unimux:other": { "isQuiet": true } }, "listOrder": [AGENT, "unimux:other"] } },
    })
}

fn put(dir: &Path, place: &str, text: impl AsRef<[u8]>) {
    let path = dir.join(place);
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, text).unwrap();
}

/// A data folder as unimux leaves it: an agent with everything, and another one that shares things with it.
fn prepared(dir: &Path) {
    let file = |name: &str| format!("---\nname: {name}\ndescription: Looks at code\n---\nLook at it.\n");
    put(dir, "agents/reviewer.md", file("reviewer"));
    put(dir, "agents/other.md", file("other"));
    let thread = |id: &str, agent: &str, archived: bool| {
        json!({
            "id": id, "agentRef": agent, "projectId": "p1", "cwd": "C:/work/p1", "title": id, "titleSource": "auto", "provider": "claude", "model": null,
            "permission": "ask", "status": "stopped", "createdAt": 1, "updatedAt": 1, "archived": archived, "unread": 0, "needsYou": false,
        })
    };
    let threads = [thread(OWN[0], AGENT, false), thread(OWN[1], AGENT, true), thread(OTHER, "unimux:other", false)];
    put(dir, "chat/threads.json", json!({ "version": 1, "threads": threads }).to_string());
    for id in OWN.iter().chain([&OTHER]) {
        let ready = json!({
            "type": "sessionReady", "providerSessionId": id, "model": null, "cwd": "C:/work/p1", "capabilities": unimux_chat::adapter::AdapterCaps::all(),
        });
        let line = |seq: u32, event: Value| json!({ "seq": seq, "at": LONG_AFTER, "event": event }).to_string();
        let log = format!("{}\n{}\n", line(1, ready), line(2, json!({ "type": "sessionEnded", "reason": "closed" })));
        put(dir, &format!("chat/threads/{id}.jsonl"), log);
        // The made-up folder of Claude Code: the session has the name of its chat here.
        put(dir, &format!("home/.claude/projects/C--work-p1/{id}.jsonl"), "{\"timestamp\":\"2026-12-01T10:00:00.000Z\"}\n");
        put(dir, &format!("home/.claude/projects/C--work-p1/{id}/tool-results/1.txt"), "x");
        put(dir, &format!("chat/marks/{id}.json"), r#"{"items":{}}"#);
        put(dir, &format!("chat/prompts/{id}.txt"), "p");
        put(dir, &format!("chat/media/{id}/{}.png", "a".repeat(64)), "picture");
        put(dir, &format!("browser/downloads/{id}/a.txt"), "x");
    }
    let schedule = json!({ "kind": "daily", "time": "09:00" });
    let routine = |id: &str, target: Value| json!({ "id": id, "name": id, "enabled": true, "prompt": "go", "schedule": schedule, "target": target, "createdAt": 1, "updatedAt": 1 });
    let agent = |agent: &str| json!({ "kind": "agent", "agentRef": agent, "projectId": "p1" });
    let flow = |id: &str| json!({ "kind": "workflow", "workflowId": id, "projectId": "p1" });
    let routines = [
        routine("mine", agent(AGENT)),
        routine("theirs", agent("unimux:other")),
        routine("starts-shared", flow("shared")),
        routine("starts-free", flow("free")),
    ];
    let runs = [json!({ "id": "run1", "routineId": "mine", "dueAt": 1, "status": "completed", "threadId": OWN[0] })];
    put(dir, "automation/routines.json", json!({ "version": 2, "routines": routines, "runs": runs }).to_string());
    let step =
        |agent: &str| json!({ "kind": "prompt", "id": "s", "target": { "kind": "agent", "agentRef": agent }, "template": "t" });
    let workflow =
        |id: &str, agent: &str| json!({ "id": id, "name": id, "projectId": "p1", "version": 1, "steps": [step(agent)] });
    let workflows = [workflow("shared", AGENT), workflow("free", "unimux:other")];
    put(dir, "automation/workflows.json", json!({ "version": 1, "workflows": workflows }).to_string());
    let wait = |id: &str, thread: &str| {
        json!({
            "id": id, "name": "deploy", "owner": { "kind": "thread", "threadId": thread }, "projectId": "p1", "createdAt": 1,
            "timeoutAt": 4_102_444_800_000_i64, "status": "open",
        })
    };
    let waits = [wait("7a7a7a7a-0000-4000-8000-000000000001", OWN[0]), wait("7a7a7a7a-0000-4000-8000-000000000002", OTHER)];
    put(dir, "automation/waits.json", json!({ "version": 1, "waits": waits }).to_string());
    let card = |id: &str, kind: &str, owner: &str| {
        json!({
            "id": id, "ownerKind": kind, "ownerId": owner, "title": id, "request": "r", "size": "small", "position": 0, "updatedAt": 1,
            "body": { "kind": "stat", "value": 1 },
        })
    };
    let cards = [card("a", "agent", AGENT), card("b", "thread", "routine:mine"), card("c", "agent", "unimux:other")];
    put(dir, "dashboard/dashboard-v1.json", json!({ "version": 1, "revision": 1, "cards": cards, "pages": [] }).to_string());
    let group = |id: &str, lead: &str, members: &[&str]| json!({ "id": id, "name": id, "projectId": "p1", "leadAgentRef": lead, "memberAgentRefs": members, "maxParallel": 2, "maxAutoAssignmentsPerRequest": 8 });
    let groups =
        [group("led", AGENT, &["unimux:other"]), group("alone", AGENT, &[]), group("others", "unimux:other", &["builtin:codex"])];
    put(dir, "chat/channels.json", json!({ "version": 1, "channels": groups }).to_string());
}

/// Every file with what it says, without what the run of unimux itself writes.
fn tree(root: &Path) -> BTreeMap<String, Vec<u8>> {
    fn walk(root: &Path, dir: &Path, into: &mut BTreeMap<String, Vec<u8>>) {
        for entry in std::fs::read_dir(dir).unwrap().flatten() {
            let path = entry.path();
            if path.is_dir() {
                walk(root, &path, into);
            } else {
                let name = path.strip_prefix(root).unwrap().to_string_lossy().replace('\\', "/");
                into.insert(name, std::fs::read(&path).unwrap_or_default());
            }
        }
    }
    let mut all = BTreeMap::new();
    walk(root, root, &mut all);
    all
}

fn copy(from: &Path, to: &Path) {
    for (name, bytes) in tree(from) {
        put(to, &name, bytes);
    }
}

fn open(dir: &Path) -> Arc<AppContext> {
    let overrides = DevOverrides { features: Some("agentMode=on".into()), ..DevOverrides::default() };
    let saved = std::fs::read(dir.join("test-state.json")).ok().and_then(|raw| serde_json::from_slice(&raw).ok());
    context_in(dir, overrides, saved.unwrap_or_else(state))
}

fn agent() -> RemovalTarget {
    RemovalTarget::AgentRef(AGENT.into())
}

fn choice(facts: &RemovalFacts, keep_chats: bool) -> RemovalChoice {
    RemovalChoice { plan: facts.plan.clone(), keep_chats, is_for_good: false }
}

/// What is left of the agent on the disk and in the state.
fn traces(ctx: &Arc<AppContext>, chat: &ChatService) -> Vec<String> {
    let mut found: Vec<String> = tree(&ctx.data_dir)
        .into_iter()
        .filter(|(name, _)| !name.starts_with("trash/") && !name.ends_with(".log"))
        .filter(|(name, bytes)| {
            let text = String::from_utf8_lossy(bytes);
            OWN.iter().any(|id| name.contains(id) || text.contains(id)) || name.contains("reviewer")
        })
        .map(|(name, _)| name)
        .collect();
    found.extend(OWN.iter().filter(|id| chat.thread(&ThreadId(id.to_string())).is_some()).map(|id| format!("chat {id}")));
    if ctx.state.get()["settings"].to_string().contains(AGENT) {
        found.push("settings".into());
    }
    if channel_store(ctx).list(None).iter().any(|c| c.lead_agent_ref == AGENT || c.member_agent_refs.contains(&AGENT.to_string()))
    {
        found.push("groups".into());
    }
    if RoutineService::ensure(ctx).engine.list().iter().any(|r| r.id == "mine") {
        found.push("routines".into());
    }
    found
}

/// Everything of the others is as it was.
fn others_are_whole(ctx: &Arc<AppContext>, chat: &ChatService, before: &BTreeMap<String, Vec<u8>>, at: &str) {
    let now = tree(&ctx.data_dir);
    for (name, bytes) in before.iter().filter(|(name, _)| name.contains(OTHER) || name.ends_with("other.md")) {
        assert_eq!(now.get(name), Some(bytes), "{at}: {name}");
    }
    assert!(chat.thread(&ThreadId(OTHER.into())).is_some(), "{at}");
    let routines = RoutineService::ensure(ctx).engine.list();
    let is_on = |id: &str| routines.iter().find(|r| r.id == id).map(|r| r.enabled);
    assert_eq!((is_on("theirs"), is_on("starts-free")), (Some(true), Some(true)), "{at}");
    let service = RoutineService::ensure(ctx);
    assert_eq!(service.workflows.store.list(None).len(), 2, "{at}: the workflows stay");
    assert!(service.waits.will_wake(&ThreadId(OTHER.into())), "{at}");
    assert_eq!(now.get("dashboard/dashboard-v1.json"), before.get("dashboard/dashboard-v1.json"), "{at}: the cards stay");
    assert!(channel_store(ctx).get("others").is_some(), "{at}");
    assert_eq!(ctx.state.get()["settings"]["agentMode"]["agents"]["unimux:other"]["isQuiet"], true, "{at}");
}

#[tokio::test]
async fn an_agent_goes_with_everything_the_question_named() {
    let dir = tempfile::tempdir().unwrap();
    prepared(dir.path());
    let ctx = open(dir.path());
    let chat = ensure_chat(&ctx);
    let before = tree(dir.path());

    let asked = facts(&ctx, &chat, &agent()).await.unwrap();
    assert!(asked.file.as_deref().unwrap().ends_with("reviewer.md"));
    assert_eq!((asked.chats, asked.archived, asked.files, asked.bytes), (2, 1, 2, 14));
    assert_eq!(asked.routines, [row("mine", "mine")]);
    assert_eq!(asked.workflows, [row("shared", "shared")]);
    assert_eq!(asked.paused, [row("starts-shared", "starts-shared")]);
    assert_eq!(asked.groups, ["led", "alone"]);
    assert_eq!((asked.waits, asked.cards), (1, 2));
    let histories: Vec<_> = asked.providers.iter().map(|p| (p.sessions, p.history)).collect();
    assert_eq!(histories, [(2, unimux_chat::removal::HistoryEnd::Deleted)]);
    // Asking changes nothing.
    assert!(before.iter().all(|(name, bytes)| name.ends_with(".log") || tree(dir.path()).get(name) == Some(bytes)));

    let answer = remove(&ctx, &chat, &agent(), &choice(&asked, false)).await.unwrap();
    assert_eq!(answer, RemovalAnswer::Left(vec![]));
    assert_eq!(traces(&ctx, &chat), Vec::<String>::new());
    others_are_whole(&ctx, &chat, &before, "removed");
    let routine = |id: &str| RoutineService::ensure(&ctx).engine.list().into_iter().find(|r| r.id == id).unwrap();
    assert!(!routine("starts-shared").enabled);
    assert!(RoutineService::ensure(&ctx).engine.history("mine").is_empty());
    let led = channel_store(&ctx).get("led").unwrap();
    assert_eq!((led.lead_agent_ref.as_str(), led.member_agent_refs.len()), ("unimux:other", 0));
    assert!(channel_store(&ctx).get("alone").is_none(), "nobody was left in it");
    assert!(!Journal::is_any(dir.path()));
    // The file is in the bin, whole.
    let bin: Vec<_> = tree(&dir.path().join("trash")).into_iter().collect();
    assert_eq!((bin.len(), &bin[0].1), (1, &before["agents/reviewer.md"]));
    ctx.saver.stop();
}

#[tokio::test]
async fn the_chats_stay_in_the_archive_when_the_user_wants_that() {
    let dir = tempfile::tempdir().unwrap();
    prepared(dir.path());
    let ctx = open(dir.path());
    let chat = ensure_chat(&ctx);
    let before = tree(dir.path());
    let asked = facts(&ctx, &chat, &agent()).await.unwrap();
    let answer = remove(&ctx, &chat, &agent(), &choice(&asked, true)).await.unwrap();
    assert_eq!(answer, RemovalAnswer::Left(vec![]));
    for id in OWN {
        assert!(chat.thread(&ThreadId(id.into())).unwrap().archived);
        for (name, bytes) in before.iter().filter(|(name, _)| name.contains(id)) {
            assert_eq!(tree(dir.path()).get(name), Some(bytes), "{name}");
        }
    }
    assert!(!dir.path().join("agents/reviewer.md").exists() && channel_store(&ctx).get("alone").is_none());
    ctx.saver.stop();
}

#[tokio::test]
async fn what_came_after_the_question_is_not_removed_in_silence() {
    let dir = tempfile::tempdir().unwrap();
    prepared(dir.path());
    let ctx = open(dir.path());
    let chat = ensure_chat(&ctx);
    let asked = facts(&ctx, &chat, &agent()).await.unwrap();
    // The user changed the agent since.
    put(dir.path(), "agents/reviewer.md", "---\nname: reviewer\ndescription: Another\n---\nNew words.\n");
    let changed = remove(&ctx, &chat, &agent(), &choice(&asked, false)).await.unwrap();
    let RemovalAnswer::Changed(again) = changed else { panic!("{changed:?}") };
    assert!(dir.path().join("agents/reviewer.md").exists() && chat.thread(&ThreadId(OWN[0].into())).is_some());
    // Another routine starts it now.
    let service = RoutineService::ensure(&ctx);
    let mut routine = service.engine.list().into_iter().find(|r| r.id == "mine").unwrap();
    routine.id = String::new();
    service.save(routine).unwrap();
    let changed = remove(&ctx, &chat, &agent(), &choice(&again, false)).await.unwrap();
    let RemovalAnswer::Changed(again) = changed else { panic!("{changed:?}") };
    assert_eq!(again.routines.len(), 2);
    // A list nobody was asked about, and one of another agent.
    let unknown = RemovalChoice { plan: "none".into(), keep_chats: false, is_for_good: false };
    assert!(matches!(remove(&ctx, &chat, &agent(), &unknown).await.unwrap(), RemovalAnswer::Changed(_)));
    let other = RemovalTarget::AgentRef("unimux:other".into());
    assert!(matches!(remove(&ctx, &chat, &other, &choice(&again, false)).await.unwrap(), RemovalAnswer::Changed(_)));
    assert!(dir.path().join("agents/other.md").exists());
    // The new list is carried out.
    let asked = facts(&ctx, &chat, &agent()).await.unwrap();
    assert_eq!(remove(&ctx, &chat, &agent(), &choice(&asked, false)).await.unwrap(), RemovalAnswer::Left(vec![]));
    assert_eq!(traces(&ctx, &chat), Vec::<String>::new());
    ctx.saver.stop();
}

#[tokio::test]
async fn nothing_goes_when_the_bin_does_not_take_the_file() {
    let dir = tempfile::tempdir().unwrap();
    prepared(dir.path());
    // The folder of the bin cannot be made.
    std::fs::write(dir.path().join("trash"), "a file").unwrap();
    let ctx = open(dir.path());
    let chat = ensure_chat(&ctx);
    let asked = facts(&ctx, &chat, &agent()).await.unwrap();
    let answer = remove(&ctx, &chat, &agent(), &choice(&asked, false)).await.unwrap();
    assert!(matches!(&answer, RemovalAnswer::NoBin(path) if path.ends_with("reviewer.md")), "{answer:?}");
    assert!(chat.thread(&ThreadId(OWN[0].into())).is_some() && !Journal::is_any(dir.path()));
    // The user agrees to the same list without the bin.
    let for_good = RemovalChoice { is_for_good: true, ..choice(&asked, false) };
    assert_eq!(remove(&ctx, &chat, &agent(), &for_good).await.unwrap(), RemovalAnswer::Left(vec![]));
    assert_eq!(traces(&ctx, &chat), Vec::<String>::new());
    ctx.saver.stop();
}

#[tokio::test]
async fn one_chat_goes_alone_and_a_built_in_agent_never() {
    let dir = tempfile::tempdir().unwrap();
    prepared(dir.path());
    let ctx = open(dir.path());
    let chat = ensure_chat(&ctx);
    let target = RemovalTarget::ThreadId(ThreadId(OWN[0].into()));
    let asked = facts(&ctx, &chat, &target).await.unwrap();
    assert_eq!((asked.chats, asked.file.clone(), asked.routines.len(), asked.groups.len()), (1, None, 0, 0));
    assert_eq!(remove(&ctx, &chat, &target, &choice(&asked, false)).await.unwrap(), RemovalAnswer::Left(vec![]));
    assert!(chat.thread(&ThreadId(OWN[0].into())).is_none() && chat.thread(&ThreadId(OWN[1].into())).is_some());
    assert!(dir.path().join("agents/reviewer.md").exists());
    assert_eq!(ctx.state.get()["settings"]["agentMode"]["agents"][AGENT]["isQuiet"], true);
    let refused = facts(&ctx, &chat, &RemovalTarget::AgentRef("builtin:claude".into())).await.unwrap_err();
    assert_eq!(refused.code, ChatErrorCode::Refused);
    ctx.saver.stop();
}

/// Where the process of the test below works, and at which step it ends.
const DIES_IN: &str = "UNIMUX_TEST_AGENT_REMOVAL_DIES_IN";
const DIES_AT: &str = "UNIMUX_TEST_AGENT_REMOVAL_DIES_AT";

/// No test by itself: [`unimux_may_end_at_every_step`] runs it in a process of its own, which ends without any clean-up.
#[tokio::test]
async fn dies_while_an_agent_goes() {
    let (Ok(dir), Ok(at)) = (std::env::var(DIES_IN), std::env::var(DIES_AT)) else { return };
    let ctx = open(Path::new(&dir));
    let chat = ensure_chat(&ctx);
    let left = AtomicUsize::new(at.parse().unwrap());
    // The state is saved a moment after it changed: here at once, or it is as old as the start.
    let step = || {
        std::fs::write(Path::new(&dir).join("test-state.json"), ctx.state.get().to_string()).unwrap();
        if left.fetch_sub(1, Ordering::Relaxed) == 0 {
            std::process::exit(9);
        }
    };
    let asked = facts(&ctx, &chat, &agent()).await.unwrap();
    let answer = remove_with(&ctx, &chat, &agent(), &choice(&asked, false), &step).await.unwrap();
    assert_eq!(answer, RemovalAnswer::Left(vec![]));
    ctx.saver.stop();
}

#[tokio::test]
async fn unimux_may_end_at_every_step() {
    let from = tempfile::tempdir().unwrap();
    prepared(from.path());
    let (mut whole, mut finished) = (0, 0);
    for at in 0.. {
        let dir = tempfile::tempdir().unwrap();
        copy(from.path(), dir.path());
        let before = tree(dir.path());
        let child = Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "removal::tests::dies_while_an_agent_goes", "--test-threads=1"])
            .envs([(DIES_IN, dir.path().as_os_str()), (DIES_AT, at.to_string().as_ref())])
            .output()
            .unwrap();
        let is_done = child.status.success();
        assert!(is_done || child.status.code() == Some(9), "step {at}: {}", String::from_utf8_lossy(&child.stdout));

        // The next start.
        let ctx = open(dir.path());
        let chat = ensure_chat(&ctx);
        for _ in 0..200 {
            if !Journal::is_any(dir.path()) {
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        assert!(!Journal::is_any(dir.path()), "step {at}");
        let _done = ctx.removals.one.lock().await;
        let name = format!("step {at}");
        others_are_whole(&ctx, &chat, &before, &name);
        if dir.path().join("agents/reviewer.md").exists() {
            // Never half: everything of the agent is there.
            assert!(!is_done && finished == 0, "{name}");
            // Every start drops the prompts of archived chats.
            let is_own = |file: &str| OWN.iter().any(|id| file.contains(id)) && !file.starts_with("chat/prompts/");
            for (file, bytes) in before.iter().filter(|(file, _)| is_own(file)) {
                assert_eq!(tree(dir.path()).get(file), Some(bytes), "{name}: {file}");
            }
            assert!(OWN.iter().all(|id| chat.thread(&ThreadId(id.to_string())).is_some()), "{name}");
            assert_eq!(
                (channel_store(&ctx).list(None).len(), RoutineService::ensure(&ctx).engine.list().len()),
                (3, 4),
                "{name}"
            );
            whole += 1;
        } else {
            assert_eq!(traces(&ctx, &chat), Vec::<String>::new(), "{name}");
            finished += 1;
        }
        ctx.saver.stop();
        if is_done {
            break;
        }
    }
    // Before the file went, and after.
    assert!(whole >= 2 && finished >= 8, "{whole} {finished}");
}
