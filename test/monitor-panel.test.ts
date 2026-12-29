// @vitest-environment jsdom
// The Monitor panel on the design system (1.3.0, plan 02 DS-6.6): the cells and their processes are one tree of Items that folds
// with the mouse and the keyboard, each cell has a CPU Meter. Mounted over the real store and a stub of the bridge.
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { axeViolations, mount, press, type Mounted } from './helpers/dom';

const focusCell = vi.fn();
const restartCell = vi.fn();
vi.mock('../src/renderer/src/terminals/TerminalManager', () => ({ terminals: { xterm: () => null, holdFits: () => () => undefined, focus: () => undefined, detail: () => undefined, onDetail: () => () => undefined } }));
vi.mock('../src/renderer/src/errorReport', () => ({ reportError: vi.fn(), installErrorReporting: vi.fn() }));
vi.mock('../src/renderer/src/actions', () => ({ focusCell, restartCell, switchProject: vi.fn(), refreshSessionTitles: vi.fn() }));
vi.mock('../src/renderer/src/agent/agentUi', () => ({ openThread }));
vi.mock('../src/renderer/src/agent/stopping', () => ({ noteStop: vi.fn(), forgetStop: vi.fn(), forgetStopAtRest: vi.fn() }));

const MB = 1024 * 1024;
const sample = {
  ok: true, cores: 8, cpu: 38, mem: 900 * MB, queryMs: 1,
  cells: [
    { cellId: 'c1', pid: 10, cpu: 30, mem: 300 * MB, rows: [{ pid: 10, name: 'cmd.exe', cpu: 0, mem: MB, depth: 0 }, { pid: 11, name: 'node.exe', cpu: 30, mem: 299 * MB, depth: 1 }, { pid: 12, name: 'conhost.exe', cpu: 0, mem: MB, depth: 0 }] },
    { cellId: 'c2', pid: 20, cpu: 1, mem: 50 * MB, rows: [{ pid: 20, name: 'pwsh.exe', cpu: 1, mem: 50 * MB, depth: 0 }] },
  ],
  app: [{ pid: 1, kind: 'main', name: 'unimux.exe', cpu: 7, mem: 200 * MB }],
};

const base = '../src/renderer/src/';
const load = (path: string) => import(/* @vite-ignore */ `${base}${path}`);
let Panel: any; let store: any; let menu: any; let react: any; let opened: any; let right: any;
let answer: unknown = sample;
const interrupt = vi.fn(async () => undefined);
const openThread = vi.fn();
let threads: unknown[] = [];

beforeAll(async () => {
  vi.stubGlobal('mc', new Proxy({
    platform: 'win32', on: () => () => undefined, applyStateEdit: () => new Promise(() => undefined), features: async () => ({ agentMode: true }), chat: { list: async () => threads, interrupt }, monitorSample: async () => answer,
  } as Record<string, unknown>, { get: (target, key: string) => target[key] ?? (() => new Promise(() => undefined)) }));
  store = await load('store');
  Panel = (await load('components/MonitorPanel')).MonitorPanel;
  menu = await load('ui/ContextMenu');
  right = await load('shell/rightPanelStore');
  opened = (await load('components/MonitorBlock')).useOpened;
  react = await import('react');
  await (await load('features')).loadFeatures();
}, 60000);

const cell = (id: string, name: string) => ({ id, name, profileId: 'shell' });
const get = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
let mounted: Mounted | null = null;

/** Opens the processes of what is listed. */
const unfold = async (...ids: string[]) => { for (const id of ids) await act(async () => { get(`monitor-head-${id}`)!.click(); }); };

async function show(appMode = 'cli') {
  await act(async () => {
    right.useRightPanel.setState({ tab: 'monitor', available: 1400 });
    store.update((s: any) => ({
      ...s, settings: { ...s.settings, language: 'pl', appMode }, activeProjectId: 'p',
      projects: [{ id: 'p', name: 'Sklep', path: 'C:\\p', color: '#3b82f6', archive: [], activeTabId: 'g', tabs: [{ id: 'g', name: 'Grid', layout: { cols: 2, rows: 1, areas: [] }, cells: [cell('c1', 'Api'), cell('c2', 'Web')] }] }],
    }));
  });
  mounted = await mount(react.createElement(Panel));
  await act(async () => { await Promise.resolve(); });
  return mounted.container;
}

