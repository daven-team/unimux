// @vitest-environment jsdom
// One rule for both modes (1.3.0): on the left stands the list the user works from, on the right the tools, and a page takes the
// whole width. The panel on the left steps aside for a page and is back as it was (components/Sidebar.tsx, shell/railView.ts, the
// button in TitleBar.tsx).
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { axeViolations, mount, press, typeInto, type Mounted } from './helpers/dom';

const TOOLS = ['files', 'git', 'db', 'ssh', 'monitor'];
const LISTS = ['projects', 'agents'];
vi.mock('../src/renderer/src/terminals/TerminalManager', () => ({
  terminals: new Proxy({}, { get: () => () => ({ cols: 80, rows: 24 }) }), statusLog: { size: 0 },
}));
// The panels and pages themselves are not what is tested: each has a field that forgets its text when it is mounted anew.
vi.mock('../src/renderer/src/panelRegistry', async (original) => {
  const { createElement } = await import('react');
  const { useUnsavedEdits } = await import(/* @vite-ignore */ '../src/renderer/src/shell/unsavedEdits' as string);
  const real = await original<any>();
  const field = (id: string) => () => createElement('input', { 'data-testid': `field-${id}`, 'aria-label': id });
  const form = () => { useUnsavedEdits(true); return createElement('input', { 'data-testid': 'form', 'aria-label': 'form' }); };
  return { ...real, SIDEBAR_PANELS: real.SIDEBAR_PANELS.map((entry: any) => ({
    ...entry, badge: undefined, actions: undefined,
    ...(entry.component && { component: field(entry.id) }), ...(entry.view && { view: entry.id === 'mcpServers' ? form : field(entry.id) }),
  })) };
});

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const load = (path: string) => import(/* @vite-ignore */ `../src/renderer/src/${path}`);
let h: any; let store: any; let sftp: any; let strip: any; let view: any; let pins: any; let Window: any; let actions: any; let shortcuts: any; let modes: any; let right: any;
let mounted: Mounted | null = null;

beforeAll(async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('requestAnimationFrame', (cb: () => void) => { cb(); return 0; });
  Element.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 48, 1200);
  const never = () => new Promise(() => undefined);
  const known: Record<string, unknown> = { platform: 'win32', on: () => () => undefined, features: async () => ({ agentMode: true, library: true, dashboard: true, usageLedger: true }) };
  const domain = new Proxy({}, { get: () => never });
  vi.stubGlobal('mc', new Proxy(known, { get: (all, key: string) => all[key] ?? new Proxy(never, { get: (_f, name) => Reflect.get(domain, name) }) }));
  store = await load('store');
  sftp = (await load('sftpStore')).useSftpStore;
  strip = await load('workspaceStrip');
  view = await load('shell/railView');
  pins = await load('shell/railPins');
  actions = await load('actions');
  shortcuts = await load('shortcuts');
  modes = await load('shell/appModeActions');
  right = await load('shell/rightPanelStore');
  const { Sidebar } = await load('components/Sidebar');
  const { TitleBar } = await load('components/TitleBar');
  const { RailViewHost } = await load('shell/RailViewHost');
  const { ToolStrip } = await load('shell/ToolStrip');
  const { SIDEBAR_PANELS } = await load('panelRegistry');
  await (await load('features')).loadFeatures();
  h = (await import('react')).createElement;
  const resize = { panel: 'sidebar', width: 228, maxWidth: 480, onResize: () => undefined, onFinish: () => undefined };
  Window = () => h('div', null, h(TitleBar), h(Sidebar, { resize }), h(RailViewHost, { active: view.usePageOnScreen(), pages: SIDEBAR_PANELS }), h(ToolStrip));
}, 120000);

