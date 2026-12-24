use super::super::header::tests::{gif_of, jpeg_of, png_of};
use super::super::{Roots, resolve_local, set_age};
use super::*;
use crate::adapter::{Attachment, AttachmentKind};
use crate::event::ItemBody;
use crate::ids::{ItemId, TurnId};
use crate::store::EventLog;

struct Rig {
    dir: tempfile::TempDir,
    store: MediaStore,
    thread: ThreadId,
    owner: MediaOwner,
    place: MediaPlace,
}

fn rig() -> Rig {
    let dir = tempfile::tempdir().unwrap();
    let project = dir.path().join("project");
    std::fs::create_dir(&project).unwrap();
    let thread = ThreadId::new();
    Rig {
        store: MediaStore::new(&ChatDirs::in_data_dir(&dir.path().join("data"))),
        owner: MediaOwner::from(&thread),
        thread,
        place: MediaPlace { roots: Roots::new([project.clone()]), base: project },
        dir,
    }
}

impl Rig {
    fn write(&self, name: &str, bytes: &[u8]) -> PathBuf {
        let path = self.place.base.join(name);
        std::fs::write(&path, bytes).unwrap();
        path
    }

    fn open(&self, name: &str) -> OpenedFile {
        let Resolved::Inside(real) = resolve_local(name, &self.place.base, &self.place.roots) else { panic!("{name}") };
        open_resolved(&real).unwrap()
    }

    fn add(&self, name: &str) -> Result<ChatMedia, MediaError> {
        self.store.add_file(&self.owner, self.open(name), NewMedia::new(name, MediaOrigin::HandedOver))
    }

    fn add_bytes(&self, bytes: &[u8]) -> ChatMedia {
        self.store.add_bytes(&self.owner, bytes, NewMedia::new("x.png", MediaOrigin::ToolResult)).unwrap()
    }

    fn folder(&self) -> PathBuf {
        self.store.folder(&self.owner).unwrap()
    }

    fn names(&self) -> Vec<String> {
        let mut names: Vec<_> =
            std::fs::read_dir(self.folder()).unwrap().map(|e| e.unwrap().file_name().into_string().unwrap()).collect();
        names.sort();
        names
    }
}

#[test]
fn a_file_is_copied_with_what_its_bytes_say() {
    let rig = rig();
    let png = png_of(640, 480, 8, &[]);
    let path = rig.write("shot.png", &png);
    let media = rig.add("shot.png").unwrap();
    assert_eq!((media.name.as_str(), media.mime.as_str(), media.size), ("shot.png", "image/png", png.len() as u64));
    assert_eq!((media.width, media.height, media.frames, media.kind), (Some(640), Some(480), None, MediaKind::Image));
    assert_eq!(media.source_path, Some(shown_path(&std::fs::canonicalize(&path).unwrap())));
    assert_eq!((media.src.as_deref(), media.from_internet), (None, false));
    // The original goes, the picture stays.
    std::fs::remove_file(&path).unwrap();
    assert_eq!(rig.store.read_picture(&rig.owner, &media.id), Some((media.clone(), png)));

    // No name makes a program a picture, and no name hides a picture.
    rig.write("evil.png", b"MZ\x90\0program");
    let program = rig.add("evil.png").unwrap();
    assert_eq!((program.kind, program.mime.as_str(), program.width), (MediaKind::File, "application/octet-stream", None));
    assert_eq!(rig.store.read_picture(&rig.owner, &program.id), None);
    rig.write("note.txt", &gif_of(3, 2, 4));
    let moving = rig.add("note.txt").unwrap();
    assert_eq!((moving.mime.as_str(), moving.frames, moving.kind), ("image/gif", Some(4), MediaKind::Image));
    rig.write("drawing.svg", b"<svg xmlns='http://www.w3.org/2000/svg'/>");
    assert_eq!(rig.add("drawing.svg").unwrap().kind, MediaKind::File);
    let text = NewMedia::picture("a.png", MediaOrigin::User);
    assert!(matches!(rig.store.add_bytes(&rig.owner, b"text", text), Err(MediaError::NotAPicture)));
}

