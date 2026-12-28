//! git runner, caches, parsers, trust, mutations, worktrees, GitHub publish (G1-G4)
//!
//! G1: the runner on unimux-exec ([`runner`]), the caches ([`cache`]), the canonical folder spelling ([`paths`]), the text
//! helpers of the error messages ([`text`]) and the core of the `Git` class of src/main/git.ts ([`Git`]): running git with the
//! stale-lock release, the repository root and git directory caches, the generation counter, the in-flight dedupe of identical
//! reads and `probe`.
//!
//! G2: src/shared/git.ts ([`shared`]: types, request validation, clone checks, output parsers, commit graph, panel paths),
//! src/shared/gitTrust.ts and `GitTrustStore` ([`trust`]), the trust part of `Git` (scan, trust state, trust info, grant,
//! revoke, the one-use request ids), the worktree list with `resolveDir`, and the request pipeline of src/main/gitHandler.ts
//! ([`handler`]). Reads and mutations (G3) and worktree creation / removal (G4) build on it; the commands are registered in
//! `unimux-app/src/commands/git.rs`.
//!
//! G3: the reads (status with the push target and remote caches, log, show, diff with the untracked-file confinement,
//! branches), the mutations (one per repository at a time, one use per request id, never in a repository larger than the
//! project, only when trusted: fetch, pull, push to the confirmed target, stage, unstage, commit, checkout), the network
//! runs with the GitHub sign-in and the retry without it, and the git half of "Publish to GitHub" ([`ops`]).
//!
//! G4: worktrees for cells ([`worktree`]: create, inspect, safe removal, current branch, is-repo; also the automation's API),
//! clone with the shared network run and the busy set ([`clone`]), `git init` and the Git install plan ([`setup`]).

pub mod cache;
pub mod clone;
pub mod handler;
pub mod js;
pub mod ops;
pub mod paths;
pub mod runner;
pub mod setup;
pub mod shared;
pub mod text;
pub mod trust;
#[cfg(test)]
mod waits_tests;
pub mod worktree;

use std::collections::HashMap;
use std::future::Future;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};

use futures::StreamExt;
use futures::future::BoxFuture;
use parking_lot::Mutex;
use serde::Serialize;

pub use cache::{CACHE_LIMIT, Generation, Inflight, Lru};
pub use clone::{BusySet, GitOpResult};
pub use ops::{PublishInfo, PublishPushed};
pub use runner::{GitErrorCode, GitFailure, GitOptions, GitResult, RemoteAuth, RunOptions, RunOutput, Runner, result_json};
pub use shared::{GitTrustInfo, GitWorktree, TrustState};
use trust::{LocalRemote, ScopedEntry};
pub use trust::{RepoScan, TrustStore};
pub use worktree::{Worktree, WorktreeInspection, WorktreeRemoveResult};

/// How long a request id is remembered as used (`consume` of git.ts).
pub const REQUEST_ID_TTL: Duration = Duration::from_secs(10 * 60);
/// `'To żądanie zostało już wykonane.'`
pub const ALREADY_DONE: &str = "To żądanie zostało już wykonane.";
/// `'To nie jest worktree tego repozytorium.'`
pub const NOT_A_WORKTREE: &str = "To nie jest worktree tego repozytorium.";

/// How long the repository root of a folder is remembered.
pub const ROOT_TTL: Duration = Duration::from_millis(5000);
/// How long a configuration scan is reused for display (G2).
pub const SCAN_TTL: Duration = Duration::from_millis(3000);
/// How long the worktree list of a repository answers where a read of one of them runs (a change always asks git).
pub const WORKTREES_TTL: Duration = Duration::from_millis(3000);
/// How long a status that already reads the files also answers those who ask now. Longer than two views that ask at once need,
/// shorter than what lies between the two looks after an agent's turn.
pub const STATUS_SHARE: Duration = Duration::from_millis(300);
/// How long a push target and the remote list are reused while the local configuration file is unchanged (G3).
pub const PUSH_TARGET_TTL: Duration = Duration::from_millis(30_000);
/// How long the banner waits for the folder of a remote, which may be on a drive that is not there. A push waits longer.
const REMOTE_FOLDER_TIMEOUT: Duration = Duration::from_millis(1000);
/// How long a folder that did not answer is not asked again for the banner: Windows looks for a drive for 20 seconds.
const REMOTE_AWAY_TTL: Duration = Duration::from_secs(60);
/// `EXISTS_TIMEOUT_MS` of src/main/fsProbe.ts.
pub const EXISTS_TIMEOUT: Duration = Duration::from_millis(4000);

/// The git directory of a checkout and the one it shares with its other worktrees (config, hooks and the write lock live there).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GitDirs {
    pub git_dir: String,
    pub common_dir: String,
}

/// `GitProbe` of src/shared/git.ts.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum GitProbe {
    Repo,
    NoGit,
    NoRepo,
}

/// `pathExists` of src/main/fsProbe.ts: false for an empty path or one with NUL, and after `timeout` (a folder on an offline
/// share can make the check hang for many seconds).
pub async fn path_exists(path: &str, timeout: Duration) -> bool {
    if path.is_empty() || path.contains('\0') {
        return false;
    }
    let owned = path.to_string();
    let check = tokio::task::spawn_blocking(move || access_exists(&owned));
    matches!(tokio::time::timeout(timeout, check).await, Ok(Ok(true)))
}