const PINS = { cli: { dashboard: false, skills: false, usage: true, mcpServers: true, library: true }, agent: { usage: true, library: true } };
beforeEach(async () => {
  sftp.setState({ isOpen: false, isFront: false });
  store.setUi({ ...view.NO_PAGE, settingsActive: false, settingsTabOpen: false, palette: false });
  store.useStore.setState((st: any) => ({ ready: true, s: {
    ...st.s, activeProjectId: 'p', sidebarCollapsed: false, libraryOpen: false,
    projects: [{ id: 'p', name: 'Shop', path: 'C:/shop', color: '#888', tabs: [], activeTabId: null, archive: [] }],
    settings: { ...st.s.settings, language: 'en', appMode: 'cli', agentModeIntroDismissed: true, showAiUsage: false, railPins: PINS },
  } }));
  right.useRightPanel.setState({ tab: null, lastTab: null, teamOf: null, details: {}, isChatOpen: false, last: 'left', pageLast: 'left', hidden: null, available: 1400 });
  mounted = await mount(h(Window));
});
afterEach(async () => { await mounted?.unmount(); mounted = null; });

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.querySelector<T>(`[data-testid="${id}"]`);
const click = (id: string) => act(async () => { $(id)!.click(); });
const run = (f: () => void) => act(async () => { f(); });
const lit = () => [...document.querySelectorAll<HTMLElement>('.rail-tile.on')].map((el) => el.dataset.testid);
const page = () => store.getUi().railView;
/** Which panel shows; one that stepped aside does not. */
const shownPanel = () => LISTS.find((id) => { const el = $(`side-panel-${id}`); return el && !el.classList.contains('is-aside') && !el.hasAttribute('inert'); }) ?? null;
const foldedLook = () => $('sidebar')!.classList.contains('collapsed');
const button = () => $('titlebar-sidebar')!.getAttribute('aria-pressed');

