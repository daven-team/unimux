//! unimux 1.3.0: chat sessions with provider CLIs (adapters, the normalized event model, the thread store).
pub mod adapter;
pub mod approvals;
pub mod caps;
pub mod event;
pub mod ids;
pub mod settings;
pub mod store;
pub mod thread;
pub mod wire;

pub use adapter::*;
pub use approvals::{ApprovalBroker, ApprovalDone};
pub use caps::{CapDecision, ConfirmReason, LiveCounts, RefuseReason, Requester, SessionOwner, SpawnRequest, decide};
pub use event::*;
pub use ids::*;
pub use settings::{AgentModeSettings, SpawnCaps};
pub use thread::*;
pub use wire::{Coalescer, WIRE_WINDOW, WireSink};