/// `fs.access(path)` (F_OK) of Node. On Windows libuv asks GetFileAttributesW, which looks at a junction or symbolic link
/// itself, so a link whose target is gone still exists (git then says it is no repository, like 1.1.4).
#[cfg(windows)]
fn access_exists(path: &str) -> bool {
    use std::os::windows::ffi::OsStrExt;
    use windows::Win32::Storage::FileSystem::{GetFileAttributesW, INVALID_FILE_ATTRIBUTES};
    use windows::core::PCWSTR;
    let wide: Vec<u16> = std::ffi::OsStr::new(path).encode_wide().chain(std::iter::once(0)).collect();
    // SAFETY: `wide` is a NUL-terminated UTF-16 string that lives across the call.
    unsafe { GetFileAttributesW(PCWSTR(wide.as_ptr())) != INVALID_FILE_ATTRIBUTES }
}

/// `fs.access(path)` (F_OK) of Node: access(2) follows links, like stat.
#[cfg(not(windows))]
fn access_exists(path: &str) -> bool {
    std::fs::metadata(path).is_ok()
}

/// The core of the Git panel's engine (src/main/git.ts `class Git`, the parts below trust).
pub struct Git {
    runner: Runner,
    roots: Mutex<Lru<String, (String, Instant)>>,
    /// The git directories of a root, with the mark ([`trust::place_mark`]) of the repository they were read from.
    dirs: Mutex<Lru<String, (GitDirs, String)>>,
    scans: Mutex<Lru<String, (RepoScan, Instant, String)>>,
    seen: Mutex<HashMap<String, Instant>>,
    trust: Arc<TrustStore>,
    generation: Generation,
    inflight: Inflight,
    /// The repositories (canonical common git directory) and clone targets a write runs in right now.
    busy: clone::BusySet,
    /// Where a push of a branch goes, per `root\0branch`, with when it was read and the local configuration stamp (status only).
    push_targets: Mutex<Lru<String, Stamped<Option<shared::GitPushTarget>>>>,
    /// The remote names per root, with when they were read and the local configuration stamp (status only).
    remote_lists: Mutex<Lru<String, Stamped<Vec<String>>>>,
    /// The folders of git's worktree list, per project folder, with when they were read (reads only).
    worktree_lists: Mutex<Lru<String, (Vec<String>, Instant)>>,
    /// What git said of the configuration of a submodule or a remote, per git directory, with the fingerprint of the files.
    configs: Mutex<Lru<String, (String, Vec<ScopedEntry>)>>,
    /// The last look at the repository in the folder of a remote (display only); None: the folder did not answer.
    remote_looks: Mutex<Lru<String, (Option<RepoScan>, Instant)>>,
}

/// A repository to look at.
struct Place {
    root: String,
    dirs: GitDirs,
    part: Part,
    /// For what is in or beside another repository: the fingerprint of the user's own configuration, when it is the same for
    /// each repository.
    outside: Option<String>,
}

/// What the banner says of a repository: the scan of itself, with the ones of the repositories on this computer it pushes to.
struct Shown {
    state: TrustState,
    keys: Vec<String>,
    hash: String,
    own: RepoScan,
    /// Folder and scan of the remotes that can start something.
    remotes: Vec<(String, RepoScan)>,
}

/// Which remotes to look at, and how.
#[derive(Clone, Copy)]
pub(crate) enum Remotes<'a> {
    /// All that answer in time; `fresh`: not what was seen a moment ago.
    Shown { fresh: bool },
    /// The one a push goes to, with those of the submodules it may push too: without an answer there is no push.
    Pushed(&'a str),
}

/// Which repository a look is at: the one of the project, a submodule of it, or one it pushes to.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Part {
    Repository,
    Submodule,
    Remote,
}

/// What a look at a repository found.
#[derive(Debug, Default)]
pub(crate) struct Findings {
    pub(crate) keys: Vec<String>,
    prints: Vec<String>,
    /// The prints that 1.2.8 had twice.
    repeated: Vec<String>,
    /// The local configuration, with the one of the submodules.
    pub(crate) config: Vec<trust::ConfigEntry>,
    remotes: Vec<LocalRemote>,
    is_partial: bool,
}

impl Findings {
    fn add_key(&mut self, key: String) {
        if !self.keys.contains(&key) {
            self.keys.push(key);
        }
    }

    /// A repository inside or beside the one looked at that git does not read: it counts as one that can start something.
    fn unreadable(error: GitFailure, key: &str) -> GitResult<Self> {
        let named = Self { keys: vec![key.into()], prints: vec!["unreadable".into()], ..Self::default() };
        if error.code == GitErrorCode::Failed { Ok(named) } else { Err(error) }
    }

    pub(crate) fn scan(&self) -> RepoScan {
        let (mut keys, mut prints) = (self.keys.clone(), self.prints.clone());
        js::js_sort(&mut keys);
        let hash = trust::fingerprint_hash(&mut prints);
        prints.extend(self.repeated.iter().cloned());
        let former_hash = trust::fingerprint_hash(&mut prints);
        RepoScan { keys, hash, former_hash, remotes: self.remotes.clone(), is_partial: self.is_partial }
    }
}

/// The lines of an answer of git that are paths: every other character can belong to a name.
fn path_lines(stdout: &str) -> Vec<&str> {
    one_path(stdout).split('\n').collect()
}

fn one_path(stdout: &str) -> &str {
    stdout.strip_suffix('\n').unwrap_or(stdout)
}

/// [`trust::place_mark`], off the async threads.
async fn mark_of(root: &str) -> String {
    let root = root.to_string();
    tokio::task::spawn_blocking(move || trust::place_mark(&root)).await.unwrap_or_default()
}

/// A cached answer, when it was read and the stamp of the local configuration file it was read under.
type Stamped<T> = (T, Instant, String);

impl Default for Git {
    fn default() -> Self {
        Self::new(GitOptions::default())
    }
}

