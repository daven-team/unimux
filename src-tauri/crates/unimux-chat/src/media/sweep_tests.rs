use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};

use parking_lot::Mutex;

use super::super::{NewMedia, set_age};
use super::*;
use crate::adapter::{Attachment, AttachmentKind};
use crate::event::{ChatItem, ChatMedia, ItemBody, QueuedMessage, ThreadEvent};
use crate::ids::{ItemId, TurnId};
use crate::store::queue::{SavedQueue, WaitingMessage};
use crate::store::{ChatDirs, EventLog, test_support};

struct Rig {
    _dir: tempfile::TempDir,
    dirs: ChatDirs,
    threads: ThreadIndex,
    store: MediaStore,
}

fn plenty(_: &Path) -> Option<u64> {
    Some(u64::MAX)
}

/// The store of a run: `automatic` and `chats` bytes are the limits.
fn store(dirs: &ChatDirs, threads: &ThreadIndex, automatic: u64, chats: u64) -> MediaStore {
    let limits = Limits { automatic, chats, disk_free: 100, spare: 0, free_on: plenty };
    let mut store = MediaStore::new(dirs).with_threads(threads.clone());
    store.limits = limits;
    store
}

fn rig_with(automatic: u64, chats: u64) -> Rig {
    let dir = tempfile::tempdir().unwrap();
    let dirs = ChatDirs::in_data_dir(dir.path());
    let threads = ThreadIndex::load(&dirs);
    Rig { store: store(&dirs, &threads, automatic, chats), _dir: dir, dirs, threads }
}

fn rig() -> Rig {
    rig_with(1000, 10_000)
}

/// Files of exactly this size, each with content of its own.
fn content(size: usize) -> Vec<u8> {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let mut bytes = format!("{:08}", NEXT.fetch_add(1, Ordering::Relaxed)).into_bytes();
    bytes.resize(size, b'.');
    bytes
}

impl Rig {
    fn thread(&self) -> ThreadId {
        let id = ThreadId::new();
        self.threads.upsert(test_support::thread(&id.0));
        id
    }

    fn try_add(&self, thread: &ThreadId, size: usize, origin: MediaOrigin) -> Result<ChatMedia, MediaError> {
        self.store.add_bytes(&thread.into(), &content(size), NewMedia::new("a.txt", origin))
    }

    fn add(&self, thread: &ThreadId, size: usize, origin: MediaOrigin) -> ChatMedia {
        self.try_add(thread, size, origin).unwrap()
    }

    /// One that was shown `days` ago.
    fn add_old(&self, thread: &ThreadId, size: usize, origin: MediaOrigin, days: u64) -> ChatMedia {
        let media = self.add(thread, size, origin);
        set_age(&self.path(thread, &media).unwrap(), days);
        media
    }

    fn folder(&self, thread: &ThreadId) -> PathBuf {
        self.dirs.media_dir().join(&thread.0)
    }

    fn path(&self, thread: &ThreadId, media: &ChatMedia) -> Option<PathBuf> {
        self.store.get(&thread.into(), &media.id).unwrap().path
    }

    /// Whether the copy is there, and why not.
    fn state(&self, thread: &ThreadId, media: &ChatMedia) -> (bool, Option<Removal>) {
        let stored = self.store.get(&thread.into(), &media.id).unwrap();
        (stored.path.is_some(), stored.removed)
    }

    fn log(&self, thread: &ThreadId, shown: &[&ChatMedia]) {
        let mut log = EventLog::open(&self.dirs, thread);
        for media in shown {
            let body = ItemBody::Media { items: vec![(*media).clone()], caption: None };
            let turn_id = TurnId::of(thread, 1);
            let item = ChatItem { id: ItemId(media.id.0.clone()), turn_id, started_at: 1, ended_at: Some(1), body };
            log.append(1, &ThreadEvent::ItemCompleted { item });
        }
        log.flush().unwrap();
    }