/// Without an end the WebView draws nothing of a large one, and says nothing.
#[test]
fn the_page_gets_a_jpeg_that_ends() {
    let rig = rig();
    let whole = jpeg_of(8, 6, None);
    for (cut, end) in [(0, &[][..]), (1, &[0xff, 0xd9]), (2, &[0xff, 0xd9])] {
        let kept = &whole[..whole.len() - cut];
        let media = rig.add_bytes(kept);
        // The copy, its size and what is saved from it stay as they came.
        assert_eq!((media.mime.as_str(), media.size), ("image/jpeg", kept.len() as u64));
        assert_eq!(std::fs::read(rig.store.get(&rig.owner, &media.id).unwrap().path.unwrap()).unwrap(), kept);
        assert_eq!(rig.store.read_picture(&rig.owner, &media.id), Some((media, [kept, end].concat())), "{cut}");
    }
    let half = &png_of(8, 6, 8, &[])[..40];
    let media = rig.add_bytes(half);
    assert_eq!(rig.store.read_picture(&rig.owner, &media.id).unwrap().1, half);
}

#[test]
fn a_picture_that_would_take_the_memory_is_a_file() {
    let rig = rig();
    let kind = |bytes: &[u8]| rig.add_bytes(bytes).kind;
    assert_eq!(kind(&png_of(7000, 7000, 1, &[])), MediaKind::Image);
    assert_eq!(kind(&png_of(8000, 8000, 1, &[])), MediaKind::File);
    assert_eq!(kind(&png_of(u32::MAX, u32::MAX, 1, &[])), MediaKind::File);
    assert_eq!(kind(&gif_of(1000, 1000, 400)), MediaKind::Image);
    assert_eq!(kind(&gif_of(1000, 1000, 600)), MediaKind::File);
}

#[test]
fn what_is_too_large_or_changes_while_it_is_read_is_refused() {
    let rig = rig();
    let large = rig.write("large.bin", b"");
    let file = std::fs::OpenOptions::new().write(true).open(&large).unwrap();
    file.set_len(FILE_BYTES + 1).unwrap();
    assert!(matches!(rig.add("large.bin"), Err(MediaError::FileTooLarge)));
    // It says it is small, and does not end.
    let endless = |new| rig.store.take_in(&rig.owner, &mut io::repeat(7), &new).err();
    assert!(matches!(endless(NewMedia::new("a", MediaOrigin::User)), Some(MediaError::FileTooLarge)));
    let endless_png = png_of(3, 2, 8, &[]);
    let mut endless_png = (&endless_png[..]).chain(io::repeat(0));
    let new = NewMedia::picture("a.png", MediaOrigin::User);
    assert!(matches!(rig.store.take_in(&rig.owner, &mut endless_png, &new).err(), Some(MediaError::PictureTooLarge)));

    // One that grew since it was opened is copied whole.
    let growing = rig.write("growing.txt", b"one");
    let opened = rig.open("growing.txt");
    std::fs::OpenOptions::new().append(true).open(&growing).unwrap().write_all(b" and more").unwrap();
    let whole = rig.store.add_file(&rig.owner, opened, NewMedia::new("g", MediaOrigin::User)).unwrap();
    assert_eq!(whole.size, 12);
    rig.store.remove(&rig.owner, &whole.id).unwrap();

    let opened = rig.open("growing.txt");
    std::fs::rename(&growing, rig.place.base.join("moved.txt")).unwrap();
    std::fs::write(&growing, "other").unwrap();
    let swapped = rig.store.add_file(&rig.owner, opened, NewMedia::new("g", MediaOrigin::User));
    assert!(matches!(swapped, Err(MediaError::Refused(RefuseReason::Changed))), "{swapped:?}");
    assert_eq!(rig.names(), [INDEX], "nothing half read stays");
}

