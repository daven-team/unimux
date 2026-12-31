// 1.3.1: Claude Code (2.1.339+) ties a session to the account it was started with. The first message after another account signed
// in opens a question in the terminal ("This session belongs to another account"), and a turn under way stops without its
// answer. The user chooses once in unimux whether the open conversations go along (`sessions` of the account switch). Cells
// started after that choice are not asked at all (a variable of Claude Code itself, src-tauri providers.rs); in those that ran
// before it unimux gives the same answer in the dialog, as the user would. Claude Code remembers it for the pair of accounts.
// This file is the pure part; renderer/sessionOwner.ts runs it.
import type { LimitStopSignal } from './loginResume';

export const keepsSessions = (settings: { accountSwitch: { sessions?: 'continue' | 'ask' } }): boolean => settings.accountSwitch.sessions === 'continue';

const TITLE = 'This session belongs to another account';
const CONFIRM_TITLE = /^Continue this session as\s/;
const HINT = /^enter to confirm\b/i;
const HIGHLIGHT = /^[❯›>▶]\s*/;
/** Every option of the first step: only their starts, a narrow cell wraps them. */
const OPTIONS = [/^Exit Claude Code\b/, /^Change login\b/, /^Copy to\s/, /^Continue, and don[’']t\b/];
const REMEMBER = OPTIONS[3];
const CONFIRM_OPTIONS = [/^Continue$/, /^Go Back$/];
/** Only what is drawn last is a dialog; the two steps are shorter than this, wrapped too. */
const DIALOG_ROWS = 24;

function bottom(screen: readonly string[]): string[] {
  let end = screen.length;
  while (end > 0 && !screen[end - 1].trim()) end--;
  return screen.slice(Math.max(0, end - DIALOG_ROWS), end).map((row) => row.replace(/^[\s│┃|]+|[\s│┃|]+$/g, ''));
}

/** The options below row `from`, in their order, with the highlighted one; null when the dialog is not drawn to its end. */
function optionsBelow(rows: readonly string[], from: number, known: readonly RegExp[]): { options: string[]; at: number } | null {
  const end = rows.findIndex((row, i) => i > from && HINT.test(row));
  if (end < 0) return null;
  const options: string[] = [];
  let at = -1;
  for (const row of rows.slice(from + 1, end)) {
    const label = row.replace(HIGHLIGHT, '');
    if (!known.some((option) => option.test(label))) continue;
    if (label !== row) at = options.length;
    options.push(label);
  }
  return at < 0 ? null : { options, at };
}

/**
 * The next key that leads to "Continue, and don't ask again" and then "Continue". Both steps open on the answer that ends or goes
 * back, so Enter is a step only on the right row. `leave`: Claude Code offers no such answer (it does not know the account the
 * session started with), so the user decides. `null`: the question is not on the screen.
 */
export type OwnerStep = 'ArrowDown' | 'ArrowUp' | 'Enter' | 'leave' | null;

export function ownerStep(screen: readonly string[]): OwnerStep {
  const rows = bottom(screen);
  const confirm = rows.reduce((last, row, i) => (CONFIRM_TITLE.test(row) ? i : last), -1);
  const title = rows.lastIndexOf(TITLE);
  if (confirm < 0 && title < 0) return null;
  const [from, known, wanted] = confirm > title ? [confirm, CONFIRM_OPTIONS, CONFIRM_OPTIONS[0]] as const : [title, OPTIONS, REMEMBER] as const;
  const list = optionsBelow(rows, from, known);
  if (!list) return null;
  const to = list.options.findIndex((option) => wanted.test(option));
  if (to < 0) return 'leave';
  return to === list.at ? 'Enter' : to > list.at ? 'ArrowDown' : 'ArrowUp';
}

/** What the turn that the question stopped says; the words may be wrapped. */
const STOPPED = 'This session belongs to another account, so nothing was sent.';

/** The last turn of the cell stopped because the account changed: a prompt opens the question. */
export function stoppedByOwner(signal: LimitStopSignal, screen: readonly string[]): boolean {
  if (!signal.started || signal.status !== 'waiting' || signal.failure !== 'invalid_request' || signal.typed || signal.queued || signal.sent) return false;
  return bottom(screen).join(' ').replace(/\s+/g, ' ').includes(STOPPED);
}
