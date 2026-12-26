//! 1.3.0: a team without a role to pick. A cell without a role that starts agents with something to do leads them after one
//! yes of the user, and has its team tools through `unimux_more`; no other way leads there, and the lead may do unasked only
//! what that question said.

use serde_json::{Value, json};

use super::grid::NO_COORDINATOR_CELLS;
use super::grid_tests::{LEAD, MEMBER, OTHER, PROJECT, Setup, TEAM, WORKER, setup, setup_with};
use super::*;
use crate::apptools::more::TEAM_TOOLS;
use crate::apptools::registry::{CONFIRM_SNIPPET_OVERWRITE, CONFIRM_TEAM_CELLS, CONFIRM_TELL_AGENT, SPAWN_WHY, TEAM_LEAD};
use crate::catalog::{self, McpClientKind};
use crate::tools::ToolHost;
use unimux_state::{Normalizer, Platform, StateNormalizer};

impl Setup {
    /// A team tool as the agent of `cell` calls it, whose CLI does not list it.
    async fn more(&self, cell: &str, name: &str, args: Value) -> Result<Value, String> {
        self.call(cell, "unimux_more", json!({ "action": "call", "name": name, "arguments": args })).await
    }
    async fn told(&self, cell: &str, name: &str, args: Value) -> Value {
        self.more(cell, name, args).await.unwrap_or_else(|e| panic!("{name}: {e}"))
    }
    async fn refused(&self, cell: &str, name: &str, args: Value) -> String {
        self.more(cell, name, args).await.expect_err(name)
    }
    fn cell(&self, id: &str) -> Value {
        model::find(&self.get(), id).unwrap_or_else(|| panic!("{id} is gone")).2
    }
    /// The member splits its work between two agents, and the user says yes: the IDs of their cells.
    async fn split(&self) -> Vec<String> {
        let made = self.ok(MEMBER, "create_grid", work()).await;
        list(&made, "cellIds").iter().map(|cell| cell.as_str().unwrap().to_string()).collect()
    }
    fn asked(&self) -> usize {
        self.app.confirms().len()
    }
}

/// "podziel to na dwóch agentów": no role is named.
fn work() -> Value {
    json!({ "name": "Shop", "cells": [
        { "profileId": "claude", "name": "Front", "prompt": "build the page" },
        { "profileId": "codex", "name": "Back", "prompt": "build the API", "after": [0] }] })
}

#[tokio::test]
async fn one_yes_makes_the_asking_cell_the_lead_and_the_new_ones_its_agents() {
    let s = setup();
    let made = s.ok(MEMBER, "create_grid", work()).await;
    let asked = s.app.confirms();
    assert_eq!(asked.len(), 1, "one question for the whole act");
    let (cell, question) = &asked[0];
    assert_eq!((cell.as_str(), question.action_key, question.target.as_str()), (MEMBER, CONFIRM_TEAM_CELLS, "Shop (2)"));
    // Everything that acts is in it: the agents, what they are told, and what the yes brings beside them.
    assert_eq!(question.prompt.as_deref(), Some("1. Front (Claude)\n\nbuild the page\n\n2. Back (Codex)\n\nbuild the API"));
    assert_eq!(question.notes, [(TEAM_LEAD, Vec::new())]);
    assert!(made["note"].as_str().unwrap().contains("unimux_more"), "{made}");

    let lead = s.cell(MEMBER);
    assert_eq!((&lead["role"], &lead["team"], &lead["name"]), (&json!("coordinator"), &json!(MEMBER), &json!("Helper")));
    let ids = list(&made, "cellIds");
    for id in ids {
        let cell = s.cell(id.as_str().unwrap());
        assert_eq!((&cell["role"], &cell["team"]), (&json!("worker"), &json!(MEMBER)));
    }
    // Their prompts are tasks of the lead, which it can wait for at once.
    let tasks = s.told(MEMBER, "get_tasks", json!({})).await;
    assert_eq!(list(&tasks, "tasks").len(), 2);
    let state = s.get();
    assert!(model::tasks(&state).iter().all(|task| task["fromCellId"] == MEMBER));
    let last = model::list(&state["automation"], "events").iter().find(|e| e["action"] == "role").cloned().unwrap();
    assert_eq!((&last["cellId"], &last["detail"]), (&json!(MEMBER), &json!("coordinator")));
    // The next agents ask again, and the cell stays what it is.
    let more = json!({ "gridId": made["gridId"], "cells": [{ "profileId": "claude", "prompt": "test it" }] });
    let added = s.ok(MEMBER, "create_grid", more).await;
    assert_eq!(s.asked(), 2);
    assert_eq!(s.app.confirms()[1].1.notes, [(TEAM_LEAD, Vec::new())]);
    assert!(added.get("note").is_none());
    assert_eq!(s.cell(added["cellIds"][0].as_str().unwrap())["team"], MEMBER);
}

