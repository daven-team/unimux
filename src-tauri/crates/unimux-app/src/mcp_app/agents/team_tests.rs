//! `agents team` over a real catalog, and the limit of what agents do for one message of the user.
use unimux_chat::{SendMode, ThreadEvent};
use unimux_mcp::apptools::registry::CONFIRM_AGENT_TEAM;

use super::*;

fn member(name: &str) -> Value {
    json!({ "name": name, "description": "Does things.", "instructions": format!("You are {name}.") })
}

fn team(agents: Value) -> Value {
    json!({ "action": "team", "name": "Sklep", "agents": agents })
}

/// [`team`] of `a` and `b`, with more fields for `b`.
fn with(more: Value) -> Value {
    let mut second = member("b");
    second.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
    team(json!([member("a"), second]))
}

fn are_there(lab: &Lab, names: &[&str]) -> Vec<bool> {
    names.iter().map(|name| file(lab, name).exists()).collect()
}

/// Puts the call without an answer to a question: a question would hang the test.
async fn refused(lab: &Lab, actor: &str, args: Value) -> String {
    lab.sent.lock().clear();
    let why = error(tokio::time::timeout(Duration::from_secs(20), run_as(lab, actor, args)).await.expect("nobody is asked"));
    assert!(last(&lab.sent, "mcp:confirm").is_none());
    why
}

