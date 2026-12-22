//! Pi through `pi --mode rpc`: JSON commands on stdin, their answers and the session's events on stdout, one process per
//! thread. [`map`] turns the events into chat events and writes the commands, [`session`] is the process and the adapter.
//!
//! The shapes are those of the recordings in `test/fixtures/pi-rpc` (Pi 1.11.0). Pi asks for no approvals, so its threads run
//! with full access (`policy::permission_for`).
pub mod map;
pub mod session;

pub use session::PiAdapter;
