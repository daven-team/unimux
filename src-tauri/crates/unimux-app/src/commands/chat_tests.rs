use super::*;

use unimux_chat::testing::{FakeDeps, ScriptStep, ScriptedFactory, agent_message_local, text_delta_local};
use unimux_chat::{AdapterCaps, PersistedEvent, ThreadEvent, TurnStatus};
use unimux_core::dev_overrides::DevOverrides;
use unimux_ipc::{Caller, Contract, Reply, Router};

use crate::chat_wiring::tests::{TestContext, context_in, test_context_with};
use crate::orchestration::worktrees::tests::{commit, git};

struct TestRouter(Router);

impl TestRouter {
    async fn invoke_json(&self, channel: &str, args: Vec<Value>) -> Result<Value, IpcError> {
        match self.0.invoke(call(channel, args)).await? {
            Reply::Json(v) => Ok(v),
            other => panic!("{channel} answered {other:?}"),
        }
    }
}

fn call(channel: &str, args: Vec<Value>) -> Call {
    Call::new(channel, Caller::new("main", "http://tauri.localhost/index.html"), args)
}

/// The chat domain on a scratch app context whose environment holds `env`.
fn router_for(env: &[(&str, &str)]) -> (TestContext, TestRouter) {
    let get = |name: &str| env.iter().find(|(k, _)| *k == name).map(|(_, v)| v.to_string());
    let ctx = test_context_with(DevOverrides::from_lookup_enabled(true, get), json!({ "version": 1, "projects": [] }));
    let router = router_of(&ctx);
    (ctx, router)
}

fn router_of(ctx: &Arc<AppContext>) -> TestRouter {
    let mut builder = RouterBuilder::new(Contract::embedded());
    register(&mut builder, ctx);
    assert!(builder.errors().is_empty(), "{:?}", builder.errors());
    TestRouter(builder.build(ctx.guard.clone()))
}

fn seed_project(ctx: &AppContext, id: &str) {
    let seed = |state: &Value| {
        let mut next = state.clone();
        next["projects"] = json!([{ "id": id, "name": id, "path": "C:/work/p1", "tabs": [], "archive": [] }]);
        Ok(next)
    };
    ctx.state.change(seed, None, false).unwrap();
}

#[tokio::test]
async fn chat_channels_refuse_while_agent_mode_is_off() {
    let (ctx, router) = router_for(&[("MC_FEATURES", "agentMode=off")]);
    assert_eq!(router.invoke_json("chat:list", vec![]).await.unwrap(), json!([]));
    let r = router.invoke_json("chat:start", vec![json!({ "projectId": "p1" })]).await.unwrap();
    assert_eq!((r["ok"].clone(), r["code"].clone()), (json!(false), json!("refused")));
    assert!(chat_if_running(&ctx).is_none());
}

#[tokio::test]
async fn the_window_asks_about_a_folder_and_the_answer_is_kept() {
    use unimux_chat::{TRUST_FILE, TrustPlaces};

    let (ctx, router) = router_for(&[("MC_FEATURES", "agentMode=on")]);
    let project = ctx.data_dir.join("project");
    std::fs::create_dir_all(project.join(".codex")).unwrap();
    let trust = Arc::new(FolderTrust::open(ctx.data_dir.join(TRUST_FILE), TrustPlaces::default()));
    let deps = FakeDeps::default().with_project_root("p1", &project).with_folder_trust(trust.clone());
    let factory = ScriptedFactory::new(AdapterCaps::all());
    assert!(ctx.chat.set(ChatService::with_factory(Arc::new(deps), ctx.data_dir.clone(), factory.clone())).is_ok());
    // Asked before the first message, so the page has one card for all it has to say.
    let folder = json!(unimux_chat::UntrustedFolder::of(&project).unwrap());
    let empty = router.invoke_json("chat:start", vec![json!({ "projectId": "p1", "provider": "claude" })]).await.unwrap();
    for place in [json!({ "projectId": "p1", "provider": "claude" }), json!({ "threadId": empty["thread"]["id"] })] {
        assert_eq!(router.invoke_json("chat:trust:check", vec![place]).await.unwrap(), folder);
    }
    let nowhere = json!({ "projectId": "gone", "provider": "claude" });
    assert_eq!(router.invoke_json("chat:trust:check", vec![nowhere]).await.unwrap(), json!(null));
    let start = json!({ "projectId": "p1", "provider": "claude", "initialMessage": { "text": "hi" } });
    let refused = router.invoke_json("chat:start", vec![start]).await.unwrap();
    assert_eq!((&refused["ok"], &refused["code"]), (&json!(false), &json!("folderUntrusted")));
    assert_eq!(refused["folder"], json!(unimux_chat::UntrustedFolder::of(&project).unwrap()));
    assert_eq!(refused["folder"]["files"], json!([".codex/"]));
    assert!(factory.calls().is_empty());
    trust.trust(folder["path"].as_str().unwrap()).unwrap();
    let place = json!({ "projectId": "p1", "provider": "claude" });
    assert_eq!(router.invoke_json("chat:trust:check", vec![place]).await.unwrap(), json!(null));

    // The answer goes to the trust of the app itself, also with the switch off.
    let dir = tempfile::tempdir().unwrap();
    let off = DevOverrides { features: Some("agentMode=off".into()), ..DevOverrides::default() };
    let ctx = context_in(dir.path(), off, json!({ "version": 1, "projects": [] }));
    let (router, ok) = (router_of(&ctx), json!({ "ok": true }));
    let app = ctx.data_dir.join("app");
    std::fs::create_dir(&app).unwrap();
    let app = json!(unimux_chat::UntrustedFolder::of(&app).unwrap().path);
    assert_eq!(router.invoke_json("chat:trust:add", vec![app.clone()]).await.unwrap(), ok);
    assert_eq!(router.invoke_json("chat:trust:list", vec![]).await.unwrap(), json!([app]));
    assert!(ctx.data_dir.join(TRUST_FILE).is_file());
    assert_eq!(router.invoke_json("chat:trust:remove", vec![app]).await.unwrap(), ok);
    assert_eq!(router.invoke_json("chat:trust:list", vec![]).await.unwrap(), json!([]));
    let gone = router.invoke_json("chat:trust:add", vec![json!("nowhere")]).await.unwrap();
    assert_eq!((&gone["ok"], &gone["code"]), (&json!(false), &json!("failed")));
    assert!(chat_if_running(&ctx).is_none());
    ctx.saver.stop();
}

