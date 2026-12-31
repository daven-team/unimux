//! unimux 1.3.0: chat sessions with provider CLIs (adapters, the normalized event model, the thread store).
pub mod acp;
mod actor;
pub mod adapter;
mod answer_media;
pub mod approvals;
mod aside;
pub mod attention;
pub mod caps;
pub mod claude;
pub mod codex;
pub mod conductor;
pub mod consents;
pub mod content;
pub mod diff;
mod doing;
pub mod erase;
pub mod event;
mod expired;
pub mod factory;
pub mod files;
mod footprint;
pub mod handoff;
pub mod hosts;
pub mod ids;
pub mod jsonrpc;
pub mod made;
#[cfg(test)]
mod made_agent_tests;
pub mod mains;
pub mod marks;
pub mod mcp_inject;
pub mod media;
mod models;
pub mod notices;
pub mod orchestration;
mod owing;
pub mod pi;
pub mod policy;
pub mod redact;
pub mod removal;
mod resume;
mod said;
pub mod service;
pub mod settings;
pub mod store;
pub mod talk;
#[cfg(any(test, feature = "testing"))]
pub mod testing;
pub mod thread;
pub mod thread_rules;
pub mod trace;
pub mod trust;
pub mod typed;
pub mod usage_feed;
pub mod wire;

pub use adapter::*;
pub use approvals::{AppAnswer, ApprovalBroker, ApprovalDone, ApprovalNews, OpenApproval};
pub use caps::{
    CapDecision, ConfirmReason, LiveCounts, RefuseReason, Requester, SessionOwner, SpawnRequest, decide, decide_first_message,
    decide_message,
};
pub use conductor::{
    ChannelStore, ConductorChannel, ConductorRequest, OpenTask, RequestStore, RouteDecision, normalize_channel, route_message,
};
pub use doing::Doing;
pub use event::*;
pub use factory::{AdapterContext, AdapterFactory, DefaultAdapters};
pub use hosts::{HostKey, HostPool, HostPools};
pub use ids::*;
pub use marks::{ChatMarks, MarkPatch, MessageMark, Reaction};
pub use models::{ModelsListener, ModelsOf, SavedModels};
pub use orchestration::{AutomationOrigin, HandOut, SendDecision, SendInterceptor, ThreadObserver, TurnEnd, Withdrawal};
pub use owing::AnswersDue;
pub use removal::{ChatPlan, NamedRow, RemovalAnswer, RemovalChoice, RemovalFacts, RemovalLeft, RemovalTarget};
pub use resume::AccountWindows;
pub use service::{
    ChatDeps, ChatService, LimitsListener, Refusal, RestartWhy, SessionClaims, StartingThread, ThreadsListener, WatchListener,
    WorktreeChosen, WorktreeRemoval,
};
pub use settings::{AgentModeSettings, SpawnCaps};
pub use thread::*;
pub use trace::{TraceKind, TraceStep, TurnTrace};
pub use trust::{FolderPlace, FolderTrust, TRUST_FILE, TrustPlaces, UntrustedFolder};
pub use usage_feed::CostSource;
pub use wire::{Coalescer, WIRE_WINDOW, WireSink};