#[test]
fn the_same_content_is_kept_once_and_goes_with_its_last_id() {
    let rig = rig();
    let png = png_of(3, 2, 8, &[]);
    let (one, two) = (rig.add_bytes(&png), rig.add_bytes(&png));
    assert_ne!(one.id, two.id);
    assert_eq!(rig.names(), [format!("{}.png", one.sha256), INDEX.to_string()]);
    assert!(rig.store.remove(&rig.owner, &one.id).unwrap());
    assert!(!rig.store.remove(&rig.owner, &one.id).unwrap());
    assert!(rig.store.read_picture(&rig.owner, &two.id).is_some());
    assert!(rig.store.remove(&rig.owner, &two.id).unwrap());
    assert_eq!(rig.names(), [INDEX]);
    rig.add_bytes(&png);
    rig.store.remove_all(&rig.owner).unwrap();
    assert!(!rig.folder().exists());
    rig.store.remove_all(&rig.owner).unwrap();
}

#[test]
fn two_copies_at_once_keep_both_entries() {
    let rig = rig();
    let made: Vec<ChatMedia> = std::thread::scope(|scope| {
        let add = |i: u8| {
            scope.spawn({
                let rig = &rig;
                move || rig.add_bytes(&png_of(3, 2, i % 3, &[]))
            })
        };
        (0..12).map(add).collect::<Vec<_>>().into_iter().map(|t| t.join().unwrap()).collect()
    });
    let again = MediaStore::new(&rig.store.dirs);
    for media in made {
        assert_eq!(again.get(&rig.owner, &media.id).unwrap().media, media);
        assert!(again.read_picture(&rig.owner, &media.id).is_some());
    }
}

#[test]
fn a_lost_index_comes_back_from_the_log() {
    let rig = rig();
    let png = png_of(3, 2, 8, &[]);
    let in_result = rig.add_bytes(&png);
    let of_user = rig.store.add_bytes(&rig.owner, &gif_of(3, 2, 1), NewMedia::new("u.gif", MediaOrigin::User)).unwrap();
    let mut log = EventLog::open(&rig.store.dirs, &rig.thread);
    let attachment = Attachment {
        kind: AttachmentKind::Image,
        path: "u.gif".into(),
        mime: None,
        media: Some(of_user.clone()),
        small: None,
        copy: None,
    };
    log.append(1, &ThreadEvent::UserMessage { item_id: ItemId("u".into()), text: "hi".into(), attachments: vec![attachment] });
    let turn_id = TurnId::of(&rig.thread, 1);
    let body = ItemBody::Media { items: vec![in_result.clone()], caption: None };
    let item = crate::event::ChatItem { id: ItemId("m".into()), turn_id, started_at: 1, ended_at: Some(1), body };
    log.append(2, &ThreadEvent::ItemCompleted { item });
    log.flush().unwrap();
    for damage in ["{ not json", "[]", ""] {
        std::fs::write(rig.folder().join(INDEX), damage).unwrap();
        // A new entry first: it must not hide the others.
        let new = rig.add_bytes(&png);
        for media in [&in_result, &of_user, &new] {
            assert_eq!(&rig.store.read_picture(&rig.owner, &media.id).unwrap().0, media, "{damage:?}");
        }
    }
    assert_eq!(rig.store.get(&rig.owner, &MediaId::new()), None);
}

#[test]
fn a_changed_index_leads_to_no_other_file() {
    let rig = rig();
    let media = rig.add_bytes(&png_of(3, 2, 8, &[]));
    let index = rig.folder().join(INDEX);
    let secret = rig.write("secret.png", &png_of(1, 1, 8, &[]));
    let text = std::fs::read_to_string(&index).unwrap();
    for file in ["../../../../project/secret.png".to_string(), secret.to_string_lossy().replace('\\', "/")] {
        std::fs::write(&index, text.replace(&format!("{}.png", media.sha256), &file)).unwrap();
        assert_eq!(rig.store.get(&rig.owner, &media.id), None, "{file}");
    }
    // An entry of a later version stays where it is.
    let later = text.replacen("\"items\":{", "\"items\":{\"later\":{\"file\":1},", 1);
    std::fs::write(&index, later).unwrap();
    rig.add_bytes(&png_of(3, 2, 8, &[]));
    assert!(std::fs::read_to_string(&index).unwrap().contains("\"later\":{\"file\":1}"));
}