describe('a page takes the whole width', () => {
  it('sends the panel aside and brings the same one back, with what was typed and the stored fold untouched', async () => {
    await typeInto($<HTMLInputElement>('field-projects')!, 'read me');
    const panel = $('side-panel-projects');
    await click('rail-tile-usage');
    expect([page(), shownPanel(), foldedLook(), button(), lit()]).toEqual(['usage', null, true, 'false', ['rail-tile-usage']]);
    expect(store.getS().sidebarCollapsed).toBe(false);
    expect($('side-panel-projects')).toBe(panel);
    // From page to page the panel does not come up in between.
    await click('rail-tile-workflows');
    expect([page(), shownPanel(), lit()]).toEqual(['workflows', null, ['rail-tile-workflows']]);
    // The tile of the page closes it.
    await click('rail-tile-workflows');
    expect([page(), shownPanel(), foldedLook(), button(), lit()]).toEqual([null, 'projects', false, 'true', ['rail-tile-projects']]);
    expect($('side-panel-projects')).toBe(panel);
    expect($<HTMLInputElement>('field-projects')!.value).toBe('read me');
    expect(store.getS().sidebarCollapsed).toBe(false);
  });

  it('leaves a folded panel folded', async () => {
    await click('rail-tile-projects');
    expect([shownPanel(), store.getS().sidebarCollapsed, lit()]).toEqual([null, true, []]);
    await click('rail-tile-usage');
    await click('rail-tile-usage');
    expect([page(), shownPanel(), store.getS().sidebarCollapsed]).toEqual([null, null, true]);
  });

  it('gives way to a tool, a project and the other mode', async () => {
    await click('rail-tile-usage');
    await click('right-tab-git');
    expect([page(), shownPanel(), lit()]).toEqual([null, 'projects', ['rail-tile-projects', 'right-tab-git']]);
    await click('rail-tile-usage');
    await run(() => actions.switchProject('p'));
    expect([page(), shownPanel()]).toEqual([null, 'projects']);
    await click('rail-tile-usage');
    await click('mode-switch-agent');
    expect([page(), modes.getAppMode(), shownPanel()]).toEqual([null, 'agent', 'agents']);
    await click('rail-tile-usage');
    await run(() => shortcuts.runShortcut('mode.toggle'));
    expect([page(), modes.getAppMode(), shownPanel()]).toEqual([null, 'cli', 'projects']);
  });

  it('gives way to a click on the mode that is chosen already', async () => {
    await click('rail-tile-usage');
    await click('mode-switch-cli');
    expect([page(), shownPanel(), store.getS().settings.appMode]).toEqual([null, 'projects', 'cli']);
  });

  it('goes back to SFTP or Settings when it was opened there, also over another page', async () => {
    await run(() => sftp.setState({ isOpen: true, isFront: true }));
    expect(strip.frontKey()).toBe('sftp');
    await click('rail-tile-usage');
    expect(strip.frontKey()).toBeNull();
    await click('rail-tile-workflows');
    await click('rail-tile-workflows');
    expect([page(), strip.frontKey(), shownPanel()]).toEqual([null, 'sftp', 'projects']);
    await run(() => { sftp.setState({ isFront: false }); store.setUi({ settingsTabOpen: true, settingsActive: true }); });
    await run(() => view.openRailView('usage'));
    expect(store.getUi().settingsActive).toBe(false);
    await click('rail-tile-usage');
    expect([page(), store.getUi().settingsActive]).toEqual([null, true]);
    // Settings over a page: its tab was closed in the meantime, so the work comes back.
    await run(() => view.openRailView('usage'));
    await run(() => store.setUi({ settingsTabOpen: false }));
    await click('rail-tile-usage');
    expect([page(), store.getUi().settingsActive]).toEqual([null, false]);
  });

  it('keeps a form with unsaved edits when its own tile closes the page', async () => {
    await click('rail-tile-mcpServers');
    await typeInto($<HTMLInputElement>('form')!, 'typed');
    await click('rail-tile-mcpServers');
    expect([page(), shownPanel(), $<HTMLInputElement>('form')!.value]).toEqual([null, 'projects', 'typed']);
  });

  it('gives way to a new project folder once it has a name, and stays when that is cancelled', async () => {
    await click('rail-tile-projects');
    await click('rail-tile-usage');
    await typeInto($<HTMLInputElement>('field-usage')!, 'search me');
    const ask = async (name: string | null) => {
      await run(() => { void actions.createProjectFolder(); });
      expect([page(), store.getS().sidebarCollapsed]).toEqual(['usage', true]);
      await run(() => { if (name === null) store.closeDialog(); else store.getUi().dialog.onSubmit(name); });
    };
    await ask(null);
    expect([page(), store.getS().sidebarCollapsed, $<HTMLInputElement>('field-usage')!.value]).toEqual(['usage', true, 'search me']);
    await ask('Clients');
    expect([page(), shownPanel(), store.getS().projectFolders.map((f: any) => f.name)]).toEqual([null, 'projects', ['Clients']]);
  });

  it('stays in the app mode it was opened from, whichever page it is', async () => {
    const at = () => [page(), modes.getAppMode(), shownPanel()];
    for (const [mode, list] of [['cli', 'projects'], ['agent', 'agents']]) {
      await run(() => modes.setAppMode(mode));
      await run(() => { pins.openRailPage('usage'); pins.openRailPage('skills'); });
      expect(at()).toEqual(['skills', mode, null]);
      await run(() => view.closeRailPage());
      expect(at()).toEqual([null, mode, list]);
    }
  });
});

describe('a page without a tile', () => {
  beforeEach(() => run(() => {
    store.update((st: any) => ({ ...st, sidebarCollapsed: true, settings: { ...st.settings, railPins: Object.fromEntries(['cli', 'agent'].map((mode) => [mode, { schedule: false, workflows: false, skills: false }])) } }));
  }));

  it.each(['cli', 'agent'])('is closed by its row under "...", which leaves a folded panel folded (%s)', async (mode) => {
    await run(() => modes.setAppMode(mode));
    for (const id of ['usage', 'workflows', 'skills', 'mcpServers']) {
      await click('rail-more');
      expect($(`rail-more-${id}`)!.textContent).not.toContain('Click again');
      await click(`rail-more-${id}`);
      expect([page(), lit()]).toEqual([id, ['rail-more']]);
      await click('rail-more');
      expect($(`rail-more-${id}`)!.textContent).toContain('Click again to go back');
      expect(await axeViolations(document.querySelector('.shell-rail-more')!)).toEqual([]);
      await click(`rail-more-${id}`);
      expect([page(), shownPanel(), store.getS().sidebarCollapsed, modes.getAppMode(), lit()]).toEqual([null, null, true, mode, []]);
      expect(document.activeElement).toBe($('rail-more'));
    }
  });
});

