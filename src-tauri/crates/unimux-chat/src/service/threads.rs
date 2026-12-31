//! The main chat of an agent and its threads.
use super::ChatService;
use crate::adapter::{ChatError, ChatErrorCode, SendMode, UserInput};
use crate::event::{ItemBody, ThreadEvent};
use crate::ids::{ItemId, ThreadId};
use crate::mains::main_chat_in;
use crate::notices;
use crate::thread::{StartPlace, StartThreadRequest};

/// `answer` as a quote with `words` below it, as the window writes them (`agent/quotes.ts`).
fn quoted(answer: &str, words: &str) -> String {
    let line = |line: &str| if line.is_empty() { ">".to_string() } else { format!("> {line}") };
    let quote: Vec<String> = answer.trim().lines().map(line).collect();
    format!("{}\n\n{words}", quote.join("\n"))
}

impl ChatService {
    /// Hands the last answer of `thread` to the main chat of its agent in the project, and answers which one that is. Makes it
    /// when there is none.
    pub async fn pass_on(&self, thread: &ThreadId) -> Result<ThreadId, ChatError> {
        let refused = |why: &str| ChatError::new(ChatErrorCode::Refused, why);
        let known = self.shared.index.get(thread).ok_or_else(|| refused("unknown thread"))?;
        if known.is_main || known.channel_id.is_some() {
            return Err(refused("only a thread has an answer to pass on"));
        }
        let page = self.newest_page(thread).await?;
        let said = page.events.into_iter().rev().find_map(|event| match event.event {
            ThreadEvent::ItemCompleted { item } => match item.body {
                ItemBody::AgentMessage { text, .. } if !text.trim().is_empty() => Some(text),
                _ => None,
            },
            _ => None,
        });
        let said = said.ok_or_else(|| refused("the thread has no answer yet"))?;
        let words = self.shared.deps.tr(notices::PASSED_ON, &[("title", &known.title)]);
        let message = UserInput { text: quoted(&said, &words), attachments: Vec::new() };
        let main = main_chat_in(&self.shared.index.all(), &known.agent_ref, &known.project_id).map(|main| main.id.clone());
        if let Some(main) = main {
            self.send(&main, message, SendMode::Queue).await?;
            return Ok(main);
        }
        let started = self.start(StartThreadRequest {
            agent_ref: Some(known.agent_ref),
            provider: Some(known.provider),
            model: known.model,
            effort: known.effort,
            permission: Some(known.permission),
            project_id: known.project_id,
            initial_message: Some(message),
            place: StartPlace::Main,
            ..Default::default()
        });
        Ok(started.await?.id)
    }

    /// Marks `thread` unread from `item` on, or from its last answer.
    pub fn mark_unread(&self, _thread: &ThreadId, _item: Option<ItemId>) -> Result<(), ChatError> {
        Err(ChatError::new(ChatErrorCode::Refused, "not available yet"))
    }
}
