use std::path::{Path, PathBuf};

use serde_json::Value;
use tokio::sync::mpsc;

use super::*;
use crate::event::{ItemBody, MediaKind, QueuedMessage, ThreadEvent, TurnStatus};
use crate::ids::ThreadId;
use crate::media::header::tests::png_of as png_with;
use crate::media::{Roots, open_resolved};
use crate::store::ChatDirs;
use crate::testing::{Harness, ScriptStep, agent_message_local, command_completed_local, command_request, harness, input};
use crate::{AdapterCaps, ApprovalDecision, SendMode};

fn png_of(width: u32, height: u32) -> Vec<u8> {
    png_with(width, height, 8, &[])
}

#[test]
fn a_text_is_read_like_the_window_reads_it() {
    let cases: Vec<Value> = serde_json::from_str(include_str!("../../../../test/fixtures/chat-markdown-media.json")).unwrap();
    assert!(cases.len() > 8);
    for case in cases {
        let expected = case["pictures"].as_array().unwrap().iter().take(PICTURES_PER_ANSWER);
        let expected: Vec<_> = expected.map(|p| (p[0].as_str().unwrap(), p[1].as_str().unwrap())).collect();
        let spans = picture_spans(case["text"].as_str().unwrap());
        assert_eq!(spans.iter().map(|s| (&*s.raw, &*s.address)).collect::<Vec<_>>(), expected, "{}", case["name"]);
    }
}

#[test]
fn a_span_longer_than_any_path_is_none() {
    let addresses = |text: String| picture_spans(&text).into_iter().map(|s| s.address).collect::<Vec<_>>();
    assert_eq!(addresses("[".repeat(5000) + " ![a](a.png)"), ["a.png"]);
    assert_eq!(addresses(format!("![{}](a.png)", "a".repeat(5000))), [""; 0]);
}

#[test]
fn an_address_of_the_web_is_never_looked_for() {
    assert!(picture_spans("![a](https://example.com/a.png) ![b](HTTP://x/b.png) ![c](data:image/png;base64,AA==)").is_empty());
    assert!(named_files("[a](https://example.com/report.pdf)").is_empty());
}

#[test]
fn files_are_named_in_code_and_in_links() {
    let text = "Made `out/Report.PDF`, [table](<out/a b.csv>) and `src/main.rs`; see report.docx.\n```\ncat `x.zip`\n```\n`out/Report.PDF`";
    assert_eq!(named_files(text), ["out/Report.PDF", "out/a b.csv"]);
}

struct Rig {
    _dir: tempfile::TempDir,
    store: MediaStore,
    owner: MediaOwner,
    place: MediaPlace,
    outside: PathBuf,
}

fn rig() -> Rig {
    let dir = tempfile::tempdir().unwrap();
    let (project, outside) = (dir.path().join("project"), dir.path().join("elsewhere"));
    std::fs::create_dir_all(project.join(".ssh")).unwrap();
    std::fs::create_dir(&outside).unwrap();
    Rig {
        store: MediaStore::new(&ChatDirs::in_data_dir(&dir.path().join("data"))),
        owner: MediaOwner::from(&ThreadId::new()),
        place: MediaPlace { roots: Roots::new([project.clone()]), base: project },
        outside,
        _dir: dir,
    }
}

impl Rig {
    fn write(&self, name: &str, bytes: &[u8]) -> PathBuf {
        let path = self.place.base.join(name);
        std::fs::write(&path, bytes).unwrap();
        path
    }

    fn pictures(&self, text: &str) -> Vec<ChatMedia> {
        self.pictures_beside(text, &[])
    }

    fn pictures_beside(&self, text: &str, shown: &[ChatMedia]) -> Vec<ChatMedia> {
        self.pictures_with(text, shown, &|_| false)
    }

    fn pictures_with(&self, text: &str, shown: &[ChatMedia], is_open: &dyn Fn(&Path) -> bool) -> Vec<ChatMedia> {
        let (tx, rx) = mpsc::unbounded_channel();
        copy_pictures(&self.store, &self.owner, &self.place, is_open, &picture_spans(text), shown, &tx);
        drop(tx);
        all(rx)
    }

    fn files(&self, text: &str, since: SystemTime, shown: &Shown) -> Vec<String> {
        let (tx, rx) = mpsc::unbounded_channel();
        copy_new_files(&self.store, &self.owner, &self.place, &named_files(text), since, shown.clone(), &tx);
        drop(tx);
        all(rx).into_iter().map(|m| m.name).collect()
    }
}