impl Git {
    pub fn new(options: GitOptions) -> Self {
        let trust = Arc::new(TrustStore::new(options.trust_file.clone()));
        Self {
            runner: Runner::new(options),
            roots: Mutex::new(Lru::default()),
            dirs: Mutex::new(Lru::default()),
            scans: Mutex::new(Lru::default()),
            seen: Mutex::new(HashMap::new()),
            trust,
            generation: Generation::default(),
            inflight: Inflight::default(),
            busy: clone::BusySet::default(),
            push_targets: Mutex::new(Lru::default()),
            remote_lists: Mutex::new(Lru::default()),
            worktree_lists: Mutex::new(Lru::default()),
            configs: Mutex::new(Lru::default()),
            remote_looks: Mutex::new(Lru::default()),
        }
    }

    pub fn options(&self) -> &GitOptions {
        &self.runner.options
    }

    pub fn runner(&self) -> &Runner {
        &self.runner
    }

    /// The operations holding a repository or a clone target right now (`busy` of git.ts; G3's mutations share it).
    pub fn busy(&self) -> &BusySet {
        &self.busy
    }

    /// Runs git in `cwd` (see [`Runner::run`]); a killed write releases the stale `index.lock` of `cwd`'s known git directory.
    pub async fn run<S: AsRef<str>>(&self, cwd: &str, args: &[S], options: &RunOptions) -> GitResult<RunOutput> {
        self.runner
            .run(cwd, args, options, || self.dirs.lock().get(&cwd.to_string()).map(|(d, _)| PathBuf::from(&d.git_dir)))
            .await
    }

    /// A local read with the read timeout.
    pub fn read_options(&self) -> RunOptions {
        RunOptions::read(self.runner.options.read_timeout)
    }

    /// A read where git may start the programs of the repository: it can fetch what a partial clone left out.
    pub(crate) fn trusted_read_options(&self) -> RunOptions {
        RunOptions { may_fetch: true, ..self.read_options() }
    }

    /// A read that needs no trust. Where it failed in a partial clone, it may be for something that this one left out: then it
    /// runs once more and may fetch that, if git may start the programs of the repository.
    pub(crate) async fn open_read<S: AsRef<str>>(&self, root: &str, args: &[S], options: &RunOptions) -> GitResult<RunOutput> {
        let done = self.run(root, args, options).await;
        if !matches!(&done, Err(e) if e.code == GitErrorCode::Failed) {
            return done;
        }
        match self.state_of(root, false).await {
            Ok((TrustState::Safe | TrustState::Trusted, scan)) if scan.is_partial => {}
            _ => return done,
        }
        self.run(root, args, &RunOptions { may_fetch: true, ..options.clone() }).await
    }

    /// The current generation (part of the key of shared reads).
    pub fn generation(&self) -> u64 {
        self.generation.get()
    }

    /// Every write and trust change bumps it: reads that started before never answer a request made after.
    pub fn bump_generation(&self) -> u64 {
        self.generation.bump()
    }

    /// `shared(key, work)`: one run for every caller asking for the same key while it still runs. A panic of the work is a
    /// `failed` answer for the callers of that run (a rejected promise in git.ts); the next call runs afresh.
    pub fn shared<T, F>(&self, key: &str, work: F) -> impl Future<Output = GitResult<T>> + Send + 'static + use<T, F>
    where
        T: Clone + Send + Sync + 'static,
        F: Future<Output = GitResult<T>> + Send + 'static,
    {
        let run = self.inflight.shared(key, work);
        async move { run.await.unwrap_or_else(|e| Err(GitFailure::new(GitErrorCode::Failed, e.0))) }
    }

    /// The repository root of a folder (git's spelling); cached for [`ROOT_TTL`]. Fails with gone / not-repo / no-git.
    pub async fn root(&self, dir: &str) -> GitResult<String> {
        if let Some((root, at)) = self.roots.lock().get(&dir.to_string())
            && at.elapsed() < ROOT_TTL
        {
            return Ok(root.clone());
        }
        if !path_exists(dir, EXISTS_TIMEOUT).await {
            return Err(GitFailure::new(GitErrorCode::Gone, runner::GONE));
        }
        // The git directories come in the same answer: the scan that follows needs them, where it was the root that was asked.
        let mark = mark_of(dir).await;
        let ask = ["rev-parse", "--show-toplevel", "--absolute-git-dir", "--git-common-dir"];
        let out = match self.run(dir, &ask, &self.read_options()).await {
            Ok(out) => out,
            Err(e) if e.code == GitErrorCode::Failed && !e.message.to_ascii_lowercase().contains("dubious ownership") => {
                return Err(GitFailure::new(GitErrorCode::NotRepo, runner::NOT_REPO));
            }
            Err(e) => return Err(e),
        };
        let root = match path_lines(&out.stdout)[..] {
            [root, git_dir, common] => {
                // Asked in another folder, git can speak of another repository than in the root (`core.worktree`), and a relative
                // answer counts from that folder. Every command runs in the root, so `git_dirs` asks there then.
                if !mark.is_empty() && paths::same_path(dir, root) {
                    let dirs = GitDirs { git_dir: git_dir.to_string(), common_dir: paths::resolve(root, common) };
                    self.dirs.lock().remember(root.to_string(), (dirs, mark));
                }
                root.to_string()
            }
            // A folder with a line break in its name.
            _ => {
                let out = self.run(dir, &["rev-parse", "--show-toplevel"], &self.read_options()).await?;
                one_path(&out.stdout).to_string()
            }
        };
        if root.is_empty() {
            return Err(GitFailure::new(GitErrorCode::NotRepo, runner::NOT_REPO));
        }
        self.roots.lock().remember(dir.to_string(), (root.clone(), Instant::now()));
        Ok(root)
    }

