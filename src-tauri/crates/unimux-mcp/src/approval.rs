//! The `approval` tool of Agent mode: Claude started with `--permission-prompt-tool mcp__unimux__approval` calls it before a
//! tool that needs a permission and waits for the user's answer. Only the threads the app's [`ApprovalBridge`] names see it;
//! terminal cells never do.
//!
//! The CLI takes one text block with the JSON decision and no `structuredContent`, anything else denies the call. The server
//! answers every tool that way; it also never cuts an answer of this tool (`call_outcome`).

use std::sync::Arc;
use std::time::Duration;

use serde_json::{Value, json};
use tokio::time::{Instant, interval_at};

use crate::apptools::THREAD_ACTOR_PREFIX;
use crate::catalog::McpClientKind;
use crate::tools::{BoxFuture, CallCtx, CallError, ToolHost};
use crate::unasked::{OwnCall, needs_no_permission, own_call};

pub const APPROVAL_TOOL: &str = "approval";

/// The MCP token key of an Agent mode thread (terminal cells use their cell id).
pub fn thread_key(thread_id: &str) -> String {
    format!("{THREAD_ACTOR_PREFIX}{thread_id}")
}

/// The thread of a token key, `None` for a cell.
pub fn thread_of(key: &str) -> Option<&str> {
    key.strip_prefix(THREAD_ACTOR_PREFIX)
}

/// The app's side of the tool: the chat service behind it.
pub trait ApprovalBridge: Send + Sync {
    /// The thread's provider asks for permissions through the tool.
    fn listed_for(&self, thread_id: &str) -> bool;
    /// Asks the user. `input` are the tool's arguments, the answer is the CLI's decision (`{"behavior": ...}`). Dropping the
    /// future takes the question back.
    fn request(&self, thread_id: &str, input: Value) -> BoxFuture<'static, Value>;
    /// Whether `call` may go without this question: it surely goes to our own server, and what its [`crate::unasked::Pass`] says
    /// holds for it. The user is asked unless the app says yes, and a yes because unimux asks itself is a promise that it does
    /// ([`crate::apptools::AppActions::owes_question`]).
    fn vouches(&self, _thread_id: &str, _call: OwnCall) -> BoxFuture<'static, bool> {
        Box::pin(async { false })
    }
}

/// The definition `tools/list` sends.
pub fn approval_tool_def() -> Value {
    json!({
        "name": APPROVAL_TOOL,
        "description": "Asks the user for permission to run a tool. The permission prompt of this session calls it; never call it yourself.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "tool_name": { "type": "string", "description": "The tool that needs the permission." },
                "input": { "type": "object", "description": "The input of that tool." },
                "tool_use_id": { "type": "string", "description": "The ID of the tool call." }
            },
            "required": ["tool_name", "input"]
        }
    })
}

/// A tool layer with the `approval` tool on top of another one.
pub struct WithApproval {
    inner: Arc<dyn ToolHost>,
    bridge: Arc<dyn ApprovalBridge>,
}

impl WithApproval {
    pub fn new(inner: Arc<dyn ToolHost>, bridge: Arc<dyn ApprovalBridge>) -> Arc<WithApproval> {
        Arc::new(WithApproval { inner, bridge })
    }

    /// The thread of `key` when its provider uses the tool.
    fn thread<'a>(&self, key: &'a str) -> Option<&'a str> {
        thread_of(key).filter(|thread| self.bridge.listed_for(thread))
    }

    fn with_approval(&self, key: &str, mut tools: Vec<Value>) -> Vec<Value> {
        if self.thread(key).is_some() {
            tools.push(approval_tool_def());
        }
        tools
    }
}

impl ToolHost for WithApproval {
    fn instructions(&self, cell: &str) -> String {
        self.inner.instructions(cell)
    }

    fn tools(&self, cell: &str) -> Vec<Value> {
        self.with_approval(cell, self.inner.tools(cell))
    }

    fn tools_for(&self, cell: &str, client: McpClientKind) -> Vec<Value> {
        self.with_approval(cell, self.inner.tools_for(cell, client))
    }

    fn instructions_for(&self, cell: &str, client: McpClientKind) -> String {
        self.inner.instructions_for(cell, client)
    }

    fn supports_task(&self, name: &str) -> bool {
        name != APPROVAL_TOOL && self.inner.supports_task(name)
    }

    fn call(self: Arc<Self>, name: String, args: Option<Value>, ctx: CallCtx) -> BoxFuture<'static, Result<Value, CallError>> {
        if name != APPROVAL_TOOL {
            return self.inner.clone().call(name, args, ctx);
        }
        let Some(thread) = self.thread(&ctx.cell) else {
            return Box::pin(async { Err(CallError::Unknown) });
        };
        let args = args.unwrap_or(Value::Null);
        if needs_no_permission(&args) {
            return Box::pin(async move { Ok(allowed(&args)) });
        }
        let Some(call) = own_call(&args) else {
            return Box::pin(wait(self.bridge.request(thread, args), ctx));
        };
        let (bridge, thread) = (self.bridge.clone(), thread.to_string());
        Box::pin(async move {
            if bridge.vouches(&thread, call).await {
                return Ok(allowed(&args));
            }
            wait(bridge.request(&thread, args), ctx).await
        })
    }
}

