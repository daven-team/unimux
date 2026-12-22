//! Claude's stream-json, line by line, as chat events; and a user message as its input line. The names of the format live in
//! `shapes.rs`; here is what a frame means for the thread. A line nobody knows is counted, never an error.
//!
//! One mapper lives as long as one process. Turn ids stay empty and text items get `local:<message id>:<block index>` ids:
//! the thread actor fills them in.
use std::collections::BTreeMap;
use std::io::Read;
use std::path::{Path, PathBuf};

use base64::Engine;
use serde_json::{Value, json};
use unimux_core::time::now_ms;
use unimux_core::usage::TokenCounts;
use unimux_providers::ProviderId;

use super::shapes::{self, Assistant, Block, Edit, FileOutput, Frame, StreamEvent, TextKind, Tool, ToolResult};
use crate::adapter::{AdapterCaps, AttachmentKind, ChatError, ChatErrorCode, UserInput};
use crate::diff;
use crate::event::*;
use crate::footprint;
use crate::ids::{ItemId, TurnId};

/// What the Claude adapter can do; a permission change restarts the process.
pub const CAPS: AdapterCaps = AdapterCaps {
    steer: true,
    interrupt: true,
    resume: true,
    fork: true,
    models: true,
    approvals: true,
    usage: true,
    limits: true,
    set_mode: false,
};

/// The end of a command's output that is kept.
const OUTPUT_TAIL: usize = 16 * 1024;
/// The start of a tool call's input and result that is kept.
const SUMMARY: usize = 2 * 1024;
/// The largest file read for a diff; a larger one shows only the changed text.
const DIFF_FILE_MAX: u64 = 4 * 1024 * 1024;
/// The largest image the API takes.
const IMAGE_MAX: u64 = 5 * 1024 * 1024;
/// Different unknown names counted; the rest share one counter.
const UNKNOWN_NAMES: usize = 64;

/// What the numbers of a `result` count.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum UsageMode {
    /// Running totals of the process.
    #[default]
    Cumulative,
    /// The turn alone.
    PerTurn,
}

/// Usage totals by model id.
pub type UsageTotals = BTreeMap<String, ModelTotals>;

#[derive(Clone, Debug, Default, PartialEq)]
pub struct ModelTotals {
    pub tokens: TokenCounts,
    pub cost_usd: Option<f64>,
}

/// A text or thinking block of the message being written.
struct TextBlock {
    index: u64,
    kind: Option<TextKind>,
    /// When its item started, once a delta showed it.
    started_at: Option<i64>,
    done: bool,
}

/// A tool call without its result.
struct OpenCall {
    tool: String,
    item: ChatItem,
    /// A subagent that goes on after its call returned.
    background: bool,
}

/// Turns the stdout of one Claude process into events.
pub struct ClaudeMapper {
    cwd: PathBuf,
    mode: UsageMode,
    totals: UsageTotals,
    session_id: Option<String>,
    model: Option<String>,
    /// The message of the main session being written, with its blocks so far.
    message: String,
    blocks: Vec<TextBlock>,
    calls: Vec<OpenCall>,
    /// The kind of the turn's failed API request.
    api_error: Option<String>,
    /// Set by a `result`: who starts the next turn when the actor did not.
    next_origin: Option<TurnOrigin>,
    limits: Vec<LimitWindow>,
    unknown: BTreeMap<String, u64>,
}

impl ClaudeMapper {
    pub fn new(cwd: PathBuf) -> ClaudeMapper {
        ClaudeMapper::with_usage_mode(cwd, UsageMode::default())
    }

    pub fn with_usage_mode(cwd: PathBuf, mode: UsageMode) -> ClaudeMapper {
        ClaudeMapper {
            cwd,
            mode,
            totals: UsageTotals::new(),
            session_id: None,
            model: None,
            message: String::new(),
            blocks: Vec::new(),
            calls: Vec::new(),
            api_error: None,
            next_origin: None,
            limits: Vec::new(),
            unknown: BTreeMap::new(),
        }
    }

