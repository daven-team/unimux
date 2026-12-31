// 1.3.0: a prompt of a routine or a wait that stayed in the queue of a cell over a restart goes out once the resumed CLI sits at
// its prompt. Driven by a real StatusTracker with what the CLIs send then: Claude Code only its SessionStart, Codex nothing.
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { asksOnScreen, codexShows, promptLine } from '../src/shared/promptLine';
import { StatusTracker } from '../src/shared/status';
import { loadInOrder } from './helpers/load';

let tracker: StatusTracker;
let codex = false;
let screen: string[] = [];
let typedAt = -Infinity;
let pasted: string[] = [];
let cursorCol = 2;
/** The cursor stands in the last row; Codex draws its hint dim. */
const shown = () => ({ rows: screen, cursorRow: screen.length - 1, cursorCol, hint: !!screen.at(-1)?.includes('Ask Codex') });
const reportPromptSent = vi.fn();
const statusListeners: Array<(cellId: string, status: string, prev: string) => void> = [];

vi.mock('../src/renderer/src/terminals/TerminalManager', () => {
  const known: Record<string, unknown> = {
    has: () => true, givenTurn: () => tracker.givenTurn, hooked: () => tracker.isHooked, typedAt: () => typedAt,
    onStatus: (l: (typeof statusListeners)[number]) => { statusListeners.push(l); return () => undefined; },
    promptLine: () => (codex || tracker.isUp ? promptLine(codex, shown()) : null),
    asks: () => asksOnScreen(codex, shown()), isSure: () => tracker.isSure,
    paste: (_cellId: string, text: string) => { pasted.push(text); },
  };
  return { terminals: new Proxy({}, { get: (_t, key) => known[key as string] ?? (() => undefined) }) };
});

vi.mock('../src/renderer/src/actions', () => ({ isStarted: () => true, onCellStart: () => () => undefined }));

let store: any;
let queue: any;

beforeAll(async () => {
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined, removeItem: () => undefined });
  vi.stubGlobal('navigator', { languages: ['en-US'], language: 'en-US' });
  vi.stubGlobal('window', {
    location: { search: '' },
    mc: { platform: 'linux', reportPromptSent, on: () => () => undefined, loadSnapshot: () => new Promise(() => undefined), applyStateEdit: (edit: { id: string }) => Promise.resolve({ revision: 0, editId: edit.id }) },
    addEventListener: () => undefined, removeEventListener: () => undefined, setTimeout, clearTimeout,
  });
  // Loaded through variables, so tsc does not follow the imports into the renderer.
  const paths = ['../src/renderer/src/store', '../src/renderer/src/promptQueue'];
  [store, queue] = await loadInOrder((p) => import(/* @vite-ignore */ p), paths);
  queue.initPromptQueue();
});

beforeEach(() => {
  vi.useFakeTimers();
  tracker = new StatusTracker();
  tracker.codexScreen = () => codexShows(shown());
  [screen, typedAt, pasted, cursorCol] = [[], -Infinity, [], 2];
  reportPromptSent.mockClear();
});
afterEach(() => {
  vi.advanceTimersByTime(30_000);
  queue.clearQueue('a');
  vi.useRealTimers();
});

const WAIT = { id: 'w', text: 'wait "ci" woke up', auto: true, keep: true };
function open(profileId: string, item: object = WAIT): void {
  codex = profileId === 'codex';
  tracker.setCodex(codex);
  const cell = { id: 'a', profileId, promptQueue: { items: [item] } };
  const project = { id: 'p1', name: 'P', path: '/x', activeTabId: 't1', archive: [], tabs: [{ id: 't1', name: 'Main', layout: { cols: 1, rows: 1 }, cells: [cell] }] };
  store.useStore.setState({ s: { ...store.getS(), projects: [project], activeProjectId: 'p1' } });
}
const left = () => store.getS().projects[0].tabs[0].cells[0].promptQueue?.items.length ?? 0;

it('sends it to Claude Code after its SessionStart, once its prompt line shows', () => {
  open('claude');
  screen = ['❯ '];
  vi.advanceTimersByTime(10_000);
  expect(pasted).toEqual([]);

  tracker.hook('session', performance.now(), { source: 'resume' });
  expect(tracker.isHooked).toBe(false);
  screen = ['❯ 1. Resume from summary', '  2. Resume full session as-is', '', '  Esc to cancel'];
  vi.advanceTimersByTime(10_000);
  expect(pasted).toEqual([]);

  screen = ['❯ Try "fix the tests"'];
  vi.advanceTimersByTime(1500);
  expect(queue.useQueueRuntime.getState().countdown).toEqual({});
  vi.advanceTimersByTime(3000);
  expect([pasted, left()]).toEqual([[WAIT.text], 0]);
});

