//! The Activity entries of app actions (the AI panel's Activity list, `automation.events` of the cell's project): who, what,
//! the target and the outcome. Only names, IDs and error texts get here; an answer the user typed into a dialog never does.

use serde_json::Value;
use unimux_mcp::apptools::UNANSWERED;
use unimux_mcp::service::model;
use unimux_mcp::service::spawn_log::{SpawnRecord, log_spawn};
use unimux_state::StateController;

/// The event actions of app tools (AutomationPanel.tsx labels them).
pub const OK: &str = "app_ok";
pub const DENIED: &str = "app_denied";
pub const FAILED: &str = "app_failed";

fn now() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as i64)
}

/// `"ssh addHost: web"`, with the error after it when the action failed.
pub fn detail(group: &str, action: &str, target: &str, outcome: &str) -> String {
    let mut text = format!("{group} {action}");
    if !target.is_empty() {
        text.push_str(&format!(": {target}"));
    }
    if outcome != "ok" && outcome != "denied" {
        text.push_str(&format!(" ({outcome})"));
    }
    text
}

/// Adds the entry to `project` (an Agent mode thread's), else to the calling cell's (nothing when the cell is gone).
pub fn record(
    state: &StateController,
    cell: &str,
    project: Option<&str>,
    group: &str,
    action: &str,
    target: &str,
    outcome: &str,
) {
    let kind = match outcome {
        "ok" => OK,
        "denied" | UNANSWERED => DENIED,
        _ => FAILED,
    };
    let text = detail(group, action, target, outcome);
    let _ = state.change(
        |s| {
            let pid = match project {
                Some(id) => id.to_string(),
                None => {
                    let Some((project, _, _)) = model::find(s, cell) else { return Err("cell not found".into()) };
                    project.get("id").and_then(Value::as_str).unwrap_or_default().to_string()
                }
            };
            let mut next = s.clone();
            model::log(&mut next, &pid, kind, &text, Some(cell), now());
            Ok(next)
        },
        None,
        false,
    );
}

/// Adds the entry about a program that the agent of a cell used; its id finds the steps (`control::log`).
pub fn record_control(state: &StateController, cell: &str, run: &str, program: &str, steps: u32) {
    let _ = state.change(
        |s| {
            let Some((project, _, _)) = model::find(s, cell) else { return Err("cell not found".into()) };
            let mut next = s.clone();
            let detail = format!("{program} ({steps})");
            model::log(
                &mut next,
                project["id"].as_str().unwrap_or_default(),
                crate::control::ACTIVITY,
                &detail,
                Some(cell),
                now(),
            );
            if let Some(event) = next["automation"]["events"].as_array_mut().and_then(|events| events.last_mut()) {
                event["id"] = Value::from(run);
            }
            Ok(next)
        },
        None,
        false,
    );
}

/// Adds the entry of an agent that asked for agents: started, refused by a limit or denied by the user.
pub fn record_spawn(state: &StateController, rec: &SpawnRecord) {
    let _ = state.change(
        |s| {
            let mut next = s.clone();
            log_spawn(&mut next, rec, now());
            Ok(next)
        },
        None,
        false,
    );
}
