//! One Codex thread's notifications as chat events. The parser is tolerant: a method or item type it does not know is
//! counted ([`CodexMapper::unknown_counts`]) and a missing field takes its empty value, nothing is fatal.
//!
//! Turn ids are left empty and the plan gets a `local:` item id; the thread actor fills them in.

use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::{Value, json};
use unimux_core::usage::TokenCounts;
use unimux_providers::ProviderId;

use super::approval::{self, COMMAND, ELICITATION, FILE_CHANGE, PERMISSIONS, Step, USER_INPUT};
use super::patch;
use crate::adapter::{AttachmentKind, ChatError, PermissionLevel, UserInput};
use crate::aside::compacted;
use crate::content::{self, Finds, Found, NewPicture, Note, PictureSource};
use crate::event::refuses_model;
use crate::event::{
    Activity, ApprovalRequest, ChatItem, ContextUse, FailKind, FileChangeEntry, ItemBody, LimitWindow, MediaOrigin, PlanStep,
    PlanStepStatus, SubagentStatus, ThreadEvent, TurnOrigin, TurnStatus, UsageEventSource, WebSearchResult,
};
use crate::footprint;
use crate::ids::{ItemId, TurnId};
use crate::media::picture_path;
use crate::typed::name_first;

pub use super::approval::decision_result;

/// Every method of the protocol the adapter calls, answers or reads.
pub const USED_METHODS: &[&str] = &[
    "initialize",
    "initialized",
    "thread/start",
    "thread/resume",
    "thread/read",
    "thread/fork",
    "thread/unsubscribe",
    "thread/compact/start",
    "turn/start",
    "turn/steer",
    "turn/interrupt",
    "model/list",
    "windowsSandbox/readiness",
    "account/read",
    "account/rateLimits/read",
    "error",
    "thread/started",
    "thread/closed",
    "thread/settings/updated",
    "model/rerouted",
    "turn/started",
    "turn/completed",
    "turn/plan/updated",
    "item/started",
    "item/completed",
    "item/agentMessage/delta",
    "item/plan/delta",
    "item/reasoning/summaryTextDelta",
    "item/commandExecution/outputDelta",
    "item/fileChange/patchUpdated",
    "thread/tokenUsage/updated",
    "account/rateLimits/updated",
    COMMAND,
    FILE_CHANGE,
    PERMISSIONS,
    USER_INPUT,
    ELICITATION,
];

/// Notifications that say nothing a chat event could show.
const IGNORED_METHODS: &[&str] = &[
    "thread/status/changed",
    "thread/name/updated",
    "turn/diff/updated",
    "item/reasoning/summaryPartAdded",
    "item/fileChange/outputDelta",
    "item/commandExecution/terminalInteraction",
    "item/mcpToolCall/progress",
    "serverRequest/resolved",
    "mcpServer/startupStatus/updated",
    "account/updated",
    "skills/changed",
];

/// How much of a command's output is kept, from its end.
const OUTPUT_TAIL: usize = 16 * 1024;
const INPUT_SUMMARY_CHARS: usize = 500;
const RESULT_SUMMARY_CHARS: usize = 2_000;
const PLAN_ITEM: &str = "local:plan";
/// The item type of a conversation that is made shorter.
const COMPACTION: &str = "contextCompaction";

/// An item that has started and not completed, with the text streamed so far.
struct OpenItem {
    item: ChatItem,
    /// The part of a reasoning summary the last delta belonged to.
    part: u64,
    /// What `item` has only a part of, for the approval that may ask about it: the server's list of a file change whose diffs
    /// are cut, or the arguments of a call to an MCP server.
    full: Option<Value>,
}

/// `changes` when one of `entries`, made from them, is cut.
fn when_cut(changes: &Value, entries: &[FileChangeEntry]) -> Option<Value> {
    entries.iter().any(|entry| entry.truncated).then(|| changes.clone())
}

/// The counts of a `TokenUsageBreakdown` that a usage event carries.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
struct Tokens {
    input: u64,
    cached: u64,
    output: u64,
    reasoning: u64,
}

impl Tokens {
    fn read(breakdown: &Value) -> Option<Tokens> {
        let count = |key: &str| breakdown[key].as_u64().unwrap_or(0);
        breakdown.is_object().then(|| Tokens {
            input: count("inputTokens"),
            cached: count("cachedInputTokens"),
            output: count("outputTokens"),
            reasoning: count("reasoningOutputTokens"),
        })
    }

    /// `self - before`; `None` when a count went down (the server started to count anew).
    fn since(self, before: Tokens) -> Option<Tokens> {
        Some(Tokens {
            input: self.input.checked_sub(before.input)?,
            cached: self.cached.checked_sub(before.cached)?,
            output: self.output.checked_sub(before.output)?,
            reasoning: self.reasoning.checked_sub(before.reasoning)?,
        })
    }
}