fn all(mut rx: mpsc::UnboundedReceiver<ChatMedia>) -> Vec<ChatMedia> {
    std::iter::from_fn(|| rx.try_recv().ok()).collect()
}

#[test]
fn only_pictures_of_the_project_are_copied() {
    let r = rig();
    r.write("a b.png", &png_of(4, 3));
    r.write("plan.svg", b"<svg/>");
    r.write("secret.png", b"TOKEN=1");
    r.write(".ssh/key.png", &png_of(1, 1));
    let elsewhere = r.outside.join("x.png");
    std::fs::write(&elsewhere, png_of(1, 1)).unwrap();
    let text = format!(
        "![a](a b.png) ![a](a%20b.png) ![s](plan.svg) ![t](secret.png) ![k](.ssh/key.png) ![x]({}) ![n](\\\\host.invalid\\s\\x.png) ![m](no.png)",
        elsewhere.display()
    );
    let found = r.pictures(&text);
    let about: Vec<_> = found.iter().map(|m| (m.src.as_deref().unwrap(), &*m.name, m.kind)).collect();
    let expected = [
        ("![a](a b.png)", "a b.png", MediaKind::Image),
        ("![a](a%20b.png)", "a b.png", MediaKind::Image),
        ("![s](plan.svg)", "plan.svg", MediaKind::File),
    ];
    assert_eq!(about, expected);
}

#[test]
fn a_picture_that_has_its_own_card_gets_no_second_copy() {
    let r = rig();
    let inside = r.write("a.png", &png_of(4, 3));
    let elsewhere = r.outside.join("x.png");
    std::fs::write(&elsewhere, png_of(1, 1)).unwrap();
    let hand_over = |path: &Path, origin| {
        let file = open_resolved(&path.canonicalize().unwrap()).unwrap();
        r.store.add_file(&r.owner, file, NewMedia::new("shown.png", origin)).unwrap()
    };
    let text = format!("![a](a.png) ![x]({})", elsewhere.display());
    let shown = [hand_over(&inside, MediaOrigin::HandedOver), hand_over(&elsewhere, MediaOrigin::Generated)];
    let found = r.pictures_beside(&text, &shown);
    let ids = |media: &[ChatMedia]| media.iter().map(|m| m.id.clone()).collect::<Vec<_>>();
    assert_eq!(ids(&found), ids(&shown));
    assert_eq!(found[0].src.as_deref(), Some("![a](a.png)"));
    assert_eq!(found[0].origin, MediaOrigin::HandedOver);
    // The file changed after it was handed over: that is another picture.
    r.write("a.png", &png_of(9, 9));
    let found = r.pictures_beside("![a](a.png)", &shown);
    assert_eq!((found[0].origin, found[0].width), (MediaOrigin::Answer, Some(9)));
    // A picture that a tool only looked at has no card.
    let looked = hand_over(&inside, MediaOrigin::Viewed);
    assert_eq!(r.pictures_beside("![a](a.png)", &[looked])[0].origin, MediaOrigin::Answer);
}

#[test]
fn a_link_out_of_the_project_leads_to_no_picture() {
    let r = rig();
    std::fs::write(r.outside.join("x.png"), png_of(1, 1)).unwrap();
    #[cfg(windows)]
    junction::create(&r.outside, r.place.base.join("out")).unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(&r.outside, r.place.base.join("out")).unwrap();
    assert_eq!(r.pictures("![x](out/x.png)"), []);
}

#[test]
fn only_what_the_turn_made_is_shown() {
    let r = rig();
    for name in ["1.pdf", "2.docx", "3.csv", "4.zip", "credentials.csv", "main.rs"] {
        r.write(name, b"x");
    }
    let text = "`main.rs` `credentials.csv` `1.pdf` `./1.pdf` `2.docx` `3.csv` `4.zip` `gone.pdf`";
    let (hour, none) = (Duration::from_secs(3600), Shown::default());
    assert_eq!(r.files(text, SystemTime::now(), &none), ["1.pdf", "2.docx", "3.csv"]);
    assert_eq!(r.files(text, SystemTime::now() + hour, &none), [""; 0]);
    let files = HashSet::from([shown_path(&std::fs::canonicalize(r.place.base.join("1.pdf")).unwrap())]);
    let shown = Shown { files, coming: vec!["./3.csv".into(), "gone.png".into()], ..Shown::default() };
    assert_eq!(r.files(text, SystemTime::now(), &shown), ["2.docx", "4.zip"]);
}

