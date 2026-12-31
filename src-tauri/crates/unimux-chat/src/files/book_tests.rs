use std::path::Path;
use std::sync::atomic::AtomicUsize;

use serde_json::json;

use super::*;
use crate::event::FileChangeKind;
use crate::files::{FileFolder, FolderEdit, folders};
use crate::media::{NewMedia, Roots};
use crate::store::test_support;

struct Rig {
    _dir: tempfile::TempDir,
    dirs: ChatDirs,
    project: PathBuf,
    media: Arc<MediaStore>,
    book: Arc<FileBook>,
    threads: HashMap<ThreadId, ChatThread>,
}

fn rig() -> Rig {
    let dir = tempfile::tempdir().unwrap();
    let project = dir.path().join("project");
    std::fs::create_dir(&project).unwrap();
    let project = std::fs::canonicalize(project).unwrap();
    let dirs = ChatDirs::in_data_dir(dir.path());
    let media = Arc::new(MediaStore::new(&dirs));
    Rig { _dir: dir, project, book: FileBook::new(&dirs, media.clone()), media, dirs, threads: HashMap::new() }
}

fn place(project: &Path) -> MediaPlace {
    MediaPlace { base: project.to_path_buf(), roots: Roots::new([project.to_path_buf()]) }
}

impl Rig {
    fn thread(&mut self, title: &str, agent: &str) -> ThreadId {
        let id = ThreadId::new();
        let mut thread = test_support::thread(&id.0);
        (thread.title, thread.agent_ref) = (title.into(), agent.into());
        self.threads.insert(id.clone(), thread);
        id
    }

    fn add(&self, thread: &ThreadId, name: &str, content: &str, origin: MediaOrigin) -> ChatMedia {
        self.media.add_bytes(&thread.into(), content.as_bytes(), NewMedia::new(name, origin)).unwrap()
    }

    fn make(&self, thread: &ThreadId, name: &str, at: i64) -> PathBuf {
        let path = self.project.join(name);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, "x").unwrap();
        let change = Change { path: name.into(), old_path: None, kind: FileChangeKind::Add, at };
        self.book.note_made(thread, &place(&self.project), &[change]);
        path
    }

    fn list(&self, query: &FileQuery) -> FilePage {
        self.book.list(&self.threads, query, &|_| (place(&self.project), Some(self.project.clone())))
    }

    fn all(&self) -> Vec<AgentFile> {
        self.list(&FileQuery { all: true, ..FileQuery::default() }).files
    }

    fn names(&self, query: FileQuery) -> Vec<String> {
        let mut names: Vec<String> = self.list(&query).files.into_iter().map(|f| f.name).collect();
        names.sort();
        names
    }

    fn folder(&self, name: &str, parent: Option<&FileFolder>) -> Result<FileFolder, String> {
        let edit = FolderEdit { id: None, name: name.into(), parent_id: parent.map(|p| p.id.clone()) };
        self.book.save_folder(edit).map_err(|e| e.key.unwrap())
    }

    fn index(&self, thread: &ThreadId) -> PathBuf {
        self.dirs.media_dir().join(&thread.0).join("index.json")
    }
}

fn asks(change: impl FnOnce(&mut FileQuery)) -> FileQuery {
    let mut query = FileQuery::default();
    change(&mut query);
    query
}

