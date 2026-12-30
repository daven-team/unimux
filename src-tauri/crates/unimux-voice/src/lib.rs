//! Voice (1.3.0): dictation and the spoken conversation. Everything stays on this computer. [`Shelf`] has the models on the
//! disk, [`Engine`] hears and speaks; [`system`] gives those of this build, [`fake::fake`] a pair for the checks.
//! The app never loads a model itself: the engine is the program `unimux-voice` beside it ([`helper`], and `engine` with the
//! feature `engine`), and `remote` talks to it.

mod api;
mod dates;
#[cfg(feature = "engine")]
pub mod engine;
pub mod fake;
pub mod helper;
mod link;
pub mod mask;
mod models;
mod none;
mod pieces;
mod reading;
mod remote;
mod shelf;
pub mod sound;
pub mod steer;
mod system;
pub mod turn;
pub mod wire;
mod words;

pub use api::*;
pub use system::system;