    fn queue(&self, thread: &ThreadId, media: &ChatMedia) {
        let attachments =
            vec![Attachment { kind: AttachmentKind::Image, path: "a".into(), mime: None, media: Some(media.clone()) }];
        let message = QueuedMessage { id: "q".into(), text: "later".into(), attachments, created_at: 1 };
        SavedQueue { items: vec![WaitingMessage { message, origin: None }] }.save(&self.dirs, thread).unwrap();
    }
}

const THERE: (bool, Option<Removal>) = (true, None);
const FOR_SPACE: (bool, Option<Removal>) = (false, Some(Removal::Space));
const BY_USER: (bool, Option<Removal>) = (false, Some(Removal::User));

#[test]
fn a_chat_with_too_many_automatic_pictures_loses_the_oldest() {
    let rig = rig();
    let t = rig.thread();
    let chosen = [MediaOrigin::HandedOver, MediaOrigin::Generated, MediaOrigin::User].map(|o| rig.add_old(&t, 900, o, 9));
    let old = rig.add_old(&t, 400, MediaOrigin::Viewed, 3);
    let older = rig.add_old(&t, 400, MediaOrigin::ToolResult, 5);
    let told = Arc::new(Mutex::new(Vec::new()));
    let hears = told.clone();
    rig.store.on_removed(Arc::new(move |thread| hears.lock().push(thread.clone())));
    let new = rig.add(&t, 400, MediaOrigin::Answer);
    assert_eq!([&older, &old, &new].map(|m| rig.state(&t, m)), [FOR_SPACE, THERE, THERE]);
    assert_eq!(chosen.map(|m| rig.state(&t, &m)), [THERE; 3], "what somebody chose stays");
    assert_eq!(*told.lock(), std::slice::from_ref(&t));
    assert_eq!(rig.store.removed(&t).unwrap(), HashMap::from([(older.id.clone(), Removal::Space)]));
    assert!(matches!(rig.store.save_as(&(&t).into(), &older.id, &rig.dirs.root.join("x")), Err(MediaError::Removed(_))));

    // The same content that somebody also chose is not automatic, and one that is shown again is new again.
    let both = content(300);
    let add = |bytes: &[u8], origin| rig.store.add_bytes(&(&t).into(), bytes, NewMedia::new("b", origin)).unwrap();
    let seen = add(&both, MediaOrigin::Viewed);
    add(&both, MediaOrigin::HandedOver);
    set_age(&rig.path(&t, &seen).unwrap(), 30);
    let again = content(500);
    let first = add(&again, MediaOrigin::Viewed);
    set_age(&rig.path(&t, &first).unwrap(), 20);
    add(&again, MediaOrigin::Viewed);
    add(&content(400), MediaOrigin::Viewed);
    assert_eq!([&seen, &first, &new].map(|m| rig.state(&t, m)), [THERE, THERE, FOR_SPACE]);
}

#[test]
fn over_the_limit_of_all_chats_archived_threads_lose_theirs_first() {
    let rig = rig_with(10_000, 2000);
    let (open, archived) = (rig.thread(), rig.thread());
    rig.threads.update(&archived, |t| t.archived = true);
    let kept = rig.add(&archived, 500, MediaOrigin::HandedOver);
    let of_open = rig.add_old(&open, 500, MediaOrigin::Viewed, 9);
    let newer = rig.add_old(&archived, 400, MediaOrigin::Viewed, 1);
    let older = rig.add_old(&archived, 400, MediaOrigin::Viewed, 2);
    rig.add(&open, 500, MediaOrigin::User);
    let state = || [rig.state(&archived, &older), rig.state(&archived, &newer), rig.state(&open, &of_open)];
    assert_eq!(state(), [FOR_SPACE, THERE, THERE]);
    rig.add(&open, 500, MediaOrigin::User);
    assert_eq!(state(), [FOR_SPACE, FOR_SPACE, THERE], "then the other one of the archived thread");
    rig.add(&open, 300, MediaOrigin::User);
    assert_eq!(state(), [FOR_SPACE, FOR_SPACE, FOR_SPACE]);
    // Nothing is left that may go: every kind is refused, and nothing was taken away for it.
    let last = rig.add(&open, 100, MediaOrigin::Viewed);
    for origin in [MediaOrigin::User, MediaOrigin::HandedOver, MediaOrigin::Viewed] {
        assert!(matches!(rig.try_add(&open, 900, origin), Err(MediaError::NoRoom)), "{origin:?}");
    }
    assert_eq!((rig.state(&open, &last), rig.state(&archived, &kept)), (THERE, THERE));
    // Until the user makes room.
    assert!(rig.store.clear(Some(&open)).unwrap() > 900);
    rig.add(&open, 900, MediaOrigin::User);
}

