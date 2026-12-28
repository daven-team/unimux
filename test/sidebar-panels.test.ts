import { readFileSync } from 'fs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  RAIL_PAGES, normalizeSidePanels, projectReason, railTileAction, railTileShown, railFocusTarget, sidePanelFolded, visiblePanels, type PanelContext, type PanelDef, type RailTileDef,
} from '../src/shared/sidebarPanels';
import { defaultState, normalizeState } from '../src/shared/state';

// The registry test below loads the renderer's panels; the terminals need a DOM, and nothing here draws one.
vi.mock('../src/renderer/src/terminals/TerminalManager', () => ({ terminals: new Proxy({}, { get: () => () => undefined }) }));

const withProject: PanelContext = { hasProject: true, platform: 'win32' };
const defs: PanelDef[] = [
  { id: 'projects' },
  { id: 'dashboard', available: () => false },
  { id: 'usage', available: (ctx) => ctx.platform !== 'darwin' },
];
const home: RailTileDef = { id: 'projects', kind: 'panel' };
const usage: RailTileDef = { id: 'usage', kind: 'view' };
const skills: RailTileDef = { id: 'skills', kind: 'view' };

describe('sidebar panel registry helpers', () => {
  it('hides tiles of panels that are not available and keeps the order', () => {
    expect(visiblePanels(defs, withProject).map((d) => d.id)).toEqual(['projects', 'usage']);
    expect(visiblePanels(defs, { ...withProject, platform: 'darwin' }).map((d) => d.id)).toEqual(['projects']);
  });

  it('lets the files and Git wait for a project, and for nothing else', () => {
    expect(projectReason(withProject)).toBeNull();
    expect(projectReason({ hasProject: false, platform: 'win32' })).toBe('Wybierz folder, w którym mają pracować agenci');
  });

  it('moves focus along the rail with wrapping and Home/End', () => {
    expect(railFocusTarget(3, 0, 'ArrowDown')).toBe(1);
    expect(railFocusTarget(3, 2, 'ArrowDown')).toBe(0);
    expect(railFocusTarget(3, 0, 'ArrowUp')).toBe(2);
    expect(railFocusTarget(3, 1, 'Home')).toBe(0);
    expect(railFocusTarget(3, 1, 'End')).toBe(2);
    expect(railFocusTarget(3, 1, 'a')).toBeNull();
    expect(railFocusTarget(0, 0, 'ArrowDown')).toBeNull();
  });
});

describe('persisted layout of the left panel', () => {
  it('keeps sidebarCollapsed and the content width, and repairs bad values', () => {
    const state = normalizeState(JSON.parse(JSON.stringify({ ...defaultState(), sidebarCollapsed: true, sidebarWidth: 300 })))!;
    expect(state.sidebarCollapsed).toBe(true);
    expect(state.sidebarWidth).toBe(300);
    const repaired = normalizeState(JSON.parse(JSON.stringify({ ...defaultState(), sidebarCollapsed: 'yes', sidebarWidth: 5000 })))!;
    expect(typeof repaired.sidebarCollapsed).toBe('boolean');
    expect(repaired.sidebarWidth).toBe(480);
  });
});

