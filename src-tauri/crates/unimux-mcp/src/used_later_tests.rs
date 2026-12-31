//! What every tool of ours makes, whether it passes without a question, and which later act uses what it made. A thing made
//! without a question must not act later unseen: an agent would plant a harmless looking prompt, and the user would allow its
//! name. So the later act shows what will act, pins it and refuses when it changed meanwhile; where that cannot be, the making
//! asks.
//!
//! A new tool or action needs a row here ([`every_tool_has_a_row`]). Read what it does, name every later use, and give the test
//! that proves how the use is closed.

use std::collections::{BTreeMap, BTreeSet};

use super::*;
use crate::approval::APPROVAL_TOOL;
use crate::apptools::more::TEAM_TOOLS;
use crate::apptools::{APP_ACTIONS, Gate, asks};

/// Who asks about the call at the time it is made. Codex asks about nothing but [`Now::Cli`], and Claude has its card for what is
/// not in [`UNASKED`]: what neither unimux nor the hints ask about counts as passed, because somewhere nobody asks.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Now {
    /// Nobody, at least with one of the CLIs.
    Passes,
    /// Unimux, when there is something to ask about.
    Sometimes,
    /// Unimux, every time.
    Asks,
    /// Every CLI, by the hints of the tool: the whole text is among the arguments it shows.
    Cli,
}

/// Why a later use does not act unseen.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Closed {
    /// The question of the later act shows what acts, and the act is refused when that changed meanwhile.
    Shown,
    /// The user agreed to it when it was made.
    AtMaking,
    /// The user does it with their own hand and sees it first.
    ByHand,
    /// Nothing in a folder acts before the user trusts the folder.
    Trust,
}
use Closed::{AtMaking, ByHand, Shown, Trust};
use Now::{Asks, Cli, Passes, Sometimes};

/// The later act, why it is closed, and the test that proves it: a file under `src-tauri/crates` or `test`, and its name there.
type Use = (&'static str, Closed, &'static str, &'static str);

struct Row {
    tool: &'static str,
    /// None for a tool that is no group.
    actions: &'static [&'static str],
    makes: &'static str,
    now: Now,
    later: &'static [Use],
}

