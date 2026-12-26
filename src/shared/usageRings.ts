/**
 * 1.3.0: the limit rings at the bottom of the rail, as a pure model. One ring per provider that reports limits: the outer arc
 * is the remaining percent of the shortest window, the inner arc the weekly one. An unknown reading is `null` (the ring shows
 * "?" in the provider colour), never 0 % or 100 %.
 */
import { PROVIDER_REGISTRY } from './providers.gen';
import type { ProviderId } from './providers';
import { cardState, clampPercent, effectivePercent, limitWindowsOf, percentLeft, WINDOW_MINUTES, windowUnknown, type LimitWindow, type ProviderUsage, type UsageState, type UsageWindowKind } from './usage';

/** Maps onto the Ring primitive's `Tone` (`provider` draws in the provider colour). */
export type RingTone = 'provider' | 'warning' | 'danger';

export interface RingModel {
  provider: ProviderId;
  /** The account the ring reads; null when no card is eligible (the numbers then come from Agent-mode sessions, or are unknown). */
  accountId: string | null;
  /** Remaining percent of the shortest window, or of the credits when nothing else is reported; null = unknown. */
  outer: number | null;
  /** Remaining percent of the weekly window (else the next longer one); null = unknown or none. */
  inner: number | null;
  outerKind: UsageWindowKind | null;
  innerKind: UsageWindowKind | null;
  tone: RingTone;
  /** Where the outer arc would be at an even rate until the reset, 0 to 100; null without a length or a reset. */
  pace: number | null;
  /** The lower of `outer` and `inner`; null when both are unknown. */
  critical: number | null;
  notices: number;
}

/** Tone from the remaining percent: provider colour at 30 % and above (and when unknown), warning under 30 %, danger under 10 %. */
export function ringTone(remaining: number | null): RingTone {
  if (remaining === null || !Number.isFinite(remaining) || remaining >= 30) return 'provider';
  return remaining < 10 ? 'danger' : 'warning';
}

/** The share of the window still ahead: `(time left / window length) * 100`, clamped 0..100; null without a length or a reset. */
export function paceRemaining(w: LimitWindow, nowMs: number): number | null {
  const minutes = WINDOW_MINUTES[w.kind];
  if (!minutes || !Number.isFinite(w.resetsAt) || w.resetsAt <= 0 || !Number.isFinite(nowMs)) return null;
  const pace = ((w.resetsAt * 1000 - nowMs) / (minutes * 60_000)) * 100;
  return Number.isFinite(pace) ? Math.min(100, Math.max(0, pace)) : null;
}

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

/** The shortest window, and the weekly one (else the next longer one) for the inner arc. Without any timed one the credits alone. */
function pickWindows(windows: readonly LimitWindow[]): { outer: LimitWindow | null; inner: LimitWindow | null } {
  const timed = timedWindows(windows);
  let outer: LimitWindow | null = null;
  for (const w of timed) if (outer === null || WINDOW_MINUTES[w.kind]! < WINDOW_MINUTES[outer.kind]!) outer = w;
  if (outer === null) return { outer: windows.find((w) => w.kind === 'credits') ?? null, inner: null };
  const outerLength = WINDOW_MINUTES[outer.kind]!;
  const weekly = outer.kind === '7d' ? undefined : timed.find((w) => w.kind === '7d');
  if (weekly) return { outer, inner: weekly };
  let inner: LimitWindow | null = null;
  for (const w of timed) {
    const length = WINDOW_MINUTES[w.kind]!;
    if (length > outerLength && (inner === null || length < WINDOW_MINUTES[inner.kind]!)) inner = w;
  }
  return { outer, inner };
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

/** The numbers of a ring: remaining percents of the shortest and the weekly window, and the lower of the two. */
function readWindows(windows: readonly LimitWindow[], card: ProviderUsage | null, nowMs: number) {
  const { outer, inner } = pickWindows(windows);
  const outerLeft = outer ? remainingOf(outer, card, nowMs) : null;
  const innerLeft = inner ? remainingOf(inner, card, nowMs) : null;
  const known = [outerLeft, innerLeft].filter((v): v is number => v !== null);
  return { outer, inner, outerLeft, innerLeft, critical: known.length ? Math.min(...known) : null };
}

/** The whole percent a ring or an account in one line names, from its lowest remaining percent; null = unknown. */
export const shownLeft = (critical: number | null): number | null => (critical === null ? null : percentLeft(100 - critical));

/** The lowest percent left on an account, the number its ring has; null = unknown. */
export const accountLeft = (card: ProviderUsage, nowMs: number): number | null => shownLeft(readWindows(limitWindowsOf(card), card, nowMs).critical);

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
    const { outer, inner, outerLeft, innerLeft, critical } = readWindows(windows, account, i.nowMs);
    rings.push({
      provider: id,
      accountId: account?.accountId ?? null,
      outer: outerLeft,
      inner: innerLeft,
      outerKind: outer?.kind ?? null,
      innerKind: inner?.kind ?? null,
      tone: ringTone(critical),
      pace: outer && outerLeft !== null ? paceRemaining(outer, i.nowMs) : null,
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
  return [{ provider: 'claude', accountId: null, outer: null, inner: null, outerKind: null, innerKind: null, tone: 'provider', pace: null, critical: null, notices: 0 }, ...rings];
}