    /// The totals a resumed process goes on from.
    pub fn seed_usage_baseline(&mut self, totals: UsageTotals) {
        self.totals = totals;
    }

    pub fn session_id(&self) -> Option<&str> {
        self.session_id.as_deref()
    }

    /// How often each unknown frame came, plus `invalid-json` and `usage-reset`.
    pub fn unknown_counts(&self) -> &BTreeMap<String, u64> {
        &self.unknown
    }

    /// The bytes of the tool calls that wait for their result.
    pub fn buffered_bytes(&self) -> usize {
        self.calls.iter().map(|c| c.tool.capacity() + footprint::item(&c.item)).sum()
    }

    fn count(&mut self, name: &str) {
        let name = head(name, 64);
        let name = if self.unknown.len() < UNKNOWN_NAMES || self.unknown.contains_key(name) { name } else { "other" };
        *self.unknown.entry(name.to_string()).or_default() += 1;
    }

    /// The events of one line of stdout.
    pub fn on_line(&mut self, line: &str) -> Vec<ThreadEvent> {
        if line.trim().is_empty() {
            return Vec::new();
        }
        let Ok(value) = serde_json::from_str::<Value>(line) else {
            self.count("invalid-json");
            return Vec::new();
        };
        match shapes::frame(&value) {
            Frame::Init { session_id, model, cwd } => self.on_init(session_id, model, cwd),
            Frame::Stream(event) => self.on_stream(event),
            Frame::Assistant(message) => self.on_assistant(message),
            Frame::ToolResults(results) => results.iter().filter_map(|r| self.on_tool_result(r)).collect(),
            Frame::TaskEnded { tool_use_id, failed } => self.on_task_ended(tool_use_id, failed),
            Frame::RateLimit(info) => self.on_limit(info),
            Frame::Result(result) => self.on_result(result),
            Frame::Quiet => Vec::new(),
            Frame::Unknown(name) => {
                self.count(&name);
                Vec::new()
            }
        }
    }

    /// `init` starts every turn. The first one follows a turn of the actor; after a `result` the CLI may have started this
    /// turn itself (a steered message it had queued, a background task that ended), so it is announced. An actor with an open
    /// turn ignores that.
    fn on_init(&mut self, session_id: &str, model: Option<&str>, cwd: Option<&str>) -> Vec<ThreadEvent> {
        let mut out = Vec::new();
        let changed = self.session_id.as_deref() != Some(session_id) || self.model.as_deref() != model;
        if changed {
            self.session_id = Some(session_id.to_string());
            self.model = model.map(str::to_string);
            out.push(ThreadEvent::SessionReady {
                provider_session_id: session_id.to_string(),
                model: self.model.clone(),
                cwd: cwd.map_or_else(|| self.cwd.to_string_lossy().into_owned(), str::to_string),
                capabilities: CAPS,
            });
        }
        if let Some(origin) = self.next_origin.take() {
            out.push(ThreadEvent::TurnStarted { turn_id: no_turn(), origin });
        }
        out
    }

    /// Makes `id` the current message (a message without an id goes on with the current one).
    fn open_message(&mut self, id: Option<&str>) {
        if let Some(id) = id.filter(|id| *id != self.message) {
            self.message = id.to_string();
            self.blocks.clear();
        }
    }

    fn block_id(&self, index: u64) -> ItemId {
        ItemId(format!("local:{}:{index}", self.message))
    }