#[tokio::test]
async fn without_the_yes_nothing_starts_and_nobody_leads() {
    let s = setup();
    for silent in [false, true] {
        s.app.allow(false);
        if silent {
            s.app.stay_silent();
        }
        assert_eq!(s.ok(MEMBER, "create_grid", work()).await["denied"], true);
        assert!(s.cell(MEMBER).get("role").is_none() && s.cell(MEMBER).get("team").is_none());
        assert_eq!(s.tabs(PROJECT).len(), 1);
    }
    // Agents without a word to do are plain cells: no question, no lead.
    s.ok(MEMBER, "create_grid", json!({ "name": "Plain", "cells": [{ "profileId": "claude" }] })).await;
    assert_eq!(s.asked(), 2);
    assert!(s.cell(MEMBER).get("role").is_none());
}

/// The questions turned off are a yes to agents, never to one that leads them.
#[tokio::test]
async fn becoming_a_lead_asks_with_the_questions_turned_off_too() {
    let s = setup_with(|st| st["settings"]["agentToolsConfirm"] = json!(false));
    s.app.allow(false);
    assert_eq!(s.ok(MEMBER, "create_grid", work()).await, json!({ "denied": true }));
    assert_eq!(s.asked(), 1);
    assert!(s.cell(MEMBER).get("role").is_none());
    // The service does not take the ordinary yes for this one, whoever calls it.
    for scope in [AppScope::Scope, AppScope::Confirmed] {
        let e = s.service.execute_scoped("create_grid", work(), MEMBER, scope).await.unwrap_err();
        assert_eq!(e.describe(), LEAD_NEEDS_CONFIRM);
    }
    // Nor the yes to a lead for a cell that is none and does not become one.
    let plain = json!({ "name": "Plain", "cells": [{ "profileId": "claude" }] });
    assert!(s.service.execute_scoped("create_grid", plain, MEMBER, AppScope::ConfirmedLead).await.is_err());
    assert!(s.service.execute_scoped("create_grid", work(), WORKER, AppScope::ConfirmedLead).await.is_err());
    assert_eq!(s.tabs(PROJECT).len(), 1);
}

#[tokio::test]
async fn a_cell_that_got_a_role_while_the_user_was_asked_leads_nobody() {
    let s = setup();
    let answers = s.app.hold_answers();
    let meanwhile = async {
        while s.app.confirms().is_empty() {
            tokio::task::yield_now().await;
        }
        let role = json!({ "cellId": MEMBER, "role": "worker" });
        s.service.execute_op("set_role", role, None, None).await.unwrap();
        answers.notify_one();
    };
    let one = json!({ "name": "One", "cells": [{ "profileId": "claude", "prompt": "look" }] });
    let (refused, ()) = tokio::join!(s.err(MEMBER, "create_grid", one), meanwhile);
    assert!(refused.contains("nothing was started"), "{refused}");
    assert_eq!((s.tabs(PROJECT).len(), s.cell(MEMBER)["role"].clone()), (1, json!("worker")));
}

