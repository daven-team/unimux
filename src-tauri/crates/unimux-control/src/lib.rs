//! unimux 1.3.0: control of the programs of this computer by an agent.
//!
//! The agent reads a window as text and acts through the controls of the window, behind the windows of the user: no mouse, no
//! keys, no focus. A process of its own does it ([`helper`]), so a program that hangs can be left at once. [`Control`] is what
//! the app talks to. It asks the user before every act, and one yes is for one act on what the user saw: the helper looks at the
//! target again right before it, and an act on anything else is asked about anew. To look at a program is a consent of its own,
//! in memory only. What an agent may never touch stands in [`policy`].
//!
//! Off Windows the crate builds and every action answers [`ControlError::NotAvailable`].

pub mod control;
pub mod helper;
pub mod kept;
pub mod model;
pub mod policy;
pub mod session;
pub mod text;
pub mod typed;
#[cfg(windows)]
mod win;

pub use control::{Ask, Control, ControlOptions, Question, Said};
pub use helper::{HELPER_FLAG, Scope, helper_arg, run_helper};
pub use model::{About, Action, Actor, Area, ControlError, Direction, Does, Lost, Outcome, Picture, Step, StepKind, Target};
pub use session::{ControlState, Ended, Phase, Ticket};
#[cfg(windows)]
pub use win::is_locked;
