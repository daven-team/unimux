// @vitest-environment jsdom
// The SFTP tab: this computer and the server side by side, one of them at a time where both have no room; the list of hosts until
// one is connected; the filter, the columns and the transfers in the foot; and the question before the tab closes with work under way.
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { axeViolations, mount, press, typeInto, type Mounted } from './helpers/dom';

vi.mock('../src/renderer/src/terminals/TerminalManager', () => ({ terminals: new Proxy({}, { get: () => () => undefined }), statusLog: { size: 0 } }));

const load = (path: string) => import(/* @vite-ignore */ `../src/renderer/src/${path}`);
const entry = (dir: string, name: string, sep: string, kind = 'file') => ({ name, path: `${dir}${dir.endsWith(sep) ? '' : sep}${name}`, kind, size: 1200, mtime: Date.UTC(2026, 11, 1), permissions: 'rw-r--r--', owner: 'deploy' });
const connect = vi.fn(async (_hostId: string) => ({ ok: true, sessionId: 's1' }));
const disconnect = vi.fn(async () => ({ ok: true }));
const enqueue = vi.fn(async (_queue: string | null, _request: { direction: string; sources: string[]; targetDir: string }) => ({ ok: true }));
let width = 1000;
const resized = new Set<() => void>();
let h: any; let store: any; let sftp: any; let sftpStore: any; let forms: any; let strip: any; let Screen: any;
let mounted: Mounted;
beforeAll(async () => {
  vi.stubGlobal('ResizeObserver', class { cb: () => void; constructor(cb: () => void) { this.cb = cb; } observe() { resized.add(this.cb); } unobserve() {} disconnect() { resized.delete(this.cb); } });
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => width });
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 400 });
  if (!globalThis.CSS?.escape) vi.stubGlobal('CSS', { escape: (text: string) => text });
  const known: Record<string, unknown> = {
    platform: 'win32', on: () => () => undefined, applyStateEdit: () => new Promise(() => undefined), loadSnapshot: () => new Promise(() => undefined),
    localFs: {
      roots: async () => ({ home: 'C:\\Users\\ala', drives: ['C:\\', 'D:\\'] }),
      list: async (path: string) => ({ ok: true, value: { path, truncated: false, entries: [entry(path, 'src', '\\', 'dir'), entry(path, 'notes.txt', '\\'), entry(path, 'app.log', '\\')] } }),
    },
    sftp: {
      connect, disconnect, enqueue, viewOpened: () => undefined, viewClosed: () => undefined, sessions: async () => ({ sessions: [], prompts: [] }), realpath: async () => ({ ok: true, value: '/home/deploy' }),
      list: async (_id: string, path: string) => ({ ok: true, value: { path, truncated: false, entries: [entry(path, 'www', '/', 'dir'), entry(path, 'app.conf', '/'), entry(path, 'zebra.txt', '/')] } }),
    },
  };
  vi.stubGlobal('mc', new Proxy(known, { get: (t, key) => (key in t ? t[key as string] : async () => undefined) }));
  store = await load('store');
  sftp = await load('sftp');
  sftpStore = (await load('sftpStore')).useSftpStore;
  forms = (await load('shell/formStore')).useForms;
  strip = await load('workspaceStrip');
  const { SftpView } = await load('components/sftp/SftpView');
  const { WorkspaceTabs } = await load('components/TitleBar');
  const { ContextMenuHost } = await load('ui');
  h = (await import('react')).createElement;
  Screen = () => h('div', null, h(WorkspaceTabs), h('div', { id: 'view' }, h(SftpView)), h(ContextMenuHost));
}, 120000);

