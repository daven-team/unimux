//! git worktrees for cells that should work in isolation from the rest of the grid (G4, port of src/main/worktree.ts).
//!
//! - [`Git::create_worktree`]: `<parent>/<repo>-wt-<slug>` on a new branch `mc/<slug>` from HEAD (suffixed on collisions);
//! - [`Git::inspect_worktree`]: what removing a worktree would lose (uncommitted files, ignored files no build makes again,
//!   commits of its branch the project's HEAD lacks, commits on a detached HEAD or only in a submodule) and the worktrees
//!   inside it, plus the HEAD and branch tip a confirmed removal checks again;
//! - [`Git::remove_worktree`]: inspects first and refuses (`unsafe`) when work would be lost that the user did not confirm,
//!   or when more appeared since the confirmation; forced (`--force`, `-D`) only for exactly the confirmed loss. Only
//!   branches unimux created (`mc/*`, not adopted) are ever deleted. Links to folders go first ([`unlink_junctions`]): git
//!   for Windows takes a junction for a folder and would delete what it points to. What git could not delete goes after it;
//! - [`Git::current_branch`], [`Git::is_git_repo`].
//!
//! These are also the internal API of the automation (M3: create_grid / add_agents with rollback through an unforced removal).
//!
//! These runs do not wait for the trust of the Git panel: agents get their worktrees also in a repository that the user did not
//! trust, but there git runs without its hooks and filters. They use their own timeouts (15 s reads, 120 s writes) and error
//! text (git's stderr, its first three lines). The runner's global safety arguments and scrubbed,
//! quiet environment apply (worktree.ts passed `-c core.fsmonitor=false` and the same scrubbing).

use std::collections::HashSet;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use unimux_exec::{ExecError, ExecOptions, Program};

use crate::paths::{self, canonical_path};
use crate::runner::{NO_FETCH_ENV, UNTRUSTED, set_var};
use crate::text::{js_trim, trim_git_text};
use crate::trust::{ConfigEntry, dangerous_config_keys};
use crate::{Git, GitErrorCode, GitFailure, Part, js};

/// Reads (status, rev-list) must answer within this.
pub const READ_TIMEOUT: Duration = Duration::from_secs(15);
/// Adding or removing a big worktree may take longer.
pub const WRITE_TIMEOUT: Duration = Duration::from_secs(120);
/// `maxBuffer` of worktree.ts.
pub const MAX_BUFFER: usize = 64 * 1024 * 1024;
/// `TIMEOUT_MESSAGE`.
pub const TIMEOUT_MESSAGE: &str = "Git nie odpowiedział w wyznaczonym czasie.";
/// No free `<repo>-wt-<name>` among 99 candidates.
pub const NO_FREE_NAME: &str = "Nie udało się znaleźć wolnej nazwy dla kopii plików";
/// Removing a worktree would delete the ones inside it.
pub const HOLDS_WORKTREES: &str = "W tej kopii plików są inne. Usuń je najpierw.";
/// Git for Windows stops at paths over 260 characters without it.
const LONG_PATHS: [&str; 2] = ["-c", "core.longpaths=true"];
/// Ignored folders that an install, a build or a test run makes again.
const REBUILT_FOLDERS: [&str; 19] = [
    "node_modules",
    "target",
    "dist",
    "build",
    "obj",
    ".venv",
    "venv",
    "__pycache__",
    ".next",
    ".nuxt",
    ".svelte-kit",
    ".angular",
    ".turbo",
    ".parcel-cache",
    ".gradle",
    ".pytest_cache",
    ".mypy_cache",
    ".ruff_cache",
    ".tox",
];
/// Files a project tracks only so that a folder of build output is there.
const PLACEHOLDERS: [&str; 3] = [".gitkeep", ".keep", ".gitignore"];
/// Files the system leaves in every folder it shows.
const SYSTEM_FILES: [&str; 2] = [".DS_Store", "Thumbs.db"];
/// How many ignored entries an inspection names.
const NAMED_IGNORED: usize = 5;
/// How often, and with what break, the rest of a folder is deleted while a program still holds it.
const FOLDER_TRIES: u32 = 5;
const FOLDER_BREAK: Duration = Duration::from_millis(200);
/// How many of the first commits a repository checked out are left out of its own ones.
const CLONED_COMMITS: usize = 50;

/// `Worktree` of src/shared/types.ts (a cell's worktree in state.json).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Worktree {
    pub path: String,
    /// '' when unknown (an adopted worktree on a detached HEAD).
    #[serde(default)]
    pub branch: String,
    /// A worktree the cell joined (a resumed conversation), not one unimux created for it: its branch is never deleted.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub adopted: Option<bool>,
}

impl Worktree {
    pub fn is_adopted(&self) -> bool {
        self.adopted == Some(true)
    }
}

/// `WorktreeInspection` of src/shared/types.ts.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeInspection {
    /// The folder is still on disk.
    pub exists: bool,
    /// Files with uncommitted changes, untracked ones included (ignored ones and untracked links to folders not).
    pub dirty: u64,
    /// Commits of the worktree branch that the project's current HEAD cannot reach.
    pub unmerged: u64,
    /// Commits reachable from the worktree's HEAD but from no branch, remote or tag (a detached HEAD).
    pub detached: u64,
    /// The project's current branch (the base of `unmerged`), "HEAD" when detached.
    pub base: String,
    /// The worktree's HEAD and the branch tip (commit ids, '' when none).
    pub head: String,
    pub tip: String,
    /// Files and folders git ignores that no build makes again (outside [`REBUILT_FOLDERS`], or in one with files of the
    /// project), and any with a repository in it.
    #[serde(default)]
    pub ignored: u64,
    /// The first of them, relative to the worktree.
    #[serde(default)]
    pub ignored_names: Vec<String>,
    /// Commits of its submodules, also of ones it no longer uses, that came from no remote: their repositories go with the
    /// worktree.
    #[serde(default)]
    pub submodule_commits: u64,
    /// Other worktrees inside this one: it cannot go before them.
    #[serde(default)]
    pub worktrees: Vec<String>,
}

/// `WorktreeRemoveResult`: `{ok: true}` or `{ok: false, code, error, inspection?}`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WorktreeRemoveResult {
    Ok,
    /// Work would be lost and the removal was not confirmed for it (nothing removed).
    Unsafe(WorktreeInspection),
    /// Inspecting or removing the worktree failed.
    Failed(String),
    /// The worktree is gone, its branch stayed.
    Branch(String),
    /// The worktree and its branch are gone, but not its folder: a program still holds it.
    Folder(String),
}

impl WorktreeRemoveResult {
    pub fn is_ok(&self) -> bool {
        matches!(self, Self::Ok)
    }

    /// The wire form of 1.1.4.
    pub fn to_json(&self) -> serde_json::Value {
        use serde_json::json;
        match self {
            Self::Ok => json!({ "ok": true }),
            Self::Unsafe(i) => json!({ "ok": false, "code": "unsafe", "error": "unsafe", "inspection": i }),
            Self::Failed(e) => json!({ "ok": false, "code": "failed", "error": e }),
            Self::Branch(e) => json!({ "ok": false, "code": "branch", "error": e }),
            Self::Folder(e) => json!({ "ok": false, "code": "folder", "error": e }),
        }
    }
}

/// `ownsBranch`: only branches unimux created for a cell are deleted with its worktree; an adopted worktree never owns one.
pub fn owns_branch(wt: &Worktree) -> bool {
    !wt.is_adopted() && wt.branch.starts_with("mc/")
}

/// `losesWork`: work removing it would lose (the branch's own commits only count when the branch goes too).
pub fn loses_work(i: &WorktreeInspection, delete_branch: bool) -> bool {
    i.dirty > 0 || i.ignored > 0 || i.detached > 0 || i.submodule_commits > 0 || (delete_branch && i.unmerged > 0)
}

/// `grewSince`: something was added since the user confirmed `c`: more files or commits, or a moved HEAD or branch tip.
pub fn grew_since(i: &WorktreeInspection, c: &WorktreeInspection) -> bool {
    let commits = i.unmerged > c.unmerged || i.detached > c.detached || i.submodule_commits > c.submodule_commits;
    i.dirty > c.dirty || i.ignored > c.ignored || commits || i.head != c.head || i.tip != c.tip
}

