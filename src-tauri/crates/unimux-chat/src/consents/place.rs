//! Which files and folders belong to the project of a chat.
use std::path::{Component, Path, PathBuf};

use unimux_core::home::home_dir;

/// Folders and files that decide which programs run by themselves, and what an agent may do: git's own, and the settings of
/// the agents and editors.
#[rustfmt::skip]
const GUARDED: &[&str] = &[
    ".git", ".hg", ".svn", ".claude", ".codex", ".cursor", ".gemini", ".pi", ".opencode", ".qwen", ".grok", ".vibe", ".agents",
    ".husky", ".vscode", ".idea", ".mcp.json", "opencode.json", "opencode.jsonc", ".envrc", ".npmrc", ".yarnrc.yml", ".gitmodules",
    ".gitconfig", ".ssh", ".aws", ".gnupg", ".kube", ".docker",
];

pub(super) fn is_guarded_name(name: &str) -> bool {
    GUARDED.iter().any(|guarded| guarded.eq_ignore_ascii_case(name))
}

/// Files that are fine to read and to name, but whose change decides what runs by itself or what an agent is told to do.
#[rustfmt::skip]
const STEERING: &[&str] = &[
    ".pre-commit-config.yaml", ".pre-commit-config.yml", "lefthook.yml", "lefthook.yaml", ".lefthook.yml", ".githooks", ".yarnrc",
    ".pnpmfile.cjs", ".zed", ".cargo", "claude.md", "claude.local.md", "agents.md", "agents.override.md", "gemini.md", ".cursorrules",
];

fn is_steering_name(name: &str) -> bool {
    STEERING.iter().any(|steering| steering.eq_ignore_ascii_case(name)) || name.to_ascii_lowercase().ends_with(".code-workspace")
}

/// The name of a file that usually holds secrets.
pub(super) fn is_secret_name(name: &str) -> bool {
    let name = name.to_ascii_lowercase();
    let is_sample = [".example", ".sample", ".template"].iter().any(|end| name.ends_with(end));
    let is_env = name.starts_with(".env") && !is_sample;
    is_env
        || [".env", ".pem", ".key", ".p12", ".pfx", ".kdbx", ".jks", ".keystore"].iter().any(|end| name.ends_with(end))
        || ["id_rsa", "id_dsa", "id_ecdsa", "id_ed25519", "credentials", "secrets."].iter().any(|start| name.starts_with(start))
        || [".netrc", "_netrc", ".pgpass", ".git-credentials", ".dev.vars", ".pypirc"].contains(&name.as_str())
}

/// The files a chat works on, as its consents see them: the folder of the project, or the worktree of the chat.
#[derive(Debug, Clone)]
pub struct Ground {
    folder: PathBuf,
    /// Where the agent works in it.
    cwd: PathBuf,
    /// The data of unimux, with the consents themselves.
    data_dir: PathBuf,
}

impl Ground {
    pub fn new(folder: &Path, cwd: &Path, data_dir: &Path) -> Ground {
        Ground { folder: folder.to_path_buf(), cwd: cwd.to_path_buf(), data_dir: data_dir.to_path_buf() }
    }

    /// The home folder, what holds it, or a whole drive: nothing in it can be called the files of a project.
    fn is_too_wide(&self) -> bool {
        let folder = real(&self.folder);
        folder.parent().is_none() || real(&home_dir()).starts_with(&folder)
    }

    /// Whether an edit of `path` is one of the project's files and nothing that decides what runs. Links are followed.
    pub fn has_file(&self, path: &str) -> bool {
        let file = self.cwd.join(path);
        let (Some(file), Some(folder)) = (straight(&file), straight(&self.folder)) else { return false };
        let Ok(inside) = file.strip_prefix(&folder) else { return false };
        let is_plain = |part: Component| match part {
            Component::Normal(name) => {
                let is_free = |name: &str| !is_guarded_name(name) && !is_steering_name(name) && !is_secret_name(name);
                name.to_str().is_some_and(|name| is_plain_name(name) && is_free(name))
            }
            _ => false,
        };
        if path.trim().is_empty() || inside.as_os_str().is_empty() || !inside.components().all(is_plain) || self.is_too_wide() {
            return false;
        }
        // A link in the project may lead anywhere, also to a guarded folder in it.
        let (real_file, real_folder) = (real(&file), real(&folder));
        let Ok(real_inside) = real_file.strip_prefix(&real_folder) else { return false };
        real_inside.components().all(is_plain) && !real_file.starts_with(real(&self.data_dir))
    }

    pub fn folder(&self) -> &Path {
        &self.folder
    }

    /// Where a command runs: `cwd` of the request, and the `cd` of the command itself.
    pub fn dir(&self, cwd: Option<&str>, into: Option<&str>) -> PathBuf {
        self.cwd.join(cwd.unwrap_or("")).join(into.unwrap_or(""))
    }

    /// The folder a command runs in, seen from the one of the project (`.` is that one), and whether it lies in the project.
    pub fn folder_of(&self, dir: &Path) -> Option<(String, bool)> {
        let (cwd, folder) = (straight(dir)?, straight(&self.folder)?);
        let is_real = real(&cwd).starts_with(real(&folder)) && !self.is_too_wide();
        let written =
            |path: &Path| path.to_str().map(|text| if cfg!(windows) { text.replace('\\', "/") } else { text.to_string() });
        match cwd.strip_prefix(&folder) {
            Ok(inside) if inside.as_os_str().is_empty() => Some((".".into(), is_real)),
            Ok(inside) => Some((written(inside)?, is_real)),
            Err(_) => Some((written(&cwd)?, false)),
        }
    }
}

/// Windows opens the same file under more names than one: `x.`, `x `, `x::$DATA` and the short `GIT~1`.
fn is_plain_name(name: &str) -> bool {
    !name.ends_with(['.', ' ']) && !name.contains([':', '~']) && !name.chars().any(char::is_control)
}

/// `path` without `.` and `..`; `None` when it is not absolute or `..` leads above its root. Lower case where case says nothing.
fn straight(path: &Path) -> Option<PathBuf> {
    if !path.is_absolute() {
        return None;
    }
    let mut out = PathBuf::new();
    for part in path.components() {
        match part {
            Component::CurDir => {}
            Component::ParentDir if out.pop() => {}
            Component::ParentDir => return None,
            part => out.push(part),
        }
    }
    Some(if cfg!(windows) { PathBuf::from(out.to_str()?.to_lowercase()) } else { out })
}

/// The real path of what exists of `path`, with the rest behind it.
fn real(path: &Path) -> PathBuf {
    let mut rest = Vec::new();
    for at in path.ancestors() {
        // A link that leads nowhere yet is still a link.
        if let Ok(found) = std::fs::canonicalize(at) {
            let whole = rest.iter().rev().fold(found, |path: PathBuf, name: &std::ffi::OsString| path.join(name));
            return if cfg!(windows) { PathBuf::from(whole.to_string_lossy().to_lowercase()) } else { whole };
        }
        if std::fs::symlink_metadata(at).is_ok_and(|meta| meta.file_type().is_symlink()) {
            return PathBuf::new();
        }
        rest.extend(at.file_name().map(ToOwned::to_owned));
    }
    path.to_path_buf()
}

#[cfg(test)]
#[path = "place_tests.rs"]
mod tests;
