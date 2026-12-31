//! The Claude adapter: `claude -p` with stream-json on both sides, one process per live thread.
pub mod approval;
mod auto;
pub mod history;
pub mod map;
pub mod session;
mod shapes;
pub(crate) mod user_settings;

pub use session::ClaudeAdapter;
