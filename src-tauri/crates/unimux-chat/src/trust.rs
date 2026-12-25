//! The folders the user trusts. A provider CLI runs programs that the files of its folder name (hooks, MCP servers, settings),
//! and the way Agent mode starts it skips its own question about that. So no session opens in a folder before the user said
//! yes to it here, or to Claude Code or Codex (their files are only read).
//!
//! Folders are compared by their real paths: a link in a trusted folder that leads out of it is not trusted.

use std::collections::HashMap;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::SystemTime;

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use unimux_core::json_file::write_private_file;
use unimux_providers::ProviderId;

use crate::ids::ThreadId;

/// The file in the data folder.
pub const TRUST_FILE: &str = "trusted-folders.json";

/// A folder the user has to say yes to first, with the files in it that name programs.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UntrustedFolder {
    /// The real path.
    pub path: String,
    pub files: Vec<String>,
}

/// Where a message of the user is about to go: to a thread, or to a new one in the folder of a project.
#[derive(Debug, Clone, Deserialize)]
#[serde(untagged, rename_all_fields = "camelCase")]
pub enum FolderPlace {
    Thread { thread_id: ThreadId },
    Project { project_id: String, provider: ProviderId },
}

impl UntrustedFolder {
    /// `None`: there is no such folder.
    pub fn of(folder: &Path) -> Option<UntrustedFolder> {
        let path = real_folder(folder)?;
        Some(UntrustedFolder { files: files_naming_programs(Path::new(&path)), path })
    }
}

/// Where the user's own answers and home are.
#[derive(Debug, Clone, Default)]
pub struct TrustPlaces {
    pub home: PathBuf,
    /// Claude Code's `.claude.json`.
    pub claude_json: PathBuf,
    /// Codex's `config.toml`.
    pub codex_config: PathBuf,
}

/// What a CLI's file says about folders, by [`spelling`]: trusted, or explicitly not.
type Answers = HashMap<String, bool>;

/// A CLI's file, read again when it changed.
struct AnswerFile {
    path: PathBuf,
    parse: fn(&str) -> Option<Answers>,
    last: Mutex<Option<(FileStamp, Arc<Answers>)>>,
}

type FileStamp = (Option<SystemTime>, u64);

impl AnswerFile {
    fn new(path: PathBuf, parse: fn(&str) -> Option<Answers>) -> AnswerFile {
        AnswerFile { path, parse, last: Mutex::new(None) }
    }

    /// Nothing when the file is missing or broken.
    fn answers(&self) -> Arc<Answers> {
        let Ok(meta) = std::fs::metadata(&self.path) else { return Arc::default() };
        let stamp = (meta.modified().ok(), meta.len());
        let mut last = self.last.lock();
        if let Some((of, answers)) = last.as_ref()
            && *of == stamp
        {
            return answers.clone();
        }
        let text = std::fs::read_to_string(&self.path).ok();
        let answers = Arc::new(text.and_then(|text| (self.parse)(&text)).unwrap_or_default());
        *last = Some((stamp, answers.clone()));
        answers
    }
}

pub struct FolderTrust {
    file: PathBuf,
    home: PathBuf,
    claude: AnswerFile,
    codex: AnswerFile,
    /// Real paths.
    folders: Mutex<Vec<String>>,
    /// Tests of other things run in folders nobody was asked about.
    #[cfg(any(test, feature = "testing"))]
    everything: bool,
}

impl FolderTrust {
    /// Reads `file`. A missing or broken one trusts nothing.
    pub fn open(file: PathBuf, places: TrustPlaces) -> FolderTrust {
        let folders = std::fs::read_to_string(&file).map(|text| folders_of(&text)).unwrap_or_default();
        FolderTrust {
            folders: Mutex::new(folders),
            file,
            home: real_folder(&places.home).map_or(places.home, PathBuf::from),
            claude: AnswerFile::new(places.claude_json, claude_answers),
            codex: AnswerFile::new(places.codex_config, codex_answers),
            #[cfg(any(test, feature = "testing"))]
            everything: false,
        }
    }

    #[cfg(any(test, feature = "testing"))]
    pub fn of_everything() -> FolderTrust {
        FolderTrust { everything: true, ..FolderTrust::open(PathBuf::new(), TrustPlaces::default()) }
    }