/// `slug(s)`: lower case, every run of characters outside `[a-z0-9]` one dash, no dash at either end; "cell" when empty.
pub fn slug(s: &str) -> String {
    let lower = s.to_lowercase();
    let mut out = String::with_capacity(lower.len());
    let mut dash = false;
    for c in lower.chars() {
        if c.is_ascii_lowercase() || c.is_ascii_digit() {
            out.push(c);
            dash = false;
        } else if !dash {
            out.push('-');
            dash = true;
        }
    }
    let trimmed = out.strip_prefix('-').unwrap_or(&out);
    let trimmed = trimmed.strip_suffix('-').unwrap_or(trimmed);
    if trimmed.is_empty() { "cell".into() } else { trimmed.to_string() }
}

fn is_separator(c: char) -> bool {
    c == '/' || (cfg!(windows) && c == '\\')
}

/// `path.basename(p)` of the host system (trailing separators ignored; on Windows a leading drive `X:` is no part of it).
pub fn basename(p: &str) -> String {
    let mut s = p;
    if cfg!(windows) {
        let b = s.as_bytes();
        if b.len() >= 2 && b[0].is_ascii_alphabetic() && b[1] == b':' {
            s = &s[2..];
        }
    }
    let trimmed = s.trim_end_matches(is_separator);
    match trimmed.rfind(is_separator) {
        Some(i) => trimmed[i + 1..].to_string(),
        None => trimmed.to_string(),
    }
}

/// `join(dirname(projectPath), name)` for an absolute project path (Node's `join` normalizes like `resolve` does here).
pub fn sibling_path(project_path: &str, name: &str) -> String {
    paths::resolve(&paths::dirname(project_path), name)
}

/// The candidate folder and branch number `i` (1-based) of `createWorktree`.
pub fn candidate(project_path: &str, name: &str, i: u32) -> (String, String) {
    let root = slug(name);
    let n = if i == 1 { root } else { format!("{root}-{i}") };
    let path = sibling_path(project_path, &format!("{}-wt-{n}", basename(project_path)));
    (path, format!("mc/{n}"))
}

/// Counts the entries of `git status --porcelain=v1 -z` (a rename or copy carries its old path in the next field) without
/// the ignored ones.
pub fn count_dirty(stdout: &str) -> u64 {
    let fields: Vec<&str> = stdout.split('\0').collect();
    let mut dirty = 0;
    let mut i = 0;
    while i < fields.len() {
        let f = fields[i];
        if js::len(f) >= 4 && !f.starts_with("!! ") {
            dirty += 1;
            if f.starts_with('R') || f.starts_with('C') {
                i += 1;
            }
        }
        i += 1;
    }
    dirty
}

/// The untracked entries of the same listing that are links to folders: a linked `node_modules`, not work.
fn untracked_links(stdout: &str, root: &Path) -> u64 {
    let links = stdout.split('\0').filter_map(|f| f.strip_prefix("?? ")).filter(|path| is_dir_link(&root.join(path)));
    links.count() as u64
}

/// The folders on the way to `file`, a path as git writes it.
fn folders_of(file: &str) -> impl Iterator<Item = &str> {
    file.match_indices('/').map(|(end, _)| &file[..end])
}

/// Whether the last part of `path` is one of `names`.
fn named(path: &str, names: &[&str]) -> bool {
    names.contains(&path.rsplit('/').next().unwrap_or_default())
}

/// The ignored entries of a listing with `--ignored=matching`.
fn ignored_in(stdout: &str) -> impl Iterator<Item = &str> {
    stdout.split('\0').filter_map(|f| f.strip_prefix("!! ")).map(|path| path.trim_end_matches('/'))
}

/// The folders with a name from [`REBUILT_FOLDERS`] that git does not ignore, in lower case: the index may spell a folder
/// another way than the disk.
struct KnownFolders {
    /// With files of the project: no build output, whatever the name. An ignored file in one may be the user's.
    own: HashSet<String>,
    /// With a placeholder. Such a folder may be build output, or one for what the user puts there.
    kept: HashSet<String>,
}

impl KnownFolders {
    /// `tracked`: the files git tracks (`ls-files -z`).
    fn of(stdout: &str, tracked: &str) -> KnownFolders {
        let untracked = stdout.split('\0').filter_map(|f| f.strip_prefix("?? "));
        let (kept, own): (Vec<&str>, Vec<&str>) =
            tracked.split('\0').chain(untracked).partition(|file| named(file, &PLACEHOLDERS));
        let rebuilt = |files: Vec<&str>| {
            let folders = files.into_iter().flat_map(folders_of).filter(|folder| named(folder, &REBUILT_FOLDERS));
            folders.map(str::to_lowercase).collect()
        };
        KnownFolders { own: rebuilt(own), kept: rebuilt(kept) }
    }

    /// Whether `path` is in a folder that a build makes again. `cleared`: the folders whose whole contents a pattern ignores.
    fn rebuilds(&self, path: &str, cleared: &HashSet<String>) -> bool {
        folders_of(path).filter(|folder| named(folder, &REBUILT_FOLDERS)).any(|folder| {
            let folder = folder.to_lowercase();
            !self.own.contains(&folder) && (!self.kept.contains(&folder) || cleared.contains(&folder))
        })
    }

    /// The ignored entries of a listing that are safe to lose only when the pattern says so.
    fn doubtful<'a>(&self, stdout: &'a str) -> Vec<&'a str> {
        let kept = |path: &str| folders_of(path).any(|folder| self.kept.contains(&folder.to_lowercase()));
        ignored_in(stdout).filter(|path| kept(path) && !self.rebuilds(path, &HashSet::new())).collect()
    }
}

/// The name of the folder, in lower case, whose whole contents `pattern` ignores: `dist` for `/dist/*` and `dist/**/*`, and
/// for `*` in `dist/.gitignore`. None for a pattern that leaves a file right in the folder alone: `dist/*/`, `dist/*/*`.
/// `source`: the file of the pattern.
fn cleared_folder(source: &str, pattern: &str) -> Option<String> {
    let dir = source.strip_suffix(".gitignore").unwrap_or_default();
    let full = format!("{dir}/{pattern}");
    let mut parts = full.rsplit('/');
    parts.next().filter(|last| matches!(*last, "*" | "**"))?;
    // `**` stands for no folder too. The part before the `/` of `/*` in a `.gitignore` of a folder is empty.
    parts.find(|part| !matches!(*part, "" | "**")).filter(|part| *part != "*").map(str::to_lowercase)
}

/// The ignored entries of a listing with `--ignored=matching` that would be lost with the folder `root`. `patterns`: what
/// `check-ignore -v -z` says about the doubtful ones.
fn lost_ignored(stdout: &str, known: &KnownFolders, patterns: &str, root: &Path) -> Vec<String> {
    let fields: Vec<&str> = patterns.split('\0').collect();
    let cleared_by = |f: &[&str; 4]| {
        let name = cleared_folder(f[0], f[2])?;
        // The innermost: `/build/x/build/*` says nothing about the outer one.
        folders_of(f[3]).map(str::to_lowercase).filter(|folder| named(folder, &[&name])).last()
    };
    let cleared: HashSet<String> = fields.as_chunks().0.iter().filter_map(cleared_by).collect();
    // With a pattern like `node_modules/*` git names what is in a folder that a build makes again, not the folder.
    let lost = ignored_in(stdout).filter(|path| {
        let in_rebuilt = known.rebuilds(path, &cleared);
        is_own_work(root, Path::new(path), in_rebuilt)
    });
    lost.map(str::to_string).collect()
}