const fn row(tool: &'static str, actions: &'static [&'static str], makes: &'static str, now: Now, later: &'static [Use]) -> Row {
    Row { tool, actions, makes, now, later }
}

const NOTHING: &str = "nothing";

const SENT: Use =
    ("library send", Shown, "unimux-app/src/mcp_app/guard.rs", "library_send_asks_with_the_text_and_sends_no_other");
const APPLIED: Use = (
    "snippets apply",
    Shown,
    "unimux-mcp/src/service/snippets_tests.rs",
    "applying_a_snippet_asks_with_its_text_and_assigns_no_other",
);
/// It lands in the prompt of a terminal unsent, unless it sends itself, and that is asked about when it is made. Where every
/// line would run by itself, the user sees all of them first.
const INSERTED: Use = (
    "the user inserts a prompt",
    ByHand,
    "test/snippet-lines.test.ts",
    "shows all of the text before a terminal runs it line by line",
);
const RESTORED: Use = ("grids restore", Shown, "unimux-app/src/mcp_app/guard.rs", "restoring_an_archived_team_asks");
const QUERIED: Use = ("databases query", Shown, "unimux-app/src/mcp_app/db_query.rs", "delete_asks_and_denied_changes_nothing");
const INSTALLED: Use =
    ("ssh installKey", Shown, "unimux-app/src/mcp_app/ssh_probe.rs", "install_key_refuses_another_server_than_the_user_allowed");
const PUSHED: Use = ("git push", Shown, "unimux-app/src/mcp_app/in_chat_tests.rs", "a_push_says_how_many_commits_go_out");
/// Agents, skills and settings that lie in a folder.
const TRUSTED: Use = (
    "agents start",
    Trust,
    "unimux-app/src/mcp_app/agents_tests.rs",
    "an_agent_starts_nothing_in_a_folder_the_user_does_not_trust",
);
/// The folder may be one the user trusts already.
const ELSEWHERE: Use =
    ("agents start", Shown, "unimux-app/src/mcp_app/agents_tests.rs", "a_start_in_another_folder_than_the_callers_asks");
const FOLLOWED: Use =
    ("agents start", AtMaking, "unimux-app/src/mcp_app/skills.rs", "update_in_the_own_project_asks_unless_the_questions_are_off");
const STARTED: Use =
    ("agents start", AtMaking, "unimux-app/src/mcp_app/agents_tests.rs", "create_with_mcp_servers_asks_with_a_diff");

/// What the yes to agents with prompts brings beside them: whoever asked leads them, and tells them what comes next. The
/// question says so ([`crate::apptools::registry::TEAM_LEAD`]); a text for one that may do more than its lead is asked about.
const LED: &str = "unimux-mcp/src/service/lead_tests.rs";
const LED_TASK: Use =
    ("unimux_more create_task", AtMaking, LED, "one_yes_makes_the_asking_cell_the_lead_and_the_new_ones_its_agents");
const LED_MESSAGE: Use =
    ("unimux_more send_message", AtMaking, LED, "a_text_for_an_agent_that_may_do_more_is_asked_about_with_the_whole_text");
const LED_MOVE: Use = ("unimux_more update_task", AtMaking, LED, "a_lead_does_unasked_only_what_the_question_said");
const LED_RESTART: Use = ("unimux_more update_agent", Shown, LED, "a_lead_starts_an_agent_again_only_after_a_question");

static TABLE: &[Row] = &[
    row("projects", &["list", "get", "open"], NOTHING, Passes, &[]),
    // An agent of another project that starts one in it is asked about, whatever its folder is.
    row("projects", &["create"], "a project with a folder", Passes, &[TRUSTED, ELSEWHERE]),
    row(
        "projects",
        &["update"],
        "another folder of a project, also one the user trusts already",
        Sometimes,
        &[
            ("agents start", AtMaking, "unimux-app/src/mcp_app/guard.rs", "a_project_gets_another_folder_only_after_a_question"),
            ELSEWHERE,
        ],
    ),
    row("projects", &["folderCreate", "folderRename", "move"], "the order of the list of projects", Passes, &[]),
    row("projects", &["remove", "folderRemove"], "takes away", Asks, &[]),
    row("grids", &["list", "open"], NOTHING, Passes, &[]),
    row("grids", &["restore"], "starts the agents of an archived grid", Sometimes, &[]),
    row("ssh", &["hosts", "getHost", "keys", "identities", "knownHosts"], NOTHING, Passes, &[]),
    row("ssh", &["generateKey", "updateKey"], "a key, or its name", Passes, &[INSTALLED]),
    row("ssh", &["addIdentity", "updateIdentity"], "a login", Passes, &[INSTALLED]),
    row(
        "ssh",
        &["addHost", "updateHost"],
        "a host, its address and its start command",
        Sometimes,
        &[
            INSTALLED,
            ("ssh open", AtMaking, "unimux-app/src/mcp_app/guard.rs", "a_startup_command_always_asks_with_the_command_shown"),
            ("ssh test", AtMaking, "unimux-app/src/mcp_app/guard.rs", "a_saved_password_sent_to_a_new_address_asks"),
        ],
    ),
    row("ssh", &["test", "open"], "connects", Passes, &[]),
    row("ssh", &["installKey"], "a login on a server", Asks, &[]),
    row("ssh", &["removeHost", "removeKey", "removeIdentity", "forgetKnownHost"], "takes away", Asks, &[]),
    row("databases", &["list", "get"], NOTHING, Passes, &[]),
    // No tool saves a query.
    row("databases", &["add", "duplicate", "createSqlite"], "a connection", Passes, &[QUERIED]),
    row("databases", &["update"], "a connection", Sometimes, &[QUERIED]),
    row("databases", &["test", "open"], "connects", Passes, &[]),
    row("databases", &["query"], "changes data", Sometimes, &[]),
    row("databases", &["remove"], "takes away", Asks, &[]),
    row("git", &["status", "log", "diff", "branches", "worktrees", "githubStatus"], NOTHING, Passes, &[]),
    row("git", &["stage", "unstage", "commit"], "a commit on this computer", Passes, &[PUSHED]),
    row("git", &["fetch", "pull", "createWorktree"], "files and commits from the remote", Passes, &[PUSHED, TRUSTED]),
    row("git", &["init", "clone", "checkout"], "a folder with files", Sometimes, &[PUSHED, TRUSTED]),
    row("git", &["push", "publish"], "commits on a server", Asks, &[]),
    row("git", &["removeWorktree"], "takes away", Asks, &[]),
    row("notes", &["list", "get", "open"], NOTHING, Passes, &[]),
    row("notes", &["create", "append", "update"], "a note", Passes, &[SENT]),
    row("notes", &["remove"], "takes away", Asks, &[]),
    row("files", &["open"], NOTHING, Passes, &[]),
    row("usage", &["limits", "summary", "session"], NOTHING, Passes, &[]),
    row("threads", &["search", "read"], NOTHING, Passes, &[]),
    row("library", &["list", "read"], NOTHING, Passes, &[]),
    row("library", &["create"], "a note or a prompt", Passes, &[SENT, APPLIED, INSERTED]),
    row("library", &["update"], "a note or a prompt", Sometimes, &[SENT, APPLIED, INSERTED]),
    row("library", &["send"], "a prompt in the queue of an agent", Sometimes, &[RESTORED]),
    row("library", &["delete"], "takes away", Asks, &[]),
    row("skills", &["list", "read"], NOTHING, Passes, &[]),
    row("skills", &["create", "update", "enable"], "instructions that agents load by themselves", Sometimes, &[FOLLOWED]),
    row("skills", &["disable", "delete"], "takes away", Asks, &[]),
    row("mcpServers", &["list"], NOTHING, Passes, &[]),
    row("mcpServers", &["test"], "starts a server of the user", Passes, &[]),
    row("mcpServers", &["enable", "disable"], "a server of the user for the agents", Asks, &[]),
    row(
        "mcpServers",
        &["requestAdd"],
        "a filled form",
        Passes,
        &[("the user saves the form", ByHand, "test/mcpApp.mcpServers.test.ts", "requestAdd")],
    ),
    row("agents", &["list", "read", "status"], NOTHING, Passes, &[]),
    row("agents", &["create", "update"], "what an agent is told and may do", Sometimes, &[STARTED]),
    row("agents", &["start", "send"], "an agent with a prompt", Sometimes, &[]),
    row("agents", &["stop"], "ends the work of an agent", Passes, &[]),
    row("agents", &["delete"], "takes away", Asks, &[]),
    row("agents", &["team"], "what several agents are told and may do", Asks, &[]),
    row("dashboard", &["list"], NOTHING, Passes, &[]),
    row("dashboard", &["add", "update", "move", "resize", "remove"], "cards that only show", Passes, &[]),
    row(
        "dashboard",
        &["pages"],
        "pages, also with scripts",
        Passes,
        // In a frame without a network, without storage and without a way to the app.
        &[("the user runs the page", ByHand, "test/dashboard-html-frame.test.ts", "allow-scripts")],
    ),
    row(
        "dashboard",
        &["setRefresh"],
        "a script that runs by itself",
        Sometimes,
        &[(
            "the refresh",
            AtMaking,
            "unimux-app/src/mcp_app/in_chat_tests.rs",
            "a_script_of_a_chat_is_asked_about_in_the_chat_before_anything_changes",
        )],
    ),
    row(
        "routines",
        &["create", "update"],
        "a schedule with a prompt",
        Asks,
        &[(
            "routines runNow",
            AtMaking,
            "unimux-app/src/mcp_app/routines_tests.rs",
            "create_asks_then_saves_in_the_callers_project",
        )],
    ),
    row("routines", &["list"], NOTHING, Passes, &[]),
    row("routines", &["runNow"], "starts an agent", Sometimes, &[]),
    row("routines", &["delete"], "takes away", Asks, &[]),
    row("workflows", &["list", "status"], NOTHING, Passes, &[]),
    row(
        "workflows",
        &["create"],
        "steps with prompts and scripts",
        Asks,
        &[("workflows run", AtMaking, "unimux-app/src/mcp_app/workflows_tests.rs", "mcp_create_asks_and_validates")],
    ),
    row("workflows", &["run"], "starts agents and scripts", Sometimes, &[]),
    // It wakes the agent that made it. A workflow with full access that starts after it is asked about here.
    row("waits", &["create"], "a wait of the caller", Sometimes, &[]),
    row("waits", &["list", "close"], NOTHING, Passes, &[]),
    row("chat", &["show", "ask"], "a picture, a file or a question in the own chat", Passes, &[]),
    // The control asks about each program and each final step by itself; nothing it does acts again later. What is typed stands
    // in the program of the user, who sees it in the chat with each step.
    row("computer", &["programs", "look", "picture", "wait", "done"], NOTHING, Passes, &[]),
    row("computer", &["open", "click", "type", "scroll"], "uses a program the user allowed for this chat", Passes, &[]),
    // The browser asks by itself too. A file that a page gave is never opened by unimux.
    row("browser", &["tabs", "look", "picture", "scroll", "wait", "handOver", "close"], NOTHING, Passes, &[]),
    row("browser", &["open", "click", "type", "press", "select", "go", "upload"], "uses a web page", Passes, &[]),
    // `call` is the action it calls.
    row("help", &[], NOTHING, Passes, &[]),
    row("get_context", &[], NOTHING, Passes, &[]),
    row(MORE_TOOL, &[], NOTHING, Passes, &[]),
    // The team tools of a lead whose list has none. No CLI asks: the hints of `unimux_more` are quiet.
    row(MORE_TOOL, &["wait_for", "get_tasks", "list_agents", "read_inbox"], NOTHING, Passes, &[]),
    row(MORE_TOOL, &["create_task", "send_message"], "a text for an agent of the lead", Sometimes, &[]),
    row(MORE_TOOL, &["update_task"], "another agent of the lead for its task", Sometimes, &[]),
    row(MORE_TOOL, &["update_agent"], "a name, or an agent of the lead that starts again", Sometimes, &[]),
    row(APPROVAL_TOOL, &[], "is itself the question", Passes, &[]),
    row(ROUTINE_NO_UPDATE_TOOL, &[], NOTHING, Passes, &[]),
    row(
        WORKFLOW_ANSWER_TOOL,
        &[],
        "the answer of a step, which the next steps get as data",
        Passes,
        &[("workflows run", AtMaking, "unimux-app/src/mcp_app/workflows_tests.rs", "mcp_create_asks_and_validates")],
    ),
    row("list_agents", &[], NOTHING, Passes, &[]),
    row("read_inbox", &[], NOTHING, Passes, &[]),
    row("get_messages", &[], NOTHING, Passes, &[]),
    row("acknowledge_message", &[], NOTHING, Passes, &[]),
    row("wait_for", &[], NOTHING, Passes, &[]),
    row("get_tasks", &[], NOTHING, Passes, &[]),
    row("list_library", &[], NOTHING, Passes, &[]),
    row("get_snippet", &[], NOTHING, Passes, &[]),
    row("update_task", &[], "a report that its reader gets as the words of an agent", Passes, &[]),
    row("update_grid", &[], "the name of a grid", Passes, &[]),
    row("send_message", &[], "a message for an agent", Cli, &[]),
    row("create_task", &[], "a task for an agent", Cli, &[]),
    row("deliver", &[], "tells an agent of its task or message", Passes, &[]),
    row("deliver_task", &[], "tells an agent of its task", Passes, &[]),
    row("deliver_message", &[], "tells an agent of its message", Passes, &[]),
    row("update_agent", &[], "the profile and the model of a cell", Cli, &[]),
    // Unimux asks about every agent that is told something, whatever the settings say, unless the CLI does: that of a worker and
    // of the user's coordinator. Cells without a word to do pass, as `ssh open`, `grids open` and `git createWorktree` do.
    row(
        "create_grid",
        &[],
        "agents with prompts, and their lead",
        Sometimes,
        &[RESTORED, LED_TASK, LED_MESSAGE, LED_MOVE, LED_RESTART],
    ),
    row("add_agents", &[], "agents with prompts", Sometimes, &[RESTORED]),
    row("close_grid", &[], "an archived grid with the prompts that wait in it", Cli, &[RESTORED]),
    row(
        "save_preset",
        &[],
        "a template with prompts",
        Sometimes,
        &[
            (
                "create_grid",
                Shown,
                "unimux-mcp/src/service/grid_tests.rs",
                "opening_a_preset_asks_with_its_prompts_and_starts_no_others",
            ),
            ("the user opens a template", AtMaking, "unimux-mcp/src/service/grid_tests.rs", "saving_a_preset_with_prompts_asks"),
        ],
    ),
    row("snippets", &["list", "get"], NOTHING, Passes, &[]),
    row("snippets", &["save"], "a prompt", Sometimes, &[SENT, APPLIED, INSERTED]),
    row("snippets", &["apply"], "a task for an agent", Asks, &[]),
    row("snippets", &["remove"], "takes away", Asks, &[]),
    row("save_snippet", &[], "a prompt", Sometimes, &[SENT, APPLIED, INSERTED]),
    row("apply_snippet", &[], "a task for an agent", Asks, &[]),
];

/// The acts of the user themselves, and of what the user allowed to run by itself.
const BY_THE_USER: &[&str] = &[
    "the user inserts a prompt",
    "the user opens a template",
    "the user runs the page",
    "the user saves the form",
    "the refresh",
];

fn names(row: &Row) -> Vec<String> {
    match row.actions {
        [] => vec![row.tool.to_string()],
        actions => actions.iter().map(|action| format!("{} {action}", row.tool)).collect(),
    }
}

/// The rows by the name of their action or tool.
fn by_name() -> BTreeMap<String, &'static Row> {
    let all: Vec<(String, &Row)> = TABLE.iter().flat_map(|row| names(row).into_iter().map(move |name| (name, row))).collect();
    let found: BTreeMap<_, _> = all.iter().cloned().collect();
    assert_eq!(found.len(), all.len(), "a tool with two rows");
    found
}

