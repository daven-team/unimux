//! What a turn did and how long each step of it took, computed from the log of the thread. The shapes are mirrored in
//! `src/shared/chatTrace.ts`.
//!
//! The log knows when a step began and ended, when a request came and was answered, and what a turn used. It has no calls of the
//! model: the time in which nothing else happened is taken for them and says so (`estimated`).
use std::collections::HashMap;

use serde::{Deserialize, Serialize};
use unimux_core::usage::TokenCounts;

use crate::event::{ApprovalKind, ApprovalRequest, ChatItem, ItemBody, SubagentStatus, ThreadEvent, TurnStatus};
use crate::ids::{ItemId, RequestId, TurnId};
use crate::redact::redact;
use crate::thread::PersistedEvent;
use crate::usage_feed::add_tokens;

/// So many steps a trace has at most.
pub const MAX_STEPS: usize = 500;
/// The longest label and the longest error of a step, in characters. Secrets in both are masked ([`crate::redact`]).
pub const TEXT_CHARS: usize = 300;

/// A shorter time without a step is no call of the model, only the time between two events.
const SHORTEST_GAP_MS: i64 = 100;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TraceKind {
    Thinking,
    Answer,
    Tool,
    /// It waited for the user.
    Waiting,
    /// Another agent worked.
    Agent,
    Model,
}

/// Times are ms since the epoch.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TraceStep {
    pub id: String,
    pub kind: TraceKind,
    /// The item of the chat it is about.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub item_id: Option<ItemId>,
    pub label: String,
    pub started_at: i64,
    /// `None`: it goes on.
    pub ended_at: Option<i64>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub failed: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    /// Its time follows from its neighbours: the log has none for it.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub estimated: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TurnTrace {
    pub turn_id: TurnId,
    pub started_at: i64,
    pub ended_at: Option<i64>,
    pub steps: Vec<TraceStep>,
    pub tools: u32,
    pub errors: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tokens: Option<TokenCounts>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cost_usd: Option<f64>,
    /// The id of the step that took the longest.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub slowest: Option<String>,
}

impl TraceStep {
    fn took(&self) -> i64 {
        self.ended_at.map_or(0, |end| end - self.started_at)
    }
}

/// What the log says of `turn`; `None` when it has nothing of it. `secrets`: values that no text may show.
pub(crate) fn of_turn(events: &[PersistedEvent], turn: &TurnId, secrets: &[String]) -> Option<TurnTrace> {
    let mut trace = TurnTrace {
        turn_id: turn.clone(),
        started_at: events.first()?.at,
        ended_at: None,
        steps: Vec::new(),
        tools: 0,
        errors: 0,
        tokens: None,
        cost_usd: None,
        slowest: None,
    };
    let mut reader = Reader { secrets, steps: Vec::new(), asked: HashMap::new() };
    for PersistedEvent { at, event, .. } in events {
        match event {
            ThreadEvent::TurnStarted { turn_id, .. } if turn_id == turn => trace.started_at = *at,
            ThreadEvent::ItemStarted { item } | ThreadEvent::ItemCompleted { item } if &item.turn_id == turn => reader.item(item),
            ThreadEvent::Approval { request } => reader.asked(request, *at),
            ThreadEvent::ApprovalDone { request_id, .. } => reader.answered(request_id, *at),
            ThreadEvent::Usage { turn_id, tokens, cost_usd, .. } if turn_id == turn => {
                trace.tokens = Some(add_tokens(&trace.tokens.unwrap_or_default(), tokens));
                trace.cost_usd = cost_usd.map_or(trace.cost_usd, |cost| Some(trace.cost_usd.unwrap_or(0.0) + cost));
            }
            ThreadEvent::TurnEnded { turn_id, status, .. } if turn_id == turn => {
                trace.ended_at = Some(*at);
                if let TurnStatus::Failed { message, .. } = status {
                    reader.failed(message, *at);
                }
            }
            _ => {}
        }
    }
    let mut steps = reader.steps;
    for step in &mut steps {
        step.started_at = step.started_at.max(trace.started_at);
        // What never told its end ended with the turn.
        step.ended_at = step.ended_at.or(trace.ended_at).map(|end| end.max(step.started_at));
    }
    steps.sort_by_key(|step| step.started_at);
    trace.tools = count(&steps, |step| matches!(step.kind, TraceKind::Tool | TraceKind::Agent));
    trace.errors = count(&steps, |step| step.failed);
    let calls = calls_between(&steps, trace.started_at, trace.ended_at);
    steps.extend(calls);
    // The longest and the failed ones say the most.
    if steps.len() > MAX_STEPS {
        steps.sort_by_key(|step| (!step.failed, step.ended_at.is_some(), -step.took()));
        steps.truncate(MAX_STEPS);
    }
    steps.sort_by_key(|step| step.started_at);
    if steps.len() > 1 {
        let slowest = steps.iter().filter(|step| step.took() > 0).max_by_key(|step| step.took());
        trace.slowest = slowest.map(|step| step.id.clone());
    }
    trace.steps = steps;
    Some(trace)
}

