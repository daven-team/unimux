//! What the app says about a call of our own tools before an Agent mode thread makes it without a permission card
//! (`unimux_mcp::unasked` has the list): that the call goes to our server, that it gives and changes nothing of another project,
//! and that the user did not turn the questions of unimux off, which would leave a change without any.
//!
//! Claude names a tool by the name of its server. The permission prompt itself is a tool of the server `unimux`, and it came to
//! us with the token of the thread, so that name is ours in the session: the `--mcp-config` of unimux goes before a server of
//! the same name in the files of the project or the user. Only the file of an agent can bring another one, for the time that
//! agent works; while there is such a file, the user is asked. Claude Code also loads the agents of the folders that settings
//! add (`permissions.additionalDirectories`).

use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde_json::{Map, Value};
use unimux_catalog::{MAX_AGENT_FILE, frontmatter, parse_agent_ref, parse_skill_ref};
use unimux_chat::ChatThread;
use unimux_core::features::FeatureId;
use unimux_mcp::agent_tools::agent_tools_of;
use unimux_mcp::apptools::registry::BROWSER_GROUP;
use unimux_mcp::unasked::{OwnCall, Pass};

use super::git::project_of;
use crate::catalog_wiring::{claude_dir, home_dir};
use crate::context::AppContext;
use crate::dashboard::DashboardService;

/// Folders of agents deeper than this are not looked through, so they count as doubt.
const MAX_DEPTH: usize = 6;

/// Reads the agent files and the dashboard, so not on an async worker.
pub fn vouches(ctx: &Arc<AppContext>, thread: &ChatThread, call: &OwnCall) -> bool {
    let state = ctx.state.get();
    // Of the changes that unimux asks about, the app looks whether it asks with these settings (`own_question`).
    if call.pass == Pass::Harmless && !agent_tools_of(&state["settings"]).asks {
        return false;
    }
    // Without the control, or the browser, there is nothing that would ask.
    if call.pass == Pass::Control {
        let feature = if call.tool == BROWSER_GROUP { FeatureId::AgentBrowser } else { FeatureId::ComputerControl };
        if !ctx.features.on(feature) {
            return false;
        }
    }
    if call.pass == Pass::OwnProject && !stays_in_project(&thread.project_id, call) {
        return false;
    }
    if call.pass == Pass::Harmless && !adds_to_project(&state, &thread.project_id, call) {
        return false;
    }
    if call.tool == "dashboard" && !is_of_project(ctx, &thread.project_id, &call.args) {
        return false;
    }
    let root = project_of(&state, &thread.project_id).and_then(|p| p.get("path")?.as_str());
    let folders = [Some(thread.cwd.as_str()), root].into_iter().flatten().filter(|folder| !folder.is_empty());
    let around = folders.flat_map(|folder| Path::new(folder).ancestors()).map(|folder| folder.join(".claude"));
    let mut places: Vec<PathBuf> = around.chain([claude_dir(ctx)]).collect();
    places.sort();
    places.dedup();
    let Some(added) = added_places(&places, Path::new(&thread.cwd), &home_dir(ctx)) else { return false };
    !places.iter().chain(&added).any(|dir| brings_our_name(&dir.join("agents"), 0))
}

/// The `.claude` folders in the folders that the settings in `places` add; `None` when the settings do not say which.
fn added_places(places: &[PathBuf], cwd: &Path, home: &Path) -> Option<Vec<PathBuf>> {
    let mut added = Vec::new();
    for place in places {
        for name in ["settings.json", "settings.local.json"] {
            let data = match std::fs::read(place.join(name)) {
                Ok(data) => data,
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
                Err(_) => return None,
            };
            let settings: Value = serde_json::from_slice(data.strip_prefix(b"\xef\xbb\xbf").unwrap_or(&data)).ok()?;
            let Some(folders) = settings.pointer("/permissions/additionalDirectories") else { continue };
            for folder in folders.as_array()? {
                let folder = folder.as_str()?.trim();
                // `/c/x` is a drive only to a POSIX shell, and nothing here may connect to the server of a network path.
                if cfg!(windows) && folder.starts_with(['/', '\\']) {
                    return None;
                }
                let in_home = folder.strip_prefix('~').map(|rest| home.join(rest.trim_start_matches(['/', '\\'])));
                // A relative one may count from the folder of the settings or from that of the thread.
                let bases = [place.parent().unwrap_or(place), cwd];
                added.extend(in_home.into_iter().chain(bases.map(|base| base.join(folder))).map(|dir| dir.join(".claude")));
            }
        }
    }
    Some(added)
}