    fn on_stream(&mut self, event: StreamEvent) -> Vec<ThreadEvent> {
        match event {
            StreamEvent::MessageStart { id } => {
                self.open_message(id);
                Vec::new()
            }
            StreamEvent::BlockStart { index, kind } => {
                self.blocks.push(TextBlock { index, kind, started_at: None, done: false });
                Vec::new()
            }
            StreamEvent::Delta { index, kind, text } => {
                let id = self.block_id(index);
                let mut out = Vec::new();
                let at = match self.blocks.iter().position(|b| b.index == index) {
                    Some(at) => at,
                    None => {
                        self.blocks.push(TextBlock { index, kind: Some(kind), started_at: None, done: false });
                        self.blocks.len() - 1
                    }
                };
                if self.blocks[at].started_at.is_none() {
                    let now = now_ms();
                    self.blocks[at].started_at = Some(now);
                    out.push(ThreadEvent::ItemStarted { item: item(id.clone(), now, text_body(kind, String::new())) });
                }
                let text = text.to_string();
                out.push(match kind {
                    TextKind::Text => ThreadEvent::TextDelta { item_id: id, text },
                    TextKind::Thinking => ThreadEvent::ReasoningDelta { item_id: id, text },
                });
                out
            }
        }
    }

    fn on_assistant(&mut self, message: Assistant) -> Vec<ThreadEvent> {
        if !message.nested {
            if let Some(kind) = message.error {
                // The CLI's own text for a failed request: the turn ends with it.
                self.api_error = Some(kind.to_string());
                return Vec::new();
            }
            self.open_message(message.message_id);
        }
        let mut out = Vec::new();
        for block in &message.blocks {
            match *block {
                // What a subagent says stays inside it: its card shows the task, the main session the outcome.
                Block::Text { .. } if message.nested => {}
                Block::Text { kind, text } => out.extend(self.finish_text(kind, text)),
                Block::ToolUse { id, name, input } => {
                    if !message.nested {
                        self.take_block(None);
                    }
                    if !self.calls.iter().any(|c| c.item.id.0 == id) {
                        let item = item(ItemId(id.to_string()), now_ms(), self.call_body(name, input));
                        self.calls.push(OpenCall { tool: name.to_string(), item: item.clone(), background: false });
                        out.push(ThreadEvent::ItemStarted { item });
                    }
                }
                Block::Quiet => {
                    self.take_block(None);
                }
                Block::Unknown(kind) => {
                    self.take_block(None);
                    self.count(&format!("block/{kind}"));
                }
            }
        }
        out
    }

    /// The index and start of the block a finished one belongs to: the first open one of its kind, else the next free index
    /// (without partial frames nothing announced it).
    fn take_block(&mut self, kind: Option<TextKind>) -> (u64, Option<i64>) {
        if let Some(open) = self.blocks.iter_mut().find(|b| !b.done && b.kind == kind) {
            open.done = true;
            return (open.index, open.started_at);
        }
        let index = self.blocks.iter().map(|b| b.index + 1).max().unwrap_or(0);
        self.blocks.push(TextBlock { index, kind, started_at: None, done: true });
        (index, None)
    }

    fn finish_text(&mut self, kind: TextKind, text: &str) -> Option<ThreadEvent> {
        let (index, started_at) = self.take_block(Some(kind));
        if text.trim().is_empty() && started_at.is_none() {
            return None;
        }
        let now = now_ms();
        let mut item = item(self.block_id(index), started_at.unwrap_or(now), text_body(kind, text.to_string()));
        item.ended_at = Some(now);
        Some(ThreadEvent::ItemCompleted { item })
    }

    fn call_body(&self, name: &str, input: &Value) -> ItemBody {
        let call = |server: Option<&str>, name: &str| ItemBody::ToolCall {
            server: server.map(str::to_string),
            name: name.to_string(),
            input_summary: if input.is_null() { String::new() } else { summary(&input.to_string()) },
            result_summary: None,
            is_error: false,
        };
        match shapes::tool(name, input) {
            Tool::Command { command } => ItemBody::Command {
                command: command.to_string(),
                cwd: self.cwd.to_string_lossy().into_owned(),
                exit_code: None,
                output_tail: String::new(),
                duration_ms: None,
            },
            Tool::Edit { path, edits } => ItemBody::FileChange { changes: vec![edit_entry(&self.cwd, path, &edits)] },
            Tool::Write { path, content } => ItemBody::FileChange { changes: vec![write_entry(&self.cwd, path, content)] },
            Tool::Subagent { name, description } => ItemBody::Subagent {
                name: name.to_string(),
                description: description.to_string(),
                status: SubagentStatus::Running,
            },
            Tool::Todos(steps) => ItemBody::Plan { steps },
            Tool::Web { query } => ItemBody::WebSearch { query: query.to_string(), results: None },
            Tool::Mcp { server, tool } => call(Some(server), tool),
            Tool::Other => call(None, name),
        }
    }