#[test]
fn only_uuids_own_files() {
    let rig = rig();
    let owners = [
        MediaOwner::Thread(ThreadId("../x".into())),
        MediaOwner::Thread(ThreadId("drafts".into())),
        MediaOwner::Draft(String::new()),
        MediaOwner::Draft(rig.thread.0.to_uppercase()),
    ];
    for owner in owners {
        let added = rig.store.add_bytes(&owner, b"x", NewMedia::new("x", MediaOrigin::User));
        assert!(matches!(added, Err(MediaError::UnknownOwner)), "{owner:?}");
        assert_eq!(rig.store.get(&owner, &MediaId::new()), None);
        assert!(rig.store.remove_all(&owner).is_err());
    }
    // A thread and a draft with the same id share nothing.
    let media = rig.add_bytes(b"x");
    assert_eq!(rig.store.get(&MediaOwner::Draft(rig.thread.0.clone()), &media.id), None);
    assert_eq!(json!(rig.owner), json!({ "thread": rig.thread }));
    assert_eq!(json!(MediaOwner::Draft("d".into())), json!({ "draft": "d" }));
}

#[test]
fn a_draft_has_a_limit_of_its_own() {
    let rig = rig();
    let draft = MediaOwner::Draft(MediaId::new().0);
    let add = |bytes: &[u8]| rig.store.add_bytes(&draft, bytes, NewMedia::picture("p.png", MediaOrigin::User));
    add(&png_of(3, 2, 8, &[])).unwrap();
    // A large one of before, without its content.
    let folder = rig.store.folder(&draft).unwrap();
    File::create(folder.join(format!("{}.png", "a".repeat(64)))).unwrap().set_len(DRAFT_BYTES).unwrap();
    assert!(matches!(add(&png_of(4, 2, 8, &[])), Err(MediaError::DraftFull)));
    // What is there already takes no more room.
    add(&png_of(3, 2, 8, &[])).unwrap();
}

#[test]
fn the_original_is_opened_while_it_is_the_same_and_a_copy_afterwards() {
    let rig = rig();
    let path = rig.write("report.txt", b"numbers");
    let media = rig.add("report.txt").unwrap();
    let target = || rig.store.open_target(&rig.owner, &media.id, &rig.place).unwrap();
    let original = shown_path(&std::fs::canonicalize(&path).unwrap());
    assert_eq!(target(), OpenTarget { path: original, is_copy: false });
    // The same length, other content.
    std::fs::write(&path, b"NUMBERS").unwrap();
    let copy = target();
    assert!(copy.is_copy && copy.path.ends_with("report.txt"), "{copy:?}");
    assert_eq!(std::fs::read(&copy.path).unwrap(), b"numbers");
    std::fs::remove_file(&path).unwrap();
    assert!(target().is_copy);
    let saved = rig.dir.path().join("saved.txt");
    std::fs::write(&saved, "something longer").unwrap();
    rig.store.save_as(&rig.owner, &media.id, &saved).unwrap();
    assert_eq!(std::fs::read(&saved).unwrap(), b"numbers");

    std::fs::remove_file(rig.folder().join(format!("{}.txt", media.sha256))).unwrap();
    assert!(matches!(rig.store.open_target(&rig.owner, &media.id, &rig.place), Err(MediaError::Gone)));
    assert!(matches!(rig.store.save_as(&rig.owner, &media.id, &saved), Err(MediaError::Gone)));
    assert_eq!(std::fs::read(&saved).unwrap(), b"numbers", "the file of before stays");
}

