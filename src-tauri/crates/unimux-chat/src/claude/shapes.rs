//! Every name of Claude's stream-json the app reads, in one place: a recording of a signed-in session corrects them here and
//! nowhere else. Where they come from: `unimux-fakeagents/src/claude.rs` (CAPTURED, DOCUMENTED or ASSUMED per shape, CLI
//! 2.1.354) and the public Agent SDK types 0.3.354.
//!
//! Nothing here fails: a missing or odd field reads as absent, a frame without what it is for as [`Frame::Unknown`].
use serde_json::Value;
use unimux_core::time::now_ms;
use unimux_core::usage::TokenCounts;

use super::map::{ModelTotals, UsageTotals};
use crate::content::{self, Content, Found};
use crate::diff::Hunk;
use crate::event::{Activity, LimitWindow, PlanStep, PlanStepStatus, WebSearchResult};

/// Frame types without anything for the chat.
const QUIET_TYPES: &[&str] = &[
    "active_goal",
    "auth_status",
    "control_cancel_request",
    "control_request",
    "conversation_reset",
    "keep_alive",
    "prompt_suggestion",
    "tool_progress",
    "tool_use_summary",
];

/// `system` subtypes without anything for the chat.
const QUIET_SYSTEM: &[&str] = &[
    "background_tasks_changed",
    "commands_changed",
    "control_request_progress",
    "elicitation_complete",
    "files_persisted",
    "hook_progress",
    "hook_response",
    "hook_started",
    "informational",
    "local_command_output",
    "memory_recall",
    "mirror_error",
    "model_refusal_fallback",
    "model_refusal_no_fallback",
    "notification",
    "permission_denied",
    "plugin_install",
    "session_state_changed",
    "session_writes_lost",
    "task_progress",
    "task_started",
    "task_updated",
    "thinking_tokens",
    "worker_shutting_down",
];

