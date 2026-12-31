/**
 * 1.3.0: the limit rings at the bottom of the rail, as a pure model. A provider that reports limits has two of them around its mark
 * (1.3.1): the long window outside and the short one inside, or one ring for its only window. Each is what is left of that window.
 * An unknown reading is `null` (a plain track), never 0 % or 100 %.
 */
import { PROVIDER_REGISTRY } from './providers.gen';
import type { ProviderId } from './providers';
import { cardState, clampPercent, effectivePercent, limitWindowsOf, percentLeft, WINDOW_MINUTES, windowUnknown, type LimitWindow, type ProviderUsage, type UsageState, type UsageWindowKind } from './usage';

/** Maps onto the Ring primitive's `Tone` (`provider`: enough is left, or it is not known). */
export type RingTone = 'provider' | 'warning' | 'danger';

/** One ring: what is left of one window. */
export interface RingWindow {
  kind: UsageWindowKind;
  /** The name a session gave the window. */
  label?: string;
  /** The whole percent left; null = unknown. */
  left: number | null;
  tone: RingTone;
}

export interface RingModel {
  provider: ProviderId;
  /** The account the ring reads; null when no card is eligible (the numbers then come from Agent-mode sessions, or are unknown). */
  accountId: string | null;
  /** The week (else the next longer window), or the only window there is; null while no window is reported. */
  outer: RingWindow | null;
  /** The shortest window, when there is a longer one outside. */
  inner: RingWindow | null;
  /** The tone of `critical`. */
  tone: RingTone;
  /** The lowest of all windows with a length, or the credits when nothing else is reported; null when none is known. */
  critical: number | null;
  notices: number;
}

/** Tone from the remaining percent: plain at 30 % and above (and when unknown), warning under 30 %, danger under 10 %. */
export function ringTone(remaining: number | null): RingTone {
  if (remaining === null || !Number.isFinite(remaining) || remaining >= 30) return 'provider';
  return remaining < 10 ? 'danger' : 'warning';
}

/** A clock a little off, or a month of 31 days: a reset this much further away than the window is long still counts as its start. */
const LENGTH_TOLERANCE = 0.05;

/**
 * 1.3.1: the whole percent that would be left now if the window were used evenly from its start to its reset: the share of its
 * time that is still ahead. Null when the length or the reset is not known, the reset has passed, or it is further away than the
 * window is long (then the clock or the length is wrong). Whoever shows it leaves it out for old numbers (`isOldReading`).
 */
export function paceLeft(w: Pick<LimitWindow, 'kind' | 'resetsAt'>, nowMs: number): number | null {
  const minutes = WINDOW_MINUTES[w.kind];
  if (minutes === undefined || !Number.isFinite(w.resetsAt) || w.resetsAt <= 0 || !Number.isFinite(nowMs)) return null;
  const ahead = (w.resetsAt * 1000 - nowMs) / (minutes * 60_000);
  return ahead <= 0 || ahead > 1 + LENGTH_TOLERANCE ? null : Math.min(100, Math.round(ahead * 100));
}

/** The numbers of the card were not read just now, so it says how old they are. */
export const isOldReading = (card: ProviderUsage): boolean => cardState(card) === 'stale' || card.source === 'log';

const timedWindows = (windows: readonly LimitWindow[]): LimitWindow[] => windows.filter((w) => WINDOW_MINUTES[w.kind] !== undefined);

/** The least room left on a card, from the reported numbers (a non-number counts as unknown and is skipped). */
function cardRemaining(card: ProviderUsage): number {
  return timedWindows(limitWindowsOf(card)).reduce((least, w) => (Number.isFinite(w.usedPercent) ? Math.min(least, 100 - clampPercent(w.usedPercent)) : least), Infinity);
}

/** The card a ring reads: the active eligible card (current or earlier numbers), else the eligible one with the least room (ties by list order). */
export function ringAccount(cards: readonly ProviderUsage[]): ProviderUsage | null {
  const eligible = cards.filter((c) => {
    const state = cardState(c);
    return state === 'ok' || state === 'stale';
  });
  const active = eligible.find((c) => c.active);
  if (active) return active;
  let best: ProviderUsage | null = null;
  let bestRemaining = Infinity;
  for (const c of eligible) {
    const remaining = cardRemaining(c);
    if (best === null || remaining < bestRemaining) {
      best = c;
      bestRemaining = remaining;
    }
  }
  return best;
}

/**
 * Remaining percent of a window, or null when it is not known: a non-number reading, or (per `windowUnknown`) a reset that
 * passed while the card could not be read again. Windows reported by sessions have no card: a passed reset is unknown too.
 */
function remainingOf(w: LimitWindow, card: ProviderUsage | null, nowMs: number): number | null {
  if (!Number.isFinite(w.usedPercent)) return null;
  const asWindow = { id: w.kind, usedPercent: w.usedPercent, resetsAt: w.resetsAt };
  const reading = card ?? { status: 'error' as const, source: 'cache' as const };
  if (windowUnknown(reading, asWindow, nowMs)) return null;
  return 100 - effectivePercent(asWindow, nowMs);
}

/** A window that counts: its length (0 for the credits) and what is left of it. */
interface Reading { window: LimitWindow; minutes: number; left: number | null }

