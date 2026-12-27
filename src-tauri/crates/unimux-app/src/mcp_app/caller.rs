//! 1.3.0: who calls an app tool: a terminal cell (the token key is its ID) or an Agent mode thread (`thread:<threadId>`).

use serde_json::{Value, json};
use unimux_chat::adapter::PermissionLevel;
use unimux_chat::thread_rules::shown_title;
use unimux_chat::{AutomationOrigin, ChatThread, ThreadFilter};
use unimux_mcp::apptools::THREAD_ACTOR_PREFIX;
use unimux_mcp::service::model;

use super::AppBridge;
use crate::catalog_wiring::name_of_agent;
use crate::context::AppContext;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CallerKind {
    Cell,
    Thread,
}

/// The agent behind a call, as the groups need it.
#[derive(Debug, Clone, PartialEq)]
pub struct Caller {
    pub kind: CallerKind,
    /// The cell's or thread's own ID (a thread's without the prefix of its token key).
    pub id: String,
    /// What the dialogs call it: the cell's name, else its profile's; the thread's title, else its agent.
    pub name: String,
    pub color: Option<String>,
    pub project_id: Option<String>,
    /// How many agents stand between the user and this one (0: the user started it).
    pub depth: u32,
    pub provider: Option<String>,
    /// Of a terminal cell what the flags of its profile say ([`level_of_flags`]); `Ask` when they do not.
    pub permission: PermissionLevel,
    pub agent_ref: Option<String>,
    /// The routine that started the thread.
    pub routine: Option<String>,
    /// A routine or a workflow started the thread.
    pub automated: bool,
    /// The CLI's own session, when one started.
    pub session_id: Option<String>,
    pub user_started: bool,
    /// The worktree unimux made for it.
    pub worktree: Option<String>,
    /// The folder it was started in.
    pub dir: Option<String>,
}

fn text(v: Option<&Value>) -> Option<String> {
    v.and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()).map(str::to_string)
}

/// The caller behind a token key; `None` for a cell or thread that is gone (and for every thread while Agent mode is off).
pub async fn caller_of(bridge: &AppBridge, actor: &str) -> Option<Caller> {
    match actor.strip_prefix(THREAD_ACTOR_PREFIX) {
        Some(thread) => thread_caller(bridge, thread).await,
        None => cell_caller(&bridge.state(), actor),
    }
}

fn cell_caller(state: &Value, cell: &str) -> Option<Caller> {
    let (project, _, c) = model::find(state, cell)?;
    let profile = c
        .get("profileId")
        .and_then(|id| state.get("profiles")?.as_array()?.iter().find(|p| p.get("id") == Some(id)))
        .unwrap_or(&Value::Null);
    Some(Caller {
        kind: CallerKind::Cell,
        id: cell.to_string(),
        name: text(c.get("name")).or_else(|| text(profile.get("name"))).unwrap_or_else(|| cell.to_string()),
        color: text(c.get("color")),
        project_id: text(project.get("id")),
        depth: 0,
        provider: text(profile.get("cli")),
        permission: level_of_profile(profile).unwrap_or(PermissionLevel::Ask),
        agent_ref: text(c.get("agentRef")),
        routine: None,
        automated: false,
        session_id: text(c.pointer("/session/id")),
        user_started: true,
        worktree: text(c.pointer("/worktree/path")),
        dir: text(c.get("dir")),
    })
}

/// The permission level the flags of a profile give its CLI.
pub(crate) fn level_of_profile(profile: &Value) -> Option<PermissionLevel> {
    level_of_flags(profile.get("cli").and_then(Value::as_str).unwrap_or_default(), profile.get("args")?.as_str()?)
}

/// `None` when the flags of `cli` do not say it. A quoted text is one word, so what a prompt in it mentions is no flag.
fn level_of_flags(cli: &str, args: &str) -> Option<PermissionLevel> {
    const FULL: [&str; 8] = [
        "--dangerously-skip-permissions",
        "--yolo",
        "--dangerously-bypass-approvals-and-sandbox",
        "--allow-all-tools",
        "--allow-all",
        "bypassPermissions",
        "danger-full-access",
        "yolo",
    ];
    const AUTO: [&str; 3] = ["--full-auto", "acceptEdits", "auto_edit"];
    // The names that mean something else in other CLIs.
    let own_full: &[&str] = match cli {
        "gemini" | "qwen" => &["-y"],
        "kimi" => &["-y", "--yes", "--auto-approve", "--afk"],
        "cursor" => &["--force", "-f"],
        _ => &[],
    };
    let mut quote = None;
    let words = args.split(|c: char| {
        match quote {
            Some(open) if open == c => quote = None,
            None if matches!(c, '"' | '\'') => quote = Some(c),
            _ => {}
        }
        quote.is_none() && c.is_whitespace()
    });
    // `--flag=value` and `key="value"` name the level after the last `=`.
    let words: Vec<&str> =
        words.map(|word| word.rsplit('=').next().unwrap_or(word).trim_matches(|c| matches!(c, '"' | '\''))).collect();
    let has = |names: &[&str]| words.iter().any(|word| names.contains(word));
    if has(&FULL) || has(own_full) {
        Some(PermissionLevel::Full)
    } else if has(&AUTO) {
        Some(PermissionLevel::Auto)
    } else {
        None
    }
}

