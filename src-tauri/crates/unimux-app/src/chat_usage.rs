//! 1.3.0 (plan 06, AG-8.2): the usage of chat threads in the ledger. [`ChatUsageSink`] is the sink of the chat service: it
//! forwards to the ledger, and at the end of a Claude or Codex turn it reads the thread's transcript at once, so the calls
//! are counted with their thread, agent and project.
//!
//! The ledger's own pass, the conversation index and the context meter read the same transcripts without knowing the
//! thread. A call is one row whoever reads it first and only its empty fields are filled later, so a scan here goes on from
//! where the last scan *for a thread* stopped (a counter of the ledger), not from the checkpoint of the pass: a pass in the
//! middle of a turn would hide that turn's calls from it.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Weak};

use futures::future::BoxFuture;
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use unimux_agents::context::tracker::{find_claude_transcript, find_codex_rollout};
use unimux_agents::context::usage::TranscriptUsageState;
use unimux_chat::usage_feed::{LedgerRoute, ledger_route, utc_day};
use unimux_chat::{ChatService, ThreadFilter};
use unimux_core::usage::{TurnActivity, UsageObservation, UsageSink};
use unimux_usage::pricing::PriceTable;
use unimux_usage::scan::{scan_claude, scan_codex, subagent_transcripts};
use unimux_usage::{Checkpoint, Ledger, LedgerService, mtime_ms, record_id};

/// The CLI home (the folder of `projects` or `sessions`) of a provider id.
pub type CliHomes = Arc<dyn Fn(&str) -> Option<PathBuf> + Send + Sync>;

/// The usage sink of the chat service while the ledger runs.
pub struct ChatUsageSink {
    ledger: Arc<LedgerService>,
    chat: Weak<ChatService>,
    homes: CliHomes,
}

impl ChatUsageSink {
    pub fn new(ledger: Arc<LedgerService>, chat: Weak<ChatService>, homes: CliHomes) -> Self {
        Self { ledger, chat, homes }
    }
}

impl UsageSink for ChatUsageSink {
    fn observe(&self, batch: Vec<UsageObservation>) {
        self.ledger.observe(batch);
    }

    /// Called from the thread actors, so the files are read on the blocking pool. The activity follows the scan: it makes
    /// the ledger drop its cached reports and tell the windows that the thread changed.
    fn activity(&self, activity: TurnActivity) {
        if ledger_route(&activity.provider) == LedgerRoute::Live {
            self.ledger.activity(activity);
            return;
        }
        let (ledger, chat, homes) = (self.ledger.clone(), self.chat.clone(), self.homes.clone());
        tokio::task::spawn_blocking(move || {
            // Best effort: what is not read now is read after the next turn, or by the ledger's own pass.
            if let Some(chat) = chat.upgrade() {
                let _ = scan_thread(ledger.ledger(), &chat, &homes, &activity);
            }
            ledger.activity(activity);
        });
    }
}

/// The running ledger as a sink, once there is one.
type RunningSink = Box<dyn Fn() -> Option<Arc<dyn UsageSink>> + Send + Sync>;

/// The sink of the chat service until the ledger runs, which is a few seconds after the first paint: it keeps what an early
/// turn reports and hands it on then, in its order. The chat does not start the ledger.
pub struct EarlyUsage {
    held: Arc<Mutex<Vec<Early>>>,
    started: StartedGate,
    running: Arc<RunningSink>,
}

/// Gives a future that ends once the ledger runs or could not start.
type StartedGate = Box<dyn Fn() -> BoxFuture<'static, ()> + Send + Sync>;

enum Early {
    Usage(Vec<UsageObservation>),
    Activity(TurnActivity),
}

impl EarlyUsage {
    pub fn new(started: StartedGate, running: RunningSink) -> Self {
        Self { held: Arc::default(), started, running: Arc::new(running) }
    }

    /// Everything kept waits for the start by itself, so that nothing that comes while the ledger starts stays behind.
    fn keep(&self, early: Early) {
        self.held.lock().push(early);
        let (held, running, started) = (self.held.clone(), self.running.clone(), (self.started)());
        tokio::spawn(async move {
            started.await;
            let sink = running();
            // Held over all of it: the order stays.
            for early in held.lock().drain(..) {
                match (early, &sink) {
                    (Early::Usage(batch), Some(sink)) => sink.observe(batch),
                    (Early::Activity(activity), Some(sink)) => sink.activity(activity),
                    // The start of the ledger failed.
                    (_, None) => {}
                }
            }
        });
    }
}

impl UsageSink for EarlyUsage {
    fn observe(&self, batch: Vec<UsageObservation>) {
        self.keep(Early::Usage(batch));
    }

    fn activity(&self, activity: TurnActivity) {
        self.keep(Early::Activity(activity));
    }
}

