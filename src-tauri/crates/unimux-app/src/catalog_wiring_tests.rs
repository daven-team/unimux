use std::path::{Path, PathBuf};

use serde_json::{Value, json};
use unimux_agents::cli::status::CliStatus;
use unimux_chat::PermissionLevel;
use unimux_core::dev_overrides::DevOverrides;
use unimux_ipc::{Call, Caller, Contract, Reply, Router, RouterBuilder};

use super::*;
use crate::chat_wiring::tests::{TestContext, test_context_with};

/// Two projects, an MCP server and Claude and Codex turned on, whatever this computer has installed.
fn context(settings: Value) -> TestContext {
    let mut all = json!({
        "providers": { "claude": { "enabled": true, "defaultModel": "opus", "defaultEffort": "high" }, "codex": { "enabled": true }, "gemini": { "enabled": false } },
        "mcpServers": [{ "id": "s1", "name": "github", "transport": "stdio", "command": "npx", "enabled": true, "scope": {} }],
    });
    all.as_object_mut().unwrap().extend(settings.as_object().unwrap().clone());
    let ctx = test_context_with(DevOverrides::default(), json!({ "version": 1, "projects": [], "settings": all }));
    let root = ctx.data_dir.join("zażółć gęślą");
    std::fs::create_dir_all(&root).unwrap();
    let projects = json!([{ "id": "p1", "name": "p1", "path": root, "tabs": [], "archive": [] }, { "id": "p2", "name": "remote", "path": "", "tabs": [] }]);
    set(&ctx, "projects", projects);
    ctx
}

fn set(ctx: &TestContext, key: &str, value: Value) {
    let seed = |state: &Value| {
        let mut next = state.clone();
        next[key] = value.clone();
        Ok(next)
    };
    ctx.state.change(seed, None, false).unwrap();
}

fn router(ctx: &TestContext) -> Router {
    let mut builder = RouterBuilder::new(Contract::embedded());
    crate::commands::catalog::register(&mut builder, ctx);
    assert!(builder.errors().is_empty(), "{:?}", builder.errors());
    builder.build(ctx.guard.clone())
}

async fn invoke(router: &Router, channel: &str, args: Vec<Value>) -> Value {
    let caller = Caller::new("main", "http://tauri.localhost/index.html");
    match router.invoke(Call::new(channel, caller, args)).await.unwrap() {
        Reply::Json(v) => v,
        other => panic!("{channel} answered {other:?}"),
    }
}

fn definition(name: &str) -> Value {
    json!({ "name": name, "description": "Reviews diffs.", "instructions": "You review changes.\n" })
}

#[test]
fn user_claude_dir_honours_claude_config_dir() {
    let env = |value: &str| [("CLAUDE_CONFIG_DIR".to_string(), value.to_string())];
    assert_eq!(user_claude_dir(&env(" D:/c "), Path::new("H")), PathBuf::from("D:/c"));
    assert_eq!(user_claude_dir(&env(""), Path::new("H")), Path::new("H").join(".claude"));
    assert_eq!(user_claude_dir(&[], Path::new("H")), Path::new("H").join(".claude"));
}

