//! The server requests of the app-server as approval requests, and our decisions as their answers.

use std::collections::BTreeMap;

use serde_json::{Map, Value, json};

use crate::adapter::ApprovalDecision;
use crate::event::{
    Answer, ApprovalKind, ApprovalOption, ApprovalQuestion, ApprovalRequest, ChatItem, FileChangeEntry, ItemBody, OptionKind,
    QuestionState, ThreadEvent,
};
use crate::ids::{ItemId, RequestId, TurnId};
use crate::notices;

pub(super) const COMMAND: &str = "item/commandExecution/requestApproval";
pub(super) const FILE_CHANGE: &str = "item/fileChange/requestApproval";
pub(super) const PERMISSIONS: &str = "item/permissions/requestApproval";
pub(super) const USER_INPUT: &str = "item/tool/requestUserInput";
pub(super) const ELICITATION: &str = "mcpServer/elicitation/request";

/// How the id of the question begins with which Codex itself asks whether to call a tool of an MCP server, when it sends no
/// elicitation for it (its feature `tool_call_mcp_elicitation` is off); the id of the call follows
/// (`MCP_TOOL_APPROVAL_QUESTION_ID_PREFIX` in `core/src/mcp_tool_call.rs`).
const CALL_QUESTION: &str = "mcp_tool_call_approval";
/// The question whether to put the MCP servers that a skill needs into the user's config (`core/src/mcp_skill_dependencies.rs`).
const INSTALL_QUESTION: &str = "skill_mcp_dependency_install";

/// The step a request may ask about, as far as it is known.
#[derive(Clone, Copy)]
pub(super) enum Step<'a> {
    /// `full`: the server's own list of the changes when a diff in `changes` is cut.
    Edit {
        changes: &'a [FileChangeEntry],
        full: Option<&'a Value>,
    },
    /// A call to an MCP server.
    Call {
        server: &'a str,
        tool: &'a str,
        input: &'a Value,
    },
    Unknown,
}

/// The yes and the no of a question that is a permission in truth, in the words Codex compares; `None` for any other question.
fn yes_and_no(question: &str) -> Option<(&'static str, &'static str)> {
    if question.starts_with(CALL_QUESTION) {
        Some(("Allow", "Cancel"))
    } else {
        (question == INSTALL_QUESTION).then_some(("Install", "Continue anyway"))
    }
}

fn option(kind: OptionKind) -> ApprovalOption {
    let (id, label) = match kind {
        OptionKind::AllowOnce => ("allowOnce", notices::ALLOW_ONCE),
        // The scope is another one for each request: `for_session`.
        OptionKind::AllowSession => ("allowSession", notices::ALLOW_THIS_COMMAND),
        OptionKind::AllowAlways => ("allowAlways", notices::ALLOW_ALWAYS),
        OptionKind::Deny => ("deny", notices::DENY),
        OptionKind::Cancel => ("cancel", notices::CANCEL),
        OptionKind::Answer => ("answer", notices::ANSWER),
    };
    ApprovalOption { id: id.into(), label: label.into(), kind, label_params: BTreeMap::new() }
}

/// Says on the option for the session what it allows.
fn for_session(mut request: ApprovalRequest, label: &str, host: Option<&str>) -> ApprovalRequest {
    if let Some(option) = request.options.iter_mut().find(|o| o.kind == OptionKind::AllowSession) {
        option.label = label.into();
        option.label_params = host.map(|host| ("host".to_string(), host.to_string())).into_iter().collect();
    }
    request
}

/// The fields of a command request that only name or repeat it, that the card has a place for, or that propose rules our
/// answers never accept.
const KNOWN_FIELDS: &[&str] = &[
    "threadId",
    "turnId",
    "itemId",
    "approvalId",
    "startedAtMs",
    "command",
    "commandActions",
    "proposedExecpolicyAmendment",
    "proposedNetworkPolicyAmendments",
];

fn request(kind: ApprovalKind, summary: String, details: Value, options: &[OptionKind]) -> ApprovalRequest {
    let options = options.iter().copied().map(option).collect();
    ApprovalRequest { request_id: RequestId::new(), kind, summary, details, options, questions: None, app: None }
}