const HOST = { port: 22, username: 'deploy', createdAt: 1, updatedAt: 1 };
const HOSTS = [{ ...HOST, id: 'w1', label: 'web-1', address: '10.0.0.4', group: 'production' }, { ...HOST, id: 'pi', label: 'pi', address: 'pi.lan' }];
const session = (patch = {}) => ({ id: 's1', hostId: 'w1', state: 'connected', phase: 'connected', since: 1, path: '/var', ...patch });
const EMPTY = { isOpen: true, isFront: true, sessionId: null, hostId: null, session: null, prompt: null, pickerOpen: false, connectingTo: null, keepsAside: false, isPanelCalled: false, remoteGoto: null, transfers: [], preparing: [], transfersOpen: false, transferRun: new Set() };
const show = async (patch: object, at = 1000) => {
  width = at;
  store.setUi({ dialog: null, settingsActive: false, railView: null });
  store.useStore.setState((st: any) => ({ ready: true, s: { ...st.s, settings: { ...st.s.settings, language: 'pl' }, libraryOpen: false, projects: [], sshHosts: HOSTS, sftp: { remotePaths: {} } } }));
  forms.setState({ open: [], front: null });
  sftpStore.setState({ ...EMPTY, ...patch });
  mounted = await mount(h(Screen));
  await act(async () => { await new Promise((done) => setTimeout(done)); });
};
const connected = { sessionId: 's1', hostId: 'w1', session: session() };
beforeEach(() => { localStorage.clear(); for (const f of [connect, disconnect, enqueue]) f.mockClear(); });
afterEach(() => mounted.unmount());

const $ = (id: string, root: ParentNode = document) => root.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const pane = (side: 'local' | 'remote') => $(`sftp-pane-${side}`)!;
const names = (side: 'local' | 'remote') => [...pane(side).querySelectorAll<HTMLElement>('.sftp-row[data-name]')].map((el) => el.dataset.name);
const click = (el: HTMLElement | null, init: MouseEventInit = {}) => act(async () => { el!.dispatchEvent(new MouseEvent('click', { bubbles: true, ...init })); });
const run = (f: () => unknown) => act(async () => { await f(); });
const resize = (to: number) => run(() => { width = to; for (const cb of [...resized]) cb(); });
const menu = () => [...document.querySelectorAll<HTMLElement>('.ui-menu__item')].map((el) => el.querySelector('.ui-menu__label')?.textContent ?? el.textContent);
const item = (text: string) => [...document.querySelectorAll<HTMLElement>('.ui-menu__item')].find((el) => (el.textContent ?? '').startsWith(text))!;
const transfer = (state: string, id = 't1') => ({ id, sessionId: 's1', batchId: 'b', direction: 'upload', source: 'C:\\a', target: '/a', name: id, bytesTotal: 10, bytesDone: 5, speed: 1, state, error: state === 'failed' ? 'failed' : undefined });

describe('the tab', () => {
  it('stands in the strip under the name of its host, and leaves with its connection', async () => {
    await show(connected);
    expect([$('tab-label', $('workspace-tab-sftp')!)!.textContent, $('workspace-tab-sftp')!.getAttribute('aria-selected'), strip.frontKey()]).toEqual(['SFTP · web-1', 'true', 'sftp']);
    expect(store.getS().workspaceOrder ?? []).not.toContain('sftp');
    await click($('tab-close', $('workspace-tab-sftp')!));
    expect([disconnect.mock.calls, sftpStore.getState().isOpen, $('workspace-tab-sftp')]).toEqual([[['s1']], false, null]);
  });

  it('asks before it closes over running transfers, and they go on with "Anuluj"', async () => {
    await show({ ...connected, transfers: [transfer('running')] });
    await click($('tab-close', $('workspace-tab-sftp')!));
    expect(store.getUi().dialog.title).toBe('Rozłączyć i przerwać transfery?');
    await run(() => store.getUi().dialog.onChoose(null));
    expect([disconnect.mock.calls.length, sftpStore.getState().isOpen, sftpStore.getState().sessionId]).toEqual([0, true, 's1']);
    await click($('tab-close', $('workspace-tab-sftp')!));
    await run(() => store.getUi().dialog.onChoose('yes'));
    expect([disconnect.mock.calls, sftpStore.getState().isOpen]).toEqual([[['s1']], false]);
  });

  it('asks as well while the folders of a transfer are still being walked, also before another host', async () => {
    await show({ ...connected, preparing: [{ batchId: 'b', queue: 's1', sources: 1 }] });
    await click($('tab-close', $('workspace-tab-sftp')!));
    expect(store.getUi().dialog?.title).toBe('Rozłączyć i przerwać transfery?');
    await run(() => store.getUi().dialog.onChoose(null));
    await run(() => { void sftp.connectSftp('pi'); });
    expect([store.getUi().dialog?.title, connect.mock.calls.length, disconnect.mock.calls.length]).toEqual([expect.stringContaining('Przerwać'), 0, 0]);
    await run(() => store.getUi().dialog.onChoose(null));
  });

  it('a host opened while the old connection still ends keeps its tab and its connection', async () => {
    let end: () => void = () => undefined;
    disconnect.mockImplementationOnce(() => new Promise((resolve) => { end = () => resolve({ ok: true }); }));
    connect.mockImplementationOnce(async () => ({ ok: true, sessionId: 's2' }));
    await show(connected);
    await click($('tab-close', $('workspace-tab-sftp')!));
    expect($('workspace-tab-sftp')).toBeNull();
    await run(() => sftp.openSftp({ hostId: 'pi' }));
    await run(() => end());
    const { isOpen, sessionId, hostId } = sftpStore.getState();
    expect([isOpen, sessionId, hostId]).toEqual([true, 's2', 'pi']);
  });

  it('goes behind another page and comes back as it was', async () => {
    await show(connected);
    await run(() => store.setUi({ railView: 'usage' }));
    expect([strip.frontKey(), sftp.sftpVisible()]).toEqual([null, false]);
    await click($('workspace-tab-sftp'));
    expect([store.getUi().railView, sftp.sftpVisible(), disconnect.mock.calls.length]).toEqual([null, true, 0]);
  });
});