beforeEach(() => { opened.setState({ ids: new Set() }); answer = sample; focusCell.mockClear(); restartCell.mockClear(); });
afterEach(async () => { await act(async () => { menu.closeMenu(); }); await mounted?.unmount(); mounted = null; });

describe('MonitorPanel', () => {
  it('takes no samples while a page has the place of the panel, and one at once when it is back', async () => {
    const asked = vi.spyOn(window.mc as any, 'monitorSample');
    try {
      const box = await show();
      expect(asked).toHaveBeenCalledTimes(1);
      vi.useFakeTimers();
      await act(async () => { store.setUi({ railView: 'usage' }); });
      await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
      expect(asked).toHaveBeenCalledTimes(1);
      expect(box.textContent).toContain('1. Api');
      await act(async () => { store.setUi({ railView: null }); });
      expect(asked).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
      asked.mockRestore();
      store.setUi({ railView: null });
    }
  });

  it('lists the cells, their processes and the app as one tree under one CPU meter', async () => {
    const box = await show();
    await unfold('c1', 'app');
    const tree = box.querySelector('[role="tree"]')!;
    expect(tree.getAttribute('aria-label')).toBe('Monitor');
    for (const id of ['monitor-head-c1', 'monitor-row-10', 'monitor-row-11', 'monitor-head-app', 'monitor-app-row']) {
      expect(get(id)!.classList.contains('ui-item'), id).toBe(true);
      expect(get(id)!.getAttribute('role'), id).toBe('treeitem');
      expect(tree.contains(get(id)), id).toBe(true);
    }
    expect(['monitor-head-c1', 'monitor-row-10', 'monitor-row-11'].map((id) => get(id)!.getAttribute('aria-level'))).toEqual(['1', '2', '3']);
    expect(get('monitor-cell-c1')!.dataset.cell).toBe('c1');
    expect(get('monitor-cell-c1')!.querySelector('[data-testid="monitor-label"]')!.textContent).toBe('1. Api');
    expect(get('monitor-row-11')!.querySelector<HTMLElement>('[data-testid="monitor-proc"]')!.title).toBe('node.exe · PID 11');
    const meters = [...box.querySelectorAll('[role="meter"]')];
    expect(meters.map((m) => m.getAttribute('aria-valuenow'))).toEqual(['38']);
    expect(['c1', 'c2'].map((id) => get(`monitor-head-${id}`)!.querySelector('[data-testid="monitor-cpu"]')!.classList.contains('is-hot'))).toEqual([true, false]);
    expect(await axeViolations(box)).toEqual([]);
  });

  it('is folded at first: a row says the name, the state, the CPU and the memory', async () => {
    const box = await show();
    await act(async () => { store.setUi({ statuses: { c1: 'working' } }); });
    expect(box.querySelectorAll('.monitor-row')).toHaveLength(0);
    const text = (id: string, part: string) => get(id)!.querySelector(part)!.textContent;
    expect(['[data-testid="monitor-label"]', '.monitor-project', '[data-testid="monitor-cpu"]', '[data-testid="monitor-mem"]'].map((part) => text('monitor-head-c1', part))).toEqual(['1. Api', 'Pracuje · Grid · Sklep', '30.0%', '300 MB']);
    expect([text('monitor-head-c2', '.monitor-project'), text('monitor-head-app', '[data-testid="monitor-mem"]')]).toEqual(['Grid · Sklep', '200 MB']);
    await act(async () => { store.setUi({ statuses: {} }); });
  });

  it('keeps what was opened when the panel comes back', async () => {
    await show();
    await unfold('c1');
    await mounted!.unmount();
    await show();
    expect(['c1', 'c2', 'app'].map((id) => get(`monitor-head-${id}`)!.getAttribute('aria-expanded'))).toEqual(['true', 'false', 'false']);
  });

  it('opens a cell with a click, Enter and the left and right arrows, and the row says so', async () => {
    await show();
    const head = get('monitor-head-c1')!;
    await act(async () => { head.click(); });
    expect(head.getAttribute('aria-expanded')).toBe('true');
    expect(get('monitor-row-10')).not.toBeNull();
    await press(head, 'Enter');
    expect(head.getAttribute('aria-expanded')).toBe('false');
    expect(get('monitor-row-10')).toBeNull();
    await press(head, 'Enter');
    expect(head.getAttribute('aria-expanded')).toBe('true');
    await press(head, 'ArrowLeft');
    expect(head.getAttribute('aria-expanded')).toBe('false');
    await press(head, 'ArrowLeft');
    expect(head.getAttribute('aria-expanded')).toBe('false');
    await press(head, 'ArrowRight');
    expect(head.getAttribute('aria-expanded')).toBe('true');
    expect(get('monitor-row-10')).not.toBeNull();
  });

  it('shows and restarts a cell and offers to end a process, never the console host', async () => {
    await show();
    await unfold('c1');
    const [reveal, restart] = [...get('monitor-head-c1')!.querySelectorAll('button')];
    await act(async () => { reveal!.click(); restart!.click(); });
    expect(focusCell).toHaveBeenCalledWith('c1');
    expect(restartCell).toHaveBeenCalledWith('c1', 'new');
    expect(get('monitor-head-c1')!.getAttribute('aria-expanded')).toBe('true');
    expect(get('monitor-row-11')!.querySelector('button')!.getAttribute('aria-label')).toBe('Zakończ proces node.exe');
    expect(get('monitor-row-12')!.querySelector('button')).toBeNull();
  });

  it('opens and folds everything from the menu of the background, not of a process row', async () => {
    const host = await mount(react.createElement(menu.ContextMenuHost));
    await show();
    const context = async (el: Element) => { await act(async () => { el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })); }); };
    const items = () => [...document.querySelectorAll<HTMLElement>('[data-testid="context-menu-item"]')];
    const states = () => ['c1', 'c2', 'app'].map((id) => get(`monitor-head-${id}`)!.getAttribute('aria-expanded'));
    await context(get('monitor-head-c1')!);
    expect(items().map((i) => [i.textContent, i.getAttribute('aria-disabled') === 'true' || (i as HTMLButtonElement).disabled])).toEqual([['Zwiń wszystkie', true], ['Rozwiń wszystkie', false]]);
    await act(async () => { items()[1]!.click(); });
    expect(states()).toEqual(['true', 'true', 'true']);
    await context(get('monitor-row-10')!);
    expect(get('context-menu')).toBeNull();
    await context(get('monitor-head-c1')!);
    await act(async () => { items()[0]!.click(); });
    expect(states()).toEqual(['false', 'false', 'false']);
    await host.unmount();
  });

  describe('the agents of the chats', () => {
    const chat = (id: string, title: string, status: string) => ({
      id, title, titleSource: 'user', status, agentRef: 'builtin:claude', projectId: 'p', cwd: 'C:/p', provider: 'claude', model: null, permission: 'ask', createdAt: 1, updatedAt: 1, archived: false, unread: 0, needsYou: false,
    });
    const rows = [{ pid: 30, name: 'claude.exe', cpu: 3, mem: 80 * MB, depth: 0 }, { pid: 31, name: 'node.exe', cpu: 1, mem: 20 * MB, depth: 1 }];
    const agent = (threadIds: string) => ({ cellId: `chat:${threadIds}`, pid: 30, cpu: 4, mem: 100 * MB, rows });
    let index: any; let right: any; let modes: any;
    const showAgents = async () => {
      right.useRightPanel.setState({ tab: 'monitor', available: 1400 });
      const box = await show('agent');
      await vi.waitFor(async () => { await act(async () => { await new Promise((done) => { setTimeout(done, 5); }); }); expect(box.querySelector('[data-testid^="monitor-head-chat"]')).not.toBeNull(); }, 20_000);
      return box;
    };
    beforeAll(async () => {
      right = await load('shell/rightPanelStore');
      modes = await load('shell/appModeActions');
      index = await load('agent/threadIndex');
      threads = [chat('t1', 'Koszyk', 'working'), chat('t2', 'Testy', 'idle')];
      await index.initThreadIndex();
    }, 60_000);

    it('have a row each in Agent mode, with what they do, the way to the chat and a stop', async () => {
      answer = { ...sample, cells: [agent('t1')] };
      const box = await showAgents();
      expect([...box.querySelectorAll('.monitor-section')].map((el) => el.textContent), 'no empty section of cells').toEqual(['Agenci']);
      const head = get('monitor-head-chat:t1')!;
      expect(head.querySelector('[data-testid="monitor-label"]')!.textContent).toBe('Claude Code');
      expect(head.querySelector('.monitor-project')!.textContent).toBe('Pracuje · Koszyk · Sklep');
      expect([head.querySelector('[data-testid="monitor-cpu"]')!.textContent, head.querySelector('[data-testid="monitor-mem"]')!.textContent]).toEqual(['4.0%', '100 MB']);
      await act(async () => { get('monitor-stop-t1')!.click(); });
      expect(interrupt).toHaveBeenCalledWith('t1');
      // Its own process ends with the chat; what it started can be ended.
      await unfold('chat:t1');
      expect([get('monitor-row-30')!.querySelector('button'), get('monitor-row-31')!.querySelector('button')!.getAttribute('aria-label')]).toEqual([null, 'Zakończ proces node.exe']);
      expect(await axeViolations(box)).toEqual([]);
      await act(async () => { get('monitor-open-t1')!.click(); });
      expect([openThread.mock.calls, modes.getAppMode()]).toEqual([[['t1']], 'agent']);
    });

    it('stand after the cells in CLI, and a chat at rest has nothing to stop', async () => {
      answer = { ...sample, cells: [...sample.cells, agent('t2')] };
      const box = await show();
      await vi.waitFor(async () => { await act(async () => { await new Promise((done) => { setTimeout(done, 5); }); }); expect(get('monitor-head-chat:t2')).not.toBeNull(); }, 20_000);
      expect([...box.querySelectorAll('.monitor-section')].map((el) => el.textContent)).toEqual(['Komórki', 'Agenci']);
      expect([get('monitor-open-t2') !== null, get('monitor-stop-t2')]).toEqual([true, null]);
    });

    it('one process that serves two chats is one row with both of them', async () => {
      answer = { ...sample, cells: [agent('t1+t2')] };
      await showAgents();
      expect(get('monitor-head-chat:t1+t2')!.querySelector('.monitor-project')!.textContent).toBe('Pracuje · Koszyk · Sklep\nTesty · Sklep');
      expect(get('monitor-chats-30')).not.toBeNull();
      // One of the chats ends: the block is still the same one, and stays open.
      await unfold('chat:t1+t2');
      answer = { ...sample, cells: [agent('t1')] };
      await mounted!.unmount();
      await showAgents();
      expect(get('monitor-head-chat:t1')!.getAttribute('aria-expanded')).toBe('true');
    });

    it('say so when none runs in Agent mode', async () => {
      answer = { ...sample, cells: [] };
      right.useRightPanel.setState({ tab: 'monitor', available: 1400 });
      const box = await show('agent');
      expect(box.querySelector('.ui-empty-state')!.textContent).toBe('Żaden agent nie jest uruchomiony.');
    });
  });

  it('says why nothing is listed in an EmptyState', async () => {
    answer = { ok: false };
    const box = await show();
    expect(box.querySelector('.ui-empty-state')!.textContent).toBe('Nie udało się odczytać procesów.');
  });
});