/// Whether deleting `entry` of the folder `root` loses something: a file, a folder with one, or a repository, which counts
/// also in a folder that a build makes again. `in_rebuilt`: the entry is in such a folder. Links to folders are nothing of
/// their own; what cannot be read counts.
fn is_own_work(root: &Path, entry: &Path, in_rebuilt: bool) -> bool {
    let path = &root.join(entry);
    let meta = match std::fs::symlink_metadata(path) {
        Ok(meta) => meta,
        Err(e) => return e.kind() != ErrorKind::NotFound,
    };
    let named = |names: &[&str]| path.file_name().and_then(|n| n.to_str()).is_some_and(|n| names.contains(&n));
    if links_dir(path, meta.file_type()) {
        return false;
    }
    if !meta.is_dir() {
        return !in_rebuilt && !named(&SYSTEM_FILES);
    }
    let rebuilt = in_rebuilt || named(&REBUILT_FOLDERS);
    let mut folders = vec![path.to_path_buf()];
    while let Some(folder) = folders.pop() {
        let Ok(entries) = std::fs::read_dir(&folder) else { return true };
        for entry in entries {
            let Ok((entry, kind)) = entry.and_then(|e| e.file_type().map(|kind| (e, kind))) else { return true };
            if links_dir(&entry.path(), kind) {
                continue;
            }
            if entry.file_name() == ".git" || !(rebuilt || kind.is_dir()) {
                return true;
            }
            if kind.is_dir() {
                folders.push(entry.path());
            }
        }
    }
    false
}

/// Whether `path` still has the `.git` that makes it a worktree or a repository.
fn has_git(path: &str) -> bool {
    std::fs::symlink_metadata(Path::new(path).join(".git")).is_ok()
}

/// Whether the `.git` file of `path` points to a repository that is gone. git deletes the files of a worktree in the order of
/// the folder and stops at the first one in use, which may come before `.git`, and then drops its registration all the same.
fn leads_nowhere(path: &str) -> bool {
    let Ok(link) = std::fs::read_to_string(Path::new(path).join(".git")) else { return false };
    let target = link.strip_prefix("gitdir:").map(|target| Path::new(path).join(target.trim()));
    target.is_some_and(|target| matches!(target.try_exists(), Ok(false)))
}

/// Deletes `folder` or, when a program holds something in it, everything else, never through a link.
fn delete_all(folder: &Path) -> std::io::Result<()> {
    let error = match std::fs::remove_dir_all(folder) {
        Err(e) if e.kind() != ErrorKind::NotFound => e,
        _ => return Ok(()),
    };
    if is_dir_link(folder) {
        return Err(error);
    }
    for entry in std::fs::read_dir(folder)?.flatten() {
        let path = entry.path();
        let _ = if entry.file_type().is_ok_and(|kind| kind.is_dir()) {
            delete_all(&path)
        } else {
            std::fs::remove_file(&path).or_else(|_| std::fs::remove_dir(&path))
        };
    }
    std::fs::remove_dir(folder).map_err(|_| error)
}

/// The repositories in `folders` and the ones of their submodules, which git keeps in `modules` under the submodule's name.
fn repositories(mut folders: Vec<PathBuf>) -> std::io::Result<Vec<PathBuf>> {
    let mut found = Vec::new();
    while let Some(folder) = folders.pop() {
        if folder.join("HEAD").is_file() && folder.join("objects").is_dir() {
            folders.push(folder.join("modules"));
            found.push(folder);
            continue;
        }
        match std::fs::read_dir(&folder) {
            Ok(entries) => {
                for entry in entries {
                    let entry = entry?;
                    folders.extend(entry.file_type()?.is_dir().then(|| entry.path()));
                }
            }
            Err(e) if e.kind() == ErrorKind::NotFound => {}
            Err(e) => return Err(e),
        }
    }
    Ok(found)
}

/// Commits a cloned repository got from its remote though maybe no remote branch has them (a submodule pinned to a tag, or a
/// shallow one): the ones checked out right after the clone, before anything was committed. Tags do not tell: they may be
/// local. Empty when the log no longer goes back to the clone.
fn cloned_commits(git_dir: &Path) -> Vec<String> {
    let Ok(log) = std::fs::read(git_dir.join("logs").join("HEAD")) else { return Vec::new() };
    let log = String::from_utf8_lossy(&log);
    let mut commits = Vec::new();
    for line in log.lines() {
        let Some((ids, message)) = line.split_once('\t') else { break };
        let mut ids = ids.split(' ');
        let (Some(old), Some(new)) = (ids.next(), ids.next()) else { break };
        let cloned = message.starts_with("clone: ") && old.bytes().all(|b| b == b'0');
        if commits.len() == CLONED_COMMITS || !(cloned || (!commits.is_empty() && message.starts_with("checkout: "))) {
            break;
        }
        commits.push(new.to_string());
    }
    commits
}

/// Deletes what is left of a worktree git took apart, never through a link.
async fn delete_folder(path: &str) -> Result<(), String> {
    let path = PathBuf::from(path);
    let work = move || {
        for left in (0..FOLDER_TRIES).rev() {
            match delete_all(&path) {
                Err(e) if left == 0 => return Err(e.to_string()),
                Err(_) => std::thread::sleep(FOLDER_BREAK),
                Ok(()) => break,
            }
        }
        Ok(())
    };
    tokio::task::spawn_blocking(work).await.map_err(|e| e.to_string())?
}

/// The disk of an async caller.
async fn on_disk<T: Send + 'static>(work: impl FnOnce() -> T + Send + 'static) -> Result<T, WtError> {
    let failed = |e: tokio::task::JoinError| WtError { stderr: String::new(), message: e.to_string(), timed_out: false };
    tokio::task::spawn_blocking(work).await.map_err(failed)
}

/// A junction or a symlink to a folder, also one whose target is gone.
fn is_dir_link(path: &Path) -> bool {
    std::fs::symlink_metadata(path).is_ok_and(|m| links_dir(path, m.file_type()))
}

#[cfg(windows)]
fn links_dir(_: &Path, kind: std::fs::FileType) -> bool {
    use std::os::windows::fs::FileTypeExt;
    // Junctions count as symlinks to a folder here.
    kind.is_symlink_dir()
}

#[cfg(not(windows))]
fn links_dir(path: &Path, kind: std::fs::FileType) -> bool {
    kind.is_symlink() && !path.is_file()
}

/// Removes the junctions and the symlinks to folders in `dir`, down to `max_depth` folders deep (1: only its own entries):
/// the link only, never what it points to, and never looking behind one. The number removed. An error when `dir` is a link
/// itself or a folder cannot be read: there may be a link in it.
pub fn unlink_junctions(dir: &Path, max_depth: usize) -> std::io::Result<usize> {
    unlink_links(dir, max_depth, &HashSet::new())
}

/// [`unlink_junctions`] that leaves the links of `keep` alone.
fn unlink_links(dir: &Path, max_depth: usize, keep: &HashSet<PathBuf>) -> std::io::Result<usize> {
    if is_dir_link(dir) {
        return Err(std::io::Error::new(ErrorKind::InvalidInput, format!("{} is a link", dir.display())));
    }
    let mut removed = 0;
    let mut folders = vec![(dir.to_path_buf(), 1)];
    while let Some((folder, depth)) = folders.pop() {
        if depth > max_depth {
            continue;
        }
        let entries = match std::fs::read_dir(&folder) {
            Ok(entries) => entries,
            Err(e) if e.kind() == ErrorKind::NotFound => continue,
            Err(e) => return Err(e),
        };
        for entry in entries {
            let entry = entry?;
            let (path, kind) = (entry.path(), entry.file_type()?);
            if links_dir(&path, kind) {
                if !keep.contains(&path) {
                    #[cfg(windows)]
                    std::fs::remove_dir(&path)?;
                    #[cfg(not(windows))]
                    std::fs::remove_file(&path)?;
                    removed += 1;
                }
            } else if kind.is_dir() {
                folders.push((path, depth + 1));
            }
        }
    }
    Ok(removed)
}

/// `Number(stdout.trim()) || 0` for a count.
fn count(stdout: &str) -> u64 {
    let n = js::js_number(js_trim(stdout));
    if n.is_finite() && n > 0.0 { n as u64 } else { 0 }
}

/// One entry of `git worktree list --porcelain`: its HEAD and the path as git spells it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ListedWorktree {
    pub head: String,
    pub folder: String,
    /// Git still makes it, or was stopped before its files were there: it holds this lock until then.
    pub unfinished: bool,
}