describe('the side panel button on a page', () => {
  it('shows the panel beside this page only, and never changes the stored fold', async () => {
    await typeInto($<HTMLInputElement>('field-projects')!, 'read me');
    await click('rail-tile-usage');
    await click('titlebar-sidebar');
    expect([page(), shownPanel(), foldedLook(), button(), lit()]).toEqual(['usage', 'projects', false, 'true', ['rail-tile-usage']]);
    await run(() => shortcuts.runShortcut('sidebar.toggle'));
    expect([shownPanel(), button()]).toEqual([null, 'false']);
    await click('titlebar-sidebar');
    await click('rail-tile-workflows');
    expect([page(), shownPanel(), button()]).toEqual(['workflows', null, 'false']);
    // Opened again, the first page is a new one.
    await click('rail-tile-usage');
    expect([page(), shownPanel()]).toEqual(['usage', null]);
    await click('rail-tile-usage');
    expect([store.getS().sidebarCollapsed, shownPanel(), $<HTMLInputElement>('field-projects')!.value]).toEqual([false, 'projects', 'read me']);
  });

  it('shows a folded panel beside the page, which is folded again with the work', async () => {
    await click('titlebar-sidebar');
    expect([store.getS().sidebarCollapsed, button()]).toEqual([true, 'false']);
    await click('rail-tile-usage');
    // Never called back, it is not there at all.
    expect($('side-panel-projects')).toBeNull();
    await click('titlebar-sidebar');
    expect([shownPanel(), store.getS().sidebarCollapsed]).toEqual(['projects', true]);
    // Hidden again it keeps what was typed, also over another page and under Settings, for as long as a page is open.
    await typeInto($<HTMLInputElement>('field-projects')!, 'search me');
    await click('titlebar-sidebar');
    expect([shownPanel(), button()]).toEqual([null, 'false']);
    await click('rail-tile-workflows');
    await run(() => store.setUi({ settingsTabOpen: true, settingsActive: true }));
    expect([shownPanel(), foldedLook()]).toEqual([null, true]);
    await run(() => store.setUi({ settingsActive: false }));
    await click('titlebar-sidebar');
    expect([shownPanel(), $<HTMLInputElement>('field-projects')!.value]).toEqual(['projects', 'search me']);
    await click('rail-tile-workflows');
    expect([page(), shownPanel(), $('side-panel-projects'), store.getS().sidebarCollapsed]).toEqual([null, null, null, true]);
  });

  it('brings the panel back beside Settings too, for as long as they are in front', async () => {
    await run(() => store.setUi({ settingsTabOpen: true, settingsActive: true }));
    expect([shownPanel(), lit()]).toEqual([null, []]);
    await click('titlebar-sidebar');
    expect([shownPanel(), store.getS().sidebarCollapsed, store.getUi().pagePanel]).toEqual(['projects', false, 'settings']);
    await run(() => store.setUi({ settingsActive: false }));
    await run(() => store.setUi({ settingsActive: true }));
    expect(shownPanel()).toBeNull();
    // A tool opens beside the work, so it goes back there.
    await click('right-tab-git');
    expect([right.frameNow().view.tab, shownPanel(), store.getUi().settingsActive]).toEqual(['git', 'projects', false]);
  });
});

