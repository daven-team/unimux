//! Every message shape fake-codex-app-server writes, in one place: a recording of a signed-in session corrects them here and
//! nowhere else (the scenario files hold only texts, item contents and approval requests).
//!
//! Where a shape comes from:
//! - SCHEMA: `codex app-server generate-json-schema` of the CLI 0.174.0. It states every method name, field and enum value
//!   used here; no field below is missing from it. Its messages have no `jsonrpc` member.
//! - ASSUMED: what a schema cannot state (the order of messages, error codes and texts, which optional fields are filled).
//!   Listed at the function or in the binary; the first thing to check against a recording.

use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::{Map, Value, json};

use crate::rpc::{INVALID_REQUEST, RpcError};
use crate::transcript::iso_timestamp;

/// The CLI version the shapes were taken from.
pub const VERSION: &str = "0.174.0";
pub const DEFAULT_MODEL: &str = "gpt-fake";
/// What `windowsSandbox/readiness` answers instead of `ready`.
pub const SANDBOX_ENV: &str = "UNIMUX_FAKE_CODEX_SANDBOX";
/// The provider without one in the config.
pub const DEFAULT_PROVIDER: &str = "openai";
/// ASSUMED: any window will do.
const CONTEXT_WINDOW: u64 = 272_000;

pub fn unix_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64
}

pub fn unix_secs() -> u64 {
    unix_ms() / 1000
}

/// ASSUMED: the text of `userAgent`.
pub fn initialize_result(codex_home: &Path) -> Value {
    json!({
        "userAgent": format!("fake-codex-app-server/{VERSION}"),
        "codexHome": codex_home,
        "platformFamily": std::env::consts::FAMILY,
        "platformOs": std::env::consts::OS,
    })
}

/// ASSUMED: code and texts of every error the server refuses a call with.
pub fn refused(message: impl Into<String>) -> RpcError {
    RpcError::new(INVALID_REQUEST, message)
}

/// A loaded thread as the client sees it.
#[derive(Debug, Clone)]
pub struct ThreadInfo {
    pub id: String,
    /// The first thread of a tree of forks.
    pub session_id: String,
    pub forked_from: Option<String>,
    pub preview: String,
    pub cwd: String,
    /// The model provider, which a thread keeps for life.
    pub provider: String,
    pub model: String,
    pub effort: Value,
    pub approval_policy: Value,
    /// The mode name of `thread/start`.
    pub sandbox: String,
    pub created_at: u64,
    pub path: Option<PathBuf>,
    /// It is in memory alone.
    pub ephemeral: bool,
}

impl ThreadInfo {
    /// Takes over what the params of `thread/start`, `thread/resume` or `thread/fork` set, but for the provider.
    pub fn apply(&mut self, params: &Value) {
        let text = |key: &str| params[key].as_str().map(str::to_string);
        self.cwd = text("cwd").unwrap_or_else(|| self.cwd.clone());
        self.model = text("model").unwrap_or_else(|| self.model.clone());
        self.sandbox = text("sandbox").unwrap_or_else(|| self.sandbox.clone());
        if !params["approvalPolicy"].is_null() {
            self.approval_policy = params["approvalPolicy"].clone();
        }
        let effort = &params["config"]["model_reasoning_effort"];
        if !effort.is_null() {
            self.effort = effort.clone();
        }
    }

    pub fn thread(&self, active: bool) -> Value {
        json!({
            "id": self.id, "sessionId": self.session_id, "forkedFromId": self.forked_from, "parentThreadId": null,
            "preview": self.preview, "ephemeral": self.ephemeral, "section": null, "sectionEnteredAt": null, "projectId": null,
            "historyMode": "legacy", "modelProvider": self.provider, "model": self.model, "reasoningEffort": self.effort,
            "createdAt": self.created_at, "updatedAt": unix_secs(), "recencyAt": null, "status": thread_status(active),
            "path": self.path, "cwd": self.cwd, "cliVersion": VERSION, "originator": null, "source": "vscode",
            "threadSource": null, "agentNickname": null, "agentRole": null, "gitInfo": null, "name": null, "turns": [],
        })
    }

