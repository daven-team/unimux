//! The `agents` group over the real catalog commands and a real chat service whose provider is a script.

use std::path::{Path, PathBuf};
use std::time::Duration;

use unimux_chat::testing::{FakeDeps, ScriptStep, ScriptedFactory};
use unimux_chat::{AdapterCaps, ChatService, FolderTrust, TRUST_FILE, TrustPlaces};
use unimux_core::dev_overrides::DevOverrides;
use unimux_mcp::AppActions;
use unimux_mcp::apptools::registry::CONFIRM_AGENT_DELETE;
use unimux_mcp::apptools::{APP_ACTIONS, NO_ANSWER, find, schema};

use super::*;
use crate::chat_wiring::tests::{TestContext, test_context_with};
use crate::mcp_app::in_chat;
use crate::mcp_app::tests::{Member, Sent, bridge_over, last, sent_event};

#[path = "agents/team_tests.rs"]
mod team;

/// Threads of the lab: the user's, one its agent started (depth 1), one that one started (depth 2).
const MINE: &str = "11111111-1111-4111-8111-111111111111";
const CHILD: &str = "22222222-2222-4222-8222-222222222222";
const GRANDCHILD: &str = "33333333-3333-4333-8333-333333333333";

const REVIEWER: &str = "---\nname: reviewer\ndescription: Reviews diffs.\nunimux:\n  permission: ask\n---\nRead the diff.\n";

struct Lab {
    ctx: TestContext,
    bridge: Arc<AppBridge>,
    sent: Sent,
    factory: Arc<ScriptedFactory>,
}

fn thread(id: &str, title: &str, cwd: &Path, spawn: Value) -> Value {
    let mut thread = json!({ "id": id, "agentRef": "builtin:claude", "projectId": "p", "cwd": cwd, "title": title,
        "titleSource": "user", "provider": "claude", "model": null, "permission": "ask", "status": "idle", "createdAt": 1,
        "updatedAt": 1, "archived": false, "unread": 0, "needsYou": false, "costUsd": 0.25 });
    if !spawn.is_null() {
        thread["spawn"] = spawn;
    }
    thread
}

/// The agent `unimux:<name>` for the chat service, which starts no thread of an agent it cannot read.
fn spec(name: &str) -> AgentLaunchSpec {
    AgentLaunchSpec {
        agent_ref: format!("unimux:{name}"),
        provider: ProviderId::new(ProviderId::CLAUDE).unwrap(),
        model: None,
        effort: None,
        permission: PermissionLevel::Ask,
        is_default_permission: false,
        instructions: "Work.".into(),
        skills: Vec::new(),
        skills_block: None,
        skill_files: Vec::new(),
        mcp_servers: Vec::new(),
        agents_json: None,
        subagents_without_skills: Vec::new(),
        strict_mcp: false,
    }
}

/// The cells `plain` (Claude) and `codex` in the project `p`, the agent `unimux:reviewer`, one MCP server, Polish.
fn lab() -> Lab {
    lab_trusting(|_| FolderTrust::of_everything())
}

/// A lab with the folders that `trust` makes for its data folder.
fn lab_trusting(trust: impl Fn(&Path) -> FolderTrust) -> Lab {
    let state = json!({ "version": 1,
        "projects": [{ "id": "p", "name": "Proj", "path": "/p", "tabs": [{ "id": "g", "name": "Team", "cells": [
            { "id": "plain", "name": "Builder", "profileId": "claude" }, { "id": "codex", "name": "Coder", "profileId": "codex" }] }] }],
        "profiles": [{ "id": "claude", "name": "Claude", "cli": "claude" }, { "id": "codex", "name": "Codex", "cli": "codex" }],
        "automation": { "paused": false, "tasks": [], "messages": [], "events": [] },
        "settings": { "language": "pl", "agentToolsConfirm": false,
            "agentMode": { "defaultPermission": "ask", "permissionChosen": true }, "mcpServers": [
            { "id": "s1", "name": "files", "transport": "stdio", "command": "run-me", "enabled": true, "scope": {} }] } });
    let ctx = test_context_with(DevOverrides { features: Some("agentMode=on".into()), ..DevOverrides::default() }, state);
    let root = ctx.data_dir.join("project");
    std::fs::create_dir_all(&root).unwrap();
    change(&ctx, |s| s["projects"][0]["path"] = json!(root));
    let threads = [
        thread(MINE, "Main", &root, Value::Null),
        thread(CHILD, "Child", &root, json!({ "byThreadId": MINE, "depth": 1, "at": 1 })),
        thread(GRANDCHILD, "Grandchild", &root, json!({ "byThreadId": CHILD, "depth": 2, "at": 1 })),
    ];
    std::fs::create_dir_all(ctx.data_dir.join("chat/threads")).unwrap();
    std::fs::write(ctx.data_dir.join("chat/threads.json"), json!({ "version": 1, "threads": threads }).to_string()).unwrap();
    let factory = ScriptedFactory::new(AdapterCaps::all());
    let deps = FakeDeps::default().with_project_root("p", &root).with_agent(spec("reviewer")).with_agent(spec("reader"));
    let deps = deps.with_folder_trust(Arc::new(trust(&ctx.data_dir)));
    let chat = ChatService::with_factory(Arc::new(deps), ctx.data_dir.clone(), factory.clone());
    assert!(ctx.chat.set(chat).is_ok());
    let (bridge, sent) =
        bridge_over(&ctx, &[crate::commands::catalog::register, crate::commands::chat::register, crate::commands::git::register]);
    let lab = Lab { ctx, bridge, sent, factory };
    write(&lab, "reviewer", REVIEWER);
    lab
}

fn change(ctx: &TestContext, f: impl Fn(&mut Value)) {
    let next = |s: &Value| {
        let mut s = s.clone();
        f(&mut s);
        Ok(s)
    };
    ctx.state.change(next, None, false).unwrap();
}

fn file(lab: &Lab, name: &str) -> PathBuf {
    lab.ctx.data_dir.join("agents").join(format!("{name}.md"))
}

fn write(lab: &Lab, name: &str, text: &str) {
    std::fs::create_dir_all(lab.ctx.data_dir.join("agents")).unwrap();
    std::fs::write(file(lab, name), text).unwrap();
}

fn text(lab: &Lab, name: &str) -> String {
    std::fs::read_to_string(file(lab, name)).unwrap()
}

