use std::fs;
use std::path::{Path, PathBuf};

use serde_json::json;
use tempfile::TempDir;

use super::*;

/// A home folder with a project in it, and the data folder outside of both.
struct Lab {
    dir: TempDir,
}

impl Lab {
    fn new() -> Lab {
        let lab = Lab { dir: tempfile::tempdir().unwrap() };
        for dir in ["home/work/app/src", "home/work/other", "data"] {
            fs::create_dir_all(lab.at(dir)).unwrap();
        }
        lab
    }

    fn at(&self, path: &str) -> PathBuf {
        self.dir.path().join(path)
    }

    /// The real path of a folder, as the window gets it.
    fn real(&self, path: &str) -> String {
        real_folder(&self.at(path)).unwrap()
    }

    fn open(&self) -> FolderTrust {
        let places = TrustPlaces {
            home: self.at("home"),
            claude_json: self.at("home/.claude.json"),
            codex_config: self.at("home/.codex/config.toml"),
        };
        FolderTrust::open(self.at("data/trusted-folders.json"), places)
    }

    fn claude_says(&self, path: &str, accepted: bool) {
        let projects = json!({ path: { "hasTrustDialogAccepted": accepted, "allowedTools": [] } });
        fs::write(self.at("home/.claude.json"), json!({ "projects": projects }).to_string()).unwrap();
    }

    fn codex_says(&self, answers: &[(&str, &str)]) {
        fs::create_dir_all(self.at("home/.codex")).unwrap();
        let tables = answers.iter().map(|(path, level)| format!("[projects.'{path}']\ntrust_level = \"{level}\"\n"));
        fs::write(self.at("home/.codex/config.toml"), tables.collect::<String>()).unwrap();
    }
}

fn link_folder(target: &Path, link: &Path) {
    #[cfg(windows)]
    junction::create(target, link).unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(target, link).unwrap();
}

#[test]
fn a_trusted_folder_covers_what_is_inside_and_is_kept() {
    let lab = Lab::new();
    let trust = lab.open();
    assert!(!trust.trusts(&lab.at("home/work/app")));
    trust.trust(&lab.real("home/work/app")).unwrap();
    for trust in [trust, lab.open()] {
        assert!(trust.trusts(&lab.at("home/work/app")) && trust.trusts(&lab.at("home/work/app/src")));
        assert!(!trust.trusts(&lab.at("home/work")) && !trust.trusts(&lab.at("home/work/other")));
        assert!(!trust.trusts(&lab.at("home/work/app/gone")));
        assert_eq!(trust.list(), [lab.real("home/work/app")]);
    }
    let trust = lab.open();
    trust.remove(&lab.real("home/work/app")).unwrap();
    assert!(!trust.trusts(&lab.at("home/work/app")) && lab.open().list().is_empty());
}

#[test]
fn a_name_that_begins_alike_is_another_folder() {
    let lab = Lab::new();
    fs::create_dir(lab.at("home/work/app-two")).unwrap();
    let trust = lab.open();
    trust.trust(&lab.real("home/work/app")).unwrap();
    assert!(!trust.trusts(&lab.at("home/work/app-two")));
}

#[test]
fn a_broken_file_trusts_nothing_and_can_be_written_again() {
    let lab = Lab::new();
    let app = lab.real("home/work/app");
    for text in ["{ \"folders\": [", "[]", "{\"folders\": 3}", "{\"folders\": [1, null, \"\", \"app\", \".\"]}"] {
        fs::write(lab.at("data/trusted-folders.json"), text).unwrap();
        assert!(!lab.open().trusts(&lab.at("home/work/app")) && lab.open().list().is_empty(), "{text}");
    }
    lab.open().trust(&app).unwrap();
    assert_eq!(lab.open().list(), [app]);
}

#[test]
fn the_home_folder_and_a_drive_are_trusted_without_what_is_inside() {
    let lab = Lab::new();
    let trust = lab.open();
    trust.trust(&lab.real("home")).unwrap();
    assert!(trust.trusts(&lab.at("home")) && !trust.trusts(&lab.at("home/work/app")));
    // Neither does what holds the home folder, here as Claude Code would write it.
    let holder = real_folder(lab.dir.path()).unwrap();
    lab.claude_says(&holder, true);
    assert!(trust.trusts(lab.dir.path()) && !trust.trusts(&lab.at("home/work/app")) && !trust.trusts(&lab.at("data")));
    let holder = PathBuf::from(holder);
    let root = holder.ancestors().last().unwrap();
    trust.trust(root.to_str().unwrap()).unwrap();
    assert!(trust.trusts(root) && !trust.trusts(&lab.at("home/work/app")));
}

