//! The list of the page Files: what the media store and the notes of [`super::made`] have of every chat, held in memory from the
//! first time somebody asks. Before that it costs nothing. A chat whose files changed is read again with the next question, and
//! whoever shows the list hears once that it is not the newest any more.
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use parking_lot::Mutex;
use unimux_agents::conv::text::{Needle, fold_str};

use super::made::{self, Change, Made};
use super::{AgentFile, FileFrom, FilePage, FileQuery, FilesFile, FolderList, NO_FOLDER, PAGE_FILES};
use crate::event::{ChatMedia, MediaKind, MediaOrigin};
use crate::ids::{MediaId, ThreadId};
use crate::media::{Listed, MediaError, MediaPlace, MediaStore, Removal, mime_of_name};
use crate::store::ChatDirs;
use crate::thread::ChatThread;

pub(crate) type FilesListener = Arc<dyn Fn() + Send + Sync>;

/// Files that are code or settings: an agent writes many of them, and nobody looks for them here.
const CODE: &[&str] = &[
    "asm",
    "astro",
    "bash",
    "bat",
    "bicep",
    "c",
    "cc",
    "cfg",
    "cjs",
    "clj",
    "cmake",
    "cmd",
    "cpp",
    "cs",
    "csproj",
    "css",
    "cts",
    "cxx",
    "dart",
    "ex",
    "exs",
    "fish",
    "go",
    "gradle",
    "graphql",
    "groovy",
    "h",
    "hcl",
    "hpp",
    "hrl",
    "erl",
    "ini",
    "java",
    "jl",
    "js",
    "json",
    "json5",
    "jsonc",
    "jsx",
    "kt",
    "kts",
    "less",
    "lock",
    "lua",
    "m",
    "map",
    "mjs",
    "ml",
    "mm",
    "mts",
    "nim",
    "nix",
    "php",
    "pl",
    "plist",
    "prisma",
    "properties",
    "proto",
    "ps1",
    "psm1",
    "py",
    "pyi",
    "r",
    "rb",
    "rs",
    "sass",
    "scala",
    "scss",
    "sh",
    "sln",
    "snap",
    "sol",
    "sql",
    "svelte",
    "swift",
    "tf",
    "toml",
    "ts",
    "tsx",
    "vb",
    "vue",
    "wat",
    "xml",
    "yaml",
    "yml",
    "zig",
    "zsh",
];
/// Files without an extension that are not code all the same.
const PLAIN: &[&str] = &["readme", "license", "notice", "changelog", "authors", "notes", "todo"];

/// One row of the list, without what is asked for a single page only.
#[derive(Debug, Clone)]
struct Row {
    /// After the id of the thread.
    id: String,
    from: FileFrom,
    name: String,
    mime: String,
    size: u64,
    kind: MediaKind,
    width: Option<u32>,
    height: Option<u32>,
    path: Option<String>,
    at: Option<i64>,
    is_gone: bool,
    was_swept: bool,
    /// Shown only when somebody asks for everything.
    is_quiet: bool,
    /// The same thing under other ids: content that came more than once, the copy of a file of the project.
    others: Vec<String>,
    made: Option<Made>,
    /// What is shown in place of a file of the project that is gone.
    copy: Option<Box<Row>>,
    words: Vec<u16>,
}

impl Row {
    fn ids(&self) -> impl Iterator<Item = &String> {
        std::iter::once(&self.id).chain(&self.others)
    }
}

/// Where a list goes on: everything up to this place was there already.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Place {
    name: Vec<u16>,
    at: i64,
    id: String,
    is_by_name: bool,
}

impl Ord for Place {
    fn cmp(&self, other: &Self) -> std::cmp::Ordering {
        let by_time = || other.at.cmp(&self.at);
        let first = if self.is_by_name { self.name.cmp(&other.name).then_with(by_time) } else { by_time() };
        first.then_with(|| self.id.cmp(&other.id))
    }
}

impl PartialOrd for Place {
    fn partial_cmp(&self, other: &Self) -> Option<std::cmp::Ordering> {
        Some(self.cmp(other))
    }
}