/// One line of stdout.
pub(super) enum Frame<'a> {
    /// The start of a turn (of every turn, not only the first).
    Init {
        session_id: &'a str,
        model: Option<&'a str>,
        cwd: Option<&'a str>,
    },
    /// A background task ended.
    TaskEnded {
        tool_use_id: &'a str,
        failed: bool,
    },
    /// A streaming event of the main session.
    Stream(StreamEvent<'a>),
    Assistant(Assistant<'a>),
    ToolResults(Vec<ToolResult<'a>>),
    /// What the CLI does besides its messages.
    Activity(Activity),
    /// The conversation is a summary from here on: the tokens before and after, as far as the CLI says.
    Compacted {
        before: Option<u64>,
        after: Option<u64>,
    },
    CompactFailed(&'a str),
    RateLimit(&'a Value),
    Result(&'a Value),
    /// The answer to a stop: the messages the CLI took out of its queue, by their ids. None from a CLI that keeps them.
    Stopped(Option<Vec<&'a str>>),
    /// Known, and nothing for the chat.
    Quiet,
    Unknown(String),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum TextKind {
    Text,
    Thinking,
}

pub(super) enum StreamEvent<'a> {
    MessageStart { id: Option<&'a str> },
    BlockStart { index: u64, kind: Option<TextKind> },
    Delta { index: u64, kind: TextKind, text: &'a str },
}

pub(super) struct Assistant<'a> {
    pub message_id: Option<&'a str>,
    pub blocks: Vec<Block<'a>>,
    /// The call of the subagent it comes from inside of.
    pub parent: Option<&'a str>,
    /// The kind of a failed API request; the message is then the CLI's own error text.
    pub error: Option<&'a str>,
    /// The tokens the model read for it: everything it knows of the conversation. `None` for a text of the CLI itself.
    pub read: Option<u64>,
}

pub(super) enum Block<'a> {
    Text { kind: TextKind, text: &'a str },
    ToolUse { id: &'a str, name: &'a str, input: &'a Value },
    Quiet,
    Unknown(&'a str),
}

pub(super) struct ToolResult<'a> {
    pub id: &'a str,
    /// What the model reads.
    pub content: String,
    pub found: Found,
    pub is_error: bool,
    /// The tool's own output object, `null` when the CLI sent none.
    pub output: &'a Value,
}

impl ToolResult<'_> {
    /// Nothing came for the call `id`.
    pub fn none(id: &str) -> ToolResult<'_> {
        ToolResult { id, content: String::new(), found: Found::default(), is_error: false, output: &Value::Null }
    }
}

fn text<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v[key].as_str().filter(|s| !s.is_empty())
}

fn items(v: &Value) -> &[Value] {
    v.as_array().map_or(&[], Vec::as_slice)
}

fn number(v: &Value) -> Option<u64> {
    v.as_u64().or_else(|| v.as_f64().filter(|n| *n >= 0.0).map(|n| n as u64))
}

/// The time `delay` milliseconds from now.
fn in_ms(delay: u64) -> Option<i64> {
    now_ms().checked_add(i64::try_from(delay).ok()?)
}

pub(super) fn frame<'a>(v: &'a Value) -> Frame<'a> {
    let Some(kind) = text(v, "type") else { return Frame::Unknown("no-type".into()) };
    let parent = v["parent_tool_use_id"].as_str();
    match kind {
        "system" => system(v),
        "stream_event" if parent.is_some() => Frame::Quiet,
        "stream_event" => stream(&v["event"]),
        "assistant" => {
            let message = &v["message"];
            let blocks = match &message["content"] {
                Value::String(text) => vec![Block::Text { kind: TextKind::Text, text }],
                content => items(content).iter().map(block).collect(),
            };
            let usage = &message["usage"];
            let read = ["input_tokens", "cache_creation_input_tokens", "cache_read_input_tokens"];
            let read = Some(read.iter().filter_map(|key| number(&usage[key])).sum()).filter(|n| *n > 0);
            Frame::Assistant(Assistant { message_id: text(message, "id"), blocks, parent, error: text(v, "error"), read })
        }
        // A message with anything but tool results is a prompt.
        "user" => {
            let results: Vec<&Value> = items(&v["message"]["content"])
                .iter()
                .filter(|b| b["type"] == "tool_result" && b["tool_use_id"].is_string())
                .collect();
            // The frame has room for one output, so it says nothing about several results.
            let output = if results.len() == 1 { &v["tool_use_result"] } else { &Value::Null };
            let read = |b: &'a Value| {
                let Content { text, mut found } = content::read(&b["content"]);
                // The output of a command and a picture that was read have it a second time: only when it is not in the content.
                if found.is_empty() && output["isImage"] == true {
                    found = output["stdout"].as_str().and_then(content::read_data_address).unwrap_or_default();
                }
                ToolResult {
                    id: b["tool_use_id"].as_str().unwrap_or_default(),
                    content: text,
                    found,
                    is_error: b["is_error"] == true,
                    output,
                }
            };
            Frame::ToolResults(results.into_iter().map(read).collect())
        }
        "rate_limit_event" => Frame::RateLimit(&v["rate_limit_info"]),
        "result" => Frame::Result(v),
        "control_response" => {
            let cancelled = v["response"]["response"]["cancelled"].as_array();
            Frame::Stopped(cancelled.map(|ids| ids.iter().filter_map(Value::as_str).collect()))
        }
        quiet if QUIET_TYPES.contains(&quiet) => Frame::Quiet,
        other => Frame::Unknown(other.to_string()),
    }
}

fn system(v: &Value) -> Frame<'_> {
    let subtype = v["subtype"].as_str().unwrap_or_default();
    match (subtype, text(v, "session_id"), text(v, "tool_use_id")) {
        ("init", Some(session_id), _) => Frame::Init { session_id, model: text(v, "model"), cwd: text(v, "cwd") },
        ("task_notification", _, Some(tool_use_id)) => Frame::TaskEnded { tool_use_id, failed: v["status"] != "completed" },
        ("task_notification", ..) => Frame::Quiet,
        ("api_retry", ..) => {
            let count = |key: &str| number(&v[key]).and_then(|n| u32::try_from(n).ok());
            Frame::Activity(Activity::Retry {
                attempt: count("attempt").unwrap_or(1),
                max: count("max_retries"),
                next_at: number(&v["retry_delay_ms"]).and_then(in_ms),
            })
        }
        // `requesting` and `null` say that the CLI goes on.
        ("status", ..) if v["status"] == "compacting" => Frame::Activity(Activity::Compacting),
        ("status", ..) if v["compact_result"] == "failed" || text(v, "compact_error").is_some() => {
            Frame::CompactFailed(text(v, "compact_error").unwrap_or_default())
        }
        ("status", ..) => Frame::Activity(Activity::None),
        ("compact_boundary", ..) => {
            let told = |key: &str| number(&v["compact_metadata"][key]);
            Frame::Compacted { before: told("pre_tokens"), after: told("post_tokens") }
        }
        (quiet, ..) if QUIET_SYSTEM.contains(&quiet) => Frame::Quiet,
        (other, ..) => Frame::Unknown(format!("system/{other}")),
    }
}

fn stream(event: &Value) -> Frame<'_> {
    let index = number(&event["index"]).unwrap_or(0);
    let text_kind = |kind: &Value| match kind.as_str() {
        Some("text" | "text_delta") => Some(TextKind::Text),
        Some("thinking" | "thinking_delta") => Some(TextKind::Thinking),
        _ => None,
    };
    match event["type"].as_str().unwrap_or_default() {
        "message_start" => Frame::Stream(StreamEvent::MessageStart { id: text(&event["message"], "id") }),
        "content_block_start" => {
            Frame::Stream(StreamEvent::BlockStart { index, kind: text_kind(&event["content_block"]["type"]) })
        }
        "content_block_delta" => {
            let delta = &event["delta"];
            let text = text(delta, "text").or(text(delta, "thinking"));
            match (text_kind(&delta["type"]), text) {
                (Some(kind), Some(text)) => Frame::Stream(StreamEvent::Delta { index, kind, text }),
                // Tool input, signatures and citations: the finished block has them.
                _ => Frame::Quiet,
            }
        }
        "content_block_stop" | "message_delta" | "message_stop" | "ping" | "error" => Frame::Quiet,
        other => Frame::Unknown(format!("stream_event/{other}")),
    }
}

