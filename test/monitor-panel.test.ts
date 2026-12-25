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
vi.mock('../src/renderer/src/actions', () => ({ focusCell, restartCell }));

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
let Panel: any; let store: any; let menu: any; let react: any;
let answer: unknown = sample;

beforeAll(async () => {
  vi.stubGlobal('mc', new Proxy({
    platform: 'win32', on: () => () => undefined, applyStateEdit: () => new Promise(() => undefined), features: async () => ({}), monitorSample: async () => answer,
  } as Record<string, unknown>, { get: (target, key: string) => target[key] ?? (() => new Promise(() => undefined)) }));
  store = await load('store');
  Panel = (await load('components/MonitorPanel')).MonitorPanel;
  menu = await load('ui/ContextMenu');
  react = await import('react');
}, 60000);

const cell = (id: string, name: string) => ({ id, name, profileId: 'shell' });
const get = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
let mounted: Mounted | null = null;

async function show() {
  await act(async () => {
    store.update((s: any) => ({
      ...s, settings: { ...s.settings, language: 'pl' }, activeProjectId: 'p',
      projects: [{ id: 'p', name: 'Sklep', path: 'C:\\p', color: '#3b82f6', archive: [], activeTabId: 'g', tabs: [{ id: 'g', name: 'Grid', layout: { cols: 2, rows: 1, areas: [] }, cells: [cell('c1', 'Api'), cell('c2', 'Web')] }] }],
    }));
  });
  mounted = await mount(react.createElement(Panel));
  await act(async () => { await Promise.resolve(); });
  return mounted.container;
}

beforeEach(() => { answer = sample; focusCell.mockClear(); restartCell.mockClear(); });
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
      expect(box.textContent).toContain('node.exe');
      await act(async () => { store.setUi({ railView: null }); });
      expect(asked).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
      asked.mockRestore();
      store.setUi({ railView: null });
    }
  });

  it('lists the cells, their processes and the app as one tree with a CPU meter per cell', async () => {
    const box = await show();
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
    expect(meters.map((m) => m.getAttribute('aria-valuenow'))).toEqual(['38', '30', '1']);
    expect(meters[1]!.classList.contains('ui-meter--danger')).toBe(true);
    expect(await axeViolations(box)).toEqual([]);
  });

  it('folds a cell with a click, Enter and the left and right arrows, and the row says so', async () => {
    await show();
    const head = get('monitor-head-c1')!;
    await act(async () => { head.click(); });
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
    const [reveal, restart] = [...get('monitor-head-c1')!.querySelectorAll('button')];
    await act(async () => { reveal!.click(); restart!.click(); });
    expect(focusCell).toHaveBeenCalledWith('c1');
    expect(restartCell).toHaveBeenCalledWith('c1', 'new');
    expect(get('monitor-head-c1')!.getAttribute('aria-expanded')).toBe('true');
    expect(get('monitor-row-11')!.querySelector('button')!.getAttribute('aria-label')).toBe('Zakończ proces node.exe');
    expect(get('monitor-row-12')!.querySelector('button')).toBeNull();
  });

  it('folds everything from the menu of the background, not of a process row', async () => {
    const host = await mount(react.createElement(menu.ContextMenuHost));
    await show();
    const context = async (el: Element) => { await act(async () => { el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })); }); };
    await context(get('monitor-row-10')!);
    expect(get('context-menu')).toBeNull();
    await context(get('monitor-head-c1')!);
    const items = [...document.querySelectorAll<HTMLElement>('[data-testid="context-menu-item"]')];
    expect(items.map((i) => i.textContent)).toEqual(['Zwiń wszystkie', 'Rozwiń wszystkie']);
    await act(async () => { items[0]!.click(); });
    expect(['monitor-head-c1', 'monitor-head-c2', 'monitor-head-app'].map((id) => get(id)!.getAttribute('aria-expanded'))).toEqual(['false', 'false', 'false']);
    await host.unmount();
    // The folded set outlives the panel: open it again for the other tests.
    await act(async () => { for (const id of ['monitor-head-c1', 'monitor-head-c2', 'monitor-head-app']) get(id)!.click(); });
  });

  it('says why nothing is listed in an EmptyState', async () => {
    answer = { ok: false };
    const box = await show();
    expect(box.querySelector('.ui-empty-state')!.textContent).toBe('Nie udało się odczytać procesów.');
  });
});