fn count(steps: &[TraceStep], is: impl Fn(&TraceStep) -> bool) -> u32 {
    u32::try_from(steps.iter().filter(|step| is(step)).count()).unwrap_or(u32::MAX)
}

/// The times in which no step ran, from the start of the turn to its end. `steps` in the order they began.
fn calls_between(steps: &[TraceStep], started_at: i64, ended_at: Option<i64>) -> Vec<TraceStep> {
    let mut calls = Vec::new();
    let mut call = |from: i64, to: Option<i64>| {
        if to.is_none_or(|to| to - from >= SHORTEST_GAP_MS) {
            calls.push(TraceStep {
                id: format!("model:{}", calls.len()),
                kind: TraceKind::Model,
                item_id: None,
                label: String::new(),
                started_at: from,
                ended_at: to,
                failed: false,
                error: None,
                estimated: true,
            });
        }
    };
    let mut free_from = started_at;
    for step in steps {
        call(free_from, Some(step.started_at));
        let Some(end) = step.ended_at else { return calls };
        free_from = free_from.max(end);
    }
    call(free_from, ended_at);
    calls
}

/// The steps as the events tell them, in the order they came.
struct Reader<'a> {
    secrets: &'a [String],
    steps: Vec<TraceStep>,
    /// The step of each request, whether it is about a command, and which one.
    asked: HashMap<RequestId, (usize, ApprovalKind, Option<String>)>,
}