#[tokio::test]
async fn catalog_save_read_conflict_over_ipc() {
    let ctx = context(json!({}));
    let r = router(&ctx);
    let saved = invoke(&r, "catalog:save", vec![json!("unimux:r"), definition("r"), Value::Null]).await;
    assert_eq!((&saved["ok"], &saved["entry"]["agentRef"]), (&json!(true), &json!("unimux:r")));
    assert!(ctx.data_dir.join("agents/r.md").is_file());
    let read = invoke(&r, "catalog:read", vec![json!("unimux:r")]).await;
    assert_eq!(read, saved);

    let conflict = invoke(&r, "catalog:save", vec![json!("unimux:r"), definition("r"), json!("old")]).await;
    assert_eq!(conflict, json!({ "ok": false, "code": "conflict" }));
    let exists = invoke(&r, "catalog:save", vec![json!("unimux:r"), definition("r"), Value::Null]).await;
    assert_eq!(exists["code"], "exists");
    let invalid = invoke(&r, "catalog:save", vec![json!("unimux:q"), definition("r"), Value::Null]).await;
    assert_eq!((&invalid["code"], &invalid["problems"][0]["code"]), (&json!("invalid"), &json!("nameMismatch")));

    let copy = invoke(&r, "catalog:duplicate", vec![json!("unimux:r"), json!("r2"), json!("project"), json!("p1")]).await;
    assert_eq!((&copy["entry"]["agentRef"], &copy["entry"]["readByClaude"]), (&json!("project:p1:r2"), &json!(true)));
    let refs = |list: Value| -> Vec<String> {
        list.as_array().unwrap().iter().map(|e| e["agentRef"].as_str().unwrap().to_string()).collect()
    };
    let list = invoke(&r, "catalog:list", vec![json!("p1")]).await;
    assert_eq!(refs(list), ["builtin:claude", "builtin:codex", "unimux:r", "project:p1:r2"]);

    ctx.desk.store.set(&json!({ "dock": { "pins": ["unimux:r"] } })).unwrap();
    let gone = invoke(&r, "catalog:remove", vec![json!("unimux:r"), saved["entry"]["hash"].clone()]).await;
    assert_eq!(ctx.desk.store.behaviour().dock.pins, Some(vec![]), "its pin on the dock goes with it");
    assert_eq!(gone, json!({ "ok": true }));
    assert_eq!(invoke(&r, "catalog:read", vec![json!("unimux:r")]).await, json!({ "ok": false, "code": "notFound" }));
    let builtin = invoke(&r, "catalog:remove", vec![json!("builtin:claude"), json!("builtin")]).await;
    assert_eq!(builtin["code"], "readOnly");
}

#[tokio::test]
async fn agent_spec_comes_from_the_catalog() {
    let ctx = context(json!({ "agentMode": { "defaultPermission": "auto" } }));
    let r = router(&ctx);
    let mut reviewer = definition("reviewer");
    reviewer["model"] = json!("sonnet");
    reviewer["unimux"] = json!({ "provider": "claude", "permission": "ask", "subagents": ["helper"], "mcpServers": ["github"], "strictMcp": true });
    invoke(&r, "catalog:save", vec![json!("unimux:helper"), definition("helper"), Value::Null]).await;
    let saved = invoke(&r, "catalog:save", vec![json!("unimux:reviewer"), reviewer, Value::Null]).await;
    assert_eq!(saved["entry"]["problems"], json!([]), "the provider, the server and the subagent are known");

    let spec = launch_spec(&ctx, "unimux:reviewer", "p1").unwrap();
    assert_eq!((spec.provider.as_str(), spec.model.as_deref()), ("claude", Some("sonnet")));
    assert_eq!(spec.effort, None, "the default effort is of the default model");
    assert_eq!((spec.permission, spec.strict_mcp), (PermissionLevel::Ask, true));
    assert_eq!((spec.instructions.as_str(), &spec.mcp_servers), ("You review changes.\n", &vec!["github".to_string()]));
    assert_eq!(
        spec.agents_json,
        Some(json!({ "helper": { "description": "Reviews diffs.", "prompt": "You review changes.\n" } }))
    );
    let answer = invoke(&r, "catalog:launchSpec", vec![json!("unimux:reviewer"), json!("p1")]).await;
    assert_eq!(answer, json!({ "ok": true, "spec": spec }));

    let builtin = launch_spec(&ctx, "builtin:codex", "p1").unwrap();
    assert_eq!((builtin.provider.as_str(), builtin.instructions.as_str(), builtin.model), ("codex", "", None));
    assert_eq!((builtin.permission, builtin.strict_mcp, builtin.agents_json), (PermissionLevel::Auto, false, None));
    let claude = launch_spec(&ctx, "builtin:claude", "p1").unwrap();
    assert_eq!((claude.model.as_deref(), claude.effort.as_deref()), (Some("opus"), Some("high")));
    assert!(launch_spec(&ctx, "builtin:gemini", "p1").is_none(), "turned off");
    assert!(launch_spec(&ctx, "user:nobody", "p1").is_none());
}

#[tokio::test]
async fn an_agent_starts_with_the_skills_of_the_project_it_runs_in() {
    let ctx = context(json!({}));
    let r = router(&ctx);
    let mut agent = definition("shipper");
    agent["unimux"] = json!({ "skills": ["deploy", "lint"] });
    invoke(&r, "catalog:save", vec![json!("unimux:shipper"), agent, Value::Null]).await;
    invoke(&r, "skills:save", vec![json!("project:p1:deploy"), skill("deploy", "one"), Value::Null]).await;
    let block = |project: &str| launch_spec(&ctx, "unimux:shipper", project).unwrap().skills_block;
    assert!(block("p1").unwrap().contains("\n- deploy: Deploys."));
    assert_eq!(block("p2"), None);
    let answer = invoke(&r, "catalog:launchSpec", vec![json!("unimux:shipper"), json!("p1")]).await;
    assert_eq!(answer["spec"]["skillsBlock"], json!(block("p1")));
    assert_eq!(answer["spec"]["instructions"], "You review changes.\n");
}

