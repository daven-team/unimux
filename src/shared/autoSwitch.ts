/**
 * 1.1.2: switching the main AI account automatically when it nears a limit, like cswap does. Pure: the settings, the memory
 * that keeps the switches apart (cooldown, no ping-pong, one notice per limit period) and the decision what to do with a new
 * state of the accounts. The main process does the switch itself (the same "make main" as the card's menu) and checks the
 * family rules once more right before it, so a candidate here is only a proposal.
 *
 * Rules: the main account crossing a threshold switches to the best usable saved account (most room, earliest reset as
 * tie-break) or to the one account the user chose; never to an account at or over a threshold, never to an expired, dead or
 * switched-out copy, never twice within the cooldown and never back to an account left because of a limit before that
 * limit reset. With a primary account ("konto podstawowe") and "return after the reset" on, the app goes back to it once it
 * was left automatically and is usable again. When no account has room it stays and says so once per limit period.
 *
 * 1.2.6 (after cswap 0.29-0.30): the strategy "weekly-first" picks, among the usable accounts, the one whose 7-day window
 * resets soonest (a landing with 10 points under every threshold first, more room on a tie), so weekly quota that would
 * expire unused is spent first; a chosen account still wins. When the main account has hit a limit (100% in a window) and
 * nobody is below the thresholds, it escapes to the account with the most room (at least 3 points, never an expired, dead,
 * used-up or recently left one), switched or offered like any limit switch. An account without a 5-hour window (Ultra) is
 * judged on its weekly window alone. Rust (unimux-accounts auto_switch.rs) runs the same rules.
 *
 * 1.2.6: a main account that cannot work (`deadMain`: a lapsed subscription, or a usage 403 whose latest read came at least
 * 30 minutes after the last good one, so the read after the 403 hold was refused again) is left like one at its limit: the
 * normal choice (strategy, a chosen account wins), else any saved account with room. Its offer is told once in 3 hours; it
 * gets no "left" mark (a dead copy is never a candidate, and once it reads fine again it may be returned to). An expired or
 * signed-out login is the sign-in flow, not this one.
 *
 * 1.2.8 (after cswap #588/#620): a main account whose usage reads are refused with a 429 (`rateLimitedMain`) keeps its last
 * numbers; they only grow within a window, so they are a lower bound: at or over a line they switch as usual. Below every
 * line and older than 5 minutes (`staleMain`) the main account is left (reason `stale`) only for an account read at most
 * 3 minutes ago with LANDING_ROOM under every line (`staleCandidates`); with none it stays, silently. No "left" mark, so it
 * can be returned to once it reads again; the cooldown applies.
 */
import { normalizeAccountGroups, normalizeDefaultGroups, type AccountGroup } from './accountGroups';
import { isThresholdPercent, type LimitWindowAlert } from './alerts';
import type { MessageKey, MessageParams } from './i18n';
import { limitPhrase } from './limitAlerts';
import { cardState, effectivePercent, percentLeft, unpaidSubscription, type ProviderUsage, type UsageProvider, type UsageWindow } from './usage';

export type AutoSwitchMode = 'ask' | 'switch';
/** `room`: the most room (default, never written); `weekly-first`: the soonest weekly reset first. */
export type AutoSwitchStrategy = 'room' | 'weekly-first';

export interface AutoSwitchSettings {
  /** "Przełączaj konto Claude automatycznie" (off by default). */
  enabled: boolean;
  /** Also the Codex accounts saved in the app (off by default). */
  codex: boolean;
  fiveHour: LimitWindowAlert;
  sevenDay: LimitWindowAlert;
  /** `ask`: a notification with "Switch to X"; `switch`: at once, then a notification what happened. */
  mode: AutoSwitchMode;
  /** At most one automatic switch (or attempt) per provider in this many minutes. */
  cooldownMinutes: number;
  /** Per provider: the account (see `accountKey`) to switch to; absent: the one with the most room. */
  target: Partial<Record<UsageProvider, string>>;
  /** Per provider: the primary account ("konto podstawowe") the app returns to. */
  primary: Partial<Record<UsageProvider, string>>;
  /** Go back to the primary account once its limit reset ("Wracaj na konto podstawowe po resecie"). */
  returnHome: boolean;
  /** 1.2.6: absent means `room`, so states from before it stay byte for byte the same. */
  strategy?: 'weekly-first';
  /**
   * 1.3.1: what the user wants for the Claude conversations that are open when the account changes. `continue`: they go on with the
   * new account, which then sees their history; `ask`: Claude Code asks in each of them. Absent: the user was not asked yet, which
   * is like `ask`.
   */
  sessions?: 'continue' | 'ask';
  /** 1.3.1: accounts of one provider that take turns (shared/accountGroups.ts); absent without any. */
  groups?: AccountGroup[];
  /** 1.3.1: per provider the id of the group that work without a group of its own uses; absent: every account, as before. */
  group?: Partial<Record<UsageProvider, string>>;
}

export const strategyOf = (settings: Pick<AutoSwitchSettings, 'strategy'>): AutoSwitchStrategy => (settings.strategy === 'weekly-first' ? 'weekly-first' : 'room');

export const AUTO_SWITCH_COOLDOWNS: readonly number[] = [5, 15, 30, 60];

export function defaultAutoSwitch(): AutoSwitchSettings {
  return {
    enabled: false, codex: false, fiveHour: { enabled: true, percent: 95 }, sevenDay: { enabled: true, percent: 98 }, mode: 'ask', cooldownMinutes: 15,
    target: {}, primary: {}, returnHome: true,
  };
}

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const isKey = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 160;

