//! 1.3.1: groups of the user's own accounts (the twin of src/shared/accountGroups.ts for what is saved; the rules run here
//! only). A group names accounts of one provider that take turns. Claude Code and Codex have one sign-in each on a computer,
//! so a group never runs two accounts at once: it says between which accounts the switcher ([`crate::auto_switch`]) may move,
//! in which order and when.

use serde_json::Value;

use crate::auto_switch::{
    AutoSwitchMemory, AutoSwitchSettings, CANDIDATE_MAX_AGE_MS, Mode, Plan, Reason, Skip, Strategy, account_key,
    below_thresholds, cooling, current, dead_main, js_sort, main_card, most_room_first, plan_accounts, room_of, told_until,
    usable_copy,
};
use crate::js;
use crate::usage::types::{CardState, Provider, ProviderUsage, Status, card_state, effective_percent};

/// "Evenly": how many points more another account must have left before the work moves to it. A move costs the cache of the
/// open conversations, so small differences are left alone.
pub const SPREAD_GAIN: f64 = 20.0;

/// `GroupRule`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Rule {
    /// One account until its limit, then the first of the list with room.
    #[default]
    Order,
    /// The work evenly over the accounts, one after the other.
    Spread,
}

/// `AccountGroup`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AccountGroup {
    pub id: String,
    pub provider: Provider,
    pub name: String,
    /// Account keys in their order.
    pub accounts: Vec<String>,
    pub rule: Rule,
    /// Works only while none of `accounts` has room.
    pub reserve: Option<String>,
}

impl AccountGroup {
    /// The groups of `settings.accountSwitch.groups`, which the state has normalized.
    pub fn list(v: Option<&Value>) -> Vec<AccountGroup> {
        let one = |raw: &Value| {
            let text = |k: &str| raw.get(k).and_then(Value::as_str).filter(|s| !s.is_empty()).map(str::to_string);
            let keys = raw.get("accounts").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str);
            Some(AccountGroup {
                id: text("id")?,
                provider: Provider::parse(raw.get("provider")?.as_str()?)?,
                name: text("name")?,
                accounts: keys.map(str::to_lowercase).collect(),
                rule: if raw.get("rule").and_then(Value::as_str) == Some("spread") { Rule::Spread } else { Rule::Order },
                reserve: text("reserve").map(|k| k.to_lowercase()),
            })
        };
        v.and_then(Value::as_array).into_iter().flatten().filter_map(one).collect()
    }

    pub fn has(&self, key: &str) -> bool {
        self.reserve.as_deref() == Some(key) || self.accounts.iter().any(|k| k == key)
    }

    /// Where an account stands: its place in the list, the reserve last.
    fn place(&self, key: &str) -> usize {
        self.accounts.iter().position(|k| k == key).unwrap_or(self.accounts.len())
    }

    /// The accounts that may take over, in the order the rule gives them, the reserve last.
    fn arrange(&self, mut found: Vec<ProviderUsage>, now_ms: f64) -> Vec<ProviderUsage> {
        js_sort(&mut found, |a, b| match self.rule {
            Rule::Order => 0.0,
            Rule::Spread => most_room_first(a, b, now_ms),
        });
        let is_reserve = |u: &ProviderUsage| self.reserve.as_deref() == Some(account_key(u).as_str());
        // Stable: within a place the order above stays.
        found.sort_by_key(|u| match self.rule {
            Rule::Order => self.place(&account_key(u)),
            Rule::Spread => usize::from(is_reserve(u)),
        });
        found
    }
}

pub fn group_by_id<'a>(settings: &'a AutoSwitchSettings, provider: Provider, id: &str) -> Option<&'a AccountGroup> {
    settings.groups.iter().find(|g| g.provider == provider && g.id == id)
}

/// The group the account in use works for: the one some work was started with, while that account is still one of its own;
/// else the default group of the provider; `None`: every account, as without groups.
pub fn active_group<'a>(
    providers: &[ProviderUsage],
    provider: Provider,
    settings: &'a AutoSwitchSettings,
    memory: &AutoSwitchMemory,
) -> Option<&'a AccountGroup> {
    let main = main_card(providers, provider).map(account_key);
    let started = memory.group.get(&provider).and_then(|id| group_by_id(settings, provider, id));
    started
        .filter(|g| main.as_deref().is_some_and(|m| g.has(m)))
        .or_else(|| group_by_id(settings, provider, settings.group.get(&provider)?))
        .filter(|g| !g.accounts.is_empty())
}

/// The cards of the group and the account in use; those of the other provider stay.
fn scoped(providers: &[ProviderUsage], group: &AccountGroup) -> Vec<ProviderUsage> {
    let is_in = |u: &&ProviderUsage| u.provider != group.provider || u.active || group.has(&account_key(u));
    providers.iter().filter(is_in).cloned().collect()
}

/// The settings a group works with: its own order takes the place of the chosen and the primary account.
fn settings_in(settings: &AutoSwitchSettings, provider: Provider) -> AutoSwitchSettings {
    let mut own = settings.clone();
    own.target.remove(&provider);
    own.primary.remove(&provider);
    own.strategy = Strategy::MostRoom;
    own
}

