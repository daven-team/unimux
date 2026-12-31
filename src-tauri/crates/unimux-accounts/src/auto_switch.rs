//! 1.1.2: switching the main AI account automatically when it nears a limit (ports of src/shared/autoSwitch.ts and
//! src/main/autoSwitch.ts). The pure part decides (cooldown, no ping-pong, one notice per limit period); [`AutoSwitcher`]
//! runs it after every new state of the limits, keeps `auto-switch.json` (version 1) and does the switch through the same
//! "make main" as the card's menu, with the family rules checked again right before it. 1.2.6: a main account that cannot
//! work ([`dead_main`]: a lapsed subscription, a persisting usage 403) is left like one at its limit. 1.2.8 (after cswap
//! #588/#620): a main account whose usage reads are refused with a 429 ([`rate_limited_main`]) still switches on its kept
//! numbers once they reach a line (they only grow, so they are a lower bound); below every line it is left ([`stale_main`],
//! reason `Stale`) only for an account read minutes ago with `LANDING_ROOM` under every line.

use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use futures::future::BoxFuture;
use parking_lot::Mutex;
use serde_json::{Map, Value};

use crate::groups::{AccountGroup, GroupStart, Need, active_group, group_by_id, need_of, plan_in_group};
use crate::js;
use crate::limit_alerts::{WindowAlert, threshold_percent};
use crate::results::{SwapError, SwapResult};
use crate::usage::types::{
    CardState, Provider, ProviderUsage, Source, Status, WindowId, card_state, effective_percent, js_round,
};

/// `AutoSwitchMode`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mode {
    /// A notification with "Switch to X".
    Ask,
    /// At once, then a notification what happened.
    Switch,
}

pub const AUTO_SWITCH_COOLDOWNS: [u32; 4] = [5, 15, 30, 60];

/// `AutoSwitchStrategy` (1.2.6): which usable account a limit switch picks when no account is chosen.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Strategy {
    /// The most room, the earlier reset on a tie (the only choice until 1.2.6; not written to the settings).
    #[default]
    MostRoom,
    /// The account whose 7-day window resets soonest, so weekly quota that would expire unused is spent first (cswap's
    /// `weekly-first`); the most room breaks a tie.
    WeeklyFirst,
}

/// `AutoSwitchSettings`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AutoSwitchSettings {
    pub enabled: bool,
    pub codex: bool,
    pub five_hour: WindowAlert,
    pub seven_day: WindowAlert,
    pub mode: Mode,
    pub cooldown_minutes: u32,
    /// Per provider: the account (an account key) to switch to; absent: the one with the most room.
    pub target: BTreeMap<Provider, String>,
    /// Per provider: the primary account the app returns to.
    pub primary: BTreeMap<Provider, String>,
    pub return_home: bool,
    pub strategy: Strategy,
    /// 1.3.1: the open Claude conversations go on with the new account (`sessions: 'continue'`).
    pub keep_sessions: bool,
    /// 1.3.1: accounts that take turns ([`crate::groups`]).
    pub groups: Vec<AccountGroup>,
    /// 1.3.1: per provider the id of the default group.
    pub group: BTreeMap<Provider, String>,
}

impl Default for AutoSwitchSettings {
    /// `defaultAutoSwitch`.
    fn default() -> Self {
        Self {
            enabled: false,
            codex: false,
            five_hour: WindowAlert { enabled: true, percent: 95 },
            seven_day: WindowAlert { enabled: true, percent: 98 },
            mode: Mode::Ask,
            cooldown_minutes: 15,
            target: BTreeMap::new(),
            primary: BTreeMap::new(),
            return_home: true,
            strategy: Strategy::MostRoom,
            keep_sessions: false,
            groups: Vec::new(),
            group: BTreeMap::new(),
        }
    }
}

fn is_key(v: Option<&Value>) -> Option<&str> {
    v.and_then(Value::as_str).filter(|s| !s.is_empty() && js::len16(s) <= 160)
}

fn per_provider(v: Option<&Value>) -> BTreeMap<Provider, String> {
    let mut out = BTreeMap::new();
    if let Some(m) = js::record(v) {
        for p in Provider::ALL {
            if let Some(k) = is_key(m.get(p.as_str())) {
                out.insert(p, k.to_lowercase());
            }
        }
    }
    out
}

/// The group ids of a `{ claude, codex }` value.
fn ids_per_provider(v: Option<&Value>) -> BTreeMap<Provider, String> {
    let id = |p: Provider| crate::groups::group_id(v?.get(p.as_str())).map(|id| (p, id.to_string()));
    Provider::ALL.into_iter().filter_map(id).collect()
}

impl AutoSwitchSettings {
    /// `normalizeAutoSwitch` (`state.settings.accountSwitch`).
    pub fn from_value(v: Option<&Value>) -> Self {
        let r = js::record(v);
        let d = Self::default();
        let get = |k: &str| r.and_then(|r| r.get(k));
        Self {
            enabled: get("enabled").and_then(Value::as_bool).unwrap_or(d.enabled),
            codex: get("codex").and_then(Value::as_bool).unwrap_or(d.codex),
            five_hour: WindowAlert::from_value(get("fiveHour"), d.five_hour),
            seven_day: WindowAlert::from_value(get("sevenDay"), d.seven_day),
            mode: match get("mode").and_then(Value::as_str) {
                Some("switch") => Mode::Switch,
                Some("ask") => Mode::Ask,
                _ => d.mode,
            },
            cooldown_minutes: threshold_percent(get("cooldownMinutes"))
                .filter(|m| AUTO_SWITCH_COOLDOWNS.contains(m))
                .unwrap_or(d.cooldown_minutes),
            target: per_provider(get("target")),
            primary: per_provider(get("primary")),
            return_home: get("returnHome").and_then(Value::as_bool).unwrap_or(d.return_home),
            strategy: match get("strategy").and_then(Value::as_str) {
                Some("weekly-first") => Strategy::WeeklyFirst,
                _ => d.strategy,
            },
            keep_sessions: get("sessions").and_then(Value::as_str) == Some("continue"),
            groups: AccountGroup::list(get("groups")),
            group: ids_per_provider(get("group")),
        }
    }

    fn threshold(&self, window: WindowId) -> WindowAlert {
        if window == WindowId::FiveHour { self.five_hour } else { self.seven_day }
    }
}

/// `autoSwitchOn`: whether the automatic switch looks at this provider at all.
pub fn auto_switch_on(settings: &AutoSwitchSettings, provider: Provider) -> bool {
    if !settings.enabled || (!settings.five_hour.enabled && !settings.seven_day.enabled) {
        return false;
    }
    provider == Provider::Claude || settings.codex
}

/// `LeftMark` / `OfferMark`.
#[derive(Debug, Clone, PartialEq)]
pub struct Mark {
    pub provider: Provider,
    pub key: String,
    pub window: WindowId,
    pub resets_at: f64,
}

impl Mark {
    fn to_value(&self) -> Value {
        let mut m = Map::new();
        m.insert("provider".into(), self.provider.as_str().into());
        m.insert("key".into(), self.key.clone().into());
        m.insert("window".into(), self.window.as_str().into());
        m.insert("resetsAt".into(), js::num(self.resets_at));
        Value::Object(m)
    }
}

/// `AutoSwitchMemory`.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct AutoSwitchMemory {
    /// Epoch ms of the last switch or attempt per provider (the cooldown).
    pub last: BTreeMap<Provider, f64>,
    pub left: Vec<Mark>,
    pub offered: Vec<Mark>,
    /// Per provider: the primary account the app left; it returns there after the reset.
    pub away: BTreeMap<Provider, String>,
    /// 1.3.1: per provider the group some work was started with; it holds while the account in use is one of its own.
    pub group: BTreeMap<Provider, String>,
}

fn provider_map<T>(m: &BTreeMap<Provider, T>, f: impl Fn(&T) -> Value) -> Value {
    Value::Object(m.iter().map(|(p, v)| (p.as_str().to_string(), f(v))).collect())
}

impl AutoSwitchMemory {
    pub fn to_value(&self) -> Value {
        let mut m = Map::new();
        m.insert("last".into(), provider_map(&self.last, |v| js::num(*v)));
        m.insert("left".into(), Value::Array(self.left.iter().map(Mark::to_value).collect()));
        m.insert("offered".into(), Value::Array(self.offered.iter().map(Mark::to_value).collect()));
        m.insert("away".into(), provider_map(&self.away, |v| v.clone().into()));
        if !self.group.is_empty() {
            m.insert("group".into(), provider_map(&self.group, |v| v.clone().into()));
        }
        Value::Object(m)
    }

    /// `switchAway` of the usage state.
    pub fn away_value(&self) -> Map<String, Value> {
        self.away.iter().map(|(p, v)| (p.as_str().to_string(), Value::String(v.clone()))).collect()
    }
}