#[tokio::test]
async fn what_is_deleted_goes_to_the_bin_or_stays() {
    let ctx = context(json!({}));
    let r = router(&ctx);
    let agent = invoke(&r, "catalog:save", vec![json!("unimux:r"), definition("r"), Value::Null]).await;
    let made = invoke(&r, "skills:save", vec![json!("project:p1:deploy"), skill("deploy", "one"), Value::Null]).await;
    let (file, folder) = (ctx.data_dir.join("agents/r.md"), ctx.data_dir.join("zażółć gęślą/.claude/skills/deploy"));
    let agent = vec![json!("unimux:r"), agent["entry"]["hash"].clone()];
    let made = vec![json!("project:p1:deploy"), made["entry"]["hash"].clone()];
    let for_good = |args: &[Value]| [args, &[json!(true)]].concat();

    // A file where the folder of the bin should be: the bin takes nothing.
    let bin = ctx.data_dir.join("trash");
    std::fs::write(&bin, "").unwrap();
    for (channel, args) in [("catalog:remove", &agent), ("skills:remove", &made)] {
        assert_eq!(invoke(&r, channel, args.clone()).await, json!({ "ok": false, "code": "noBin" }));
    }
    assert!(file.is_file() && folder.join("SKILL.md").is_file());
    std::fs::remove_file(&bin).unwrap();
    assert_eq!(invoke(&r, "catalog:remove", agent).await, json!({ "ok": true }));
    assert_eq!(invoke(&r, "skills:remove", for_good(&made)).await, json!({ "ok": true }));
    assert!(!file.exists() && !folder.exists());
    let kept: Vec<_> = std::fs::read_dir(&bin).unwrap().flatten().collect();
    assert_eq!(kept.len(), 1, "the skill was deleted for good");
    assert!(read(kept[0].path()).contains("You review changes."));
}

#[tokio::test]
async fn an_agent_of_an_unknown_provider_does_not_start() {
    let ctx = context(json!({}));
    let r = router(&ctx);
    let mut agent = definition("lost");
    agent["unimux"] = json!({ "provider": "custom-gone" });
    let saved = invoke(&r, "catalog:save", vec![json!("unimux:lost"), agent, Value::Null]).await;
    assert_eq!(saved["entry"]["problems"][0]["code"], "unknownProvider");
    let answer = invoke(&r, "catalog:launchSpec", vec![json!("unimux:lost"), json!("p1")]).await;
    assert_eq!((&answer["code"], &answer["problems"][0]["code"]), (&json!("invalid"), &json!("unknownProvider")));
}

#[tokio::test]
async fn the_catalog_follows_the_settings() {
    let ctx = context(json!({}));
    let agents = |ctx: &TestContext| {
        let list = ensure_catalog(ctx).list_agents(None);
        list.into_iter().map(|e| e.agent_ref).collect::<Vec<_>>()
    };
    assert_eq!(agents(&ctx), ["builtin:claude", "builtin:codex"]);
    set(&ctx, "settings", json!({ "providers": { "claude": { "enabled": true }, "codex": { "enabled": false } } }));
    assert_eq!(agents(&ctx), ["builtin:claude"]);
    assert!(Arc::ptr_eq(&ensure_catalog(&ctx), ctx.catalog.get().unwrap()));
}

fn skill(name: &str, body: &str) -> Value {
    json!(format!("---\nname: {name}\ndescription: Deploys.\n---\n{body}\n"))
}

fn read(path: impl AsRef<Path>) -> String {
    std::fs::read_to_string(path.as_ref()).unwrap_or_default()
}

