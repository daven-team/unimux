use super::*;

/// The tests of one folder that is a root, and one next to it that is none.
struct Rig {
    _dir: tempfile::TempDir,
    root: PathBuf,
    outside: PathBuf,
    roots: Roots,
}

fn rig() -> Rig {
    let dir = tempfile::tempdir().unwrap();
    let (root, outside) = (dir.path().join("project"), dir.path().join("elsewhere"));
    for folder in [&root, &outside] {
        std::fs::create_dir_all(folder.join("sub")).unwrap();
        std::fs::write(folder.join("a.png"), "a").unwrap();
        std::fs::write(folder.join("sub").join("b.png"), "b").unwrap();
    }
    Rig { roots: Roots::new([root.clone()]), root, outside, _dir: dir }
}

impl Rig {
    fn resolve(&self, text: &str) -> Resolved {
        resolve_local(text, &self.root, &self.roots)
    }

    fn inside(&self, path: &str) -> Resolved {
        Resolved::Inside(std::fs::canonicalize(self.root.join(path)).unwrap())
    }

    fn outside(&self, path: &str) -> Resolved {
        Resolved::Outside(std::fs::canonicalize(self.outside.join(path)).unwrap())
    }
}

fn text(path: &Path) -> &str {
    path.to_str().unwrap()
}

/// A link to a folder that everybody may make: a junction on Windows.
fn link_folder(target: &Path, link: &Path) {
    #[cfg(windows)]
    junction::create(target, link).unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(target, link).unwrap();
}

/// A real symbolic link with this very target. Windows lets only some users make one: `false` when it does not.
fn symlink(target: &str, link: &Path) -> bool {
    #[cfg(windows)]
    let made = std::os::windows::fs::symlink_file(target, link);
    #[cfg(unix)]
    let made = std::os::unix::fs::symlink(target, link);
    made.is_ok()
}

const NETWORK: Resolved = Resolved::Refused(RefuseReason::Network);
const BAD: Resolved = Resolved::Refused(RefuseReason::BadPath);
const MISSING: Resolved = Resolved::Refused(RefuseReason::NotFound);

#[test]
fn a_file_is_inside_or_outside_however_it_is_written() {
    let rig = rig();
    assert_eq!(rig.resolve("a.png"), rig.inside("a.png"));
    assert_eq!(rig.resolve("./sub/../sub//b.png"), rig.inside("sub/b.png"));
    assert_eq!(rig.resolve(text(&rig.root.join("a.png"))), rig.inside("a.png"));
    assert_eq!(rig.resolve(text(&rig.outside.join("a.png"))), rig.outside("a.png"));
    assert_eq!(rig.resolve("../elsewhere/a.png"), rig.outside("a.png"));
    assert_eq!(rig.resolve("none.png"), MISSING);
    assert_eq!(rig.resolve("a.png/b"), MISSING);
    assert_eq!(rig.resolve("sub"), Resolved::Refused(RefuseReason::NotAFile));
    assert_eq!(rig.resolve("."), Resolved::Refused(RefuseReason::NotAFile));
    for bad in ["", "a\0.png", "http://example.com/a.png", "data://x"] {
        assert_eq!(rig.resolve(bad), BAD, "{bad:?}");
    }
    // A name that only starts like the root.
    let beside = rig.root.with_file_name("project2");
    std::fs::create_dir(&beside).unwrap();
    std::fs::write(beside.join("a.png"), "x").unwrap();
    assert!(matches!(rig.resolve(text(&beside.join("a.png"))), Resolved::Outside(_)));
}

