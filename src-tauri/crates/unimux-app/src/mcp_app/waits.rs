//! `waits`: what the agents of the caller's project wait for, over the waits of the [`RoutineService`]. The answer to `create`
//! is the command that wakes the caller, on Windows also the one for PowerShell.

use std::sync::Arc;

use serde_json::{Value, json};
use unimux_mcp::apptools::Gate;
use unimux_mcp::apptools::registry::CONFIRM_WAIT_FOLLOWED;
use unimux_mcp::{AppCall, ConfirmText, OpError};
use unimux_routines::model::LOCAL_ZONE;
use unimux_routines::{Trigger, Wait, WaitOwner, clock_text, notify_argv, notify_command_line, notify_powershell_line};

use super::caller::{CallerKind, caller_of};
use super::pause::{self, Needs};
use super::routines::{arg, blocking, own_project, service_of};
use super::workflows::{full_followers, names_of};
use super::{AppBridge, not_implemented};
use crate::routines::RoutineService;

const NO_CALLER: &str = "You have no project.";
const CHANGED: &str = "What starts with this changed while the user was asked. Do it again.";
const HELD: &str = "The wait is saved, but it wakes you only once the user resumes the automations.";
const NOTE: &str = "Add --payload-file <path> to pass data.";
const POWERSHELL_NOTE: &str = "Add --payload-file <path> to pass data, in the line for PowerShell before the |.";

pub async fn run(bridge: Arc<AppBridge>, call: AppCall) -> Result<Value, OpError> {
    let project = own_project(&bridge, &call).await?;
    let service = service_of(&bridge).await?;
    match call.action.as_str() {
        "create" => {
            let caller = caller_of(&bridge, &call.cell).await.ok_or_else(|| OpError::message(NO_CALLER))?;
            let owner = match caller.kind {
                CallerKind::Cell => WaitOwner::Cell { cell_id: caller.id },
                CallerKind::Thread => WaitOwner::Thread { thread_id: caller.id },
            };
            let binary = std::env::current_exe().map_err(|e| OpError::message(format!("unimux does not know its path: {e}")))?;
            let (name, trigger) = trigger_of(&call);
            // The command of the answer starts these too.
            let followers = full_followers(&bridge, &service, &project, &trigger).await?;
            let question = (!followers.is_empty()).then(|| {
                ConfirmText::new(CONFIRM_WAIT_FOLLOWED, &name).with("workflows", names_of(&bridge, &followers, &project))
            });
            if !bridge.ask_if(&call, Gate::AlwaysConfirm, question).await? {
                return Ok(json!({ "denied": true }));
            }
            if full_followers(&bridge, &service, &project, &trigger).await? != followers {
                return Err(OpError::message(CHANGED));
            }
            let agreed = followers.into_iter().map(|(agreed, _)| agreed).collect();
            // What does not fit is out of range, which the store says.
            let minutes = call.args["timeoutMinutes"].as_i64().and_then(|n| u32::try_from(n).ok()).unwrap_or(0);
            let made = blocking(move || service.waits.create(&name, minutes, owner, &project, agreed)).await?;
            let wait = made.map_err(OpError::message)?;
            let argv = notify_argv(&binary, &wait.id, None);
            let command = notify_command_line(&argv, cfg!(windows));
            let mut answer = json!({ "waitId": wait.id, "command": command, "timeoutAt": clock(wait.timeout_at), "note": NOTE });
            if cfg!(windows) {
                answer["powershell"] = json!(notify_powershell_line(&argv));
                answer["note"] = json!(POWERSHELL_NOTE);
            }
            // It is there, whatever becomes of the question.
            if pause::resume(&bridge, &call, Needs::Wake).await.is_err() {
                answer["paused"] = json!(HELD);
            }
            Ok(answer)
        }
        "list" => Ok(json!({ "waits": service.waits.list(Some(&project)).iter().map(view).collect::<Vec<_>>() })),
        "close" => {
            let id = arg(&call, "waitId").unwrap_or_default().to_string();
            let known = in_project(&service, &id, &project).is_some();
            let gone = id.clone();
            if !known || !blocking(move || service.waits.close(&gone)).await? {
                return Err(OpError::message(format!("No open wait {id} in your project. Wait IDs come from waits list.")));
            }
            Ok(json!({ "closed": true, "waitId": id }))
        }
        _ => Err(not_implemented()),
    }
}

/// The name of the wait that a `create` makes, and what starts with it.
fn trigger_of(call: &AppCall) -> (String, Trigger) {
    let name = arg(call, "name").unwrap_or_default().trim().to_string();
    (name.clone(), Trigger::Wait(name))
}

/// Whether a `create` asks the user: a workflow with full access starts after the wait.
pub(super) async fn create_asks(bridge: &AppBridge, call: &AppCall) -> Result<bool, OpError> {
    let project = own_project(bridge, call).await?;
    let service = service_of(bridge).await?;
    Ok(!full_followers(bridge, &service, &project, &trigger_of(call).1).await?.is_empty())
}

/// The name of the wait of a call, for Activity.
pub async fn named(bridge: &AppBridge, call: &AppCall) -> Option<String> {
    let (project, service) = (own_project(bridge, call).await.ok()?, service_of(bridge).await.ok()?);
    in_project(&service, arg(call, "waitId")?, &project).map(|wait| wait.name)
}

