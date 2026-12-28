//! Session limits and gates: the live session registry behind `maxLiveSessions` and the idle stop, the crash counter,
//! the version gate at session start, the automatic `continue` after an account change, the spawn counts of a project
//! and the model list of Claude. The rules are pure; `service.rs` and `actor.rs` apply them.
use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};
use std::time::Duration;

use tokio::time::Instant;
use unimux_providers::blocklist::{BlockEntry, blocked};
use unimux_providers::version::meets_min;
use unimux_providers::{AgentTransport, ProviderDescriptor, ProviderId};

use crate::adapter::PermissionLevel;
use crate::ids::ThreadId;
use crate::thread::{ChatThread, ModelInfo};

/// How often the idle sweep runs (only while a session lives).
pub const IDLE_SWEEP_EVERY: Duration = Duration::from_secs(60);
/// Crashes of one thread within this window count together.
pub const CRASH_WINDOW: Duration = Duration::from_secs(60);
/// The crash within `CRASH_WINDOW` that sets the thread's status to `error`.
pub const CRASH_LIMIT: usize = 3;
/// At most one automatic `continue` per thread within this time.
pub const AUTO_CONTINUE_EVERY: Duration = Duration::from_secs(120);
/// How long after its last turn a chat in front of the user counts as in use without a message.
pub const KEPT_IN_FRONT: Duration = Duration::from_secs(60 * 60);
/// The message of the automatic turn after an account change.
pub const CONTINUE_TEXT: &str = "continue";
/// "Spawns in the last minute" of `live_counts`.
pub const SPAWN_MINUTE_MS: i64 = 60_000;

/// Whether the providers of `transport` ask for approvals. Pi has no such question: its tools always run.
pub fn asks_approval(transport: Option<AgentTransport>) -> bool {
    transport != Some(AgentTransport::PiRpc)
}

/// Whether a session of `transport` with `level` needs the user's answers but has no way to ask: Claude asks through the
/// `approval` tool of the unimux MCP server, and refuses by itself while that server does not listen (no `mcp_url`).
pub fn cannot_ask(transport: AgentTransport, level: PermissionLevel, mcp_url: &str) -> bool {
    transport == AgentTransport::ClaudeStreamJson && level != PermissionLevel::Full && mcp_url.is_empty()
}

/// The permission level a thread really has when it asks for `level`; also `SpawnRequest::target_permission`, so an agent
/// cannot get around the user with a provider that asks nobody (`caps::decide` refuses `Full`).
pub fn permission_for(transport: Option<AgentTransport>, level: PermissionLevel) -> PermissionLevel {
    if asks_approval(transport) { level } else { PermissionLevel::Full }
}

/// What a live session is doing.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum LiveState {
    Starting,
    /// A turn runs or an approval is pending: never stopped by the cap or the idle sweep.
    Busy,
    Idle {
        since: Instant,
    },
}

/// One live session (a thread with a process starting or running).
#[derive(Debug, Clone)]
pub(crate) struct LiveEntry {
    pub provider: ProviderId,
    pub project_id: String,
    pub state: LiveState,
    /// Larger is more recently used.
    pub used: u64,
    /// When the idle sweep last found it in front of the user.
    pub watched: Option<Instant>,
    /// Asked to stop (cap or idle); no longer counted against the cap.
    pub stopping: bool,
    /// The provider process it runs in, once it started; sessions that share a process have the same one.
    pub pid: Option<u32>,
}

/// Where a new session finds room under `maxLiveSessions`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum CapPick {
    Room,
    /// Stop this least recently used idle session first.
    Stop(ThreadId),
    /// Every slot holds a busy (or starting) session.
    Full,
}

/// The live sessions of the service.
#[derive(Debug, Default)]
pub(crate) struct LiveSessions {
    pub entries: HashMap<ThreadId, LiveEntry>,
    next_use: u64,
    /// The idle sweep task runs.
    pub sweeping: bool,
}

impl LiveSessions {
    fn next_use(&mut self) -> u64 {
        self.next_use += 1;
        self.next_use
    }