#[test]
fn the_files_of_all_chats_are_found_by_agent_origin_and_words() {
    let mut rig = rig();
    let [a, b] = [rig.thread("Oferta dla Łodzi", "anna"), rig.thread("Porządki", "bot")];
    rig.add(&a, "Zdjęcie.txt", "1", MediaOrigin::User);
    rig.add(&a, "wynik.txt", "2", MediaOrigin::HandedOver);
    rig.add(&a, "ekran.txt", "3", MediaOrigin::Viewed);
    rig.add(&b, "lista.txt", "4", MediaOrigin::User);
    rig.make(&b, "docs/raport.md", 5);
    rig.make(&b, "src/main.rs", 6);

    let page = rig.list(&FileQuery::default());
    // What a tool looked at and code are only counted.
    assert_eq!((page.total, page.hidden, page.cursor), (4, 2, None));
    assert_eq!(rig.names(asks(|q| q.all = true)).len(), 6);
    assert_eq!(rig.names(asks(|q| q.agent_ref = Some("anna".into()))), ["Zdjęcie.txt", "wynik.txt"]);
    assert_eq!(rig.names(asks(|q| q.from = Some(vec![FileFrom::Project]))), ["raport.md"]);
    assert_eq!(rig.names(asks(|q| q.from = Some(vec![FileFrom::Tool]))), ["ekran.txt"]);
    // By its name, its path and the title of its chat, without case and accents; every word counts.
    for (text, found) in [
        ("zdjecie", vec!["Zdjęcie.txt"]),
        ("DOCS", vec!["raport.md"]),
        ("lodzi wynik", vec!["wynik.txt"]),
        ("lodzi raport", vec![]),
        ("  ", vec!["Zdjęcie.txt", "lista.txt", "raport.md", "wynik.txt"]),
    ] {
        assert_eq!(rig.names(asks(|q| q.text = Some(text.into()))), found, "{text}");
    }
    assert_eq!(rig.names(asks(|q| q.since = Some(7))), ["Zdjęcie.txt", "lista.txt", "wynik.txt"]);
    // A chat that is deleted takes its files along.
    rig.threads.remove(&a);
    assert_eq!(rig.names(FileQuery::default()), ["lista.txt", "raport.md"]);
    let counts = rig.book.folders(&rig.threads, false);
    assert_eq!((counts.total, counts.loose, counts.agents), (2, 2, [("bot".to_string(), 2)].into()));
    assert_eq!(rig.book.folders(&rig.threads, true).total, 3);
}

#[test]
fn a_list_of_1_3_0_has_the_time_of_its_copies_and_a_damaged_one_empties_no_other() {
    let mut rig = rig();
    let [old, broken, good] = ["a", "b", "c"].map(|title| rig.thread(title, "x"));
    for (thread, name) in [(&old, "old.txt"), (&broken, "broken.txt"), (&good, "good.txt")] {
        rig.add(thread, name, name, MediaOrigin::User);
    }
    let mut index: serde_json::Value = serde_json::from_slice(&std::fs::read(rig.index(&old)).unwrap()).unwrap();
    for entry in index["items"].as_object_mut().unwrap().values_mut() {
        assert!(entry.as_object_mut().unwrap().remove("at").is_some());
    }
    std::fs::write(rig.index(&old), index.to_string()).unwrap();
    std::fs::write(rig.index(&broken), "{ \"a").unwrap();
    let names = rig.names(FileQuery::default());
    assert!(names.contains(&"old.txt".into()) && names.contains(&"good.txt".into()), "{names:?}");
    let file = rig.all().into_iter().find(|f| f.name == "old.txt").unwrap();
    assert!((crate::media::now_ms() - file.at).abs() < 60_000, "{}", file.at);
}

#[test]
fn pages_follow_each_other_by_time_and_by_name_while_files_come() {
    let mut rig = rig();
    let t = rig.thread("a", "x");
    let folder = rig.dirs.media_dir().join(&t.0);
    std::fs::create_dir_all(&folder).unwrap();
    let files: Vec<_> = (0..450).map(|i| json!({ "path": rig.project.join(format!("f{i:03}.md")), "at": i / 7 })).collect();
    std::fs::write(folder.join("made.json"), json!({ "version": 1, "files": files }).to_string()).unwrap();
    for by_name in [false, true] {
        let (mut seen, mut cursor, mut pages) = (Vec::new(), None, 0);
        loop {
            let page = rig.list(&asks(|q| (q.by_name, q.cursor) = (by_name, cursor.clone())));
            assert!(page.files.len() <= PAGE_FILES);
            seen.extend(page.files);
            pages += 1;
            if pages == 1 {
                // It would push a page that counts by numbers.
                rig.add(&t, "a.txt", &by_name.to_string(), MediaOrigin::User);
            }
            cursor = page.cursor;
            if cursor.is_none() {
                break;
            }
        }
        let made: Vec<_> = seen.iter().filter(|f| f.from == FileFrom::Project).collect();
        assert_eq!((pages, made.len()), (3, 450), "{by_name}");
        assert_eq!(made.iter().map(|f| &f.id).collect::<HashSet<_>>().len(), 450);
        let is_sorted = if by_name { made.is_sorted_by_key(|f| &f.name) } else { made.is_sorted_by_key(|f| -f.at) };
        assert!(is_sorted);
    }
    assert_eq!(rig.list(&asks(|q| q.cursor = Some("nonsense".into()))).files.len(), PAGE_FILES);
}

