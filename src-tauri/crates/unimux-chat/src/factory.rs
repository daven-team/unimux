//! Which adapter serves which transport. `DefaultAdapters` is the app's factory; tests use `testing::ScriptedFactory`.
use std::path::PathBuf;
use std::sync::Arc;

use unimux_providers::AgentTransport;

use crate::adapter::{ChatError, ChatErrorCode, ProviderAdapter};
use crate::hosts::HostPools;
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

/// The adapters of this build. Every transport answers `Refused` until its adapter task adds an arm (Claude AG-3.3,
/// Codex AG-4.2, ACP AG-5.1, Pi AG-9.1).
#[derive(Debug, Default, Clone, Copy)]
pub struct DefaultAdapters;

impl AdapterFactory for DefaultAdapters {
    fn create(&self, transport: AgentTransport, _ctx: &AdapterContext) -> Result<Box<dyn ProviderAdapter>, ChatError> {
        Err(ChatError::new(
            ChatErrorCode::Refused,
            format!("no Agent mode adapter for the {transport:?} transport in this build"),
        ))
    }
}