    /// Room for a session of `me`: counts the sessions not asked to stop; at `max` the least recently used idle one
    /// is picked (and marked stopping).
    pub fn pick(&mut self, me: &ThreadId, max: usize) -> CapPick {
        let counted = self.entries.iter().filter(|(id, e)| *id != me && !e.stopping).count();
        if counted < max {
            return CapPick::Room;
        }
        let victim = self
            .entries
            .iter()
            .filter(|(id, e)| *id != me && !e.stopping && matches!(e.state, LiveState::Idle { .. }))
            .min_by_key(|(_, e)| e.used)
            .map(|(id, _)| id.clone());
        match victim {
            Some(id) => {
                if let Some(e) = self.entries.get_mut(&id) {
                    e.stopping = true;
                }
                CapPick::Stop(id)
            }
            None => CapPick::Full,
        }
    }

    /// Whether [`Self::pick`] would find neither room nor an idle session.
    pub fn is_full(&self, me: &ThreadId, max: usize) -> bool {
        let counted = || self.entries.iter().filter(|(id, e)| *id != me && !e.stopping);
        counted().count() >= max && !counted().any(|(_, e)| matches!(e.state, LiveState::Idle { .. }))
    }

    /// Records a starting session of `me`.
    pub fn insert(&mut self, me: &ThreadId, provider: ProviderId, project_id: String) {
        let used = self.next_use();
        self.entries.insert(
            me.clone(),
            LiveEntry { provider, project_id, state: LiveState::Starting, used, watched: None, stopping: false, pid: None },
        );
    }

    /// The state of `me`'s session (`None`: no session). A session that turns idle counts as used now.
    pub fn set_state(&mut self, me: &ThreadId, state: Option<LiveState>) {
        let Some(state) = state else {
            self.entries.remove(me);
            return;
        };
        let used = self.next_use();
        let Some(entry) = self.entries.get_mut(me) else { return };
        match (entry.state, state) {
            (LiveState::Idle { .. }, LiveState::Idle { .. }) => {}
            (_, LiveState::Idle { .. }) => {
                entry.state = state;
                entry.used = used;
            }
            _ => {
                entry.state = state;
                entry.stopping = false;
            }
        }
    }

    /// `me` was used (a message arrived).
    pub fn touch(&mut self, me: &ThreadId) {
        let used = self.next_use();
        if let Some(entry) = self.entries.get_mut(me) {
            entry.used = used;
        }
    }

    /// The sessions idle for at least `idle` at `now` (marked stopping). One of `watched` is in use while the user has it in
    /// front of them, though not for longer than [`KEPT_IN_FRONT`]: they may have left the computer.
    pub fn idle_due(&mut self, now: Instant, idle: Duration, watched: &HashSet<ThreadId>) -> Vec<ThreadId> {
        let mut due = Vec::new();
        for (id, entry) in &mut self.entries {
            let LiveState::Idle { since } = entry.state else { continue };
            if watched.contains(id) && now.saturating_duration_since(since) < KEPT_IN_FRONT {
                entry.watched = Some(now);
                continue;
            }
            let last = entry.watched.map_or(since, |watched| watched.max(since));
            if !entry.stopping && now.saturating_duration_since(last) >= idle {
                entry.stopping = true;
                due.push(id.clone());
            }
        }
        due
    }

    /// A session is starting or busy.
    pub fn any_busy(&self) -> bool {
        self.entries.values().any(|e| !matches!(e.state, LiveState::Idle { .. }))
    }

    /// The busy (or starting) sessions per provider.
    pub fn busy(&self) -> BTreeMap<String, usize> {
        let mut busy = BTreeMap::new();
        for entry in self.entries.values().filter(|e| !matches!(e.state, LiveState::Idle { .. })) {
            *busy.entry(entry.provider.as_str().to_string()).or_insert(0) += 1;
        }
        busy
    }

    pub fn of_provider(&self, provider: &ProviderId) -> Vec<ThreadId> {
        self.entries.iter().filter(|(_, e)| &e.provider == provider).map(|(id, _)| id.clone()).collect()
    }

    pub fn in_project(&self, project_id: &str) -> u32 {
        u32::try_from(self.entries.values().filter(|e| e.project_id == project_id).count()).unwrap_or(u32::MAX)
    }
}