/// Two periods whose reset times differ by less than this are the same period.
const SAME_PERIOD_S: f64 = 10.0 * 60.0;
/// A candidate's numbers older than this are not trusted for a switch.
pub const CANDIDATE_MAX_AGE_MS: f64 = 20.0 * 60_000.0;
/// Two candidates with room within this many percent are equal; the earlier reset decides.
const ROOM_TIE: f64 = 1.0;
const MAX_MARKS: usize = 50;
/// `weekly-first`: points of room under every threshold a landing wants (cswap's hysteresis margin); an account with less
/// would cross its line within the cooldown the switch starts, so it comes after the ones that have it.
const LANDING_ROOM: f64 = 10.0;
/// The at-limit escape: points of room (on its fullest window) an account over its thresholds needs to be worth the move
/// (cswap's SPENT_HEADROOM_PCT: a smaller edge is a few minutes of work).
const ESCAPE_MIN_ROOM: f64 = 3.0;
/// How long a return offer is not repeated.
const RETURN_OFFER_S: f64 = 5.0 * 3600.0;
/// A dead main account: a usage 403 counts once the latest refused read came at least this long after the last good one,
/// i.e. the read after the 30-minute 403 hold was refused again (a one-off 403 never switches).
pub const FORBIDDEN_DEAD_MS: f64 = 30.0 * 60_000.0;
/// How long the notice (offer) about a dead main account is not repeated.
const DEAD_NOTICE_S: f64 = 3.0 * 3600.0;
/// 1.2.8: a rate-limited main account whose last good numbers are older than this cannot be trusted to be below its lines
/// (it is the account in use, so its real usage may be anywhere above them).
pub const STALE_MAIN_MS: f64 = 5.0 * 60_000.0;
/// 1.2.8: leaving a rate-limited main account (`Reason::Stale`) needs a landing read at most this long ago.
pub const STALE_CANDIDATE_MAX_AGE_MS: f64 = 3.0 * 60_000.0;
/// How long the offer about a rate-limited main account is not repeated.
const STALE_NOTICE_S: f64 = 3600.0;

/// `accountKey`: its e-mail, else its card id (never a token).
pub fn account_key(usage: &ProviderUsage) -> String {
    usage.email.as_deref().filter(|e| !e.is_empty()).unwrap_or(&usage.account_id).to_lowercase()
}

/// `mainCard`: the card of the account each tool uses now.
pub fn main_card(providers: &[ProviderUsage], provider: Provider) -> Option<&ProviderUsage> {
    providers.iter().find(|u| u.provider == provider && u.active)
}

/// `roomOf`: unused part of the tightest window (0-100); an account without numbers has none.
pub fn room_of(usage: &ProviderUsage, now_ms: f64) -> f64 {
    usage.windows.iter().map(|w| 100.0 - effective_percent(w, now_ms)).reduce(f64::min).unwrap_or(0.0)
}

/// The reset of the 7-day window still ahead (epoch s), infinity when there is none (an unknown reset sorts last).
fn weekly_reset_of(usage: &ProviderUsage, now_ms: f64) -> f64 {
    usage
        .windows
        .iter()
        .filter(|w| w.id == WindowId::SevenDay && w.resets_at > 0.0 && w.resets_at * 1000.0 > now_ms)
        .map(|w| w.resets_at)
        .reduce(f64::min)
        .unwrap_or(f64::INFINITY)
}

fn next_reset_of(usage: &ProviderUsage, now_ms: f64) -> f64 {
    usage
        .windows
        .iter()
        .map(|w| w.resets_at)
        .filter(|at| *at > 0.0 && at * 1000.0 > now_ms)
        .reduce(f64::min)
        .unwrap_or(f64::INFINITY)
}

/// `Trigger`.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Trigger {
    pub window: WindowId,
    pub percent: f64,
    pub resets_at: f64,
}

/// Numbers read now: remembered ones, a failed read or an expired sign-in never count.
pub(crate) fn current(usage: &ProviderUsage) -> bool {
    usage.status == Status::Ok && usage.source != Source::Cache && card_state(usage) != CardState::Expired
}

/// `/(?:^|-)http-429$/` (`rate_limited` of the usage service): the usage endpoint or a token renewal answered 429.
fn rate_limited_error(error: Option<&str>) -> bool {
    error.is_some_and(|e| e == "http-429" || e.ends_with("-http-429"))
}

/// `rateLimitedMain` (1.2.8): the latest read of this account was refused with a 429 (a failed read, the sign-in still
/// fine). Its kept numbers (`Source::Cache`) are a lower bound: usage only grows within a window.
pub fn rate_limited_main(main: &ProviderUsage) -> bool {
    main.status == Status::Error && rate_limited_error(main.error.as_deref()) && card_state(main) != CardState::Expired
}

/// Numbers a switch may act on once they reach a line: read now, or the lower bound of a rate-limited account.
fn lower_bound(usage: &ProviderUsage) -> bool {
    current(usage) || rate_limited_main(usage)
}

/// `switchTrigger`: the window of the main account at or above its threshold (the fuller one when both are). 1.2.8: the
/// kept numbers of a rate-limited main account count too (a lower bound shows a crossing, never that it is below).
pub fn switch_trigger(main: &ProviderUsage, settings: &AutoSwitchSettings, now_ms: f64) -> Option<Trigger> {
    if !lower_bound(main) {
        return None;
    }
    let mut found: Option<Trigger> = None;
    for w in &main.windows {
        let t = settings.threshold(w.id);
        if !t.enabled || w.resets_at <= 0.0 || w.resets_at * 1000.0 <= now_ms {
            continue;
        }
        let percent = effective_percent(w, now_ms);
        if percent < f64::from(t.percent) {
            continue;
        }
        if found.is_none_or(|f| percent > f.percent) {
            found = Some(Trigger { window: w.id, percent: js_round(percent), resets_at: w.resets_at });
        }
    }
    found
}

/// 1.2.6: why the main account cannot work at all (`DeadCause`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Dead {
    /// The subscription lapsed (`Status::Lapsed`).
    Lapsed,
    /// The usage endpoint keeps answering 403 (`Status::Forbidden`, see `FORBIDDEN_DEAD_MS`).
    Forbidden,
}

/// `deadMain`: the main account's latest read says it cannot work: a lapsed subscription at once, a 403 once it persists
/// (the latest read refused and no good read for `FORBIDDEN_DEAD_MS` before it: the read after the 403 hold was refused
/// again; 1.2.8: without any earlier numbers the usage service keeps the time of the first refusal as `fetched_at`, so a
/// 403 from the very first read counts once it persists, a one-off one never). An expired or signed-out login is a different flow
/// (sign in again) and never counts here.
pub fn dead_main(main: &ProviderUsage) -> Option<Dead> {
    match main.status {
        Status::Lapsed => Some(Dead::Lapsed),
        // 1.2.7: an unpaid subscription is refused until it is paid: dead at once, like a lapsed one.
        Status::Forbidden if main.subscription.as_deref().is_some_and(|s| matches!(s, "past_due" | "unpaid")) => {
            Some(Dead::Forbidden)
        }
        Status::Forbidden if main.attempt_at.is_some_and(|at| at - main.fetched_at >= FORBIDDEN_DEAD_MS) => Some(Dead::Forbidden),
        _ => None,
    }
}

/// `staleMain` (1.2.8): a rate-limited main account (`rate_limited_main`) whose last good numbers are older than
/// `STALE_MAIN_MS` (or that has none): nobody knows whether it is still below its lines. Whether it is at one is
/// `switch_trigger`'s question.
pub fn stale_main(main: &ProviderUsage, now_ms: f64) -> bool {
    rate_limited_main(main) && (main.windows.is_empty() || now_ms - main.fetched_at > STALE_MAIN_MS)
}

fn blocked_by_left(memory: &AutoSwitchMemory, provider: Provider, key: &str, now_ms: f64) -> bool {
    memory.left.iter().any(|m| m.provider == provider && m.key == key && m.resets_at * 1000.0 > now_ms)
}

/// A saved account whose sign-in and numbers can be trusted for a switch (no threshold check).
pub(crate) fn usable_copy(usage: &ProviderUsage, provider: Provider, now_ms: f64, max_age_ms: f64) -> bool {
    if usage.provider != provider || usage.active || usage.managed != Some(true) {
        return false;
    }
    if usage.status != Status::Ok || usage.source != Source::Live || card_state(usage) != CardState::Ok {
        return false;
    }
    if now_ms - usage.fetched_at > max_age_ms {
        return false;
    }
    // A copy the live login or an outside switch holds may be outdated; one cswap also holds is checked again by the swap.
    if usage.held_by.is_some_and(|h| h != crate::usage::HeldBy::Cswap) {
        return false;
    }
    // 1.3.1: its sign-in has ended: its last access token may still answer for some hours, then nothing can renew it.
    if usage.login_expires_at.is_some_and(|end| end <= now_ms) {
        return false;
    }
    !usage.windows.is_empty() && !usage.windows.iter().any(|w| effective_percent(w, now_ms) >= 100.0)
}

