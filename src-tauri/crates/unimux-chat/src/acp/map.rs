//! `session/update` notifications and permission requests of ACP agents -> thread events (spec 5.5.6). Pure: no I/O, and
//! tolerant of missing and unknown fields. One mapper lives as long as one session of a thread.
use std::collections::BTreeMap;

use serde_json::{Map, Value, json};
use unimux_core::usage::TokenCounts;

use crate::aside::{compact_failed, compacted};
use crate::content::{self, Content, DroppedLines, Finds, Found, Note, stem_of};
use crate::diff::unified_diff;
use crate::event::{
    Activity, ApprovalKind, ApprovalOption, ApprovalRequest, ChatItem, ContextUse, FileChangeEntry, FileChangeKind, ItemBody,
    MediaOrigin, OptionKind, PlanStep, PlanStepStatus, ThreadEvent, ToolAction, UsageEventSource,
};
use crate::footprint;
use crate::ids::{ItemId, RequestId, TurnId};
use crate::typed::name_first;

/// The end of a command's output that is kept.
const OUTPUT_TAIL_CAP: usize = 16 * 1024;
/// The start of a tool call's result that is kept.
const RESULT_CAP: usize = 2 * 1024;
/// The start of a tool call's input that is kept.
const INPUT_CAP: usize = 512;

/// The bytes finished calls may hold until their turn ends; past that the oldest are given up.
const FINISHED_CAP: usize = 512 * 1024;

/// The message or the reasoning being streamed.
struct OpenText {
    id: String,
    reasoning: bool,
    /// The agent's `messageId`, when it sends one.
    message: Option<String>,
    text: String,
    /// A picture came after the text so far.
    has_gap: bool,
    started_at: i64,
}

impl OpenText {
    /// Whether a chunk of `message` belongs to it.
    fn goes_on_with(&self, reasoning: bool, message: Option<&str>) -> bool {
        let is_same = || message.is_none() || self.message.is_none() || self.message.as_deref() == message;
        self.reasoning == reasoning && is_same()
    }
}

/// The parts of a call's output that can be shown.
#[derive(Default)]
struct Output {
    head: String,
    tail: String,
}

impl Output {
    fn of(text: &str) -> Output {
        Output { head: head(text, RESULT_CAP), tail: tail(text, OUTPUT_TAIL_CAP) }
    }
}

/// A tool call of this turn, merged from its `tool_call` and `tool_call_update`s.
#[derive(Default)]
struct Call {
    title: String,
    kind: String,
    input: Value,
    /// From the call's `rawOutput`.
    exit_code: Option<i32>,
    raw_output: Output,
    output: Output,
    /// The pictures in the call's content, until its end takes them along.
    found: Found,
    paths: Vec<String>,
    /// The diffs the agent shows in the call's content.
    diffs: Vec<FileChangeEntry>,
    /// The content those diffs were made from, when one of them is cut.
    full: Option<Value>,
    /// What the call wrote through the client.
    written: Vec<FileChangeEntry>,
    failed: bool,
    /// It asked for a permission that was not given (yet).
    asked: bool,
    started_at: i64,
    ended_at: Option<i64>,
    /// The body last sent to the thread, while the call runs.
    shown: Option<ItemBody>,
    /// It finished and what it held was dropped ([`FINISHED_CAP`]): a later update cannot show it again.
    dropped: bool,
    /// The bytes of all this, counted when it changes: the calls stay until the turn ends.
    bytes: usize,
}

/// The last time the agent made the conversation shorter by itself (`compaction_update`).
#[derive(Default)]
struct Summary {
    id: String,
    /// What the conversation held as it began.
    before: Option<u64>,
    is_over: bool,
}

/// Turns an agent's session updates into thread events.
pub struct AcpMapper {
    now: fn() -> i64,
    model: String,
    text: Option<OpenText>,
    /// The tool calls of this turn by id, in order.
    calls: Vec<(String, Call)>,
    next_id: u64,
    plan_started_at: Option<i64>,
    /// The session's cost so far, as the agent last reported it.
    cost_usd: f64,
    /// How full the conversation is, as the agent said last.
    context: Option<ContextUse>,
    summary: Summary,
    finds: Finds,
    dropped: DroppedLines,
    counts: BTreeMap<String, u64>,
}

impl Default for AcpMapper {
    fn default() -> Self {
        AcpMapper::new()
    }
}

fn text_of(v: &Value) -> String {
    v.as_str().unwrap_or_default().to_string()
}

/// The first of `keys` in `v` that holds a non-empty string.
fn first_text<'a>(v: &'a Value, keys: &[&str]) -> Option<&'a str> {
    keys.iter().find_map(|k| v[k].as_str().filter(|s| !s.trim().is_empty()))
}

fn head(text: &str, cap: usize) -> String {
    let end = (0..=cap.min(text.len())).rev().find(|&i| text.is_char_boundary(i)).unwrap_or(0);
    text[..end].to_string()
}

fn tail(text: &str, cap: usize) -> String {
    let from = text.len().saturating_sub(cap);
    let start = (from..=text.len()).find(|&i| text.is_char_boundary(i)).unwrap_or(text.len());
    text[start..].to_string()
}

/// Whether two spellings name the same file (separators; case on Windows).
fn same_path(a: &str, b: &str) -> bool {
    let norm = |p: &str| p.replace('\\', "/");
    if cfg!(windows) { norm(a).eq_ignore_ascii_case(&norm(b)) } else { a == b }
}

fn is_file_kind(kind: &str) -> bool {
    matches!(kind, "edit" | "delete" | "move")
}

/// The command line of an `execute` call.
fn command_of(input: &Value, title: &str) -> String {
    let command = &input["command"];
    if let Some(parts) = command.as_array() {
        return parts.iter().filter_map(Value::as_str).collect::<Vec<_>>().join(" ");
    }
    command.as_str().or(input["cmd"].as_str()).filter(|c| !c.is_empty()).unwrap_or(title).to_string()
}

/// Whether [`command_of`] is what runs, letter by letter: not the title, and no list of words that cannot be told apart in it.
fn is_whole_command(input: &Value) -> bool {
    let is_word = |word: &Value| word.as_str().is_some_and(|word| !word.is_empty() && !word.contains(char::is_whitespace));
    match &input["command"] {
        Value::Array(words) => !words.is_empty() && words.iter().all(is_word),
        command => command.as_str().or(input["cmd"].as_str()).is_some_and(|command| !command.is_empty()),
    }
}

fn cwd_of(input: &Value) -> String {
    first_text(input, &["cwd", "workdir", "directory"]).unwrap_or_default().to_string()
}

/// The file changes in a call's content blocks.
fn diffs_of(content: &Value, kind: &str) -> Vec<FileChangeEntry> {
    let blocks = content.as_array().into_iter().flatten().filter(|b| b["type"] == "diff");
    blocks
        .filter_map(|b| {
            let mut entry = unified_diff(b["path"].as_str()?, b["oldText"].as_str().unwrap_or(""), b["newText"].as_str()?);
            entry.kind = match b["oldText"].as_str() {
                _ if kind == "delete" => FileChangeKind::Delete,
                None => FileChangeKind::Add,
                Some(_) => FileChangeKind::Edit,
            };
            Some(entry)
        })
        .collect()
}