impl Place {
    fn of(name: &str, at: i64, id: String, is_by_name: bool) -> Place {
        Place { name: if is_by_name { fold_str(name) } else { Vec::new() }, at, id, is_by_name }
    }

    fn written(&self, name: &str) -> String {
        serde_json::json!([self.at, self.id, if self.is_by_name { name } else { "" }]).to_string()
    }

    fn read(text: &str, is_by_name: bool) -> Option<Place> {
        let (at, id, name): (i64, String, String) = serde_json::from_str(text).ok()?;
        Some(Place::of(&name, at, id, is_by_name))
    }
}

/// Where the files of a thread may lie: its roots on this computer, and its project.
pub(crate) type PlaceOf<'a> = &'a dyn Fn(&ChatThread) -> (MediaPlace, Option<PathBuf>);

pub(crate) struct FileBook {
    pub(super) dirs: ChatDirs,
    pub(super) media: Arc<MediaStore>,
    rows: Mutex<Option<HashMap<ThreadId, Vec<Row>>>>,
    /// The threads to read again.
    changed: Mutex<HashSet<ThreadId>>,
    pub(super) filed: Mutex<Option<FilesFile>>,
    /// Held while a note of a thread is read and written. The removed threads, of which nothing is noted any more.
    notes: Mutex<HashSet<ThreadId>>,
    listener: Mutex<Option<FilesListener>>,
    /// Nobody asked for the list since it was told that it changed, or ever: another word would be one too many.
    is_told: AtomicBool,
}

impl FileBook {
    /// The book of `media`, which tells it what changes from now on.
    pub fn new(dirs: &ChatDirs, media: Arc<MediaStore>) -> Arc<FileBook> {
        let book = Arc::new(FileBook {
            dirs: dirs.clone(),
            media: media.clone(),
            rows: Mutex::default(),
            changed: Mutex::default(),
            filed: Mutex::default(),
            notes: Mutex::default(),
            listener: Mutex::default(),
            is_told: AtomicBool::new(true),
        });
        let weak = Arc::downgrade(&book);
        media.on_changed(Arc::new(move |thread| {
            if let Some(book) = weak.upgrade() {
                book.thread_changed(thread);
            }
        }));
        book
    }

    pub fn on_changed(&self, listener: FilesListener) {
        *self.listener.lock() = Some(listener);
    }

    fn thread_changed(&self, thread: &ThreadId) {
        self.changed.lock().insert(thread.clone());
        self.tell();
    }

    fn tell(&self) {
        if !self.is_told.swap(true, Ordering::AcqRel) {
            let listener = self.listener.lock().clone();
            if let Some(listener) = listener {
                listener();
            }
        }
    }

    /// Notes what an agent did to the files of its project in a turn.
    pub fn note_made(&self, thread: &ThreadId, place: &MediaPlace, changes: &[Change]) {
        let new = {
            let removed = self.notes.lock();
            // Its last turn ended as it was removed.
            if removed.contains(thread) {
                return;
            }
            made::note(&self.dirs, thread, place, changes)
        };
        // One that the user took off the list is new again when the agent makes it again.
        let ids: Vec<String> =
            new.unwrap_or_default().iter().map(|made| format!("{thread}/made/{}", made::hash_of(&made.path))).collect();
        self.show_again(&ids);
        self.thread_changed(thread);
    }

    /// Notes nothing of `thread` from now on: its folder is about to go.
    pub fn stop_notes(&self, thread: &ThreadId) {
        self.notes.lock().insert(thread.clone());
    }

    /// Takes the files of removed threads off the list and out of its folders.
    pub fn forget_threads(&self, gone: &[ThreadId]) {
        let is_of = |id: &str| parts_of(id).is_some_and(|(thread, _)| gone.contains(&thread));
        // One that a newer unimux wrote stays as it is: its ids lead nowhere.
        let _ = self.edit(|file| {
            file.placed.retain(|id, _| !is_of(id));
            file.hidden.retain(|id| !is_of(id));
            Ok(())
        });
        for thread in gone {
            self.thread_changed(thread);
        }
    }