pub(crate) fn below_thresholds(usage: &ProviderUsage, settings: &AutoSwitchSettings, now_ms: f64) -> bool {
    usage.windows.iter().all(|w| {
        let t = settings.threshold(w.id);
        !t.enabled || effective_percent(w, now_ms) < f64::from(t.percent)
    })
}

/// Points left before the nearest threshold, each window against its own line (a window without one against 100%).
fn line_room(usage: &ProviderUsage, settings: &AutoSwitchSettings, now_ms: f64) -> f64 {
    usage
        .windows
        .iter()
        .map(|w| {
            let t = settings.threshold(w.id);
            (if t.enabled { f64::from(t.percent) } else { 100.0 }) - effective_percent(w, now_ms)
        })
        .reduce(f64::min)
        .unwrap_or(0.0)
}

/// The most room first; room within `ROOM_TIE` goes to the earlier reset, then the key.
pub(crate) fn most_room_first(a: &ProviderUsage, b: &ProviderUsage, now_ms: f64) -> f64 {
    let room = room_of(b, now_ms) - room_of(a, now_ms);
    if room.abs() >= ROOM_TIE {
        return room;
    }
    let (ra, rb) = (next_reset_of(a, now_ms), next_reset_of(b, now_ms));
    if ra != rb {
        return if ra < rb { -1.0 } else { 1.0 };
    }
    if room != 0.0 {
        return room;
    }
    match account_key(a).cmp(&account_key(b)) {
        std::cmp::Ordering::Less => -1.0,
        std::cmp::Ordering::Equal => 0.0,
        std::cmp::Ordering::Greater => 1.0,
    }
}

/// `weekly-first`: a landing with `LANDING_ROOM` first, then the 7-day window that resets soonest (resets within
/// `SAME_PERIOD_S` are the same), then `most_room_first`.
fn weekly_first(a: &ProviderUsage, b: &ProviderUsage, settings: &AutoSwitchSettings, now_ms: f64) -> f64 {
    let tight = |u: &ProviderUsage| line_room(u, settings, now_ms) < LANDING_ROOM;
    match (tight(a), tight(b)) {
        (false, true) => return -1.0,
        (true, false) => return 1.0,
        _ => {}
    }
    let (wa, wb) = (weekly_reset_of(a, now_ms), weekly_reset_of(b, now_ms));
    if wa != wb && !(wa.is_finite() && wb.is_finite() && (wa - wb).abs() <= SAME_PERIOD_S) {
        return if wa < wb { -1.0 } else { 1.0 };
    }
    most_room_first(a, b, now_ms)
}

/// `Array.prototype.sort` for short arrays as V8 does it (stable binary insertion), so a comparator that is not a strict
/// total order (the room tie) orders exactly like 1.1.4.
pub(crate) fn js_sort<T>(items: &mut Vec<T>, cmp: impl Fn(&T, &T) -> f64) {
    for i in 1..items.len() {
        let mut left = 0;
        let mut right = i;
        while left < right {
            let mid = left + ((right - left) >> 1);
            if cmp(&items[i], &items[mid]) < 0.0 { right = mid } else { left = mid + 1 }
        }
        let pivot = items.remove(i);
        items.insert(left, pivot);
    }
}

/// `rankCandidates`: saved accounts of `provider` that could take over, best first.
pub fn rank_candidates(
    providers: &[ProviderUsage],
    provider: Provider,
    settings: &AutoSwitchSettings,
    memory: &AutoSwitchMemory,
    now_ms: f64,
    ignore_left: bool,
) -> Vec<ProviderUsage> {
    let main_key = main_card(providers, provider).map(account_key);
    let mut usable: Vec<ProviderUsage> = providers
        .iter()
        .filter(|u| {
            if !usable_copy(u, provider, now_ms, CANDIDATE_MAX_AGE_MS) {
                return false;
            }
            let key = account_key(u);
            if Some(&key) == main_key.as_ref() {
                return false;
            }
            if !ignore_left && blocked_by_left(memory, provider, &key, now_ms) {
                return false;
            }
            below_thresholds(u, settings, now_ms)
        })
        .cloned()
        .collect();
    js_sort(&mut usable, |a, b| match settings.strategy {
        Strategy::MostRoom => most_room_first(a, b, now_ms),
        Strategy::WeeklyFirst => weekly_first(a, b, settings, now_ms),
    });
    usable
}

/// The main account has hit a limit: a window whose reset is ahead is used up (1.2.8: also by the kept numbers of a
/// rate-limited main account).
fn at_limit(main: &ProviderUsage, now_ms: f64) -> bool {
    lower_bound(main) && main.windows.iter().any(|w| w.resets_at * 1000.0 > now_ms && effective_percent(w, now_ms) >= 100.0)
}

/// 1.2.6 (cswap #473): the at-limit escape. When the main account has hit a limit and no saved account is below the
/// thresholds, the accounts over them that still have `ESCAPE_MIN_ROOM` points of room on their fullest window (more than
/// the main account), most room first, whatever the strategy. Never an expired, dead, unread or used-up copy (`usable_copy`),
/// never one left because of a limit before it reset (unless `memory` is `None`: the user's own choice); a chosen account
/// stays the only one looked at. Empty when the main account is not at a limit. A dead main account (`dead_main`) escapes the
/// same way with any room at all: whatever is left is a gain over an account that cannot work.
pub fn escape_candidates(
    providers: &[ProviderUsage],
    provider: Provider,
    settings: &AutoSwitchSettings,
    memory: Option<&AutoSwitchMemory>,
    now_ms: f64,
) -> Vec<ProviderUsage> {
    let Some(main) = main_card(providers, provider).filter(|m| at_limit(m, now_ms) || dead_main(m).is_some()) else {
        return Vec::new();
    };
    let main_key = account_key(main);
    // `usable_copy` already keeps out a used-up window, so every copy left has some room.
    let need = if dead_main(main).is_some() { 0.0 } else { room_of(main, now_ms).max(0.0) + ESCAPE_MIN_ROOM };
    let mut out: Vec<ProviderUsage> = providers
        .iter()
        .filter(|u| {
            if !usable_copy(u, provider, now_ms, CANDIDATE_MAX_AGE_MS) || room_of(u, now_ms) < need {
                return false;
            }
            let key = account_key(u);
            key != main_key && !memory.is_some_and(|m| blocked_by_left(m, provider, &key, now_ms))
        })
        .cloned()
        .collect();
    js_sort(&mut out, |a, b| most_room_first(a, b, now_ms));
    chosen(out, settings, provider)
}

/// `staleCandidates` (1.2.8): where a rate-limited main account (`stale_main`) may go: the usual candidates (strategy,
/// thresholds, no ping-pong) read at most `STALE_CANDIDATE_MAX_AGE_MS` ago with `LANDING_ROOM` under every line, so a
/// failed read (another rate-limited account) is never a landing and the cooldown this move starts cannot end on an
/// account about to cross. A chosen account stays the only one looked at.
pub fn stale_candidates(
    providers: &[ProviderUsage],
    provider: Provider,
    settings: &AutoSwitchSettings,
    memory: &AutoSwitchMemory,
    now_ms: f64,
) -> Vec<ProviderUsage> {
    let fresh: Vec<ProviderUsage> = rank_candidates(providers, provider, settings, memory, now_ms, false)
        .into_iter()
        .filter(|u| now_ms - u.fetched_at <= STALE_CANDIDATE_MAX_AGE_MS && line_room(u, settings, now_ms) >= LANDING_ROOM)
        .collect();
    chosen(fresh, settings, provider)
}

fn chosen(candidates: Vec<ProviderUsage>, settings: &AutoSwitchSettings, provider: Provider) -> Vec<ProviderUsage> {
    match settings.target.get(&provider) {
        Some(t) => candidates.into_iter().filter(|u| account_key(u) == *t).collect(),
        None => candidates,
    }
}

/// `nextAvailable`: when the first account is back below the thresholds (with its e-mail).
pub fn next_available(
    providers: &[ProviderUsage],
    provider: Provider,
    settings: &AutoSwitchSettings,
    now_ms: f64,
    only_key: Option<&str>,
) -> Option<(Option<String>, f64)> {
    let mut best: Option<(Option<String>, f64)> = None;
    for u in providers {
        if u.provider != provider
            || only_key.is_some_and(|k| !k.is_empty() && account_key(u) != k)
            || card_state(u) == CardState::Expired
            || u.windows.is_empty()
        {
            continue;
        }
        let at = u
            .windows
            .iter()
            .filter(|w| {
                let t = settings.threshold(w.id);
                t.enabled && effective_percent(w, now_ms) >= f64::from(t.percent) && w.resets_at * 1000.0 > now_ms
            })
            .map(|w| w.resets_at)
            .reduce(f64::max);
        let Some(at) = at else { continue };
        if best.as_ref().is_none_or(|(_, b)| at < *b) {
            best = Some((u.email.clone().filter(|e| !e.is_empty()), at));
        }
    }
    best
}