/// The entry of the porcelain listing whose folder is `want` (compared with `same`).
pub fn find_listed(stdout: &str, mut same: impl FnMut(&str) -> bool) -> Option<ListedWorktree> {
    let normalized = stdout.replace("\r\n", "\n");
    for block in normalized.split("\n\n") {
        let lines: Vec<&str> = block.split('\n').collect();
        let Some(folder) = lines.iter().find_map(|l| l.strip_prefix("worktree ")) else { continue };
        if same(folder) {
            let head = lines.iter().find_map(|l| l.strip_prefix("HEAD ")).unwrap_or("").to_string();
            let unfinished = lines.contains(&"locked initializing");
            return Some(ListedWorktree { head, folder: folder.to_string(), unfinished });
        }
    }
    None
}

/// [`WorktreeInspection`] and what only the removal needs to know.
struct Inspected {
    inspection: WorktreeInspection,
    /// The folder is what an interrupted removal left: git does not know it any more.
    wreck: bool,
    /// It has submodules with their files, or repositories of former ones: git removes it only with `--force`.
    submodules: bool,
}

/// A failed run of git (the error object of execFile).
#[derive(Debug, Clone)]
pub struct WtError {
    stderr: String,
    message: String,
    timed_out: bool,
}

impl From<std::io::Error> for WtError {
    fn from(e: std::io::Error) -> Self {
        WtError { stderr: String::new(), message: e.to_string(), timed_out: false }
    }
}

impl WtError {
    /// `gitError(error)`: the timeout text, or git's stderr (else the error message) without progress and hints, its first
    /// three non-empty lines.
    pub fn text(&self) -> String {
        if self.timed_out {
            return TIMEOUT_MESSAGE.into();
        }
        let clean = trim_git_text(&self.stderr, usize::MAX);
        let source = if clean.is_empty() { self.message.as_str() } else { clean.as_str() };
        source.split('\n').filter(|l| !l.is_empty()).take(3).collect::<Vec<_>>().join("\n")
    }
}

/// A folder of hooks that is not there and cannot be made: git-lfs puts its hooks into the one it is told, and on Windows it
/// would make a folder `dev/null` for them. There it lies below a file, the program that runs here.
fn no_hooks() -> String {
    let program = if cfg!(windows) { std::env::current_exe().ok() } else { None };
    program.map_or("/dev/null".into(), |program| format!("{}/none", program.to_string_lossy().replace('\\', "/")))
}

/// The configuration that switches off the hooks and the filters that `config` names, also in the submodules (git hands it on to
/// them); None: one of them has a name that cannot be written like this.
fn quiet_arguments(config: &[ConfigEntry]) -> Option<Vec<String>> {
    let mut off = vec![format!("core.hooksPath={}", no_hooks())];
    let mut quiet_filter = |name: &str| {
        off.extend(["clean=", "smudge=", "process=", "required=false"].map(|what| format!("filter.{name}.{what}")));
    };
    let mut hooks = Vec::new();
    for entry in config {
        let key = &entry.key;
        // The git-lfs of the user reads this configuration too, and starts what it names to reach a server: not this, which is
        // only for git itself, says where the files are, or is switched off for whatever git starts.
        const NOT_FOR_LFS: [&str; 8] =
            ["core.hookspath", "core.fsmonitor", "core.worktree", "filter.", "hook.", "diff.", "merge.", "pager."];
        let is_for_git = NOT_FOR_LFS.iter().any(|start| key.to_lowercase().starts_with(start));
        if !is_for_git && !dangerous_config_keys(std::slice::from_ref(entry)).is_empty() {
            quiet_filter("lfs");
        }
        let Some(((section, name), variable)) = key.rsplit_once('.').and_then(|(rest, v)| Some((rest.split_once('.')?, v)))
        else {
            continue;
        };
        match (section.to_lowercase().as_str(), variable.to_lowercase().as_str()) {
            ("filter", "clean" | "smudge" | "process") if !name.contains('=') => quiet_filter(name),
            ("hook", "command") if !name.contains('=') => hooks.push(format!("hook.{name}.enabled=false")),
            ("filter", "clean" | "smudge" | "process") | ("hook", "command") => return None,
            _ => {}
        }
    }
    off.extend(hooks);
    Some(off.into_iter().flat_map(|setting| ["-c".to_string(), setting]).collect())
}

impl std::fmt::Display for WtError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.text())
    }
}

impl Git {
    /// One git run of worktree.ts: `cwd`, the runner's global arguments and quiet scrubbed environment with
    /// `GIT_OPTIONAL_LOCKS=0`, `timeout`, 64 MiB of output at most. It fetches nothing, unless `may_fetch`.
    async fn wt_git(
        &self,
        cwd: &str,
        args: &[&str],
        timeout: Duration,
        input: Vec<u8>,
        may_fetch: bool,
    ) -> Result<String, WtError> {
        let runner = self.runner();
        let mut env = runner.env(true, cwd);
        if !may_fetch {
            for (key, value) in NO_FETCH_ENV {
                set_var(&mut env, key, value);
            }
        }
        if cfg!(windows) {
            env.retain(|k, _| !k.to_string_lossy().eq_ignore_ascii_case("GIT_OPTIONAL_LOCKS"));
        }
        env.insert("GIT_OPTIONAL_LOCKS".into(), "0".into());
        let program = Program::Args { program: runner.options.bin.clone(), args: runner.args(args) };
        let options = ExecOptions {
            env: Some(env),
            cwd: Some(cwd.into()),
            timeout,
            max_output: MAX_BUFFER,
            stop_at_cap: true,
            stderr_tail: None,
            stdin: Some(input),
            ..ExecOptions::default()
        };
        let command = format!("git {}", args.join(" "));
        let out = match unimux_exec::run_async(program, options).await {
            Ok(out) => out,
            Err(error) => {
                let source = match &error {
                    ExecError::Spawn { source, .. } | ExecError::Io(source) => source,
                };
                let message =
                    if source.kind() == std::io::ErrorKind::NotFound || (cfg!(windows) && source.raw_os_error() == Some(267)) {
                        "spawn git ENOENT".to_string()
                    } else {
                        format!("spawn git {source}")
                    };
                return Err(WtError { stderr: String::new(), message, timed_out: false });
            }
        };
        let stdout = String::from_utf8_lossy(&out.stdout).into_owned();
        let stderr = String::from_utf8_lossy(&out.stderr).into_owned();
        if out.timed_out {
            return Err(WtError { stderr, message: String::new(), timed_out: true });
        }
        if out.truncated {
            return Err(WtError { stderr: String::new(), message: "stdout maxBuffer length exceeded".into(), timed_out: false });
        }
        if out.code == Some(0) {
            return Ok(stdout);
        }
        Err(WtError { stderr, message: format!("Command failed: {command}"), timed_out: false })
    }

    async fn wt_read(&self, cwd: &str, args: &[&str]) -> Result<String, WtError> {
        self.wt_git(cwd, args, READ_TIMEOUT, Vec::new(), false).await
    }

    /// A change of the project's worktrees and branches; `folder`: the worktree git looks into for it, when there is one. The
    /// agents of a repository that the user did not trust get their worktrees too, but nothing of it runs for them.
    async fn wt_write(&self, project_path: &str, folder: Option<&str>, args: &[&str]) -> Result<String, WtError> {
        let mut quiet = self.kept_quiet(project_path, project_path).await?;
        if let Some(folder) = folder.filter(|folder| has_git(folder)) {
            quiet.extend(self.kept_quiet(project_path, folder).await?);
        }
        let may_fetch = quiet.is_empty();
        let args = [quiet.iter().map(String::as_str).collect(), args.to_vec()].concat();
        let done = self.wt_git(project_path, &args, WRITE_TIMEOUT, Vec::new(), may_fetch).await;
        self.forget_worktree_lists();
        done
    }