    fn on_tool_result(&mut self, result: &ToolResult) -> Option<ThreadEvent> {
        let at = self.calls.iter().position(|c| c.item.id.0 == result.id && !c.background)?;
        if !result.is_error
            && matches!(self.calls[at].item.body, ItemBody::Subagent { .. })
            && shapes::runs_in_background(result.output)
        {
            self.calls[at].background = true;
            return None;
        }
        Some(finish_call(self.calls.remove(at), result))
    }

    fn on_task_ended(&mut self, tool_use_id: &str, failed: bool) -> Vec<ThreadEvent> {
        let Some(at) = self.calls.iter().position(|c| c.background && c.item.id.0 == tool_use_id) else { return Vec::new() };
        let result = ToolResult { id: tool_use_id, content: String::new(), is_error: failed, output: &Value::Null };
        vec![finish_call(self.calls.remove(at), &result)]
    }

    fn on_limit(&mut self, info: &Value) -> Vec<ThreadEvent> {
        let Some(window) = shapes::limit_window(info) else { return Vec::new() };
        // An event names one window and a `limits` event replaces them all.
        match self.limits.iter_mut().find(|w| w.kind == window.kind) {
            Some(known) => *known = window,
            None => self.limits.push(window),
        }
        let provider = ProviderId::new(ProviderId::CLAUDE);
        provider.map(|provider| ThreadEvent::Limits { provider, windows: self.limits.clone() }).into_iter().collect()
    }

    fn on_result(&mut self, result: &Value) -> Vec<ThreadEvent> {
        // Calls an interrupt or an error cut never get a result.
        let (running, cut): (Vec<_>, Vec<_>) = std::mem::take(&mut self.calls).into_iter().partition(|c| c.background);
        self.calls = running;
        let no_result = ToolResult { id: "", content: String::new(), is_error: true, output: &Value::Null };
        let mut out: Vec<ThreadEvent> = cut.into_iter().map(|c| finish_call(c, &no_result)).collect();

        let (usage, reset) = usage_events(result, &mut self.totals, self.mode);
        if reset {
            self.count("usage-reset");
        }
        out.extend(usage);
        if result["modelUsage"].as_object().is_none_or(|m| m.is_empty()) {
            let model = self.model.as_deref().unwrap_or_default();
            out.extend(usage_event(model, shapes::own_usage(result)));
        }

        let turn = shapes::turn_result(result);
        let status = classify(&turn, self.api_error.take().as_deref());
        out.push(ThreadEvent::TurnEnded { turn_id: no_turn(), status, duration_ms: turn.duration_ms });
        self.next_origin = Some(if turn.queued > 0 { TurnOrigin::Queue } else { TurnOrigin::Agent });
        out
    }
}

/// The actor fills in the turn.
fn no_turn() -> TurnId {
    TurnId(String::new())
}

fn item(id: ItemId, started_at: i64, body: ItemBody) -> ChatItem {
    ChatItem { id, turn_id: no_turn(), started_at, ended_at: None, body }
}

fn text_body(kind: TextKind, text: String) -> ItemBody {
    match kind {
        TextKind::Text => ItemBody::AgentMessage { text },
        TextKind::Thinking => ItemBody::Reasoning { text },
    }
}