/// The diffs of a call's content as the agent sent them, when one of `entries`, made from them, is cut.
fn full_diffs(content: &Value, entries: &[FileChangeEntry]) -> Option<Value> {
    let blocks = || content.as_array().into_iter().flatten().filter(|b| b["type"] == "diff");
    entries.iter().any(|entry| entry.truncated).then(|| blocks().cloned().collect())
}

/// The text and the pictures in a call's content blocks.
fn output_of(content: &Value) -> Content {
    let blocks = content.as_array().into_iter().flatten().filter(|b| b["type"] == "content");
    content::read_parts(blocks.map(|b| &b["content"]))
}

impl Call {
    /// Applies a `tool_call` or `tool_call_update` (the fields it names replace the old ones).
    fn merge(&mut self, update: &Value, now: i64) {
        if let Some(title) = update["title"].as_str() {
            self.title = title.to_string();
        }
        if let Some(kind) = update["kind"].as_str() {
            self.kind = kind.to_string();
        }
        if !update["rawInput"].is_null() {
            self.input = update["rawInput"].clone();
        }
        if !update["rawOutput"].is_null() {
            let raw = &update["rawOutput"];
            let code = raw["exitCode"].as_i64().or_else(|| raw["exit_code"].as_i64());
            self.exit_code = code.and_then(|c| i32::try_from(c).ok());
            let text = raw.as_str().or_else(|| first_text(raw, &["output", "stdout", "text"]));
            self.raw_output = Output::of(text.unwrap_or_default());
        }
        if let Some(locations) = update["locations"].as_array() {
            self.paths = locations.iter().filter_map(|l| l["path"].as_str().map(str::to_string)).collect();
        }
        if update["content"].is_array() {
            self.diffs = diffs_of(&update["content"], &self.kind);
            self.full = full_diffs(&update["content"], &self.diffs);
            let Content { text, found } = output_of(&update["content"]);
            self.output = Output::of(&text);
            self.found = found;
        }
        if let Some(status @ ("completed" | "failed")) = update["status"].as_str() {
            self.failed = status == "failed";
            self.ended_at = Some(now);
        }
    }

    /// What the call changed: the writes the client made, then the agent's own diffs of other files. The diff of a failed
    /// call was only a proposal.
    fn changes(&self) -> Vec<FileChangeEntry> {
        let mut changes = self.written.clone();
        if !self.failed {
            changes.extend(self.diffs.iter().filter(|d| !self.written.iter().any(|w| same_path(&w.path, &d.path))).cloned());
        }
        changes
    }

    fn output(&self) -> &Output {
        if self.output.tail.is_empty() { &self.raw_output } else { &self.output }
    }

    fn body(&self) -> ItemBody {
        match self.kind.as_str() {
            "execute" => ItemBody::Command {
                command: command_of(&self.input, &self.title),
                cwd: cwd_of(&self.input),
                exit_code: self.exit_code,
                output_tail: self.output().tail.clone(),
                duration_ms: self.ended_at.map(|end| u64::try_from(end - self.started_at).unwrap_or(0)),
                is_error: self.failed,
                media: Vec::new(),
            },
            "fetch" => ItemBody::WebSearch {
                query: first_text(&self.input, &["query", "url"]).unwrap_or(&self.title).to_string(),
                results: None,
            },
            kind => {
                let changes = if is_file_kind(kind) { self.changes() } else { Vec::new() };
                if !changes.is_empty() {
                    return ItemBody::FileChange { changes };
                }
                let input = match &self.input {
                    Value::Null => self.paths.join(", "),
                    Value::String(s) => s.clone(),
                    input => input.to_string(),
                };
                let output = &self.output().head;
                let name = if self.title.is_empty() { kind.to_string() } else { self.title.clone() };
                ItemBody::ToolCall {
                    server: None,
                    input_summary: head(&name_first(&name, &input), INPUT_CAP),
                    name,
                    result_summary: Some(output.clone()).filter(|o| !o.is_empty()),
                    is_error: self.failed,
                    action: Some(self.action()),
                    media: Vec::new(),
                }
            }
        }
    }

    /// The title of a call is a whole phrase: this says what kind of step it is.
    fn action(&self) -> ToolAction {
        let path = match &self.paths[..] {
            [] => first_text(&self.input, &["file_path", "filePath", "path", "absolute_path"]).map(str::to_string),
            [path] => Some(path.clone()),
            _ => None,
        };
        let kind = if self.kind.is_empty() { "other" } else { &self.kind };
        ToolAction { kind: kind.to_string(), path }
    }

    fn count_bytes(&self) -> usize {
        let outputs = [&self.output, &self.raw_output].into_iter().flat_map(|o| [&o.head, &o.tail]);
        let texts = [&self.title, &self.kind].into_iter().chain(outputs).chain(&self.paths).map(String::capacity);
        let json = footprint::serialized(&self.input) + self.full.as_ref().map_or(0, footprint::serialized);
        let changes = self.diffs.iter().chain(&self.written).map(footprint::change);
        let pictures = self.found.bytes();
        size_of::<Call>()
            + pictures
            + texts.sum::<usize>()
            + json
            + changes.sum::<usize>()
            + self.shown.as_ref().map_or(0, footprint::body)
    }

    /// The pictures of a call that ended: they are given once, and the thread keeps them with its item.
    fn take_found(&mut self) -> Found {
        if self.ended_at.is_none() {
            return Found::default();
        }
        let found = std::mem::take(&mut self.found);
        match (self.kind.as_str(), &self.paths[..]) {
            ("read", [path]) => found.called(&stem_of(path), MediaOrigin::Viewed),
            ("", _) if self.title.is_empty() => found.called("image", MediaOrigin::ToolResult),
            (kind, _) => found.called(if self.title.is_empty() { kind } else { &self.title }, MediaOrigin::ToolResult),
        }
    }

    /// The event that shows the call as it is now, if anything changed.
    fn show(&mut self, id: &str) -> Option<ThreadEvent> {
        let body = self.body();
        if self.shown.as_ref() == Some(&body) && self.ended_at.is_none() {
            return None;
        }
        let only_output = match (&self.shown, &body) {
            (Some(ItemBody::Command { command: a, cwd: b, .. }), ItemBody::Command { command, cwd, .. }) => {
                a == command && b == cwd
            }
            _ => false,
        };
        self.shown = self.ended_at.is_none().then(|| body.clone());
        let item_id = local(id);
        if let ItemBody::Command { output_tail, .. } = &body
            && only_output
            && self.ended_at.is_none()
        {
            return Some(ThreadEvent::ItemDelta { item_id, output_tail: output_tail.clone() });
        }
        let item = item(item_id, self.started_at, self.ended_at, body);
        Some(if self.ended_at.is_some() { ThreadEvent::ItemCompleted { item } } else { ThreadEvent::ItemStarted { item } })
    }
}

fn local(key: &str) -> ItemId {
    ItemId(format!("local:{key}"))
}

fn text_body(reasoning: bool, text: String) -> ItemBody {
    match reasoning {
        true => ItemBody::Reasoning { text },
        false => ItemBody::AgentMessage { text, media: Vec::new() },
    }
}

fn item(id: ItemId, started_at: i64, ended_at: Option<i64>, body: ItemBody) -> ChatItem {
    ChatItem { id, turn_id: TurnId(String::new()), started_at, ended_at, body }
}

impl AcpMapper {
    /// A mapper whose items carry no times (they are 0).
    pub fn new() -> AcpMapper {
        AcpMapper::with_clock(|| 0)
    }

