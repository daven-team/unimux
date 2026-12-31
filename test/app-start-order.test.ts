// @vitest-environment jsdom
// The start of the main window (App.tsx `boot`): what the user sees first waits for nothing that may be slow. A project folder
// on a drive that is away answers after seconds; the listeners and the end of the boot do not wait for it, only
// the loader of the other grids does.
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount, type Mounted } from './helpers/dom';

const seen = vi.hoisted(() => ({ calls: [] as string[], focused: [] as string[], takesKeys: null as (() => void) | null }));
vi.mock('../src/renderer/src/features', () => ({ featureOn: () => true, useFeature: () => true, featureFlags: () => ({}), useFeatureFlags: () => ({}), loadFeatures: async () => undefined }));
vi.mock('../src/renderer/src/terminals/TerminalManager', () => ({
  terminals: new Proxy({}, {
    get: (_t, key) => (key === 'focus' ? (id: string, onKeyboard?: () => void) => { seen.focused.push(id); onKeyboard?.(); }
      : key === 'whenTakesKeys' ? (id: string, run: () => void) => { seen.calls.push(`waits for ${id}`); seen.takesKeys = run; }
        : () => () => () => undefined),
  }), statusLog: { size: 0 },
}));
vi.mock('../src/renderer/src/backgroundLoader', () => ({ initBackgroundLoader: () => { seen.calls.push('loader'); } }));
// What the window draws is not the point here.
for (const part of ['Sidebar', 'StatusBar', 'GridView', 'Modals', 'CommandPalette', 'TabSwitcher', 'FileDropZone', 'McpAppDialog']) {
  vi.doMock(`../src/renderer/src/components/${part}`, () => ({ [part]: () => null }));
}
vi.mock('../src/renderer/src/components/news/newsSeen', () => ({ showNewsOnce: () => { seen.calls.push('news'); } }));
vi.mock('../src/renderer/src/components/TitleBar', () => ({ TitleBar: () => null, WorkspaceTabs: () => null }));
vi.mock('../src/renderer/src/shell/RightPanel', () => ({ RightPanel: () => null }));
vi.mock('../src/renderer/src/shell/ToolStrip', () => ({ ToolStrip: () => null }));
vi.mock('../src/renderer/src/settings/SettingsScreen', () => ({ SettingsScreen: () => null }));
vi.mock('../src/renderer/src/shell/AgentWorkspace', () => ({ AgentWorkspace: () => null }));
vi.mock('../src/renderer/src/shell/warmParts', () => ({ warmParts: () => undefined, warmAgentMode: () => undefined }));

const layout = { cols: 2, rows: 1, areas: [{ col: 0, row: 0, colSpan: 1, rowSpan: 1 }, { col: 1, row: 0, colSpan: 1, rowSpan: 1 }] };
const project = (id: string) => ({
  id, name: id, path: `C:/${id}`, color: '#888', archive: [], activeTabId: `${id}-t`,
  tabs: [{ id: `${id}-t`, name: 'Grid', layout, cells: [{ id: `${id}-1`, profileId: 'shell' }, { id: `${id}-2`, profileId: 'shell' }] }],
});
type Answer = (value: unknown) => void;
let folders: Map<string, Answer>;
let ssh: Answer | null;
let settings: object;
let isAppStart = true;
/** What the first cell has besides. */
let first: object = {};
let mounted: Mounted | null = null;
let store: any;

beforeEach(() => {
  vi.resetModules();
  seen.calls.length = 0;
  seen.focused.length = 0;
  seen.takesKeys = null;
  folders = new Map();
  ssh = null;
  settings = {};
  isAppStart = true;
  first = {};
});
afterEach(async () => { await mounted?.unmount(); mounted = null; document.body.innerHTML = ''; });
beforeAll(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }));
});

/** Everything of `window.mc` answers with nothing, except what the start reads. */
const bridge = (known: Record<string, unknown>): unknown => new Proxy(known, { get: (t, key) => (key in t ? t[key as string] : async () => undefined) });
const load = (path: string) => import(/* @vite-ignore */ `../src/renderer/src/${path}`);
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 80)); });

async function start(): Promise<void> {
  const { defaultState } = await import('../src/shared/state');
  const base = defaultState();
  const near = project('near');
  Object.assign(near.tabs[0].cells[0], first);
  const state = { ...base, projects: [near, project('away')], activeProjectId: 'near', settings: { ...base.settings, language: 'pl', shell: 'cmd', appMode: 'cli', ...settings } };
  vi.stubGlobal('mc', bridge({
    platform: 'win32', windowsBuild: 26000,
    on: (event: string) => { seen.calls.push(`on ${event}`); return () => undefined; },
    startupMark: (name: string) => { seen.calls.push(name); },
    loadSnapshot: async () => ({ state, revision: 0 }), aliveCells: async () => [], cliStatus: async () => ({}), claimAppStart: async () => isAppStart,
    getMcpInfo: async () => ({}), applyStateEdit: () => new Promise(() => undefined),
    pathExists: (path: string) => new Promise((answer) => { seen.calls.push(`folder ${path}`); folders.set(path, answer); }),
    windowControls: bridge({ isShown: async () => true }),
    ssh: bridge({ vaultInfo: () => { seen.calls.push('ssh'); return new Promise((answer) => { ssh = answer; }); }, sessions: async () => ({ sessions: [], prompts: [] }) }),
    sftp: bridge({ sessions: async () => { seen.calls.push('sftp'); return { sessions: [], prompts: [] }; }, viewClosed: () => undefined, viewOpened: () => undefined }),
    detach: bridge({ waits: async () => [] }), chat: bridge({ limits: async () => ({}) }), takeOpenFiles: async () => [], listSessions: async () => [],
  }));
  store = await load('store');
  const { App } = await load('App');
  mounted = await mount((await import('react')).createElement(App));
  await settle();
}
const vault = { storage: 'dpapi', keys: [], savedPasswords: [], savedIdentityPasswords: [] };

