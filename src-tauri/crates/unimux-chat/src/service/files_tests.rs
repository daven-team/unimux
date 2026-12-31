use std::path::Path;

use super::*;
use crate::event::{FileChangeEntry, FileChangeKind, FileStats, ItemBody, MediaOrigin, TurnStatus};
use crate::files::{AgentFile, FileFrom};
use crate::media::header::tests::png_of;
use crate::media::{NewMedia, Original};
use crate::testing::{Harness, ScriptStep, completed_local, harness, input};
use crate::{AdapterCaps, SendMode};

fn makes(names: &[&str]) -> Vec<ScriptStep> {
    let change = |name: &&str| FileChangeEntry {
        path: name.to_string(),
        kind: FileChangeKind::Add,
        old_path: None,
        unified_diff: String::new(),
        stats: FileStats::default(),
        truncated: false,
    };
    let body = ItemBody::FileChange { changes: names.iter().map(change).collect() };
    vec![ScriptStep::Emit(completed_local("f", body)), ScriptStep::EndTurn(TurnStatus::Completed)]
}

/// A thread whose agent made these files of the project.
async fn made(files: &[(&str, &[u8])]) -> (Harness, ThreadId) {
    let h = harness(AdapterCaps::default());
    let project = h.dir.path().join("p1");
    std::fs::create_dir_all(&project).unwrap();
    for (name, bytes) in files {
        std::fs::write(project.join(name), bytes).unwrap();
    }
    h.factory.push_turn(makes(&files.iter().map(|(name, _)| *name).collect::<Vec<_>>()));
    let thread = h.started_thread().await.id;
    h.svc.send(&thread, input("make it"), SendMode::Queue).await.unwrap();
    let note = h.dir.path().join("chat/media").join(&thread.0).join("made.json");
    h.until(|_| note.exists()).await;
    (h, thread)
}

async fn all(h: &Harness) -> Vec<AgentFile> {
    h.svc.agent_files(FileQuery { all: true, by_name: true, ..FileQuery::default() }).await.files
}

#[tokio::test]
async fn a_file_that_an_agent_makes_is_in_the_list_after_its_turn() {
    let png = png_of(3, 2, 8, &[]);
    let files: [(&str, &[u8]); 4] = [
        ("logo.png", &png),
        ("page.svg", b"<svg onload=\"alert(1)\"/>"),
        ("raport.md", "# Zażółć".as_bytes()),
        ("wynik.pdf", b"%PDF-1.7\0"),
    ];
    let (h, thread) = made(&files).await;
    let list = all(&h).await;
    assert_eq!(list.iter().map(|f| f.name.as_str()).collect::<Vec<_>>(), files.map(|(name, _)| name));
    assert!(list.iter().all(|f| f.from == FileFrom::Project && f.thread_id == thread && !f.is_gone && f.size > 0), "{list:?}");

    let mut seen = Vec::new();
    for file in &list {
        let preview = h.svc.preview_file(&file.id).await.unwrap();
        assert!(preview.changed_at.is_some());
        seen.push((preview.kind, preview.mime, preview.text));
    }
    let [logo, page, report, pdf] = &seen[..] else { panic!() };
    assert_eq!((logo.0, logo.1), (PreviewKind::Image, Some("image/png")));
    // Never as a picture: it is a page that can run something.
    assert_eq!((page.0, page.2.as_deref()), (PreviewKind::Text, Some("<svg onload=\"alert(1)\"/>")));
    assert_eq!(report.2.as_deref(), Some("# Zażółć"));
    assert_eq!((pdf.0, &pdf.2), (PreviewKind::None, &None));

    let target = h.svc.file_target(&list[2].id).unwrap();
    assert!(!target.is_copy && Path::new(&target.path).ends_with("raport.md"));
    std::fs::remove_file(h.dir.path().join("p1/raport.md")).unwrap();
    assert_eq!(h.svc.preview_file(&list[2].id).await.unwrap().kind, PreviewKind::Gone);
    assert!(matches!(h.svc.file_target(&list[2].id), Err(Some(MediaError::Gone))));
}

#[tokio::test]
async fn a_long_text_is_cut_and_a_copy_tells_of_its_original() {
    let long = "a\n".repeat(TEXT_BYTES as usize);
    let (h, thread) = made(&[("long.txt", long.as_bytes())]).await;
    let [file] = &all(&h).await[..] else { panic!() };
    let preview = h.svc.preview_file(&file.id).await.unwrap();
    assert_eq!((preview.is_cut, preview.size, preview.text.unwrap().len() as u64), (true, long.len() as u64, TEXT_BYTES));

    let source = h.dir.path().join("p1/umowa.txt");
    std::fs::write(&source, "one").unwrap();
    let file = open_resolved(&std::fs::canonicalize(&source).unwrap()).unwrap();
    let media = h.svc.media().add_file(&(&thread).into(), file, NewMedia::new("umowa.txt", MediaOrigin::User)).unwrap();
    let id = format!("{thread}/{}", media.id.0);
    std::fs::write(&source, "two").unwrap();
    let preview = h.svc.preview_file(&id).await.unwrap();
    assert_eq!((preview.text.as_deref(), preview.original), (Some("one"), Some(Original::Changed)));
    h.svc.forget_files(std::slice::from_ref(&id)).await.unwrap();
    assert_eq!(h.svc.preview_file(&id).await.unwrap().kind, PreviewKind::Gone);
    assert!(source.exists());
}

#[tokio::test]
async fn an_id_that_leads_nowhere_is_refused() {
    let (h, thread) = made(&[("a.md", b"x")]).await;
    let other = ThreadId::new();
    let hash = made::hash_of(r"C:\Windows\win.ini");
    for id in [
        "",
        "x",
        "../a.md",
        &format!("{thread}/made/{hash}"),
        &format!("{thread}/../x"),
        &format!("{other}/made/{hash}"),
        &format!("{thread}/C:\\Windows\\win.ini"),
    ] {
        let is_shown = h.svc.preview_file(id).await.is_ok_and(|p| p.kind != PreviewKind::Gone);
        assert!(!is_shown && h.svc.file_target(id).is_err(), "{id}");
    }
}