/// Maps the notifications of one Codex thread. Its state is that of the loaded thread: one mapper per thread and process.
pub struct CodexMapper {
    clock: fn() -> i64,
    /// The CODEX_HOME of the session: Codex saves the pictures it makes there.
    home: Option<PathBuf>,
    finds: Finds,
    model: String,
    /// The provider's id of the running turn.
    turn: Option<String>,
    open: Vec<OpenItem>,
    /// When the plan of this turn was first shown.
    plan_since: Option<i64>,
    /// The items of the subagents, by the id of the agent's thread.
    agents: HashMap<String, ChatItem>,
    /// The thread's token total the server reported last.
    usage_total: Option<Tokens>,
    /// The usage the server repeats for a resumed thread belongs to earlier turns.
    usage_is_history: bool,
    /// How full the conversation is, as the server said last.
    context: Option<ContextUse>,
    /// The same as the summary began that runs.
    before_summary: Option<u64>,
    /// The last `error` notification of the turn, for a turn that fails without one of its own.
    last_error: Value,
    /// The failed requests since the last item.
    retries: u32,
    /// The primary and the secondary window; an update may leave one out.
    limits: [Option<LimitWindow>; 2],
    unknown: BTreeMap<String, u64>,
}

impl Default for CodexMapper {
    fn default() -> CodexMapper {
        CodexMapper::new()
    }
}

impl CodexMapper {
    pub fn new() -> CodexMapper {
        CodexMapper {
            clock: unix_ms,
            home: None,
            finds: Finds::default(),
            model: String::new(),
            turn: None,
            open: Vec::new(),
            plan_since: None,
            agents: HashMap::new(),
            usage_total: None,
            usage_is_history: false,
            context: None,
            before_summary: None,
            last_error: Value::Null,
            retries: 0,
            limits: [None, None],
            unknown: BTreeMap::new(),
        }
    }

    /// For a thread opened with `thread/resume` or `thread/fork`: token usage reported before its first turn is the
    /// baseline of the next one, not usage of its own.
    pub fn resumed() -> CodexMapper {
        CodexMapper { usage_is_history: true, ..CodexMapper::new() }
    }

    /// For a session whose CODEX_HOME is `home`.
    pub fn in_home(self, home: PathBuf) -> CodexMapper {
        CodexMapper { home: Some(home), ..self }
    }

    #[cfg(test)]
    fn at(self, clock: fn() -> i64) -> CodexMapper {
        CodexMapper { clock, ..self }
    }

    /// The model of the thread (`model` of the `thread/start` result): usage events carry it. Later changes come with the
    /// notifications.
    pub fn set_model(&mut self, model: &str) {
        self.model = model.to_string();
    }

    /// The provider's id of the running turn: `turn/steer` needs it as `expectedTurnId`, `turn/interrupt` as `turnId`.
    pub fn active_turn(&self) -> Option<&str> {
        self.turn.as_deref()
    }

    /// How often each unknown method (`item:<type>` for an item) arrived.
    pub fn unknown_counts(&self) -> &BTreeMap<String, u64> {
        &self.unknown
    }

    /// The bytes of the items that are not finished.
    pub fn buffered_bytes(&self) -> usize {
        let full: usize = self.open.iter().filter_map(|o| o.full.as_ref()).map(footprint::serialized).sum();
        full + self.open.iter().map(|o| &o.item).chain(self.agents.values()).map(footprint::item).sum::<usize>()
    }

    /// The pictures that go with `event`, one of those the last notification gave.
    pub(super) fn take_found(&mut self, event: &ThreadEvent) -> Found {
        self.finds.take(event)
    }

    /// The events of one message of the server. Their pictures wait in [`Self::take_found`].
    pub fn on_notification(&mut self, method: &str, params: &Value) -> Vec<ThreadEvent> {
        match method {
            "turn/started" => self.turn_started(&params["turn"]),
            "turn/completed" => self.turn_completed(&params["turn"]),
            "item/started" => self.item_started(&params["item"], &params["startedAtMs"]),
            "item/completed" => self.item_completed(&params["item"], &params["completedAtMs"]),
            "item/agentMessage/delta" | "item/plan/delta" => self.text_delta(params),
            "item/reasoning/summaryTextDelta" => self.reasoning_delta(params),
            "item/commandExecution/outputDelta" => self.output_delta(params),
            "item/fileChange/patchUpdated" => {
                let id = params["itemId"].as_str().unwrap_or("");
                if let Some(open) = self.open_item(id)
                    && let ItemBody::FileChange { changes } = &mut open.item.body
                {
                    *changes = patch::entries(&params["changes"]);
                    open.full = when_cut(&params["changes"], changes);
                }
                Vec::new()
            }
            "turn/plan/updated" => self.plan(&params["plan"]),
            "thread/tokenUsage/updated" => self.usage(&params["tokenUsage"]),
            "account/rateLimits/updated" => self.rate_limits(&params["rateLimits"]),
            "error" => {
                self.last_error = params["error"].clone();
                self.retry(params)
            }
            "thread/started" => self.model_changed(&params["thread"]["model"]),
            "thread/settings/updated" => self.model_changed(&params["threadSettings"]["model"]),
            "model/rerouted" => self.model_changed(&params["toModel"]),
            _ => {
                if !IGNORED_METHODS.contains(&method) {
                    self.count_unknown(method.to_string());
                }
                Vec::new()
            }
        }
    }