describe('one home for the tools', () => {
  const setMode = (appMode: string) => run(() => store.update((s: any) => ({ ...s, settings: { ...s.settings, appMode } })));
  const tab = () => { const { right: width, view: now } = right.frameNow(); return width > 0 ? now.tab : null; };
  const icons = () => [...$('tool-strip')!.children].map((el) => (el as HTMLElement).dataset.testid!.replace('right-tab-', ''));

  it.each([['cli', 'projects'], ['agent', 'agents']])('is the right panel in %s mode, and the list stays on the left', async (mode, list) => {
    await setMode(mode);
    expect([...TOOLS, ...LISTS].filter((id) => $(`rail-tile-${id}`))).toEqual([list]);
    for (const id of TOOLS) {
      await click(`right-tab-${id}`);
      expect([tab(), shownPanel(), lit()], id).toEqual([id, list, [`rail-tile-${list}`, `right-tab-${id}`]]);
    }
    await click('right-tab-monitor');
    expect([tab(), shownPanel(), lit()]).toEqual([null, list, [`rail-tile-${list}`]]);
  });

  it('keeps every icon in its place: what only some work has stands under a line, after the rest', async () => {
    const steady = [...TOOLS, 'library'];
    const task = { id: 'a', projectId: 'p', cellId: 'c', title: 'a', prompt: 'a', status: 'queued', delivery: 'native', createdAt: 1, updatedAt: 1 };
    expect(icons()).toEqual(steady);
    await setMode('agent');
    expect(icons()).toEqual(steady);
    await run(() => right.setChatOpen(true));
    expect(icons()).toEqual([...steady, 'tool-strip-divider', 'agent']);
    await run(() => right.setSlot(right.HISTORY_SLOT, document.createElement('div')));
    try {
      expect(icons()).toEqual([...steady, 'tool-strip-divider', 'agent', 'history']);
      await setMode('cli');
      await run(() => store.update((s: any) => ({ ...s, automation: { ...s.automation, tasks: [task] } })));
      expect(icons()).toEqual([...steady, 'tool-strip-divider', 'team', 'history']);
      expect(await axeViolations($('tool-strip')!)).toEqual([]);
    } finally {
      await run(() => { right.setSlot(right.HISTORY_SLOT, null); store.update((s: any) => ({ ...s, automation: { ...s.automation, tasks: [] } })); });
    }
  });

  it('is where the palette and the menu open it, in the mode the user is in', async () => {
    const { openTool } = await load('panelActions');
    const { menuItems } = await load('appMenu');
    for (const [mode, list] of [['agent', 'agents'], ['cli', 'projects']]) {
      await setMode(mode);
      await run(() => openTool('monitor'));
      expect([modes.getAppMode(), tab(), shownPanel()]).toEqual([mode, 'monitor', list]);
      await run(() => menuItems('view').find((item: any) => item.id === 'tool-ssh').onSelect());
      expect([modes.getAppMode(), tab(), shownPanel()]).toEqual([mode, 'ssh', list]);
    }
  });

  it('says why the files cannot open without a project, and leaves the page where it is', async () => {
    const { openTool } = await load('panelActions');
    await click('rail-tile-usage');
    await run(() => store.update((s: any) => ({ ...s, activeProjectId: null, projects: [] })));
    await run(() => { expect(openTool('files')).toBe(false); });
    expect([page(), tab()]).toEqual(['usage', null]);
  });

  it('goes back from a page to the work first', async () => {
    await click('rail-tile-usage');
    expect($('tool-strip')).not.toBeNull();
    await click('right-tab-files');
    expect([page(), tab(), shownPanel()]).toEqual([null, 'files', 'projects']);
  });

  it('has the Library beside a page, which stays', async () => {
    await click('rail-tile-usage');
    await click('right-tab-library');
    expect([page(), tab(), lit()]).toEqual(['usage', 'library', ['rail-tile-usage', 'right-tab-library']]);
    await click('right-tab-library');
    expect([page(), tab()]).toEqual(['usage', null]);
  });

  it.each(['cli', 'agent'])('draws no tile for a saved pin of a tool, and keeps the pin (%s)', async (mode) => {
    const saved = { ...PINS.agent, db: true, git: false };
    await run(() => store.update((s: any) => ({ ...s, settings: { ...s.settings, appMode: mode, railPins: { ...PINS, [mode]: saved } } })));
    expect([$('rail-tile-db'), $('right-tab-git') !== null]).toEqual([null, true]);
    await run(() => pins.setRailPinned(mode, 'usage', false));
    expect(store.getS().settings.railPins[mode]).toMatchObject({ db: true, git: false, usage: false });
  });
});