describe('without a connection', () => {
  it('the side of the server is the list of hosts, and Enter connects the one marked', async () => {
    await show({});
    expect([$('tab-label', $('workspace-tab-sftp')!)!.textContent, $('sftp-host-name')!.textContent]).toEqual(['SFTP', 'Wybierz host']);
    const options = () => [...document.querySelectorAll<HTMLElement>('[data-testid="sftp-host-option"]')].map((el) => el.dataset.hostId);
    expect([options(), names('local').length]).toEqual([['w1', 'pi'], 3]);
    expect(await axeViolations(document.getElementById('view')!)).toEqual([]);
    const search = $('sftp-picker-search')!.querySelector('input') ?? $('sftp-picker-search') as HTMLInputElement;
    await press(search, 'ArrowDown');
    await press(search, 'ArrowDown');
    await press(search, 'Enter');
    expect(connect.mock.calls.map((call) => call[0])).toEqual(['pi']);
  });

  /** Whether the SSH panel was there after every change `work` makes, in a window with no room for it beside both sides. */
  const panelDuring = async (work: () => unknown) => {
    const frames = await load('shell/rightPanelStore');
    const seen: boolean[] = [];
    const leave = frames.subscribeFrame(() => seen.push(frames.frameNow().right > 0));
    await run(work);
    leave();
    return { seen: [...new Set(seen)], now: frames.frameNow().right > 0 };
  };

  it('where one side fits, the list stands alone, and the SSH panel with the same hosts is back when it is called', async () => {
    const frames = await load('shell/rightPanelStore');
    const panel = () => frames.frameNow().right > 0;
    frames.openRight('ssh');
    frames.useRightPanel.setState({ available: 800 });
    await show({}, 500);
    await run(() => sftp.openSftp({ picker: true }));
    expect(panel()).toBe(false);
    await run(() => frames.useRightPanel.setState({ available: 1400 }));
    expect(panel()).toBe(true);
    await run(() => frames.useRightPanel.setState({ available: 800 }));
    // It does not come back by itself over the files of the host that was chosen.
    expect(await panelDuring(() => sftp.connectSftp('w1'))).toEqual({ seen: [false], now: false });
    await run(() => sftpStore.setState({ session: session() }));
    expect(panel()).toBe(false);
    await run(() => frames.toggleRightPanel());
    expect(panel()).toBe(true);
    await run(() => sftp.openSftp({ picker: true }));
    expect(panel()).toBe(false);
    await run(() => frames.openRight('files'));
    expect(panel()).toBe(true);
  });

  // 88 px of rail and strip and 228 of the list: both sides need 640 of the rest.
  it.each([[800, 0, true], [860, 0, true], [955, 0, true], [956, 228, true], [700, 0, false]])('the list of projects does not take the room the SSH panel gave: at %i px it is %i px wide', async (available, left, hasBoth) => {
    const frames = await load('shell/rightPanelStore');
    const { toggleSidePanel } = await load('shell/railView');
    await run(() => store.useStore.setState((st: any) => ({ s: { ...st.s, sidebarCollapsed: false, sidebarWidth: 228 } })));
    frames.useRightPanel.setState({ available, tab: null, hidden: null });
    await show({ isOpen: false, isFront: false }, 500);
    await run(() => frames.openRight('ssh'));
    expect([frames.frameNow().left, frames.frameNow().right > 0]).toEqual([0, true]);
    await run(() => sftp.openSftp({ picker: true }));
    const frame = frames.frameNow();
    expect([frame.left, frame.right, available - 88 - frame.left >= 640]).toEqual([left, 0, hasBoth]);
    // The user can still call it, and it is back with the work.
    if (left === 0) await run(toggleSidePanel);
    expect(frames.frameNow().left).toBeGreaterThan(0);
  });

  it('a host chosen in the SSH panel leaves that panel where it is all the time', async () => {
    const frames = await load('shell/rightPanelStore');
    frames.openRight('ssh');
    frames.useRightPanel.setState({ available: 800 });
    await show({ isOpen: false, isFront: false }, 500);
    let answer: (result: { ok: true; sessionId: string }) => void = () => undefined;
    connect.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    expect(await panelDuring(() => sftp.openSftp({ hostId: 'w1' }))).toEqual({ seen: [true], now: true });
    expect(await panelDuring(() => answer({ ok: true, sessionId: 's1' }))).toEqual({ seen: [true], now: true });
    expect(sftpStore.getState().connectingTo).toBeNull();
  });

  it('a search narrows the list; with no hosts there is one button for the first', async () => {
    await show({});
    const search = $('sftp-picker-search')!.querySelector('input') ?? $('sftp-picker-search') as HTMLInputElement;
    await typeInto(search, 'web');
    expect(document.querySelectorAll('[data-testid="sftp-host-option"]')).toHaveLength(1);
    await run(() => store.useStore.setState((st: any) => ({ s: { ...st.s, sshHosts: [] } })));
    await click($('sftp-picker')!.querySelector('button'));
    expect(forms.getState().front).toBe('sshHost');
  });
});

