//! 1.3.0: the group `computer`, with which an agent uses the programs of this computer. It is a layer of its own over the
//! tools: the app puts it there only when the control is switched on, so without it nothing names the group, and every list,
//! text and search is what it is without the control.
//!
//! It stays behind `unimux_more` for every client: one sentence in the instructions says that it is there, the rest is read when
//! it is used. What the actions do is the app's (`unimux-app/src/mcp_app/computer.rs`), and so is every question to the user.

use std::sync::Arc;

use serde_json::{Value, json};

use crate::approval::thread_of;
use crate::apptools::more::{MORE_TOOL, computer_row};
use crate::apptools::registry::COMPUTER_GROUP;
use crate::apptools::{AppActions, AppTools, schema};
use crate::automation::{Automation, OpError};
use crate::catalog::McpClientKind;
use crate::tools::{BoxFuture, CallCtx, CallError, ToolHost};

/// What the instructions of every agent with app tools say about it.
pub const COMPUTER_NOTE: &str =
    "unimux_more computer does single things in programs of this computer (Windows); the user is asked about every step.";
const NO_CELLS: &str = "Only an agent in a chat uses programs of this computer, not one in a terminal. Tell the user what to do.";

/// Agents of other makers tell the chat of a step in words of their own, so nobody could show which one used a program, nor how.
const NO_STEPS: &str = "In a chat only Claude Code and Codex use programs of this computer: unimux could not show the user what you \
did. Tell the user what to do, or that one of those can do it.";

/// The tools of `inner` and the group `computer`.
pub struct WithComputer<A: Automation> {
    inner: Arc<dyn ToolHost>,
    automation: Arc<A>,
    tools: AppTools,
    /// It works on this system: only then, and with the setting, the agents are told of it. A call says why it does not.
    is_offered: bool,
}

/// Who may call it, or the words for who may not: the question about each step is a card in a chat.
fn check(actor: &str, client: McpClientKind) -> Result<(), &'static str> {
    match thread_of(actor) {
        None => Err(NO_CELLS),
        Some(_) if client == McpClientKind::Acp => Err(NO_STEPS),
        Some(_) => Ok(()),
    }
}

/// The user lets agents use programs (`settings.computerUse`): absent means no.
pub fn is_allowed(state: &Value) -> bool {
    state["settings"]["computerUse"] == true
}

impl<A: Automation> WithComputer<A> {
    pub fn new(inner: Arc<dyn ToolHost>, automation: Arc<A>, app: Arc<dyn AppActions>, is_offered: bool) -> Arc<Self> {
        Arc::new(Self { inner, automation, tools: AppTools::new(app), is_offered })
    }

    fn is_for(&self, cell: &str, client: McpClientKind) -> bool {
        self.is_offered && check(cell, client).is_ok() && is_allowed(&self.automation.state())
    }

    /// Whether the list has the app tools, and so the way to this one.
    fn is_told(&self, cell: &str, client: McpClientKind, tools: &[Value]) -> bool {
        self.is_for(cell, client) && tools.iter().any(|tool| tool["name"] == MORE_TOOL)
    }

    /// `help` knows the topic too.
    fn with_topic(&self, cell: &str, client: McpClientKind, mut tools: Vec<Value>) -> Vec<Value> {
        if self.is_told(cell, client, &tools)
            && let Some(help) = tools.iter_mut().find(|tool| tool["name"] == "help")
            && let Some(topics) = help["inputSchema"]["properties"]["topic"]["enum"].as_array_mut()
        {
            topics.push(json!(COMPUTER_GROUP));
        }
        tools
    }

    async fn run(&self, args: Value, ctx: &CallCtx) -> Result<Value, CallError> {
        check(&ctx.cell, ctx.client).map_err(|why| CallError::Tool(why.into()))?;
        match self.tools.call(&*self.automation, COMPUTER_GROUP, args, ctx).await {
            Ok(answer) => Ok(answer),
            Err(OpError::Aborted) => Err(CallError::Aborted),
            Err(e) => Err(CallError::Tool(e.describe())),
        }
    }
}

impl<A: Automation> ToolHost for WithComputer<A> {
    fn instructions(&self, cell: &str) -> String {
        self.inner.instructions(cell)
    }

    fn tools(&self, cell: &str) -> Vec<Value> {
        self.with_topic(cell, McpClientKind::Claude, self.inner.tools(cell))
    }

    fn tools_for(&self, cell: &str, client: McpClientKind) -> Vec<Value> {
        self.with_topic(cell, client, self.inner.tools_for(cell, client))
    }

    fn instructions_for(&self, cell: &str, client: McpClientKind) -> String {
        let text = self.inner.instructions_for(cell, client);
        if self.is_told(cell, client, &self.inner.tools_for(cell, client)) { format!("{text} {COMPUTER_NOTE}") } else { text }
    }

    fn supports_task(&self, name: &str) -> bool {
        name != COMPUTER_GROUP && self.inner.supports_task(name)
    }

    fn call(self: Arc<Self>, name: String, args: Option<Value>, ctx: CallCtx) -> BoxFuture<'static, Result<Value, CallError>> {
        // As it is: the chat tells by the same name whose texts it must not keep, and another spelling is refused as unknown.
        let text = |key: &str| args.as_ref().and_then(|args| args[key].as_str()).unwrap_or_default().to_string();
        if name == COMPUTER_GROUP {
            return Box::pin(async move { self.run(args.unwrap_or_else(|| json!({})), &ctx).await });
        }
        if name == "help" && text("topic") == COMPUTER_GROUP {
            return Box::pin(async { Ok(json!({ "topic": COMPUTER_GROUP, "text": schema::computer_help() })) });
        }
        if name != MORE_TOOL {
            return self.inner.clone().call(name, args, ctx);
        }
        match (text("action").as_str(), text("name") == COMPUTER_GROUP) {
            ("call", true) => {
                let arguments = args.as_ref().map(|args| args["arguments"].clone()).filter(|args| !args.is_null());
                Box::pin(async move { self.run(arguments.unwrap_or_else(|| json!({})), &ctx).await })
            }
            ("describe", true) => {
                let schema = schema::computer_tool()["inputSchema"].take();
                let help = schema::computer_help();
                Box::pin(async move { Ok(json!({ "name": COMPUTER_GROUP, "help": help, "inputSchema": schema })) })
            }
            ("search", _) if self.is_for(&ctx.cell, ctx.client) => {
                let row = computer_row(&text("query"));
                Box::pin(async move {
                    let mut answer = self.inner.clone().call(name, args, ctx).await?;
                    if let (Some(row), Some(tools)) = (row, answer["tools"].as_array_mut()) {
                        tools.push(row);
                    }
                    Ok(answer)
                })
            }
            _ => self.inner.clone().call(name, args, ctx),
        }
    }
}

#[cfg(test)]
#[path = "computer_tests.rs"]
mod tests;
