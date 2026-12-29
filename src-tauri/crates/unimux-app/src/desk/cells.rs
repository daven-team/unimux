//! What the terminals in the grids say, for the island: the status the window of a cell reports (`cell:runtime`) and the
//! command a hook of its CLI asked about. The command stays here: the window is only told which text it has to find on the
//! screen before it types an answer.

use std::collections::{BTreeMap, HashSet};

use parking_lot::Mutex;
use serde_json::Value;
use unimux_agents::hooks::HookSignal;
use unimux_agents::hooks::route::find_cell;
use unimux_agents::sessions::state::{cell_cwd, find_cell_in};
use unimux_chat::Doing;

use crate::cells::{CellReport, PROMPT_SENT};

/// The tools whose question is about a command and nothing else.
const COMMAND_TOOLS: [&str; 2] = ["Bash", "PowerShell"];

/// What a CLI does with this tool, by the kind alone: no name of a file or a command goes any further. `None`: nobody can say.
fn doing_with(tool: &str) -> Option<Doing> {
    Some(match tool {
        "Bash" | "PowerShell" | "shell" | "local_shell" | "exec_command" => Doing::Run,
        "Edit" | "Write" | "MultiEdit" | "NotebookEdit" | "apply_patch" => Doing::Write,
        "Read" | "NotebookRead" | "Glob" | "Grep" | "LS" => Doing::Read,
        "WebFetch" | "WebSearch" | "web_search" => Doing::Web,
        _ => return None,
    })
}

/// A cell with a CLI, as the island reads it.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Cell {
    pub id: String,
    pub name: String,
    /// Its project.
    pub place: String,
    pub provider: String,
    pub agent_ref: Option<String>,
    pub model: Option<String>,
    pub muted: bool,
    pub status: String,
    pub reason: Option<String>,
    pub error: Option<String>,
    /// What it waits for (`StatusDetail`): `permission` or a question.
    pub need: Option<String>,
    pub tool: Option<String>,
    /// Of the dialog an answer may be typed into.
    pub token: Option<String>,
    /// The input of the command it asks about: whole, of a hook, in the folder of the cell.
    pub command: Option<Value>,
    /// It worked in this run of unimux: what it says now is news.
    pub has_worked: bool,
    /// Another one after every change of its status.
    pub episode: u64,
    /// When it worked last, epoch ms.
    pub at: i64,
    /// What it does now, while it works.
    pub doing: Option<Doing>,
}

#[derive(Default)]
struct Asked {
    input: Value,
    cwd: Option<String>,
    /// A second request while the first still waits: nobody can say which of them the dialog is about.
    is_double: bool,
}

#[derive(Default)]
struct Known {
    report: Option<CellReport>,
    has_worked: bool,
    episode: u64,
    at: i64,
    asked: Option<Asked>,
    doing: Option<Doing>,
}

#[derive(Default)]
pub struct Cells(Mutex<BTreeMap<String, Known>>);

impl Cells {
    /// The window of a cell reports.
    pub fn report(&self, report: &CellReport, now: i64) {
        if report.status == PROMPT_SENT {
            return;
        }
        let mut cells = self.0.lock();
        let known = cells.entry(report.cell.clone()).or_default();
        let same = |old: &CellReport| (&old.status, &old.reason, &old.error) == (&report.status, &report.reason, &report.error);
        if !known.report.as_ref().is_some_and(same) {
            known.episode += 1;
        }
        let asks = report.status == "waiting" && report.reason.as_deref() == Some("attention");
        if !asks {
            known.asked = None;
        }
        if report.status == "working" {
            (known.has_worked, known.at) = (true, now);
        } else {
            known.doing = None;
        }
        known.report = Some(report.clone());
    }