describe('both sides', () => {
  it('show with few controls and three columns', async () => {
    await show(connected);
    expect([names('local'), names('remote')]).toEqual([['src', 'app.log', 'notes.txt'], ['www', 'app.conf', 'zebra.txt']]);
    expect([...pane('remote').querySelectorAll('[role="columnheader"]')].map((el) => el.textContent)).toEqual(['Nazwa', 'Zmieniono', 'Rozmiar']);
    for (const side of ['local', 'remote'] as const) expect(pane(side).querySelectorAll('button').length).toBeLessThanOrEqual(10);
    expect([$('sftp-sides'), $('sftp-row-send'), $('sftp-host-name')!.textContent]).toEqual([null, null, 'web-1']);
    expect(await axeViolations(document.getElementById('view')!)).toEqual([]);
  });

  it('typing filters the folder, whatever the letter, and Esc shows all of it again', async () => {
    await show(connected);
    const list = $('sftp-list', pane('local'))!;
    await run(() => list.focus());
    await press(list, 'a');
    const filter = () => { const el = $('sftp-filter', pane('local')); return (el?.querySelector('input') ?? el) as HTMLInputElement | null; };
    expect([filter()!.value, document.activeElement, names('local')]).toEqual(['a', filter(), ['app.log']]);
    await press(filter()!, 'Enter');
    expect([document.activeElement, pane('local').querySelector('.sftp-row.on')!.getAttribute('data-name')]).toEqual([list, 'app.log']);
    await press(list, 'Escape');
    await press(list, 'Escape');
    expect([filter(), names('local').length]).toEqual([null, 3]);
  });

  it('typing on in a filtered list, and "Filtruj", go on in the field', async () => {
    await show(connected);
    const list = $('sftp-list', pane('local'))!;
    const filter = () => { const el = $('sftp-filter', pane('local')); return (el?.querySelector('input') ?? el) as HTMLInputElement | null; };
    await run(() => list.focus());
    await press(list, 'a');
    await press(filter()!, 'Enter');
    await press(list, 'p');
    expect([filter()!.value, document.activeElement, filter()!.selectionStart, names('local')]).toEqual(['ap', filter(), 2, ['app.log']]);
    await run(() => list.focus());
    await click($('sftp-more', pane('local')));
    await click(item('Filtruj'));
    await vi.waitFor(() => act(async () => expect(document.activeElement).toBe(filter())));
  });

  it('the "..." adds columns, and they are there the next time', async () => {
    await show(connected);
    await click($('sftp-more', pane('remote')));
    expect(menu()).toEqual(expect.arrayContaining(['Nowy folder', 'Odśwież', 'Uprawnienia', 'Zmień host', 'Rozłącz']));
    await click(item('Uprawnienia'));
    const heads = () => [...pane('remote').querySelectorAll('[role="columnheader"]')].map((el) => el.textContent);
    expect([heads(), pane('remote').querySelector('[data-name="www"] [data-testid="sftp-col-permissions"]')!.textContent]).toEqual([['Nazwa', 'Zmieniono', 'Rozmiar', 'Uprawnienia'], 'rw-r--r--']);
    await mounted.unmount();
    await show(connected);
    expect(heads()).toContain('Uprawnienia');
  });

  it('the transfers wait in the foot; the list opens from there, and by itself when one fails', async () => {
    await show(connected);
    expect($('sftp-transfers-toggle')).toBeNull();
    await run(() => sftpStore.setState({ transfers: [transfer('running')], transferRun: new Set(['t1']) }));
    expect([$('sftp-transfers-toggle')!.textContent, $('sftp-transfers-head')]).toEqual(['Wysyłam 0 z 1', null]);
    await click($('sftp-transfers-toggle'));
    expect($('sftp-transfers-head')).not.toBeNull();
    await click($('sftp-transfers-close'));
    expect($('sftp-transfers-head')).toBeNull();
    await run(() => sftpStore.setState({ transfers: [transfer('failed')] }));
    expect([$('sftp-transfers-head') !== null, $('sftp-transfers-toggle')!.textContent]).toEqual([true, 'Nieudane: 1']);
  });

  it('a screen reader hears the count and the turns of the transfers, never the buttons or every file', async () => {
    await show({ ...connected, transfers: [transfer('running'), transfer('queued', 't2')], transferRun: new Set(['t1', 't2']) });
    const said = () => $('sftp-transfers-said')!.textContent;
    const live = () => [...document.querySelectorAll('#view [role="status"]')];
    expect(live().filter((el) => el.querySelector('button'))).toEqual([]);
    expect(live().map((el) => el.textContent)).toContain('3 elementy');
    await run(() => sftpStore.setState({ transfers: [transfer('done'), transfer('running', 't2')] }));
    expect([$('sftp-transfers-toggle')!.textContent, said()]).toEqual(['Wysyłam 1 z 2', '']);
    await run(() => sftpStore.setState({ transfers: [transfer('done'), transfer('done', 't2')] }));
    expect(said()).toBe('Wysłano 2 do /');
    await run(() => sftpStore.setState({ transfers: [transfer('done'), transfer('failed', 't2')] }));
    expect(said()).toBe('Nieudane: 1');
  });
});

