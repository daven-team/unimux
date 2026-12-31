//! What becomes of each kind of data in the data folder of unimux when an agent or a chat is removed for good. This is the one
//! place that says it: a new file or folder there needs a row here, and the test below fails without one. What belongs to one
//! chat only (`<place>/<id of the chat>...`) goes by its row alone; rows of a shared file are taken out by the code the row names.
use std::path::{Path, PathBuf};

use crate::ids::ThreadId;
use crate::store::names_files;

/// What becomes of a kind of data.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum End {
    /// The files `<place>/<chat>.*` are erased with their chat.
    FilesOfChat,
    /// The folder `<place>/<chat>` is erased with its chat.
    FolderOfChat,
    /// Other things are in the same file. Says who takes the rows out.
    Rows(&'static str),
    /// It stays. Says why.
    Stays(&'static str),
}

/// A file or folder, relative to the data folder.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Kind {
    pub place: &'static str,
    pub end: End,
}

const fn kind(place: &'static str, end: End) -> Kind {
    Kind { place, end }
}

pub const KINDS: &[Kind] = &[
    // The chats.
    kind("chat/threads", End::FilesOfChat),
    kind("chat/queues", End::FilesOfChat),
    kind("chat/marks", End::FilesOfChat),
    kind("chat/branches", End::FilesOfChat),
    kind("chat/mcp", End::FilesOfChat),
    kind("chat/prompts", End::FilesOfChat),
    kind("chat/bridge", End::FilesOfChat),
    kind("chat/media", End::FolderOfChat),
    kind("chat/threads.json", End::Rows("ChatService::erase_chats, the last step of a chat; its .bak is written anew")),
    kind("chat/files.json", End::Rows("ChatService::erase_chats, by FileBook::forget_threads")),
    kind("chat/channels.json", End::Rows("removal/steps.rs, leave_groups")),
    kind("chat/conductor.json", End::Rows("removal/steps.rs, leave_groups")),
    kind("chat/removals", End::Rows("removal/journal.rs, once the removal is done")),
    kind("chat/consents.json", End::Stays("the user allowed it for a project, not for an agent")),
    kind("chat/claude-auto.json", End::Stays("the same for every chat")),
    kind("chat/claude-list.json", End::Stays("the same for every chat")),
    kind("chat/media-open", End::Stays("copies other programs opened; the sweep of the media removes them")),
    // The browser of the agents.
    kind("browser/log", End::FolderOfChat),
    kind("browser/downloads", End::FolderOfChat),
    kind("browser", End::Stays("the profile and the sites are the same for every agent")),
    // The automations.
    kind("automation/routines.json", End::Rows("removal/steps.rs, routines")),
    kind("automation/workflows.json", End::Stays("the step says that its agent is gone, and what starts it is turned off")),
    kind("automation/runs", End::Stays("the history of the workflows, which stay")),
    kind("automation/waits.json", End::Rows("removal/steps.rs, waits")),
    kind("dashboard", End::Stays("the cards are the user's now; the page says that their agent is gone")),
    // The agent.
    kind("agents", End::Rows("removal/mod.rs: the file of the agent goes to the bin")),
    kind("state.json", End::Rows("removal/steps.rs, settings")),
    kind("desk.json", End::Rows("removal/steps.rs, settings")),
    kind("usage", End::Stays("the statistics of use and cost count the past")),
    kind("control", End::Stays("the runs of terminal cells, which are no chats")),
    // Nothing here is of an agent or a chat.
    kind("accounts", End::Stays(NOT_OF_AN_AGENT)),
    kind("auto-switch.json", End::Stays(NOT_OF_AN_AGENT)),
    kind("changelog.json", End::Stays(NOT_OF_AN_AGENT)),
    kind("codex-accounts", End::Stays(NOT_OF_AN_AGENT)),
    kind("conversation-index-v2.bin", End::Stays("the search over the histories of the providers; it follows them")),
    kind("crash.log", End::Stays(NOT_OF_AN_AGENT)),
    kind("crash.old.log", End::Stays(NOT_OF_AN_AGENT)),
    kind("db", End::Stays(NOT_OF_AN_AGENT)),
    kind("git-trust.json", End::Stays(NOT_OF_AN_AGENT)),
    kind("github", End::Stays(NOT_OF_AN_AGENT)),
    kind("hooks", End::Stays(NOT_OF_AN_AGENT)),
    kind("instance.lock", End::Stays(NOT_OF_AN_AGENT)),
    kind("instance.sock", End::Stays(NOT_OF_AN_AGENT)),
    kind("limit-alerts.json", End::Stays(NOT_OF_AN_AGENT)),
    kind("mcp", End::Stays("the configs of terminal cells")),
    kind("mcp-servers", End::Stays(NOT_OF_AN_AGENT)),
    kind("prompts", End::Stays("the prompts of terminal cells")),
    kind("providers", End::Stays(NOT_OF_AN_AGENT)),
    kind("refresh-limits.json", End::Stays(NOT_OF_AN_AGENT)),
    kind("skills", End::Stays("skills are shared by the agents")),
    kind("ssh", End::Stays(NOT_OF_AN_AGENT)),
    kind("startup.log", End::Stays(NOT_OF_AN_AGENT)),
    kind("update", End::Stays(NOT_OF_AN_AGENT)),
    kind("updates", End::Stays(NOT_OF_AN_AGENT)),
    kind("usage-cache.json", End::Stays(NOT_OF_AN_AGENT)),
    kind("webview2", End::Stays("what the window keeps itself; `src/renderer/src/catalog/agentRemoval.ts` forgets the drafts")),
    kind("Local Storage", End::Stays(NOT_OF_AN_AGENT)),
    kind("lockfile", End::Stays(NOT_OF_AN_AGENT)),
];

