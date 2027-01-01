//! `threads`: the history of the caller's own project for its agents: a search over the messages and one thread read page by
//! page. Tool steps come as one short line each, reasoning and tool output not at all; credentials in the texts are masked.

use std::sync::Arc;

use serde_json::{Value, json};
use unimux_chat::handoff::question_texts;
use unimux_chat::notices::MESSAGE_DROPPED;
use unimux_chat::redact::{mask, redact};
use unimux_chat::{ChatThread, FileChangeKind, ItemBody, PlanStepStatus, SubagentStatus, ThreadEvent, ThreadPage};
use unimux_core::features::FeatureId;
use unimux_core::i18n::translate;
use unimux_core::js_json::stringify;
use unimux_core::utf16;
use unimux_mcp::{AppCall, OpError};

use super::caller::{caller_of, threads};
use super::{AppBridge, not_implemented};

pub const OFF: &str = "Threads are not available in this build.";
pub const NOT_FOUND: &str = "Thread not found in your project.";
pub const BAD_CURSOR: &str = "Invalid cursor. Pass the cursor of the previous answer.";
const RESULTS_MAX: usize = 5;
const EXCERPT_CHARS: usize = 400;
/// The longest answer, as the agent gets it.
const ANSWER_CHARS: usize = 8000;
const THREADS_MAX: usize = 200;
/// How much history one call reads.
const READ_BYTES: usize = 4 * 1024 * 1024;
const TITLE_CHARS: usize = 200;
const TOOL_CHARS: usize = 300;

pub async fn run(bridge: Arc<AppBridge>, call: AppCall) -> Result<Value, OpError> {
    if !bridge.ctx()?.features.on(FeatureId::AgentMode) {
        return Err(OpError::message(OFF));
    }
    let project = caller_of(&bridge, &call.cell).await.and_then(|c| c.project_id);
    let own = match &project {
        Some(id) => threads(&bridge, Some(id)).await,
        None => Vec::new(),
    };
    let arg = |key: &str| call.args.get(key).and_then(Value::as_str).unwrap_or_default();
    match call.action.as_str() {
        "search" => search(&bridge, &own, arg("query")).await,
        "read" => {
            let thread = own.iter().find(|t| t.id.0 == arg("threadId")).ok_or_else(|| OpError::message(NOT_FOUND))?;
            read(&bridge, thread, arg("cursor")).await
        }
        _ => Err(not_implemented()),
    }
}

/// One page of a thread and how much was read for it.
async fn page(bridge: &AppBridge, thread: &str, cursor: Option<&str>) -> Result<(ThreadPage, usize), OpError> {
    let mut answer = bridge.core("chat:read", vec![json!(thread), json!(cursor)]).await?;
    let failed = || OpError::message(if cursor.is_some() { BAD_CURSOR } else { "The thread could not be read." });
    let page = answer.get_mut("page").map(Value::take).ok_or_else(failed)?;
    let size = stringify(&page).len();
    Ok((serde_json::from_value(page).map_err(|_| failed())?, size))
}

// ---- search ----

async fn search(bridge: &AppBridge, own: &[ChatThread], query: &str) -> Result<Value, OpError> {
    let query = fold(query.trim());
    if query.is_empty() {
        return Err(OpError::message("query must not be empty."));
    }
    let mut results = Vec::new();
    let mut budget = READ_BYTES;
    for thread in own.iter().take(THREADS_MAX) {
        if results.len() == RESULTS_MAX || budget == 0 {
            break;
        }
        if let Some(excerpt) = first_match(bridge, &thread.id.0, &query, &mut budget).await {
            results.push(json!({
                "threadId": thread.id,
                "title": title(thread),
                "agentRef": thread.agent_ref,
                "updatedAt": thread.updated_at,
                "excerpt": excerpt,
            }));
        }
    }
    let mut answer = json!({ "results": results });
    while utf16::len(&stringify(&answer)) > ANSWER_CHARS {
        let Some(results) = answer["results"].as_array_mut().filter(|r| !r.is_empty()) else { break };
        results.pop();
    }
    Ok(answer)
}

