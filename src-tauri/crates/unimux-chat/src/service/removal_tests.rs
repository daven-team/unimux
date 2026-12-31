//! Removing chats for good: exactly what the list names goes, and everything else on the disk is as it was.
use std::collections::BTreeMap;
use std::path::Path;
use std::time::Duration;

use super::*;
use crate::adapter::{AdapterCaps, SendMode};
use crate::event::TurnStatus;
use crate::service::tests::next_run;
use crate::store::test_support::thread;
use crate::store::{EventLog, ThreadIndex};
use crate::testing::{Harness, ScriptStep, agent_message_local, harness, input};
use crate::thread::WorktreeRef;

const NO_STEP: &(dyn Fn() + Sync) = &|| {};

/// Every file under the folder with what is in it.
fn tree(root: &Path) -> BTreeMap<String, Vec<u8>> {
    let (mut found, mut folders) = (BTreeMap::new(), vec![root.to_path_buf()]);
    while let Some(folder) = folders.pop() {
        for entry in std::fs::read_dir(folder).into_iter().flatten().flatten() {
            let path = entry.path();
            if path.is_dir() {
                folders.push(path);
            } else {
                let name = path.strip_prefix(root).unwrap().to_string_lossy().replace('\\', "/");
                found.insert(name, std::fs::read(path).unwrap_or_default());
            }
        }
    }
    found
}

/// Something of every kind that lies under the id of a chat.
fn put_files(h: &Harness, id: &ThreadId) {
    for place in ["chat/marks/{}.json", "chat/branches/{}.json", "chat/mcp/{}.json", "chat/prompts/{}.md", "chat/bridge/{}.token"]
    {
        put(&h.dir.path().join(place.replace("{}", &id.0)), "{}");
    }
    let picture = format!("{}.png", "a".repeat(64));
    for file in
        [format!("chat/media/{id}/{picture}"), format!("chat/media/{id}/index.json"), format!("browser/log/{id}/steps.jsonl")]
    {
        put(&h.dir.path().join(file), "12345");
    }
    put(&h.dir.path().join(format!("browser/downloads/{id}/report.pdf")), "x");
    put(&h.dir.path().join(format!("chat/threads/{id}.1.jsonl")), "");
}

fn put(path: &Path, text: &str) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, text).unwrap();
}

async fn said(h: &Harness, words: &str) -> ThreadId {
    let t = h.started_thread().await.id;
    h.factory
        .push_turn(vec![ScriptStep::Emit(agent_message_local("a", "an answer")), ScriptStep::EndTurn(TurnStatus::Completed)]);
    h.svc.send(&t, input(words), SendMode::Queue).await.unwrap();
    h.settle().await;
    t
}

fn one(id: &ThreadId) -> RemovalTarget {
    RemovalTarget::ThreadId(id.clone())
}