    /// The result of `thread/start`, `thread/resume` and `thread/fork`. ASSUMED: a resumed thread lists no turns (the fake
    /// keeps no history).
    pub fn opened(&self, active: bool, resumed: bool) -> Value {
        let mut out = json!({
            "thread": self.thread(active), "model": self.model, "modelProvider": self.provider, "serviceTier": null,
            "disabledPluginIds": [], "cwd": self.cwd, "instructionSources": [], "approvalPolicy": self.approval_policy,
            "approvalsReviewer": "user", "sandbox": self.sandbox_policy(), "reasoningEffort": self.effort,
        });
        if resumed {
            for key in ["collaborationMode", "turnsBackwardsCursor", "itemsBackwardsCursor"] {
                out[key] = Value::Null;
            }
        }
        out
    }

    fn sandbox_policy(&self) -> Value {
        match self.sandbox.as_str() {
            "danger-full-access" => json!({ "type": "dangerFullAccess" }),
            "read-only" => json!({ "type": "readOnly", "networkAccess": false }),
            _ => json!({
                "type": "workspaceWrite", "writableRoots": [], "networkAccess": false, "excludeTmpdirEnvVar": false,
                "excludeSlashTmp": false,
            }),
        }
    }
}

pub fn thread_status(active: bool) -> Value {
    if active { json!({ "type": "active", "activeFlags": [] }) } else { json!({ "type": "idle" }) }
}

/// A turn; `items` stay out of it, as `itemsView` says. ASSUMED: that the server leaves them out here.
pub fn turn(id: &str, status: &str, error: &Value, started_at: u64, duration_ms: Option<u64>) -> Value {
    json!({
        "id": id, "rootTurnId": id, "items": [], "itemsView": "notLoaded", "status": status, "error": error,
        "startedAt": started_at, "completedAt": duration_ms.map(|_| unix_secs()), "durationMs": duration_ms,
    })
}

/// A `TurnError` from the scenario's `{"message","codexErrorInfo"?}`.
pub fn turn_error(error: &Value) -> Value {
    json!({
        "message": error["message"].as_str().unwrap_or("fake error"), "codexErrorInfo": error["codexErrorInfo"],
        "additionalDetails": null, "misalignment": null,
    })
}

/// The content of a `userMessage` item from the input of `turn/start`.
pub fn user_content(input: &Value) -> Value {
    let mut content = input.clone();
    for part in content.as_array_mut().into_iter().flatten() {
        if part["type"] == "text" && part["text_elements"].is_null() {
            part["text_elements"] = json!([]);
        }
    }
    content
}

/// The text parts of an input.
pub fn input_text(input: &Value) -> String {
    let parts = input.as_array().into_iter().flatten().filter(|p| p["type"] == "text");
    parts.filter_map(|p| p["text"].as_str()).collect::<Vec<_>>().join("\n")
}

/// A started item: the scenario's fields over every other field its type has.
pub fn item(id: &str, fields: &Value, cwd: &str, thread: &str) -> Value {
    let rest = match fields["type"].as_str().unwrap_or("") {
        "userMessage" => json!({ "clientId": null, "content": [] }),
        "agentMessage" => {
            json!({ "text": "", "moderation": null, "phase": null, "memoryCitation": null, "delivery": null, "questions": null })
        }
        "reasoning" => json!({ "summary": [], "content": [] }),
        "plan" => json!({ "text": "" }),
        "commandExecution" => json!({
            "pluginId": null, "scriptPath": null, "command": "", "cwd": cwd, "processId": null, "source": "agent",
            "status": "inProgress", "commandActions": [], "aggregatedOutput": null, "exitCode": null, "durationMs": null,
        }),
        "fileChange" => json!({ "changes": [], "status": "inProgress" }),
        "mcpToolCall" => json!({
            "server": "", "environmentId": null, "tool": "", "status": "inProgress", "arguments": {}, "appContext": null,
            "mcpAppUi": null, "pluginId": null, "readOnlyHint": null, "result": null, "error": null, "durationMs": null,
        }),
        "webSearch" => json!({ "query": "", "action": null, "results": null }),
        "collabAgentToolCall" => json!({
            "tool": "spawnAgent", "status": "inProgress", "senderThreadId": thread, "receiverThreadIds": [], "prompt": null,
            "model": null, "reasoningEffort": null, "agentsStates": {},
        }),
        _ => json!({}),
    };
    let mut out = json!({ "type": fields["type"], "id": id });
    merge(&mut out, &rest);
    merge(&mut out, fields);
    out
}