/// `plan_auto_switch` inside `group`: the usual reasons, between its accounts and in its order; the way back from the
/// reserve once another account has room again; and for "evenly" the move to an account with clearly more left.
pub fn plan_in_group(
    group: &AccountGroup,
    providers: &[ProviderUsage],
    settings: &AutoSwitchSettings,
    memory: &AutoSwitchMemory,
    now_ms: f64,
) -> Plan {
    let provider = group.provider;
    let providers = scoped(providers, group);
    let own = settings_in(settings, provider);
    let plan = plan_accounts(&providers, provider, &own, memory, now_ms);
    match plan {
        Plan::Act { switch, reason, from, trigger, candidates } => {
            return Plan::Act { switch, reason, from, trigger, candidates: group.arrange(candidates, now_ms) };
        }
        // Nobody has to move; whether somebody better may take over follows.
        Plan::None(Skip::Below) if !cooling(settings, memory, provider, now_ms) => {}
        other => return other,
    }
    let Some(from) = main_card(&providers, provider) else { return Plan::None(Skip::NoMain) };
    let key = account_key(from);
    // The user works on an account that is not of the group: it is left at its limit only.
    if !group.has(&key) {
        return Plan::None(Skip::Below);
    }
    let regular: Vec<ProviderUsage> = crate::auto_switch::rank_candidates(&providers, provider, &own, memory, now_ms, false)
        .into_iter()
        .filter(|u| group.reserve.as_deref() != Some(account_key(u).as_str()))
        .collect();
    let (reason, kind, candidates) = if group.reserve.as_deref() == Some(key.as_str()) {
        (Reason::Regular, "regular", regular)
    } else if group.rule == Rule::Spread && current(from) && !from.windows.is_empty() {
        let room = room_of(from, now_ms);
        (Reason::Spread, "spread", regular.into_iter().filter(|u| room_of(u, now_ms) - room >= SPREAD_GAIN).collect())
    } else {
        return Plan::None(Skip::Below);
    };
    if candidates.is_empty() {
        return Plan::None(Skip::Below);
    }
    let switch = settings.mode == Mode::Switch;
    if !switch && told_until(memory, provider, kind, &key, now_ms) {
        return Plan::None(Skip::Offered);
    }
    let from = from.clone();
    Plan::Act { switch, reason, from, trigger: None, candidates: group.arrange(candidates, now_ms) }
}

/// What the start of some work with a group needs.
#[derive(Debug, Clone, PartialEq)]
pub enum Need {
    /// The account in use is one of the group and can work.
    Nothing,
    /// One of these takes over first, the best one first.
    Switch(Vec<ProviderUsage>),
    /// None of its accounts can work now.
    NoAccount,
}

/// A used-up limit whose reset is still ahead.
fn is_used_up(usage: &ProviderUsage, now_ms: f64) -> bool {
    usage.windows.iter().any(|w| w.resets_at * 1000.0 > now_ms && effective_percent(w, now_ms) >= 100.0)
}

/// A saved account the user's own start may take, also while its numbers are old or not there: its sign-in is fine and it is
/// not known to be used up. The swap checks it again.
fn can_start(usage: &ProviderUsage, now_ms: f64) -> bool {
    usage.managed == Some(true)
        && !usage.active
        && usage.status != Status::Forbidden
        && matches!(card_state(usage), CardState::Ok | CardState::Stale | CardState::Unavailable)
        && usage.held_by.is_none_or(|h| h == crate::usage::HeldBy::Cswap)
        && !is_used_up(usage, now_ms)
}

/// Which account work with `group` starts on. The account in use stays while it is one of the group and has anything left.
pub fn need_of(group: &AccountGroup, providers: &[ProviderUsage], settings: &AutoSwitchSettings, now_ms: f64) -> Need {
    let provider = group.provider;
    let main = main_card(providers, provider);
    let is_inside = main.is_some_and(|m| group.has(&account_key(m)));
    let is_fine = main.is_some_and(|m| dead_main(m).is_none() && card_state(m) != CardState::Expired && !is_used_up(m, now_ms));
    if is_inside && is_fine {
        return Need::Nothing;
    }
    let own = settings_in(settings, provider);
    let found: Vec<ProviderUsage> = providers
        .iter()
        .filter(|u| u.provider == provider && group.has(&account_key(u)) && can_start(u, now_ms))
        .cloned()
        .collect();
    // Those with room first, then the ones over a line, then those nobody has numbers of.
    let has_room =
        |u: &ProviderUsage| usable_copy(u, provider, now_ms, CANDIDATE_MAX_AGE_MS) && below_thresholds(u, &own, now_ms);
    let (first, rest): (Vec<_>, Vec<_>) = group.arrange(found, now_ms).into_iter().partition(has_room);
    let (known, unknown): (Vec<_>, Vec<_>) = rest.into_iter().partition(|u| !u.windows.is_empty());
    let all: Vec<ProviderUsage> = first.into_iter().chain(known).chain(unknown).collect();
    match (all.is_empty(), is_inside) {
        (false, _) => Need::Switch(all),
        // No other account helps: the program itself says what is wrong with this one.
        (true, true) => Need::Nothing,
        (true, false) => Need::NoAccount,
    }
}

/// How the start of some work with a group went ([`crate::auto_switch::AutoSwitcher::start_in_group`]).
#[derive(Debug, Clone, PartialEq)]
pub enum GroupStart {
    /// The account in use is one of the group, or there is no such group any more.
    Ready,
    Switched {
        to: Option<String>,
    },
    /// So many agents work now on an account that is not of the group, and there is one sign-in for all.
    OthersWork(usize),
    /// None of its accounts can work now; when the first one can again (epoch s).
    NoAccount {
        resets_at: Option<f64>,
    },
    /// The switch failed, or the accounts were busy for too long.
    Failed(crate::results::SwapResult),
}

/// The id of a group in a saved value.
pub fn group_id(v: Option<&Value>) -> Option<&str> {
    v.and_then(Value::as_str).filter(|s| !s.is_empty() && js::len16(s) <= 64)
}
