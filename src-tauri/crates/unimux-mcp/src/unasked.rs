//! Which tools of our own server an Agent mode thread uses without a permission question, in one place. Everything that is not
//! here asks.
//!
//! Claude asks through the `approval` tool ([`crate::approval`]), which names the tool it wants to run. Codex goes by the hints
//! of the tools and asks about none of these. An ACP agent only sends a title it made up itself, which any server can have:
//! there the user is always asked.

use serde_json::Value;

use crate::apptools::more::MORE_TOOL;
use crate::apptools::registry::CHAT_GROUP;
use crate::apptools::{self, Gate, is_group, schema};
use crate::automation_tools::{ROUTINE_NO_UPDATE_TOOL, WORKFLOW_ANSWER_TOOL};
use crate::{catalog, schemas};

/// Our own tools as Claude names them.
const OWN_PREFIX: &str = "mcp__unimux__";

/// What a read on the list may give without a question.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Reach {
    /// Texts of unimux itself, or names, places and counts.
    Open,
    /// Contents: only those of the caller's own project and of no project.
    OwnProject,
}

/// Actions of a group that only read what unimux itself keeps, and why they need no question.
struct Reads {
    group: &'static str,
    actions: &'static [&'static str],
    reach: Reach,
    /// A field that must have one of these values: the action does more with the others.
    only: Option<(&'static str, &'static [&'static str])>,
    #[cfg_attr(not(test), allow(dead_code))]
    why: &'static str,
}

const fn reads(group: &'static str, actions: &'static [&'static str], reach: Reach, why: &'static str) -> Reads {
    Reads { group, actions, reach, only: None, why }
}

/// Beside `help`, `get_context` and the actions `search` and `describe` of `unimux_more`, which only explain unimux and the
/// thread to itself. Each action was read before it came here: it changes nothing, starts nothing and gives no key or token. What
/// the user or a script wrote may hold one that no rule finds, so it is here only when it was written to instruct agents, or
/// masked.
static READS: &[Reads] = &[
    reads("projects", &["list", "get"], Reach::Open, "names, folders and colours of the projects, names of their grids"),
    reads("grids", &["list"], Reach::Open, "names, profiles and roles of the cells, of an SSH host only its label"),
    reads("usage", &["limits", "summary", "session"], Reach::OwnProject, "numbers, never an account"),
    reads("threads", &["search", "read"], Reach::OwnProject, "chats of the own project, credentials in them are masked"),
    reads("skills", &["list", "read"], Reach::OwnProject, "instructions that are written for agents"),
    reads("agents", &["list", "read", "status"], Reach::OwnProject, "definitions, and how the threads of the own project do"),
    reads(
        "dashboard",
        &["list"],
        Reach::OwnProject,
        "the cards of the own project; of the card of another agent neither text nor script",
    ),
    Reads {
        only: Some(("op", &["list", "read"])),
        ..reads("dashboard", &["pages"], Reach::OwnProject, "titles, and the text of the own pages; the other ops change them")
    },
    reads("routines", &["list"], Reach::OwnProject, "the schedule of the own project, with what it tells its agents"),
    reads("workflows", &["list"], Reach::OwnProject, "names, triggers and names of inputs of the own project"),
];

/// A read on the list, as the permission prompt asks for it.
#[derive(Debug, Clone, PartialEq)]
pub struct OwnRead {
    /// The group, or the name of a tool that is no group.
    pub tool: String,
    pub reach: Reach,
    /// The arguments of the action, `action` included.
    pub args: Value,
}

/// The read a permission prompt asks for, when it is on the list with exactly the arguments the tool takes.
pub(crate) fn own_read(prompt_input: &Value) -> Option<OwnRead> {
    let (tool, input) = own_tool(prompt_input)?;
    let explains = match tool {
        "help" => is_help(input),
        "get_context" => schemas::tool(tool)?.parse(input).is_ok(),
        MORE_TOOL => match input["action"].as_str()? {
            "search" => has_only(input, &["action", "query"]) && input.get("query").is_none_or(Value::is_string),
            "describe" => has_only(input, &["action", "name"]) && is_group(input["name"].as_str()?),
            "call" if has_only(input, &["action", "name", "arguments"]) => {
                return group_read(input["name"].as_str()?, &input["arguments"]);
            }
            _ => false,
        },
        group => return group_read(group, input),
    };
    explains.then(|| OwnRead { tool: tool.to_string(), reach: Reach::Open, args: input.clone() })
}

fn group_read(group: &str, args: &Value) -> Option<OwnRead> {
    let def = apptools::find(group, args["action"].as_str()?)?;
    let on_list = |reads: &&Reads| {
        reads.group == group
            && reads.actions.contains(&def.action)
            && reads.only.is_none_or(|(field, values)| args[field].as_str().is_some_and(|value| values.contains(&value)))
    };
    let reads = READS.iter().find(on_list)?;
    let fits = def.gate == Gate::Read && schema::action_schema(def).parse(args).is_ok();
    fits.then(|| OwnRead { tool: def.group.to_string(), reach: reads.reach, args: args.clone() })
}

/// `help` alone or with a topic it knows.
fn is_help(input: &Value) -> bool {
    let known = |topic: &str| catalog::help(topic).is_some() || is_group(topic) || catalog::extra_help(topic).is_some();
    has_only(input, &["topic"]) && input.get("topic").is_none_or(|topic| topic.as_str().is_some_and(known))
}

/// Whether a permission prompt names a tool that needs none: it changes nothing but the run of its own thread, or it shows a
/// file in the chat, where unimux itself asks about the files that need it.
pub(crate) fn needs_no_permission(prompt_input: &Value) -> bool {
    match own_tool(prompt_input) {
        Some((ROUTINE_NO_UPDATE_TOOL | WORKFLOW_ANSWER_TOOL, _)) => true,
        Some((CHAT_GROUP, input)) => is_show(input),
        // It runs any tool: only this very call passes.
        Some((MORE_TOOL, input)) => {
            has_only(input, &["action", "name", "arguments"])
                && input["action"] == "call"
                && input["name"] == CHAT_GROUP
                && is_show(&input["arguments"])
        }
        _ => false,
    }
}

/// The tool of our own server a permission prompt names, and its input.
fn own_tool(prompt_input: &Value) -> Option<(&str, &Value)> {
    Some((prompt_input["tool_name"].as_str()?.strip_prefix(OWN_PREFIX)?, &prompt_input["input"]))
}

fn is_show(input: &Value) -> bool {
    has_only(input, &["action", "paths", "caption"]) && input["action"] == "show"
}

fn has_only(input: &Value, known: &[&str]) -> bool {
    input.as_object().is_some_and(|fields| fields.keys().all(|name| known.contains(&name.as_str())))
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeSet;

    use serde_json::json;

    use super::*;
    use crate::approval::APPROVAL_TOOL;
    use crate::apptools::APP_ACTIONS;

    /// The actions that ask, and why. A new action goes here or, once its code was read, on [`READS`].
    const ASKS: &[(&str, &[&str], &str)] = &[
        (
            "projects",
            &["create", "update", "remove", "open", "folderCreate", "folderRename", "folderRemove", "move"],
            "changes the projects or what the user sees",
        ),
        ("grids", &["open", "restore"], "shows a grid or starts its cells"),
        (
            "ssh",
            &[
                "hosts",
                "getHost",
                "addHost",
                "updateHost",
                "removeHost",
                "keys",
                "generateKey",
                "updateKey",
                "removeKey",
                "identities",
                "addIdentity",
                "updateIdentity",
                "removeIdentity",
                "test",
                "installKey",
                "open",
                "knownHosts",
                "forgetKnownHost",
            ],
            "servers and logins of the user",
        ),
        (
            "databases",
            &["list", "get", "add", "update", "remove", "duplicate", "test", "open", "createSqlite", "query"],
            "databases of the user",
        ),
        (
            "git",
            &[
                "status",
                "log",
                "diff",
                "branches",
                "init",
                "clone",
                "stage",
                "unstage",
                "commit",
                "fetch",
                "pull",
                "push",
                "checkout",
                "worktrees",
                "createWorktree",
                "removeWorktree",
                "githubStatus",
                "publish",
            ],
            "repositories and files of the user",
        ),
        ("notes", &["list", "get", "create", "update", "append", "remove", "open"], "the old name of library, in no list"),
        ("files", &["open"], "files of the user"),
        ("library", &["list", "read"], "texts the user wrote for themselves, a password among them is found by no rule"),
        ("library", &["create", "update", "delete", "send"], "changes or sends"),
        ("skills", &["create", "update", "disable", "enable", "delete"], "changes what agents are told"),
        ("mcpServers", &["list", "test", "enable", "disable", "requestAdd"], "settings that go with keys of the user"),
        ("agents", &["create", "update", "delete", "start", "stop"], "changes or starts agents"),
        ("dashboard", &["add", "update", "move", "resize", "remove", "setRefresh"], "changes the dashboard or runs a script"),
        ("routines", &["create", "update", "delete", "runNow"], "changes the schedule or starts a run"),
        ("workflows", &["status"], "the values the user typed for a run and what scripts printed"),
        ("workflows", &["run", "create"], "starts or makes a workflow"),
        ("waits", &["create", "list", "close"], "what wakes an agent from outside"),
        (CHAT_GROUP, &["ask"], "speaks to the user"),
    ];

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

    fn read(tool: &str, input: &Value) -> Option<OwnRead> {
        own_read(&asked_for(tool, input.clone()))
    }

    /// Fails for a tool or an action nobody sorted: read what it does, then put it on [`READS`] or among those that ask.
    #[test]
    fn every_tool_and_action_is_sorted_once() {
        let passes = READS.iter().flat_map(|r| r.actions.iter().map(|a| (r.group, *a)));
        let shows = [(CHAT_GROUP, "show")];
        let asks = ASKS.iter().flat_map(|(group, actions, _)| actions.iter().map(|a| (*group, *a)));
        let sorted: Vec<(&str, &str)> = passes.chain(shows).chain(asks).collect();
        let once: BTreeSet<_> = sorted.iter().copied().collect();
        assert_eq!(once.len(), sorted.len(), "sorted twice");
        assert_eq!(once, APP_ACTIONS.iter().map(|d| (d.group, d.action)).collect());
        assert!(READS.iter().map(|r| r.why).chain(ASKS.iter().map(|(_, _, why)| *why)).all(|why| !why.is_empty()));

        let known = ["help", "get_context", MORE_TOOL, ROUTINE_NO_UPDATE_TOOL, WORKFLOW_ANSWER_TOOL];
        let sorted: BTreeSet<&str> = known.into_iter().chain(TOOLS_THAT_ASK.iter().copied()).collect();
        let listed = catalog::variants().flat_map(|v| [true, false].map(|on| catalog::tools_for(v, on))).flatten();
        let listed = listed.filter_map(|tool| tool["name"].as_str()).filter(|name| !is_group(name));
        let all =
            catalog::definitions_all().iter().map(|t| t.name).chain(listed).chain(catalog::LEGACY_OPERATIONS.iter().copied());
        let own = [APPROVAL_TOOL, ROUTINE_NO_UPDATE_TOOL, WORKFLOW_ANSWER_TOOL];
        assert_eq!(sorted, all.chain(own).collect());
        for tool in TOOLS_THAT_ASK {
            assert_eq!(read(tool, &json!({})), None, "{tool}");
        }
    }

    /// The smallest arguments an action takes.
    fn least(def: &apptools::ActionDef) -> Value {
        let mut args = json!({ "action": def.action });
        for (name, kind, _) in def.fields.iter().filter(|(_, _, required)| *required) {
            args[*name] = match kind {
                apptools::FieldKind::Choice(values) => json!(values[0]),
                apptools::FieldKind::Int => json!(1),
                apptools::FieldKind::Strings | apptools::FieldKind::Questions => json!([]),
                apptools::FieldKind::Json => json!({}),
                _ => json!("x"),
            };
        }
        args
    }

    #[test]
    fn exactly_the_reads_on_the_list_pass_directly_and_through_more() {
        for def in APP_ACTIONS {
            let args = least(def);
            assert!(schema::action_schema(def).parse(&args).is_ok(), "{args}");
            let on_list = READS.iter().any(|r| r.group == def.group && r.actions.contains(&def.action));
            let more = json!({ "action": "call", "name": def.group, "arguments": args });
            for (tool, input) in [(def.group, &args), (MORE_TOOL, &more)] {
                let found = read(tool, input);
                assert_eq!(found.is_some(), on_list, "{tool} {input}");
                assert!(found.is_none_or(|r| r.tool == def.group && r.args == args && def.gate == Gate::Read));
                // Nothing beside what the tool takes.
                let mut odd = input.clone();
                odd["force"] = json!(true);
                assert_eq!(read(tool, &odd), None, "{tool} {odd}");
            }
            let mut odd = more.clone();
            odd["arguments"]["force"] = json!(true);
            assert_eq!(read(MORE_TOOL, &odd), None, "{odd}");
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
            assert_eq!((read(group, &args).is_some(), read(MORE_TOOL, &more).is_some()), (passes, passes), "{group} {args}");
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
            ("agents", json!({ "action": "List" }), false),
            ("agents", json!({ "action": "list", "projectId": 1 }), false),
        ] {
            assert_eq!(read(tool, &input).is_some(), passes, "{tool} {input}");
        }
    }

    #[test]
    fn the_tool_of_another_server_is_never_ours() {
        for name in
            ["mcp__other__help", "mcp__Unimux__help", "mcp__unimux_2__help", "mcp__unimux__x__help", "help", "unimux: help"]
        {
            assert_eq!(own_read(&json!({ "tool_name": name, "input": {} })), None, "{name}");
        }
        assert_eq!(own_read(&Value::Null), None);
    }

    /// Codex asks about a tool by its hints alone, so they must stay quiet for a tool with reads on the list.
    #[test]
    fn the_hints_keep_codex_from_asking_about_them() {
        for variant in catalog::variants() {
            for tool in catalog::tools_for(variant, true) {
                let name = tool["name"].as_str().unwrap();
                if ["help", "get_context", MORE_TOOL].contains(&name) || READS.iter().any(|r| r.group == name) {
                    let hints = &tool["annotations"];
                    assert_eq!((&hints["destructiveHint"], &hints["openWorldHint"]), (&json!(false), &json!(false)), "{name}");
                }
            }
        }
    }
}