fn finish_call(call: OpenCall, result: &ToolResult) -> ThreadEvent {
    let OpenCall { tool, mut item, .. } = call;
    let now = now_ms();
    let took = u64::try_from(now - item.started_at).unwrap_or(0);
    let result_text = || Some(summary(&result.content)).filter(|s| !s.is_empty());
    item.ended_at = Some(now);
    item.body = match item.body {
        ItemBody::Command { command, cwd, .. } => {
            let (exit_code, output) = shapes::command_end(result);
            ItemBody::Command { command, cwd, exit_code, output_tail: tail(&output).to_string(), duration_ms: Some(took) }
        }
        // Nothing was written: a change would tell a lie, so the card becomes the failed call.
        ItemBody::FileChange { changes } if result.is_error => ItemBody::ToolCall {
            server: None,
            name: tool,
            input_summary: changes.into_iter().map(|c| c.path).collect::<Vec<_>>().join(", "),
            result_summary: result_text(),
            is_error: true,
        },
        // The tool knows better than the file did when the call came: it may have been written by then.
        ItemBody::FileChange { changes } => ItemBody::FileChange {
            changes: changes
                .into_iter()
                .map(|c| match shapes::file_output(result.output) {
                    Some(FileOutput::Patched(hunks)) => diff::from_hunks(&c.path, &hunks),
                    Some(FileOutput::Created { content }) => diff::unified_diff(&c.path, "", content),
                    None => c,
                })
                .collect(),
        },
        ItemBody::ToolCall { server, name, input_summary, .. } => {
            ItemBody::ToolCall { server, name, input_summary, result_summary: result_text(), is_error: result.is_error }
        }
        ItemBody::WebSearch { query, .. } => ItemBody::WebSearch { query, results: shapes::web_links(result.output) },
        ItemBody::Subagent { name, description, .. } => {
            let status = if result.is_error { SubagentStatus::Failed } else { SubagentStatus::Done };
            ItemBody::Subagent { name, description, status }
        }
        other => other,
    };
    ThreadEvent::ItemCompleted { item }
}

/// `text` cut to at most `cap` bytes, at a character.
fn head(text: &str, cap: usize) -> &str {
    &text[..text.floor_char_boundary(cap)]
}

pub(super) fn summary(text: &str) -> String {
    let start = head(text, SUMMARY);
    if start.len() < text.len() { format!("{start}...") } else { start.to_string() }
}

fn tail(text: &str) -> &str {
    &text[text.ceil_char_boundary(text.len().saturating_sub(OUTPUT_TAIL))..]
}

enum OnDisk {
    Missing,
    Text(String),
    /// There, but not a text we read.
    Other,
}

fn read_file(cwd: &Path, path: &str) -> OnDisk {
    let full = cwd.join(path);
    // The call may still wait for its approval: a network path is not opened for it, that alone would sign in to the server.
    let network = |p: &Path| p.to_string_lossy().replace('\\', "/").starts_with("//");
    if cfg!(windows) && network(&full) && !full.starts_with(cwd) {
        return OnDisk::Other;
    }
    match std::fs::metadata(&full) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => OnDisk::Missing,
        Ok(meta) if meta.is_file() && meta.len() <= DIFF_FILE_MAX => {
            std::fs::read_to_string(&full).map_or(OnDisk::Other, |text| OnDisk::Text(text.replace("\r\n", "\n")))
        }
        _ => OnDisk::Other,
    }
}

pub(super) fn edit_entry(cwd: &Path, path: &str, edits: &[Edit]) -> FileChangeEntry {
    let file = read_file(cwd, path);
    let whole = match &file {
        OnDisk::Text(old) => apply(old, edits).map(|new| diff::unified_diff(path, old, &new)),
        _ => None,
    };
    let mut entry = whole.unwrap_or_else(|| {
        // The text is not in the file (any more): the changed text alone, as whole lines.
        let lines = |text: &str| if text.is_empty() || text.ends_with('\n') { text.to_string() } else { format!("{text}\n") };
        let (old, new): (String, String) = edits.iter().map(|e| (lines(e.old), lines(e.new))).unzip();
        diff::unified_diff(path, &old, &new)
    });
    if entry.kind == FileChangeKind::Add && !matches!(file, OnDisk::Missing) {
        entry.kind = FileChangeKind::Edit;
    }
    entry
}