/// The approval request for a server request about `step`. `None` for a method that asks the user nothing.
pub(super) fn request_for(method: &str, params: &Value, step: Step) -> Option<ApprovalRequest> {
    use OptionKind::{AllowOnce, AllowSession, Answer, Cancel, Deny};
    let reason = params["reason"].as_str().unwrap_or("");
    Some(match method {
        COMMAND => {
            let host = params["networkApprovalContext"]["host"].as_str();
            let command = params["command"].as_str().or(host);
            let mut details = json!({ "command": command, "cwd": params["cwd"], "reason": params["reason"] });
            for (key, value) in params.as_object().into_iter().flatten() {
                let plain = value.is_null() || (key == "kind" && value == "command");
                if !plain && !KNOWN_FIELDS.contains(&key.as_str()) {
                    details[key] = value.clone();
                }
            }
            // The server takes no answer for the session when its policy wants a person to decide every time.
            let once = params["kind"] == "humanCommand";
            let options: &[OptionKind] = if once { &[AllowOnce, Deny, Cancel] } else { &[AllowOnce, AllowSession, Deny, Cancel] };
            let asked = request(ApprovalKind::Command, command.unwrap_or(reason).to_string(), details, options);
            let label = if host.is_some() { notices::ALLOW_HOST } else { notices::ALLOW_THIS_COMMAND };
            for_session(asked, label, host)
        }
        FILE_CHANGE => {
            let (changes, full) = if let Step::Edit { changes, full } = step { (changes, full) } else { (&[][..], None) };
            let paths: Vec<&str> = changes.iter().map(|c| c.path.as_str()).collect();
            let summary = if paths.is_empty() { reason.to_string() } else { paths.join(", ") };
            let mut details = json!({ "changes": changes, "reason": params["reason"], "grantRoot": params["grantRoot"] });
            if let Some(full) = full {
                details["input"] = json!({ "changes": full });
            }
            let asked = request(ApprovalKind::FileChange, summary, details, &[AllowOnce, AllowSession, Deny, Cancel]);
            for_session(asked, notices::ALLOW_THESE_FILES, None)
        }
        PERMISSIONS => {
            let profile = &params["permissions"];
            let (read, write) = (paths_of(profile, "read"), paths_of(profile, "write"));
            let mut paths = read.clone();
            paths.extend(write.iter().filter(|p| !read.contains(p)).cloned());
            let access = json!({ "network": profile["network"]["enabled"] == true, "read": read, "write": write });
            let details = json!({ "permissions": profile, "access": access, "cwd": params["cwd"], "reason": params["reason"] });
            // Its answer grants permissions or none; it cannot end the turn.
            let asked = request(ApprovalKind::Permissions, paths.join(", "), details, &[AllowOnce, AllowSession, Deny]);
            for_session(asked, notices::ALLOW_THIS_ACCESS, None)
        }
        USER_INPUT => {
            let questions: Vec<ApprovalQuestion> =
                params["questions"].as_array().into_iter().flatten().filter_map(question).collect();
            if questions.iter().any(|q| yes_and_no(&q.id).is_some()) {
                return Some(permission_asked(&questions, params, step));
            }
            let summary = questions.first().map(|q| q.text.clone()).unwrap_or_default();
            let mut out = request(ApprovalKind::Question, summary, Value::Null, &[Answer, Cancel]);
            out.questions = Some(questions);
            out
        }
        ELICITATION => elicitation(params),
        _ => return None,
    })
}

/// The answer to the server request `method` that `req` was made from.
pub fn decision_result(method: &str, req: &ApprovalRequest, d: &ApprovalDecision) -> Value {
    let kind = match req.options.iter().find(|o| o.id == d.option_id) {
        Some(option) => option.kind,
        // An answer is no yes to a permission.
        None if d.answers.is_some() && req.kind == ApprovalKind::Question => OptionKind::Answer,
        None => OptionKind::Deny,
    };
    let allowed = !matches!(kind, OptionKind::Deny | OptionKind::Cancel);
    match method {
        PERMISSIONS => {
            let scope = if matches!(kind, OptionKind::AllowSession | OptionKind::AllowAlways) { "session" } else { "turn" };
            let granted = Some(&req.details["permissions"]).filter(|p| allowed && p.is_object());
            json!({ "permissions": granted.cloned().unwrap_or_else(|| json!({})), "scope": scope })
        }
        USER_INPUT if req.kind == ApprovalKind::Tool => {
            let asked = req.details["questionIds"].as_array().into_iter().flatten().filter_map(Value::as_str);
            let word = |(yes, no)| if allowed { yes } else { no };
            let answers: Map<String, Value> =
                asked.filter_map(|id| Some((id.to_string(), json!({ "answers": [word(yes_and_no(id)?)] })))).collect();
            json!({ "answers": answers })
        }
        USER_INPUT => {
            // Its answers are free texts, so they can also say why there is none.
            let why = d.note.as_ref().filter(|_| !allowed);
            let untold =
                why.into_iter().flat_map(|why| req.questions.iter().flatten().map(move |q| (&q.id, std::slice::from_ref(why))));
            let given = d.answers.iter().flatten().filter(|_| allowed).map(|(id, answer)| (id, answer.texts())).chain(untold);
            let answers: Map<String, Value> = given.map(|(id, texts)| (id.clone(), json!({ "answers": texts }))).collect();
            json!({ "answers": answers })
        }
        ELICITATION => match kind {
            OptionKind::Cancel => json!({ "action": "cancel" }),
            OptionKind::Deny => json!({ "action": "decline" }),
            _ if req.details["requestedSchema"].is_object() => {
                json!({ "action": "accept", "content": form_content(&req.details["requestedSchema"], d.answers.as_ref()) })
            }
            _ => json!({ "action": "accept" }),
        },
        _ => json!({ "decision": match kind {
            OptionKind::AllowOnce => "accept",
            OptionKind::AllowSession | OptionKind::AllowAlways => "acceptForSession",
            OptionKind::Cancel => "cancel",
            OptionKind::Deny | OptionKind::Answer => "decline",
        } }),
    }
}

