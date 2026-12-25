import { readFileSync } from 'fs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_PANEL, RAIL_PAGES, gitPanelReason, normalizeSidePanels, panelOpenable, railClick, railTileAction, railTileShown, railFocusTarget, resolvePanelId, sidePanelContent, sidePanelFolded, visiblePanels, type PanelContext, type PanelDef,
} from '../src/shared/sidebarPanels';
import { defaultState, normalizeState } from '../src/shared/state';

// The registry test below loads the renderer's panels; the terminals need a DOM, and nothing here draws one.
vi.mock('../src/renderer/src/terminals/TerminalManager', () => ({ terminals: new Proxy({}, { get: () => () => undefined }) }));

const withProject: PanelContext = { hasProject: true, platform: 'win32' };
const noProject: PanelContext = { hasProject: false, platform: 'win32' };
const defs: PanelDef[] = [
  { id: 'projects' },
  { id: 'files', unavailableReason: (ctx) => (ctx.hasProject ? null : 'Najpierw dodaj projekt') },
  { id: 'git', available: () => false },
  { id: 'ssh', available: (ctx) => ctx.platform !== 'darwin' },
];

describe('sidebar panel registry helpers', () => {
  it('hides tiles of panels that are not available and keeps the order', () => {
    expect(visiblePanels(defs, withProject).map((d) => d.id)).toEqual(['projects', 'files', 'ssh']);
    expect(visiblePanels(defs, { ...withProject, platform: 'darwin' }).map((d) => d.id)).toEqual(['projects', 'files']);
  });

  it('shows a tile that cannot be opened yet but does not open it', () => {
    expect(visiblePanels(defs, noProject).map((d) => d.id)).toContain('files');
    expect(panelOpenable(defs[1], noProject)).toBe(false);
    expect(panelOpenable(defs[1], withProject)).toBe(true);
  });

  it('keeps the old view ids valid and falls back to the default for anything else', () => {
    expect(resolvePanelId(defs, 'projects', withProject)).toBe('projects');
    expect(resolvePanelId(defs, 'files', withProject)).toBe('files');
    expect(resolvePanelId(defs, 'files', noProject)).toBe(DEFAULT_PANEL);
    expect(resolvePanelId(defs, 'git', withProject)).toBe(DEFAULT_PANEL);
    for (const junk of [undefined, null, 5, {}, '', 'Files', '__proto__', 'constructor']) expect(resolvePanelId(defs, junk, withProject)).toBe(DEFAULT_PANEL);
  });

  it('opens a panel on click, folds the open one and reopens when collapsed', () => {
    expect(railClick({ collapsed: false, view: 'projects' }, 'files')).toEqual({ collapsed: false, view: 'files' });
    expect(railClick({ collapsed: false, view: 'files' }, 'files')).toEqual({ collapsed: true, view: 'files' });
    expect(railClick({ collapsed: true, view: 'files' }, 'files')).toEqual({ collapsed: false, view: 'files' });
    expect(railClick({ collapsed: true, view: 'files' }, 'projects')).toEqual({ collapsed: false, view: 'projects' });
  });

  it('a tile that opens a view is never the panel shown on the left (R13)', () => {
    const ctx: PanelContext = { hasProject: true, platform: 'win32' };
    const defs = [{ id: 'projects' }, { id: 'ssh', opensView: true }];
    expect(resolvePanelId(defs, 'ssh', ctx)).toBe(DEFAULT_PANEL);
    expect(visiblePanels(defs, ctx).map((d) => d.id)).toEqual(['projects', 'ssh']);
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

describe('git and terminal tiles', () => {
  const git: PanelDef = { id: 'git', unavailableReason: gitPanelReason };
  const base: PanelContext = { hasProject: true, platform: 'win32' };

  it('opens Git for every project: without a repository or git the panel itself offers git init / installing Git', () => {
    expect(gitPanelReason({ ...base, git: 'repo' })).toBeNull();
    expect(gitPanelReason({ ...base, git: null })).toBeNull();
    expect(gitPanelReason({ ...base, git: 'no-repo' })).toBeNull();
    expect(gitPanelReason({ ...base, git: 'no-git' })).toBeNull();
    expect(gitPanelReason({ hasProject: false, platform: 'win32', git: 'repo' })).toBe('Najpierw dodaj projekt');
  });

  it('keeps the Git tile openable without a repository, and disabled only without a project', () => {
    const ctx: PanelContext = { ...base, git: 'no-repo' };
    expect(visiblePanels([git], ctx).map((d) => d.id)).toEqual(['git']);
    expect(panelOpenable(git, ctx)).toBe(true);
    expect(resolvePanelId([git], 'git', ctx)).toBe('git');
    const none: PanelContext = { hasProject: false, platform: 'win32' };
    expect(panelOpenable(git, none)).toBe(false);
    expect(resolvePanelId([git], 'git', none)).toBe(DEFAULT_PANEL);
  });

  it('keeps the registry order Projects, Files, Git, Databases (1.0.0), SSH, Monitor (1.0.6), Czeka na Ciebie (1.0.9), Agenci, Użycie, Pulpit, Wątki, Umiejętności and Serwery MCP (1.3.0), without the Library, and the SSH tile always available', () => {
    const source = readFileSync('src/renderer/src/panelRegistry.tsx', 'utf8');
    const entries = source.split(/\r?\n/).filter((line) => /^\s*\{ id: '/.test(line));
    expect(entries.map((line) => /id: '([a-zA-Z]+)'/.exec(line)![1])).toEqual(['projects', 'files', 'git', 'db', 'ssh', 'monitor', 'waiting', 'agents', 'usage', 'dashboard', 'threads', 'skills', 'gallery', 'mcpServers', 'schedule', 'workflows']);
    const ssh = entries.find((line) => line.includes("id: 'ssh'"))!;
    expect(ssh).toContain("label: 'SSH'");
    expect(ssh).not.toContain('unavailableReason');
    expect(ssh).toContain('opensView: true');
    expect(entries.find((line) => line.includes("id: 'git'"))).toContain('unavailableReason: gitPanelReason');
  });

  it('draws the folder on the Files tile and a different icon on the Projects tile', () => {
    const registry = readFileSync('src/renderer/src/panelRegistry.tsx', 'utf8');
    expect(registry).toMatch(/id: 'projects'.*icon: TProjects/);
    expect(registry).toMatch(/id: 'files'.*icon: TFiles/);
    expect(registry).toContain('const TFiles = () => <Icon name="folder" size={20} />;');
    expect(registry).toContain('const TProjects = () => <Icon name="projects" size={20} />;');
  });
});

describe('railTileShown (W3)', () => {
  const panel = { id: 'projects' };
  const view = { id: 'ssh', opensView: true };
  const base = { collapsed: false, activeId: 'projects', activeView: null, settingsActive: false };
  it('marks the open panel, never the panel tile of a folded rail', () => {
    expect(railTileShown(panel, base)).toBe(true);
    expect(railTileShown(panel, { ...base, collapsed: true })).toBe(false);
    expect(railTileShown({ id: 'files' }, base)).toBe(false);
  });
  it('marks a view tile only while its view is the workspace on screen (not behind Settings)', () => {
    expect(railTileShown(view, base)).toBe(false);
    expect(railTileShown(view, { ...base, activeView: 'ssh' })).toBe(true);
    expect(railTileShown(view, { ...base, activeView: 'ssh', collapsed: true })).toBe(true);
    expect(railTileShown(view, { ...base, activeView: 'ssh', settingsActive: true })).toBe(false);
  });
});

describe('SSH mode in the side panel (0.9.2)', () => {
  const view = { id: 'ssh', opensView: true };
  const base = { collapsed: false, activeId: 'projects', activeView: 'ssh', settingsActive: false };
  it('selects no panel tile while the view is in front, and the open panel again behind Settings', () => {
    expect(railTileShown({ id: 'projects' }, base)).toBe(false);
    expect(railTileShown(view, base)).toBe(true);
    expect(railTileShown({ id: 'projects' }, { ...base, settingsActive: true })).toBe(true);
    expect(railTileShown(view, { ...base, settingsActive: true })).toBe(false);
  });

  it('shows the view navigation in the side panel in view mode, the panel otherwise, nothing when folded', () => {
    expect(sidePanelContent({ collapsed: false, viewMode: true, panelId: 'projects' })).toEqual({ kind: 'view' });
    expect(sidePanelContent({ collapsed: false, viewMode: false, panelId: 'files' })).toEqual({ kind: 'panel', id: 'files' });
    expect(sidePanelContent({ collapsed: true, viewMode: true, panelId: 'projects' })).toBeNull();
    expect(sidePanelContent({ collapsed: true, viewMode: false, panelId: 'projects' })).toBeNull();
  });

  const on = { activeView: 'ssh', settingsActive: false };
  const off = { activeView: null, settingsActive: false };
  it('enters view mode from the view tile without touching the fold; the tile then folds and unfolds the side panel', () => {
    expect(railTileAction({ collapsed: true, view: 'files', ...off }, view)).toEqual({ collapsed: true, view: 'files', openView: true, leaveView: false });
    expect(railTileAction({ collapsed: false, view: 'files', ...off }, view)).toEqual({ collapsed: false, view: 'files', openView: true, leaveView: false });
    expect(railTileAction({ collapsed: true, view: 'files', activeView: 'ssh', settingsActive: true }, view)).toEqual({ collapsed: true, view: 'files', openView: true, leaveView: false });
    expect(railTileAction({ collapsed: false, view: 'files', ...on }, view)).toEqual({ collapsed: true, view: 'files', openView: false, leaveView: false });
    expect(railTileAction({ collapsed: true, view: 'files', ...on }, view)).toEqual({ collapsed: false, view: 'files', openView: false, leaveView: false });
  });

  it('leaves view mode from a panel tile and shows that panel, also the one that was open before (never folds it)', () => {
    expect(railTileAction({ collapsed: false, view: 'projects', ...on }, { id: 'projects' })).toEqual({ collapsed: false, view: 'projects', openView: false, leaveView: true });
    expect(railTileAction({ collapsed: true, view: 'projects', ...on }, { id: 'git' })).toEqual({ collapsed: false, view: 'git', openView: false, leaveView: true });
    expect(railTileAction({ collapsed: false, view: 'projects', ...off }, { id: 'projects' })).toEqual({ collapsed: true, view: 'projects', openView: false, leaveView: false });
  });

  it('sends a view that waits behind Settings to the background when a panel is chosen', () => {
    expect(railTileAction({ collapsed: false, view: 'projects', activeView: 'ssh', settingsActive: true }, { id: 'files' })).toEqual({ collapsed: false, view: 'files', openView: false, leaveView: true });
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
  let SIDEBAR_PANELS: readonly { id: string; opensView?: boolean; view?: unknown }[] = [];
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
      expect(!!entry.opensView || !!entry.view, entry.id).toBe(page!.kind === 'view');
    }
    expect(SIDEBAR_PANELS.map((p) => p.id)).toContain('ssh');
    expect(SIDEBAR_PANELS.map((p) => p.id)).not.toContain('terminal');
  });
  it('a view tile looks selected only while its own view is in front', () => {
    const ctx = { collapsed: false, activeId: 'files', settingsActive: false };
    expect(railTileShown({ id: 'ssh', opensView: true }, { ...ctx, activeView: 'ssh' })).toBe(true);
    expect(railTileShown({ id: 'usage', opensView: true }, { ...ctx, activeView: 'ssh' })).toBe(false);
    expect(railTileShown({ id: 'files' }, { ...ctx, activeView: 'usage' })).toBe(false);
    expect(railTileShown({ id: 'files' }, { ...ctx, activeView: null })).toBe(true);
  });
  it('falls back to the mode home', () => {
    expect(resolvePanelId([{ id: 'agents' }, { id: 'files' }], 'projects', withProject, 'agents')).toBe('agents');
  });
  it('a view tile in front of another view opens its own view instead of folding the side panel', () => {
    expect(railTileAction({ collapsed: false, view: 'files', activeView: 'usage', settingsActive: false }, { id: 'ssh', opensView: true }))
      .toEqual({ collapsed: false, view: 'files', openView: true, leaveView: false });
    expect(railTileAction({ collapsed: false, view: 'files', activeView: 'usage', settingsActive: false }, { id: 'files' }))
      .toEqual({ collapsed: false, view: 'files', openView: false, leaveView: true });
  });
});

describe('one rule for the rail: tools beside the work, pages on the whole width (1.3.0)', () => {
  const page = { id: 'usage', opensView: true, isPage: true };
  it('has every tool before every page, SSH among the tools, and no tile for the Library', () => {
    const of = (group: string | null) => RAIL_PAGES.filter((p) => p.group === group).map((p) => p.id);
    expect(of('tools')).toEqual(['projects', 'agents', 'files', 'git', 'db', 'ssh', 'monitor', 'waiting']);
    expect(of('pages')).toEqual(['threads', 'dashboard', 'usage', 'schedule', 'workflows', 'skills', 'gallery', 'mcpServers']);
    expect(of(null)).toEqual(['library']);
    const drawn = RAIL_PAGES.filter((p) => p.group !== null).map((p) => p.group);
    expect(drawn.lastIndexOf('tools')).toBeLessThan(drawn.indexOf('pages'));
  });

  it('closes a page from its own tile, whatever the fold, and never touches the fold', () => {
    for (const collapsed of [true, false]) {
      const state = { collapsed, view: 'files', settingsActive: false };
      expect(railTileAction({ ...state, activeView: 'usage' }, page)).toEqual({ collapsed, view: 'files', openView: false, leaveView: false, closePage: true });
      expect(railTileAction({ ...state, activeView: 'threads' }, page)).toEqual({ collapsed, view: 'files', openView: true, leaveView: false });
      // Behind Settings the page is not on screen: the tile brings it back.
      expect(railTileAction({ ...state, activeView: 'usage', settingsActive: true }, page)).toEqual({ collapsed, view: 'files', openView: true, leaveView: false });
    }
  });

  it('folds to the rail on a page, unless the panel was called back beside that very page', () => {
    const table: Array<[boolean, string | null, string | null, boolean]> = [
      [false, null, null, false], [true, null, null, true], [false, 'usage', null, true], [true, 'usage', null, true],
      [false, 'usage', 'usage', false], [true, 'usage', 'usage', false], [false, 'usage', 'threads', true], [true, null, 'usage', true],
    ];
    for (const [collapsed, front, pagePanel, folded] of table) expect(sidePanelFolded({ collapsed, page: front, pagePanel }), String([collapsed, front, pagePanel])).toBe(folded);
  });
});