#[test]
fn a_worktree_of_claude_code_is_a_folder_like_any_other() {
    let mut r = rig();
    let worktree = r.place.base.join(".claude").join("worktrees").join("fix-ui");
    std::fs::create_dir_all(worktree.join(".codex")).unwrap();
    for file in ["a.png", ".codex/b.png", "../c.png", "../../d.png"] {
        std::fs::write(worktree.join(file), png_of(1, 1)).unwrap();
    }
    std::fs::write(worktree.join("report.pdf"), b"x").unwrap();
    // The project is the folder around it.
    let there = ".claude/worktrees/fix-ui";
    let text = format!("![a]({there}/a.png) ![b]({there}/.codex/b.png) ![c](.claude/worktrees/c.png) ![d](.claude/d.png)");
    let names = |media: Vec<ChatMedia>| media.into_iter().map(|m| m.name).collect::<Vec<_>>();
    assert_eq!(names(r.pictures(&text)), ["a.png"]);
    // The agent works in it, whether the project is around it or the worktree itself.
    for roots in [vec![worktree.clone(), r.place.base.clone()], vec![worktree.clone()]] {
        r.place = MediaPlace { roots: Roots::new(roots), base: worktree.clone() };
        assert_eq!(names(r.pictures("![a](a.png) ![b](.codex/b.png) ![d](../../d.png)")), ["a.png"]);
        assert_eq!(r.files("`report.pdf`", SystemTime::now(), &Shown::default()), ["report.pdf"]);
    }
}

/// What this machine needs for it is a few hundredths of a second, also in a build for tests.
#[test]
fn a_line_full_of_open_brackets_is_read_at_once() {
    let start = std::time::Instant::now();
    for part in ["[", "[a](", "![a](<", "{\"a\":["] {
        assert_eq!(scan(&part.repeat(100_000)), []);
    }
    assert!(start.elapsed() < Duration::from_secs(10), "{:?}", start.elapsed());
}

// ---- in a thread ----

/// What a thread shows: the text of a message, and the names of its pictures and files.
fn shown(h: &Harness, thread: &ThreadId) -> Vec<(String, Vec<String>)> {
    let row = |event| match event {
        ThreadEvent::ItemCompleted { item } => {
            let names = item.body.media().iter().map(|m| m.name.clone()).collect();
            Some(match item.body {
                ItemBody::AgentMessage { text, .. } => (text, names),
                body => (body.kind_name().to_string(), names),
            })
        }
        ThreadEvent::TurnEnded { .. } => Some(("end".to_string(), Vec::new())),
        _ => None,
    };
    h.events(thread).into_iter().filter_map(row).collect()
}

fn rows(expected: &[(&str, &[&str])]) -> Vec<(String, Vec<String>)> {
    expected.iter().map(|(text, names)| (text.to_string(), names.iter().map(|n| n.to_string()).collect())).collect()
}

/// A harness whose project is a folder on the disk.
fn on_disk() -> (PathBuf, Harness) {
    let h = harness(AdapterCaps::all());
    let project = h.dir.path().join("p1");
    std::fs::create_dir_all(&project).unwrap();
    (project, h)
}

async fn wait_for_end(h: &Harness, thread: &ThreadId, rows: usize) {
    for _ in 0..200 {
        if shown(h, thread).len() >= rows {
            break;
        }
        h.settle_for(Duration::from_millis(50)).await;
    }
}

#[tokio::test]
async fn an_answer_has_its_pictures_and_the_files_it_names() {
    let (project, h) = on_disk();
    std::fs::write(project.join("a.png"), png_of(4, 3)).unwrap();
    std::fs::write(project.join("report.pdf"), b"%PDF").unwrap();
    let text = "![a](a.png) and `report.pdf`, not `a.png` again";
    h.factory.push_turn(vec![
        ScriptStep::Emit(command_completed_local("c", "made it")),
        ScriptStep::Emit(agent_message_local("m", text)),
        ScriptStep::EndTurn(TurnStatus::Completed),
    ]);
    let t = h.started_thread().await;
    h.svc.send(&t.id, input("draw"), SendMode::Queue).await.unwrap();
    wait_for_end(&h, &t.id, 4).await;
    assert_eq!(shown(&h, &t.id), rows(&[("command", &[]), (text, &["a.png"]), ("media", &["report.pdf"]), ("end", &[])]));
}

