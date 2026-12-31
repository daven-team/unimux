//! Which tools of our own server an Agent mode thread uses without a permission card of Claude, in one place. Everything that is
//! not here asks.
//!
//! Claude asks through the `approval` tool ([`crate::approval`]), which names the tool it wants to run. Codex goes by the hints
//! of the tools and asks about none of these. An ACP agent only sends a title it made up itself, which any server can have:
//! there the user is always asked.
//!
//! A card goes only where it would be the second question about one act, or a question about nothing: see [`Pass`]. The app has
//! the last word ([`crate::approval::ApprovalBridge::vouches`]).

use serde_json::Value;

use crate::apptools::more::MORE_TOOL;
use crate::apptools::registry::{BROWSER_GROUP, CHAT_GROUP, COMPUTER_GROUP};
use crate::apptools::{self, is_group, schema};
use crate::automation_tools::{ROUTINE_NO_UPDATE_TOOL, WORKFLOW_ANSWER_TOOL};
use crate::{catalog, schemas};

/// Our own tools as Claude names them.
const OWN_PREFIX: &str = "mcp__unimux__";

/// The one tool of the team that a chat has and unimux asks about: a template with prompts ([`has_prompts`]).
pub const SAVE_PRESET: &str = "save_preset";

/// Whether an agent of the template that `save_preset` gets is told something.
pub(crate) fn has_prompts(args: &Value) -> bool {
    args["cells"].as_array().is_some_and(|cells| cells.iter().any(|cell| cell["prompt"].as_str().is_some_and(|p| !p.is_empty())))
}

/// Why a call needs no permission card. While the user turned the questions of unimux off, the changes that it then asks nothing
/// about keep the card: it is the only question left.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Pass {
    /// It gives texts of unimux itself, or names, places and counts; or it only speaks to the user in the chat.
    Open,
    /// It gives contents: only those of the caller's own project and of no project.
    OwnProject,
    /// A change inside unimux that is seen at once and as easily undone, with notes and cards only of the caller's own project
    /// and of no project.
    Harmless,
    /// Unimux itself asks about every such call, with more in its question than the card has.
    AsksItself,
    /// Unimux itself asks about some of these calls: the app looks which.
    MayAsk,
    /// It uses a program of this computer or a web page. Unimux asks about each program and each final step, and about each site
    /// where the user may be signed in, on its own, at every permission level and whatever the settings say; a card before each
    /// click would only teach the user to press yes.
    Control,
}

/// Actions of a group that need no card, and why.
struct Unasked {
    group: &'static str,
    actions: &'static [&'static str],
    pass: Pass,
    /// The arguments with which it holds: the action does more, or asks less, with others.
    only: Option<fn(&Value) -> bool>,
    #[cfg_attr(not(test), allow(dead_code))]
    why: &'static str,
}

