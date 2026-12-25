//! The control works from behind: nothing in it may move the mouse, press keys, or take the focus of the user.

use std::path::Path;

const NEVER: &[&str] = &[
    "SendInput",
    "SetCursorPos",
    "mouse_event",
    "keybd_event",
    "SetFocus()",
    "SetForegroundWindow",
    "BringWindowToTop",
    "SwitchToThisWindow",
    "SetActiveWindow",
    "AttachThreadInput",
    "BlockInput",
    "SetClipboardData",
    "Win32_UI_Input",
];

fn read(dir: &Path, out: &mut Vec<(String, String)>) {
    for entry in std::fs::read_dir(dir).unwrap() {
        let path = entry.unwrap().path();
        if path.is_dir() {
            read(&path, out);
        } else {
            out.push((path.display().to_string(), std::fs::read_to_string(&path).unwrap()));
        }
    }
}

#[test]
fn nothing_presses_keys_or_moves_the_mouse() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR"));
    let mut files = Vec::new();
    read(&root.join("src"), &mut files);
    // The features the app gets; the tests have their own below.
    let manifest = std::fs::read_to_string(root.join("Cargo.toml")).unwrap();
    files.push(("Cargo.toml".into(), manifest.split("[dev-dependencies]").next().unwrap().into()));
    assert!(files.len() > 10);
    for (path, text) in &files {
        for word in NEVER {
            assert!(!text.contains(word), "{word} in {path}");
        }
    }
}
