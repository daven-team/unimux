//! Voice (1.3.0): dictation and the spoken conversation. Everything stays on this computer. [`Shelf`] has the models on the
//! disk, [`Engine`] hears and speaks; [`system`] gives those of this build, [`fake::fake`] a pair for the checks.
//! The app never loads a model itself: the engine is the program `unimux-voice` beside it.

mod api;
pub mod fake;
mod none;
mod system;

pub use api::*;
pub use system::system;