function perProvider(value: unknown): Partial<Record<UsageProvider, string>> {
  const out: Partial<Record<UsageProvider, string>> = {};
  if (isObject(value)) for (const provider of ['claude', 'codex'] as const) if (isKey(value[provider])) out[provider] = (value[provider] as string).toLowerCase();
  return out;
}

/** Reads saved settings; every missing or corrupt field falls back to its default. */
export function normalizeAutoSwitch(value: unknown): AutoSwitchSettings {
  const r = isObject(value) ? value : {};
  const d = defaultAutoSwitch();
  const windowOf = (raw: unknown, fallback: LimitWindowAlert): LimitWindowAlert => {
    const w = isObject(raw) ? raw : {};
    return { enabled: typeof w.enabled === 'boolean' ? w.enabled : fallback.enabled, percent: isThresholdPercent(w.percent) ? w.percent : fallback.percent };
  };
  const groups = normalizeAccountGroups(r.groups);
  const group = normalizeDefaultGroups(r.group, groups);
  return {
    enabled: typeof r.enabled === 'boolean' ? r.enabled : d.enabled,
    codex: typeof r.codex === 'boolean' ? r.codex : d.codex,
    fiveHour: windowOf(r.fiveHour, d.fiveHour),
    sevenDay: windowOf(r.sevenDay, d.sevenDay),
    mode: r.mode === 'switch' || r.mode === 'ask' ? r.mode : d.mode,
    cooldownMinutes: AUTO_SWITCH_COOLDOWNS.includes(r.cooldownMinutes as number) ? r.cooldownMinutes as number : d.cooldownMinutes,
    target: perProvider(r.target),
    primary: perProvider(r.primary),
    returnHome: typeof r.returnHome === 'boolean' ? r.returnHome : d.returnHome,
    ...(r.strategy === 'weekly-first' ? { strategy: 'weekly-first' as const } : {}),
    ...(r.sessions === 'continue' || r.sessions === 'ask' ? { sessions: r.sessions } : {}),
    ...(groups ? { groups } : {}),
    ...(group ? { group } : {}),
  };
}

/** Whether the automatic switch looks at this provider at all. */
export function autoSwitchOn(settings: AutoSwitchSettings, provider: UsageProvider): boolean {
  if (!settings.enabled || (!settings.fiveHour.enabled && !settings.sevenDay.enabled)) return false;
  return provider === 'claude' || settings.codex;
}

/**
 * Turning the switch on (panel or settings): a provider without a primary account gets the one that is main now, as the
 * user asked ("the one that was main when auto-switch was turned on").
 */
export function enableAutoSwitch(settings: AutoSwitchSettings, providers: ProviderUsage[]): AutoSwitchSettings {
  const primary = { ...settings.primary };
  for (const provider of ['claude', 'codex'] as const) {
    const main = mainCard(providers, provider);
    if (!primary[provider] && main) primary[provider] = accountKey(main);
  }
  return { ...settings, enabled: true, primary };
}

/**
 * Whether the user left the accounts of Codex out: until 1.3.0 they had a switch of their own. A switch that was on once has saved
 * a primary account; before that nobody has decided anything, and the first turning on takes both.
 */
export const isCodexLeftOut = ({ enabled, codex, primary }: AutoSwitchSettings): boolean => !codex && (enabled || !!primary.claude || !!primary.codex);

/** An account the app switched away from because of a limit: not a target again until that limit period ends. */
export interface LeftMark { provider: UsageProvider; key: string; window: UsageWindow['id']; resetsAt: number }
/** A limit period already told about (an offer, "all accounts over the threshold"): not told again in that period. */
export type OfferMark = LeftMark;

export interface AutoSwitchMemory {
  /** Epoch ms of the last switch or attempt per provider (the cooldown). */
  last: Partial<Record<UsageProvider, number>>;
  left: LeftMark[];
  offered: OfferMark[];
  /** Per provider: the primary account the app left (automatically or by "switch now"); it returns there after the reset. */
  away: Partial<Record<UsageProvider, string>>;
}

export const emptyAutoSwitchMemory = (): AutoSwitchMemory => ({ last: {}, left: [], offered: [], away: {} });

/** Two periods whose reset times differ by less than this are the same period (the endpoints jitter). */
const SAME_PERIOD_S = 10 * 60;
/** A candidate's numbers older than this are not trusted for a switch. */
export const CANDIDATE_MAX_AGE_MS = 20 * 60_000;
/** Two candidates with room within this many percent are equal; the earlier reset decides. */
const ROOM_TIE = 1;
const MAX_MARKS = 50;
/** `weekly-first`: points under every threshold a landing wants (cswap's hysteresis margin); less sorts after. */
const LANDING_ROOM = 10;
/** The at-limit escape: points of room an account over its thresholds needs (cswap's SPENT_HEADROOM_PCT). */
const ESCAPE_MIN_ROOM = 3;
/** How long a return offer is not repeated (it has no limit period of its own). */
const RETURN_OFFER_S = 5 * 3600;
/** A usage 403 of the main account counts as dead once its latest read came this long after the last good one. */
export const FORBIDDEN_DEAD_MS = 30 * 60_000;
/** How long the offer about a dead main account is not repeated. */
const DEAD_NOTICE_S = 3 * 3600;
/** 1.2.8: a rate-limited main account's last good numbers older than this do not show that it is below its lines. */
export const STALE_MAIN_MS = 5 * 60_000;
/** 1.2.8: leaving a rate-limited main account (`stale`) needs a landing read at most this long ago. */
export const STALE_CANDIDATE_MAX_AGE_MS = 3 * 60_000;
/** How long the offer about a rate-limited main account is not repeated. */
const STALE_NOTICE_S = 3600;

