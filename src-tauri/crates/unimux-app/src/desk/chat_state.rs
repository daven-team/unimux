//! What the small chat knows of the app (`DeskChatState` of src/shared/desk.ts): it never gets the state itself.

use std::sync::Arc;

use serde_json::{Map, Value, json};
use unimux_catalog::AgentScope;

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
    if let Some(look) = settings.get("appearance") {
        out.insert("appearance".into(), look.clone());
    }
    if let Some(key) = settings["agentMode"].get("sendKey") {
        out.insert("sendKey".into(), key.clone());
    }
    out
}

/// Reads the files of the agents: not on an async worker and not on the UI thread.
pub fn read(ctx: &Arc<AppContext>) -> Value {
    let state = ctx.state.get();
    let mut out = of_state(&state);
    let catalog = ensure_catalog(ctx);
    let mut agents = catalog.list_agents(None);
    for project in state["projects"].as_array().into_iter().flatten().filter_map(|p| p["id"].as_str()) {
        agents.extend(catalog.list_agents(Some(project)).into_iter().filter(|agent| agent.scope == AgentScope::Project));
    }
    let agents: Vec<Value> = agents.iter().map(|agent| agent_json(ctx, &agent.agent_ref, &agent.def)).collect();
    out.insert("agents".into(), json!(agents));
    let providers = ProviderService::get(ctx).views(&|_| Vec::new());
    let providers = providers.into_iter().filter(|p| p.enabled);
    let providers: Vec<Value> =
        providers.map(|p| json!({ "id": p.id, "name": p.display_name, "signedIn": p.signed_in })).collect();
    out.insert("providers".into(), json!(providers));
    Value::Object(out)
}

fn agent_json(ctx: &AppContext, agent_ref: &str, def: &unimux_catalog::AgentDefinition) -> Value {
    let fields = def.unimux.as_ref();
    let mut out = json!({
        "agentRef": agent_ref,
        "name": crate::catalog_wiring::name_of_agent(ctx, agent_ref),
        "provider": fields.and_then(|f| f.provider.as_deref()).unwrap_or("claude"),
    });
    for (key, value) in [("icon", fields.and_then(|f| f.icon.as_ref())), ("color", fields.and_then(|f| f.color.as_ref()))] {
        if let Some(value) = value {
            out[key] = json!(value);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn it_has_names_and_the_look_and_nothing_else_of_the_state() {
        let state = json!({
            "projects": [{ "id": "p1", "name": "sklep", "path": "D:/sklep", "tabs": [{ "cells": [{ "id": "c1" }] }] }],
            "sshHosts": [{ "id": "h", "address": "10.0.0.1" }],
            "settings": {
                "language": "pl",
                "appearance": { "density": "compact" },
                "agentMode": { "turnSteps": "open", "sendKey": "modEnter", "defaultPermission": "full" },
                "trustedLinkHosts": ["a.example"],
            },
        });
        let (dir, ctx, _router) = crate::cells::test_ctx_with(Default::default(), state);
        let read = read(&ctx);
        let keys: Vec<&String> = read.as_object().unwrap().keys().collect();
        assert_eq!(keys.len(), 7, "{keys:?}");
        assert_eq!(read["projects"], json!([{ "id": "p1", "name": "sklep" }]));
        assert_eq!((&read["language"], &read["turnSteps"], &read["sendKey"]), (&json!("pl"), &json!("open"), &json!("modEnter")));
        let text = read.to_string();
        assert!(!["D:/sklep", "10.0.0.1", "defaultPermission", "a.example"].iter().any(|secret| text.contains(secret)), "{text}");
        let agents = read["agents"].as_array().unwrap();
        assert!(agents.iter().any(|a| a["agentRef"] == "builtin:claude" && a["provider"] == "claude"), "{agents:?}");
        drop(dir);
    }
}
