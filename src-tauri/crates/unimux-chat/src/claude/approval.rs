//! The permission prompts of Claude. The CLI calls the `approval` MCP tool with `{ tool_name, input, tool_use_id? }` and runs
//! or refuses the tool by the answer: `{"behavior":"allow","updatedInput":{...}}` or `{"behavior":"deny","message":"..."}`.
//! A question to the user (`AskUserQuestion`) and the end of plan mode (`ExitPlanMode`) come the same way; the answers of a
//! question go back in its input, by the text of the question.
use std::collections::{BTreeMap, HashSet};
use std::path::Path;

use serde_json::{Map, Value, json};
use unimux_mcp::apptools::more::MORE_TOOL;

use super::map::{edit_entry, summary, write_entry};
use super::shapes::{self, Tool};
use crate::adapter::ApprovalDecision;
use crate::event::{ApprovalKind, ApprovalOption, ApprovalQuestion, ApprovalRequest, FileChangeEntry, OptionKind};
use crate::ids::RequestId;
use crate::notices;

/// What the model reads after a deny without a note.
pub(crate) const DENIED: &str = "The user denied this.";
/// What the model reads when nobody can be asked.
const NOT_RUNNING: &str = "Agent mode is not running.";

/// The card for a call of the tool. `details` by kind: `command` the tool's input with `cwd`, `fileChange` `{ changes }` as in
/// a `fileChange` item with the `input` fields the diff does not show, `plan` the plan's Markdown, `question` the tool's
/// input, `tool` `{ tool, input }`.
pub fn request_for_tool(input: &Value, cwd: &Path) -> ApprovalRequest {
    let name = input["tool_name"].as_str().unwrap_or_default();
    let input = &input["input"];
    let file = |change: FileChangeEntry| {
        let (path, rest) = (change.path.clone(), beside_the_diff(input, &change));
        let mut details = json!({ "changes": [change] });
        if !rest.is_empty() {
            details["input"] = json!(rest);
        }
        request(ApprovalKind::FileChange, &path, details, ask_options(Some((notices::ALLOW_EDITS, name))))
    };
    match (name, shapes::tool(name, input)) {
        (_, Tool::Command { command }) => {
            let mut details = input.clone();
            details["cwd"] = json!(cwd.to_string_lossy());
            request(ApprovalKind::Command, command, details, ask_options(Some((notices::ALLOW_COMMANDS, name))))
        }
        (_, Tool::Edit { path, edits }) => file(edit_entry(cwd, path, &edits)),
        (_, Tool::Write { path, content }) => file(write_entry(cwd, path, content)),
        ("ExitPlanMode", _) => {
            let plan = input["plan"].as_str().unwrap_or_default();
            let first = plan.lines().map(str::trim).find(|l| !l.is_empty()).unwrap_or_default();
            let options = vec![
                option("allowOnce", notices::APPROVE_PLAN, OptionKind::AllowOnce),
                option("deny", notices::DENY, OptionKind::Deny),
            ];
            request(ApprovalKind::Plan, first, json!(plan), options)
        }
        ("AskUserQuestion", _) if !questions(input).is_empty() => {
            let questions = questions(input);
            let options = vec![
                option("answer", notices::ANSWER, OptionKind::Answer),
                option("cancel", notices::CANCEL, OptionKind::Cancel),
            ];
            let mut request = request(ApprovalKind::Question, &questions[0].text, input.clone(), options);
            request.questions = Some(questions);
            request
        }
        // It runs any other tool of unimux, so an answer for the session would allow them all.
        (_, Tool::Mcp { server, tool }) if tool == MORE_TOOL => {
            tool_request(&format!("{server}: {tool}"), name, input, ask_options(None))
        }
        (_, Tool::Mcp { server, tool }) => {
            let title = format!("{server}: {tool}");
            tool_request(&title, name, input, ask_options(Some((notices::ALLOW_TOOL, &title))))
        }
        _ => tool_request(name, name, input, ask_options(Some((notices::ALLOW_TOOL, name)))),
    }
}

/// The fields of a file tool's input that its diff leaves out; the texts too when the diff has not all of them.
fn beside_the_diff(input: &Value, change: &FileChangeEntry) -> Map<String, Value> {
    let whole = !change.truncated && !change.unified_diff.is_empty();
    let shown = |key: &str| key == "file_path" || (whole && ["old_string", "new_string", "content", "edits"].contains(&key));
    input.as_object().into_iter().flatten().filter(|(key, _)| !shown(key)).map(|(k, v)| (k.clone(), v.clone())).collect()
}

