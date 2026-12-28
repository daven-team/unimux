// @vitest-environment jsdom
// One rule for the left rail (1.3.0): a tool opens beside the work (in CLI mode in the left panel, in Agent mode in the right one), a page takes the whole width. The panel
// steps aside for a page and is back as it was (components/Sidebar.tsx, shell/railView.ts, the button in TitleBar.tsx).
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { axeViolations, mount, press, typeInto, type Mounted } from './helpers/dom';

const TOOLS = ['projects', 'agents', 'files', 'git', 'db', 'ssh', 'monitor'];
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

const PINS = { cli: { usage: true, workflows: true, mcpServers: true, library: true }, agent: { usage: true, library: true } };
beforeEach(async () => {
  sftp.setState({ isOpen: false, isFront: false });
  store.setUi({ ...view.NO_PAGE, settingsActive: false, settingsTabOpen: false, sidebarView: 'files', palette: false });
  store.useStore.setState((st: any) => ({ ready: true, s: {
    ...st.s, activeProjectId: 'p', sidebarCollapsed: false, libraryOpen: false,
    projects: [{ id: 'p', name: 'Shop', path: 'C:/shop', color: '#888', tabs: [], activeTabId: null, archive: [] }],
    settings: { ...st.s.settings, language: 'en', appMode: 'cli', agentModeIntroDismissed: true, showAiUsage: false, railPins: PINS },
  } }));
  right.useRightPanel.setState({ tab: null, agentTab: null, teamOf: null, details: {}, isChatOpen: false, last: 'left', pageLast: 'left', hidden: null, available: 1400 });
  mounted = await mount(h(Window));
});
afterEach(async () => { await mounted?.unmount(); mounted = null; });

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.querySelector<T>(`[data-testid="${id}"]`);
const click = (id: string) => act(async () => { $(id)!.click(); });
const run = (f: () => void) => act(async () => { f(); });
const lit = () => [...document.querySelectorAll<HTMLElement>('.rail-tile.on')].map((el) => el.dataset.testid);
const page = () => store.getUi().railView;
/** Which panel shows; one that stepped aside does not. */
const shownPanel = () => TOOLS.find((id) => { const el = $(`side-panel-${id}`); return el && !el.classList.contains('is-aside') && !el.hasAttribute('inert'); }) ?? null;
const foldedLook = () => $('sidebar')!.classList.contains('collapsed');
const button = () => $('titlebar-sidebar')!.getAttribute('aria-pressed');