/// Why nothing happens (`AutoSwitchSkip`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Skip {
    Off,
    NoMain,
    Below,
    Cooldown,
    Offered,
    NoCandidate,
}

/// `reason` of a switch or offer.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Reason {
    Limit,
    /// Back to the primary account (no trigger: the main account may be fine).
    Return,
    /// 1.2.6: the at-limit escape (the account is over its own thresholds but has the most room).
    Escape,
    /// 1.2.6: the main account cannot work (`dead_main`; no trigger).
    Dead(Dead),
    /// 1.2.8: the main account's limits cannot be read (a 429) and its last numbers are old (`stale_main`; no trigger).
    Stale,
    /// 1.3.1: "evenly" in a group: another account has clearly more left (no trigger).
    Spread,
    /// 1.3.1: an account of the group has room again, so its reserve rests (no trigger).
    Regular,
}

impl Reason {
    /// `SwitchOffer.reason`.
    pub fn as_str(self) -> &'static str {
        match self {
            Reason::Limit => "limit",
            Reason::Return => "return",
            Reason::Escape => "escape",
            Reason::Dead(_) => "dead",
            Reason::Stale => "stale",
            Reason::Spread => "spread",
            Reason::Regular => "regular",
        }
    }
}

/// `AutoSwitchPlan`.
#[derive(Debug, Clone, PartialEq)]
pub enum Plan {
    None(Skip),
    Act {
        switch: bool,
        reason: Reason,
        from: ProviderUsage,
        trigger: Option<Trigger>,
        candidates: Vec<ProviderUsage>,
    },
    /// No account has room: told once per limit period of the main account.
    Exhausted {
        from: ProviderUsage,
        trigger: Trigger,
        next: Option<(Option<String>, f64)>,
        target: Option<String>,
    },
}

fn told(memory: &AutoSwitchMemory, provider: Provider, key: &str, window: WindowId, resets_at: f64) -> bool {
    memory
        .offered
        .iter()
        .any(|m| m.provider == provider && m.key == key && m.window == window && (m.resets_at - resets_at).abs() <= SAME_PERIOD_S)
}

/// `offerKey`.
pub fn offer_key(kind: &str, key: &str) -> String {
    if kind == "limit" { key.to_string() } else { format!("{kind}:{key}") }
}

/// The offer of this `kind` about the main account ("dead": `dead_offer_mark`, "stale": `stale_offer_mark`) was told and
/// its mark has not run out.
pub(crate) fn told_until(memory: &AutoSwitchMemory, provider: Provider, kind: &str, key: &str, now_ms: f64) -> bool {
    let key = offer_key(kind, key);
    memory.offered.iter().any(|m| m.provider == provider && m.key == key && m.resets_at * 1000.0 > now_ms)
}

/// The last switch or attempt is less than the cooldown ago.
pub(crate) fn cooling(settings: &AutoSwitchSettings, memory: &AutoSwitchMemory, provider: Provider, now_ms: f64) -> bool {
    memory
        .last
        .get(&provider)
        .is_some_and(|last| now_ms >= *last && now_ms - last < f64::from(settings.cooldown_minutes) * 60_000.0)
}

/// `planAutoSwitch`, inside the group of the account in use when it has one (1.3.1).
pub fn plan_auto_switch(
    providers: &[ProviderUsage],
    provider: Provider,
    settings: &AutoSwitchSettings,
    memory: &AutoSwitchMemory,
    now_ms: f64,
) -> Plan {
    match active_group(providers, provider, settings, memory) {
        Some(group) => plan_in_group(group, providers, settings, memory, now_ms),
        None => plan_accounts(providers, provider, settings, memory, now_ms),
    }
}

/// `planAutoSwitch` between all of `providers`.
pub(crate) fn plan_accounts(
    providers: &[ProviderUsage],
    provider: Provider,
    settings: &AutoSwitchSettings,
    memory: &AutoSwitchMemory,
    now_ms: f64,
) -> Plan {
    if !auto_switch_on(settings, provider) {
        return Plan::None(Skip::Off);
    }
    let Some(from) = main_card(providers, provider) else { return Plan::None(Skip::NoMain) };
    let cooling = cooling(settings, memory, provider, now_ms);
    let switch = settings.mode == Mode::Switch;
    let key = account_key(from);
    let candidates = rank_candidates(providers, provider, settings, memory, now_ms, false);
    // Back to the primary account once it was left and is usable again.
    if let Some(primary) = settings.primary.get(&provider)
        && settings.return_home
        && memory.away.get(&provider) == Some(primary)
        && key != *primary
        && !cooling
    {
        let home = candidates.iter().find(|u| account_key(u) == *primary);
        let offered_back = memory
            .offered
            .iter()
            .any(|m| m.provider == provider && m.key == offer_key("return", primary) && m.resets_at * 1000.0 > now_ms);
        if let Some(home) = home
            && !(!switch && offered_back)
        {
            return Plan::Act {
                switch,
                reason: Reason::Return,
                from: from.clone(),
                trigger: None,
                candidates: vec![home.clone()],
            };
        }
    }
    let dead = dead_main(from);
    let trigger = switch_trigger(from, settings, now_ms);
    // 1.2.8: a rate-limited main account below its lines on old numbers (a crossing is a trigger like any other).
    let stale = dead.is_none() && trigger.is_none() && stale_main(from, now_ms);
    if dead.is_none() && trigger.is_none() && !stale {
        return Plan::None(Skip::Below);
    }
    if cooling {
        return Plan::None(Skip::Cooldown);
    }
    if let Some(cause) = dead {
        // 1.2.6: a dead main account is left like one at its limit: the normal choice, else any account with room. Its
        // offer is told once in a few hours; it gets no "left" mark (a dead copy is never a candidate anyway, and once it
        // reads fine again it may be returned to).
        if !switch && told_until(memory, provider, "dead", &key, now_ms) {
            return Plan::None(Skip::Offered);
        }
        let usable = chosen(candidates, settings, provider);
        let candidates =
            if usable.is_empty() { escape_candidates(providers, provider, settings, Some(memory), now_ms) } else { usable };
        if candidates.is_empty() {
            return Plan::None(Skip::NoCandidate);
        }
        return Plan::Act { switch, reason: Reason::Dead(cause), from: from.clone(), trigger: None, candidates };
    }
    if stale {
        // 1.2.8: only to an account read just now with room to spare (one nobody can measure is no better a place): no
        // escape, no "exhausted" notice, and no "left" mark (no trigger), so it can be returned to once it reads again.
        if !switch && told_until(memory, provider, "stale", &key, now_ms) {
            return Plan::None(Skip::Offered);
        }
        let candidates = stale_candidates(providers, provider, settings, memory, now_ms);
        if candidates.is_empty() {
            return Plan::None(Skip::NoCandidate);
        }
        return Plan::Act { switch, reason: Reason::Stale, from: from.clone(), trigger: None, candidates };
    }
    let Some(trigger) = trigger else { return Plan::None(Skip::Below) };
    if !switch && told(memory, provider, &offer_key("limit", &key), trigger.window, trigger.resets_at) {
        return Plan::None(Skip::Offered);
    }
    let usable = chosen(candidates, settings, provider);
    if usable.is_empty() {
        // The main account is at its limit and nobody is below the thresholds: staying means no work at all, so the account
        // with the most room left takes over (switched or offered like any limit switch).
        let escape = escape_candidates(providers, provider, settings, Some(memory), now_ms);
        if !escape.is_empty() {
            return Plan::Act { switch, reason: Reason::Escape, from: from.clone(), trigger: Some(trigger), candidates: escape };
        }
        // "All accounts are over the threshold" only when that is known: some other saved account exists and none of them
        // is still waiting for its numbers.
        let target = settings.target.get(&provider);
        let others: Vec<&ProviderUsage> = providers
            .iter()
            .filter(|u| {
                u.provider == provider
                    && u.managed == Some(true)
                    && !u.active
                    && card_state(u) != CardState::Expired
                    // 1.2.6: a lapsed subscription is never a target, nor one still waiting for its numbers.
                    && u.status != Status::Lapsed
                    && target.is_none_or(|t| account_key(u) == *t)
            })
            .collect();
        let unknown = others.iter().any(|u| {
            u.status != Status::Ok
                || u.source != Source::Live
                || u.windows.is_empty()
                || now_ms - u.fetched_at > CANDIDATE_MAX_AGE_MS
        });
        if others.is_empty() || unknown {
            return Plan::None(Skip::NoCandidate);
        }
        if told(memory, provider, &offer_key("exhausted", &key), trigger.window, trigger.resets_at) {
            return Plan::None(Skip::NoCandidate);
        }
        let next = next_available(providers, provider, settings, now_ms, target.map(String::as_str));
        return Plan::Exhausted { from: from.clone(), trigger, next, target: target.cloned() };
    }
    Plan::Act { switch, reason: Reason::Limit, from: from.clone(), trigger: Some(trigger), candidates: usable }
}

