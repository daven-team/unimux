// 1.3.0: a prompt of a routine or a wait that stayed in the queue of a cell over a restart goes out when the first hook shows
// that the CLI is up. That hook changes neither the status nor anything else in the store.
import { beforeAll, expect, it, vi } from 'vitest';

let hooked = false;
const hookedListeners: Array<(cellId: string) => void> = [];
vi.mock('../src/renderer/src/terminals/TerminalManager', () => {
  const known: Record<string, unknown> = {
    has: () => true, hooked: () => hooked, typedAt: () => -Infinity, onStatus: () => () => undefined,
    onHooked: (l: (cellId: string) => void) => { hookedListeners.push(l); return () => undefined; },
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
    mc: { platform: 'linux', on: () => () => undefined, loadSnapshot: () => new Promise(() => undefined), applyStateEdit: (edit: { id: string }) => Promise.resolve({ revision: 0, editId: edit.id }) },
    addEventListener: () => undefined, removeEventListener: () => undefined, setTimeout, clearTimeout,
  });
  // Loaded through variables, so tsc does not follow the imports into the renderer.
  const paths = ['../src/renderer/src/store', '../src/renderer/src/promptQueue'];
  [store, queue] = await Promise.all(paths.map((p) => import(/* @vite-ignore */ p)));
});

it('sends what a restart kept once the CLI is up', () => {
  vi.useFakeTimers();
  const s = store.getS();
  const cell = { id: 'a', profileId: 'claude', promptQueue: { items: [{ id: 'w', text: 'wait "ci" woke up', auto: true, keep: true }] } };
  const project = { id: 'p1', name: 'P', path: '/x', activeTabId: 't1', archive: [], tabs: [{ id: 't1', name: 'Main', layout: { cols: 1, rows: 1 }, cells: [cell] }] };
  store.useStore.setState({ s: { ...s, projects: [project], activeProjectId: 'p1' } });
  queue.initPromptQueue();
  const left = () => store.getS().projects[0].tabs[0].cells[0].promptQueue?.items.length ?? 0;
  vi.advanceTimersByTime(5000);
  expect(left()).toBe(1);

  hooked = true;
  hookedListeners.forEach((l) => l('a'));
  expect(queue.useQueueRuntime.getState().countdown).toHaveProperty('a');
  vi.advanceTimersByTime(5000);
  expect(left()).toBe(0);
  vi.useRealTimers();
});
