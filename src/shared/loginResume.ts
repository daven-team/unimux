// 1.2.6: Claude Code (2.1.328+) arms an automatic continue when a session hits the usage limit and cancels it when the
// signed-in account changes meanwhile (unimux or cswap swapped the main login): "Automatic continue stopped · your login
// changed or ended · send a prompt to continue" (or "Workflow paused · ..."). Its Notification hook reaches the renderer as
// `notify` with `loginChanged` (src-tauri hooks/payload.rs). Any human prompt resumes the session on the current login, so
// unimux sends `continue` itself, once, when the setting is on, the login has room and the cell is idle at an empty prompt.
// This file is the pure part; renderer/loginResume.ts runs it.
import type { TargetState } from './agentPrompt';
import { LIMIT_ERRORS } from './alerts';
import type { CellStatus } from './status';
import { cardState, effectivePercent, type ProviderUsage } from './usage';

/** The prompt that resumes the session or workflow. */
export const LOGIN_RESUME_PROMPT = 'continue';
/** A notification whose send had to wait (old usage data, the swap not finished) is retried until this long after it. */
export const LOGIN_RESUME_RETRY_MS = 2 * 60_000;
/** Never two automatic sends to one cell within this time (a login that keeps changing must not loop). */
export const LOGIN_RESUME_COOLDOWN_MS = 2 * 60_000;

/** `settings.resumeAfterLoginChange`: only `false` turns it off. */
export const loginResumeOn = (settings: { resumeAfterLoginChange?: boolean }): boolean => settings.resumeAfterLoginChange !== false;

/**
 * The Claude account a cell runs on. Cells start with the app's environment, so every Claude cell uses the live login (the
 * card marked as Claude Code's main one); before the first read that is the `claude:main` card, if any.
 */
export function cellAccount(providers: readonly ProviderUsage[]): ProviderUsage | undefined {
  return providers.find((u) => u.provider === 'claude' && u.active) ?? providers.find((u) => u.provider === 'claude' && u.accountId === 'claude:main');
}

export type AccountVerdict = 'ok' | 'signedOut' | 'limit';

/** Whether the account can take the prompt: signed in and below 100% in every window; unknown numbers do not block. */
export function accountVerdict(account: ProviderUsage | undefined, nowMs: number): AccountVerdict {
  if (!account) return 'ok';
  if (account.status === 'signedOut' || account.status === 'forbidden' || cardState(account) === 'expired') return 'signedOut';
  if (account.windows.some((w) => effectivePercent(w, nowMs) >= 100)) return 'limit';
  return 'ok';
}

export type LoginResumeVerdict = 'send' | 'off' | 'busy' | AccountVerdict;

/**
 * What to do with a login-changed notification now. `state` is the cell's TargetState before the notification is applied:
 * `ready` and `limit` (the turn that armed the automatic continue ended at the usage limit) take the prompt; anything else
 * (typing, working, a question, a queue...) is left to the user.
 */
export function loginResumeVerdict(input: { enabled: boolean; state: TargetState; providers: readonly ProviderUsage[]; nowMs: number }): LoginResumeVerdict {
  if (!input.enabled) return 'off';
  if (input.state !== 'ready' && input.state !== 'limit') return 'busy';
  const account = accountVerdict(cellAccount(input.providers), input.nowMs);
  return account === 'ok' ? 'send' : account;
}

// ---------------------------------------------------------------------------------------------------------------------
// 1.2.8: cells stopped at the usage limit when the switcher moves the live login.
//
// Claude Code arms its own automatic continue only in some cases (a feature flag, a limit that resets within 24 hours,
// not after repeated hits, no usage-based billing). Otherwise a session that hits the limit ends its turn with a StopFailure
// `rate_limit` (the cell waits with that failure) and Claude Code opens its limit menu ("What do you want to do?" with "Stop
// and wait for limit to reset", "Wait here, then continue automatically at ...") and waits for a choice; with the menu closed
// it simply waits at its prompt. No login-changed notification comes in either case. When the live Claude login moves to an
// account with room, unimux resumes such a cell itself: Esc closes the menu (its cancel: it keeps the session as it is, at
// most it puts Claude Code's own "continue" prefill back into the empty prompt), then `continue` goes out like above.

/** Only the last drawn rows are searched: a dialog is drawn last, output higher up is not a dialog. */
export const LIMIT_MENU_ROWS = 24;
/** How long after Esc the menu may take to go away before the cell is left alone. */
export const LIMIT_MENU_CLOSE_MS = 2000;
/** The wait between the paste of `continue` and the check of the prompt line (a prefilled `continue` doubles it). */
export const LIMIT_PASTE_SETTLE_MS = 300;

