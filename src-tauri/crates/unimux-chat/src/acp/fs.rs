//! The file access of ACP agents: `fs/read_text_file` and `fs/write_text_file` answered inside the session's folders only.
//! The folders of the agent's skills are read, too, but not written.
//! Paths are compared after resolving symlinks and `..`; anything outside answers `-32602`.
//!
//! On Windows both sides stay in the `\\?\` form of `std::fs::canonicalize`: `dunce` strips that prefix only from paths that
//! work without it, so a long path would no longer start with its own root.
use std::io;
use std::path::{Path, PathBuf};

use super::RpcError;
use crate::diff::unified_diff;
use crate::event::{FileChangeEntry, FileChangeKind, FileStats};

/// The largest file read for an agent or compared for a diff.
const MAX_FILE: u64 = 16 * 1024 * 1024;

/// The folders an ACP session may touch through the client.
#[derive(Debug, Clone)]
pub struct FsGate {
    /// Canonical, the working folder first.
    roots: Vec<PathBuf>,
    /// Canonical: what may be read besides, never written.
    readable: Vec<PathBuf>,
}

/// `path` with every symlink and `..` resolved; its last parts may not exist yet. None when it cannot be resolved (a
/// dangling symlink, `..` below a missing folder, no access).
fn canonical(path: &Path) -> Option<PathBuf> {
    match std::fs::canonicalize(path) {
        Ok(p) => Some(p),
        Err(e) if e.kind() == io::ErrorKind::NotFound && path.symlink_metadata().is_err() => {
            Some(canonical(path.parent()?)?.join(path.file_name()?))
        }
        Err(_) => None,
    }
}

impl FsGate {
    /// A gate for `roots` (the working folder first).
    pub fn new(roots: Vec<PathBuf>) -> FsGate {
        FsGate { roots: roots.into_iter().filter_map(|r| std::fs::canonicalize(r).ok()).collect(), readable: Vec::new() }
    }

    /// Lets the agent read `files` and what is next to them, too. A file may be a link of its own.
    pub fn reading(mut self, files: &[PathBuf]) -> FsGate {
        let paths = files.iter().flat_map(|file| [Some(file.as_path()), file.parent()]).flatten();
        self.readable.extend(paths.filter_map(|path| std::fs::canonicalize(path).ok()));
        self
    }

    /// The real path behind `path` when it is inside a root or one of `more`.
    fn resolve(&self, path: &str, more: &[PathBuf]) -> Result<PathBuf, RpcError> {
        let refused = || RpcError::invalid_params(format!("{path} is outside the project folder"));
        // ACP paths are absolute; a relative one is taken from the working folder.
        let asked = dunce::simplified(self.roots.first().ok_or_else(refused)?).join(path);
        canonical(&asked).filter(|p| self.roots.iter().chain(more).any(|root| p.starts_with(root))).ok_or_else(refused)
    }

    /// The text of `path`, from the 1-based `line` on, at most `limit` lines.
    pub fn read(&self, path: &str, line: Option<u32>, limit: Option<u32>) -> Result<String, RpcError> {
        let file = self.resolve(path, &self.readable)?;
        let size = file.metadata().map_err(|e| RpcError::io(path, &e))?.len();
        if size > MAX_FILE {
            return Err(RpcError::internal(format!("{path} is too large to read ({size} bytes)")));
        }
        // Not lossy: the agent would write the replacement characters back.
        let text = std::fs::read_to_string(&file).map_err(|e| RpcError::io(path, &e))?;
        if line.is_none() && limit.is_none() {
            return Ok(text);
        }
        let skip = line.unwrap_or(1).saturating_sub(1) as usize;
        Ok(text.split_inclusive('\n').skip(skip).take(limit.map_or(usize::MAX, |l| l as usize)).collect())
    }

