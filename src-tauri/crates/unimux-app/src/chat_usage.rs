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

use serde::{Deserialize, Serialize};
use unimux_agents::context::usage::TranscriptUsageState;
use unimux_agents::sessions::claude_project_dir_name;
use unimux_chat::usage_feed::{LedgerRoute, ledger_route, utc_day};
use unimux_chat::{ChatService, ThreadFilter};
use unimux_core::usage::{TurnActivity, UsageObservation, UsageSink};
use unimux_usage::pricing::PriceTable;
use unimux_usage::scan::{scan_claude, scan_codex};
use unimux_usage::{Checkpoint, Ledger, LedgerService, mtime_ms, record_id};

/// How many of the newest day folders of Codex are searched for a rollout.
const CODEX_DAYS: usize = 3;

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

/// Reads what the thread of `activity` added to its transcript; nothing while there is no transcript yet.
fn scan_thread(ledger: &Ledger, chat: &ChatService, homes: &CliHomes, activity: &TurnActivity) -> Result<usize, String> {
    let all = ThreadFilter { include_archived: true, ..Default::default() };
    let Some(thread) = chat.list(&all).into_iter().find(|t| t.id.0 == activity.thread_id) else { return Ok(0) };
    let provider = activity.provider.as_str();
    let (Some(session), Some(home)) = (thread.provider_session_id.filter(|s| !s.is_empty()), homes(provider)) else {
        return Ok(0);
    };
    let path = match provider {
        "codex" => find_codex_rollout(&home, &session),
        _ => Some(claude_transcript(&home, &thread.cwd, &session)),
    };
    let Some(path) = path else { return Ok(0) };
    let who = ThreadAttribution {
        thread_id: activity.thread_id.clone(),
        agent_ref: thread.agent_ref,
        project_id: thread.project_id,
        cwd: thread.cwd,
    };
    scan_thread_transcript(ledger, provider, &path, &who, thread.created_at)
}

/// `<home>/projects/<folder of cwd>/<session>.jsonl`.
pub fn claude_transcript(home: &Path, cwd: &str, session_id: &str) -> PathBuf {
    home.join("projects").join(claude_project_dir_name(cwd)).join(format!("{session_id}.jsonl"))
}

/// The rollout of a session in the newest day folders (`sessions/YYYY/MM/DD`).
pub fn find_codex_rollout(codex_home: &Path, session_id: &str) -> Option<PathBuf> {
    let end = format!("-{session_id}.jsonl");
    newest_days(&codex_home.join("sessions")).iter().find_map(|day| {
        std::fs::read_dir(day).ok()?.flatten().map(|e| e.path()).find(|file| {
            file.file_name().and_then(|n| n.to_str()).is_some_and(|n| n.starts_with("rollout-") && n.ends_with(&end))
        })
    })
}

/// The newest `CODEX_DAYS` day folders, newest first.
fn newest_days(sessions: &Path) -> Vec<PathBuf> {
    let mut days = Vec::new();
    for year in numbered_dirs(sessions) {
        for month in numbered_dirs(&year) {
            days.extend(numbered_dirs(&month));
            if days.len() >= CODEX_DAYS {
                days.truncate(CODEX_DAYS);
                return days;
            }
        }
    }
    days
}

/// The subfolders with a number as their name, largest first.
fn numbered_dirs(dir: &Path) -> Vec<PathBuf> {
    let number = |path: &Path| path.file_name()?.to_str()?.parse::<u32>().ok();
    let mut dirs: Vec<(u32, PathBuf)> = std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.is_dir())
        .filter_map(|p| Some((number(&p)?, p)))
        .collect();
    dirs.sort_by(|a, b| b.cmp(a));
    dirs.into_iter().map(|(_, p)| p).collect()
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