    /// A CLI asks for a permission, or begins or ends the use of a tool. Whether what it does is something else now.
    pub fn hears(&self, signal: &HookSignal) -> bool {
        if let HookSignal::Hook { cell, event, info } = signal {
            let tool = info.as_ref().and_then(|info| info["tool"].as_str());
            let is_over = info.as_ref().is_some_and(|info| info["toolEnd"] == true);
            if event != "busy" {
                return false;
            }
            // Between two tools it thinks.
            let doing = if is_over || tool.is_none() { Some(Doing::Think) } else { tool.and_then(doing_with) };
            let mut cells = self.0.lock();
            return std::mem::replace(&mut cells.entry(cell.clone()).or_default().doing, doing) != doing;
        }
        let HookSignal::Ask { cell, tool, input, cwd } = signal else { return false };
        let mut cells = self.0.lock();
        let known = cells.entry(cell.clone()).or_default();
        let is_double = known.asked.is_some();
        let input = if COMMAND_TOOLS.contains(&tool.as_str()) { input.clone() } else { Value::Null };
        known.asked = Some(Asked { input, cwd: cwd.clone(), is_double });
        false
    }

    /// The cells whose process runs and that have a CLI.
    pub fn read(&self, state: &Value, alive: &HashSet<String>) -> Vec<Cell> {
        let mut cells = self.0.lock();
        cells.retain(|id, _| alive.contains(id) && find_cell(state, id).is_some());
        cells.iter().filter_map(|(id, known)| one(state, id, known)).collect()
    }
}

fn text(value: Option<&Value>) -> Option<String> {
    value.and_then(Value::as_str).map(str::trim).filter(|text| !text.is_empty()).map(str::to_string)
}

