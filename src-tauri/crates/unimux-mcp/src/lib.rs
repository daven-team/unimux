//! MCP HTTP server, tools, automation, wait_for, team prompts (M1-M4).
//!
//! M1: the HTTP server of 1.1.4's mcp.ts ([`server`]), the JSON-RPC wire pieces ([`jsonrpc`]), the elicitation answer
//! checks ([`elicit`]) and the seam to the tool layer ([`tools::ToolHost`]). The app's commands (`mcp:info`, `mcp:retry`)
//! are in `unimux-app/src/commands/mcp.rs`.
//!
//! M2: the tool layer of 1.1.4's mcpTools.ts: the tool definitions, help texts and instructions ([`catalog`]), the zod 4
//! checks ([`zod`]) with the automation and tool argument schemas ([`schemas`]), and [`host::McpTools`], the
//! [`ToolHost`] over an [`automation::Automation`] (the automation service, M3).
//!
//! M3: the automation service of 1.1.4's automation.ts ([`service::AutomationService`]): the 27 operations over the
//! StateController, the runtime statuses and wait_for; the app supplies the runtime through [`service::AutomationDeps`].
//!
//! 1.3.0: the `approval` tool of Agent mode's Claude threads ([`approval::WithApproval`]) over a bridge the app supplies, and
//! the tools of the threads that automation started ([`automation_tools`]).

pub mod agent_tools;
pub mod approval;
pub mod apptools;
pub mod automation;
pub mod automation_tools;
#[cfg(feature = "fake-automation")]
pub mod bench;
pub mod browser;
pub mod catalog;
pub mod computer;
pub mod elicit;
#[cfg(feature = "fake-automation")]
pub mod fake;
pub mod host;
mod js;
pub mod jsonrpc;
pub mod schemas;
pub mod server;
pub mod service;
mod surrogate_ids;
pub mod tools;
pub mod unasked;
pub mod zod;

pub use apptools::{AppActions, AppCall, ConfirmText};
pub use automation::{AppScope, Automation, OpError};
pub use catalog::Role;
pub use host::McpTools;
pub use server::{Config, Connection, McpServer, in_request};
pub use service::{AutomationDeps, AutomationService};
pub use tools::{CallCtx, CallError, ToolHost};