#[tokio::test(start_paused = true)]
async fn all_of_a_chat_goes_and_nothing_else_changes() {
    let h = harness(AdapterCaps::all());
    let (going, staying) = (said(&h, "the secret words").await, said(&h, "other words").await);
    put_files(&h, &going);
    put_files(&h, &staying);
    let placed = |ids: &[&ThreadId]| {
        let rows: Vec<_> = ids.iter().map(|id| format!("\"{id}/m\":\"f\"")).collect();
        format!(r#"{{"version":1,"folders":[{{"id":"f","name":"F"}}],"placed":{{{}}},"hidden":[]}}"#, rows.join(","))
    };
    let files = h.dir.path().join("chat/files.json");
    put(&files, &placed(&[&going, &staying]));
    // A project of the user, and things of unimux that are no chat's.
    put(&h.dir.path().join("p1/src/main.rs"), "fn main() {}");
    put(&h.dir.path().join("browser/profile/cookies"), "x");
    h.settle_for(Duration::from_secs(2)).await;
    let before = tree(h.dir.path());

    let plan = h.svc.plan_removal(&one(&going)).await.unwrap();
    assert_eq!((plan.chats.len(), plan.chats[0].files, plan.chats[0].file_bytes), (1, 1, 10));
    assert_eq!(tree(h.dir.path()), before, "a look changes nothing");
    assert!(h.svc.erase_chats(&plan, NO_STEP).await.is_empty());
    h.settle_for(Duration::from_secs(2)).await;

    let after = tree(h.dir.path());
    assert!(h.svc.thread(&going).is_none() && h.svc.thread(&staying).is_some());
    let (of_it, others): (Vec<_>, Vec<_>) = before.keys().partition(|name| name.contains(&going.0));
    assert!(of_it.len() >= 11, "every kind was there: {of_it:?}");
    for name in after.keys() {
        assert!(!name.contains(&going.0), "{name} is left");
    }
    for (name, bytes) in &after {
        let text = String::from_utf8_lossy(bytes);
        assert!(!text.contains(&going.0) && !text.contains("the secret words"), "{name} still tells of it");
    }
    let shared = ["chat/threads.json", "chat/threads.json.bak", "chat/files.json"];
    for name in others.into_iter().filter(|name| !shared.contains(&name.as_str())) {
        assert_eq!(after.get(name), before.get(name), "{name} changed");
    }
    let list: serde_json::Value = serde_json::from_slice(&after["chat/files.json"]).unwrap();
    let expected: serde_json::Value = serde_json::from_str(&placed(&[&staying])).unwrap();
    assert_eq!(list, expected);

    // Again, as after a start that found the list on the disk.
    let h = next_run(h, true).await;
    assert!(h.svc.erase_chats(&plan, NO_STEP).await.is_empty());
    assert!(h.svc.thread(&staying).is_some());
}

#[tokio::test(start_paused = true)]
async fn the_page_of_files_forgets_the_chat_and_notes_nothing_of_it_any_more() {
    let h = harness(AdapterCaps::all());
    let going = said(&h, "one").await;
    let files = h.dir.path().join("chat/files.json");
    put(&files, &format!(r#"{{"version":1,"folders":[],"placed":{{}},"hidden":["{going}/m"]}}"#));
    // The page was open, so its rows are in the memory.
    assert_eq!(h.svc.file_folders(true).await.folders.len(), 0);
    let plan = h.svc.plan_removal(&one(&going)).await.unwrap();
    let shared = h.svc.shared().clone();
    let thread = h.svc.thread(&going).unwrap();
    assert!(h.svc.erase_chats(&plan, NO_STEP).await.is_empty());
    let folder = serde_json::from_str(r#"{"name":"Raporty"}"#).unwrap();
    h.svc.save_file_folder(folder).await.unwrap();
    let text = std::fs::read_to_string(&files).unwrap();
    assert!(text.contains("Raporty") && !text.contains(&going.0), "{text}");
    // The last turn told of a file only now.
    let made = h.dir.path().join("p1/new.txt");
    put(&made, "x");
    let change = crate::files::made::Change {
        path: made.to_string_lossy().into_owned(),
        old_path: None,
        kind: crate::event::FileChangeKind::Add,
        at: 1,
    };
    shared.files.note_made(&going, &shared.media_place(&thread), std::slice::from_ref(&change));
    assert!(!h.dir.path().join("chat/media").join(&going.0).exists());
    let other = said(&h, "two").await;
    shared.files.note_made(&other, &shared.media_place(&h.svc.thread(&other).unwrap()), &[change]);
    assert!(h.dir.path().join("chat/media").join(&other.0).join("made.json").exists(), "it is noted for the others");
}

#[tokio::test(start_paused = true)]
async fn an_agent_goes_with_its_archived_chats_and_the_others_keep_theirs() {
    let h = harness(AdapterCaps::all());
    let (open, put_away) = (said(&h, "one").await, said(&h, "two").await);
    h.svc.archive(&put_away, true).await.unwrap();
    h.svc.shared().index.upsert(ChatThread { agent_ref: "unimux:other".into(), ..thread(&ThreadId::new().0) });
    let plan = h.svc.plan_removal(&RemovalTarget::AgentRef("builtin:claude".into())).await.unwrap();
    let mut ids: Vec<_> = plan.chats.iter().map(|chat| (chat.id.clone(), chat.is_archived)).collect();
    ids.sort();
    let mut expected = vec![(open, false), (put_away, true)];
    expected.sort();
    assert_eq!(ids, expected);
    h.svc.erase_chats(&plan, NO_STEP).await;
    let left = h.svc.list(&crate::thread::ThreadFilter { include_archived: true, ..Default::default() });
    assert_eq!(left.iter().map(|t| t.agent_ref.as_str()).collect::<Vec<_>>(), ["unimux:other"]);
}

#[tokio::test(start_paused = true)]
async fn a_chat_at_work_is_stopped_and_keeps_all_until_it_is_erased() {
    let h = harness(AdapterCaps::all());
    let t = said(&h, "one").await;
    h.factory.push_turn(vec![ScriptStep::Hold]);
    h.svc.send(&t, input("work"), SendMode::Queue).await.unwrap();
    h.settle().await;
    h.svc.send(&t, input("waits"), SendMode::Queue).await.unwrap();
    h.settle().await;
    let plan = h.svc.plan_removal(&one(&t)).await.unwrap();
    assert_eq!((plan.chats[0].is_working, plan.chats[0].queued), (true, 1));
    let halted = h.svc.halt_chats(&plan);
    let ended = async {
        h.settle().await;
        h.factory.release_hold(TurnStatus::Interrupted);
    };
    tokio::join!(halted, ended);
    h.settle().await;
    let now = h.svc.plan_removal(&one(&t)).await.unwrap();
    assert_eq!((now.chats[0].is_working, now.chats[0].queued), (false, 1), "the agent may still stay whole");
    assert!(!now.has_more_than(&plan));
    assert!(h.svc.erase_chats(&plan, NO_STEP).await.is_empty() && h.svc.thread(&t).is_none());
}

#[tokio::test(start_paused = true)]
async fn nothing_new_begins_in_what_is_being_removed() {
    let h = harness(AdapterCaps::all());
    let t = said(&h, "one").await;
    let agent = RemovalTarget::AgentRef("builtin:claude".into());
    for target in [one(&t), agent.clone()] {
        let hold = h.svc.hold_for_removal(&target).unwrap();
        assert!(h.svc.hold_for_removal(&target).is_err(), "the first one goes on");
        let refused = h.svc.send(&t, input("more"), SendMode::Queue).await.unwrap_err();
        assert_eq!(refused.key.as_deref(), Some(notices::BEING_REMOVED));
        assert!(h.svc.branch(&t, None).await.is_err());
        drop(hold);
        h.svc.send(&t, input("again"), SendMode::Queue).await.unwrap();
        h.settle().await;
    }
    let _hold = h.svc.hold_for_removal(&agent).unwrap();
    let req = crate::thread::StartThreadRequest {
        project_id: "p1".into(),
        agent_ref: Some("builtin:claude".into()),
        ..Default::default()
    };
    assert_eq!(h.svc.start(req).await.unwrap_err().key.as_deref(), Some(notices::BEING_REMOVED));
}

/// A chat with the sessions of its log, which it had one after another: the first at 1000, the next at 2000.
fn chat_with(h: &Harness, provider: &str, id: &ThreadId, sessions: &[&str]) -> ChatThread {
    let dirs = ChatDirs::in_data_dir(h.dir.path());
    let mut log = EventLog::open(&dirs, id);
    for (at, session) in (1..).map(|n| n * 1000).zip(sessions) {
        let ready = ThreadEvent::SessionReady {
            provider_session_id: session.to_string(),
            model: None,
            cwd: "/work".into(),
            capabilities: AdapterCaps::all(),
        };
        log.append(at, &ready);
    }
    log.flush().unwrap();
    let last = sessions.last().map(|id| id.to_string());
    let chat =
        ChatThread { created_at: 1000, provider: ProviderId::new(provider).unwrap(), provider_session_id: last, ..thread(&id.0) };
    h.svc.shared().index.upsert(chat.clone());
    chat
}

#[tokio::test(start_paused = true)]
async fn only_a_session_the_chat_began_and_has_alone_goes_to_the_archive_of_codex() {
    let h = harness(AdapterCaps::all());
    let id = |n: u32| format!("00000000-0000-4000-8000-{n:012}");
    let chat = ThreadId::new();
    chat_with(&h, "codex", &chat, &[&id(1), &id(2), &id(3), "../../rollout", &id(4)]);
    // One is in a terminal cell, another goes on in a second chat.
    h.deps.cell_sessions.lock().push(id(2));
    chat_with(&h, "codex", &ThreadId::new(), &[&id(3)]);
    let plan = h.svc.plan_removal(&one(&chat)).await.unwrap();
    let archived = |plan: &ChatPlan| {
        plan.sessions.iter().filter(|s| s.end == HistoryEnd::Archived).map(|s| s.id.clone()).collect::<Vec<_>>()
    };
    assert_eq!(archived(&plan), [id(1), id(4)]);
    assert_eq!(plan.sessions.len(), 5, "the question says that the others stay");

    h.svc.shared().index.update(&chat, |t| t.adopted = true);
    assert!(archived(&h.svc.plan_removal(&one(&chat)).await.unwrap()).is_empty(), "it began in a terminal");
    h.svc.shared().index.update(&chat, |t| t.adopted = false);
    h.deps.set_binary(None);
    assert!(archived(&h.svc.plan_removal(&one(&chat)).await.unwrap()).is_empty(), "nobody is there to ask");

    // Codex does not answer: the chat goes, and the user hears of the sessions.
    h.deps.set_binary(Some("no-such-program"));
    let left = h.svc.erase_chats(&plan, NO_STEP).await;
    assert_eq!(left.iter().map(|l| l.kind).collect::<Vec<_>>(), [LeftKind::Session; 2]);
    assert!(left[0].what.contains(&id(1)) && h.svc.thread(&chat).is_none());
}

fn session(n: u32) -> String {
    format!("00000000-0000-4000-8000-{n:012}")
}

/// A made-up folder of Claude Code with the histories of `sessions`, each begun and changed at `at`.
fn claude_folder(home: &Path, sessions: &[(u32, i64)]) {
    for (n, at) in sessions {
        let file = home.join("projects/C--work").join(format!("{}.jsonl", session(*n)));
        put(&file, &format!("{{\"timestamp\":\"{}\"}}\n", unimux_core::time::iso_from_ms(*at)));
        let at = std::time::SystemTime::UNIX_EPOCH + Duration::from_millis(at.unsigned_abs());
        std::fs::File::options().write(true).open(file).unwrap().set_modified(at).unwrap();
    }
}

#[tokio::test(start_paused = true)]
async fn the_history_of_claude_goes_only_for_what_the_chat_began_and_has_alone() {
    let home = tempfile::tempdir().unwrap();
    let deps = crate::testing::FakeDeps::default().with_account_home("claude", home.path());
    let h = crate::testing::harness_deps(deps, AdapterCaps::all());
    let chat = ThreadId::new();
    // 6 has no file, 7 went on in a terminal long after, 8 is of nobody unimux knows.
    let (cell, shared, pending, missing, later) = (session(2), session(3), session(4), session(6), session(7));
    chat_with(&h, "claude", &chat, &[&session(1), &cell, &shared, &pending, "../../settings", &missing, &later, &session(5)]);
    claude_folder(home.path(), &[(1, 1000), (2, 2000), (3, 3000), (4, 4000), (5, 8000), (7, 90_000_000), (8, 1000)]);
    put(&home.path().join("settings.jsonl"), "{}");
    h.deps.cell_sessions.lock().push(cell.clone());
    // A chat that came back from a terminal had it once, and a branch that did not begin yet starts from another.
    let other = ThreadId::new();
    chat_with(&h, "claude", &other, &[&shared, &session(9)]);
    h.svc.shared().index.update(&other, |t| t.adopted = true);
    let branch = ThreadId::new();
    chat_with(&h, "claude", &branch, &[]);
    let dirs = ChatDirs::in_data_dir(h.dir.path());
    PendingBranch { fork_session: Some(pending.clone()), packet: String::new() }.save(&dirs, &branch).unwrap();

    let before = tree(home.path());
    let plan = h.svc.plan_removal(&one(&chat)).await.unwrap();
    let ends = |plan: &ChatPlan, end| plan.sessions.iter().filter(|s| s.end == end).map(|s| s.id.clone()).collect::<Vec<_>>();
    assert_eq!(ends(&plan, HistoryEnd::Deleted), [session(1), session(5)]);
    assert_eq!(ends(&plan, HistoryEnd::Missing), [missing]);
    assert_eq!(ends(&plan, HistoryEnd::Stays), ["../../settings".to_string(), cell, shared, pending, later]);
    let place = home.path().join("projects").to_string_lossy().into_owned();
    assert!(plan.sessions.iter().all(|s| s.place.as_ref() == Some(&place)), "the user can look there");
    assert_eq!(tree(home.path()), before, "a look changes nothing");

    // A terminal takes one up while the question is open.
    h.deps.cell_sessions.lock().push(session(5));
    let left = h.svc.erase_chats(&plan, NO_STEP).await;
    assert_eq!(left.len(), 1);
    assert!(left[0].kind == LeftKind::Session && left[0].what.contains(&session(5)), "{left:?}");
    let mut expected = before;
    expected.remove(&format!("projects/C--work/{}.jsonl", session(1))).unwrap();
    assert_eq!(tree(home.path()), expected);
}

#[tokio::test(start_paused = true)]
async fn the_history_of_claude_stays_when_its_folder_is_another_one_or_the_chat_was_in_a_terminal() {
    let (home, second) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let deps = crate::testing::FakeDeps::default().with_account_home("claude", home.path());
    let h = crate::testing::harness_deps(deps, AdapterCaps::all());
    for folder in [&home, &second] {
        claude_folder(folder.path(), &[(1, 1000)]);
    }
    let chat = ThreadId::new();
    chat_with(&h, "claude", &chat, &[&session(1)]);
    let end = |plan: &ChatPlan| plan.sessions[0].end;
    let plan = h.svc.plan_removal(&one(&chat)).await.unwrap();
    assert_eq!(end(&plan), HistoryEnd::Deleted);
    h.svc.release_for_terminal(&chat).await.unwrap();
    assert_eq!(end(&h.svc.plan_removal(&one(&chat)).await.unwrap()), HistoryEnd::Stays, "the user went on in a terminal");

    // unimux started again with another folder of Claude Code.
    h.deps.set_account_home("claude", second.path());
    assert_eq!(h.svc.erase_chats(&plan, NO_STEP).await.len(), 1);
    for folder in [&home, &second] {
        assert!(folder.path().join(format!("projects/C--work/{}.jsonl", session(1))).exists());
    }
}

#[tokio::test(start_paused = true)]
async fn a_thread_that_waits_for_a_free_session_goes_with_its_message_or_waits_on() {
    let h = crate::testing::harness_with(|s| s.max_live_sessions = 1, AdapterCaps::all());
    let busy = h.started_thread().await.id;
    h.factory.push_turn(vec![ScriptStep::Hold]);
    h.svc.send(&busy, input("work"), SendMode::Queue).await.unwrap();
    h.settle().await;
    let give = |words: &str| crate::thread::StartThreadRequest {
        project_id: "p1".into(),
        provider: Some(ProviderId::new("claude").unwrap()),
        initial_message: Some(input(words)),
        when_full: crate::thread::WhenFull::Wait,
        ..Default::default()
    };
    let (going, staying) = (h.svc.start(give("the first")).await.unwrap().id, h.svc.start(give("the second")).await.unwrap().id);
    h.settle().await;
    let plan = h.svc.plan_removal(&one(&going)).await.unwrap();
    assert_eq!(plan.chats[0].queued, 1);
    let hold = h.svc.hold_for_removal(&one(&going)).unwrap();
    let hold_other = h.svc.hold_for_removal(&one(&staying)).unwrap();
    assert!(h.svc.send(&going, input("more"), SendMode::Queue).await.is_err());
    h.factory.release_hold(TurnStatus::Completed);
    h.settle().await;
    let waits = |id: &ThreadId| h.svc.thread(id).unwrap().waits_for_place;
    assert!(waits(&going) && waits(&staying), "a place is free, and neither begins while it may go");
    assert!(h.svc.erase_chats(&plan, NO_STEP).await.is_empty());
    drop((hold, hold_other));
    h.settle().await;
    assert!(h.svc.thread(&going).is_none() && !waits(&staying), "the one that stays begins then");
}

#[tokio::test(start_paused = true)]
async fn a_worktree_goes_only_when_nothing_in_it_is_lost_and_nobody_else_is_there() {
    let h = harness(AdapterCaps::all());
    let folder = |name: &str| {
        let path = h.dir.path().join(name);
        std::fs::create_dir_all(&path).unwrap();
        WorktreeRef { path: path.to_string_lossy().into_owned(), branch: name.into() }
    };
    let chat = |tree: &WorktreeRef| {
        let id = ThreadId::new();
        h.svc.shared().index.upsert(ChatThread {
            cwd: tree.path.clone(),
            worktree: Some(tree.clone()),
            agent_ref: "unimux:a".into(),
            ..thread(&id.0)
        });
        id
    };
    let (clean, with_work, shared) = (folder("clean"), folder("work"), folder("shared"));
    for tree in [&clean, &with_work, &shared] {
        chat(tree);
    }
    let other = chat(&shared);
    h.svc.shared().index.update(&other, |t| t.agent_ref = "unimux:b".into());
    h.deps.with_work.lock().push(with_work.path.clone());
    let plan = h.svc.plan_removal(&RemovalTarget::AgentRef("unimux:a".into())).await.unwrap();
    let mut trees: Vec<_> = plan.worktrees.iter().map(|t| (t.worktree.path.clone(), t.has_work)).collect();
    trees.sort();
    assert_eq!(
        trees,
        [(clean.path.clone(), false), (with_work.path.clone(), true)],
        "nobody is told of the shared one: it stays"
    );
    // The fake deletes no folder, so the clean one is told too.
    let left = h.svc.erase_chats(&plan, NO_STEP).await;
    assert_eq!(*h.deps.removals.lock(), std::slice::from_ref(&clean.path));
    assert!(left.contains(&RemovalLeft { kind: LeftKind::Worktree, what: with_work.path }));
}

#[tokio::test(start_paused = true)]
async fn a_damaged_list_of_chats_deletes_nothing() {
    let h = harness(AdapterCaps::all());
    let t = said(&h, "one").await;
    h.settle_for(Duration::from_secs(2)).await;
    put(&h.dir.path().join("chat/threads.json.unreadable-1"), "x");
    let h = next_run(h, true).await;
    let refused = h.svc.plan_removal(&one(&t)).await.unwrap_err();
    assert_eq!(refused.key.as_deref(), Some(notices::LIST_WAS_DAMAGED));
    // An agent can go, but its chats go to the archive only.
    let agent = h.svc.thread(&t).unwrap().agent_ref;
    let plan = h.svc.plan_removal(&RemovalTarget::AgentRef(agent)).await.unwrap();
    assert_eq!((plan.only_archive, plan.chats.len(), plan.sessions.len()), (true, 1, 0));
    assert!(h.svc.erase_chats(&plan, NO_STEP).await.is_empty());
    assert!(h.svc.thread(&t).is_some());
}

#[tokio::test(start_paused = true)]
async fn a_file_that_stays_is_told_and_a_later_look_finishes() {
    let h = harness(AdapterCaps::all());
    let t = said(&h, "one").await;
    // Not a file: a folder of the user, reached through a junction.
    let mine = tempfile::tempdir().unwrap();
    put(&mine.path().join("thesis.txt"), "years");
    let media = h.dir.path().join("chat/media");
    std::fs::create_dir_all(&media).unwrap();
    #[cfg(windows)]
    junction::create(mine.path(), media.join(&t.0)).unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(mine.path(), media.join(&t.0)).unwrap();
    let plan = h.svc.plan_removal(&one(&t)).await.unwrap();
    let left = h.svc.erase_chats(&plan, NO_STEP).await;
    assert_eq!(left.len(), 1);
    assert!(left[0].kind == LeftKind::File && left[0].what.ends_with(&t.0) && !left[0].what.starts_with(r"\\?\"), "{left:?}");
    assert_eq!(std::fs::read_to_string(mine.path().join("thesis.txt")).unwrap(), "years");
}

#[test]
fn the_last_good_copy_of_the_list_forgets_it_too() {
    let dir = tempfile::tempdir().unwrap();
    let dirs = ChatDirs::in_data_dir(dir.path());
    let index = ThreadIndex::load(&dirs);
    index.upsert(thread("a"));
    index.flush().unwrap();
    let index = ThreadIndex::load(&dirs);
    let bak = || std::fs::read_to_string(dirs.root.join("threads.json.bak")).unwrap();
    assert!(bak().contains("\"a\""));
    index.remove(&ThreadId("a".into()));
    index.flush().unwrap();
    assert!(bak().contains("\"a\""), "it is written now and then only");
    index.flush_all().unwrap();
    assert!(!bak().contains("\"a\""));
}