fn call_of(actor: &str, args: &Value) -> AppCall {
    AppCall { cell: actor.into(), ..crate::mcp_app::tests::call("agents", args["action"].as_str().unwrap(), args.clone()) }
}

async fn run_as(lab: &Lab, actor: &str, args: Value) -> Result<Value, OpError> {
    let call = call_of(actor, &args);
    let def = find("agents", &call.action).expect("the action is registered");
    lab.bridge.run(call, def).await
}

async fn run(lab: &Lab, args: Value) -> Result<Value, OpError> {
    run_as(lab, "plain", args).await
}

/// Why unimux asks, as the note of a dialog or a card says it.
fn reasons(question: &Value) -> Value {
    assert_eq!(question["notes"][0]["key"], SPAWN_WHY);
    question["notes"][0]["params"]["reasons"].clone()
}

/// Runs an action that asks: the question and the outcome after `allow`.
async fn asked(lab: &Lab, actor: &str, args: Value, allow: bool) -> (Value, Result<Value, OpError>) {
    lab.sent.lock().clear();
    let (bridge, call) = (lab.bridge.clone(), call_of(actor, &args));
    let def = find("agents", &call.action).unwrap();
    let chat = lab.ctx.chat.get().unwrap();
    if let Some(thread) = actor.strip_prefix("thread:") {
        in_chat::tests::works(chat, &lab.factory, thread).await;
        let running = tokio::spawn(async move { bridge.run(call, def).await });
        let card = in_chat::tests::card(chat).await;
        in_chat::tests::answer(chat, &card, allow, None).await;
        return (in_chat::tests::asked_of(&card), running.await.unwrap());
    }
    let running = tokio::spawn(async move { bridge.run(call, def).await });
    let question = sent_event(&lab.sent, "mcp:confirm").await;
    lab.bridge.dialogs.answer_confirm(question["id"].as_str().unwrap(), allow);
    (question, running.await.unwrap())
}

fn error(result: Result<Value, OpError>) -> String {
    result.unwrap_err().describe()
}

fn actor(thread: &str) -> String {
    format!("thread:{thread}")
}

fn start_args(agent: &str) -> Value {
    json!({ "action": "start", "agentRef": agent, "prompt": "Review it." })
}

async fn started(lab: &Lab, id: &Value) -> ChatThread {
    threads(&lab.bridge, Some("p")).await.into_iter().find(|t| json!(t.id) == *id).expect("the thread is there")
}

