//! What the small chat knows of the app (`DeskChatState` of src/shared/desk.ts): it never gets the state itself.

use std::sync::Arc;

use serde_json::{Map, Value, json};
use unimux_core::features::FeatureId;

use crate::catalog_wiring::ensure_catalog;
use crate::context::AppContext;
use crate::providers::ProviderService;

/// The part of the state, without the agents and the providers.
fn of_state(state: &Value) -> Map<String, Value> {
    let settings = &state["settings"];
    let projects = state["projects"].as_array().into_iter().flatten();
    let projects: Vec<Value> = projects.map(|p| json!({ "id": p["id"], "name": p["name"] })).collect();
    let mut out = Map::new();
    out.insert("language".into(), settings["language"].clone());
    out.insert("projects".into(), json!(projects));
    let steps = if settings["agentMode"]["turnSteps"] == "open" { "open" } else { "folded" };
    out.insert("turnSteps".into(), json!(steps));
    out.insert("activeProjectId".into(), state["activeProjectId"].clone());
    if let Some(look) = settings.get("appearance") {
        out.insert("appearance".into(), look.clone());
    }
    if let Some(key) = settings["agentMode"].get("sendKey") {
        out.insert("sendKey".into(), key.clone());
    }
    if let Some(microphone) = settings["voice"].get("microphone") {
        out.insert("microphone".into(), microphone.clone());
    }
    if let Some(language) = settings["voice"].get("language") {
        out.insert("voiceLanguage".into(), language.clone());
    }
    if settings["agentMode"]["firstSteps"] == false {
        out.insert("firstSteps".into(), json!(false));
    }
    out
}

/// Reads the files of the agents: not on an async worker and not on the UI thread.
pub fn read(ctx: &Arc<AppContext>) -> Value {
    let state = ctx.state.get();
    let mut out = of_state(&state);
    let is_on = |id| ctx.features.on(id);
    out.insert("features".into(), json!({ "voice": is_on(FeatureId::Voice), "screenPicture": is_on(FeatureId::ScreenPicture) }));
    let agents = ensure_catalog(ctx).list_every_agent();
    let agents: Vec<Value> = agents.iter().map(|agent| agent_json(ctx, agent)).collect();
    out.insert("agents".into(), json!(agents));
    let providers = ProviderService::get(ctx).views();
    let providers = providers.into_iter().filter(|p| p.enabled);
    let provider = |p: crate::providers::view::ProviderView| {
        json!({
            "id": p.id, "name": p.display_name, "signedIn": p.signed_in,
            "status": p.status, "version": p.version, "agentReady": p.agent_ready,
        })
    };
    let providers: Vec<Value> = providers.map(provider).collect();
    out.insert("providers".into(), json!(providers));
    out.insert("noticeDue".into(), json!(is_notice_due(ctx, &state)));
    // Without the dock there is nothing to pin an agent to.
    let has_dock = super::service::is_available(ctx) && ctx.desk.store.behaviour().dock.on;
    out.insert("pins".into(), if has_dock { json!(super::small_chat::pins(ctx)) } else { Value::Null });
    Value::Object(out)
}

/// The sentence about the account of the user was never shown: the main window says it before the first message to Claude
/// (`isNoticeDue` of agent/headerLogic.ts).
fn is_notice_due(ctx: &Arc<AppContext>, state: &Value) -> bool {
    state["settings"]["agentModeNoticeSeen"] != true && !crate::commands::providers::claude_uses_key(ctx, state)
}

/// How long a description may be: the page takes its first sentence.
const MAX_DESCRIPTION: usize = 400;

