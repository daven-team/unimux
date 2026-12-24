use std::path::PathBuf;

use serde_json::Value;
use tokio::sync::mpsc;

use super::*;
use crate::event::{ItemBody, MediaKind, ThreadEvent, TurnStatus};
use crate::ids::ThreadId;
use crate::media::Roots;
use crate::media::header::tests::png_of as png_with;
use crate::store::ChatDirs;
use crate::testing::{Harness, ScriptStep, agent_message_local, command_completed_local, harness, input};
use crate::{AdapterCaps, SendMode};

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
        let (tx, rx) = mpsc::unbounded_channel();
        copy_pictures(&self.store, &self.owner, &self.place, &picture_spans(text), &tx);
        drop(tx);
        all(rx)
    }

    fn files(&self, text: &str, since: SystemTime, shown: &HashSet<String>) -> Vec<String> {
        let (tx, rx) = mpsc::unbounded_channel();
        copy_new_files(&self.store, &self.owner, &self.place, &named_files(text), since, shown, &tx);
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
    let (hour, none) = (Duration::from_secs(3600), HashSet::new());
    assert_eq!(r.files(text, SystemTime::now(), &none), ["1.pdf", "2.docx", "3.csv"]);
    assert_eq!(r.files(text, SystemTime::now() + hour, &none), [""; 0]);
    let shown = HashSet::from([shown_path(&std::fs::canonicalize(r.place.base.join("1.pdf")).unwrap())]);
    assert_eq!(r.files(text, SystemTime::now(), &shown), ["2.docx", "3.csv", "4.zip"]);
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

#[tokio::test]
async fn a_slow_copy_comes_after_the_message_and_the_message_once() {
    let (project, h) = on_disk();
    std::fs::write(project.join("a.png"), png_of(4, 3)).unwrap();
    h.factory
        .push_turn(vec![ScriptStep::Emit(agent_message_local("m", "![a](a.png)")), ScriptStep::EndTurn(TurnStatus::Completed)]);
    let t = h.started_thread().await;
    let (media, owner) = (h.svc.media(), MediaOwner::from(&t.id));
    let (is_held, wait_for_hold) = std::sync::mpsc::channel();
    let (release, until_released) = std::sync::mpsc::channel::<()>();
    let hold = move || {
        is_held.send(()).unwrap();
        until_released.recv().unwrap();
    };
    let holder = std::thread::spawn(move || media.hold_for_test(&owner, hold));
    wait_for_hold.recv().unwrap();
    h.svc.send(&t.id, input("draw"), SendMode::Queue).await.unwrap();
    wait_for_end(&h, &t.id, 2).await;
    assert_eq!(shown(&h, &t.id), rows(&[("![a](a.png)", &[]), ("end", &[])]));
    release.send(()).unwrap();
    holder.join().unwrap();
    wait_for_end(&h, &t.id, 3).await;
    assert_eq!(shown(&h, &t.id), rows(&[("![a](a.png)", &[]), ("end", &[]), ("media", &["a.png"])]));
}