    /// The question a server request puts to the user, under a request id of its own; `None` for any other method.
    pub fn approval_for(&self, method: &str, params: &Value) -> Option<ApprovalRequest> {
        let id = params["itemId"].as_str().unwrap_or("");
        let open = self.open.iter().find(|o| o.item.id.0 == id);
        let full = open.and_then(|o| o.full.as_ref());
        let step = match (open.map(|o| &o.item.body), full) {
            (Some(ItemBody::FileChange { changes }), full) => Step::Edit { changes, full },
            (Some(ItemBody::ToolCall { server: Some(server), name, .. }), Some(input)) => {
                Step::Call { server, tool: name, input }
            }
            _ => Step::Unknown,
        };
        approval::request_for(method, params, step)
    }

    fn count_unknown(&mut self, name: String) {
        *self.unknown.entry(name).or_default() += 1;
    }

    fn model_changed(&mut self, model: &Value) -> Vec<ThreadEvent> {
        if let Some(model) = model.as_str() {
            self.set_model(model);
        }
        Vec::new()
    }

    fn open_item(&mut self, id: &str) -> Option<&mut OpenItem> {
        self.open.iter_mut().find(|o| o.item.id.0 == id)
    }

    fn turn_started(&mut self, turn: &Value) -> Vec<ThreadEvent> {
        self.turn = turn["id"].as_str().map(str::to_string);
        self.plan_since = None;
        self.usage_is_history = false;
        self.last_error = Value::Null;
        self.retries = 0;
        // The actor has opened the turns it asked for and takes only one the provider started on its own from this event.
        vec![ThreadEvent::TurnStarted { turn_id: no_turn(), origin: TurnOrigin::Agent }]
    }

    fn turn_completed(&mut self, turn: &Value) -> Vec<ThreadEvent> {
        self.turn = None;
        self.plan_since = None;
        let now = (self.clock)();
        let mut events: Vec<ThreadEvent> = self.open.drain(..).filter_map(|open| cut_short(open.item, now)).collect();
        let last_error = self.last_error.take();
        let error = if turn["error"].is_object() { &turn["error"] } else { &last_error };
        let status = match turn["status"].as_str() {
            Some("interrupted") => TurnStatus::Interrupted,
            Some("failed") => failure(error),
            _ if turn["error"].is_object() => failure(error),
            _ => TurnStatus::Completed,
        };
        // 0: the actor measures the turn itself.
        let duration_ms = turn["durationMs"].as_u64().unwrap_or(0);
        events.push(ThreadEvent::TurnEnded { turn_id: no_turn(), status, duration_ms });
        events
    }

    /// An error after which Codex sends the request again. Only its text has the count: `Reconnecting... 2/5`.
    fn retry(&mut self, params: &Value) -> Vec<ThreadEvent> {
        if params["willRetry"] != true {
            return Vec::new();
        }
        self.retries += 1;
        let counts = params["error"]["message"].as_str().and_then(|text| {
            let (attempt, max) = text.rsplit(' ').next()?.split_once('/')?;
            Some((attempt.parse::<u32>().ok()?, max.parse::<u32>().ok()?)).filter(|(attempt, max)| (1..=*max).contains(attempt))
        });
        let (attempt, max) = counts.map_or((self.retries, None), |(attempt, max)| (attempt, Some(max)));
        vec![ThreadEvent::Activity { activity: Activity::Retry { attempt, max, next_at: None } }]
    }

    fn item_started(&mut self, item: &Value, at: &Value) -> Vec<ThreadEvent> {
        self.retries = 0;
        if item["type"] == COMPACTION {
            self.before_summary = self.context.map(|context| context.used);
            return vec![ThreadEvent::Activity { activity: Activity::Compacting }];
        }
        let at = at.as_i64().unwrap_or_else(self.clock);
        let Some((id, body, _)) = self.read_item(item, false) else { return self.agent_events(item, at) };
        let full = match &body {
            ItemBody::FileChange { changes } => when_cut(&item["changes"], changes),
            _ if item["type"] == "mcpToolCall" => Some(item["arguments"].clone()),
            _ => None,
        };
        let item = ChatItem { id, turn_id: no_turn(), started_at: at, ended_at: None, body };
        self.open.retain(|o| o.item.id != item.id);
        self.open.push(OpenItem { item: item.clone(), part: 0, full });
        vec![ThreadEvent::ItemStarted { item }]
    }

