//! Codex through `codex app-server`: JSON-RPC over stdio, one process for many threads. [`map`] turns its notifications and
//! server requests into chat events and our decisions into its answers; names and shapes are those of the generated schema
//! in `test/fixtures/codex-app-server-schema`. [`host`] is the shared process, [`session`] the adapter of one thread on it.
mod approval;
pub mod host;
pub mod map;
pub(crate) mod patch;
pub mod session;

pub use session::CodexAdapter;
