//! The events of one Pi session as chat events, and our commands as its JSON lines. The parser is tolerant: an event it does
//! not know is counted ([`PiMapper::unknown_counts`]) and a missing field takes its empty value, nothing is fatal.
//!
//! Turn ids are left empty and every item gets a `local:` id (Pi's messages have none and some models repeat the ids of
//! their calls); the thread actor fills them in.

use std::collections::{BTreeMap, HashMap};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::{Value, json};
use unimux_core::usage::TokenCounts;

use crate::adapter::{Attachment, AttachmentKind, ChatError, UserInput};
use crate::aside::{compact_failed, compacted};
use crate::codex::patch;
use crate::content::{self, Content, DroppedLines, Finds, Found, Note, stem_of};
use crate::diff::unified_diff;
use crate::event::refuses_model;
use crate::event::{
    Activity, ChatItem, FailKind, FileChangeEntry, FileChangeKind, FileStats, ItemBody, MediaOrigin, ThreadEvent, TurnOrigin,
    TurnStatus, UsageEventSource,
};
use crate::footprint;
use crate::ids::{ItemId, TurnId};
use crate::media::read_picture;
use crate::typed::name_first;

/// Events that say nothing a chat event could show.
const IGNORED_EVENTS: &[&str] = &[
    // Matched to their commands by the session.
    "response",
    "extension_ui_request",
    "turn_start",
    "turn_end",
    // A run may go on after it (a retry, a compaction, queued messages): `agent_settled` is the end.
    "agent_end",
    "queue_update",
    "entry_appended",
    "session_info_changed",
    "thinking_level_changed",
];

/// How much of a command's output is kept, from its end.
const OUTPUT_TAIL: usize = 16 * 1024;
const INPUT_SUMMARY_CHARS: usize = 500;
const RESULT_SUMMARY_CHARS: usize = 2_000;
/// The largest file a write is compared with.
const OLD_FILE_MAX: u64 = 2 * 1024 * 1024;

/// A command of the RPC protocol.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PiCommand {
    Prompt(String),
    /// A message into the running turn.
    Steer(String),
    /// Takes back the messages that wait for the running turn; [`PiCommand::Abort`] alone would let them run.
    ClearQueue,
    Abort,
    GetState,
    /// `<provider>/<model id>`, as [`model_name`] writes it.
    SetModel(String),
    SetThinkingLevel(String),
    GetModels,
    /// Answered only once the conversation is a summary, or could not become one.
    Compact,
    GetSessionStats,
}

/// `cmd` as its JSON line, without the line end.
pub fn command(cmd: PiCommand) -> String {
    command_value(cmd).to_string()
}

pub(super) fn command_value(cmd: PiCommand) -> Value {
    match cmd {
        PiCommand::Prompt(message) => json!({ "type": "prompt", "message": message }),
        PiCommand::Steer(message) => json!({ "type": "steer", "message": message }),
        PiCommand::ClearQueue => json!({ "type": "clear_queue" }),
        PiCommand::Abort => json!({ "type": "abort" }),
        PiCommand::GetState => json!({ "type": "get_state" }),
        PiCommand::SetModel(model) => {
            let (provider, id) = model.split_once('/').unwrap_or(("", &model));
            json!({ "type": "set_model", "provider": provider, "modelId": id })
        }
        PiCommand::SetThinkingLevel(level) => json!({ "type": "set_thinking_level", "level": level }),
        PiCommand::GetModels => json!({ "type": "get_available_models" }),
        PiCommand::Compact => json!({ "type": "compact" }),
        PiCommand::GetSessionStats => json!({ "type": "get_session_stats" }),
    }
}

/// The notice about a summary by its result; Pi only estimates what is left.
pub(super) fn summary_told(result: &Value) -> ThreadEvent {
    compacted(result["tokensBefore"].as_u64(), result["estimatedTokensAfter"].as_u64())
}

/// The thinking levels a model takes, the lowest first. The highest are only for those that name them.
pub(super) fn thinking_levels(model: &Value) -> Vec<String> {
    if model["reasoning"] != true {
        return Vec::new();
    }
    let names = &model["thinkingLevelMap"];
    let takes = |(level, by_itself): &(&str, bool)| match names.get(level) {
        Some(name) => !name.is_null(),
        None => *by_itself,
    };
    let levels =
        [("off", true), ("minimal", true), ("low", true), ("medium", true), ("high", true), ("xhigh", false), ("max", false)];
    levels.into_iter().filter(takes).map(|(level, _)| level.to_string()).collect()
}

