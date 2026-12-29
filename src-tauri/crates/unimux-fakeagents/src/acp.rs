//! What fake-acp says about itself, in one place: a recording corrects it here and nowhere else.
//!
//! Where a shape comes from:
//! - CAPTURED: `test/fixtures/acp/<provider>`, handshakes of five unmodified CLIs without a sign-in. The fake reads these files
//!   themselves, so a new recording changes it at once.
//! - DOCUMENTED: `test/fixtures/acp/spec`, written from the ACP v1 schema. Every turn message follows them; no signed-in turn
//!   has been recorded.
//! - ASSUMED: a detail neither source states. Listed at the function; the first thing to check against a recording.

use std::io::{BufRead, BufReader, Write};
use std::process::{Command, Stdio};

use serde_json::{Value, json};

use crate::rpc::{INVALID_REQUEST, RpcError};

/// `0` or `1`: whether the agent takes MCP servers over HTTP. Without it the provider's recording decides, else yes.
pub const HTTP_ENV: &str = "UNIMUX_FAKE_ACP_HTTP";

/// The text of an error that answers every `session/new`, for agents that refuse the folder.
pub const REFUSE_ENV: &str = "UNIMUX_FAKE_ACP_REFUSE";

/// The names of the commands the agent tells of once a session is open, with commas between. With some it also knows how full
/// the conversation is, and `compact` or `compress` among them makes it shorter. ASSUMED: that this is a turn like others.
pub const COMMANDS_ENV: &str = "UNIMUX_FAKE_ACP_COMMANDS";

/// `1`: the `compact` or `compress` of the agent does not work, and it says [`NO_SUMMARY`]. ASSUMED: the turn ends well all
/// the same.
pub const NO_SUMMARY_ENV: &str = "UNIMUX_FAKE_ACP_NO_SUMMARY";
pub const NO_SUMMARY: &str = "Compression failed: the model is overloaded.";

/// The window that goes with [`COMMANDS_ENV`].
pub const SUMMARY_WINDOW: u64 = 200_000;

/// `1`: the generic agent has its models as an option, the first of them with one for its efforts.
/// `kept`: the same, and a session that is loaded has the effort `high` from before.
pub const EFFORTS_ENV: &str = "UNIMUX_FAKE_ACP_EFFORTS";

/// `0`: the agent offers no choice of a model.
pub const MODELS_ENV: &str = "UNIMUX_FAKE_ACP_MODELS";

/// The unimux binary to start instead of the `command` of an MCP server: a service in a test names the test's own binary.
pub const APP_ENV: &str = "MC_APP_BINARY";

/// The code of `authRequired` (DOCUMENTED, and CAPTURED for four providers).
pub const AUTH_REQUIRED: i64 = -32000;
/// The code of an unknown resource, for example a session (DOCUMENTED).
pub const NOT_FOUND: i64 = -32002;

macro_rules! recorded {
    ($provider:literal) => {
        (
            $provider,
            include_str!(concat!("../../../../test/fixtures/acp/", $provider, "/initialize.jsonl")),
            include_str!(concat!("../../../../test/fixtures/acp/", $provider, "/auth-required.jsonl")),
        )
    };
}

const RECORDED: [(&str, &str, &str); 5] =
    [recorded!("opencode"), recorded!("gemini"), recorded!("qwen"), recorded!("copilot"), recorded!("cline")];

/// The agent a provider's fake is.
#[derive(Debug, Clone, PartialEq)]
pub struct Profile {
    /// The result of `initialize`.
    pub initialize: Value,
    /// The result of `session/new` without its `sessionId`.
    pub session: Value,
    /// The error of `session/new` without a sign-in.
    pub auth_error: RpcError,
    /// The error of every `session/load`, for a provider that forgets its sessions.
    pub lost_session: Option<RpcError>,
    /// How many times `session/new` fails although the user is signed in.
    pub auth_failures: u32,
    /// The error of every `session/new`, whoever is signed in.
    pub refusal: Option<RpcError>,
    /// The result of the `_x.ai/billing` extension method, for a provider that has it.
    pub billing: Option<Value>,
}

/// The answer to request `id` in a recording.
fn answer(recording: &str, id: i64) -> Value {
    let messages = recording.lines().filter_map(|l| serde_json::from_str::<Value>(l).ok());
    let mut answers = messages.filter(|l| l["dir"] == "recv" && l["msg"]["id"] == id && l["msg"].get("method").is_none());
    answers.next().map_or(Value::Null, |mut l| l["msg"].take())
}

