//! The server requests of the app-server as approval requests, and our decisions as their answers.

use std::collections::BTreeMap;

use serde_json::{Map, Value, json};

use crate::adapter::ApprovalDecision;
use crate::event::{ApprovalKind, ApprovalOption, ApprovalQuestion, ApprovalRequest, FileChangeEntry, OptionKind};
use crate::ids::RequestId;
use crate::notices;

pub(super) const COMMAND: &str = "item/commandExecution/requestApproval";
pub(super) const FILE_CHANGE: &str = "item/fileChange/requestApproval";
pub(super) const PERMISSIONS: &str = "item/permissions/requestApproval";
pub(super) const USER_INPUT: &str = "item/tool/requestUserInput";
pub(super) const ELICITATION: &str = "mcpServer/elicitation/request";

fn option(kind: OptionKind) -> ApprovalOption {
    let (id, label) = match kind {
        OptionKind::AllowOnce => ("allowOnce", notices::ALLOW_ONCE),
        OptionKind::AllowSession => ("allowSession", notices::ALLOW_SESSION),
        OptionKind::AllowAlways => ("allowAlways", notices::ALLOW_ALWAYS),
        OptionKind::Deny => ("deny", notices::DENY),
        OptionKind::Cancel => ("cancel", notices::CANCEL),
        OptionKind::Answer => ("answer", notices::ANSWER),
    };
    ApprovalOption { id: id.into(), label: label.into(), kind }
}

fn request(kind: ApprovalKind, summary: String, details: Value, options: &[OptionKind]) -> ApprovalRequest {
    let options = options.iter().copied().map(option).collect();
    ApprovalRequest { request_id: RequestId::new(), kind, summary, details, options, questions: None }
}

