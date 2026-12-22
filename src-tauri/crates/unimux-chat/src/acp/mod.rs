//! ACP agents in Agent mode (spec 5.5.6): the shared agent process and the per-thread adapter (`client`), the
//! `session/update` mapper (`map`), the file gate (`fs`), the per-agent differences (`flavor`), the MCP servers of a session
//! (`bridge`) and the sign-in through ACP (`signin`).
use std::io;

use serde_json::Value;

pub mod bridge;
pub mod client;
pub mod flavor;
pub mod fs;
pub mod map;
pub mod signin;

pub use client::{AcpAdapter, AcpHost, AcpPool};

/// A JSON-RPC error to answer an agent's request with.
#[derive(Debug, Clone, PartialEq)]
pub struct RpcError {
    pub code: i64,
    pub message: String,
    pub data: Option<Value>,
}

impl RpcError {
    pub fn invalid_params(message: impl Into<String>) -> RpcError {
        RpcError { code: -32602, message: message.into(), data: None }
    }

    pub fn internal(message: impl Into<String>) -> RpcError {
        RpcError { code: -32603, message: message.into(), data: None }
    }

    /// A failed file operation on `path`: `-32002` (resource not found) for a missing file.
    pub fn io(path: &str, e: &io::Error) -> RpcError {
        let code = if e.kind() == io::ErrorKind::NotFound { -32002 } else { -32603 };
        RpcError { code, message: format!("{path}: {e}"), data: None }
    }
}