/** Who an account is for the settings and the memory: its e-mail, else its card id (never a token). */
export const accountKey = (usage: Pick<ProviderUsage, 'email' | 'accountId'>): string => (usage.email || usage.accountId).toLowerCase();

/** The card of the account each tool uses now (Claude Code's live login, Codex's ~/.codex). */
export function mainCard(providers: ProviderUsage[], provider: UsageProvider): ProviderUsage | undefined {
  return providers.find((usage) => usage.provider === provider && usage.active);
}

const thresholdOf = (settings: AutoSwitchSettings, window: UsageWindow['id']): LimitWindowAlert => (window === '5h' ? settings.fiveHour : settings.sevenDay);

/** Unused part of the tightest window (0-100); an account without numbers has none. */
export function roomOf(usage: ProviderUsage, nowMs: number): number {
  if (!usage.windows.length) return 0;
  return Math.min(...usage.windows.map((window) => 100 - effectivePercent(window, nowMs)));
}

/** The earliest reset still ahead (epoch s), Infinity when none. */
function nextResetOf(usage: ProviderUsage, nowMs: number): number {
  const ahead = usage.windows.map((window) => window.resetsAt).filter((at) => at > 0 && at * 1000 > nowMs);
  return ahead.length ? Math.min(...ahead) : Number.POSITIVE_INFINITY;
}

/** The reset of the 7-day window still ahead (epoch s), Infinity when unknown. */
function weeklyResetOf(usage: ProviderUsage, nowMs: number): number {
  const ahead = usage.windows.filter((window) => window.id === '7d' && window.resetsAt > 0 && window.resetsAt * 1000 > nowMs).map((window) => window.resetsAt);
  return ahead.length ? Math.min(...ahead) : Number.POSITIVE_INFINITY;
}

export interface Trigger { window: UsageWindow['id']; percent: number; resetsAt: number }

/** Numbers read now: remembered ones, a failed read or an expired sign-in never count. */
const current = (usage: ProviderUsage) => usage.status === 'ok' && usage.source !== 'cache' && cardState(usage) !== 'expired';

/** 1.2.8: the latest read was refused with a 429 (the usage endpoint or a token renewal); the sign-in is still fine. */
export const rateLimitedMain = (main: ProviderUsage): boolean =>
  main.status === 'error' && !!main.error && (main.error === 'http-429' || main.error.endsWith('-http-429')) && cardState(main) !== 'expired';

/** Numbers a switch may act on once they reach a line: read now, or the lower bound of a rate-limited account. */
const lowerBound = (usage: ProviderUsage) => current(usage) || rateLimitedMain(usage);

/**
 * 1.2.8: a rate-limited main account whose last good numbers are older than STALE_MAIN_MS (or that has none): nobody knows
 * whether it is still below its lines (whether it is at one is `switchTrigger`'s question).
 */
export const staleMain = (main: ProviderUsage, nowMs: number): boolean =>
  rateLimitedMain(main) && (!main.windows.length || nowMs - main.fetchedAt > STALE_MAIN_MS);

/**
 * The window of the main account at or above its threshold (the fuller one when both are), or null. 1.2.8: the kept numbers
 * of a rate-limited main account count too (a lower bound shows a crossing, never that it is below).
 */
export function switchTrigger(main: ProviderUsage, settings: AutoSwitchSettings, nowMs: number): Trigger | null {
  if (!lowerBound(main)) return null;
  let found: Trigger | null = null;
  for (const window of main.windows) {
    const threshold = thresholdOf(settings, window.id);
    if (!threshold.enabled || window.resetsAt <= 0 || window.resetsAt * 1000 <= nowMs) continue;
    const percent = effectivePercent(window, nowMs);
    if (percent < threshold.percent) continue;
    if (!found || percent > found.percent) found = { window: window.id, percent: Math.round(percent), resetsAt: window.resetsAt };
  }
  return found;
}

/** 1.2.6: why the main account cannot work. */
export type DeadCause = 'lapsed' | 'forbidden';

/**
 * The main account's latest read says it cannot work: a lapsed subscription at once, a 403 once it persists (the latest
 * refused read at least FORBIDDEN_DEAD_MS after the last good numbers; 1.2.8: without earlier numbers the usage service keeps
 * the time of the first refusal as `fetchedAt`, so a 403 from the very first read counts once it persists). An expired or
 * signed-out login never counts.
 */
export function deadMain(main: ProviderUsage): DeadCause | undefined {
  if (main.status === 'lapsed') return 'lapsed';
  // 1.2.7: an unpaid subscription is refused until it is paid: dead at once, like a lapsed one.
  if (main.status === 'forbidden' && unpaidSubscription(main)) return 'forbidden';
  if (main.status === 'forbidden' && main.attemptAt !== undefined && main.attemptAt - main.fetchedAt >= FORBIDDEN_DEAD_MS) return 'forbidden';
  return undefined;
}

const blockedByLeft = (memory: AutoSwitchMemory, provider: UsageProvider, key: string, nowMs: number): boolean =>
  memory.left.some((mark) => mark.provider === provider && mark.key === key && mark.resetsAt * 1000 > nowMs);

