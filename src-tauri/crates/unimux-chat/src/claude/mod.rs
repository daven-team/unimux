//! The Claude adapter: `claude -p` with stream-json on both sides, one process per live thread.
pub mod approval;
pub mod map;
pub mod session;
mod shapes;

pub use session::ClaudeAdapter;