/// A wait of another project counts as not there.
fn in_project(service: &RoutineService, id: &str, project: &str) -> Option<Wait> {
    service.waits.list(Some(project)).into_iter().find(|wait| wait.id == id)
}

fn view(wait: &Wait) -> Value {
    let mut view = json!({
        "waitId": wait.id,
        "name": wait.name,
        "status": wait.status,
        "createdAt": clock(wait.created_at),
        "timeoutAt": clock(wait.timeout_at),
    });
    match &wait.owner {
        WaitOwner::Cell { cell_id } => view["cellId"] = json!(cell_id),
        WaitOwner::Thread { thread_id } => view["threadId"] = json!(thread_id),
    }
    if let Some(at) = wait.notified_at {
        view["notifiedAt"] = json!(clock(at));
    }
    view
}

/// Local time.
fn clock(at: i64) -> String {
    clock_text(LOCAL_ZONE, at)
}

#[cfg(test)]
mod tests {
    use unimux_core::dev_overrides::DevOverrides;
    use unimux_mcp::host::plain_ctx;
    use unimux_mcp::{AutomationService, CallError, McpTools, ToolHost};

    use super::*;
    use crate::chat_wiring::tests::{TestContext, test_context_with};
    use crate::mcp_app::tests::bridge_over;

    struct Lab {
        ctx: TestContext,
        _bridge: Arc<AppBridge>,
        tools: Arc<McpTools<AutomationService>>,
    }

    /// The cells `c1` in the project `p` and `c2` in `q`; routines are off.
    fn lab() -> Lab {
        let project = |id: &str, cell: &str| {
            json!({ "id": id, "name": id.to_uppercase(), "path": format!("/{id}"), "tabs": [
                { "id": format!("g{id}"), "name": "G", "cells": [{ "id": cell, "name": "Agent", "profileId": "claude" }] }] })
        };
        let state = json!({ "version": 1, "projects": [project("p", "c1"), project("q", "c2")],
            "profiles": [{ "id": "claude", "name": "Claude", "cli": "claude" }],
            "automation": { "paused": false, "tasks": [], "messages": [], "events": [] }, "settings": { "language": "pl" } });
        let ctx = test_context_with(DevOverrides::default(), state);
        let (bridge, _) = bridge_over(&ctx, &[]);
        let tools = McpTools::with_app(crate::commands::automation::create(&ctx), bridge.clone());
        Lab { ctx, _bridge: bridge, tools }
    }

    impl Lab {
        async fn call(&self, cell: &str, args: Value) -> Result<Value, String> {
            let answer = self.tools.clone().call("waits".into(), Some(args), plain_ctx(cell, false)).await;
            answer.map_err(|error| match error {
                CallError::Tool(text) => text,
                other => panic!("{other:?}"),
            })
        }
    }

    #[tokio::test]
    async fn create_answers_the_command_and_close_is_project_scoped() {
        let lab = lab();
        let made = lab.call("c1", json!({ "action": "create", "name": "ci", "timeoutMinutes": 30 })).await.unwrap();
        let id = made["waitId"].as_str().unwrap();
        assert!(made["command"].as_str().unwrap().ends_with(&format!(" --notify {id}")), "{made}");
        assert!(made["note"].as_str().unwrap().contains("--payload-file"));
        let powershell = made["powershell"].as_str().map(|line| line.ends_with(&format!(" --notify {id} | Out-Host")));
        assert_eq!(powershell, cfg!(windows).then_some(true), "{made}");
        let service = RoutineService::ensure(&lab.ctx);
        let wait = service.waits.list(None).remove(0);
        assert_eq!((wait.owner, wait.project_id.as_str()), (WaitOwner::Cell { cell_id: "c1".into() }, "p"));
        assert_eq!(wait.timeout_at - wait.created_at, 30 * 60_000);

        let list = lab.call("c1", json!({ "action": "list" })).await.unwrap();
        assert_eq!((&list["waits"][0]["waitId"], &list["waits"][0]["status"]), (&made["waitId"], &json!("open")));
        assert_eq!(list["waits"][0]["timeoutAt"], made["timeoutAt"]);
        assert_eq!(lab.call("c2", json!({ "action": "list" })).await.unwrap(), json!({ "waits": [] }));

        let close = json!({ "action": "close", "waitId": id });
        assert!(lab.call("c2", close.clone()).await.unwrap_err().contains("No open wait"));
        assert_eq!(lab.call("c1", close.clone()).await.unwrap(), json!({ "closed": true, "waitId": id }));
        let events = lab.ctx.state.get()["automation"]["events"].clone();
        assert_eq!(events.as_array().unwrap().last().unwrap()["detail"], json!("waits close: ci"));
        assert!(lab.call("c1", close).await.is_err(), "it has ended");
    }

    #[tokio::test]
    async fn a_bad_wait_is_refused_in_words() {
        let lab = lab();
        for (name, minutes, wanted) in [("ci", 0, "timeoutMinutes"), ("ci", -5, "timeoutMinutes"), ("a\u{1b}b", 5, "name")] {
            let error = lab.call("c1", json!({ "action": "create", "name": name, "timeoutMinutes": minutes })).await.unwrap_err();
            assert!(error.contains(wanted), "{name} {minutes}: {error}");
        }
    }
}