/// The profile of a provider; `http` overrides its `mcpCapabilities.http`.
pub fn profile(provider: &str, http: Option<bool>) -> Profile {
    let mut out = generic();
    if let Some((_, initialize, session)) = RECORDED.iter().find(|(name, ..)| *name == provider) {
        out.initialize = answer(initialize, 1)["result"].take();
        let mut new = answer(session, 2);
        if new["result"].is_object() {
            out.session = new["result"].take();
            out.session.as_object_mut().map(|s| s.shift_remove("sessionId"));
        } else {
            out.auth_error = RpcError(new["error"].take());
        }
    }
    if let Some(http) = http {
        out.initialize["agentCapabilities"]["mcpCapabilities"]["http"] = json!(http);
    }
    match provider {
        "cline" => out.lost_session = Some(RpcError::new(NOT_FOUND, "Resource not found")),
        // ASSUMED: the text and the value of `errorKind`; the plan names only the code and the field.
        "devin" => {
            let data = json!({ "errorKind": "session_not_found" });
            out.lost_session = Some(RpcError::with_data(-32016, "Session not found", data));
        }
        "gemini" => out.auth_failures = 2,
        // ASSUMED: xAI documents neither the method nor its answer; the fields are those other clients read.
        "grok" => {
            let period = json!({ "end": "2027-01-01T00:00:00Z" });
            out.billing = Some(json!({ "config": { "creditUsagePercent": 42.5, "currentPeriod": period } }));
        }
        _ => {}
    }
    out
}

/// The agent of the spec fixtures, for a provider without a recording. ASSUMED: `models`, which clients pick from with
/// `session/set_model`; the schema crate 1.26.0 has neither (config options took their place).
fn generic() -> Profile {
    Profile {
        initialize: json!({
            "protocolVersion": 1,
            "agentCapabilities": {
                "loadSession": true,
                "promptCapabilities": { "image": true, "audio": false, "embeddedContext": true },
                "mcpCapabilities": { "http": true, "sse": false },
            },
            "authMethods": [{ "id": "fake-login", "name": "Sign in", "description": "Sign in with the agent CLI in a terminal" }],
            "agentInfo": { "name": "fake-acp", "title": "Fake agent", "version": "1.0.0" },
        }),
        session: json!({
            "modes": {
                "currentModeId": "ask",
                "availableModes": [
                    { "id": "ask", "name": "Ask", "description": "Ask before changes" },
                    { "id": "auto", "name": "Auto", "description": "Edit without asking" },
                ],
            },
            "models": {
                "currentModelId": "fake-model",
                "availableModels": [
                    { "modelId": "fake-model", "name": "Fake Model" },
                    { "modelId": "fake-model-mini", "name": "Fake Model Mini" },
                ],
            },
        }),
        auth_error: RpcError::new(AUTH_REQUIRED, "Authentication required"),
        lost_session: None,
        auth_failures: 0,
        refusal: None,
        billing: None,
    }
}

/// The options of the agent of [`EFFORTS_ENV`] while it runs `model`. DOCUMENTED: the categories. ASSUMED: that an agent leaves the
/// efforts out for a model without them.
pub fn options_with_efforts(model: &str, effort: &str) -> Value {
    let option = |id: &str, category: &str, current: &str, options: Value| json!({ "id": id, "name": id, "category": category, "type": "select", "currentValue": current, "options": options });
    let models = json!([
        { "group": "fast", "name": "Fast House", "options": [{ "value": "fake-model", "name": "Fake Model" }] },
        { "group": "slow", "name": "Slow House", "options": [{ "value": "fake-model-mini", "name": "Fake Model Mini" }] },
    ]);
    let mut options = vec![option("model", "model", model, models)];
    if model == "fake-model" {
        let efforts = ["low", "medium", "high"].map(|effort| json!({ "value": effort, "name": effort }));
        options.push(option("reasoning", "thought_level", effort, json!(efforts)));
    }
    options.into()
}

/// DOCUMENTED: the error of a call for a session this process does not know.
pub fn unknown_session(id: &str) -> RpcError {
    RpcError::with_data(NOT_FOUND, "Resource not found", json!({ "sessionId": id }))
}

/// ASSUMED: a second prompt in a session with a running one is refused.
pub fn busy() -> RpcError {
    RpcError::new(INVALID_REQUEST, "A prompt is already running in this session")
}