/// Most programs write their pictures into the temp folder, and an agent without tools can only name them.
#[tokio::test]
async fn an_answer_shows_a_picture_of_the_temp_folder_and_nothing_else_of_it() {
    let (_, h) = on_disk();
    let temp = tempfile::tempdir().unwrap();
    let write = |name: &str, bytes: &[u8]| {
        std::fs::write(temp.path().join(name), bytes).unwrap();
        format!("![x]({})", temp.path().join(name).display())
    };
    let text = [write("shot.png", &png_of(4, 3)), write("text.png", b"TOKEN=1"), write("plan.svg", b"<svg/>")].join(" ");
    h.factory.push_turn(vec![ScriptStep::Emit(agent_message_local("m", &text)), ScriptStep::EndTurn(TurnStatus::Completed)]);
    let t = h.started_thread().await;
    h.svc.send(&t.id, input("draw"), SendMode::Queue).await.unwrap();
    wait_for_end(&h, &t.id, 2).await;
    assert_eq!(shown(&h, &t.id), rows(&[(&text, &["shot.png"]), ("end", &[])]));
}

/// The two ways of an agent to show a picture, used for the same one: whichever came first stays the only one.
#[tokio::test]
async fn a_picture_that_is_handed_over_and_named_in_the_answer_is_shown_once() {
    let (project, h) = on_disk();
    let shot = project.join("a.png");
    std::fs::write(&shot, png_of(4, 3)).unwrap();
    let answer = || ScriptStep::Emit(agent_message_local("m", "![a](a.png)"));
    // Another command each time: a yes to one is remembered.
    let ask = |command: &str| {
        let mut request = command_request();
        request.details["command"] = command.into();
        ScriptStep::Approval(request)
    };
    let end = || ScriptStep::EndTurn(TurnStatus::Completed);
    h.factory.push_turn(vec![ask("one"), answer(), end()]);
    h.factory.push_turn(vec![answer(), ask("two"), end()]);
    let t = h.started_thread().await.id;
    let asked = || h.events(&t).iter().filter(|event| matches!(event, ThreadEvent::Approval { .. })).count();
    let hand_over = async |rows: usize| {
        let before = asked();
        h.svc.send(&t, input("draw"), SendMode::Queue).await.unwrap();
        for _ in 0..200 {
            if asked() > before {
                break;
            }
            h.settle_for(Duration::from_millis(20)).await;
        }
        let file = open_resolved(&shot.canonicalize().unwrap()).unwrap();
        let new = NewMedia::new("a.png", MediaOrigin::HandedOver);
        let kept = h.svc.media().add_file(&MediaOwner::from(&t), file, new).unwrap();
        let known = h.svc.show_media(&t, vec![kept], None).await.unwrap();
        let allow = ApprovalDecision { option_id: "allow".into(), ..Default::default() };
        h.svc.respond(&h.pending_request(&t), allow).await.unwrap();
        wait_for_end(&h, &t, rows).await;
        known[0].id.clone()
    };
    let media = |rows: std::ops::Range<usize>| {
        let items = h.events(&t).into_iter().filter_map(|event| match event {
            ThreadEvent::ItemCompleted { item } => Some(item.body.media().to_vec()),
            _ => None,
        });
        items.flatten().collect::<Vec<_>>()[rows].to_vec()
    };
    // The answer only names the one that has a card: the window draws no second picture for such an entry.
    let first = hand_over(3).await;
    let of_first = media(0..2);
    assert!(of_first.iter().all(|m| m.id == first && m.origin == MediaOrigin::HandedOver), "{of_first:?}");
    assert_eq!((of_first[0].src.as_deref(), of_first[1].src.as_deref()), (None, Some("![a](a.png)")));
    // The answer shows it already, so there is no card.
    let second = hand_over(5).await;
    assert_eq!(shown(&h, &t)[3..], rows(&[("![a](a.png)", &["a.png"]), ("end", &[])]));
    assert_eq!(media(2..3)[0].id, second);
}

/// While it lives, no copy for the thread gets ready.
struct SlowDisk(Option<(std::sync::mpsc::Sender<()>, std::thread::JoinHandle<()>)>);

impl SlowDisk {
    fn of(h: &Harness, thread: &ThreadId) -> SlowDisk {
        let (media, owner) = (h.svc.media(), MediaOwner::from(thread));
        let (is_held, wait_for_hold) = std::sync::mpsc::channel();
        let (release, until_released) = std::sync::mpsc::channel::<()>();
        let hold = move || {
            is_held.send(()).unwrap();
            let _ = until_released.recv();
        };
        let holder = std::thread::spawn(move || media.hold_for_test(&owner, hold));
        wait_for_hold.recv().unwrap();
        SlowDisk(Some((release, holder)))
    }
}

impl Drop for SlowDisk {
    fn drop(&mut self) {
        let Some((release, holder)) = self.0.take() else { return };
        drop(release);
        let _ = holder.join();
    }
}