    fn item_completed(&mut self, item: &Value, at: &Value) -> Vec<ThreadEvent> {
        if item["type"] == COMPACTION {
            // The server counts what is left before it says that the summary is done, if it does at all.
            let after = self.context.map(|context| context.used).filter(|after| self.before_summary > Some(*after));
            let told = compacted(self.before_summary.take(), after);
            return vec![ThreadEvent::Activity { activity: Activity::None }, told];
        }
        let at = at.as_i64().unwrap_or_else(self.clock);
        let Some((id, mut body, found)) = self.read_item(item, true) else { return self.agent_events(item, at) };
        let open = self.open.iter().position(|o| o.item.id == id).map(|i| self.open.remove(i).item);
        let started_at = open.as_ref().map_or(at, |o| o.started_at);
        if let Some(open) = open {
            keep_streamed(&mut body, open.body);
        }
        if let (ItemBody::FileChange { changes }, Some("failed" | "declined")) = (&mut body, item["status"].as_str()) {
            // The item has no field for a patch that was not applied: it changed no file.
            changes.clear();
        }
        self.finds.add(&id, found);
        let row = ChatItem { id, turn_id: no_turn(), started_at, ended_at: Some(at), body };
        if let ItemBody::Subagent { .. } = row.body {
            return self.agent_spawned(row, item, at);
        }
        // The questions of a message stay open behind it.
        [Some(ThreadEvent::ItemCompleted { item: row }), approval::asked_in_message(item, at)].into_iter().flatten().collect()
    }

    /// The id and the body of an item and the pictures in it, which only one that `is_done` has; `None` for an item without a row
    /// of its own (an unknown type is counted).
    fn read_item(&mut self, item: &Value, is_done: bool) -> Option<(ItemId, ItemBody, Found)> {
        let mut found = Found::default();
        let text = |key: &str| item[key].as_str().unwrap_or("").to_string();
        let body = match item["type"].as_str().unwrap_or("") {
            // The `plan` item is the text of a proposed plan; the steps of a running one come with `turn/plan/updated`.
            "agentMessage" | "plan" => ItemBody::AgentMessage { text: text("text"), media: Vec::new() },
            "reasoning" => {
                let parts = |key: &str| {
                    let parts = item[key].as_array().into_iter().flatten().filter_map(Value::as_str);
                    parts.filter(|p| !p.is_empty()).collect::<Vec<_>>().join("\n\n")
                };
                let summary = parts("summary");
                ItemBody::Reasoning { text: if summary.is_empty() { parts("content") } else { summary } }
            }
            "commandExecution" => {
                let mut output_tail = text("aggregatedOutput");
                keep_tail(&mut output_tail);
                ItemBody::Command {
                    command: text("command"),
                    cwd: text("cwd"),
                    exit_code: item["exitCode"].as_i64().and_then(|c| i32::try_from(c).ok()),
                    output_tail,
                    duration_ms: item["durationMs"].as_u64(),
                    is_error: item["status"] == "failed",
                    media: Vec::new(),
                }
            }
            "fileChange" => ItemBody::FileChange { changes: patch::entries(&item["changes"]) },
            kind @ ("mcpToolCall" | "dynamicToolCall") => {
                let (server, content, error) = match kind {
                    "mcpToolCall" => (&item["server"], &item["result"]["content"], item["error"]["message"].as_str()),
                    _ => (&item["namespace"], &item["contentItems"], None),
                };
                let content = content::read(content);
                found = content.found.called(item["tool"].as_str().unwrap_or(""), MediaOrigin::ToolResult);
                tool_call(item, server.as_str(), content.text, error)
            }
            "imageView" => {
                if is_done {
                    found.pictures.push(self.viewed(&text("path")));
                }
                own_tool("view_image", text("path"), None, false)
            }
            "imageGeneration" => {
                let failed = item["failure"].is_object() || item["status"] == "failed";
                if is_done {
                    found = self.generated(item, failed);
                }
                // Where Codex keeps it: also the way to a picture that did not come here.
                let saved = item["savedPath"].as_str().filter(|path| !path.is_empty()).map(str::to_string);
                own_tool("image_generation", shorten(&text("revisedPrompt"), INPUT_SUMMARY_CHARS), saved, failed)
            }
            "webSearch" => ItemBody::WebSearch { query: search_query(item), results: search_results(&item["results"]) },
            "collabAgentToolCall" if item["tool"] == "spawnAgent" => ItemBody::Subagent {
                name: item["model"].as_str().unwrap_or("agent").to_string(),
                description: text("prompt"),
                status: if item["status"] == "failed" || item["status"] == "interrupted" {
                    SubagentStatus::Failed
                } else {
                    SubagentStatus::Running
                },
            },
            // The actor shows the user's message itself; the rest of the agent items change the row of their agent.
            "userMessage" | "collabAgentToolCall" | "subAgentActivity" => return None,
            other => {
                self.count_unknown(format!("item:{other}"));
                return None;
            }
        };
        match item["id"].as_str() {
            Some(id) => Some((ItemId(id.to_string()), body, found)),
            None => {
                self.count_unknown("item:no-id".into());
                None
            }
        }
    }

