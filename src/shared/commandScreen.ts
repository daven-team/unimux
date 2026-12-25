// What a command that runs out of sight shows on its terminal, read as text (1.3.0): the windows that install a program or sign
// in to it show plain words instead of the terminal, so they have to know the page to open, the code to type, the step an
// installer is at, and above all when the command waits for the user. Pure: the rows come from TerminalManager.readScreen.
// Nothing read here is stored or logged: an address or a code lives in the window that shows it.
import { INSTALL_MARKER } from './cliInstall';

/**
 * How the terminal of an install or a sign-in is made, before anybody looks at it: with the size its pty has (`AUX_COLS` and
 * `AUX_ROWS` in commands/agents/install.rs).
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
  /** The row of the cursor in `rows`, and its column. */
  cursorRow: number;
  cursorCol: number;
  /** For how long nothing was printed. */
  quietMs: number;
}

/** What a command waits for: a password, an answer, a key, or a choice from a list (arrows and Enter); `maybe`: only its silence says so. */
export type Ask = 'password' | 'question' | 'key' | 'choice' | 'maybe';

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
 * The row where the last match of `pattern` ends, -1 without one. White space does not count
 * (`pattern` has none): a line editor breaks a typed line where it likes and the end of a full row is trimmed.
 */
function rowOf(screen: ScreenText, pattern: RegExp): number {
  let flat = '';
  const ends = screen.rows.map((row) => { flat += row.text.replace(/\s+/g, ''); return flat.length; });
  let end = -1;
  for (const match of flat.matchAll(pattern)) end = match.index + match[0].length;
  return end < 0 ? -1 : ends.findIndex((length) => length >= end);
}

// ── what a command waits for ─────────────────────────────────────────────────

const PASSWORD = /(?:password|passphrase|passcode|hasło|passwort|kennwort|wachtwoord|contraseña|mot de passe|palavra-passe|senha)\b[^\n]{0,80}[:：]\s*$|^\[sudo\][^\n]*[:：]\s*$/i;
const YES = 'y|yes|t|tak|j|ja|s|si|sí|sim|o|oui';
const NO = 'n|no|nie|nein|não|non';
const WORD = `${YES}|${NO}|a|all|q`;
/** `[Y/n]`, `(yes/no)?`, `(Y/n, default Y):`, `(y/n) [n]:`, `y/N`, `(y)`; and the rows of keys of winget and PowerShell: `[Y] Yes  [N] No:`. */
const YES_NO = [
  new RegExp(String.raw`[[(]\s*(?:${WORD})(?:\s*[/|]\s*(?:${WORD}|\[\w+\]))+\s*(?:[,;][^[\]()]{0,40})?[\])]\s*(?:[[(][^[\]()]{0,24}[\])])?\s*[:?>]*\s*$`, 'i'),
  new RegExp(String.raw`(?:^|[\s?])(?:${YES})\s*/\s*(?:${NO})\s*[:?>]*\s*$`, 'i'),
  /\?\s*\((?:y|yes)\)\s*$/i,
  /\[[A-Z]\]\s*\S[^[\]]*\[[A-Z]\]\s*\S.*[:?]\s*$/,
];
const KEY = /(?:press|hit)\s+(?:any key|enter|return|the enter key)\b|(?:naciśnij|wciśnij)\s+(?:dowolny klawisz|enter)|eine beliebige taste|eingabetaste|(?:presione|pulse|presiona|pulsa)\s+(?:una tecla|cualquier tecla|enter|intro)|appuyez sur (?:une touche|entrée)|(?:prima|pressione)\s+(?:qualquer tecla|uma tecla|enter)/i;
/** A question or a field that only the silence after it makes likely. */
const OPEN_END = [/[?？]\s*(?:[[(][^\])]{0,60}[\])])?\s*[:>›❯]?\s*$/, /^(?:[?›❯]\s*)?(?:enter|type|choose|select|pick|podaj|wpisz|wybierz)\b[^\n]*[:>›❯]\s*$/i];
/** The same with the cursor right behind it: `Your choice [1]:` (not `Fetching [3/5]:`), and any other text that ends like a prompt. */
const DEFAULT_END = /\S\s*[[(](?!\d+\s*(?:\/|%|of\b))[^[\]()]{1,120}[\])]\s*[:>›❯]\s*$/;
const PROMPT_END = /[^\s:>›❯]\s*[:：>›❯]\s*$/;
/** Ends of a line that a program at work leaves standing: a share, a size, a time, a bar, a spinner, the end of a sentence. */
const WORK_END = /(?:[=#-]>|\d\/\d+[\])]\s*:|[.…%)\]\\|/=#*+-]|[\u2500-\u25ff\u2800-\u28ff]|\d(?:\s?(?:[KMGT]?i?B(?:\/s)?|m?s|min))?)\s*$/i;
/** The marks lists of command line programs put before their rows; the first group marks the row the arrows are on. */
const CHOICE_ON = /^[\s│┃|]*[●◉❯›▸▶]\s*\S/;
const CHOICE_ROW = /^[\s│┃|]*(?:[●○◉◯❯›▸▶]\s*\S|\d{1,2}[.)]\s+\S)/;
const CHOICE_HINT = /arrow keys|↑.{0,3}↓|use arrows|\bto (?:select|navigate)\b/i;

/** How long the screen has to rest before a known question at the cursor counts: a progress line may look like one for a moment. */
export const ASK_REST_MS = 400;
/** The same for a known question with the cursor below it, for one that only looks like a question, and for any text at the cursor. */
export const ASK_SURE_MS = 3000;
export const ASK_SILENCE_MS = 8000;
export const ASK_IDLE_MS = 20_000;

/** The title over a list to choose from with the arrow keys near the end of the output; null without such a list. */
function choiceTitle(lines: readonly Line[]): string | null {
  const tail = lines.slice(-24);
  const on = tail.find((line) => CHOICE_ON.test(line.text) && !/^[\s│┃|]*[›❯]\s*$/.test(line.text));
  if (!on) return null;
  // "● Yes / ○ No" in one row, or a row of its own for each.
  const off = /[○◯]\s+\S/.test(on.text) || tail.some((line) => /^[\s│┃|]*[○◯]\s+\S/.test(line.text));
  // "❯ 1. Yes" and under or over it "  2. No".
  const numbered = tail.filter((line) => /^[\s│┃|]*(?:[●○◉◯❯›▸▶]\s*)?\d{1,2}[.)]\s+\S/.test(line.text)).length;
  if (!off && numbered < 2 && !tail.some((line) => CHOICE_HINT.test(line.text))) return null;
  return tail[tail.findIndex((line) => CHOICE_ROW.test(line.text)) - 1]?.text.trim() ?? '';
}