/// Sets the fields of `patch` in `target`.
pub fn merge(target: &mut Value, patch: &Value) {
    if let (Some(target), Some(patch)) = (target.as_object_mut(), patch.as_object()) {
        target.extend(patch.iter().map(|(k, v)| (k.clone(), v.clone())));
    }
}

/// Appends a streamed part to an item; returns the method and the extra params of its delta notification.
pub fn append(item: &mut Value, delta: &str) -> Option<(&'static str, Value)> {
    let (method, extra, field) = match item["type"].as_str()? {
        "agentMessage" => ("item/agentMessage/delta", json!({}), &mut item["text"]),
        "plan" => ("item/plan/delta", json!({}), &mut item["text"]),
        "commandExecution" => ("item/commandExecution/outputDelta", json!({}), &mut item["aggregatedOutput"]),
        "reasoning" => {
            if item["summary"] == json!([]) {
                item["summary"] = json!([""]);
            }
            ("item/reasoning/summaryTextDelta", json!({ "summaryIndex": 0 }), &mut item["summary"][0])
        }
        _ => return None,
    };
    *field = json!(field.as_str().unwrap_or("").to_string() + delta);
    Some((method, extra))
}

/// The params a server request needs next to those of the scenario: where it belongs, and for a command what it runs.
pub fn request_params(method: &str, own: &Value, thread: &str, turn: &str, item_id: &str, item: Option<&Value>) -> Value {
    let mut params = json!({ "threadId": thread, "turnId": turn, "itemId": item_id });
    if method.ends_with("/requestApproval") {
        params["startedAtMs"] = json!(unix_ms());
    }
    match method {
        "item/commandExecution/requestApproval" => {
            let of = |key: &str| item.map_or(Value::Null, |i| i[key].clone());
            let rest = json!({
                "kind": "command", "environmentId": null, "command": of("command"), "cwd": of("cwd"),
                "commandActions": of("commandActions"),
            });
            merge(&mut params, &rest);
        }
        "item/tool/requestUserInput" => merge(&mut params, &json!({ "isBlocking": true, "autoResolutionMs": null })),
        _ => {}
    }
    merge(&mut params, own);
    params
}

/// What a scenario shows as `$answer`: the decision, or the answers to the questions.
pub fn answer_text(answer: &Value) -> String {
    let answers = answer["answers"].as_object().into_iter().flatten().flat_map(|(_, a)| a["answers"].as_array());
    let given: Vec<&str> = answers.flatten().filter_map(Value::as_str).collect();
    match &answer["decision"] {
        Value::String(decision) => decision.clone(),
        Value::Null => given.join(", "),
        other => other.to_string(),
    }
}

/// The names of the token counts in a rollout, and in `thread/tokenUsage/updated`.
const TOKENS: [(&str, &str); 5] = [
    ("input_tokens", "inputTokens"),
    ("cached_input_tokens", "cachedInputTokens"),
    ("output_tokens", "outputTokens"),
    ("reasoning_output_tokens", "reasoningOutputTokens"),
    ("total_tokens", "totalTokens"),
];

/// Token counts of a turn or a thread, in the order of `TOKENS`.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Tokens([u64; 5]);