    /// The arguments that keep the programs of the repository in `folder` from starting: none where there is nothing to start,
    /// or where the user trusts exactly this in the project (a worktree has the configuration and the hooks of its project).
    async fn kept_quiet(&self, project_path: &str, folder: &str) -> Result<Vec<String>, WtError> {
        let failed = |e: GitFailure| WtError { stderr: String::new(), message: e.message, timed_out: false };
        // One without files of its own has no root, and its hooks run all the same.
        let root = self.root(folder).await;
        let is_known = root.is_ok();
        let root = root.unwrap_or_else(|_| folder.to_string());
        let found = match self.look(&root, Part::Repository).await {
            Ok(found) => found,
            // Where git finds no repository it starts nothing, and says so itself.
            Err(e) if !is_known && e.code != GitErrorCode::Timeout => return Ok(Vec::new()),
            Err(e) => return Err(failed(e)),
        };
        let scan = found.scan();
        let project = self.root(project_path).await.unwrap_or_default();
        let is_trusted = [&root, &project].iter().any(|root| self.trust_store().get(root).is_some_and(|hash| scan.is_the(&hash)));
        if scan.keys.is_empty() || is_trusted {
            return Ok(Vec::new());
        }
        quiet_arguments(&found.config).ok_or_else(|| failed(GitFailure::new(GitErrorCode::Untrusted, UNTRUSTED)))
    }

    /// `isGitRepo(path)`: `git rev-parse --is-inside-work-tree` says true.
    pub async fn is_git_repo(&self, path: &str) -> bool {
        if path.is_empty() || path.contains('\0') {
            return false;
        }
        matches!(self.wt_read(path, &["rev-parse", "--is-inside-work-tree"]).await, Ok(out) if js_trim(&out) == "true")
    }

    /// Whether `path` is the top folder of its repository. A worktree always holds the whole repository, so for a project in a
    /// subfolder it is another place than the project.
    pub async fn is_repo_root(&self, path: &str) -> bool {
        matches!(self.wt_read(path, &["rev-parse", "--show-prefix"]).await, Ok(out) if js_trim(&out).is_empty())
    }

    /// Whether the repository at `path` has a commit: a worktree starts from its HEAD.
    pub async fn has_commits(&self, path: &str) -> bool {
        self.wt_read(path, &["rev-parse", "--verify", "--quiet", "HEAD"]).await.is_ok()
    }

    /// `branchTip(repo, branch)`: the commit of `refs/heads/<branch>`, '' when there is none.
    async fn branch_tip(&self, repo: &str, branch: &str) -> String {
        if branch.is_empty() {
            return String::new();
        }
        let r = format!("refs/heads/{branch}");
        match self.wt_read(repo, &["rev-parse", "--verify", "--quiet", &r]).await {
            Ok(out) => js_trim(&out).to_string(),
            Err(_) => String::new(),
        }
    }

    /// `createWorktree(projectPath, name)`: `<parent>/<repo>-wt-<slug>` on the new branch `mc/<slug>` from HEAD; a taken
    /// folder or branch moves on to `<slug>-2` ... `<slug>-99`.
    pub async fn create_worktree(&self, project_path: &str, name: &str) -> Result<Worktree, String> {
        self.create_chosen_worktree(project_path, name, |_| ()).await
    }

    /// [`Git::create_worktree`] whose caller hears where the worktree will be before anything is made.
    pub async fn create_chosen_worktree(
        &self,
        project_path: &str,
        name: &str,
        chosen: impl FnOnce(&Worktree) + Send,
    ) -> Result<Worktree, String> {
        for i in 1..100 {
            let (path, branch) = candidate(project_path, name, i);
            if Path::new(&path).exists() || !self.branch_tip(project_path, &branch).await.is_empty() {
                continue;
            }
            let worktree = Worktree { path, branch, adopted: None };
            chosen(&worktree);
            let add = ["worktree", "add", "-b", &worktree.branch, &worktree.path, "HEAD"];
            self.wt_write(project_path, None, &add).await.map_err(|e| e.text())?;
            return Ok(worktree);
        }
        Err(NO_FREE_NAME.into())
    }

    /// `listedWorktree(projectPath, path)`: git's entry of this folder (both sides in their canonical spelling: an 8.3 short
    /// project path lists its worktrees under the long name), or None when git does not know it.
    async fn listed_worktree(&self, project_path: &str, path: &str) -> Result<Option<ListedWorktree>, WtError> {
        let want = canonical_path(path);
        let out = self.wt_read(project_path, &["worktree", "list", "--porcelain"]).await?;
        Ok(find_listed(&out, |folder| canonical_path(folder) == want))
    }

    /// The other worktrees of the project with their folder in `path`. The status of `path` does not tell when the folder is
    /// ignored, like the ones agents make for their helpers, and removing `path` would delete what is in it.
    async fn worktrees_inside(&self, project_path: &str, path: &str) -> Result<Vec<String>, WtError> {
        let out = self.wt_read(project_path, &["worktree", "list", "--porcelain"]).await?;
        let own = canonical_path(path);
        let inside =
            |folder: &&str| canonical_path(folder) != own && paths::is_inside_path(path, folder) && Path::new(folder).exists();
        Ok(out.lines().filter_map(|l| l.strip_prefix("worktree ")).filter(inside).map(str::to_string).collect())
    }

    /// Whether another worktree of the project has its folder in `path`.
    pub async fn holds_worktrees(&self, project_path: &str, path: &str) -> Result<bool, String> {
        self.worktrees_inside(project_path, path).await.map(|inside| !inside.is_empty()).map_err(|e| e.text())
    }

    /// `inspectWorktree(projectPath, wt)`: what removing it would lose (see [`WorktreeInspection`]). HEAD of the project is
    /// the base of `unmerged` on purpose: it is what `git branch -d` checks for a branch without an upstream.
    pub async fn inspect_worktree(&self, project_path: &str, wt: &Worktree) -> Result<WorktreeInspection, String> {
        self.inspect(project_path, wt).await.map(|found| found.inspection).map_err(|e| e.text())
    }

    /// `git status` with every untracked file and every ignored entry.
    async fn full_status(&self, project_path: &str, path: &str) -> Result<String, WtError> {
        let status =
            ["status", "--porcelain=v1", "-z", "--untracked-files=all", "--ignored=matching", "--ignore-submodules=none"];
        let quiet = self.kept_quiet(project_path, path).await?;
        let args = [quiet.iter().map(String::as_str).collect(), LONG_PATHS.to_vec(), status.to_vec()].concat();
        self.wt_git(path, &args, READ_TIMEOUT, Vec::new(), quiet.is_empty()).await
    }

    /// The entries of `status`, a listing of [`Git::full_status`], that are ignored and would be lost with the folder `path`.
    async fn lost_with(&self, path: &str, status: String) -> Result<Vec<String>, WtError> {
        let known = KnownFolders::of(&status, &self.wt_read(path, &["ls-files", "-z"]).await?);
        let doubtful = known.doubtful(&status).join("\0");
        let patterns = if doubtful.is_empty() {
            String::new()
        } else {
            // Without an answer they count as the user's. The command refuses to run with literal pathspecs.
            let args = ["--no-literal-pathspecs", "check-ignore", "-v", "-z", "--stdin"];
            self.wt_git(path, &args, READ_TIMEOUT, doubtful.into_bytes(), false).await.unwrap_or_default()
        };
        let root = PathBuf::from(path);
        on_disk(move || lost_ignored(&status, &known, &patterns, &root)).await
    }

    /// The submodules of the repository at `path` that have their files, also the ones inside them: relative paths.
    async fn submodules(&self, path: &str) -> Result<Vec<String>, WtError> {
        let mut found = Vec::new();
        let mut open = vec![String::new()];
        while let Some(parent) = open.pop() {
            let root = Path::new(path).join(&parent).to_string_lossy().into_owned();
            let listed = self.wt_read(&root, &["ls-files", "--stage", "-z"]).await?;
            let links = listed.split('\0').filter(|entry| entry.starts_with("160000 "));
            for (_, file) in links.filter_map(|entry| entry.split_once('\t')) {
                let sub = format!("{parent}{file}");
                if has_git(&Path::new(path).join(&sub).to_string_lossy()) {
                    open.push(format!("{sub}/"));
                    found.push(sub);
                }
            }
        }
        Ok(found)
    }

