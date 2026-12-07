//! The main window's dialog for the app tools: a confirmation (`mcp:confirm`, answered by `mcp:confirm:answer`) and a
//! password or host key question (`mcp:secret`, answered by `mcp:secret:answer`). One dialog at a time is the window's job
//! (it queues); here every open request waits for its answer or its timeout, and a reloaded window gets the open ones again
//! ([`Dialogs::replay`]). A secret answer is handed to the caller untouched: never logged, never stored here.

use std::collections::HashMap;
use std::time::Duration;

use parking_lot::Mutex;
use serde_json::{Value, json};
use tokio::sync::oneshot;

use super::{Emit, Focus};

/// No answer to a confirmation in 2 minutes = deny.
pub const CONFIRM_WAIT: Duration = Duration::from_secs(120);
/// No answer to a password question in 5 minutes = cancelled.
#[allow(dead_code, reason = "the SSH and DB handlers of Tasks 7-8 ask for passwords")]
pub const SECRET_WAIT: Duration = Duration::from_secs(300);

type Open<T> = Mutex<HashMap<String, (Value, oneshot::Sender<T>)>>;

pub struct Dialogs {
    emit: Emit,
    focus: Focus,
    confirms: Open<bool>,
    secrets: Open<Option<Value>>,
}

impl Dialogs {
    pub fn new(emit: Emit, focus: Focus) -> Self {
        Self { emit, focus, confirms: Mutex::new(HashMap::new()), secrets: Mutex::new(HashMap::new()) }
    }

    /// Shows a confirmation (`request` without its `id`) and waits for the user: false on deny or timeout.
    pub async fn confirm(&self, request: Value) -> bool {
        self.ask(&self.confirms, "mcp:confirm", request, CONFIRM_WAIT).await.unwrap_or(false)
    }

    /// Shows a password / host key question and waits: the reply of the SSH / DB prompt, None when cancelled or timed out.
    #[allow(dead_code, reason = "the SSH and DB handlers of Tasks 7-8 ask for passwords")]
    pub async fn secret(&self, request: Value) -> Option<Value> {
        self.ask(&self.secrets, "mcp:secret", request, SECRET_WAIT).await.flatten()
    }

    async fn ask<T>(&self, open: &Open<T>, event: &str, request: Value, wait: Duration) -> Option<T> {
        let id = uuid::Uuid::new_v4().to_string();
        let mut payload = request;
        if let Value::Object(m) = &mut payload {
            m.insert("id".into(), json!(id));
        }
        let (tx, rx) = oneshot::channel();
        open.lock().insert(id.clone(), (payload.clone(), tx));
        (self.emit)(event, payload);
        (self.focus)();
        let answer = tokio::time::timeout(wait, rx).await;
        if open.lock().remove(&id).is_some() {
            // Timed out: the window drops the dialog.
            (self.emit)(event, json!({ "id": id, "done": true }));
        }
        answer.ok().and_then(Result::ok)
    }

    /// `mcp:confirm:answer(id, allow)`.
    pub fn answer_confirm(&self, id: &str, allow: bool) -> bool {
        self.confirms.lock().remove(id).is_some_and(|(_, tx)| tx.send(allow).is_ok())
    }

    /// `mcp:secret:answer(id, answer|null)`.
    pub fn answer_secret(&self, id: &str, answer: Option<Value>) -> bool {
        self.secrets.lock().remove(id).is_some_and(|(_, tx)| tx.send(answer).is_ok())
    }

    /// The window (re)loaded: every open dialog again, oldest first is the window's queue order.
    pub fn replay(&self) {
        let confirms: Vec<Value> = self.confirms.lock().values().map(|(p, _)| p.clone()).collect();
        let secrets: Vec<Value> = self.secrets.lock().values().map(|(p, _)| p.clone()).collect();
        for p in confirms {
            (self.emit)("mcp:confirm", p);
        }
        for p in secrets {
            (self.emit)("mcp:secret", p);
        }
    }
}