/// DOCUMENTED: the messages of the past `session/load` sends before its answer. The fake keeps no history, so they are always
/// the same two.
pub fn replay() -> [Value; 2] {
    let chunk = |kind: &str, id: &str, text: &str| json!({ "sessionUpdate": kind, "messageId": id, "content": { "type": "text", "text": text } });
    [
        chunk("user_message_chunk", "msg_past_1", "An earlier question."),
        chunk("agent_message_chunk", "msg_past_2", "An earlier answer."),
    ]
}

/// The options of a permission request that names none (DOCUMENTED).
pub fn permission_options() -> Value {
    let option = |id: &str, name: &str, kind: &str| json!({ "optionId": id, "name": name, "kind": kind });
    json!([
        option("allow-once", "Allow once", "allow_once"),
        option("allow-always", "Always allow", "allow_always"),
        option("reject-once", "Reject", "reject_once"),
        option("reject-always", "Always reject", "reject_always"),
    ])
}

/// The text of a prompt; `None` when a block has no type of the protocol.
pub fn prompt_text(prompt: &Value) -> Option<String> {
    const BLOCKS: [&str; 5] = ["text", "image", "audio", "resource_link", "resource"];
    let blocks = prompt.as_array()?;
    if !blocks.iter().all(|b| b["type"].as_str().is_some_and(|t| BLOCKS.contains(&t))) {
        return None;
    }
    Some(blocks.iter().filter_map(|b| b["text"].as_str()).collect::<Vec<_>>().join("\n"))
}

/// Starts the stdio MCP server `entry` of a session and returns the result of `method`, as an agent without HTTP does.
pub fn ask_stdio_server(entry: &Value, method: &str) -> Result<Value, String> {
    let named = entry["command"].as_str().ok_or("the session has no stdio MCP server")?;
    let command = std::env::var(APP_ENV).ok().filter(|c| !c.is_empty()).unwrap_or_else(|| named.to_string());
    let args = entry["args"].as_array().into_iter().flatten().filter_map(Value::as_str);
    let mut server = Command::new(command);
    let mut child = server.args(args).stdin(Stdio::piped()).stdout(Stdio::piped()).spawn().map_err(|e| e.to_string())?;
    let (mut stdin, stdout) = (child.stdin.take().unwrap(), child.stdout.take().unwrap());
    let client = json!({ "name": "fake-acp", "version": "1" });
    let params = json!({ "protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": client });
    for message in [
        json!({ "jsonrpc": "2.0", "id": 1, "method": "initialize", "params": params }),
        json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }),
        json!({ "jsonrpc": "2.0", "id": 2, "method": method }),
    ] {
        stdin.write_all(format!("{message}\n").as_bytes()).map_err(|e| e.to_string())?;
    }
    let lines = BufReader::new(stdout).lines().map_while(Result::ok);
    let mut answers = lines.filter_map(|l| serde_json::from_str::<Value>(&l).ok());
    let answer = answers.find(|m| m["id"] == 2).ok_or("the MCP server ended without an answer")?;
    drop(stdin);
    let status = child.wait().map_err(|e| e.to_string())?;
    match answer.get("result") {
        Some(result) if status.success() => Ok(result.clone()),
        _ => Err(format!("the MCP server answered {answer} and ended with {status}")),
    }
}

/// What a scenario shows as `$answer`: the picked option or the content of the read file, nothing for a written one.
pub fn answer_text(answer: &Value) -> Option<String> {
    answer["outcome"]["optionId"].as_str().or(answer["content"].as_str()).map(str::to_string)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recorded_providers_answer_with_their_recording() {
        for (provider, ..) in RECORDED {
            let p = profile(provider, None);
            assert!(p.initialize["agentInfo"]["version"].is_string(), "{provider}");
            assert!(!p.initialize["authMethods"].as_array().unwrap().is_empty(), "{provider}");
            assert_eq!(p.auth_error.0["code"], AUTH_REQUIRED, "{provider}");
            assert!(p.session.get("sessionId").is_none(), "{provider}");
        }
        assert!(profile("opencode", None).session["configOptions"].is_array());
        assert_eq!(profile("kimi", None), generic());
    }

    #[test]
    fn a_prompt_with_an_unknown_block_has_no_text() {
        let image = json!({ "type": "image", "data": "", "mimeType": "image/png" });
        assert_eq!(
            prompt_text(&json!([{ "type": "text", "text": "a" }, image, { "type": "text", "text": "b" }])),
            Some("a\nb".into())
        );
        assert_eq!(prompt_text(&json!([{ "type": "unknown_block" }])), None);
        assert_eq!(prompt_text(&Value::Null), None);
    }
}