    /// Calls `work` with the rows as they are now.
    fn with_rows<T>(&self, work: impl FnOnce(&HashMap<ThreadId, Vec<Row>>) -> T) -> T {
        self.is_told.store(false, Ordering::Release);
        let mut held = self.rows.lock();
        let changed = std::mem::take(&mut *self.changed.lock());
        let threads: Vec<ThreadId> = match &*held {
            Some(_) => changed.into_iter().collect(),
            None => self.media.threads_with_files().unwrap_or_default(),
        };
        let rows = held.get_or_insert_default();
        for thread in threads {
            match self.rows_of(&thread) {
                Ok(new) if new.is_empty() => drop(rows.remove(&thread)),
                Ok(new) => drop(rows.insert(thread, new)),
                // Another program holds the file: what was known stays, and the next question tries again.
                Err(_) => drop(self.changed.lock().insert(thread)),
            }
        }
        work(rows)
    }

    fn rows_of(&self, thread: &ThreadId) -> Result<Vec<Row>, MediaError> {
        let listed = self.media.listed(thread)?;
        let made = made::load(&self.dirs, thread);
        Ok(join(listed, made))
    }

    /// One page of what `query` asks for, of the threads `threads`. Reads the disk only for the files of a project on that page.
    pub fn list(&self, threads: &HashMap<ThreadId, ChatThread>, query: &FileQuery, place_of: PlaceOf) -> FilePage {
        let filed = self.filed();
        let words: Vec<Needle> =
            query.text.iter().flat_map(|text| text.split_whitespace()).map(|w| Needle::new(fold_str(w))).collect();
        let is_by_name = query.by_name;
        let from = query.cursor.as_deref().and_then(|text| Place::read(text, is_by_name));
        self.with_rows(|rows| {
            let (mut found, mut hidden) = (Vec::new(), 0);
            for (id, rows) in rows {
                let Some(thread) = threads.get(id).filter(|t| query.agent_ref.as_ref().is_none_or(|agent| *agent == t.agent_ref))
                else {
                    continue;
                };
                let title = if words.is_empty() { Vec::new() } else { fold_str(&thread.title) };
                for row in rows {
                    let at = row.at.unwrap_or(thread.updated_at);
                    let folder = filed.folder_of(id, row.ids());
                    let is_asked = !filed.hides(id, &row.id)
                        && query.since.is_none_or(|since| at >= since)
                        && query.from.as_ref().is_none_or(|from| from.contains(&row.from))
                        && match query.folder_id.as_deref() {
                            None => true,
                            Some(NO_FOLDER) => folder.is_none(),
                            wanted => folder == wanted,
                        }
                        && words.iter().all(|word| word.find(&row.words, 0).is_some() || word.find(&title, 0).is_some());
                    if !is_asked {
                        continue;
                    }
                    let is_named =
                        query.from.as_ref().is_some_and(|from| from.contains(&FileFrom::Tool)) && row.from == FileFrom::Tool;
                    if row.is_quiet && !query.all && !is_named && folder.is_none() {
                        hidden += 1;
                        continue;
                    }
                    found.push((Place::of(&row.name, at, format!("{id}/{}", row.id), is_by_name), thread, row, folder));
                }
            }
            let total = found.len();
            found.sort_unstable_by(|a, b| a.0.cmp(&b.0));
            let start = from.map_or(0, |from| found.partition_point(|(place, ..)| *place <= from));
            let page = &found[start..found.len().min(start + PAGE_FILES)];
            let last = page.last().filter(|_| start + page.len() < total);
            let cursor = last.map(|(place, _, row, _)| place.written(&row.name));
            let mut places = HashMap::new();
            let files = page.iter().map(|(place, thread, row, folder)| {
                let mut row = *row;
                let mut lies = None;
                if let Some(made) = &row.made {
                    let (place, project) = places.entry(&thread.id).or_insert_with(|| place_of(thread));
                    lies = made::locate(made, place, project.as_deref())
                        .and_then(|real| Some((std::fs::metadata(&real).ok()?.len(), place.roots.path_for_user(&real))));
                    if let (None, Some(copy)) = (&lies, &row.copy) {
                        row = copy;
                    }
                }
                AgentFile {
                    id: format!("{}/{}", thread.id, row.id),
                    thread_id: thread.id.clone(),
                    thread_title: thread.title.clone(),
                    agent_ref: thread.agent_ref.clone(),
                    project_id: thread.project_id.clone(),
                    name: row.name.clone(),
                    mime: row.mime.clone(),
                    size: lies.as_ref().map_or(row.size, |(size, _)| *size),
                    kind: row.kind,
                    width: row.width,
                    height: row.height,
                    from: row.from,
                    at: place.at,
                    is_gone: row.made.as_ref().map_or(row.is_gone, |_| lies.is_none()),
                    was_swept: row.was_swept,
                    path: lies.map(|(_, path)| path).or_else(|| row.path.clone()),
                    folder_id: folder.map(str::to_string),
                }
            });
            FilePage { files: files.collect(), cursor, total, hidden }
        })
    }

