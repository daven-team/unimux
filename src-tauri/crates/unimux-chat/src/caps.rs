//! Spawn caps (spec 5.5.14): the pure decision whether an agent may start another session. Agent requests are checked
//! against the pause switch, the permission ceiling, the depth limit, the per-project cap and the spawn rates; what passes
//! may still need the user's confirmation. User starts are only stopped by the pause (they are bounded by
//! `maxLiveSessions` elsewhere).

use serde::{Deserialize, Serialize};
use unimux_providers::ProviderId;

use crate::adapter::PermissionLevel;
use crate::settings::SpawnCaps;

/// Who holds a provider session: a terminal cell or a chat thread (`{ "cell": id }` / `{ "thread": id }`).
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SessionOwner {
    Cell(String),
    Thread(String),
}

/// The agent session asking for a new one. Depth 0 is a session the user started.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Requester {
    pub owner: SessionOwner,
    pub depth: u32,
    pub provider: ProviderId,
    pub permission: PermissionLevel,
    /// `None` for a session outside every project: each project is another one then.
    #[serde(default)]
    pub project_id: Option<String>,
}

/// A request to start a session; `requester: None` is the user.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpawnRequest {
    pub project_id: String,
    pub requester: Option<Requester>,
    pub target_provider: ProviderId,
    pub target_permission: PermissionLevel,
}

/// Counts of the project the request is for: live agent-started sessions and agent spawns in the last minute and today.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveCounts {
    pub live_in_project: u32,
    pub spawns_last_minute: u32,
    pub spawns_today: u32,
}

/// Why the user has to confirm an agent request.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ConfirmReason {
    /// The requester was itself started by an agent (depth 1 or more).
    NonRootRequester,
    /// The new session runs another provider than the requester.
    OtherProvider,
    /// The new session gets a higher permission level than the requester has.
    HigherPermission,
    /// The new session would be at depth 2.
    DepthTwo,
    /// The new session works in another project than the requester.
    OtherProject,
}

/// Why an agent request is refused.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RefuseReason {
    ProjectCap,
    DepthLimit,
    RateMinute,
    RateDay,
    Paused,
    FullFromAgent,
    /// The agents did all that one message of the user may lead to (`caps.perRequest`).
    RequestCap,
}

/// The outcome of [`decide`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CapDecision {
    Allow,
    Confirm(Vec<ConfirmReason>),
    Refuse(RefuseReason),
}

/// The deepest session an agent chain may reach, whatever `max_depth` says.
const DEPTH_CEILING: u32 = 2;

/// Checks a spawn request against the caps. Order: pause, user start, Full from an agent, depth, project cap, rate per
/// minute, rate per day; a request that passes needs confirmation for every reason that applies.
pub fn decide(req: &SpawnRequest, live: &LiveCounts, caps: &SpawnCaps, paused: bool) -> CapDecision {
    if paused {
        return CapDecision::Refuse(RefuseReason::Paused);
    }
    let Some(by) = &req.requester else {
        return CapDecision::Allow;
    };
    if req.target_permission == PermissionLevel::Full {
        return CapDecision::Refuse(RefuseReason::FullFromAgent);
    }
    let depth = by.depth.saturating_add(1);
    if depth > caps.max_depth || depth > DEPTH_CEILING {
        return CapDecision::Refuse(RefuseReason::DepthLimit);
    }
    if live.live_in_project >= caps.per_project {
        return CapDecision::Refuse(RefuseReason::ProjectCap);
    }
    if live.spawns_last_minute >= caps.per_minute {
        return CapDecision::Refuse(RefuseReason::RateMinute);
    }
    if live.spawns_today >= caps.per_day {
        return CapDecision::Refuse(RefuseReason::RateDay);
    }
    let mut reasons = Vec::new();
    if by.depth >= 1 {
        reasons.push(ConfirmReason::NonRootRequester);
    }
    if req.target_provider != by.provider {
        reasons.push(ConfirmReason::OtherProvider);
    }
    if req.target_permission > by.permission {
        reasons.push(ConfirmReason::HigherPermission);
    }
    if depth == 2 {
        reasons.push(ConfirmReason::DepthTwo);
    }
    if by.project_id.as_deref() != Some(&req.project_id) {
        reasons.push(ConfirmReason::OtherProject);
    }
    if reasons.is_empty() { CapDecision::Allow } else { CapDecision::Confirm(reasons) }
}