fn block(b: &Value) -> Block<'_> {
    match b["type"].as_str().unwrap_or_default() {
        "text" => Block::Text { kind: TextKind::Text, text: b["text"].as_str().unwrap_or_default() },
        "thinking" => Block::Text { kind: TextKind::Thinking, text: b["thinking"].as_str().unwrap_or_default() },
        "redacted_thinking" => Block::Quiet,
        kind @ "tool_use" => match (text(b, "id"), text(b, "name")) {
            (Some(id), Some(name)) => Block::ToolUse { id, name, input: &b["input"] },
            _ => Block::Unknown(kind),
        },
        other => Block::Unknown(other),
    }
}

/// What a tool call does, read from its name and input. An input without what the card needs reads as `Other`.
pub(super) enum Tool<'a> {
    Command { command: &'a str },
    Edit { path: &'a str, edits: Vec<Edit<'a>> },
    Write { path: &'a str, content: &'a str },
    Subagent { name: &'a str, description: &'a str },
    Todos(Vec<PlanStep>),
    Web { query: &'a str },
    Mcp { server: &'a str, tool: &'a str },
    Other,
}

pub(super) struct Edit<'a> {
    pub old: &'a str,
    pub new: &'a str,
    pub all: bool,
}

pub(super) fn tool<'a>(name: &'a str, input: &'a Value) -> Tool<'a> {
    let path = text(input, "file_path");
    let edit = |v: &'a Value| {
        Some(Edit { old: v["old_string"].as_str()?, new: v["new_string"].as_str()?, all: v["replace_all"] == true })
    };
    let read = match name {
        // `PowerShell`: on Windows.
        "Bash" | "PowerShell" => text(input, "command").map(|command| Tool::Command { command }),
        "Edit" => path.zip(edit(input)).map(|(path, e)| Tool::Edit { path, edits: vec![e] }),
        "MultiEdit" => path
            // All of them or none: a change that cannot be read must not vanish from what the user sees.
            .and_then(|path| Some(Tool::Edit { path, edits: items(&input["edits"]).iter().map(edit).collect::<Option<_>>()? }))
            .filter(|t| !matches!(t, Tool::Edit { edits, .. } if edits.is_empty())),
        "Write" => path.zip(input["content"].as_str()).map(|(path, content)| Tool::Write { path, content }),
        // `Task` before 2.1.63 and in the tools list of `init`, `Agent` in calls since.
        "Task" | "Agent" => Some(Tool::Subagent {
            name: text(input, "subagent_type").unwrap_or("general-purpose"),
            description: input["description"].as_str().unwrap_or_default(),
        }),
        "TodoWrite" => input["todos"].as_array().map(|todos| Tool::Todos(todos.iter().filter_map(step).collect())),
        "WebSearch" => text(input, "query").map(|query| Tool::Web { query }),
        "WebFetch" => text(input, "url").map(|query| Tool::Web { query }),
        _ => name.strip_prefix("mcp__").and_then(|n| n.split_once("__")).map(|(server, tool)| Tool::Mcp { server, tool }),
    };
    read.unwrap_or(Tool::Other)
}

fn step_status(status: Option<&str>) -> PlanStepStatus {
    match status {
        Some("in_progress") => PlanStepStatus::InProgress,
        Some("completed") => PlanStepStatus::Done,
        _ => PlanStepStatus::Pending,
    }
}

fn step(todo: &Value) -> Option<PlanStep> {
    Some(PlanStep { text: text(todo, "content")?.to_string(), status: step_status(todo["status"].as_str()) })
}