const fn row(group: &'static str, actions: &'static [&'static str], pass: Pass, why: &'static str) -> Unasked {
    Unasked { group, actions, pass, only: None, why }
}

/// Beside `help`, `get_context` and the actions `search` and `describe` of `unimux_more`, which only explain unimux and the
/// thread to itself. Each action was read before it came here. A read changes nothing, starts nothing and gives no key or token;
/// what the user or a script wrote may hold one that no rule finds, so it is here only when it was written to instruct agents, or
/// masked.
static UNASKED: &[Unasked] = &[
    row("projects", &["list", "get"], Pass::Open, "names, folders and colours of the projects, names of their grids"),
    row("grids", &["list"], Pass::Open, "names, profiles and roles of the cells, of an SSH host only its label"),
    row("usage", &["limits", "summary", "session"], Pass::OwnProject, "numbers, never an account"),
    row("threads", &["search", "read"], Pass::OwnProject, "chats of the own project, credentials in them are masked"),
    row("skills", &["list", "read"], Pass::OwnProject, "instructions that are written for agents"),
    row("agents", &["list", "read", "status"], Pass::OwnProject, "definitions, and how the threads of the own project do"),
    row(
        "dashboard",
        &["list"],
        Pass::OwnProject,
        "the cards of the own project; of the card of another agent neither text nor script",
    ),
    Unasked {
        only: Some(|args| matches!(args["op"].as_str(), Some("list" | "read"))),
        ..row("dashboard", &["pages"], Pass::OwnProject, "titles, and the text of the own pages; the other ops change them")
    },
    row("routines", &["list"], Pass::OwnProject, "the schedule of the own project, with what it tells its agents"),
    row("workflows", &["list"], Pass::OwnProject, "names, triggers and names of inputs of the own project"),
    row(CHAT_GROUP, &["show"], Pass::Open, "its handler asks about the files that need it, whatever the settings say"),
    row(CHAT_GROUP, &["ask"], Pass::Open, "it is itself a question to the user"),
    row("grids", &["open"], Pass::Harmless, "the user sees another grid"),
    row("projects", &["open"], Pass::Harmless, "the user sees another project"),
    row("projects", &["folderCreate", "folderRename", "move"], Pass::Harmless, "how the list of projects is sorted"),
    row("notes", &["create", "append", "open"], Pass::Harmless, "adds to the notes, takes nothing away"),
    row("library", &["create"], Pass::Harmless, "adds a note or a prompt; who sends it is asked with its text"),
    row("dashboard", &["add", "update", "move", "resize"], Pass::Harmless, "the agent's own cards, without a script"),
    row("projects", &["update"], Pass::MayAsk, "another folder for the agents of the project"),
    row("projects", &["remove", "folderRemove"], Pass::AsksItself, "names the project and what works in it"),
    row("ssh", &["removeHost", "removeKey", "removeIdentity", "installKey", "forgetKnownHost"], Pass::AsksItself, "names it"),
    row("databases", &["remove"], Pass::AsksItself, "names the connection"),
    row("git", &["push", "removeWorktree", "publish"], Pass::AsksItself, "names the folder, the branch and where it goes"),
    row("notes", &["remove"], Pass::AsksItself, "names the note"),
    row("library", &["delete"], Pass::AsksItself, "names the item"),
    row("skills", &["disable", "delete"], Pass::AsksItself, "names the skill"),
    row("mcpServers", &["enable", "disable"], Pass::AsksItself, "names the server, which only the user can add"),
    row("mcpServers", &["requestAdd"], Pass::AsksItself, "opens a form that adds nothing until the user saves it"),
    row("agents", &["delete"], Pass::AsksItself, "names the agent"),
    row("agents", &["team"], Pass::AsksItself, "names the team"),
    Unasked {
        only: Some(|args| args["clear"] != true),
        ..row("dashboard", &["setRefresh"], Pass::MayAsk, "a script the user has not allowed for this card yet is shown whole")
    },
    row("routines", &["create", "update", "delete"], Pass::AsksItself, "shows the routine"),
    row("workflows", &["create"], Pass::AsksItself, "shows the workflow"),
    row("databases", &["query"], Pass::MayAsk, "a query that changes data is shown whole"),
    row("databases", &["update"], Pass::MayAsk, "read-only turned off, or a saved password for another address"),
    row("ssh", &["addHost", "updateHost"], Pass::MayAsk, "a startup command, or a saved password for another address"),
    row("grids", &["restore"], Pass::MayAsk, "the agents that start again"),
    row("library", &["update", "send"], Pass::MayAsk, "a prompt that is replaced, or the text that goes to an agent"),
    row("skills", &["create", "update", "enable"], Pass::MayAsk, "the text that agents will follow, unless nothing changes"),
    row(
        "agents",
        &["create", "update", "start", "send"],
        Pass::MayAsk,
        "what an agent is told and may do, and the limits for one",
    ),
    row("routines", &["runNow"], Pass::MayAsk, "an agent with full access"),
    row("workflows", &["run"], Pass::MayAsk, "an agent with full access"),
    row("waits", &["create"], Pass::MayAsk, "a workflow with full access that starts after the wait"),
    row(
        COMPUTER_GROUP,
        &["programs", "open", "look", "picture", "click", "type", "scroll", "wait", "done"],
        Pass::Control,
        "the control asks about the program before it reads or does anything there",
    ),
    row(
        BROWSER_GROUP,
        &[
            "open", "tabs", "look", "picture", "click", "type", "press", "select", "scroll", "wait", "go", "upload", "handOver",
            "close",
        ],
        Pass::Control,
        "the browser asks before anything is sent, and before each step where the user may be signed in",
    ),
    row("git", &["init", "clone", "checkout"], Pass::MayAsk, "a folder with files, or changes that are not committed"),
];

/// A call on the list, as the permission prompt asks for it.
#[derive(Debug, Clone, PartialEq)]
pub struct OwnCall {
    /// The group, or the name of a tool that is no group.
    pub tool: String,
    pub pass: Pass,
    /// The arguments of the action, `action` included.
    pub args: Value,
}

/// The call a permission prompt asks for, when it is on the list with exactly the arguments the tool takes.
pub(crate) fn own_call(prompt_input: &Value) -> Option<OwnCall> {
    let (tool, input) = own_tool(prompt_input)?;
    let explains = match tool {
        "help" => is_help(input),
        "get_context" => schemas::tool(tool)?.parse(input).is_ok(),
        SAVE_PRESET => {
            let args = schemas::tool(tool)?.parse(input).ok().filter(has_prompts)?;
            return Some(OwnCall { tool: tool.to_string(), pass: Pass::AsksItself, args });
        }
        MORE_TOOL => match input["action"].as_str()? {
            "search" => has_only(input, &["action", "query"]) && input.get("query").is_none_or(Value::is_string),
            "describe" => has_only(input, &["action", "name"]) && is_known(input["name"].as_str()?),
            "call" if has_only(input, &["action", "name", "arguments"]) => {
                return group_call(input["name"].as_str()?, &input["arguments"]);
            }
            _ => false,
        },
        group => return group_call(group, input),
    };
    explains.then(|| OwnCall { tool: tool.to_string(), pass: Pass::Open, args: input.clone() })
}

fn group_call(group: &str, args: &Value) -> Option<OwnCall> {
    let def = apptools::find(group, args["action"].as_str()?)?;
    let on_list =
        |row: &&Unasked| row.group == group && row.actions.contains(&def.action) && row.only.is_none_or(|holds| holds(args));
    let row = UNASKED.iter().find(on_list)?;
    // The arguments as the tool takes them: what it asks about goes by them.
    let args = schema::action_schema(def).parse(args).ok()?;
    Some(OwnCall { tool: def.group.to_string(), pass: row.pass, args })
}

/// The actions that unimux itself asks about, some of them ([`Pass::MayAsk`]) only sometimes: the app proves of each that a call
/// without the card of Claude is asked about.
pub fn left_to_unimux(pass: Pass) -> impl Iterator<Item = (&'static str, &'static str)> {
    UNASKED.iter().filter(move |row| row.pass == pass).flat_map(|row| row.actions.iter().map(|action| (row.group, *action)))
}

/// A group, also one that only an app with the control or the browser has.
fn is_known(group: &str) -> bool {
    is_group(group) || matches!(group, COMPUTER_GROUP | BROWSER_GROUP)
}

/// `help` alone or with a topic it knows.
fn is_help(input: &Value) -> bool {
    let known = |topic: &str| catalog::help(topic).is_some() || is_known(topic) || catalog::extra_help(topic).is_some();
    has_only(input, &["topic"]) && input.get("topic").is_none_or(|topic| topic.as_str().is_some_and(known))
}

/// Whether a permission prompt names a tool that needs none: it changes nothing but the run of its own thread. Nobody may be there
/// to answer then, so nobody has to vouch for it either.
pub(crate) fn needs_no_permission(prompt_input: &Value) -> bool {
    matches!(own_tool(prompt_input), Some((ROUTINE_NO_UPDATE_TOOL | WORKFLOW_ANSWER_TOOL, _)))
}

/// The tool of our own server a permission prompt names, and its input.
fn own_tool(prompt_input: &Value) -> Option<(&str, &Value)> {
    Some((prompt_input["tool_name"].as_str()?.strip_prefix(OWN_PREFIX)?, &prompt_input["input"]))
}

fn has_only(input: &Value, known: &[&str]) -> bool {
    input.as_object().is_some_and(|fields| fields.keys().all(|name| known.contains(&name.as_str())))
}

#[cfg(test)]
#[path = "used_later_tests.rs"]
mod used_later;

#[cfg(test)]
mod tests {
    use std::collections::BTreeSet;

    use serde_json::json;

    use super::*;
    use crate::approval::APPROVAL_TOOL;
    use crate::apptools::{APP_ACTIONS, ActionDef, Gate, asks};

    /// The actions that keep the card, and why. A new action goes here or, once its code was read, on [`UNASKED`].
    const CARDS: &[(&str, &[&str], &str)] = &[
        ("projects", &["create"], "gives agents a folder"),
        (
            "ssh",
            &[
                "hosts",
                "getHost",
                "keys",
                "generateKey",
                "updateKey",
                "identities",
                "addIdentity",
                "updateIdentity",
                "test",
                "open",
                "knownHosts",
            ],
            "servers and logins of the user",
        ),
        ("databases", &["list", "get", "add", "duplicate", "test", "open", "createSqlite"], "databases of the user"),
        (
            "git",
            &[
                "status",
                "log",
                "diff",
                "branches",
                "stage",
                "unstage",
                "commit",
                "fetch",
                "pull",
                "worktrees",
                "createWorktree",
                "githubStatus",
            ],
            "repositories and files of the user",
        ),
        ("notes", &["list", "get", "update"], "the old name of library, in no list"),
        ("files", &["open"], "files of the user"),
        ("library", &["list", "read"], "texts the user wrote for themselves, a password among them is found by no rule"),
        ("mcpServers", &["list", "test"], "settings that go with keys of the user, and a test starts the program"),
        ("agents", &["stop"], "ends the work of an agent"),
        ("dashboard", &["remove"], "takes away what the user looks at"),
        ("workflows", &["status"], "the values the user typed for a run and what scripts printed"),
        ("waits", &["list", "close"], "what wakes an agent from outside"),
    ];

    /// The changes that pass, by name: this list and [`UNASKED`] say the same, so nothing passes by a slip in one of them.
    const HARMLESS: &[&str] = &[
        "dashboard add",
        "dashboard move",
        "dashboard resize",
        "dashboard update",
        "grids open",
        "library create",
        "notes append",
        "notes create",
        "notes open",
        "projects folderCreate",
        "projects folderRename",
        "projects move",
        "projects open",
    ];

    /// What asks itself without a gate in the registry: a form that the user saves.
    const ASKED_ELSEWHERE: &[&str] = &["mcpServers requestAdd"];

    /// The tools that are no groups and ask: they belong to a team of terminal cells, or the CLI itself calls them.
    const TOOLS_THAT_ASK: &[&str] = &[
        APPROVAL_TOOL,
        "add_agents",
        "acknowledge_message",
        "apply_snippet",
        "close_grid",
        "create_grid",
        "create_task",
        "deliver",
        "deliver_message",
        "deliver_task",
        "get_messages",
        "get_snippet",
        "get_tasks",
        "list_agents",
        "list_library",
        "read_inbox",
        "save_preset",
        "save_snippet",
        "send_message",
        "snippets",
        "update_agent",
        "update_grid",
        "update_task",
        "wait_for",
    ];

    fn asked_for(tool: &str, input: Value) -> Value {
        json!({ "tool_name": format!("mcp__unimux__{tool}"), "input": input })
    }

    fn call(tool: &str, input: &Value) -> Option<OwnCall> {
        own_call(&asked_for(tool, input.clone()))
    }

    fn name_of(def: &ActionDef) -> String {
        format!("{} {}", def.group, def.action)
    }

    fn row_of(def: &ActionDef) -> Option<&'static Unasked> {
        UNASKED.iter().find(|row| row.group == def.group && row.actions.contains(&def.action))
    }

    /// The names of the actions with this pass, in order.
    fn named(pass: Pass) -> Vec<String> {
        let mut names: Vec<String> =
            APP_ACTIONS.iter().filter(|def| row_of(def).is_some_and(|row| row.pass == pass)).map(name_of).collect();
        names.sort();
        names
    }

    /// Fails for a tool or an action nobody sorted: read what it does, then put it on [`UNASKED`] or among those that keep the card.
    #[test]
    fn every_tool_and_action_is_sorted_once() {
        let passes = UNASKED.iter().flat_map(|r| r.actions.iter().map(|a| (r.group, *a)));
        let cards = CARDS.iter().flat_map(|(group, actions, _)| actions.iter().map(|a| (*group, *a)));
        let sorted: Vec<(&str, &str)> = passes.chain(cards).collect();
        let once: BTreeSet<_> = sorted.iter().copied().collect();
        assert_eq!(once.len(), sorted.len(), "sorted twice");
        assert_eq!(once, APP_ACTIONS.iter().map(|d| (d.group, d.action)).collect());
        assert!(UNASKED.iter().map(|r| r.why).chain(CARDS.iter().map(|(_, _, why)| *why)).all(|why| !why.is_empty()));

        let known = ["help", "get_context", MORE_TOOL, ROUTINE_NO_UPDATE_TOOL, WORKFLOW_ANSWER_TOOL];
        let sorted: BTreeSet<&str> = known.into_iter().chain(TOOLS_THAT_ASK.iter().copied()).collect();
        let listed = catalog::variants().flat_map(|v| [true, false].map(|on| catalog::tools_for(v, on))).flatten();
        let listed = listed.filter_map(|tool| tool["name"].as_str()).filter(|name| !is_group(name));
        let all =
            catalog::definitions_all().iter().map(|t| t.name).chain(listed).chain(catalog::LEGACY_OPERATIONS.iter().copied());
        let own = [APPROVAL_TOOL, ROUTINE_NO_UPDATE_TOOL, WORKFLOW_ANSWER_TOOL];
        assert_eq!(sorted, all.chain(own).collect());
        for tool in TOOLS_THAT_ASK {
            assert_eq!(call(tool, &json!({})), None, "{tool}");
        }
    }

    /// The card is gone only where nobody misses it: a pass that says so of an action which does not ask fails here.
    #[test]
    fn every_pass_fits_the_gate_of_its_action() {
        assert_eq!(named(Pass::Harmless), HARMLESS);
        let settings = json!({ "settings": {} });
        for def in APP_ACTIONS {
            let (name, asks) = (name_of(def), asks(def.gate, &settings));
            let is_asked_elsewhere = ASKED_ELSEWHERE.contains(&name.as_str());
            match row_of(def).map(|row| row.pass) {
                Some(Pass::AsksItself) => assert_eq!(asks, !is_asked_elsewhere, "{name}"),
                Some(Pass::Open | Pass::OwnProject) => assert!(def.gate == Gate::Read || def.group == CHAT_GROUP, "{name}"),
                // An action that always asks belongs to the row above: its card would be a second question.
                Some(Pass::Harmless | Pass::MayAsk) | None => assert!(!asks && !is_asked_elsewhere, "{name}"),
                Some(Pass::Control) => {}
            }
            // Nothing else goes by the word of the control, and none of its actions by another reason.
            assert_eq!(row_of(def).map(|row| row.pass) == Some(Pass::Control), def.gate == Gate::Control, "{name}");
        }
    }

    /// The smallest arguments an action takes.
    fn least(def: &ActionDef) -> Value {
        let mut args = json!({ "action": def.action });
        for (name, kind, _) in def.fields.iter().filter(|(_, _, required)| *required) {
            args[*name] = match kind {
                apptools::FieldKind::Choice(values) => json!(values[0]),
                apptools::FieldKind::Int => json!(1),
                apptools::FieldKind::Strings | apptools::FieldKind::Questions | apptools::FieldKind::Objects => json!([]),
                apptools::FieldKind::Json => json!({}),
                _ => json!("x"),
            };
        }
        args
    }

    #[test]
    fn exactly_the_actions_on_the_list_pass_directly_and_through_more() {
        for def in APP_ACTIONS {
            let args = least(def);
            assert!(schema::action_schema(def).parse(&args).is_ok(), "{args}");
            let pass = row_of(def).map(|row| row.pass);
            let more = json!({ "action": "call", "name": def.group, "arguments": args });
            for (tool, input) in [(def.group, &args), (MORE_TOOL, &more)] {
                let found = call(tool, input);
                assert_eq!(found.as_ref().map(|found| found.pass), pass, "{tool} {input}");
                assert!(found.is_none_or(|r| r.tool == def.group && r.args == args));
                // Nothing beside what the tool takes.
                let mut odd = input.clone();
                odd["unheardOf"] = json!(true);
                assert_eq!(call(tool, &odd), None, "{tool} {odd}");
            }
            let mut odd = more.clone();
            odd["arguments"]["unheardOf"] = json!(true);
            assert_eq!(call(MORE_TOOL, &odd), None, "{odd}");
        }
    }

    /// Notes and prompts of the user, values typed for a run and the output of scripts come as they are, so a password in them too.
    #[test]
    fn a_read_that_gives_free_texts_unmasked_asks() {
        for (group, args, passes) in [
            ("library", json!({ "action": "list" }), false),
            ("library", json!({ "action": "read", "itemId": "n" }), false),
            ("notes", json!({ "action": "get", "noteId": "n" }), false),
            ("workflows", json!({ "action": "status", "runId": "r" }), false),
            ("workflows", json!({ "action": "list" }), true),
        ] {
            let more = json!({ "action": "call", "name": group, "arguments": args });
            assert_eq!((call(group, &args).is_some(), call(MORE_TOOL, &more).is_some()), (passes, passes), "{group} {args}");
        }
    }

    #[test]
    fn the_explaining_tools_pass_only_in_their_own_shape() {
        for (tool, input, passes) in [
            ("help", json!({}), true),
            ("help", json!({ "topic": "agents" }), true),
            ("help", json!({ "topic": "limits" }), true),
            ("help", json!({ "topic": "charts" }), true),
            ("help", json!({ "topic": "nothing" }), false),
            ("help", json!({ "topic": 1 }), false),
            ("help", json!({ "topic": "agents", "x": 1 }), false),
            ("help", Value::Null, false),
            ("get_context", json!({}), true),
            ("get_context", json!({ "profiles": true }), true),
            ("get_context", json!({ "profiles": "all" }), false),
            ("get_context", json!({ "x": 1 }), false),
            ("get_context", Value::Null, false),
            (MORE_TOOL, json!({ "action": "search" }), true),
            (MORE_TOOL, json!({ "action": "search", "query": "pause" }), true),
            (MORE_TOOL, json!({ "action": "search", "query": ["pause"] }), false),
            (MORE_TOOL, json!({ "action": "search", "name": "agents" }), false),
            (MORE_TOOL, json!({ "action": "describe", "name": "agents" }), true),
            (MORE_TOOL, json!({ "action": "describe", "name": "nothing" }), false),
            (MORE_TOOL, json!({ "action": "describe" }), false),
            (MORE_TOOL, json!({ "action": "call" }), false),
            (MORE_TOOL, json!({ "action": "call", "name": "agents" }), false),
            (MORE_TOOL, json!({ "action": "call", "name": MORE_TOOL, "arguments": { "action": "search" } }), false),
            (MORE_TOOL, json!({ "action": "other" }), false),
            (MORE_TOOL, json!({}), false),
            ("dashboard", json!({ "action": "pages", "op": "list" }), true),
            ("dashboard", json!({ "action": "pages", "op": "read", "pageId": "p" }), true),
            ("dashboard", json!({ "action": "pages", "op": "remove", "pageId": "p" }), false),
            ("dashboard", json!({ "action": "pages" }), false),
            // Ends the refresh, and nobody asks about that.
            ("dashboard", json!({ "action": "setRefresh", "cardId": "c", "clear": true }), false),
            ("dashboard", json!({ "action": "setRefresh", "cardId": "c", "argv": ["x"], "everySeconds": 60 }), true),
            ("agents", json!({ "action": "List" }), false),
            ("agents", json!({ "action": "list", "projectId": 1 }), false),
        ] {
            assert_eq!(call(tool, &input).is_some(), passes, "{tool} {input}");
        }
    }

    /// Unimux asks about a template with prompts only, so the card of the others stays.
    #[test]
    fn a_template_with_prompts_is_left_to_unimux() {
        let template = |cell: Value| json!({ "name": "Kit", "cells": [cell] });
        let told = template(json!({ "profileId": "claude", "prompt": "build it" }));
        let call = call(SAVE_PRESET, &told).unwrap();
        assert_eq!((call.tool.as_str(), call.pass, &call.args), (SAVE_PRESET, Pass::AsksItself, &told));
        for other in [json!({ "profileId": "claude" }), json!({ "profileId": "claude", "prompt": "" }), json!({ "prompt": 1 })] {
            assert_eq!(super::own_call(&asked_for(SAVE_PRESET, template(other.clone()))), None, "{other}");
        }
    }

    #[test]
    fn the_tool_of_another_server_is_never_ours() {
        for name in
            ["mcp__other__help", "mcp__Unimux__help", "mcp__unimux_2__help", "mcp__unimux__x__help", "help", "unimux: help"]
        {
            assert_eq!(own_call(&json!({ "tool_name": name, "input": {} })), None, "{name}");
        }
        assert_eq!(own_call(&Value::Null), None);
    }

    /// Codex asks about a tool by its hints alone, so they must stay quiet for a tool with reads on the list.
    #[test]
    fn the_hints_keep_codex_from_asking_about_them() {
        for variant in catalog::variants() {
            for tool in catalog::tools_for(variant, true) {
                let name = tool["name"].as_str().unwrap();
                if ["help", "get_context", MORE_TOOL].contains(&name) || UNASKED.iter().any(|r| r.group == name) {
                    let hints = &tool["annotations"];
                    assert_eq!((&hints["destructiveHint"], &hints["openWorldHint"]), (&json!(false), &json!(false)), "{name}");
                }
            }
        }
    }
}
