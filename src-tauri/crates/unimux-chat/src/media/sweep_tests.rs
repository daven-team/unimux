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
    let limits = Limits { automatic, automatic_spare: 0, chats, disk_free: 100, spare: 0, free_on: plenty };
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
        let media = Some(media.clone());
        let attachments =
            vec![Attachment { kind: AttachmentKind::Image, path: "a".into(), mime: None, media, small: None, copy: None }];
        let message =
            QueuedMessage { id: "q".into(), text: "later".into(), attachments, created_at: 1, unseen: Vec::new(), parked: false };
        SavedQueue { items: vec![WaitingMessage { message, origin: None, is_alone: false, agreed: None }] }
            .save(&self.dirs, thread)
            .unwrap();
    }
}

/// A message that the user takes out of the queue.
#[test]
fn what_only_the_queue_showed_goes_with_its_message() {
    let rig = rig();
    let t = rig.thread();
    let [gone, shown, waits] = [(); 3].map(|()| rig.add(&t, 100, MediaOrigin::User));
    // The same screenshot, in two messages.
    let same = content(100);
    let [one, other] =
        [(); 2].map(|()| rig.store.add_bytes(&(&t).into(), &same, NewMedia::new("a.txt", MediaOrigin::User)).unwrap());
    // The log has every change of the queue too.
    rig.queue(&t, &gone);
    let items = SavedQueue::load(&rig.dirs, &t).unwrap().items.into_iter().map(|m| m.message).collect();
    let mut log = EventLog::open(&rig.dirs, &t);
    log.append(1, &ThreadEvent::QueueChanged { items });
    log.flush().unwrap();
    rig.log(&t, &[&shown, &other]);
    rig.queue(&t, &waits);
    let ids = [&gone, &shown, &waits, &one].map(|m| m.id.clone());
    let path = rig.path(&t, &gone).unwrap();
    rig.store.drop_unsent(&t, &ids).unwrap();
    assert!(!path.exists());
    assert_eq!([&shown, &waits, &other].map(|m| rig.state(&t, m)), [THERE; 3]);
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

/// Not every new picture searches the chat and tells the windows once it is full.
#[test]
fn a_full_chat_makes_room_for_several_pictures_at_once() {
    let mut rig = rig();
    rig.store.limits.automatic_spare = 300;
    let t = rig.thread();
    let old = [9, 8, 7, 6, 5, 4, 3, 2, 1, 0].map(|days| rig.add_old(&t, 100, MediaOrigin::Viewed, days));
    let told = Arc::new(Mutex::new(0));
    let hears = told.clone();
    rig.store.on_removed(Arc::new(move |_| *hears.lock() += 1));
    for _ in 0..4 {
        rig.add(&t, 100, MediaOrigin::Viewed);
    }
    assert_eq!(*told.lock(), 1);
    assert_eq!(old.iter().filter(|m| rig.state(&t, m) == FOR_SPACE).count(), 4);
    // What all chats take is known without another count.
    assert_eq!((*rig.store.total.lock(), rig.store.count().unwrap()), (Some(1000), 1000));
}

/// Another program holds the oldest picture.
#[cfg(windows)]
#[test]
fn a_picture_that_cannot_go_stops_no_new_one() {
    let hold = |path: PathBuf| {
        use std::os::windows::fs::OpenOptionsExt;
        std::fs::OpenOptions::new().read(true).share_mode(1).open(path).unwrap()
    };
    let mut rig = rig();
    let t = rig.thread();
    let [stuck, next] = [9, 8].map(|days| rig.add_old(&t, 400, MediaOrigin::Viewed, days));
    let held = hold(rig.path(&t, &stuck).unwrap());
    let first = rig.add(&t, 400, MediaOrigin::Viewed);
    assert_eq!([&stuck, &next, &first].map(|m| rig.state(&t, m)), [THERE; 3], "the next one tries again");
    rig.store.limits.automatic_spare = 100;
    let second = rig.add(&t, 400, MediaOrigin::Viewed);
    assert_eq!([&stuck, &next, &second].map(|m| rig.state(&t, m)), [THERE, FOR_SPACE, THERE]);
    // The limit of all chats counts what really went, and the user hears that not all did.
    rig.store.limits.chats = 1300;
    rig.store.limits.spare = 300;
    rig.add(&t, 400, MediaOrigin::User);
    assert_eq!([&stuck, &first].map(|m| rig.state(&t, m)), [THERE, FOR_SPACE]);
    assert!(matches!(rig.store.clear(Some(&t)), Err(MediaError::Io(_))));
    assert_eq!([&stuck, &second].map(|m| rig.state(&t, m)), [THERE, BY_USER]);
    drop(held);
    assert_eq!(rig.store.clear(Some(&t)).unwrap(), 400);
}

/// Other chats write their lists while somebody counts: the names of the moment of such a write come and go.
#[test]
fn counting_does_not_fail_while_another_chat_writes() {
    let rig = rig();
    let t = rig.thread();
    rig.add(&t, 10, MediaOrigin::User);
    let folder = rig.folder(&t);
    let is_done = std::sync::atomic::AtomicBool::new(false);
    std::thread::scope(|scope| {
        scope.spawn(|| {
            while !is_done.load(Ordering::Relaxed) {
                for name in ["index.json.1.tmp".to_string(), format!("{}.png", "c".repeat(64))] {
                    std::fs::write(folder.join(&name), "").unwrap();
                    let _ = retry_transient(|| remove_if_there(&folder.join(&name)));
                }
            }
        });
        let counts: Vec<_> = (0..300).map(|_| (rig.store.count(), rig.store.usage(None))).collect();
        is_done.store(true, Ordering::Relaxed);
        for (count, usage) in counts {
            assert_eq!((count.unwrap(), usage.unwrap().bytes), (10, 10));
        }
    });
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
    /// A disk with room for 110 bytes of pictures.
    fn small(media: &Path) -> Option<u64> {
        let used: u64 = folders_in(media).unwrap().iter().map(|thread| size_of(&media.join(thread)).unwrap()).sum();
        Some(110 - used)
    }
    let mut rig = rig();
    let t = rig.thread();
    let seen = rig.add(&t, 50, MediaOrigin::Viewed);
    rig.store.limits.free_on = small;
    rig.add(&t, 20, MediaOrigin::User);
    assert_eq!(rig.state(&t, &seen), FOR_SPACE, "50 bytes were enough");
    assert!(matches!(rig.try_add(&t, 10, MediaOrigin::User), Err(MediaError::DiskFull)));
    rig.store.limits.free_on = |_| None;
    rig.add(&t, 10, MediaOrigin::User);
}

/// A snapshot of the system may hold what was deleted: then the pictures would go one after the other for nothing.
#[test]
fn a_disk_that_gains_nothing_takes_no_second_picture() {
    let mut rig = rig();
    let t = rig.thread();
    let [first, second] = [2, 1].map(|days| rig.add_old(&t, 50, MediaOrigin::Viewed, days));
    rig.store.limits.free_on = |_| Some(60);
    for _ in 0..2 {
        assert!(matches!(rig.try_add(&t, 10, MediaOrigin::User), Err(MediaError::DiskFull)));
        assert_eq!([&first, &second].map(|m| rig.state(&t, m)), [FOR_SPACE, THERE]);
    }
    rig.store.sweep();
    assert_eq!(rig.state(&t, &second), THERE);
    rig.store.limits.free_on = plenty;
    rig.add(&t, 10, MediaOrigin::User);
    // The disk had space again, so the next time it is full a picture goes once more.
    rig.store.limits.free_on = |_| Some(60);
    assert!(matches!(rig.try_add(&t, 10, MediaOrigin::User), Err(MediaError::DiskFull)));
    assert_eq!(rig.state(&t, &second), FOR_SPACE);
}

/// Another program writes while the pictures go: less is gained than went, but it is enough.
#[test]
fn a_disk_that_has_enough_space_again_takes_the_new_file() {
    thread_local!(static ASKED: std::cell::Cell<usize> = const { std::cell::Cell::new(0) });
    let mut rig = rig();
    let t = rig.thread();
    rig.add(&t, 90, MediaOrigin::Viewed);
    rig.store.limits.free_on = |_| Some(if ASKED.replace(ASKED.get() + 1) == 0 { 90 } else { 100 });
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
    assert_eq!(bytes(None), MediaUsage { bytes: 330, waiting_bytes: 50, lost_bytes: 0 });
    assert_eq!((bytes(Some(&one)).bytes, bytes(Some(&ThreadId::new())).bytes), (100, 0));

    assert_eq!(rig.store.clear(Some(&one)).unwrap(), 100);
    assert_eq!((rig.state(&one, &a), rig.state(&two, &b)), (BY_USER, THERE));
    assert_eq!((rig.store.clear(Some(&one)).unwrap(), bytes(None).bytes), (0, 230));
    // What nobody sent yet is no picture of a chat, and a message that waits needs its own.
    assert_eq!(rig.store.clear(None).unwrap(), 230);
    assert_eq!((rig.state(&two, &b), rig.state(&two, &waiting)), (BY_USER, THERE));
    assert_eq!(bytes(None), MediaUsage { bytes: 0, waiting_bytes: 50, lost_bytes: 0 });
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

/// The way of every picture the user sends.
#[test]
fn a_deleted_picture_that_is_sent_again_is_there_again() {
    let rig = rig();
    let t = rig.thread();
    let (bytes, new) = (content(100), || NewMedia::new("a", MediaOrigin::User));
    let old = rig.store.add_bytes(&(&t).into(), &bytes, new()).unwrap();
    rig.store.clear(Some(&t)).unwrap();
    let told = Arc::new(Mutex::new(Vec::new()));
    let hears = told.clone();
    rig.store.on_removed(Arc::new(move |thread| hears.lock().push(thread.clone())));
    let draft = MediaId::new().0;
    let sent = rig.store.add_bytes(&MediaOwner::Draft(draft.clone()), &bytes, new()).unwrap();
    let send = || rig.store.copy_draft(&draft, std::slice::from_ref(&sent.id), &t).unwrap();
    send();
    assert_eq!(*told.lock(), std::slice::from_ref(&t));
    assert_eq!((rig.state(&t, &old), rig.state(&t, &sent)), (THERE, THERE));
    assert!(!std::fs::read_to_string(rig.folder(&t).join(INDEX)).unwrap().contains("removed"));
    send();
    assert_eq!(told.lock().len(), 1, "nothing changed");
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
        assert_eq!(unsure.usage(None).unwrap(), MediaUsage { bytes: 0, waiting_bytes: 0, lost_bytes: 50 });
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
    next.keep_drafts(Vec::new());
    next.sweep();
    assert_eq!([0, 1, 2].map(|i: usize| folder(&drafts[i]).exists()), [true, false, true]);
}

/// The text of a composer is saved in the window, with the names of its drafts.
#[test]
fn a_draft_that_a_window_saved_stays_although_nobody_opened_it() {
    let rig = rig();
    let [saved, left] = [(); 2].map(|()| {
        let draft = MediaId::new().0;
        rig.store.add_bytes(&MediaOwner::Draft(draft.clone()), b"x", NewMedia::new("a", MediaOrigin::User)).unwrap();
        set_age(&rig.dirs.media_dir().join(DRAFTS).join(&draft), 30);
        draft
    });
    let next = store(&rig.dirs, &rig.threads, 1000, 10_000);
    let there = || [&saved, &left].map(|draft| rig.dirs.media_dir().join(DRAFTS).join(draft).exists());
    next.sweep();
    assert_eq!(there(), [true, true], "no window has said yet what it saved");
    next.keep_drafts(vec![saved.clone()]);
    next.sweep();
    assert_eq!(there(), [true, false]);
}

/// What each track of the pictures writes is counted: of a tool, handed over, made by the provider, in an answer and in a draft.
#[test]
fn every_kind_of_copy_counts_and_none_goes_while_the_list_of_threads_is_damaged() {
    let rig = rig_with(1000, 60);
    let t = rig.thread();
    let kinds = [MediaOrigin::ToolResult, MediaOrigin::HandedOver, MediaOrigin::Generated, MediaOrigin::Answer];
    let all = [4, 3, 2, 1].map(|days| rig.add_old(&t, 10, kinds[4 - days as usize], days));
    let draft = MediaOwner::Draft(MediaId::new().0);
    rig.store.add_bytes(&draft, &content(10), NewMedia::new("a", MediaOrigin::User)).unwrap();
    assert_eq!(rig.store.count().unwrap(), 50);

    let there = |store: &MediaStore| all.each_ref().map(|m| store.get(&(&t).into(), &m.id).unwrap().path.is_some());
    let add = |store: &MediaStore| store.add_bytes(&(&t).into(), &content(20), NewMedia::new("b", MediaOrigin::HandedOver));
    let elsewhere = ChatDirs { root: rig.dirs.root.join("damaged") };
    std::fs::create_dir_all(&elsewhere.root).unwrap();
    std::fs::write(elsewhere.threads_json(), "\0\0").unwrap();
    let damaged = store(&rig.dirs, &ThreadIndex::load(&elsewhere), 1000, 60);
    assert!(matches!(add(&damaged), Err(MediaError::NoRoom)));
    damaged.sweep();
    assert_eq!(there(&damaged), [true; 4]);
    // With a list that can be read, what came by itself makes room for the file that is handed over.
    add(&rig.store).unwrap();
    assert_eq!(there(&rig.store), [false, true, true, true], "the oldest that came by itself was enough");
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