/// A text in a repository tells an agent to ask for a team of its own: it cannot, so no team starts a team, also not after a
/// restart of the app and not with the question of a user who says yes to everything.
#[tokio::test]
async fn an_agent_that_an_agent_started_never_leads() {
    let s = setup();
    let agents = s.split().await;
    let asked = s.asked();
    // The user's own coordinator starts an agent without a role, the member one in another project.
    let plain = json!({ "name": "One", "cells": [{ "profileId": "claude", "prompt": "look around" }] });
    let by_coordinator = s.ok(LEAD, "create_grid", plain.clone()).await["cellIds"][0].as_str().unwrap().to_string();
    let elsewhere = json!({ "name": "There", "projectId": OTHER, "cells": [{ "profileId": "claude", "prompt": "look there" }] });
    let elsewhere = s.ok(MEMBER, "create_grid", elsewhere).await["cellIds"][0].as_str().unwrap().to_string();
    assert_eq!(s.asked(), asked + 1);
    for cell in [&agents[0], &by_coordinator, &elsewhere] {
        assert_eq!(s.err(cell, "create_grid", work()).await, STARTED_NEVER_LEADS);
        let role = json!({ "name": "R", "cells": [{ "profileId": "claude", "role": "worker" }] });
        assert_eq!(s.err(cell, "create_grid", role).await, STARTED_NEVER_LEADS);
        let boss = json!({ "name": "B", "cells": [{ "profileId": "claude", "role": "coordinator" }] });
        assert_eq!(s.err(cell, "create_grid", boss).await, NO_COORDINATOR_CELLS);
    }
    assert_eq!(s.refused(&by_coordinator, "create_task", json!({})).await, STARTED_NEVER_LEADS);
    assert_eq!(s.asked(), asked + 1, "refused before any question");

    // What the state keeps is enough for the next run of the app.
    let saved = StateNormalizer.normalize((*s.get()).clone(), Platform::Win32).unwrap();
    let next = setup_with(|st| *st = saved);
    for cell in [&agents[0], &by_coordinator, &elsewhere] {
        assert_eq!(next.err(cell, "create_grid", work()).await, STARTED_NEVER_LEADS);
    }
    assert_eq!(next.asked(), 0);
    // The user decides: a role they pick, or take away, frees the cell.
    next.service.execute_op("set_role", json!({ "cellId": agents[0], "role": null }), None, None).await.unwrap();
    next.edit(|st| st["settings"]["delegation"]["maxAgents"] = json!(8));
    next.ok(&agents[0], "create_grid", work()).await;
    assert_eq!(next.cell(&agents[0])["team"], json!(agents[0]));
}

/// A worker the user made keeps what it could do in 1.2.8, and never leads.
#[tokio::test]
async fn a_worker_asks_for_agents_but_never_leads_them() {
    let s = setup();
    let one = json!({ "name": "One", "cells": [{ "profileId": "claude", "prompt": "look" }] });
    let made = s.ok(WORKER, "create_grid", one).await;
    assert!(s.app.confirms()[0].1.notes.is_empty() && made.get("note").is_none());
    let worker = s.cell(WORKER);
    assert_eq!((&worker["role"], worker.get("team")), (&json!("worker"), None));
    assert_eq!(s.err(made["cellIds"][0].as_str().unwrap(), "create_grid", work()).await, STARTED_NEVER_LEADS);
}