describe('a page takes the whole width', () => {
  it('sends the panel aside and brings the same one back, with what was typed and the stored fold untouched', async () => {
    await typeInto($<HTMLInputElement>('field-files')!, 'read me');
    const panel = $('side-panel-files');
    await click('rail-tile-usage');
    expect([page(), shownPanel(), foldedLook(), button(), lit()]).toEqual(['usage', null, true, 'false', ['rail-tile-usage']]);
    expect(store.getS().sidebarCollapsed).toBe(false);
    expect($('side-panel-files')).toBe(panel);
    // From page to page the panel does not come up in between.
    await click('rail-tile-workflows');
    expect([page(), shownPanel(), lit()]).toEqual(['workflows', null, ['rail-tile-workflows']]);
    // The tile of the page closes it.
    await click('rail-tile-workflows');
    expect([page(), shownPanel(), foldedLook(), button(), lit()]).toEqual([null, 'files', false, 'true', ['rail-tile-files']]);
    expect($('side-panel-files')).toBe(panel);
    expect($<HTMLInputElement>('field-files')!.value).toBe('read me');
    expect(store.getS().sidebarCollapsed).toBe(false);
  });

  it('leaves a folded panel folded', async () => {
    await click('rail-tile-files');
    expect([shownPanel(), store.getS().sidebarCollapsed, lit()]).toEqual([null, true, []]);
    await click('rail-tile-usage');
    await click('rail-tile-usage');
    expect([page(), shownPanel(), store.getS().sidebarCollapsed]).toEqual([null, null, true]);
  });

  it('gives way to a tool, a project and the other mode', async () => {
    await click('rail-tile-usage');
    await click('rail-tile-git');
    expect([page(), shownPanel(), lit()]).toEqual([null, 'git', ['rail-tile-git']]);
    await click('rail-tile-usage');
    await run(() => actions.switchProject('p'));
    expect([page(), shownPanel()]).toEqual([null, 'git']);
    await click('rail-tile-usage');
    await click('mode-switch-agent');
    expect([page(), modes.getAppMode(), shownPanel()]).toEqual([null, 'agent', 'agents']);
    await click('rail-tile-usage');
    await run(() => shortcuts.runShortcut('mode.toggle'));
    expect([page(), modes.getAppMode(), shownPanel()]).toEqual([null, 'cli', 'git']);
  });

  it('gives way to a click on the mode that is chosen already', async () => {
    await click('rail-tile-usage');
    await click('mode-switch-cli');
    expect([page(), shownPanel(), store.getS().settings.appMode]).toEqual([null, 'files', 'cli']);
  });

  it('goes back to SFTP or Settings when it was opened there, also over another page', async () => {
    await run(() => sftp.setState({ isOpen: true, isFront: true }));
    expect(strip.frontKey()).toBe('sftp');
    await click('rail-tile-usage');
    expect(strip.frontKey()).toBeNull();
    await click('rail-tile-workflows');
    await click('rail-tile-workflows');
    expect([page(), strip.frontKey(), shownPanel()]).toEqual([null, 'sftp', 'files']);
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
    expect([page(), shownPanel(), $<HTMLInputElement>('form')!.value]).toEqual([null, 'files', 'typed']);
  });

  it('gives way to a new project folder once it has a name, and stays when that is cancelled', async () => {
    await click('rail-tile-files');
    await click('rail-tile-usage');
    await typeInto($<HTMLInputElement>('field-usage')!, 'search me');
    const ask = async (name: string | null) => {
      await run(() => { void actions.createProjectFolder(); });
      expect([page(), store.getS().sidebarCollapsed]).toEqual(['usage', true]);
      await run(() => { if (name === null) store.closeDialog(); else store.getUi().dialog.onSubmit(name); });
    };
    await ask(null);
    expect([page(), store.getS().sidebarCollapsed, store.getUi().sidebarView, $<HTMLInputElement>('field-usage')!.value]).toEqual(['usage', true, 'files', 'search me']);
    await ask('Clients');
    expect([page(), shownPanel(), store.getS().projectFolders.map((f: any) => f.name)]).toEqual([null, 'projects', ['Clients']]);
  });

  it('goes back to the app mode it was opened from, when the page is one of the other mode', async () => {
    const at = () => [page(), modes.getAppMode(), shownPanel()];
    await run(() => { pins.setRailPinned('agent', 'skills', true); pins.openRailPage('skills'); });
    expect(at()).toEqual(['skills', 'agent', null]);
    await click('rail-tile-skills');
    expect(at()).toEqual([null, 'cli', 'files']);
    // Over other pages it is the mode of before the first one, and the panel comes back too.
    await click('rail-tile-ssh');
    await run(() => { pins.setRailPinned('agent', 'skills', false); pins.openRailPage('usage'); pins.openRailPage('workflows'); pins.openRailPage('skills'); });
    expect(at()).toEqual(['skills', 'agent', null]);
    await click('rail-more');
    await click('rail-more-skills');
    expect(at()).toEqual([null, 'cli', 'ssh']);
    await run(() => pins.setRailPinned('agent', 'skills', true));
    // The mode the user chooses on the page stays, also for the next page.
    await run(() => { pins.openRailPage('skills'); });
    await click('rail-tile-agents');
    await run(() => { pins.openRailPage('skills'); });
    await click('rail-tile-skills');
    expect(at()).toEqual([null, 'agent', 'agents']);
    await run(() => modes.chooseAppMode('cli'));
  });
});