/// `<provider>/<id>` of a model object; `None` without a model (Pi names that one `unknown`).
pub(super) fn model_name(provider: &Value, id: &Value) -> Option<String> {
    match (provider.as_str()?, id.as_str()?) {
        ("" | "unknown", _) | (_, "") => None,
        (provider, id) => Some(format!("{provider}/{id}")),
    }
}

/// A user message for `prompt` or `steer`: its text with files as `@<path>` and its images.
pub(super) fn message_parts(input: &UserInput) -> Result<(String, Vec<Value>), ChatError> {
    let mut text = input.text.clone();
    let mut images = Vec::new();
    for attachment in &input.attachments {
        match attachment.kind {
            AttachmentKind::Path => {
                let space = if text.is_empty() { "" } else { " " };
                text.push_str(&format!("{space}@{}", attachment.path));
            }
            AttachmentKind::Image => images.push(image(attachment)?),
        }
    }
    Ok((text, images))
}

fn image(attachment: &Attachment) -> Result<Value, ChatError> {
    let picture = read_picture(attachment, Path::new(""))?;
    Ok(json!({ "type": "image", "data": picture.base64, "mimeType": picture.mime }))
}

/// The content of a file; `None` when it is longer than `max`.
fn read_up_to(path: &Path, max: u64) -> std::io::Result<Option<Vec<u8>>> {
    let mut bytes = Vec::new();
    std::fs::File::open(path)?.take(max + 1).read_to_end(&mut bytes)?;
    Ok((bytes.len() as u64 <= max).then_some(bytes))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum TextKind {
    Text,
    Thinking,
}

impl TextKind {
    fn body(self, text: String) -> ItemBody {
        match self {
            TextKind::Text => ItemBody::AgentMessage { text, media: Vec::new() },
            TextKind::Thinking => ItemBody::Reasoning { text },
        }
    }
}

/// A text or thinking block that is being written.
struct OpenText {
    /// Its place in the message.
    index: u64,
    kind: TextKind,
    started_at: i64,
    text: String,
}

/// A tool that runs.
struct OpenTool {
    call: String,
    name: String,
    /// The file it reads.
    reads: Option<String>,
    item: ChatItem,
}

/// How the last assistant message of a run ended.
#[derive(Default)]
enum LastMessage {
    #[default]
    Fine,
    Aborted,
    Failed(String),
}

/// Maps the events of one Pi process.
pub struct PiMapper {
    clock: fn() -> i64,
    cwd: PathBuf,
    /// A run goes on: from `agent_start` to `agent_settled`, over its retries.
    running: bool,
    /// From `compaction_start` to `compaction_end`.
    compacting: bool,
    /// The user asked for the next summary: the answer to that says how it went.
    pub(super) is_asked_to_compact: bool,
    /// Assistant messages so far; the ids of the items carry it.
    message: u64,
    /// Whether the message `message` is still being written.
    in_message: bool,
    texts: Vec<OpenText>,
    /// The blocks of the open message that are complete.
    done: Vec<u64>,
    tools: Vec<OpenTool>,
    /// What the write calls that have not started will change, by call id.
    writes: HashMap<String, FileChangeEntry>,
    last: LastMessage,
    finds: Finds,
    dropped: DroppedLines,
    unknown: BTreeMap<String, u64>,
}

impl PiMapper {
    /// The mapper of a session that works in `cwd`: relative paths of its tools start there.
    pub fn new(cwd: PathBuf) -> PiMapper {
        PiMapper {
            clock: unix_ms,
            cwd,
            running: false,
            compacting: false,
            is_asked_to_compact: false,
            message: 0,
            in_message: false,
            texts: Vec::new(),
            done: Vec::new(),
            tools: Vec::new(),
            writes: HashMap::new(),
            last: LastMessage::Fine,
            finds: Finds::default(),
            dropped: DroppedLines::default(),
            unknown: BTreeMap::new(),
        }
    }

    #[cfg(test)]
    fn at(self, clock: fn() -> i64) -> PiMapper {
        PiMapper { clock, ..self }
    }

    /// Whether Pi works on a turn.
    pub fn running(&self) -> bool {
        self.running
    }

    /// How often each unknown event, and a line that is no event, arrived.
    pub fn unknown_counts(&self) -> &BTreeMap<String, u64> {
        &self.unknown
    }

    /// The bytes of the texts, tools and writes that are not finished.
    pub fn buffered_bytes(&self) -> usize {
        let texts: usize = self.texts.iter().map(|t| t.text.capacity()).sum();
        let tools: usize = self.tools.iter().map(|t| t.call.capacity() + t.name.capacity() + footprint::item(&t.item)).sum();
        texts + tools + self.writes.iter().map(|(id, change)| id.capacity() + footprint::change(change)).sum::<usize>()
    }

    pub fn on_line(&mut self, line: &str) -> Vec<ThreadEvent> {
        if line.trim().is_empty() {
            return Vec::new();
        }
        match serde_json::from_str::<Value>(line) {
            Ok(event) if event["type"].is_string() => self.on_event(&event),
            _ => {
                self.count("invalid line".into());
                Vec::new()
            }
        }
    }

    /// How many lines the reader of stdout dropped for their length so far.
    pub(super) fn count_dropped(&mut self, lines: u64) {
        self.dropped.count(lines);
    }

    /// The pictures that go with `event`, one of those the last event of Pi gave.
    pub(super) fn take_found(&mut self, event: &ThreadEvent) -> Found {
        self.finds.take(event)
    }

    /// The events of one event of Pi. Their pictures wait in [`Self::take_found`].
    pub(super) fn on_event(&mut self, event: &Value) -> Vec<ThreadEvent> {
        match event["type"].as_str().unwrap_or("") {
            "agent_start" => self.run_started(),
            "agent_settled" => self.run_ended(&event["aborted"]),
            "message_start" if event["message"]["role"] == "assistant" => {
                let cut = self.close_texts();
                self.in_message = false;
                self.enter_message();
                cut
            }
            "message_update" => self.message_update(&event["assistantMessageEvent"]),
            "message_end" if event["message"]["role"] == "assistant" => self.message_ended(&event["message"]),
            // The user's messages, the system prompt and tool results: shown by the actor, by nobody and with their tools.
            "message_start" | "message_end" => Vec::new(),
            "tool_execution_start" => self.tool_started(event),
            "tool_execution_update" => self.tool_output(event),
            "tool_execution_end" => self.tool_ended(event),
            "auto_retry_start" | "summarization_retry_scheduled" => self.activity(self.retry(event)),
            // The turn goes on, or the conversation is made shorter once more.
            "auto_retry_end" | "summarization_retry_attempt_start" | "summarization_retry_finished" => {
                self.activity(if self.compacting { Activity::Compacting } else { Activity::None })
            }
            kind @ ("compaction_start" | "compaction_end") => {
                self.compacting = kind == "compaction_start";
                let activity = self.activity(if self.compacting { Activity::Compacting } else { Activity::None });
                activity.into_iter().chain(self.own_summary(event)).collect()
            }
            other => {
                if !IGNORED_EVENTS.contains(&other) {
                    self.count(other.to_string());
                }
                Vec::new()
            }
        }
    }

    fn count(&mut self, name: String) {
        *self.unknown.entry(name).or_default() += 1;
    }

    fn activity(&self, activity: Activity) -> Vec<ThreadEvent> {
        vec![ThreadEvent::Activity { activity }]
    }

    /// How a summary went that Pi made by itself.
    fn own_summary(&self, event: &Value) -> Option<ThreadEvent> {
        if self.compacting || self.is_asked_to_compact || event["aborted"] == true {
            return None;
        }
        match event["errorMessage"].as_str() {
            Some(why) => Some(compact_failed(why)),
            None => event["result"].is_object().then(|| summary_told(&event["result"])),
        }
    }

    fn retry(&self, event: &Value) -> Activity {
        let count = |key: &str| event[key].as_u64().and_then(|n| u32::try_from(n).ok());
        let delay = event["delayMs"].as_i64();
        Activity::Retry {
            attempt: count("attempt").unwrap_or(1),
            max: count("maxAttempts"),
            next_at: delay.and_then(|delay| (self.clock)().checked_add(delay)),
        }
    }

    fn run_started(&mut self) -> Vec<ThreadEvent> {
        // The error of the attempt before does not count any more.
        self.last = LastMessage::Fine;
        if std::mem::replace(&mut self.running, true) {
            return Vec::new();
        }
        // The actor has opened the turns it asked for and takes only one Pi started on its own from this event.
        vec![ThreadEvent::TurnStarted { turn_id: no_turn(), origin: TurnOrigin::Agent }]
    }

    fn run_ended(&mut self, aborted: &Value) -> Vec<ThreadEvent> {
        self.running = false;
        self.in_message = false;
        self.writes.clear();
        let mut events = self.close_texts();
        if self.dropped.turn_over() {
            for tool in &self.tools {
                self.finds.add(&tool.item.id, Note::NotReceived.into());
            }
        }
        let now = (self.clock)();
        events.extend(self.tools.drain(..).map(|tool| finish_tool(tool, &Value::Null, String::new(), true, now)));
        let status = match (aborted.as_bool(), std::mem::take(&mut self.last)) {
            (Some(true), _) | (_, LastMessage::Aborted) => TurnStatus::Interrupted,
            (_, LastMessage::Failed(message)) => failure(&message),
            _ => TurnStatus::Completed,
        };
        // 0: the actor measures the turn itself.
        events.push(ThreadEvent::TurnEnded { turn_id: no_turn(), status, duration_ms: 0 });
        events
    }

    /// Makes sure a message is open; a delta may arrive without the start of its message.
    fn enter_message(&mut self) {
        if !std::mem::replace(&mut self.in_message, true) {
            self.message += 1;
            self.done.clear();
        }
    }

    fn message_update(&mut self, event: &Value) -> Vec<ThreadEvent> {
        self.enter_message();
        let index = event["contentIndex"].as_u64().unwrap_or(0);
        match event["type"].as_str().unwrap_or("") {
            "text_delta" => self.text_delta(index, TextKind::Text, &event["delta"]),
            "thinking_delta" => self.text_delta(index, TextKind::Thinking, &event["delta"]),
            "text_end" => self.finish_text(index, TextKind::Text, &event["content"]),
            "thinking_end" => self.finish_text(index, TextKind::Thinking, &event["content"]),
            "toolcall_end" => {
                // Read before the tool runs: at its start we may already find the new content.
                let call = &event["toolCall"];
                if let (Some("write"), Some(id)) = (call["name"].as_str(), call["id"].as_str())
                    && let Some(change) = self.write_change(&call["arguments"])
                {
                    self.writes.insert(id.to_string(), change);
                }
                Vec::new()
            }
            "start" | "text_start" | "thinking_start" | "toolcall_start" | "toolcall_delta" | "done" | "error" => Vec::new(),
            other => {
                self.count(format!("message_update:{other}"));
                Vec::new()
            }
        }
    }

    fn text_delta(&mut self, index: u64, kind: TextKind, delta: &Value) -> Vec<ThreadEvent> {
        let Some(delta) = delta.as_str().filter(|d| !d.is_empty()) else { return Vec::new() };
        let item_id = self.block_id(index);
        let mut events = Vec::new();
        match self.texts.iter_mut().find(|t| t.index == index) {
            Some(open) => open.text.push_str(delta),
            None => {
                let started_at = (self.clock)();
                self.texts.push(OpenText { index, kind, started_at, text: delta.to_string() });
                // The thread shows the text of an item only when it knows its start.
                let (id, body) = (item_id.clone(), kind.body(String::new()));
                events.push(ThreadEvent::ItemStarted {
                    item: ChatItem { id, turn_id: no_turn(), started_at, ended_at: None, body },
                });
            }
        }
        let text = delta.to_string();
        events.push(match kind {
            TextKind::Text => ThreadEvent::TextDelta { item_id, text },
            TextKind::Thinking => ThreadEvent::ReasoningDelta { item_id, text },
        });
        events
    }

    fn block_id(&self, index: u64) -> ItemId {
        ItemId(format!("local:{}:{index}", self.message))
    }

    /// The finished block `index`; without a text of its own it keeps the streamed one, and an empty block is not shown.
    fn finish_text(&mut self, index: u64, kind: TextKind, text: &Value) -> Vec<ThreadEvent> {
        self.done.push(index);
        let now = (self.clock)();
        let open = self.texts.iter().position(|t| t.index == index).map(|at| self.texts.remove(at));
        let (started_at, streamed) = open.map_or((now, String::new()), |open| (open.started_at, open.text));
        let text = text.as_str().filter(|t| !t.is_empty()).map_or(streamed, str::to_string);
        if text.is_empty() {
            return Vec::new();
        }
        let (id, body) = (self.block_id(index), kind.body(text));
        vec![ThreadEvent::ItemCompleted { item: ChatItem { id, turn_id: no_turn(), started_at, ended_at: Some(now), body } }]
    }

    /// Completes the blocks that got no end with what was streamed.
    fn close_texts(&mut self) -> Vec<ThreadEvent> {
        let open: Vec<(u64, TextKind)> = self.texts.iter().map(|t| (t.index, t.kind)).collect();
        open.into_iter().flat_map(|(index, kind)| self.finish_text(index, kind, &Value::Null)).collect()
    }

    fn message_ended(&mut self, message: &Value) -> Vec<ThreadEvent> {
        self.enter_message();
        let mut events = Vec::new();
        for (index, block) in (0..).zip(message["content"].as_array().into_iter().flatten()) {
            if block["type"] == "image" {
                events.extend(self.shown_picture(index, block));
                continue;
            }
            let (kind, text) = match block["type"].as_str() {
                Some("text") => (TextKind::Text, &block["text"]),
                Some("thinking") => (TextKind::Thinking, &block["thinking"]),
                _ => continue,
            };
            if !self.done.contains(&index) {
                events.extend(self.finish_text(index, kind, text));
            }
        }
        events.extend(self.close_texts());
        self.in_message = false;
        self.last = match message["stopReason"].as_str() {
            Some("error") => LastMessage::Failed(message["errorMessage"].as_str().unwrap_or("The turn failed.").to_string()),
            Some("aborted") => LastMessage::Aborted,
            _ => LastMessage::Fine,
        };
        events.extend(usage(message));
        events
    }

    /// A picture in an answer: an item of its own.
    fn shown_picture(&mut self, index: u64, block: &Value) -> Option<ThreadEvent> {
        let found = content::read(block).found;
        if found.is_empty() {
            return None;
        }
        let (id, now) = (self.block_id(index), (self.clock)());
        self.finds.add(&id, found.called("image", MediaOrigin::Generated));
        let body = ItemBody::Media { items: Vec::new(), caption: None };
        Some(ThreadEvent::ItemCompleted { item: ChatItem { id, turn_id: no_turn(), started_at: now, ended_at: Some(now), body } })
    }

    fn tool_started(&mut self, event: &Value) -> Vec<ThreadEvent> {
        let Some(call) = event["toolCallId"].as_str() else { return Vec::new() };
        let name = event["toolName"].as_str().unwrap_or("").to_string();
        let args = &event["args"];
        let path = args["path"].as_str();
        let body = match (name.as_str(), args["command"].as_str(), path) {
            ("bash" | "powershell", Some(command), _) => ItemBody::Command {
                command: command.to_string(),
                cwd: self.cwd.to_string_lossy().into_owned(),
                exit_code: None,
                output_tail: String::new(),
                duration_ms: None,
                is_error: false,
                media: Vec::new(),
            },
            // The diff comes with the result.
            ("edit", _, Some(path)) => ItemBody::FileChange { changes: vec![change_without_diff(path, false)] },
            ("write", ..) => match self.writes.remove(call).or_else(|| self.write_change(args)) {
                Some(change) => ItemBody::FileChange { changes: vec![change] },
                None => tool_call(&name, args),
            },
            _ => tool_call(&name, args),
        };
        let id = ItemId(format!("local:{}:{call}", self.message));
        let item = ChatItem { id, turn_id: no_turn(), started_at: (self.clock)(), ended_at: None, body };
        self.tools.retain(|t| t.call != call);
        let reads = path.filter(|_| name == "read").map(str::to_string);
        self.tools.push(OpenTool { call: call.to_string(), name, reads, item: item.clone() });
        vec![ThreadEvent::ItemStarted { item }]
    }

    /// The output of a running command so far: every update has all of it.
    fn tool_output(&mut self, event: &Value) -> Vec<ThreadEvent> {
        let Some(open) = self.tools.iter_mut().find(|t| event["toolCallId"] == t.call.as_str()) else { return Vec::new() };
        let ItemBody::Command { output_tail, .. } = &mut open.item.body else { return Vec::new() };
        let output = tail(&content_of(&event["partialResult"]).text).to_string();
        if output.is_empty() || output == *output_tail {
            return Vec::new();
        }
        *output_tail = output.clone();
        vec![ThreadEvent::ItemDelta { item_id: open.item.id.clone(), output_tail: output }]
    }

    fn tool_ended(&mut self, event: &Value) -> Vec<ThreadEvent> {
        let Some(at) = self.tools.iter().position(|t| event["toolCallId"] == t.call.as_str()) else { return Vec::new() };
        let tool = self.tools.remove(at);
        let Content { text, found } = content_of(&event["result"]);
        let found = match &tool.reads {
            Some(path) => found.called(&stem_of(path), MediaOrigin::Viewed),
            None => found.called(&tool.name, MediaOrigin::ToolResult),
        };
        self.finds.add(&tool.item.id, found);
        let mut done = finish_tool(tool, &event["result"], text, event["isError"] == true, (self.clock)());
        if let (ThreadEvent::ItemCompleted { item }, Some(took)) = (&mut done, event["durationMs"].as_f64())
            && let ItemBody::Command { duration_ms, .. } = &mut item.body
        {
            *duration_ms = Some(took.max(0.0) as u64);
        }
        vec![done]
    }

    /// What a `write` call changes, compared with the file on disk; `None` when its arguments do not say.
    fn write_change(&self, args: &Value) -> Option<FileChangeEntry> {
        let (path, content) = (args["path"].as_str()?, args["content"].as_str()?);
        let old = match read_up_to(&self.cwd.join(path), OLD_FILE_MAX) {
            Ok(bytes) => bytes.and_then(|b| String::from_utf8(b).ok()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Some(unified_diff(path, "", content)),
            Err(_) => None,
        };
        Some(match old {
            Some(old) => FileChangeEntry { kind: FileChangeKind::Edit, ..unified_diff(path, &old, content) },
            // Too large, or no text.
            None => change_without_diff(path, true),
        })
    }
}

fn change_without_diff(path: &str, truncated: bool) -> FileChangeEntry {
    FileChangeEntry {
        path: path.to_string(),
        kind: FileChangeKind::Edit,
        old_path: None,
        unified_diff: String::new(),
        stats: FileStats::default(),
        truncated,
    }
}

fn tool_call(name: &str, args: &Value) -> ItemBody {
    let input = if args.is_null() { String::new() } else { args.to_string() };
    let input_summary = shorten(&name_first(name, &input), INPUT_SUMMARY_CHARS);
    ItemBody::ToolCall {
        server: None,
        name: name.to_string(),
        input_summary,
        result_summary: None,
        is_error: false,
        action: None,
        media: Vec::new(),
    }
}

/// `tool` with its result, whose text is `result_text`; `null` for one that got none.
fn finish_tool(tool: OpenTool, result: &Value, result_text: String, is_error: bool, now: i64) -> ThreadEvent {
    let OpenTool { name, mut item, .. } = tool;
    let summary = (!result_text.is_empty()).then(|| shorten(&result_text, RESULT_SUMMARY_CHARS));
    item.ended_at = Some(now.max(item.started_at));
    item.body = match item.body {
        ItemBody::Command { command, cwd, output_tail, .. } => {
            // Without it the command did not end by itself, which the text then tells.
            let ended = &result["structuredContent"];
            let output = ended["output"].as_str().unwrap_or(&result_text);
            ItemBody::Command {
                command,
                cwd,
                exit_code: ended["exit_code"].as_i64().and_then(|code| i32::try_from(code).ok()),
                output_tail: if result.is_null() { output_tail } else { tail(output).to_string() },
                duration_ms: u64::try_from(now - item.started_at).ok(),
                is_error,
                media: Vec::new(),
            }
        }
        // Nothing was written: the card becomes the failed call.
        ItemBody::FileChange { changes } if is_error => ItemBody::ToolCall {
            server: None,
            name,
            input_summary: changes.into_iter().map(|c| c.path).collect::<Vec<_>>().join(", "),
            result_summary: summary,
            is_error,
            action: None,
            media: Vec::new(),
        },
        ItemBody::FileChange { changes } => {
            // Pi's own headers have the path without `a/` and `b/`.
            let hunks = result["details"]["patch"].as_str().and_then(|p| p.find("@@ ").map(|at| &p[at..]));
            let changes = changes.into_iter().map(|change| match hunks {
                Some(hunks) => {
                    let (unified_diff, stats, truncated) = patch::from_hunks(&change.path, None, hunks);
                    FileChangeEntry { unified_diff, stats, truncated, ..change }
                }
                None => change,
            });
            ItemBody::FileChange { changes: changes.collect() }
        }
        ItemBody::ToolCall { server, name, input_summary, .. } => {
            ItemBody::ToolCall { server, name, input_summary, result_summary: summary, is_error, action: None, media: Vec::new() }
        }
        other => other,
    };
    ThreadEvent::ItemCompleted { item }
}

/// The usage of one assistant message; `None` for one that used nothing (a refused request).
fn usage(message: &Value) -> Option<ThreadEvent> {
    let usage = &message["usage"];
    let count = |key: &str| usage[key].as_u64().unwrap_or(0);
    // `cacheWrite` holds the 1 h part, `output` the reasoning.
    let long = count("cacheWrite1h").min(count("cacheWrite"));
    let counts = [count("input"), count("cacheRead"), count("cacheWrite"), count("output")];
    if counts.iter().all(|n| *n == 0) {
        return None;
    }
    let tokens = TokenCounts {
        input_uncached: Some(counts[0]),
        input_cached: Some(counts[1]),
        cache_write_5m: Some(counts[2] - long),
        cache_write_1h: Some(long),
        output: Some(counts[3]),
        reasoning: Some(count("reasoning")),
    };
    Some(ThreadEvent::Usage {
        turn_id: no_turn(),
        model: model_name(&message["provider"], &message["model"]).unwrap_or_default(),
        tokens,
        // 0 is a model without a price.
        reported_cost_usd: usage["cost"]["total"].as_f64().filter(|cost| *cost > 0.0),
        source: UsageEventSource::ProviderEvent,
        cost_usd: None,
        cost_source: None,
    })
}

/// The end of a turn that failed with `message`: the text of a refused prompt or of a failed request to the model.
pub(super) fn failure(message: &str) -> TurnStatus {
    let kind = fail_kind(message);
    let model_refused = kind == FailKind::Provider && refuses_model(message);
    TurnStatus::Failed { kind, message: message.to_string(), model_refused }
}

fn fail_kind(message: &str) -> FailKind {
    let text = message.to_ascii_lowercase();
    // The texts of Pi itself for a provider without a usable sign-in.
    const SIGNED_OUT: [&str; 5] = [
        "no api key found for",
        "no api key for provider",
        "no model selected",
        "no models available",
        "authentication failed for",
    ];
    match http_status(message) {
        Some(401) => FailKind::Auth,
        Some(429) => FailKind::Limit,
        _ if SIGNED_OUT.iter().any(|t| text.starts_with(t)) => FailKind::Auth,
        _ if text.contains("usage limit") => FailKind::Limit,
        _ => FailKind::Provider,
    }
}

/// The HTTP status an error message begins with. Every provider of Pi writes its own: `401: <answer>`, `401 <answer>` or
/// `<API> error (401): <answer>`.
fn http_status(message: &str) -> Option<u16> {
    let parse = |text: &str| text.parse::<u16>().ok().filter(|status| (100..600).contains(status));
    let leading = message.split(|c: char| c == ':' || c.is_whitespace()).next().and_then(parse);
    leading.or_else(|| {
        let (api, rest) = message.split_once(" error (")?;
        let (status, _) = rest.split_once("):")?;
        // Further on it is a part of the answer.
        if api.contains([':', '\n']) { None } else { parse(status) }
    })
}

/// What a tool answered with.
fn content_of(result: &Value) -> Content {
    content::read(&result["content"])
}

/// The last `OUTPUT_TAIL` bytes of a command's output.
fn tail(output: &str) -> &str {
    &output[output.ceil_char_boundary(output.len().saturating_sub(OUTPUT_TAIL))..]
}

fn shorten(text: &str, chars: usize) -> String {
    match text.char_indices().nth(chars) {
        Some((end, _)) => format!("{}...", &text[..end]),
        None => text.to_string(),
    }
}

fn unix_ms() -> i64 {
    let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default();
    i64::try_from(now.as_millis()).unwrap_or(i64::MAX)
}

/// The turn id the actor fills in.
fn no_turn() -> TurnId {
    TurnId(String::new())
}

#[cfg(test)]
#[path = "map_tests.rs"]
mod tests;