#[cfg(any(windows, target_os = "macos"))]
#[test]
fn a_downloaded_file_stays_marked_in_every_copy() {
    let rig = rig();
    let path = rig.write("offer.docx", b"document");
    let download =
        if cfg!(windows) { "[ZoneTransfer]\r\nZoneId=3\r\nHostUrl=https://x.example/\r\n" } else { "0083;5f;Browser;" };
    mark::write(&path, Some(download)).unwrap();
    let media = rig.add("offer.docx").unwrap();
    assert!(media.from_internet);
    std::fs::remove_file(&path).unwrap();
    let copy = rig.store.open_target(&rig.owner, &media.id, &rig.place).unwrap();
    assert_eq!(mark::read(Path::new(&copy.path)).as_deref(), Some(download));
    let saved = rig.dir.path().join("saved.docx");
    rig.store.save_as(&rig.owner, &media.id, &saved).unwrap();
    assert_eq!(mark::read(&saved).as_deref(), Some(download));
    // A file of the user's own gets none.
    rig.write("own.docx", b"own");
    let own = rig.add("own.docx").unwrap();
    rig.store.save_as(&rig.owner, &own.id, &rig.dir.path().join("own2.docx")).unwrap();
    assert_eq!(mark::read(&rig.dir.path().join("own2.docx")), None);
}

#[cfg(unix)]
#[test]
fn only_the_user_reads_the_copies() {
    use std::os::unix::fs::PermissionsExt;
    let rig = rig();
    let media = rig.add_bytes(b"x");
    let mode = |path: &Path| std::fs::metadata(path).unwrap().permissions().mode() & 0o777;
    let stored = rig.store.get(&rig.owner, &media.id).unwrap();
    assert_eq!((mode(&rig.folder()), mode(&stored.path.unwrap()), mode(&rig.folder().join(INDEX))), (0o700, 0o600, 0o600));
}

/// A refused message can be sent again: nothing leaves the draft before it is removed.
#[test]
fn a_draft_is_copied_into_the_thread_and_stays_whole() {
    let rig = rig();
    let id = MediaId::new().0;
    let draft = MediaOwner::Draft(id.clone());
    let add = |bytes: &[u8]| rig.store.add_bytes(&draft, bytes, NewMedia::picture("p.png", MediaOrigin::User)).unwrap();
    let (one, two, unsent) = (add(&png_of(3, 2, 8, &[])), add(&png_of(4, 2, 8, &[])), add(&png_of(5, 2, 8, &[])));
    let ids = [one.id.clone(), two.id.clone()];
    let sent = [one.clone(), two.clone()];
    let copy = |ids: &[MediaId]| rig.store.copy_draft(&id, ids, &rig.thread);

    // An id that nobody has: no message without one of its pictures, and none that is there half.
    assert!(matches!(copy(&[one.id.clone(), MediaId::new()]), Err(MediaError::Gone)));
    assert_eq!(rig.store.get(&rig.owner, &one.id), None);
    // The second one cannot be copied.
    let copy_of_two = rig.store.get(&draft, &two.id).unwrap().path.unwrap();
    std::fs::remove_file(&copy_of_two).unwrap();
    assert!(matches!(copy(&ids), Err(MediaError::Gone)));
    assert_eq!(rig.names(), Vec::<String>::new());
    std::fs::write(&copy_of_two, png_of(4, 2, 8, &[])).unwrap();

    // Refused and sent again, with and without its copies in the thread.
    for _ in 0..2 {
        assert_eq!(copy(&ids).unwrap(), sent);
        assert_eq!(copy(&ids).unwrap(), sent);
        rig.store.remove_all(&rig.owner).unwrap();
        for media in [&one, &two, &unsent] {
            assert!(rig.store.read_picture(&draft, &media.id).is_some());
        }
    }
    assert_eq!(copy(&ids).unwrap(), sent);
    rig.store.remove_all(&draft).unwrap();
    assert_eq!(copy(&ids).unwrap(), sent, "the thread has them");
    assert!(matches!(copy(&[unsent.id]), Err(MediaError::Gone)));
    for media in &sent {
        assert_eq!(&rig.store.read_picture(&rig.owner, &media.id).unwrap().0, media);
    }
}