/// The approval request for a server request; `changes` are those of the file change it asks about. `None` for a method that
/// asks the user nothing.
pub(super) fn request_for(method: &str, params: &Value, changes: &[FileChangeEntry]) -> Option<ApprovalRequest> {
    use OptionKind::{AllowOnce, AllowSession, Answer, Cancel, Deny};
    let reason = params["reason"].as_str().unwrap_or("");
    Some(match method {
        COMMAND => {
            let command = params["command"].as_str().or(params["networkApprovalContext"]["host"].as_str());
            let details = json!({ "command": command, "cwd": params["cwd"], "reason": params["reason"] });
            // The server takes no answer for the session when its policy wants a person to decide every time.
            let once = params["kind"] == "humanCommand";
            let options: &[OptionKind] = if once { &[AllowOnce, Deny, Cancel] } else { &[AllowOnce, AllowSession, Deny, Cancel] };
            request(ApprovalKind::Command, command.unwrap_or(reason).to_string(), details, options)
        }
        FILE_CHANGE => {
            let paths: Vec<&str> = changes.iter().map(|c| c.path.as_str()).collect();
            let summary = if paths.is_empty() { reason.to_string() } else { paths.join(", ") };
            let details = json!({ "changes": changes, "reason": params["reason"], "grantRoot": params["grantRoot"] });
            request(ApprovalKind::FileChange, summary, details, &[AllowOnce, AllowSession, Deny, Cancel])
        }
        PERMISSIONS => {
            let wanted = permission_list(&params["permissions"]);
            let parts: Vec<&str> = [reason, wanted.as_str()].into_iter().filter(|p| !p.is_empty()).collect();
            let details = json!({ "permissions": params["permissions"], "cwd": params["cwd"], "reason": params["reason"] });
            // Its answer grants permissions or none; it cannot end the turn.
            request(ApprovalKind::Permissions, parts.join(" - "), details, &[AllowOnce, AllowSession, Deny])
        }
        USER_INPUT => {
            let questions: Vec<ApprovalQuestion> =
                params["questions"].as_array().into_iter().flatten().filter_map(question).collect();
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
        None if d.answers.is_some() => OptionKind::Answer,
        None => OptionKind::Deny,
    };
    let allowed = !matches!(kind, OptionKind::Deny | OptionKind::Cancel);
    match method {
        PERMISSIONS => {
            let scope = if matches!(kind, OptionKind::AllowSession | OptionKind::AllowAlways) { "session" } else { "turn" };
            let granted = Some(&req.details["permissions"]).filter(|p| allowed && p.is_object());
            json!({ "permissions": granted.cloned().unwrap_or_else(|| json!({})), "scope": scope })
        }
        USER_INPUT => {
            let given = d.answers.iter().flatten().filter(|_| allowed);
            let answers: Map<String, Value> = given.map(|(id, text)| (id.clone(), json!({ "answers": [text] }))).collect();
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

/// `network, read: <paths>, write: <paths>` of a requested permission profile.
fn permission_list(profile: &Value) -> String {
    let files = &profile["fileSystem"];
    let path_of = |path: &Value| -> Option<String> {
        ["path", "pattern"].iter().find_map(|k| path[k].as_str()).or(path["value"]["kind"].as_str()).map(str::to_string)
    };
    let mut parts = Vec::new();
    if profile["network"]["enabled"] == true {
        parts.push("network".to_string());
    }
    for access in ["read", "write"] {
        let listed = files[access].as_array().into_iter().flatten().filter_map(|p| p.as_str().map(str::to_string));
        let entries = files["entries"].as_array().into_iter().flatten().filter(|e| e["access"] == access);
        let mut paths: Vec<String> = Vec::new();
        for path in listed.chain(entries.filter_map(|e| path_of(&e["path"]))) {
            if !paths.contains(&path) {
                paths.push(path);
            }
        }
        if !paths.is_empty() {
            parts.push(format!("{access}: {}", paths.join(", ")));
        }
    }
    parts.join(", ")
}

fn question(q: &Value) -> Option<ApprovalQuestion> {
    let choices: Vec<String> =
        q["options"].as_array().into_iter().flatten().filter_map(|o| o["label"].as_str().map(str::to_string)).collect();
    Some(ApprovalQuestion {
        id: q["id"].as_str()?.to_string(),
        text: q["question"].as_str().or(q["header"].as_str()).unwrap_or("").to_string(),
        choices: Some(choices).filter(|c| !c.is_empty()),
    })
}

/// A question an MCP server asks through Codex: a form, a page to open, or (a form without fields) a plain confirmation.
fn elicitation(params: &Value) -> ApprovalRequest {
    use OptionKind::{AllowOnce, Answer, Cancel, Deny};
    let text = |key: &str| params[key].as_str().unwrap_or("");
    let summary = [text("message"), text("url")].into_iter().filter(|s| !s.is_empty()).collect::<Vec<_>>().join(" ");
    let schema = &params["requestedSchema"];
    let details = json!({ "server": params["serverName"], "url": params["url"], "requestedSchema": schema });
    let questions: Vec<ApprovalQuestion> = schema["properties"]
        .as_object()
        .into_iter()
        .flatten()
        .map(|(id, field)| ApprovalQuestion {
            id: id.clone(),
            text: field["title"].as_str().or(field["description"].as_str()).unwrap_or(id).to_string(),
            choices: field_choices(field),
        })
        .collect();
    if questions.is_empty() {
        return request(ApprovalKind::Tool, summary, details, &[AllowOnce, Deny, Cancel]);
    }
    let mut out = request(ApprovalKind::Question, summary, details, &[Answer, Deny, Cancel]);
    out.questions = Some(questions);
    out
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
fn form_content(schema: &Value, answers: Option<&BTreeMap<String, String>>) -> Value {
    let given = answers.into_iter().flatten().filter(|(_, text)| !text.is_empty());
    let typed = given.map(|(id, text)| {
        let value = match schema["properties"][id]["type"].as_str() {
            Some("boolean") => json!(text == "true"),
            Some("integer") => text.trim().parse::<i64>().map_or_else(|_| json!(text), Value::from),
            Some("number") => text.trim().parse::<f64>().map_or_else(|_| json!(text), Value::from),
            Some("array") => text.split(',').map(str::trim).filter(|t| !t.is_empty()).collect(),
            _ => json!(text),
        };
        (id.clone(), value)
    });
    Value::Object(typed.collect())
}