    /// A mapper that stamps its items with `now` (ms).
    pub fn with_clock(now: fn() -> i64) -> AcpMapper {
        AcpMapper {
            now,
            model: String::new(),
            text: None,
            calls: Vec::new(),
            next_id: 0,
            plan_started_at: None,
            cost_usd: 0.0,
            context: None,
            summary: Summary::default(),
            finds: Finds::default(),
            dropped: DroppedLines::default(),
            counts: BTreeMap::new(),
        }
    }

    /// The model named in `usage` events.
    pub fn model(&self) -> &str {
        &self.model
    }

    pub fn set_model(&mut self, model: &str) {
        self.model = model.to_string();
    }

    /// What was received without becoming an event, by method or update kind.
    pub fn counts(&self) -> &BTreeMap<String, u64> {
        &self.counts
    }

    pub fn count(&mut self, what: &str) {
        *self.counts.entry(what.to_string()).or_default() += 1;
    }

    /// The bytes of the open text and of this turn's tool calls.
    pub fn buffered_bytes(&self) -> usize {
        self.text.as_ref().map_or(0, |t| t.text.capacity()) + self.calls.iter().map(|(_, c)| c.bytes).sum::<usize>()
    }

    /// How many lines of the agent were dropped for their length so far.
    pub(super) fn count_dropped(&mut self, lines: u64) {
        self.dropped.count(lines);
    }

    /// The pictures that go with `event`, one of those the last call of the mapper gave.
    pub(super) fn take_found(&mut self, event: &ThreadEvent) -> Found {
        self.finds.take(event)
    }

    /// The events of one agent message. Their pictures wait in [`Self::take_found`].
    pub fn on_notification(&mut self, method: &str, params: &Value) -> Vec<ThreadEvent> {
        if method != "session/update" {
            self.count(method);
            return Vec::new();
        }
        let update = &params["update"];
        match update["sessionUpdate"].as_str().unwrap_or("no-kind") {
            "agent_message_chunk" => self.on_text(update, false),
            "agent_thought_chunk" => self.on_text(update, true),
            "tool_call" | "tool_call_update" => self.on_tool(update),
            "plan" => self.on_plan(update),
            "usage_update" => self.on_usage(update),
            "compaction_update" => self.on_compaction(update),
            // `available_commands_update`, `current_mode_update`, the user's own message and whatever comes next.
            other => {
                self.count(other);
                Vec::new()
            }
        }
    }

    /// How full the conversation is, when the agent said it.
    pub fn context(&self) -> Option<ContextUse> {
        self.context
    }

    /// The agent may patch a summary that is over; how it went is told once.
    fn on_compaction(&mut self, update: &Value) -> Vec<ThreadEvent> {
        let id = update["compactionId"].as_str().unwrap_or_default();
        let used = self.context.map(|context| context.used);
        if self.summary.id != id {
            self.summary = Summary { id: id.to_string(), before: used, is_over: false };
        }
        let status = update["status"].as_str().unwrap_or_default();
        let Summary { before, is_over, .. } = &mut self.summary;
        if *is_over {
            return Vec::new();
        }
        *is_over = matches!(status, "completed" | "failed" | "cancelled");
        let quiet = ThreadEvent::Activity { activity: Activity::None };
        match status {
            "completed" => vec![quiet, compacted(*before, used.filter(|after| *before > Some(*after)))],
            "failed" => vec![quiet, compact_failed(update["error"].as_str().unwrap_or_default())],
            "cancelled" => vec![quiet],
            _ => vec![ThreadEvent::Activity { activity: Activity::Compacting }],
        }
    }

    /// One message of the history `session/load` replays: the thread has it already, only the session's cost so far and how
    /// full the conversation is count.
    pub fn on_replayed(&mut self, params: &Value) {
        if params["update"]["sessionUpdate"] == "usage_update" {
            self.on_usage(&params["update"]);
        }
    }

    fn new_id(&mut self, prefix: &str) -> String {
        self.next_id += 1;
        format!("{prefix}:{}", self.next_id)
    }

    fn on_text(&mut self, update: &Value, reasoning: bool) -> Vec<ThreadEvent> {
        let Some(text) = update["content"]["text"].as_str() else {
            let events = self.on_picture(update, reasoning);
            if events.is_empty() {
                self.count("content-without-text");
            }
            return events;
        };
        if text.is_empty() {
            return Vec::new();
        }
        let message = update["messageId"].as_str();
        let mut events: Vec<ThreadEvent> = self.close_other_text(reasoning, message).into_iter().collect();
        if self.text.is_none() {
            let (id, started_at) = (self.new_id("text"), (self.now)());
            // The thread shows the text of an item only when it knows its start.
            events
                .push(ThreadEvent::ItemStarted { item: item(local(&id), started_at, None, text_body(reasoning, String::new())) });
            let message = message.map(str::to_string);
            self.text = Some(OpenText { id, reasoning, message, text: String::new(), has_gap: false, started_at });
        }
        let open = self.text.as_mut().expect("opened above");
        let is_apart = open.text.is_empty() || open.text.ends_with('\n') || text.starts_with('\n');
        let gap = if std::mem::take(&mut open.has_gap) && !is_apart { "\n\n" } else { "" };
        let text = format!("{gap}{text}");
        open.text.push_str(&text);
        let item_id = local(&open.id);
        events.push(match reasoning {
            true => ThreadEvent::ReasoningDelta { item_id, text },
            false => ThreadEvent::TextDelta { item_id, text },
        });
        events
    }

    /// A picture in a message: an item of its own after that of the message, whose text goes on. Who asked for the answer gets
    /// the last message, so a picture must not cut it in two.
    fn on_picture(&mut self, update: &Value, reasoning: bool) -> Vec<ThreadEvent> {
        let found = content::read(&update["content"]).found;
        if found.is_empty() {
            return Vec::new();
        }
        let mut events: Vec<ThreadEvent> = self.close_other_text(reasoning, update["messageId"].as_str()).into_iter().collect();
        if let Some(open) = &mut self.text {
            open.has_gap = true;
        }
        let (id, now) = (local(&self.new_id("picture")), (self.now)());
        self.finds.add(&id, found.called("image", MediaOrigin::Generated));
        let body = ItemBody::Media { items: Vec::new(), caption: None };
        events.push(ThreadEvent::ItemCompleted { item: item(id, now, Some(now), body) });
        events
    }

    /// A prompt goes out: text that came after the answer to the one before is no part of what the agent writes now. The thread
    /// has it already and ends it with the turn it came after.
    pub fn begin_turn(&mut self) {
        self.text = None;
        self.dropped.turn_over();
    }

    /// Closes the open text unless a chunk of `message` goes on with it.
    fn close_other_text(&mut self, reasoning: bool, message: Option<&str>) -> Option<ThreadEvent> {
        let goes_on = self.text.as_ref().is_some_and(|open| open.goes_on_with(reasoning, message));
        if goes_on { None } else { self.close_text() }
    }

    fn close_text(&mut self) -> Option<ThreadEvent> {
        let open = self.text.take()?;
        let body = text_body(open.reasoning, open.text);
        Some(ThreadEvent::ItemCompleted { item: item(local(&open.id), open.started_at, Some((self.now)()), body) })
    }

