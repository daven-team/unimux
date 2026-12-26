/**
 * The states of agents, chats, cells and runs: one word and one mark for each. A surface maps what it shows to an `AppState`
 * (`waitState` for cells, `statusState` for chats), takes the mark from `markOf` and the word from `wordOf`, and draws the mark
 * from `MARK_PARTS`. No React and no styles, so the pages on the desktop use the same outlines.
 */
import type { MessageKey, MessageParams } from './i18n';

export const APP_STATES = ['working', 'question', 'permission', 'missed', 'done', 'failed', 'limit', 'cutOff', 'rest'] as const;
/** `missed`: nobody answered in time. `done`: finished and not read. `cutOff`: it waits for "Kontynuuj". `rest`: read, nothing to say. */
export type AppState = (typeof APP_STATES)[number];

/** Where it shows: a chat has the number of its unread answers, a cell a check; on the desktop nothing turns. */
export type MarkPlace = 'chat' | 'cell' | 'desk';

export type MarkKind = 'working' | 'pulse' | 'ask' | 'done' | 'error' | 'limit';

const MARKS: Readonly<Record<AppState, MarkKind | null>> = {
  working: 'working', question: 'ask', permission: 'ask', missed: 'ask', done: 'done', failed: 'error', limit: 'limit', cutOff: 'ask', rest: null,
};

/** The mark of a state, `count` for a number in neutral grey, or null for none. */
export function markOf(state: AppState, place: 'cell'): MarkKind | null;
export function markOf(state: AppState, place: MarkPlace): MarkKind | 'count' | null;
export function markOf(state: AppState, place: MarkPlace): MarkKind | 'count' | null {
  if (state === 'done' && place !== 'cell') return 'count';
  if (state === 'working' && place === 'desk') return 'pulse';
  return MARKS[state];
}

const COMMAND_TOOLS = ['Bash', 'PowerShell', 'shell', 'local_shell', 'exec_command'];
const EDIT_TOOLS = ['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'apply_patch'];
const WEB_TOOLS = ['WebFetch', 'WebSearch'];

/** What an agent asks for in people's words: a cell knows only the name of the tool, a chat the request itself. */
function askWord(what: string): { key: MessageKey; params?: MessageParams } {
  if (COMMAND_TOOLS.includes(what)) return { key: 'Czeka na zgodę: polecenie' };
  if (EDIT_TOOLS.includes(what)) return { key: 'Czeka na zgodę: zmiana pliku' };
  if (WEB_TOOLS.includes(what)) return { key: 'Czeka na zgodę: internet' };
  if (what === 'Read') return { key: 'Czeka na zgodę: odczyt pliku' };
  if (what === 'ExitPlanMode') return { key: 'Czeka na zgodę: plan' };
  // `mcp__github__create_issue`: the last part says what it does.
  return { key: 'Czeka na zgodę: {what}', params: { what: what.replace(/^mcp__.+?__/, '').replace(/_/g, (sign) => (what.startsWith('mcp__') ? ' ' : sign)) } };
}

/** The word of a state; `what` is the request that waits, `time` when a limit ends. Null when there is nothing to say. */
export function wordOf(state: AppState, { what, time }: { what?: string; time?: string } = {}): { key: MessageKey; params?: MessageParams } | null {
  switch (state) {
    case 'working': return { key: 'Pracuje' };
    case 'question': return { key: 'Ma pytanie' };
    case 'permission': return what ? askWord(what) : { key: 'Czeka na zgodę' };
    case 'missed': return what ? { key: 'Nie doczekał się zgody: {what}', params: { what } } : { key: 'Przerwane' };
    case 'done': return { key: 'Gotowe' };
    case 'failed': return { key: 'Błąd' };
    case 'limit': return time ? { key: 'Limit do {time}', params: { time } } : { key: 'Osiągnięto limit użycia' };
    case 'cutOff': return { key: 'Przerwane' };
    case 'rest': return null;
  }
}

/** The box a mark is drawn in. */
export const MARK_BOX = 12;

/** `ink` parts lie on the disc in the colour of the text on an accent; the others have the colour of the mark. */
export interface MarkPart {
  d: string;
  /** The width of a line; without one the outline is filled. */
  line?: number;
  ink?: true;
  /** The faint ring under the arc of work. */
  isFaint?: true;
}

const circle = (r: number): string => `M${6 - r} 6a${r} ${r} 0 1 1 ${2 * r} 0a${r} ${r} 0 1 1 ${-2 * r} 0Z`;
const DISC: MarkPart = { d: circle(5.6) };

export const MARK_PARTS: Readonly<Record<MarkKind, readonly MarkPart[]>> = {
  working: [{ d: circle(4.8), line: 1.3, isFaint: true }, { d: 'M6 1.2a4.8 4.8 0 0 1 4.8 4.8', line: 1.3 }],
  pulse: [{ d: circle(3) }],
  ask: [DISC, { d: 'M6 3.3V6.6M6 8.75V8.8', line: 1.6, ink: true }],
  done: [DISC, { d: 'M3.6 6.2L5.2 7.8L8.4 4.4', line: 1.5, ink: true }],
  error: [DISC, { d: 'M4.2 4.2L7.8 7.8M7.8 4.2L4.2 7.8', line: 1.5, ink: true }],
  limit: [DISC, { d: 'M6 3.2V6.2L8 7.3', line: 1.4, ink: true }],
};

/** The token a mark takes its colour from. */
export const MARK_COLORS: Readonly<Record<MarkKind, `--${string}`>> = {
  working: '--text-secondary', pulse: '--text-secondary', ask: '--status-waiting', done: '--status-ok', error: '--status-danger', limit: '--text-secondary',
};