#[test]
fn a_disk_that_is_nearly_full_takes_no_more() {
    let mut rig = rig();
    let t = rig.thread();
    let seen = rig.add(&t, 50, MediaOrigin::Viewed);
    rig.store.limits.free_on = |_| Some(60);
    let refused = rig.try_add(&t, 10, MediaOrigin::User);
    assert_eq!((rig.state(&t, &seen).0, refused.is_ok()), (false, true), "50 bytes were enough");
    assert!(matches!(rig.try_add(&t, 10, MediaOrigin::User), Err(MediaError::DiskFull)));
    rig.store.limits.free_on = |_| None;
    rig.add(&t, 10, MediaOrigin::User);
}

#[test]
fn the_disk_says_how_much_is_free() {
    let dir = tempfile::tempdir().unwrap();
    assert!(free_on(dir.path()).is_some_and(|free| free > 0));
    assert_eq!(free_on(&dir.path().join("none")), None);
}

#[test]
fn the_user_deletes_the_pictures_of_one_chat_or_of_all() {
    let rig = rig();
    let (one, two) = (rig.thread(), rig.thread());
    let (a, b) = (rig.add(&one, 100, MediaOrigin::User), rig.add(&two, 200, MediaOrigin::HandedOver));
    let waiting = rig.add(&two, 50, MediaOrigin::User);
    rig.queue(&two, &waiting);
    let draft = MediaOwner::Draft(MediaId::new().0);
    let pasted = rig.store.add_bytes(&draft, &content(70), NewMedia::new("d", MediaOrigin::User)).unwrap();
    // An old folder that no thread has any more counts too.
    let nobody = ThreadId::new();
    rig.add(&nobody, 30, MediaOrigin::User);
    let bytes = |thread: Option<&ThreadId>| rig.store.usage(thread).unwrap();
    assert_eq!(bytes(None), MediaUsage { bytes: 380, lost_bytes: 0 });
    assert_eq!((bytes(Some(&one)).bytes, bytes(Some(&ThreadId::new())).bytes), (100, 0));

    assert_eq!(rig.store.clear(Some(&one)).unwrap(), 100);
    assert_eq!((rig.state(&one, &a), rig.state(&two, &b)), (BY_USER, THERE));
    assert_eq!((rig.store.clear(Some(&one)).unwrap(), bytes(None).bytes), (0, 280));
    // What nobody sent yet is no picture of a chat, and a message that waits needs its own.
    assert_eq!(rig.store.clear(None).unwrap(), 230);
    assert_eq!((rig.state(&two, &b), rig.state(&two, &waiting)), (BY_USER, THERE));
    assert!(rig.store.get(&draft, &pasted.id).unwrap().path.is_some());
    // The same file again is there again.
    let again = content(100);
    let first = rig.store.add_bytes(&(&one).into(), &again, NewMedia::new("a", MediaOrigin::User)).unwrap();
    rig.store.clear(None).unwrap();
    assert_eq!(rig.state(&one, &first), BY_USER);
    rig.store.add_bytes(&(&one).into(), &again, NewMedia::new("a", MediaOrigin::User)).unwrap();
    assert_eq!(rig.state(&one, &first), THERE);
    assert!(!rig.store.removed(&one).unwrap().contains_key(&first.id));
}

