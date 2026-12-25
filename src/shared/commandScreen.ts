// What a command that runs out of sight shows on its terminal, read as text (1.3.0): the windows that install a program or sign
// in to it show plain words instead of the terminal, so they have to know the page to open, the code to type, the step an
// installer is at, and above all when the command waits for the user. Pure: the rows come from TerminalManager.readScreen.
// Nothing read here is stored or logged: an address or a code lives in the window that shows it.
import { INSTALL_MARKER } from './cliInstall';

/**
 * How the terminal of an install or a sign-in is made, before anybody looks at it: with the size its pty has (`AUX_COLS` and
 * `AUX_ROWS` in commands/agents/install.rs, `COLS` and `ROWS` in commands/accounts/login.rs).
 */
export const AUX_TERMINAL = { fontSize: 13, agent: false, cols: 100, rows: 28 };

export interface ScreenRow {
  text: string;
  /** The row goes on from the one above: the terminal broke the line, not the program. */
  wrapped: boolean;
}

export interface ScreenText {
  /** The newest rows of the terminal, the history included. */
  rows: readonly ScreenRow[];
  cols: number;
  /** The row of the cursor in `rows`. */
  cursorRow: number;
  /** How many older rows were left out. */
  skipped: number;
  /** For how long nothing was printed. */
  quietMs: number;
}

/** What a command waits for: a password, an answer, a key, or a choice from a list (arrows and Enter). */
export type Ask = 'password' | 'question' | 'key' | 'choice';

interface Line { text: string; from: number; to: number }

function linesOf(screen: ScreenText, after = -1): Line[] {
  const lines: Line[] = [];
  screen.rows.forEach((row, index) => {
    if (index <= after) return;
    const last = lines[lines.length - 1];
    if (row.wrapped && last) { last.text += row.text; last.to = index; }
    else lines.push({ text: row.text, from: index, to: index });
  });
  return lines.filter((line) => line.text.trim() !== '');
}

/**
 * The row where the last (or the first) match of `pattern` ends, -1 without one. White space does not count
 * (`pattern` has none): a line editor breaks a typed line where it likes and the end of a full row is trimmed.
 */
function rowOf(screen: ScreenText, pattern: RegExp, which: 'first' | 'last' = 'last'): number {
  let flat = '';
  const ends = screen.rows.map((row) => { flat += row.text.replace(/\s+/g, ''); return flat.length; });
  let end = -1;
  for (const match of flat.matchAll(pattern)) {
    end = match.index + match[0].length;
    if (which === 'first') break;
  }
  return end < 0 ? -1 : ends.findIndex((length) => length >= end);
}

// ── what a command waits for ─────────────────────────────────────────────────

const PASSWORD = /(?:password|passphrase|passcode|hasło|passwort|kennwort|contraseña|mot de passe|palavra-passe|senha)\b[^\n]{0,80}[:：]\s*$/i;
const WORD = 'y|yes|n|no|a|all|q|t|tak|nie|j|ja|nein|s|si|sí|sim|não|o|oui|non';
/** `[Y/n]`, `(yes/no)?`, `(y)`; and the rows of keys of winget and PowerShell: `[Y] Yes  [N] No:`. */
const YES_NO = [
  new RegExp(String.raw`[[(]\s*(?:${WORD})(?:\s*[/|]\s*(?:${WORD}))+\s*[\])]\s*[:?>]*\s*$`, 'i'),
  /\?\s*\((?:y|yes)\)\s*$/i,
  /\[[A-Z]\]\s*\S[^[\]]*\[[A-Z]\]\s*\S.*[:?]\s*$/,
];
const KEY = /(?:press|hit)\s+(?:any key|enter|return|the enter key)\b|(?:naciśnij|wciśnij)\s+(?:dowolny klawisz|enter)|eine beliebige taste|eingabetaste|(?:presione|pulse|presiona|pulsa)\s+(?:una tecla|cualquier tecla|enter|intro)|appuyez sur (?:une touche|entrée)|(?:prima|pressione)\s+(?:qualquer tecla|uma tecla|enter)/i;
/** A question or a field that only the silence after it makes likely. */
const OPEN_END = [/[?？]\s*(?:[[(][^\])]{0,60}[\])])?\s*[:>›❯]?\s*$/, /^(?:[?›❯]\s*)?(?:enter|type|choose|select|pick|podaj|wpisz|wybierz)\b[^\n]*[:>›❯]\s*$/i];
/** The marks lists of command line programs put before their rows; the first group marks the row the arrows are on. */
const CHOICE_ON = /^[\s│┃|]*[●◉❯›▸▶]\s*\S/;
const CHOICE_HINT = /arrow keys|↑.{0,3}↓|use arrows|\bto (?:select|navigate)\b/i;