/** The windows that count. Those without a length (the credits) count only when no other is reported. */
function readWindows(windows: readonly LimitWindow[], card: ProviderUsage | null, nowMs: number): Reading[] {
  const timed = timedWindows(windows);
  const counted = timed.length ? timed : windows.filter((w) => w.kind === 'credits').slice(0, 1);
  return counted.map((window) => ({ window, minutes: WINDOW_MINUTES[window.kind] ?? 0, left: remainingOf(window, card, nowMs) }));
}

/** The one with the least left (an unknown one counts as the most, ties by order). */
const least = (rows: readonly Reading[]): Reading | null =>
  rows.reduce<Reading | null>((low, row) => (low === null || (row.left ?? Infinity) < (low.left ?? Infinity) ? row : low), null);

/** The windows of the two rings. Of several with the same length (the weeks of single models) the one with the least left counts. */
function ringWindows(rows: readonly Reading[]): Pick<RingModel, 'outer' | 'inner'> {
  const lengths = [...new Set(rows.map((row) => row.minutes))].sort((a, b) => a - b);
  const longer = lengths.slice(1);
  const long = longer.find((minutes) => minutes === WINDOW_MINUTES['7d']) ?? longer[0];
  const ring = (minutes: number | undefined): RingWindow | null => {
    const row = least(rows.filter((r) => r.minutes === minutes));
    return row && { kind: row.window.kind, ...(row.window.label !== undefined && { label: row.window.label }), left: shownLeft(row.left), tone: ringTone(row.left) };
  };
  return long === undefined ? { outer: ring(lengths[0]), inner: null } : { outer: ring(long), inner: ring(lengths[0]) };
}

/** The whole percent a ring or an account in one line names; null = unknown. */
export const shownLeft = (remaining: number | null): number | null => (remaining === null ? null : percentLeft(100 - remaining));

/** The lowest percent left on an account; null = unknown. */
export const accountLeft = (card: ProviderUsage, nowMs: number): number | null => shownLeft(least(readWindows(limitWindowsOf(card), card, nowMs))?.left ?? null);

const signedIn = (c: ProviderUsage): boolean => c.status !== 'signedOut' && c.status !== 'apiKey';

/**
 * The rings in registry order. A provider gets one when its registry entry has a limits source and a signed-in card, or when
 * its Agent-mode sessions report limit windows (`extra`; such a report is a limits source of its own). The numbers come from
 * the card `ringAccount` picks, else from the reported windows.
 */
export function buildRings(i: { usage: UsageState; extra: Readonly<Record<string, LimitWindow[]>>; nowMs: number }): RingModel[] {
  const rings: RingModel[] = [];
  for (const descriptor of PROVIDER_REGISTRY) {
    const id = descriptor.id;
    const cards = i.usage.providers.filter((c) => c.provider === id);
    const reported = i.extra[id] ?? [];
    const hasCard = descriptor.limitsKind !== 'none' && cards.some(signedIn);
    if (!hasCard && reported.length === 0) continue;
    const account = descriptor.limitsKind !== 'none' ? ringAccount(cards) : null;
    const windows = account ? limitWindowsOf(account) : reported;
    const rows = readWindows(windows, account, i.nowMs);
    const critical = least(rows)?.left ?? null;
    rings.push({
      provider: id,
      accountId: account?.accountId ?? null,
      ...ringWindows(rows),
      tone: ringTone(critical),
      critical,
      notices: id === 'claude' ? (i.usage.notices?.length ?? 0) : 0,
    });
  }
  return rings;
}

/**
 * Rings that fit `slots` places: all of them when they fit, else the `slots - 1` most critical (an unknown reading counts as
 * the least critical, ties by order) in their own order, and the rest in `overflow` (one overflow ring takes the last slot).
 */
export function fitRings(rings: readonly RingModel[], slots: number): { shown: RingModel[]; overflow: RingModel[] } {
  if (slots <= 0) return { shown: [], overflow: [...rings] };
  if (rings.length <= slots) return { shown: [...rings], overflow: [] };
  const rank = (r: RingModel) => r.critical ?? Infinity;
  const keep = new Set(
    rings
      .map((r, index) => ({ r, index }))
      .sort((a, b) => rank(a.r) - rank(b.r) || a.index - b.index)
      .slice(0, slots - 1)
      .map(({ index }) => index),
  );
  return { shown: rings.filter((_, index) => keep.has(index)), overflow: rings.filter((_, index) => !keep.has(index)) };
}

/**
 * How much the accounts of a provider have to say to the user besides their limits: Claude's account notices, set-aside
 * cards, an unreadable accounts.json, an interrupted swap, and an offered switch of either provider.
 */
export function attentionCount(usage: UsageState, provider: ProviderId, swapPending: boolean): number {
  const offer = usage.switchOffer?.provider === provider ? 1 : 0;
  if (provider !== 'claude') return offer;
  return offer + (usage.notices?.length ?? 0) + (usage.setAside?.length ?? 0) + (usage.accountsReadOnly ? 1 : 0) + (swapPending ? 1 : 0);
}

/** The rings with an unknown one for Claude when no Claude account has a ring but its accounts have something to say. */
export function withAttentionRing(rings: readonly RingModel[], attention: number): RingModel[] {
  if (attention === 0 || rings.some((r) => r.provider === 'claude')) return [...rings];
  return [{ provider: 'claude', accountId: null, outer: null, inner: null, tone: 'provider', critical: null, notices: 0 }, ...rings];
}