/// Reads what the thread of `activity` added to its transcript and to those of its subagents (Claude); nothing while there is no transcript yet.
fn scan_thread(ledger: &Ledger, chat: &ChatService, homes: &CliHomes, activity: &TurnActivity) -> Result<usize, String> {
    let all = ThreadFilter { include_archived: true, ..Default::default() };
    let Some(thread) = chat.list(&all).into_iter().find(|t| t.id.0 == activity.thread_id) else { return Ok(0) };
    let provider = activity.provider.as_str();
    let (Some(session), Some(home)) = (thread.provider_session_id.filter(|s| !s.is_empty()), homes(provider)) else {
        return Ok(0);
    };
    let Some(path) = find_transcript(provider, &home, &thread.cwd, &session) else { return Ok(0) };
    let who = ThreadAttribution {
        thread_id: activity.thread_id.clone(),
        agent_ref: thread.agent_ref,
        project_id: thread.project_id,
        cwd: thread.cwd,
    };
    let mut added = scan_thread_transcript(ledger, provider, &path, &who, thread.created_at)?;
    if provider == "claude" {
        for subagent in subagent_transcripts(&path.with_extension("")) {
            added += scan_thread_transcript(ledger, provider, &subagent, &who, thread.created_at)?;
        }
    }
    Ok(added)
}

/// The transcript of a session in the CLI home of its provider, found the way the context meter finds it: a long project path
/// has a shortened folder, and a resumed Codex session goes on in the rollout of the day it started.
fn find_transcript(provider: &str, home: &Path, cwd: &str, session_id: &str) -> Option<PathBuf> {
    match provider {
        "codex" => find_codex_rollout(&home.join("sessions"), session_id),
        _ => find_claude_transcript(&home.join("projects"), cwd, session_id),
    }
}

/// Whose calls a transcript holds.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ThreadAttribution {
    pub thread_id: String,
    pub agent_ref: String,
    pub project_id: String,
    pub cwd: String,
}

/// How far a transcript was read for a thread.
#[derive(Default, Serialize, Deserialize)]
struct Position {
    size: u64,
    offset: u64,
    state: TranscriptUsageState,
}

/// Counts the new calls of a thread's transcript with their attribution; the number of rows that are new to the ledger. Calls
/// from before `since_ms` (a session the thread took over or was branched from) are counted without the thread. A missing
/// file is no error: it may appear later.
pub fn scan_thread_transcript(
    ledger: &Ledger,
    provider: &str,
    path: &Path,
    who: &ThreadAttribution,
    since_ms: i64,
) -> Result<usize, String> {
    // Before the read: a file that grows meanwhile no longer matches its checkpoint, so the next pass reads the rest.
    let Ok(meta) = std::fs::metadata(path) else { return Ok(0) };
    let size = meta.len();
    let counter = format!("chat-transcript:{}", record_id(&path.to_string_lossy()));
    // A file that shrank was rewritten: read it again from the start (record ids keep it counted once).
    let from = ledger
        .counter(&counter)
        .and_then(|v| serde_json::from_value::<Position>(v).ok())
        .filter(|p| p.size <= size && p.offset <= size)
        .unwrap_or_default();
    if from.size == size {
        return Ok(0);
    }
    let mut result = match provider {
        "codex" => scan_codex(path, from.offset, &from.state),
        _ => scan_claude(path, from.offset),
    };
    for o in result.observations.iter_mut().filter(|o| o.cell_id.is_none()) {
        o.project_id = Some(who.project_id.clone());
        o.cwd = Some(who.cwd.clone());
        if o.occurred_at_ms >= since_ms {
            o.thread_id = Some(who.thread_id.clone());
            o.agent_id = Some(who.agent_ref.clone());
        }
    }
    let added = ledger.insert(&result.observations, PriceTable::embedded()).map_err(|e| e.to_string())?;
    let position = Position { size, offset: result.next_offset, state: result.state };
    let checkpoint = Checkpoint {
        file: path.to_path_buf(),
        size,
        mtime_ms: mtime_ms(&meta),
        offset: position.offset,
        last_record: result.last_record,
        state_json: serde_json::to_string(&position.state).ok(),
    };
    ledger.set_checkpoint(&checkpoint).map_err(|e| e.to_string())?;
    let position = serde_json::to_value(&position).map_err(|e| e.to_string())?;
    ledger.set_counter(&counter, &position).map_err(|e| e.to_string())?;
    Ok(added)
}

/// The price of one usage in USD at the API prices of its day; `None` for a model without a price.
pub fn estimate_cost(o: &UsageObservation) -> Option<f64> {
    PriceTable::embedded().cost(o, &utc_day(o.occurred_at_ms)).map(|c| c.usd)
}

#[cfg(test)]
#[path = "chat_usage_tests.rs"]
mod tests;