fn one(state: &Value, id: &str, known: &Known) -> Option<Cell> {
    let report = known.report.as_ref()?;
    let (project, cell) = find_cell_in(state, id)?;
    let profiles = state["profiles"].as_array().map(Vec::as_slice).unwrap_or_default();
    let profile = profiles.iter().find(|profile| cell.get("profileId").is_some_and(|own| profile["id"] == *own))?;
    let provider = text(profile.get("cli")).filter(|cli| cli != "shell")?;
    let folder = cell_cwd(project, cell).and_then(Value::as_str);
    let ask = report.ask.clone().unwrap_or_default();
    let is_here = |asked: &&Asked| {
        asked.cwd.as_deref().zip(folder).is_some_and(|(cwd, folder)| super::island_card::same_folder(cwd, folder))
    };
    let command = known.asked.as_ref().filter(|asked| !asked.is_double && !asked.input.is_null()).filter(is_here);
    let is_known_tool = ask.tool.as_deref().is_some_and(|tool| COMMAND_TOOLS.contains(&tool));
    Some(Cell {
        id: id.into(),
        name: ask
            .name
            .or_else(|| text(cell.get("name")))
            .or_else(|| text(profile.get("name")))
            .unwrap_or_else(|| provider.clone()),
        place: text(project.get("name")).unwrap_or_default(),
        agent_ref: text(cell.get("agentRef")),
        model: text(cell.get("model")),
        provider,
        muted: cell["muted"] == true,
        status: report.status.clone(),
        reason: report.reason.clone(),
        error: report.error.clone(),
        need: ask.need,
        command: command.filter(|_| is_known_tool).map(|asked| asked.input.clone()),
        tool: ask.tool,
        token: ask.token,
        has_worked: known.has_worked,
        episode: known.episode,
        at: known.at,
        doing: known.doing.filter(|_| report.status == "working"),
    })
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::cells::CellAsk;

    fn state() -> Value {
        json!({
            "profiles": [{ "id": "cl", "cli": "claude", "name": "Claude Code" }, { "id": "sh", "cli": "shell" }],
            "projects": [{ "name": "Atlas", "path": "C:/atlas", "tabs": [{ "cells": [
                { "id": "a", "profileId": "cl" }, { "id": "s", "profileId": "sh" }
            ] }] }],
        })
    }
    fn report(cell: &str, status: &str, reason: Option<&str>) -> CellReport {
        let ask = CellAsk {
            need: Some("permission".into()),
            tool: Some("Bash".into()),
            token: Some("n.4".into()),
            ..CellAsk::default()
        };
        let args = [json!(cell), json!(status), json!(reason)];
        CellReport { ask: reason.map(|_| ask), ..crate::cells::parse_runtime(&args).unwrap() }
    }
    fn asks(tool: &str, cwd: &str) -> HookSignal {
        HookSignal::Ask { cell: "a".into(), tool: tool.into(), input: json!({ "command": "ls" }), cwd: Some(cwd.into()) }
    }
    fn read(cells: &Cells) -> Vec<Cell> {
        cells.read(&state(), &["a".to_string(), "s".to_string()].into())
    }

    #[test]
    fn a_cell_has_the_command_its_hook_told_and_only_while_it_asks() {
        let cells = Cells::default();
        cells.report(&report("a", "working", None), 5);
        cells.report(&report("s", "working", None), 5);
        cells.hears(&asks("Bash", "c:\\atlas\\"));
        cells.report(&report("a", "waiting", Some("attention")), 9);
        let all = read(&cells);
        assert_eq!(all.len(), 1, "a shell is no agent");
        assert_eq!((all[0].name.as_str(), all[0].place.as_str(), all[0].at), ("Claude Code", "Atlas", 5));
        assert_eq!(
            (all[0].command.clone(), all[0].token.as_deref()),
            (cfg!(windows).then(|| json!({ "command": "ls" })), Some("n.4"))
        );
        cells.report(&report("a", "working", None), 10);
        cells.report(&report("a", "waiting", Some("attention")), 11);
        assert_eq!(read(&cells)[0].command, None, "the next question is another one");
    }

    #[test]
    fn a_command_that_may_be_another_one_is_not_told() {
        let told = |signals: &[HookSignal]| {
            let cells = Cells::default();
            signals.iter().for_each(|signal| _ = cells.hears(signal));
            cells.report(&report("a", "waiting", Some("attention")), 9);
            read(&cells)[0].command.is_some()
        };
        assert!(told(&[asks("Bash", "C:/atlas")]));
        assert!(!told(&[asks("Bash", "C:/atlas"), asks("Bash", "C:/atlas")]), "two at once");
        assert!(!told(&[asks("Edit", "C:/atlas")]));
        assert!(!told(&[asks("Bash", "C:/else")]), "in another folder");
        assert!(!told(&[]));
    }

    /// The kind of the tool and nothing it is used on.
    #[test]
    fn a_cell_that_works_says_what_it_does() {
        let cells = Cells::default();
        let hook = |info: Value| HookSignal::Hook { cell: "a".into(), event: "busy".into(), info: Some(info) };
        cells.report(&report("a", "working", None), 1);
        assert_eq!(read(&cells)[0].doing, None, "nobody said");
        for (tool, doing) in [
            ("Bash", Some(Doing::Run)),
            ("Edit", Some(Doing::Write)),
            ("Grep", Some(Doing::Read)),
            ("WebSearch", Some(Doing::Web)),
            ("mcp__shop__order", None),
        ] {
            assert!(cells.hears(&hook(json!({ "tool": tool, "toolUseId": "t" }))));
            assert_eq!(read(&cells)[0].doing, doing, "{tool}");
            assert!(!cells.hears(&hook(json!({ "tool": tool }))), "the same again");
            assert!(cells.hears(&hook(json!({ "tool": tool, "toolEnd": true }))));
            assert_eq!(read(&cells)[0].doing, Some(Doing::Think), "after it");
        }
        cells.report(&report("a", "waiting", None), 2);
        assert_eq!(read(&cells)[0].doing, None);
        cells.report(&report("a", "working", None), 3);
        assert_eq!(read(&cells)[0].doing, None, "the next turn is another one");
    }

    #[test]
    fn the_same_report_again_is_no_news() {
        let cells = Cells::default();
        cells.report(&report("a", "waiting", None), 1);
        let first = read(&cells)[0].episode;
        cells.report(&report("a", "waiting", None), 2);
        assert_eq!(read(&cells)[0].episode, first);
        cells.report(&report("a", "working", None), 3);
        cells.report(&report("a", "waiting", None), 4);
        assert_ne!(read(&cells)[0].episode, first);
        assert!(cells.read(&state(), &HashSet::new()).is_empty(), "its process is gone");
    }
}