/// `manualCandidates`: the user's "switch now": the chosen account (`to`) or every usable saved account with more room than
/// the main one, best first. Thresholds still apply; the no-ping-pong marks do not.
pub fn manual_candidates(
    providers: &[ProviderUsage],
    provider: Provider,
    settings: &AutoSwitchSettings,
    now_ms: f64,
    to: Option<&str>,
) -> Vec<ProviderUsage> {
    let all = rank_candidates(providers, provider, settings, &AutoSwitchMemory::default(), now_ms, true);
    if let Some(to) = to.filter(|t| !t.is_empty()) {
        return all.into_iter().filter(|u| account_key(u) == to).collect();
    }
    let main_room = match main_card(providers, provider) {
        Some(m) if current(m) && !m.windows.is_empty() => room_of(m, now_ms),
        _ => -1.0,
    };
    all.into_iter().filter(|u| room_of(u, now_ms) > main_room).collect()
}

fn prune(memory: AutoSwitchMemory, now_ms: f64) -> AutoSwitchMemory {
    let ahead = |marks: Vec<Mark>| {
        let kept: Vec<Mark> = marks.into_iter().filter(|m| m.resets_at * 1000.0 > now_ms).collect();
        let skip = kept.len().saturating_sub(MAX_MARKS);
        kept.into_iter().skip(skip).collect::<Vec<_>>()
    };
    AutoSwitchMemory {
        last: memory.last,
        left: ahead(memory.left),
        offered: ahead(memory.offered),
        away: memory.away,
        group: memory.group,
    }
}

/// `rememberSwitch`: the cooldown starts; an account left because of a limit stays out until that limit resets; leaving
/// the primary account remembers it (return home), reaching it forgets that.
pub fn remember_switch(
    memory: &AutoSwitchMemory,
    provider: Provider,
    from: &ProviderUsage,
    trigger: Option<Trigger>,
    now_ms: f64,
    to_key: Option<&str>,
    primary: Option<&str>,
) -> AutoSwitchMemory {
    let from_key = account_key(from);
    let left = match trigger {
        Some(t) => {
            let mut left: Vec<Mark> =
                memory.left.iter().filter(|m| !(m.provider == provider && m.key == from_key)).cloned().collect();
            left.push(Mark { provider, key: from_key.clone(), window: t.window, resets_at: t.resets_at });
            left
        }
        None => memory.left.clone(),
    };
    let mut away = memory.away.clone();
    match (to_key, primary) {
        (Some(to), Some(p)) if to == p => {
            away.remove(&provider);
        }
        (Some(_), Some(p)) if from_key == p => {
            away.insert(provider, p.to_string());
        }
        _ => {}
    }
    let mut last = memory.last.clone();
    last.insert(provider, now_ms);
    let (offered, group) = (memory.offered.clone(), memory.group.clone());
    prune(AutoSwitchMemory { last, left, offered, away, group }, now_ms)
}

/// `rememberTold`: the memory after a notice was shown.
pub fn remember_told(
    memory: &AutoSwitchMemory,
    provider: Provider,
    key: &str,
    window: WindowId,
    resets_at: f64,
    now_ms: f64,
) -> AutoSwitchMemory {
    let mut m = memory.clone();
    m.offered.push(Mark { provider, key: key.to_string(), window, resets_at });
    prune(m, now_ms)
}

/// `returnOfferMark`: a return offer has no limit period; it is not repeated for a few hours.
pub fn return_offer_mark(now_ms: f64) -> (WindowId, f64) {
    (WindowId::FiveHour, (now_ms / 1000.0).floor() + RETURN_OFFER_S)
}

/// `deadOfferMark`: an offer about a dead main account has no limit period either; it is not repeated for a few hours.
pub fn dead_offer_mark(now_ms: f64) -> (WindowId, f64) {
    (WindowId::FiveHour, (now_ms / 1000.0).floor() + DEAD_NOTICE_S)
}

/// `staleOfferMark` (1.2.8): an offer about a rate-limited main account is not repeated for an hour.
pub fn stale_offer_mark(now_ms: f64) -> (WindowId, f64) {
    (WindowId::FiveHour, (now_ms / 1000.0).floor() + STALE_NOTICE_S)
}

/// `normalizeAutoSwitchMemory`: damaged entries are dropped.
pub fn normalize_auto_switch_memory(value: Option<&Value>) -> AutoSwitchMemory {
    let Some(v) = js::record(value) else { return AutoSwitchMemory::default() };
    let mut last = BTreeMap::new();
    if let Some(l) = js::record(v.get("last")) {
        for p in Provider::ALL {
            if let Some(at) = js::finite(l.get(p.as_str())).filter(|a| *a > 0.0) {
                last.insert(p, at);
            }
        }
    }
    let marks = |raw: Option<&Value>| -> Vec<Mark> {
        let all: Vec<Mark> = raw
            .and_then(Value::as_array)
            .map(|a| {
                a.iter()
                    .filter_map(|m| {
                        let m = m.as_object()?;
                        let provider = m.get("provider").and_then(Value::as_str).and_then(Provider::parse)?;
                        let key = is_key(m.get("key"))?.to_string();
                        let window = m.get("window").and_then(Value::as_str).and_then(WindowId::parse)?;
                        let resets_at = js::finite(m.get("resetsAt")).filter(|r| *r > 0.0)?;
                        Some(Mark { provider, key, window, resets_at })
                    })
                    .collect()
            })
            .unwrap_or_default();
        let skip = all.len().saturating_sub(MAX_MARKS);
        all.into_iter().skip(skip).collect()
    };
    AutoSwitchMemory {
        last,
        left: marks(v.get("left")),
        offered: marks(v.get("offered")),
        away: per_provider(v.get("away")),
        group: ids_per_provider(v.get("group")),
    }
}

/// `SwitchOffer`: shown in the limits panel until taken, dismissed or no longer true.
#[derive(Debug, Clone, PartialEq)]
pub struct SwitchOffer {
    pub provider: Provider,
    pub reason: Reason,
    /// Card id of the proposed account (`claude:<record>` / `codex:<record>`).
    pub to: String,
    pub to_email: Option<String>,
    pub from_email: Option<String>,
    pub window: Option<WindowId>,
    pub percent: Option<f64>,
    /// 1.2.6, `Escape`: the proposed account's room (0-100, rounded). 1.3.1: also `Spread`.
    pub room: Option<f64>,
    /// 1.3.1, `Spread` / `Regular`: the name of the group.
    pub group: Option<String>,
}

impl SwitchOffer {
    pub fn to_value(&self) -> Value {
        let mut m = Map::new();
        m.insert("provider".into(), self.provider.as_str().into());
        m.insert("reason".into(), self.reason.as_str().into());
        if self.reason == Reason::Dead(Dead::Lapsed) {
            m.insert("lapsed".into(), true.into());
        }
        m.insert("to".into(), self.to.clone().into());
        if let Some(e) = &self.to_email {
            m.insert("toEmail".into(), e.clone().into());
        }
        if let Some(e) = &self.from_email {
            m.insert("fromEmail".into(), e.clone().into());
        }
        if let Some(w) = self.window {
            m.insert("window".into(), w.as_str().into());
        }
        if let Some(p) = self.percent {
            m.insert("percent".into(), js::num(p));
        }
        if let Some(r) = self.room {
            m.insert("room".into(), js::num(r));
        }
        if let Some(g) = &self.group {
            m.insert("group".into(), g.clone().into());
        }
        Value::Object(m)
    }
}

/// `SwitchNoticeKind`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NoticeKind {
    Switched,
    Returned,
    Offer,
    ReturnOffer,
    Exhausted,
    Failed,
    /// 1.2.6: the at-limit escape switched / offers (every account is over its thresholds).
    Escaped,
    EscapeOffer,
    /// 1.2.6: the main account cannot work (`SwitchNotice::dead` says why).
    DeadSwitched,
    DeadOffer,
    /// 1.2.8: the main account's limits cannot be read (a 429): switched to / offers an account read just now.
    StaleSwitched,
    StaleOffer,
    /// 1.3.1: "evenly" in a group switched / offers.
    SpreadSwitched,
    SpreadOffer,
    /// 1.3.1: the reserve of a group rests again / may rest.
    RegularSwitched,
    RegularOffer,
    /// 1.3.1: some work started with a group, whose account took over.
    GroupStarted,
}