/// `old` after `edits`, `None` when one does not fit.
fn apply(old: &str, edits: &[Edit]) -> Option<String> {
    edits.iter().try_fold(old.to_string(), |text, e| {
        let (from, to) = (e.old.replace("\r\n", "\n"), e.new.replace("\r\n", "\n"));
        if from.is_empty() {
            return text.is_empty().then_some(to);
        }
        text.contains(&from).then(|| if e.all { text.replace(&from, &to) } else { text.replacen(&from, &to, 1) })
    })
}

pub(super) fn write_entry(cwd: &Path, path: &str, content: &str) -> FileChangeEntry {
    let file = read_file(cwd, path);
    let mut entry = diff::unified_diff(path, if let OnDisk::Text(old) = &file { old } else { "" }, content);
    if !matches!(file, OnDisk::Missing) {
        entry.kind = FileChangeKind::Edit;
    }
    entry
}

/// How the turn of a `result` ended.
pub fn classify_result(result: &Value) -> TurnStatus {
    classify(&shapes::turn_result(result), None)
}

/// `api_error`: the kind of the failed request the turn showed before its `result`.
fn classify(turn: &shapes::TurnResult, api_error: Option<&str>) -> TurnStatus {
    if turn.reason.is_some_and(|r| r.starts_with("aborted")) {
        return TurnStatus::Interrupted;
    }
    if turn.subtype == "success" && !turn.is_error {
        return TurnStatus::Completed;
    }
    // Without a reason, only an error text tells a turn that broke from one the user stopped.
    if turn.subtype == "error_during_execution" && turn.reason.is_none() && !turn.startup_failure && turn.text.is_empty() {
        return TurnStatus::Interrupted;
    }
    let text = turn.text.to_lowercase();
    let says = |any: &[&str]| any.iter().any(|s| text.contains(s));
    // The server is busy, whatever the request's error kind says.
    let busy = says(&["not your usage limit"]);
    let kind = if !busy && (api_error == Some("rate_limit") || says(LIMIT_TEXTS)) {
        FailKind::Limit
    } else if matches!(api_error, Some("authentication_failed" | "oauth_org_not_allowed")) || says(AUTH_TEXTS) {
        FailKind::Auth
    } else {
        FailKind::Provider
    };
    let message = [turn.text.as_str(), turn.reason.unwrap_or_default(), turn.subtype].into_iter().find(|s| !s.is_empty());
    TurnStatus::Failed { kind, message: message.unwrap_or_default().to_string() }
}

/// Lowercase. The last three are from the CLI's own texts for a limit that was reached.
const LIMIT_TEXTS: &[&str] = &["usage limit", "rate_limit", "you've hit your", "you've reached your", "out of usage"];
const AUTH_TEXTS: &[&str] = &["/login", "authentication", "invalid api key"];

/// The totals per model of a `modelUsage` object: the one of a `result`, or of the `cost-state` line at the end of a session
/// file, which is what a process that resumes the session goes on from.
pub fn model_totals(model_usage: &Value) -> UsageTotals {
    shapes::totals(model_usage)
}

/// A `usage` event per model the turn used. `prev` holds the totals of the `result` before and takes the new ones. The flag
/// says that a total went down: the CLI counts from zero again, so that model's numbers are the turn's own.
pub fn usage_events(result: &Value, prev: &mut UsageTotals, mode: UsageMode) -> (Vec<ThreadEvent>, bool) {
    let mut reset = false;
    let mut out = Vec::new();
    for (model, now) in model_totals(&result["modelUsage"]) {
        let turn = match (mode, prev.get(&model)) {
            (UsageMode::Cumulative, Some(before)) => since(&now, before).unwrap_or_else(|| {
                reset = true;
                now.clone()
            }),
            _ => now.clone(),
        };
        out.extend(usage_event(&model, turn));
        if mode == UsageMode::Cumulative {
            prev.insert(model, now);
        }
    }
    (out, reset)
}

