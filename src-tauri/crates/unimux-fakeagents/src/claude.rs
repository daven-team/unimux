//! Every message shape fake-claude writes, in one place: a recording of a signed-in session corrects them here and nowhere
//! else (the scenario files hold only texts, tool names and tool inputs).
//!
//! Where a shape comes from:
//! - CAPTURED: seen on stdout, or in the session file, of the unmodified CLI 2.1.354 started without a sign-in in an empty
//!   config folder.
//! - DOCUMENTED: the public Agent SDK types 0.3.354 (made for CLI 2.1.354) and the vendor's public docs. No recording yet.
//! - ASSUMED: a detail neither source states. Listed at the function; the first thing to check against a recording.

use std::collections::BTreeMap;
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::{Map, Value, json};

use crate::random_uuid;
use crate::transcript::iso_timestamp;

/// The CLI version the shapes were taken from.
pub const VERSION: &str = "2.1.354";

/// DOCUMENTED: `total_cost_usd` and `modelUsage` of a `result` are running totals of the process, `usage` is the turn's own.
/// `false` makes all three per turn.
pub const RESULT_TOTALS_CUMULATIVE: bool = true;

/// CAPTURED with set totals in the session file, and DOCUMENTED since 2.1.277: a process that resumes or forks a session goes
/// on from the totals the session file holds. They are written when a process ends normally, so a crash loses them.
pub const RESUME_CONTINUES_TOTALS: bool = true;

/// DOCUMENTED: the name of the subagent tool in `tool_use` blocks. The tools list of `init` calls the same tool `Task`
/// (CAPTURED), and so did `tool_use` blocks before 2.1.63.
pub const SUBAGENT_TOOL: &str = "Agent";

/// DOCUMENTED: what the model reads when the approval tool's answer is not one text block with a behavior.
pub const INVALID_APPROVAL: &str = "Permission prompt tool returned an invalid result. Expected a single text block param with type=\"text\" and a string text value.";

/// ASSUMED: the text of a call that needs an approval nobody can give.
pub const NO_APPROVAL: &str = "This call needs approval and no permission prompt tool is available.";

/// The model name of messages the CLI writes itself (CAPTURED).
const SYNTHETIC: &str = "<synthetic>";

/// What the frames of one process share.
pub struct Session {
    pub id: String,
    pub model: String,
    pub cwd: String,
    pub permission_mode: String,
    pub mcp_servers: Vec<String>,
}

/// How a turn ended, for its `result`.
pub struct TurnResult<'a> {
    pub kind: ResultKind<'a>,
    pub index: u64,
    pub duration_ms: u64,
    pub num_turns: u64,
    pub usage: Value,
    pub totals: &'a Totals,
    pub denials: &'a [Value],
    pub queued: usize,
}

