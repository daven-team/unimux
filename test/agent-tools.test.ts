// @vitest-environment jsdom
// The tools in Agent mode: the terminal of a server stands in the middle there too, the details of the panel on the right give
// the focus back, SFTP has its room; and the menus of the title bar, the first of which is the logo.
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { axeViolations, hover, mount, press, type Mounted } from './helpers/dom';
import { loadInOrder } from './helpers/load';

vi.mock('../src/renderer/src/terminals/TerminalManager', () => ({ terminals: new Proxy({}, { get: () => () => undefined }), statusLog: { size: 0 } }));

const load = (path: string) => import(/* @vite-ignore */ `../src/renderer/src/${path}`);
const checkUpdates = vi.fn(async () => undefined);
const quitApp = vi.fn();
let h: any; let store: any; let ssh: any; let right: any; let strip: any; let modes: any; let actions: any; let files: any; let sftp: any; let appMenu: any; let wanted: any; let forms: any;
let Screen: any;
let mounted: Mounted;
beforeAll(async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const never = () => new Promise(() => undefined);
  const known: Record<string, unknown> = {
    platform: 'win32', on: () => () => undefined, applyStateEdit: never, loadSnapshot: never, checkUpdates, quitApp,
    features: async () => ({ agentMode: true, library: true }), getUpdate: async () => ({ status: 'current', version: '1.3.0', currentVersion: '1.3.0' }),
  };
  vi.stubGlobal('mc', new Proxy(known, { get: (t, key) => (key in t ? t[key as string] : async () => undefined) }));
  store = await load('store');
  ssh = await load('ssh');
  right = await load('shell/rightPanelStore');
  strip = await load('workspaceStrip');
  modes = await load('shell/appModeActions');
  actions = await load('actions');
  files = await load('files');
  sftp = (await load('sftpStore')).useSftpStore;
  forms = await load('shell/formStore');
  appMenu = await load('appMenu');
  wanted = await load('agent/wantedNewChat');
  await (await load('features')).loadFeatures();
  const { TitleBar, WorkspaceTabs } = await load('components/TitleBar');
  const { StatusBar } = await load('components/StatusBar');
  const { RightPanel } = await load('shell/RightPanel');
  const { ToolStrip } = await load('shell/ToolStrip');
  const { ContextMenuHost } = await load('ui/ContextMenu');
  await loadInOrder(load, ['components/ssh/SshPanel', 'components/ssh/HostForms']);
  h = (await import('react')).createElement;
  Screen = () => h('div', null, h(TitleBar), h(WorkspaceTabs), h(RightPanel), h(ToolStrip), h(StatusBar), h(ContextMenuHost));
}, 120_000);

const host = (id: string) => ({ id, label: id, address: `${id}.lan`, port: 22, username: 'u', createdAt: 1, updatedAt: 1 });
const grid = { id: 'g', name: 'Agenci', layout: { cols: 1, rows: 1, areas: [{ col: 0, row: 0, colSpan: 1, rowSpan: 1 }] }, cells: [{ id: 'c1', name: 'Api', profileId: 'shell' }] };
const $ = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const run = (f: () => unknown) => act(async () => { await f(); });
const click = (id: string) => run(() => $(id)!.click());
const settle = () => act(async () => { await new Promise((done) => { setTimeout(done, 40); }); });
const mode = () => modes.getAppMode();
const surface = () => right.frameNow().surface;
const front = () => store.getS().projects[0].tabs.find((t: any) => t.id === store.getS().projects[0].activeTabId);
const hostsOf = (tab: any) => tab.cells.map((c: any) => c.ssh?.hostId ?? null);

beforeEach(async () => {
  checkUpdates.mockClear();
  store.setUi({ railView: null, settingsActive: false, isServerGridFront: false, modal: null });
  sftp.setState({ isOpen: false, isFront: false, connectingTo: null, keepsAside: false, isPanelCalled: false, pickerOpen: false });
  forms.useForms.setState({ open: [], front: null });
  files.useFileStore.setState({ activeFileId: null, documents: [] });
  right.useRightPanel.setState({ tab: null, lastTab: null, details: {}, isChatOpen: true, last: 'left', hidden: null, available: 1400 });
  store.useStore.setState((st: any) => ({ ready: true, s: {
    ...st.s, activeProjectId: 'p', sidebarCollapsed: false, libraryOpen: false, workspaceOrder: null, sshHosts: ['a', 'b'].map(host), sshIdentities: [], dbConnections: [],
    projects: [{ id: 'p', name: 'Sklep', path: 'C:/sklep', color: '#888', tabs: [grid], activeTabId: 'g', archive: [] }],
    settings: { ...st.s.settings, language: 'pl', appMode: 'agent', agentModeIntroDismissed: true },
  } }));
  mounted = await mount(h(Screen));
});
afterEach(async () => { await act(async () => { (await load('ui/ContextMenu')).closeMenu(); }); await mounted.unmount(); });