/// The chat can say it also of a picture whose entry the folder had lost.
#[test]
fn a_cleared_chat_with_a_damaged_list_still_says_who_did_it() {
    let rig = rig();
    let t = rig.thread();
    let media = rig.add(&t, 100, MediaOrigin::User);
    rig.log(&t, &[&media]);
    std::fs::write(rig.folder(&t).join(INDEX), "{ not json").unwrap();
    assert_eq!(rig.store.clear(Some(&t)).unwrap(), 100);
    assert_eq!(rig.state(&t, &media), BY_USER);
}

#[test]
fn a_folder_goes_only_when_its_thread_is_surely_gone() {
    let rig = rig();
    let [known, with_log, with_old_log, fresh, gone] = [(); 5].map(|()| ThreadId::new());
    let all = [&known, &with_log, &with_old_log, &fresh, &gone];
    for thread in all {
        rig.add(thread, 10, MediaOrigin::User);
        set_age(&rig.folder(thread), if thread == &fresh { 6 } else { 8 });
    }
    rig.threads.upsert(test_support::thread(&known.0));
    std::fs::create_dir_all(rig.dirs.threads_dir()).unwrap();
    std::fs::write(rig.dirs.log(&with_log), "").unwrap();
    std::fs::write(rig.dirs.old_log(&with_old_log), "").unwrap();
    // A name of its own is no thread.
    let other = rig.dirs.media_dir().join("mine");
    std::fs::create_dir(&other).unwrap();
    set_age(&other, 30);
    let there = || all.map(|thread| rig.folder(thread).exists());

    // An index that was damaged, or one with a thread it cannot read, knows nothing about who is gone.
    for damaged in ["\0\0", r#"{ "version": 1, "threads": [{ "id": "x" }] }"#] {
        let dirs = ChatDirs { root: rig.dirs.root.join("damaged") };
        std::fs::create_dir_all(&dirs.root).unwrap();
        std::fs::write(dirs.threads_json(), damaged).unwrap();
        let threads = ThreadIndex::load(&dirs);
        assert!(!threads.is_sound());
        let unsure = store(&rig.dirs, &threads, 1000, 1);
        unsure.sweep();
        assert_eq!(there(), [true; 5], "{damaged:?}");
        // Nor does the user delete what no list shows.
        assert_eq!(unsure.usage(None).unwrap(), MediaUsage { bytes: 0, lost_bytes: 50 });
        assert_eq!(unsure.clear(None).unwrap(), 0);
    }
    MediaStore::new(&rig.dirs).sweep();
    assert_eq!(there(), [true; 5], "nor does a store without the threads");

    rig.store.sweep();
    assert_eq!(there(), [true, true, true, true, false]);
    assert!(other.exists());
}

#[test]
fn a_draft_stays_a_week_and_while_somebody_writes() {
    let rig = rig();
    let drafts = [(); 3].map(|()| MediaId::new().0);
    let folder = |draft: &String| rig.dirs.media_dir().join(DRAFTS).join(draft);
    let mut ids = Vec::new();
    for (draft, days) in drafts.iter().zip([6, 8, 8]) {
        let own = MediaOwner::Draft(draft.clone());
        ids.push(rig.store.add_bytes(&own, b"x", NewMedia::new("a", MediaOrigin::User)).unwrap().id);
        set_age(&folder(draft), days);
    }
    rig.store.sweep();
    assert!(drafts.iter().all(|draft| folder(draft).exists()), "all of this run");
    // The next run: the last one is open in a window again.
    let next = store(&rig.dirs, &rig.threads, 1000, 10_000);
    assert!(next.get(&MediaOwner::Draft(drafts[2].clone()), &ids[2]).is_some());
    next.sweep();
    assert_eq!([0, 1, 2].map(|i: usize| folder(&drafts[i]).exists()), [true, false, true]);
}