/** A saved account whose sign-in and numbers can be trusted for a switch (no threshold check). */
function usableCopy(usage: ProviderUsage, provider: UsageProvider, nowMs: number, maxAgeMs: number): boolean {
  if (usage.provider !== provider || usage.active || !usage.managed) return false;
  if (usage.status !== 'ok' || usage.source !== 'live' || cardState(usage) !== 'ok') return false;
  if (nowMs - usage.fetchedAt > maxAgeMs) return false;
  // A copy the live login or an outside switch holds may be outdated; one cswap also holds is checked again by the swap.
  if (usage.heldBy && usage.heldBy !== 'cswap') return false;
  // 1.3.1: its sign-in has ended: its last access token may still answer for some hours, then nothing can renew it.
  if (usage.loginExpiresAt !== undefined && usage.loginExpiresAt <= nowMs) return false;
  return usage.windows.length > 0 && !usage.windows.some((window) => effectivePercent(window, nowMs) >= 100);
}

/** Every enabled window below its threshold. */
const belowThresholds = (usage: ProviderUsage, settings: AutoSwitchSettings, nowMs: number): boolean =>
  usage.windows.every((window) => { const t = thresholdOf(settings, window.id); return !t.enabled || effectivePercent(window, nowMs) < t.percent; });

/**
 * Saved accounts of `provider` that could take over, best first: a usable copy read recently (`usableCopy`), every enabled
 * window below its threshold (in every mode: a switch never lands on an account over a threshold), and not left because of
 * a limit that has not reset yet (no ping-pong). The most room wins; equal room goes to the earlier reset.
 */
export function rankCandidates(providers: ProviderUsage[], provider: UsageProvider, settings: AutoSwitchSettings, memory: AutoSwitchMemory, nowMs: number, options: { ignoreLeft?: boolean; maxAgeMs?: number } = {}): ProviderUsage[] {
  const main = mainCard(providers, provider);
  const mainKey = main ? accountKey(main) : undefined;
  const maxAge = options.maxAgeMs ?? CANDIDATE_MAX_AGE_MS;
  const usable = providers.filter((usage) => {
    if (!usableCopy(usage, provider, nowMs, maxAge)) return false;
    const key = accountKey(usage);
    if (key === mainKey) return false;
    if (!options.ignoreLeft && blockedByLeft(memory, provider, key, nowMs)) return false;
    return belowThresholds(usage, settings, nowMs);
  });
  return usable.sort(strategyOf(settings) === 'weekly-first' ? (a, b) => weeklyFirst(a, b, settings, nowMs) : (a, b) => mostRoomFirst(a, b, nowMs));
}

function mostRoomFirst(a: ProviderUsage, b: ProviderUsage, nowMs: number): number {
  const room = roomOf(b, nowMs) - roomOf(a, nowMs);
  if (Math.abs(room) >= ROOM_TIE) return room;
  const resetA = nextResetOf(a, nowMs);
  const resetB = nextResetOf(b, nowMs);
  if (resetA !== resetB) return resetA < resetB ? -1 : 1;
  return room !== 0 ? room : accountKey(a).localeCompare(accountKey(b));
}

/** Points left before the nearest threshold, each window against its own line (one without a line against 100%). */
const lineRoom = (usage: ProviderUsage, settings: AutoSwitchSettings, nowMs: number): number =>
  usage.windows.length ? Math.min(...usage.windows.map((window) => { const t = thresholdOf(settings, window.id); return (t.enabled ? t.percent : 100) - effectivePercent(window, nowMs); })) : 0;

/** `weekly-first`: a landing with LANDING_ROOM first, then the soonest weekly reset (within SAME_PERIOD_S: equal), then room. */
function weeklyFirst(a: ProviderUsage, b: ProviderUsage, settings: AutoSwitchSettings, nowMs: number): number {
  const tightA = lineRoom(a, settings, nowMs) < LANDING_ROOM;
  const tightB = lineRoom(b, settings, nowMs) < LANDING_ROOM;
  if (tightA !== tightB) return tightA ? 1 : -1;
  const weekA = weeklyResetOf(a, nowMs);
  const weekB = weeklyResetOf(b, nowMs);
  if (weekA !== weekB && !(Number.isFinite(weekA) && Number.isFinite(weekB) && Math.abs(weekA - weekB) <= SAME_PERIOD_S)) return weekA < weekB ? -1 : 1;
  return mostRoomFirst(a, b, nowMs);
}

/** The main account has hit a limit: a window whose reset is ahead is used up (1.2.8: also by a rate-limited account's kept numbers). */
const atLimit = (main: ProviderUsage, nowMs: number): boolean =>
  lowerBound(main) && main.windows.some((window) => window.resetsAt * 1000 > nowMs && effectivePercent(window, nowMs) >= 100);

/**
 * 1.2.6 (cswap #473): when the main account has hit a limit and nobody is below the thresholds, the accounts over them
 * with at least ESCAPE_MIN_ROOM points of room, most room first (whatever the strategy). Never an unusable copy, never one
 * left because of a limit before it reset (unless `memory` is absent: the user's own choice); a chosen account stays the
 * only one looked at. A dead main account (`deadMain`) escapes the same way with any room at all.
 */
export function escapeCandidates(providers: ProviderUsage[], provider: UsageProvider, settings: AutoSwitchSettings, memory: AutoSwitchMemory | undefined, nowMs: number): ProviderUsage[] {
  const main = mainCard(providers, provider);
  if (!main || (!atLimit(main, nowMs) && !deadMain(main))) return [];
  const mainKey = accountKey(main);
  // usableCopy already keeps out a used-up window, so every copy left has some room.
  const need = deadMain(main) ? 0 : Math.max(0, roomOf(main, nowMs)) + ESCAPE_MIN_ROOM;
  const out = providers.filter((usage) => {
    if (!usableCopy(usage, provider, nowMs, CANDIDATE_MAX_AGE_MS) || roomOf(usage, nowMs) < need) return false;
    const key = accountKey(usage);
    return key !== mainKey && !(memory && blockedByLeft(memory, provider, key, nowMs));
  });
  return chosen(out.sort((a, b) => mostRoomFirst(a, b, nowMs)), settings, provider);
}

