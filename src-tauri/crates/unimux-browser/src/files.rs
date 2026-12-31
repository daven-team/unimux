//! Which files an agent may give to a page (rule C4), and what a page may call a file it gives.

use std::path::{Component, Path, PathBuf};
use std::time::SystemTime;

use crate::error::BrowserError;
use crate::limits::MAX_UPLOAD;
use crate::snapshot::clean;

/// What a chat may give away.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Files {
    /// Where its agent works. The first one is where a path begins that is not a whole one.
    pub folders: Vec<PathBuf>,
    /// What the user attached.
    pub attached: Vec<PathBuf>,
}

/// A file as it is right now.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Found {
    /// The real one, with no link in it.
    pub path: PathBuf,
    /// As the user reads it.
    pub shown: String,
    pub size: u64,
    /// Another file under the same name was written at another time.
    pub changed: Option<SystemTime>,
    /// By its name, and of an attached one by its folder too, which the user does not read on the card.
    pub has_secrets: bool,
}

impl Files {
    pub fn find(&self, path: &Path) -> Result<Found, BrowserError> {
        let name = clean(&path.to_string_lossy());
        let wrong = |why: &str| BrowserError::Wrong(format!("{name}: {why}"));
        let whole = match self.folders.first() {
            Some(folder) if !path.is_absolute() => folder.join(path),
            _ => path.to_path_buf(),
        };
        let real = std::fs::canonicalize(whole).map_err(|_| wrong("there is no such file"))?;
        let folders = self.folders.iter().filter_map(|folder| std::fs::canonicalize(folder).ok());
        let inside = folders.filter_map(|folder| real.strip_prefix(folder).ok().map(Path::to_path_buf)).next();
        let is_attached = || self.attached.iter().filter_map(|file| std::fs::canonicalize(file).ok()).any(|file| file == real);
        let has_secrets = may_hold_secrets(inside.as_deref().unwrap_or(&real));
        let shown = match inside {
            Some(inside) => inside,
            None if is_attached() => PathBuf::from(real.file_name().unwrap_or_default()),
            None => return Err(wrong("only files of the project and files that the user attached to this chat can be sent")),
        };
        let about = std::fs::metadata(&real).map_err(|_| wrong("it cannot be read"))?;
        if !about.is_file() {
            return Err(wrong("this is not a file"));
        }
        if about.len() > MAX_UPLOAD {
            return Err(wrong(&format!("it is too large, at most {} MB can be sent", MAX_UPLOAD / 1024 / 1024)));
        }
        Ok(Found {
            path: plain(real),
            shown: shown.to_string_lossy().into_owned(),
            size: about.len(),
            changed: about.modified().ok(),
            has_secrets,
        })
    }
}

/// Folders that programs keep their keys and sign-ins in.
const KEEP_KEYS: &[&str] = &[".git", ".ssh", ".aws", ".azure", ".gnupg", ".kube", ".docker", ".claude", ".codex"];
const KEY_FILES: &[&str] = &[".npmrc", ".netrc", "_netrc", ".pypirc", ".pgpass", ".htpasswd", ".git-credentials"];
const KEY_ENDS: &[&str] = &["pem", "key", "pfx", "p12", "jks", "keystore", "kdbx", "ppk", "tfstate"];

/// By its name: passwords or keys may be in it, and a project has such files next to the harmless ones.
pub fn may_hold_secrets(path: &Path) -> bool {
    let of = |part: Component<'_>| part.as_os_str().to_string_lossy().to_lowercase();
    let Some(file) = path.components().next_back().map(of) else { return false };
    // `key.pem::$DATA` is the same file.
    let file = file.split(':').next().unwrap_or_default();
    let is_example = ["example", "sample", "template"].iter().any(|word| file.ends_with(word));
    path.components().any(|part| KEEP_KEYS.contains(&of(part).as_str()))
        || KEY_FILES.contains(&file)
        || file.starts_with(".env") && !is_example
        || file.starts_with("id_") && !file.contains('.')
        || ["secret", "credential", "password"].iter().any(|word| file.contains(word))
        || file.rsplit_once('.').is_some_and(|(_, end)| KEY_ENDS.contains(&end))
}