    /// The git directory of this checkout and the common one, remembered while the folder holds the same repository: the hooks
    /// that the trust is about are looked for there.
    pub async fn git_dirs(&self, root: &str) -> GitResult<GitDirs> {
        let mark = mark_of(root).await;
        if let Some((dirs, of)) = self.dirs.lock().get(&root.to_string())
            && *of == mark
        {
            return Ok(dirs.clone());
        }
        let out = self.run(root, &["rev-parse", "--absolute-git-dir", "--git-common-dir"], &self.read_options()).await?;
        let (git_dir, common) = match path_lines(&out.stdout)[..] {
            [git_dir, common] => (git_dir.to_string(), common.to_string()),
            // A folder with a line break in its name.
            _ => {
                let git_dir = self.run(root, &["rev-parse", "--absolute-git-dir"], &self.read_options()).await?;
                let common = self.run(root, &["rev-parse", "--git-common-dir"], &self.read_options()).await?;
                (one_path(&git_dir.stdout).to_string(), one_path(&common.stdout).to_string())
            }
        };
        if git_dir.is_empty() {
            return Err(GitFailure::new(GitErrorCode::NotRepo, runner::NOT_REPO));
        }
        let common_dir = paths::resolve(root, if common.is_empty() { &git_dir } else { &common });
        let dirs = GitDirs { git_dir, common_dir };
        if !mark.is_empty() {
            self.dirs.lock().remember(root.to_string(), (dirs.clone(), mark));
        }
        Ok(dirs)
    }

    /// Forgets the cached root of a folder (after a write, a clone or an init).
    pub fn forget_root(&self, dir: &str) {
        self.roots.lock().remove(&dir.to_string());
    }

    /// `probe(dir)`: is it a repository, is git missing, or neither.
    pub async fn probe(&self, dir: &str) -> GitProbe {
        match self.root(dir).await {
            Ok(_) => GitProbe::Repo,
            Err(e) if e.code == GitErrorCode::NoGit => GitProbe::NoGit,
            Err(_) => GitProbe::NoRepo,
        }
    }

    // ---------- trust (G2) ----------

    /// The trusted repositories (`git.trust` of git.ts).
    pub fn trust_store(&self) -> &TrustStore {
        &self.trust
    }

    /// Forgets the scan of a root (after a write changed its configuration).
    pub fn forget_scan(&self, root: &str) {
        self.scans.lock().remove(&root.to_string());
    }

    /// `scan(root, fresh)`: reads (and starts) nothing from the repository: its local and per-worktree configuration, the
    /// attributes files, the hooks, and the same of its submodules, as the list of risky keys and the fingerprint of exactly that
    /// configuration. Not of a remote on this computer ([`Self::remote_scans`]): only a push starts anything there. A scan of
    /// the last [`SCAN_TTL`] is reused unless `fresh`, while the files it read are the same.
    pub async fn scan(&self, root: &str, fresh: bool) -> GitResult<RepoScan> {
        let dirs = self.git_dirs(root).await?;
        let of = root.to_string();
        let mark = tokio::task::spawn_blocking(move || trust::scan_mark(&of, &dirs.git_dir, &dirs.common_dir)).await;
        let mark = mark.map_err(|e| GitFailure::new(GitErrorCode::Failed, e.to_string()))?;
        if !fresh
            && let Some((scan, at, of)) = self.scans.lock().get(&root.to_string())
            && at.elapsed() < SCAN_TTL
            && *of == mark
        {
            return Ok(scan.clone());
        }
        let scan = self.look(root, Part::Repository).await?.scan();
        self.scans.lock().remember(root.to_string(), (scan.clone(), Instant::now(), mark));
        Ok(scan)
    }

    /// What the repository at `root` can make git start.
    pub(crate) async fn look(&self, root: &str, part: Part) -> GitResult<Findings> {
        let dirs = self.git_dirs(root).await?;
        self.look_at(Place { root: root.to_string(), dirs, part, outside: None }).await
    }

    /// The whole configuration as git reads it in `place`.
    async fn config_of(&self, place: &Place, options: &RunOptions) -> GitResult<Vec<ScopedEntry>> {
        let print = |outside: String| {
            let dirs = place.dirs.clone();
            async move { tokio::task::spawn_blocking(move || trust::config_print(&dirs, &outside)).await.ok().flatten() }
        };
        let before = match &place.outside {
            Some(outside) => print(outside.clone()).await,
            None => None,
        };
        if let Some((of, config)) = self.configs.lock().get(&place.dirs.git_dir)
            && before.as_ref() == Some(of)
        {
            return Ok(config.clone());
        }
        // git finds the repository of a remote by its address, and one without files perhaps in no other way.
        let git_dir = (place.part == Part::Remote).then(|| format!("--git-dir={}", place.dirs.git_dir));
        let run = |args: &[&str]| {
            let args: Vec<String> = git_dir.iter().cloned().chain(args.iter().map(|arg| arg.to_string())).collect();
            async move { self.run(&place.root, &args, options).await }
        };
        let list = ["config", "--list", "--show-scope", "--show-origin", "-z"];
        let config = trust::parse_scoped_list(&run(&list).await?.stdout);
        if !config.iter().any(ScopedEntry::is_own) {
            // git also answers without the repository, when it does not trust its owner. This one fails then.
            run(&["config", "--local", "--list", "-z"]).await?;
        }
        if let (Some(before), Some(outside)) = (before, &place.outside)
            && !config.iter().any(|of| of.is_own() && trust::takes_in(&of.entry.key))
            && print(outside.clone()).await.as_ref() == Some(&before)
        {
            self.configs.lock().remember(place.dirs.git_dir.clone(), (before, config.clone()));
        }
        Ok(config)
    }

