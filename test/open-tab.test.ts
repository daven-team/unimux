// @vitest-environment jsdom
// `openTab` over the real store: a cell that was to have its own copy of the files never starts in the folder of the project.
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { layoutForCount } from '../src/shared/layout';
import { defaultState } from '../src/shared/state';

vi.mock('../src/renderer/src/terminals/TerminalManager', () => ({ terminals: new Proxy({}, { get: () => () => undefined }), statusLog: { size: 0 } }));

const createWorktree = vi.fn();
const removeWorktree = vi.fn(async () => ({ ok: true }));
const automation = vi.fn(async (_operation: string, _args: any) => ({ gridId: 'none', cellIds: [] }));
let store: any; let actions: any; let toastRows: any;

beforeAll(async () => {
  const mc: Record<string, unknown> = { platform: 'win32', on: () => () => undefined, applyStateEdit: () => new Promise(() => undefined), createWorktree, removeWorktree, automation };
  vi.stubGlobal('mc', new Proxy(mc, { get: (t, key) => (key in t ? t[key as string] : async () => undefined) }));
  // A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
  const load = (path: string) => import(/* @vite-ignore */ `../src/renderer/src/${path}`);
  store = await load('store');
  actions = await load('actions');
  ({ toastRows } = await load('ui/Toast'));
}, 60000);

const profiles = [{ id: 'claude', name: 'Claude', cli: 'claude', args: '', color: '#d97757' }, { id: 'shell', name: 'Terminal', cli: 'shell', args: '', color: '#888888' }];
beforeEach(() => {
  for (const fn of [createWorktree, removeWorktree, automation]) fn.mockClear();
  const s = defaultState('win32');
  store.useStore.setState({ s: { ...s, settings: { ...s.settings, language: 'pl' }, profiles, activeProjectId: 'p', projects: [{ id: 'p', name: 'P', path: 'C:\\p', color: '#888888', tabs: [], activeTabId: null, archive: [] }] } });
});
const grids = () => store.getS().projects[0].tabs;
const own = { profileId: 'claude', agentRef: 'unimux:rev', worktree: true, prompt: 'Refactor all' };

describe('a new grid', () => {
  it('opens nothing when a copy cannot be made, takes back those that were and says why', async () => {
    const copy = { path: 'C:\\p-wt-grid-1', branch: 'mc/grid-1' };
    createWorktree.mockResolvedValueOnce(copy).mockRejectedValueOnce(new Error('disk full'));
    expect(await actions.openTab('p', layoutForCount(3), [own, own, own])).toEqual([]);
    expect([grids(), createWorktree.mock.calls.length, removeWorktree.mock.calls]).toEqual([[], 2, [['C:\\p', copy, true]]]);
    expect(toastRows().map((t: any) => t.text)).toEqual(['Nie udało się utworzyć siatki: disk full']);
  });

  it('starts each agent in its copy', async () => {
    createWorktree.mockResolvedValueOnce({ path: 'C:\\p-wt-grid-1', branch: 'mc/grid-1' });
    await actions.openTab('p', layoutForCount(1), [own]);
    expect([grids()[0].cells[0].worktree.path, removeWorktree.mock.calls]).toEqual(['C:\\p-wt-grid-1', []]);
  });

  it('gives a shell no task, on either way', async () => {
    const shell = { profileId: 'shell', worktree: false, prompt: 'Fix the tests', role: 'worker' };
    await actions.openTab('p', layoutForCount(2), [shell, { ...own, worktree: false }]);
    expect(grids()[0].cells.map((c: any) => [c.startupPrompt, c.role])).toEqual([[undefined, undefined], ['Refactor all', undefined]]);
    await actions.openTab('p', layoutForCount(1), [shell]);
    expect(automation.mock.calls[0][1].cells[0]).toMatchObject({ prompt: undefined, role: undefined });
  });

  it('a cell with a copy of its own is not added without it', async () => {
    await actions.openTab('p', layoutForCount(1), [{ ...own, worktree: false }]);
    createWorktree.mockRejectedValueOnce(new Error('locked'));
    await actions.addAgent('claude', true);
    expect(grids()[0].cells.length).toBe(1);
  });
});