    /// Whether programs that the files of `folder` name may run.
    pub fn trusts(&self, folder: &Path) -> bool {
        #[cfg(any(test, feature = "testing"))]
        if self.everything {
            return true;
        }
        let Some(real) = real_folder(folder) else { return false };
        let real = Path::new(&real);
        // What a trusted folder says about the ones inside it, the nearest first.
        let around: Vec<&str> =
            real.ancestors().filter(|a| *a == real || !self.is_too_wide(a)).filter_map(Path::to_str).collect();
        {
            let folders = self.folders.lock();
            if around.iter().any(|a| folders.iter().any(|f| f == a)) {
                return true;
            }
        }
        let (claude, codex) = (self.claude.answers(), self.codex.answers());
        let answer = around.iter().map(|a| spelling(a)).find_map(|a| match (codex.get(&a), claude.get(&a)) {
            (Some(false), _) => Some(false),
            (Some(true), _) | (_, Some(true)) => Some(true),
            _ => None,
        });
        answer.unwrap_or(false)
    }

    /// The first folder the user has to trust before a session starts in `cwd`; `None`: it may start. A worktree unimux made
    /// takes the trust of its project. `runs_in_root`: the process of the provider itself runs in the folder of the project.
    pub fn missing(&self, cwd: &Path, project_root: Option<&Path>, runs_in_root: bool) -> Option<PathBuf> {
        let own_worktree = || project_root.filter(|root| is_own_worktree(cwd, root));
        let place = if self.trusts(cwd) { None } else { Some(own_worktree().unwrap_or(cwd)) };
        let root = project_root.filter(|_| runs_in_root);
        place.into_iter().chain(root).find(|folder| !self.trusts(folder)).map(Path::to_path_buf)
    }

    /// The user trusts the folder with the real path `path`, as [`UntrustedFolder`] named it. Refused when the path leads
    /// somewhere else by now.
    pub fn trust(&self, path: &str) -> io::Result<()> {
        if real_folder(Path::new(path)).as_deref() != Some(path) {
            return Err(io::Error::new(io::ErrorKind::NotFound, "the folder is gone or leads elsewhere now"));
        }
        self.change(|folders| {
            if !folders.iter().any(|f| f == path) {
                folders.push(path.to_string());
                folders.sort();
            }
        })
    }

    pub fn list(&self) -> Vec<String> {
        self.folders.lock().clone()
    }

    pub fn remove(&self, path: &str) -> io::Result<()> {
        self.change(|folders| folders.retain(|f| f != path))
    }

    /// Nothing changes when it cannot be saved.
    fn change(&self, change: impl FnOnce(&mut Vec<String>)) -> io::Result<()> {
        let mut folders = self.folders.lock();
        let mut next = folders.clone();
        change(&mut next);
        if next != *folders {
            let text = serde_json::to_string_pretty(&json!({ "version": 1, "folders": next }))?;
            write_private_file(&self.file, &text)?;
            *folders = next;
        }
        Ok(())
    }

    /// The home folder, what holds it and the root of a drive: trust in them says nothing about what is inside.
    fn is_too_wide(&self, folder: &Path) -> bool {
        let is_volume = cfg!(target_os = "macos") && folder.parent() == Some(Path::new("/Volumes"));
        folder.parent().is_none() || is_volume || self.home.starts_with(folder)
    }
}

/// The paths of the file; entries that are none are left out.
fn folders_of(text: &str) -> Vec<String> {
    let value: Value = serde_json::from_str(text).unwrap_or_default();
    let paths = value["folders"].as_array().into_iter().flatten().filter_map(Value::as_str);
    let mut folders: Vec<String> = paths.filter(|p| Path::new(p).is_absolute()).map(str::to_string).collect();
    folders.sort();
    folders.dedup();
    folders
}

fn claude_answers(text: &str) -> Option<Answers> {
    let value: Value = serde_json::from_str(text).ok()?;
    let accepted = value["projects"].as_object()?.iter().filter(|(_, p)| p["hasTrustDialogAccepted"] == true);
    Some(accepted.map(|(path, _)| (spelling(path), true)).collect())
}

fn codex_answers(text: &str) -> Option<Answers> {
    let value: toml::Table = toml::from_str(text).ok()?;
    let answer = |(path, project): (&String, &toml::Value)| match project.get("trust_level")?.as_str()? {
        "trusted" => Some((spelling(path), true)),
        "untrusted" => Some((spelling(path), false)),
        _ => None,
    };
    Some(value.get("projects")?.as_table()?.iter().filter_map(answer).collect())
}

/// How the CLIs' spellings of a folder compare: on Windows they write either separator and Codex lower case.
fn spelling(path: &str) -> String {
    let path = if cfg!(windows) { path.replace('\\', "/").to_lowercase() } else { path.to_string() };
    path.trim_end_matches('/').to_string()
}