#[tokio::test]
async fn skills_channels_round_trip() {
    let ctx = context(json!({}));
    let r = router(&ctx);
    let root = ctx.data_dir.join("zażółć gęślą");
    let folder = root.join(".claude/skills/deploy");
    let saved = invoke(&r, "skills:save", vec![json!("project:p1:deploy"), skill("deploy", "one"), Value::Null]).await;
    assert_eq!(
        (&saved["ok"], &saved["entry"]["name"], &saved["entry"]["enabled"]),
        (&json!(true), &json!("deploy"), &json!(true))
    );
    assert!(folder.join("SKILL.md").is_file());
    let list = invoke(&r, "skills:list", vec![json!("p1")]).await;
    assert_eq!(list, json!([saved["entry"]]), "the answer of a save is what the list says, copies included");
    assert_eq!(invoke(&r, "skills:list", vec![Value::Null]).await, json!([]));
    let read_back = invoke(&r, "skills:read", vec![json!("project:p1:deploy")]).await;
    assert_eq!((&read_back["entry"], &read_back["text"]), (&saved["entry"], &skill("deploy", "one")));
    let conflict = invoke(&r, "skills:save", vec![json!("project:p1:deploy"), skill("deploy", "two"), json!("old")]).await;
    assert_eq!(conflict, json!({ "ok": false, "code": "conflict" }));

    let set = |on: bool| vec![json!("project:p1:deploy"), json!(on)];
    assert_eq!(invoke(&r, "skills:setEnabled", set(false)).await, json!({ "ok": true }));
    assert!(root.join(".claude/.unimux-disabled-skills/deploy/SKILL.md").is_file() && !folder.exists());
    assert_eq!(invoke(&r, "skills:list", vec![json!("p1")]).await[0]["enabled"], false);
    assert_eq!(invoke(&r, "skills:setEnabled", set(true)).await, json!({ "ok": true }));
    assert!(folder.join("SKILL.md").is_file());

    let more = invoke(&r, "skills:extend", vec![json!("project:p1:deploy"), json!("deploy-eu")]).await;
    assert_eq!(more["entry"]["skillRef"], "project:p1:deploy-eu");
    let user = invoke(&r, "skills:save", vec![json!("user:lint"), skill("lint", "x"), Value::Null]).await;
    assert_eq!(user["ok"], true);
    let own = invoke(&r, "skills:override", vec![json!("user:lint"), json!("p1")]).await;
    assert_eq!((&own["ok"], &own["entry"]["scope"], &own["entry"]["projectId"]), (&json!(true), &json!("project"), &json!("p1")));

    let gone = invoke(&r, "skills:remove", vec![json!("project:p1:deploy"), saved["entry"]["hash"].clone()]).await;
    assert_eq!(gone, json!({ "ok": true }));
    assert!(!folder.exists());
}

#[tokio::test]
async fn mirror_sync_runs_after_save() {
    let ctx = context(json!({}));
    let r = router(&ctx);
    let copy = ctx.data_dir.join("zażółć gęślą/.agents/skills/deploy/SKILL.md");
    let saved = invoke(&r, "skills:save", vec![json!("project:p1:deploy"), skill("deploy", "one"), Value::Null]).await;
    assert_eq!(json!(read(&copy)), skill("deploy", "one"));
    assert_eq!(saved["entry"]["readBy"], json!(["claude", "codex"]));
    assert_eq!(saved["entry"]["mirrors"][0]["status"], "inSync");

    std::fs::write(&copy, "edited here").unwrap();
    let again =
        invoke(&r, "skills:save", vec![json!("project:p1:deploy"), skill("deploy", "two"), saved["entry"]["hash"].clone()]).await;
    assert_eq!((&again["entry"]["mirrors"][0]["status"], read(&copy)), (&json!("modifiedLocally"), "edited here".to_string()));
    let choose = |choice: &str| vec![json!("project:p1:deploy"), json!("codex"), json!(choice)];
    assert_eq!(invoke(&r, "skills:mirror", choose("keep")).await, json!({ "ok": true }));
    assert_eq!(invoke(&r, "skills:list", vec![json!("p1")]).await[0]["mirrors"][0]["status"], "kept");
    assert_eq!(invoke(&r, "skills:mirror", choose("overwrite")).await, json!({ "ok": true }));
    assert_eq!(json!(read(&copy)), skill("deploy", "two"));
    let caller = Caller::new("main", "http://tauri.localhost/index.html");
    assert!(r.invoke(Call::new("skills:mirror", caller, choose("other"))).await.is_err());

    invoke(&r, "skills:setEnabled", vec![json!("project:p1:deploy"), json!(false)]).await;
    assert!(!copy.exists(), "a disabled skill has no copy");
}