#[test]
fn a_link_counts_as_the_folder_it_leads_to() {
    let lab = Lab::new();
    link_folder(&lab.at("home/work/other"), &lab.at("home/work/app/out"));
    link_folder(&lab.at("home/work/app"), &lab.at("home/work/alias"));
    let trust = lab.open();
    trust.trust(&lab.real("home/work/app")).unwrap();
    assert!(!trust.trusts(&lab.at("home/work/app/out")), "out of the trusted folder");
    assert!(trust.trusts(&lab.at("home/work/alias")));
    assert_eq!(UntrustedFolder::of(&lab.at("home/work/app/out")).unwrap().path, lab.real("home/work/other"));
}

#[test]
fn an_answer_for_a_folder_that_became_a_link_is_refused() {
    let lab = Lab::new();
    let asked = lab.real("home/work/app");
    fs::rename(lab.at("home/work/app"), lab.at("home/work/moved")).unwrap();
    link_folder(&lab.at("home/work/other"), &lab.at("home/work/app"));
    let trust = lab.open();
    assert!(trust.trust(&asked).is_err() && trust.trust("app").is_err() && trust.trust("").is_err());
    assert!(trust.list().is_empty() && !trust.trusts(&lab.at("home/work/other")));
}

#[test]
fn an_answer_that_cannot_be_saved_does_not_count() {
    let lab = Lab::new();
    fs::create_dir(lab.at("data/trusted-folders.json")).unwrap();
    let trust = lab.open();
    assert!(trust.trust(&lab.real("home/work/app")).is_err());
    assert!(!trust.trusts(&lab.at("home/work/app")));
}

#[test]
fn the_answers_to_claude_code_and_codex_count_and_their_files_stay_as_they_are() {
    let lab = Lab::new();
    let (app, trust) = (lab.real("home/work/app"), lab.open());
    lab.claude_says(&app.replace('\\', "/"), false);
    assert!(!trust.trusts(&lab.at("home/work/app")));
    lab.claude_says(&app.replace('\\', "/"), true);
    let written = fs::read(lab.at("home/.claude.json")).unwrap();
    assert!(trust.trusts(&lab.at("home/work/app/src")) && !trust.trusts(&lab.at("home/work/other")));
    assert!(trust.list().is_empty(), "nothing is copied");
    assert_eq!(fs::read(lab.at("home/.claude.json")).unwrap(), written);

    fs::write(lab.at("home/.claude.json"), "{ broken").unwrap();
    assert!(!trust.trusts(&lab.at("home/work/app")));
    // Codex writes lower case on Windows.
    let of_codex = if cfg!(windows) { app.to_lowercase() } else { app };
    lab.codex_says(&[(&of_codex, "trusted")]);
    assert!(trust.trusts(&lab.at("home/work/app")) && !trust.trusts(&lab.at("home/work/other")));
}

#[test]
fn a_folder_codex_was_told_not_to_trust_is_asked_about() {
    let lab = Lab::new();
    let (work, app, trust) = (lab.real("home/work"), lab.real("home/work/app"), lab.open());
    lab.claude_says(&work, true);
    lab.codex_says(&[(&work, "trusted"), (&app, "untrusted")]);
    assert!(trust.trusts(&lab.at("home/work/other")) && !trust.trusts(&lab.at("home/work/app/src")));
    // The user's yes in unimux is the newer answer.
    trust.trust(&app).unwrap();
    assert!(trust.trusts(&lab.at("home/work/app/src")));
}

/// `app-wt-x` beside the project, as `git worktree add` leaves it.
fn add_worktree(lab: &Lab, name: &str) -> PathBuf {
    let (worktree, git_dir) = (lab.at("home/work").join(name), lab.at("home/work/app/.git/worktrees").join(name));
    fs::create_dir_all(&worktree).unwrap();
    fs::create_dir_all(&git_dir).unwrap();
    fs::write(worktree.join(".git"), format!("gitdir: {}\n", git_dir.display())).unwrap();
    fs::write(git_dir.join("gitdir"), format!("{}\n", worktree.join(".git").display())).unwrap();
    fs::write(git_dir.join("commondir"), "../..\n").unwrap();
    worktree
}

