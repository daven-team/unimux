//! 1.3.1: which group of accounts a cell or a chat works with, and its start on one of them ([`unimux_accounts::groups`]).
//! There is one sign-in for each of Claude Code and Codex, so before some work with a group starts, an account of the group
//! becomes the one in use. Work of others that would go along to another account keeps it from that.

use std::sync::Arc;
use std::time::Duration;

use serde_json::Value;
use unimux_accounts::auto_switch::{AutoSwitchSettings, main_card};
use unimux_accounts::groups::{GroupStart, group_by_id};
use unimux_accounts::usage::types::Provider;
use unimux_chat::{ChatThread, Refusal, ThreadStatus};

use crate::context::AppContext;

/// `{group}`, `{count}`.
pub const OTHERS_WORK: &str = "Nic się nie uruchomiło. Grupa kont „{group}” potrzebuje innego konta, a logowanie Claude jest jedno dla wszystkich. Agenci, którzy teraz pracują na obecnym koncie: {count}. Spróbuj ponownie, gdy skończą, albo sam przełącz konto.";
/// `{group}`, `{time}`.
pub const NO_ACCOUNT_UNTIL: &str =
    "Nic się nie uruchomiło: na wszystkich kontach z grupy „{group}” skończył się limit. Najbliższy reset: {time}.";
/// `{group}`.
pub const NO_ACCOUNT: &str = "Nic się nie uruchomiło: żadne konto z grupy „{group}” nie może teraz pracować. Sprawdź logowania w Ustawieniach, na stronie Konta i limity.";
/// `{group}`.
pub const NOT_SWITCHED: &str =
    "Nic się nie uruchomiło: nie udało się przełączyć na konto z grupy „{group}”. Spróbuj ponownie za chwilę.";
/// `{group}`.
pub const LIMITS_NOT_READ: &str = "Nic się nie uruchomiło: grupa kont „{group}” działa, gdy unimux czyta limity. Włącz pierścienie limitów w Ustawieniach, na stronie Konta i limity.";

/// How long a start waits for the first read of the accounts after unimux was started.
const FIRST_READ: Duration = Duration::from_secs(10);

fn text<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key).and_then(Value::as_str).filter(|s| !s.is_empty())
}

/// The group of a cell or a chat: its own, else the one the user chose for its agent.
fn group_of(state: &Value, own: Option<&str>, agent_ref: Option<&str>) -> Option<String> {
    let of_agent = || text(state.pointer("/settings/agentMode/agents")?.get(agent_ref?)?, "accountGroup");
    own.or_else(of_agent).map(str::to_string)
}

fn group_of_cell(state: &Value, cell: &Value) -> Option<String> {
    group_of(state, text(cell, "accountGroup"), text(cell, "agentRef"))
}

fn group_of_thread(state: &Value, thread: &ChatThread) -> Option<String> {
    group_of(state, thread.account_group.as_deref(), Some(&thread.agent_ref))
}

fn list<'a>(v: &'a Value, key: &str) -> impl Iterator<Item = &'a Value> + use<'a> {
    v.get(key).and_then(Value::as_array).into_iter().flatten()
}

/// The local cells of the state.
fn cells(state: &Value) -> impl Iterator<Item = &Value> {
    let tabs = list(state, "projects").flat_map(|p| list(p, "tabs"));
    tabs.flat_map(|tab| list(tab, "cells")).filter(|cell| cell.get("ssh").is_none())
}

fn cli_of<'a>(state: &'a Value, cell: &Value) -> Option<&'a str> {
    let profile = text(cell, "profileId")?;
    text(list(state, "profiles").find(|p| text(p, "id") == Some(profile))?, "cli")
}

/// The agents of `provider` in the middle of a turn, each with the group it works with, but for `except` (a cell or a thread).
fn working(ctx: &AppContext, provider: Provider, except: Option<&str>) -> Vec<Option<String>> {
    let state = ctx.state.get();
    let mut out = Vec::new();
    if let Some(team) = crate::commands::mcp::automation() {
        let is_busy = |cell: &&Value| {
            let id = text(cell, "id");
            id != except && id.is_some_and(|id| team.statuses.get(id).as_deref() == Some("working"))
        };
        let its = cells(&state).filter(|cell| cli_of(&state, cell) == Some(provider.as_str())).filter(is_busy);
        out.extend(its.map(|cell| group_of_cell(&state, cell)));
    }
    if let Some(chat) = crate::chat_wiring::chat_if_running(ctx) {
        let filter = unimux_chat::ThreadFilter { include_archived: true, ..Default::default() };
        let is_busy = |t: &ChatThread| {
            matches!(t.status, ThreadStatus::Working | ThreadStatus::NeedsYou)
                && t.provider.as_str() == provider.as_str()
                && Some(t.id.0.as_str()) != except
        };
        out.extend(chat.list(&filter).into_iter().filter(is_busy).map(|t| group_of_thread(&state, &t)));
    }
    out
}

/// Whether a switch now would cut into a turn. A Codex process keeps the account it was started with until its turn is over.
pub fn cuts_into_work(ctx: &AppContext, provider: Provider) -> bool {
    provider == Provider::Claude && !working(ctx, provider, None).is_empty()
}