describe('the panels when the mode changes', () => {
  const at = () => { const { left, right: width, view: now } = right.frameNow(); return { left: left > 0 ? shownPanel() : null, right: width > 0 ? now.tab : null }; };
  beforeEach(() => run(() => right.setChatOpen(true)));

  it('keep the tool that is open, and the list on the left is the one of the mode', async () => {
    await click('right-tab-db');
    expect(at()).toEqual({ left: 'projects', right: 'db' });
    await click('mode-switch-agent');
    expect(at()).toEqual({ left: 'agents', right: 'db' });
    await click('mode-switch-cli');
    expect(at()).toEqual({ left: 'projects', right: 'db' });
  });

  it('leave the settings of the agent with its chat, and are back with it', async () => {
    await click('mode-switch-agent');
    await click('right-tab-agent');
    await click('mode-switch-cli');
    expect(at()).toEqual({ left: 'projects', right: null });
    await click('mode-switch-agent');
    expect(at()).toEqual({ left: 'agents', right: 'agent' });
  });
});

describe('the tasks of the agents', () => {
  const task = (id: string, status: string, projectId = 'p') => ({ id, projectId, cellId: 'c', title: id, prompt: id, status, delivery: 'native', createdAt: 1, updatedAt: 1 });
  const give = (tasks: unknown[]) => run(() => store.update((s: any) => ({ ...s, automation: { ...s.automation, tasks } })));
  const tabs = () => right.frameNow().view.tabs;
  afterEach(async () => { await give([]); });

  it('are a tab of the right panel only where there are any, counted on its icon', async () => {
    expect([tabs().includes('team'), $('team-count')]).toEqual([false, null]);
    await give([task('a', 'queued', 'other')]);
    expect([tabs().includes('team'), $('team-count')], 'of another project').toEqual([false, null]);
    await give([task('a', 'queued'), task('b', 'in_progress'), task('c', 'completed')]);
    const icon = $('right-tab-team')!;
    expect([tabs().includes('team'), $('team-count')!.textContent, icon.contains($('team-count'))]).toEqual([true, '2', true]);
    const said = document.getElementById(icon.getAttribute('aria-describedby')!)!.querySelector('[role="img"]');
    expect(said!.getAttribute('aria-label')).toBe('Open tasks: 2');
    await click('right-tab-team');
    expect(right.frameNow().view.tab).toBe('team');
    await give([task('c', 'completed')]);
    expect([tabs().includes('team'), $('team-count')], 'never a zero').toEqual([true, null]);
  });

  it('open from the menu before there is one, in the project they were opened in, and are gone once they are closed', async () => {
    await run(() => right.toggleTeam());
    expect(right.frameNow()).toMatchObject({ left: 228, right: 280, view: { tab: 'team' } });
    await run(() => store.update((s: any) => ({ ...s, projects: [...s.projects, { ...s.projects[0], id: 'q' }], activeProjectId: 'q' })));
    expect(tabs()).not.toContain('team');
    await run(() => store.update((s: any) => ({ ...s, activeProjectId: 'p' })));
    expect(right.frameNow().view.tab).toBe('team');
    await run(() => right.toggleTeam());
    expect([right.frameNow().right, tabs().includes('team')]).toEqual([0, false]);
  });

  it('come in front of a page', async () => {
    await run(() => pins.openRailPage('usage'));
    await run(() => right.toggleTeam());
    expect(right.frameNow()).toMatchObject({ page: null, view: { tab: 'team' } });
  });
});