    /// A picture the agent looked at. Codex names only its path; the pictures of programs mostly lie in the temp folder.
    fn viewed(&self, path: &str) -> NewPicture {
        let mut also = vec![std::env::temp_dir()];
        if cfg!(target_os = "macos") {
            also.push("/tmp".into());
        }
        also.extend(self.home.clone());
        let from = PictureSource::File { path: path.to_string(), also, or: None };
        NewPicture { name: String::new(), origin: MediaOrigin::Viewed, from }
    }

    /// The picture of a finished `imageGeneration`: the file Codex saved, else the content in the item.
    fn generated(&self, item: &Value, failed: bool) -> Found {
        if failed {
            let is_limit = item["failure"]["type"] == "usageLimitExceeded";
            return if is_limit { Note::PictureLimit.into() } else { Found::default() };
        }
        let content = item["result"].as_str().filter(|data| !data.is_empty()).and_then(content::picture_bytes);
        let from = match (item["savedPath"].as_str(), content) {
            (Some(path), or) => PictureSource::File { path: path.to_string(), also: self.home.iter().cloned().collect(), or },
            (None, Some(bytes)) => PictureSource::Bytes(bytes),
            (None, None) => return Note::NoFile.into(),
        };
        let picture = NewPicture { name: "image".into(), origin: MediaOrigin::Generated, from };
        Found { pictures: vec![picture], notes: Vec::new() }
    }

    fn text_delta(&mut self, params: &Value) -> Vec<ThreadEvent> {
        let Some((id, delta)) = delta_of(params) else { return Vec::new() };
        let open = self.open_or_new(id, || ItemBody::AgentMessage { text: String::new(), media: Vec::new() });
        let ItemBody::AgentMessage { text, .. } = &mut open.item.body else { return Vec::new() };
        text.push_str(delta);
        vec![ThreadEvent::TextDelta { item_id: open.item.id.clone(), text: delta.to_string() }]
    }

    fn reasoning_delta(&mut self, params: &Value) -> Vec<ThreadEvent> {
        let Some((id, delta)) = delta_of(params) else { return Vec::new() };
        let part = params["summaryIndex"].as_u64().unwrap_or(0);
        let open = self.open_or_new(id, || ItemBody::Reasoning { text: String::new() });
        let ItemBody::Reasoning { text } = &mut open.item.body else { return Vec::new() };
        // The completed item joins its parts the same way.
        let new_part = part != open.part && !text.is_empty();
        let delta = if new_part { format!("\n\n{delta}") } else { delta.to_string() };
        open.part = part;
        text.push_str(&delta);
        vec![ThreadEvent::ReasoningDelta { item_id: open.item.id.clone(), text: delta }]
    }

    fn output_delta(&mut self, params: &Value) -> Vec<ThreadEvent> {
        let Some((id, delta)) = delta_of(params) else { return Vec::new() };
        let open = self.open_or_new(id, || ItemBody::Command {
            command: String::new(),
            cwd: String::new(),
            exit_code: None,
            output_tail: String::new(),
            duration_ms: None,
            is_error: false,
            media: Vec::new(),
        });
        let ItemBody::Command { output_tail, .. } = &mut open.item.body else { return Vec::new() };
        output_tail.push_str(delta);
        keep_tail(output_tail);
        vec![ThreadEvent::ItemDelta { item_id: open.item.id.clone(), output_tail: output_tail.clone() }]
    }

    /// The open item `id`; a delta may arrive without the start of its item.
    fn open_or_new(&mut self, id: &str, body: impl FnOnce() -> ItemBody) -> &mut OpenItem {
        let at = match self.open.iter().position(|o| o.item.id.0 == id) {
            Some(at) => at,
            None => {
                let (id, started_at) = (ItemId(id.to_string()), (self.clock)());
                let item = ChatItem { id, turn_id: no_turn(), started_at, ended_at: None, body: body() };
                self.open.push(OpenItem { item, part: 0, full: None });
                self.open.len() - 1
            }
        };
        &mut self.open[at]
    }

    /// Every update is a whole plan: the same item again with its new steps.
    fn plan(&mut self, plan: &Value) -> Vec<ThreadEvent> {
        let steps = plan.as_array().into_iter().flatten().map(|step| PlanStep {
            text: step["step"].as_str().unwrap_or("").to_string(),
            status: match step["status"].as_str() {
                Some("completed") => PlanStepStatus::Done,
                Some("inProgress") => PlanStepStatus::InProgress,
                _ => PlanStepStatus::Pending,
            },
        });
        let body = ItemBody::Plan { steps: steps.collect() };
        let now = (self.clock)();
        let started_at = *self.plan_since.get_or_insert(now);
        let item = ChatItem { id: ItemId(PLAN_ITEM.into()), turn_id: no_turn(), started_at, ended_at: Some(now), body };
        vec![ThreadEvent::ItemCompleted { item }]
    }