describe('a page without a tile', () => {
  beforeEach(() => run(() => {
    store.update((st: any) => ({ ...st, sidebarCollapsed: true, settings: { ...st.settings, railPins: { agent: { schedule: false, workflows: false, skills: false } } } }));
  }));

  it.each(['cli', 'agent'])('is closed by its row under "...", which leaves a folded panel folded (%s)', async (mode) => {
    await run(() => modes.setAppMode(mode));
    for (const id of ['usage', 'workflows', 'mcpServers', ...(mode === 'agent' ? ['skills'] : [])]) {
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

  it('has a row while it is in front in the other mode, where it cannot be pinned', async () => {
    await click('rail-more');
    expect($('rail-more-skills')).toBeNull();
    await click('rail-more');
    await run(() => view.openRailView('skills'));
    await click('rail-more');
    expect([!!$('rail-more-skills'), $('rail-more-skills-pin'), !!$('rail-more-usage-pin')]).toEqual([true, null, true]);
    await click('rail-more-skills');
    expect([page(), modes.getAppMode()]).toEqual([null, 'cli']);
  });

  it('is not the only thing its row closes: an open panel without a tile folds the same way', async () => {
    await click('rail-more');
    await click('rail-more-monitor');
    expect([shownPanel(), lit()]).toEqual(['monitor', ['rail-more']]);
    await click('rail-more');
    expect($('rail-more-monitor')!.textContent).toContain('Click again to collapse the panel');
    await click('rail-more-monitor');
    expect([shownPanel(), store.getS().sidebarCollapsed, lit()]).toEqual([null, true, []]);
  });
});

describe('the side panel button on a page', () => {
  it('shows the panel beside this page only, and never changes the stored fold', async () => {
    await typeInto($<HTMLInputElement>('field-files')!, 'read me');
    await click('rail-tile-usage');
    await click('titlebar-sidebar');
    expect([page(), shownPanel(), foldedLook(), button(), lit()]).toEqual(['usage', 'files', false, 'true', ['rail-tile-usage']]);
    await run(() => shortcuts.runShortcut('sidebar.toggle'));
    expect([shownPanel(), button()]).toEqual([null, 'false']);
    await click('titlebar-sidebar');
    await click('rail-tile-workflows');
    expect([page(), shownPanel(), button()]).toEqual(['workflows', null, 'false']);
    // Opened again, the first page is a new one.
    await click('rail-tile-usage');
    expect([page(), shownPanel()]).toEqual(['usage', null]);
    await click('rail-tile-usage');
    expect([store.getS().sidebarCollapsed, shownPanel(), $<HTMLInputElement>('field-files')!.value]).toEqual([false, 'files', 'read me']);
  });

  it('shows a folded panel beside the page, which is folded again with the work', async () => {
    await click('titlebar-sidebar');
    expect([store.getS().sidebarCollapsed, button()]).toEqual([true, 'false']);
    await click('rail-tile-usage');
    // Never called back, it is not there at all.
    expect($('side-panel-files')).toBeNull();
    await click('titlebar-sidebar');
    expect([shownPanel(), store.getS().sidebarCollapsed]).toEqual(['files', true]);
    // Hidden again it keeps what was typed, also over another page and under Settings, for as long as a page is open.
    await typeInto($<HTMLInputElement>('field-files')!, 'search me');
    await click('titlebar-sidebar');
    expect([shownPanel(), button()]).toEqual([null, 'false']);
    await click('rail-tile-workflows');
    await run(() => store.setUi({ settingsTabOpen: true, settingsActive: true }));
    expect([shownPanel(), foldedLook()]).toEqual([null, true]);
    await run(() => store.setUi({ settingsActive: false }));
    await click('titlebar-sidebar');
    expect([shownPanel(), $<HTMLInputElement>('field-files')!.value]).toEqual(['files', 'search me']);
    await click('rail-tile-workflows');
    expect([page(), shownPanel(), $('side-panel-files'), store.getS().sidebarCollapsed]).toEqual([null, null, null, true]);
  });

  it('brings the panel back beside Settings too, for as long as they are in front', async () => {
    await run(() => store.setUi({ settingsTabOpen: true, settingsActive: true }));
    expect([shownPanel(), lit()]).toEqual([null, []]);
    await click('titlebar-sidebar');
    expect([shownPanel(), store.getS().sidebarCollapsed, store.getUi().pagePanel]).toEqual(['files', false, 'settings']);
    await run(() => store.setUi({ settingsActive: false }));
    await run(() => store.setUi({ settingsActive: true }));
    expect(shownPanel()).toBeNull();
    // A tool opens beside the work, so it goes back there.
    await click('rail-tile-git');
    expect([shownPanel(), store.getUi().settingsActive]).toEqual(['git', false]);
  });
});

describe('one home for the tools', () => {
  const agentMode = () => run(() => store.update((s: any) => ({ ...s, settings: { ...s.settings, appMode: 'agent' } })));
  const tab = () => { const { right: width, view: now } = right.frameNow(); return width > 0 ? now.tab : null; };

  it.each([false, true])('is the right panel in Agent mode, and the agents stay on the left (a chat: %s)', async (isChatOpen) => {
    await agentMode();
    await run(() => right.setChatOpen(isChatOpen));
    expect(TOOLS.filter((id) => $(`rail-tile-${id}`))).toEqual(['agents']);
    for (const id of ['files', 'git', 'db', 'ssh', 'monitor']) {
      await click(`right-tab-${id}`);
      expect([tab(), shownPanel(), lit()], id).toEqual([id, 'agents', ['rail-tile-agents', `right-tab-${id}`]]);
    }
    await click('right-tab-monitor');
    expect([tab(), shownPanel(), lit()]).toEqual([null, 'agents', ['rail-tile-agents']]);
  });

  it('is the left panel in CLI, which has no strip', async () => {
    await click('rail-tile-git');
    expect([tab(), shownPanel(), $('tool-strip')]).toEqual([null, 'git', null]);
  });

  it('is where the palette and the menu open it, in the mode the user is in', async () => {
    const { openSidebarPanel } = await load('panelActions');
    const { menuItems } = await load('appMenu');
    await agentMode();
    await run(() => openSidebarPanel('monitor'));
    expect([modes.getAppMode(), tab(), shownPanel()]).toEqual(['agent', 'monitor', 'agents']);
    await run(() => menuItems('view').find((item: any) => item.id === 'tool-ssh').onSelect());
    expect([modes.getAppMode(), tab()]).toEqual(['agent', 'ssh']);
    await click('mode-switch-cli');
    await run(() => menuItems('view').find((item: any) => item.id === 'tool-ssh').onSelect());
    expect([modes.getAppMode(), tab(), shownPanel()]).toEqual(['cli', null, 'ssh']);
  });

  it('goes back from a page to the work first', async () => {
    await agentMode();
    await click('rail-tile-usage');
    expect($('tool-strip')).not.toBeNull();
    await click('right-tab-files');
    expect([page(), tab()]).toEqual([null, 'files']);
  });

  it('has the Library beside a page, which stays', async () => {
    await agentMode();
    await click('rail-tile-usage');
    await click('right-tab-library');
    expect([page(), tab(), lit()]).toEqual(['usage', 'library', ['rail-tile-usage', 'right-tab-library']]);
    await click('right-tab-library');
    expect([page(), tab()]).toEqual(['usage', null]);
  });

  it('draws no tile for a saved pin of a tool, and keeps the pin', async () => {
    const agent = { ...PINS.agent, db: true, git: false };
    await run(() => store.update((s: any) => ({ ...s, settings: { ...s.settings, appMode: 'agent', railPins: { ...PINS, agent } } })));
    expect([$('rail-tile-db'), $('right-tab-git') !== null]).toEqual([null, true]);
    await run(() => pins.setRailPinned('agent', 'usage', false));
    expect(store.getS().settings.railPins.agent).toMatchObject({ db: true, git: false, usage: false });
  });
});

describe('the panels of the two modes', () => {
  const at = () => { const { page: front, left, right: width, view: now } = right.frameNow(); return { page: front, left: left > 0 ? shownPanel() : null, right: width > 0 ? now.tab : null }; };
  beforeEach(() => run(() => right.setChatOpen(true)));

  it('are each as the user left them', async () => {
    await click('mode-switch-agent');
    expect(at()).toEqual({ page: null, left: 'agents', right: null });
    await click('right-tab-db');
    await click('mode-switch-cli');
    expect(at()).toEqual({ page: null, left: 'files', right: null });
    await click('rail-tile-git');
    await click('mode-switch-agent');
    expect(at()).toEqual({ page: null, left: 'agents', right: 'db' });
    await click('mode-switch-cli');
    expect(at()).toEqual({ page: null, left: 'git', right: null });
  });

  it('opens nothing beside a page of Agent mode, whose way back leads to the panel of CLI', async () => {
    await run(() => pins.openRailPage('skills'));
    expect(at()).toEqual({ page: 'skills', left: null, right: null });
    await run(() => view.closeRailPage());
    expect(at()).toEqual({ page: null, left: 'files', right: null });
  });
});

describe('the tasks of the agents', () => {
  const task = (id: string, status: string, projectId = 'p') => ({ id, projectId, cellId: 'c', title: id, prompt: id, status, delivery: 'native', createdAt: 1, updatedAt: 1 });
  const give = (tasks: unknown[]) => run(() => store.update((s: any) => ({ ...s, automation: { ...s.automation, tasks } })));
  const tabs = () => right.frameNow().view.tabs;
  afterEach(async () => { await give([]); });

  it('are a tab of the right panel only where there are any, counted on its button', async () => {
    expect([tabs().includes('team'), $('team-count')]).toEqual([false, null]);
    await give([task('a', 'queued', 'other')]);
    expect([tabs().includes('team'), $('team-count')], 'of another project').toEqual([false, null]);
    await give([task('a', 'queued'), task('b', 'in_progress'), task('c', 'completed')]);
    expect([tabs().includes('team'), $('team-count')!.textContent, $('titlebar-right-panel')!.getAttribute('aria-label')!.endsWith(', Open tasks: 2')]).toEqual([true, '2', true]);
    await click('titlebar-right-panel');
    expect(right.frameNow().view.tab, 'the button leads to what it counts').toBe('team');
    await give([task('c', 'completed')]);
    expect([tabs().includes('team'), $('team-count')], 'never a zero').toEqual([true, null]);
  });

  it('do not take the button of the panel once they are done: it opens the first tab, over a query its history', async () => {
    await give([task('c', 'completed')]);
    await click('titlebar-right-panel');
    expect([tabs().includes('team'), right.frameNow().view.tab]).toEqual([true, tabs()[0]]);
    expect(tabs()[0]).toBe('library');
    await run(() => right.closeRight());
    await run(() => right.setSlot(right.HISTORY_SLOT, document.createElement('div')));
    try {
      await click('titlebar-right-panel');
      expect(right.frameNow().view.tab).toBe('history');
    } finally { await run(() => right.setSlot(right.HISTORY_SLOT, null)); }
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
    expect(shownPanel()).toBe('files');
    await click('titlebar-right-panel');
    expect([shownPanel(), right.frameNow().right > 0, button()]).toEqual([null, true, 'false']);
    await click('titlebar-right-panel');
    expect([shownPanel(), right.frameNow().right, store.getS().sidebarCollapsed]).toEqual(['files', 0, false]);
    await click('titlebar-right-panel');
    await click('titlebar-sidebar');
    expect([shownPanel(), right.frameNow().aside, store.getS().libraryOpen]).toEqual(['files', 'right', true]);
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

describe('the two groups', () => {
  const tiles = (group: string) => [...$(group)!.querySelectorAll<HTMLElement>('.rail-tile')].map((el) => el.dataset.testid!.slice('rail-tile-'.length));

  it('has the tools, a line and the pages, without the Library, which is in the right panel', async () => {
    expect(tiles('rail-tools')).toEqual(['projects', 'files', 'git', 'db', 'ssh']);
    expect(tiles('rail-pages')).toEqual(['usage', 'workflows', 'mcpServers']);
    expect([...$('rail-tiles')!.children].map((el) => (el as HTMLElement).dataset.testid)).toEqual(['rail-tools', 'rail-divider', 'rail-pages', 'rail-more']);
    expect([$('rail-tools')!.getAttribute('aria-label'), $('rail-pages')!.getAttribute('aria-label')]).toEqual(['Panels', 'Pages']);
    const toggle = $('titlebar-right-panel')!;
    expect([toggle.getAttribute('aria-label'), toggle.getAttribute('aria-pressed')]).toEqual(['Right panel (Ctrl+Alt+B)', 'false']);
    await click('titlebar-right-panel');
    expect([toggle.getAttribute('aria-pressed'), store.getS().libraryOpen, lit()]).toEqual(['true', true, ['rail-tile-files']]);
    await run(() => shortcuts.runShortcut('rightPanel.toggle'));
    expect([toggle.getAttribute('aria-pressed'), store.getS().libraryOpen]).toEqual(['false', false]);
    // A page that was unpinned with the last tile of its group takes the line with it.
    await run(() => { for (const id of ['usage', 'workflows', 'mcpServers']) pins.setRailPinned('cli', id, false); });
    expect([$('rail-divider'), $('rail-pages')]).toEqual([null, null]);
  });

  it('is one toolbar for the arrows, and says what is open to a screen reader', async () => {
    const at = () => (document.activeElement as HTMLElement).dataset.testid;
    $('rail-tile-ssh')!.focus();
    await press(document.activeElement!, 'ArrowDown');
    expect(at()).toBe('rail-tile-usage');
    await press(document.activeElement!, 'ArrowUp');
    expect(at()).toBe('rail-tile-ssh');
    await press(document.activeElement!, 'End');
    expect(at()).toBe('rail-more');
    const stops = () => [...document.querySelectorAll<HTMLElement>('.rail-tile')].filter((el) => el.tabIndex === 0).map((el) => el.dataset.testid);
    expect(stops()).toEqual(['rail-tile-files']);
    expect($('rail-tile-files')!.getAttribute('aria-selected')).toBe('true');
    expect(await axeViolations($('sidebar')!)).toEqual([]);
    await click('rail-tile-usage');
    expect(stops()).toEqual(['rail-tile-usage']);
    expect([$('rail-tile-usage')!.getAttribute('aria-pressed'), $('rail-tile-files')!.getAttribute('aria-selected')]).toEqual(['true', 'false']);
    expect($('rail-tile-usage')!.title).toBe('Usage · Click again to go back');
    expect(await axeViolations($('sidebar')!)).toEqual([]);
    await click('rail-tile-ssh');
    expect([page(), shownPanel(), $('rail-tile-ssh')!.getAttribute('aria-selected')]).toEqual([null, 'ssh', 'true']);
    expect(await axeViolations($('sidebar')!)).toEqual([]);
  });

  it('has the same groups with headings under "...", and one list for the arrows', async () => {
    await click('rail-more');
    const rows = (group: string) => [...$(`rail-more-group-${group}`)!.querySelectorAll<HTMLElement>('.ui-item-title')].map((el) => el.textContent);
    expect(rows('tools')).toEqual(['Files', 'Git', 'Databases', 'SSH', 'Monitor']);
    expect(rows('pages')).toEqual(['Dashboard', 'Usage', 'Automations', 'Custom tools']);
    expect(['tools', 'pages'].map((group) => $(`rail-more-group-${group}`)!.firstElementChild!.textContent)).toEqual(['Panels', 'Pages']);
    const all = [...document.querySelectorAll<HTMLElement>('.shell-rail-more [data-ui-item-focus]')];
    all[5].focus();
    await press(all[5], 'ArrowDown');
    expect(document.activeElement).toBe(all[6]);
    await press(all[6], 'ArrowUp');
    expect(document.activeElement).toBe(all[5]);
    await press(all[5], 'End');
    expect(document.activeElement).toBe(all.at(-1));
    expect(await axeViolations(document.querySelector('.shell-rail-more')!)).toEqual([]);
  });

  it('puts the "..." tile in for a page without a tile, and takes the focus out of the panel that steps aside', async () => {
    $('field-files')!.focus();
    await run(() => { pins.openRailPage('dashboard'); });
    expect([page(), lit()]).toEqual(['dashboard', ['rail-more']]);
    expect(document.activeElement).toBe($('rail-more'));
    await click('titlebar-sidebar');
    $('field-files')!.focus();
    await run(() => view.toggleSidePanel());
    expect(document.activeElement).toBe($('rail-more'));
    // A page that is opened from somewhere else leaves the focus there.
    await run(() => view.leaveMainViews());
    $('titlebar-search')!.focus();
    await run(() => { pins.openRailPage('usage'); });
    expect(document.activeElement).toBe($('titlebar-search'));
  });
});
