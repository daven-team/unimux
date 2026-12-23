// 1.3.0: a prompt of a routine or a wait that stayed in the queue of a cell over a restart goes out once the resumed CLI sits at
// its prompt. Driven by a real StatusTracker with what the CLIs send then: Claude Code only its SessionStart, Codex nothing.
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { promptLine } from '../src/shared/promptLine';
import { StatusTracker } from '../src/shared/status';

let tracker: StatusTracker;
let codex = false;
let screen: string[] = [];
let typedAt = -Infinity;
let pasted: string[] = [];
const reportPromptSent = vi.fn();
const statusListeners: Array<(cellId: string, status: string, prev: string) => void> = [];

vi.mock('../src/renderer/src/terminals/TerminalManager', () => {
  const known: Record<string, unknown> = {
    has: () => true, hooked: () => tracker.isHooked, typedAt: () => typedAt,
    onStatus: (l: (typeof statusListeners)[number]) => { statusListeners.push(l); return () => undefined; },
    promptLine: () => (codex || tracker.isUp ? promptLine(codex, { rows: screen, cursorRow: screen.length - 1, cursorCol: 2 }) : null),
    paste: (_cellId: string, text: string) => { pasted.push(text); },
  };
  return { terminals: new Proxy({}, { get: (_t, key) => known[key as string] ?? (() => undefined) }) };
});

vi.mock('../src/renderer/src/actions', () => ({ isStarted: () => true }));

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
  [store, queue] = await Promise.all(paths.map((p) => import(/* @vite-ignore */ p)));
  queue.initPromptQueue();
});

beforeEach(() => {
  vi.useFakeTimers();
  tracker = new StatusTracker();
  [screen, typedAt, pasted] = [[], -Infinity, []];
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
