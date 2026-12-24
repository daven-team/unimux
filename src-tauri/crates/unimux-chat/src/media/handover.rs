//! The files an agent shows in its chat: which it shows by itself, and which only after the user agreed. The user can open all
//! of them anyway; the question is there because the agent may follow a text somebody else wrote, and a chat is read, copied
//! and photographed.
use std::path::{Path, PathBuf};

use super::header;
use super::resolve::{OpenedFile, RefuseReason, Resolved, Roots, open_resolved, resolve_local};
use super::{FILE_BYTES, MediaError, PICTURE_BYTES};

/// What the user is asked before a file is shown.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Consent {
    /// Nothing: the file comes from where the agent works, or it is a picture from a folder for such files.
    NotNeeded,
    /// It lies elsewhere.
    Outside,
    /// It may hold a password or a key, by its name or its folder.
    Secret,
}

/// A file an agent named, open.
#[derive(Debug)]
pub struct FoundFile {
    pub file: OpenedFile,
    /// The name it is shown under.
    pub name: String,
    pub consent: Consent,
}

/// The folders behind a [`ShowPlace`], as the thread, its provider and the system name them.
#[derive(Debug, Clone, Default)]
pub struct ShowFolders {
    /// The folder the agent works in.
    pub base: PathBuf,
    /// Its worktree and its project.
    pub work: Vec<PathBuf>,
    /// Where programs write what nobody keeps: screenshots and plots mostly end there.
    pub temp: Vec<PathBuf>,
    /// The pictures Codex makes.
    pub generated: Option<PathBuf>,
    /// The folders of the CLIs and other programs with sign-ins in them.
    pub secret: Vec<PathBuf>,
    pub home: PathBuf,
    /// The data of unimux, which nobody shows.
    pub data: PathBuf,
}

/// Where the files of a thread may come from.
#[derive(Debug, Clone)]
pub struct ShowPlace {
    base: PathBuf,
    /// For every file.
    roots: Roots,
    /// For pictures.
    picture_roots: Roots,
    generated: Option<PathBuf>,
    secret: Vec<PathBuf>,
}

/// These hold keys wherever they are.
const SECRET_FOLDERS: [&str; 3] = [".ssh", ".aws", ".gnupg"];
const SECRET_STARTS: [&str; 5] = [".env", "id_", "credentials", ".credentials", ".git-credentials"];
const SECRET_ENDS: [&str; 11] =
    [".env", ".pem", ".key", ".pfx", ".p12", ".ppk", ".jks", ".keystore", ".kdbx", ".tfstate", ".tfstate.backup"];
const SECRET_NAMES: [&str; 4] = [".npmrc", ".netrc", "_netrc", "auth.json"];

impl ShowPlace {
    /// Asks the file system, so not on an async worker.
    pub fn new(folders: ShowFolders) -> ShowPlace {
        let real = |path: &Path| std::fs::canonicalize(path).ok();
        let (home, data) = (real(&folders.home), real(&folders.data));
        // A project that is the whole home folder or a drive says nothing about a file in it.
        let is_wide = |root: &PathBuf| {
            let Some(root) = real(root) else { return false };
            let holds = |inner: &Option<PathBuf>| inner.as_ref().is_some_and(|inner| inner.starts_with(&root));
            root.parent().is_none() || holds(&home) || holds(&data)
        };
        let work: Vec<PathBuf> = std::iter::once(folders.base.clone()).chain(folders.work).collect();
        let narrow = work.iter().filter(|root| !is_wide(root)).cloned();
        let pictures = work.iter().chain(&folders.temp).chain(&folders.generated).cloned();
        ShowPlace {
            roots: Roots::new(narrow).never(&folders.data),
            picture_roots: Roots::new(pictures).never(&folders.data),
            generated: folders.generated.as_deref().and_then(real),
            secret: folders.secret.iter().filter_map(|folder| real(folder)).collect(),
            base: folders.base,
        }
    }

    /// Whether a picture is shown from here without a question; `real` is its resolved path.
    pub(crate) fn shows_picture(&self, real: &Path) -> bool {
        self.picture_roots.hold(real) && !self.is_secret(real, true)
    }

