//! Window actions of the app tools: sent to the main window (`mcp:app-action`), answered by its `mcp:app-action:done`. The
//! window says when it listens (`mcp:app-ready`, again after every reload); a page that starts loading takes the readiness
//! back and fails what it was running, so an action never waits for a window that will not answer.

use std::collections::HashMap;
use std::time::Duration;

use parking_lot::Mutex;
use serde_json::{Value, json};
use tokio::sync::{oneshot, watch};
use unimux_mcp::{AppCall, OpError};

use super::Emit;

/// How long an action waits for the main window to listen (the app start, a reload).
pub const READY_WAIT: Duration = Duration::from_secs(15);
/// How long the window has for an action (they only change the state or show something).
pub const ANSWER_WAIT: Duration = Duration::from_secs(30);
pub const NOT_READY: &str = "The unimux window is not ready yet. Try again in a moment.";

pub struct WindowRunner {
    emit: Emit,
    ready: watch::Sender<bool>,
    pending: Mutex<HashMap<String, oneshot::Sender<Value>>>,
}

impl WindowRunner {
    pub fn new(emit: Emit) -> Self {
        Self { emit, ready: watch::Sender::new(false), pending: Mutex::new(HashMap::new()) }
    }

    /// The main window listens (true) or its page is (re)loading (false: what it was running fails with [`NOT_READY`]).
    pub fn set_ready(&self, ready: bool) {
        self.ready.send_replace(ready);
        if !ready {
            self.pending.lock().clear();
        }
    }

    /// Runs `call` in the main window. `project` is the calling cell's project (the handlers' default).
    pub async fn run(&self, call: &AppCall, project: Option<String>) -> Result<Value, OpError> {
        let mut ready = self.ready.subscribe();
        if !matches!(tokio::time::timeout(READY_WAIT, ready.wait_for(|r| *r)).await, Ok(Ok(_))) {
            return Err(OpError::message(NOT_READY));
        }
        let id = uuid::Uuid::new_v4().to_string();
        let (tx, rx) = oneshot::channel();
        self.pending.lock().insert(id.clone(), tx);
        (self.emit)(
            "mcp:app-action",
            json!({ "id": id, "cell": call.cell, "projectId": project, "group": call.group, "action": call.action, "args": call.args }),
        );
        let answer = tokio::time::timeout(ANSWER_WAIT, rx).await;
        self.pending.lock().remove(&id);
        match answer {
            Ok(Ok(a)) if a.get("ok") == Some(&Value::Bool(true)) => Ok(a.get("result").cloned().unwrap_or(Value::Null)),
            Ok(Ok(a)) => {
                Err(OpError::message(a.get("error").and_then(Value::as_str).unwrap_or("The action failed in the window.")))
            }
            _ => Err(OpError::message(NOT_READY)),
        }
    }

    /// `mcp:app-action:done {id, ok, result?, error?}`: false when nothing waits for that ID (late, or answered twice).
    pub fn answer(&self, answer: &Value) -> bool {
        let Some(id) = answer.get("id").and_then(Value::as_str) else { return false };
        let Some(tx) = self.pending.lock().remove(id) else { return false };
        tx.send(answer.clone()).is_ok()
    }
}