impl NoticeKind {
    /// The notice kinds of `reason`: (offer, switched).
    pub fn of(reason: Reason) -> (NoticeKind, NoticeKind) {
        match reason {
            Reason::Limit => (NoticeKind::Offer, NoticeKind::Switched),
            Reason::Return => (NoticeKind::ReturnOffer, NoticeKind::Returned),
            Reason::Escape => (NoticeKind::EscapeOffer, NoticeKind::Escaped),
            Reason::Dead(_) => (NoticeKind::DeadOffer, NoticeKind::DeadSwitched),
            Reason::Stale => (NoticeKind::StaleOffer, NoticeKind::StaleSwitched),
            Reason::Spread => (NoticeKind::SpreadOffer, NoticeKind::SpreadSwitched),
            Reason::Regular => (NoticeKind::RegularOffer, NoticeKind::RegularSwitched),
        }
    }

    /// An offer (with a "Switch to X" button).
    pub fn is_offer(self) -> bool {
        matches!(
            self,
            NoticeKind::Offer
                | NoticeKind::ReturnOffer
                | NoticeKind::EscapeOffer
                | NoticeKind::DeadOffer
                | NoticeKind::StaleOffer
                | NoticeKind::SpreadOffer
                | NoticeKind::RegularOffer
        )
    }

    /// What an accepted offer of this kind did.
    pub fn accepted(self) -> NoticeKind {
        match self {
            NoticeKind::ReturnOffer => NoticeKind::Returned,
            NoticeKind::EscapeOffer => NoticeKind::Escaped,
            NoticeKind::DeadOffer => NoticeKind::DeadSwitched,
            NoticeKind::StaleOffer => NoticeKind::StaleSwitched,
            NoticeKind::SpreadOffer => NoticeKind::SpreadSwitched,
            NoticeKind::RegularOffer => NoticeKind::RegularSwitched,
            _ => NoticeKind::Switched,
        }
    }
}

/// `SwitchNotice`.
#[derive(Debug, Clone, PartialEq)]
pub struct SwitchNotice {
    pub kind: NoticeKind,
    pub provider: Provider,
    pub from_email: Option<String>,
    pub to_email: Option<String>,
    pub window: Option<WindowId>,
    pub percent: Option<f64>,
    /// `Exhausted`: epoch seconds when the first account is usable again.
    pub resets_at: Option<f64>,
    /// `Exhausted` with a chosen target account.
    pub target_only: bool,
    /// `Escaped` / `EscapeOffer`: the room of the account switched to (0-100, rounded).
    pub room: Option<f64>,
    /// `DeadSwitched` / `DeadOffer`: why the main account cannot work.
    pub dead: Option<Dead>,
    /// 1.3.1: the name of the group, for the notices of one.
    pub group: Option<String>,
}

impl SwitchNotice {
    pub fn new(kind: NoticeKind, provider: Provider) -> Self {
        Self {
            kind,
            provider,
            from_email: None,
            to_email: None,
            window: None,
            percent: None,
            resets_at: None,
            target_only: false,
            room: None,
            dead: None,
            group: None,
        }
    }
}

type Fn0<T> = Arc<dyn Fn() -> T + Send + Sync>;

/// `AutoSwitcherOptions`.
pub struct AutoSwitcherOptions {
    /// `auto-switch.json`: switches and notices (cooldown, no ping-pong, return home); never a credential.
    pub file: PathBuf,
    pub settings: Fn0<AutoSwitchSettings>,
    pub providers: Fn0<Vec<ProviderUsage>>,
    /// Whether switching this provider is possible on this system (Claude profiles need Windows or Linux).
    pub supported: Arc<dyn Fn(Provider) -> bool + Send + Sync>,
    /// A swap, a login or a recovery runs or is unresolved: nothing is switched (tried again on the next state).
    pub busy: Fn0<bool>,
    /// The family rules for the target, right before the switch; a refusal skips that candidate.
    pub validate: Arc<dyn Fn(Provider, String) -> BoxFuture<'static, Option<SwapResult>> + Send + Sync>,
    /// "Make main" of the card's account.
    pub swap: Arc<dyn Fn(Provider, String) -> BoxFuture<'static, SwapResult> + Send + Sync>,
    /// 1.3.1: whether a switch now would cut into a turn of an agent. A move that can wait then waits.
    pub working: Arc<dyn Fn(Provider) -> bool + Send + Sync>,
    pub notify: Arc<dyn Fn(&SwitchNotice) + Send + Sync>,
    /// The offer or the memory shown in the limits panel changed.
    pub changed: Fn0<()>,
    pub now: Fn0<f64>,
    pub rt: tokio::runtime::Handle,
}

const RETRY_BUSY: Duration = Duration::from_secs(5);
/// How long a start waits for accounts that are busy, and how often it looks.
const START_WAIT: Duration = Duration::from_secs(15);
const START_LOOK: Duration = Duration::from_millis(200);

/// A swap that failed because of the account it was to go to; another one may still take over. Anything else (a lock, a
/// write, an unfinished swap) fails for every account alike.
fn is_about_the_account(result: &SwapResult) -> bool {
    matches!(
        result.error,
        Some(
            SwapError::NoTarget
                | SwapError::Dead
                | SwapError::Transient
                | SwapError::Duplicate
                | SwapError::SameAccount
                | SwapError::Foreign
        )
    )
}

/// 1.2.8: the wait before the next retry while a swap or a login keeps the switcher busy: 5 s, doubling up to 80 s (a long
/// login is not polled every few seconds; the next state of the limits looks again anyway).
fn busy_retry_delay(retries: u32) -> Duration {
    RETRY_BUSY * 2u32.pow(retries.min(4))
}

struct Inner {
    memory: AutoSwitchMemory,
    offer: Option<SwitchOffer>,
    running: bool,
    pending: Option<Vec<ProviderUsage>>,
    retry: Option<tokio::task::JoinHandle<()>>,
    /// Busy retries in a row (`busy_retry_delay`); back to 0 once a state is looked at while not busy.
    busy_retries: u32,
}

/// `AutoSwitcher`.
pub struct AutoSwitcher {
    o: AutoSwitcherOptions,
    inner: Mutex<Inner>,
}

/// Clears `running` when the evaluation ends early (a panic, a dropped future); a normal end hands `running` over or clears
/// it under the lock that takes the parked state ([`AutoSwitcher::next_or_stop`]) and disarms this.
struct Running<'a>(&'a AutoSwitcher, bool);

impl<'a> Running<'a> {
    fn new(switcher: &'a AutoSwitcher) -> Self {
        Self(switcher, true)
    }

    fn disarm(&mut self) {
        self.1 = false;
    }
}

impl Drop for Running<'_> {
    fn drop(&mut self) {
        if self.1 {
            self.0.inner.lock().running = false;
        }
    }
}

impl AutoSwitcher {
    pub fn new(o: AutoSwitcherOptions) -> Arc<Self> {
        let memory = Self::load(&o.file);
        let inner = Inner { memory, offer: None, running: false, pending: None, retry: None, busy_retries: 0 };
        Arc::new(Self { o, inner: Mutex::new(inner) })
    }

    pub fn current_offer(&self) -> Option<SwitchOffer> {
        self.inner.lock().offer.clone()
    }

    pub fn away(&self) -> Map<String, Value> {
        self.inner.lock().memory.away_value()
    }

    pub fn snapshot(&self) -> AutoSwitchMemory {
        self.inner.lock().memory.clone()
    }

    fn now(&self) -> f64 {
        (self.o.now)()
    }

    /// A new state of the accounts (after every poll). One evaluation runs at a time; a state meanwhile is looked at next.
    pub async fn on_state(self: &Arc<Self>, providers: Vec<ProviderUsage>) {
        {
            let mut g = self.inner.lock();
            if g.running {
                g.pending = Some(providers);
                return;
            }
            g.running = true;
        }
        self.drain(providers).await;
    }

    /// Looks at `state` and then at every state parked meanwhile; the caller holds `running`, which ends here.
    async fn drain(self: &Arc<Self>, state: Vec<ProviderUsage>) {
        let mut running = Running::new(self.as_ref());
        let mut next = Some(state);
        while let Some(state) = next {
            self.inner.lock().pending = None;
            if !(self.o.busy)() {
                self.inner.lock().busy_retries = 0;
            }
            self.drop_stale_offer(&state);
            for provider in Provider::ALL {
                self.evaluate(provider, &state).await;
            }
            next = self.next_or_stop();
        }
        running.disarm();
    }

    /// The state parked while `running` (it keeps `running` for it), or `running` ends: one lock, so a state parked at the
    /// last moment is never lost.
    fn next_or_stop(&self) -> Option<Vec<ProviderUsage>> {
        let mut g = self.inner.lock();
        let next = g.pending.take();
        if next.is_none() {
            g.running = false;
        }
        next
    }

    pub fn dispose(&self) {
        if let Some(t) = self.inner.lock().retry.take() {
            t.abort();
        }
    }