/** The bottom `LIMIT_MENU_ROWS` drawn rows of a screen (trailing empty rows dropped), borders and spaces trimmed. */
function bottomRows(screen: readonly string[]): string[] {
  let end = screen.length;
  while (end > 0 && !screen[end - 1].trim()) end--;
  return screen.slice(Math.max(0, end - LIMIT_MENU_ROWS), end).map((row) => row.replace(/^[\s│┃|]+|[\s│┃|]+$/g, ''));
}

const MENU_TITLE = 'What do you want to do?';
/** Options only Claude Code's usage-limit menu has (its wait choices); a label may be cut or wrapped, so only its start counts. */
const LIMIT_OPTION = /^(?:[❯›>▶]\s*)?(?:\d+[.)]\s+)?(?:Stop and wait for limit|Wait here, then continue|Don[’']t continue automatically)/;
/** The highlighted option of a numbered choice list (any dialog, a permission prompt, AskUserQuestion). */
const HIGHLIGHTED_OPTION = /^[❯›>▶]\s*\d+[.)]\s+\S/;
/** The prompt line, a prompt in the transcript or a highlighted option. */
const PROMPT_SIGN = /^[❯›>▶](?:\s|\d|$)/;
/** The key hints of a dialog's footer. */
const DIALOG_HINT = /\besc to (?:cancel|close|go back|exit)\b/i;

/** The bottom of the screen shows Claude Code's usage-limit menu: its title with one of its wait choices below. */
export function limitMenuOnScreen(screen: readonly string[]): boolean {
  const rows = bottomRows(screen);
  const title = rows.findIndex((row) => row.includes(MENU_TITLE));
  return title >= 0 && rows.slice(title + 1).some((row) => LIMIT_OPTION.test(row));
}

/**
 * The bottom of the screen shows some dialog or choice list (the limit menu included): nothing may be typed into it. Its
 * highlighted option is the last row with the sign: the prompts sent before, which may begin with a number too, stand above it
 * or above the prompt line.
 */
export function dialogOnScreen(screen: readonly string[]): boolean {
  const rows = bottomRows(screen);
  const last = rows.filter((row) => PROMPT_SIGN.test(row)).at(-1);
  return HIGHLIGHTED_OPTION.test(last ?? '') || rows.some((row) => DIALOG_HINT.test(row));
}

/** The prompt line reads `continuecontinue`: the paste joined Claude Code's own prefilled `continue`. */
export function promptDoubled(screen: readonly string[]): boolean {
  const doubled = `${LOGIN_RESUME_PROMPT}${LOGIN_RESUME_PROMPT}`;
  return bottomRows(screen).some((row) => /^[>❯›]/.test(row) && row.slice(1).trim() === doubled);
}

/**
 * Who the live Claude login is (the lower-case email of its card), null while unknown. A switch is a change from one known
 * login to another; a card without an email yet is no switch.
 */
export function liveLoginKey(providers: readonly ProviderUsage[]): string | null {
  const email = cellAccount(providers)?.email?.trim().toLowerCase();
  return email ? email : null;
}

/** What the window holding a Claude cell knows about it (its status tracker, the prompt queue and its keystrokes). */
export interface LimitStopSignal {
  started: boolean;
  status: CellStatus;
  /** The code of the failure the cell waits with (StopFailure `rate_limit`, Codex `usage-limit`). */
  failure?: string;
  /** The user typed into the cell after its last turn end. */
  typed: boolean;
  /** Its prompt queue holds a prompt the user wrote. One of unimux (an event of a wait or a routine) goes out after `continue`. */
  queued: boolean;
  /** A prompt was sent and its turn has not started. */
  sent: boolean;
}

/**
 * What to do with a cell after the live login moved (`screen`: the rows of its terminal):
 * - `none`: its last turn did not stop at a limit (nothing to resume);
 * - `off`: the setting is off; `busy`: the user typed, a prompt of theirs is queued or one is on its way, or another dialog is open;
 * - `limit` / `signedOut`: the live login has no room (yet);
 * - `menu`: Esc closes the limit menu, then `continue`; `send`: `continue` now.
 */
export type LimitResumeVerdict = 'none' | 'off' | 'busy' | 'menu' | 'send' | AccountVerdict;

export function limitResumeVerdict(input: {
  enabled: boolean; signal: LimitStopSignal; screen: readonly string[]; providers: readonly ProviderUsage[]; nowMs: number;
}): LimitResumeVerdict {
  const { signal } = input;
  if (!signal.started || signal.status !== 'waiting' || !signal.failure || !LIMIT_ERRORS.has(signal.failure)) return 'none';
  if (!input.enabled) return 'off';
  if (signal.typed || signal.queued || signal.sent) return 'busy';
  const menu = limitMenuOnScreen(input.screen);
  if (!menu && dialogOnScreen(input.screen)) return 'busy';
  const account = accountVerdict(cellAccount(input.providers), input.nowMs);
  if (account !== 'ok') return account;
  return menu ? 'menu' : 'send';
}
