// 1.3.0 (plan 03 SH-1.2, review finding): a cell shows only in CLI mode, so every route that brings one to the front through
// focusCell (a notification click, Waiting, the Monitor and AI team panels, a palette hit, a new grid) leaves Agent mode, as
// selectTab does. Before the fix the grid stayed hidden behind the Agent workspace and the focus went into a hidden xterm.
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadInOrder } from './helpers/load';

// The terminals need a DOM; nothing here draws one.
const focused: string[] = [];
vi.mock('../src/renderer/src/terminals/TerminalManager', () => ({
  terminals: new Proxy({}, { get: (_t, key) => (key === 'focus' ? (id: string) => { focused.push(id); } : () => ({ cols: 80, rows: 24 })) }),
}));
// Agent mode is behind a feature switch; on for this run.
vi.mock('../src/renderer/src/features', () => ({ featureOn: () => true, useFeature: () => true, featureFlags: () => ({}), useFeatureFlags: () => ({}), loadFeatures: async () => undefined }));

let store: any;
let actions: any;
let modes: any;

beforeAll(async () => {
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined, removeItem: () => undefined });
  vi.stubGlobal('navigator', { languages: ['en-US'], language: 'en-US' });
  vi.stubGlobal('requestAnimationFrame', (cb: () => void) => { cb(); return 0; });
  vi.stubGlobal('window', {
    location: { search: '' },
    mc: {
      platform: 'linux', on: () => () => undefined, loadSnapshot: () => new Promise(() => undefined),
      applyStateEdit: (edit: { id: string }) => Promise.resolve({ revision: 0, editId: edit.id }),
      detach: { focus: () => undefined },
    },
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    setTimeout, clearTimeout,
  });
  // The renderer is not part of the node tsconfig: loaded through variables, so tsc does not follow the imports.
  const paths = ['../src/renderer/src/store', '../src/renderer/src/actions', '../src/renderer/src/shell/appModeActions'];
  [store, actions, modes] = await loadInOrder((p) => import(/* @vite-ignore */ p), paths);
});

beforeEach(() => {
  focused.length = 0;
  const s = store.getS();
  const project = {
    id: 'p1', name: 'Project X', path: '/x', activeTabId: 't1', archive: [],
    tabs: [
      { id: 't1', name: 'Main', layout: { cols: 1, rows: 1 }, cells: [{ id: 'a', profileId: 'claude' }] },
      { id: 't2', name: 'Other', layout: { cols: 1, rows: 1 }, cells: [{ id: 'b', profileId: 'claude' }] },
    ],
  };
  store.useStore.setState({ s: { ...s, projects: [project], activeProjectId: 'p1', settings: { ...s.settings, appMode: 'agent' } } });
  store.setUi({ focusedCellId: null, settingsActive: false });
});

describe('focusCell and the app mode', () => {
  it('leaves Agent mode, so the cell it brings to the front is visible', () => {
    expect(modes.getAppMode()).toBe('agent');
    actions.focusCell('b');
    expect(modes.getAppMode()).toBe('cli');
    expect(store.getS().projects[0].activeTabId).toBe('t2');
    expect(store.getUi().focusedCellId).toBe('b');
    expect(focused).toEqual(['b']);
  });

  it('keeps Agent mode for a cell that is gone', () => {
    actions.focusCell('missing');
    expect(modes.getAppMode()).toBe('agent');
  });

  it('shows the active cell a conversation was resumed in', () => {
    store.setUi({ focusedCellId: 'a', railView: 'dashboard' });
    actions.resumeSession({ cli: 'claude', id: 's1', title: 'Old talk' }, 'cell');
    expect(store.getS().projects[0].tabs[0].cells[0].session).toMatchObject({ cli: 'claude', id: 's1' });
    expect(modes.getAppMode()).toBe('cli');
    expect(store.getUi()).toMatchObject({ focusedCellId: 'a', railView: null });
  });

  it('keeps CLI mode as it is', () => {
    modes.setAppMode('cli');
    actions.focusCell('a');
    expect(modes.getAppMode()).toBe('cli');
    expect(store.getUi().focusedCellId).toBe('a');
  });
});