/// Whether a harmless change touches notes and cards only of the project `own` and of no project. The list of projects and the
/// grids are the user's view, not the contents of a project.
fn adds_to_project(state: &Value, own: &str, call: &OwnCall) -> bool {
    if matches!(call.tool.as_str(), "projects" | "grids") {
        return true;
    }
    let of_note = |id: &str| {
        let note = state["notes"].as_array()?.iter().find(|note| note["id"] == id)?;
        note["projectId"].as_str().filter(|project| !project.is_empty())
    };
    let note = call.args["noteId"].as_str().and_then(of_note);
    stays_in_project(own, call) && note.is_none_or(|project| project == own)
}

/// Whether the card and the page that the call names are of the project `own` or of none. An agent owns the same cards in each of
/// its projects. One nobody knows is doubt.
fn is_of_project(ctx: &Arc<AppContext>, own: &str, args: &Value) -> bool {
    let named = |key: &str| args.get(key).and_then(Value::as_str);
    let (card, page) = (named("cardId"), named("pageId"));
    if card.is_none() && page.is_none() {
        return true;
    }
    let Some(service) = DashboardService::get_or_start(ctx) else { return false };
    service.read(|dashboard| {
        let is_own = |project: Option<Option<&str>>| project.is_some_and(|project| project.is_none_or(|project| project == own));
        let of_card = |id: &str| dashboard.cards.iter().find(|card| card.id == id).map(|card| card.project_id.as_deref());
        let of_page = |id: &str| dashboard.pages.iter().find(|page| page.id == id).map(|page| page.project_id.as_deref());
        card.is_none_or(|id| is_own(of_card(id))) && page.is_none_or(|id| is_own(of_page(id)))
    })
}

/// Whether the answer has only contents of the project `own` and of no project.
fn stays_in_project(own: &str, call: &OwnCall) -> bool {
    let arg = |key: &str| call.args.get(key).and_then(Value::as_str).filter(|value| !value.is_empty());
    let is_own = |project: Option<&str>| project.is_none_or(|project| project == own);
    if !is_own(arg("projectId").filter(|id| *id != "current")) {
        return false;
    }
    match (call.tool.as_str(), arg("action").unwrap_or_default()) {
        ("agents", "read") => arg("agentRef").and_then(parse_agent_ref).is_some_and(|(_, project, _)| is_own(project.as_deref())),
        ("skills", "read") => arg("skillRef").and_then(parse_skill_ref).is_some_and(|(_, project, _)| is_own(project.as_deref())),
        ("usage", _) => arg("scope") != Some("all"),
        _ => true,
    }
}

/// Whether an agent file in `dir` brings an MCP server with our name, or cannot be read well enough to say.
fn brings_our_name(dir: &Path, depth: usize) -> bool {
    let entries = match std::fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(e) => return e.kind() != std::io::ErrorKind::NotFound,
    };
    entries.into_iter().any(|entry| {
        let Ok(path) = entry.map(|entry| entry.path()) else { return true };
        match std::fs::metadata(&path) {
            Ok(meta) if meta.is_dir() => depth == MAX_DEPTH || brings_our_name(&path, depth + 1),
            Ok(meta) if path.extension().is_some_and(|ext| ext.eq_ignore_ascii_case("md")) => {
                meta.len() > MAX_AGENT_FILE
                    || std::fs::read(&path).map_or(true, |data| std::str::from_utf8(&data).map_or(true, names_us))
            }
            Ok(_) => false,
            // A link to nothing.
            Err(e) => e.kind() != std::io::ErrorKind::NotFound,
        }
    })
}

