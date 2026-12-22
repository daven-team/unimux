// @vitest-environment jsdom
// "Czeka na Ciebie" on the design system (1.3.0, plan 02 DS-6.6): one Item per waiting cell with the mark of what it waits for,
// the filter as a Checkbox and the count of the rail tile as a Badge. Mounted over the real store and a stub of the bridge.
import { act } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { axeViolations, mount, press, type Mounted } from './helpers/dom';

vi.mock('../src/renderer/src/terminals/TerminalManager', () => ({ terminals: { xterm: () => null, holdFits: () => () => undefined, focus: () => undefined } }));
vi.mock('../src/renderer/src/errorReport', () => ({ reportError: vi.fn(), installErrorReporting: vi.fn() }));

const base = '../src/renderer/src/';
const load = (path: string) => import(/* @vite-ignore */ `${base}${path}`);
let view: any; let waiting: any; let store: any; let react: any;

beforeAll(async () => {
  vi.stubGlobal('mc', new Proxy({
    platform: 'win32', on: () => () => undefined, applyStateEdit: () => new Promise(() => undefined), features: async () => ({}),
  } as Record<string, unknown>, { get: (target, key: string) => target[key] ?? (() => new Promise(() => undefined)) }));
  store = await load('store');
  waiting = await load('waiting');
  view = await load('components/WaitingPanel');
  react = await import('react');
}, 60000);

const get = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
let mounted: Mounted | null = null;

async function show(waits: Record<string, unknown>, component = 'WaitingPanel') {
  await act(async () => {
    waiting.setHideMuted(false);
    store.update((s: any) => ({
      ...s, settings: { ...s.settings, language: 'pl' }, activeProjectId: 'p',
      projects: [{ id: 'p', name: 'Sklep', path: 'C:\\p', color: '#3b82f6', archive: [], activeTabId: 'g', tabs: [{ id: 'g', name: 'Grid', layout: { cols: 2, rows: 2, areas: [] },
        cells: [{ id: 'ask', name: 'Api', profileId: 'shell' }, { id: 'fail', name: 'Web', profileId: 'shell' }, { id: 'done', name: 'Docs', profileId: 'shell', muted: true }] }] }],
    }));
    store.setUi({ waits });
  });
  mounted = await mount(react.createElement(view[component]));
  return mounted.container;
}
const since = Date.now() - 200_000;
const waits = { ask: { kind: 'permission', tool: 'Bash', since }, fail: { kind: 'limit', error: 'rate_limit', since: since + 1 }, done: { kind: 'done', since: since + 2 } };

afterEach(async () => { await mounted?.unmount(); mounted = null; });

describe('WaitingPanel', () => {
  it('lists each waiting cell as an item with the mark of its kind', async () => {
    const box = await show(waits);
    const list = get('waiting-list')!;
    expect(list.getAttribute('role')).toBe('list');
    const rows = ['ask', 'fail', 'done'].map((id) => get(`waiting-item-${id}`)!);
    for (const row of rows) {
      expect(row.classList.contains('ui-item')).toBe(true);
      expect(row.getAttribute('role')).toBe('listitem');
    }
    expect(rows.map((r) => r.dataset.cell)).toEqual(['ask', 'fail', 'done']);
    expect(rows.map((r) => r.querySelector<HTMLElement>('[data-testid="state-mark"]')!.dataset.state)).toEqual(['ask', 'error', 'done']);
    expect(rows[0]!.querySelector('[data-testid="waiting-what"]')!.textContent).toBe('czeka na zgodę: Bash');
    expect(rows[0]!.querySelector('[data-testid="waiting-place"]')!.textContent).toBe('Grid · Sklep');
    expect(rows[0]!.querySelector('[data-testid="waiting-age"]')!.textContent).toBe('3 min');
    expect(rows.map((r) => r.dataset.state)).toEqual([undefined, undefined, 'muted']);
    expect(await axeViolations(box)).toEqual([]);
  });

  it('moves along the rows with the arrows', async () => {
    await show(waits);
    get('waiting-item-ask')!.focus();
    await press(get('waiting-item-ask')!, 'ArrowDown');
    expect(document.activeElement).toBe(get('waiting-item-fail'));
    await press(get('waiting-item-fail')!, 'End');
    expect(document.activeElement).toBe(get('waiting-item-done'));
    // The list goes round, as it did before.
    await press(get('waiting-item-done')!, 'ArrowDown');
    expect(document.activeElement).toBe(get('waiting-item-ask'));
    await press(get('waiting-item-ask')!, 'ArrowUp');
    expect(document.activeElement).toBe(get('waiting-item-done'));
  });

  it('hides the muted cells with a checkbox', async () => {
    await show(waits);
    const box = get('waiting-filter')!;
    expect(box.getAttribute('role')).toBe('checkbox');
    expect(box.getAttribute('aria-checked')).toBe('false');
    await act(async () => { box.click(); });
    expect(get('waiting-filter')!.getAttribute('aria-checked')).toBe('true');
    expect(get('waiting-item-done')).toBeNull();
  });

  it('shows an EmptyState when nothing waits', async () => {
    const box = await show({});
    expect(box.querySelector('.ui-empty-state')!.textContent).toContain('Nic na Ciebie nie czeka.');
    expect(get('waiting-list')).toBeNull();
  });

  it('counts the cells on the rail tile in a Badge, muted ones left out', async () => {
    await show(waits, 'WaitingBadge');
    const badge = get('rail-badge')!;
    expect(badge.classList.contains('ui-badge')).toBe(true);
    expect(badge.textContent).toBe('2');
  });
});
