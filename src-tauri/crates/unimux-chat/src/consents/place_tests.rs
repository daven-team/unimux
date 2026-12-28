use super::*;

struct Lab {
    _dir: tempfile::TempDir,
    root: PathBuf,
    data: PathBuf,
}

fn lab() -> Lab {
    let dir = tempfile::tempdir().unwrap();
    let (root, data) = (dir.path().join("project"), dir.path().join("project/data"));
    std::fs::create_dir_all(root.join("src")).unwrap();
    std::fs::create_dir_all(&data).unwrap();
    Lab { root, data, _dir: dir }
}

impl Lab {
    fn ground(&self) -> Ground {
        Ground::new(&self.root, &self.root, &self.data)
    }
}

#[test]
fn the_files_of_the_project_are_its_own() {
    let lab = lab();
    let ground = lab.ground();
    let whole = lab.root.join("src/new/a.ts");
    for path in ["a.ts", "src/a.ts", "src/new/deep/a.ts", "./src/a.ts", "src/../a.ts", ".env.example", whole.to_str().unwrap()] {
        assert!(ground.has_file(path), "{path}");
    }
    let sibling = format!("{}-other/a.ts", lab.root.display());
    for path in ["", ".", "../a.ts", "src/../../a.ts", "/etc/passwd", sibling.as_str(), "data/chat/consents.json"] {
        assert!(!ground.has_file(path), "{path}");
    }
}

#[test]
fn files_that_decide_what_runs_or_hold_secrets_are_always_asked_about() {
    let ground = lab().ground();
    for path in [
        ".git/hooks/pre-commit",
        ".GIT/config",
        "sub/.git/config",
        ".claude/settings.json",
        ".codex/config.toml",
        ".vscode/tasks.json",
        ".husky/pre-push",
        ".mcp.json",
        ".env",
        ".env.local",
        "keys/server.pem",
        "prod.env",
        ".dev.vars",
        ".pypirc",
        // What runs by itself, and what agents are told.
        ".pre-commit-config.yaml",
        "lefthook.yml",
        ".githooks/pre-push",
        ".yarnrc",
        ".pnpmfile.cjs",
        ".cargo/config.toml",
        ".zed/tasks.json",
        "x.code-workspace",
        "CLAUDE.md",
        "sub/agents.md",
        // Other names of the same files on Windows.
        ".git./config",
        ".git /config",
        "GIT~1/config",
        ".env::$DATA",
    ] {
        assert!(!ground.has_file(path), "{path}");
    }
}

#[test]
fn a_link_out_of_the_project_leads_out_of_it() {
    let lab = lab();
    let outside = lab.root.parent().unwrap().join("outside");
    std::fs::create_dir_all(&outside).unwrap();
    std::fs::create_dir_all(lab.root.join(".git")).unwrap();
    #[cfg(unix)]
    let link = |to: &Path, name: &str| std::os::unix::fs::symlink(to, lab.root.join(name)).is_ok();
    // A junction needs no rights.
    #[cfg(windows)]
    let link = |to: &Path, name: &str| {
        let made = std::process::Command::new("cmd").args(["/d", "/c", "mklink", "/J"]).arg(lab.root.join(name)).arg(to).output();
        made.is_ok_and(|made| made.status.success())
    };
    assert!(link(&outside, "out") && link(&lab.root.join(".git"), "inner"));
    let ground = lab.ground();
    assert!(!ground.has_file("out/a.ts") && !ground.has_file("inner/config"));
    assert_eq!(ground.folder_of(&ground.dir(Some("out"), None)).unwrap(), ("out".into(), false));
}

#[test]
fn the_home_folder_is_no_project() {
    let home = home_dir();
    let ground = Ground::new(&home, &home, Path::new("/nowhere"));
    assert!(!ground.has_file("a.ts"));
    assert_eq!(ground.folder_of(&ground.dir(None, None)), Some((".".into(), false)));
}

#[test]
fn a_folder_is_seen_from_the_project() {
    let lab = lab();
    let ground = lab.ground();
    assert_eq!(ground.folder_of(&ground.dir(None, None)), Some((".".into(), true)));
    assert_eq!(ground.folder_of(&ground.dir(Some(""), None)), Some((".".into(), true)));
    assert_eq!(ground.folder_of(&ground.dir(Some("src"), None)), Some(("src".into(), true)));
    assert_eq!(ground.folder_of(&ground.dir(lab.root.join("src").to_str(), None)), Some(("src".into(), true)));
    let (folder, is_inside) = ground.folder_of(&ground.dir(Some(".."), None)).unwrap();
    assert!(!is_inside && Path::new(&folder).is_absolute());
    // A chat that works in a folder of the project.
    let below = Ground::new(&lab.root, &lab.root.join("src"), &lab.data);
    assert_eq!(below.folder_of(&below.dir(None, None)), Some(("src".into(), true)));
    assert!(below.has_file("a.ts") && below.has_file("../a.ts") && !below.has_file("../../a.ts"));
}