fn agent_json(ctx: &AppContext, agent: &unimux_catalog::AgentEntry) -> Value {
    let (def, fields) = (&agent.def, agent.shown_fields());
    let fields = fields.as_ref();
    let mut out = json!({
        "agentRef": agent.agent_ref,
        "name": crate::catalog_wiring::name_of_agent(ctx, &agent.agent_ref),
        "provider": fields.and_then(|f| f.provider.as_deref()).unwrap_or("claude"),
        "projectId": agent.project_id,
        "description": def.description.chars().take(MAX_DESCRIPTION).collect::<String>(),
        "starters": fields.map(|f| f.starters.clone()).unwrap_or_default(),
    });
    let texts = [
        ("icon", fields.and_then(|f| f.icon.as_ref())),
        ("color", fields.and_then(|f| f.color.as_ref())),
        ("title", fields.and_then(|f| f.title.as_ref())),
        ("claudeColor", def.color.as_ref()),
        ("homeProject", fields.and_then(|f| f.project.as_ref())),
    ];
    for (key, value) in texts {
        if let Some(value) = value {
            out[key] = json!(value);
        }
    }
    // Nothing starts from a file that cannot be read.
    if agent.scope != unimux_catalog::AgentScope::Builtin && !agent.editable {
        out["broken"] = json!(true);
    }
    // The file of a project never gets that much (`launch_parts` of the catalog).
    let level = fields.and_then(|f| f.permission.as_deref());
    if level == Some("full") && agent.scope != unimux_catalog::AgentScope::Project {
        out["fullAccess"] = json!(true);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn it_has_names_and_the_look_and_nothing_else_of_the_state() {
        let state = json!({
            "activeProjectId": "p1",
            "projects": [{ "id": "p1", "name": "sklep", "path": "D:/sklep", "tabs": [{ "cells": [{ "id": "c1" }] }] }],
            "sshHosts": [{ "id": "h", "address": "10.0.0.1" }],
            "settings": {
                "language": "pl",
                "appearance": { "density": "compact" },
                "agentMode": { "turnSteps": "open", "sendKey": "modEnter", "defaultPermission": "full", "firstSteps": false },
                "voice": { "speaker": "m1", "language": "auto", "microphone": { "id": "mic-1", "label": "Headset" } },
                "trustedLinkHosts": ["a.example"],
            },
        });
        let (dir, ctx, _router) = crate::cells::test_ctx_with(Default::default(), state);
        let read = read(&ctx);
        let keys: Vec<&String> = read.as_object().unwrap().keys().collect();
        assert_eq!(keys.len(), 14, "{keys:?}");
        assert_eq!((&read["activeProjectId"], &read["noticeDue"]), (&json!("p1"), &json!(true)));
        assert_eq!(read["projects"], json!([{ "id": "p1", "name": "sklep" }]));
        assert_eq!((&read["language"], &read["turnSteps"], &read["sendKey"]), (&json!("pl"), &json!("open"), &json!("modEnter")));
        assert_eq!(
            (&read["features"], &read["firstSteps"]),
            (&json!({ "voice": cfg!(windows), "screenPicture": cfg!(windows) }), &json!(false))
        );
        assert_eq!(
            (&read["microphone"], &read["voiceLanguage"]),
            (&json!({ "id": "mic-1", "label": "Headset" }), &json!("auto"))
        );
        let text = read.to_string();
        assert!(
            !["D:/sklep", "10.0.0.1", "defaultPermission", "a.example", "speaker"].iter().any(|secret| text.contains(secret)),
            "{text}"
        );
        let agents = read["agents"].as_array().unwrap();
        assert!(agents.iter().any(|a| a["agentRef"] == "builtin:claude" && a["provider"] == "claude"), "{agents:?}");
        let providers = read["providers"].as_array().unwrap();
        assert!(providers.iter().all(|p| p["status"].is_string() && p["agentReady"].is_boolean()), "{providers:?}");
        drop(dir);
    }

    #[test]
    fn it_says_which_agents_do_everything_without_asking_and_where_one_works() {
        let (dir, ctx, _router) = crate::cells::test_ctx_with(Default::default(), json!({ "projects": [], "settings": {} }));
        let agents = ctx.data_dir.join("agents");
        std::fs::create_dir_all(&agents).unwrap();
        for (name, field) in [("free", "permission: full"), ("asks", "permission: ask"), ("home", "project: p2")] {
            let text = format!("---\nname: {name}\ndescription: d\nunimux:\n  {field}\n---\nBody\n");
            std::fs::write(agents.join(format!("{name}.md")), text).unwrap();
        }
        let read = read(&ctx);
        let agent = |name: &str| read["agents"].as_array().unwrap().iter().find(|a| a["agentRef"] == name).unwrap().clone();
        assert_eq!(agent("unimux:free")["fullAccess"], json!(true));
        assert!(agent("unimux:asks").get("fullAccess").is_none() && agent("unimux:asks").get("homeProject").is_none());
        assert_eq!(agent("unimux:home")["homeProject"], json!("p2"));
        drop(dir);
    }

    #[test]
    fn the_sentence_about_the_account_is_due_until_it_was_said_and_never_with_a_key() {
        let due = |settings: Value| {
            let (_dir, ctx, _router) =
                crate::cells::test_ctx_with(Default::default(), json!({ "projects": [], "settings": settings }));
            read(&ctx)["noticeDue"].clone()
        };
        assert_eq!(due(json!({})), json!(true));
        assert_eq!(due(json!({ "agentModeNoticeSeen": true })), json!(false));
        let key =
            |value: &str| json!({ "providers": { "claude": { "env": [{ "name": "ANTHROPIC_API_KEY", "value": value }] } } });
        assert_eq!(due(key("sk-x")), json!(false));
        assert_eq!(due(key("")), json!(true), "an empty one is none");
    }
}