    /// Commits of the repository `git_dir` that would go with it: on no remote, and not cloned from one. The folder of its
    /// files may be gone, so git gets another one.
    async fn local_commits(&self, git_dir: &Path, folder: &str) -> Result<u64, WtError> {
        let (dir, files) = (format!("--git-dir={}", git_dir.display()), format!("--work-tree={folder}"));
        let cloned = cloned_commits(git_dir);
        let mut args = [&LONG_PATHS[..], &[&dir, &files]].concat();
        // The glob is the stash, when there is one. A HEAD without a commit is no error.
        args.extend(["rev-list", "--ignore-missing", "--count", "HEAD", "--branches", "--glob=refs/stas[h]", "--not"]);
        args.push("--remotes");
        args.extend(cloned.iter().map(String::as_str));
        args.push("--");
        Ok(count(&self.wt_read(folder, &args).await?))
    }

    /// Whether `path` is no worktree any more: without its `.git`, or with one that leads nowhere and unknown to the project
    /// (after a project was moved git still lists its worktrees and can repair them).
    pub async fn is_lost_worktree(&self, project_path: &str, path: &str) -> bool {
        !has_git(path) || (leads_nowhere(path) && matches!(self.listed_worktree(project_path, path).await, Ok(None)))
    }

    /// Whether the folder of `wt` is only what a removal left, with files in it and no commit to lose: nothing is left to
    /// remove but these files, which stay. Its branch goes.
    pub async fn leave_wreck(&self, project_path: &str, wt: &Worktree) -> Result<bool, String> {
        let Inspected { inspection, wreck, .. } = self.inspect(project_path, wt).await.map_err(|e| e.text())?;
        // The HEAD of a wreck is the one git lists: its registration is still there.
        if !wreck || !inspection.head.is_empty() || inspection.unmerged > 0 {
            return Ok(false);
        }
        if owns_branch(wt) && !inspection.tip.is_empty() {
            let _ = self.wt_write(project_path, None, &["branch", "-d", &wt.branch]).await;
        }
        Ok(true)
    }

    async fn inspect(&self, project_path: &str, wt: &Worktree) -> Result<Inspected, WtError> {
        let exists = Path::new(&wt.path).exists();
        // Without its own `.git` a folder in another repository would answer for that one.
        let wreck = exists && self.is_lost_worktree(project_path, &wt.path).await && !self.is_git_repo(&wt.path).await;
        let mut dirty = 0;
        let mut head = String::new();
        let mut ignored = Vec::new();
        let (mut submodule_commits, mut submodules, mut worktrees) = (0, false, Vec::new());
        if exists {
            worktrees = self.worktrees_inside(project_path, &wt.path).await?;
        }
        if exists && !wreck {
            let status = self.full_status(project_path, &wt.path).await?;
            dirty = count_dirty(&status).saturating_sub(untracked_links(&status, Path::new(&wt.path)));
            ignored = self.lost_with(&wt.path, status).await?;
            let git_dir = self.wt_read(&wt.path, &["rev-parse", "--absolute-git-dir"]).await?;
            let modules = Path::new(js_trim(&git_dir)).join("modules");
            let used = self.submodules(&wt.path).await?;
            submodules = !used.is_empty() || modules.is_dir();
            let mut git_dirs = vec![modules];
            for sub in &used {
                // The status above has its changed files, but neither its ignored ones nor its commits.
                let root = Path::new(&wt.path).join(sub);
                let at = root.to_string_lossy().into_owned();
                let status = self.full_status(project_path, &at).await?;
                // One that was not cloned by `git submodule` has its repository in its folder.
                git_dirs.extend(Some(root.join(".git")).filter(|dir| dir.is_dir()));
                let lost = self.lost_with(&at, status).await?;
                ignored.extend(lost.into_iter().map(|file| format!("{sub}/{file}")));
            }
            for git_dir in on_disk(move || repositories(git_dirs)).await?? {
                submodule_commits += self.local_commits(&git_dir, &wt.path).await?;
            }
            if let Ok(out) = self.wt_read(&wt.path, &["rev-parse", "--verify", "--quiet", "HEAD"]).await {
                head = js_trim(&out).to_string();
            }
        } else {
            if wreck {
                let root = PathBuf::from(&wt.path);
                let own = move || {
                    let entries = std::fs::read_dir(&root)?.collect::<std::io::Result<Vec<_>>>()?;
                    let names = entries.iter().map(|e| e.file_name()).filter(|name| name != ".git");
                    Ok::<_, std::io::Error>(names.filter(|name| is_own_work(&root, Path::new(name), false)).count())
                };
                dirty = on_disk(own).await?? as u64;
            }
            if let Some(listed) = self.listed_worktree(project_path, &wt.path).await? {
                head = listed.head;
            }
        }
        let base = match self.wt_read(project_path, &["rev-parse", "--abbrev-ref", "HEAD"]).await {
            Ok(out) if !js_trim(&out).is_empty() => js_trim(&out).to_string(),
            _ => "HEAD".to_string(),
        };
        let tip = self.branch_tip(project_path, &wt.branch).await;
        let mut unmerged = 0;
        if !tip.is_empty() {
            let r = format!("refs/heads/{}", wt.branch);
            let out = match self.wt_read(project_path, &["rev-list", "--count", &r, "--not", "HEAD"]).await {
                Ok(out) => out,
                // HEAD without commits: every commit counts
                Err(_) => self.wt_read(project_path, &["rev-list", "--count", &r]).await?,
            };
            unmerged = count(&out);
        }
        let mut detached = 0;
        if !head.is_empty() {
            let out =
                self.wt_read(project_path, &["rev-list", "--count", &head, "--not", "--branches", "--remotes", "--tags"]).await?;
            detached = count(&out);
        }
        let inspection = WorktreeInspection {
            exists,
            dirty,
            unmerged,
            detached,
            base,
            head,
            tip,
            ignored: ignored.len() as u64,
            ignored_names: ignored.into_iter().take(NAMED_IGNORED).collect(),
            submodule_commits,
            worktrees,
        };
        Ok(Inspected { inspection, wreck, submodules })
    }

    /// `removeWorktree(projectPath, wt, deleteBranch, confirmed)`: removes a worktree (and its branch, only when unimux
    /// created it). Inspects first, after the cell's terminal is gone:
    /// - other worktrees are inside it: [`WorktreeRemoveResult::Failed`], confirmed or not;
    /// - nothing to lose: removed without --force (with submodules git needs it), the branch deleted with -d (git itself
    ///   refuses to lose a commit);
    /// - work would be lost and `confirmed` is missing, or more appeared since: [`WorktreeRemoveResult::Unsafe`] with the new
    ///   inspection, nothing removed;
    /// - otherwise (the user accepted exactly this loss): --force, and -D for a branch with commits of its own.
    ///
    /// Links to folders are unlinked before git deletes the folder; when that fails, nothing is removed. When git stops
    /// halfway (a program holds a file), it has forgotten the worktree already: the rest of the folder is deleted here.
    ///
    /// The worktree goes first: git cannot delete a branch that is checked out in a worktree.
    pub async fn remove_worktree(
        &self,
        project_path: &str,
        wt: &Worktree,
        delete_branch: bool,
        confirmed: Option<&WorktreeInspection>,
    ) -> WorktreeRemoveResult {
        let drop_branch = delete_branch && owns_branch(wt);
        let Inspected { inspection, wreck, submodules } = match self.inspect(project_path, wt).await {
            Ok(i) => i,
            Err(e) => return WorktreeRemoveResult::Failed(e.text()),
        };
        if !inspection.worktrees.is_empty() {
            return WorktreeRemoveResult::Failed(HOLDS_WORKTREES.into());
        }
        let lossy = loses_work(&inspection, drop_branch);
        if lossy && confirmed.is_none_or(|c| grew_since(&inspection, c)) {
            return WorktreeRemoveResult::Unsafe(inspection);
        }
        let removed = if wreck {
            self.finish_removal(project_path, &wt.path).await
        } else if inspection.exists {
            self.remove_folder(project_path, &wt.path, lossy || submodules).await
        } else {
            self.unregister(project_path, &wt.path).await.map(|()| None).map_err(|e| e.text())
        };
        let left = match removed {
            Ok(left) => left,
            Err(e) => return WorktreeRemoveResult::Failed(e),
        };
        if drop_branch && !inspection.tip.is_empty() {
            let flag = if inspection.unmerged > 0 { "-D" } else { "-d" };
            if let Err(e) = self.wt_write(project_path, None, &["branch", flag, &wt.branch]).await {
                return WorktreeRemoveResult::Branch(e.text());
            }
        }
        left.map_or(WorktreeRemoveResult::Ok, WorktreeRemoveResult::Folder)
    }