    /// The folders, and how many files each folder and each agent has. `all`: also what the list leaves out by itself.
    pub fn folders(&self, threads: &HashMap<ThreadId, ChatThread>, all: bool) -> FolderList {
        let filed = self.filed();
        self.with_rows(|rows| {
            let mut list = FolderList::default();
            for (id, rows) in rows {
                let Some(thread) = threads.get(id) else { continue };
                for row in rows {
                    let folder = filed.folder_of(id, row.ids());
                    if filed.hides(id, &row.id) || (row.is_quiet && !all && folder.is_none()) {
                        continue;
                    }
                    list.total += 1;
                    *list.agents.entry(thread.agent_ref.clone()).or_default() += 1;
                    match folder {
                        Some(folder) => *list.counts.entry(folder.to_string()).or_default() += 1,
                        None => list.loose += 1,
                    }
                }
            }
            list.folders = filed.folders;
            list
        })
    }

    /// All ids of the row that `id` (after the id of the thread) belongs to, the one of the row first; `None` when nothing has it.
    pub(super) fn ids_of(&self, thread: &ThreadId, id: &str) -> Option<Vec<String>> {
        self.with_rows(|rows| {
            let row = rows.get(thread)?.iter().find(|row| row.ids().any(|known| known == id))?;
            Some(row.ids().cloned().collect())
        })
    }

    pub(crate) fn made(&self, thread: &ThreadId, hash: &str) -> Option<Made> {
        made::load(&self.dirs, thread).into_iter().find(|made| made::hash_of(&made.path) == hash)
    }
}

/// The rows of one thread: what came more than once is one row, and so is a file of the project with the copy the chat keeps.
fn join(listed: Vec<Listed>, made: Vec<Made>) -> Vec<Row> {
    let listed: Vec<Listed> = listed.into_iter().filter(|l| l.removed != Some(Removal::User)).collect();
    let mut same: BTreeMap<String, Vec<Listed>> = BTreeMap::new();
    for one in &listed {
        if !listed.iter().any(|other| is_smaller_copy(&one.media, &other.media)) {
            same.entry(one.media.sha256.clone()).or_default().push(one.clone());
        }
    }
    let mut rows: Vec<Row> = same
        .into_values()
        .filter_map(|mut group| {
            // What somebody chose before what an agent only looked at, and the newest of them.
            group.sort_by_key(|l| (FileFrom::from(l.media.origin) == FileFrom::Tool, std::cmp::Reverse(l.at)));
            let others = group.iter().skip(1).map(|l| l.media.id.0.clone()).collect();
            group.into_iter().next().map(|first| row_of_media(first, others))
        })
        .collect();
    for made in made {
        let hash = made::hash_of(&made.path);
        let is_copy = |row: &Row| row.made.is_none() && row.path.as_deref().is_some_and(|path| made::hash_of(path) == hash);
        let newest = rows.iter().enumerate().filter(|(_, row)| is_copy(row)).max_by_key(|(_, row)| row.at).map(|(at, _)| at);
        let copy = newest.map(|at| rows.swap_remove(at));
        rows.push(row_of_made(made, &hash, copy));
    }
    rows
}