    fn is_secret(&self, path: &Path, is_picture: bool) -> bool {
        let is_generated = self.generated.as_ref().is_some_and(|folder| path.starts_with(folder));
        if is_picture && is_generated {
            return false;
        }
        let parts = path.parent().into_iter().flat_map(Path::components);
        let folders: Vec<String> = parts.map(|part| part.as_os_str().to_string_lossy().to_lowercase()).collect();
        // The address of a remote may have a token in it.
        let is_git_config = || folders.iter().any(|folder| folder == ".git") && name_of(path).starts_with("config");
        folders.iter().any(|folder| SECRET_FOLDERS.contains(&folder.as_str()))
            || is_git_config()
            || self.secret.iter().any(|folder| path.starts_with(folder))
            || (!is_picture && has_secret_name(path))
    }
}

fn name_of(path: &Path) -> String {
    path.file_name().map(|name| name.to_string_lossy().to_lowercase()).unwrap_or_default()
}

fn has_secret_name(path: &Path) -> bool {
    let name = name_of(path);
    SECRET_NAMES.contains(&name.as_str())
        || SECRET_STARTS.iter().any(|start| name.starts_with(start))
        || SECRET_ENDS.iter().any(|end| name.ends_with(end))
}

/// Opens the file that `text`, a path an agent wrote, names and says what the user is asked first. Nothing is shown yet. Waits
/// for the disk.
pub fn find_file(text: &str, place: &ShowPlace) -> Result<FoundFile, MediaError> {
    // The wider roots only decide here whether a network drive may be asked at all.
    let real = match resolve_local(text, &place.base, &place.picture_roots) {
        Resolved::Inside(real) | Resolved::Outside(real) => real,
        Resolved::Refused(reason) => return Err(reason.into()),
    };
    let mut file = open_resolved(&real)?;
    // Before the user is asked about a file that cannot be shown anyway.
    if file.size() > FILE_BYTES {
        return Err(MediaError::FileTooLarge);
    }
    // By its content: a program can have any name.
    let is_picture = file.size() <= PICTURE_BYTES && header::read(&file.peek(PICTURE_BYTES)?).is_some();
    let consent = if place.is_secret(&real, is_picture) {
        Consent::Secret
    } else if place.roots.hold(&real) || (is_picture && place.picture_roots.hold(&real)) {
        Consent::NotNeeded
    } else {
        Consent::Outside
    };
    let name = real.file_name().ok_or(RefuseReason::BadPath)?.to_string_lossy().into_owned();
    Ok(FoundFile { file, name, consent })
}

#[cfg(test)]
mod tests {
    use std::io::Read;

    use super::*;

    /// A picture of one pixel.
    const PNG: &[u8] = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR\0\0\0\x01\0\0\0\x01\x08\x06\0\0\0";

    struct Rig {
        dir: tempfile::TempDir,
    }

    impl Rig {
        fn new() -> Rig {
            let dir = tempfile::tempdir().unwrap();
            for folder in
                ["home/shop/.ssh", "home/.codex/generated_images", "home/.claude", "home/docs", "home/data/chat", "temp"]
            {
                std::fs::create_dir_all(dir.path().join(folder)).unwrap();
            }
            Rig { dir }
        }

        fn path(&self, path: &str) -> PathBuf {
            self.dir.path().join(path)
        }

        fn place(&self, project: &str) -> ShowPlace {
            ShowPlace::new(ShowFolders {
                base: self.path(project),
                work: vec![self.path(project)],
                temp: vec![self.path("temp")],
                generated: Some(self.path("home/.codex/generated_images")),
                secret: vec![self.path("home/.codex"), self.path("home/.claude")],
                home: self.path("home"),
                data: self.path("home/data"),
            })
        }

        fn consent(&self, project: &str, file: &str, content: &[u8]) -> Consent {
            std::fs::write(self.path(file), content).unwrap();
            find_file(self.path(file).to_str().unwrap(), &self.place(project)).unwrap().consent
        }
    }