#[test]
fn what_came_twice_is_one_row_and_so_is_a_file_of_the_project_with_its_copy() {
    let mut rig = rig();
    let t = rig.thread("a", "x");
    rig.add(&t, "plan.txt", "same", MediaOrigin::Viewed);
    rig.add(&t, "plan.txt", "same", MediaOrigin::User);
    let [row] = &rig.all()[..] else { panic!("{:?}", rig.all()) };
    assert_eq!(row.from, FileFrom::User);

    let path = rig.make(&t, "wynik.md", 5);
    let file = crate::media::open_resolved(&path).unwrap();
    rig.media.add_file(&(&t).into(), file, NewMedia::new("wynik.md", MediaOrigin::HandedOver)).unwrap();
    let rows = rig.all();
    let row = rows.iter().find(|f| f.name == "wynik.md").unwrap();
    assert_eq!((rows.len(), row.from, row.is_gone), (2, FileFrom::Project, false));
    // The file is gone, and the chat still has its copy.
    std::fs::remove_file(&path).unwrap();
    let rows = rig.all();
    let row = rows.iter().find(|f| f.name == "wynik.md").unwrap();
    assert_eq!((row.from, row.is_gone), (FileFrom::Agent, false));
}

#[test]
fn a_smaller_copy_for_the_agent_is_no_file_of_its_own() {
    let media = |id: &str, w, h, size| ChatMedia {
        id: MediaId(id.into()),
        kind: MediaKind::Image,
        name: "a.png".into(),
        mime: "image/png".into(),
        size,
        width: Some(w),
        height: Some(h),
        sha256: id.into(),
        origin: MediaOrigin::User,
        source_path: None,
        frames: None,
        src: None,
        from_internet: false,
    };
    let listed = |media| Listed { media, at: Some(1), is_there: true, removed: None };
    let rows = join(vec![listed(media("a", 4000, 3000, 900)), listed(media("b", 1568, 1176, 90))], Vec::new());
    assert_eq!(rows.iter().map(|r| r.id.as_str()).collect::<Vec<_>>(), ["a"]);
    // Another picture with the same name is one.
    let rows = join(vec![listed(media("a", 4000, 3000, 900)), listed(media("b", 1000, 1000, 90))], Vec::new());
    assert_eq!(rows.len(), 2);
}