/// The file a call only reads.
pub(super) fn read_file<'a>(name: &str, input: &'a Value) -> Option<&'a str> {
    text(input, "file_path").filter(|_| name == "Read")
}

/// What a call of the task tools, which newer versions have instead of `TodoWrite`, does to the task list. ASSUMED from the
/// public types: `TaskCreate { subject }`, `TaskUpdate { taskId, subject?, status? }` with the status `deleted`.
pub(super) enum TaskChange {
    /// The id of the new task comes with the result.
    Add {
        text: String,
    },
    Set {
        id: String,
        text: Option<String>,
        status: Option<PlanStepStatus>,
    },
    Remove {
        id: String,
    },
}

pub(super) fn task_change(name: &str, input: &Value) -> Option<TaskChange> {
    let subject = text(input, "subject").map(str::to_string);
    match name {
        "TaskCreate" => Some(TaskChange::Add { text: subject? }),
        "TaskUpdate" => {
            let id = text(input, "taskId")?.to_string();
            Some(match input["status"].as_str() {
                Some("deleted") => TaskChange::Remove { id },
                status => TaskChange::Set { id, text: subject, status: status.map(|s| step_status(Some(s))) },
            })
        }
        _ => None,
    }
}

/// The id of the task a `TaskCreate` made.
pub(super) fn created_task<'a>(result: &'a ToolResult) -> Option<&'a str> {
    text(&result.output["task"], "id").or_else(|| {
        let id = result.content.split_once("Task #")?.1.split(|c: char| !c.is_ascii_alphanumeric()).next()?;
        Some(id).filter(|id| !id.is_empty())
    })
}

/// How a command ended: its exit code when the CLI names one, and its output.
pub(super) fn command_end(result: &ToolResult) -> (Option<i32>, String) {
    let output = result.output;
    if result.is_error {
        // "Exit code 1\n<output>"; without a code the command did not run (a denied call, a timeout).
        let coded = result.content.strip_prefix("Exit code ").and_then(|rest| {
            let (code, out) = rest.split_once('\n').unwrap_or((rest, ""));
            Some((code.trim().parse().ok()?, out.to_string()))
        });
        return coded.map_or_else(|| (None, result.content.clone()), |(code, out)| (Some(code), out));
    }
    // Still running, cut, or an exit code with a meaning of its own ("no matches"), which the CLI does not name.
    let open =
        output["interrupted"] == true || output["backgroundTaskId"].is_string() || output["returnCodeInterpretation"].is_string();
    let streams = match output["isImage"] == true {
        true if result.found.is_empty() => vec!["[image]"],
        // The output is the picture.
        true => Vec::new(),
        false => ["stdout", "stderr"].into_iter().filter_map(|key| text(output, key)).collect::<Vec<_>>(),
    };
    let text = if streams.is_empty() { result.content.clone() } else { streams.join("\n") };
    ((!open).then_some(0), text)
}

/// What a file tool wrote, when its output says so.
pub(super) enum FileOutput<'a> {
    Created { content: &'a str },
    Patched(Vec<Hunk<'a>>),
}

pub(super) fn file_output(output: &Value) -> Option<FileOutput<'_>> {
    let n = |h: &Value, key: &str| number(&h[key]).unwrap_or(0);
    let hunks: Vec<Hunk> = items(&output["structuredPatch"])
        .iter()
        .map(|h| Hunk {
            old_start: n(h, "oldStart"),
            old_lines: n(h, "oldLines"),
            new_start: n(h, "newStart"),
            new_lines: n(h, "newLines"),
            lines: items(&h["lines"]).iter().filter_map(Value::as_str).collect(),
        })
        .collect();
    if !hunks.is_empty() {
        return Some(FileOutput::Patched(hunks));
    }
    let created = output["type"] == "create";
    output["content"].as_str().filter(|_| created).map(|content| FileOutput::Created { content })
}

/// The links of a web search, or the page of a fetch.
pub(super) fn web_links(output: &Value) -> Option<Vec<WebSearchResult>> {
    if let Some(url) = text(output, "url") {
        return Some(vec![WebSearchResult { title: url.to_string(), url: url.to_string() }]);
    }
    let link = |v: &Value| {
        let url = text(v, "url")?;
        Some(WebSearchResult { title: text(v, "title").unwrap_or(url).to_string(), url: url.to_string() })
    };
    let results = output["results"].as_array()?;
    Some(results.iter().flat_map(|r| items(&r["content"])).filter_map(link).collect())
}

/// The subagent goes on after its call returned.
pub(super) fn runs_in_background(output: &Value) -> bool {
    matches!(output["status"].as_str(), Some("async_launched" | "remote_launched"))
}