describe('one side at a time under 640 px', () => {
  it('the head of the transfers keeps their count and clears the finished ones from its menu', async () => {
    const finished = () => [...$('sftp-transfers-head')!.querySelectorAll('button')].map((b) => b.textContent);
    const shown = { transfers: [transfer('done'), transfer('running', 't2')], transfersOpen: true };
    await show({ ...connected, ...shown }, 900);
    expect([finished(), !!$('sftp-transfers-head')!.querySelector('[role="meter"]')]).toEqual([['Wyczyść zakończone', ''], true]);
    await mounted.unmount();
    await show({ ...connected, ...shown }, 560);
    expect([finished(), !!$('sftp-transfers-head')!.querySelector('[role="meter"]'), $('sftp-transfers-head')!.textContent]).toEqual([['', ''], false, expect.stringContaining('1 z 2 plików')]);
    await click($('sftp-transfers-head')!.querySelector('[aria-haspopup="menu"]'));
    expect(menu()).toEqual(['Wyczyść zakończone']);
  });

  it('a path shows its end again when the pane changes its width', async () => {
    const observed = new Map<Element, () => void>();
    const Real = globalThis.ResizeObserver;
    vi.stubGlobal('ResizeObserver', class { constructor(private readonly call: () => void) {} observe(el: Element) { observed.set(el, this.call); } unobserve() {} disconnect() {} });
    try {
      await show(connected, 900);
      const line = $('sftp-crumbs', pane('remote'))!.firstElementChild as HTMLElement;
      Object.defineProperty(line, 'scrollWidth', { value: 400, configurable: true });
      line.scrollLeft = 0;
      await run(() => observed.get(line)!());
      expect([line.scrollLeft, line.classList.contains('cut')]).toEqual([400, true]);
    } finally { vi.stubGlobal('ResizeObserver', Real); }
  });

  it('shows the server first, turns with the switch and sends with a button', async () => {
    await show(connected, 560);
    const isAway = (side: 'local' | 'remote') => pane(side).classList.contains('away');
    expect([isAway('local'), isAway('remote'), $('sftp-side-remote')!.textContent]).toEqual([true, false, 'web-1']);
    expect(await axeViolations(document.getElementById('view')!)).toEqual([]);
    await click(pane('remote').querySelector('[data-name="app.conf"]'));
    expect($('sftp-send', pane('remote'))!.textContent).toBe('Pobierz');
    await click($('sftp-send', pane('remote')));
    await click($('sftp-side-local'));
    expect([isAway('local'), isAway('remote'), document.activeElement]).toEqual([false, true, $('sftp-side-local')]);
    await click(pane('local').querySelector('[data-name="notes.txt"]'));
    await click(pane('local').querySelector('[data-name="app.log"]'), { ctrlKey: true });
    expect($('sftp-send', pane('local'))!.textContent).toBe('Wyślij na serwer');
    await click($('sftp-send', pane('local')));
    await click($('sftp-row-send', pane('local').querySelector('[data-name="src"]')!));
    expect(enqueue.mock.calls.map(([queue, { direction, sources, targetDir }]) => [queue, direction, [...sources].sort(), targetDir])).toEqual([
      ['s1', 'download', ['/var/app.conf'], 'C:\\Users\\ala'],
      ['s1', 'upload', ['C:\\Users\\ala\\app.log', 'C:\\Users\\ala\\notes.txt'], '/var'],
      ['s1', 'upload', ['C:\\Users\\ala\\src'], '/var'],
    ]);
  });

  it('the button that sends names the folder on the side that is out of view', async () => {
    await show(connected, 560);
    await click(pane('remote').querySelector('[data-name="app.conf"]'));
    expect($('sftp-send', pane('remote'))!.title).toBe('Pobierz do C:\\Users\\ala');
    await click($('sftp-side-local'));
    await click(pane('local').querySelector('[data-name="src"]'));
    expect([$('sftp-send', pane('local'))!.title, $('sftp-row-send', pane('local').querySelector('[data-name="src"]')!)!.getAttribute('aria-label')]).toEqual(['Wyślij do /var', 'Wyślij do /var: src']);
  });

  it('a host asked for again brings its side to the front, and both sides show the state of the connection', async () => {
    await show(connected, 560);
    const state = () => document.querySelector<HTMLElement>('#view [data-testid="sftp-state"]')?.getAttribute('aria-label');
    expect(state()).toBe('połączono');
    await click($('sftp-side-local'));
    expect([pane('remote').classList.contains('away'), state()]).toEqual([true, 'połączono']);
    await run(() => sftp.openSftp({ hostId: 'w1' }));
    expect([pane('remote').classList.contains('away'), connect.mock.calls.length]).toEqual([false, 0]);
  });

  it('keeps its form while it is at the back, and shows both sides again with room', async () => {
    await show(connected, 560);
    await resize(0);
    expect($('sftp-sides')).not.toBeNull();
    await resize(1000);
    expect([$('sftp-sides'), pane('local').classList.contains('away')]).toEqual([null, false]);
  });
});
