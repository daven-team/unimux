//! Codex through `codex app-server`: JSON-RPC over stdio, one process for many threads. [`map`] turns its notifications and
//! server requests into chat events and our decisions into its answers; names and shapes are those of the generated schema
//! in `test/fixtures/codex-app-server-schema`.
mod approval;
pub mod map;
mod patch;