#[test]
fn a_disk_without_marks_gets_the_file_all_the_same() {
    let rig = rig();
    let mut media = rig.add_bytes(b"document");
    // As if it had come from the internet.
    media.from_internet = true;
    let mut index = rig.store.load(&rig.owner, &rig.folder()).unwrap();
    index[&media.id.0]["media"] = json!(media);
    save(&rig.folder(), &index).unwrap();
    let saved = rig.dir.path().join("saved.docx");
    std::fs::write(&saved, "before").unwrap();
    let save = |write_mark: MarkWriter| rig.store.save_with(&rig.owner, &media.id, &saved, write_mark);

    // Any other error keeps the rule: no copy without its mark.
    assert!(matches!(save(|_, _| Err(io::ErrorKind::PermissionDenied.into())), Err(MediaError::Io(_))));
    assert_eq!(std::fs::read(&saved).unwrap(), b"before");
    #[cfg(windows)]
    save(|_, _| Err(io::Error::from_raw_os_error(123))).unwrap();
    #[cfg(unix)]
    save(|_, _| Err(io::Error::from_raw_os_error(libc::ENOTSUP))).unwrap();
    assert_eq!(std::fs::read(&saved).unwrap(), b"document");
    let mut left: Vec<_> = std::fs::read_dir(rig.dir.path()).unwrap().map(|e| e.unwrap().file_name()).collect();
    left.sort();
    assert_eq!(left, ["data", "project", "saved.docx"]);
}

#[test]
fn an_opened_copy_is_swept_but_never_the_work_of_the_user() {
    let rig = rig();
    let path = rig.write("offer.docx", b"document");
    let media = rig.add("offer.docx").unwrap();
    std::fs::remove_file(&path).unwrap();
    let open = || rig.store.open_target(&rig.owner, &media.id, &rig.place).unwrap().path;
    let (seen, beside, over) = (open(), open(), open());
    assert!(std::fs::OpenOptions::new().write(true).open(&seen).is_err(), "a program asks where to save");
    std::fs::write(Path::new(&beside).with_file_name("offer 2.docx"), "work").unwrap();
    set_read_only(Path::new(&over), false).unwrap();
    std::fs::write(&over, "work").unwrap();
    [&seen, &beside, &over].into_iter().for_each(|copy| set_age(Path::new(copy).parent().unwrap(), 8));
    let fresh = open();
    let is_there = |copy: &str| Path::new(copy).exists();
    assert_eq!([&seen, &beside, &over, &fresh].map(|copy| is_there(copy)), [false, true, true, true]);
    assert!(!Path::new(&seen).parent().unwrap().exists());
}

/// The original is as good as the copy that unimux took away, as long as it is the same.
#[test]
fn a_removed_file_opens_its_original() {
    let rig = rig();
    let path = rig.write("report.txt", b"numbers");
    let media = rig.add("report.txt").unwrap();
    rig.store.clear(Some(&rig.thread)).unwrap();
    let target = || rig.store.open_target(&rig.owner, &media.id, &rig.place);
    let original = shown_path(&std::fs::canonicalize(&path).unwrap());
    assert_eq!(target().unwrap(), OpenTarget { path: original, is_copy: false });
    std::fs::write(&path, b"NUMBERS").unwrap();
    assert!(matches!(target(), Err(MediaError::Removed(Removal::User))));
    assert!(!rig.store.dirs.media_open_dir().exists());
}

/// Only a file that lost its original has something to tell the user.
#[test]
fn what_never_was_a_file_opens_without_a_word_about_its_original() {
    let rig = rig();
    let pasted = rig.add_bytes(&png_of(3, 2, 8, &[]));
    let target = rig.store.open_target(&rig.owner, &pasted.id, &rig.place).unwrap();
    assert!(!target.is_copy && std::fs::read(&target.path).unwrap() == png_of(3, 2, 8, &[]), "{target:?}");
}

#[test]
fn what_a_killed_run_left_half_written_goes() {
    let rig = rig();
    let temp = rig.store.dirs.media_dir().join(TEMP);
    std::fs::create_dir_all(&temp).unwrap();
    std::fs::write(temp.join(MediaId::new().0), "half of a file").unwrap();
    rig.add_bytes(b"x");
    assert_eq!(std::fs::read_dir(&temp).unwrap().count(), 0);
    // Those of this run are left alone.
    let mine = rig.store.new_temp().unwrap();
    rig.add_bytes(b"y");
    assert!(mine.path.exists());
}