impl Reader<'_> {
    /// One line of `text`, without secrets, its first characters.
    fn line(&self, text: &str) -> String {
        let line = redact(text, self.secrets).split_whitespace().collect::<Vec<_>>().join(" ");
        if line.chars().count() <= TEXT_CHARS {
            return line;
        }
        line.chars().take(TEXT_CHARS - 3).collect::<String>() + "..."
    }

    /// The same of its end, where a program says what went wrong.
    fn last_line(&self, text: &str) -> String {
        let line = redact(text, self.secrets).split_whitespace().collect::<Vec<_>>().join(" ");
        let chars = line.chars().count();
        if chars <= TEXT_CHARS {
            return line;
        }
        "...".to_string() + &line.chars().skip(chars - TEXT_CHARS + 3).collect::<String>()
    }

    fn push(&mut self, id: String, kind: TraceKind, label: String, started_at: i64) -> &mut TraceStep {
        let step = TraceStep {
            id,
            kind,
            item_id: None,
            label,
            started_at,
            ended_at: None,
            failed: false,
            error: None,
            estimated: false,
        };
        self.steps.push(step);
        let last = self.steps.len() - 1;
        &mut self.steps[last]
    }

    fn item(&mut self, item: &ChatItem) {
        let failed = |is: bool, why: &str| is.then(|| self.last_line(why));
        let (kind, label, error) = match &item.body {
            ItemBody::Reasoning { text } => (TraceKind::Thinking, self.line(text), None),
            ItemBody::AgentMessage { text, .. } => (TraceKind::Answer, self.line(text), None),
            ItemBody::Command { command, exit_code, output_tail, is_error, .. } => {
                let is_bad = *is_error || exit_code.is_some_and(|code| code != 0);
                (TraceKind::Tool, self.line(command), failed(is_bad, output_tail))
            }
            ItemBody::FileChange { changes } => {
                let paths: Vec<&str> = changes.iter().map(|change| change.path.as_str()).collect();
                (TraceKind::Tool, self.line(&paths.join(", ")), None)
            }
            ItemBody::ToolCall { server, name, input_summary, result_summary, is_error, .. } => {
                let result = result_summary.as_deref().unwrap_or_default();
                let is_agent = asks_an_agent(server.as_deref(), name, result);
                let kind = if is_agent { TraceKind::Agent } else { TraceKind::Tool };
                (kind, self.line(&format!("{name} {input_summary}")), failed(*is_error, result))
            }
            ItemBody::WebSearch { query, .. } => (TraceKind::Tool, self.line(query), None),
            ItemBody::Subagent { name, description, status } => {
                let label = if description.is_empty() { name.clone() } else { format!("{name}: {description}") };
                (TraceKind::Agent, self.line(&label), failed(*status == SubagentStatus::Failed, ""))
            }
            // They take no time of their own.
            ItemBody::Plan { .. } | ItemBody::Media { .. } | ItemBody::Question { .. } => return,
        };
        let at = self.steps.iter().rposition(|step| step.item_id.as_ref() == Some(&item.id));
        let step = match at {
            Some(at) => &mut self.steps[at],
            None => self.push(item.id.0.clone(), kind, String::new(), item.started_at),
        };
        (step.kind, step.label, step.item_id) = (kind, label, Some(item.id.clone()));
        step.ended_at = item.ended_at;
        step.failed = error.is_some();
        step.error = error.filter(|why| !why.is_empty());
    }

    fn asked(&mut self, request: &ApprovalRequest, at: i64) {
        let label = if request.has_secret() { String::new() } else { self.line(&request.summary) };
        self.push(format!("wait:{}", request.request_id.0), TraceKind::Waiting, label, at);
        let command = request.details["command"].as_str().map(str::to_string);
        self.asked.insert(request.request_id.clone(), (self.steps.len() - 1, request.kind, command));
    }

    /// The step that waited for the answer begins `at`; the others ran meanwhile. A request does not name its step: it is the one
    /// with the same command, else the newest that stood when the request came (`resumeHeld` of threadModel.ts).
    fn answered(&mut self, request: &RequestId, at: i64) {
        let Some((waited, kind, command)) = self.asked.remove(request) else { return };
        self.steps[waited].ended_at = Some(at);
        // An answer that is a word for the agent holds no step.
        if kind == ApprovalKind::Question {
            return;
        }
        let label = command.map(|command| self.line(&command));
        let is_open = |step: &TraceStep| step.kind == TraceKind::Tool && step.ended_at.is_none();
        let same = self.steps.iter().rposition(|step| is_open(step) && Some(&step.label) == label.as_ref());
        let held = same.or_else(|| self.steps[..waited].iter().rposition(is_open));
        if let Some(held) = held {
            self.steps[held].started_at = at;
        }
    }

    fn failed(&mut self, message: &str, at: i64) {
        let why = self.line(message);
        let step = self.push("failed".into(), TraceKind::Model, String::new(), at);
        (step.ended_at, step.failed, step.error) = (Some(at), true, Some(why));
    }
}