    /// Busy now: the same evaluation runs again in a few seconds with the latest state (`busy_retry_delay`).
    fn later(self: &Arc<Self>) {
        let mut g = self.inner.lock();
        if g.retry.is_some() {
            return;
        }
        let delay = busy_retry_delay(g.busy_retries);
        g.busy_retries = g.busy_retries.saturating_add(1);
        let weak = Arc::downgrade(self);
        g.retry = Some(self.o.rt.spawn(async move {
            tokio::time::sleep(delay).await;
            let Some(me) = weak.upgrade() else { return };
            me.inner.lock().retry = None;
            let providers = (me.o.providers)();
            me.on_state(providers).await;
        }));
    }

    fn memory(&self) -> AutoSwitchMemory {
        self.inner.lock().memory.clone()
    }

    async fn evaluate(self: &Arc<Self>, provider: Provider, providers: &[ProviderUsage]) {
        if !(self.o.supported)(provider) {
            return;
        }
        let settings = (self.o.settings)();
        let now = self.now();
        let plan = plan_auto_switch(providers, provider, &settings, &self.memory(), now);
        let (switch, reason, from, trigger, candidates) = match plan {
            Plan::None(_) => return,
            Plan::Exhausted { from, trigger, next, target } => {
                // Nobody has room: stay, and say so once in this limit period (with the account that is usable first).
                let key = offer_key("exhausted", &account_key(&from));
                self.remember(remember_told(&self.memory(), provider, &key, trigger.window, trigger.resets_at, now));
                let mut n = SwitchNotice::new(NoticeKind::Exhausted, provider);
                n.from_email = from.email.clone();
                n.to_email = match &next {
                    Some((Some(email), _)) => Some(email.clone()),
                    _ => target.clone(),
                };
                n.resets_at = next.map(|(_, at)| at);
                n.target_only = target.is_some();
                n.group = active_group(providers, provider, &settings, &self.memory()).map(|g| g.name.clone());
                self.tell(&n);
                return;
            }
            Plan::Act { switch, reason, from, trigger, candidates } => (switch, reason, from, trigger, candidates),
        };
        if (self.o.busy)() {
            self.later();
            return;
        }
        // Nothing is at a limit: these moves do not cut into the work of anybody. The next state looks again.
        let can_wait = matches!(reason, Reason::Spread | Reason::Regular);
        if switch && can_wait && !settings.keep_sessions && (self.o.working)(provider) {
            return;
        }
        let group =
            can_wait.then(|| active_group(providers, provider, &settings, &self.memory()).map(|g| g.name.clone())).flatten();
        let returning = reason == Reason::Return;
        let from_key = account_key(&from);
        let (offer_kind, switched_kind) = NoticeKind::of(reason);
        let dead = match reason {
            Reason::Dead(cause) => Some(cause),
            _ => None,
        };
        // Rounded like everywhere it shows (`percentLeft`): what was used is rounded, not what is left.
        let room_of_target = |to: &ProviderUsage| {
            matches!(reason, Reason::Escape | Reason::Spread).then(|| 100.0 - js_round(100.0 - room_of(to, now)))
        };
        if !switch {
            // The first candidate the family rules allow is offered; the offer is told once per limit period (a dead main
            // account's once in a few hours).
            let to = self.first_allowed(provider, &candidates).await;
            let (window, resets_at) = match (reason, trigger) {
                (Reason::Dead(_), _) => dead_offer_mark(now),
                (Reason::Stale, _) => stale_offer_mark(now),
                (Reason::Return, _) | (_, None) => return_offer_mark(now),
                (_, Some(t)) => (t.window, t.resets_at),
            };
            let key = match reason {
                Reason::Return => offer_key("return", settings.primary.get(&provider).map_or("", String::as_str)),
                Reason::Dead(_) => offer_key("dead", &from_key),
                Reason::Stale => offer_key("stale", &from_key),
                Reason::Spread | Reason::Regular => offer_key(reason.as_str(), &from_key),
                _ => offer_key("limit", &from_key),
            };
            self.remember(remember_told(&self.memory(), provider, &key, window, resets_at, now));
            let Some(to) = to else { return };
            self.set_offer(Some(SwitchOffer {
                provider,
                reason,
                to: to.account_id.clone(),
                to_email: to.email.clone(),
                from_email: from.email.clone(),
                window: trigger.map(|t| t.window),
                percent: trigger.map(|t| t.percent),
                room: room_of_target(&to),
                group: group.clone(),
            }));
            let mut n = SwitchNotice::new(offer_kind, provider);
            n.from_email = from.email.clone();
            n.to_email = to.email.clone();
            n.window = trigger.map(|t| t.window);
            n.percent = trigger.map(|t| t.percent);
            n.room = room_of_target(&to);
            n.dead = dead;
            n.group = group;
            self.tell(&n);
            return;
        }
        // Switch at once: the cooldown starts with the attempt, also when every candidate is refused.
        let mut failed: Option<&ProviderUsage> = None;
        self.remember(remember_switch(&self.memory(), provider, &from, trigger, now, None, None));
        for candidate in &candidates {
            if (self.o.busy)() {
                self.later();
                return;
            }
            if self.validate(provider, candidate).await.is_some() {
                continue;
            }
            let result = self.swap(provider, candidate).await;
            if result.ok {
                let primary = settings.primary.get(&provider).map(String::as_str);
                let to_key = account_key(candidate);
                self.remember(remember_switch(&self.memory(), provider, &from, trigger, self.now(), Some(&to_key), primary));
                if self.current_offer().is_some_and(|o| o.provider == provider) {
                    self.set_offer(None);
                }
                let mut n = SwitchNotice::new(switched_kind, provider);
                n.from_email = from.email.clone();
                n.to_email = result.email.clone().or(candidate.email.clone());
                if !returning {
                    n.window = trigger.map(|t| t.window);
                    n.percent = trigger.map(|t| t.percent);
                }
                n.room = room_of_target(candidate);
                n.dead = dead;
                n.group = group;
                self.tell(&n);
                return;
            }
            failed = failed.or(Some(candidate));
            if !is_about_the_account(&result) {
                break;
            }
        }
        // Told once, and only when no account took over.
        if let Some(candidate) = failed {
            let mut n = SwitchNotice::new(NoticeKind::Failed, provider);
            n.from_email = from.email.clone();
            n.to_email = candidate.email.clone();
            self.tell(&n);
        }
    }

    /// "Switch to X" of an offer (notification button or the panel): only while the offer is still current and X is still
    /// usable; counts like an automatic switch.
    pub async fn accept_offer(self: &Arc<Self>) -> SwapResult {
        let Some(offer) = self.current_offer() else { return SwapResult::fail(SwapError::Invalid) };
        if (self.o.busy)() || self.inner.lock().running {
            return SwapResult::fail(SwapError::Busy);
        }
        let providers = (self.o.providers)();
        let Some(target) = providers.iter().find(|u| u.account_id == offer.to).cloned() else {
            self.set_offer(None);
            return SwapResult::fail(SwapError::NoTarget);
        };
        // Thresholds hold in every mode: an offer whose account went over one meanwhile is withdrawn.
        let key = account_key(&target);
        let settings = (self.o.settings)();
        let now = self.now();
        // An at-limit escape's account is over a threshold by definition: it stays acceptable while the escape holds.
        if manual_candidates(&providers, offer.provider, &settings, now, Some(&key)).is_empty()
            && !escape_candidates(&providers, offer.provider, &settings, None, now).iter().any(|u| account_key(u) == key)
        {
            self.set_offer(None);
            return SwapResult::fail_named(SwapError::NoTarget, target.email.clone());
        }
        self.run(offer.provider, vec![target]).await
    }

    pub fn dismiss_offer(&self) {
        self.set_offer(None);
    }

    /// The user's "switch now": to the chosen account (`to`, an account key) or the best usable saved account with more
    /// room than the main one; `noTarget` when there is none.
    pub async fn switch_now(self: &Arc<Self>, provider: Provider, to: Option<&str>) -> SwapResult {
        if !(self.o.supported)(provider) {
            return SwapResult::fail(SwapError::Unsupported);
        }
        if (self.o.busy)() || self.inner.lock().running {
            return SwapResult::fail(SwapError::Busy);
        }
        let (providers, settings) = ((self.o.providers)(), (self.o.settings)());
        let mut candidates = manual_candidates(&providers, provider, &settings, self.now(), to);
        // The best account is one of the group in use; an account the user names may be any.
        if to.is_none()
            && let Some(group) = active_group(&providers, provider, &settings, &self.memory())
        {
            candidates.retain(|u| group.has(&account_key(u)));
        }
        self.run(provider, candidates).await
    }