#[tokio::test]
async fn skill_copies_follow_the_enabled_providers() {
    let ctx = context(json!({ "providers": { "claude": { "enabled": true }, "codex": { "enabled": false } } }));
    let _router = router(&ctx);
    let folder = ctx.data_dir.join("zażółć gęślą/.claude/skills/deploy");
    std::fs::create_dir_all(&folder).unwrap();
    std::fs::write(folder.join("SKILL.md"), skill("deploy", "one").as_str().unwrap()).unwrap();
    let copy = ctx.data_dir.join("zażółć gęślą/.agents/skills/deploy/SKILL.md");
    assert_eq!(refresh(&ctx).list_skills(Some("p1"))[0].read_by, ["claude"]);
    assert!(!lock_file(&ctx).exists(), "nobody needs a copy");

    // A change that leaves the providers as they are copies nothing either.
    set(
        &ctx,
        "settings",
        json!({ "providers": { "claude": { "enabled": true, "defaultModel": "opus" }, "codex": { "enabled": false } } }),
    );
    set(&ctx, "settings", json!({ "providers": { "claude": { "enabled": true }, "codex": { "enabled": true } } }));
    for _ in 0..200 {
        if copy.is_file() && lock_file(&ctx).is_file() {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(25)).await;
    }
    assert_eq!(json!(read(&copy)), skill("deploy", "one"));
}

/// A skill on the disk that has no copy yet, and where its copy for Codex goes.
fn skill_without_copy(ctx: &TestContext) -> PathBuf {
    let folder = ctx.data_dir.join("zażółć gęślą/.claude/skills/deploy");
    std::fs::create_dir_all(&folder).unwrap();
    std::fs::write(folder.join("SKILL.md"), skill("deploy", "one").as_str().unwrap()).unwrap();
    ctx.data_dir.join("zażółć gęślą/.agents/skills/deploy/SKILL.md")
}

async fn until_there(ctx: &TestContext, copy: &Path) {
    for _ in 0..200 {
        if copy.is_file() && lock_file(ctx).is_file() {
            return;
        }
        tokio::time::sleep(std::time::Duration::from_millis(25)).await;
    }
    panic!("no copy was made");
}

/// Skills that were on the disk before unimux: whoever lists them finds them in every CLI, without a question.
#[tokio::test]
async fn the_first_list_of_the_skills_makes_their_copies() {
    let ctx = context(json!({}));
    let r = router(&ctx);
    let copy = skill_without_copy(&ctx);
    invoke(&r, "catalog:list", vec![json!("p1")]).await;
    refresh(&ctx);
    assert!(!copy.exists() && !lock_file(&ctx).exists(), "a look at the agents or a focused window writes nothing");
    let list = invoke(&r, "skills:list", vec![json!("p1")]).await;
    assert_eq!((&list[0]["mirrors"][0]["status"], &list[0]["readBy"]), (&json!("inSync"), &json!(["claude", "codex"])));
    assert_eq!(json!(read(&copy)), skill("deploy", "one"));
}

/// Review finding: the change was missed when nothing had used the catalog before it.
#[tokio::test]
async fn a_provider_turned_on_before_the_catalog_was_used_gets_the_skills() {
    let ctx = context(json!({ "providers": { "claude": { "enabled": true }, "codex": { "enabled": false } } }));
    let _router = router(&ctx);
    let copy = skill_without_copy(&ctx);
    set(&ctx, "notes", json!([]));
    assert!(ctx.catalog.get().is_none(), "a change of something else reads no catalog");
    set(&ctx, "settings", json!({ "providers": { "claude": { "enabled": true }, "codex": { "enabled": true } } }));
    until_there(&ctx, &copy).await;
}

/// Review finding: a CLI that was installed while unimux runs got no copies.
#[tokio::test]
async fn a_cli_that_was_installed_gets_the_skills() {
    let ctx = context(json!({}));
    let copy = skill_without_copy(&ctx);
    let clis = |state: CliState| -> CliStatusMap {
        [("codex".to_string(), CliStatus::new(ProviderId::new("codex").unwrap(), state, None, 0))].into()
    };
    let mut seen = BTreeSet::new();
    let mut installed = |state: CliState| newly_installed(&mut seen, &clis(state)).len();
    assert_eq!(installed(CliState::Found), 0, "the first look finds what was there all along");
    assert_eq!((installed(CliState::Missing), installed(CliState::Unknown), installed(CliState::Found)), (0, 0, 1));
    assert_eq!(installed(CliState::Found), 0, "only once");

    let missing = Mutex::default();
    for state in [CliState::Found, CliState::Missing] {
        clis_changed(&ctx, &missing, &clis(state));
    }
    assert!(ctx.catalog.get().is_none(), "nothing to copy yet");
    clis_changed(&ctx, &missing, &clis(CliState::Found));
    until_there(&ctx, &copy).await;
}