/// Whether the call of a tool gave another agent something to do, by the answer of unimux to it (`SENT` of agentTalk.ts).
fn asks_an_agent(server: Option<&str>, name: &str, result: &str) -> bool {
    let is_ours = server.map_or_else(|| name.to_ascii_lowercase().contains("unimux"), |server| server == "unimux");
    let is_said = |key: &str| result.contains(&format!("\"{key}\"")) || result.contains(&format!("\\\"{key}\\\""));
    is_ours && is_said("sent") && is_said("threadId")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// The events of turn `t:1`, each with its time.
    fn read(events: serde_json::Value) -> TurnTrace {
        let events: Vec<PersistedEvent> = events
            .as_array()
            .unwrap()
            .iter()
            .enumerate()
            .map(|(n, e)| serde_json::from_value(json!({ "seq": n + 1, "at": e[0], "event": e[1] })).unwrap())
            .collect();
        of_turn(&events, &TurnId("t:1".into()), &["s3cr3t".into()]).unwrap()
    }

    fn started() -> serde_json::Value {
        json!([1000, { "type": "turnStarted", "turnId": "t:1", "origin": "user" }])
    }

    fn ended(at: i64, status: serde_json::Value) -> serde_json::Value {
        json!([at, { "type": "turnEnded", "turnId": "t:1", "status": status, "durationMs": 1 }])
    }

    fn command(at: i64, kind: &str, id: &str, command: &str, from: i64, to: Option<i64>, exit: Option<i32>) -> serde_json::Value {
        json!([at, { "type": kind, "item": { "id": id, "turnId": "t:1", "startedAt": from, "endedAt": to, "kind": "command",
            "command": command, "cwd": "/p", "exitCode": exit, "outputTail": "line one\n2 failed", "durationMs": null } }])
    }

    fn message(id: &str, from: i64, to: i64) -> serde_json::Value {
        json!([to, { "type": "itemCompleted", "item": { "id": id, "turnId": "t:1", "startedAt": from, "endedAt": to, "kind": "agentMessage", "text": "It is s3cr3t.\nDone" } }])
    }

    /// `kind`, from and to of each step, from the start of the turn.
    fn bars(trace: &TurnTrace) -> Vec<(TraceKind, i64, Option<i64>)> {
        trace
            .steps
            .iter()
            .map(|s| (s.kind, s.started_at - trace.started_at, s.ended_at.map(|end| end - trace.started_at)))
            .collect()
    }

    #[test]
    fn a_turn_is_its_steps_and_the_time_of_the_model_between_them() {
        use TraceKind::{Answer, Model, Tool};
        let usage = |cost: f64| {
            json!([4000, { "type": "usage", "turnId": "t:1", "model": "m", "source": "result", "reportedCostUsd": null, "costUsd": cost,
            "tokens": { "inputUncached": 10, "output": 5 } }])
        };
        let trace = read(json!([
            started(),
            command(1500, "itemStarted", "a", "npm test", 1500, None, None),
            command(3500, "itemCompleted", "a", "npm test", 1500, Some(3500), Some(1)),
            message("b", 3550, 4000),
            usage(0.5),
            usage(0.25),
            ended(4010, json!({ "status": "completed" })),
        ]));
        assert_eq!(bars(&trace), [(Model, 0, Some(500)), (Tool, 500, Some(2500)), (Answer, 2550, Some(3000))]);
        assert_eq!((trace.tools, trace.errors, trace.slowest.as_deref(), trace.cost_usd), (1, 1, Some("a"), Some(0.75)));
        assert_eq!((trace.tokens.unwrap().input_uncached, trace.ended_at), (Some(20), Some(4010)));
        assert!(trace.steps[0].estimated && trace.steps[0].item_id.is_none());
        assert_eq!((trace.steps[1].failed, trace.steps[1].error.as_deref()), (true, Some("line one 2 failed")));
        assert_eq!(
            (trace.steps[2].label.as_str(), trace.steps[2].item_id.clone()),
            ("It is ***. Done", Some(ItemId("b".into())))
        );
    }

    #[test]
    fn a_step_that_waited_for_the_user_begins_with_the_answer_and_its_neighbour_does_not() {
        use TraceKind::{Tool, Waiting};
        let mut request = crate::testing::command_request();
        request.details = json!({ "command": "git push" });
        let outcome = json!({ "optionId": "allow", "kind": "allowOnce", "by": "user" });
        let trace = read(json!([
            started(),
            command(1000, "itemStarted", "push", "git push", 1000, None, None),
            command(1000, "itemStarted", "ls", "ls", 1000, None, None),
            [1010, { "type": "approval", "request": request }],
            command(1200, "itemCompleted", "ls", "ls", 1000, Some(1200), Some(0)),
            [61010, { "type": "approvalDone", "requestId": request.request_id, "decision": outcome }],
            command(62000, "itemCompleted", "push", "git push", 1000, Some(62000), Some(0)),
            ended(62010, json!({ "status": "completed" })),
        ]));
        assert_eq!(bars(&trace), [(Tool, 0, Some(200)), (Waiting, 10, Some(60010)), (Tool, 60010, Some(61000))]);
        assert!(trace.slowest.unwrap().starts_with("wait:"));
        assert_eq!((trace.tools, trace.errors), (2, 0));
    }

    #[test]
    fn a_turn_that_was_stopped_ends_its_steps_and_one_that_runs_does_not() {
        use TraceKind::{Model, Tool};
        let open = [started(), command(1000, "itemStarted", "a", "sleep 100", 1000, None, None)];
        let running = read(json!(open));
        assert_eq!((bars(&running), running.ended_at), (vec![(Tool, 0, None)], None));
        assert_eq!((running.slowest, running.tokens, running.cost_usd), (None, None, None));
        let stopped = read(json!([open[0], open[1], ended(3000, json!({ "status": "interrupted" }))]));
        assert_eq!(bars(&stopped), [(Tool, 0, Some(2000))]);
        let failed = json!({ "status": "failed", "kind": "provider", "message": "overloaded, key s3cr3t" });
        let failed = read(json!([open[0], ended(3000, failed)]));
        assert_eq!(bars(&failed), [(Model, 0, Some(2000)), (Model, 2000, Some(2000))]);
        assert_eq!((failed.errors, failed.steps[1].error.as_deref()), (1, Some("overloaded, key ***")));
        let waits = read(json!([started()]));
        assert_eq!(bars(&waits), [(Model, 0, None)]);
        assert!(of_turn(&[], &TurnId("t:1".into()), &[]).is_none());
    }

    #[test]
    fn a_long_turn_keeps_its_longest_and_its_failed_steps() {
        let mut events = vec![started()];
        for n in 0..700 {
            let from = 1000 + n * 10;
            let (to, exit) = (from + if n == 650 { 9 } else { 5 }, i32::from(n == 699));
            events.push(command(to, "itemCompleted", &format!("c{n}"), "ls", from, Some(to), Some(exit)));
        }
        events.push(ended(8000, json!({ "status": "completed" })));
        let trace = read(json!(events));
        assert_eq!((trace.steps.len(), trace.tools, trace.errors), (MAX_STEPS, 700, 1));
        assert_eq!(trace.slowest.as_deref(), Some("c650"));
        assert!(trace.steps.iter().any(|s| s.id == "c699") && trace.steps.is_sorted_by_key(|s| s.started_at));
    }

    #[test]
    fn a_message_to_another_agent_is_its_work() {
        let sent = r#"{"sent":true,"threadId":"x","agentRef":"unimux:a"}"#;
        assert!(asks_an_agent(Some("unimux"), "unimux_more", sent));
        assert!(asks_an_agent(None, "unimux_more (unimux)", &json!(sent).to_string()));
        assert!(!asks_an_agent(Some("other"), "agents", sent) && !asks_an_agent(Some("unimux"), "files", "{}"));
    }

    #[test]
    fn a_trace_has_the_shape_of_the_window() {
        let trace = json!({
            "turnId": "t:1", "startedAt": 1, "endedAt": null, "tools": 1, "errors": 1, "costUsd": 0.5, "slowest": "a",
            "steps": [
                { "id": "a", "kind": "tool", "itemId": "t:1:1", "label": "npm test", "startedAt": 1, "endedAt": 4, "failed": true, "error": "1" },
                { "id": "b", "kind": "waiting", "label": "", "startedAt": 4, "endedAt": null, "estimated": true }
            ]
        });
        assert_eq!(serde_json::to_value(serde_json::from_value::<TurnTrace>(trace.clone()).unwrap()).unwrap(), trace);
    }
}