/// The newest message of a thread that has the query, cut around it. A thread that cannot be read has none.
async fn first_match(bridge: &AppBridge, thread: &str, query: &str, budget: &mut usize) -> Option<String> {
    let mut cursor = None;
    loop {
        let (page, size) = page(bridge, thread, cursor.as_deref()).await.ok()?;
        *budget = budget.saturating_sub(size);
        let found = page.events.iter().rev().filter_map(|e| message(&e.event)).find_map(|(_, text)| excerpt(text, query));
        if found.is_some() {
            return found;
        }
        cursor = Some(page.cursor.filter(|_| page.has_older && *budget > 0)?);
    }
}

fn fold(text: &str) -> String {
    text.chars().flat_map(char::to_lowercase).collect()
}

/// At most [`EXCERPT_CHARS`] of `text` around the first place of `query` (folded already).
fn excerpt(text: &str, query: &str) -> Option<String> {
    if !fold(text).contains(query) {
        return None;
    }
    let text = redact(text, &[]);
    // Once more: what matched may have been a masked credential.
    let found = fold(&text).find(query)?;
    let chars: Vec<char> = text.chars().collect();
    if chars.len() <= EXCERPT_CHARS {
        return Some(text);
    }
    let mut folded = 0;
    let at = chars.iter().position(|c| {
        folded += c.to_lowercase().map(char::len_utf8).sum::<usize>();
        folded > found
    })?;
    let room = EXCERPT_CHARS - 6;
    let start = at.saturating_sub(room / 4).min(chars.len() - room);
    let end = start + room;
    let cut: String = chars[start..end].iter().collect();
    Some(format!("{}{cut}{}", if start > 0 { "..." } else { "" }, if end < chars.len() { "..." } else { "" }))
}

// ---- read ----

/// The newest part of the thread before `cursor` that fits an answer, in reading order. A cursor is
/// `<the chat's page cursor>|<seq>`: the events before `seq`, from that page on (an empty one is the newest page).
async fn read(bridge: &AppBridge, thread: &ChatThread, cursor: &str) -> Result<Value, OpError> {
    let (mut at, mut before) = match cursor {
        "" => (None, u64::MAX),
        c => {
            let (page, seq) = c.rsplit_once('|').ok_or_else(|| OpError::message(BAD_CURSOR))?;
            let seq = seq.parse().map_err(|_| OpError::message(BAD_CURSOR))?;
            (Some(page.to_string()).filter(|p| !p.is_empty()), seq)
        }
    };
    let next = |at: &Option<String>, before: u64| Some(format!("{}|{before}", at.as_deref().unwrap_or_default()));
    let answer = |items: &[Value], cursor: Option<String>| json!({ "threadId": thread.id, "title": title(thread), "items": items, "cursor": cursor });
    // Room for the longest cursor: a file name, an offset and a number.
    let mut room = ANSWER_CHARS - utf16::len(&stringify(&answer(&[], Some("0".repeat(120)))));
    let mut budget = READ_BYTES;
    let mut items: Vec<Value> = Vec::new();
    let cursor = 'pages: loop {
        let (page, size) = page(bridge, &thread.id.0, at.as_deref()).await?;
        budget = budget.saturating_sub(size);
        let until = before;
        for e in page.events.iter().rev().filter(|e| e.seq < until) {
            if let Some((role, text)) = item_of(&e.event) {
                let mut item = json!({ "role": role, "text": text });
                let mut size = utf16::len(&stringify(&item)) + 1;
                if size > room {
                    if !items.is_empty() {
                        // It starts the next answer.
                        break 'pages next(&at, e.seq + 1);
                    }
                    item = json!({ "role": role, "text": fitted(&text, room - 40) });
                    size = room;
                }
                room = room.saturating_sub(size);
                items.push(item);
            }
            before = e.seq;
        }
        match page.cursor.filter(|_| page.has_older) {
            None => break None,
            Some(older) => at = Some(older),
        }
        if budget == 0 {
            break next(&at, before);
        }
    };
    items.reverse();
    Ok(answer(&items, cursor))
}

/// The beginning of a text whose JSON is at most `room` long.
fn fitted(text: &str, room: usize) -> String {
    let mut out = String::new();
    let mut used = 0;
    for c in text.chars() {
        // Without the quotes around it.
        used += utf16::len(&stringify(&json!(c.to_string()))) - 2;
        if used > room {
            break;
        }
        out.push(c);
    }
    out + "..."
}

