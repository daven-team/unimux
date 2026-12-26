/** When a provider answers again after a usage limit, for a chat and for a cell. */
import type { Language } from './languages';
import { limitWindowsOf, type LimitWindow, type UsageState } from './usage';
import { ringAccount } from './usageRings';

/**
 * The windows of the account that the chats of a provider use, and what they `reported` themselves at `heardAt`: a session knows only
 * the windows it heard of. An account that was read later knows better: they may have reported those of another one.
 */
export function windowsNow({ providers }: UsageState, provider: string, reported: readonly LimitWindow[] = [], heardAt = Infinity): readonly LimitWindow[] {
  const account = ringAccount(providers.filter((card) => card.provider === provider && (card.active || !card.managed)));
  const windows = account ? limitWindowsOf(account) : [];
  return account?.status === 'ok' && windows.length > 0 && account.fetchedAt > heardAt ? windows : [...reported, ...windows];
}

/** How long after the reset a chat goes on by itself (`AFTER_RESET_MS` in `resume.rs`). The user is told the time of the reset. */
export const RESUME_RESERVE_MS = 60_000;

/** The windows that count one model only. */
const WINDOW_MODEL: Partial<Record<LimitWindow['kind'], string>> = { '7d-opus': 'opus', '7d-sonnet': 'sonnet' };

/** When a provider answers `model` again: every window that is used up has to start anew. `null` when it did not say. */
export function limitResetAt(windows: readonly LimitWindow[], now: number, model: string | null = null): number | null {
  const full = windows.filter(({ usedPercent, resetsAt }) => usedPercent >= 100 && resetsAt * 1000 > now);
  const family = /opus|sonnet|haiku|fable|mythos/i.exec(model ?? '')?.[0].toLowerCase();
  const isGeneralFull = full.some(({ kind }) => !WINDOW_MODEL[kind]);
  // Of an unknown model the window of one model is only a guess: it counts when nothing else explains the limit.
  const counts = ({ kind }: LimitWindow): boolean => !WINDOW_MODEL[kind] || (family ? WINDOW_MODEL[kind] === family : !isGeneralFull);
  const resets = full.filter(counts).map(({ resetsAt }) => resetsAt * 1000);
  return resets.length === 0 ? null : Math.max(...resets);
}

/** The time, and the day when it is not today: they need words of their own around them. */
export function limitTimeParts(ms: number, now: number, language: Language): { time: string; day?: string } {
  const at = new Date(ms);
  const time = at.toLocaleTimeString(language, { hour: '2-digit', minute: '2-digit' });
  return at.toDateString() === new Date(now).toDateString() ? { time } : { time, day: at.toLocaleDateString(language, { day: 'numeric', month: 'long' }) };
}

/** The same in one piece, for "Limit do {time}". */
export function limitTimeText(ms: number, now: number, language: Language): string {
  const { day, time } = limitTimeParts(ms, now, language);
  return day === undefined ? time : `${day}, ${time}`;
}