it('sends it to Codex, which reports nothing, once its prompt line shows', () => {
  open('codex');
  screen = ['› 1. Trust and continue'];
  vi.advanceTimersByTime(60_000);
  expect(pasted).toEqual([]);
  // The user answered the question a moment ago: the prompt line is empty all the same.
  typedAt = performance.now();
  screen = ['› Ask Codex to do anything'];
  vi.advanceTimersByTime(5000);
  expect([pasted, left()]).toEqual([[WAIT.text], 0]);
  expect(reportPromptSent.mock.calls).toEqual([['a', 'w']]);
});

it('looks again right before it sends', () => {
  open('codex');
  screen = ['› Ask Codex to do anything'];
  vi.advanceTimersByTime(2600);
  expect(queue.useQueueRuntime.getState().countdown).toHaveProperty('a');
  screen = ['› 1. Update now'];
  vi.advanceTimersByTime(20_000);
  expect([pasted, left()]).toEqual([[], 1]);
  // A prompt that the user removes was not sent.
  queue.removeQueuedPrompt('a', 'w');
  expect([left(), reportPromptSent.mock.calls]).toEqual([0, []]);
});

it('leaves a cell with a draft and a prompt of the user alone', () => {
  open('claude');
  tracker.hook('session', performance.now(), { source: 'resume' });
  screen = ['❯ fix the'];
  typedAt = Infinity;
  vi.advanceTimersByTime(20_000);
  expect(pasted).toEqual([]);

  typedAt = -Infinity;
  open('claude', { id: 'u', text: 'my own' });
  vi.advanceTimersByTime(20_000);
  expect(pasted).toEqual([]);
});

it('leaves a Codex with a draft alone, also when nobody knows that the user typed it', () => {
  open('codex');
  screen = ['› fix the te'];
  cursorCol = 12;
  vi.advanceTimersByTime(20_000);
  // Home: the cursor stands where it does in an empty line.
  [cursorCol, typedAt] = [2, Infinity];
  vi.advanceTimersByTime(20_000);
  expect([pasted, left()]).toEqual([[], 1]);
});

it('waits for the end of a Codex turn that a new window does not know of', () => {
  open('codex');
  screen = ['• Working (12s • esc to interrupt)', '', '› Ask Codex to do anything'];
  for (let i = 0; i < 40; i++) { tracker.output(performance.now()); vi.advanceTimersByTime(500); }
  expect([tracker.status, pasted]).toEqual(['idle', []]);
  screen = ['› Ask Codex to do anything'];
  vi.advanceTimersByTime(5000);
  expect(pasted).toEqual([WAIT.text]);
});

it('waits for the end of the turn that Codex was started with', () => {
  open('codex');
  tracker.promptGiven();
  tracker.output(performance.now());
  screen = ['› Ask Codex to do anything'];
  vi.advanceTimersByTime(20_000);
  expect(pasted).toEqual([]);
  tracker.hook('stop', performance.now(), { codex: true, turnId: 't1' });
  vi.advanceTimersByTime(2000);
  tracker.tick(performance.now());
  expect([tracker.status, tracker.givenTurn]).toEqual(['waiting', false]);
  store.setUi({ statuses: { a: 'waiting' } });
  vi.advanceTimersByTime(5000);
  expect(pasted).toEqual([WAIT.text]);
  store.setUi({ statuses: {} });
});

it('sends it to a resumed Claude Code whose terminal another window takes over', () => {
  open('claude');
  screen = ['❯ '];
  tracker.takeOver({ up: true }, performance.now());
  vi.advanceTimersByTime(5000);
  expect(pasted).toEqual([WAIT.text]);
});

it('goes on after a restart of the CLI only with prompts of unimux', () => {
  const pausedAt = () => store.getS().projects[0].tabs[0].cells[0].promptQueue?.paused;
  for (const [item, then] of [[WAIT, undefined], [{ id: 'u', text: 'my own' }, 'exited']] as const) {
    open('claude', item);
    queue.pauseCellQueue('a', 'exited');
    queue.goOnCellQueue('a');
    expect(pausedAt()).toBe(then);
  }
  queue.pauseCellQueue('a', 'user');
  queue.goOnCellQueue('a');
  expect(pausedAt()).toBe('user');
});