/// Pins, reactions, unread, the trace and deleting, from the window to the file of the chat.
#[tokio::test]
async fn the_window_marks_traces_and_deletes_a_message() {
    let (ctx, router) = router_for(&[("MC_FEATURES", "agentMode=on")]);
    let project = ctx.data_dir.join("project");
    std::fs::create_dir_all(&project).unwrap();
    let factory = ScriptedFactory::new(AdapterCaps::all());
    let answer = agent_message_local("a", "the answer");
    factory.push_turn(vec![ScriptStep::Emit(answer), ScriptStep::EndTurn(TurnStatus::Completed)]);
    let deps = FakeDeps::default().with_project_root("p1", &project);
    assert!(ctx.chat.set(ChatService::with_factory(Arc::new(deps), ctx.data_dir.clone(), factory)).is_ok());
    let start = json!({ "projectId": "p1", "provider": "claude", "initialMessage": { "text": "hi" } });
    let started = router.invoke_json("chat:start", vec![start]).await.unwrap();
    let thread = started["thread"]["id"].clone();
    let (turn, item) = (format!("{}:1", thread.as_str().unwrap()), format!("{}:1:1", thread.as_str().unwrap()));
    let ok = json!({ "ok": true });
    let ask = |channel: &'static str, args: Vec<Value>| {
        let (router, args) = (&router, [vec![thread.clone()], args].concat());
        async move { router.invoke_json(channel, args).await.unwrap() }
    };
    let mut trace = json!(null);
    for _ in 0..200 {
        trace = ask("chat:trace", vec![json!(turn)]).await;
        if trace["trace"]["endedAt"].is_number() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert!(trace["trace"]["steps"].as_array().unwrap().iter().any(|s| s["itemId"] == json!(item)), "{trace}");
    let marked = ask("chat:setMark", vec![json!(item), json!({ "pinned": true, "reaction": "yes" })]).await;
    assert_eq!(
        (&marked["marks"]["items"][&item]["reaction"], &marked["marks"]["items"][&item]["said"]["text"]),
        (&json!("yes"), &json!("the answer"))
    );
    assert_eq!(ask("chat:marks", vec![]).await, marked["marks"]);
    assert_eq!(ask("chat:markUnread", vec![json!(item)]).await, ok);
    assert_eq!(ask("chat:deleteMessage", vec![json!(item)]).await, ok);
    assert_eq!(ask("chat:marks", vec![]).await, json!({ "items": {} }));
    let log = ChatDirs::in_data_dir(&ctx.data_dir).log(&ThreadId(thread.as_str().unwrap().into()));
    assert!(!std::fs::read_to_string(log).unwrap().contains("the answer"));
    ctx.saver.stop();
}

/// The channels of 1.3.1 answer from the first day on, so a window that asks one gets no error. Each track takes its lines out.
#[tokio::test]
async fn what_is_not_built_yet_refuses_or_answers_nothing() {
    let (ctx, chat) = router_for(&[("MC_FEATURES", "agentMode=on")]);
    let mut files = RouterBuilder::new(Contract::embedded());
    super::super::agent_files::register(&mut files, &ctx);
    assert!(files.errors().is_empty(), "{:?}", files.errors());
    let files = TestRouter(files.build(ctx.guard.clone()));
    let agent = json!({ "agentRef": "unimux:a" });
    for (channel, args) in [
        ("chat:passOn", vec![json!("t")]),
        ("chat:removalFacts", vec![agent.clone()]),
        ("chat:removeForGood", vec![json!({ "threadId": "t" })]),
    ] {
        let answer = chat.invoke_json(channel, args).await.unwrap();
        assert_eq!((&answer["ok"], &answer["code"]), (&json!(false), &json!("refused")), "{channel}");
    }
    assert_eq!(chat.invoke_json("chat:stopHelpers", vec![json!("t")]).await.unwrap(), json!(0));
    assert_eq!(chat.invoke_json("chat:marks", vec![json!("t")]).await.unwrap(), json!({ "items": {} }));
    let list = files.invoke_json("agentFiles:list", vec![json!({ "folderId": "none", "from": ["user"], "all": true })]).await;
    assert_eq!(list.unwrap(), json!({ "files": [], "cursor": null, "total": 0 }));
    assert_eq!(files.invoke_json("agentFiles:folders", vec![]).await.unwrap(), json!({ "folders": [], "counts": {} }));
    for (channel, args) in [
        ("agentFiles:saveFolder", vec![json!({ "name": "Logo" })]),
        ("agentFiles:removeFolder", vec![json!("f")]),
        ("agentFiles:move", vec![json!(["t/m"]), json!(null)]),
        ("agentFiles:forget", vec![json!(["t/m"])]),
    ] {
        let answer = files.invoke_json(channel, args).await.unwrap();
        assert!(answer["ok"] == false && answer["error"].is_string(), "{channel}: {answer}");
    }
    ctx.saver.stop();
}