    /// A finished `spawnAgent` call: the row has no end while the agent runs, and later items about the agent change it.
    fn agent_spawned(&mut self, mut row: ChatItem, call: &Value, at: i64) -> Vec<ThreadEvent> {
        let ItemBody::Subagent { status, .. } = &mut row.body else { return Vec::new() };
        let thread = call["receiverThreadIds"][0].as_str();
        *status = match thread {
            Some(id) if *status == SubagentStatus::Running => {
                agent_status(&call["agentsStates"][id]["status"]).unwrap_or(SubagentStatus::Running)
            }
            _ => SubagentStatus::Failed,
        };
        row.ended_at = (*status != SubagentStatus::Running).then_some(at);
        if let Some(id) = thread {
            self.agents.insert(id.to_string(), row.clone());
        }
        vec![ThreadEvent::ItemCompleted { item: row }]
    }

    /// Items that only tell how an agent is doing: its row again when something changed.
    fn agent_events(&mut self, item: &Value, at: i64) -> Vec<ThreadEvent> {
        let mut events = Vec::new();
        for (thread, state) in item["agentsStates"].as_object().into_iter().flatten() {
            if let (Some(row), Some(status)) = (self.agents.get_mut(thread), agent_status(&state["status"])) {
                events.extend(update_agent(row, None, status, at));
            }
        }
        if let (Some("subAgentActivity"), Some(thread)) = (item["type"].as_str(), item["agentThreadId"].as_str()) {
            let path = item["agentPath"].as_str().unwrap_or("");
            let name = path.rsplit('/').next().filter(|n| !n.is_empty());
            let status = match item["kind"].as_str() {
                Some("completed") => SubagentStatus::Done,
                Some("interrupted") => SubagentStatus::Failed,
                _ => SubagentStatus::Running,
            };
            if let Some(row) = self.agents.get_mut(thread) {
                events.extend(update_agent(row, name, status, at));
            } else if let Some(id) = item["id"].as_str() {
                let body = ItemBody::Subagent { name: name.unwrap_or("agent").to_string(), description: String::new(), status };
                let ended_at = (status != SubagentStatus::Running).then_some(at);
                let row = ChatItem { id: ItemId(id.to_string()), turn_id: no_turn(), started_at: at, ended_at, body };
                self.agents.insert(thread.to_string(), row.clone());
                events.push(ThreadEvent::ItemCompleted { item: row });
            }
        }
        events
    }

    /// The tokens since the last report. The totals decide, not `last`: the server repeats a report whose counts have not
    /// changed, and `last` is only needed for the first one of a thread.
    fn usage(&mut self, usage: &Value) -> Vec<ThreadEvent> {
        self.context_of(usage).into_iter().chain(self.used(usage)).collect()
    }

    /// What the last request held is the conversation. The server says nowhere at how much it compacts by itself.
    fn context_of(&mut self, usage: &Value) -> Option<ThreadEvent> {
        let window = usage["modelContextWindow"].as_u64().filter(|n| *n > 0)?;
        let context = ContextUse { used: usage["last"]["totalTokens"].as_u64()?, window, compact_at: None };
        let is_new = self.context.replace(context) != Some(context);
        is_new.then_some(ThreadEvent::Context { context: Some(context) })
    }

    fn used(&mut self, usage: &Value) -> Vec<ThreadEvent> {
        let (last, total) = (Tokens::read(&usage["last"]), Tokens::read(&usage["total"]));
        let before = self.usage_total;
        self.usage_total = total.or(before);
        if self.usage_is_history {
            return Vec::new();
        }
        let since = total.zip(before).and_then(|(total, before)| total.since(before));
        let own = since.or(last).unwrap_or_default();
        if own == Tokens::default() {
            return Vec::new();
        }
        let tokens = TokenCounts {
            input_uncached: Some(own.input.saturating_sub(own.cached)),
            input_cached: Some(own.cached),
            output: Some(own.output),
            reasoning: Some(own.reasoning),
            ..Default::default()
        };
        vec![ThreadEvent::Usage {
            turn_id: no_turn(),
            model: self.model.clone(),
            tokens,
            reported_cost_usd: None,
            source: UsageEventSource::ProviderEvent,
            cost_usd: None,
            cost_source: None,
        }]
    }

    /// A snapshot of `account/rateLimits/updated` or `account/rateLimits/read`. An update may leave a window out, which then
    /// keeps its last values.
    fn rate_limits(&mut self, snapshot: &Value) -> Vec<ThreadEvent> {
        // Limits of a single model or feature come under ids of their own.
        if snapshot["limitId"].as_str().is_some_and(|id| id != "codex") {
            return Vec::new();
        }
        let read = [("primary", "5h"), ("secondary", "7d")].map(|(key, usual)| limit_window(&snapshot[key], usual));
        if read.iter().all(Option::is_none) {
            return Vec::new();
        }
        for (known, new) in self.limits.iter_mut().zip(read) {
            if new.is_some() {
                *known = new;
            }
        }
        let provider = ProviderId::new(ProviderId::CODEX).expect("Codex is a built-in provider");
        vec![ThreadEvent::Limits { provider, windows: self.limits.iter().flatten().cloned().collect() }]
    }
}