#[tokio::test]
async fn one_question_makes_the_whole_team_or_nothing() {
    let lab = lab();
    let mut args =
        with(json!({ "displayName": "Bea", "title": "Builds", "effort": "High", "model": "opus", "mcpServers": ["files"],
        "tools": ["Read"], "icon": "eye", "permission": "ask" }));
    args["projectId"] = json!("current");
    let (question, answer) = asked(&lab, "plain", args.clone(), false).await;
    assert_eq!((&question["actionKey"], &question["target"]), (&json!(CONFIRM_AGENT_TEAM), &json!("Sklep")));
    assert_eq!(
        question["agents"],
        json!([
            { "name": "a", "file": "a", "description": "Does things.", "provider": "claude", "instructions": "You are a." },
            { "name": "Bea", "file": "b", "title": "Builds", "description": "Does things.", "provider": "claude", "model": "opus",
              "effort": "high", "mcpServers": ["files"], "tools": ["Read"], "icon": "eye", "instructions": "You are b." }
        ])
    );
    assert_eq!(question["notes"][0]["params"]["project"], "Proj");
    // The agents say everything already.
    assert!(question.get("input").is_none(), "{question}");
    assert_eq!((answer, are_there(&lab, &["a", "b"])), (Ok(json!({ "denied": true })), vec![false, false]));

    let answer = asked(&lab, "plain", args, true).await.1.unwrap();
    let created = json!([{ "agentRef": "unimux:a", "displayName": "a" }, { "agentRef": "unimux:b", "displayName": "Bea" }]);
    assert_eq!(answer["created"], created);
    // The window reads the start of the answer (`src/shared/madeAgent.ts`).
    assert!(answer.to_string().starts_with(r#"{"created":[{"agentRef":"unimux:a","#), "{answer}");
    assert!(answer["note"].as_str().unwrap().contains("was left out"), "{answer}");
    let b = run(&lab, json!({ "action": "read", "agentRef": "unimux:b" })).await.unwrap();
    assert_eq!((&b["effort"], &b["projectId"], b.get("permission")), (&json!("high"), &json!("p"), None));
    assert!(text(&lab, "a").contains("project: p"), "{}", text(&lab, "a"));
}

#[tokio::test]
async fn one_wrong_agent_refuses_all_of_them_before_anybody_is_asked() {
    let lab = lab();
    for (more, words) in [
        (json!({ "skills": ["gone"] }), "agents[1]: Unknown skill: gone."),
        (json!({ "mcpServers": ["gone"] }), "agents[1]: Unknown MCP server: gone."),
        (json!({ "name": "reviewer" }), "agents[1]: unimux:reviewer exists already."),
        (json!({ "name": "No Such" }), "agents[1]: No Such is no agent name"),
        // The caller has the lowest level, and nobody gives more than they have.
        (json!({ "permission": "auto" }), "agents[1]: permission is more than you have yourself."),
        (json!({ "permission": "full" }), "agents[1]: "),
    ] {
        let why = refused(&lab, "plain", with(more)).await;
        assert!(why.starts_with(words), "{why}");
    }
    let mut group = with(json!({}));
    group["group"] = json!(true);
    assert!(refused(&lab, "plain", group).await.starts_with("group: only an agent in a chat"));
    let mut gone = with(json!({}));
    gone["projectId"] = json!("gone");
    assert!(refused(&lab, "plain", gone).await.starts_with("Project gone not found."));
    assert_eq!(are_there(&lab, &["a", "b"]), [false, false]);
}

#[tokio::test]
async fn a_chat_leads_the_group_of_its_team_and_a_group_that_fails_takes_the_agents_along() {
    let lab = lab();
    let mut args = with(json!({}));
    args["group"] = json!(true);
    let (question, answer) = asked(&lab, &actor(MINE), args.clone(), true).await;
    assert_eq!(question["notes"][0]["params"]["name"], "Sklep");
    let answer = answer.unwrap();
    let groups = lab.bridge.core("chat:channels:list", vec![json!("p")]).await.unwrap();
    assert_eq!((&groups[0]["id"], &groups[0]["leadAgentRef"]), (&answer["groupId"], &json!("builtin:claude")), "{answer}");
    assert_eq!(groups[0]["memberAgentRefs"], json!(["unimux:a", "unimux:b"]));

    // The file of a newer unimux is never written.
    let lab = self::lab();
    std::fs::write(lab.ctx.data_dir.join("chat/channels.json"), r#"{"version":99,"channels":[]}"#).unwrap();
    let why = error(asked(&lab, &actor(MINE), args, true).await.1);
    assert!(why.starts_with("No agent was created. The group could not be made:"), "{why}");
    assert_eq!(are_there(&lab, &["a", "b"]), [false, false]);
}

#[tokio::test]
async fn after_two_teams_the_user_refused_nobody_asks_again_until_they_write() {
    let lab = lab();
    for cell in ["plain".to_string(), actor(MINE)] {
        for _ in 0..2 {
            assert_eq!(asked(&lab, &cell, with(json!({})), false).await.1, Ok(json!({ "denied": true })));
        }
        assert!(refused(&lab, &cell, with(json!({}))).await.starts_with("The user said no to two teams"));
    }
    // Another cell was refused nothing.
    asked(&lab, "codex", with(json!({})), false).await.1.unwrap();
    let chat = lab.ctx.chat.get().unwrap();
    let words = UserInput { text: "make them".into(), ..Default::default() };
    chat.send(&ThreadId(MINE.into()), words, SendMode::Steer).await.unwrap();
    asked(&lab, &actor(MINE), with(json!({})), true).await.1.unwrap();
    assert_eq!(are_there(&lab, &["a", "b"]), [true, true]);
}

/// Every start and message for one word of the user counts, and the chat where they wrote says when there are no more.
#[tokio::test]
async fn the_agents_do_so_much_for_one_message_of_the_user_and_no_more() {
    let lab = lab();
    change(&lab.ctx, |s| s["settings"]["agentMode"]["caps"] = json!({ "perRequest": 1, "perMinute": 60 }));
    let chat = lab.ctx.chat.get().unwrap();
    let mine = ThreadId(MINE.into());
    in_chat::tests::works(chat, &lab.factory, MINE).await;
    lab.factory.push_turn(vec![ScriptStep::Hold]);
    run_as(&lab, &actor(MINE), start_args("unimux:reviewer")).await.unwrap();
    for _ in 0..2 {
        let why = refused(&lab, &actor(MINE), start_args("unimux:reviewer")).await;
        assert!(why.starts_with("The agents did 1 tasks for the last message of the user"), "{why}");
    }
    // A terminal cell has no message of the user that unimux knows of.
    lab.factory.push_turn(vec![ScriptStep::Hold]);
    run(&lab, start_args("unimux:reviewer")).await.unwrap();
    run(&lab, start_args("unimux:reviewer")).await.unwrap();

    let words = UserInput { text: "go on".into(), ..Default::default() };
    chat.send(&mine, words, SendMode::Steer).await.unwrap();
    lab.factory.push_turn(vec![ScriptStep::Hold]);
    run_as(&lab, &actor(MINE), start_args("unimux:reviewer")).await.unwrap();
    let log = chat.read(&mine, None).await.unwrap();
    let said = |event: &ThreadEvent| matches!(event, ThreadEvent::Notice { key, params, .. } if key.starts_with("Agenci wykonali") && params["n"] == "1");
    assert_eq!(log.events.iter().filter(|e| said(&e.event)).count(), 1);
}

/// An agent that belongs to a project works there, also when another one of the user starts it from elsewhere.
#[tokio::test]
async fn an_agent_starts_in_the_project_its_file_names() {
    let lab = lab();
    let shop = lab.ctx.data_dir.join("shop");
    std::fs::create_dir(&shop).unwrap();
    change(&lab.ctx, |s| {
        s["projects"].as_array_mut().unwrap().push(json!({ "id": "q", "name": "Shop", "path": shop, "tabs": [] }));
    });
    let at = |project: &str| REVIEWER.replace("  permission: ask\n", &format!("  permission: ask\n  project: {project}\n"));
    write(&lab, "reviewer", &at("q"));
    let (question, _) = asked(&lab, "plain", start_args("unimux:reviewer"), false).await;
    assert_eq!((reasons(&question), &question["params"]["project"]), (json!(SPAWN_OTHER_PROJECT), &json!("Shop")));
    // One that is gone, and the one the call names.
    lab.sent.lock().clear();
    let mut here = start_args("unimux:reviewer");
    here["projectId"] = json!("current");
    run(&lab, here).await.unwrap();
    write(&lab, "reviewer", &at("gone"));
    run(&lab, start_args("unimux:reviewer")).await.unwrap();
    assert!(last(&lab.sent, "mcp:confirm").is_none());
}