const COUNTS: [fn(&mut TokenCounts) -> &mut Option<u64>; 6] = [
    |t| &mut t.input_uncached,
    |t| &mut t.input_cached,
    |t| &mut t.cache_write_5m,
    |t| &mut t.cache_write_1h,
    |t| &mut t.output,
    |t| &mut t.reasoning,
];

/// `now` minus `before`, `None` when any total is lower.
fn since(now: &ModelTotals, before: &ModelTotals) -> Option<ModelTotals> {
    let (mut turn, mut old) = (now.clone(), before.clone());
    for field in COUNTS {
        if let Some(n) = field(&mut turn.tokens) {
            *n = n.checked_sub(field(&mut old.tokens).unwrap_or(0))?;
        }
    }
    if let Some(cost) = &mut turn.cost_usd {
        *cost -= before.cost_usd.unwrap_or(0.0);
        // Sums of floats differ in their last digits.
        if *cost < -1e-9 {
            return None;
        }
        *cost = cost.max(0.0);
    }
    Some(turn)
}

fn usage_event(model: &str, mut turn: ModelTotals) -> Option<ThreadEvent> {
    let used = COUNTS.iter().any(|field| field(&mut turn.tokens).is_some_and(|n| n > 0));
    (used || turn.cost_usd.is_some_and(|c| c > 1e-9)).then(|| ThreadEvent::Usage {
        turn_id: no_turn(),
        model: model.to_string(),
        tokens: turn.tokens,
        reported_cost_usd: turn.cost_usd,
        source: UsageEventSource::Result,
        cost_usd: None,
        cost_source: None,
    })
}

/// The input line of a user message: paths become ` @<path>` mentions, images base64 blocks.
pub fn encode_user(input: &UserInput) -> Result<String, ChatError> {
    let mut text = input.text.clone();
    let mut images = Vec::new();
    for a in &input.attachments {
        match a.kind {
            AttachmentKind::Path => {
                if !text.is_empty() {
                    text.push(' ');
                }
                text.push('@');
                text.push_str(&a.path);
            }
            AttachmentKind::Image => images.push(image_block(&a.path)?),
        }
    }
    let mut content = Vec::new();
    // The API takes no empty text block.
    if !text.is_empty() || images.is_empty() {
        content.push(json!({ "type": "text", "text": text }));
    }
    content.extend(images);
    Ok(json!({ "type": "user", "message": { "role": "user", "content": content } }).to_string())
}

fn image_block(path: &str) -> Result<Value, ChatError> {
    let refused = |why: String| ChatError::new(ChatErrorCode::Refused, format!("{path}: {why}"));
    let file = std::fs::File::open(path).map_err(|e| refused(e.to_string()))?;
    let mut bytes = Vec::new();
    // One byte more than allowed, so a file that grows is caught too.
    file.take(IMAGE_MAX + 1).read_to_end(&mut bytes).map_err(|e| refused(e.to_string()))?;
    if bytes.len() as u64 > IMAGE_MAX {
        return Err(refused("the image is larger than 5 MB".into()));
    }
    // The API refuses an image whose type is not what its bytes say.
    let media_type = match &bytes[..] {
        [0x89, b'P', b'N', b'G', ..] => "image/png",
        [0xff, 0xd8, 0xff, ..] => "image/jpeg",
        [b'G', b'I', b'F', b'8', ..] => "image/gif",
        [b'R', b'I', b'F', b'F', _, _, _, _, b'W', b'E', b'B', b'P', ..] => "image/webp",
        _ => return Err(refused("not a PNG, JPEG, GIF or WebP image".into())),
    };
    let data = base64::engine::general_purpose::STANDARD.encode(&bytes);
    Ok(json!({ "type": "image", "source": { "type": "base64", "media_type": media_type, "data": data } }))
}

#[cfg(test)]
#[path = "map_tests.rs"]
mod tests;
