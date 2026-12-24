//! The main window's dialog for the app tools: a confirmation (`mcp:confirm`, answered by `mcp:confirm:answer`) and a
//! password or host key question (`mcp:secret`, answered by `mcp:secret:answer`). One dialog at a time is the window's job
//! (it queues); here every open request waits for its answer or its timeout, and a reloaded window gets the open ones again
//! ([`Dialogs::replay`]). The window hears `expired` with a request whose time was up, and says so to the user. A secret
//! answer is handed to the caller untouched: never logged, never stored here.

use std::collections::HashMap;
use std::time::Duration;

use parking_lot::Mutex;
use serde_json::{Value, json};
use tokio::sync::oneshot;
use unimux_mcp::apptools::{Said, THREAD_ACTOR_PREFIX};

use super::{Asking, Attention, Emit, Unanswered};

/// No answer to a confirmation in 2 minutes = the action does not run.
pub const CONFIRM_WAIT: Duration = Duration::from_secs(120);
/// No answer to a password question in 5 minutes = cancelled.
pub const SECRET_WAIT: Duration = Duration::from_secs(300);

type Open<T> = Mutex<HashMap<String, (Value, oneshot::Sender<T>)>>;

pub struct Dialogs {
    emit: Emit,
    attention: Attention,
    confirms: Open<bool>,
    secrets: Open<Option<Value>>,
    /// Held while the open questions are counted, so that an older count never comes after a newer one.
    counting: Mutex<()>,
}

impl Dialogs {
    pub fn new(emit: Emit, attention: Attention) -> Self {
        Self { emit, attention, confirms: Mutex::default(), secrets: Mutex::default(), counting: Mutex::default() }
    }

    /// Shows a confirmation (`request` without its `id`) and waits for the user.
    pub async fn confirm(&self, request: Value) -> Said {
        match self.ask(&self.confirms, "mcp:confirm", request, CONFIRM_WAIT).await {
            Ok(true) => Said::Yes,
            Ok(false) => Said::No,
            Err(Unanswered) => Said::Nothing,
        }
    }

    /// Shows a password / host key question and waits: the reply of the SSH / DB prompt, None when cancelled.
    pub async fn secret(&self, request: Value) -> Result<Option<Value>, Unanswered> {
        self.ask(&self.secrets, "mcp:secret", request, SECRET_WAIT).await
    }

    async fn ask<T>(&self, open: &Open<T>, event: &str, request: Value, wait: Duration) -> Result<T, Unanswered> {
        let id = uuid::Uuid::new_v4().to_string();
        let mut payload = request;
        if let Value::Object(m) = &mut payload {
            m.insert("id".into(), json!(id));
        }
        let (tx, rx) = oneshot::channel();
        open.lock().insert(id.clone(), (payload.clone(), tx));
        let mut question = Question { dialogs: self, open, event, id, expired: false };
        let text = |key: &str| payload[key].as_str().unwrap_or_default().to_string();
        let (cell, name) = (text("cell"), text("cellName"));
        (self.emit)(event, payload);
        self.count();
        let cell = Some(cell.as_str()).filter(|cell| !cell.starts_with(THREAD_ACTOR_PREFIX));
        (self.attention)(Asking::New { cell, name: &name });
        match tokio::time::timeout(wait, rx).await {
            Ok(Ok(answer)) => Ok(answer),
            _ => {
                question.expired = true;
                Err(Unanswered)
            }
        }
    }

    fn count(&self) {
        let _in_order = self.counting.lock();
        (self.attention)(Asking::Open(self.confirms.lock().len() + self.secrets.lock().len()));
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

/// An open question of [`Dialogs::ask`]. Once nobody waits for its answer the window drops the dialog.
struct Question<'a, T> {
    dialogs: &'a Dialogs,
    open: &'a Open<T>,
    event: &'a str,
    id: String,
    expired: bool,
}

impl<T> Drop for Question<'_, T> {
    fn drop(&mut self) {
        if self.open.lock().remove(&self.id).is_some() {
            let mut done = json!({ "id": self.id, "done": true });
            if self.expired {
                done["expired"] = json!(true);
            }
            (self.dialogs.emit)(self.event, done);
        }
        self.dialogs.count();
    }
}