fn tool_request(title: &str, name: &str, input: &Value, options: Vec<ApprovalOption>) -> ApprovalRequest {
    request(ApprovalKind::Tool, title, json!({ "tool": name, "input": input }), options)
}

/// The broker gives the request its id.
fn request(kind: ApprovalKind, title: &str, details: Value, options: Vec<ApprovalOption>) -> ApprovalRequest {
    ApprovalRequest {
        request_id: RequestId(String::new()),
        kind,
        summary: summary(title),
        details,
        options,
        questions: None,
        app: None,
    }
}

fn option(id: &str, label: &str, kind: OptionKind) -> ApprovalOption {
    ApprovalOption { id: id.into(), label: label.into(), kind, label_params: BTreeMap::new() }
}

/// `session`: the text for what an answer for the session allows ([`SessionAllowList`]: every call of the tool) and the
/// tool in it. `None` offers no such answer.
fn ask_options(session: Option<(&str, &str)>) -> Vec<ApprovalOption> {
    let session = session.map(|(label, tool)| ApprovalOption {
        label_params: BTreeMap::from([("tool".to_string(), tool.to_string())]),
        ..option("allowSession", label, OptionKind::AllowSession)
    });
    let once = option("allowOnce", notices::ALLOW_ONCE, OptionKind::AllowOnce);
    [Some(once), session, Some(option("deny", notices::DENY, OptionKind::Deny))].into_iter().flatten().collect()
}

/// The questions of an `AskUserQuestion` input. The CLI finds an answer by the text of its question, so the text is the id.
fn questions(input: &Value) -> Vec<ApprovalQuestion> {
    let read = |q: &Value| {
        let text = q["question"].as_str().filter(|t| !t.is_empty())?;
        let read = ApprovalQuestion::with_options(text, text, &q["options"]).with_header(&q["header"]);
        Some(ApprovalQuestion { multi_select: read.choices.is_some() && q["multiSelect"] == true, ..read })
    };
    input["questions"].as_array().into_iter().flatten().filter_map(read).collect()
}

/// The CLI's decision for the user's `decision` on `req`; `request_input` is the input of the tool that asked. An option the
/// request does not have denies.
pub fn tool_result(request_input: &Value, req: &ApprovalRequest, decision: &ApprovalDecision) -> Value {
    let kind = req.options.iter().find(|o| o.id == decision.option_id).map_or(OptionKind::Deny, |o| o.kind);
    if matches!(kind, OptionKind::Deny | OptionKind::Cancel) {
        return deny(decision.note.as_deref().map(str::trim).filter(|n| !n.is_empty()).unwrap_or(DENIED));
    }
    let mut result = allow(decision.updated_input.as_ref().filter(|i| i.is_object()).unwrap_or(request_input));
    if req.kind == ApprovalKind::Question
        && let Some(answers) = &decision.answers
    {
        // The CLI takes one text for each question; the choices of a list are joined as its own dialog does it.
        let texts: BTreeMap<&String, String> = answers.iter().map(|(id, answer)| (id, answer.joined())).collect();
        result["updatedInput"]["answers"] = json!(texts);
    }
    result
}

/// Runs the tool with `input`. The CLI takes only an object there.
pub fn allow(input: &Value) -> Value {
    let input = if input.is_object() { input.clone() } else { json!({}) };
    json!({ "behavior": "allow", "updatedInput": input })
}

fn deny(message: &str) -> Value {
    json!({ "behavior": "deny", "message": message })
}

/// The decision without a live session or with Agent mode off.
pub fn not_running() -> Value {
    deny(NOT_RUNNING)
}

/// The tools the user allowed until the session stops, by name.
#[derive(Debug, Default)]
pub struct SessionAllowList(HashSet<String>);

impl SessionAllowList {
    pub fn allow(&mut self, tool_name: &str) {
        self.0.insert(tool_name.to_string());
    }

    pub fn allows(&self, tool_name: &str) -> bool {
        self.0.contains(tool_name)
    }

    pub fn clear(&mut self) {
        self.0.clear();
    }
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;

    use super::*;
    use crate::event::Answer;