/** How long the screen has to rest before a known question at the cursor counts: a progress line may look like one for a moment. */
export const ASK_REST_MS = 400;
/** The same for a known question the cursor has left, and for one that only looks like a question. */
export const ASK_SURE_MS = 3000;
export const ASK_SILENCE_MS = 8000;

/** Rows of a list to choose from with the arrow keys near the end of the output. */
function showsChoice(lines: readonly Line[]): boolean {
  const tail = lines.slice(-24);
  const on = tail.findIndex((line) => CHOICE_ON.test(line.text) && !/^[\s│┃|]*[›❯]\s*$/.test(line.text));
  if (on < 0) return false;
  if (tail.some((line) => CHOICE_HINT.test(line.text))) return true;
  const off = tail.some((line) => /^[\s│┃|]*[○◯]\s+\S/.test(line.text));
  // "❯ 1. Yes" and under or over it "  2. No".
  const numbered = tail.filter((line) => /^[\s│┃|]*(?:[●○◉◯❯›▸▶]\s*)?\d{1,2}[.)]\s+\S/.test(line.text)).length;
  return off || numbered >= 2;
}

/** What the command waits for right now; `id` tells one question from the next one. */
function askOf(screen: ScreenText, lines: readonly Line[]): { kind: Ask; id: string } | null {
  const last = lines[lines.length - 1];
  if (!last) return null;
  const text = last.text.trim();
  const atCursor = screen.cursorRow >= last.from && screen.cursorRow <= last.to;
  const known: Ask | null = PASSWORD.test(text) ? 'password' : YES_NO.some((re) => re.test(text)) ? 'question' : KEY.test(text) ? 'key' : null;
  let kind: Ask | null = known && screen.quietMs >= (atCursor ? ASK_REST_MS : ASK_SURE_MS) ? known : null;
  if (!kind && screen.quietMs >= ASK_REST_MS && showsChoice(lines)) kind = 'choice';
  if (!kind && screen.quietMs >= ASK_SILENCE_MS && OPEN_END.some((re) => re.test(text))) kind = 'question';
  return kind && { kind, id: kind === 'choice' ? kind : `${kind}:${screen.skipped + last.from}` };
}

// ── installs ─────────────────────────────────────────────────────────────────

