//! Claude's stream-json, line by line, as chat events; and a user message as its input line. The names of the format live in
//! `shapes.rs`; here is what a frame means for the thread. A line nobody knows is counted, never an error.
//!
//! One mapper lives as long as one process. Turn ids stay empty and text items get `local:<message id>:<block index>` ids:
//! the thread actor fills them in.
use std::collections::{BTreeMap, VecDeque};
use std::path::{Path, PathBuf};

use serde_json::{Value, json};
use unimux_core::time::now_ms;
use unimux_core::usage::TokenCounts;
use unimux_providers::ProviderId;

use super::shapes::{self, Assistant, Block, Edit, FileOutput, Frame, StreamEvent, TaskChange, TextKind, Tool, ToolResult};
use crate::adapter::{AdapterCaps, Attachment, AttachmentKind, ChatError, UserInput};
use crate::aside::{compact_failed, compact_unsure, compacted};
use crate::content::{DroppedLines, Finds, Found, Note, stem_of};
use crate::diff;
use crate::event::{refuses_model, *};
use crate::footprint;
use crate::ids::{ItemId, TurnId};
use crate::media::read_picture;
use crate::typed::name_first;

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
    images: Some(true),
    compact: None,
    side: None,
};

/// The end of a command's output that is kept.
const OUTPUT_TAIL: usize = 16 * 1024;
/// The start of a tool call's input and result that is kept.
const SUMMARY: usize = 2 * 1024;
/// The largest file read for a diff; a larger one shows only the changed text.
const DIFF_FILE_MAX: u64 = 4 * 1024 * 1024;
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
    /// The call of the subagent that made this one.
    parent: Option<String>,
    /// The file it only reads.
    reads: Option<String>,
    /// What it does to the task list; such a call shows only as the plan.
    task: Option<TaskChange>,
}

/// A message sent into a turn. The CLI reads it between the results of the tools and its next request.
struct Steered {
    /// The CLI names it by this.
    id: String,
    input: UserInput,
    /// A tool of the main session returned since.
    is_due: bool,
}