describe('the names of the two panels', () => {
  it('are one pair on the buttons, the regions and the edges, in the menus, the palette and the shortcuts', async () => {
    expect([$('titlebar-sidebar')!.getAttribute('aria-label')!.split(' (')[0], $('sidebar')!.getAttribute('aria-label')]).toEqual(['Left panel', 'Left panel']);
    expect($('panel-resize-sidebar')!.getAttribute('aria-label')).toBe('Width of the left panel');
    const { SHORTCUTS } = await import('../src/shared/shortcuts');
    const { menuItems } = await load('appMenu');
    const { tr } = await load('i18n');
    const names = (id: string) => tr(SHORTCUTS.find((s) => s.id === id)!.label);
    const items = menuItems('view').filter((item: any) => item.id === 'sidebar' || item.id === 'right-panel').map((item: any) => item.label);
    const pair = ['Show or hide the left panel', 'Show or hide the right panel'];
    expect([names('sidebar.toggle'), names('rightPanel.toggle')]).toEqual(pair);
    expect(items).toEqual(pair);
  });
  it('beside them, the menu of the logo has the news of the app', async () => {
    const { menuItems } = await load('appMenu');
    menuItems('app').find((item: any) => item.id === 'news').onSelect();
    expect(store.getUi().modal).toEqual({ kind: 'changelog' });
    store.setUi({ modal: null });
  });
});

describe('the button of the right panel', () => {
  const now = () => { const { right: width, view: held } = right.frameNow(); return width > 0 ? held.tab : null; };
  it('opens the files first, then the tab that was open last', async () => {
    await click('titlebar-right-panel');
    expect(now()).toBe('files');
    await click('right-tab-ssh');
    await run(() => right.closeRight());
    expect(now()).toBeNull();
    await click('titlebar-right-panel');
    expect(now()).toBe('ssh');
  });
  it('opens the Library where there is no project yet', async () => {
    await run(() => store.update((s: any) => ({ ...s, activeProjectId: null, projects: [] })));
    await click('titlebar-right-panel');
    expect(now()).toBe('library');
  });
});

describe('a window with room for both panels', () => {
  it('has the projects and the files side by side', async () => {
    await click('right-tab-files');
    expect(right.frameNow()).toMatchObject({ left: 228, right: 280, aside: null, over: false, surface: 'grid' });
    expect(shownPanel()).toBe('projects');
  });
});

describe('a window with room for one panel', () => {
  it('is after a page as it was before it, whatever was called back there', async () => {
    await run(() => right.useRightPanel.setState({ available: 800 }));
    await click('titlebar-right-panel');
    await click('titlebar-sidebar');
    const before = right.frameNow();
    expect(before).toMatchObject({ left: 228, right: 0, aside: 'right' });
    await click('rail-tile-usage');
    await click('titlebar-right-panel');
    expect(right.frameNow()).toMatchObject({ left: 0, right: 280 });
    await click('titlebar-sidebar');
    expect(right.frameNow()).toMatchObject({ left: 228, right: 0 });
    await click('titlebar-right-panel');
    await click('titlebar-right-panel');
    await click('rail-tile-usage');
    expect(right.frameNow()).toMatchObject({ left: 228, right: 0, aside: 'right' });
  });

  it('shows the one opened last, and the other one again when that one closes', async () => {
    await run(() => right.useRightPanel.setState({ available: 800 }));
    expect(shownPanel()).toBe('projects');
    await click('right-tab-files');
    // The files do not lie over the grid: one is dragged from there onto a cell.
    expect([shownPanel(), right.frameNow().right > 0, right.frameNow().over, button()]).toEqual([null, true, false, 'false']);
    await click('right-tab-files');
    expect([shownPanel(), right.frameNow().right, store.getS().sidebarCollapsed]).toEqual(['projects', 0, false]);
    await click('right-tab-files');
    await click('titlebar-sidebar');
    expect([shownPanel(), right.frameNow().aside, right.frameNow().view.tab]).toEqual(['projects', 'right', 'files']);
  });
});

describe('the Library beside a page', () => {
  it('is there for as long as the page, and is not kept open by it', async () => {
    await click('rail-tile-usage');
    await click('titlebar-right-panel');
    expect([right.frameNow().view.tab, store.getS().libraryOpen]).toEqual(['library', false]);
    await click('rail-tile-usage');
    expect(right.frameNow().right).toBe(0);
  });
});

