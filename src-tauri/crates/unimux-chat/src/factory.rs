//! Which adapter serves which transport. `DefaultAdapters` is the app's factory; tests use `testing::ScriptedFactory`.
use std::path::PathBuf;
use std::sync::Arc;

use unimux_providers::AgentTransport;

use crate::adapter::{ChatError, ChatErrorCode, ProviderAdapter};
use crate::claude::ClaudeAdapter;
use crate::codex::CodexAdapter;
use crate::hosts::HostPools;
use crate::pi::PiAdapter;
use crate::service::ChatDeps;

/// What an adapter gets besides its `SessionSpec`.
#[derive(Clone)]
pub struct AdapterContext {
    pub data_dir: PathBuf,
    pub deps: Arc<dyn ChatDeps>,
    pub pools: Arc<HostPools>,
}

/// Makes the adapter of one provider session.
pub trait AdapterFactory: Send + Sync {
    fn create(&self, transport: AgentTransport, ctx: &AdapterContext) -> Result<Box<dyn ProviderAdapter>, ChatError>;
}

/// The adapters of this build. A transport answers `Refused` until its adapter task adds an arm (ACP AG-5.1).
#[derive(Debug, Default, Clone, Copy)]
pub struct DefaultAdapters;

impl AdapterFactory for DefaultAdapters {
    fn create(&self, transport: AgentTransport, ctx: &AdapterContext) -> Result<Box<dyn ProviderAdapter>, ChatError> {
        match transport {
            AgentTransport::ClaudeStreamJson => Ok(Box::new(ClaudeAdapter::new(ctx))),
            AgentTransport::CodexAppServer => Ok(Box::new(CodexAdapter::new(ctx))),
            AgentTransport::PiRpc => Ok(Box::new(PiAdapter::new(ctx))),
            _ => Err(ChatError::new(
                ChatErrorCode::Refused,
                format!("no Agent mode adapter for the {transport:?} transport in this build"),
            )),
        }
    }
}
