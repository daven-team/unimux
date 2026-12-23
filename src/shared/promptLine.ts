// Whether the screen of an agent CLI shows it at its prompt line. A resumed session is a silent one until its first turn:
// Claude Code reports its start (SessionStart), idle_prompt comes only after a turn; Codex reports nothing at all (its own
// SessionStart hook runs with the first turn and needs the user's trust, `notify` comes at the end of a turn). So before a
// prompt is typed into such a cell its screen is looked at: a question about the folder, an update, the login or a menu must
// not get the text and its Enter. Pure, tested in Node; terminals/TerminalManager.ts reads the screen.
import { dialogOnScreen } from './loginResume';

/**
 * `empty`: the prompt line holds nothing. `text`: it holds something, which may be the CLI's own hint or a draft of the user.
 * `null`: no prompt line, or something else that takes the keys.
 */
export type PromptLine = 'empty' | 'text' | null;

export interface PromptScreen {
  /** The rows in view, top to bottom. */
  rows: readonly string[];
  /** The cursor in them. */
  cursorRow: number;
  cursorCol: number;
}

/** What a dialog of either CLI says at its bottom besides what `dialogOnScreen` knows. */
const DIALOG_KEYS = /\b(?:esc|enter) (?:to )?(?:quit|exit|reject|skip|back|confirm|continue|select)\b/i;
/** Codex draws its prompt line before the session is there: "loading" under its name, or what it does with the session. */
const CODEX_NAME = /^\s*>_ OpenAI Codex/;
const CODEX_LOADING = /^\s*loading\s*$/;
const CODEX_SESSION = /^\s*(?:Resuming|Forking) session(?:…|\.\.\.)\s*$/;

const asksBelow = (rows: readonly string[]): boolean => dialogOnScreen(rows) || rows.some((row) => DIALOG_KEYS.test(row));

/**
 * Codex puts the cursor into its prompt line only while that takes text, right after "› " ("»" at its highest effort) when it
 * is empty. Its earlier messages and the choices of its dialogs begin with the same sign, but never have the cursor there.
 */
function codexLine({ rows, cursorRow, cursorCol }: PromptScreen): PromptLine {
  const row = rows[cursorRow] ?? '';
  if (!/^\s*[›»](?:\s|$)/.test(row) || asksBelow(rows.slice(cursorRow))) return null;
  if (rows.some((line, i) => CODEX_SESSION.test(line) || (CODEX_NAME.test(line) && CODEX_LOADING.test(rows[i + 1] ?? '')))) return null;
  return /^\s*[›»]\s*$/.test(row.slice(0, cursorCol)) ? 'empty' : 'text';
}

/** Claude Code draws its own cursor: its prompt line is the last row with its sign. */
function claudeLine({ rows }: PromptScreen): PromptLine {
  const plain = rows.map((row) => row.replace(/^[\s│┃|]+|[\s│┃|]+$/g, ''));
  let at = plain.length - 1;
  while (at >= 0 && !/^[❯>](?:\s|$)/.test(plain[at])) at--;
  if (at < 0 || asksBelow(plain.slice(at))) return null;
  return plain[at].length === 1 ? 'empty' : 'text';
}

export const promptLine = (codex: boolean, screen: PromptScreen): PromptLine => (codex ? codexLine(screen) : claudeLine(screen));