/// The paths a requested permission profile wants `access` ("read" or "write") to.
fn paths_of(profile: &Value, access: &str) -> Vec<String> {
    let files = &profile["fileSystem"];
    let path_of = |path: &Value| -> Option<String> {
        ["path", "pattern"].iter().find_map(|k| path[k].as_str()).or(path["value"]["kind"].as_str()).map(str::to_string)
    };
    let listed = files[access].as_array().into_iter().flatten().filter_map(|p| p.as_str().map(str::to_string));
    let entries = files["entries"].as_array().into_iter().flatten().filter(|e| e["access"] == access);
    let mut paths: Vec<String> = Vec::new();
    for path in listed.chain(entries.filter_map(|e| path_of(&e["path"]))) {
        if !paths.contains(&path) {
            paths.push(path);
        }
    }
    paths
}

fn question(q: &Value) -> Option<ApprovalQuestion> {
    let text = q["question"].as_str().or(q["header"].as_str()).unwrap_or("");
    let read = ApprovalQuestion::with_options(q["id"].as_str()?, text, &q["options"]).with_header(&q["header"]);
    Some(ApprovalQuestion { allow_other: q["isOther"] != false, secret: q["isSecret"] == true, ..read })
}

/// The permission that Codex asks for by `questions`. The model can write any id for a question of its own, so the tool is named,
/// and a consent can cover it, only when the call itself waits.
fn permission_asked(questions: &[ApprovalQuestion], params: &Value, step: Step) -> ApprovalRequest {
    let ids: Vec<&str> = questions.iter().map(|q| q.id.as_str()).collect();
    let waits = |id: &str| params["itemId"].as_str().is_some_and(|call| id == format!("{CALL_QUESTION}_{call}"));
    let (summary, details) = match step {
        Step::Call { server, tool, input } if ids.len() == 1 && waits(ids[0]) => {
            let mut details = json!({ "server": server, "input": input, "questionIds": ids });
            // Codex may say more than the name, as where the tool runs: then its words stand, and no consent covers them.
            if tool_named(&questions[0].text) == Some(tool) {
                let named = format!("{server}: {tool}");
                details["tool"] = named.as_str().into();
                (named, details)
            } else {
                (questions[0].text.clone(), details)
            }
        }
        _ => {
            let texts: Vec<&str> = questions.iter().map(|q| q.text.as_str()).collect();
            (texts.join(" "), json!({ "input": null, "questionIds": ids }))
        }
    };
    // Codex knows one no; it ends the call and not the turn.
    request(ApprovalKind::Tool, summary, details, &[OptionKind::AllowOnce, OptionKind::Deny])
}

/// The questions Codex writes with a message and does not wait for (`questions: [{ title, options: [text] }]`).
pub(super) fn asked_in_message(item: &Value, at: i64) -> Option<ThreadEvent> {
    let read = |(n, q): (usize, &Value)| {
        let title = q["title"].as_str().map(str::trim).filter(|title| !title.is_empty())?;
        let choices: Vec<String> =
            q["options"].as_array().into_iter().flatten().filter_map(Value::as_str).map(Into::into).collect();
        let choices = Some(choices).filter(|choices| !choices.is_empty());
        Some(ApprovalQuestion { choices, ..ApprovalQuestion::new(&(n + 1).to_string(), title) })
    };
    let questions: Vec<_> = item["questions"].as_array()?.iter().enumerate().filter_map(read).collect();
    if item["type"] != "agentMessage" || questions.is_empty() {
        return None;
    }
    let id = ItemId(format!("local:{}:questions", item["id"].as_str().unwrap_or("")));
    let body = ItemBody::Question { questions, state: QuestionState::Open, answers: None };
    Some(ThreadEvent::ItemStarted { item: ChatItem { id, turn_id: TurnId(String::new()), started_at: at, ended_at: None, body } })
}