/// Whether `one` is what an agent got in place of the picture `other`, which is too large for it: the page made it, and the chat
/// shows `other` alone.
fn is_smaller_copy(one: &ChatMedia, other: &ChatMedia) -> bool {
    let is_own = |m: &ChatMedia| m.origin == MediaOrigin::User && m.kind == MediaKind::Image;
    if !is_own(one) || !is_own(other) || one.name != other.name || one.source_path.is_some() || one.size >= other.size {
        return false;
    }
    let (Some(w), Some(h), Some(other_w), Some(other_h)) = (one.width, one.height, other.width, other.height) else {
        return false;
    };
    // The same shape, to a pixel of the smaller one.
    let is_same_shape = (f64::from(w) * f64::from(other_h) / f64::from(other_w) - f64::from(h)).abs() <= 1.5;
    w <= other_w && is_same_shape
}

fn row_of_media(Listed { media, at, is_there, removed }: Listed, others: Vec<String>) -> Row {
    let from = FileFrom::from(media.origin);
    Row {
        id: media.id.0,
        from,
        words: words_of(&media.name, media.source_path.as_deref()),
        name: media.name,
        mime: media.mime,
        size: media.size,
        kind: media.kind,
        width: media.width,
        height: media.height,
        path: media.source_path,
        at,
        is_gone: !is_there,
        was_swept: removed == Some(Removal::Space),
        is_quiet: from == FileFrom::Tool,
        others,
        made: None,
        copy: None,
    }
}

fn row_of_made(made: Made, hash: &str, copy: Option<Row>) -> Row {
    let name = made.path.rsplit(['/', '\\']).next().unwrap_or_default().to_string();
    let is_shown = copy.as_ref().is_some_and(|copy| !copy.is_quiet);
    Row {
        id: format!("made/{hash}"),
        from: FileFrom::Project,
        words: words_of(&name, Some(&made.path)),
        mime: mime_of_name(&name).to_string(),
        size: 0,
        kind: MediaKind::File,
        width: None,
        height: None,
        path: Some(made.path.clone()),
        at: Some(copy.as_ref().and_then(|copy| copy.at).map_or(made.at, |at| at.max(made.at))),
        is_gone: false,
        was_swept: false,
        is_quiet: !is_shown && is_code(made.below.as_deref().unwrap_or(&name)),
        others: copy.iter().flat_map(Row::ids).cloned().collect(),
        name,
        made: Some(made),
        copy: copy.map(Box::new),
    }
}

fn words_of(name: &str, path: Option<&str>) -> Vec<u16> {
    fold_str(&format!("{name}\n{}", path.unwrap_or_default()))
}

/// Whether a file of a project, by its path in it, is code, settings or lies among those of a program.
fn is_code(below: &str) -> bool {
    let mut parts = below.rsplit(['/', '\\']);
    let name = parts.next().unwrap_or_default().to_lowercase();
    let of_program =
        |folder: &str| folder.starts_with('.') || matches!(folder, "node_modules" | "target" | "dist" | "vendor" | "__pycache__");
    match name.rsplit_once('.') {
        Some(("", _)) => true,
        Some((_, extension)) => CODE.contains(&extension) || parts.any(of_program),
        None => !PLAIN.contains(&name.as_str()),
    }
}

/// The parts of the id of a file: its thread, and the rest.
pub(crate) fn parts_of(id: &str) -> Option<(ThreadId, &str)> {
    id.split_once('/')
        .filter(|(thread, rest)| !thread.is_empty() && !rest.is_empty())
        .map(|(thread, rest)| (ThreadId(thread.into()), rest))
}

/// The hash of a file of a project, from the part of an id after its thread.
pub(crate) fn made_of(rest: &str) -> Option<&str> {
    rest.strip_prefix("made/")
}

pub(super) fn media_ids<'a>(ids: impl IntoIterator<Item = &'a String>) -> HashSet<MediaId> {
    ids.into_iter().filter(|id| made_of(id).is_none()).cloned().map(MediaId).collect()
}

#[cfg(test)]
#[path = "book_tests.rs"]
mod tests;