    fn on_tool(&mut self, update: &Value) -> Vec<ThreadEvent> {
        let Some(id) = update["toolCallId"].as_str() else {
            self.count("tool-call-without-id");
            return Vec::new();
        };
        let now = (self.now)();
        let mut events = Vec::new();
        let index = match self.calls.iter().position(|(known, _)| known == id) {
            Some(index) => index,
            None => {
                events.extend(self.close_text());
                self.calls.push((id.to_string(), Call { started_at: now, ..Call::default() }));
                self.calls.len() - 1
            }
        };
        let (id, call) = &mut self.calls[index];
        if call.dropped {
            self.count("update-of-a-dropped-call");
            return events;
        }
        call.merge(update, now);
        events.extend(call.show(id));
        self.finds.add(&local(id), call.take_found());
        call.bytes = call.count_bytes();
        self.drop_finished();
        events
    }

    /// The thread has the finished calls already: they stay only for an update that comes late.
    fn drop_finished(&mut self) {
        let mut finished: Vec<&mut Call> =
            self.calls.iter_mut().map(|(_, call)| call).filter(|c| c.ended_at.is_some() && !c.dropped).collect();
        let mut held: usize = finished.iter().map(|c| c.bytes).sum();
        for call in &mut finished {
            if held <= FINISHED_CAP {
                return;
            }
            held -= call.bytes;
            **call = Call { started_at: call.started_at, ended_at: call.ended_at, dropped: true, ..Call::default() };
        }
    }

    fn on_plan(&mut self, update: &Value) -> Vec<ThreadEvent> {
        let entries = update["entries"].as_array().into_iter().flatten();
        let steps = entries
            .map(|e| PlanStep {
                text: text_of(&e["content"]),
                status: match e["status"].as_str() {
                    Some("in_progress") => PlanStepStatus::InProgress,
                    Some("completed") => PlanStepStatus::Done,
                    _ => PlanStepStatus::Pending,
                },
            })
            .collect();
        let now = (self.now)();
        let started_at = *self.plan_started_at.get_or_insert(now);
        vec![ThreadEvent::ItemCompleted { item: item(local("plan"), started_at, Some(now), ItemBody::Plan { steps }) }]
    }

    /// `cost.amount` is the session's running total, so an event carries the difference; a lower total means the agent
    /// started counting again. `used` and `size` describe the context window, not tokens spent.
    fn on_usage(&mut self, update: &Value) -> Vec<ThreadEvent> {
        let context = self.context_of(update);
        context.into_iter().chain(self.spent(update)).collect()
    }

    fn context_of(&mut self, update: &Value) -> Option<ThreadEvent> {
        let window = update["size"].as_u64().filter(|size| *size > 0)?;
        let context = ContextUse { used: update["used"].as_u64()?, window, compact_at: None };
        let is_new = self.context.replace(context) != Some(context);
        is_new.then_some(ThreadEvent::Context { context: Some(context) })
    }

    fn spent(&mut self, update: &Value) -> Vec<ThreadEvent> {
        let cost = &update["cost"];
        if cost.is_null() && update["used"].is_u64() {
            return Vec::new();
        }
        let Some(total) = cost["amount"].as_f64().filter(|a| a.is_finite() && cost["currency"] == "USD") else {
            self.count("usage_update-without-usd");
            return Vec::new();
        };
        let spent = if total < self.cost_usd { total } else { total - self.cost_usd };
        self.cost_usd = total;
        if spent <= 0.0 {
            return Vec::new();
        }
        vec![ThreadEvent::Usage {
            turn_id: TurnId(String::new()),
            model: self.model.clone(),
            tokens: TokenCounts::default(),
            reported_cost_usd: Some(spent),
            source: UsageEventSource::ProviderEvent,
            cost_usd: None,
            cost_source: None,
        }]
    }

    /// The agent wrote a file through the client. Inside an open edit call the change belongs to that call's item (the
    /// agent repeats it there as a diff); else it is an item of its own.
    pub fn on_file_written(&mut self, change: FileChangeEntry) -> Vec<ThreadEvent> {
        let open = |c: &Call| c.ended_at.is_none() && is_file_kind(&c.kind);
        let names = |c: &Call| c.paths.iter().chain(c.diffs.iter().map(|d| &d.path)).any(|p| same_path(p, &change.path));
        let call = self.calls.iter().position(|(_, c)| open(c) && names(c));
        if let Some(index) = call {
            let (id, call) = &mut self.calls[index];
            call.written.push(change);
            let events = call.show(id).into_iter().collect();
            call.bytes = call.count_bytes();
            return events;
        }
        let now = (self.now)();
        let id = self.new_id("write");
        let body = ItemBody::FileChange { changes: vec![change] };
        vec![ThreadEvent::ItemCompleted { item: item(local(&id), now, Some(now), body) }]
    }

    /// A permission request says more about its call, and may be the first to name it.
    pub fn on_permission(&mut self, params: &Value) -> Vec<ThreadEvent> {
        let Some(id) = params["toolCall"]["toolCallId"].as_str() else { return Vec::new() };
        let events = self.on_tool(&params["toolCall"]);
        if let Some((_, call)) = self.calls.iter_mut().find(|(known, _)| known == id) {
            call.asked = true;
        }
        events
    }

    /// The user allowed what the call `id` asked for.
    pub fn on_allowed(&mut self, id: &str) {
        if let Some((_, call)) = self.calls.iter_mut().find(|(known, _)| known == id) {
            call.asked = false;
        }
    }

    /// The permission request with what the call's earlier updates said about it (agents repeat only a part).
    pub fn describe_permission(&self, params: &Value) -> Value {
        let mut params = params.clone();
        let known = params["toolCall"]["toolCallId"].as_str().and_then(|id| self.calls.iter().find(|(known, _)| known == id));
        if let (Some((_, call)), Some(asked)) = (known, params["toolCall"].as_object_mut()) {
            let mut fill = |key: &str, value: Value| {
                if !value.is_null() && asked.get(key).is_none_or(Value::is_null) {
                    asked.insert(key.to_string(), value);
                }
            };
            fill("title", json!(call.title));
            fill("kind", json!(call.kind));
            fill("rawInput", call.input.clone());
            if !call.diffs.is_empty() {
                fill("changes", json!(call.diffs));
                fill("fullChanges", json!(call.full));
            }
            fill("locations", call.paths.iter().map(|p| json!({ "path": p })).collect());
        }
        params
    }

    /// The end of a prompt: the open message, and the calls the agent never ended.
    pub fn finish_turn(&mut self) -> Vec<ThreadEvent> {
        let now = (self.now)();
        let is_lost = self.dropped.turn_over();
        let mut events: Vec<ThreadEvent> = self.close_text().into_iter().collect();
        for (id, mut call) in std::mem::take(&mut self.calls) {
            if call.ended_at.is_none() {
                call.ended_at = Some(now);
                // Without its permission it did nothing.
                call.failed |= call.asked;
                events.extend(call.show(&id));
                let mut found = call.take_found();
                if is_lost && call.output().tail.is_empty() && found.is_empty() {
                    found.note(Note::NotReceived);
                }
                self.finds.add(&local(&id), found);
            }
        }
        self.plan_started_at = None;
        events
    }
}

/// The raw input of a call without what the card shows of it anyway; null when nothing is left.
fn beside(input: &Value, shown: &[&str]) -> Value {
    let Some(fields) = input.as_object() else { return input.clone() };
    let is_shown = |value: &Value| match value {
        Value::String(text) => shown.contains(&text.as_str()),
        // The words of a command: joined they are the same only while none of them has a space.
        Value::Array(words) => {
            let words: Vec<&str> = words.iter().map(|word| word.as_str().unwrap_or_default()).collect();
            let plain = words.iter().all(|word| !word.is_empty() && !word.contains(char::is_whitespace));
            plain && shown.contains(&words.join(" ").as_str())
        }
        _ => false,
    };
    let rest: Map<String, Value> =
        fields.iter().filter(|(_, value)| !is_shown(value)).map(|(key, value)| (key.clone(), value.clone())).collect();
    if rest.is_empty() { Value::Null } else { Value::Object(rest) }
}