impl Tokens {
    /// Reads the names of a rollout or of a scenario. A missing total is input plus output (the reasoning tokens are part of
    /// the output).
    pub fn read(usage: &Value) -> Tokens {
        let mut counts = TOKENS.map(|(name, _)| usage[name].as_u64().unwrap_or(0));
        if usage["total_tokens"].is_null() {
            counts[4] = counts[0] + counts[2];
        }
        Tokens(counts)
    }

    /// After a summary: the last request is what the server reckons is left, without its parts.
    pub fn left(tokens: u64) -> Tokens {
        Tokens([0, 0, 0, 0, tokens])
    }

    pub fn add(&mut self, other: Tokens) {
        self.0.iter_mut().zip(other.0).for_each(|(sum, n)| *sum += n);
    }

    fn rollout(self) -> Value {
        TOKENS.iter().zip(self.0).map(|((name, _), n)| (name.to_string(), json!(n))).collect::<Map<_, _>>().into()
    }

    fn wire(self) -> Value {
        let mut out: Value = TOKENS.iter().zip(self.0).map(|((_, name), n)| (name.to_string(), json!(n))).collect();
        out["cacheWriteInputTokens"] = json!(0);
        out
    }
}

/// The `tokenUsage` of `thread/tokenUsage/updated`. ASSUMED: `last` is the whole turn (the schema does not say whether it is
/// one model call).
pub fn token_usage(last: Tokens, total: Tokens) -> Value {
    json!({ "last": last.wire(), "total": total.wire(), "modelContextWindow": CONTEXT_WINDOW })
}

/// A rate limit snapshot from the scenario's `{"primary","secondary"}` windows, each
/// `{"usedPercent","windowDurationMins","resetsInSeconds"}`. ASSUMED: `resetsAt` is in Unix seconds.
pub fn rate_limits(step: &Value) -> Value {
    let window = |w: &Value| {
        let resets_at = w["resetsInSeconds"].as_u64().map(|s| unix_secs() + s);
        let known =
            json!({ "usedPercent": w["usedPercent"], "windowDurationMins": w["windowDurationMins"], "resetsAt": resets_at });
        if w.is_object() { known } else { Value::Null }
    };
    json!({
        "limitId": "codex", "limitName": null, "normalModelSlug": null, "primary": window(&step["primary"]),
        "secondary": window(&step["secondary"]), "credits": null, "individualLimit": null, "spendControlReached": null,
        "planType": "plus", "rateLimitReachedType": step["rateLimitReachedType"],
    })
}

/// The answer to `account/rateLimits/read`.
pub fn read_rate_limits() -> Value {
    let limits = rate_limits(&json!({
        "primary": { "usedPercent": 12, "windowDurationMins": 300, "resetsInSeconds": 7200 },
        "secondary": { "usedPercent": 34, "windowDurationMins": 10080, "resetsInSeconds": 259_200 },
    }));
    json!({
        "ordinaryUsageAllowed": true, "rateLimits": limits, "rateLimitsByLimitId": { "codex": limits },
        "rateLimitResetCredits": null, "accountId": null, "rateLimitUpsell": null,
    })
}

pub fn read_account(signed_out: bool) -> Value {
    let account = json!({ "type": "chatgpt", "email": "fake@example.com", "planType": "plus", "workspaceName": null });
    json!({ "account": if signed_out { Value::Null } else { account }, "userId": null, "requiresOpenaiAuth": true })
}

/// ASSUMED: the names of the efforts (the schema has them as free text).
pub fn models() -> Value {
    let model = |id: &str, name: &str, default: bool| {
        let efforts = ["low", "medium", "high"].map(|e| json!({ "reasoningEffort": e, "description": format!("{e} effort") }));
        json!({
            "id": id, "model": id, "upgrade": null, "upgradeInfo": null, "availabilityNux": null, "displayName": name,
            "description": format!("{name}, a test model"), "modelSpecialty": null, "hidden": false,
            "supportedReasoningEfforts": efforts, "defaultReasoningEffort": "medium", "inputModalities": ["text", "image"],
            "supportsPersonality": false, "multiAgentVersion": null, "additionalSpeedTiers": [], "serviceTiers": [],
            "defaultServiceTier": null, "availableAccessPrograms": null, "isDefault": default,
        })
    };
    let data = [model(DEFAULT_MODEL, "GPT Fake", true), model("gpt-fake-mini", "GPT Fake Mini", false)];
    json!({ "data": data, "nextCursor": null })
}