/// Crash times per thread and the last automatic `continue` per thread (kept beyond the thread's actor).
#[derive(Debug, Default)]
pub(crate) struct PolicyState {
    crashes: HashMap<ThreadId, VecDeque<Instant>>,
    continued: HashMap<ThreadId, Instant>,
}

impl PolicyState {
    /// Records a crash at `now`; the number of crashes within `CRASH_WINDOW`, this one included.
    pub fn crash(&mut self, thread: &ThreadId, now: Instant) -> usize {
        let log = self.crashes.entry(thread.clone()).or_default();
        while log.front().is_some_and(|t| now.saturating_duration_since(*t) >= CRASH_WINDOW) {
            log.pop_front();
        }
        log.push_back(now);
        log.len()
    }

    pub fn clear_crashes(&mut self, thread: &ThreadId) {
        self.crashes.remove(thread);
    }

    /// Whether `thread` may get an automatic `continue` at `now` (and records it when so).
    pub fn may_continue(&mut self, thread: &ThreadId, now: Instant) -> bool {
        if self.continued.get(thread).is_some_and(|t| now.saturating_duration_since(*t) < AUTO_CONTINUE_EVERY) {
            return false;
        }
        self.continued.insert(thread.clone(), now);
        true
    }

    pub fn forget(&mut self, thread: &ThreadId) {
        self.crashes.remove(thread);
        self.continued.remove(thread);
    }
}

/// Why a provider version may not start a session.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum VersionGate {
    Blocked(BlockEntry),
    TooOld { min: String },
}

/// Blocked, then below `agent.minVersion`. An unknown version passes (it cannot be checked).
pub(crate) fn version_gate(
    d: Option<&ProviderDescriptor>,
    version: Option<&str>,
    entries: &[BlockEntry],
) -> Result<(), VersionGate> {
    let (Some(d), Some(version)) = (d, version) else { return Ok(()) };
    if let Some(entry) = blocked(entries, &d.id, version) {
        return Err(VersionGate::Blocked(entry.clone()));
    }
    if let Some(min) = d.agent.as_ref().and_then(|a| a.min_version.as_ref())
        && !meets_min(version, min)
    {
        return Err(VersionGate::TooOld { min: min.clone() });
    }
    Ok(())
}

/// The models of a Claude session (aliases the CLI takes, labels as the vendor names them).
pub fn claude_models() -> Vec<ModelInfo> {
    let aliases = [("default", "Default"), ("fable", "Fable"), ("opus", "Opus"), ("sonnet", "Sonnet"), ("haiku", "Haiku")];
    let model = |(id, label): (&str, &str)| ModelInfo {
        id: id.into(),
        label: label.into(),
        default: id == "default",
        ..ModelInfo::default()
    };
    aliases.map(model).into()
}

/// The UTC ms of the local midnight that starts the day of `now_ms` (the OS time zone).
pub fn local_midnight_ms(now_ms: i64) -> i64 {
    const DAY: i64 = 86_400_000;
    let now = now_ms as f64;
    let utc_of_wall = unimux_agents::conv::date::local_to_utc(now);
    let offset = if utc_of_wall.is_finite() { (now - utc_of_wall) as i64 } else { 0 };
    let wall_midnight = (now_ms + offset).div_euclid(DAY) * DAY;
    let midnight = unimux_agents::conv::date::local_to_utc(wall_midnight as f64);
    if midnight.is_finite() { midnight as i64 } else { wall_midnight - offset }
}

/// Agent spawns of `project_id` in the last minute and since local midnight (threads with `spawn.at`).
pub(crate) fn spawn_counts(threads: &[ChatThread], project_id: &str, now_ms: i64) -> (u32, u32) {
    let midnight = local_midnight_ms(now_ms);
    let (mut minute, mut today) = (0u32, 0u32);
    for spawn in threads.iter().filter(|t| t.project_id == project_id).filter_map(|t| t.spawn.as_ref()) {
        if spawn.at > now_ms - SPAWN_MINUTE_MS {
            minute += 1;
        }
        if spawn.at >= midnight {
            today += 1;
        }
    }
    (minute, today)
}

#[cfg(test)]
#[path = "policy_tests.rs"]
mod tests;