/**
 * 1.2.8: where a rate-limited main account (`staleMain`) may go: the usual candidates (strategy, thresholds, no ping-pong)
 * read at most STALE_CANDIDATE_MAX_AGE_MS ago with LANDING_ROOM under every line, so another rate-limited account is never a
 * landing and the cooldown this move starts cannot end on an account about to cross. A chosen account stays the only one.
 */
export function staleCandidates(providers: ProviderUsage[], provider: UsageProvider, settings: AutoSwitchSettings, memory: AutoSwitchMemory, nowMs: number): ProviderUsage[] {
  const fresh = rankCandidates(providers, provider, settings, memory, nowMs)
    .filter((usage) => nowMs - usage.fetchedAt <= STALE_CANDIDATE_MAX_AGE_MS && lineRoom(usage, settings, nowMs) >= LANDING_ROOM);
  return chosen(fresh, settings, provider);
}

/** The chosen account only, when the settings name one for the provider; every candidate otherwise. */
const chosen = (candidates: ProviderUsage[], settings: AutoSwitchSettings, provider: UsageProvider) => {
  const target = settings.target[provider];
  return target ? candidates.filter((usage) => accountKey(usage) === target) : candidates;
};

/**
 * When the first account (main or saved) is back below the thresholds: for each the latest reset of its windows at or over a
 * threshold; the earliest of those. Undefined when nothing is known.
 */
export function nextAvailable(providers: ProviderUsage[], provider: UsageProvider, settings: AutoSwitchSettings, nowMs: number, onlyKey?: string): { email?: string; resetsAt: number } | undefined {
  let best: { email?: string; resetsAt: number } | undefined;
  for (const usage of providers) {
    if (usage.provider !== provider || (onlyKey && accountKey(usage) !== onlyKey) || cardState(usage) === 'expired' || !usage.windows.length) continue;
    const over = usage.windows.filter((window) => { const t = thresholdOf(settings, window.id); return t.enabled && effectivePercent(window, nowMs) >= t.percent && window.resetsAt * 1000 > nowMs; });
    if (!over.length) continue;
    const at = Math.max(...over.map((window) => window.resetsAt));
    if (!best || at < best.resetsAt) best = { ...(usage.email ? { email: usage.email } : {}), resetsAt: at };
  }
  return best;
}

export type AutoSwitchSkip = 'off' | 'noMain' | 'below' | 'cooldown' | 'offered' | 'noCandidate';
/**
 * `escape` (1.2.6): the at-limit escape; `dead` (1.2.6): the main account cannot work (`deadMain`, no trigger); `stale`
 * (1.2.8): its limits cannot be read (a 429) and its last numbers are old (`staleMain`, no trigger).
 */
/** `spread` / `regular` (1.3.1): inside a group of accounts, only from Rust (unimux-accounts groups.rs); see SwitchNoticeKind. */
export type AutoSwitchReason = 'limit' | 'return' | 'escape' | 'dead' | 'stale' | 'spread' | 'regular';
export type AutoSwitchPlan =
  | { kind: 'none'; reason: AutoSwitchSkip; from?: ProviderUsage; trigger?: Trigger }
  /** `reason: 'return'`: back to the primary account (no trigger: the main account may be fine). */
  | { kind: 'switch' | 'offer'; reason: AutoSwitchReason; from: ProviderUsage; trigger?: Trigger; candidates: ProviderUsage[]; dead?: DeadCause }
  /** No account has room: told once per limit period of the main account, with the earliest account to become usable. */
  | { kind: 'exhausted'; from: ProviderUsage; trigger: Trigger; next?: { email?: string; resetsAt: number }; target?: string };

const told = (memory: AutoSwitchMemory, provider: UsageProvider, key: string, window: UsageWindow['id'], resetsAt: number) =>
  memory.offered.some((mark) => mark.provider === provider && mark.key === key && mark.window === window && Math.abs(mark.resetsAt - resetsAt) <= SAME_PERIOD_S);

/** Marks of the told notices (`offered`): an offer, a return offer and "all over the threshold" have their own keys. */
export const offerKey = (kind: 'limit' | 'return' | 'exhausted' | 'dead' | 'stale', key: string): string => (kind === 'limit' ? key : `${kind}:${key}`);

/** The offer of this kind about the main account was told and its mark (`deadOfferMark` / `staleOfferMark`) has not run out. */
const toldUntil = (memory: AutoSwitchMemory, provider: UsageProvider, kind: 'dead' | 'stale', key: string, nowMs: number) =>
  memory.offered.some((mark) => mark.provider === provider && mark.key === offerKey(kind, key) && mark.resetsAt * 1000 > nowMs);

/**
 * What to do about `provider` after a new state of the accounts: nothing (and why), switch at once to the first of
 * `candidates` the family rules allow, offer that in a notification, or say that no account has room. Whether a swap or a
 * login runs is the caller's check.
 */