describe('the rail', () => {
  const tiles = () => [...$('rail-tiles')!.querySelectorAll<HTMLElement>('.rail-tile')].map((el) => el.dataset.testid!.replace('rail-tile-', ''));
  const noPins = () => run(() => store.update((s: any) => ({ ...s, settings: { ...s.settings, railPins: undefined } })));

  it('has the list, a line and the same pages in both modes', async () => {
    await noPins();
    const pages = ['dashboard', 'workflows', 'skills', 'rail-more'];
    expect(tiles()).toEqual(['projects', ...pages]);
    expect([...$('rail-tiles')!.children].map((el) => (el as HTMLElement).dataset.testid)).toEqual(['rail-tile-projects', 'rail-divider', 'rail-pages', 'rail-more']);
    expect($('rail-pages')!.getAttribute('aria-label')).toBe('Pages');
    await click('mode-switch-agent');
    expect(tiles()).toEqual(['agents', ...pages]);
    // A page that was unpinned with the last tile of the pages takes the line with it.
    await run(() => { for (const id of ['dashboard', 'workflows', 'skills']) pins.setRailPinned('agent', id, false); });
    expect([tiles(), $('rail-divider'), $('rail-pages')]).toEqual([['agents', 'rail-more'], null, null]);
  });

  it('is one toolbar for the arrows, and says what is open to a screen reader', async () => {
    const at = () => (document.activeElement as HTMLElement).dataset.testid;
    $('rail-tile-projects')!.focus();
    await press(document.activeElement!, 'ArrowDown');
    expect(at()).toBe('rail-tile-usage');
    await press(document.activeElement!, 'ArrowUp');
    expect(at()).toBe('rail-tile-projects');
    await press(document.activeElement!, 'End');
    expect(at()).toBe('rail-more');
    const stops = () => [...$('sidebar')!.querySelectorAll<HTMLElement>('.rail-tile')].filter((el) => el.tabIndex === 0).map((el) => el.dataset.testid);
    const pressed = () => ['projects', 'usage'].map((id) => $(`rail-tile-${id}`)!.getAttribute('aria-pressed'));
    expect([stops(), pressed()]).toEqual([['rail-tile-projects'], ['true', 'false']]);
    expect($('rail-tile-projects')!.title).toBe('Projects · Click again to collapse the panel');
    expect(await axeViolations($('sidebar')!)).toEqual([]);
    await click('rail-tile-usage');
    expect([stops(), pressed()]).toEqual([['rail-tile-usage'], ['false', 'true']]);
    expect($('rail-tile-usage')!.title).toBe('Usage · Click again to go back');
    expect(await axeViolations($('sidebar')!)).toEqual([]);
  });

  it('has every page under "...", and no tool', async () => {
    await click('rail-more');
    const rows = [...document.querySelectorAll<HTMLElement>('.shell-rail-more .ui-item-title')].map((el) => el.textContent);
    expect(rows).toEqual(['Dashboard', 'Usage', 'Automations', 'Skills', 'Custom tools']);
    const all = [...document.querySelectorAll<HTMLElement>('.shell-rail-more [data-ui-item-focus]')];
    all[0].focus();
    await press(all[0], 'ArrowDown');
    expect(document.activeElement).toBe(all[1]);
    await press(all[1], 'End');
    expect(document.activeElement).toBe(all.at(-1));
    expect(await axeViolations(document.querySelector('.shell-rail-more')!)).toEqual([]);
  });

  it('puts the "..." tile in for a page without a tile, and takes the focus out of the panel that steps aside', async () => {
    $('field-projects')!.focus();
    await run(() => { pins.openRailPage('dashboard'); });
    expect([page(), lit()]).toEqual(['dashboard', ['rail-more']]);
    expect(document.activeElement).toBe($('rail-more'));
    await click('titlebar-sidebar');
    $('field-projects')!.focus();
    await run(() => view.toggleSidePanel());
    expect(document.activeElement).toBe($('rail-more'));
    // A page that is opened from somewhere else leaves the focus there.
    await run(() => view.leaveMainViews());
    $('titlebar-search')!.focus();
    await run(() => { pins.openRailPage('usage'); });
    expect(document.activeElement).toBe($('titlebar-search'));
  });
});