#[tokio::test]
async fn skill_folders_come_from_the_registry_and_the_codex_layout() {
    let on = json!({ "enabled": true });
    let ctx = context(json!({ "providers": { "claude": on, "codex": on, "gemini": on, "grok": { "enabled": false } } }));
    let (targets, codex) = skill_targets(&ctx, &ctx.state.get());
    let home = ctx.data_dir.join("home");
    let agents = home.join(".agents").join("skills");
    let target = |provider: &str, user: &Path, project: &str| SkillTarget {
        provider: provider.into(),
        user_dir: Some(user.to_path_buf()),
        project_rel: Some(project.into()),
    };
    let mut expected = vec![
        target("claude", &home.join(".claude").join("skills"), ".claude/skills"),
        target("codex", &agents, ".agents/skills"),
    ];
    if ctx.features.on(unimux_core::features::FeatureId::Providers) {
        expected.push(target("gemini", &agents, ".agents/skills"));
    }
    assert_eq!(targets, expected);
    assert_eq!(codex.map(|c| (c.codex_home, c.version)), Some((home.join(".codex"), None)));
}

/// Another language of the app: the ready agents have their texts in it everywhere at once, and their files stay as they are.
#[tokio::test]
async fn another_language_of_the_app_shows_a_ready_agent_in_it() {
    let ctx = context(json!({ "language": "en" }));
    let r = router(&ctx);
    let mut organizer = definition("organizer");
    organizer["unimux"] = json!({ "from": "organizer", "displayName": "Organizer", "title": "Mine", "icon": "sprout" });
    let saved = invoke(&r, "catalog:save", vec![json!("unimux:organizer"), organizer, Value::Null]).await;
    assert_eq!((&saved["ok"], &saved["entry"]["shown"]), (&json!(true), &Value::Null), "{saved}");
    let file = ctx.data_dir.join("agents/organizer.md");
    let written = std::fs::read(&file).unwrap();
    assert_eq!(shown_name(&ctx, "unimux:organizer").as_deref(), Some("Organizer"));

    let (tell, mut heard) = tokio::sync::mpsc::unbounded_channel();
    ctx.events.on_event(move |event| {
        let _ = tell.send(event.to_owned());
    });
    let mut settings = ctx.state.get()["settings"].clone();
    settings["language"] = json!("pl");
    set(&ctx, "settings", settings);
    let changed = async {
        loop {
            if heard.recv().await.unwrap() == "catalog:changed" {
                break;
            }
        }
    };
    tokio::time::timeout(std::time::Duration::from_secs(20), changed).await.expect("the windows hear of it");
    assert_eq!(shown_name(&ctx, "unimux:organizer").as_deref(), Some("Organizator"));
    let read = invoke(&r, "catalog:read", vec![json!("unimux:organizer")]).await;
    assert_eq!(read["entry"]["shown"], json!({ "name": "Organizator" }));
    assert_eq!(read["entry"]["def"]["unimux"]["displayName"], "Organizer");

    // The form shows the name in Polish: saved as it is, not a byte of the file changes.
    let mut same = read["entry"]["def"].clone();
    same["unimux"]["displayName"] = json!("Organizator");
    let saved = invoke(&r, "catalog:save", vec![json!("unimux:organizer"), same, read["entry"]["hash"].clone()]).await;
    assert_eq!((&saved["ok"], &saved["entry"]["hash"]), (&json!(true), &read["entry"]["hash"]));
    assert_eq!(std::fs::read(&file).unwrap(), written);
}

#[tokio::test]
async fn what_was_chosen_for_an_agent_goes_with_it() {
    let chosen = json!({ "unimux:r": { "onLimit": "resume" }, "unimux:q": { "isQuiet": true } });
    let ctx = context(json!({ "agentMode": { "agents": chosen } }));
    let r = router(&ctx);
    let saved = invoke(&r, "catalog:save", vec![json!("unimux:r"), definition("r"), Value::Null]).await;
    invoke(&r, "catalog:remove", vec![json!("unimux:r"), saved["entry"]["hash"].clone(), json!(true)]).await;
    assert_eq!(ctx.state.get()["settings"]["agentMode"]["agents"], json!({ "unimux:q": { "isQuiet": true } }));
}
