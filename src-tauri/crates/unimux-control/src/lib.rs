//! unimux 1.3.0: control of the programs of this computer by an agent.
//!
//! The agent reads a window as text and acts through the controls of the window, behind the windows of the user: no mouse, no
//! keys, no focus. A process of its own does it ([`helper`]), so a program that hangs can be left at once. [`Control`] is what
//! the app talks to: it holds the consents (in memory only) and lets one agent at a time act. What an agent may never touch
//! stands in [`policy`], and the helper checks it again right before each act.
//!
//! Off Windows the crate builds and every action answers [`ControlError::NotAvailable`].

pub mod control;
#[cfg_attr(not(windows), allow(dead_code))]
mod deeds;
#[cfg_attr(not(windows), allow(dead_code))]
mod harmless;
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
pub use model::{About, Action, Actor, Area, ControlError, Direction, Lost, Outcome, Picture, Step, StepKind, Target, Why};
pub use session::{ControlState, Ended, Phase, Ticket};
#[cfg(windows)]
pub use win::is_locked;