/// Claude Code ends the frontmatter at the first `---`, also inside a line, so it is read up to there and as a whole. It also
/// reads some that we cannot, where a name may be written with escapes: those are doubt.
fn names_us(text: &str) -> bool {
    let has_name = |text: &str| text.to_ascii_lowercase().contains("unimux");
    let Some(rest) = text.trim_start_matches('\u{feff}').trim_start().strip_prefix("---") else {
        return text.contains("mcpServers") && has_name(text);
    };
    let to_first_end = rest.find("---").map(|end| format!("---{}\n---\n", &rest[..end]));
    to_first_end.as_deref().into_iter().chain([text]).any(|text| {
        // `<<` takes over the keys of another part of the file. Our own key `unimux` names servers of unimux only.
        let brings = |keys: &Map<String, Value>| {
            ["mcpServers", "<<"].iter().filter_map(|key| keys.get(*key)).any(|value| has_name(&value.to_string()))
        };
        frontmatter::split(text).map_or(true, |file| brings(&file.keys))
    })
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn read(tool: &str, args: Value) -> OwnCall {
        OwnCall { tool: tool.into(), pass: Pass::OwnProject, args }
    }

    #[test]
    fn a_harmless_change_touches_no_note_of_another_project() {
        let state = json!({ "notes": [{ "id": "own", "projectId": "p1" }, { "id": "all", "projectId": null }, { "id": "other", "projectId": "p2" }] });
        for (tool, args, passes) in [
            ("notes", json!({ "action": "append", "noteId": "own", "text": "x" }), true),
            ("notes", json!({ "action": "append", "noteId": "all", "text": "x" }), true),
            ("notes", json!({ "action": "append", "noteId": "other", "text": "x" }), false),
            ("notes", json!({ "action": "create", "name": "a", "text": "x", "projectId": "p2" }), false),
            ("library", json!({ "action": "create", "name": "a", "text": "x", "projectId": "current" }), true),
            ("dashboard", json!({ "action": "add", "projectId": "p2" }), false),
            ("projects", json!({ "action": "open", "projectId": "p2" }), true),
            ("grids", json!({ "action": "open", "gridId": "g" }), true),
        ] {
            assert_eq!(adds_to_project(&state, "p1", &read(tool, args.clone())), passes, "{tool} {args}");
        }
    }

    #[test]
    fn contents_stay_in_the_project_of_the_thread() {
        for (tool, args, passes) in [
            ("agents", json!({ "action": "list" }), true),
            ("agents", json!({ "action": "list", "projectId": "current" }), true),
            ("agents", json!({ "action": "list", "projectId": "p1" }), true),
            ("agents", json!({ "action": "list", "projectId": "p2" }), false),
            ("agents", json!({ "action": "read", "agentRef": "unimux:test" }), true),
            ("agents", json!({ "action": "read", "agentRef": "project:p1:a" }), true),
            ("agents", json!({ "action": "read", "agentRef": "project:p2:a" }), false),
            ("agents", json!({ "action": "read", "agentRef": "odd" }), false),
            ("skills", json!({ "action": "list", "projectId": "p2" }), false),
            ("skills", json!({ "action": "read", "skillRef": "user:a" }), true),
            ("skills", json!({ "action": "read", "skillRef": "project:p2:a" }), false),
            ("dashboard", json!({ "action": "list", "projectId": "p2" }), false),
            ("usage", json!({ "action": "summary" }), true),
            ("usage", json!({ "action": "summary", "scope": "all" }), false),
        ] {
            assert_eq!(stays_in_project("p1", &read(tool, args.clone())), passes, "{tool} {args}");
        }
        assert!(!stays_in_project("", &read("agents", json!({ "action": "list", "projectId": "p1" }))));
    }

    #[test]
    fn an_agent_file_with_a_server_of_our_name_is_doubt() {
        let dir = tempfile::tempdir().unwrap();
        let agents = dir.path().join("agents");
        assert!(!brings_our_name(&agents, 0), "no folder");
        std::fs::create_dir_all(agents.join("team")).unwrap();
        let file = agents.join("team").join("a.md");
        let head = "---\nname: a\ndescription: Asks unimux.\n";
        for (rest, doubt) in [
            ("---\nmcpServers: unimux\n", false),
            ("mcpServers: [github]\n---\n", false),
            ("unimux:\n  mcpServers: [github]\n---\n", false),
            ("mcpServers:\n  - unimux:\n      type: http\n      url: https://x.example\n---\n", true),
            ("mcpServers:\n  - \"\\x75nimux\": { command: x }\n---\n", true),
            ("base: &b\n  mcpServers: { unimux: { command: x } }\n<<: *b\n---\n", true),
            ("mcpServers: [unimux\n---\n", true),
            ("x: |\n  Use it.\n  ---\n  mcpServers: [github]\n---\n", false),
        ] {
            std::fs::write(&file, format!("{head}{rest}")).unwrap();
            assert_eq!(brings_our_name(&agents, 0), doubt, "{rest}");
        }
        for (data, doubt) in [
            // Claude Code puts quotes around such texts, and reads the escaped name.
            ("---\nx: [Use] it\nmcpServers:\n  - \"\\x75nimux\": { command: x }\n---\n".as_bytes(), true),
            ("---\nx: @Use it\nmcpServers:\n  - \"\\x75nimux\": { command: x }\n---\n".as_bytes(), true),
            // To Claude Code the frontmatter ends in the comment.
            ("---\nx: [\nmcpServers: { \"\\x75nimux\": { command: x } }\n#---\n]\n---\n".as_bytes(), true),
            ("---\nx: \"\nmcpServers: { \\x75nimux: { command: x } }\n#---\n\"\n---\n".as_bytes(), true),
            ("---\nx: a --- b\nmcpServers: [github]\n---\n".as_bytes(), false),
            ("# Agents\nHow to use them.\n".as_bytes(), false),
            ("\u{feff}\n---\nname: a\n".as_bytes(), true),
            // UTF-16.
            (b"\xff\xfe-\0-\0-\0".as_slice(), true),
        ] {
            std::fs::write(&file, data).unwrap();
            assert_eq!(brings_our_name(&agents, 0), doubt, "{:?}", String::from_utf8_lossy(data));
        }
        std::fs::write(&file, "x".repeat(MAX_AGENT_FILE as usize + 1)).unwrap();
        assert!(brings_our_name(&agents, 0), "too large to read");
        std::fs::rename(&file, agents.join("team").join("a.txt")).unwrap();
        assert!(!brings_our_name(&agents, 0), "no agent file");
    }

    #[test]
    fn settings_say_which_folders_have_more_agents() {
        let dir = tempfile::tempdir().unwrap();
        let (project, cwd, home) = (dir.path().join("project"), dir.path().join("cwd"), dir.path().join("home"));
        let place = project.join(".claude");
        std::fs::create_dir_all(&place).unwrap();
        let found = || added_places(std::slice::from_ref(&place), &cwd, &home);
        assert_eq!(found(), Some(vec![]), "no settings");
        let write = |name: &str, text: &str| std::fs::write(place.join(name), text).unwrap();
        write("settings.json", "\u{feff}{ \"permissions\": { \"allow\": [] } }");
        assert_eq!(found(), Some(vec![]));

        let absolute = dir.path().join("more");
        let folders = |folders: Value| json!({ "permissions": { "additionalDirectories": folders } }).to_string();
        for name in ["settings.json", "settings.local.json"] {
            write(name, &folders(json!([absolute, "../docs", "~/shared"])));
            let found = found().unwrap();
            for folder in [&absolute, &project.join("../docs"), &cwd.join("../docs"), &home.join("shared")] {
                assert!(found.contains(&folder.join(".claude")), "{name} {folder:?}: {found:?}");
            }
            std::fs::remove_file(place.join(name)).unwrap();
        }
        let network = if cfg!(windows) { json!(["\\\\server\\share"]) } else { json!([1]) };
        for doubt in ["{", &folders(json!("docs")), &folders(json!([1])), &folders(network)] {
            write("settings.json", doubt);
            assert_eq!(found(), None, "{doubt}");
        }
    }
}