    /// Writes `path` (with its missing folders) and returns the change against its previous content.
    pub fn write(&self, path: &str, content: &str) -> Result<FileChangeEntry, RpcError> {
        let file = self.resolve(path, &[])?;
        let old = match file.metadata() {
            Ok(m) if m.is_dir() => return Err(RpcError::invalid_params(format!("{path} is a folder"))),
            Ok(m) if m.len() > MAX_FILE => None,
            Ok(_) => Some(String::from_utf8_lossy(&std::fs::read(&file).map_err(|e| RpcError::io(path, &e))?).into_owned()),
            Err(_) => Some(String::new()),
        };
        let exists = file.exists();
        if let Some(parent) = file.parent() {
            std::fs::create_dir_all(parent).map_err(|e| RpcError::io(path, &e))?;
        }
        std::fs::write(&file, content).map_err(|e| RpcError::io(path, &e))?;
        let kind = if exists { FileChangeKind::Edit } else { FileChangeKind::Add };
        Ok(match old {
            Some(old) => FileChangeEntry { kind, ..unified_diff(path, &old, content) },
            None => FileChangeEntry {
                path: path.to_string(),
                kind,
                old_path: None,
                unified_diff: String::new(),
                stats: FileStats::default(),
                truncated: true,
            },
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_and_writes_stay_inside_the_roots() {
        let root = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        std::fs::write(root.path().join("a.txt"), "one\ntwo\nthree\n").unwrap();
        let gate = FsGate::new(vec![root.path().to_path_buf()]);
        assert_eq!(gate.read(root.path().join("a.txt").to_str().unwrap(), Some(2), Some(1)).unwrap(), "two\n");
        let change = gate.write(root.path().join("a.txt").to_str().unwrap(), "one\n2\nthree\n").unwrap();
        assert_eq!((change.stats.added, change.stats.removed), (1, 1));
        let escape = format!("{}/../{}/x.txt", root.path().display(), outside.path().file_name().unwrap().to_string_lossy());
        assert_eq!(gate.write(&escape, "x").unwrap_err().code, -32602);
        assert_eq!(gate.read(outside.path().join("x").to_str().unwrap(), None, None).unwrap_err().code, -32602);
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(outside.path(), root.path().join("link")).unwrap();
            assert_eq!(gate.write(root.path().join("link/y.txt").to_str().unwrap(), "y").unwrap_err().code, -32602);
        }
    }

    #[test]
    fn the_folder_of_a_skill_is_only_read() {
        let root = tempfile::tempdir().unwrap();
        let skills = tempfile::tempdir().unwrap();
        let path = |name: &str| skills.path().join(name).to_str().unwrap().to_string();
        for name in ["lint/rules", "other"] {
            std::fs::create_dir_all(skills.path().join(name)).unwrap();
        }
        for name in ["lint/SKILL.md", "lint/rules/a.md", "other/SKILL.md"] {
            std::fs::write(skills.path().join(name), "Do.\n").unwrap();
        }
        let gate = FsGate::new(vec![root.path().to_path_buf()]).reading(&[path("lint/SKILL.md").into()]);
        // As the agent is told it.
        assert_eq!(gate.read(&path("lint/SKILL.md").replace('\\', "/"), None, None).unwrap(), "Do.\n");
        assert_eq!(gate.read(&path("lint/rules/a.md"), None, None).unwrap(), "Do.\n");
        assert_eq!(gate.read(&path("other/SKILL.md"), None, None).unwrap_err().code, -32602);
        assert_eq!(gate.write(&path("lint/SKILL.md"), "x").unwrap_err().code, -32602);
        assert_eq!(gate.write(&path("lint/new.md"), "x").unwrap_err().code, -32602);
    }

    #[cfg(windows)]
    #[test]
    fn long_paths_and_reserved_names_stay_inside_the_root() {
        let root = tempfile::tempdir().unwrap();
        let gate = FsGate::new(vec![root.path().to_path_buf()]);
        let deep = (0..6).fold(root.path().to_path_buf(), |p, _| p.join("d".repeat(50)));
        let file = deep.join("a.txt");
        assert!(file.as_os_str().len() > 260);
        assert_eq!(gate.write(file.to_str().unwrap(), "x\n").unwrap().kind, FileChangeKind::Add);
        assert_eq!(gate.read(file.to_str().unwrap(), None, None).unwrap(), "x\n");
        assert_eq!(gate.write(file.to_str().unwrap(), "y\n").unwrap().kind, FileChangeKind::Edit);
        // A root this deep has no short form either.
        assert_eq!(FsGate::new(vec![deep]).read("a.txt", None, None).unwrap(), "y\n");
        // `dunce` keeps the prefix of these at any length. Older Windows cannot make them without it.
        let real = std::fs::canonicalize(root.path()).unwrap().join("aux.c");
        std::fs::write(&real, "z\n").unwrap();
        assert_eq!(gate.read(real.to_str().unwrap(), None, None).unwrap(), "z\n");
    }

    #[test]
    fn new_files_get_their_folders_and_bad_targets_are_refused() {
        let root = tempfile::tempdir().unwrap();
        let gate = FsGate::new(vec![root.path().to_path_buf()]);
        let new = root.path().join("sub/dir/new.txt");
        let change = gate.write(new.to_str().unwrap(), "x\n").unwrap();
        assert_eq!((change.kind, change.path.as_str()), (FileChangeKind::Add, new.to_str().unwrap()));
        assert_eq!(gate.read("sub/dir/new.txt", None, None).unwrap(), "x\n");
        assert_eq!(gate.write(root.path().join("sub").to_str().unwrap(), "x").unwrap_err().code, -32602);
        assert_eq!(gate.read(root.path().join("none.txt").to_str().unwrap(), None, None).unwrap_err().code, -32002);
        std::fs::write(root.path().join("bin"), [0xff, 0xfe]).unwrap();
        assert_eq!(gate.read("bin", None, None).unwrap_err().code, -32603);
        assert_eq!(FsGate::new(vec![]).read("bin", None, None).unwrap_err().code, -32602);
    }
}