/// A `session/request_permission` as an approval card. The options keep the agent's names; the caller sets the request id.
/// `details.input`: what the agent sent and the card has no other place for.
pub fn permission_request(params: &Value) -> ApprovalRequest {
    let call = &params["toolCall"];
    let (title, kind, input) = (text_of(&call["title"]), call["kind"].as_str().unwrap_or("other"), &call["rawInput"]);
    let (approval, summary, mut details) = if kind == "execute" {
        let (command, cwd) = (command_of(input, &title), cwd_of(input));
        let rest = beside(input, &[&command, &cwd]);
        // Without it the card shows the summary, and nothing is remembered.
        let whole = is_whole_command(input).then_some(&command);
        let details = json!({ "command": whole, "cwd": cwd, "input": rest });
        (ApprovalKind::Command, command, details)
    } else if is_file_kind(kind) {
        let own = diffs_of(&call["content"], kind);
        let full = if own.is_empty() { call["fullChanges"].clone() } else { json!(full_diffs(&call["content"], &own)) };
        let changes = if own.is_empty() { call["changes"].clone() } else { json!(own) };
        let changes = if changes.is_array() { changes } else { json!([]) };
        let blocks = call["content"].as_array().into_iter().flatten().filter(|b| full.is_null() && b["type"] == "diff");
        let shown: Vec<&str> = blocks.flat_map(|b| ["path", "oldText", "newText"].map(|key| b[key].as_str())).flatten().collect();
        let mut rest = beside(input, &shown);
        if !full.is_null() {
            rest = json!({ "input": rest, "changes": full });
        }
        let paths: Vec<&Value> = call["locations"].as_array().into_iter().flatten().map(|l| &l["path"]).collect();
        (ApprovalKind::FileChange, title, json!({ "changes": changes, "paths": paths, "input": rest }))
    } else {
        (ApprovalKind::Tool, title, json!({ "input": input, "text": output_of(&call["content"]).text }))
    };
    if approval != ApprovalKind::Tool && details["input"].is_null() {
        details.as_object_mut().map(|fields| fields.remove("input"));
    }
    let mut offered: Vec<&Value> = params["options"].as_array().into_iter().flatten().collect();
    // What the agent would keep for good stands in no list of the user, so only `consents` offers that. An agent that has no
    // other yes keeps it, or the user could only say no.
    if offered.iter().any(|o| o["kind"] == "allow_once") {
        offered.retain(|o| o["kind"] != "allow_always");
    }
    // An unanswered card is denied with its first deny option: never the permanent one while there is another.
    offered.sort_by_key(|o| o["kind"] == "reject_always");
    let options = offered
        .into_iter()
        .filter_map(|o| {
            let id = o["optionId"].as_str()?.to_string();
            let kind = match o["kind"].as_str() {
                Some("allow_always") => OptionKind::AllowAlways,
                Some("reject_once" | "reject_always") => OptionKind::Deny,
                // An unknown kind is never picked automatically, so it must not count as a deny.
                _ => OptionKind::AllowOnce,
            };
            let label = o["name"].as_str().unwrap_or(&id).to_string();
            Some(ApprovalOption { label, id, kind, label_params: Default::default() })
        })
        .collect();
    ApprovalRequest {
        request_id: RequestId(String::new()),
        kind: approval,
        summary,
        details,
        options,
        questions: None,
        app: None,
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::content::tests::{encoded, png, seen};
    use crate::testing::fixtures;

    #[test]
    fn permission_options_keep_the_agent_labels() {
        let req = permission_request(&json!({
            "sessionId": "s", "toolCall": { "toolCallId": "c", "title": "Run ls", "kind": "execute" },
            "options": [
                { "optionId": "o1", "name": "Allow", "kind": "allow_once" },
                { "optionId": "o2", "name": "Always", "kind": "allow_always" },
                { "optionId": "o3", "name": "No", "kind": "reject_once" },
            ],
        }));
        let got: Vec<_> = req.options.iter().map(|o| (o.id.as_str(), o.label.as_str(), o.kind)).collect();
        // Its "always" would be kept where the user never sees it.
        assert_eq!(got, [("o1", "Allow", OptionKind::AllowOnce), ("o3", "No", OptionKind::Deny)]);
    }

    fn image() -> Value {
        json!({ "type": "image", "data": encoded(&png()), "mimeType": "image/png" })
    }

    /// The completed items of an update, each with its pictures.
    fn finds(m: &mut AcpMapper, events: Vec<ThreadEvent>) -> Vec<(ItemBody, Found)> {
        let mut out = Vec::new();
        for event in events {
            let found = m.take_found(&event);
            if let ThreadEvent::ItemCompleted { item } = event {
                out.push((item.body, found));
            }
        }
        out
    }

    fn found_in(m: &mut AcpMapper, frame: Value) -> Vec<(ItemBody, Found)> {
        let events = update(m, frame);
        finds(m, events)
    }

    fn call(id: &str, status: &str, content: Value) -> Value {
        json!({ "sessionUpdate": "tool_call_update", "toolCallId": id, "title": "shot", "kind": "other", "status": status, "content": content })
    }

    #[test]
    fn a_long_call_of_unimux_says_first_which_tool_it_was() {
        for tool in ["notes", "computer"] {
            let mut frame = call("c", "completed", json!([]));
            (frame["title"], frame["rawInput"]) = (json!("unimux_more"), crate::typed::tests::long_call(tool));
            let (body, _) = found_in(&mut AcpMapper::new(), frame).remove(0);
            crate::typed::tests::names_its_tool(&body, tool);
        }
    }

    #[test]
    fn the_pictures_of_a_call_come_when_it_ends() {
        let block = |content: Value| json!({ "type": "content", "content": content });
        let blob = json!({ "type": "resource", "resource": { "uri": "file:///p/chart.png", "blob": encoded(&png()) } });
        let content = json!([block(json!({ "type": "text", "text": "done" })), block(image()), block(blob)]);
        let mut m = AcpMapper::new();
        assert!(found_in(&mut m, call("c", "in_progress", content.clone())).is_empty());
        let got = found_in(&mut m, call("c", "completed", content));
        assert!(matches!(&got[0].0, ItemBody::ToolCall { result_summary: Some(text), .. } if text == "done"), "{got:?}");
        let origin = MediaOrigin::ToolResult;
        assert_eq!(seen(&got[0].1), (vec![("shot", origin), ("chart", origin)], &[][..]));
        // The rest of a call may come later. Its pictures are not given twice.
        let got = found_in(&mut m, json!({ "sessionUpdate": "tool_call_update", "toolCallId": "c", "title": "a shot" }));
        assert!(got[0].1.is_empty());
    }

    #[test]
    fn a_picture_in_a_message_is_an_item_of_its_own_and_does_not_cut_the_text() {
        let chunk = |content: Value| json!({ "sessionUpdate": "agent_message_chunk", "content": content });
        let text = |text: &str| chunk(json!({ "type": "text", "text": text }));
        let answer = |text: &str| ItemBody::AgentMessage { text: text.into(), media: Vec::new() };
        let mut m = AcpMapper::new();
        m.begin_turn();
        assert!(found_in(&mut m, text("Findings: A, B. Chart:")).is_empty());
        let got = found_in(&mut m, chunk(image()));
        assert_eq!(got.iter().map(|(body, _)| body.kind_name()).collect::<Vec<_>>(), ["media"]);
        assert_eq!(seen(&got[0].1), (vec![("image", MediaOrigin::Generated)], &[][..]));
        // One that is only a note does not cut it either.
        let got = found_in(&mut m, chunk(json!({ "type": "image", "data": "%%%" })));
        assert_eq!(seen(&got[0].1), (Vec::new(), &[Note::NoPicture(1)][..]));
        let events = update(&mut m, text("Done"));
        assert!(matches!(&events[..], [ThreadEvent::TextDelta { text, .. }] if text == "\n\nDone"), "{events:?}");
        assert!(found_in(&mut m, text(".")).is_empty());
        let events = m.finish_turn();
        assert_eq!(finds(&mut m, events), [(answer("Findings: A, B. Chart:\n\nDone."), Found::default())]);
        assert_eq!(m.counts().get("content-without-text"), None);

        // Reasoning and another message are over.
        m.begin_turn();
        found_in(&mut m, json!({ "sessionUpdate": "agent_thought_chunk", "content": { "type": "text", "text": "hm" } }));
        let got = found_in(&mut m, chunk(image()));
        assert_eq!(got.iter().map(|(body, _)| body.kind_name()).collect::<Vec<_>>(), ["reasoning", "media"]);
        let of = |mut chunk: Value, message: &str| {
            chunk["messageId"] = message.into();
            chunk
        };
        found_in(&mut m, of(text("one"), "1"));
        let got = found_in(&mut m, of(chunk(image()), "2"));
        assert_eq!(got.iter().map(|(body, _)| body.kind_name()).collect::<Vec<_>>(), ["agentMessage", "media"]);
    }

    #[test]
    fn a_call_without_a_result_tells_that_a_line_was_dropped() {
        let mut m = AcpMapper::new();
        let mut turn = |dropped: u64| {
            m.begin_turn();
            found_in(&mut m, call("c", "in_progress", json!([])));
            m.count_dropped(dropped);
            let events = m.finish_turn();
            finds(&mut m, events).remove(0).1
        };
        assert_eq!(turn(0), Found::default());
        assert_eq!(turn(1), Note::NotReceived.into());
        assert_eq!(turn(1), Found::default());
    }

    #[test]
    fn a_permission_has_the_input_the_card_does_not_show() {
        let ask = |call: Value| permission_request(&json!({ "toolCall": call, "options": [] })).details;
        let command = json!({ "command": "ls", "cwd": "/p", "sandbox": false });
        assert_eq!(ask(json!({ "kind": "execute", "rawInput": command }))["input"], json!({ "sandbox": false }));
        assert!(ask(json!({ "kind": "execute", "rawInput": { "command": ["ls", "-l"] } })).get("input").is_none());
        // The words of a list stay apart: joined, two different commands can look the same.
        let list = json!({ "command": ["rm", "a b"] });
        assert_eq!(ask(json!({ "kind": "execute", "rawInput": list }))["input"], list);
        // Only a command that is known letter by letter can be remembered: no title, and no list like the one above.
        assert_eq!(ask(json!({ "kind": "execute", "rawInput": command }))["command"], "ls");
        assert_eq!(ask(json!({ "kind": "execute", "rawInput": { "command": ["ls", "-l"] } }))["command"], "ls -l");
        for unclear in
            [json!({ "rawInput": list }), json!({ "title": "ls" }), json!({ "title": "ls", "rawInput": { "command": "" } })]
        {
            let mut call = unclear.clone();
            call["kind"] = json!("execute");
            assert_eq!(ask(call)["command"], Value::Null, "{unclear}");
        }

        let edit = |text: &str| {
            json!({ "kind": "edit", "rawInput": { "file": "/p/a", "text": text, "force": true },
            "content": [{ "type": "diff", "path": "/p/a", "oldText": null, "newText": text }] })
        };
        assert_eq!(ask(edit("x\n"))["input"], json!({ "force": true }));
        let long = "x\n".repeat(200_000);
        let details = ask(edit(&long));
        assert_eq!(details["changes"][0]["truncated"], true);
        assert_eq!(details["input"]["changes"][0]["newText"], json!(long));
        // The request may name only the call: what is known of it is kept whole.
        let mut m = AcpMapper::new();
        let mut call = edit(&long);
        call["toolCallId"] = json!("c");
        m.on_tool(&call);
        let asked = m.describe_permission(&json!({ "toolCall": { "toolCallId": "c" }, "options": [] }));
        assert_eq!(permission_request(&asked).details["input"]["changes"][0]["newText"], json!(long));
    }

    #[test]
    fn what_the_agent_would_keep_for_good_is_offered_only_where_it_has_no_other_yes() {
        let options = json!([{ "optionId": "a", "name": "Always", "kind": "allow_always" }, { "optionId": "o", "name": "Once", "kind": "allow_once" }]);
        let ids = |call: Value, options: &Value| {
            let req = permission_request(&json!({ "toolCall": call, "options": options }));
            req.options.into_iter().map(|o| o.id).collect::<Vec<_>>()
        };
        for call in [
            json!({ "title": "unimux_more (unimux)", "kind": "other" }),
            json!({ "title": "Run it", "kind": "execute" }),
            json!({ "title": "Fetch", "kind": "fetch", "rawInput": { "url": "https://a.test" } }),
            json!({ "title": "x", "kind": "edit", "locations": [{ "path": "/etc/x" }] }),
        ] {
            assert_eq!(ids(call, &options), ["o"]);
        }
        assert_eq!(ids(json!({ "title": "x" }), &json!([options[0]])), ["a"]);
    }

    #[test]
    fn acp_fixtures_match_expected_events() {
        for fixture in fixtures("acp") {
            let mut m = AcpMapper::new();
            let events: Vec<ThreadEvent> =
                fixture.server_messages().flat_map(|(method, params)| m.on_notification(&method, &params)).collect();
            fixture.assert_or_bless(&events);
        }
    }

    fn update(m: &mut AcpMapper, update: Value) -> Vec<ThreadEvent> {
        m.on_notification("session/update", &json!({ "sessionId": "s", "update": update }))
    }

    fn chunk(id: &str, text: &str) -> Value {
        json!({ "sessionUpdate": "agent_message_chunk", "messageId": id, "content": { "type": "text", "text": text } })
    }

    fn bodies(events: &[ThreadEvent]) -> Vec<(&str, &ItemBody)> {
        let completed = |e: &'_ ThreadEvent| matches!(e, ThreadEvent::ItemCompleted { .. });
        let items = events.iter().filter(|e| completed(e));
        items
            .map(|e| match e {
                ThreadEvent::ItemCompleted { item } => (item.id.as_str(), &item.body),
                _ => unreachable!(),
            })
            .collect()
    }

    #[test]
    fn messages_end_at_the_next_message_a_tool_and_the_turn_end() {
        let mut m = AcpMapper::new();
        let mut events = update(&mut m, chunk("a", "one"));
        events.extend(update(&mut m, chunk("a", " two")));
        events.extend(update(&mut m, chunk("b", "three")));
        events.extend(update(
            &mut m,
            json!({ "sessionUpdate": "tool_call", "toolCallId": "c", "title": "Think", "kind": "think" }),
        ));
        events.extend(update(&mut m, chunk("b", "four")));
        events.extend(m.finish_turn());
        let texts: Vec<_> = bodies(&events)
            .into_iter()
            .map(|(_, b)| match b {
                ItemBody::AgentMessage { text, .. } => text.clone(),
                other => other.kind_name().to_string(),
            })
            .collect();
        assert_eq!(texts, ["one two", "three", "four", "toolCall"]);
        assert!(m.finish_turn().is_empty());
    }

    /// Without its start the window, and whoever opens the thread in the middle of the answer, drops the text.
    #[test]
    fn a_text_starts_before_its_first_part() {
        let mut m = AcpMapper::new();
        let mut events = update(
            &mut m,
            json!({ "sessionUpdate": "agent_thought_chunk", "messageId": "a", "content": { "type": "text", "text": "hm" } }),
        );
        for text in ["one", " two"] {
            events.extend(update(&mut m, chunk("a", text)));
        }
        let started = |key: &str, body| ThreadEvent::ItemStarted { item: item(local(key), 0, None, body) };
        let ended = |key: &str, body| ThreadEvent::ItemCompleted { item: item(local(key), 0, Some(0), body) };
        let delta = |text: &str| ThreadEvent::TextDelta { item_id: local("text:2"), text: text.into() };
        let expected = [
            started("text:1", ItemBody::Reasoning { text: String::new() }),
            ThreadEvent::ReasoningDelta { item_id: local("text:1"), text: "hm".into() },
            ended("text:1", ItemBody::Reasoning { text: "hm".into() }),
            started("text:2", ItemBody::AgentMessage { text: String::new(), media: Vec::new() }),
            delta("one"),
            delta(" two"),
        ];
        assert_eq!(events, expected);
    }

    /// The answer of the next prompt is a text of its own, else the window would not know its start.
    #[test]
    fn text_after_the_answer_does_not_go_on_in_the_next_turn() {
        let mut m = AcpMapper::new();
        let plain = |text: &str| json!({ "sessionUpdate": "agent_message_chunk", "content": { "type": "text", "text": text } });
        update(&mut m, plain("one"));
        m.finish_turn();
        update(&mut m, plain(" late"));
        m.begin_turn();
        let events = update(&mut m, plain("two"));
        assert!(matches!(&events[..], [ThreadEvent::ItemStarted { .. }, ThreadEvent::TextDelta { text, .. }] if text == "two"));
        let ended = m.finish_turn();
        let [ThreadEvent::ItemCompleted { item }] = &ended[..] else { panic!("{ended:?}") };
        assert_eq!(item.body, ItemBody::AgentMessage { text: "two".into(), media: Vec::new() });
    }

    #[test]
    fn a_write_inside_an_edit_call_is_one_item() {
        let mut m = AcpMapper::new();
        let call = json!({ "sessionUpdate": "tool_call", "toolCallId": "c", "title": "Edit", "kind": "edit", "status": "pending",
            "locations": [{ "path": "/p/a.txt" }] });
        update(&mut m, call.clone());
        let mut events = m.on_file_written(unified_diff("/p/a.txt", "x\n", "y\n"));
        events.extend(update(
            &mut m,
            json!({ "sessionUpdate": "tool_call_update", "toolCallId": "c", "status": "completed",
            "content": [{ "type": "diff", "path": "/p/a.txt", "oldText": "x\n", "newText": "y\n" }] }),
        ));
        let done = bodies(&events);
        assert!(matches!(done[..], [("local:c", ItemBody::FileChange { changes })] if changes.len() == 1), "{done:?}");
        let alone = m.on_file_written(unified_diff("/p/b.txt", "", "y\n"));
        assert!(matches!(bodies(&alone)[..], [(_, ItemBody::FileChange { .. })]));
    }

    #[test]
    fn a_turn_with_a_lot_of_output_holds_little_of_it() {
        let mut m = AcpMapper::new();
        let long = format!("start{}end", "o".repeat(256 * 1024));
        let call = |id: &str, kind: &str| {
            json!({ "sessionUpdate": "tool_call", "toolCallId": id, "title": "T", "kind": kind, "status": "completed",
                "content": [{ "type": "content", "content": { "type": "text", "text": long } }],
                "rawOutput": { "output": long, "exitCode": 3 } })
        };
        for i in 0..200 {
            let kind = if i % 2 == 0 { "execute" } else { "read" };
            let events = update(&mut m, call(&format!("c{i}"), kind));
            match bodies(&events)[..] {
                [(_, ItemBody::Command { output_tail, exit_code: Some(3), .. })] => {
                    assert!(output_tail.len() == OUTPUT_TAIL_CAP && output_tail.ends_with("oend"));
                }
                [(_, ItemBody::ToolCall { result_summary: Some(text), .. })] => {
                    assert!(text.len() == RESULT_CAP && text.starts_with("start"));
                }
                _ => panic!("{events:?}"),
            }
        }
        let held = m.buffered_bytes();
        assert!(held < 2 * FINISHED_CAP, "{held}");
        // A late update shows a call again while it is held and never an empty one.
        let late = |id: &str| json!({ "sessionUpdate": "tool_call_update", "toolCallId": id, "title": "Later" });
        assert!(matches!(bodies(&update(&mut m, late("c199")))[..], [(_, ItemBody::ToolCall { name, .. })] if name == "Later"));
        assert!(update(&mut m, late("c0")).is_empty());
        assert!(m.finish_turn().is_empty());
    }

    #[test]
    fn a_rejected_edit_changed_nothing() {
        let mut m = AcpMapper::new();
        let content = json!([{ "type": "diff", "path": "/p/a.txt", "oldText": "x\n", "newText": "y\n" }]);
        update(
            &mut m,
            json!({ "sessionUpdate": "tool_call", "toolCallId": "c", "title": "Edit", "kind": "edit", "content": content }),
        );
        let events = update(&mut m, json!({ "sessionUpdate": "tool_call_update", "toolCallId": "c", "status": "failed" }));
        assert!(matches!(bodies(&events)[..], [(_, ItemBody::ToolCall { is_error: true, .. })]));
    }

    #[test]
    fn a_command_that_failed_says_so_without_an_exit_code() {
        let ended = |status: &str| {
            let mut m = AcpMapper::new();
            let call = json!({ "sessionUpdate": "tool_call", "toolCallId": "c", "title": "npm test", "kind": "execute", "status": status });
            let events = update(&mut m, call);
            matches!(bodies(&events)[..], [(_, ItemBody::Command { exit_code: None, is_error: true, .. })])
        };
        assert_eq!((ended("failed"), ended("completed")), (true, false));
    }

    #[test]
    fn a_call_says_what_it_does_and_with_which_file() {
        let action = |more: Value| {
            let mut call =
                json!({ "sessionUpdate": "tool_call", "toolCallId": "c", "title": "Some phrase", "status": "completed" });
            call.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
            match &bodies(&update(&mut AcpMapper::new(), call))[..] {
                [(_, ItemBody::ToolCall { action: Some(ToolAction { kind, path }), .. })] => (kind.clone(), path.clone()),
                other => panic!("{other:?}"),
            }
        };
        assert_eq!(
            action(json!({ "kind": "read", "locations": [{ "path": "/p/a.md" }] })),
            ("read".into(), Some("/p/a.md".into()))
        );
        assert_eq!(
            action(json!({ "kind": "edit", "rawInput": { "filePath": "/p/b.ts" } })),
            ("edit".into(), Some("/p/b.ts".into()))
        );
        assert_eq!(action(json!({ "kind": "move", "locations": [{ "path": "a" }, { "path": "b" }] })), ("move".into(), None));
        assert_eq!(action(json!({})), ("other".into(), None));
    }

    #[test]
    fn a_running_cost_becomes_differences() {
        let mut m = AcpMapper::new();
        m.set_model("m1");
        let usage = |amount: f64, currency: &str| json!({ "sessionUpdate": "usage_update", "used": 1, "size": 2, "cost": { "amount": amount, "currency": currency } });
        m.on_replayed(&json!({ "update": usage(1.0, "USD") }));
        let mut spent = Vec::new();
        for (amount, currency) in [(1.5, "USD"), (1.5, "USD"), (9.0, "EUR"), (0.25, "USD")] {
            for e in update(&mut m, usage(amount, currency)) {
                let ThreadEvent::Usage { model, reported_cost_usd, tokens, .. } = e else { panic!("{e:?}") };
                assert_eq!((model.as_str(), tokens), ("m1", TokenCounts::default()));
                spent.push(reported_cost_usd.unwrap());
            }
        }
        assert_eq!(spent, [0.5, 0.25]);
        assert_eq!(m.counts()["usage_update-without-usd"], 1);
    }

    #[test]
    fn the_size_of_the_conversation_comes_with_and_without_a_cost() {
        let mut m = AcpMapper::new();
        let told = |events: Vec<ThreadEvent>| -> Vec<(u64, u64)> {
            let of = |e| match e {
                ThreadEvent::Context { context: Some(c) } => (c.used, c.window),
                e => panic!("{e:?}"),
            };
            events.into_iter().map(of).collect()
        };
        let usage = |used: u64, size: u64| json!({ "sessionUpdate": "usage_update", "used": used, "size": size });
        m.on_replayed(&json!({ "update": usage(5, 100) }));
        assert_eq!(m.context(), Some(ContextUse { used: 5, window: 100, compact_at: None }));
        assert_eq!(told(update(&mut m, usage(5, 100))), []);
        assert_eq!(told(update(&mut m, usage(7, 100))), [(7, 100)]);
        // An agent that does not know the window says nothing.
        assert_eq!(told(update(&mut m, usage(9, 0))), []);
        assert_eq!(told(update(&mut m, json!({ "sessionUpdate": "usage_update", "used": -1, "size": "x" }))), []);
        assert_eq!(m.context().map(|c| c.used), Some(7));
    }

    #[test]
    fn a_summary_the_agent_makes_by_itself_is_told_once() {
        let mut m = AcpMapper::new();
        let keys = |events: Vec<ThreadEvent>| -> Vec<String> {
            let of = |e| match e {
                ThreadEvent::Notice { key, params, .. } => {
                    [key].into_iter().chain(params.into_values()).collect::<Vec<_>>().join(" ")
                }
                ThreadEvent::Activity { activity } => format!("{activity:?}"),
                e => panic!("{e:?}"),
            };
            events.into_iter().map(of).collect()
        };
        let step = |id: &str, status: &str| json!({ "sessionUpdate": "compaction_update", "compactionId": id, "status": status });
        let usage = |used: u64| json!({ "sessionUpdate": "usage_update", "used": used, "size": 100 });
        update(&mut m, usage(90));
        assert_eq!(keys(update(&mut m, step("a", "in_progress"))), ["Compacting"]);
        update(&mut m, usage(10));
        assert_eq!(keys(update(&mut m, step("a", "completed"))), ["None", "chat.compacted 10 90"]);
        assert_eq!(keys(update(&mut m, step("a", "completed"))), [""; 0]);
        assert_eq!(keys(update(&mut m, step("b", "completed"))), ["None", "chat.compacted.plain"]);
        let mut failed = step("c", "failed");
        failed["error"] = json!("no room");
        assert_eq!(keys(update(&mut m, failed)), ["None", "chat.compact.failed no room"]);
        assert_eq!(keys(update(&mut m, step("d", "cancelled"))), ["None"]);
    }

    #[test]
    fn a_permission_request_is_completed_from_its_call() {
        let mut m = AcpMapper::new();
        update(
            &mut m,
            json!({ "sessionUpdate": "tool_call", "toolCallId": "c", "title": "List", "kind": "execute",
            "rawInput": { "command": ["ls", "-l"], "cwd": "/p" } }),
        );
        let params = json!({ "toolCall": { "toolCallId": "c" }, "options": [
            { "optionId": "never", "name": "Never", "kind": "reject_always" },
            { "optionId": "no", "name": "No", "kind": "reject_once" },
            { "optionId": "new", "name": "New", "kind": "allow_for_a_while" },
        ] });
        let req = permission_request(&m.describe_permission(&params));
        assert_eq!((req.kind, req.summary.as_str()), (ApprovalKind::Command, "ls -l"));
        assert_eq!(req.details, json!({ "command": "ls -l", "cwd": "/p" }));
        let options: Vec<_> = req.options.iter().map(|o| (o.id.as_str(), o.kind)).collect();
        assert_eq!(options, [("no", OptionKind::Deny), ("new", OptionKind::AllowOnce), ("never", OptionKind::Deny)]);
    }

    #[test]
    fn a_call_known_only_from_its_permission_request_is_shown() {
        let command = json!({ "toolCall": { "toolCallId": "c", "title": "List", "kind": "execute",
            "rawInput": { "command": "ls" } } });
        let edit = json!({ "toolCall": { "toolCallId": "e", "title": "Edit", "kind": "edit", "locations": [{ "path": "/p/a.txt" }],
            "content": [{ "type": "diff", "path": "/p/a.txt", "oldText": "x\n", "newText": "y\n" }] } });
        let done = |id: &str| json!({ "sessionUpdate": "tool_call_update", "toolCallId": id, "status": "completed" });
        let mut m = AcpMapper::new();
        assert!(matches!(m.on_permission(&command)[..], [ThreadEvent::ItemStarted { .. }]));
        m.on_allowed("c");
        let events = update(&mut m, done("c"));
        assert!(matches!(bodies(&events)[..], [("local:c", ItemBody::Command { command, .. })] if command == "ls"), "{events:?}");

        m.on_permission(&edit);
        m.on_allowed("e");
        // The write belongs to the approved call.
        let mut events = m.on_file_written(unified_diff("/p/a.txt", "x\n", "y\n"));
        events.extend(update(&mut m, done("e")));
        assert!(
            matches!(bodies(&events)[..], [("local:e", ItemBody::FileChange { changes })] if changes.len() == 1),
            "{events:?}"
        );
        m.finish_turn();

        // Not allowed and never heard of again: nothing changed.
        m.on_permission(&edit);
        assert!(matches!(bodies(&m.finish_turn())[..], [("local:e", ItemBody::ToolCall { is_error: true, .. })]));
        assert!(m.on_permission(&json!({ "toolCall": {} })).is_empty() && m.counts().is_empty());
    }

    #[test]
    fn long_outputs_are_cut_at_characters() {
        assert_eq!(tail("ażb", 2), "b");
        assert_eq!(head("ażb", 2), "a");
        assert_eq!((tail("ab", 9), head("ab", 9)), ("ab".into(), "ab".into()));
    }
}