/// The window of a rate limit event: `None` for a limit without a window of ours, or without any sign of its use.
pub(super) fn limit_window(info: &Value) -> Option<LimitWindow> {
    let kind = match info["rateLimitType"].as_str()? {
        "five_hour" => "5h",
        "seven_day" => "7d",
        "seven_day_opus" => "7d-opus",
        "seven_day_sonnet" => "7d-sonnet",
        _ => return None,
    };
    let used_percent = match info["utilization"].as_f64() {
        // ASSUMED a fraction of 1 (a little over 1 past the limit); a value no fraction reaches is a percentage.
        Some(used) if used > 1.5 => used,
        Some(used) => used * 100.0,
        None if info["status"] == "rejected" => 100.0,
        None => return None,
    };
    let resets_at = number(&info["resetsAt"]).and_then(|s| i64::try_from(s).ok()).unwrap_or(0);
    Some(LimitWindow { kind: kind.into(), used_percent: used_percent.clamp(0.0, 100.0), resets_at, label: None })
}

/// The end of a turn.
pub(super) struct TurnResult<'a> {
    pub subtype: &'a str,
    pub is_error: bool,
    /// Why the turn ended (`completed`, `aborted_streaming`, `api_error`, ...); older versions send none.
    pub reason: Option<&'a str>,
    /// The process could not start.
    pub startup_failure: bool,
    /// The final text, or the error texts.
    pub text: String,
    pub duration_ms: u64,
    /// Messages that still wait in the CLI: it starts their turn on its own.
    pub queued: u64,
}

pub(super) fn turn_result(v: &Value) -> TurnResult<'_> {
    let errors = items(&v["errors"]).iter().filter_map(Value::as_str);
    let errors: Vec<&str> = errors.filter(|e| !e.is_empty() && !e.starts_with(DIAGNOSTIC)).collect();
    TurnResult {
        subtype: v["subtype"].as_str().unwrap_or_default(),
        is_error: v["is_error"] == true,
        reason: text(v, "terminal_reason"),
        startup_failure: v["startup_failure_reason"].is_string(),
        text: text(v, "result").map_or_else(|| errors.join("\n"), str::to_string),
        duration_ms: number(&v["duration_ms"]).unwrap_or(0),
        queued: number(&v["queued_turn_count"]).unwrap_or(0),
    }
}

/// ASSUMED: the start of a note for the CLI's makers that comes in the error list of an interrupted turn.
const DIAGNOSTIC: &str = "[ede_diagnostic]";

/// The per-model totals of a `result`, or of the `cost-state` line a session file ends with.
pub(super) fn totals(model_usage: &Value) -> UsageTotals {
    let entry = |m: &Value| {
        let n = |key: &str| number(&m[key]);
        let written = n("cacheCreationInputTokens");
        let hour = n("cacheCreationEphemeral1hInputTokens");
        ModelTotals {
            tokens: TokenCounts {
                input_uncached: n("inputTokens"),
                input_cached: n("cacheReadInputTokens"),
                cache_write_5m: short_writes(written, hour, n("cacheCreationEphemeral5mInputTokens")),
                cache_write_1h: hour,
                output: n("outputTokens"),
                // Thinking tokens are part of the output count.
                reasoning: None,
            },
            cost_usd: m["costUSD"].as_f64(),
        }
    };
    model_usage.as_object().into_iter().flatten().map(|(model, m)| (model.clone(), entry(m))).collect()
}

/// The turn's own `usage` of a `result`: the main loop only, so it counts only when the totals per model are missing.
pub(super) fn own_usage(result: &Value) -> ModelTotals {
    let usage = &result["usage"];
    let n = |key: &str| number(&usage[key]);
    let by_life = &usage["cache_creation"];
    let hour = number(&by_life["ephemeral_1h_input_tokens"]);
    let tokens = TokenCounts {
        input_uncached: n("input_tokens"),
        input_cached: n("cache_read_input_tokens"),
        cache_write_5m: short_writes(n("cache_creation_input_tokens"), hour, number(&by_life["ephemeral_5m_input_tokens"])),
        cache_write_1h: hour,
        output: n("output_tokens"),
        reasoning: None,
    };
    ModelTotals { tokens, cost_usd: None }
}

/// The cache writes at the 5 minute price: all but the 1 hour ones, because a write of an unknown lifetime costs that much.
fn short_writes(written: Option<u64>, hour: Option<u64>, short: Option<u64>) -> Option<u64> {
    written.map(|w| w.saturating_sub(hour.unwrap_or(0))).or(short)
}