/// `approvalPolicy` and `sandbox` of a permission level. `on-request`: Codex asks when a command needs more than the sandbox
/// gives, so before every change on `Ask`, and before what leaves the project (also the network) on `Auto`. Without a sandbox
/// (`has_sandbox`) there is nothing that holds a command, so it asks about all but its own list of harmless ones.
pub fn policy_for(level: PermissionLevel, has_sandbox: bool) -> (&'static str, &'static str) {
    match level {
        PermissionLevel::Ask | PermissionLevel::Auto if !has_sandbox => ("untrusted", "read-only"),
        PermissionLevel::Ask => ("on-request", "read-only"),
        PermissionLevel::Auto => ("on-request", "workspace-write"),
        PermissionLevel::Full => ("never", "danger-full-access"),
    }
}

/// The `input` of `turn/start` and `turn/steer`: files as `@<path>` after the text, images by their path, which the app server
/// reads itself. A data address would work too, but the server writes it back in every answer that holds the message.
pub fn turn_input(input: &UserInput) -> Result<Value, ChatError> {
    let mut text = input.text.clone();
    let mut images = Vec::new();
    for attachment in &input.attachments {
        match attachment.kind {
            AttachmentKind::Path => {
                let space = if text.is_empty() { "" } else { " " };
                text.push_str(&format!("{space}@{}", attachment.path));
            }
            AttachmentKind::Image => {
                images.push(json!({ "type": "localImage", "path": picture_path(attachment, Path::new(""))? }))
            }
        }
    }
    let text = (!text.is_empty() || images.is_empty()).then(|| json!({ "type": "text", "text": text }));
    Ok(text.into_iter().chain(images).collect())
}

fn unix_ms() -> i64 {
    let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default();
    i64::try_from(now.as_millis()).unwrap_or(i64::MAX)
}

/// The turn id the actor fills in.
fn no_turn() -> TurnId {
    TurnId(String::new())
}

fn delta_of(params: &Value) -> Option<(&str, &str)> {
    let delta = params["delta"].as_str().filter(|d| !d.is_empty())?;
    Some((params["itemId"].as_str()?, delta))
}

/// Cuts a command's output to its last `OUTPUT_TAIL` bytes.
fn keep_tail(output: &mut String) {
    if output.len() > OUTPUT_TAIL {
        let mut cut = output.len() - OUTPUT_TAIL;
        while !output.is_char_boundary(cut) {
            cut += 1;
        }
        output.drain(..cut);
    }
}

/// Takes over the streamed text when the completed item comes without one.
fn keep_streamed(body: &mut ItemBody, open: ItemBody) {
    match (body, open) {
        (ItemBody::AgentMessage { text, .. }, ItemBody::AgentMessage { text: streamed, .. })
        | (ItemBody::Reasoning { text }, ItemBody::Reasoning { text: streamed })
        | (ItemBody::Command { output_tail: text, .. }, ItemBody::Command { output_tail: streamed, .. })
            if text.is_empty() =>
        {
            *text = streamed;
        }
        _ => {}
    }
}

/// An item the turn ended without completing: it keeps the text that was streamed, which no other event of the log has.
fn cut_short(mut item: ChatItem, now: i64) -> Option<ThreadEvent> {
    match &mut item.body {
        ItemBody::AgentMessage { text, .. } | ItemBody::Reasoning { text } if text.is_empty() => return None,
        ItemBody::FileChange { changes } => changes.clear(),
        ItemBody::Subagent { status, .. } => *status = SubagentStatus::Failed,
        _ => {}
    }
    item.ended_at = Some(now.max(item.started_at));
    Some(ThreadEvent::ItemCompleted { item })
}

/// A `CollabAgentStatus`; `None` when it is missing or unknown.
fn agent_status(status: &Value) -> Option<SubagentStatus> {
    Some(match status.as_str()? {
        "pendingInit" | "running" => SubagentStatus::Running,
        "completed" | "shutdown" => SubagentStatus::Done,
        "interrupted" | "errored" | "notFound" => SubagentStatus::Failed,
        _ => return None,
    })
}

/// Sets what is new about an agent; the event only when something is.
fn update_agent(row: &mut ChatItem, new_name: Option<&str>, new_status: SubagentStatus, at: i64) -> Option<ThreadEvent> {
    let ItemBody::Subagent { name, status, .. } = &mut row.body else { return None };
    let new_name = new_name.unwrap_or(name).to_string();
    if (&new_name, new_status) == (&*name, *status) {
        return None;
    }
    (*name, *status) = (new_name, new_status);
    row.ended_at = (new_status != SubagentStatus::Running).then_some(at);
    Some(ThreadEvent::ItemCompleted { item: row.clone() })
}