/// The decision for a call that needs no question, with the input it came with.
fn allowed(args: &Value) -> Value {
    json!({ "behavior": "allow", "updatedInput": args["input"] })
}

/// Waits for the user as long as the call lives. Progress tells the client that a call without an answer is not stuck.
async fn wait(mut answer: BoxFuture<'static, Value>, ctx: CallCtx) -> Result<Value, CallError> {
    let started = Instant::now();
    let every = ctx.progress_every.max(Duration::from_millis(1));
    let mut tick = interval_at(started + every, every);
    loop {
        tokio::select! {
            biased;
            () = ctx.cancel.cancelled() => return Err(CallError::Aborted),
            answer = &mut answer => return Ok(answer),
            _ = tick.tick() => {
                if let Some(progress) = &ctx.progress {
                    // Nobody knows how long the user takes: the total is the next sign of life.
                    let waited = started.elapsed();
                    progress(waited.as_secs_f64().round(), (waited + every).as_secs_f64().round(), "waiting for the user".into());
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicUsize, Ordering};

    use super::*;
    use crate::tools::NoTools;

    struct Bridge;
    impl ApprovalBridge for Bridge {
        fn listed_for(&self, t: &str) -> bool {
            t == "t1"
        }
        fn request(&self, _t: &str, input: Value) -> BoxFuture<'static, Value> {
            Box::pin(async move { json!({ "behavior": "allow", "updatedInput": input["input"] }) })
        }
    }

    #[test]
    fn approval_is_listed_only_for_listed_thread_keys() {
        let h = WithApproval::new(Arc::new(NoTools), Arc::new(Bridge));
        assert!(h.tools("cell-1").is_empty());
        assert!(h.tools("t1").is_empty(), "a cell with the id of a thread");
        assert_eq!(h.tools(&thread_key("t1"))[0]["name"], "approval");
        assert!(h.tools(&thread_key("t2")).is_empty());
        assert_eq!(h.tools_for(&thread_key("t1"), McpClientKind::Claude)[0]["name"], "approval");
        assert!(h.tools_for("cell-1", McpClientKind::Claude).is_empty());
        assert_eq!(thread_of("thread:t1"), Some("t1"));
        assert_eq!(thread_of("t1"), None);
    }

    #[tokio::test]
    async fn approval_answers_threads_and_is_unknown_to_cells() {
        let h = WithApproval::new(Arc::new(NoTools), Arc::new(Bridge));
        let args = json!({ "tool_name": "Bash", "input": { "command": "ls" } });
        let ctx = |key: &str| crate::host::plain_ctx(key, false);
        let v = h.clone().call("approval".into(), Some(args.clone()), ctx(&thread_key("t1"))).await.unwrap();
        assert_eq!(v, json!({ "behavior": "allow", "updatedInput": { "command": "ls" } }));
        assert_eq!(h.clone().call("approval".into(), Some(args.clone()), ctx("cell-1")).await, Err(CallError::Unknown));
        assert_eq!(h.call("approval".into(), Some(args), ctx(&thread_key("t2"))).await, Err(CallError::Unknown));
    }

    /// Nobody may be there to answer while a routine or a workflow runs, and the tools do nothing but end or answer that run.
    #[tokio::test]
    async fn the_tools_of_an_own_run_ask_nobody() {
        let h = WithApproval::new(Arc::new(NoTools), Arc::new(Silent(Arc::default())));
        for tool in ["routine_no_update", "workflow_answer"] {
            let args = json!({ "tool_name": format!("mcp__unimux__{tool}"), "input": { "runId": "r" } });
            let ctx = crate::host::plain_ctx(&thread_key("t1"), false);
            let v = h.clone().call("approval".into(), Some(args), ctx).await.unwrap();
            assert_eq!(v, json!({ "behavior": "allow", "updatedInput": { "runId": "r" } }));
        }
    }

    /// Unimux asks itself about a push and about a file that needs it, so a card before it would be the same question twice.
    #[tokio::test]
    async fn the_card_goes_only_for_exactly_the_calls_on_the_list_and_only_when_vouched_for() {
        struct Sure(bool);
        impl ApprovalBridge for Sure {
            fn listed_for(&self, _t: &str) -> bool {
                true
            }
            fn request(&self, _t: &str, _input: Value) -> BoxFuture<'static, Value> {
                Box::pin(async { json!("asked") })
            }
            fn vouches(&self, _t: &str, _call: OwnCall) -> BoxFuture<'static, bool> {
                let sure = self.0;
                Box::pin(async move { sure })
            }
        }
        let show = json!({ "action": "show", "paths": ["a.png"], "caption": "A" });
        let with = |mut input: Value, field: &str, value: Value| {
            input[field] = value;
            input
        };
        let more = json!({ "action": "call", "name": "chat", "arguments": show });
        for (tool, input, passes) in [
            ("mcp__unimux__chat", show.clone(), true),
            ("mcp__unimux__unimux_more", more.clone(), true),
            ("mcp__unimux__git", json!({ "action": "push" }), true),
            ("mcp__unimux__git", json!({ "action": "commit", "message": "x" }), false),
            ("mcp__unimux__chat", with(show.clone(), "action", json!("other")), false),
            ("mcp__unimux__chat", with(show.clone(), "force", json!(true)), false),
            ("mcp__unimux__chat", Value::Null, false),
            ("mcp__unimux__git", show.clone(), false),
            ("mcp__unimux__unimux_more", with(more.clone(), "name", json!("git")), false),
            ("mcp__unimux__unimux_more", with(more.clone(), "action", json!("describe")), false),
            ("mcp__unimux__unimux_more", with(more.clone(), "extra", json!(1)), false),
            ("mcp__unimux__unimux_more", with(more.clone(), "arguments", with(show.clone(), "x", json!(1))), false),
            // The server of somebody else is another tool.
            ("mcp__other__chat", show.clone(), false),
            ("mcp__other__git", json!({ "action": "push" }), false),
        ] {
            // The app is not sure: a server of an agent file calls itself unimux.
            for sure in [true, false] {
                let h = WithApproval::new(Arc::new(NoTools), Arc::new(Sure(sure)));
                let args = json!({ "tool_name": tool, "input": input });
                let answer = h.call("approval".into(), Some(args), crate::host::plain_ctx(&thread_key("t1"), false)).await;
                let allowed = json!({ "behavior": "allow", "updatedInput": input });
                assert_eq!(answer, Ok(if passes && sure { allowed } else { json!("asked") }), "{tool} {input} {sure}");
            }
        }
    }

    /// The list is only one half: the app has to be sure of the server and the project too.
    #[tokio::test]
    async fn a_read_of_our_own_asks_nobody_when_the_app_vouches_for_it() {
        struct Vouching(bool);
        impl ApprovalBridge for Vouching {
            fn listed_for(&self, _t: &str) -> bool {
                true
            }
            fn request(&self, _t: &str, _input: Value) -> BoxFuture<'static, Value> {
                Box::pin(async { json!("asked") })
            }
            fn vouches(&self, thread: &str, call: OwnCall) -> BoxFuture<'static, bool> {
                assert_eq!((thread, call.tool.as_str(), call.args), ("t1", "agents", json!({ "action": "list" })));
                let yes = self.0;
                Box::pin(async move { yes })
            }
        }
        let input = json!({ "action": "call", "name": "agents", "arguments": { "action": "list" } });
        let stop = json!({ "action": "call", "name": "agents", "arguments": { "action": "stop", "threadId": "t" } });
        let allowed = json!({ "behavior": "allow", "updatedInput": input });
        for (vouches, tool, input, answer) in [
            (true, "mcp__unimux__unimux_more", &input, &allowed),
            (false, "mcp__unimux__unimux_more", &input, &json!("asked")),
            (true, "mcp__other__unimux_more", &input, &json!("asked")),
            (true, "mcp__unimux__unimux_more", &stop, &json!("asked")),
        ] {
            let h = WithApproval::new(Arc::new(NoTools), Arc::new(Vouching(vouches)));
            let args = json!({ "tool_name": tool, "input": input, "tool_use_id": "toolu_1" });
            let ctx = crate::host::plain_ctx(&thread_key("t1"), false);
            assert_eq!(h.call("approval".into(), Some(args), ctx).await.as_ref(), Ok(answer), "{tool} {input}");
        }
    }

    /// Never answers; counts the questions taken back.
    struct Silent(Arc<AtomicUsize>);
    impl ApprovalBridge for Silent {
        fn listed_for(&self, _t: &str) -> bool {
            true
        }
        fn request(&self, _t: &str, _input: Value) -> BoxFuture<'static, Value> {
            struct TakenBack(Arc<AtomicUsize>);
            impl Drop for TakenBack {
                fn drop(&mut self) {
                    self.0.fetch_add(1, Ordering::SeqCst);
                }
            }
            let open = TakenBack(self.0.clone());
            Box::pin(async move {
                let _open = open;
                std::future::pending().await
            })
        }
    }

    #[tokio::test]
    async fn a_waiting_call_reports_progress_and_a_cancelled_one_takes_the_question_back() {
        let (taken_back, reports) = (Arc::new(AtomicUsize::new(0)), Arc::new(AtomicUsize::new(0)));
        let h = WithApproval::new(Arc::new(NoTools), Arc::new(Silent(taken_back.clone())));
        let mut ctx = crate::host::plain_ctx(&thread_key("t1"), false);
        ctx.progress_every = Duration::from_millis(5);
        // The second report ends the call, as a client that goes away does.
        let (cancel, count) = (ctx.cancel.clone(), reports.clone());
        ctx.progress = Some(Arc::new(move |_, _, _| {
            if count.fetch_add(1, Ordering::SeqCst) == 1 {
                cancel.cancel();
            }
        }));
        assert_eq!(h.call("approval".into(), None, ctx).await, Err(CallError::Aborted));
        assert_eq!((reports.load(Ordering::SeqCst), taken_back.load(Ordering::SeqCst)), (2, 1));
    }
}
