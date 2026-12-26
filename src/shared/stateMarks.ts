/**
 * The states of agents, chats, cells and runs: one word and one mark for each. A surface maps what it shows to an `AppState`
 * (`waitState` for cells, `statusState` for chats), takes the mark from `markOf` and the word from `wordOf`, and draws the mark
 * from `MARK_PARTS`. No React and no styles, so the pages on the desktop use the same outlines.
 */
import type { AppText, MessageKey } from './i18n';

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

const TOOLS_BY_WORD: readonly (readonly [MessageKey, readonly string[]])[] = [
  ['polecenie', ['Bash', 'BashOutput', 'KillShell', 'PowerShell', 'shell', 'local_shell', 'exec_command']],
  ['zmiana pliku', ['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'apply_patch']],
  ['odczyt pliku', ['Read', 'NotebookRead', 'Glob', 'Grep', 'LS']],
  ['internet', ['WebFetch', 'WebSearch']],
  ['plan działania', ['ExitPlanMode']],
  ['umiejętność', ['Skill']],
  ['inny agent', ['Task', 'Agent']],
];
const TOOL_WORDS = new Map(TOOLS_BY_WORD.flatMap(([key, tools]) => tools.map((tool) => [tool, key] as const)));

const serverText = (server: string): AppText => (server === 'unimux' ? { key: 'działanie w unimux' } : { key: 'narzędzie {name}', params: { name: server } });

/** The tool of a terminal agent in people's words, from its name as `shortToolName` gives it (`Bash`, `github/create_issue`); null for one without words. */
export function toolText(tool: string): AppText | null {
  const key = TOOL_WORDS.get(tool);
  if (key) return { key };
  const server = /^([^/]+)\/./.exec(tool)?.[1];
  return server === undefined ? null : serverText(server);
}

/** What a chat asks for: its command, file or plan as it is, a tool alone (`WebFetch`, `github: create_issue`, see approval.rs) in people's words. */
function requestText(what: string): string | AppText {
  const key = TOOL_WORDS.get(what);
  if (key) return { key };
  const server = /^([\w.-]+): [\w.-]+$/.exec(what)?.[1];
  return server === undefined ? what : serverText(server);
}

/** What an agent asks for: `tool` is all a terminal cell knows, `what` is the request of a chat. */
export interface Asked { tool?: string; what?: string }

const askedText = ({ tool, what }: Asked): string | AppText | null => (what ? requestText(what) : tool ? toolText(tool) : null);

/** The word of a state, with the request that waits; `time`: when a limit ends. Null when there is nothing to say. */
export function wordOf(state: AppState, { time, ...asked }: Asked & { time?: string } = {}): AppText | null {
  const what = askedText(asked);
  switch (state) {
    case 'working': return { key: 'Pracuje' };
    case 'question': return { key: 'Ma pytanie' };
    case 'permission': return what ? { key: 'Czeka na zgodę: {what}', params: { what } } : { key: 'Czeka na zgodę' };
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
