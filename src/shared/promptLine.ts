// Whether the screen of an agent CLI shows it at its prompt line. A resumed session is a silent one until its first turn:
// Claude Code reports its start (SessionStart), idle_prompt comes only after a turn; Codex reports nothing at all (its own
// SessionStart hook runs with the first turn and needs the user's trust, `notify` comes at the end of a turn). So before a
// prompt is typed into such a cell its screen is looked at: a question about the folder, an update, the login or a menu must
// not get the text and its Enter. Pure, tested in Node; terminals/TerminalManager.ts reads the screen.
import { dialogOnScreen } from './loginResume';

/**
 * `empty`: the prompt line holds nothing. `draft`: it holds a text of the user. `text`: it holds something, which may be the
 * CLI's own hint or such a draft. `null`: no prompt line, or the CLI does not wait at it.
 */
export type PromptLine = 'empty' | 'text' | 'draft' | null;

export interface PromptScreen {
  /** The rows in view, top to bottom. */
  rows: readonly string[];
  /** The cursor in them. */
  cursorRow: number;
  cursorCol: number;
  /** What its row shows from the cursor on is drawn dim, as Codex draws its hint. */
  hint?: boolean;
}

/** What a dialog of either CLI says at its bottom besides what `dialogOnScreen` knows. */
const DIALOG_KEYS = /\b(?:esc|enter) (?:to )?(?:quit|exit|reject|skip|back|confirm|continue|select)\b/i;
/** Codex draws its prompt line before the session is there: "loading" under its name, or what it does with the session. */
const CODEX_NAME = /^\s*>_ OpenAI Codex/;
const CODEX_LOADING = /^\s*loading\s*$/;
const CODEX_SESSION = /^\s*(?:Resuming|Forking) session(?:…|\.\.\.)\s*$/;

/** The row above the prompt line while Codex works: "• Working (1m 02s • esc to interrupt)", cut when the cell is narrow. */
const CODEX_WORKING = /^\s*(?:[^\w\s›»]\s+)?\S.*\((?:\d+h )?(?:\d+m )?\d+s • /;
/** Claude Code while it works: "✻ Pondering… (12s · ...)" above its prompt line, "esc to interrupt" below it. */
const CLAUDE_WORKING = /^[·✢✳✶✻✽*]\s.*…\s*\((?:\d|esc\b)/;
const INTERRUPT_HINT = /\besc to interrupt\b/i;

/** Claude Code after a usage limit, at its prompt line: a prompt is what it waits for (loginResume.ts). */
const CONTINUE_HINT = /\bEnter to continue after reset\b/i;

const asksBelow = (rows: readonly string[]): boolean => dialogOnScreen(rows) || rows.some((row) => DIALOG_KEYS.test(row));

/**
 * What the screen of Codex shows: a turn that runs or a session that is loaded (`busy`; the prompt line and its cursor stay
 * there meanwhile), the prompt line at rest, something that asks the user, or nothing of that.
 * Codex puts the cursor into its prompt line only while that takes text. Its earlier messages and the choices of its dialogs
 * begin with the same sign, but never have the cursor there.
 */
export function codexShows({ rows, cursorRow }: PromptScreen): 'busy' | 'line' | 'asks' | null {
  if (!/^\s*[›»](?:\s|$)/.test(rows[cursorRow] ?? '')) return asksBelow(rows) ? 'asks' : null;
  if (asksBelow(rows.slice(cursorRow))) return 'asks';
  const loads = rows.some((line, i) => CODEX_SESSION.test(line) || (CODEX_NAME.test(line) && CODEX_LOADING.test(rows[i + 1] ?? '')));
  return loads || rows.slice(0, cursorRow).some((row) => CODEX_WORKING.test(row)) ? 'busy' : 'line';
}

/** The cursor stands right after "› " ("»" at the highest effort) when the line is empty, and when the user moved it there. */
function codexLine(screen: PromptScreen): PromptLine {
  if (codexShows(screen) !== 'line') return null;
  const { rows, cursorRow, cursorCol, hint } = screen;
  if (!/^\s*[›»]\s*$/.test(rows[cursorRow].slice(0, cursorCol))) return 'draft';
  const more = (!hint && rows[cursorRow].slice(cursorCol).trim()) || rows[cursorRow + 1]?.trim();
  return more ? 'text' : 'empty';
}

/** The rows of Claude Code from its last sign of a prompt line on, all of them without one (`null`). */
function claudeRows(rows: readonly string[]): { plain: string[]; at: number | null } {
  const plain = rows.map((row) => row.replace(/^[\s│┃|]+|[\s│┃|]+$/g, ''));
  let at = plain.length - 1;
  while (at >= 0 && !/^[❯>](?:\s|$)/.test(plain[at])) at--;
  return { plain, at: at < 0 ? null : at };
}

/** Its rows from the prompt line on hold a dialog; its hint after a usage limit belongs to the prompt line. */
const claudeAsks = (rows: readonly string[]): boolean => asksBelow(rows.filter((row) => !CONTINUE_HINT.test(row)));

/** Claude Code draws its own cursor: its prompt line is the last row with its sign. */
function claudeLine({ rows }: PromptScreen): PromptLine {
  const { plain, at } = claudeRows(rows);
  if (at === null || claudeAsks(plain.slice(at))) return null;
  if (plain.slice(at + 1).some((row) => INTERRUPT_HINT.test(row)) || plain.slice(0, at).some((row) => CLAUDE_WORKING.test(row))) return null;
  return plain[at].length === 1 ? 'empty' : 'text';
}

/** A dialog of the CLI takes the keys: an Enter would answer it, mostly with yes. */
export function asksOnScreen(codex: boolean, screen: PromptScreen): boolean {
  if (codex) return codexShows(screen) === 'asks';
  const { plain, at } = claudeRows(screen.rows);
  return claudeAsks(plain.slice(at ?? 0));
}

export const promptLine = (codex: boolean, screen: PromptScreen): PromptLine => (codex ? codexLine(screen) : claudeLine(screen));