/// The lines of a rollout file, in the field shapes `unimux-usage` reads.
pub mod rollout {
    use super::*;

    fn line(kind: &str, payload: Value) -> Value {
        json!({ "timestamp": iso_timestamp(SystemTime::now()), "type": kind, "payload": payload })
    }

    pub fn session_meta(info: &ThreadInfo) -> Value {
        let timestamp = iso_timestamp(SystemTime::now());
        let meta = json!({ "id": info.id, "cwd": info.cwd, "timestamp": timestamp, "model_provider": info.provider });
        line("session_meta", meta)
    }

    pub fn turn_context(info: &ThreadInfo) -> Value {
        line("turn_context", json!({ "cwd": info.cwd, "model": info.model, "effort": info.effort }))
    }

    pub fn token_count(last: Tokens, total: Tokens) -> Value {
        let info = json!({ "last_token_usage": last.rollout(), "total_token_usage": total.rollout() });
        line("event_msg", json!({ "type": "token_count", "info": info, "rate_limits": null }))
    }

    /// What a rollout ends with, and the provider it began with.
    #[derive(Default)]
    pub struct Saved {
        pub cwd: Option<String>,
        pub provider: Option<String>,
        pub model: Option<String>,
        pub effort: Value,
        pub last: Tokens,
        pub total: Tokens,
    }

    pub fn read(path: &Path) -> Saved {
        let mut saved = Saved::default();
        let text = std::fs::read_to_string(path).unwrap_or_default();
        for line in text.lines().filter_map(|l| serde_json::from_str::<Value>(l).ok()) {
            let payload = &line["payload"];
            let text = |key: &str| payload[key].as_str().map(str::to_string);
            saved.cwd = text("cwd").or(saved.cwd);
            saved.provider = saved.provider.or_else(|| text("model_provider"));
            saved.model = text("model").or(saved.model);
            if line["type"] == "turn_context" {
                saved.effort = payload["effort"].clone();
            }
            if payload["type"] == "token_count" {
                saved.last = Tokens::read(&payload["info"]["last_token_usage"]);
                saved.total = Tokens::read(&payload["info"]["total_token_usage"]);
            }
        }
        saved
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_missing_total_is_input_plus_output_and_totals_add_up() {
        let turn = Tokens::read(
            &json!({ "input_tokens": 100, "cached_input_tokens": 60, "output_tokens": 20, "reasoning_output_tokens": 5 }),
        );
        let mut total = turn;
        total.add(turn);
        let usage = token_usage(turn, total);
        assert_eq!((&usage["last"]["totalTokens"], &usage["total"]["totalTokens"]), (&json!(120), &json!(240)));
        assert_eq!(Tokens::read(&total.rollout()), total);
    }

    #[test]
    fn deltas_grow_the_item_they_belong_to() {
        let mut reasoning = item("i", &json!({ "type": "reasoning" }), "/w", "t");
        append(&mut reasoning, "a ");
        assert_eq!(append(&mut reasoning, "b").unwrap().1["summaryIndex"], 0);
        assert_eq!(reasoning["summary"], json!(["a b"]));
        let mut command = item("i", &json!({ "type": "commandExecution", "command": "ls" }), "/w", "t");
        append(&mut command, "out");
        assert_eq!((&command["aggregatedOutput"], &command["cwd"]), (&json!("out"), &json!("/w")));
        assert!(append(&mut json!({ "type": "fileChange" }), "x").is_none());
    }
}