/** The title of an open field drawn as "◆  Title", rows of "│" and a bare "└": answered ones turn into "◇". */
function fieldTitle(lines: readonly Line[]): string | null {
  if (!/^\s*└\s*$/.test(lines[lines.length - 1].text)) return null;
  for (let i = lines.length - 2; i >= 0; i--) {
    const text = lines[i].text.trim();
    if (text.startsWith('◆')) return text;
    if (!/^[│┃|]/.test(text)) return null;
  }
  return null;
}

/** The questions of one command: the open one stays while its text stays, and one the cursor has left was answered. */
interface Asks { open: string | null; atCursor: Set<string> }
const newAsks = (): Asks => ({ open: null, atCursor: new Set() });

/** What the command waits for right now; `id` tells one question from the next one. `isCalm`: a silent command is nothing special. */
function askOf(screen: ScreenText, lines: readonly Line[], asks: Asks, isCalm = false): { kind: Ask; id: string } | null {
  const found = findAsk(screen, lines, asks, isCalm);
  asks.open = found?.id ?? null;
  return found;
}

function findAsk(screen: ScreenText, lines: readonly Line[], asks: Asks, isCalm: boolean): { kind: Ask; id: string } | null {
  const last = lines[lines.length - 1];
  if (!last) return null;
  const text = last.text.trim();
  // The row would change with the width of the terminal, the text and its count do not.
  const key = `${text}#${lines.filter((line) => line.text.trim() === text).length}`;
  const atCursor = screen.cursorRow >= last.from && screen.cursorRow <= last.to;
  if (atCursor) asks.atCursor.add(key);
  // Password fields do not echo: the line looks the same after the answer, only the cursor went on.
  const isAnswered = !atCursor && asks.atCursor.has(key);
  const quietMs = asks.open?.endsWith(`:${key}`) ? Infinity : screen.quietMs;
  const is = (kind: Ask, of = key) => ({ kind, id: `${kind}:${of}` });

  if (!isAnswered && quietMs >= (atCursor ? ASK_REST_MS : ASK_SURE_MS)) {
    if (PASSWORD.test(text)) return is('password');
    if (YES_NO.some((re) => re.test(text))) return is('question');
    if (KEY.test(text)) return is('key');
  }
  if (screen.quietMs >= ASK_REST_MS || asks.open?.startsWith('choice:')) {
    const title = choiceTitle(lines);
    if (title !== null) return is('choice', title);
  }
  const field = fieldTitle(lines);
  if (field !== null && (screen.quietMs >= ASK_SURE_MS || asks.open === `question:${field}`)) return is('question', field);
  if (quietMs < ASK_SILENCE_MS || isAnswered) return null;
  if (OPEN_END.some((re) => re.test(text))) return is('question');
  // The cursor stands right behind the text: the program did not end its line.
  const isAtEnd = atCursor && screen.cursorCol > 0 && screen.rows[screen.cursorRow].text.slice(screen.cursorCol).trim() === '';
  if (!isAtEnd) return null;
  if (DEFAULT_END.test(text)) return is('question');
  if (WORK_END.test(text)) return null;
  return PROMPT_END.test(text) || (!isCalm && quietMs >= ASK_IDLE_MS) ? is('maybe') : null;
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

/** Reads the terminal of one install, look by look: the step and the open question. The typed command and what the shell printed before it do not count. */
export function installReader(): (screen: ScreenText) => InstallScreen {
  const asks = newAsks();
  return (screen) => readInstall(screen, asks);
}

function readInstall(screen: ScreenText, asks: Asks): InstallScreen {
  const typed = rowOf(screen, TYPED_END);
  if (rowOf(screen, MARKER) > typed) return { step: 'check', ask: null };
  const lines = linesOf(screen, typed);
  let step: InstallScreen['step'] = null;
  if (typed >= 0) for (const { text } of lines) step = INSTALLS.test(text) ? 'install' : DOWNLOADS.test(text) ? 'download' : step;
  return { step, ask: askOf(screen, lines, asks) };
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

function findLink(lines: readonly string[]): string | null {
  let best: string | null = null;
  let bestScore = 0;
  lines.forEach((line, index) => {
    for (const [raw] of line.matchAll(LINK)) {
      const address = signInAddress(raw);
      if (!address || NO_SIGN_IN.test(address)) continue;
      const talk = SIGN_IN_TALK.test(lines.slice(Math.max(0, index - 2), index + 1).join(' ').replace(LINK, ' '));
      const score = (SIGN_IN_PART.test(address) ? 2 : 0) + (talk ? 1 : 0);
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
  /** The page to sign in on. */
  link: string | null;
  /** The code to type there. */
  code: string | null;
  /** The command has asked for the code the browser shows, now or before. */
  wantsCode: boolean;
  /** The command speaks of a code to type on the page, but none was recognised. */
  codeUnread: boolean;
  /** How often it asked for one: more than before the last answer means it did not take that one. */
  codePrompts: number;
  ask: { kind: Ask; id: string } | null;
}

/** Reads the terminal of one sign-in, look by look; it runs nothing but the command. */
export function signInReader(): (screen: ScreenText) => SignInScreen {
  const asks = newAsks();
  let hasAsked = false;
  let whole: string | null = null;
  return (screen) => {
    const lines = linesOf(screen);
    const texts = withWholeLinks(screen, lines);
    // An address the program broke at the old edge comes out cut once the terminal got another width.
    const found = findLink(texts);
    const link = found && whole?.startsWith(found) ? whole : found;
    whole = link ?? whole;
    const last = lines[lines.length - 1];
    const atPrompt = !!last && CODE_PROMPT.test(last.text) && /[:>›❯]\s*$/.test(last.text) && screen.cursorRow >= last.from && screen.cursorRow <= last.to;
    const wantsNow = atPrompt && screen.quietMs >= ASK_REST_MS;
    hasAsked ||= wantsNow;
    // Once it asked, a code on the screen is the one that was typed here.
    const code = hasAsked ? null : findCode(texts, link);
    return {
      link, code, wantsCode: hasAsked,
      codeUnread: !code && !hasAsked && !atPrompt && texts.some((text) => CODE_TO_TYPE.test(text)),
      codePrompts: texts.filter((text) => CODE_PROMPT.test(text)).length,
      ask: atPrompt ? null : askOf(screen, lines, asks, !!link || !!code || hasAsked),
    };
  };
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