#[test]
fn a_file_of_a_project_that_is_moved_says_it_is_gone() {
    let mut rig = rig();
    let t = rig.thread("a", "x");
    let path = rig.make(&t, "raport.md", 5);
    let [row] = &rig.all()[..] else { panic!() };
    assert_eq!((row.is_gone, row.size, row.path.as_deref()), (false, 1, path.to_str().map(|p| p.trim_start_matches(r"\\?\"))));
    std::fs::remove_file(&path).unwrap();
    let [row] = &rig.all()[..] else { panic!() };
    assert_eq!((row.is_gone, row.size), (true, 0));
    assert!(row.path.is_some(), "it says where it was");
}

#[test]
fn folders_keep_their_rules() {
    let rig = rig();
    let a = rig.folder("  Raporty\n", None).unwrap();
    assert_eq!(a.name, "Raporty");
    assert_eq!(rig.folder(" ", None), Err(folders::NO_NAME.into()));
    assert_eq!(rig.folder("raporty", None), Err(folders::SAME_NAME.into()));
    let b = rig.folder("Raporty", Some(&a)).unwrap();
    let c = rig.folder("2026", Some(&b)).unwrap();
    assert_eq!(rig.folder("maj", Some(&c)), Err(folders::TOO_DEEP.into()));
    let put = |folder: &FileFolder, parent: Option<&FileFolder>| {
        let parent_id = parent.map(|p| p.id.clone());
        rig.book
            .save_folder(FolderEdit { id: Some(folder.id.clone()), name: folder.name.clone(), parent_id })
            .map_err(|e| e.key.unwrap())
    };
    // Into itself or below, or so that what is in it lies too deep.
    let d = rig.folder("Inne", None).unwrap();
    for (folder, parent) in [(&d, &d), (&a, &c), (&a, &d)] {
        assert_eq!(put(folder, Some(parent)), Err(folders::TOO_DEEP.into()));
    }
    assert_eq!(put(&b, None), Err(folders::SAME_NAME.into()));
    assert_eq!(put(&b, Some(&d)).unwrap().parent_id, Some(d.id.clone()));
    for i in 4..crate::files::MAX_FOLDERS {
        rig.folder(&format!("f{i}"), None).unwrap();
    }
    assert_eq!(rig.folder("one more", None), Err(folders::TOO_MANY.into()));
    // They are there after a restart.
    let again = FileBook::new(&rig.dirs, rig.media.clone());
    assert_eq!(again.filed().folders.len(), crate::files::MAX_FOLDERS);
}

#[test]
fn a_file_in_a_folder_is_counted_there_and_never_swept() {
    let mut rig = rig();
    let t = rig.thread("a", "x");
    let [kept, loose] = ["1", "2"].map(|text| rig.add(&t, "ekran.txt", text, MediaOrigin::Viewed));
    let id = |media: &ChatMedia| format!("{t}/{}", media.id.0);
    let [top, inner] = [rig.folder("Raporty", None).unwrap(), rig.folder("Inne", None).unwrap()];
    let inner =
        rig.book.save_folder(FolderEdit { id: Some(inner.id), name: "Inne".into(), parent_id: Some(top.id.clone()) }).unwrap();
    rig.book.place(&[id(&kept)], Some(&inner.id), |_| true).unwrap();
    let row = rig.list(&asks(|q| q.folder_id = Some(inner.id.clone()))).files;
    // It is in the list now, though a tool showed it.
    assert_eq!((row.len(), rig.list(&FileQuery::default()).hidden), (1, 1));
    assert_eq!(rig.book.folders(&rig.threads, false).counts, [(inner.id.clone(), 1)].into());

    let sweep = || rig.media.drop_automatic_for_test(&t);
    sweep();
    let is_there = |media: &ChatMedia| rig.media.get(&(&t).into(), &media.id).unwrap().path.is_some();
    assert_eq!((is_there(&kept), is_there(&loose)), (true, false));
    // Out of its folder, also as the folder above goes, it is as any other.
    rig.book.remove_folder(&top.id).unwrap();
    assert!(rig.book.filed().placed.is_empty() && rig.book.filed().folders.is_empty());
    sweep();
    assert!(!is_there(&kept));
    let gone = rig.all();
    assert!(gone.iter().all(|f| f.is_gone && f.was_swept), "{gone:?}");
}

#[test]
fn a_move_that_names_nothing_is_refused_and_what_is_left_of_a_deleted_chat_goes() {
    let mut rig = rig();
    let [t, dead] = [rig.thread("a", "x"), ThreadId::new()];
    let media = rig.add(&t, "a.txt", "1", MediaOrigin::User);
    let folder = rig.folder("Raporty", None).unwrap();
    rig.book.edit_for_test(|file| {
        file.placed.insert(format!("{dead}/m"), folder.id.clone());
        file.hidden.push(format!("{dead}/n"));
    });
    let ids = [format!("{t}/{}", media.id.0)];
    let key = |done: Result<(), crate::adapter::ChatError>| done.map_err(|e| e.key.unwrap());
    assert_eq!(key(rig.book.place(&ids, Some("nothing"), |_| true)), Err(folders::NO_FOLDER_THERE.into()));
    assert_eq!(key(rig.book.place(&[format!("{t}/x")], None, |_| true)), Err(folders::FILE_GONE.into()));
    assert_eq!(key(rig.book.place(&["../x".into()], None, |_| true)), Err(folders::FILE_GONE.into()));
    rig.book.place(&ids, Some(&folder.id), |thread| *thread == t).unwrap();
    let filed = rig.book.filed();
    assert_eq!((filed.placed.len(), filed.hidden.len()), (1, 0));
    rig.book.place(&ids, None, |_| true).unwrap();
    assert!(rig.book.filed().placed.is_empty());
}

#[test]
fn taking_a_file_off_the_list_deletes_our_copy_and_never_a_file_of_the_project() {
    let mut rig = rig();
    let t = rig.thread("a", "x");
    let source = rig.project.join("umowa.txt");
    std::fs::write(&source, "umowa").unwrap();
    let file = crate::media::open_resolved(&source).unwrap();
    let new = NewMedia::new("umowa.txt", MediaOrigin::User);
    let media = rig.media.add_file(&(&t).into(), file, new).unwrap();
    let copy = rig.media.get(&(&t).into(), &media.id).unwrap().path.unwrap();
    let made = rig.make(&t, "raport.md", 5);
    let ids: Vec<String> = rig.all().into_iter().map(|f| f.id).collect();
    assert_eq!(ids.len(), 2);
    rig.book.forget(&ids).unwrap();
    assert_eq!(rig.all(), []);
    assert!(!copy.exists() && source.exists() && made.exists());
    assert_eq!(rig.media.get(&(&t).into(), &media.id).unwrap().removed, Some(Removal::User));
    // The agent makes it once more: it is new.
    rig.make(&t, "raport.md", 9);
    assert_eq!(rig.names(FileQuery::default()), ["raport.md"]);
}

#[test]
fn the_page_hears_once_and_again_after_it_asked() {
    let mut rig = rig();
    let t = rig.thread("a", "x");
    let heard = Arc::new(AtomicUsize::new(0));
    let count = heard.clone();
    rig.book.on_changed(Arc::new(move || {
        count.fetch_add(1, Ordering::Relaxed);
    }));
    rig.add(&t, "a.txt", "1", MediaOrigin::User);
    assert_eq!(heard.load(Ordering::Relaxed), 0, "nobody looks");
    rig.all();
    rig.add(&t, "b.txt", "2", MediaOrigin::User);
    rig.add(&t, "c.txt", "3", MediaOrigin::User);
    assert_eq!(heard.load(Ordering::Relaxed), 1);
    assert_eq!(rig.all().len(), 3);
    rig.make(&t, "d.md", 1);
    assert_eq!(heard.load(Ordering::Relaxed), 2);
}

/// `cargo test -p unimux-chat --release -- --ignored first_page --nocapture`
#[test]
#[ignore = "measures the disk"]
fn first_page_of_300_chats_with_20000_files() {
    let mut rig = rig();
    for chat in 0..300 {
        let t = rig.thread(&format!("Czat {chat}"), &format!("agent{}", chat % 12));
        let first = rig.add(&t, "a.txt", "content", MediaOrigin::User);
        let folder = rig.dirs.media_dir().join(&t.0);
        let index = std::fs::read_to_string(rig.index(&t)).unwrap();
        let mut index: serde_json::Value = serde_json::from_str(&index).unwrap();
        let entries = &mut index["items"];
        let sample = entries[&first.id.0].clone();
        for n in 0..66 {
            let (id, sha) = (MediaId::new(), made::hash_of(&format!("{chat}/{n}")).repeat(2));
            let mut entry = sample.clone();
            entry["media"]["id"] = json!(id);
            entry["media"]["sha256"] = json!(sha);
            entry["media"]["name"] = json!(format!("raport {n}.txt"));
            entry["file"] = json!(format!("{sha}.txt"));
            std::fs::write(folder.join(format!("{sha}.txt")), "content").unwrap();
            entries[&id.0] = entry;
        }
        std::fs::write(rig.index(&t), index.to_string()).unwrap();
    }
    let book = FileBook::new(&rig.dirs, rig.media.clone());
    let place = |_: &ChatThread| (place(&rig.project), None);
    for (what, query) in
        [("first", FileQuery::default()), ("again", FileQuery::default()), ("search", asks(|q| q.text = Some("raport 6".into())))]
    {
        let start = std::time::Instant::now();
        let page = book.list(&rig.threads, &query, &place);
        println!("{what}: {:?}, {} of {}", start.elapsed(), page.files.len(), page.total);
        assert!(page.total > 100);
    }
}