export function planAutoSwitch(input: { providers: ProviderUsage[]; provider: UsageProvider; settings: AutoSwitchSettings; memory: AutoSwitchMemory; nowMs: number }): AutoSwitchPlan {
  const { providers, provider, settings, memory, nowMs } = input;
  if (!autoSwitchOn(settings, provider)) return { kind: 'none', reason: 'off' };
  const from = mainCard(providers, provider);
  if (!from) return { kind: 'none', reason: 'noMain' };
  const last = memory.last[provider];
  const cooling = last !== undefined && nowMs >= last && nowMs - last < settings.cooldownMinutes * 60_000;
  const mode = settings.mode === 'switch' ? 'switch' as const : 'offer' as const;
  const key = accountKey(from);
  const candidates = rankCandidates(providers, provider, settings, memory, nowMs);
  // Back to the primary account once it was left and is usable again (its limit reset: the left mark is gone).
  const primary = settings.primary[provider];
  if (settings.returnHome && primary && memory.away[provider] === primary && key !== primary && !cooling) {
    const home = candidates.find((usage) => accountKey(usage) === primary);
    // A return offer is not repeated while its mark lasts (expired marks are pruned).
    const offeredBack = memory.offered.some((mark) => mark.provider === provider && mark.key === offerKey('return', primary) && mark.resetsAt * 1000 > nowMs);
    if (home && !(mode === 'offer' && offeredBack)) {
      return { kind: mode, reason: 'return', from, candidates: [home] };
    }
  }
  const dead = deadMain(from);
  const trigger = switchTrigger(from, settings, nowMs);
  // 1.2.8: a rate-limited main account below its lines on old numbers (a crossing is a trigger like any other).
  const stale = !dead && !trigger && staleMain(from, nowMs);
  if (!trigger && !dead && !stale) return { kind: 'none', reason: 'below', from };
  if (cooling) return { kind: 'none', reason: 'cooldown', from, ...(trigger ? { trigger } : {}) };
  if (dead) {
    // 1.2.6: a dead main account is left like one at its limit: the normal choice, else any account with room.
    if (mode === 'offer' && toldUntil(memory, provider, 'dead', key, nowMs)) return { kind: 'none', reason: 'offered', from };
    const usable = chosen(candidates, settings, provider);
    const picked = usable.length ? usable : escapeCandidates(providers, provider, settings, memory, nowMs);
    if (!picked.length) return { kind: 'none', reason: 'noCandidate', from };
    return { kind: mode, reason: 'dead', from, candidates: picked, dead };
  }
  if (stale) {
    // 1.2.8: only to an account read just now with room to spare: no escape, no "exhausted" notice, no "left" mark.
    if (mode === 'offer' && toldUntil(memory, provider, 'stale', key, nowMs)) return { kind: 'none', reason: 'offered', from };
    const picked = staleCandidates(providers, provider, settings, memory, nowMs);
    if (!picked.length) return { kind: 'none', reason: 'noCandidate', from };
    return { kind: mode, reason: 'stale', from, candidates: picked };
  }
  if (!trigger) return { kind: 'none', reason: 'below', from };
  if (mode === 'offer' && told(memory, provider, offerKey('limit', key), trigger.window, trigger.resetsAt)) return { kind: 'none', reason: 'offered', from, trigger };
  const usable = chosen(candidates, settings, provider);
  if (!usable.length) {
    // At its limit with nobody below the thresholds: the account with the most room takes over (switched or offered).
    const escape = escapeCandidates(providers, provider, settings, memory, nowMs);
    if (escape.length) return { kind: mode, reason: 'escape', from, trigger, candidates: escape };
    // "All accounts are over the threshold" only when that is known: some other saved account exists and none of them is
    // still waiting for its numbers (a card not read yet, a failed read) - those are looked at again with the next state.
    const others = providers.filter((usage) => usage.provider === provider && usage.managed && !usage.active && cardState(usage) !== 'expired' && usage.status !== 'lapsed' && (!settings.target[provider] || accountKey(usage) === settings.target[provider]));
    const unknown = others.some((usage) => usage.status !== 'ok' || usage.source !== 'live' || !usage.windows.length || nowMs - usage.fetchedAt > CANDIDATE_MAX_AGE_MS);
    if (!others.length || unknown) return { kind: 'none', reason: 'noCandidate', from, trigger };
    if (told(memory, provider, offerKey('exhausted', key), trigger.window, trigger.resetsAt)) return { kind: 'none', reason: 'noCandidate', from, trigger };
    const target = settings.target[provider];
    const next = nextAvailable(providers, provider, settings, nowMs, target);
    return { kind: 'exhausted', from, trigger, ...(next ? { next } : {}), ...(target ? { target } : {}) };
  }
  return { kind: mode, reason: 'limit', from, trigger, candidates: usable };
}

/**
 * The user's "switch now": the chosen account (`to`, an account key) or else every usable saved account with more room than
 * the main one, best first. Thresholds still apply (never to an account over one); the no-ping-pong marks do not.
 */
export function manualCandidates(providers: ProviderUsage[], provider: UsageProvider, settings: AutoSwitchSettings, nowMs: number, to?: string): ProviderUsage[] {
  const all = rankCandidates(providers, provider, settings, emptyAutoSwitchMemory(), nowMs, { ignoreLeft: true });
  if (to) return all.filter((usage) => accountKey(usage) === to);
  const main = mainCard(providers, provider);
  const mainRoom = main && current(main) && main.windows.length ? roomOf(main, nowMs) : -1;
  return all.filter((usage) => roomOf(usage, nowMs) > mainRoom);
}

/**
 * The memory after a switch (or an attempt) from `from` to `toKey`: the cooldown starts; an account left because of a limit
 * stays out until that limit resets; leaving the primary account remembers it (return home), reaching it forgets that.
 */