describe('the terminal of a server in Agent mode', () => {
  it('opens in the middle, in a tab of its own, and the chat is one click away', async () => {
    expect(surface()).toBe('agent');
    await run(() => ssh.openHostInCell('a', 'cell'));
    expect([mode(), surface(), hostsOf(front())]).toEqual(['agent', 'grid', ['a']]);
    expect(strip.currentStrip()).toEqual({ shown: [`grid:${front().id}`], active: `grid:${front().id}` });
    expect([$(`workspace-tab-${front().id}`)!.getAttribute('aria-selected'), $('workspace-tab-g')]).toEqual(['true', null]);
    // The next one stands beside it, and the grid of the agents stays as it was.
    await run(() => ssh.openHostInCell('b', 'cell'));
    expect([hostsOf(front()), store.getS().projects[0].tabs[0].cells]).toEqual([['a', 'b'], grid.cells]);
    await click('workspace-tab-chat');
    expect([mode(), surface(), strip.frontKey()]).toEqual(['agent', 'agent', null]);
    await run(() => actions.selectTab('p', front()));
    expect([mode(), surface()]).toEqual(['agent', 'grid']);
  });

  it('is gone from the middle when its tab closes, and a grid of agents still opens in CLI', async () => {
    await run(() => ssh.openHostInCell('a', 'tab'));
    await run(() => store.update((s: any) => ({ ...s, projects: [{ ...s.projects[0], tabs: [grid], activeTabId: 'g' }] })));
    expect(surface()).toBe('agent');
    await run(() => actions.focusCell('c1'));
    expect([mode(), surface()]).toEqual(['cli', 'grid']);
  });
});

describe('the panel on the right in Agent mode', () => {
  it('gives the focus back to the host whose details were closed', async () => {
    await click('right-tab-ssh');
    await vi.waitFor(async () => { await settle(); expect($('ssh-tile-a')).not.toBeNull(); }, 20_000);
    const pencil = () => $('ssh-tile-a')!.querySelector<HTMLElement>('[data-testid="ssh-host-edit"]')!;
    await act(async () => { pencil().focus(); pencil().click(); });
    await vi.waitFor(async () => { await settle(); expect($('ssh-editor')).not.toBeNull(); }, 20_000);
    expect([$('right-panel-title')!.textContent, document.querySelectorAll('.right-panel').length]).toEqual(['a', 1]);
    await act(async () => { $('right-panel-back')!.focus(); $('right-panel-back')!.click(); });
    await settle();
    expect([$('ssh-editor'), document.activeElement]).toEqual([null, pencil()]);
  });

  it('gives way to both sides of SFTP while a host is chosen there, and is back when it is called', async () => {
    right.useRightPanel.setState({ available: 900 });
    await click('right-tab-ssh');
    expect(right.frameNow().right).toBeGreaterThan(0);
    await run(() => sftp.setState({ isOpen: true, isFront: true, pickerOpen: true, isPanelCalled: false }));
    expect([surface(), right.frameNow().right]).toEqual(['sftp', 0]);
    await click('right-tab-ssh');
    expect([surface(), right.isTabShown(right.frameNow(), 'ssh')]).toEqual(['sftp', true]);
  });
});