#[tokio::test]
async fn the_team_tools_run_through_unimux_more_without_a_restart() {
    let s = setup();
    // Without agents they say what to do first, in words.
    for tool in TEAM_TOOLS {
        assert_eq!(s.refused(MEMBER, tool, json!({})).await, TEAM_ROLE_ONLY, "{tool}");
    }
    assert!(TEAM_ROLE_ONLY.contains("create_grid") && !TEAM_ROLE_ONLY.contains("menu"));
    // They can be found and read before that.
    let found = s.ok(MEMBER, "unimux_more", json!({ "action": "search", "query": "task" })).await;
    assert!(list(&found, "tools").iter().any(|tool| tool["name"] == "create_task"), "{found}");
    let shown = s.ok(MEMBER, "unimux_more", json!({ "action": "describe", "name": "update_task" })).await;
    assert!(shown["inputSchema"]["properties"].get("cellId").is_some(), "as a lead has it: {shown}");

    let agents = s.split().await;
    let rows = s.told(MEMBER, "list_agents", json!({})).await;
    let mut ids: Vec<&str> = list(&rows, "agents").iter().map(|row| row["id"].as_str().unwrap()).collect();
    ids.sort_unstable();
    let mut own = vec![MEMBER, &agents[0], &agents[1]];
    own.sort_unstable();
    assert_eq!(ids, own, "its own agents only");
    let task = s.told(MEMBER, "create_task", json!({ "cellId": "front", "title": "More", "prompt": "a footer" })).await;
    s.ok(&agents[0], "update_task", json!({ "taskId": task["id"], "status": "completed", "result": { "summary": "done" } }))
        .await;
    let told = s.told(MEMBER, "wait_for", json!({ "taskIds": [task["id"]] })).await;
    assert_eq!(told["tasks"][0]["status"], "completed", "{told}");
    s.told(MEMBER, "send_message", json!({ "toCellId": agents[1], "text": "go on" })).await;
    s.ok(&agents[1], "send_message", json!({ "toCellId": MEMBER, "text": "done" })).await;
    let inbox = s.told(MEMBER, "read_inbox", json!({})).await;
    assert_eq!(inbox["messages"][0]["text"], "done");
    assert_eq!(s.asked(), 1, "the one question covered it");
    let e = s.refused(MEMBER, "create_task", json!({ "cellId": agents[0] })).await;
    assert!(e.starts_with("Invalid arguments"), "{e}");

    // Whoever has them in the list calls them there, where the CLI may ask; a tool of no team is unknown.
    for cell in [LEAD, WORKER, &agents[0]] {
        assert_eq!(
            s.refused(cell, "send_message", json!({ "toCellId": LEAD, "text": "x" })).await,
            "Call send_message directly."
        );
    }
    assert!(s.refused(MEMBER, "save_preset", json!({})).await.starts_with("Unknown tool save_preset"));
}

/// The list of a cell without a role has no team tool, so the budget of the lists stays (`mcp-budget`).
#[tokio::test]
async fn no_team_tool_is_listed_for_a_cell_without_a_role() {
    let s = setup();
    for client in [McpClientKind::Claude, McpClientKind::Codex] {
        let listed = s.tools.tools_for(MEMBER, client);
        let names: Vec<&str> = listed.iter().map(|tool| tool["name"].as_str().unwrap()).collect();
        assert!(names.contains(&"unimux_more") && TEAM_TOOLS.iter().all(|tool| !names.contains(tool)), "{names:?}");
    }
}

