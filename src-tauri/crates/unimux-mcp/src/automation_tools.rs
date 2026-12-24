//! The tools of a thread that automation started, over a bridge the app supplies: `routine_no_update` ends a routine's run
//! without posting, `workflow_answer` gives the typed answers of a workflow step. The server lists and answers them only for
//! the token of that run ([`crate::catalog::TokenPurpose`]).

use serde_json::{Value, json};

use crate::apptools::more::MORE_TOOL;
use crate::apptools::registry::CHAT_GROUP;
use crate::tools::BoxFuture;

pub const ROUTINE_NO_UPDATE_TOOL: &str = "routine_no_update";
pub const WORKFLOW_ANSWER_TOOL: &str = "workflow_answer";
/// The answer to a run ID the token was not issued for.
pub const NOT_YOURS: &str = "This run is not yours.";

/// The app's side of the tools. Every answer is `{"ok": true}` or says in `error` what is wrong.
pub trait AutomationToolBridge: Send + Sync {
    fn routine_no_update(&self, run_id: &str) -> BoxFuture<'static, Value>;
    fn workflow_answer(&self, run_id: &str, step_id: &str, values: Value) -> BoxFuture<'static, Value>;
}

/// The definition `tools/list` sends, for a run whose ID the agent knows.
pub fn routine_no_update_def() -> Value {
    json!({
        "name": ROUTINE_NO_UPDATE_TOOL,
        "description": "This chat is a run of a routine that the user does not watch. When you are done and there is nothing new worth telling the user, call this instead of writing an answer, then stop.",
        "inputSchema": {
            "type": "object",
            "properties": { "runId": { "type": "string", "description": "The ID of this run." } },
            "required": ["runId"]
        },
        // A client that asks the user before a tool would wait for somebody who is not there.
        "annotations": { "readOnlyHint": false, "destructiveHint": false, "openWorldHint": false },
    })
}

/// [`routine_no_update_def`] for the agent of `run_id`, which reads its run here.
pub(crate) fn routine_no_update_of(run_id: &str) -> Value {
    let mut def = routine_no_update_def();
    def["inputSchema"]["properties"]["runId"]["enum"] = json!([run_id]);
    def
}

/// The definition `tools/list` sends. A step that wants answers says so in its prompt, with its ID.
pub fn workflow_answer_def() -> Value {
    json!({
        "name": WORKFLOW_ANSWER_TOOL,
        "description": "Gives the answers this workflow step asks for. Call it once, when the work of the step is done.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "runId": { "type": "string", "description": "The ID of the workflow run." },
                "stepId": { "type": "string", "description": "The ID of the step." },
                "values": { "type": "object", "description": "The answers by name." }
            },
            "required": ["runId", "stepId", "values"]
        },
        "annotations": { "readOnlyHint": false, "destructiveHint": false, "openWorldHint": false },
    })
}

/// [`workflow_answer_def`] for an agent of `run_id`. The step is not named: a thread does several steps of a run.
pub(crate) fn workflow_answer_of(run_id: &str) -> Value {
    let mut def = workflow_answer_def();
    def["inputSchema"]["properties"]["runId"]["enum"] = json!([run_id]);
    def
}

/// Whether a permission prompt names a tool that needs none: it changes nothing but the run of its own thread, or it shows a
/// file in the chat, where unimux itself asks about the files that need it.
pub(crate) fn needs_no_permission(prompt_input: &Value) -> bool {
    let input = &prompt_input["input"];
    match prompt_input["tool_name"].as_str().and_then(|name| name.strip_prefix("mcp__unimux__")) {
        Some(ROUTINE_NO_UPDATE_TOOL | WORKFLOW_ANSWER_TOOL) => true,
        Some(CHAT_GROUP) => is_show(input),
        // It runs any tool: only this very call passes.
        Some(MORE_TOOL) => {
            has_only(input, &["action", "name", "arguments"])
                && input["action"] == "call"
                && input["name"] == CHAT_GROUP
                && is_show(&input["arguments"])
        }
        _ => false,
    }
}

fn is_show(input: &Value) -> bool {
    has_only(input, &["action", "paths", "caption"]) && input["action"] == "show"
}

fn has_only(input: &Value, known: &[&str]) -> bool {
    input.as_object().is_some_and(|fields| fields.keys().all(|name| known.contains(&name.as_str())))
}