    /// The group whose accounts take turns now, per provider.
    pub fn groups_in_use(&self) -> Map<String, Value> {
        let (providers, settings, memory) = ((self.o.providers)(), (self.o.settings)(), self.memory());
        let id = |p: Provider| {
            active_group(&providers, p, &settings, &memory).map(|g| (p.as_str().to_string(), Value::from(g.id.clone())))
        };
        Provider::ALL.into_iter().filter_map(id).collect()
    }

    /// Whether the settings have this group.
    pub fn knows_group(&self, provider: Provider, id: &str) -> bool {
        group_by_id(&(self.o.settings)(), provider, id).is_some()
    }

    /// The user made `card` the account in use by hand. One that is not of the group in use ends that group's turn, so nothing
    /// moves the user back to it.
    pub fn chosen_by_hand(&self, provider: Provider, card: &str) {
        let (settings, mut memory) = ((self.o.settings)(), self.memory());
        let key = (self.o.providers)().iter().find(|u| u.account_id == card).map(account_key);
        let group = memory.group.get(&provider).and_then(|id| group_by_id(&settings, provider, id));
        if group.is_some_and(|g| key.is_none_or(|k| !g.has(&k))) {
            memory.group.remove(&provider);
            self.remember(memory);
        }
    }

    /// Some work starts with the group `id` (`None`: without one, which is the default group once another group moved the
    /// account in use). An account of the group takes over first when it has to. `others_work`: how many agents of the
    /// provider work now that are not of this group; there is one sign-in for all, so they would go along.
    pub async fn start_in_group(
        self: &Arc<Self>,
        provider: Provider,
        id: Option<&str>,
        others_work: impl Fn() -> usize + Send,
    ) -> GroupStart {
        let settings = (self.o.settings)();
        let moved = self.memory().group.get(&provider).cloned();
        let id = match id.filter(|id| group_by_id(&settings, provider, id).is_some()) {
            Some(id) => Some(id.to_string()),
            None => moved.and_then(|was| settings.group.get(&provider).filter(|d| **d != was).cloned()),
        };
        let group = id.and_then(|id| group_by_id(&settings, provider, &id)).filter(|g| !g.accounts.is_empty()).cloned();
        let Some(group) = group.filter(|_| (self.o.supported)(provider)) else { return GroupStart::Ready };
        let candidates = match need_of(&group, &(self.o.providers)(), &settings, self.now()) {
            Need::Nothing => {
                self.set_group(provider, &group);
                return GroupStart::Ready;
            }
            Need::NoAccount => {
                let inside: Vec<ProviderUsage> =
                    (self.o.providers)().into_iter().filter(|u| u.provider == provider && group.has(&account_key(u))).collect();
                let next = next_available(&inside, provider, &settings, self.now(), None);
                return GroupStart::NoAccount { resets_at: next.map(|(_, at)| at) };
            }
            Need::Switch(candidates) => candidates,
        };
        let others = others_work();
        if others > 0 {
            return GroupStart::OthersWork(others);
        }
        // A poll or a sign-in may hold the accounts for a moment.
        let mut waited = Duration::ZERO;
        while (self.o.busy)() || self.inner.lock().running {
            if waited >= START_WAIT {
                return GroupStart::Failed(SwapResult::fail(SwapError::Busy));
            }
            tokio::time::sleep(START_LOOK).await;
            waited += START_LOOK;
        }
        let from = main_card(&(self.o.providers)(), provider).and_then(|m| m.email.clone());
        let result = self.run(provider, candidates).await;
        if !result.ok {
            return GroupStart::Failed(result);
        }
        self.set_group(provider, &group);
        let mut n = SwitchNotice::new(NoticeKind::GroupStarted, provider);
        n.from_email = from;
        n.to_email = result.email.clone();
        n.group = Some(group.name.clone());
        self.tell(&n);
        GroupStart::Switched { to: result.email }
    }

    fn set_group(&self, provider: Provider, group: &AccountGroup) {
        let mut memory = self.memory();
        if memory.group.insert(provider, group.id.clone()).as_ref() != Some(&group.id) {
            self.remember(memory);
        }
    }

    async fn run(self: &Arc<Self>, provider: Provider, candidates: Vec<ProviderUsage>) -> SwapResult {
        self.inner.lock().running = true;
        let mut running = Running::new(self.as_ref());
        let result = self.run_candidates(provider, candidates).await;
        // 1.2.8: a state of the limits that came while this ran was parked; it is looked at now (it keeps `running`), not
        // only with the next poll.
        let parked = self.next_or_stop();
        running.disarm();
        if let Some(state) = parked {
            let me = self.clone();
            self.o.rt.spawn(async move { me.drain(state).await });
        }
        result
    }

    async fn run_candidates(&self, provider: Provider, candidates: Vec<ProviderUsage>) -> SwapResult {
        let from = main_card(&(self.o.providers)(), provider).cloned();
        let mut refusal: Option<SwapResult> = None;
        for candidate in &candidates {
            if let Some(refused) = self.validate(provider, candidate).await {
                refusal = Some(refused);
                continue;
            }
            let result = self.swap(provider, candidate).await;
            if result.ok {
                let settings = (self.o.settings)();
                if let Some(from) = &from {
                    let trigger = switch_trigger(from, &settings, self.now());
                    let to_key = account_key(candidate);
                    let primary = settings.primary.get(&provider).map(String::as_str);
                    self.remember(remember_switch(&self.memory(), provider, from, trigger, self.now(), Some(&to_key), primary));
                }
                if self.current_offer().is_some_and(|o| o.provider == provider) {
                    self.set_offer(None);
                }
            }
            if result.ok || !is_about_the_account(&result) {
                return result;
            }
            refusal = Some(result);
        }
        refusal.unwrap_or_else(|| SwapResult::fail(SwapError::NoTarget))
    }

    async fn first_allowed(&self, provider: Provider, candidates: &[ProviderUsage]) -> Option<ProviderUsage> {
        for c in candidates {
            if self.validate(provider, c).await.is_none() {
                return Some(c.clone());
            }
        }
        None
    }

    async fn validate(&self, provider: Provider, candidate: &ProviderUsage) -> Option<SwapResult> {
        (self.o.validate)(provider, candidate.account_id.clone()).await
    }

    async fn swap(&self, provider: Provider, candidate: &ProviderUsage) -> SwapResult {
        (self.o.swap)(provider, candidate.account_id.clone()).await
    }

    /// An offer whose main account changed, whose reason is gone or whose account disappeared is withdrawn.
    fn drop_stale_offer(&self, providers: &[ProviderUsage]) {
        let Some(offer) = self.current_offer() else { return };
        let main = main_card(providers, offer.provider);
        let settings = (self.o.settings)();
        let same_main =
            main.is_some_and(|m| offer.from_email.as_ref().is_none_or(|f| f.is_empty() || account_key(m) == f.to_lowercase()));
        let reason = matches!(offer.reason, Reason::Return | Reason::Spread | Reason::Regular)
            || main.is_some_and(|m| {
                switch_trigger(m, &settings, self.now()).is_some() || dead_main(m).is_some() || stale_main(m, self.now())
            });
        let target = providers.iter().any(|u| u.account_id == offer.to);
        if !settings.enabled || !same_main || !reason || !target {
            self.set_offer(None);
        }
    }

    fn set_offer(&self, offer: Option<SwitchOffer>) {
        {
            let mut g = self.inner.lock();
            if g.offer == offer {
                return;
            }
            g.offer = offer;
        }
        // The panel catches up with the next state when this fails.
        let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| (self.o.changed)()));
    }

    fn tell(&self, notice: &SwitchNotice) {
        // A failed notification must not stop the switch logic.
        let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| (self.o.notify)(notice)));
    }

    fn remember(&self, memory: AutoSwitchMemory) {
        let away_changed = {
            let mut g = self.inner.lock();
            let changed = g.memory.away != memory.away || g.memory.group != memory.group;
            g.memory = memory.clone();
            changed
        };
        let mut m = Map::new();
        m.insert("version".into(), 1.into());
        m.insert("memory".into(), memory.to_value());
        let text = serde_json::to_string(&Value::Object(m)).unwrap_or_default();
        // Optional: at worst a cooldown restarts after a restart.
        if let Some(dir) = self.o.file.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        let _ = unimux_core::atomic_write::atomic_write(
            &self.o.file,
            text.as_bytes(),
            &unimux_core::atomic_write::AtomicWriteOptions::default(),
        );
        if away_changed {
            let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| (self.o.changed)()));
        }
    }

    fn load(file: &std::path::Path) -> AutoSwitchMemory {
        let Ok(text) = js::read_text(file) else { return AutoSwitchMemory::default() };
        match unimux_core::js_json::parse(&text) {
            Ok(raw) if raw.get("version").and_then(Value::as_f64) == Some(1.0) => normalize_auto_switch_memory(raw.get("memory")),
            _ => AutoSwitchMemory::default(),
        }
    }
}

#[cfg(test)]
mod tests;
