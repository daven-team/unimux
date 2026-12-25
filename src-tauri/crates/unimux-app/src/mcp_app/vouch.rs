//! What the app says about a read of our own tools before an Agent mode thread makes it without a permission question
//! (`unimux_mcp::unasked` has the list): that the call goes to our server and gives nothing of another project.
//!
//! Claude names a tool by the name of its server. The permission prompt itself is a tool of the server `unimux`, and it came to
//! us with the token of the thread, so that name is ours in the session: the `--mcp-config` of unimux goes before a server of
//! the same name in the files of the project or the user. Only the file of an agent can bring another one, for the time that
//! agent works; while there is such a file, the user is asked.

use std::path::{Path, PathBuf};

use serde_json::Value;
use unimux_catalog::{MAX_AGENT_FILE, frontmatter, parse_agent_ref, parse_skill_ref};
use unimux_chat::ChatThread;
use unimux_mcp::unasked::{OwnRead, Reach};

use super::git::project_of;
use crate::catalog_wiring::claude_dir;
use crate::context::AppContext;

/// Folders of agents deeper than this are not looked through, so they count as doubt.
const MAX_DEPTH: usize = 6;

/// Reads the agent files, so not on an async worker.
pub fn vouches(ctx: &AppContext, thread: &ChatThread, read: &OwnRead) -> bool {
    let state = ctx.state.get();
    if read.reach == Reach::OwnProject && !stays_in_project(&state, &thread.project_id, read) {
        return false;
    }
    let root = project_of(&state, &thread.project_id).and_then(|p| p.get("path")?.as_str());
    let folders = [Some(thread.cwd.as_str()), root].into_iter().flatten().filter(|folder| !folder.is_empty());
    let around = folders.flat_map(|folder| Path::new(folder).ancestors()).map(|folder| folder.join(".claude"));
    let mut places: Vec<PathBuf> = around.chain([claude_dir(ctx)]).map(|dir| dir.join("agents")).collect();
    places.sort();
    places.dedup();
    !places.iter().any(|dir| brings_our_name(dir, 0))
}

/// Whether the answer has only contents of the project `own` and of no project.
fn stays_in_project(state: &Value, own: &str, read: &OwnRead) -> bool {
    let arg = |key: &str| read.args.get(key).and_then(Value::as_str).filter(|value| !value.is_empty());
    let is_own = |project: Option<&str>| project.is_none_or(|project| project == own);
    if !is_own(arg("projectId").filter(|id| *id != "current")) {
        return false;
    }
    let items = || ["notes", "snippets"].iter().filter_map(|key| state.get(key)?.as_array()).flatten();
    let item_is_own = |item: &Value| is_own(item.get("projectId").and_then(Value::as_str).filter(|id| !id.is_empty()));
    match (read.tool.as_str(), arg("action").unwrap_or_default()) {
        ("agents", "read") => arg("agentRef").and_then(parse_agent_ref).is_some_and(|(_, project, _)| is_own(project.as_deref())),
        ("skills", "read") => arg("skillRef").and_then(parse_skill_ref).is_some_and(|(_, project, _)| is_own(project.as_deref())),
        ("library", "read") => {
            items().find(|item| item.get("id").and_then(Value::as_str) == arg("itemId")).is_some_and(item_is_own)
        }
        // Without a project it lists the items of all of them, with the start of their texts.
        ("library", "list") => arg("projectId").is_some() || items().all(item_is_own),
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
                meta.len() > MAX_AGENT_FILE || std::fs::read(&path).map_or(true, |data| names_us(&String::from_utf8_lossy(&data)))
            }
            Ok(_) => false,
            // A link to nothing.
            Err(e) => e.kind() != std::io::ErrorKind::NotFound,
        }
    })
}

fn names_us(text: &str) -> bool {
    let has_name = |text: &str| text.to_ascii_lowercase().contains("unimux");
    match frontmatter::split(text) {
        // `<<` takes over the keys of another part of the file. Our own key `unimux` names servers of unimux only.
        Ok(file) => ["mcpServers", "<<"].iter().filter_map(|key| file.keys.get(*key)).any(|value| has_name(&value.to_string())),
        Err(_) => text.contains("mcpServers") && has_name(text),
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn read(tool: &str, args: Value) -> OwnRead {
        OwnRead { tool: tool.into(), reach: Reach::OwnProject, args }
    }

    #[test]
    fn contents_stay_in_the_project_of_the_thread() {
        let note = |id: &str, project: Value| json!({ "id": id, "projectId": project, "text": "t" });
        let state = json!({ "notes": [note("n-own", json!("p1")), note("n-all", Value::Null)], "snippets": [{ "id": "s-all" }] });
        let mut mixed = state.clone();
        mixed["snippets"][0] = note("s-other", json!("p2"));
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
            ("library", json!({ "action": "read", "itemId": "n-own" }), true),
            ("library", json!({ "action": "read", "itemId": "n-all" }), true),
            ("library", json!({ "action": "read", "itemId": "s-other" }), false),
            ("library", json!({ "action": "list" }), false),
            ("library", json!({ "action": "list", "projectId": "" }), false),
            ("library", json!({ "action": "list", "projectId": "current" }), true),
        ] {
            assert_eq!(stays_in_project(&mixed, "p1", &read(tool, args.clone())), passes, "{tool} {args}");
        }
        assert!(stays_in_project(&state, "p1", &read("library", json!({ "action": "list" }))), "nothing of another project");
        assert!(!stays_in_project(&state, "", &read("agents", json!({ "action": "list", "projectId": "p1" }))));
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
        ] {
            std::fs::write(&file, format!("{head}{rest}")).unwrap();
            assert_eq!(brings_our_name(&agents, 0), doubt, "{rest}");
        }
        std::fs::write(&file, "x".repeat(MAX_AGENT_FILE as usize + 1)).unwrap();
        assert!(brings_our_name(&agents, 0), "too large to read");
        std::fs::rename(&file, agents.join("team").join("a.txt")).unwrap();
        assert!(!brings_our_name(&agents, 0), "no agent file");
    }
}