#[test]
fn a_log_that_dropped_its_oldest_part_takes_only_old_unshown_files_along() {
    let rig = rig();
    let t = rig.thread();
    let old = |days| rig.add_old(&t, 20, MediaOrigin::HandedOver, days);
    let [dropped, fresh, in_log, in_old_log, in_queue, in_draft] = [9, 6, 9, 9, 9, 9].map(old);
    let all = [&dropped, &fresh, &in_log, &in_old_log, &in_queue, &in_draft];
    rig.log(&t, &[&in_old_log]);
    rig.queue(&t, &in_queue);
    let draft = rig.dirs.media_dir().join(DRAFTS).join(MediaId::new().0);
    std::fs::create_dir_all(&draft).unwrap();
    std::fs::write(draft.join(INDEX), format!("{{\"of a later version\":\"{}\"}}", in_draft.sha256)).unwrap();
    let there = || all.map(|media| rig.folder(&t).join(format!("{}.txt", media.sha256)).exists());
    // The log is whole so far, so nobody has to read it.
    rig.store.sweep();
    assert_eq!(there(), [true; 6]);

    std::fs::rename(rig.dirs.log(&t), rig.dirs.old_log(&t)).unwrap();
    // A line this build cannot read shows it as well.
    std::fs::write(rig.dirs.log(&t), format!("{{\"later\":{{\"sha\":\"{}\"}}}}\n", in_log.sha256)).unwrap();
    rig.store.sweep();
    assert_eq!(there(), [false, true, true, true, true, true]);
    assert_eq!(rig.store.get(&(&t).into(), &dropped.id), None);

    // A log nobody can read hides what it shows.
    set_age(&rig.path(&t, &fresh).unwrap(), 9);
    std::fs::remove_file(rig.dirs.log(&t)).unwrap();
    std::fs::create_dir(rig.dirs.log(&t)).unwrap();
    rig.store.sweep();
    assert_eq!(there(), [false, true, true, true, true, true]);
}

#[test]
fn a_link_is_never_followed() {
    let rig = rig_with(1000, 1);
    let outside = rig.dirs.root.parent().unwrap().join("outside");
    std::fs::create_dir(&outside).unwrap();
    let mine = outside.join(format!("{}.txt", "a".repeat(64)));
    std::fs::write(&mine, "mine").unwrap();
    set_age(&outside, 30);
    set_age(&mine, 30);
    let link = |at: &Path| {
        std::fs::create_dir_all(at.parent().unwrap()).unwrap();
        #[cfg(windows)]
        junction::create(&outside, at).unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(&outside, at).unwrap();
    };
    let (gone, known) = (ThreadId::new(), rig.thread());
    link(&rig.folder(&gone));
    link(&rig.dirs.media_dir().join(DRAFTS).join(MediaId::new().0));
    // One inside the old folder of a thread that is gone.
    let inside = rig.folder(&ThreadId::new());
    link(&inside.join(format!("{}.txt", "b".repeat(64))));
    set_age(&inside, 30);
    // And one in the place of the folder of a thread.
    link(&rig.folder(&known));
    rig.store.sweep();
    assert_eq!(rig.store.clear(None).unwrap(), 0);
    assert_eq!(rig.store.clear(Some(&known)).unwrap(), 0);
    assert_eq!(rig.store.usage(None).unwrap(), MediaUsage::default());
    assert!(mine.exists());
}

/// What an earlier build wrote has no reason in it, and that build keeps what it does not know.
#[test]
fn an_entry_without_a_reason_is_read_as_before() {
    let rig = rig();
    let t = rig.thread();
    let media = rig.add(&t, 10, MediaOrigin::User);
    let text = std::fs::read_to_string(rig.folder(&t).join(INDEX)).unwrap();
    assert!(!text.contains("removed"), "{text}");
    std::fs::remove_file(rig.path(&t, &media).unwrap()).unwrap();
    assert_eq!(rig.state(&t, &media), (false, None));
}
