//! Conductor channels: a lead agent and its members work on one conversation of the user. [`route_message`] decides without a
//! turn of the lead who gets a message, [`ChannelStore`] keeps the channels in `<data>/chat/channels.json`. The TS mirror of
//! the channel is in `src/shared/conductor.ts`.
use std::io;
use std::path::{Path, PathBuf};

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use unimux_core::atomic_write::{AtomicWriteOptions, atomic_write};

use crate::adapter::{ChatError, ChatErrorCode};
use crate::settings::clamp;
use crate::store::{keep_aside, retry_transient};

/// The `version` of `channels.json` this build writes and reads.
const CHANNELS_VERSION: u64 = 1;
const MAX_MEMBERS: usize = 12;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConductorChannel {
    pub id: String,
    pub name: String,
    pub project_id: String,
    pub lead_agent_ref: String,
    pub member_agent_refs: Vec<String>,
    /// How many members work at once.
    pub max_parallel: u32,
    /// How many tasks the lead may hand out for one message of the user.
    pub max_auto_assignments_per_request: u32,
}

/// A task of the channel that is not closed yet.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OpenTask {
    pub task_id: String,
    pub member_ref: String,
}

/// Who gets a message of the user.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RouteDecision {
    /// These members, by their refs.
    Members(Vec<String>),
    /// Every member.
    All,
    /// The lead, which decides in a turn of its own.
    Lead,
}

/// The name in an agent ref: `project:p1:code-reviewer` is `code-reviewer`.
pub fn agent_name(agent_ref: &str) -> &str {
    agent_ref.rsplit(':').next().unwrap_or(agent_ref)
}

/// Where a message to `channel` goes; `available` are the members that are free. The first rule that applies wins: the
/// mentions the text starts with, the only open task, the only free member, the lead. A mention nobody or more than one
/// member answers to is no reason to guess: all mentions are ignored then.
pub fn route_message(text: &str, channel: &ConductorChannel, open_tasks: &[OpenTask], available: &[String]) -> RouteDecision {
    if let Some(decision) = route_mentions(&leading_mentions(text), &channel.member_agent_refs) {
        return decision;
    }
    if let [task] = open_tasks {
        return RouteDecision::Members(vec![task.member_ref.clone()]);
    }
    if let [member] = available {
        return RouteDecision::Members(vec![member.clone()]);
    }
    RouteDecision::Lead
}

/// The names of the `@name` words `text` starts with, separated by spaces or commas.
fn leading_mentions(text: &str) -> Vec<&str> {
    let separator = |c: char| c.is_whitespace() || c == ',';
    let words = text.split(separator).filter(|word| !word.is_empty());
    // "@reviewer: look" means the reviewer too; no agent name ends with punctuation.
    words.map_while(|word| word.strip_prefix('@')).map(|name| name.trim_end_matches([':', ';', '.', '!', '?'])).collect()
}

fn route_mentions(mentions: &[&str], members: &[String]) -> Option<RouteDecision> {
    let (mut all, mut to) = (false, Vec::new());
    for mention in mentions {
        let name = mention_key(mention);
        if name == "wszyscy" || name == "all" {
            all = true;
            continue;
        }
        let mut matching = members.iter().filter(|member| mention_key(agent_name(member)) == name);
        let (Some(member), None) = (matching.next(), matching.next()) else { return None };
        if !to.contains(member) {
            to.push(member.clone());
        }
    }
    match (all, to.is_empty()) {
        (true, _) => Some(RouteDecision::All),
        (false, false) => Some(RouteDecision::Members(to)),
        (false, true) => None,
    }
}

/// A name as mentions compare it: without case, `-`, `_` and spaces.
fn mention_key(name: &str) -> String {
    name.chars().filter(|c| !matches!(c, '-' | '_') && !c.is_whitespace()).flat_map(char::to_lowercase).collect()
}