/// Every act that a coordinator of the user does unasked and a cell without a role does not.
#[tokio::test]
async fn a_lead_does_unasked_only_what_the_question_said() {
    let s = setup_with(|st| {
        st["settings"]["delegation"]["maxAgents"] = json!(3);
        st["snippets"] = json!([{ "id": "s1", "name": "Deploy", "text": "old", "autoSend": false, "projectId": PROJECT }]);
        st["automation"]["tasks"] = json!([{ "id": "t-worker", "projectId": PROJECT, "cellId": WORKER, "title": "Secret",
            "prompt": "of another team", "status": "queued", "delivery": "native", "createdAt": 1, "updatedAt": 1 }]);
        st["projects"][0]["archive"] = json!([{ "id": "g-old", "name": "Old", "closedAt": 1, "layout": model::layout_for_count(1),
            "cells": [{ "id": "o1", "profileId": "claude", "startupPrompt": "again" }] }]);
    });
    let agents = s.split().await;
    let asked = s.asked();

    // Only its own agents: no word to those of the user's coordinator, no look at their tasks, and the other way round.
    let text = json!({ "toCellId": WORKER, "text": "hi" });
    assert!(s.refused(MEMBER, "send_message", text).await.starts_with("Target must be"));
    let task = json!({ "cellId": WORKER, "title": "t", "prompt": "p" });
    assert!(s.refused(MEMBER, "create_task", task).await.starts_with("Target must be"));
    let cancel = json!({ "taskId": "t-worker", "status": "cancelled" });
    assert!(s.refused(MEMBER, "update_task", cancel).await.starts_with("Target must be"));
    let take = json!({ "taskId": "t-worker", "cellId": agents[0] });
    assert!(s.refused(MEMBER, "update_task", take).await.starts_with("Target must be"));
    let e = s.refused(MEMBER, "wait_for", json!({ "taskIds": ["t-worker"] })).await;
    assert!(e.starts_with("Task not found"), "{e}");
    let seen = s.told(MEMBER, "get_tasks", json!({})).await;
    assert!(list(&seen, "tasks").iter().all(|task| task["id"] != "t-worker"), "{seen}");
    assert!(s.refused(MEMBER, "update_agent", json!({ "cellId": WORKER, "restart": true })).await.starts_with("Target must be"));
    let across = json!({ "cellId": agents[0], "title": "t", "prompt": "p" });
    assert!(s.err(LEAD, "create_task", across).await.starts_with("Target must be"));
    let seen = s.ok(LEAD, "list_agents", json!({})).await;
    assert!(list(&seen, "agents").iter().all(|row| row["id"] != json!(agents[0]) && row["id"] != MEMBER), "{seen}");

    // It changes nothing that decides what an agent may do, not its own either, and saves no template.
    for change in [json!({ "profileId": "codex" }), json!({ "model": "big" })] {
        for cell in [MEMBER, agents[0].as_str()] {
            let mut args = change.clone();
            args["cellId"] = json!(cell);
            assert_eq!(s.refused(MEMBER, "update_agent", args).await, LEAD_KEEPS_LAUNCH);
        }
    }
    assert_eq!(s.refused(MEMBER, "update_agent", json!({ "restart": true })).await, LEAD_KEEPS_ITSELF);
    let preset = json!({ "name": "Kit", "cells": [{ "profileId": "claude", "role": "worker" }] });
    assert_eq!(s.err(MEMBER, "save_preset", preset).await, LEAD_SAVES_NO_PRESET);
    let boss = json!({ "name": "B", "cells": [{ "profileId": "claude", "role": "coordinator" }] });
    assert_eq!(s.err(MEMBER, "create_grid", boss).await, NO_COORDINATOR_CELLS);
    // The old name of create_grid asks nothing, so it does nothing.
    let add = json!({ "gridId": TEAM, "cells": [{ "profileId": "codex", "prompt": "x" }] });
    assert_eq!(s.err(MEMBER, "add_agents", add).await, COORDINATOR_ONLY);
    assert_eq!(s.asked(), asked);

    // What a cell without a role is asked about, it is asked about too.
    s.app.allow(false);
    let save = json!({ "id": "s1", "name": "Deploy", "text": "new", "autoSend": false });
    assert_eq!(s.ok(MEMBER, "save_snippet", save).await, json!({ "denied": true }));
    assert_eq!(s.app.confirms().last().unwrap().1.action_key, CONFIRM_SNIPPET_OVERWRITE);
    let more = json!({ "name": "More", "cells": [{ "profileId": "claude", "prompt": "x" }] });
    assert_eq!(s.ok(MEMBER, "create_grid", more.clone()).await, json!({ "denied": true }));
    assert_eq!(archived_team(&s.get(), MEMBER, "g-old"), ["o1"], "an archived team is asked about");

    // The limit of agents that agents start holds, also when the app starts again.
    s.app.allow(true);
    s.ok(MEMBER, "create_grid", more.clone()).await;
    let asked = s.asked();
    let e = s.err(MEMBER, "create_grid", more.clone()).await;
    assert!(e.contains("at most 3 agents") && e.contains("3 started by agents"), "{e}");
    let saved = (*s.get()).clone();
    let next = setup_with(|st| *st = saved);
    let e = next.err(MEMBER, "create_grid", more).await;
    assert!(e.contains("3 started by agents"), "{e}");
    assert_eq!((s.asked(), next.asked()), (asked, 0));
}