/// [`decide`] for a message to an agent without a chat: it starts one, so every cap of a start holds. Only that the agent runs on
/// another provider is no question: agents talk like people of one team.
pub fn decide_first_message(req: &SpawnRequest, live: &LiveCounts, caps: &SpawnCaps, paused: bool) -> CapDecision {
    match decide(req, live, caps, paused) {
        CapDecision::Confirm(mut reasons) => {
            reasons.retain(|reason| *reason != ConfirmReason::OtherProvider);
            if reasons.is_empty() { CapDecision::Allow } else { CapDecision::Confirm(reasons) }
        }
        decided => decided,
    }
}

/// So many messages of agents may go out in one project, per minute and per day. One to a chat that is there is no start, so it
/// does not use up the caps of those; what ends a talk without the user is `talk::MAX_CHAIN`.
pub const MESSAGES_PER_MINUTE: u32 = 30;
pub const MESSAGES_PER_DAY: u32 = 1000;

/// [`decide`] for a message to a chat that is there. Agents talk like people of one team, so who started them and their provider
/// do not count: only what the message would give the sender beyond what it has. `live`: the messages of the project.
pub fn decide_message(req: &SpawnRequest, live: &LiveCounts, paused: bool) -> CapDecision {
    use PermissionLevel::Full;
    if paused {
        return CapDecision::Refuse(RefuseReason::Paused);
    }
    let Some(by) = &req.requester else {
        return CapDecision::Allow;
    };
    // The chat got its level from the user.
    if req.target_permission == Full && by.permission < Full {
        return CapDecision::Refuse(RefuseReason::FullFromAgent);
    }
    if live.spawns_last_minute >= MESSAGES_PER_MINUTE {
        return CapDecision::Refuse(RefuseReason::RateMinute);
    }
    if live.spawns_today >= MESSAGES_PER_DAY {
        return CapDecision::Refuse(RefuseReason::RateDay);
    }
    let mut reasons = Vec::new();
    if req.target_permission > by.permission {
        reasons.push(ConfirmReason::HigherPermission);
    }
    if by.project_id.as_deref() != Some(&req.project_id) {
        reasons.push(ConfirmReason::OtherProject);
    }
    if reasons.is_empty() { CapDecision::Allow } else { CapDecision::Confirm(reasons) }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn caps() -> SpawnCaps {
        SpawnCaps { per_project: 8, max_depth: 2, per_minute: 6, per_day: 60, per_request: 30 }
    }
    fn live(p: u32, m: u32, d: u32) -> LiveCounts {
        LiveCounts { live_in_project: p, spawns_last_minute: m, spawns_today: d }
    }
    fn agent(depth: u32, provider: &str, permission: PermissionLevel) -> Requester {
        Requester {
            owner: SessionOwner::Thread("t".into()),
            depth,
            provider: ProviderId::new(provider).unwrap(),
            permission,
            project_id: Some("p".into()),
        }
    }
    fn req(by: Option<Requester>, provider: &str, permission: PermissionLevel) -> SpawnRequest {
        SpawnRequest {
            project_id: "p".into(),
            requester: by,
            target_provider: ProviderId::new(provider).unwrap(),
            target_permission: permission,
        }
    }
    use PermissionLevel::*;

    #[test]
    fn the_user_is_only_stopped_by_the_pause() {
        assert_eq!(decide(&req(None, "codex", Full), &live(50, 50, 500), &caps(), false), CapDecision::Allow);
        assert_eq!(decide(&req(None, "codex", Ask), &live(0, 0, 0), &caps(), true), CapDecision::Refuse(RefuseReason::Paused));
    }

    #[test]
    fn refusals_come_in_order() {
        let r = |by, p, l: LiveCounts, c: SpawnCaps| decide(&req(Some(by), "claude", p), &l, &c, false);
        assert_eq!(r(agent(0, "claude", Full), Full, live(0, 0, 0), caps()), CapDecision::Refuse(RefuseReason::FullFromAgent));
        assert_eq!(r(agent(2, "claude", Ask), Ask, live(0, 0, 0), caps()), CapDecision::Refuse(RefuseReason::DepthLimit));
        assert_eq!(
            r(agent(1, "claude", Ask), Ask, live(0, 0, 0), SpawnCaps { max_depth: 1, ..caps() }),
            CapDecision::Refuse(RefuseReason::DepthLimit)
        );
        assert_eq!(r(agent(0, "claude", Ask), Ask, live(8, 0, 0), caps()), CapDecision::Refuse(RefuseReason::ProjectCap));
        assert_eq!(r(agent(0, "claude", Ask), Ask, live(0, 6, 6), caps()), CapDecision::Refuse(RefuseReason::RateMinute));
        assert_eq!(r(agent(0, "claude", Ask), Ask, live(0, 0, 60), caps()), CapDecision::Refuse(RefuseReason::RateDay));
    }

    /// Whoever started the sender and whatever it runs on: colleagues write to each other without a question.
    #[test]
    fn a_message_is_only_about_what_it_would_give_the_sender() {
        let r = |by, p| decide_message(&req(Some(by), "codex", p), &live(50, 29, 999), false);
        for depth in [0, 1, 2, 5] {
            assert_eq!(r(agent(depth, "claude", Auto), Auto), CapDecision::Allow, "{depth}");
        }
        assert_eq!(r(agent(0, "claude", Ask), Auto), CapDecision::Confirm(vec![ConfirmReason::HigherPermission]));
        assert_eq!(r(agent(0, "claude", Full), Full), CapDecision::Allow, "it gains nothing");
        assert_eq!(r(agent(0, "claude", Auto), Full), CapDecision::Refuse(RefuseReason::FullFromAgent));
        let elsewhere = Requester { project_id: Some("other".into()), ..agent(1, "claude", Auto) };
        assert_eq!(r(elsewhere, Auto), CapDecision::Confirm(vec![ConfirmReason::OtherProject]));
        let much = |m, d, paused| decide_message(&req(Some(agent(0, "claude", Auto)), "claude", Auto), &live(0, m, d), paused);
        assert_eq!(much(30, 30, false), CapDecision::Refuse(RefuseReason::RateMinute));
        assert_eq!(much(0, 1000, false), CapDecision::Refuse(RefuseReason::RateDay));
        assert_eq!(much(0, 0, true), CapDecision::Refuse(RefuseReason::Paused));
    }

    /// It starts an agent: only another provider is no question.
    #[test]
    fn the_first_message_to_an_agent_keeps_the_caps_of_a_start() {
        use ConfirmReason::*;
        let r = |by, p, l| decide_first_message(&req(Some(by), "codex", p), &l, &caps(), false);
        assert_eq!(r(agent(0, "claude", Auto), Auto, live(7, 5, 59)), CapDecision::Allow);
        assert_eq!(r(agent(0, "claude", Ask), Auto, live(0, 0, 0)), CapDecision::Confirm(vec![HigherPermission]));
        assert_eq!(r(agent(1, "claude", Auto), Auto, live(0, 0, 0)), CapDecision::Confirm(vec![NonRootRequester, DepthTwo]));
        for (by, p, l, why) in [
            (agent(2, "claude", Auto), Auto, live(0, 0, 0), RefuseReason::DepthLimit),
            (agent(0, "claude", Auto), Auto, live(8, 0, 0), RefuseReason::ProjectCap),
            (agent(0, "claude", Auto), Auto, live(0, 6, 6), RefuseReason::RateMinute),
            (agent(0, "claude", Auto), Auto, live(0, 0, 60), RefuseReason::RateDay),
            (agent(0, "claude", Full), Full, live(0, 0, 0), RefuseReason::FullFromAgent),
        ] {
            assert_eq!(r(by, p, l), CapDecision::Refuse(why));
        }
        let paused = decide_first_message(&req(Some(agent(0, "claude", Auto)), "codex", Auto), &live(0, 0, 0), &caps(), true);
        assert_eq!(paused, CapDecision::Refuse(RefuseReason::Paused));
    }

    #[test]
    fn confirmations_collect_every_reason() {
        use ConfirmReason::*;
        assert_eq!(
            decide(&req(Some(agent(0, "claude", Ask)), "codex", Auto), &live(0, 0, 0), &caps(), false),
            CapDecision::Confirm(vec![OtherProvider, HigherPermission])
        );
        assert_eq!(
            decide(&req(Some(agent(1, "claude", Auto)), "claude", Auto), &live(0, 0, 0), &caps(), false),
            CapDecision::Confirm(vec![NonRootRequester, DepthTwo])
        );
        assert_eq!(
            decide(&req(Some(agent(0, "claude", Auto)), "claude", Ask), &live(7, 5, 59), &caps(), false),
            CapDecision::Allow
        );
        for project_id in [Some("other".to_string()), None] {
            let elsewhere = Requester { project_id, ..agent(0, "claude", Auto) };
            assert_eq!(
                decide(&req(Some(elsewhere), "claude", Ask), &live(0, 0, 0), &caps(), false),
                CapDecision::Confirm(vec![OtherProject])
            );
        }
    }
}