/// The tools as every kind of client gets them.
fn listed() -> impl Iterator<Item = &'static Value> {
    catalog::variants().flat_map(|variant| [true, false].map(|on| catalog::tools_for(variant, on))).flatten()
}

/// Every tool an agent can call: the groups by their actions, `snippets` too, the rest by their names.
fn every_tool() -> BTreeSet<String> {
    let groups = APP_ACTIONS.iter().map(|def| format!("{} {}", def.group, def.action));
    let listed = listed().filter_map(|tool| tool["name"].as_str().map(str::to_string));
    let team = catalog::definitions_all().iter().map(|tool| tool.name).chain(catalog::LEGACY_OPERATIONS.iter().copied());
    let own = [APPROVAL_TOOL, ROUTINE_NO_UPDATE_TOOL, WORKFLOW_ANSWER_TOOL];
    let tools = listed.chain(team.chain(own).map(str::to_string)).filter(|name| !is_group(name) && name != "snippets");
    let snippets = self::listed().filter(|tool| tool["name"] == "snippets");
    let snippets = snippets.flat_map(|tool| tool["inputSchema"]["properties"]["action"]["enum"].as_array().unwrap());
    let snippets = snippets.map(|action| format!("snippets {}", action.as_str().unwrap()));
    let of_a_lead = TEAM_TOOLS.iter().map(|tool| format!("{MORE_TOOL} {tool}"));
    groups.chain(tools).chain(snippets).chain(of_a_lead).collect()
}