    fn look_at(&self, place: Place) -> BoxFuture<'_, GitResult<Findings>> {
        Box::pin(async move {
            let Place { root, dirs, part, .. } = &place;
            let (root, part) = (root.as_str(), *part);
            // Never cut off: the rest could hold anything. git goes on with a configuration of any size.
            let options = RunOptions { max_bytes: Some(runner::WRITE_OUTPUT_CAP), ..self.read_options() };
            let mut found = Findings::default();

            let config = self.config_of(&place, &options).await?;
            let mut local = trust::own_entries(&config);
            if part == Part::Submodule {
                // `git submodule` itself writes it, and it only says where the submodule is.
                let is_here = |value: &str| paths::same_path(&paths::resolve(&dirs.git_dir, value), root);
                local.retain(|entry| !entry.key.eq_ignore_ascii_case("core.worktree") || !is_here(&entry.value));
            }
            let risky = trust::dangerous_config_keys(&local);
            for key in &risky {
                found.add_key(key.clone());
            }
            let print = |entry: &trust::ConfigEntry| {
                risky.contains(&text::redact_secrets(&entry.key)).then(|| format!("config:{}={}", entry.key, entry.value))
            };
            found.prints.extend(local.iter().filter_map(print));
            if part == Part::Repository {
                let is_in = |origin: &str| config.iter().find(|of| of.is_own()).is_some_and(|first| first.origin == origin);
                found
                    .repeated
                    .extend(config.iter().filter(|of| of.is_own() && is_in(&of.origin)).filter_map(|of| print(&of.entry)));
            }

            // Attributes naming a driver that some configuration defines with a program (a hostile .gitattributes can use a
            // global driver). Files are read off the async threads (a folder can sit on a slow or scanned drive).
            let (r, c) = (root.to_string(), dirs.common_dir.clone());
            let attributes = tokio::task::spawn_blocking(move || trust::attribute_files(&r, &c)).await.unwrap_or_default();
            if !attributes.is_empty() {
                let everything: Vec<_> = config.iter().map(|of| of.entry.clone()).collect();
                for key in trust::configured_attribute_drivers(&attributes, &everything) {
                    found.prints.push(format!("attr:{key}"));
                    found.add_key(key);
                }
            }

            // Hooks git would run: any file that is not a ".sample". And the remotes that no configuration names.
            let common = PathBuf::from(&dirs.common_dir);
            let files =
                tokio::task::spawn_blocking(move || (trust::hook_fingerprints(&common), trust::old_remotes(&common))).await;
            let ((hook_keys, hook_prints), (old_keys, old_prints)) =
                files.map_err(|e| GitFailure::new(GitErrorCode::Failed, e.to_string()))?;
            if part != Part::Remote {
                old_keys.into_iter().for_each(|key| found.add_key(key));
                found.prints.extend(old_prints);
            }
            for key in hook_keys {
                found.add_key(key);
            }
            found.prints.extend(hook_prints);
            // Another folder of hooks: one that the repository names, or one inside it that the user's own configuration names.
            if let Some(shown) = self.hooks_path(&place, &config, &options).await? {
                let is_named = |key: &String| key.eq_ignore_ascii_case("core.hooksPath");
                // The hooks of a push run in the git directory.
                let from = if part == Part::Remote { &dirs.git_dir } else { root };
                let (repository, folder) = (PathBuf::from(root), paths::resolve(from, &shown));
                // Nothing here may connect to the server of a network path: that it is named already needs the trust.
                let is_elsewhere =
                    folder.starts_with(r"\\") && !folder.to_lowercase().starts_with(&paths::resolve(root, ".").to_lowercase());
                if is_elsewhere {
                    found.prints.push(format!("hooksPath:{shown}:network"));
                } else if found.keys.iter().any(is_named) || paths::is_inside_path(root, &folder) {
                    let read = move || trust::configured_hooks(&repository, &PathBuf::from(folder), &shown);
                    let hooks = tokio::task::spawn_blocking(read).await;
                    let (hook_keys, hook_prints) = hooks.map_err(|e| GitFailure::new(GitErrorCode::Failed, e.to_string()))?;
                    if !hook_prints.is_empty() && !found.keys.iter().any(is_named) {
                        found.add_key("core.hooksPath".into());
                    }
                    for key in hook_keys {
                        found.add_key(key);
                    }
                    found.prints.extend(hook_prints);
                }
            }

            if part != Part::Remote {
                let names = self.submodules_of(&place, &local, &options).await?;
                if !names.is_empty() {
                    let outside = place.outside.clone().or_else(|| trust::outside_print(&config));
                    self.look_at_submodules(root, names, outside, &mut found).await?;
                }
                found.remotes.extend(trust::local_remotes(root, &local));
            }
            found.is_partial = trust::is_partial_clone(&local);
            found.config.extend(local);
            Ok(found)
        })
    }

    /// The folder of the hooks by every configuration, as it is written there.
    async fn hooks_path(&self, place: &Place, config: &[ScopedEntry], options: &RunOptions) -> GitResult<Option<String>> {
        let Some(named) = config.iter().rev().find(|of| of.entry.key.eq_ignore_ascii_case("core.hooksPath")) else {
            return Ok(None);
        };
        let mut path = named.entry.value.clone();
        // git writes these out in its own way.
        if path.starts_with(['~', '%', ':']) {
            let git_dir = format!("--git-dir={}", place.dirs.git_dir);
            let args = [&git_dir, "config", "--type=path", "--get", "core.hooksPath"];
            path = match self.run(&place.root, &args, options).await {
                Ok(out) => out.stdout.trim_end_matches(['\r', '\n']).to_string(),
                Err(e) if e.code == GitErrorCode::Failed => String::new(),
                Err(e) => return Err(e),
            };
        }
        Ok(Some(path).filter(|path| !path.is_empty()))
    }

    /// The submodules that have their files.
    async fn submodules_of(&self, place: &Place, local: &[trust::ConfigEntry], options: &RunOptions) -> GitResult<Vec<String>> {
        let is_long = local.iter().any(|e| e.key.eq_ignore_ascii_case("extensions.objectformat") && e.value == "sha256");
        let git_dir = PathBuf::from(&place.dirs.git_dir);
        let read = move || trust::submodules_in_index(&git_dir, if is_long { 32 } else { 20 });
        let names = match tokio::task::spawn_blocking(read).await.ok().flatten() {
            Some(names) => names,
            None => {
                let listed = self.run(&place.root, &["ls-files", "--stage", "-z"], options).await?.stdout;
                let links = listed.split('\0').filter(|entry| entry.starts_with("160000 "));
                links.filter_map(|entry| entry.split_once('\t')).map(|(_, name)| name.to_string()).collect()
            }
        };
        if names.is_empty() {
            return Ok(names);
        }
        let root = place.root.clone();
        let is_used = move |name: &String| std::path::Path::new(&paths::resolve(&root, name)).join(".git").exists();
        let used = tokio::task::spawn_blocking(move || names.into_iter().filter(is_used).collect()).await;
        used.map_err(|e| GitFailure::new(GitErrorCode::Failed, e.to_string()))
    }

    /// Git goes into the submodules that have their files, with what their own configuration says.
    async fn look_at_submodules(
        &self,
        root: &str,
        names: Vec<String>,
        outside: Option<String>,
        found: &mut Findings,
    ) -> GitResult<()> {
        let mut looks = futures::stream::iter(names.into_iter().map(|name| {
            let (root, outside) = (paths::resolve(root, &name), outside.clone());
            async move {
                let inside = match self.git_dirs(&root).await {
                    Ok(dirs) => self.look_at(Place { root, dirs, part: Part::Submodule, outside }).await,
                    Err(e) => Err(e),
                };
                (name, inside)
            }
        }))
        .buffered(8);
        while let Some((name, inside)) = looks.next().await {
            let inside = inside.or_else(|e| Findings::unreadable(e, ".git"))?;
            for key in inside.keys {
                found.add_key(format!("{name}: {key}"));
            }
            found.prints.extend(inside.prints.into_iter().map(|print| format!("submodule:{name}:{print}")));
            found.config.extend(inside.config);
            let named = |remote: LocalRemote| LocalRemote { key: format!("{name}: {}", remote.key), name: None, ..remote };
            found.remotes.extend(inside.remotes.into_iter().map(named));
        }
        Ok(())
    }

    /// The remotes of `scan` on this computer that can start something: a push to such a repository runs the hooks of that one,
    /// and it can lie beside this one or in it. With the key that names the remote, its folder and its scan.
    async fn remote_scans(&self, scan: &RepoScan, which: Remotes<'_>) -> GitResult<Vec<(String, String, RepoScan)>> {
        let mut asked: Vec<LocalRemote> = Vec::new();
        for remote in &scan.remotes {
            let is_meant = match which {
                Remotes::Shown { .. } => true,
                Remotes::Pushed(name) => remote.name.as_deref().is_none_or(|of| of == name),
            };
            if is_meant && !asked.iter().any(|other| other.folder == remote.folder) {
                asked.push(remote.clone());
            }
        }
        let looks = asked.into_iter().map(|LocalRemote { key, folder, .. }| async move {
            let scan = self.remote_scan(&folder, which).await?;
            Ok((key, folder, scan))
        });
        let scans: Vec<_> = futures::stream::iter(looks).buffered(8).collect().await;
        let scans = scans.into_iter().collect::<GitResult<Vec<(String, String, Option<RepoScan>)>>>()?;
        let risky = |(key, folder, scan): (String, String, Option<RepoScan>)| Some((key, folder, scan?));
        Ok(scans.into_iter().filter_map(risky).filter(|(.., scan)| !scan.keys.is_empty()).collect())
    }

    /// The scan of the repository in the folder of a remote; None: there is none, or the banner does not wait for it.
    async fn remote_scan(&self, folder: &str, which: Remotes<'_>) -> GitResult<Option<RepoScan>> {
        let (is_push, is_fresh) = match which {
            Remotes::Shown { fresh } => (false, fresh),
            Remotes::Pushed(_) => (true, true),
        };
        if !is_push && let Some((scan, at)) = self.remote_looks.lock().get(&folder.to_string()) {
            let is_away = scan.is_none() && at.elapsed() < REMOTE_AWAY_TTL;
            if is_away || (!is_fresh && scan.is_some() && at.elapsed() < SCAN_TTL) {
                return Ok(scan.clone());
            }
        }
        let of = folder.to_string();
        let find = tokio::task::spawn_blocking(move || trust::repository_at(&of));
        let limit = if is_push { EXISTS_TIMEOUT } else { REMOTE_FOLDER_TIMEOUT };
        let Ok(place) = tokio::time::timeout(limit, find).await else {
            self.remote_looks.lock().remember(folder.to_string(), (None, Instant::now()));
            return if is_push { Err(GitFailure::new(GitErrorCode::Timeout, runner::TIMED_OUT)) } else { Ok(None) };
        };
        let Some((root, dirs)) = place.map_err(|e| GitFailure::new(GitErrorCode::Failed, e.to_string()))? else {
            return Ok(None);
        };
        let scan = match self.look_at(Place { root, dirs, part: Part::Remote, outside: None }).await {
            Err(e) if e.code == GitErrorCode::Timeout && !is_push => None,
            found => Some(found.or_else(|e| Findings::unreadable(e, "HEAD"))?.scan()),
        };
        self.remote_looks.lock().remember(folder.to_string(), (scan.clone(), Instant::now()));
        Ok(scan)
    }

    /// What the banner says: the state of the repository and of the ones on this computer it pushes to.
    async fn shown(&self, root: &str, fresh: bool) -> GitResult<Shown> {
        let (mut state, own) = self.state_of(root, fresh).await?;
        let (mut keys, mut prints, mut remotes) = (own.keys.clone(), vec![own.hash.clone()], Vec::new());
        for (key, folder, scan) in self.remote_scans(&own, Remotes::Shown { fresh }).await? {
            let is_trusted = self.trust.get_remote(root, &folder).is_some_and(|hash| hash == scan.hash);
            state = match state {
                TrustState::Untrusted => TrustState::Untrusted,
                _ if is_trusted => TrustState::Trusted,
                _ => TrustState::Untrusted,
            };
            keys.extend(scan.keys.iter().map(|inside| format!("{key}: {inside}")));
            prints.push(format!("remote:{folder}:{}", scan.hash));
            remotes.push((folder, scan));
        }
        js::js_sort(&mut keys);
        let hash = if remotes.is_empty() { own.hash.clone() } else { trust::fingerprint_hash(&mut prints) };
        Ok(Shown { state, keys, hash, own, remotes })
    }

    /// The keys that the user is asked about for the trust, and the hash that [`Self::grant_trust_seen`] takes for them.
    pub async fn asked_trust(&self, root: &str) -> GitResult<(Vec<String>, String)> {
        self.shown(root, true).await.map(|shown| (shown.keys, shown.hash))
    }

    /// Fails with `untrusted` when one of the remotes on this computer could start something that the user did not trust for
    /// this repository.
    pub(crate) async fn require_trusted_remotes(&self, root: &str, which: Remotes<'_>) -> GitResult<()> {
        let scan = self.scan(root, false).await?;
        for (_, folder, scan) in self.remote_scans(&scan, which).await? {
            if self.trust.get_remote(root, &folder).is_none_or(|hash| hash != scan.hash) {
                return Err(GitFailure::new(GitErrorCode::Untrusted, runner::UNTRUSTED));
            }
        }
        Ok(())
    }

    /// `stateOf(root, fresh)`: safe (nothing to start), trusted (the user trusted exactly this configuration) or untrusted.
    pub async fn state_of(&self, root: &str, fresh: bool) -> GitResult<(TrustState, RepoScan)> {
        let scan = self.scan(root, fresh).await?;
        if scan.keys.is_empty() {
            return Ok((TrustState::Safe, scan));
        }
        let trusted = self.trust.get(root).is_some_and(|hash| scan.is_the(&hash));
        Ok((if trusted { TrustState::Trusted } else { TrustState::Untrusted }, scan))
    }

    /// `requireTrust(root, fresh)`: fails with `untrusted` unless git may start the repository's programs.
    pub async fn require_trust(&self, root: &str, fresh: bool) -> GitResult<()> {
        match self.state_of(root, fresh).await?.0 {
            TrustState::Untrusted => Err(GitFailure::new(GitErrorCode::Untrusted, runner::UNTRUSTED)),
            _ => Ok(()),
        }
    }

    /// `withinScope(scope, root)`: is the repository's root the project folder or inside it?
    pub fn within_scope(scope: &str, root: &str) -> bool {
        paths::is_inside_path(scope, root)
    }

    /// `trustInfo(dir, scope, cached)`: the trust state for the panel and the Files tree; `cached` (display only) accepts a
    /// scan of the last [`SCAN_TTL`]. Identical calls share one run.
    pub fn trust_info(
        self: &Arc<Self>,
        dir: &str,
        scope: Option<&str>,
        cached: bool,
    ) -> impl Future<Output = GitResult<GitTrustInfo>> + Send + 'static + use<> {
        let key = format!("trust\0{}\0{dir}\0{}\0{cached}", self.generation(), scope.unwrap_or(""));
        let (me, dir, scope) = (self.clone(), dir.to_string(), scope.map(str::to_string));
        self.shared(&key, async move { me.read_trust(&dir, scope.as_deref(), !cached).await })
    }

    /// `readTrust(dir, scope, fresh)`.
    pub async fn read_trust(&self, dir: &str, scope: Option<&str>, fresh: bool) -> GitResult<GitTrustInfo> {
        let root = self.root(dir).await?;
        let Shown { state, keys, hash, .. } = self.shown(&root, fresh).await?;
        let parent = match scope {
            Some(scope) if !scope.is_empty() => !Self::within_scope(scope, &root),
            _ => false,
        };
        Ok(GitTrustInfo { state, keys, root, parent, hash })
    }

    /// `grantTrust(dir, requestId, scope)`: "Trust this repository": scans again right now and remembers that exact
    /// configuration. Only the dedicated request calls this.
    pub async fn grant_trust(&self, dir: &str, request_id: &str, scope: Option<&str>) -> GitResult<GitTrustInfo> {
        self.grant_trust_seen(dir, request_id, scope, None).await
    }

    /// [`Self::grant_trust`] of the configuration with the hash `seen` only: another one stays `untrusted`.
    pub async fn grant_trust_seen(
        &self,
        dir: &str,
        request_id: &str,
        scope: Option<&str>,
        seen: Option<&str>,
    ) -> GitResult<GitTrustInfo> {
        self.consume(request_id)?;
        let root = self.root(dir).await?;
        let Shown { hash, own, remotes, .. } = self.shown(&root, true).await?;
        if seen.is_some_and(|seen| seen != hash) {
            return Err(GitFailure::new(GitErrorCode::Untrusted, runner::UNTRUSTED));
        }
        if !own.keys.is_empty() || !remotes.is_empty() {
            // The atomic write (fsync, rename retries) runs off the async workers; the call is awaited, so the grant is on
            // disk before the answer, like the synchronous write of 1.1.4.
            let (store, r) = (self.trust.clone(), root.clone());
            let write = move || {
                if !own.keys.is_empty() {
                    store.set(&r, &own.hash);
                }
                for (folder, scan) in remotes {
                    store.set_remote(&r, &folder, &scan.hash);
                }
            };
            let _ = tokio::task::spawn_blocking(write).await;
        }
        self.bump_generation();
        self.read_trust(dir, scope, true).await
    }

    /// `revokeTrust(dir, requestId, scope)`.
    pub async fn revoke_trust(&self, dir: &str, request_id: &str, scope: Option<&str>) -> GitResult<GitTrustInfo> {
        self.consume(request_id)?;
        let root = self.root(dir).await?;
        let (store, r) = (self.trust.clone(), root.clone());
        let _ = tokio::task::spawn_blocking(move || store.delete(&r)).await;
        self.bump_generation();
        self.read_trust(dir, scope, true).await
    }

    /// `consume(requestId)`: every mutation id works once; ids older than [`REQUEST_ID_TTL`] are forgotten.
    pub fn consume(&self, request_id: &str) -> GitResult<()> {
        let mut seen = self.seen.lock();
        seen.retain(|_, at| at.elapsed() <= REQUEST_ID_TTL);
        if seen.contains_key(request_id) {
            return Err(GitFailure::new(GitErrorCode::Invalid, ALREADY_DONE));
        }
        seen.insert(request_id.to_string(), Instant::now());
        Ok(())
    }

    // ---------- worktree list (G2; creation and removal are G4) ----------

    /// `worktrees(dir, projectPath, extra, prefer)`: git's own list, with what the project may pick (see
    /// [`shared::worktree_allowed`]) and which one is the project's folder and the preferred one (canonical paths).
    pub async fn worktrees(
        &self,
        dir: &str,
        project_path: Option<&str>,
        extra: &[String],
        prefer: Option<&str>,
    ) -> GitResult<Vec<GitWorktree>> {
        let started = self.generation();
        let root = self.root(dir).await?;
        let options = RunOptions { allow_truncate: true, ..self.read_options() };
        let out = self.open_read(&root, &["worktree", "list", "--porcelain"], &options).await?;
        let listed = shared::parse_worktrees(&out.stdout);
        {
            let mut lists = self.worktree_lists.lock();
            // A change that ran meanwhile forgot the lists: this older one must not come back.
            if self.generation() == started {
                lists.remember(dir.to_string(), (listed.iter().map(|w| w.path.clone()).collect(), Instant::now()));
            }
        }
        let project = project_path.map(paths::canonical_path);
        let extras: Vec<String> = extra.iter().map(|p| paths::canonical_path(p)).collect();
        let wanted = prefer.map(paths::canonical_path);
        Ok(listed
            .into_iter()
            .map(|w| {
                let real = paths::canonical_path(&w.path);
                GitWorktree {
                    allowed: project.as_deref().is_none_or(|p| shared::worktree_allowed(p, &real, &extras)),
                    is_project: project.as_deref() == Some(real.as_str()),
                    preferred: wanted.as_deref() == Some(real.as_str()),
                    ..w
                }
            })
            .collect())
    }

    /// `resolveDir(projectPath, worktree, extra)`: the folder to run in: the project folder, or one of the repository's
    /// worktrees named by the renderer (matched against git's own list and limited to the ones the project may use).
    pub async fn resolve_dir(&self, project_path: &str, worktree: Option<&str>, extra: &[String]) -> GitResult<String> {
        let Some(worktree) = worktree.filter(|w| !w.is_empty()) else { return Ok(project_path.to_string()) };
        let list = self.worktrees(project_path, Some(project_path), extra, None).await?;
        match list.into_iter().find(|w| paths::same_path(&w.path, worktree)) {
            Some(found) if found.allowed => Ok(found.path),
            _ => Err(GitFailure::new(GitErrorCode::Invalid, NOT_A_WORKTREE)),
        }
    }

    /// [`Self::resolve_dir`] for a request that only reads: git's list of the last [`WORKTREES_TTL`] will do where it holds the
    /// worktree. Whether the project may use that one is decided anew, and every "no" is git's own.
    pub async fn resolve_read_dir(&self, project_path: &str, worktree: Option<&str>, extra: &[String]) -> GitResult<String> {
        let listed = worktree.and_then(|worktree| {
            let lists = self.worktree_lists.lock();
            let (folders, _) = lists.get(&project_path.to_string()).filter(|(_, at)| at.elapsed() < WORKTREES_TTL)?;
            folders.iter().find(|folder| paths::same_path(folder, worktree)).cloned()
        });
        if let Some(folder) = listed {
            let extras: Vec<String> = extra.iter().map(|p| paths::canonical_path(p)).collect();
            if shared::worktree_allowed(&paths::canonical_path(project_path), &paths::canonical_path(&folder), &extras) {
                return Ok(folder);
            }
        }
        self.resolve_dir(project_path, worktree, extra).await
    }

    /// Forgets which worktrees there are (after a change that may add, move or remove one).
    pub(crate) fn forget_worktree_lists(&self) {
        self.bump_generation();
        self.worktree_lists.lock().retain(|_, _| false);
    }
}