/// Without the `\\?\` that Windows puts before a real path: the browser does not take it.
fn plain(path: PathBuf) -> PathBuf {
    match path.to_str().and_then(|path| path.strip_prefix(r"\\?\")) {
        Some(short) if short.as_bytes().get(1) == Some(&b':') => PathBuf::from(short),
        _ => path,
    }
}

/// The name of a file that a page gives, as one name in a folder of ours.
pub fn safe_name(name: &str) -> String {
    let name: String = clean(name).chars().map(|c| if r#"\/:*?"<>|"#.contains(c) { '_' } else { c }).collect();
    let name = name.trim_matches(['.', ' ']);
    // The end says what it is, so the middle goes.
    let (stem, end) = match name.rfind('.') {
        Some(at) if at > 0 && name.len() - at <= 16 => name.split_at(at),
        _ => (name, ""),
    };
    // `invoice.pdf      .exe` is no invoice.
    let stem: String = stem.trim_end().chars().take(100).collect();
    let first = stem.split('.').next().unwrap_or_default().trim_end().to_ascii_uppercase();
    let is_device = matches!(first.as_str(), "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$")
        || first.len() == 4
            && (first.starts_with("COM") || first.starts_with("LPT"))
            && first.ends_with(|c: char| c.is_ascii_digit());
    match stem.is_empty() || is_device {
        true => format!("file_{stem}{end}"),
        false => format!("{stem}{end}"),
    }
}

/// A place in `folder` where nothing is yet.
pub fn free_place(folder: &Path, name: &str, is_taken: impl Fn(&Path) -> bool) -> PathBuf {
    let (stem, end) = match name.rfind('.') {
        Some(at) if at > 0 => name.split_at(at),
        _ => (name, ""),
    };
    let places = std::iter::once(folder.join(name)).chain((2..).map(|nth| folder.join(format!("{stem} ({nth}){end}"))));
    places.into_iter().find(|place| !place.exists() && !is_taken(place)).unwrap_or_else(|| folder.join(name))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Of an attached one the card shows only the name, and the folder may be what tells.
    #[test]
    fn an_attached_file_from_a_folder_of_keys_is_known_as_one() {
        let dir = tempfile::tempdir().unwrap();
        for folder in [".ssh", "docs"] {
            std::fs::create_dir_all(dir.path().join(folder)).unwrap();
            let file = dir.path().join(folder).join("config");
            std::fs::write(&file, "a").unwrap();
            let found = Files { folders: vec![], attached: vec![file.clone()] }.find(&file).unwrap();
            assert_eq!((found.shown.as_str(), found.has_secrets), ("config", folder == ".ssh"));
        }
    }

    #[test]
    fn only_files_of_the_project_and_attached_ones_are_given() {
        let dir = tempfile::tempdir().unwrap();
        let (project, outside) = (dir.path().join("project"), dir.path().join("outside"));
        for folder in [project.join("docs"), outside.clone(), dir.path().join("project-2")] {
            std::fs::create_dir_all(folder).unwrap();
        }
        for file in
            [project.join("docs/a.txt"), outside.join("key.pem"), outside.join("photo.jpg"), dir.path().join("project-2/b.txt")]
        {
            std::fs::write(file, "text").unwrap();
        }
        let files = Files { folders: vec![project.clone()], attached: vec![outside.join("photo.jpg")] };
        let found = files.find(Path::new("docs/a.txt")).unwrap();
        assert_eq!((Path::new(&found.shown), found.size), (Path::new("docs").join("a.txt").as_path(), 4));
        assert!(!found.path.to_string_lossy().starts_with(r"\\?\"));
        assert_eq!(files.find(&project.join("docs/a.txt")).unwrap(), found);
        assert_eq!(files.find(&outside.join("photo.jpg")).unwrap().shown, "photo.jpg");
        for no in [
            outside.join("key.pem"),
            "../outside/key.pem".into(),
            "docs/../../outside/key.pem".into(),
            "docs".into(),
            "none".into(),
        ] {
            assert!(matches!(files.find(&no), Err(BrowserError::Wrong(_))), "{no:?}");
        }
        // One whose name only begins like the project.
        assert!(files.find(&dir.path().join("project-2/b.txt")).is_err());
        assert!(Files::default().find(&project.join("docs/a.txt")).is_err());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(outside.join("key.pem"), project.join("link.txt")).unwrap();
            assert!(files.find(Path::new("link.txt")).is_err());
        }
        // A link that Windows makes without asking for rights.
        #[cfg(windows)]
        {
            let link = project.join("junction");
            let made = std::process::Command::new("cmd").args(["/c", "mklink", "/J"]).arg(&link).arg(&outside).output().unwrap();
            assert!(made.status.success() && link.join("key.pem").exists());
            assert!(files.find(Path::new("junction/key.pem")).is_err());
        }
    }

    #[test]
    fn a_file_with_keys_is_known_by_its_name() {
        for yes in [
            ".env",
            "app/.env.local",
            ".git/config",
            ".GIT/config",
            "certs/key.pem",
            "key.pem::$DATA",
            ".npmrc",
            "keys/id_ed25519",
            "my-secrets.json",
            "google-credentials.json",
            "home/.aws/config",
        ] {
            assert!(may_hold_secrets(Path::new(yes)), "{yes}");
        }
        for no in [".env.example", ".gitignore", "docs/keyboard.md", "id_card.png", "env.ts", "github/config", "photo.jpg", ""] {
            assert!(!may_hold_secrets(Path::new(no)), "{no}");
        }
    }

    #[test]
    fn a_page_names_a_file_and_no_place() {
        for (name, safe) in [
            ("report.pdf", "report.pdf"),
            ("..\\..\\start.bat", "_.._start.bat"),
            ("a/b:c.txt", "a_b_c.txt"),
            ("photo\u{202e}gpj.exe", "photogpj.exe"),
            ("con.txt", "file_con.txt"),
            ("LPT1", "file_LPT1"),
            ("...", "file_"),
            ("", "file_"),
            ("a.txt. ", "a.txt"),
            ("invoice.pdf          .exe", "invoice.pdf.exe"),
        ] {
            assert_eq!(safe_name(name), safe, "{name}");
        }
        assert_eq!(safe_name(&format!("{}.exe", "a".repeat(300))), format!("{}.exe", "a".repeat(100)));
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("a.txt"), "").unwrap();
        let taken = dir.path().join("a (2).txt");
        assert_eq!(free_place(dir.path(), "a.txt", |place| place == taken), dir.path().join("a (3).txt"));
        assert_eq!(free_place(dir.path(), "b", |_| false), dir.path().join("b"));
    }
}