export function rememberSwitch(memory: AutoSwitchMemory, provider: UsageProvider, from: ProviderUsage, trigger: Trigger | undefined, nowMs: number, options: { toKey?: string; primary?: string } = {}): AutoSwitchMemory {
  const fromKey = accountKey(from);
  const left = trigger ? [...memory.left.filter((mark) => !(mark.provider === provider && mark.key === fromKey)), { provider, key: fromKey, window: trigger.window, resetsAt: trigger.resetsAt }] : memory.left;
  const away = { ...memory.away };
  if (options.toKey && options.toKey === options.primary) delete away[provider];
  else if (options.toKey && options.primary && fromKey === options.primary) away[provider] = options.primary;
  return prune({ ...memory, last: { ...memory.last, [provider]: nowMs }, left, away }, nowMs);
}

/** The memory after a notice (offer, return offer, "all over the threshold") was shown. */
export function rememberTold(memory: AutoSwitchMemory, provider: UsageProvider, key: string, window: UsageWindow['id'], resetsAt: number, nowMs: number): AutoSwitchMemory {
  return prune({ ...memory, offered: [...memory.offered, { provider, key, window, resetsAt }] }, nowMs);
}

/** The told mark of a return offer (it has no limit period: it is not repeated for a few hours). */
export const returnOfferMark = (nowMs: number): { window: '5h'; resetsAt: number } => ({ window: '5h', resetsAt: Math.floor(nowMs / 1000) + RETURN_OFFER_S });

/** The told mark of an offer about a dead main account (no limit period: not repeated for a few hours). */
export const deadOfferMark = (nowMs: number): { window: '5h'; resetsAt: number } => ({ window: '5h', resetsAt: Math.floor(nowMs / 1000) + DEAD_NOTICE_S });

/** 1.2.8: the told mark of an offer about a rate-limited main account (not repeated for an hour). */
export const staleOfferMark = (nowMs: number): { window: '5h'; resetsAt: number } => ({ window: '5h', resetsAt: Math.floor(nowMs / 1000) + STALE_NOTICE_S });

function prune(memory: AutoSwitchMemory, nowMs: number): AutoSwitchMemory {
  const ahead = <T extends { resetsAt: number }>(marks: T[]) => marks.filter((mark) => mark.resetsAt * 1000 > nowMs).slice(-MAX_MARKS);
  return { last: memory.last, left: ahead(memory.left), offered: ahead(memory.offered), away: memory.away };
}

/** Reads a saved memory; damaged entries are dropped. */
export function normalizeAutoSwitchMemory(value: unknown): AutoSwitchMemory {
  if (!isObject(value)) return emptyAutoSwitchMemory();
  const last: AutoSwitchMemory['last'] = {};
  if (isObject(value.last)) for (const provider of ['claude', 'codex'] as const) {
    const at = value.last[provider];
    if (typeof at === 'number' && Number.isFinite(at) && at > 0) last[provider] = at;
  }
  const marks = (raw: unknown): LeftMark[] => (Array.isArray(raw) ? raw : []).flatMap((m): LeftMark[] => {
    if (!isObject(m)) return [];
    const { provider, key, window, resetsAt } = m;
    if ((provider !== 'claude' && provider !== 'codex') || !isKey(key)) return [];
    if ((window !== '5h' && window !== '7d') || typeof resetsAt !== 'number' || !Number.isFinite(resetsAt) || resetsAt <= 0) return [];
    return [{ provider, key, window, resetsAt }];
  }).slice(-MAX_MARKS);
  return { last, left: marks(value.left), offered: marks(value.offered), away: perProvider(value.away) };
}

/** An offer the limits panel shows until it is taken, dismissed or no longer true (renderer and main share it). */
export interface SwitchOffer {
  provider: UsageProvider;
  /** `return`: back to the primary account after its reset (no window, no percent); `escape` / `dead`: see AutoSwitchReason. */
  reason: AutoSwitchReason;
  /** `dead`: the subscription lapsed (else the usage endpoint refuses access). */
  lapsed?: boolean;
  /** Card id of the proposed account (`claude:<record>` / `codex:<record>`). */
  to: string;
  toEmail?: string;
  fromEmail?: string;
  window?: UsageWindow['id'];
  percent?: number;
  /** `escape` / `spread`: what is left on the proposed account, the number every place shows (`percentLeft`). */
  room?: number;
  /** 1.3.1, `spread` / `regular`: the name of the group. */
  group?: string;
}

/**
 * `escaped` / `escapeOffer` and `deadSwitched` / `deadOffer` (1.2.6): the at-limit escape and leaving a dead main account;
 * `staleSwitched` / `staleOffer` (1.2.8): leaving a main account whose limits cannot be read (a 429); 1.3.1, in a group of
 * accounts: `spreadSwitched` / `spreadOffer`: another one has clearly more left; `regularSwitched` / `regularOffer`: its reserve
 * rests again; `groupStarted`: some work started with the group.
 */
export type SwitchNoticeKind = 'switched' | 'returned' | 'offer' | 'returnOffer' | 'exhausted' | 'failed' | 'escaped' | 'escapeOffer' | 'deadSwitched' | 'deadOffer' | 'staleSwitched' | 'staleOffer'
  | 'spreadSwitched' | 'spreadOffer' | 'regularSwitched' | 'regularOffer' | 'groupStarted';
export interface SwitchNotice {
  kind: SwitchNoticeKind;
  provider: UsageProvider;
  fromEmail?: string;
  toEmail?: string;
  window?: UsageWindow['id'];
  percent?: number;
  /** `exhausted`: epoch seconds when the first account is usable again; `toEmail` names it. */
  resetsAt?: number;
  /** `exhausted` with a chosen target account (only that account was looked at). */
  targetOnly?: boolean;
  /** `escaped` / `escapeOffer`: what is left on the account switched to. */
  room?: number;
  /** `deadSwitched` / `deadOffer`: why the main account cannot work. */
  dead?: DeadCause;
  /** 1.3.1: the name of the group of accounts it is about. */
  group?: string;
}