fn failure(error: &Value) -> TurnStatus {
    let message = error["message"].as_str().unwrap_or("The turn failed.").to_string();
    let info = &error["codexErrorInfo"];
    let kind = fail_kind(info, &message);
    let model_refused = kind == FailKind::Provider && (info == "modelNotFound" || refuses_model(&message));
    TurnStatus::Failed { kind, message, model_refused }
}

/// `info` is a name, or an object with one name and its details (`{"httpConnectionFailed":{"httpStatusCode":401}}`).
fn fail_kind(info: &Value, message: &str) -> FailKind {
    const LIMITS: [&str; 5] = [
        "usageLimitExceeded",
        "rateLimitExceeded",
        "apiKeySpendLimitExceeded",
        "projectSpendLimitExceeded",
        "organizationSpendLimitExceeded",
    ];
    let status = info.as_object().into_iter().flatten().find_map(|(_, details)| details["httpStatusCode"].as_u64());
    match (info.as_str(), status) {
        (Some("unauthorized"), _) | (_, Some(401)) => FailKind::Auth,
        (Some(name), _) if LIMITS.contains(&name) => FailKind::Limit,
        (_, Some(429)) => FailKind::Limit,
        (None | Some("other"), None) => {
            let message = message.to_ascii_lowercase();
            if message.contains("usage limit") {
                FailKind::Limit
            } else if message.contains("401 unauthorized") {
                FailKind::Auth
            } else {
                FailKind::Provider
            }
        }
        _ => FailKind::Provider,
    }
}

/// The row of something Codex does without a tool of a server.
fn own_tool(name: &str, input_summary: String, result_summary: Option<String>, is_error: bool) -> ItemBody {
    ItemBody::ToolCall {
        server: None,
        name: name.into(),
        input_summary,
        result_summary,
        is_error,
        action: None,
        media: Vec::new(),
    }
}

fn tool_call(item: &Value, server: Option<&str>, text: String, error: Option<&str>) -> ItemBody {
    let input = if item["arguments"].is_null() { String::new() } else { item["arguments"].to_string() };
    let result = error.map(str::to_string).or_else(|| Some(text).filter(|text| !text.is_empty()));
    ItemBody::ToolCall {
        server: server.map(str::to_string),
        name: item["tool"].as_str().unwrap_or("").to_string(),
        input_summary: shorten(&name_first(item["tool"].as_str().unwrap_or(""), &input), INPUT_SUMMARY_CHARS),
        result_summary: result.map(|r| shorten(&r, RESULT_SUMMARY_CHARS)),
        is_error: error.is_some() || item["status"] == "failed" || item["success"] == false,
        action: None,
        media: Vec::new(),
    }
}

fn shorten(text: &str, chars: usize) -> String {
    match text.char_indices().nth(chars) {
        Some((end, _)) => format!("{}...", &text[..end]),
        None => text.to_string(),
    }
}

/// What was searched for, or the page that was opened.
fn search_query(item: &Value) -> String {
    let action = &item["action"];
    let queries: Vec<&str> = action["queries"].as_array().into_iter().flatten().filter_map(Value::as_str).collect();
    let queries = queries.join(", ");
    let named = [&item["query"], &action["query"]].map(|v| v.as_str().unwrap_or(""));
    let all = [named[0], named[1], queries.as_str(), action["url"].as_str().unwrap_or("")];
    all.into_iter().find(|q| !q.is_empty()).unwrap_or("").to_string()
}

/// The results are opaque to the protocol: those with an address are shown.
fn search_results(results: &Value) -> Option<Vec<WebSearchResult>> {
    let results = results.as_array()?.iter().filter_map(|r| {
        let url = r["url"].as_str()?.to_string();
        Some(WebSearchResult { title: r["title"].as_str().unwrap_or(&url).to_string(), url })
    });
    Some(results.collect())
}

/// `usual` names a window that comes without its length.
fn limit_window(window: &Value, usual: &str) -> Option<LimitWindow> {
    const LENGTHS: [(&str, f64); 4] = [("5h", 300.0), ("daily", 1440.0), ("7d", 10080.0), ("monthly", 43200.0)];
    let used = window["usedPercent"].as_f64()?;
    let kind = match window["windowDurationMins"].as_f64() {
        // The closest kind the usage page has a name for.
        Some(minutes) if minutes > 0.0 => {
            let distance = |length: f64| (minutes / length).ln().abs();
            LENGTHS.iter().min_by(|a, b| distance(a.1).total_cmp(&distance(b.1))).map_or(usual, |(kind, _)| *kind)
        }
        _ => usual,
    };
    let resets_at = window["resetsAt"].as_i64().unwrap_or(0);
    // Seconds; a value in milliseconds is read as well.
    let resets_at = if resets_at > 100_000_000_000 { resets_at / 1000 } else { resets_at };
    Some(LimitWindow { kind: kind.to_string(), used_percent: used.clamp(0.0, 100.0), resets_at, label: None })
}

#[cfg(test)]
#[path = "map_tests.rs"]
mod tests;