/// A question an MCP server asks through Codex: a form, a page to open, or (a form without fields) a plain confirmation.
fn elicitation(params: &Value) -> ApprovalRequest {
    use OptionKind::{AllowOnce, Answer, Cancel, Deny};
    let text = |key: &str| params[key].as_str().unwrap_or("");
    let summary = [text("message"), text("url")].into_iter().filter(|s| !s.is_empty()).collect::<Vec<_>>().join(" ");
    let schema = &params["requestedSchema"];
    let details = json!({ "server": params["serverName"], "url": params["url"], "requestedSchema": schema });
    if let Some(tool) = tool_call(params) {
        // The parameters tell the user more than the sentence, which only names the tool.
        let details = json!({ "server": params["serverName"], "tool": tool, "input": params["_meta"]["tool_params"], "requestedSchema": schema });
        return request(ApprovalKind::Tool, tool, details, &[AllowOnce, Deny, Cancel]);
    }
    let required = schema["required"].as_array().map(Vec::as_slice).unwrap_or_default();
    let questions: Vec<ApprovalQuestion> = schema["properties"]
        .as_object()
        .into_iter()
        .flatten()
        .map(|(id, field)| {
            let text = field["title"].as_str().or(field["description"].as_str()).unwrap_or(id);
            let choices = field_choices(field);
            // The server takes only the values it named.
            let (allow_other, multi_select) = (choices.is_none(), choices.is_some() && field["type"] == "array");
            let optional = !required.iter().any(|name| name == id);
            ApprovalQuestion { choices, allow_other, multi_select, optional, ..ApprovalQuestion::new(id, text) }
        })
        .collect();
    if questions.is_empty() {
        return request(ApprovalKind::Tool, summary, details, &[AllowOnce, Deny, Cancel]);
    }
    let mut out = request(ApprovalKind::Question, summary, details, &[Answer, Deny, Cancel]);
    out.questions = Some(questions);
    out
}

/// The tool (`server: tool`) when Codex itself asks whether to call one of an MCP server: `Allow <server> to run tool "<tool>"?`,
/// marked in `_meta`. Anything else about it - a form, a page, another sentence - is no such question.
fn tool_call(params: &Value) -> Option<String> {
    let has_fields = params["requestedSchema"]["properties"].as_object().is_some_and(|fields| !fields.is_empty());
    if params["_meta"]["codex_approval_kind"] != "mcp_tool_call" || has_fields || params["url"].is_string() {
        return None;
    }
    let tool = tool_named(params["message"].as_str()?)?;
    Some(format!("{}: {tool}", params["serverName"].as_str().unwrap_or_default()))
}

/// The tool in the sentence of Codex; `None` when it says anything else.
fn tool_named(asked: &str) -> Option<&str> {
    let tool = asked.strip_suffix("\"?")?.split_once(" to run tool \"")?.1;
    let is_name = !tool.is_empty() && tool.bytes().all(|b| b.is_ascii_alphanumeric() || b"_-./".contains(&b));
    is_name.then_some(tool)
}

/// The values a form field takes, of itself or (a list) of its entries.
fn field_choices(field: &Value) -> Option<Vec<String>> {
    if field["type"] == "boolean" {
        return Some(vec!["true".into(), "false".into()]);
    }
    let source = if field["type"] == "array" { &field["items"] } else { field };
    let titled = ["oneOf", "anyOf"].iter().find_map(|k| source[k].as_array());
    let values = titled.or(source["enum"].as_array())?;
    Some(values.iter().filter_map(|v| v["const"].as_str().or(v.as_str()).map(str::to_string)).collect())
}

/// The answers in the types the form asks for; an empty answer leaves its field out.
fn form_content(schema: &Value, answers: Option<&BTreeMap<String, Answer>>) -> Value {
    let given = answers.into_iter().flatten().filter(|(_, answer)| !answer.is_empty());
    let typed = given.map(|(id, answer)| {
        let field = &schema["properties"][id];
        let text = answer.joined();
        let value = match field["type"].as_str() {
            Some("boolean") => json!(text == "true"),
            Some("integer") => text.trim().parse::<i64>().map_or_else(|_| json!(text), Value::from),
            Some("number") => text.trim().parse::<f64>().map_or_else(|_| json!(text), Value::from),
            // A choice stays whole, whatever is in it.
            Some("array") if matches!(answer, Answer::Many(_)) || field_choices(field).is_some() => json!(answer.texts()),
            Some("array") => text.split(',').map(str::trim).filter(|t| !t.is_empty()).collect(),
            _ => json!(text),
        };
        (id.clone(), value)
    });
    Value::Object(typed.collect())
}