describe('the start of the main window', () => {
  it('shows what is new once, after the app is drawn', async () => {
    await start();
    await vi.waitFor(() => expect(seen.calls).toContain('news'));
    expect(seen.calls.filter((call) => call === 'news' || call === 'app-drawn')).toEqual(['app-drawn', 'news']);
  }, 60000);

  it('says of both sides whether they stand open beside the work', async () => {
    await start();
    const right = await load('shell/rightPanelStore');
    const body = document.querySelector<HTMLElement>('.app-body')!;
    const sides = async (available: number, isRight: boolean, sidebarCollapsed = false) => {
      await act(async () => {
        store.update((s: any) => ({ ...s, sidebarCollapsed }));
        right.useRightPanel.setState({ available, hidden: null, last: 'right', tab: isRight ? 'git' : null });
      });
      return [body.dataset.left, body.dataset.right, right.frameNow().over];
    };
    expect(await sides(1600, false)).toEqual(['open', 'shut', false]);
    expect(await sides(1600, true)).toEqual(['open', 'open', false]);
    expect(await sides(1600, true, true)).toEqual(['shut', 'open', false]);
    // Without room beside the work it lies over it.
    expect(await sides(600, true)).toEqual(['shut', 'shut', true]);
  }, 60000);

  it('gives the keyboard to the first cell once its program takes it, whatever else has not answered', async () => {
    await start();
    expect(store.useStore.getState().ready).toBe(true);
    expect(store.getUi().focusedCellId).toBe('near-1');
    expect(seen.calls).toContain('waits for near-1');
    expect([seen.focused, seen.calls.includes('keyboard-ready')], 'its program is not there: the keys would be lost').toEqual([[], false]);
    seen.takesKeys!();
    expect(seen.calls).not.toContain('renderer-boot');
    expect(seen.focused).toEqual(['near-1']);
    expect(seen.calls.filter((call) => call === 'keyboard-ready')).toHaveLength(1);
  }, 60000);

  it('gives no keyboard in the middle of a sentence: the cell would get its end and the Enter', async () => {
    await start();
    const press = () => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }));
    press();
    seen.takesKeys!();
    await new Promise((r) => setTimeout(r, 400));
    press();
    await new Promise((r) => setTimeout(r, 400));
    expect(seen.focused).toEqual([]);
    await vi.waitFor(() => expect(seen.focused).toEqual(['near-1']), { timeout: 3000 });
  }, 60000);

  it('gives it to nobody when the user went elsewhere before the program was there', async () => {
    await start();
    store.setUi({ focusedCellId: 'near-2' });
    seen.takesKeys!();
    expect(seen.focused).toEqual([]);
  }, 60000);

  it('waits for no cell of a server: it may ask for a password first', async () => {
    first = { ssh: { hostId: 'h' } };
    await start();
    expect([store.getUi().focusedCellId, seen.takesKeys]).toEqual(['near-1', null]);
  }, 60000);

  it('asks the servers, the files of servers and the folders side by side', async () => {
    await start();
    expect(seen.calls).toEqual(expect.arrayContaining(['ssh', 'sftp', 'folder C:/near', 'folder C:/away']));
  }, 60000);

  it('goes on while a folder does not answer, and only the loader of the other grids waits for it', async () => {
    await start();
    ssh!(vault);
    folders.get('C:/near')!(true);
    await settle();
    expect(seen.calls).toEqual(expect.arrayContaining(['on cell:spawnError', 'on cell:session', 'on notify:answer', 'renderer-boot']));
    expect(seen.calls).not.toContain('loader');
    // The user goes to another cell meanwhile: the late answer does not take them back.
    store.setUi({ focusedCellId: 'near-2' });
    folders.get('C:/away')!(false);
    await settle();
    expect(store.getUi()).toMatchObject({ missingPaths: { away: true }, focusedCellId: 'near-2' });
    expect(seen.calls.filter((call) => call === 'loader')).toHaveLength(1);
  }, 60000);

  it('does not mark a project that got another folder while the old one was being checked', async () => {
    await start();
    store.useStore.setState((st: any) => ({ s: { ...st.s, projects: st.s.projects.map((p: any) => (p.id === 'away' ? { ...p, path: 'C:/here' } : p)) } }));
    folders.get('C:/near')!(true);
    folders.get('C:/away')!(false);
    await settle();
    expect(store.getUi().missingPaths).toEqual({});
  }, 60000);

  it('takes no keyboard when the page is only loaded again: who types in another cell would go on in the first one', async () => {
    isAppStart = false;
    await start();
    expect([store.getUi().focusedCellId, seen.takesKeys]).toEqual(['near-1', null]);
  }, 60000);

  it('leaves the keyboard alone in Agent mode and where something has it already', async () => {
    settings = { appMode: 'agent', agentModeIntroDismissed: true };
    await start();
    expect([store.getUi().focusedCellId, seen.takesKeys]).toEqual(['near-1', null]);
    // Much later a click leads to a cell: that is not the start, and startup.log must not say so.
    (await load('actions')).focusCell('near-2');
    await settle();
    expect(seen.focused).toEqual(['near-2']);
    expect(seen.calls).not.toContain('keyboard-ready');
    seen.focused.length = 0;
    await mounted!.unmount();
    vi.resetModules();
    settings = {};
    const field = document.body.appendChild(document.createElement('input'));
    field.focus();
    await start();
    expect([store.getUi().focusedCellId, seen.takesKeys, document.activeElement === field]).toEqual(['near-1', null, true]);
  }, 60000);
});
