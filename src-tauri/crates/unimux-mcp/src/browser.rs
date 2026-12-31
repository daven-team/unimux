//! 1.3.1: the group `browser`, with which the agent of a chat uses web pages. A layer of its own over the tools, like the one of
//! [`crate::computer`]: the app puts it there only when the browser is switched on, so without it nothing names the group.
//!
//! It stays behind `unimux_more` for every client, and only chats hear of it: a terminal cell has no panel where the user would
//! see the page. The panel and the log of unimux show the steps, so it does not matter whose agent it is. What the actions do is
//! the app's (`unimux-app/src/mcp_app/browser.rs`), and so is every question to the user.

use std::sync::Arc;

use serde_json::{Value, json};

use crate::approval::thread_of;
use crate::apptools::more::{MORE_TOOL, browser_row};
use crate::apptools::registry::BROWSER_GROUP;
use crate::apptools::{AppActions, AppTools, schema};
use crate::automation::{Automation, OpError};
use crate::catalog::McpClientKind;
use crate::tools::{BoxFuture, CallCtx, CallError, ToolHost};

/// What the instructions of the agent of a chat say about it.
pub const BROWSER_NOTE: &str = "unimux_more browser opens and uses web pages beside the chat (Windows, chats only); the user sees \
it and is asked before anything is sent.";
/// Which agents of other makers hand a picture on to their model is not known, and one that is lost reads as "nothing there".
const NO_PICTURES: &str = "Your program may not pass pictures on to you. Use look: it gives the page as text.";
const CHATS_ONLY: &str = "Only chats have the browser of unimux, not terminals.";

/// The tools of `inner` and the group `browser`.
pub struct WithBrowser<A: Automation> {
    inner: Arc<dyn ToolHost>,
    automation: Arc<A>,
    tools: AppTools,
    /// It works on this system: only then the agents are told of it. A call says why it does not.
    is_offered: bool,
}

impl<A: Automation> WithBrowser<A> {
    pub fn new(inner: Arc<dyn ToolHost>, automation: Arc<A>, app: Arc<dyn AppActions>, is_offered: bool) -> Arc<Self> {
        Arc::new(Self { inner, automation, tools: AppTools::new(app), is_offered })
    }

    /// Whether the list has the app tools, and so the way to this one, and it is the list of a chat.
    fn is_told(&self, actor: &str, tools: &[Value]) -> bool {
        self.is_offered && thread_of(actor).is_some() && tools.iter().any(|tool| tool["name"] == MORE_TOOL)
    }

    /// `help` knows the topic too.
    fn with_topic(&self, actor: &str, mut tools: Vec<Value>) -> Vec<Value> {
        if self.is_told(actor, &tools)
            && let Some(help) = tools.iter_mut().find(|tool| tool["name"] == "help")
            && let Some(topics) = help["inputSchema"]["properties"]["topic"]["enum"].as_array_mut()
        {
            topics.push(json!(BROWSER_GROUP));
        }
        tools
    }

    async fn run(&self, args: Value, ctx: &CallCtx) -> Result<Value, CallError> {
        if thread_of(&ctx.cell).is_none() {
            return Err(CallError::Tool(CHATS_ONLY.into()));
        }
        if args["action"] == "picture" && ctx.client == McpClientKind::Acp {
            return Err(CallError::Tool(NO_PICTURES.into()));
        }
        match self.tools.call(&*self.automation, BROWSER_GROUP, args, ctx).await {
            Ok(answer) => Ok(answer),
            Err(OpError::Aborted) => Err(CallError::Aborted),
            Err(e) => Err(CallError::Tool(e.describe())),
        }
    }
}

impl<A: Automation> ToolHost for WithBrowser<A> {
    fn instructions(&self, cell: &str) -> String {
        self.inner.instructions(cell)
    }

    fn tools(&self, cell: &str) -> Vec<Value> {
        self.with_topic(cell, self.inner.tools(cell))
    }

    fn tools_for(&self, cell: &str, client: McpClientKind) -> Vec<Value> {
        self.with_topic(cell, self.inner.tools_for(cell, client))
    }

    fn instructions_for(&self, cell: &str, client: McpClientKind) -> String {
        let text = self.inner.instructions_for(cell, client);
        if self.is_told(cell, &self.inner.tools_for(cell, client)) { format!("{text} {BROWSER_NOTE}") } else { text }
    }

    fn supports_task(&self, name: &str) -> bool {
        name != BROWSER_GROUP && self.inner.supports_task(name)
    }

    fn call(self: Arc<Self>, name: String, args: Option<Value>, ctx: CallCtx) -> BoxFuture<'static, Result<Value, CallError>> {
        // As it is: another spelling is refused as unknown.
        let text = |key: &str| args.as_ref().and_then(|args| args[key].as_str()).unwrap_or_default().to_string();
        if name == BROWSER_GROUP {
            return Box::pin(async move { self.run(args.unwrap_or_else(|| json!({})), &ctx).await });
        }
        if name == "help" && text("topic") == BROWSER_GROUP {
            return Box::pin(async { Ok(json!({ "topic": BROWSER_GROUP, "text": schema::browser_help() })) });
        }
        if name != MORE_TOOL {
            return self.inner.clone().call(name, args, ctx);
        }
        match (text("action").as_str(), text("name") == BROWSER_GROUP) {
            ("call", true) => {
                let arguments = args.as_ref().map(|args| args["arguments"].clone()).filter(|args| !args.is_null());
                Box::pin(async move { self.run(arguments.unwrap_or_else(|| json!({})), &ctx).await })
            }
            ("describe", true) => {
                let schema = schema::browser_tool()["inputSchema"].take();
                let help = schema::browser_help();
                Box::pin(async move { Ok(json!({ "name": BROWSER_GROUP, "help": help, "inputSchema": schema })) })
            }
            ("search", _) if self.is_offered && thread_of(&ctx.cell).is_some() => {
                let row = browser_row(&text("query"));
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
#[path = "browser_tests.rs"]
mod tests;