    fn decision(option_id: &str) -> ApprovalDecision {
        ApprovalDecision { option_id: option_id.into(), ..Default::default() }
    }

    #[test]
    fn bash_becomes_a_command_request_with_three_options() {
        let r = request_for_tool(&json!({ "tool_name": "Bash", "input": { "command": "rm -rf build" } }), Path::new("/p"));
        assert_eq!(r.kind, ApprovalKind::Command);
        assert_eq!(r.options.iter().map(|o| o.id.as_str()).collect::<Vec<_>>(), ["allowOnce", "allowSession", "deny"]);
        assert!(r.summary.contains("rm -rf build"));
        assert_eq!((r.options[1].label.as_str(), r.options[1].label_params["tool"].as_str()), (notices::ALLOW_COMMANDS, "Bash"));
        assert_eq!(r.details, json!({ "command": "rm -rf build", "cwd": "/p" }));
    }

    #[test]
    fn questions_and_plans_round_trip() {
        let input = json!({ "tool_name": "AskUserQuestion", "input": { "questions": [
            { "question": "Which DB?", "options": [{ "label": "pg", "description": "A server of its own" }, { "label": "sqlite" }] }] } });
        let r = request_for_tool(&input, Path::new("/p"));
        assert_eq!((r.kind, r.questions.as_ref().unwrap()[0].choices.as_ref().unwrap().len()), (ApprovalKind::Question, 2));
        let about = BTreeMap::from([("pg".to_string(), "A server of its own".to_string())]);
        assert_eq!(r.questions.as_ref().unwrap()[0].choice_descriptions, about);
        let answers = BTreeMap::from([("Which DB?".to_string(), "pg".into())]);
        let out = tool_result(&input["input"], &r, &ApprovalDecision { answers: Some(answers), ..decision("answer") });
        assert_eq!(out["updatedInput"]["answers"]["Which DB?"], "pg");
        assert_eq!(out["updatedInput"]["questions"], input["input"]["questions"]);
        assert_eq!(tool_result(&input["input"], &r, &decision("cancel")), json!({ "behavior": "deny", "message": DENIED }));
        let late = ApprovalDecision { note: Some(crate::expired::note_for(&r)), ..decision("cancel") };
        assert_eq!(tool_result(&input["input"], &r, &late)["message"], crate::expired::note_for(&r));

        let plan = request_for_tool(&json!({ "tool_name": "ExitPlanMode", "input": { "plan": "1. x" } }), Path::new("/p"));
        assert_eq!((plan.kind, plan.details.clone()), (ApprovalKind::Plan, json!("1. x")));
        let no = ApprovalDecision { note: Some("Not now.".into()), ..decision("deny") };
        assert_eq!(tool_result(&json!({ "plan": "1. x" }), &plan, &no), json!({ "behavior": "deny", "message": "Not now." }));
        let yes = tool_result(&json!({ "plan": "1. x" }), &plan, &decision("allowOnce"));
        assert_eq!(yes, json!({ "behavior": "allow", "updatedInput": { "plan": "1. x" } }));
    }

    #[test]
    fn a_question_has_its_name_and_says_whether_it_takes_several_choices() {
        let input = json!({ "questions": [
            { "question": "Which parts?", "header": "Parts", "multiSelect": true, "options": [{ "label": "api" }, { "label": "ui, web" }] },
            { "question": "Why?", "multiSelect": true },
        ] });
        let r = request_for_tool(&json!({ "tool_name": "AskUserQuestion", "input": input }), Path::new("/p"));
        let [parts, why] = r.questions.as_deref().unwrap() else { panic!("{r:?}") };
        assert_eq!(
            (parts.header.as_deref(), parts.multi_select, parts.allow_other, parts.secret),
            (Some("Parts"), true, true, false)
        );
        // Without choices there is nothing to choose several of.
        assert_eq!((why.header.as_deref(), why.multi_select), (None, false));
        let answer = Answer::Many(vec!["api".into(), "ui, web".into()]);
        let answers = BTreeMap::from([("Which parts?".to_string(), answer), ("Why?".to_string(), "so".into())]);
        let out = tool_result(&input, &r, &ApprovalDecision { answers: Some(answers), ..decision("answer") });
        assert_eq!(out["updatedInput"]["answers"], json!({ "Which parts?": "api, ui, web", "Why?": "so" }));
    }

