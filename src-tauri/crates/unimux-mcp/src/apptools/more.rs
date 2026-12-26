//! 1.3.0: `unimux_more`, the discovery tool of the variants that do not list every group ([`CatalogVariant::deferred`]):
//! `search` finds the groups, `describe` shows one, `call` runs one of its actions the way a direct call does (the same
//! gates, dialogs and retry memory).

use serde_json::{Value, json};

use super::registry::{COMPUTER, GROUPS, GroupDef};
use super::{AppTools, clip, fail, is_group, schema};
use crate::automation::{Automation, OpError};
use crate::catalog::CatalogVariant;
use crate::tools::CallCtx;

pub const MORE_TOOL: &str = "unimux_more";
/// Most groups a search with words answers.
const SEARCH_MAX: usize = 8;
const SUMMARY_CHARS: usize = 140;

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
    let mut text = format!("{} {}", g.name, g.intro);
    for d in super::APP_ACTIONS.iter().filter(|d| d.group == g.name) {
        text.push(' ');
        text.push_str(&schema::signature(d));
    }
    let text = text.to_lowercase();
    words.iter().filter(|w| text.contains(w.as_str())).count()
}

/// The groups the variant does not list that match a word of `query`, those that match most words first; all of them
/// without words.
fn search(variant: CatalogVariant, query: &str) -> Value {
    let words = words_of(query);
    let hidden = variant.deferred().into_iter().filter_map(|name| GROUPS.iter().find(|g| g.name == name));
    let mut found: Vec<(usize, &GroupDef)> = hidden.map(|g| (hits(g, &words), g)).collect();
    if !words.is_empty() {
        found.retain(|(n, _)| *n > 0);
        found.sort_by_key(|(n, _)| std::cmp::Reverse(*n));
        found.truncate(SEARCH_MAX);
    }
    json!({ "tools": found.into_iter().map(|(_, g)| found_row(g)).collect::<Vec<_>>() })
}

fn found_row(g: &GroupDef) -> Value {
    json!({ "name": g.name, "actions": schema::action_names(g.name), "summary": clip(g.intro, SUMMARY_CHARS) })
}

fn words_of(query: &str) -> Vec<String> {
    query.to_lowercase().split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()).map(str::to_string).collect()
}

/// The row of the group that uses programs, when `query` finds it (`crate::computer`).
pub(crate) fn computer_row(query: &str) -> Option<Value> {
    let words = words_of(query);
    (words.is_empty() || hits(&COMPUTER, &words) > 0).then(|| found_row(&COMPUTER))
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
    let unknown = || fail(format!("Unknown tool {name}. Use unimux_more search."));
    match text("action") {
        "search" => Ok(search(variant, text("query"))),
        "describe" => match (schema::help(name), schema::group_tool(name)) {
            (Some(help), Some(tool)) => Ok(json!({ "name": name, "help": help, "inputSchema": tool["inputSchema"] })),
            _ => unknown(),
        },
        "call" if !is_group(name) => unknown(),
        "call" if variant.groups().contains(&name) => {
            app.forget_question(&ctx.cell, name, &args["arguments"]);
            fail(format!("Call {name} directly."))
        }
        "call" => {
            let arguments = args.get("arguments").filter(|v| !v.is_null()).cloned().unwrap_or_else(|| json!({}));
            app.call(a, name, arguments, ctx).await
        }
        _ => fail("unimux_more needs an action: search, describe, call."),
    }
}