describe('the menus of the title bar', () => {
  const ids = (id: string) => appMenu.menuItems(id).flatMap((item: any) => item.id ?? '|');

  it('the logo has the app, File the files, View the panels', () => {
    expect(ids('app')).toEqual(['news', 'check-updates', 'settings', '|', 'quit']);
    expect(ids('file')).toEqual(['new-chat', 'new-agent', '|', 'new-file', 'open-file', 'new-project', '|', 'save', 'save-as', 'close-tab']);
    expect(ids('edit').slice(-2)).toEqual(['find', 'conversations']);
    expect(ids('view').filter((id: string) => /^(sidebar|right|tool|library|team|zoom|full|max)/.test(id))).toEqual([
      'sidebar', 'right-panel', 'tool-files', 'tool-git', 'tool-db', 'tool-ssh', 'tool-monitor', 'library', 'zoom-in', 'zoom-out', 'zoom-reset', 'fullscreen',
    ]);
    store.update((s: any) => ({ ...s, settings: { ...s.settings, appMode: 'cli' } }));
    expect(ids('file')).toEqual(['new-file', 'open-file', 'new-project', 'new-folder', '|', 'save', 'save-as', 'close-tab']);
    expect(ids('view')).toEqual(expect.arrayContaining(['team', 'maximize-cell']));
  });

  it('no menu starts, ends or doubles with a line', () => {
    for (const id of appMenu.MENU_IDS) expect(ids(id).join(' '), id).not.toMatch(/^\||\|$|\| \|/);
  });

  it('a new chat from the menu asks for the agent', async () => {
    await run(() => appMenu.menuItems('file')[0].onSelect());
    expect(right.frameNow().left).toBeGreaterThan(0);
    wanted.forgetNewChat();
  });

  it('a press on the logo opens its menu, which is the first of the bar', async () => {
    const logo = $('brand-trigger')!;
    expect([logo.getAttribute('role'), logo.getAttribute('aria-label'), logo.getAttribute('aria-expanded')]).toEqual(['menuitem', 'unimux', 'false']);
    expect([...document.querySelectorAll('[role="menubar"] > [role="menuitem"]')].map((el) => (el as HTMLElement).dataset.menu)).toEqual(['app', 'file', 'edit', 'view']);
    await act(async () => { logo.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 })); });
    const labels = () => [...document.querySelectorAll('.ui-menu [role="menuitem"]')].map((el) => el.textContent);
    expect([labels(), logo.getAttribute('aria-expanded')]).toEqual([['Co nowego', 'Sprawdź aktualizacje', 'Ustawienia', 'Zakończ unimux'], 'true']);
    expect(await axeViolations(document.querySelector('.menubar')!)).toEqual([]);
    await act(async () => { [...document.querySelectorAll<HTMLElement>('.ui-menu [role="menuitem"]')][1]!.click(); });
    expect(checkUpdates).toHaveBeenCalledTimes(1);
    // By key too.
    logo.focus();
    await press(logo, 'Enter');
    expect(labels()).toHaveLength(4);
  });

  it('in a narrow window the menu of the logo has the other three in it, for the mouse and the keys', async () => {
    let isNarrow = false;
    const queries = new Set<() => void>();
    vi.stubGlobal('matchMedia', (query: string) => ({
      get matches() { return query.includes('max-width') && isNarrow; },
      addEventListener: (_: string, l: () => void) => { if (query.includes('max-width')) queries.add(l); },
      removeEventListener: (_: string, l: () => void) => queries.delete(l),
    }));
    const resize = (next: boolean) => run(() => { isNarrow = next; for (const l of [...queries]) l(); });
    await mounted.unmount();
    mounted = await mount(h(Screen));
    const titles = () => [...document.querySelectorAll('[role="menubar"] > [role="menuitem"]')].map((el) => (el as HTMLElement).dataset.menu);
    const rows = (menu: Element) => [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')].map((el) => el.dataset.action);
    const menus = () => [...document.querySelectorAll('.ui-menu')];
    const focused = () => (document.activeElement as HTMLElement).dataset.action;
    try {
      expect(titles()).toEqual(['app', 'file', 'edit', 'view']);
      // Zoomed in from the View menu by key: its title goes, and the keyboard stays in the bar.
      const view = document.querySelector<HTMLElement>('[data-menu="view"]')!;
      view.focus();
      await press(view, 'Enter');
      expect(menus()).toHaveLength(1);
      view.focus();
      await resize(true);
      const logo = $('brand-trigger')!;
      expect([titles(), menus().length, document.activeElement]).toEqual([['app'], 0, logo]);

      await press(logo, 'Enter');
      expect(rows(menus()[0])).toEqual(['file', 'edit', 'view', 'news', 'check-updates', 'settings', 'quit']);
      await vi.waitFor(() => expect(focused()).toBe('file'));
      // Right opens the menu that is chosen, Left goes back out of it.
      await press(document.activeElement!, 'ArrowDown');
      await press(document.activeElement!, 'ArrowDown');
      await press(document.activeElement!, 'ArrowRight');
      expect(rows(menus()[1])).toEqual(appMenu.menuItems('view').flatMap((item: any) => item.id ?? []));
      await vi.waitFor(() => expect(focused()).toBe('sidebar'));
      await press(document.activeElement!, 'ArrowRight');
      expect([menus().length, focused()]).toEqual([2, 'sidebar']);
      await press(document.activeElement!, 'ArrowLeft');
      expect([menus().length, focused()]).toEqual([1, 'view']);
      await hover(menus()[0].querySelector('[data-action="edit"]')!);
      expect(rows(menus()[1])).toContain('selectAll');

      await resize(false);
      expect([titles(), menus().length]).toEqual([['app', 'file', 'edit', 'view'], 0]);
    } finally {
      vi.stubGlobal('matchMedia', undefined);
    }
  });
});