describe('the registries of the two sides', () => {
  const ids = (path: string, entry: RegExp) => [...readFileSync(path, 'utf8').matchAll(entry)].map((m) => m[1]);
  it('has the two lists and the pages on the left, and the tools on the right', () => {
    expect(ids('src/renderer/src/panelRegistry.tsx', /^ {2}\{ id: '([a-zA-Z]+)'/gm)).toEqual(['projects', 'agents', 'usage', 'dashboard', 'skills', 'mcpServers', 'workflows']);
    expect(ids('src/renderer/src/shell/rightRegistry.tsx', /^ {2}([a-z]+): \{ title:/gm)).toEqual(['agent', 'files', 'git', 'db', 'ssh', 'monitor', 'history', 'library', 'team']);
    expect(ids('src/renderer/src/shell/rightRegistry.tsx', /^ {2}([a-z]+): \{ title:.*unavailableReason: projectReason/gm)).toEqual(['files', 'git']);
  });
});

describe('the tiles of the rail', () => {
  const front = (activeView: string | null, change: object = {}) => ({ collapsed: false, activeView, settingsActive: false, ...change });
  it('light up for what is on the screen: the list while no page is there, a page while it is not behind Settings', () => {
    expect([railTileShown(home, front(null)), railTileShown(home, front(null, { collapsed: true })), railTileShown(home, front('usage'))]).toEqual([true, false, false]);
    expect([railTileShown(usage, front(null)), railTileShown(usage, front('usage')), railTileShown(usage, front('usage', { collapsed: true })), railTileShown(usage, front('skills'))]).toEqual([false, true, true, false]);
    const behind = front('usage', { settingsActive: true });
    expect([railTileShown(home, behind), railTileShown(usage, behind)]).toEqual([true, false]);
  });

  it('open what does not show and close what does; the home over a page never folds the list', () => {
    expect([railTileAction(home, front(null)), railTileAction(home, front(null, { collapsed: true }))]).toEqual(['foldPanel', 'showPanel']);
    for (const collapsed of [true, false]) {
      expect(railTileAction(home, front('usage', { collapsed }))).toBe('showPanel');
      expect(railTileAction(usage, front(null, { collapsed }))).toBe('openPage');
      expect(railTileAction(usage, front('usage', { collapsed }))).toBe('closePage');
      expect(railTileAction(skills, front('usage', { collapsed }))).toBe('openPage');
      // Behind Settings the page is not on screen: the tile brings it back.
      expect(railTileAction(usage, front('usage', { collapsed, settingsActive: true }))).toBe('openPage');
    }
  });
});

describe('Monitor and "Czeka na Ciebie" switches (1.0.9)', () => {
  it('keeps only true switches of known panels', () => {
    expect(normalizeSidePanels(undefined)).toBeUndefined();
    expect(normalizeSidePanels({ monitor: 'yes', waiting: false, other: true })).toBeUndefined();
    expect(normalizeSidePanels({ monitor: true, waiting: true, other: true })).toEqual({ monitor: true, waiting: true });
  });
});

describe('rail registry 1.3.0', () => {
  // The registry is renderer code (its panels import the store, which reads window.mc at load). A computed path keeps tsc
  // (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
  const registryPath = '../src/renderer/src/panelRegistry';
  let SIDEBAR_PANELS: readonly { id: string; component?: unknown; view?: unknown }[] = [];
  beforeAll(async () => {
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined, removeItem: () => undefined });
    vi.stubGlobal('navigator', { languages: ['en-US'], language: 'en-US', platform: 'Win32', userAgent: '' });
    vi.stubGlobal('requestAnimationFrame', (cb: () => void) => { cb(); return 0; });
    vi.stubGlobal('window', {
      location: { search: '' },
      mc: { platform: 'win32', on: () => () => undefined, loadSnapshot: () => new Promise(() => undefined), applyStateEdit: (edit: { id: string }) => Promise.resolve({ revision: 0, editId: edit.id }) },
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      setTimeout, clearTimeout,
    });
    SIDEBAR_PANELS = (await import(/* @vite-ignore */ registryPath)).SIDEBAR_PANELS;
  });
  afterAll(() => { vi.unstubAllGlobals(); });

  it('every registered panel is a rail page of the same kind', () => {
    for (const entry of SIDEBAR_PANELS) {
      const page = RAIL_PAGES.find((p) => p.id === entry.id);
      expect(page, entry.id).toBeDefined();
      expect([!!entry.view, !!entry.component], entry.id).toEqual([page!.kind === 'view', page!.kind === 'panel']);
    }
  });
});

describe('a page and the panel on the left (1.3.0)', () => {
  it('folds to the rail on a page, unless the panel was called back beside that very page', () => {
    const table: Array<[boolean, string | null, string | null, boolean]> = [
      [false, null, null, false], [true, null, null, true], [false, 'usage', null, true], [true, 'usage', null, true],
      [false, 'usage', 'usage', false], [true, 'usage', 'usage', false], [false, 'usage', 'dashboard', true], [true, null, 'usage', true],
    ];
    for (const [collapsed, front, pagePanel, folded] of table) expect(sidePanelFolded({ collapsed, page: front, pagePanel }), String([collapsed, front, pagePanel])).toBe(folded);
  });
});