/// A channel from the window or the file: numbers floored and clamped (1-8, default 2; 1-16, default 8), at most 12 members,
/// each once and never the lead. `None` without an id, a name, a project, a lead or a member. The same rules as
/// `normalizeConductorChannel` in `src/shared/conductor.ts`.
pub fn normalize_channel(v: &Value) -> Option<ConductorChannel> {
    let text = |key: &str| Some(v.get(key)?.as_str()?.trim()).filter(|s| !s.is_empty()).map(str::to_string);
    let lead_agent_ref = text("leadAgentRef")?;
    let mut members: Vec<String> = Vec::new();
    for member in v.get("memberAgentRefs")?.as_array()?.iter().filter_map(Value::as_str).map(str::trim) {
        let taken = member.is_empty() || member == lead_agent_ref || members.iter().any(|m| m == member);
        if !taken && members.len() < MAX_MEMBERS {
            members.push(member.to_string());
        }
    }
    if members.is_empty() {
        return None;
    }
    Some(ConductorChannel {
        id: text("id")?,
        name: text("name")?,
        project_id: text("projectId")?,
        lead_agent_ref,
        member_agent_refs: members,
        max_parallel: clamp(v.get("maxParallel"), 1, 8, 2),
        max_auto_assignments_per_request: clamp(v.get("maxAutoAssignmentsPerRequest"), 1, 16, 8),
    })
}

/// The channels in `<data>/chat/channels.json` (`{ "version": 1, "channels": [...] }`), written with every change. One store
/// per file: it reads the file once.
pub struct ChannelStore {
    path: PathBuf,
    channels: Mutex<Vec<ConductorChannel>>,
    /// Why the file must stay as it is.
    read_only: Option<&'static str>,
}

impl ChannelStore {
    /// Reads the file; a missing one gives no channels. The file of a newer version is shown as far as it can be read and
    /// never written. A damaged one is kept aside as `channels.json.unreadable-<ms>`, and one that can be neither read nor
    /// kept aside is not written either.
    pub fn open(path: PathBuf) -> ChannelStore {
        let (channels, read_only) = read_channels(&path);
        ChannelStore { path, channels: Mutex::new(channels), read_only }
    }

    pub fn list(&self, project_id: Option<&str>) -> Vec<ConductorChannel> {
        let channels = self.channels.lock();
        channels.iter().filter(|c| project_id.is_none_or(|p| p == c.project_id)).cloned().collect()
    }

    pub fn get(&self, id: &str) -> Option<ConductorChannel> {
        self.channels.lock().iter().find(|c| c.id == id).cloned()
    }

    /// Adds the channel or replaces the one with its id; answers it as saved ([`normalize_channel`]). Blocks on the disk.
    pub fn save(&self, channel: ConductorChannel) -> Result<ConductorChannel, ChatError> {
        let channel = normalize_channel(&json!(channel))
            .ok_or_else(|| ChatError::new(ChatErrorCode::Refused, "a channel needs a name, a project, a lead and a member"))?;
        self.change(|channels| match channels.iter_mut().find(|c| c.id == channel.id) {
            Some(saved) => *saved = channel.clone(),
            None => channels.push(channel.clone()),
        })?;
        Ok(channel)
    }

    /// A channel that is not there counts as removed. Blocks on the disk.
    pub fn remove(&self, id: &str) -> Result<(), ChatError> {
        self.change(|channels| channels.retain(|c| c.id != id))
    }

    /// Applies `edit` once it is on the disk.
    fn change(&self, edit: impl FnOnce(&mut Vec<ConductorChannel>)) -> Result<(), ChatError> {
        if let Some(reason) = self.read_only {
            return Err(ChatError::new(ChatErrorCode::Refused, reason));
        }
        let mut channels = self.channels.lock();
        let mut next = channels.clone();
        edit(&mut next);
        if next != *channels {
            write_channels(&self.path, &next)
                .map_err(|e| ChatError::new(ChatErrorCode::Failed, format!("channels.json was not saved: {e}")))?;
            *channels = next;
        }
        Ok(())
    }
}

fn write_channels(path: &Path, channels: &[ConductorChannel]) -> io::Result<()> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let file = serde_json::to_vec_pretty(&json!({ "version": CHANNELS_VERSION, "channels": channels }))?;
    atomic_write(path, &file, &AtomicWriteOptions::default())
}