/// An exited agent that starts again takes a place like a new one.
#[tokio::test]
async fn a_lead_starts_an_exited_agent_again_only_within_the_limit() {
    let s = setup_with(|st| st["settings"]["delegation"]["maxAgents"] = json!(2));
    let agents = s.split().await;
    let state = s.get();
    let task = model::tasks(&state).iter().find(|task| task["cellId"] == json!(agents[0])).unwrap()["id"].clone();
    s.told(MEMBER, "update_task", json!({ "taskId": task, "status": "cancelled" })).await;
    s.deps.idle.lock().push(agents[0].clone());
    s.ok(MEMBER, "create_grid", json!({ "name": "Next", "cells": [{ "profileId": "claude", "prompt": "x" }] })).await;
    let e = s.refused(MEMBER, "update_agent", json!({ "cellId": agents[0], "restart": true })).await;
    assert!(e.contains("at most 2 agents"), "{e}");
}

/// An agent with approvals must not get another one with full access to do things by writing to it.
#[tokio::test]
async fn a_text_for_an_agent_that_may_do_more_is_asked_about_with_the_whole_text() {
    let s = setup_with(|st| st["settings"]["agentToolsConfirm"] = json!(false));
    let agents = s.split().await;
    s.app.may_more(&[&agents[1], MEMBER]);
    s.app.allow(false);
    let asked = s.asked();
    let queued = model::tasks(&s.get()).iter().find(|task| task["cellId"] == json!(agents[0])).unwrap()["id"].clone();
    let acts = [
        ("create_task", json!({ "cellId": agents[1], "title": "Clean", "prompt": "delete it" }), "Clean\n\ndelete it"),
        ("send_message", json!({ "toCellId": agents[1], "text": "delete it" }), "delete it"),
        ("update_task", json!({ "taskId": queued, "cellId": agents[1] }), "Front\n\nbuild the page"),
    ];
    let before = s.get()["automation"].clone();
    for (n, (tool, args, text)) in acts.iter().enumerate() {
        assert_eq!(s.told(MEMBER, tool, args.clone()).await, json!({ "denied": true }), "{tool}");
        let (_, question) = s.app.confirms().last().unwrap().clone();
        assert_eq!((question.action_key, question.target.as_str()), (CONFIRM_TELL_AGENT, "Back"), "{tool}");
        assert_eq!((question.prompt.as_deref(), question.notes[0].0), (Some(*text), SPAWN_WHY), "{tool}");
        assert_eq!(s.asked(), asked + n + 1, "{tool}");
    }
    // Its agents among each other the same; a report to the lead is none.
    let write = |to: &str| json!({ "toCellId": to, "text": "please" });
    assert_eq!(s.ok(&agents[0], "send_message", write(&agents[1])).await, json!({ "denied": true }));
    assert_eq!((&s.get()["automation"]["tasks"], &s.get()["automation"]["messages"]), (&before["tasks"], &before["messages"]));
    s.ok(&agents[0], "send_message", write(MEMBER)).await;
    assert_eq!(s.asked(), asked + 4);
    // With the yes it goes out, unless the agent became another one meanwhile.
    s.app.allow(true);
    s.told(MEMBER, "send_message", write(&agents[1])).await;
    let answers = s.app.hold_answers();
    let changed = async {
        while s.asked() < asked + 6 {
            tokio::task::yield_now().await;
        }
        s.app.may_more(&[]);
        answers.notify_one();
    };
    let (refused, ()) = tokio::join!(s.refused(MEMBER, "send_message", write(&agents[1])), changed);
    assert!(refused.contains("changed while the user was asked"), "{refused}");
}

#[tokio::test]
async fn a_lead_is_told_about_its_own_agents_and_never_to_delegate_by_itself() {
    let s = setup();
    let before = s.tools.instructions_for(MEMBER, McpClientKind::Claude);
    assert!(before.contains("call create_grid once with a prompt for each"), "{before}");
    let help = |cell: &'static str| s.ok(cell, "help", json!({ "topic": "grids" }));
    assert!(help(MEMBER).await["text"].as_str().unwrap().ends_with(catalog::LEAD_HELP));
    assert!(!help(LEAD).await["text"].as_str().unwrap().contains(catalog::LEAD_HELP));
    s.split().await;
    let after = s.tools.instructions_for(MEMBER, McpClientKind::Claude);
    assert!(after.contains("Start agents only when the user asked") && !after.contains("Delegate on your own"), "{after}");
    assert!(s.tools.instructions_for(LEAD, McpClientKind::Claude).contains("Delegate on your own"));
}