#[tokio::test]
async fn the_remembered_consents_are_listed_and_taken_back() {
    let (ctx, router) = router_for(&[("MC_FEATURES", "agentMode=on")]);
    seed_project(&ctx, "p1");
    let file = ctx.data_dir.join("chat").join("consents.json");
    std::fs::create_dir_all(file.parent().unwrap()).unwrap();
    let consent =
        json!({ "id": "c1", "projectId": "p1", "root": "C:\\p1", "at": 1, "kind": "commands", "rule": "npm run", "folder": "." });
    std::fs::write(&file, json!({ "version": 1, "consents": [consent] }).to_string()).unwrap();
    assert_eq!(router.invoke_json("chat:consents:list", vec![]).await.unwrap(), json!([consent]));
    assert_eq!(router.invoke_json("chat:consents:remove", vec![json!("c1")]).await.unwrap(), json!({ "ok": true }));
    assert_eq!(router.invoke_json("chat:consents:list", vec![]).await.unwrap(), json!([]));
    assert!(!std::fs::read_to_string(&file).unwrap().contains("npm run"));
}

#[tokio::test]
async fn chat_start_list_and_read_round_trip() {
    let (ctx, router) = router_for(&[("MC_FEATURES", "agentMode=on")]);
    seed_project(&ctx, "p1");
    let r = router.invoke_json("chat:start", vec![json!({ "projectId": "p1", "provider": "claude" })]).await.unwrap();
    assert_eq!(r["ok"], true);
    let id = r["thread"]["id"].as_str().unwrap().to_string();
    assert_eq!(router.invoke_json("chat:list", vec![]).await.unwrap()[0]["id"], json!(id));
    let page = router.invoke_json("chat:read", vec![json!(id), Value::Null]).await.unwrap();
    assert_eq!((page["ok"].clone(), page["page"]["events"].clone()), (json!(true), json!([])));
    let choice = json!({ "model": "opus", "effort": "high" });
    assert_eq!(router.invoke_json("chat:setModel", vec![json!(id), choice]).await.unwrap(), json!({ "ok": true }));
    let thread = router.invoke_json("chat:list", vec![]).await.unwrap()[0].take();
    assert_eq!((&thread["model"], &thread["effort"]), (&json!("opus"), &json!("high")));
    // Without `refresh`: that would start the Claude Code of this computer.
    let list = router.invoke_json("chat:models", vec![json!("claude")]).await.unwrap();
    assert_eq!((&list["source"], &list["models"][0]["id"]), (&json!("known"), &json!("default")));
    // The project may name a model of its own.
    let project = tempfile::tempdir().unwrap();
    std::fs::create_dir(project.path().join(".claude")).unwrap();
    std::fs::write(project.path().join(".claude/settings.json"), r#"{"model":"sonnet"}"#).unwrap();
    let there = |state: &Value| {
        let mut next = state.clone();
        next["projects"][0]["path"] = json!(project.path().to_string_lossy());
        Ok(next)
    };
    ctx.state.change(there, None, false).unwrap();
    for (provider, named) in [("claude", json!("sonnet")), ("codex", Value::Null)] {
        let list = router.invoke_json("chat:models", vec![json!(provider), json!({ "projectId": "p1" })]).await.unwrap();
        assert_eq!(list["projectModel"], named, "{provider}");
    }
}

#[tokio::test]
async fn every_chat_channel_answers_while_agent_mode_is_off() {
    let (ctx, router) = router_for(&[("MC_FEATURES", "agentMode=off")]);
    let reads = [
        ("list", json!([])),
        ("limits", json!({})),
        ("models", json!({ "source": "none", "models": [] })),
        ("diagnostics", json!("")),
        ("channels:list", json!([])),
        ("channels:requests", json!([])),
        ("stopAll", json!(0)),
    ];
    for (channel, value) in reads {
        assert_eq!(router.invoke_json(&format!("chat:{channel}"), vec![]).await.unwrap(), value, "{channel}");
    }
    let refused = json!({ "ok": false, "code": "refused", "message": "agentMode off" });
    for channel in [
        "start",
        "branch",
        "openInTerminal",
        "adoptCell",
        "send",
        "queue",
        "sendQueued",
        "interrupt",
        "respond",
        "question:answer",
        "close",
        "setModel",
        "setPermission",
        "read",
        "rename",
        "archive",
        "channels:save",
        "channels:remove",
        "channels:reroute",
        "channels:stopTask",
    ] {
        assert_eq!(router.invoke_json(&format!("chat:{channel}"), vec![]).await.unwrap(), refused, "{channel}");
    }
    router.0.run_send(call("chat:visible", vec![json!("t1")])).await;
    // The threads of the file are told anyway: the worktrees they work in must stay.
    assert_eq!(router.invoke_json("chat:saved", vec![]).await.unwrap(), json!([]));
    let file = ChatDirs::in_data_dir(&ctx.data_dir).threads_json();
    std::fs::create_dir_all(file.parent().unwrap()).unwrap();
    let thread = |id: &str, archived: bool| {
        json!({ "id": id, "agentRef": "builtin:claude", "projectId": "p", "cwd": "/p", "title": id, "titleSource": "user",
            "provider": "claude", "model": null, "permission": "ask", "status": "idle", "createdAt": 1, "updatedAt": 1,
            "archived": archived, "unread": 0, "needsYou": false })
    };
    let saved = json!({ "version": 1, "threads": [thread("open", false), thread("old", true)] });
    std::fs::write(&file, saved.to_string()).unwrap();
    let told = router.invoke_json("chat:saved", vec![]).await.unwrap();
    assert_eq!(told.as_array().unwrap().iter().map(|t| &t["id"]).collect::<Vec<_>>(), ["open"]);
    std::fs::write(&file, "{ not json").unwrap();
    assert!(router.invoke_json("chat:saved", vec![]).await.is_err());
    assert!(chat_if_running(&ctx).is_none());
}

#[tokio::test]
async fn service_errors_are_results_and_wrong_arguments_are_rejected() {
    let (_ctx, router) = router_for(&[("MC_FEATURES", "agentMode=on")]);
    let r = router.invoke_json("chat:interrupt", vec![json!("gone")]).await.unwrap();
    assert_eq!((r["ok"].clone(), r["code"].clone()), (json!(false), json!("unknownThread")));
    assert_eq!(router.invoke_json("chat:diagnostics", vec![json!("gone")]).await.unwrap(), json!(""));
    assert_eq!(router.invoke_json("chat:models", vec![json!("nope")]).await.unwrap(), json!({ "source": "none", "models": [] }));
    assert_eq!(router.invoke_json("chat:send", vec![json!("gone")]).await.unwrap_err().code(), "MC_BAD_ARGS");
}

#[test]
fn a_failure_with_a_message_key_passes_it_on() {
    let error = ChatError::new(unimux_chat::ChatErrorCode::CapReached, "full");
    assert_eq!(chat_result(Err(error.clone())), json!({ "ok": false, "code": "capReached", "message": "full" }));
    assert_eq!(chat_result(Err(error.with_key("k")))["key"], "k");
}

/// Grids of the project `p1` with `cells`.
fn seed_cells(ctx: &AppContext, cells: Value) {
    let seed = |state: &Value| {
        let mut next = state.clone();
        next["profiles"] = json!([{ "id": "cx", "cli": "codex" }, { "id": "sh", "cli": "shell" }]);
        next["projects"] = json!([{
            "id": "p1", "name": "p1", "path": "C:/work/p1", "tabs": [{ "id": "t1", "cells": cells }], "archive": [],
        }]);
        Ok(next)
    };
    ctx.state.change(seed, None, false).unwrap();
}

#[tokio::test]
async fn a_stopped_cell_gives_its_conversation_to_a_thread() {
    let (ctx, router) = router_for(&[("MC_FEATURES", "agentMode=on")]);
    let session = |id: &str| json!({ "cli": "codex", "id": id, "confirmed": true });
    seed_cells(
        &ctx,
        json!([
            { "id": "c1", "profileId": "cx", "name": "Login", "dir": "C:/work/p1/app", "session": session("s1") },
            { "id": "c2", "profileId": "cx", "session": session("s1") },
            { "id": "c3", "profileId": "sh", "session": session("s3") },
            { "id": "c4", "profileId": "cx" },
        ]),
    );
    let adopt = async |cell: &str| router.invoke_json("chat:adoptCell", vec![json!(cell)]).await.unwrap();
    for cell in ["c3", "c4", "gone"] {
        assert_eq!(adopt(cell).await["code"], "refused", "{cell}");
    }
    ctx.cells.set_alive("c1", true);
    assert_eq!(adopt("c1").await["code"], "busy");
    ctx.cells.set_alive("c1", false);
    ctx.cells.set_alive("c2", true);
    assert_eq!(adopt("c1").await["code"], "ownedElsewhere");
    ctx.cells.set_alive("c2", false);

    let thread = adopt("c1").await["thread"].clone();
    let seen = ["providerSessionId", "cwd", "title", "projectId", "agentRef"].map(|key| thread[key].clone());
    assert_eq!(json!(seen), json!(["s1", "C:/work/p1/app", "Login", "p1", "builtin:codex"]));
    let state = ctx.state.get();
    let cells = &state["projects"][0]["tabs"][0]["cells"];
    assert_eq!((cells[0].get("session"), cells[1]["session"]["id"].as_str()), (None, Some("s1")));
    // The other cell of the conversation leads to the same thread.
    assert_eq!(adopt("c2").await["thread"]["id"], thread["id"]);

    let back = router.invoke_json("chat:openInTerminal", vec![thread["id"].clone()]).await.unwrap();
    let handoff = json!({ "cellCommand": "resume", "provider": "codex", "sessionId": "s1", "cwd": "C:/work/p1/app" });
    assert_eq!(back, json!({ "ok": true, "handoff": handoff }));
    assert_eq!(ctx.ownership.owner_of("s1"), None);
}

#[tokio::test]
async fn a_channel_is_saved_for_a_known_project_with_known_agents() {
    let (ctx, router) = router_for(&[("MC_FEATURES", "agentMode=on")]);
    seed_project(&ctx, "p1");
    let agents = ctx.data_dir.join("agents");
    std::fs::create_dir_all(&agents).unwrap();
    std::fs::write(agents.join("lead.md"), "---\nname: lead\ndescription: Leads\n---\nLead.\n").unwrap();
    let on_pi = "---\nname: small\ndescription: Works\nunimux:\n  provider: pi\n  displayName: Small one\n---\nWork.\n";
    std::fs::write(agents.join("small.md"), on_pi).unwrap();
    let save = async |project: &str, lead: &str, member: &str| {
        let channel =
            json!({ "id": "ch", "name": "Team", "projectId": project, "leadAgentRef": lead, "memberAgentRefs": [member] });
        router.invoke_json("chat:channels:save", vec![channel]).await.unwrap()
    };
    let codex = "builtin:codex";
    let language = crate::lifecycle::language(&ctx);
    let (gone, nonsense) = ([("name", "gone")], [("name", "nonsense")]);
    // Pi takes no MCP servers, so it has nothing to hand out tasks with. The names are those the window shows.
    let (pi, small) = ([("name", "Pi")], [("name", "Small one")]);
    for (project, lead, member, key, params) in [
        ("p2", "unimux:lead", codex, NO_PROJECT, &[][..]),
        ("p1", "unimux:gone", codex, NO_NAMED_AGENT, &gone[..]),
        ("p1", "unimux:lead", "user:gone", NO_NAMED_AGENT, &gone[..]),
        ("p1", "unimux:lead", "nonsense", NO_NAMED_AGENT, &nonsense[..]),
        ("p1", "", codex, INVALID_CHANNEL, &[][..]),
        ("p1", "builtin:pi", codex, CANNOT_LEAD, &pi[..]),
        ("p1", "unimux:small", codex, CANNOT_LEAD, &small[..]),
    ] {
        let refused = json!({ "ok": false, "code": "refused", "message": translate(&language, key, params) });
        assert_eq!(save(project, lead, member).await, refused, "{project} {lead} {member}");
    }
    assert_eq!(router.invoke_json("chat:channels:list", vec![]).await.unwrap(), json!([]));

    let saved = json!({
        "id": "ch", "name": "Team", "projectId": "p1", "leadAgentRef": "unimux:lead", "memberAgentRefs": [codex],
        "maxParallel": 2, "maxAutoAssignmentsPerRequest": 8,
    });
    assert_eq!(save("p1", "unimux:lead", codex).await, json!({ "ok": true, "channel": saved }));
    assert_eq!(router.invoke_json("chat:channels:list", vec![json!("p1")]).await.unwrap(), json!([saved]));
    assert_eq!(router.invoke_json("chat:channels:list", vec![json!("p2")]).await.unwrap(), json!([]));
    assert!(ctx.data_dir.join("chat").join("channels.json").is_file());
    for member in ["builtin:pi", "unimux:small"] {
        assert_eq!(save("p1", "unimux:lead", member).await["ok"], true, "{member}");
    }
    // The file of a member went: the channel can still be changed, and nobody else without one comes in.
    std::fs::remove_file(agents.join("small.md")).unwrap();
    assert_eq!(save("p1", codex, "unimux:small").await["ok"], true);
    assert_eq!(save("p1", codex, "unimux:gone").await["ok"], false);
    // The lead may be alone.
    assert_eq!(save("p1", codex, codex).await["channel"]["memberAgentRefs"], json!([]));
}

#[test]
fn the_window_gets_a_request_without_the_full_prompt() {
    let request = ConductorRequest {
        id: "r".into(),
        channel_id: "ch".into(),
        lead_thread_id: "t".into(),
        text: "look".into(),
        prompt: "look at everything".into(),
        pictures: Vec::new(),
        routed_to: vec!["unimux:a".into(), "unimux:b".into()],
        queued: vec!["unimux:b".into()],
        tasks: [("unimux:a".to_string(), "t1".to_string())].into(),
        assignments: 1,
        by_lead: true,
        created_at: 5,
        done: false,
        digest_sent: false,
        held: true,
    };
    let view = json!({
        "id": "r", "text": "look", "routedTo": ["unimux:a", "unimux:b"], "queued": ["unimux:b"], "tasks": { "unimux:a": "t1" },
        "byLead": true, "createdAt": 5, "done": false, "held": true,
    });
    assert_eq!(request_view(&request), view);
}

#[tokio::test(start_paused = true)]
async fn removing_a_channel_waits_for_its_agents_and_archives_its_threads() {
    let (ctx, router) = router_for(&[("MC_FEATURES", "agentMode=on")]);
    seed_project(&ctx, "p1");
    let factory = ScriptedFactory::new(AdapterCaps::all());
    let chat = ChatService::with_factory(Arc::new(FakeDeps::default()), ctx.data_dir.clone(), factory.clone());
    assert!(ctx.chat.set(chat).is_ok());
    let channel = json!({
        "id": "ch", "name": "Team", "projectId": "p1", "leadAgentRef": "builtin:claude", "memberAgentRefs": ["builtin:codex"],
    });
    assert_eq!(router.invoke_json("chat:channels:save", vec![channel]).await.unwrap()["ok"], true);
    let start = async |channel: Value| {
        let request = json!({ "projectId": "p1", "provider": "claude", "channelId": channel });
        router.invoke_json("chat:start", vec![request]).await.unwrap()["thread"]["id"].clone()
    };
    let (inside, outside) = (start(json!("ch")).await, start(Value::Null).await);
    // A turn that does not end.
    factory.push_turn(vec![ScriptStep::Hold]);
    let message = vec![inside.clone(), json!({ "text": "hi", "attachments": [] }), json!("queue")];
    router.invoke_json("chat:send", message).await.unwrap();
    tokio::time::sleep(Duration::from_millis(100)).await;

    let remove = async || router.invoke_json("chat:channels:remove", vec![json!("ch")]).await.unwrap();
    assert_eq!(remove().await["code"], "busy");
    assert_eq!(router.invoke_json("chat:channels:list", vec![]).await.unwrap().as_array().unwrap().len(), 1);
    router.invoke_json("chat:close", vec![inside]).await.unwrap();
    assert_eq!(remove().await, json!({ "ok": true }));
    assert_eq!(router.invoke_json("chat:channels:list", vec![]).await.unwrap(), json!([]));
    let left = router.invoke_json("chat:list", vec![]).await.unwrap();
    assert_eq!(left.as_array().unwrap().iter().map(|t| &t["id"]).collect::<Vec<_>>(), [&outside]);
}

#[tokio::test]
async fn a_saved_channel_lets_go_of_the_waiting_member_it_no_longer_has() {
    use crate::orchestration::conductor::Conductor;
    use unimux_chat::RequestStore;

    let (ctx, router) = router_for(&[("MC_FEATURES", "agentMode=on")]);
    seed_project(&ctx, "p1");
    let waiting = ConductorRequest {
        id: "r".into(),
        channel_id: "ch".into(),
        lead_thread_id: "t".into(),
        routed_to: vec!["builtin:codex".into()],
        queued: vec!["builtin:codex".into()],
        ..Default::default()
    };
    RequestStore::open(ChatDirs::in_data_dir(&ctx.data_dir).conductor_json()).0.save(&[waiting]).unwrap();
    let chat =
        ChatService::with_factory(Arc::new(FakeDeps::default()), ctx.data_dir.clone(), ScriptedFactory::new(AdapterCaps::all()));
    assert!(ctx.chat.set(chat.clone()).is_ok());
    let conductor = Conductor::install(&ctx, &chat);
    let channel = json!({
        "id": "ch", "name": "Team", "projectId": "p1", "leadAgentRef": "builtin:claude", "memberAgentRefs": ["builtin:gemini"],
    });
    assert_eq!(router.invoke_json("chat:channels:save", vec![channel]).await.unwrap()["ok"], true);
    let settled = async {
        while !conductor.requests("ch")[0].done {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    };
    tokio::time::timeout(Duration::from_secs(10), settled).await.unwrap();
    assert!(conductor.requests("ch")[0].queued.is_empty() && chat.list(&ThreadFilter::default()).is_empty());
}

/// Its worktree went with the archiving: without a new one a member would change the files of the project itself.
#[tokio::test]
async fn a_member_brought_back_from_the_archive_works_in_a_worktree_again() {
    let (ctx, router) = router_for(&[("MC_FEATURES", "agentMode=on")]);
    let root = tempfile::tempdir().unwrap();
    git(root.path(), &["init", "-q", "."]);
    commit(root.path());
    let seed = |state: &Value| {
        let mut next = state.clone();
        next["projects"] = json!([{ "id": "p1", "name": "p1", "path": root.path(), "tabs": [], "archive": [] }]);
        Ok(next)
    };
    ctx.state.change(seed, None, false).unwrap();
    let chat =
        ChatService::with_factory(Arc::new(FakeDeps::default()), ctx.data_dir.clone(), ScriptedFactory::new(AdapterCaps::all()));
    assert!(ctx.chat.set(chat.clone()).is_ok());
    for (automation, worktree) in [(json!({ "kind": "conductor", "channelId": "ch" }), true), (Value::Null, false)] {
        let mut request: unimux_chat::StartThreadRequest =
            serde_json::from_value(json!({ "projectId": "p1", "provider": "claude", "worktree": worktree })).unwrap();
        request.automation = serde_json::from_value(automation).unwrap();
        let id = json!(chat.start(request).await.unwrap().id);
        let find =
            || chat.list(&ThreadFilter { include_archived: true, ..Default::default() }).into_iter().find(|t| json!(t.id) == id);
        for archived in [true, false] {
            let answer = router.invoke_json("chat:archive", vec![id.clone(), json!(archived)]).await.unwrap();
            assert_eq!(answer, json!({ "ok": true }));
            let thread = find().unwrap();
            assert_eq!((thread.archived, thread.worktree.is_some()), (archived, worktree && !archived));
        }
    }
}

#[tokio::test]
async fn the_queue_of_the_window_waits_after_its_stop_and_while_a_message_is_edited() {
    let (ctx, router) = router_for(&[("MC_FEATURES", "agentMode=on")]);
    let factory = ScriptedFactory::new(AdapterCaps::all());
    let chat = ChatService::with_factory(Arc::new(FakeDeps::default()), ctx.data_dir.clone(), factory.clone());
    assert!(ctx.chat.set(chat.clone()).is_ok());
    let id = chat.start(serde_json::from_value(json!({ "projectId": "p1", "provider": "claude" })).unwrap()).await.unwrap().id;
    let call = async |channel: &str, args: Vec<Value>| {
        let args = [vec![json!(id)], args].concat();
        assert_eq!(router.invoke_json(channel, args).await.unwrap(), json!({ "ok": true }), "{channel}");
        tokio::time::sleep(Duration::from_millis(100)).await;
    };
    let turns = async || {
        let events = chat.read(&id, None).await.unwrap().events;
        events.iter().filter(|e| matches!(e.event, ThreadEvent::TurnStarted { .. })).count()
    };
    let input = |text: &str| json!({ "text": text, "attachments": [] });
    factory.push_turn(vec![ScriptStep::Hold]);
    call("chat:send", vec![input("one"), json!("queue")]).await;
    call("chat:send", vec![input("two"), json!("queue")]).await;
    call("chat:interrupt", vec![]).await;
    assert_eq!(turns().await, 1);
    // A click on the button of another turn does nothing; that of the last one goes on, and the queue still waits.
    call("chat:goOn", vec![json!(format!("{id}:7")), input("continue")]).await;
    assert_eq!(turns().await, 1);
    call("chat:goOn", vec![json!(format!("{id}:1")), input("continue")]).await;
    assert_eq!(turns().await, 2);
    factory.push_turn(vec![ScriptStep::Hold]);
    call("chat:send", vec![input("three"), json!("queue")]).await;
    call("chat:send", vec![input("four"), json!("queue")]).await;
    let of_queue = |e: PersistedEvent| if let ThreadEvent::QueueChanged { items } = e.event { Some(items) } else { None };
    let queue = chat.read(&id, None).await.unwrap().events.into_iter().rev().find_map(of_queue).unwrap();
    assert_eq!(queue.iter().map(|m| m.text.as_str()).collect::<Vec<_>>(), ["two", "four"]);
    call("chat:queue:hold", vec![json!(queue[1].id)]).await;
    factory.release_hold(TurnStatus::Completed);
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert_eq!(turns().await, 3);
    call("chat:queue:hold", vec![Value::Null]).await;
    assert_eq!(turns().await, 4);
}

#[tokio::test]
async fn a_message_in_an_archived_thread_brings_it_back() {
    let (ctx, router) = router_for(&[("MC_FEATURES", "agentMode=on")]);
    let root = tempfile::tempdir().unwrap();
    git(root.path(), &["init", "-q", "."]);
    commit(root.path());
    let seed = |state: &Value| {
        let mut next = state.clone();
        next["projects"] = json!([{ "id": "p1", "name": "p1", "path": root.path(), "tabs": [], "archive": [] }]);
        Ok(next)
    };
    ctx.state.change(seed, None, false).unwrap();
    let factory = ScriptedFactory::new(AdapterCaps::all());
    let chat = ChatService::with_factory(Arc::new(FakeDeps::default()), ctx.data_dir.clone(), factory.clone());
    assert!(ctx.chat.set(chat.clone()).is_ok());
    let member = json!({ "kind": "conductor", "channelId": "ch" });
    let queued = json!([{ "id": "m", "text": "later", "attachments": [], "createdAt": 1 }]);
    for (automation, worktree) in [(member, true), (Value::Null, false)] {
        let mut request: unimux_chat::StartThreadRequest =
            serde_json::from_value(json!({ "projectId": "p1", "provider": "claude", "worktree": worktree })).unwrap();
        request.automation = serde_json::from_value(automation).unwrap();
        let id = chat.start(request).await.unwrap().id;
        for (channel, args) in [
            ("chat:send", vec![json!(id), json!({ "text": "go on", "attachments": [] }), json!("queue")]),
            ("chat:sendQueued", vec![json!(id), json!("m")]),
            ("chat:goOn", vec![json!(id), Value::Null, json!({ "text": "continue", "attachments": [] })]),
        ] {
            chat.archive(&id, true).await.unwrap();
            let mut args = args;
            if channel == "chat:goOn" {
                let turn = |e: PersistedEvent| {
                    if let ThreadEvent::TurnStarted { turn_id, .. } = e.event { Some(turn_id) } else { None }
                };
                args[1] = json!(chat.read(&id, None).await.unwrap().events.into_iter().rev().find_map(turn).unwrap());
            }
            if channel == "chat:sendQueued" {
                chat.set_queue(&id, serde_json::from_value(queued.clone()).unwrap()).await.unwrap();
            }
            assert_eq!(router.invoke_json(channel, args).await.unwrap(), json!({ "ok": true }), "{channel}");
            let thread = chat.thread(&id).unwrap();
            // As from the archive itself: a member works in a worktree again, not in the folder of the project.
            assert_eq!((thread.archived, thread.worktree.is_some()), (false, worktree), "{channel}");
        }
    }
    // One that cannot come back does not start, and the window hears why.
    let agent = || serde_json::from_value(json!({ "projectId": "p1", "provider": "claude" })).unwrap();
    let old = chat.start(agent()).await.unwrap().id;
    chat.archive(&old, true).await.unwrap();
    while chat.start(agent()).await.is_ok() {}
    let calls = factory.calls().len();
    let message = json!({ "text": "x", "attachments": [] });
    let refused = router.invoke_json("chat:send", vec![json!(old), message, json!("queue")]).await.unwrap();
    assert_eq!((&refused["ok"], &refused["code"]), (&json!(false), &json!("capReached")));
    assert!(chat.thread(&old).unwrap().archived && factory.calls().len() == calls);
}

/// The page's end of the port.
#[derive(Default)]
struct Page(Mutex<Vec<Value>>);

impl PortSink for Page {
    fn post_json(&self, message: &Value) -> bool {
        self.0.lock().push(message.clone());
        true
    }
    fn post_bytes(&self, _: &[u8]) -> bool {
        false
    }
}

impl Page {
    /// The types of the events received for `thread`.
    fn event_types(&self, thread: &str) -> Vec<String> {
        let batches = self.0.lock();
        let threads = batches.iter().flat_map(|b| b["threads"].as_array().unwrap());
        let events = threads.filter(|t| t["threadId"] == thread).flat_map(|t| t["events"].as_array().unwrap());
        events.map(|e| e["type"].as_str().unwrap().to_string()).collect()
    }
}

/// Until its first word nothing is archived by itself, and that word is no reason to make the service.
#[tokio::test(start_paused = true)]
async fn the_drafts_of_a_window_wait_for_the_service() {
    let (ctx, router) = router_for(&[("MC_FEATURES", "agentMode=on")]);
    let dirs = ChatDirs::in_data_dir(&ctx.data_dir);
    std::fs::create_dir_all(&dirs.root).unwrap();
    let thread = |id: &str| {
        json!({ "id": id, "agentRef": "builtin:claude", "projectId": "p", "cwd": "/p", "title": id, "titleSource": "user",
            "provider": "claude", "model": null, "permission": "ask", "status": "idle", "createdAt": 1, "updatedAt": 1,
            "archived": false, "unread": 1, "needsYou": false })
    };
    let threads = ["draft", "old", "late"].map(thread);
    std::fs::write(dirs.threads_json(), json!({ "version": 1, "threads": threads }).to_string()).unwrap();
    assert_eq!(router.invoke_json("chat:draftThreads", vec![json!(["draft"])]).await.unwrap(), json!({ "ok": true }));
    assert!(chat_if_running(&ctx).is_none());

    let deps = FakeDeps::default().with_settings(|s| s.archive_after_days = 14);
    let factory = ScriptedFactory::new(AdapterCaps::all());
    let chat = ChatService::with_factory(Arc::new(deps), ctx.data_dir.clone(), factory);
    chat.mark_read(&[ThreadId("draft".into()), ThreadId("old".into())]);
    connect(&ctx, &chat);
    assert!(ctx.chat.set(chat.clone()).is_ok());
    let open = || {
        let mut ids: Vec<_> = chat.list(&ThreadFilter::default()).into_iter().map(|t| t.id.0).collect();
        ids.sort();
        ids
    };
    assert_eq!(open(), ["draft", "late"], "the unread one waits for the user");
    // With the service the word goes straight to it.
    assert_eq!(router.invoke_json("chat:markRead", vec![json!(["late", "gone"])]).await.unwrap(), json!({ "ok": true }));
    assert_eq!(chat.thread(&ThreadId("late".into())).unwrap().unread, 0);
    assert_eq!(router.invoke_json("chat:draftThreads", vec![json!([])]).await.unwrap(), json!({ "ok": true }));
    assert!(router.invoke_json("chat:draftThreads", vec![json!("draft")]).await.is_err());
}

/// The window is asked only once: on Windows it says no while the keyboard is in its page, so at every click on a chat.
#[tokio::test(start_paused = true)]
async fn a_click_on_a_chat_does_not_take_the_focus_from_its_window() {
    let dir = tempfile::tempdir().unwrap();
    let factory = ScriptedFactory::new(AdapterCaps::all());
    let chat = ChatService::with_factory(Arc::new(FakeDeps::default()), dir.path().to_path_buf(), factory);
    let port = Arc::new(ChatPort::default());
    let heard = std::cell::RefCell::new(Vec::new());
    let shows = |id: &str, has_focus: bool| {
        chat.set_visible("main", Some(ThreadId(id.into())));
        port.follow_focus(&chat, "main", || has_focus, |f| heard.borrow_mut().push(f));
    };
    let watched = || chat.watched().into_iter().map(|t| t.0).collect::<Vec<_>>();
    shows("a", true);
    assert_eq!(watched(), ["a"]);
    shows("b", false);
    assert_eq!((watched(), heard.borrow().len()), (vec!["b".to_string()], 1));
    let tell = |event| heard.borrow().last().unwrap()(&event);
    tell(WindowEvent::Focused(false));
    assert!(watched().is_empty());
    tell(WindowEvent::Focused(true));
    assert_eq!(watched(), ["b"]);
    tell(WindowEvent::Destroyed);
    assert!(watched().is_empty());
    // Another window with the name of the one that is gone.
    shows("a", true);
    assert_eq!((watched(), heard.borrow().len()), (vec!["a".to_string()], 2));
}

#[tokio::test(start_paused = true)]
async fn the_chat_port_waits_for_the_service_and_streams_to_every_window() {
    let (ctx, router) = router_for(&[("MC_FEATURES", "agentMode=on")]);
    let (main, early, late) = (Arc::new(Page::default()), Arc::new(Page::default()), Arc::new(Page::default()));
    ctx.ports.attach("chat", "main", main.clone()).unwrap();
    ctx.ports.attach("chat", "detached-1", early.clone()).unwrap();
    assert!(chat_if_running(&ctx).is_none(), "an attach does not make the service");

    let factory = ScriptedFactory::new(AdapterCaps::all());
    let chat = ChatService::with_factory(Arc::new(FakeDeps::default()), ctx.data_dir.clone(), factory.clone());
    connect(&ctx, &chat);
    assert!(ctx.chat.set(chat).is_ok());
    ctx.ports.attach("chat", "detached-2", late.clone()).unwrap();
    let settle = || tokio::time::sleep(Duration::from_millis(100));

    let r = router.invoke_json("chat:start", vec![json!({ "projectId": "p1", "provider": "claude" })]).await.unwrap();
    let id = r["thread"]["id"].as_str().unwrap().to_string();
    router.0.run_send(call("chat:visible", vec![json!(id)])).await;
    let turn = |text: &str| {
        vec![
            ScriptStep::Emit(text_delta_local("a", text)),
            ScriptStep::Emit(agent_message_local("a", text)),
            ScriptStep::EndTurn(TurnStatus::Completed),
        ]
    };
    let message = |text: &str| vec![json!(id), json!({ "text": text, "attachments": [] }), json!("queue")];
    factory.push_turn(turn("one"));
    assert_eq!(router.invoke_json("chat:send", message("hi")).await.unwrap(), json!({ "ok": true }));
    settle().await;
    for (page, streams) in [(&main, true), (&early, false), (&late, false)] {
        let types = page.event_types(&id);
        assert!(types.contains(&"itemCompleted".to_string()), "{types:?}");
        assert_eq!(types.contains(&"textDelta".to_string()), streams, "the text goes to the window that shows the thread");
    }

    ctx.ports.detach_window("detached-1");
    let before = early.0.lock().len();
    factory.push_turn(turn("two"));
    router.invoke_json("chat:send", message("again")).await.unwrap();
    settle().await;
    assert_eq!(early.0.lock().len(), before, "a closed window gets nothing more");
    assert_eq!(late.event_types(&id).iter().filter(|t| *t == "turnEnded").count(), 2);
}

#[tokio::test(start_paused = true)]
async fn thread_changes_are_merged_into_one_event_per_100_ms() {
    let chat = ChatService::new(Arc::new(FakeDeps::default()), tempfile::tempdir().unwrap().path().to_path_buf());
    let request =
        |title: &str| serde_json::from_value(json!({ "projectId": "p1", "provider": "claude", "title": title })).unwrap();
    let (mut a, b) = (chat.start(request("a")).await.unwrap(), chat.start(request("b")).await.unwrap());
    let seen = Arc::new(Mutex::new(Vec::<Value>::new()));
    let count = || seen.lock().len();
    let sink = seen.clone();
    let feed = ThreadsFeed::new(move |change| sink.lock().push(change));
    let summary = |i: usize| {
        let change = seen.lock()[i].clone();
        let titles: Vec<Value> = change["upserts"].as_array().unwrap().iter().map(|t| t["title"].clone()).collect();
        (json!(titles), change["removed"].clone())
    };

    feed.changed(std::slice::from_ref(&a), &[]);
    tokio::time::sleep(Duration::from_millis(1)).await;
    assert_eq!((count(), summary(0)), (1, (json!(["a"]), json!([]))), "the first change leaves at once");
    a.title = "a2".into();
    feed.changed(&[a.clone(), b.clone()], &[]);
    a.title = "a3".into();
    feed.changed(std::slice::from_ref(&a), std::slice::from_ref(&b.id.0));
    tokio::time::sleep(Duration::from_millis(90)).await;
    assert_eq!(count(), 1);
    tokio::time::sleep(Duration::from_millis(20)).await;
    assert_eq!((count(), summary(1)), (2, (json!(["a3"]), json!([b.id.0]))));
    // Nothing waits: the task ends, and the next change starts a new one.
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert!(!feed.pending.lock().running);
    feed.changed(std::slice::from_ref(&b), &[]);
    tokio::time::sleep(Duration::from_millis(1)).await;
    assert_eq!(summary(2), (json!(["b"]), json!([])));
}