    #[test]
    fn files_of_the_project_and_pictures_of_the_temp_folder_ask_nobody() {
        use Consent::{NotNeeded, Outside, Secret};
        let rig = Rig::new();
        for (file, content, consent) in [
            ("home/shop/report.pdf", &b"%PDF"[..], NotNeeded),
            ("home/shop/shot.png", PNG, NotNeeded),
            ("home/docs/report.pdf", b"%PDF", Outside),
            ("home/docs/shot.png", PNG, Outside),
            ("temp/shot.png", PNG, NotNeeded),
            ("temp/notes.txt", b"x", Outside),
            // Its name says picture, its content does not.
            ("temp/tool.png", b"MZ\x90\0", Outside),
            ("home/.codex/generated_images/a.png", PNG, NotNeeded),
            ("home/.codex/generated_images/a.txt", b"x", Secret),
            ("home/.codex/a.png", PNG, Secret),
            ("home/.claude/a.txt", b"x", Secret),
        ] {
            assert_eq!(rig.consent("home/shop", file, content), consent, "{file}");
        }
    }

    #[test]
    fn a_file_that_may_hold_a_password_always_asks() {
        let rig = Rig::new();
        for name in [
            ".env",
            ".ENV.local",
            "server.pem",
            "a.KEY",
            "a.pfx",
            "a.p12",
            "id_rsa",
            ".npmrc",
            ".netrc",
            "credentials.json",
            "auth.json",
            "prod.env",
            "putty.ppk",
            "a.jks",
            "release.keystore",
            "my.kdbx",
            "terraform.tfstate",
            "terraform.tfstate.backup",
        ] {
            assert_eq!(rig.consent("home/shop", &format!("home/shop/{name}"), b"x"), Consent::Secret, "{name}");
        }
        assert_eq!(rig.consent("home/shop", "home/shop/.ssh/config", b"x"), Consent::Secret);
        std::fs::create_dir_all(rig.path("home/shop/.git/modules/lib")).unwrap();
        for file in ["home/shop/.git/config", "home/shop/.git/modules/lib/config"] {
            assert_eq!(rig.consent("home/shop", file, b"x"), Consent::Secret, "{file}");
        }
        for file in ["home/shop/.git/HEAD", "home/shop/config", "home/shop/environment.ts"] {
            assert_eq!(rig.consent("home/shop", file, b"x"), Consent::NotNeeded, "{file}");
        }
        assert_eq!(rig.consent("home/shop", "home/shop/id_card.png", PNG), Consent::NotNeeded);
        assert_eq!(rig.consent("home/shop", "home/shop/keys.md", b"x"), Consent::NotNeeded);
    }

    #[test]
    fn a_project_that_is_the_home_folder_shows_only_pictures_by_itself() {
        let rig = Rig::new();
        for project in ["home", ""] {
            assert_eq!(rig.consent(project, "home/docs/a.txt", b"x"), Consent::Outside, "{project}");
            assert_eq!(rig.consent(project, "home/docs/a.png", PNG), Consent::NotNeeded, "{project}");
        }
    }

    #[test]
    fn the_data_of_unimux_a_folder_and_a_missing_file_are_refused() {
        let rig = Rig::new();
        std::fs::write(rig.path("home/data/chat/a.png"), PNG).unwrap();
        for (file, reason) in [
            ("home/data/chat/a.png", RefuseReason::Private),
            ("home/docs", RefuseReason::NotAFile),
            ("home/docs/none.png", RefuseReason::NotFound),
        ] {
            for project in ["home/shop", "home"] {
                let found = find_file(rig.path(file).to_str().unwrap(), &rig.place(project));
                assert!(matches!(found, Err(MediaError::Refused(why)) if why == reason), "{file} {found:?}");
            }
        }
    }

    #[test]
    fn a_file_that_was_looked_at_is_read_from_its_start() {
        let rig = Rig::new();
        std::fs::write(rig.path("home/shop/a.png"), PNG).unwrap();
        let mut found = find_file("a.png", &rig.place("home/shop")).unwrap();
        let mut content = Vec::new();
        found.file.read_to_end(&mut content).unwrap();
        assert_eq!((content.as_slice(), found.name.as_str()), (PNG, "a.png"));
    }
}