    /// Removes `wt` when git was stopped before its files were there: nobody can have worked in it, and what git says about it
    /// (every file it did not get to is deleted) would keep it for good. `None` for any other worktree. Whoever calls it made
    /// `wt`, and nothing makes it now.
    pub async fn remove_unfinished_worktree(&self, project_path: &str, wt: &Worktree) -> Option<WorktreeRemoveResult> {
        self.listed_worktree(project_path, &wt.path).await.ok()?.filter(|listed| listed.unfinished)?;
        if let Err(error) = self.unlink_worktree_links(&wt.path, true).await {
            return Some(WorktreeRemoveResult::Failed(error));
        }
        // Twice: also a locked one. The lock stays until it is gone, so the next try knows it again.
        let args = [&LONG_PATHS[..], &["worktree", "remove", "--force", "--force", &wt.path]].concat();
        let mut left = None;
        if let Err(error) = self.wt_write(project_path, Some(&wt.path), &args).await {
            let is_listed = async || !matches!(self.listed_worktree(project_path, &wt.path).await, Ok(None));
            if has_git(&wt.path) && is_listed().await {
                return Some(WorktreeRemoveResult::Failed(error.text()));
            }
            left = delete_folder(&wt.path).await.err();
            if is_listed().await {
                let _ = self.wt_write(project_path, Some(&wt.path), &args).await;
            }
        }
        self.drop_spare_branch(project_path, wt).await;
        Some(left.map_or(WorktreeRemoveResult::Ok, WorktreeRemoveResult::Folder))
    }

    /// Removes what is left of `wt` when git no longer knows it: told to stop while it made `wt`, git deletes the registration
    /// first and then the files, and may be killed before it is through. `None` while git can still answer for the folder.
    /// Only for a worktree the caller asked for and never got: the files of any other wreck may be work.
    pub async fn remove_unfinished_wreck(&self, project_path: &str, wt: &Worktree) -> Option<WorktreeRemoveResult> {
        if !Path::new(&wt.path).exists() || !self.is_lost_worktree(project_path, &wt.path).await {
            return None;
        }
        let left = match self.finish_removal(project_path, &wt.path).await {
            Ok(left) => left,
            Err(error) => return Some(WorktreeRemoveResult::Failed(error)),
        };
        self.drop_spare_branch(project_path, wt).await;
        Some(left.map_or(WorktreeRemoveResult::Ok, WorktreeRemoveResult::Folder))
    }

    /// Deletes the branch of an unfinished worktree, unless it has a commit that is nowhere else.
    async fn drop_spare_branch(&self, project_path: &str, wt: &Worktree) {
        if owns_branch(wt) && self.is_branch_spare(project_path, &wt.branch).await {
            let _ = self.wt_write(project_path, None, &["branch", "-D", &wt.branch]).await;
        }
    }

    /// Whether every commit of `branch` is somewhere else too.
    async fn is_branch_spare(&self, project_path: &str, branch: &str) -> bool {
        let (tip, others) = (format!("refs/heads/{branch}"), format!("--exclude={branch}"));
        let args = ["rev-list", "--count", &tip, "--not", "HEAD", &others, "--branches", "--remotes", "--tags"];
        self.wt_read(project_path, &args).await.is_ok_and(|out| js_trim(&out) == "0")
    }

    /// `git worktree remove`; why the folder stayed, when only that did.
    async fn remove_folder(&self, project_path: &str, path: &str, force: bool) -> Result<Option<String>, String> {
        if self.listed_worktree(project_path, path).await.map_err(|e| e.text())?.is_none() {
            return Err(format!("'{path}' is not a working tree"));
        }
        self.unlink_worktree_links(path, force).await?;
        let mut args = LONG_PATHS.to_vec();
        args.extend(["worktree", "remove"]);
        if force {
            args.push("--force");
        }
        args.push(path);
        let Err(error) = self.wt_write(project_path, Some(path), &args).await else { return Ok(None) };
        let taken_apart = !has_git(path) || matches!(self.listed_worktree(project_path, path).await, Ok(None));
        if taken_apart { self.finish_removal(project_path, path).await } else { Err(error.text()) }
    }

    /// Deletes what an interrupted removal left; why the folder stayed, when it did.
    async fn finish_removal(&self, project_path: &str, path: &str) -> Result<Option<String>, String> {
        let left = delete_folder(path).await.err();
        self.unregister(project_path, path).await.map_err(|e| e.text())?;
        Ok(left)
    }

    /// Drops the registration of a worktree whose folder is gone, and only its own (`worktree prune` would also drop others
    /// on an unplugged drive).
    async fn unregister(&self, project_path: &str, path: &str) -> Result<(), WtError> {
        match self.listed_worktree(project_path, path).await? {
            Some(listed) => {
                self.wt_write(project_path, Some(&listed.folder), &["worktree", "remove", &listed.folder]).await.map(|_| ())
            }
            None => Ok(()),
        }
    }

    /// Unlinks the links to folders of a worktree git is about to delete, however deep they are. An unforced removal leaves
    /// the committed ones to git, which knows them as links: without them the worktree would count as changed.
    async fn unlink_worktree_links(&self, path: &str, force: bool) -> Result<(), String> {
        let root = PathBuf::from(path);
        let keep = if force {
            HashSet::new()
        } else {
            let listed = self.wt_read(path, &["ls-files", "--stage", "-z"]).await.map_err(|e| e.text())?;
            let links = listed.split('\0').filter(|entry| entry.starts_with("120000 "));
            let paths = links.filter_map(|entry| entry.split_once('\t'));
            // Joined part by part: the walk names the entries with the separators of the system.
            paths.map(|(_, file)| file.split('/').fold(root.clone(), |path, part| path.join(part))).collect()
        };
        let done = tokio::task::spawn_blocking(move || unlink_links(&root, usize::MAX, &keep)).await;
        done.map_err(|e| e.to_string())?.map(|_| ()).map_err(|e| e.to_string())
    }