const NOT_OF_AN_AGENT: &str = "nothing of an agent or a chat";

/// What of the disk goes with `chat`, relative to the data folder. Reads the folders: a file may have a second part or a leftover of
/// a write that was cut off. Empty for what is no id of a chat, so such a one never becomes a path.
pub(crate) fn places_of(data_dir: &Path, chat: &ThreadId) -> Vec<PathBuf> {
    if !names_files(&chat.0) {
        return Vec::new();
    }
    let begins = format!("{}.", chat.0);
    let mut places = Vec::new();
    for Kind { place, end } in KINDS {
        match end {
            End::FolderOfChat => places.push(Path::new(place).join(&chat.0)),
            End::FilesOfChat => {
                let entries = std::fs::read_dir(data_dir.join(place)).into_iter().flatten().flatten();
                let names = entries.map(|entry| entry.file_name()).filter(|name| name.to_string_lossy().starts_with(&begins));
                places.extend(names.map(|name| Path::new(place).join(name)));
            }
            End::Rows(_) | End::Stays(_) => {}
        }
    }
    places
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeSet;
    use std::fs;

    /// Whether `place`, or everything the code names below it, has a row.
    fn has_row(place: &str) -> bool {
        let under =
            |inner: &str, outer: &str| inner == outer || inner.strip_prefix(outer).is_some_and(|rest| rest.starts_with('/'));
        KINDS.iter().any(|kind| under(place, kind.place) || under(kind.place, place))
    }

    /// The code without its tests.
    fn code(path: &Path) -> String {
        let text = fs::read_to_string(path).unwrap().replace("\r\n", "\n");
        text.split("#[cfg(test)]\nmod ").next().unwrap_or_default().to_string()
    }

    fn sources(dir: &Path, found: &mut Vec<PathBuf>) {
        for entry in fs::read_dir(dir).unwrap().flatten() {
            let (path, name) = (entry.path(), entry.file_name().to_string_lossy().into_owned());
            if path.is_dir() {
                if name != "tests" && name != "target" {
                    sources(&path, found);
                }
            } else if name.ends_with(".rs") && !name.contains("test") && name != "testing.rs" {
                found.push(path);
            }
        }
    }

    /// The names joined one after another at the start of `text`: `.join("a").join("b")` is `a/b`.
    fn joined(mut text: &str) -> Option<String> {
        let mut names = Vec::new();
        while let Some(rest) = text.trim_start().strip_prefix(".join(\"") {
            let (name, after) = rest.split_once('"')?;
            names.push(name.to_string());
            text = after.strip_prefix(')')?;
        }
        (!names.is_empty()).then(|| names.join("/"))
    }

    #[test]
    fn every_file_of_the_chats_says_what_becomes_of_it() {
        let store = code(&Path::new(env!("CARGO_MANIFEST_DIR")).join("src/store/mod.rs"));
        let named = |name: &str| {
            let (_, value) = store.split_once(&format!("const {name}: &str = \"")).unwrap_or_else(|| panic!("{name}"));
            value.split('"').next().unwrap().to_string()
        };
        let places: BTreeSet<String> = store
            .split("self.root.join(")
            .skip(1)
            .map(|rest| {
                let given = rest.split(')').next().unwrap();
                match given.strip_prefix('"') {
                    Some(text) => text.trim_end_matches('"').to_string(),
                    None => named(given),
                }
            })
            .collect();
        assert!(places.len() >= 15, "the paths are read from the code: {places:?}");
        let without: Vec<_> = places.iter().filter(|place| !KINDS.iter().any(|k| k.place == format!("chat/{place}"))).collect();
        assert!(without.is_empty(), "say in KINDS what becomes of these when an agent is removed: {without:?}");
    }

    #[test]
    fn every_place_in_the_data_folder_says_what_becomes_of_it() {
        let mut files = Vec::new();
        for krate in fs::read_dir(Path::new(env!("CARGO_MANIFEST_DIR")).join("..")).unwrap().flatten() {
            if krate.path().join("src").is_dir() && krate.file_name() != "unimux-fakeagents" {
                sources(&krate.path().join("src"), &mut files);
            }
        }
        let mut places = BTreeSet::new();
        for file in &files {
            let text = code(file);
            for (at, name) in text.match_indices("data_dir") {
                // The folder of the system for every program, and the one of the updates, which has its own row.
                if ["local_app_", "update_dir("].iter().any(|before| text[..at].ends_with(before)) {
                    continue;
                }
                let rest = &text[at + name.len()..];
                let rest = rest.strip_prefix("()").unwrap_or(rest);
                places.extend(joined(rest.strip_prefix(')').unwrap_or(rest)));
            }
        }
        // The home folder and the clipboard of the tests.
        places.retain(|place| place != "home" && !place.starts_with("test-"));
        assert!(places.contains("automation/routines.json") && places.contains("browser"), "read from the code: {places:?}");
        let without: Vec<_> = places.iter().filter(|place| !has_row(place)).collect();
        assert!(without.is_empty(), "say in KINDS what becomes of these when an agent is removed: {without:?}");
    }

    #[test]
    fn only_what_has_the_id_of_the_chat_is_named() {
        let dir = tempfile::tempdir().unwrap();
        let (chat, other) = (ThreadId::new(), ThreadId::new());
        let put = |place: String| {
            let path = dir.path().join(place);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, "x").unwrap();
        };
        for id in [&chat.0, &other.0] {
            put(format!("chat/threads/{id}.jsonl"));
            put(format!("chat/threads/{id}.1.jsonl"));
            put(format!("chat/marks/{id}.json"));
        }
        let mut places = places_of(dir.path(), &chat);
        places.sort();
        let folders = ["browser/downloads", "browser/log", "chat/marks", "chat/media", "chat/threads", "chat/threads"];
        let ends = ["", "", ".json", "", ".1.jsonl", ".jsonl"];
        let expected: Vec<_> = folders.iter().zip(ends).map(|(f, end)| Path::new(f).join(format!("{}{end}", chat.0))).collect();
        assert_eq!(places, expected);
        for bad in ["", "..", "../threads", "a", &chat.0.to_uppercase()] {
            assert!(places_of(dir.path(), &ThreadId(bad.into())).is_empty(), "{bad}");
        }
    }
}
