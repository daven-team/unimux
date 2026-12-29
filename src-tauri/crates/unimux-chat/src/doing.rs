//! What an agent does in its running turn, for its face on the desktop (`Doing` of src/shared/desk.ts): only the kind of the step,
//! never the name of a file or a command.

use serde::{Deserialize, Serialize};

use crate::event::{ItemBody, ThreadEvent};
use crate::ids::ItemId;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Doing {
    Think,
    Read,
    Write,
    Run,
    Web,
}

/// The tools of the programs that say what they do (`READERS` and `SEARCHERS` of src/shared/stepLabel.ts read too).
const READ: [&str; 13] = [
    "read",
    "read_file",
    "readfile",
    "view",
    "view_image",
    "notebookread",
    "grep",
    "glob",
    "find",
    "ls",
    "search_files",
    "list_directory",
    "lsp",
];
const WRITE: [&str; 9] =
    ["edit", "multiedit", "write", "notebookedit", "apply_patch", "write_file", "edit_file", "create_file", "replace"];
const RUN: [&str; 7] = ["bash", "powershell", "shell", "exec", "exec_command", "run_shell_command", "bashoutput"];
const WEB: [&str; 6] = ["webfetch", "websearch", "web_fetch", "web_search", "google_web_search", "fetch"];

impl Doing {
    /// What the tool `name` of a program does, as its hooks and its items call it; `None` for one nobody knows, as those of MCP
    /// servers.
    pub fn of_tool(name: &str) -> Option<Doing> {
        let name = name.to_ascii_lowercase();
        let is_in = |tools: &[&str]| tools.contains(&name.as_str());
        match () {
            _ if is_in(&READ) => Some(Doing::Read),
            _ if is_in(&WRITE) => Some(Doing::Write),
            _ if is_in(&RUN) => Some(Doing::Run),
            _ if is_in(&WEB) => Some(Doing::Web),
            _ => None,
        }
    }

    /// The kind of an action, as a program says it when the name of its tool is only a title (`ToolAction::kind`).
    fn of_action(kind: &str) -> Option<Doing> {
        match kind {
            "read" | "search" => Some(Doing::Read),
            "edit" | "delete" | "move" => Some(Doing::Write),
            "execute" => Some(Doing::Run),
            "fetch" => Some(Doing::Web),
            "think" => Some(Doing::Think),
            _ => None,
        }
    }

    fn of_item(body: &ItemBody) -> Option<Doing> {
        match body {
            ItemBody::Command { .. } => Some(Doing::Run),
            ItemBody::FileChange { .. } => Some(Doing::Write),
            ItemBody::WebSearch { .. } => Some(Doing::Web),
            ItemBody::ToolCall { action: Some(action), .. } => Doing::of_action(&action.kind),
            ItemBody::ToolCall { server: None, name, .. } => Doing::of_tool(name),
            ItemBody::ToolCall { .. } | ItemBody::Subagent { .. } => None,
            _ => Some(Doing::Think),
        }
    }
}

/// The steps that are open in a running turn, the newest last.
#[derive(Debug, Default)]
pub(crate) struct Steps(Vec<(ItemId, Option<Doing>)>);

impl Steps {
    /// Follows the turn of a thread: `steps` is there while one runs.
    pub(crate) fn follow(steps: &mut Option<Steps>, event: &ThreadEvent) {
        match (event, steps.as_mut()) {
            (ThreadEvent::TurnStarted { .. }, _) => *steps = Some(Steps::default()),
            (ThreadEvent::TurnEnded { .. } | ThreadEvent::SessionEnded { .. }, _) => *steps = None,
            // Told again with more in it, it is the same step.
            (ThreadEvent::ItemStarted { item }, Some(Steps(open))) => {
                let doing = Doing::of_item(&item.body);
                match open.iter_mut().find(|(id, _)| *id == item.id) {
                    Some(step) => step.1 = doing,
                    None => open.push((item.id.clone(), doing)),
                }
            }
            (ThreadEvent::ItemCompleted { item }, Some(Steps(open))) => open.retain(|(id, _)| *id != item.id),
            _ => {}
        }
    }

    /// Between two steps it thinks.
    pub(crate) fn now(&self) -> Option<Doing> {
        self.0.last().map_or(Some(Doing::Think), |(_, doing)| *doing)
    }
}

#[cfg(test)]
#[path = "doing_tests.rs"]
mod tests;