    /// `currentBranch(path)` of worktree.ts: the branch checked out in a folder (None when detached or not a repository).
    pub async fn current_branch(&self, path: &str) -> Option<String> {
        let out = self.wt_read(path, &["rev-parse", "--abbrev-ref", "HEAD"]).await.ok()?;
        let branch = js_trim(&out);
        (!branch.is_empty() && branch != "HEAD").then(|| branch.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn insp(dirty: u64, unmerged: u64, detached: u64, head: &str, tip: &str) -> WorktreeInspection {
        let (base, head, tip) = ("main".into(), head.into(), tip.into());
        WorktreeInspection { exists: true, dirty, unmerged, detached, base, head, tip, ..Default::default() }
    }

    #[test]
    fn slug_like_the_reference() {
        assert_eq!(slug("Grid 1-2"), "grid-1-2");
        assert_eq!(slug("  --Hello, World!--  "), "hello-world");
        assert_eq!(slug("Zażółć gęślą"), "za-g-l");
        assert_eq!(slug("!!!"), "cell");
        assert_eq!(slug(""), "cell");
        assert_eq!(slug("ABC_def.9"), "abc-def-9");
        assert_eq!(slug("\u{212A}elvin"), "kelvin");
    }

    #[test]
    fn basename_and_candidates() {
        assert_eq!(basename("/home/me/proj/"), "proj");
        assert_eq!(basename("proj"), "proj");
        let (path, branch) = candidate(if cfg!(windows) { r"D:\Projekty\bot" } else { "/srv/bot" }, "Grid 1", 1);
        assert_eq!(branch, "mc/grid-1");
        assert_eq!(path, if cfg!(windows) { r"D:\Projekty\bot-wt-grid-1" } else { "/srv/bot-wt-grid-1" });
        let (path, branch) = candidate(if cfg!(windows) { r"D:\Projekty\bot\" } else { "/srv/bot/" }, "x", 3);
        assert_eq!(branch, "mc/x-3");
        assert_eq!(path, if cfg!(windows) { r"D:\Projekty\bot-wt-x-3" } else { "/srv/bot-wt-x-3" });
        if cfg!(windows) {
            assert_eq!(basename(r"C:\a\b"), "b");
            assert_eq!(candidate("D:/x/y", "n", 1).0, r"D:\x\y-wt-n");
        }
    }

    #[test]
    fn dirty_counts_skip_the_old_path_of_a_rename() {
        assert_eq!(count_dirty(""), 0);
        assert_eq!(count_dirty(" M a.txt\0?? b.txt\0"), 2);
        assert_eq!(count_dirty("R  new.txt\0old.txt\0A  c.txt\0"), 2);
        assert_eq!(count_dirty("C  copy.txt\0src.txt\0"), 1);
        // the old path of a rename is skipped even when it looks like an entry
        assert_eq!(count_dirty("R  n\0R  o.txt\0?? x\0"), 2);
        assert_eq!(count_dirty("?? x\0!! out/\0!! .env\0"), 1);
    }

    #[test]
    fn counts_read_like_number_or_zero() {
        assert_eq!(count("3\n"), 3);
        assert_eq!(count(""), 0);
        assert_eq!(count("x"), 0);
    }

    #[test]
    fn listed_worktrees_are_found_with_their_head() {
        let out = "worktree D:/p\nHEAD aaa\nbranch refs/heads/main\n\nworktree D:/p-wt-x\nHEAD bbb\nbranch refs/heads/mc/x\n\n";
        assert_eq!(
            find_listed(out, |f| f == "D:/p-wt-x"),
            Some(ListedWorktree { head: "bbb".into(), folder: "D:/p-wt-x".into(), unfinished: false })
        );
        let locked = |line: &str| find_listed(&format!("worktree D:/p\nHEAD aaa\n{line}\n\n"), |_| true).unwrap().unfinished;
        assert!(locked("locked initializing"));
        assert!(!locked("locked") && !locked("locked on a stick"));
        let crlf = out.replace('\n', "\r\n");
        assert_eq!(find_listed(&crlf, |f| f == "D:/p").map(|l| l.head), Some("aaa".into()));
        assert_eq!(find_listed(out, |f| f == "D:/q"), None);
    }

    #[test]
    fn safety_rules() {
        let wt = |branch: &str, adopted: Option<bool>| Worktree { path: "x".into(), branch: branch.into(), adopted };
        assert!(owns_branch(&wt("mc/a", None)));
        assert!(owns_branch(&wt("mc/a", Some(false))));
        assert!(!owns_branch(&wt("mc/a", Some(true))));
        assert!(!owns_branch(&wt("feature", None)));
        assert!(!owns_branch(&wt("", None)));

        assert!(!loses_work(&insp(0, 3, 0, "h", "t"), false));
        assert!(loses_work(&insp(0, 3, 0, "h", "t"), true));
        assert!(loses_work(&insp(1, 0, 0, "h", "t"), false));
        assert!(loses_work(&insp(0, 0, 1, "h", "t"), false));
        let files = WorktreeInspection { ignored: 1, ..insp(0, 0, 0, "h", "t") };
        let commits = WorktreeInspection { submodule_commits: 1, ..insp(0, 0, 0, "h", "t") };
        assert!(loses_work(&files, false) && loses_work(&commits, false));

        let c = insp(2, 1, 0, "h", "t");
        assert!(!grew_since(&insp(2, 1, 0, "h", "t"), &c));
        assert!(!grew_since(&insp(1, 0, 0, "h", "t"), &c));
        assert!(grew_since(&insp(3, 1, 0, "h", "t"), &c));
        assert!(grew_since(&insp(2, 2, 0, "h", "t"), &c));
        assert!(grew_since(&insp(2, 1, 1, "h", "t"), &c));
        assert!(grew_since(&insp(2, 1, 0, "h2", "t"), &c));
        assert!(grew_since(&insp(2, 1, 0, "h", "t2"), &c));
        assert!(grew_since(&WorktreeInspection { ignored: 1, ..c.clone() }, &c));
        assert!(grew_since(&WorktreeInspection { submodule_commits: 1, ..c.clone() }, &c));
    }

    #[test]
    fn wire_forms() {
        let wt: Worktree = serde_json::from_value(serde_json::json!({"path": "p", "branch": "mc/x"})).unwrap();
        assert_eq!(serde_json::to_value(&wt).unwrap(), serde_json::json!({"path": "p", "branch": "mc/x"}));
        let i = insp(1, 2, 3, "h", "t");
        assert_eq!(
            WorktreeRemoveResult::Unsafe(i.clone()).to_json(),
            serde_json::json!({"ok": false, "code": "unsafe", "error": "unsafe", "inspection": {
                "exists": true, "dirty": 1, "unmerged": 2, "detached": 3, "base": "main", "head": "h", "tip": "t",
                "ignored": 0, "ignoredNames": [], "submoduleCommits": 0, "worktrees": []
            }})
        );
        assert_eq!(WorktreeRemoveResult::Ok.to_json(), serde_json::json!({"ok": true}));
        assert_eq!(WorktreeRemoveResult::Branch("e".into()).to_json()["code"], "branch");
        assert_eq!(WorktreeRemoveResult::Folder("e".into()).to_json()["code"], "folder");
    }

    #[test]
    fn error_text_like_git_error() {
        let e = WtError { stderr: "\nfatal: a\n\nb\r\nc\nd\n".into(), message: "Command failed".into(), timed_out: false };
        assert_eq!(e.text(), "fatal: a\nb\nc");
        let stderr = "Preparing worktree (new branch 'mc/x')\nUpdating files:  50% (1/2)\rUpdating files: 100% (2/2), done.\nhint: y\nfatal: a\n";
        let e = WtError { stderr: stderr.into(), message: "Command failed".into(), timed_out: false };
        assert_eq!(e.text(), "Preparing worktree (new branch 'mc/x')\nfatal: a");
        let e = WtError { stderr: "  ".into(), message: "Command failed: git x".into(), timed_out: false };
        assert_eq!(e.text(), "Command failed: git x");
        let e = WtError { stderr: "x".into(), message: String::new(), timed_out: true };
        assert_eq!(e.text(), TIMEOUT_MESSAGE);
    }

    fn link(target: &Path, at: &Path) {
        #[cfg(windows)]
        junction::create(target, at).unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(target, at).unwrap();
    }

    #[test]
    fn unlink_junctions_removes_links_not_targets() {
        let root = tempfile::tempdir().unwrap();
        let target = root.path().join("shared-node-modules");
        std::fs::create_dir_all(target.join("pkg")).unwrap();
        let wt = root.path().join("wt");
        std::fs::create_dir_all(wt.join("app")).unwrap();
        link(&target, &wt.join("app").join("node_modules"));
        assert_eq!(unlink_junctions(&wt, 3).unwrap(), 1);
        assert!(!wt.join("app").join("node_modules").exists());
        assert!(target.join("pkg").is_dir(), "the target must survive");
    }

    #[test]
    fn unlink_junctions_stops_at_the_depth_at_links_and_at_a_linked_folder() {
        let root = tempfile::tempdir().unwrap();
        let (wt, target, gone) = (root.path().join("wt"), root.path().join("target"), root.path().join("gone"));
        for dir in [&wt.join("a/b"), &target, &gone] {
            std::fs::create_dir_all(dir).unwrap();
        }
        link(&gone, &target.join("inner"));
        link(&target, &wt.join("top"));
        link(&gone, &wt.join("a/b/deep"));
        std::fs::remove_dir(&gone).unwrap();

        assert!(unlink_junctions(&wt.join("top"), 3).is_err(), "the folder is a link itself");
        assert_eq!(unlink_junctions(&wt, 2).unwrap(), 1);
        assert!(is_dir_link(&target.join("inner")), "a link behind a link stays");
        assert!(is_dir_link(&wt.join("a/b/deep")));
        assert_eq!(unlink_junctions(&wt, 3).unwrap(), 1, "a link whose target is gone goes too");
        assert!(!is_dir_link(&wt.join("a/b/deep")));
        assert_eq!(unlink_junctions(&root.path().join("missing"), 3).unwrap(), 0);
    }
}