type Translate = (key: MessageKey, params?: MessageParams) => string;

const nameOf = (email: string | undefined, provider: UsageProvider) => (email || (provider === 'claude' ? 'Claude' : 'Codex')).slice(0, 60);

/** "21:00", or "pt., 7.11 o 21:00"-like for another day. */
export function resetClock(resetsAt: number, language: string, nowMs: number, tr: Translate): string {
  const at = new Date(resetsAt * 1000);
  const time = at.toLocaleTimeString(language, { hour: '2-digit', minute: '2-digit' });
  if (at.toDateString() === new Date(nowMs).toDateString()) return time;
  return tr('{date} o {time}', { date: at.toLocaleDateString(language, { weekday: 'short', day: 'numeric', month: 'numeric' }), time });
}

/** What the notifications and the panel say about a switch, an offer, no room anywhere or a failed attempt. */
export function autoSwitchText(event: SwitchNotice, tr: Translate, language = 'pl', nowMs = Date.now()): { title: string; body: string } {
  const title = tr('Konta i limity');
  const to = nameOf(event.toEmail, event.provider);
  const from = nameOf(event.fromEmail, event.provider);
  const limit = tr(limitPhrase(event.window ?? '5h'));
  const percent = percentLeft(event.percent ?? 0);
  const room = event.room ?? 0;
  const group = event.group ?? '';
  switch (event.kind) {
    case 'switched': return { title, body: tr('Przełączono na {to}. Na koncie {from} zostało {percent}% {limit}.', { to, from, limit, percent }) };
    case 'returned': return { title, body: tr('Wrócono na konto podstawowe {to}: jego limit znowu jest dostępny', { to }) };
    case 'offer': return { title, body: tr('Na koncie {from} zostało {percent}% {limit}. Przełączyć na {to}?', { to, from, limit, percent }) };
    case 'returnOffer': return { title, body: tr('Limit konta podstawowego {to} znowu jest dostępny. Wrócić na nie?', { to }) };
    case 'exhausted': {
      const when = event.resetsAt ? resetClock(event.resetsAt, language, nowMs, tr) : '';
      if (event.targetOnly) return { title, body: when ? tr('Na wybranym koncie {to} też kończy się limit, reset {time}. Konto zostaje bez zmian.', { to, time: when }) : tr('Wybrane konto {to} nie może teraz przejąć pracy. Konto zostaje bez zmian.', { to }) };
      if (group && when) return { title, body: tr('Grupa {group}: na wszystkich kontach kończy się limit. Najbliższy reset: {to} o {time}.', { group, to, time: when }) };
      return { title, body: when ? tr('Na wszystkich kontach kończy się limit. Najbliższy reset: {to} o {time}.', { to, time: when }) : tr('Na wszystkich kontach kończy się limit. Konto zostaje bez zmian.') };
    }
    case 'failed': return { title, body: tr('Nie udało się przełączyć na {to}. Konto zostaje bez zmian.', { to }) };
    case 'escaped': return { title, body: tr('Na wszystkich kontach kończy się limit. Przełączono na {to}, tam zostało najwięcej: {room}%.', { to, room }) };
    case 'escapeOffer': return { title, body: tr('Na wszystkich kontach kończy się limit. Najwięcej zostało na {to}: {room}%. Przełączyć?', { to, room }) };
    case 'deadSwitched': return { title, body: event.dead === 'lapsed' ? tr('Konto {from} nie działa (subskrypcja wygasła) - przełączono na {to}.', { from, to }) : tr('Konto {from} nie działa (odmowa dostępu) - przełączono na {to}.', { from, to }) };
    case 'deadOffer': return { title, body: event.dead === 'lapsed' ? tr('Konto {from} nie działa (subskrypcja wygasła). Przełączyć na {to}?', { from, to }) : tr('Konto {from} nie działa (odmowa dostępu). Przełączyć na {to}?', { from, to }) };
    case 'staleSwitched': return { title, body: tr('Limity konta {from} nie dają się odczytać (HTTP 429) - przełączono na {to}.', { from, to }) };
    case 'spreadSwitched': return { title, body: tr('Grupa {group}: przełączono na {to}, tam zostało więcej ({room}%).', { group, to, room }) };
    case 'spreadOffer': return { title, body: tr('Grupa {group}: na {to} zostało więcej ({room}%). Przełączyć?', { group, to, room }) };
    case 'regularSwitched': return { title, body: tr('Grupa {group}: wrócono z konta rezerwowego na {to}.', { group, to }) };
    case 'regularOffer': return { title, body: tr('Grupa {group}: limit na {to} się odnowił. Wrócić z konta rezerwowego?', { group, to }) };
    case 'groupStarted': return { title, body: tr('Grupa {group}: przełączono na {to}.', { group, to }) };
    case 'staleOffer': return { title, body: tr('Limity konta {from} nie dają się odczytać (HTTP 429). Przełączyć na {to}?', { from, to }) };
  }
}

/** What the limits panel says about a pending offer (the same text as its notification). */
export function switchOfferText(offer: SwitchOffer, tr: Translate): string {
  const kind: SwitchNoticeKind = offer.reason === 'limit' ? 'offer' : `${offer.reason}Offer`;
  return autoSwitchText({
    kind, provider: offer.provider, fromEmail: offer.fromEmail, toEmail: offer.toEmail, window: offer.window, percent: offer.percent, room: offer.room, group: offer.group,
    ...(offer.reason === 'dead' ? { dead: offer.lapsed ? 'lapsed' as const : 'forbidden' as const } : {}),
  }, tr).body;
}