/// The real path of a folder, without the `\\?\` of Windows. `None` also for a name that is no Unicode: written down it could
/// stand for another folder.
fn real_folder(path: &Path) -> Option<String> {
    let real = std::fs::canonicalize(path).ok().filter(|real| real.is_dir())?;
    let real = real.to_str()?;
    if let Some(share) = real.strip_prefix(r"\\?\UNC\") {
        return Some(format!(r"\\{share}"));
    }
    Some(real.strip_prefix(r"\\?\").unwrap_or(real).to_string())
}

/// Whether `folder` is, or is in, a worktree that unimux made for the project: `<project>-wt-<name>` beside it, which the
/// repository of the project itself knows. A folder cannot claim that alone.
fn is_own_worktree(folder: &Path, project: &Path) -> bool {
    let check = || {
        let (name, beside) = (project.file_name()?.to_str()?, std::fs::canonicalize(project.parent()?).ok()?);
        let prefix = spelling(&format!("{name}-wt-"));
        let folder = std::fs::canonicalize(folder).ok()?;
        let named = |a: &&Path| a.file_name().and_then(|n| n.to_str()).is_some_and(|n| spelling(n).starts_with(&prefix));
        let worktree = folder.ancestors().find(|a| a.parent() == Some(&beside)).filter(named)?;
        let link = worktree.join(".git");
        let git_dir = linked_git_dir(&link)?;
        let back = std::fs::read_to_string(git_dir.join("gitdir")).ok()?;
        let back = std::fs::canonicalize(git_dir.join(back.trim())).ok()?;
        Some(git_dir.parent()? == common_git_dir(project)?.join("worktrees") && back == std::fs::canonicalize(link).ok()?)
    };
    check().unwrap_or(false)
}

/// Where the `.git` file of a worktree or submodule points to.
fn linked_git_dir(file: &Path) -> Option<PathBuf> {
    let text = std::fs::read_to_string(file).ok()?;
    let to = text.strip_prefix("gitdir:")?.trim();
    std::fs::canonicalize(file.parent()?.join(to)).ok()
}

/// The git folder of the repository `folder` is in, shared by all its worktrees.
fn common_git_dir(folder: &Path) -> Option<PathBuf> {
    let folder = std::fs::canonicalize(folder).ok()?;
    let git = folder.ancestors().map(|a| a.join(".git")).find(|git| git.exists())?;
    if git.is_dir() {
        return std::fs::canonicalize(git).ok();
    }
    let git_dir = linked_git_dir(&git)?;
    match std::fs::read_to_string(git_dir.join("commondir")) {
        Ok(common) => std::fs::canonicalize(git_dir.join(common.trim())).ok(),
        Err(_) => Some(git_dir),
    }
}

/// The files that can name programs, in `folder` (relative) and up to the root of its repository (whole paths).
fn files_naming_programs(folder: &Path) -> Vec<String> {
    let top = folder.ancestors().find(|a| a.join(".git").exists()).unwrap_or(folder);
    let mut files = Vec::new();
    for dir in folder.ancestors() {
        for file in files_in(dir) {
            files.push(if dir == folder { file } else { dir.join(file).to_string_lossy().into_owned() });
        }
        if dir == top {
            break;
        }
    }
    files
}

fn files_in(dir: &Path) -> Vec<String> {
    let is_settings = |name: &str| {
        let plain = name.bytes().all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b));
        plain && name.starts_with("settings") && name.ends_with(".json")
    };
    let entries = std::fs::read_dir(dir.join(".claude")).into_iter().flatten().flatten();
    let names = entries.filter_map(|e| e.file_name().into_string().ok()).filter(|name| is_settings(name));
    let mut files: Vec<String> = names.map(|name| format!(".claude/{name}")).collect();
    // The two Claude Code reads come first: many others must not push them off the list.
    let is_read = |file: &str| matches!(file, ".claude/settings.json" | ".claude/settings.local.json");
    files.sort_by(|a, b| (!is_read(a), a).cmp(&(!is_read(b), b)));
    files.truncate(10);
    let is_file = |name: &&str| dir.join(name).is_file();
    files.extend([".mcp.json"].iter().filter(|n| is_file(n)).map(|n| n.to_string()));
    let folders = [".codex", ".cursor", ".gemini", ".pi", ".opencode", ".qwen", ".grok", ".vibe"];
    files.extend(folders.iter().filter(|name| dir.join(name).is_dir()).map(|name| format!("{name}/")));
    files.extend(["opencode.json", "opencode.jsonc"].iter().filter(|n| is_file(n)).map(|n| n.to_string()));
    files
}

#[cfg(test)]
#[path = "trust_tests.rs"]
mod tests;