/// Whether `call` was made inside a subagent, at any depth, that `is` accepts.
fn is_inside(calls: &[OpenCall], call: &OpenCall, is: impl Fn(&OpenCall) -> bool) -> bool {
    let mut parent = call.parent.as_deref();
    // A chain cannot be longer than the calls it goes through.
    for _ in calls {
        let Some(of) = parent.and_then(|id| calls.iter().find(|c| c.item.id.0 == id)) else { return false };
        if is(of) {
            return true;
        }
        parent = of.parent.as_deref();
    }
    false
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
    /// The task list of the main session, by task id.
    tasks: Vec<(String, PlanStep)>,
    /// Whether `tasks` is the whole list; `None` in a resumed process until its first new task tells.
    whole_list: Option<bool>,
    /// The kind of the turn's failed API request.
    api_error: Option<String>,
    /// Set by a `result`: who starts the next turn when the actor did not.
    next_origin: Option<TurnOrigin>,
    /// The messages the user sent into a turn and the CLI has not read yet, as far as its output tells, the oldest first.
    unread: VecDeque<Steered>,
    /// Whether a message was ever sent into a turn of this session.
    has_steered: bool,
    /// Those of them the CLI gave back with a stop: it will not read them any more.
    given_back: Vec<UserInput>,
    /// The CLI was asked to stop and to give back what it has not read; it has not answered yet.
    is_stopping: bool,
    /// After that stop the CLI goes on with a message it was to give back.
    goes_on: bool,
    limits: Vec<LimitWindow>,
    /// The thread was told of an activity and not of its end.
    is_active: bool,
    caps: AdapterCaps,
    /// How full the conversation is, as the CLI said last. Its window and its limit stay for the messages of the next turn.
    context: Option<ContextUse>,
    /// The turn is the summary the user asked for, and the CLI has not said how it went.
    is_compacting: bool,
    finds: Finds,
    dropped: DroppedLines,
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
            tasks: Vec::new(),
            whole_list: Some(true),
            api_error: None,
            next_origin: None,
            unread: VecDeque::new(),
            has_steered: false,
            given_back: Vec::new(),
            is_stopping: false,
            goes_on: false,
            limits: Vec::new(),
            is_active: false,
            caps: CAPS,
            context: None,
            is_compacting: false,
            finds: Finds::default(),
            dropped: DroppedLines::default(),
            unknown: BTreeMap::new(),
        }
    }

    /// The process resumes a session, which may have tasks from before.
    pub fn resumed(&mut self) {
        self.whole_list = None;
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

    /// The bytes of the tool calls that wait for their result and of the task list.
    pub fn buffered_bytes(&self) -> usize {
        let calls: usize = self.calls.iter().map(|c| c.tool.capacity() + footprint::item(&c.item)).sum();
        calls + self.tasks.iter().map(|(id, step)| id.capacity() + step.text.capacity()).sum::<usize>()
    }

    /// The message `input` went into the running turn as `id`.
    pub(super) fn steered(&mut self, id: String, input: UserInput) {
        self.unread.push_back(Steered { id, input, is_due: false });
        self.has_steered = true;
    }

    /// How many messages the CLI has not read yet.
    pub(super) fn unread(&self) -> usize {
        self.given_back.len() + self.unread.len()
    }

    /// Takes the messages that the CLI will not read any more: those it gave back, and all of them once it `is_gone`.
    pub(super) fn take_unread(&mut self, is_gone: bool) -> Vec<UserInput> {
        let mut taken = std::mem::take(&mut self.given_back);
        if is_gone {
            taken.extend(self.unread.drain(..).map(|steered| steered.input));
        }
        taken
    }

    /// The CLI is asked to stop. Whether it has to give messages back.
    pub(super) fn stopping(&mut self) -> bool {
        self.is_stopping = !self.unread.is_empty();
        self.is_stopping
    }

    /// The next turn is the summary the user asked for.
    pub(super) fn compacting(&mut self) {
        self.is_compacting = true;
    }

    /// The CLI answers no side questions: the session, which `started` as that, says so.
    pub(super) fn has_no_side(&mut self, started: &(String, Option<String>)) -> ThreadEvent {
        self.caps.side = Some(false);
        let (id, model) = match &self.session_id {
            Some(id) => (id, &self.model),
            None => (&started.0, &started.1),
        };
        ThreadEvent::SessionReady {
            provider_session_id: id.clone(),
            model: model.clone(),
            cwd: self.cwd.to_string_lossy().into_owned(),
            capabilities: self.caps,
        }
    }

    /// The CLI said how full the conversation is.
    pub(super) fn context_told(&mut self, context: ContextUse) -> ThreadEvent {
        self.context = Some(context);
        ThreadEvent::Context { context: Some(context) }
    }

    /// Whether the CLI goes on with a message after the stop, as one does that knows no way to give it back.
    pub(super) fn goes_on(&self) -> bool {
        self.goes_on
    }

    /// The answer to a stop. What the CLI does not name it has read.
    fn on_stopped(&mut self, cancelled: &[&str]) {
        if std::mem::take(&mut self.is_stopping) {
            let unread = self.unread.drain(..).filter(|steered| cancelled.contains(&steered.id.as_str()));
            self.given_back.extend(unread.map(|steered| steered.input));
        }
    }

    fn count(&mut self, name: &str) {
        let name = head(name, 64);
        let name = if self.unknown.len() < UNKNOWN_NAMES || self.unknown.contains_key(name) { name } else { "other" };
        *self.unknown.entry(name.to_string()).or_default() += 1;
    }

    /// How many lines the reader of stdout dropped for their length so far.
    pub(super) fn count_dropped(&mut self, lines: u64) {
        self.dropped.count(lines);
    }

    /// The pictures that go with `event`, one of those the last line gave.
    pub(super) fn take_found(&mut self, event: &ThreadEvent) -> Found {
        self.finds.take(event)
    }

    /// The events of one line of stdout. Their pictures wait in [`Self::take_found`].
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
            Frame::ToolResults(results) => results.into_iter().filter_map(|r| self.on_tool_result(r)).collect(),
            Frame::TaskEnded { tool_use_id, failed } => self.on_task_ended(tool_use_id, failed),
            Frame::Activity(activity) => self.on_activity(activity).into_iter().collect(),
            Frame::Compacted { before, after } => self.compact_told(compacted(before, after)),
            Frame::CompactFailed(why) => self.compact_told(compact_failed(why)),
            Frame::RateLimit(info) => self.on_limit(info),
            Frame::Result(result) => self.on_result(result),
            Frame::Stopped(cancelled) => {
                if let Some(cancelled) = cancelled {
                    self.on_stopped(&cancelled);
                }
                Vec::new()
            }
            Frame::Quiet => Vec::new(),
            Frame::Unknown(name) => {
                self.count(&name);
                Vec::new()
            }
        }
    }

    fn on_activity(&mut self, activity: Activity) -> Option<ThreadEvent> {
        let is_active = activity != Activity::None;
        // Every request has a status line; only the end of something is worth an event.
        let is_news = std::mem::replace(&mut self.is_active, is_active) || is_active;
        is_news.then_some(ThreadEvent::Activity { activity })
    }

    /// The CLI said how a summary went, one the user asked for or its own.
    fn compact_told(&mut self, notice: ThreadEvent) -> Vec<ThreadEvent> {
        self.is_compacting = false;
        self.on_activity(Activity::None).into_iter().chain([notice]).collect()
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
                capabilities: self.caps,
            });
        }
        if let Some(origin) = self.next_origin.take() {
            // The turn is about the oldest one.
            self.unread.pop_front();
            out.push(ThreadEvent::TurnStarted { turn_id: no_turn(), origin });
        }
        out
    }

    /// Makes `id` the current message (a message without an id goes on with the current one).
    fn open_message(&mut self, id: Option<&str>) {
        if let Some(id) = id.filter(|id| *id != self.message) {
            self.message = id.to_string();
            self.blocks.clear();
            // The answer to a stop knows better.
            self.unread.retain(|steered| self.is_stopping || !steered.is_due);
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
        let nested = message.parent.is_some();
        if !nested {
            if let Some(kind) = message.error {
                // The CLI's own text for a failed request: the turn ends with it.
                self.api_error = Some(kind.to_string());
                return Vec::new();
            }
            self.open_message(message.message_id);
        }
        let mut out = Vec::new();
        // A subagent has a conversation of its own.
        if !nested
            && let Some(used) = message.read
            && let Some(known) = self.context.filter(|known| known.used != used)
        {
            out.push(self.context_told(ContextUse { used, ..known }));
        }
        for block in &message.blocks {
            match *block {
                // What a subagent says stays inside it: its card shows the task, the main session the outcome.
                Block::Text { .. } if nested => {}
                Block::Text { kind, text } => out.extend(self.finish_text(kind, text)),
                Block::ToolUse { id, name, input } => {
                    if !nested {
                        self.take_block(None);
                    }
                    if !self.calls.iter().any(|c| c.item.id.0 == id) {
                        let item = item(ItemId(id.to_string()), now_ms(), self.call_body(name, input));
                        let task = shapes::task_change(name, input).filter(|change| !nested && self.knows(change));
                        if task.is_none() {
                            out.push(ThreadEvent::ItemStarted { item: item.clone() });
                        }
                        let parent = message.parent.map(str::to_string);
                        let reads = shapes::read_file(name, input).map(str::to_string);
                        self.calls.push(OpenCall { tool: name.to_string(), item, background: false, parent, reads, task });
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
            input_summary: match name {
                _ if input.is_null() => String::new(),
                "AskUserQuestion" if server.is_none() => asked(input),
                _ => summary(&name_first(name, &input.to_string())),
            },
            result_summary: None,
            is_error: false,
            action: None,
            media: Vec::new(),
        };
        match shapes::tool(name, input) {
            Tool::Command { command } => ItemBody::Command {
                command: command.to_string(),
                cwd: self.cwd.to_string_lossy().into_owned(),
                exit_code: None,
                output_tail: String::new(),
                duration_ms: None,
                is_error: false,
                media: Vec::new(),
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

    fn on_tool_result(&mut self, mut result: ToolResult) -> Option<ThreadEvent> {
        let at = self.calls.iter().position(|c| c.item.id.0 == result.id && !c.background)?;
        if !result.is_error
            && matches!(self.calls[at].item.body, ItemBody::Subagent { .. })
            && shapes::runs_in_background(result.output)
        {
            self.calls[at].background = true;
            return None;
        }
        let call = self.calls.remove(at);
        if call.parent.is_none() {
            self.unread.iter_mut().for_each(|steered| steered.is_due = true);
        }
        if let Some(plan) = self.change_tasks(&call, &result) {
            return Some(plan);
        }
        let (id, tool, reads) = (call.item.id.clone(), call.tool.clone(), call.reads.clone());
        let done = finish_call(call, &result);
        let found = std::mem::take(&mut result.found);
        self.finds.add(
            &id,
            match &reads {
                Some(path) => found.called(&stem_of(path), MediaOrigin::Viewed),
                None => found.called(tool.rsplit("__").next().unwrap_or(&tool), MediaOrigin::ToolResult),
            },
        );
        Some(done)
    }

    /// Whether `change` can show as a plan: a resumed process does not know the older tasks, and a plan with a part of the
    /// list would tell a lie.
    fn knows(&self, change: &TaskChange) -> bool {
        match change {
            TaskChange::Add { .. } => self.whole_list != Some(false),
            TaskChange::Set { id, .. } | TaskChange::Remove { id } => self.tasks.iter().any(|(known, _)| known == id),
        }
    }

    /// The plan after a call of the task tools that worked: one card per turn, which every change updates.
    fn change_tasks(&mut self, call: &OpenCall, result: &ToolResult) -> Option<ThreadEvent> {
        let change = call.task.as_ref().filter(|_| !result.is_error && result.output["success"] != false)?;
        match change {
            TaskChange::Add { text } => {
                let id = shapes::created_task(result)?;
                // The ids count from 1: a later one follows tasks this process has not seen.
                if !*self.whole_list.get_or_insert(id == "1") {
                    return None;
                }
                let step = PlanStep { text: text.clone(), status: PlanStepStatus::Pending };
                self.tasks.push((id.to_string(), step));
            }
            TaskChange::Set { id, text, status } => {
                let (_, step) = self.tasks.iter_mut().find(|(known, _)| known == id)?;
                step.text = text.clone().unwrap_or_else(|| std::mem::take(&mut step.text));
                step.status = status.unwrap_or(step.status);
            }
            TaskChange::Remove { id } => self.tasks.retain(|(known, _)| known != id),
        }
        let steps = self.tasks.iter().map(|(_, step)| step.clone()).collect();
        let mut plan = item(ItemId("local:plan".into()), call.item.started_at, ItemBody::Plan { steps });
        plan.ended_at = Some(now_ms());
        Some(ThreadEvent::ItemCompleted { item: plan })
    }

    fn on_task_ended(&mut self, tool_use_id: &str, failed: bool) -> Vec<ThreadEvent> {
        let is_ended = |c: &OpenCall| c.item.id.0 == tool_use_id;
        if !self.calls.iter().any(|c| c.background && is_ended(c)) {
            return Vec::new();
        }
        // Its open calls end with it, unless a subagent it started goes on.
        let left = |c: &OpenCall| {
            is_inside(&self.calls, c, is_ended)
                && !c.background
                && !is_inside(&self.calls, c, |of| of.background && !is_ended(of))
        };
        let cut: Vec<bool> = self.calls.iter().map(left).collect();
        let mut out = self.cut_calls(&cut, false);
        let result = ToolResult { is_error: failed, ..ToolResult::none(tool_use_id) };
        let ended = self.calls.iter().position(is_ended).map(|at| self.calls.remove(at));
        out.extend(ended.map(|call| finish_call(call, &result)));
        out
    }

    /// Fails the calls marked in `cut`: they never get a result. `is_lost`: a line that was dropped may have been one.
    fn cut_calls(&mut self, cut: &[bool], is_lost: bool) -> Vec<ThreadEvent> {
        let no_result = ToolResult { is_error: true, ..ToolResult::none("") };
        let (gone, open): (Vec<_>, Vec<_>) = std::mem::take(&mut self.calls).into_iter().zip(cut).partition(|(_, cut)| **cut);
        self.calls = open.into_iter().map(|(call, _)| call).collect();
        for (call, _) in gone.iter().filter(|_| is_lost) {
            self.finds.add(&call.item.id, Note::NotReceived.into());
        }
        gone.into_iter().map(|(call, _)| finish_call(call, &no_result)).collect()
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
        // What an interrupt or an error cut; a background subagent and its calls go on.
        let cut = |c: &OpenCall| !c.background && !is_inside(&self.calls, c, |of| of.background);
        let cut: Vec<bool> = self.calls.iter().map(cut).collect();
        let is_lost = self.dropped.turn_over();
        let mut out = self.cut_calls(&cut, is_lost);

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
        // VERIFIED with 2.1.358: with nothing to sum up the turn ends well, and its text says "Error: No messages to compact".
        // One that ends well without a boundary summed nothing up that we know of.
        if std::mem::take(&mut self.is_compacting) && status == TurnStatus::Completed {
            out.push(turn.text.strip_prefix("Error:").map_or_else(|| compact_unsure(&turn.text), compact_failed));
        }
        out.push(ThreadEvent::TurnEnded { turn_id: no_turn(), status, duration_ms: turn.duration_ms });
        // The CLI says how many it still has.
        let read = self.unread.len().saturating_sub(usize::try_from(turn.queued).unwrap_or(usize::MAX));
        self.unread.drain(..read);
        // It counts entries of its own as well: once all of ours are read, the next turn is about none of them.
        let is_queue = turn.queued > 0 && (!self.unread.is_empty() || !self.has_steered);
        if std::mem::take(&mut self.is_stopping) && !self.unread.is_empty() {
            self.given_back.extend(self.unread.drain(..).map(|steered| steered.input));
            self.goes_on = true;
        }
        self.next_origin = Some(if is_queue { TurnOrigin::Queue } else { TurnOrigin::Agent });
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
        TextKind::Text => ItemBody::AgentMessage { text, media: Vec::new() },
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
            ItemBody::Command {
                command,
                cwd,
                exit_code,
                output_tail: tail(&output).to_string(),
                duration_ms: Some(took),
                // A call that was cut has no word about how it ended.
                is_error: result.is_error && !result.content.is_empty(),
                media: Vec::new(),
            }
        }
        // Nothing was written: a change would tell a lie, so the card becomes the failed call.
        ItemBody::FileChange { changes } if result.is_error => ItemBody::ToolCall {
            server: None,
            name: tool,
            input_summary: changes.into_iter().map(|c| c.path).collect::<Vec<_>>().join(", "),
            result_summary: result_text(),
            is_error: true,
            action: None,
            media: Vec::new(),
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
        ItemBody::ToolCall { server, name, input_summary, .. } => ItemBody::ToolCall {
            server,
            name,
            input_summary,
            result_summary: result_text(),
            is_error: result.is_error,
            action: None,
            media: Vec::new(),
        },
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
    cut(text, SUMMARY)
}

/// The input of `AskUserQuestion` with the texts of its questions alone: the choices are long, and the card reads the questions
/// from it as JSON, which a cut would break.
fn asked(input: &Value) -> String {
    let questions: Vec<&str> =
        input["questions"].as_array().into_iter().flatten().filter_map(|q| q["question"].as_str()).collect();
    if questions.is_empty() {
        return summary(&input.to_string());
    }
    let cap = SUMMARY / questions.len();
    let texts: Vec<Value> = questions.into_iter().map(|text| json!({ "question": cut(text, cap) })).collect();
    json!({ "questions": texts }).to_string()
}

fn cut(text: &str, cap: usize) -> String {
    let start = head(text, cap);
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
    let message = message.unwrap_or_default().to_string();
    // Its other kinds stand for every bad request.
    let model_refused = kind == FailKind::Provider && (api_error == Some("model_not_found") || refuses_model(&message));
    TurnStatus::Failed { kind, message, model_refused }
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

/// The input line of a user message: paths become ` @<path>` mentions, images base64 blocks. `id` is for one that goes into a
/// turn: the CLI names it by that when it gives it back.
pub fn encode_user(input: &UserInput, id: Option<&str>) -> Result<String, ChatError> {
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
            AttachmentKind::Image => images.push(image_block(a)?),
        }
    }
    let mut content = Vec::new();
    // The API takes no empty text block.
    if !text.is_empty() || images.is_empty() {
        content.push(json!({ "type": "text", "text": text }));
    }
    content.extend(images);
    let mut line = json!({ "type": "user", "message": { "role": "user", "content": content } });
    if let Some(id) = id {
        line["uuid"] = json!(id);
    }
    Ok(line.to_string())
}

fn image_block(attachment: &Attachment) -> Result<Value, ChatError> {
    let picture = read_picture(attachment, Path::new(""))?;
    Ok(json!({ "type": "image", "source": { "type": "base64", "media_type": picture.mime, "data": picture.base64 } }))
}

#[cfg(test)]
#[path = "map_tests.rs"]
mod tests;