#[test]
fn a_worktree_of_unimux_takes_the_trust_of_its_project() {
    let lab = Lab::new();
    let (project, trust) = (lab.at("home/work/app"), lab.open());
    let worktree = add_worktree(&lab, "app-wt-x");
    let named_by_the_user = add_worktree(&lab, "review");
    assert_eq!(trust.missing(&worktree, Some(&project), false), Some(project.clone()), "the project is what is asked about");
    trust.trust(&lab.real("home/work/app")).unwrap();
    assert_eq!(trust.missing(&worktree, Some(&project), true), None);
    assert_eq!(trust.missing(&named_by_the_user, Some(&project), true), Some(named_by_the_user));
    assert_eq!(trust.missing(&worktree, None, false), Some(worktree.clone()));
    assert!(!trust.trusts(&worktree));
}

#[test]
fn a_folder_cannot_claim_to_be_a_worktree() {
    let lab = Lab::new();
    let (project, trust) = (lab.at("home/work/app"), lab.open());
    trust.trust(&lab.real("home/work/app")).unwrap();
    add_worktree(&lab, "app-wt-x");
    // A clone that names the git folder of the real worktree, and one that is a repository of its own.
    let (forged, clone) = (lab.at("home/work/app-wt-y"), lab.at("home/work/app-wt-z"));
    fs::create_dir(&forged).unwrap();
    fs::copy(lab.at("home/work/app-wt-x/.git"), forged.join(".git")).unwrap();
    fs::create_dir_all(clone.join(".git")).unwrap();
    // A link in the place of a worktree.
    fs::remove_dir_all(lab.at("home/work/app-wt-x")).unwrap();
    link_folder(&lab.at("home/work/other"), &lab.at("home/work/app-wt-x"));
    for folder in [forged, clone, lab.at("home/work/app-wt-x")] {
        assert_eq!(trust.missing(&folder, Some(&project), false), Some(folder));
    }
}

#[test]
fn a_process_in_the_folder_of_the_project_needs_trust_there_too() {
    let lab = Lab::new();
    let (cwd, project, trust) = (lab.at("home/work/other"), lab.at("home/work/app"), lab.open());
    trust.trust(&lab.real("home/work/other")).unwrap();
    assert_eq!(trust.missing(&cwd, Some(&project), false), None);
    assert_eq!(trust.missing(&cwd, Some(&project), true), Some(project));
}

#[test]
fn the_files_that_name_programs_are_listed() {
    let lab = Lab::new();
    let app = lab.at("home/work/app");
    assert!(UntrustedFolder::of(&app).unwrap().files.is_empty());
    for dir in [".claude/agents", ".codex", ".gemini", ".pi", ".git"] {
        fs::create_dir_all(app.join(dir)).unwrap();
    }
    for file in [".claude/settings.json", ".claude/settings.local.json", ".claude/CLAUDE.md", ".mcp.json", "opencode.jsonc"] {
        fs::write(app.join(file), "{}").unwrap();
    }
    let files =
        [".claude/settings.json", ".claude/settings.local.json", ".mcp.json", ".codex/", ".gemini/", ".pi/", "opencode.jsonc"];
    assert_eq!(UntrustedFolder::of(&app).unwrap().files, files);
    // The CLIs also read what is above a folder of a repository.
    let inside = UntrustedFolder::of(&app.join("src")).unwrap().files;
    assert_eq!(inside.len(), files.len());
    assert!(inside[0].starts_with(&lab.real("home/work/app")), "{inside:?}");
    assert_eq!(UntrustedFolder::of(&app.join("gone")), None);
    let others = lab.at("home/work/others");
    for dir in [".opencode/plugins", ".qwen", ".grok", ".vibe"] {
        fs::create_dir_all(others.join(dir)).unwrap();
    }
    assert_eq!(UntrustedFolder::of(&others).unwrap().files, [".opencode/", ".qwen/", ".grok/", ".vibe/"]);
    // Many others do not push the ones that are read off the list.
    for n in 0..12 {
        fs::write(app.join(format!(".claude/settings.{n:02}.json")), "{}").unwrap();
    }
    let many = UntrustedFolder::of(&app).unwrap().files;
    assert_eq!(many[..3], [".claude/settings.json", ".claude/settings.local.json", ".claude/settings.00.json"]);
    assert_eq!((many.len(), &many[10..]), (15, &files.map(String::from)[2..]));
}