/// The program that runs in a cell, as the user named its profile: an agent may give its cell any name, and not this one.
pub fn cell_program(state: &Value, cell: &str) -> Option<String> {
    let (_, _, c) = model::find(state, cell)?;
    let id = c.get("profileId")?;
    let profile = state.get("profiles")?.as_array()?.iter().find(|p| p.get("id") == Some(id))?;
    text(profile.get("name")).or_else(|| text(profile.get("cli")))
}

/// What the dialogs call a cell; `None` for one that is gone.
pub fn cell_name(state: &Value, cell: &str) -> Option<String> {
    cell_caller(state, cell).map(|c| c.name)
}

/// What the dialogs call a thread: its title, else its agent.
pub fn thread_name(ctx: &AppContext, t: &ChatThread) -> String {
    match shown_title(t) {
        "" => name_of_agent(ctx, &t.agent_ref),
        title => title.to_string(),
    }
}

async fn thread_caller(bridge: &AppBridge, id: &str) -> Option<Caller> {
    let t = threads(bridge, None).await.into_iter().find(|t| t.id.0 == id)?;
    let ctx = bridge.ctx().ok()?;
    Some(Caller {
        kind: CallerKind::Thread,
        name: thread_name(&ctx, &t),
        id: t.id.0,
        color: None,
        project_id: Some(t.project_id).filter(|p| !p.is_empty()),
        depth: t.spawn.as_ref().map_or(0, |s| s.depth),
        provider: Some(t.provider.as_str().to_string()),
        permission: t.permission,
        agent_ref: Some(t.agent_ref),
        automated: t.automation.is_some(),
        routine: t.automation.and_then(|origin| match origin {
            AutomationOrigin::Routine { routine_id, .. } => Some(routine_id),
            _ => None,
        }),
        session_id: t.provider_session_id,
        user_started: t.spawn.is_none(),
        worktree: t.worktree.map(|w| w.path).filter(|p| !p.is_empty()),
        dir: Some(t.cwd).filter(|d| !d.is_empty()),
    })
}

/// The threads of a project (of every project without one), archived ones included, newest first; none while Agent mode is
/// off.
pub(super) async fn threads(bridge: &AppBridge, project_id: Option<&str>) -> Vec<ChatThread> {
    let filter = ThreadFilter { project_id: project_id.map(str::to_string), include_archived: true, ..ThreadFilter::default() };
    let list = bridge.core("chat:list", vec![json!(filter)]).await.unwrap_or(Value::Null);
    serde_json::from_value(list).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_cell_asks_unless_its_flags_say_more() {
        use PermissionLevel::{Auto, Full};
        let claude = [
            ("", None),
            ("--verbose --permission-mode plan", None),
            ("--append-system-prompt \"never use --yolo here\"", None),
            ("--verbose --dangerously-skip-permissions", Some(Full)),
            ("--permission-mode=bypassPermissions", Some(Full)),
            ("--permission-mode acceptEdits", Some(Auto)),
            ("--yolo", Some(Full)),
            ("--sandbox danger-full-access", Some(Full)),
            ("--permission-mode \"bypassPermissions\"", Some(Full)),
            ("-c 'sandbox_mode=\"danger-full-access\"'", Some(Full)),
            ("--approval-mode yolo", Some(Full)),
            ("--full-auto", Some(Auto)),
            ("-y -f --force", None),
        ];
        let others = [
            ("gemini", "--model pro -y", Some(Full)),
            ("qwen", "-y", Some(Full)),
            ("kimi", "-y", Some(Full)),
            ("kimi", "--yes", Some(Full)),
            ("kimi", "--auto-approve", Some(Full)),
            ("kimi", "--afk", Some(Full)),
            ("qwen", "--yes", None),
            ("copilot", "--allow-all", Some(Full)),
            ("copilot", "--allow-all-urls", None),
            ("cursor", "--force", Some(Full)),
            ("cursor", "-f", Some(Full)),
            ("cursor", "-y", None),
            ("gemini", "-f", None),
        ];
        for (cli, args, level) in claude.map(|(args, level)| ("claude", args, level)).into_iter().chain(others) {
            assert_eq!(level_of_flags(cli, args), level, "{cli} {args}");
            let state = json!({ "projects": [{ "id": "p", "tabs": [{ "id": "g", "cells": [{ "id": "c", "profileId": "x" }] }] }],
                "profiles": [{ "id": "x", "name": "X", "cli": cli, "args": args }] });
            let caller = cell_caller(&state, "c").unwrap();
            assert_eq!(caller.permission, level.unwrap_or(PermissionLevel::Ask), "{cli} {args}");
        }
    }
}