#[tokio::test]
async fn create_with_mcp_servers_asks_with_a_diff() {
    let lab = lab();
    let create = |more: Value| {
        let mut args = json!({ "action": "create", "name": "tester", "description": "Runs tests.", "instructions": "Run them." });
        args.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        args
    };
    let (question, answer) = asked(&lab, "plain", create(json!({ "mcpServers": ["files"] })), false).await;
    assert_eq!((question["actionKey"].as_str(), question["target"].as_str()), (Some(CONFIRM_AGENT_PRIVILEGED), Some("tester")));
    assert!(question["diff"].as_str().unwrap().contains("\n+  - files\n"), "{question}");
    assert_eq!(answer, Ok(json!({ "denied": true })));
    assert!(!file(&lab, "tester").exists());
    let (_, answer) = asked(&lab, "plain", create(json!({ "mcpServers": ["files"] })), true).await;
    // The chat knows an agent that was made by the beginning of the answer.
    let answer = answer.unwrap().to_string();
    assert!(answer.starts_with(r#"{"created":true,"agentRef":"unimux:tester","#), "{answer}");
    assert!(text(&lab, "tester").ends_with("---\nRun them.\n"));

    // Refused before anyone is asked: a taken name, names nobody knows, a bad name.
    lab.sent.lock().clear();
    assert!(error(run(&lab, create(json!({ "mcpServers": ["files"] }))).await).contains("exists already"));
    for (more, words) in [
        (json!({ "name": "other", "mcpServers": ["gone"] }), "Unknown MCP server: gone."),
        (json!({ "name": "other", "skills": ["gone"] }), "Unknown skill: gone."),
        (json!({ "name": "other", "provider": "gone" }), "Unknown provider: gone. Providers turned on: claude"),
        (json!({ "name": "No Such" }), "no agent name"),
    ] {
        let error = error(run(&lab, create(more)).await);
        assert!(error.contains(words), "{error}");
    }
    assert!(last(&lab.sent, "mcp:confirm").is_none());
    // Nothing the caller has not itself: asked all the same, as whoever starts it sees nothing of what it is told.
    change(&lab.ctx, |s| s["settings"]["agentToolsConfirm"] = json!(true));
    let plain = create(json!({ "name": "plain-one", "model": "sonnet" }));
    let (question, answer) = asked(&lab, "plain", plain.clone(), false).await;
    assert_eq!((question["actionKey"].as_str(), question["target"].as_str()), (Some(CONFIRM_AGENT_CREATE), Some("plain-one")));
    assert!(question["diff"].as_str().unwrap().contains("\n+Run them.\n"), "{question}");
    assert_eq!(answer, Ok(json!({ "denied": true })));
    assert!(!file(&lab, "plain-one").exists());
    asked(&lab, "plain", plain, true).await.1.unwrap();
    // Settings > Agents may turn that question off, not the one about more rights.
    change(&lab.ctx, |s| s["settings"]["agentToolsConfirm"] = json!(false));
    lab.sent.lock().clear();
    assert!(text(&lab, "plain-one").contains("\nmodel: sonnet\n"));
    // Without a provider the agent gets the caller's.
    run_as(&lab, "codex", create(json!({ "name": "coder", "model": "gpt-x" }))).await.unwrap();
    assert!(text(&lab, "coder").contains("\nunimux:\n  provider: codex\n  model: gpt-x\n"), "{}", text(&lab, "coder"));
    assert!(last(&lab.sent, "mcp:confirm").is_none());
    for more in [json!({ "permission": "auto" }), json!({ "provider": "codex" })] {
        let mut args = create(more);
        args["name"] = json!("asked");
        assert_eq!(asked(&lab, "plain", args, false).await.1, Ok(json!({ "denied": true })));
    }
}

/// Claude passed `ask` by itself to be careful, and the agent then waited for the user at every step.
#[tokio::test]
async fn a_new_agent_has_the_level_the_user_chose_for_all() {
    let lab = lab();
    let create = |name: &str, level: &str| json!({ "action": "create", "name": name, "description": "d", "instructions": "i", "permission": level });
    let unlevelled = |name: &str| assert!(!text(&lab, name).contains("permission"), "{}", text(&lab, name));
    let made = run(&lab, create("a", "ask")).await.unwrap();
    assert!(made["note"].as_str().unwrap().starts_with("permission \"ask\" was left out"), "{made}");
    assert!(made.get("permission").is_none());
    unlevelled("a");
    // Freer than the user's own choice: it is written, once they agreed.
    let (question, made) = asked(&lab, "plain", create("b", "auto"), true).await;
    assert_eq!(question["actionKey"], CONFIRM_AGENT_PRIVILEGED);
    assert_eq!((&made.as_ref().unwrap()["permission"], made.as_ref().unwrap().get("note")), (&json!("auto"), None));

    change(&lab.ctx, |s| s["settings"]["agentMode"] = json!({}));
    lab.sent.lock().clear();
    for (name, level) in [("c", "ask"), ("d", "auto")] {
        let made = run(&lab, create(name, level)).await.unwrap();
        assert!(made["note"].as_str().unwrap().contains(level), "{made}");
        unlevelled(name);
    }
    assert!(last(&lab.sent, "mcp:confirm").is_none());
    // A change is asked for by the user, so it stays.
    let update = json!({ "action": "update", "agentRef": "unimux:c", "permission": "ask" });
    assert_eq!(asked(&lab, "plain", update, true).await.1.unwrap()["permission"], "ask");
}

/// The name the user reads, the job and the first tasks go into the file, and what the window would cut is refused. The user
/// picks an agent by its name and clicks its first tasks, so a change of them is asked for.
#[tokio::test]
async fn an_agent_gives_another_one_a_name_a_job_and_first_tasks() {
    let lab = lab();
    let skill = lab.ctx.data_dir.join("home/.claude/skills/lint");
    std::fs::create_dir_all(&skill).unwrap();
    std::fs::write(skill.join("SKILL.md"), "---\nname: lint\ndescription: Lints.\n---\nLint.\n").unwrap();
    let face = json!({ "displayName": " Code reviewer ", "title": "Finds real problems", "starters": ["Check my changes, please"],
        "icon": "eye", "color": "#a9c49a" });
    let with = |action: &str, more: &Value| {
        let mut args = json!({ "action": action, "agentRef": "unimux:reviewer" });
        if action == "create" {
            args = json!({ "action": action, "name": "tester", "description": "Runs tests.", "instructions": "Run them." });
        }
        args.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        args
    };
    for (action, name) in [("create", "tester"), ("update", "reviewer")] {
        let saved = if action == "create" {
            run(&lab, with(action, &face)).await
        } else {
            let before = text(&lab, name);
            let (question, answer) = asked(&lab, "plain", with(action, &face), false).await;
            assert_eq!(
                (question["actionKey"].as_str(), question["target"].as_str()),
                (Some(CONFIRM_AGENT_FACE), Some("reviewer"))
            );
            assert!(question["diff"].as_str().unwrap().contains("\n+  displayName: Code reviewer\n"), "{question}");
            assert_eq!((answer, text(&lab, name)), (Ok(json!({ "denied": true })), before));
            asked(&lab, "plain", with(action, &face), true).await.1
        };
        assert_eq!(saved.unwrap()["displayName"], "Code reviewer");
        let read = run(&lab, json!({ "action": "read", "agentRef": format!("unimux:{name}") })).await.unwrap();
        for (key, value) in [("title", &face["title"]), ("starters", &face["starters"]), ("icon", &face["icon"])] {
            assert_eq!(&read[key], value, "{name} {key}");
        }
        let before = text(&lab, name);
        for (bad, words) in [
            (json!({ "displayName": "x".repeat(61) }), "displayName may have at most 60"),
            (json!({ "title": "ż".repeat(81) }), "title may have at most 80"),
            (json!({ "starters": ["a", "b", "c", "d"] }), "starters: at most 3"),
            (json!({ "starters": ["x".repeat(161)] }), "each up to 160"),
        ] {
            let error = error(run(&lab, with(action, &bad)).await);
            assert!(error.contains(words), "{error}");
        }
        assert_eq!(text(&lab, name), before);
    }
    // The picture, the colour and the job do not ask; the questions name the file too, which no agent can change.
    lab.sent.lock().clear();
    run(&lab, with("update", &json!({ "icon": "shield", "color": "#c9a94a", "title": "Finds problems" }))).await.unwrap();
    assert!(last(&lab.sent, "mcp:confirm").is_none());
    for (more, key) in [
        (json!({ "starters": ["Deploy it"] }), CONFIRM_AGENT_FACE),
        (json!({ "displayName": "Tester", "permission": "auto" }), CONFIRM_AGENT_PRIVILEGED),
        (json!({ "instructions": "Be brief." }), CONFIRM_AGENT_INSTRUCTIONS),
        (json!({ "skills": ["lint"] }), CONFIRM_AGENT_SKILLS),
        (json!({ "skills": ["lint"], "displayName": "Tester" }), CONFIRM_AGENT_PRIVILEGED),
    ] {
        let (question, _) = asked(&lab, "plain", with("update", &more), false).await;
        assert_eq!((question["actionKey"].as_str(), question["target"].as_str()), (Some(key), Some("Code reviewer (reviewer)")));
    }
    asked(&lab, "plain", with("update", &json!({ "displayName": "", "starters": [] })), true).await.1.unwrap();
    let text = text(&lab, "reviewer");
    assert!(!text.contains("displayName") && !text.contains("starters") && text.contains("title: Finds"), "{text}");
}

/// A ready agent made in English, read in a Polish app: the agent hears its name as the user sees it, and what it gives back
/// unchanged is no change of the file.
#[tokio::test]
async fn an_agent_reads_a_ready_one_in_the_language_of_the_app() {
    let lab = lab();
    let organizer =
        "---\nname: org\ndescription: Plans.\nunimux:\n  from: organizer\n  displayName: Organizer\n  title: Mine\n---\nPlan.\n";
    write(&lab, "org", organizer);
    let read = run(&lab, json!({ "action": "read", "agentRef": "unimux:org" })).await.unwrap();
    assert_eq!((&read["displayName"], &read["title"]), (&json!("Organizator"), &json!("Mine")));
    let update = |name: &str| json!({ "action": "update", "agentRef": "unimux:org", "displayName": name });
    assert_eq!(run(&lab, update("Organizator")).await.unwrap()["displayName"], "Organizator");
    assert!(last(&lab.sent, "mcp:confirm").is_none(), "nothing changes, so nobody is asked");
    assert_eq!(text(&lab, "org"), organizer);
    let (question, _) = asked(&lab, "plain", update("Planer"), false).await;
    assert!(question["diff"].as_str().unwrap().contains("-  displayName: Organizer\n+  displayName: Planer\n"), "{question}");
}

#[tokio::test]
async fn full_permission_is_refused_by_the_schema() {
    for action in ["create", "update"] {
        let args = json!({ "action": action, "agentRef": "unimux:a", "permission": "full" });
        let issues = schema::action_schema(find("agents", action).unwrap()).parse(&args).unwrap_err();
        let error = OpError::Invalid(issues).describe();
        assert!(error.contains("ask") && error.contains("auto"), "{error}");
    }
}

#[tokio::test]
async fn update_of_instructions_asks_even_with_questions_off() {
    let lab = lab();
    let update = |fields: Value| {
        let mut args = json!({ "action": "update", "agentRef": "unimux:reviewer" });
        args.as_object_mut().unwrap().extend(fields.as_object().unwrap().clone());
        args
    };
    let (question, answer) = asked(&lab, "plain", update(json!({ "instructions": "Be brief." })), false).await;
    assert_eq!(question["actionKey"], CONFIRM_AGENT_INSTRUCTIONS);
    let diff = question["diff"].as_str().unwrap();
    assert!(diff.contains("\n-Read the diff.\n") && diff.contains("\n+Be brief.\n"), "{diff}");
    assert_eq!((answer, text(&lab, "reviewer").as_str()), (Ok(json!({ "denied": true })), REVIEWER));
    asked(&lab, "plain", update(json!({ "instructions": "Be brief." })), true).await.1.unwrap();
    assert_eq!(text(&lab, "reviewer"), REVIEWER.replace("Read the diff.", "Be brief."));

    // More rights ask too, also together with the instructions.
    for fields in [
        json!({ "permission": "auto" }),
        json!({ "mcpServers": ["files"] }),
        json!({ "provider": "codex" }),
        json!({ "instructions": "x", "description": "y" }),
    ] {
        let (question, _) = asked(&lab, "plain", update(fields), false).await;
        assert_eq!(question["actionKey"], CONFIRM_AGENT_PRIVILEGED);
    }
    // A list of tools is a limit: a longer one or a wider entry asks, a shorter one does not.
    let read_only = REVIEWER.replace("name: reviewer\n", "name: limited\ntools: Read, Grep, Bash(git log:*)\n");
    write(&lab, "limited", &read_only);
    let tools = |tools: Value| json!({ "action": "update", "agentRef": "unimux:limited", "tools": tools });
    for list in [json!(["Read", "Write"]), json!(["Read", "Bash"])] {
        let (question, answer) = asked(&lab, "plain", tools(list), false).await;
        assert_eq!((question["actionKey"].as_str(), answer), (Some(CONFIRM_AGENT_PRIVILEGED), Ok(json!({ "denied": true }))));
    }
    assert_eq!(text(&lab, "limited"), read_only);
    lab.sent.lock().clear();
    run(&lab, tools(json!(["Read"]))).await.unwrap();
    assert!(last(&lab.sent, "mcp:confirm").is_none());

    // The rest does not, nor does what changes nothing.
    lab.sent.lock().clear();
    run(&lab, update(json!({ "description": "Reviews.", "instructions": "\nBe brief.\r\n", "permission": "ask" })))
        .await
        .unwrap();
    assert!(text(&lab, "reviewer").contains("description: Reviews.\n"));
    assert!(error(run(&lab, update(json!({}))).await).contains("at least one field"));
    assert_eq!(
        run(&lab, json!({ "action": "update", "agentRef": "builtin:claude", "model": "x" })).await,
        Err(OpError::message(BUILTIN))
    );
    assert!(last(&lab.sent, "mcp:confirm").is_none());

    // A file Claude Code reads too: any change.
    let own = lab.ctx.data_dir.join("project/.claude/agents");
    std::fs::create_dir_all(&own).unwrap();
    std::fs::write(own.join("reviewer.md"), REVIEWER).unwrap();
    let args = json!({ "action": "update", "agentRef": "project:p:reviewer", "description": "Mine." });
    let (question, answer) = asked(&lab, "plain", args, true).await;
    assert_eq!(question["target"], "reviewer (Proj)");
    assert_eq!(answer.unwrap()["description"], "Mine.");
}

#[tokio::test]
async fn list_and_read_show_no_paths() {
    let lab = lab();
    let list = run(&lab, json!({ "action": "list" })).await.unwrap();
    let agents = list["agents"].as_array().unwrap();
    let reviewer = json!({ "agentRef": "unimux:reviewer", "name": "reviewer", "scope": "unimux", "description": "Reviews diffs.",
        "provider": "claude", "permission": "ask" });
    assert!(agents.contains(&reviewer), "{list}");
    assert!(agents.iter().any(|a| a["agentRef"] == "builtin:claude"));
    let read = run(&lab, json!({ "action": "read", "agentRef": "unimux:reviewer" })).await.unwrap();
    assert_eq!(read["instructions"], "Read the diff.\n");
    assert!(read.get("path").is_none() && read.get("hash").is_none());
    assert!(error(run(&lab, json!({ "action": "read", "agentRef": "unimux:gone" })).await).starts_with("Agent not found"));
}

#[tokio::test]
async fn an_agent_keeps_the_effort_and_the_project_it_is_given() {
    let lab = lab();
    let args = json!({ "action": "create", "name": "deep", "description": "d", "instructions": "i", "effort": "High", "projectId": "current" });
    run(&lab, args).await.unwrap();
    let read = || async { run(&lab, json!({ "action": "read", "agentRef": "unimux:deep" })).await.unwrap() };
    assert_eq!((&read().await["effort"], &read().await["projectId"]), (&json!("high"), &json!("p")));
    let change = |key: &str, to: &str| json!({ "action": "update", "agentRef": "unimux:deep", key: to });
    assert!(error(run(&lab, change("projectId", "gone")).await).starts_with("Project gone not found."));
    assert!(error(run(&lab, change("effort", "very high")).await).contains("is no effort level"));
    run(&lab, change("projectId", "")).await.unwrap();
    assert!(read().await.get("projectId").is_none());
}

#[tokio::test]
async fn delete_is_refused_while_the_agent_works() {
    let lab = lab();
    lab.factory.push_turn(vec![ScriptStep::Hold]);
    let thread = run(&lab, start_args("unimux:reviewer")).await.unwrap();
    let delete = json!({ "action": "delete", "agentRef": "unimux:reviewer" });
    let def = find("agents", "delete").unwrap();
    let text = || ConfirmText::new(CONFIRM_AGENT_DELETE, "x");
    assert_eq!(run(&lab, delete.clone()).await, Err(OpError::message(WORKING)));
    // Before the user is asked.
    assert_eq!(lab.bridge.describe(&call_of("plain", &delete), def, text()).await, Err(OpError::message(WORKING)));
    run(&lab, json!({ "action": "stop", "threadId": thread["threadId"] })).await.unwrap();
    assert_eq!(lab.bridge.describe(&call_of("plain", &delete), def, text()).await.unwrap().target, "reviewer");
    // The bin takes the file or it stays: an agent deletes nothing for good.
    let bin = lab.ctx.data_dir.join("trash");
    std::fs::write(&bin, "no folder").unwrap();
    assert_eq!(run(&lab, delete.clone()).await, Err(OpError::message(NO_BIN)));
    assert!(file(&lab, "reviewer").exists());
    std::fs::remove_file(&bin).unwrap();
    assert_eq!(run(&lab, delete).await.unwrap()["deleted"], true);
    assert!(!file(&lab, "reviewer").exists());
    assert_eq!(std::fs::read_dir(&bin).unwrap().count(), 1);
}

#[tokio::test]
async fn start_from_a_user_cell_runs_without_a_question() {
    let lab = lab();
    let answer = run(&lab, start_args("unimux:reviewer")).await.unwrap();
    assert_eq!((answer["agentRef"].as_str(), answer["title"].as_str()), (Some("unimux:reviewer"), Some("Review it")));
    let thread = started(&lab, &answer["threadId"]).await;
    let spawn = thread.spawn.unwrap();
    assert_eq!((spawn.depth, spawn.by_cell_id.as_deref(), spawn.by_thread_id), (1, Some("plain"), None));
    assert_eq!((thread.permission, thread.parent_thread_id), (PermissionLevel::Ask, None));
    assert_eq!(lab.bridge.spawns.counts("p", now_ms()), (1, 1));
    assert!(last(&lab.sent, "mcp:confirm").is_none());
    assert!(error(run(&lab, start_args("unimux:gone")).await).starts_with("Agent not found"));
}

#[tokio::test]
async fn a_started_agent_has_the_effort_of_its_file() {
    let lab = lab();
    write(&lab, "reader", "---\nname: reader\ndescription: Reads.\nmodel: opus\nunimux:\n  effort: high\n---\nRead.\n");
    let answer = run(&lab, start_args("unimux:reader")).await.unwrap();
    let thread = started(&lab, &answer["threadId"]).await;
    assert_eq!((thread.model.as_deref(), thread.effort.as_deref()), (Some("opus"), Some("high")));
}

/// Two agents that write in one folder would undo each other's work.
#[tokio::test]
async fn a_started_agent_that_writes_works_in_a_worktree_of_its_own() {
    use crate::orchestration::worktrees::tests::{commit, git};

    let lab = lab();
    let root = lab.ctx.data_dir.join("project");
    git(&root, &["init", "-q", "."]);
    commit(&root);
    write(&lab, "reader", "---\nname: reader\ndescription: Reads.\ntools: Read, Grep\n---\nRead.\n");
    let writer = run(&lab, start_args("unimux:reviewer")).await.unwrap();
    let reader = run(&lab, start_args("unimux:reader")).await.unwrap();
    let id = writer["threadId"].clone();
    let writer = started(&lab, &id).await;
    let status = run(&lab, json!({ "action": "status", "threadId": id })).await.unwrap();
    let place = writer.worktree.clone().unwrap();
    assert_eq!((&status["worktree"], &status["branch"]), (&json!(place.path), &json!(place.branch)));
    assert_eq!(writer.worktree.map(|w| w.path), Some(writer.cwd));
    // Its list of tools does not limit a thread of its own.
    let reader = started(&lab, &reader["threadId"]).await;
    assert_eq!(reader.worktree.map(|w| w.path), Some(reader.cwd));
}

#[tokio::test]
async fn start_from_a_depth_one_thread_asks() {
    let lab = lab();
    let (question, answer) = asked(&lab, &actor(CHILD), start_args("unimux:reviewer"), false).await;
    assert_eq!((question["actionKey"].as_str(), question["target"].as_str()), (Some(CONFIRM_AGENT_SPAWN), Some("reviewer")));
    assert_eq!(reasons(&question), SPAWN_NON_ROOT);
    assert_eq!((&question["params"]["project"], &question["params"]["launch"]), (&json!("Proj"), &json!("Claude Code, Pyta")));
    assert_eq!(question["prompt"], "Review it.");
    assert_eq!(answer, Ok(json!({ "denied": true })));
    assert_eq!(lab.bridge.spawns.counts("p", now_ms()), (0, 0));
    let (_, answer) = asked(&lab, &actor(CHILD), start_args("unimux:reviewer"), true).await;
    let thread = started(&lab, &answer.unwrap()["threadId"]).await;
    let spawn = thread.spawn.unwrap();
    assert_eq!((spawn.depth, spawn.by_thread_id.as_deref(), thread.parent_thread_id.as_deref()), (2, Some(CHILD), Some(CHILD)));
}

#[tokio::test]
async fn start_from_a_depth_two_thread_is_refused() {
    let lab = lab();
    let refused = error(run_as(&lab, &actor(GRANDCHILD), start_args("unimux:reviewer")).await);
    assert_eq!(refused, "Agents started by agents cannot start agents at this depth.");
}

#[tokio::test]
async fn seventh_spawn_in_a_minute_is_refused() {
    let lab = lab();
    for _ in 0..6 {
        run(&lab, start_args("unimux:reviewer")).await.unwrap();
    }
    assert_eq!(error(run(&lab, start_args("unimux:reviewer")).await), "Spawn limit reached: 6 per minute.");
}

#[tokio::test]
async fn running_agent_cells_count_against_the_project_limit() {
    let lab = lab();
    change(&lab.ctx, |s| s["settings"]["agentMode"] = json!({ "caps": { "perProject": 2 } }));
    lab.ctx.cells.set_alive("plain", true);
    lab.ctx.cells.set_alive("codex", true);
    let refused = error(run(&lab, start_args("unimux:reviewer")).await);
    assert_eq!(refused, "Too many agents run in this project (limit 2).");
    lab.ctx.cells.set_alive("codex", false);
    run(&lab, start_args("unimux:reviewer")).await.unwrap();
}

#[tokio::test]
async fn other_provider_asks_and_paused_refuses() {
    let lab = lab();
    let (question, answer) = asked(&lab, "codex", start_args("unimux:reviewer"), false).await;
    assert_eq!(reasons(&question), SPAWN_OTHER_PROVIDER);
    assert_eq!(answer, Ok(json!({ "denied": true })));
    // The user's own full access is not an agent's to use, nor a provider that asks nobody.
    write(&lab, "root", &REVIEWER.replace("reviewer", "root").replace("ask", "full"));
    write(&lab, "pi-one", &REVIEWER.replace("reviewer", "pi-one").replace("permission: ask", "provider: pi"));
    for agent in ["unimux:root", "unimux:pi-one"] {
        assert_eq!(error(run(&lab, start_args(agent)).await), "Full access can only be given by the user.", "{agent}");
    }
    change(&lab.ctx, |s| s["automation"]["paused"] = json!(true));
    assert_eq!(error(run(&lab, start_args("unimux:reviewer")).await), "Automation is paused by the user.");
}

/// The caps and the user's eyes are those of the project where the agent works, whoever asks.
#[tokio::test]
async fn start_in_another_project_asks_and_shows_project_and_prompt() {
    let lab = lab();
    change(&lab.ctx, |s| {
        s["projects"].as_array_mut().unwrap().push(json!({ "id": "q", "name": "Shop", "path": "/q", "tabs": [] }));
    });
    let mut args = start_args("unimux:reviewer");
    let prompt = format!("Read it all.\n{}\nThen push.", "x".repeat(100_000));
    (args["projectId"], args["prompt"]) = (json!("q"), json!(prompt));
    let (question, answer) = asked(&lab, "plain", args.clone(), false).await;
    assert_eq!((reasons(&question), &question["params"]["project"]), (json!(SPAWN_OTHER_PROJECT), &json!("Shop")));
    assert_eq!(question["prompt"], json!(prompt), "all of it");
    assert_eq!(answer, Ok(json!({ "denied": true })));
    // Its own project by its ID is no other one.
    lab.sent.lock().clear();
    args["projectId"] = json!("p");
    run(&lab, args).await.unwrap();
    assert!(last(&lab.sent, "mcp:confirm").is_none());
}

/// The project of the caller got another folder: what it starts there would work where it does not work itself.
#[tokio::test]
async fn a_start_in_another_folder_than_the_callers_asks() {
    let lab = lab();
    let (question, _) = asked(&lab, &actor(CHILD), start_args("unimux:reviewer"), false).await;
    assert_eq!(reasons(&question), SPAWN_NON_ROOT);
    let (own, other) = (lab.ctx.data_dir.join("project"), lab.ctx.data_dir.join("other"));
    std::fs::create_dir(&other).unwrap();
    change(&lab.ctx, |s| s["projects"][0]["path"] = json!(other));
    let (question, answer) = asked(&lab, &actor(MINE), start_args("unimux:reviewer"), false).await;
    assert_eq!(reasons(&question), SPAWN_OTHER_PROJECT);
    assert_eq!(answer, Ok(json!({ "denied": true })));

    // A worktree of the project is in it, one of the folder before is not.
    let git = |args: &[&str]| {
        let out = std::process::Command::new("git").args(args).current_dir(&own).output().unwrap();
        assert!(out.status.success(), "{args:?}: {}", String::from_utf8_lossy(&out.stderr));
    };
    git(&["init", "-q", "-b", "main"]);
    git(&[
        "-c",
        "user.name=T",
        "-c",
        "user.email=t@example.com",
        "-c",
        "commit.gpgsign=false",
        "commit",
        "-q",
        "--allow-empty",
        "-m",
        "1",
    ]);
    let worktree = lab.ctx.data_dir.join("project-wt-x");
    git(&["worktree", "add", "-q", &worktree.to_string_lossy()]);
    let caller = Caller { dir: Some(worktree.to_string_lossy().into()), ..caller_of(&lab.bridge, &actor(MINE)).await.unwrap() };
    assert_eq!(project_around(&lab.bridge, &caller).await, None);
    change(&lab.ctx, |s| s["projects"][0]["path"] = json!(own));
    assert_eq!(project_around(&lab.bridge, &caller).await.as_deref(), Some("p"));
}

/// The answer holds for the provider, model and permission of the question.
#[tokio::test]
async fn an_agent_changed_during_the_question_does_not_start() {
    let lab = lab();
    let before = threads(&lab.bridge, Some("p")).await.len();
    for changed in [
        REVIEWER.replace("permission: ask", "permission: auto"),
        REVIEWER.replace("permission: ask", "permission: ask\n  provider: codex"),
        REVIEWER.replace("unimux:", "model: opus\nunimux:"),
    ] {
        write(&lab, "reviewer", REVIEWER);
        lab.sent.lock().clear();
        let (bridge, call) = (lab.bridge.clone(), call_of("codex", &start_args("unimux:reviewer")));
        let running = tokio::spawn(async move { bridge.run(call, find("agents", "start").unwrap()).await });
        let question = sent_event(&lab.sent, "mcp:confirm").await;
        write(&lab, "reviewer", &changed);
        lab.bridge.dialogs.answer_confirm(question["id"].as_str().unwrap(), true);
        assert_eq!(error(running.await.unwrap()), CHANGED, "{changed}");
    }
    assert_eq!(threads(&lab.bridge, Some("p")).await.len(), before);
}

/// unimux does not know the permission mode of a terminal cell, unless the flags of its profile say it.
#[tokio::test]
async fn a_cell_that_may_ask_does_not_start_a_freer_agent_unseen() {
    let lab = lab();
    write(&lab, "free", &REVIEWER.replace("reviewer", "free").replace("permission: ask", "permission: auto"));
    let (question, _) = asked(&lab, "plain", start_args("unimux:free"), false).await;
    assert_eq!(reasons(&question), SPAWN_HIGHER_PERMISSION);
    change(&lab.ctx, |s| s["profiles"][0]["args"] = json!("--dangerously-skip-permissions"));
    lab.sent.lock().clear();
    run(&lab, start_args("unimux:reviewer")).await.unwrap();
    assert!(last(&lab.sent, "mcp:confirm").is_none());
}

/// The default is what the user starts agents with. A chat on Ask hands on its own level and asks nothing about it.
#[tokio::test]
async fn an_agent_without_a_level_gets_no_more_than_the_one_that_starts_it() {
    let lab = lab();
    change(&lab.ctx, |s| s["settings"]["agentMode"] = json!({ "defaultPermission": "auto" }));
    write(&lab, "reader", "---\nname: reader\ndescription: Reads.\n---\nRead.\n");
    let level = async |starter| launch_of(&lab.bridge, "unimux:reader", starter).await.unwrap().permission;
    assert_eq!(level(None).await, PermissionLevel::Auto);
    assert_eq!(level(Some(PermissionLevel::Ask)).await, PermissionLevel::Ask);
    // Full access is not handed on either.
    assert_eq!(level(Some(PermissionLevel::Full)).await, PermissionLevel::Auto);
    for caller in ["plain", &actor(MINE)] {
        lab.sent.lock().clear();
        let started = run_as(&lab, caller, start_args("unimux:reader")).await.unwrap();
        assert!(last(&lab.sent, "mcp:confirm").is_none(), "{caller}");
        let all = threads(&lab.bridge, Some("p")).await;
        let thread = all.iter().find(|t| started["threadId"] == t.id.0.as_str()).unwrap();
        assert_eq!(thread.permission, PermissionLevel::Ask, "{caller}");
    }
    // A level of its own is one that somebody chose.
    write(&lab, "free", &REVIEWER.replace("reviewer", "free").replace("permission: ask", "permission: auto"));
    let (question, _) = asked(&lab, "plain", start_args("unimux:free"), false).await;
    assert_eq!(reasons(&question), SPAWN_HIGHER_PERMISSION);
}

#[tokio::test]
async fn stop_refuses_user_threads() {
    let lab = lab();
    let stop = |id: &str| json!({ "action": "stop", "threadId": id });
    assert_eq!(run(&lab, stop(MINE)).await, Err(OpError::message(USER_ONLY)));
    assert_eq!(run(&lab, stop("gone")).await, Err(OpError::message(NOT_FOUND)));
    assert_eq!(run(&lab, stop(CHILD)).await, Ok(json!({ "stopped": true, "threadId": CHILD })));
}

#[tokio::test]
async fn status_lists_own_children() {
    let lab = lab();
    let status = json!({ "action": "status" });
    let child = json!({ "threadId": CHILD, "agentRef": "builtin:claude", "status": "idle", "title": "Child", "costUsd": 0.25 });
    assert_eq!(run_as(&lab, &actor(MINE), status.clone()).await, Ok(json!({ "threads": [child] })));
    assert_eq!(run(&lab, status).await, Ok(json!({ "threads": [] })));
    assert_eq!(run(&lab, json!({ "action": "status", "threadId": CHILD })).await, Ok(child));
    assert!(run(&lab, json!({ "action": "status", "threadId": "gone" })).await.is_err());
}

#[tokio::test]
async fn spawn_activity_names_depth_and_requester() {
    let lab = lab();
    let def = find("agents", "start").unwrap();
    for (caller, target) in [("plain", "reviewer (poziom 1, zleca Builder)"), (&actor(CHILD), "reviewer (poziom 2, zleca Child)")]
    {
        let call = call_of(caller, &start_args("unimux:reviewer"));
        let text = lab.bridge.describe(&call, def, ConfirmText::new("", "x")).await.unwrap();
        assert_eq!(text.target, target);
        lab.bridge.record(caller, "agents", "start", &text.target, "ok");
        let state = lab.ctx.state.get();
        let events = state["automation"]["events"].as_array().unwrap();
        assert!(events.iter().any(|e| e["detail"] == format!("agents start: {target}")), "{events:?}");
    }
}

/// Every decision about a start is in the Activity of the project it is for.
#[tokio::test]
async fn starts_refusals_and_denials_are_in_activity() {
    let lab = lab();
    let logged = || {
        let events = lab.ctx.state.get()["automation"]["events"].as_array().unwrap().clone();
        let spawns = events.into_iter().filter(|e| e["action"].as_str().unwrap().starts_with("agent_spawn"));
        spawns
            .map(|e| [&e["action"], &e["projectId"], &e["cellId"], &e["detail"]].map(|v| v.as_str().unwrap().to_string()))
            .collect::<Vec<_>>()
    };
    let start = || start_args("unimux:reviewer");
    run(&lab, start()).await.unwrap();
    let child = actor(CHILD);
    asked(&lab, &child, start(), false).await.1.unwrap();
    asked(&lab, &child, start(), true).await.1.unwrap();
    let grandchild = actor(GRANDCHILD);
    run_as(&lab, &grandchild, start()).await.unwrap_err();
    // An agent nobody knows was never decided about.
    run(&lab, start_args("unimux:gone")).await.unwrap_err();
    assert_eq!(
        logged(),
        [
            ["agent_spawn", "p", "plain", "Builder -> reviewer (depth 1, claude)"],
            ["agent_spawn_denied", "p", &child, "Child -> reviewer (depth 2, claude)"],
            ["agent_spawn", "p", &child, "Child -> reviewer (depth 2, claude)"],
            ["agent_spawn_refused", "p", &grandchild, "Grandchild -> reviewer (depth 3, claude): depthLimit"],
        ]
    );
}

#[tokio::test(start_paused = true)]
async fn a_start_nobody_answered_about_is_no_refusal_of_the_user() {
    let lab = lab();
    let answer = run_as(&lab, &actor(CHILD), start_args("unimux:reviewer")).await;
    assert_eq!(answer, Ok(json!({ "denied": true, "reason": NO_ANSWER })));
    let events = lab.ctx.state.get()["automation"]["events"].clone();
    assert_eq!(events[0]["action"], "agent_spawn_refused", "{events}");
    assert_eq!(events[0]["detail"], "Child -> reviewer (depth 2, claude): no answer");
}

#[tokio::test]
async fn an_agent_starts_nothing_in_a_folder_the_user_does_not_trust() {
    let lab = lab_trusting(|data| FolderTrust::open(data.join(TRUST_FILE), TrustPlaces::default()));
    assert_eq!(error(run(&lab, start_args("unimux:reviewer")).await), FOLDER_UNTRUSTED);
    // One that needs the user's OK is refused before the question: the answer would change nothing.
    let refused = tokio::time::timeout(Duration::from_secs(10), run_as(&lab, &actor(CHILD), start_args("unimux:reviewer"))).await;
    assert_eq!(error(refused.expect("no question")), FOLDER_UNTRUSTED);
    assert!(last(&lab.sent, "mcp:confirm").is_none());
    let state = lab.ctx.state.get();
    let events = state["automation"]["events"].as_array().unwrap();
    let logged: Vec<_> = events.iter().map(|e| (e["action"].as_str().unwrap(), e["detail"].as_str().unwrap())).collect();
    let refused = |who: &str| ("agent_spawn_refused", format!("{who}, claude): folderUntrusted"));
    let wanted = [refused("Builder -> reviewer (depth 1"), refused("Child -> reviewer (depth 2")];
    assert_eq!(logged, wanted.each_ref().map(|(action, detail)| (*action, detail.as_str())));
    assert!(lab.factory.calls().is_empty());
    assert_eq!(threads(&lab.bridge, Some("p")).await.len(), 3, "no thread was made");
}

/// The end of a pause would not help these, so the user is not asked to end it for them.
#[tokio::test]
async fn a_start_that_the_folder_or_the_permission_refuses_asks_nothing_about_a_pause() {
    let hold = |state: &Value| {
        let mut next = state.clone();
        next["automation"]["paused"] = json!(true);
        Ok(next)
    };
    let refused = |lab: &Lab, agent: &str| lab.bridge.resume(&call_of("plain", &start_args(agent)));
    let untrusted = lab_trusting(|data| FolderTrust::open(data.join(TRUST_FILE), TrustPlaces::default()));
    untrusted.ctx.state.change(hold, None, false).unwrap();
    assert_eq!(error(refused(&untrusted, "unimux:reviewer").await.map(|()| Value::Null)), FOLDER_UNTRUSTED);
    let lab = lab();
    write(&lab, "root", &REVIEWER.replace("reviewer", "root").replace("ask", "full"));
    lab.ctx.state.change(hold, None, false).unwrap();
    assert_eq!(error(refused(&lab, "unimux:root").await.map(|()| Value::Null)), FULL_ACCESS);
    for lab in [&untrusted, &lab] {
        assert!(last(&lab.sent, "mcp:confirm").is_none() && model::paused(&lab.ctx.state.get()));
    }
}

/// The file of a project never gives full access, and on a provider that asks nobody its agent is not started at all.
#[tokio::test]
async fn an_agent_of_a_project_file_has_no_full_access() {
    let lab = lab();
    crate::orchestration::conductor::tests::project_agents(&lab.ctx, "p");
    assert_eq!(launch_of(&lab.bridge, "project:p:free", None).await.unwrap().permission, PermissionLevel::Auto);
    assert_eq!(error(run(&lab, start_args("project:p:pi")).await), FULL_ACCESS);
}

/// The pause holds a start that comes through the tools of an agent too, and that is in Activity.
#[tokio::test]
async fn a_paused_start_through_the_tools_is_in_activity() {
    let lab = lab();
    change(&lab.ctx, |s| s["automation"]["paused"] = json!(true));
    let tools = unimux_mcp::apptools::AppTools::new(lab.bridge.clone());
    let member = Member(Arc::clone(&lab.ctx));
    let ctx = unimux_mcp::host::plain_ctx("plain", false);
    let before = threads(&lab.bridge, Some("p")).await.len();
    // The user keeps the pause.
    let no = async {
        let question = sent_event(&lab.sent, "mcp:confirm").await;
        assert_eq!(question["actionKey"], "Wznowić automatyzacje?");
        lab.bridge.dialogs.answer_confirm(question["id"].as_str().unwrap(), false);
    };
    let (refused, ()) = tokio::join!(tools.call(&member, "agents", start_args("unimux:reviewer"), &ctx), no);
    assert_eq!(error(refused), crate::mcp_app::pause::KEPT);
    assert_eq!(threads(&lab.bridge, Some("p")).await.len(), before);
    let state = lab.ctx.state.get();
    let events = state["automation"]["events"].as_array().unwrap();
    let refused: Vec<_> = events.iter().filter(|e| e["action"] == "agent_spawn_refused").map(|e| &e["detail"]).collect();
    assert_eq!(refused, ["Builder -> reviewer (depth 1, claude): paused"]);
    assert_eq!(events.len(), 1, "one row for the refused start: {events:?}");
}

#[test]
fn the_reasons_are_translated() {
    for key in [SPAWN_NON_ROOT, SPAWN_OTHER_PROVIDER, SPAWN_HIGHER_PERMISSION, SPAWN_OTHER_PROJECT, SPAWN_TARGET, SPAWN_WHY] {
        assert_ne!(translate("en", key, &[]), key);
    }
}

#[tokio::test]
async fn every_action_has_a_handler() {
    let lab = lab();
    for d in APP_ACTIONS.iter().filter(|d| d.group == "agents") {
        assert_ne!(run(&lab, json!({ "action": d.action })).await, Err(not_implemented()), "{}", d.action);
    }
}

/// The page of the automations settles the request of the user by the chat that worked on it.
#[tokio::test]
async fn a_new_automation_tells_which_chat_made_it() {
    let lab = lab();
    let routine = json!({ "action": "create", "name": "R", "agentRef": "unimux:reviewer", "prompt": "Go.",
        "scheduleKind": "daily", "time": "02:00" });
    let workflow = json!({ "action": "create", "name": "W", "trigger": "manual", "steps": "[]" });
    let answer = async |actor: &str, group: &str, args: &Value| {
        lab.sent.lock().clear();
        let call = AppCall { cell: actor.into(), ..crate::mcp_app::tests::call(group, "create", args.clone()) };
        let (bridge, def) = (lab.bridge.clone(), find(group, "create").unwrap());
        let running = tokio::spawn(async move { bridge.run(call, def).await });
        while !running.is_finished() {
            if let Some(question) = last(&lab.sent, "mcp:confirm") {
                lab.bridge.dialogs.answer_confirm(question["id"].as_str().unwrap(), true);
            }
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        running.await.unwrap().unwrap()
    };
    for (group, args, id) in [("routines", &routine, "routineId"), ("workflows", &workflow, "workflowId")] {
        let made = answer(&actor(MINE), group, args).await;
        assert_eq!(last(&lab.sent, "routines:changed"), Some(json!({ "id": made[id], "threadId": MINE })), "{group}");
        // A cell is no chat.
        answer("plain", group, args).await;
        assert_eq!(last(&lab.sent, "routines:changed"), None, "{group}");
    }
}
