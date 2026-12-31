//! 1.3.0: `unimux_more`, the discovery tool of the variants that do not list every group ([`CatalogVariant::deferred`]):
//! `search` finds the groups, `describe` shows one, `call` runs one of its actions the way a direct call does (the same
//! gates, dialogs and retry memory).

use serde_json::{Value, json};

use super::registry::{BROWSER, COMPUTER, GROUPS, GroupDef};
use super::{AppTools, clip, fail, is_group, schema};
use crate::automation::{Automation, OpError};
use crate::catalog::{self, CatalogVariant, Role};
use crate::service::model::{self, Stand};
use crate::tools::CallCtx;

pub const MORE_TOOL: &str = "unimux_more";
/// Most groups a search with words answers.
const SEARCH_MAX: usize = 8;
const SUMMARY_CHARS: usize = 140;

/// What a lead does with its agents, for a cell whose list has none of it.
pub const TEAM_TOOLS: [&str; 8] =
    ["wait_for", "create_task", "send_message", "get_tasks", "update_task", "list_agents", "read_inbox", "update_agent"];

/// The definition of a team tool, as a coordinator gets it.
fn team_tool(name: &str) -> Option<&'static Value> {
    let name = TEAM_TOOLS.iter().find(|tool| **tool == name)?;
    catalog::tools_for_role(Some(Role::Coordinator)).iter().find(|tool| tool["name"] == *name)
}

/// The team tool that `unimux_more` is to call, and its arguments.
pub(crate) fn team_call(args: &Value) -> Option<(&'static str, Value)> {
    let text = |key: &str| args.get(key).and_then(Value::as_str).unwrap_or_default().trim();
    let name = TEAM_TOOLS.iter().find(|tool| text("action") == "call" && **tool == text("name"))?;
    let arguments = args.get("arguments").filter(|v| !v.is_null()).cloned().unwrap_or_else(|| json!({}));
    Some((*name, arguments))
}

pub(crate) fn unknown(name: &str) -> String {
    format!("Unknown tool {name}. Use unimux_more search.")
}

pub(crate) fn directly(name: &str) -> String {
    format!("Call {name} directly.")
}

/// The definition `tools/list` sends.
pub fn more_tool() -> Value {
    json!({
        "name": MORE_TOOL,
        "description": "The unimux tools not listed here. search {query?} finds them (no query: all), describe {name} shows a tool's actions and fields, call {name, arguments} runs it.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "action": { "type": "string", "enum": ["search", "describe", "call"] },
                "query": { "type": "string", "description": "words, e.g. ssh key" },
                "name": { "type": "string", "description": "tool name from search" },
                "arguments": { "type": "object", "properties": {}, "description": "the tool's own arguments, action included" }
            },
            "required": ["action"]
        },
        // Like the group tools: the app asks the user itself.
        "annotations": { "readOnlyHint": false, "destructiveHint": false, "openWorldHint": false },
    })
}

/// How many of `words` the group's name, intro, actions or fields have.
fn hits(g: &GroupDef, words: &[String]) -> usize {
    count(&words_of(g), words)
}

fn count(text: &str, words: &[String]) -> usize {
    let text = text.to_lowercase();
    words.iter().filter(|w| text.contains(w.as_str())).count()
}

fn words_of(g: &GroupDef) -> String {
    let mut text = format!("{} {}", g.name, g.intro);
    for d in super::APP_ACTIONS.iter().filter(|d| d.group == g.name) {
        text.push(' ');
        text.push_str(&schema::signature(d));
    }
    text
}

/// The groups the variant does not list, and with `team` the team tools, that match a word of `query`, those that match most
/// words first; all of them without words.
fn search(variant: CatalogVariant, team: bool, query: &str) -> Value {
    let words = words_in(query);
    let hidden = variant.deferred().into_iter().filter_map(|name| GROUPS.iter().find(|g| g.name == name));
    let mut found: Vec<(usize, Value)> = hidden.map(|g| (hits(g, &words), found_row(g))).collect();
    for tool in TEAM_TOOLS.iter().filter(|_| team).filter_map(|name| team_tool(name)) {
        let (name, text) = (tool["name"].as_str().unwrap_or_default(), tool["description"].as_str().unwrap_or_default());
        found.push((count(&format!("{name} {text}"), &words), json!({ "name": name, "summary": clip(text, SUMMARY_CHARS) })));
    }
    if !words.is_empty() {
        found.retain(|(n, _)| *n > 0);
        found.sort_by_key(|(n, _)| std::cmp::Reverse(*n));
        found.truncate(SEARCH_MAX);
    }
    json!({ "tools": found.into_iter().map(|(_, row)| row).collect::<Vec<_>>() })
}

fn found_row(g: &GroupDef) -> Value {
    json!({ "name": g.name, "actions": schema::action_names(g.name), "summary": clip(g.intro, SUMMARY_CHARS) })
}

fn words_in(query: &str) -> Vec<String> {
    query.to_lowercase().split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()).map(str::to_string).collect()
}

/// The row of the group that uses programs, when `query` finds it (`crate::computer`).
pub(crate) fn computer_row(query: &str) -> Option<Value> {
    row_of(&COMPUTER, query)
}

/// The row of the group that uses web pages (`crate::browser`).
pub(crate) fn browser_row(query: &str) -> Option<Value> {
    row_of(&BROWSER, query)
}

fn row_of(group: &GroupDef, query: &str) -> Option<Value> {
    let words = words_in(query);
    (words.is_empty() || hits(group, &words) > 0).then(|| found_row(group))
}

/// Runs `unimux_more` for the caller of `ctx`, whose list is `variant`.
pub async fn run_more<A: Automation>(
    app: &AppTools,
    a: &A,
    variant: CatalogVariant,
    args: Value,
    ctx: &CallCtx,
) -> Result<Value, OpError> {
    app.access(a, &ctx.cell)?;
    let text = |key: &str| args.get(key).and_then(Value::as_str).unwrap_or_default().trim();
    let name = text("name");
    let unknown = || fail(self::unknown(name));
    let state = a.state();
    let team = matches!(model::stand_in(&state, &ctx.cell), Some(Stand::Free | Stand::Lead));
    match text("action") {
        "search" => Ok(search(variant, team, text("query"))),
        "describe" => match (schema::help(name), schema::group_tool(name)) {
            (Some(help), Some(tool)) => Ok(json!({ "name": name, "help": help, "inputSchema": tool["inputSchema"] })),
            _ => match team_tool(name) {
                Some(tool) => Ok(json!({ "name": name, "help": tool["description"], "inputSchema": tool["inputSchema"] })),
                None => unknown(),
            },
        },
        "call" if !is_group(name) => unknown(),
        "call" if variant.groups().contains(&name) => {
            app.forget_question(&ctx.cell, name, &args["arguments"]);
            fail(directly(name))
        }
        "call" => {
            let arguments = args.get("arguments").filter(|v| !v.is_null()).cloned().unwrap_or_else(|| json!({}));
            app.call(a, name, arguments, ctx).await
        }
        _ => fail("unimux_more needs an action: search, describe, call."),
    }
}