    #[test]
    fn a_file_tool_shows_its_diff_and_other_tools_their_input() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("a.txt"), "one\ntwo\n").unwrap();
        let edit = json!({ "tool_name": "Edit", "input": { "file_path": "a.txt", "old_string": "two", "new_string": "2" } });
        let r = request_for_tool(&edit, dir.path());
        assert_eq!((r.kind, r.summary.as_str()), (ApprovalKind::FileChange, "a.txt"));
        assert!(r.details["changes"][0]["unifiedDiff"].as_str().unwrap().contains("-two\n+2\n"));
        let write = json!({ "tool_name": "Write", "input": { "file_path": "new.txt", "content": "x\n" } });
        assert_eq!(request_for_tool(&write, dir.path()).details["changes"][0]["kind"], "add");

        let mcp = request_for_tool(&json!({ "tool_name": "mcp__db__query", "input": { "q": 1 } }), dir.path());
        assert_eq!((mcp.kind, mcp.summary.as_str()), (ApprovalKind::Tool, "db: query"));
        assert_eq!(mcp.details, json!({ "tool": "mcp__db__query", "input": { "q": 1 } }));
        let session = |r: &ApprovalRequest| r.options.iter().find(|o| o.kind == OptionKind::AllowSession).cloned();
        let scope = session(&mcp).unwrap();
        assert_eq!((scope.label.as_str(), scope.label_params["tool"].as_str()), (notices::ALLOW_TOOL, "db: query"));
        assert_eq!(session(&r).unwrap().label, notices::ALLOW_EDITS);
        // It runs every other tool, so it is asked about each time.
        let more =
            request_for_tool(&json!({ "tool_name": "mcp__unimux__unimux_more", "input": { "action": "call" } }), dir.path());
        assert_eq!((more.kind, session(&more)), (ApprovalKind::Tool, None));
        // A question nobody could read is still a request.
        let odd = request_for_tool(&json!({ "tool_name": "AskUserQuestion", "input": {} }), dir.path());
        assert_eq!((odd.kind, odd.options.len()), (ApprovalKind::Tool, 3));
    }

    #[test]
    fn a_file_request_has_the_input_its_diff_does_not_show() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("a.txt"), "one\ntwo\n").unwrap();
        let ask = |tool: &str, input: Value| request_for_tool(&json!({ "tool_name": tool, "input": input }), dir.path()).details;
        let edit = json!({ "file_path": "a.txt", "old_string": "two", "new_string": "2", "replace_all": true, "odd": 1 });
        assert_eq!(ask("Edit", edit)["input"], json!({ "replace_all": true, "odd": 1 }));
        assert!(ask("Write", json!({ "file_path": "a.txt", "content": "x\n" })).get("input").is_none());
        // Cut diffs, and a change only of line ends, which the diff does not count.
        for content in ["x\n".repeat(200_000), "one\r\ntwo\r\n".to_string()] {
            assert_eq!(ask("Write", json!({ "file_path": "a.txt", "content": content }))["input"], json!({ "content": content }));
        }
        // An edit that cannot be read is not dropped from the request.
        let odd = json!({ "file_path": "a.txt", "edits": [{ "old_string": "one", "new_string": "1" }, { "old_string": "two" }] });
        assert_eq!(ask("MultiEdit", odd.clone())["input"], odd);
    }

    #[test]
    fn a_changed_input_replaces_the_tools_own_and_an_unknown_option_denies() {
        let r = request_for_tool(&json!({ "tool_name": "Bash", "input": { "command": "ls" } }), Path::new("/p"));
        let changed = ApprovalDecision { updated_input: Some(json!({ "command": "ls -a" })), ..decision("allowOnce") };
        let input = json!({ "command": "ls" });
        assert_eq!(tool_result(&input, &r, &changed)["updatedInput"], json!({ "command": "ls -a" }));
        assert_eq!(tool_result(&input, &r, &decision("allowSession"))["updatedInput"], input);
        assert_eq!(tool_result(&input, &r, &decision("nope"))["behavior"], "deny");
    }

    #[test]
    fn allow_for_the_session_remembers_the_tool() {
        let mut allow = SessionAllowList::default();
        allow.allow("Bash");
        assert!(allow.allows("Bash") && !allow.allows("Write"));
    }
}