/// Fails for a tool or an action that nobody read with this question in mind.
#[test]
fn every_tool_has_a_row() {
    assert_eq!(by_name().into_keys().collect::<BTreeSet<_>>(), every_tool());
    assert!(TABLE.iter().all(|row| !row.makes.is_empty()));
}

/// The second column says what the code does.
#[test]
fn the_table_says_who_asks() {
    let (rows, settings) = (by_name(), serde_json::json!({ "settings": {} }));
    let sometimes: BTreeSet<_> = left_to_unimux(Pass::MayAsk).map(|(group, action)| format!("{group} {action}")).collect();
    for def in APP_ACTIONS {
        let name = format!("{} {}", def.group, def.action);
        let now = match () {
            () if asks(def.gate, &settings) => Asks,
            () if sometimes.contains(&name) => Sometimes,
            () => Passes,
        };
        assert_eq!(rows[&name].now, now, "{name}");
        // Nothing is said to be made by what the registry takes for a read, but for the two that change sometimes and the chat.
        let changes = ["databases query", "dashboard pages"].contains(&name.as_str()) || def.group == CHAT_GROUP;
        assert!(def.gate != Gate::Read || changes || rows[&name].makes == NOTHING, "{name}");
    }
    // The hints by which every CLI asks. What is in no list has none.
    for (name, row) in rows.iter().filter(|(_, row)| row.actions.is_empty()) {
        let mut hints = listed().filter(|tool| tool["name"] == name.as_str()).map(|tool| &tool["annotations"]).peekable();
        let every = hints.peek().is_some() && hints.all(|h| h["openWorldHint"] == true || h["destructiveHint"] == true);
        assert_eq!(row.now == Cli, every, "{name}");
    }
}