/** The end of the typed line as `typedInstallCommand` writes it, without white space; the marker itself never matches. */
const TYPED_END = /__AJZ_DON(?:E_'\+'_'\+\[int\]\(-not\$\?\)\)|E_""_\$\?"|\^E__0\|\|echo__AJZ_DON\^E__1)/g;
const MARKER = new RegExp(String.raw`${INSTALL_MARKER}\d`, 'g');
const DOWNLOADS = /\b(?:downloading|fetching)\b|pobieranie/i;
const INSTALLS = /\b(?:installing|extracting|unpacking|pouring|linking|starting package install)\b|instalowanie/i;

export interface InstallScreen {
  /** Known from what the installer printed; `check`: its command returned and the app looks for the program. */
  step: 'download' | 'install' | 'check' | null;
  ask: { kind: Ask; id: string } | null;
}

/** The step and the open question of an install; the typed command and what the shell printed before it do not count. */
export function readInstall(screen: ScreenText): InstallScreen {
  const typed = rowOf(screen, TYPED_END);
  if (rowOf(screen, MARKER) > typed) return { step: 'check', ask: null };
  const lines = linesOf(screen, typed);
  let step: InstallScreen['step'] = null;
  if (typed >= 0) for (const { text } of lines) step = INSTALLS.test(text) ? 'install' : DOWNLOADS.test(text) ? 'download' : step;
  return { step, ask: askOf(screen, lines) };
}

// ── sign-ins ─────────────────────────────────────────────────────────────────

const LINK = /https:\/\/[^\s"'<>`│┃|{}\\^]+/g;
/** What a row may hold when it only goes on with the address of the row above. */
const LINK_REST = /^\s*[\w\-.~:/?#[\]@!$&'()*+,;=%]+\s*$/;
const SIGN_IN_PART = /oauth|authori[sz]e|device|log-?in|sign-?in|activate|verif|\/auth|challenge|user_code|\bsso\b|^https:\/\/(?:auth|accounts|login)\./i;
const SIGN_IN_TALK = /browser|przegl|visit|\bopen\b|navigate|go to|sign in|log ?in|authenticat|authori[sz]|\burl\b/i;
const NO_SIGN_IN = /^https:\/\/(?:docs|support|help|status)\.|\/(?:docs|documentation|terms|privacy|legal|issues|releases|changelog)(?:[/?#]|$)|^https:\/\/aka\.ms\//i;
const MAX_LINK = 4000;

/** An https address without a login in it, as a browser writes it; null for anything else. */
export function signInAddress(raw: string): string | null {
  if (raw.length > MAX_LINK) return null;
  try {
    const url = new URL(raw.replace(/[.,;:!?)\]>'"]+$/, ''));
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}

/** The lines with an address that a program broke at the edge of the terminal put together again. */
function withWholeLinks(screen: ScreenText, lines: readonly Line[]): string[] {
  const out: string[] = [];
  let open = false;
  for (const line of lines) {
    const width = line.text.length - (line.to - line.from) * screen.cols;
    if (open && LINK_REST.test(line.text) && !line.text.trim().startsWith('https://')) out[out.length - 1] += line.text.trim();
    else { open = /https:\/\/\S*$/.test(line.text); out.push(line.text); }
    open = open && width >= screen.cols - 1;
  }
  return out;
}

function findLink(lines: readonly string[], began: boolean): string | null {
  let best: string | null = null;
  let bestScore = 0;
  lines.forEach((line, index) => {
    for (const [raw] of line.matchAll(LINK)) {
      const address = signInAddress(raw);
      if (!address || NO_SIGN_IN.test(address)) continue;
      const talk = SIGN_IN_TALK.test(lines.slice(Math.max(0, index - 2), index + 1).join(' ').replace(LINK, ' '));
      const score = (SIGN_IN_PART.test(address) ? 2 : 0) + (talk && began ? 1 : 0);
      if (score > 0 && score >= bestScore) { best = address; bestScore = score; }
    }
  });
  return best;
}

const DASHED_CODE = /(?:^|[\s:"'([>])([A-Z0-9]{4,8}(?:-[A-Z0-9]{4,8}){1,2})(?=$|[\s.,;"')\]<])/;
const PLAIN_CODE = /\b(?:code|kod)\b[^A-Za-z0-9]{1,12}([A-Z0-9]{6,10})(?=$|[\s.,;"')\]])/i;
const ALONE_CODE = /^[\s│┃|]*([A-Z0-9]{6,10})[\s│┃|]*$/;
const CODE_TALK = /\b(?:code|kod)\b/i;

function findCode(lines: readonly string[], link: string | null): string | null {
  const plain = lines.map((line) => line.replace(LINK, ' '));
  for (let i = plain.length - 1; i >= 0; i--) {
    const near = plain.slice(Math.max(0, i - 2), i + 1).join(' ');
    if (!CODE_TALK.test(near) || /\b(?:error|exit|status)\b/i.test(plain[i])) continue;
    const dashed = DASHED_CODE.exec(plain[i])?.[1];
    if (dashed) return dashed;
    const code = PLAIN_CODE.exec(plain[i])?.[1];
    if (code && code === code.toUpperCase() && /\d/.test(code)) return code;
    const alone = ALONE_CODE.exec(plain[i])?.[1];
    if (alone) return alone;
  }
  const inLink = link ? new URL(link).searchParams.get('user_code') : null;
  return inLink && /^[A-Z0-9-]{4,20}$/.test(inLink) ? inLink : null;
}

const CODE_TO_TYPE = /\b(?:enter|type|input|use)\b[^\n]{0,40}\bcode\b/i;
const CODE_PROMPT = /\b(?:paste|enter|type|input|provide)\b[^\n]{0,60}\bcode\b[^\n]{0,60}?[:>›❯]/i;

export interface SignInScreen {
  /** The command runs: its typed line was seen (at once for a terminal that runs nothing but the command). */
  began: boolean;
  /** The page to sign in on. */
  link: string | null;
  /** The code to type there. */
  code: string | null;
  /** The command waits for the code the browser shows. */
  wantsCode: boolean;
  /** The command speaks of a code to type on the page, but none was recognised. */
  codeUnread: boolean;
  /** How often it asked for one: more than before the last answer means it did not take that one. */
  codePrompts: number;
  ask: { kind: Ask; id: string } | null;
}

/** What a sign-in command shows. `typed`: the command as it was typed into the user's shell, null for a terminal of its own. */
export function readSignIn(screen: ScreenText, typed: string | null): SignInScreen {
  // The first one: Codex itself names `codex login` again under its address.
  const row = typed === null ? -1 : rowOf(screen, new RegExp(typed.replace(/\s+/g, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g'), 'first');
  const began = typed === null || row >= 0;
  const lines = linesOf(screen, row);
  const texts = withWholeLinks(screen, lines);
  const link = findLink(texts, began);
  const last = lines[lines.length - 1];
  const waits = !!last && screen.quietMs >= ASK_REST_MS && screen.cursorRow >= last.from && screen.cursorRow <= last.to;
  const prompts = texts.filter((text) => CODE_PROMPT.test(text));
  const wantsCode = began && waits && CODE_PROMPT.test(last.text) && /[:>›❯]\s*$/.test(last.text);
  const code = began ? findCode(texts, link) : null;
  const codeUnread = began && !code && !wantsCode && texts.some((text) => CODE_TO_TYPE.test(text));
  return { began, link, code, wantsCode, codeUnread, codePrompts: prompts.length, ask: wantsCode ? null : askOf(screen, lines) };
}

/** A code from the clipboard as one word: copying from a page brings spaces and line breaks along. */
// eslint-disable-next-line no-control-regex
export const cleanCode = (text: string): string => text.replace(/[\s\x00-\x1f\x7f]+/g, '');

/** Sign-in commands that ask in the terminal from their first screen on (a list, or a whole screen of their own). */
const ASKING_COMMANDS = ['opencode auth login', 'goose configure', 'vibe --setup'];

/** Whether a sign-in cannot go on without the terminal: something has to be typed or chosen there. */
export const needsTerminal = (method: { command: string | null; hint: string | null }): boolean =>
  method.hint !== null || (method.command !== null && ASKING_COMMANDS.includes(method.command));

/** An error text for the screen: addresses lose what follows `?` or `#` (a sign-in puts codes and tokens there). */
export const withoutLinkSecrets = (text: string): string => text.replace(/(https?:\/\/[^\s?#"'<>]+)[?#][^\s"'<>]*/g, '$1');