#[test]
fn a_file_address_is_unescaped_once() {
    let rig = rig();
    std::fs::write(rig.root.join("a b%20.png"), "x").unwrap();
    let base = text(&rig.root).replace('\\', "/");
    let slash = if cfg!(windows) { "/" } else { "" };
    for start in ["file://", "file:", "FILE://localhost"] {
        assert_eq!(rig.resolve(&format!("{start}{slash}{base}/a%20b%2520.png?x#y")), rig.inside("a b%20.png"), "{start}");
    }
    // In a path nothing is an escape.
    assert_eq!(rig.resolve("a b%20.png"), rig.inside("a b%20.png"));
    assert_eq!(rig.resolve("a%20b%2520.png"), MISSING);
    for (address, refused) in [
        ("file://host.invalid/share/a.png", NETWORK),
        ("file:////host.invalid/share/a.png", NETWORK),
        ("file:///%5C%5Chost.invalid/share/a.png", NETWORK),
        ("file:%2F%2Fhost.invalid/share/a.png", NETWORK),
        ("file:///a%00.png", BAD),
        ("file:///%ff.png", BAD),
        ("file:", BAD),
    ] {
        // A single slash more or less is another way to the same server.
        let got = rig.resolve(address);
        assert!(got == refused || (refused == NETWORK && got == BAD), "{address}: {got:?}");
    }
}

/// `split` and `parse` know both systems, whatever this one is.
#[test]
fn no_spelling_of_another_computer_or_a_device_passes_the_text_check() {
    let windows = |text: &str| parse(text, true).and_then(|w| check_volume(&w.volume.unwrap_or(Volume::Root), &Roots::default()));
    for network in [
        r"\\host\share\a.png",
        "//host/share/a.png",
        r"\/host\share\a.png",
        r"/\host/share/a.png",
        r"\\?\UNC\host\share\a.png",
        r"\\?\unc\host\share\a.png",
        r"\\host@SSL\DavWWWRoot\a.png",
        r"\\127.0.0.1\c$\a.png",
        r"\\host",
        r"\\\host\share",
        "file://host/share/a.png",
        r"file:\\host\share\a.png",
        "file:////host/share/a.png",
        "file:///%5c%5Chost/share/a.png",
    ] {
        assert_eq!(windows(network), Err(RefuseReason::Network), "{network}");
    }
    for bad in [
        r"\\.\PhysicalDrive0",
        r"\\.\pipe\x",
        r"\\.\C:\a.png",
        "//?/C:/a.png",
        r"\\?\GLOBALROOT\Device\Mup\host\share\a.png",
        r"\\?\Volume{00000000-0000-0000-0000-000000000000}\a.png",
        r"\??\UNC\host\share\a.png",
        r"\\?\C:a.png",
        "C:a.png",
        r"C:\a.png:stream",
        r"C:\a.png::$DATA",
        r"C:\sub:x\a.png",
        "a.png:12",
        "NUL",
        r"C:\sub\con.png",
        r"C:\com1\a.png",
        "sub/LPT\u{b2}.txt",
        r"C:\a.png.",
        "a.png ",
        r"C:\a*.png",
        "a\u{1}.png",
    ] {
        assert_eq!(windows(bad), Err(RefuseReason::BadPath), "{bad}");
    }
    let written = |text: &str| parse(text, true).unwrap();
    for text in [
        "c:/sub/a.png",
        r"C:\sub\a.png",
        r"\\?\C:\sub\a.png",
        "file:///C:/sub/a.png",
        "file:///c%3A/sub/a.png",
        "file://C:/sub/a.png",
    ] {
        let written = written(text);
        let parts: Vec<_> = written.parts.iter().map(String::as_str).filter(|p| !p.is_empty()).collect();
        assert_eq!((written.volume, parts), (Some(Volume::Drive('C')), vec!["sub", "a.png"]), "{text}");
    }
    assert_eq!(written("console.txt").parts, ["console.txt"]);

    for network in ["//host/share/a.png", r"\\host\share\a.png", "file://host/a.png"] {
        assert_eq!(parse(network, false), Err(RefuseReason::Network), "{network}");
    }
    let parts = |path: &str| path.split('/').map(str::to_string).collect::<Vec<_>>();
    for (path, is_net) in [
        ("net/host/a", true),
        ("Network/Servers/host", true),
        ("NET/host", true),
        ("System/Volumes/Data/net/host", true),
        ("Users/net/a", false),
        ("System/Volumes/Data/Users", false),
    ] {
        assert_eq!(is_automount(&parts(path)), is_net, "{path}");
    }
}