pub enum ResultKind<'a> {
    /// The final text.
    Success(&'a str),
    /// The text of a failed API request.
    ApiError(&'a str),
    /// The `terminal_reason` of an interrupted turn: `aborted_streaming` or `aborted_tools`.
    Interrupted(&'a str),
}

/// The tool call a frame belongs to when it comes from inside a subagent.
#[derive(Clone)]
pub struct Parent {
    pub tool_use_id: String,
    pub agent_id: String,
    pub agent_type: String,
    pub description: String,
}

impl Session {
    /// `fields` of `kind` with the ids every frame ends with (CAPTURED).
    fn frame(&self, kind: &str, fields: Value) -> Value {
        let mut out = Map::new();
        out.insert("type".into(), json!(kind));
        out.extend(fields.as_object().cloned().unwrap_or_default());
        out.insert("session_id".into(), json!(self.id));
        out.insert("uuid".into(), json!(random_uuid()));
        Value::Object(out)
    }

    /// CAPTURED at the start of every turn, not only the first; shortened (fewer tools, commands and capabilities, no local
    /// paths). `status` is `pending` because the fake opens an MCP connection at the first call; the CLI reports `connected`
    /// or `failed` for a server it waited for.
    pub fn init(&self) -> Value {
        let servers: Vec<Value> =
            self.mcp_servers.iter().map(|name| json!({ "name": name, "status": "pending", "source": "dynamic" })).collect();
        self.frame(
            "system",
            json!({
                "subtype": "init",
                "cwd": self.cwd,
                "tools": ["Task", "AskUserQuestion", "Bash", "Edit", "ExitPlanMode", "Glob", "Grep", "Read", "WebFetch", "WebSearch", "Write"],
                "mcp_servers": servers,
                "model": self.model,
                "permissionMode": self.permission_mode,
                "slash_commands": ["compact", "context", "usage"],
                "apiKeySource": "none",
                "claude_code_version": VERSION,
                "output_style": "default",
                "agents": ["Explore", "general-purpose", "Plan"],
                "skills": [],
                "plugins": [],
                "capabilities": ["interrupt_receipt_v1"],
            }),
        )
    }

    /// CAPTURED after `init`.
    pub fn requesting(&self) -> Value {
        self.frame("system", json!({ "subtype": "status", "status": "requesting" }))
    }

    /// DOCUMENTED, like the next one: the CLI sums the conversation up.
    pub fn compacting(&self) -> Value {
        self.frame("system", json!({ "subtype": "status", "status": "compacting" }))
    }

    /// ASSUMED from the CLI's own schema, no recording: the end of a `/compact` that did not work.
    pub fn compact_failed(&self, why: &str) -> Value {
        self.frame("system", json!({ "subtype": "status", "status": null, "compact_result": "failed", "compact_error": why }))
    }

    /// The conversation is a summary from here on.
    pub fn compact_boundary(&self, before: u64, after: u64) -> Value {
        let metadata = json!({ "trigger": "manual", "pre_tokens": before, "post_tokens": after });
        self.frame("system", json!({ "subtype": "compact_boundary", "compact_metadata": metadata }))
    }

    /// DOCUMENTED: one Messages API streaming event; only the main session streams.
    pub fn stream_event(&self, event: Value) -> Value {
        self.frame("stream_event", json!({ "event": event, "parent_tool_use_id": null }))
    }

    /// DOCUMENTED: one frame per finished content block with that block alone; the frames of one API message share its id and
    /// their `stop_reason` is still null. `aborted` marks a block an interrupt cut. The message fields are CAPTURED on the
    /// CLI's own messages ([`Session::api_error`]).
    pub fn assistant(&self, message_id: &str, block: &Value, usage: &Value, parent: Option<&Parent>, aborted: bool) -> Value {
        let mut frame = self.with_parent(
            "assistant",
            json!({ "message": {
                "id": message_id, "type": "message", "role": "assistant", "model": self.model, "content": [block],
                "stop_reason": null, "stop_sequence": null, "usage": usage,
            } }),
            parent,
        );
        if aborted {
            frame["aborted"] = json!(true);
        }
        frame
    }

    /// DOCUMENTED: `content` is what the model reads, `output` the tool's own output object. ASSUMED: `is_error` is also
    /// there, as `false`, when the call worked.
    pub fn tool_result(
        &self,
        tool_use_id: &str,
        content: &str,
        is_error: bool,
        output: Option<&Value>,
        parent: Option<&Parent>,
    ) -> Value {
        let block = json!({ "tool_use_id": tool_use_id, "type": "tool_result", "content": content, "is_error": is_error });
        let mut fields = json!({ "message": { "role": "user", "content": [block] } });
        if let Some(output) = output {
            fields["tool_use_result"] = output.clone();
        }
        self.with_parent("user", fields, parent)
    }

    fn with_parent(&self, kind: &str, mut fields: Value, parent: Option<&Parent>) -> Value {
        fields["parent_tool_use_id"] = json!(parent.map(|p| &p.tool_use_id));
        if let Some(p) = parent {
            fields["agent_id"] = json!(p.agent_id);
            fields["subagent_type"] = json!(p.agent_type);
            fields["task_description"] = json!(p.description);
        }
        fields["timestamp"] = json!(iso_timestamp(SystemTime::now()));
        self.frame(kind, fields)
    }

    /// DOCUMENTED: a foreground subagent starts with its `task_started` event and a `user` message with its prompt. ASSUMED:
    /// their order.
    pub fn subagent_start(&self, parent: &Parent, prompt: &str) -> [Value; 2] {
        [
            self.frame(
                "system",
                json!({
                    "subtype": "task_started", "task_id": parent.agent_id, "tool_use_id": parent.tool_use_id,
                    "description": parent.description, "subagent_type": parent.agent_type, "is_backgrounded": false,
                    "task_type": "local_agent", "prompt": prompt,
                }),
            ),
            self.with_parent(
                "user",
                json!({ "message": { "role": "user", "content": [{ "type": "text", "text": prompt }] } }),
                Some(parent),
            ),
        ]
    }

    /// CAPTURED for a missing sign-in: the CLI's own message for a failed API request. DOCUMENTED for the other values of
    /// `error`. `api_error` is in the capture but not in the public types.
    pub fn api_error(&self, error: &str, api_error: Option<&str>, text: &str) -> Value {
        let mut fields = json!({ "message": {
            "id": random_uuid(), "type": "message", "role": "assistant", "model": SYNTHETIC,
            "content": [{ "type": "text", "text": text }], "stop_reason": "stop_sequence", "stop_sequence": "", "usage": usage(&Value::Null),
        } });
        fields["error"] = json!(error);
        fields["is_api_error_message"] = json!(true);
        if let Some(code) = api_error {
            fields["api_error"] = json!(code);
        }
        self.with_parent("assistant", fields, None)
    }

    /// DOCUMENTED type. The step gives `resetsInSeconds` instead of a fixed time. ASSUMED: `resetsAt` is in Unix seconds,
    /// `utilization` a fraction of 1, and one event comes per limit.
    pub fn rate_limit(&self, step: &Value) -> Value {
        let mut info = step.as_object().cloned().unwrap_or_default();
        if let Some(seconds) = info.remove("resetsInSeconds").and_then(|s| s.as_u64()) {
            let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_secs();
            info.insert("resetsAt".into(), json!(now + seconds));
        }
        self.frame("rate_limit_event", json!({ "rate_limit_info": info }))
    }

    /// CAPTURED for [`ResultKind::ApiError`] and for a turn without a model call. DOCUMENTED: an interrupted turn ends with
    /// `error_during_execution`. ASSUMED for the interrupted turn: `is_error` true and an empty `errors` list.
    pub fn result(&self, turn: &TurnResult) -> Value {
        let (subtype, is_error, stop_reason, reason) = match turn.kind {
            ResultKind::Success(_) => ("success", false, json!("end_turn"), "completed"),
            ResultKind::ApiError(_) => ("success", true, json!("stop_sequence"), "api_error"),
            ResultKind::Interrupted(reason) => ("error_during_execution", true, Value::Null, reason),
        };
        let mut fields = json!({
            "subtype": subtype, "is_error": is_error, "duration_ms": turn.duration_ms, "duration_api_ms": turn.duration_ms,
            "num_turns": turn.num_turns, "stop_reason": stop_reason, "total_cost_usd": turn.totals.cost(), "usage": turn.usage,
            "modelUsage": turn.totals.to_json(), "permission_denials": turn.denials, "terminal_reason": reason,
            "result_index": turn.index, "queued_turn_count": turn.queued,
        });
        match turn.kind {
            ResultKind::Success(text) | ResultKind::ApiError(text) => fields["result"] = json!(text),
            ResultKind::Interrupted(_) => fields["errors"] = json!([]),
        }
        self.frame("result", fields)
    }
}

/// CAPTURED from 2.1.358: the shape of the models `initialize` answers with. The rows are fewer, and one of them has the version in its name.
fn hello_models() -> Value {
    let model = |id: &str, resolved: &str, name: &str, efforts: &[&str]| json!({ "value": id, "resolvedModel": resolved, "displayName": name, "description": "", "supportsEffort": !efforts.is_empty(), "supportedEffortLevels": efforts });
    json!([
        model("default", "claude-opus-5-6", "Default (recommended)", &["low", "medium", "high", "max"]),
        model("opus[1m]", "claude-opus-5-6[1m]", "Opus 5.6 (1M context)", &["low", "medium", "high", "max"]),
        model("haiku", "claude-haiku-5-5", "Haiku", &[]),
    ])
}

/// CAPTURED: the answer to a control request. An interrupt lists the queued messages that will still run, also when no turn
/// runs; `initialize` answers with much more than the fake does; the CLI knows more requests than these and answers one it
/// does not know with this error.
///
/// DOCUMENTED (the capability `interrupt_cancel_queued_v1` of newer versions): with `cancel_queued` an interrupt takes the
/// queued messages out and lists them as `cancelled`. An older CLI ignores the field.
///
/// The fake has the permission mode `auto`, and a user without settings.
pub fn control_response(message: &Value, still_queued: &[Value], cancelled: Option<&[Value]>) -> Value {
    let id = &message["request_id"];
    let success = |answer: Value| json!({ "subtype": "success", "request_id": id, "response": answer });
    let response = match message["request"]["subtype"].as_str().unwrap_or("") {
        "interrupt" => success(match cancelled {
            Some(cancelled) => json!({ "still_queued": [], "cancelled": cancelled }),
            None => json!({ "still_queued": still_queued }),
        }),
        "initialize" => success(json!({
            "commands": [], "agents": [], "output_style": "default", "available_output_styles": ["default"], "models": hello_models(),
            "account": { "tokenSource": "none", "apiProvider": "firstParty" }, "pid": std::process::id(), "claude_code_version": VERSION,
            "capabilities": ["side_question_message_v1", "side_question_hooks_v1"],
        })),
        "set_permission_mode" => success(json!({ "mode": message["request"]["mode"] })),
        "get_settings" => success(json!({ "effective": {}, "applied": { "model": "claude-opus-5-6", "effort": "medium" } })),
        other => json!({
            "subtype": "error", "request_id": id, "error": format!("Unsupported control request subtype: {other}"),
            "error_code": "unsupported_request",
        }),
    };
    json!({ "type": "control_response", "response": response })
}

/// The Messages API streaming events (DOCUMENTED in the public API reference).
pub mod event {
    use super::*;

    pub fn message_start(id: &str, model: &str, usage: &Value) -> Value {
        json!({ "type": "message_start", "message": {
            "id": id, "type": "message", "role": "assistant", "model": model, "content": [], "stop_reason": null,
            "stop_sequence": null, "usage": usage,
        } })
    }

    pub fn text_start(index: u64) -> Value {
        json!({ "type": "content_block_start", "index": index, "content_block": { "type": "text", "text": "" } })
    }

    pub fn text_delta(index: u64, text: &str) -> Value {
        json!({ "type": "content_block_delta", "index": index, "delta": { "type": "text_delta", "text": text } })
    }

    pub fn tool_start(index: u64, id: &str, name: &str) -> Value {
        json!({ "type": "content_block_start", "index": index, "content_block": { "type": "tool_use", "id": id, "name": name, "input": {} } })
    }

    pub fn tool_delta(index: u64, input: &Value) -> Value {
        json!({ "type": "content_block_delta", "index": index, "delta": { "type": "input_json_delta", "partial_json": input.to_string() } })
    }

    pub fn block_stop(index: u64) -> Value {
        json!({ "type": "content_block_stop", "index": index })
    }

    pub fn message_delta(stop_reason: Option<&str>, usage: &Value) -> Value {
        json!({ "type": "message_delta", "delta": { "stop_reason": stop_reason, "stop_sequence": null }, "usage": usage })
    }

    pub fn message_stop() -> Value {
        json!({ "type": "message_stop" })
    }
}

/// CAPTURED from 2.1.358: the counts of the answer to `get_context_usage`, without what fills the conversation.
pub fn context_usage(used: u64) -> Value {
    json!({
        "totalTokens": used, "maxTokens": 180_000, "rawMaxTokens": 200_000, "autoCompactThreshold": 167_000,
        "isAutoCompactEnabled": true, "percentage": used / 2000,
    })
}

/// CAPTURED from 2.1.358: the answer to a `side_question`. An error of the API comes as an answer the CLI made up itself.
pub fn side_answer(text: &str, synthetic: bool) -> Value {
    json!({ "response": text, "synthetic": synthetic })
}

/// ASSUMED: the tokens of the instructions and the tools, before any message and after a summary.
pub const EMPTY_CONTEXT: u64 = 18_000;

/// The tokens of the conversation after an answer with `usage`.
pub fn conversation(usage: &Value) -> u64 {
    let read = ["input_tokens", "cache_creation_input_tokens", "cache_read_input_tokens", "output_tokens"];
    read.iter().filter_map(|key| usage[key].as_u64()).sum()
}

/// The tokens of the conversation in the session file `path`: after its last answer or summary.
pub fn saved_context(path: &Path) -> Option<u64> {
    let text = std::fs::read_to_string(path).ok()?;
    let lines = text.lines().filter_map(|line| serde_json::from_str::<Value>(line).ok());
    let told = |line: Value| match &line["message"]["usage"] {
        Value::Object(_) => Some(conversation(&line["message"]["usage"])),
        _ => line["compact_metadata"]["post_tokens"].as_u64(),
    };
    lines.filter_map(told).filter(|used| *used > 0).last()
}

/// CAPTURED from 2.1.358: how a `/compact` ends that finds no message.
pub const NOTHING_TO_COMPACT: &str = "Error: No messages to compact";

/// A content block of a message.
pub fn text_block(text: &str) -> Value {
    json!({ "type": "text", "text": text })
}

pub fn tool_block(id: &str, name: &str, input: &Value) -> Value {
    json!({ "type": "tool_use", "id": id, "name": name, "input": input })
}

/// What the CLI sends to the `--permission-prompt-tool`. The answers are DOCUMENTED; ASSUMED are these three argument names.
pub fn approval_arguments(tool_use_id: &str, name: &str, input: &Value) -> Value {
    json!({ "tool_name": name, "input": input, "tool_use_id": tool_use_id })
}

/// DOCUMENTED: the approval tool answers with one text block that holds the JSON decision, and without `structuredContent`.
/// Anything else denies the call with [`INVALID_APPROVAL`].
pub fn approval_answer(response: &Value) -> Value {
    let result = &response["result"];
    let decision = match result["content"].as_array().map(Vec::as_slice) {
        Some([block]) if block["type"] == "text" && result.get("structuredContent").is_none() && result["isError"] != true => {
            block["text"].as_str().and_then(|t| serde_json::from_str::<Value>(t).ok())
        }
        _ => None,
    };
    let valid = |d: &Value| d["behavior"] == "allow" || (d["behavior"] == "deny" && d["message"].is_string());
    decision.filter(valid).unwrap_or_else(|| json!({ "behavior": "deny", "message": INVALID_APPROVAL }))
}

/// `$answer` for a decision: the message of a deny, or the answers of an allowed AskUserQuestion. DOCUMENTED: `answers` maps a
/// question's text to a label or a list of labels. ASSUMED: how the model reads them.
pub fn approval_text(decision: &Value) -> String {
    if let Some(message) = decision["message"].as_str() {
        return message.to_string();
    }
    let labels = |v: &Value| match v {
        Value::Array(items) => items.iter().filter_map(Value::as_str).collect::<Vec<_>>().join(", "),
        other => other.as_str().unwrap_or("").to_string(),
    };
    let answers = decision["updatedInput"]["answers"].as_object().into_iter().flatten();
    answers.map(|(question, answer)| format!("\"{question}\"=\"{}\"", labels(answer))).collect::<Vec<_>>().join(", ")
}

/// A `usage` object with the fields of `own` over zeros (the key set is CAPTURED, shortened).
pub fn usage(own: &Value) -> Value {
    let mut out = json!({
        "input_tokens": 0, "cache_creation_input_tokens": 0, "cache_read_input_tokens": 0, "output_tokens": 0,
        "server_tool_use": { "web_search_requests": 0, "web_fetch_requests": 0 }, "service_tier": "standard",
        "cache_creation": { "ephemeral_1h_input_tokens": 0, "ephemeral_5m_input_tokens": 0 },
    });
    for (key, value) in own.as_object().into_iter().flatten() {
        out[key] = value.clone();
    }
    out
}

/// The number fields of a `modelUsage` entry (DOCUMENTED `ModelUsage`; CAPTURED on a resumed session).
const COUNTS: [&str; 6] = [
    "inputTokens",
    "outputTokens",
    "cacheReadInputTokens",
    "cacheCreationInputTokens",
    "cacheCreationEphemeral5mInputTokens",
    "cacheCreationEphemeral1hInputTokens",
];

/// Usage totals per model.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Totals(BTreeMap<String, ([u64; 6], f64)>);

impl Totals {
    /// Adds a turn's `usage` and cost.
    pub fn add(&mut self, model: &str, usage: &Value, cost_usd: f64) {
        let count = |path: &str| usage.pointer(path).and_then(Value::as_u64).unwrap_or(0);
        let own = [
            count("/input_tokens"),
            count("/output_tokens"),
            count("/cache_read_input_tokens"),
            count("/cache_creation_input_tokens"),
            count("/cache_creation/ephemeral_5m_input_tokens"),
            count("/cache_creation/ephemeral_1h_input_tokens"),
        ];
        let (counts, cost) = self.0.entry(model.to_string()).or_default();
        counts.iter_mut().zip(own).for_each(|(sum, n)| *sum += n);
        *cost += cost_usd;
    }

    pub fn cost(&self) -> f64 {
        // Adding to 0.0 keeps an empty sum from being -0.0.
        self.0.values().fold(0.0, |sum, (_, cost)| sum + cost)
    }

    pub fn to_json(&self) -> Value {
        let entry = |(counts, cost): &([u64; 6], f64)| {
            let mut out: Map<String, Value> = COUNTS.iter().zip(counts).map(|(k, n)| (k.to_string(), json!(n))).collect();
            out.insert("webSearchRequests".into(), json!(0));
            out.insert("costUSD".into(), json!(cost));
            out.insert("contextWindow".into(), json!(200_000));
            out.insert("maxOutputTokens".into(), json!(32_000));
            Value::Object(out)
        };
        Value::Object(self.0.iter().map(|(model, t)| (model.clone(), entry(t))).collect())
    }

    /// The totals a session file holds: those of its last `cost-state` line.
    pub fn saved(transcript: &Path) -> Totals {
        let text = std::fs::read_to_string(transcript).unwrap_or_default();
        let lines = text.lines().rev().filter_map(|l| serde_json::from_str::<Value>(l).ok());
        let Some(state) = lines.into_iter().find(|l| l["type"] == "cost-state") else { return Totals::default() };
        let models = state["modelUsage"].as_object().into_iter().flatten();
        let read = |m: &Value| (COUNTS.map(|k| m[k].as_u64().unwrap_or(0)), m["costUSD"].as_f64().unwrap_or(0.0));
        Totals(models.map(|(model, m)| (model.clone(), read(m))).collect())
    }
}

/// CAPTURED (shortened): the last line a process that ends normally writes to its session file.
pub fn cost_state(session: &str, totals: &Totals) -> Value {
    json!({ "type": "cost-state", "sessionId": session, "totalCostUSD": totals.cost(), "modelUsage": totals.to_json() })
}

/// The session file line of a prompt: the fields the app reads (CAPTURED, shortened; the CLI keeps `content` as the blocks it
/// got, or as a string).
pub fn transcript_user(session: &Session, prompt: &str) -> Value {
    json!({
        "type": "user", "sessionId": session.id, "cwd": session.cwd, "uuid": random_uuid(), "timestamp": iso_timestamp(SystemTime::now()),
        "message": { "role": "user", "content": prompt },
    })
}

/// The session file line of an assistant message of turn `turn`. `requestId` is ASSUMED from the app's own readers: the CLI
/// has none to write without a sign-in.
pub fn transcript_assistant(session: &Session, turn: u64, block: &Value, usage: &Value) -> Value {
    json!({
        "type": "assistant", "sessionId": session.id, "cwd": session.cwd, "uuid": random_uuid(),
        "requestId": format!("req_fake_{}_{turn}", session.id), "timestamp": iso_timestamp(SystemTime::now()),
        "message": {
            "id": message_id(&session.id, turn, 1), "model": session.model, "role": "assistant", "content": [block], "usage": usage,
        },
    })
}

/// The id of the `nth` API message (from 1) of turn `turn`. The session file uses the first one for the whole turn, because
/// its lines all carry the turn's usage and the app counts one message id once.
pub fn message_id(session: &str, turn: u64, nth: u64) -> String {
    if nth == 1 { format!("msg_fake_{session}_{turn}") } else { format!("msg_fake_{session}_{turn}_{nth}") }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_documented_approval_answer_counts() {
        let answer = |result: Value| approval_answer(&json!({ "jsonrpc": "2.0", "id": 1, "result": result }));
        let text = |t: &str| json!([{ "type": "text", "text": t }]);
        assert_eq!(answer(json!({ "content": text(r#"{"behavior":"allow"}"#) }))["behavior"], "allow");
        assert_eq!(answer(json!({ "content": text(r#"{"behavior":"deny","message":"no"}"#) }))["message"], "no");
        let invalid = [
            json!({ "content": text("yes") }),
            json!({ "content": text(r#"{"behavior":"deny"}"#) }),
            json!({ "content": [] }),
            json!({ "content": text(r#"{"behavior":"allow"}"#), "structuredContent": { "behavior": "allow" } }),
            json!({ "content": text(r#"{"behavior":"allow"}"#), "isError": true }),
            Value::Null,
        ];
        for result in invalid {
            assert_eq!(answer(result.clone())["message"], INVALID_APPROVAL, "{result}");
        }
    }

    #[test]
    fn answers_become_text() {
        let decision = json!({ "behavior": "allow", "updatedInput": { "answers": { "A?": "x", "B?": ["y", "z"] } } });
        assert_eq!(approval_text(&decision), "\"A?\"=\"x\", \"B?\"=\"y, z\"");
        assert_eq!(approval_text(&json!({ "behavior": "deny", "message": "no" })), "no");
        assert_eq!(approval_text(&json!({ "behavior": "allow" })), "");
    }

    #[test]
    fn totals_survive_the_session_file() {
        let own = json!({ "input_tokens": 1, "output_tokens": 2, "cache_read_input_tokens": 3, "cache_creation_input_tokens": 9,
            "cache_creation": { "ephemeral_5m_input_tokens": 4, "ephemeral_1h_input_tokens": 5 } });
        let mut totals = Totals::default();
        totals.add("m", &usage(&own), 0.25);
        totals.add("m", &usage(&own), 0.25);
        totals.add("other", &usage(&Value::Null), 0.0);
        assert_eq!(totals.to_json()["m"]["cacheCreationEphemeral1hInputTokens"], 10);
        assert_eq!(totals.cost(), 0.5);
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("a/s.jsonl");
        assert_eq!(Totals::saved(&file), Totals::default());
        let lines = [cost_state("s", &Totals::default()), cost_state("s", &totals), json!({ "type": "user" })];
        crate::transcript::append_jsonl(&file, &lines).unwrap();
        assert_eq!(Totals::saved(&file), totals);
    }
}