/// An account for work that starts now: `own` is its group, `me` the cell or the thread.
async fn start(ctx: Arc<AppContext>, provider: Provider, own: Option<String>, me: String) -> Result<(), Refusal> {
    let settings = AutoSwitchSettings::from_value(ctx.state.get().pointer("/settings/accountSwitch"));
    if !settings.groups.iter().any(|g| g.provider == provider) {
        return Ok(());
    }
    let group = own.as_deref().and_then(|id| group_by_id(&settings, provider, id));
    let named = |message: &str, key: &'static str, more: Vec<(&'static str, String)>| {
        let name = group.or_else(|| group_by_id(&settings, provider, settings.group.get(&provider)?)).map(|g| g.name.clone());
        let params = [("group", name.unwrap_or_default())].into_iter().chain(more).collect();
        Err(Refusal { message: message.into(), key, params })
    };
    ctx.cells.gates.accounts_ready.wait().await;
    let hub = crate::commands::accounts::usage::hub(&ctx);
    if ctx.state.get().pointer("/settings/showAiUsage") != Some(&Value::Bool(true)) {
        // Nobody reads the accounts then. Work without a group of its own goes on as ever.
        return if group.is_some() { named("the limits are not read", LIMITS_NOT_READ, vec![]) } else { Ok(()) };
    }
    let read = async {
        while main_card(&hub.usage.providers(), provider).is_none() {
            tokio::time::sleep(Duration::from_millis(200)).await;
        }
    };
    let _ = tokio::time::timeout(FIRST_READ, read).await;
    let others = || {
        if provider != Provider::Claude {
            return 0;
        }
        working(&ctx, provider, Some(&me)).iter().filter(|theirs| group.is_none_or(|g| theirs.as_ref() != Some(&g.id))).count()
    };
    match hub.auto.start_in_group(provider, own.as_deref(), others).await {
        GroupStart::Ready | GroupStart::Switched { .. } => Ok(()),
        // Only the way back to the default group: the work itself asks for no account.
        _ if group.is_none() => Ok(()),
        GroupStart::OthersWork(count) => {
            named("other agents work on another account", OTHERS_WORK, vec![("count", count.to_string())])
        }
        GroupStart::NoAccount { resets_at: Some(at) } => {
            let language = crate::lifecycle::language(&ctx);
            let time = unimux_accounts::notice_text::reset_clock(at, &language, unimux_core::time::now_ms() as f64);
            named("no account of the group has room", NO_ACCOUNT_UNTIL, vec![("time", time)])
        }
        GroupStart::NoAccount { resets_at: None } => named("no account of the group can work", NO_ACCOUNT, vec![]),
        GroupStart::Failed(result) => named(&format!("the switch failed: {:?}", result.error), NOT_SWITCHED, vec![]),
    }
}

/// Before the CLI of a cell starts.
pub async fn start_cell(ctx: &Arc<AppContext>, cell: &str, provider: &str) -> Result<(), Refusal> {
    let Some(provider) = Provider::parse(provider) else { return Ok(()) };
    let state = ctx.state.get();
    let own = cells(&state).find(|c| text(c, "id") == Some(cell)).and_then(|c| group_of_cell(&state, c));
    start(ctx.clone(), provider, own, cell.to_string()).await
}

/// Before a session of a thread starts.
pub async fn start_thread(ctx: Arc<AppContext>, thread: ChatThread) -> Result<(), Refusal> {
    let Some(provider) = Provider::parse(thread.provider.as_str()) else { return Ok(()) };
    let own = group_of_thread(&ctx.state.get(), &thread);
    start(ctx, provider, own, thread.id.0).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_cell_works_with_its_own_group_else_with_the_one_of_its_agent() {
        let state = json!({ "settings": { "agentMode": { "agents": { "unimux:a": { "accountGroup": "work" }, "unimux:b": { "isQuiet": true } } } } });
        let of = |cell: Value| group_of_cell(&state, &cell);
        assert_eq!(of(json!({ "agentRef": "unimux:a" })).as_deref(), Some("work"));
        assert_eq!(of(json!({ "agentRef": "unimux:a", "accountGroup": "home" })).as_deref(), Some("home"));
        assert_eq!(of(json!({ "agentRef": "unimux:b" })), None);
        assert_eq!(of(json!({})), None);
        assert_eq!(group_of(&json!({}), None, Some("unimux:a")), None);
    }

    #[test]
    fn every_refusal_has_its_words() {
        for key in [OTHERS_WORK, NO_ACCOUNT_UNTIL, NO_ACCOUNT, NOT_SWITCHED, LIMITS_NOT_READ] {
            assert_ne!(unimux_core::i18n::translate("en", key, &[]), key, "{key}");
        }
    }

    #[test]
    fn the_cells_of_ssh_hosts_are_not_among_the_local_ones() {
        let state = json!({ "profiles": [{ "id": "c", "cli": "claude" }], "projects": [{ "tabs": [{ "cells": [
            { "id": "1", "profileId": "c" }, { "id": "2", "profileId": "c", "ssh": { "hostId": "h" } }, { "id": "3", "profileId": "x" }] }] }] });
        let found: Vec<_> = cells(&state).map(|c| (text(c, "id"), cli_of(&state, c))).collect();
        assert_eq!(found, [(Some("1"), Some("claude")), (Some("3"), None)]);
    }
}