#[test]
fn a_project_on_a_share_lets_only_its_own_share_pass() {
    let share = |server: &str, share: &str| Volume::Share(server.into(), share.into());
    let place = Place { volume: share("nas", "work"), parts: vec!["project".into()] };
    let roots = Roots { inside: vec![Root { given: Some(place), real: PathBuf::from("/none") }], never: Vec::new() };
    let check = |text: &str| check_volume(&split(text, true).unwrap().volume.unwrap(), &roots);
    assert_eq!(check(r"\\NAS\Work\project\a.png"), Ok(()));
    assert_eq!(check("//nas/work/other/a.png"), Ok(()));
    assert_eq!(check(r"\\nas\private\a.png"), Err(RefuseReason::Network));
    assert_eq!(check(r"\\nas2\work\a.png"), Err(RefuseReason::Network));
}

/// Through the share every Windows has of its own drive, where the user may use it.
#[cfg(windows)]
#[test]
fn a_file_on_a_share_is_found_only_from_a_project_there() {
    let rig = rig();
    let real = shown_path(&std::fs::canonicalize(&rig.root).unwrap());
    let on_share = format!(r"\\localhost\{}$\{}", &real[..1], &real[3..]);
    if std::fs::metadata(&on_share).is_err() {
        eprintln!("skipped: no administrative share");
        return;
    }
    let file = format!(r"{on_share}\a.png");
    assert_eq!(rig.resolve(&file), NETWORK);
    let roots = Roots::new([PathBuf::from(&on_share)]);
    for text in ["a.png", file.as_str()] {
        let Resolved::Inside(found) = resolve_local(text, Path::new(&on_share), &roots) else { panic!("{text}") };
        assert!(shown_path(&found).to_lowercase().starts_with(r"\\localhost\"), "{found:?}");
        assert_eq!(open_resolved(&found).unwrap().size(), 1);
    }
    assert_eq!(resolve_local(r"\\localhost\none\a.png", Path::new(&on_share), &roots), NETWORK);
}

#[test]
fn links_are_followed_by_hand_and_their_targets_judged() {
    let rig = rig();
    link_folder(&rig.outside, &rig.root.join("out"));
    link_folder(&rig.root.join("sub"), &rig.root.join("in"));
    link_folder(&rig.root.join("out"), &rig.root.join("chain"));
    assert_eq!(rig.resolve("out/a.png"), rig.outside("a.png"));
    assert_eq!(rig.resolve("chain/a.png"), rig.outside("a.png"));
    assert_eq!(rig.resolve("in/b.png"), rig.inside("sub/b.png"));
    // The folder above the target of the link, not above the link.
    assert_eq!(rig.resolve("out/../elsewhere/a.png"), rig.outside("a.png"));
    assert_eq!(rig.resolve("in/../a.png"), rig.inside("a.png"));
    // The links lead in a circle.
    let (one, two) = (rig.root.join("one"), rig.root.join("two"));
    std::fs::create_dir(&two).unwrap();
    link_folder(&two, &one);
    std::fs::remove_dir(&two).unwrap();
    link_folder(&one, &two);
    assert_eq!(rig.resolve("one/a.png"), Resolved::Refused(RefuseReason::TooManyLinks));
}

/// `host.invalid` never exists: had anybody asked for it, the answer would be "not found", and late.
#[test]
fn a_link_to_another_computer_is_refused_before_it_is_followed() {
    let rig = rig();
    let target = if cfg!(windows) { r"\\host.invalid\s" } else { "//host.invalid/s" };
    let folder_link = rig.root.join("folder");
    #[cfg(windows)]
    junction::create(r"\\?\UNC\host.invalid\s", &folder_link).unwrap();
    #[cfg(unix)]
    assert!(symlink(target, &folder_link));
    link_folder(&folder_link, &rig.root.join("chain"));
    for text in ["folder/a.png", "folder", "chain/a.png", "sub/../folder/x/../a.png"] {
        assert_eq!(rig.resolve(text), NETWORK, "{text}");
    }
    if !symlink(&format!("{target}/a.png"), &rig.root.join("file.png")) {
        eprintln!("skipped: this user makes no symbolic links");
        return;
    }
    assert_eq!(rig.resolve("file.png"), NETWORK);
    assert!(symlink("file.png", &rig.root.join("relative.png")));
    assert_eq!(rig.resolve("relative.png"), NETWORK);
    assert!(symlink("../elsewhere/a.png", &rig.root.join("near.png")));
    assert_eq!(rig.resolve("near.png"), rig.outside("a.png"));
}

#[test]
fn the_links_on_the_way_to_the_project_are_the_users_own() {
    let rig = rig();
    let way = rig.root.with_file_name("way");
    link_folder(&rig.root, &way);
    let roots = Roots::new([way.clone()]);
    for text in [text(&way.join("a.png")), "a.png", text(&rig.root.join("a.png"))] {
        assert_eq!(resolve_local(text, &way, &roots), rig.inside("a.png"), "{text}");
    }
    assert_eq!(resolve_local("../elsewhere/a.png", &way, &roots), rig.outside("a.png"));
    // What it finds is told by the path of the project, which the user knows.
    let real = std::fs::canonicalize(rig.root.join("sub").join("b.png")).unwrap();
    let shown = way.join("sub").join("b.png");
    assert_eq!(Path::new(&roots.path_for_user(&real)), shown);
    let working_in_real = Roots::new([rig.root.clone(), way]);
    assert_eq!(Path::new(&working_in_real.path_for_user(&real)), shown);
    assert_eq!(rig.roots.below(&real), Some(Path::new("sub").join("b.png").as_path()));
    let outside = std::fs::canonicalize(rig.outside.join("a.png")).unwrap();
    assert_eq!((roots.path_for_user(&outside), roots.below(&outside)), (shown_path(&outside), None));
}

#[test]
fn the_data_of_the_app_is_never_given_out() {
    let rig = rig();
    let data = rig.root.join("data");
    let own = data.join("project");
    std::fs::create_dir_all(&own).unwrap();
    std::fs::write(data.join("state.json"), "{}").unwrap();
    std::fs::write(own.join("a.png"), "x").unwrap();
    link_folder(&data, &rig.root.join("link"));
    // The project is a folder above the data.
    let roots = Roots::new([rig.root.clone()]).never(&data);
    for text in ["data/state.json", "link/state.json", "data/project/a.png"] {
        assert_eq!(resolve_local(text, &rig.root, &roots), Resolved::Refused(RefuseReason::Private), "{text}");
    }
    assert_eq!(resolve_local("a.png", &rig.root, &roots), rig.inside("a.png"));
    let roots = Roots::new([own.clone()]).never(&data);
    assert_eq!(resolve_local("a.png", &own, &roots), rig.inside("data/project/a.png"));
    assert_eq!(resolve_local("../state.json", &own, &roots), Resolved::Refused(RefuseReason::Private));
    // The data folder opened as a project.
    let roots = Roots::new([data.clone()]).never(&data);
    assert_eq!(resolve_local("state.json", &data, &roots), Resolved::Refused(RefuseReason::Private));
}

#[test]
fn a_path_longer_than_260_characters_is_found() {
    let rig = rig();
    let deep = (0..6).fold(std::fs::canonicalize(&rig.root).unwrap(), |path, _| path.join("d".repeat(50)));
    std::fs::create_dir_all(&deep).unwrap();
    std::fs::write(deep.join("a.png"), "deep").unwrap();
    let relative = format!("{}/a.png", vec!["d".repeat(50); 6].join("/"));
    let Resolved::Inside(real) = rig.resolve(&relative) else { panic!("not found") };
    assert!(real.as_os_str().len() > 260);
    assert_eq!(rig.resolve(&shown_path(&real)), Resolved::Inside(real.clone()));
    assert_eq!(open_resolved(&real).unwrap().size(), 4);
    // The root may be as deep.
    assert_eq!(resolve_local("a.png", &deep, &Roots::new([deep.clone()])), Resolved::Inside(real));
}

#[test]
fn another_file_in_the_place_of_the_resolved_one_is_refused() {
    let rig = rig();
    let Resolved::Inside(real) = rig.resolve("sub/b.png") else { panic!("not found") };
    // The folder becomes a link after the check.
    std::fs::rename(rig.root.join("sub"), rig.root.join("old")).unwrap();
    link_folder(&rig.outside.join("sub"), &rig.root.join("sub"));
    assert_eq!(open_resolved(&real).unwrap_err(), RefuseReason::Changed);

    let Resolved::Inside(real) = rig.resolve("a.png") else { panic!("not found") };
    let file = open_resolved(&real).unwrap();
    assert!(file.is_unchanged());
    std::fs::write(rig.root.join("new.png"), "a").unwrap();
    std::fs::rename(rig.root.join("a.png"), rig.root.join("moved.png")).unwrap();
    std::fs::rename(rig.root.join("new.png"), rig.root.join("a.png")).unwrap();
    assert!(!file.is_unchanged(), "another file has its name");
    let file = open_resolved(&real).unwrap();
    std::fs::write(&real, "longer").unwrap();
    assert!(!file.is_unchanged());
}

#[cfg(unix)]
#[test]
fn a_pipe_is_no_file_and_nobody_waits_for_it() {
    let rig = rig();
    let pipe = rig.root.join("pipe.png");
    let name = std::ffi::CString::new(text(&pipe)).unwrap();
    // SAFETY: a string that ends in a zero.
    assert_eq!(unsafe { libc::mkfifo(name.as_ptr(), 0o600) }, 0);
    assert_eq!(rig.resolve("pipe.png"), Resolved::Refused(RefuseReason::NotAFile));
    // Also when it takes the place of a file after the check.
    assert_eq!(open_resolved(&std::fs::canonicalize(&pipe).unwrap()).unwrap_err(), RefuseReason::NotAFile);
}

#[test]
fn a_link_may_name_a_line_and_be_escaped() {
    let rig = rig();
    std::fs::write(rig.root.join("a b.rs"), "x").unwrap();
    let file = rig.inside("a b.rs");
    let resolve = |text: &str| resolve_link(text, &rig.root, &rig.roots);
    for (text, line) in [
        ("a b.rs", None),
        ("a%20b.rs", None),
        ("a b.rs:12", Some(12)),
        ("a b.rs:12:5", Some(12)),
        ("a%20b.rs#L7", Some(7)),
        ("a b.rs#L7-L9", Some(7)),
        ("a b.rs:120-140", Some(120)),
        ("a%20b.rs:12:5-14:2", Some(12)),
        ("a b.rs#top", None),
        ("a%20b.rs#top", None),
        ("a b.rs#Licence", None),
        ("a b.rs?x", None),
        ("a%20b.rs?plain=1#L7", Some(7)),
    ] {
        assert_eq!(resolve(text), (file.clone(), line), "{text}");
    }
    let slash = if cfg!(windows) { "/" } else { "" };
    let address = format!("file://{slash}{}/a%20b.rs#L3", text(&rig.root).replace('\\', "/"));
    assert_eq!(resolve(&address), (file.clone(), Some(3)));
    // The path of an address alone, `/C:/project/a.rs` on Windows.
    let path = address.trim_start_matches("file:").replacen("//", "", 1);
    assert_eq!(resolve(&path), (file, Some(3)));
    std::fs::write(rig.root.join("day-2"), "x").unwrap();
    assert_eq!(resolve("day-2:12"), (rig.inside("day-2"), Some(12)));
    assert_eq!(resolve("none.rs:3"), (MISSING, None));
    assert_eq!(resolve("none.rs#top"), (MISSING, None));
    // A name may have such a sign.
    std::fs::write(rig.root.join("a#b.rs"), "x").unwrap();
    std::fs::write(rig.root.join("a"), "x").unwrap();
    assert_eq!(resolve("a#b.rs"), (rig.inside("a#b.rs"), None));
    assert_eq!(resolve("a%23b.rs#top"), (rig.inside("a#b.rs"), None));
    // What the escapes hide is judged like any other text.
    for text in ["%5C%5Chost.invalid/s/a.png", "//host.invalid/s/a.png:3", "%2F%2Fhost.invalid/s/a.png"] {
        assert_eq!(resolve(text).0, NETWORK, "{text}");
    }
    #[cfg(unix)]
    {
        std::fs::write(rig.root.join("a:12"), "x").unwrap();
        assert_eq!(resolve("a:12"), (rig.inside("a:12"), None));
    }
}