/// What passes without a question acts later only where the user sees it, and what is closed by its making is asked about then.
#[test]
fn nothing_made_without_a_question_acts_later_unseen() {
    let rows = by_name();
    for (name, row) in &rows {
        assert!(row.makes != NOTHING || row.later.is_empty(), "{name}");
        for (act, closed, _, _) in row.later {
            assert!(rows.contains_key(*act) || BY_THE_USER.contains(act), "{name}: {act}");
            match closed {
                AtMaking => {
                    assert!(row.now != Passes || *name == WORKFLOW_ANSWER_TOOL, "{name} asks nothing, but {act} relies on it")
                }
                Shown => assert!(rows[*act].now != Passes, "{act} asks nothing, but {name} relies on it"),
                ByHand => assert!(BY_THE_USER.contains(act), "{name}: {act}"),
                Trust => {}
            }
        }
    }
}

/// The proofs that the rows name are there.
#[test]
fn every_later_use_has_its_test() {
    let crates = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap();
    for (act, _, file, test) in TABLE.iter().flat_map(|row| row.later) {
        let root = if file.starts_with("test/") { crates.join("../..") } else { crates.to_path_buf() };
        let text = std::fs::read_to_string(root.join(file)).unwrap_or_else(|e| panic!("{act}: {file}: {e}"));
        let is_there = if file.ends_with(".rs") { text.contains(&format!("fn {test}()")) } else { text.contains(test) };
        assert!(is_there, "{act}: no {test} in {file}");
    }
}