/// The channels of the file and why it must not be written.
fn read_channels(path: &Path) -> (Vec<ConductorChannel>, Option<&'static str>) {
    const UNREADABLE: &str = "channels.json cannot be read, so it is not changed";
    let raw = match retry_transient(|| std::fs::read(path)) {
        Ok(raw) => raw,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return (Vec::new(), None),
        Err(_) => return (Vec::new(), Some(UNREADABLE)),
    };
    let file: Value = serde_json::from_slice(&raw).unwrap_or_default();
    let entries = file.get("channels").and_then(Value::as_array);
    let channels: Vec<_> = entries.into_iter().flatten().filter_map(normalize_channel).collect();
    let version = file.get("version").and_then(Value::as_u64);
    if version.is_some_and(|v| v > CHANNELS_VERSION) {
        return (channels, Some("channels.json was saved by a newer unimux"));
    }
    let known = version == Some(CHANNELS_VERSION) && entries.is_some();
    if known && entries.map(Vec::len) == Some(channels.len()) {
        return (channels, None);
    }
    // With some channels read the file stays in place next to its copy.
    let kept = keep_aside(path, !channels.is_empty());
    (channels, kept.err().map(|_| UNREADABLE))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ch() -> ConductorChannel {
        ConductorChannel {
            id: "c".into(),
            name: "Team".into(),
            project_id: "p".into(),
            lead_agent_ref: "unimux:lead".into(),
            member_agent_refs: vec!["unimux:reviewer".into(), "project:p:tester".into(), "builtin:codex".into()],
            max_parallel: 2,
            max_auto_assignments_per_request: 8,
        }
    }

    fn members(refs: &[&str]) -> RouteDecision {
        RouteDecision::Members(refs.iter().map(|r| r.to_string()).collect())
    }

    #[test]
    fn mentions_route_to_members() {
        let both = members(&["unimux:reviewer", "project:p:tester"]);
        assert_eq!(route_message("@Reviewer, @tester please check", &ch(), &[], &[]), both);
        assert_eq!(route_message("@wszyscy status?", &ch(), &[], &[]), RouteDecision::All);
        assert_eq!(route_message("@all status?", &ch(), &[], &[]), RouteDecision::All);
    }

    #[test]
    fn mentions_ignore_case_dashes_and_punctuation() {
        let mut channel = ch();
        channel.member_agent_refs.push("user:code-reviewer".into());
        for text in ["@CodeReviewer look", "@code_reviewer: look", " @Code-Reviewer,@codereviewer\nlook"] {
            assert_eq!(route_message(text, &channel, &[], &[]), members(&["user:code-reviewer"]), "{text}");
        }
        assert_eq!(route_message("@ all", &channel, &[], &[]), RouteDecision::Lead);
    }

    #[test]
    fn unknown_or_ambiguous_mention_goes_to_lead() {
        assert_eq!(route_message("@rev look", &ch(), &[], &[]), RouteDecision::Lead);
        let mut twin = ch();
        twin.member_agent_refs.push("user:tester".into());
        assert_eq!(route_message("@tester go", &twin, &[], &[]), RouteDecision::Lead);
        assert_eq!(route_message("@reviewer @tester go", &twin, &[], &[]), RouteDecision::Lead);
        assert_eq!(route_message("@all @rev go", &twin, &[], &[]), RouteDecision::Lead);
    }

    #[test]
    fn mention_in_the_middle_is_not_routing() {
        assert_eq!(route_message("ask @Reviewer later", &ch(), &[], &[]), RouteDecision::Lead);
    }

    #[test]
    fn follow_up_and_single_available() {
        let open = [OpenTask { task_id: "t".into(), member_ref: "builtin:codex".into() }];
        let (reviewer, codex) = ("unimux:reviewer".to_string(), "builtin:codex".to_string());
        assert_eq!(route_message("and the tests?", &ch(), &open, &[]), members(&["builtin:codex"]));
        assert_eq!(route_message("next", &ch(), &[], std::slice::from_ref(&reviewer)), members(&["unimux:reviewer"]));
        assert_eq!(route_message("next", &ch(), &[], &[reviewer, codex]), RouteDecision::Lead);
    }

    #[test]
    fn normalize_clamps_and_drops_the_lead_from_members() {
        let c = normalize_channel(&json!({
            "id": "c", "name": "T", "projectId": "p", "leadAgentRef": "unimux:a",
            "memberAgentRefs": ["unimux:a", "unimux:b", "unimux:b"], "maxParallel": 40, "maxAutoAssignmentsPerRequest": 0,
        }))
        .unwrap();
        assert_eq!(
            (c.member_agent_refs, c.max_parallel, c.max_auto_assignments_per_request),
            (vec!["unimux:b".to_string()], 8, 1)
        );
    }

    #[test]
    fn normalize_defaults_and_refuses_incomplete_channels() {
        let full = json!({ "id": "c", "name": "T", "projectId": "p", "leadAgentRef": "unimux:a", "memberAgentRefs": ["user:b"] });
        let c = normalize_channel(&full).unwrap();
        assert_eq!((c.max_parallel, c.max_auto_assignments_per_request), (2, 8));
        for key in ["id", "name", "projectId", "leadAgentRef", "memberAgentRefs"] {
            let mut without = full.clone();
            without[key] = json!("");
            assert_eq!(normalize_channel(&without), None, "{key}");
        }
        let mut crowd = full;
        crowd["memberAgentRefs"] = (0..20).map(|n| json!(format!("user:m{n}"))).collect();
        assert_eq!(normalize_channel(&crowd).unwrap().member_agent_refs.len(), 12);
    }

    #[test]
    fn store_round_trip_and_newer_version_is_read_only() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("channels.json");
        let store = ChannelStore::open(path.clone());
        store.save(ch()).unwrap();
        assert_eq!(ChannelStore::open(path.clone()).list(Some("p")).len(), 1);
        let newer = json!({ "version": 2, "channels": [ch()], "extra": true }).to_string();
        std::fs::write(&path, &newer).unwrap();
        let store = ChannelStore::open(path.clone());
        assert_eq!(store.list(None), [ch()]);
        assert_eq!(store.save(ch()).unwrap_err().code, ChatErrorCode::Refused);
        assert_eq!(store.remove("c").unwrap_err().code, ChatErrorCode::Refused);
        assert_eq!(std::fs::read_to_string(&path).unwrap(), newer);
    }

    #[test]
    fn store_replaces_lists_by_project_and_removes() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("chat").join("channels.json");
        let store = ChannelStore::open(path.clone());
        store.save(ch()).unwrap();
        store.save(ConductorChannel { id: "d".into(), project_id: "q".into(), ..ch() }).unwrap();
        let renamed = store.save(ConductorChannel { name: "Crew".into(), max_parallel: 99, ..ch() }).unwrap();
        assert_eq!((renamed.name.as_str(), renamed.max_parallel), ("Crew", 8));
        assert_eq!(store.get("c"), Some(renamed.clone()));
        assert_eq!((store.list(Some("p")), store.list(None).len()), (vec![renamed], 2));
        store.remove("c").unwrap();
        store.remove("c").unwrap();
        assert_eq!(ChannelStore::open(path).list(None).iter().map(|c| c.id.as_str()).collect::<Vec<_>>(), ["d"]);
    }

    #[test]
    fn damaged_files_are_kept_aside() {
        let readable = json!({ "version": 1, "channels": [ch(), { "id": 5 }] }).to_string();
        for (body, left) in [("{ not json", 0), (r#"{"channels":[]}"#, 0), (readable.as_str(), 1)] {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("channels.json");
            std::fs::write(&path, body).unwrap();
            let store = ChannelStore::open(path);
            assert_eq!(store.list(None).len(), left, "{body}");
            store.save(ConductorChannel { id: "new".into(), ..ch() }).unwrap();
            let files = std::fs::read_dir(dir.path()).unwrap().map(|f| f.unwrap().path());
            let aside: Vec<_> = files.filter(|p| p.to_string_lossy().contains("channels.json.unreadable-")).collect();
            assert_eq!(aside.len(), 1, "{body}");
            assert_eq!(std::fs::read_to_string(&aside[0]).unwrap(), body);
        }
    }
}