/// A thread whose agent answers with `text`, on a slow disk. The answer waits for its pictures or files when this returns.
async fn slow_answer(h: &Harness, text: &str) -> (ThreadId, SlowDisk) {
    h.factory.push_turn(vec![ScriptStep::Emit(agent_message_local("m", text)), ScriptStep::EndTurn(TurnStatus::Completed)]);
    let t = h.started_thread().await;
    let disk = SlowDisk::of(h, &t.id);
    h.svc.send(&t.id, input("draw"), SendMode::Queue).await.unwrap();
    h.until(|h| !h.factory.inputs().is_empty()).await;
    (t.id, disk)
}

#[tokio::test]
async fn a_slow_copy_comes_after_the_message_and_the_message_once() {
    let (project, h) = on_disk();
    std::fs::write(project.join("a.png"), png_of(4, 3)).unwrap();
    // The name in code is not another picture.
    let text = "![a](a.png) Saved as `a.png`";
    let (t, disk) = slow_answer(&h, text).await;
    wait_for_end(&h, &t, 2).await;
    assert_eq!(shown(&h, &t), rows(&[(text, &[]), ("end", &[])]));
    drop(disk);
    wait_for_end(&h, &t, 3).await;
    h.settle_for(Duration::from_millis(300)).await;
    assert_eq!(shown(&h, &t), rows(&[(text, &[]), ("end", &[]), ("media", &["a.png"])]));
}

#[tokio::test]
async fn an_answer_that_waits_for_its_pictures_is_not_lost_when_the_app_quits() {
    let (project, h) = on_disk();
    std::fs::write(project.join("a.png"), png_of(4, 3)).unwrap();
    let (t, disk) = slow_answer(&h, "![a](a.png)").await;
    assert_eq!(shown(&h, &t), []);
    h.svc.shutdown(Duration::ZERO).await;
    let next = crate::ChatService::with_factory(h.deps.clone(), h.dir.path().to_path_buf(), h.factory.clone());
    let page = next.read(&t, None).await.unwrap();
    let kinds: Vec<_> = page.events.iter().map(|e| serde_json::to_value(&e.event).unwrap()["type"].clone()).collect();
    assert!(
        page.events
            .iter()
            .any(|e| matches!(&e.event, ThreadEvent::ItemCompleted { item } if item.body.kind_name() == "agentMessage")),
        "{kinds:?}"
    );
    assert_eq!(kinds.last().unwrap(), "sessionEnded", "{kinds:?}");
    drop(disk);
}

#[tokio::test]
async fn a_stop_and_a_change_of_the_queue_are_not_about_the_next_turn() {
    // The message waits for a picture, or the end of the turn for a file.
    for (text, is_stop) in [("![a](a.png)", true), ("![a](a.png)", false), ("`a.pdf`", true), ("`a.pdf`", false)] {
        let (project, h) = on_disk();
        std::fs::write(project.join("a.png"), png_of(4, 3)).unwrap();
        h.factory.push_turn(vec![
            ScriptStep::Approval(command_request()),
            ScriptStep::Emit(agent_message_local("m", text)),
            ScriptStep::EndTurn(TurnStatus::Completed),
        ]);
        h.factory.push_turn(vec![ScriptStep::Hold]);
        let t = h.started_thread().await.id;
        h.svc.send(&t, input("draw"), SendMode::Queue).await.unwrap();
        h.settle().await;
        h.svc.send(&t, input("next"), SendMode::Queue).await.unwrap();
        std::fs::write(project.join("a.pdf"), b"%PDF").unwrap();
        let disk = SlowDisk::of(&h, &t);
        h.svc
            .respond(&h.pending_request(&t), ApprovalDecision { option_id: "allow".into(), ..Default::default() })
            .await
            .unwrap();
        h.settle().await;
        let (queue, is_ended) = h.events(&t).into_iter().fold((Vec::new(), false), |(queue, is_ended), event| match event {
            ThreadEvent::QueueChanged { items } => (items, is_ended),
            event => (queue, is_ended || matches!(event, ThreadEvent::TurnEnded { .. })),
        });
        assert!(!is_ended && queue.len() == 1, "{text}: the turn waits for the disk");
        let next = if is_stop {
            h.svc.interrupt(&t).await.unwrap();
            "send:queue:next"
        } else {
            let changed = queue.into_iter().map(|m| QueuedMessage { text: "changed".into(), ..m }).collect();
            h.svc.set_queue(&t, changed).await.unwrap();
            "send:queue:changed"
        };
        h.settle().await;
        let calls = h.calls();
        assert!(calls.iter().any(|call| call == next) && !calls.contains(&"interrupt".to_string()), "{text}: {calls:?}");
        drop(disk);
    }
}