fn title(thread: &ChatThread) -> String {
    line(&thread.title, TITLE_CHARS)
}

/// One line of at most `max` characters, credentials masked.
fn line(text: &str, max: usize) -> String {
    let text = redact(text, &[]).split_whitespace().collect::<Vec<_>>().join(" ");
    if text.chars().count() <= max {
        return text;
    }
    text.chars().take(max - 3).collect::<String>() + "..."
}

/// What the user or the agent wrote.
fn message(event: &ThreadEvent) -> Option<(&'static str, &str)> {
    let (role, text) = match event {
        ThreadEvent::UserMessage { text, .. } => ("user", text),
        ThreadEvent::ItemCompleted { item } => match &item.body {
            ItemBody::AgentMessage { text, .. } => ("assistant", text),
            _ => return None,
        },
        _ => return None,
    };
    (!text.trim().is_empty()).then_some((role, text.as_str()))
}

fn item_of(event: &ThreadEvent) -> Option<(&'static str, String)> {
    if let Some((role, text)) = message(event) {
        return Some((role, redact(text, &[])));
    }
    // An agent in a cell gets no answer by itself, so it reads here what became of its message.
    if let ThreadEvent::Notice { key, .. } = event
        && key == MESSAGE_DROPPED
    {
        return Some(("unimux", translate("en", key, &[])));
    }
    let ThreadEvent::ItemCompleted { item } = event else { return None };
    Some(("tool", line(&mask(&step(&item.body)?), TOOL_CHARS)))
}

pub(super) fn bytes(size: u64) -> String {
    match size {
        0..1024 => format!("{size} B"),
        1024..0x10_0000 => format!("{} KB", size.div_ceil(1024)),
        _ => format!("{:.1} MB", size as f64 / 1_048_576.0),
    }
}

/// A tool step in a few words, without its output.
fn step(body: &ItemBody) -> Option<String> {
    Some(match body {
        ItemBody::AgentMessage { .. } | ItemBody::Reasoning { .. } => return None,
        ItemBody::Command { command, exit_code, .. } => match exit_code {
            Some(code) => format!("$ {} (exit {code})", line(&mask(command), TOOL_CHARS - 30)),
            None => format!("$ {command}"),
        },
        ItemBody::FileChange { changes } => {
            let changes = changes.iter().map(|c| {
                let kind = match c.kind {
                    FileChangeKind::Add => "add",
                    FileChangeKind::Edit => "edit",
                    FileChangeKind::Delete => "delete",
                    FileChangeKind::Rename => "rename",
                };
                format!("{kind} {} (+{} -{})", c.path, c.stats.added, c.stats.removed)
            });
            changes.collect::<Vec<_>>().join(", ")
        }
        ItemBody::ToolCall { server, name, input_summary, is_error, .. } => {
            let server = server.as_ref().map(|s| format!("{s}.")).unwrap_or_default();
            format!("{server}{name}{}: {input_summary}", if *is_error { " (failed)" } else { "" })
        }
        ItemBody::WebSearch { query, .. } => format!("web search: {query}"),
        ItemBody::Plan { steps } => {
            let done = steps.iter().filter(|s| s.status == PlanStepStatus::Done).count();
            let texts: Vec<&str> = steps.iter().map(|s| s.text.as_str()).collect();
            format!("plan ({done}/{} done): {}", steps.len(), texts.join("; "))
        }
        ItemBody::Subagent { name, description, status } => {
            let status = match status {
                SubagentStatus::Running => "running",
                SubagentStatus::Done => "done",
                SubagentStatus::Failed => "failed",
            };
            format!("subagent {name} ({status}): {description}")
        }
        // The places of the files are the user's business.
        ItemBody::Media { items, caption } => {
            let files = items.iter().map(|m| format!("{} ({})", m.name, bytes(m.size))).collect::<Vec<_>>().join(", ");
            let caption = caption.as_ref().map(|c| format!(": {c}")).unwrap_or_default();
            format!("showed the user {files}{caption}")
        }
        ItemBody::Question { questions, .. } => format!("asked the user: {}", question_texts(questions)),
    })
}
