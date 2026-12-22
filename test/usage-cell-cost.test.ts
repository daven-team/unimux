// @vitest-environment jsdom
// The session cost in the cell header and in the team panel (1.3.0, plan 07): the store that reads the costs, and CellCost.
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LedgerChange, SessionCost } from '../src/shared/usageLedger';
import { mount, type Mounted } from './helpers/dom';

const known: SessionCost = {
  usd: 1.844, source: 'estimate', cacheHitRate: 0.9, model: 'claude-opus-5-5',
  tokens: { inputUncached: 10, inputCached: 90, cacheWrite5m: 0, cacheWrite1h: 0, output: 5, reasoning: null },
};
const NO_TOKENS = { inputUncached: null, inputCached: null, cacheWrite5m: null, cacheWrite1h: null, output: null, reasoning: null };
const answers = new Map<string, SessionCost>();
const costs = vi.fn<(q: { sessionIds: string[] }) => Promise<Record<string, SessionCost>>>();
const listeners = new Set<(change: LedgerChange) => void>();
let featureOn = true;

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const base = '../src/renderer/src/';
let CellCost: any; let loadCosts: (ids: string[]) => void; let loadFeatures: () => Promise<void>; let useStore: any; let h: any;
beforeAll(async () => {
  vi.stubGlobal('mc', {
    platform: 'win32',
    ledger: { costs },
    features: async () => ({ usageLedger: featureOn }),
    applyStateEdit: () => new Promise(() => undefined),
    loadSnapshot: () => new Promise(() => undefined),
    on: (channel: string, cb: (change: LedgerChange) => void) => {
      if (channel !== 'ledger:changed') return () => undefined;
      listeners.add(cb);
      return () => { listeners.delete(cb); };
    },
  });
  ({ loadCosts } = await import(/* @vite-ignore */ `${base}usage/costStore`));
  ({ CellCost } = await import(/* @vite-ignore */ `${base}usage/CellCost`));
  ({ loadFeatures } = await import(/* @vite-ignore */ `${base}features`));
  ({ useStore } = await import(/* @vite-ignore */ `${base}store`));
  h = (await import('react')).createElement;
}, 60000);

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const changed = (...sessionIds: string[]) => act(async () => { for (const cb of listeners) cb({ at: 1, sessionIds, threadIds: [] }); });
const setLanguage = (language: string) => useStore.setState((st: any) => ({ s: { ...st.s, settings: { ...st.s.settings, language } } }));
const asked = () => costs.mock.calls.map(([q]) => [...q.sessionIds].sort());

let mounted: Mounted | null = null;
beforeEach(async () => {
  featureOn = true;
  await loadFeatures();
  setLanguage('pl');
  answers.clear();
  costs.mockReset().mockImplementation(async (q) => Object.fromEntries(q.sessionIds.flatMap((id) => (answers.has(id) ? [[id, answers.get(id)!]] : []))));
});
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

/** Shows the cost of a cell with this session; every test uses its own session ids (the store is one per window). */
async function show(sessionId: string | undefined, props: object = {}, cli = 'claude'): Promise<HTMLElement> {
  mounted = await mount(h(CellCost, { cell: { id: 'c1', profileId: cli, ...(sessionId ? { session: { cli, id: sessionId } } : {}) }, ...props }));
  await settle();
  return mounted.container;
}
const words = (text: string | null) => (text ?? '').replace(/[\u00a0\u202f]/g, ' ');

describe('cost store', () => {
  it('asks once for every session requested together', async () => {
    loadCosts(['a']); loadCosts(['b']); loadCosts(['a']);
    await settle();
    expect(asked()).toEqual([['a', 'b']]);
  });
  it('does not ask again for a session read a moment ago, but does after a failed read', async () => {
    loadCosts(['again']);
    await settle();
    loadCosts(['again']);
    await settle();
    expect(asked()).toEqual([['again']]);
    costs.mockRejectedValueOnce(new Error('closed'));
    loadCosts(['failed']);
    await settle();
    loadCosts(['failed']);
    await settle();
    expect(asked()).toEqual([['again'], ['failed'], ['failed']]);
  });
  it('reads the changed sessions it holds again, and only those', async () => {
    loadCosts(['held']);
    await settle();
    await changed('stranger');
    await changed('held', 'stranger');
    await settle();
    expect(asked()).toEqual([['held'], ['held']]);
  });
});

describe('CellCost', () => {
  it('drops the cost after a reset of the ledger', async () => {
    answers.set('reset', known);
    const box = await show('reset');
    expect(words(box.textContent)).toBe('1,84 $');
    answers.clear();
    // A change of threads only is no reset.
    await act(async () => { for (const cb of listeners) cb({ at: 1, sessionIds: [], threadIds: ['t1'] }); });
    await settle();
    expect(costs).toHaveBeenCalledTimes(1);
    await changed();
    await settle();
    expect(costs.mock.calls[1]![0].sessionIds).toContain('reset');
    expect(box.innerHTML).toBe('');
  });
  it('shows the money the Polish way with a tooltip that explains it', async () => {
    answers.set('pl', known);
    const el = (await show('pl')).querySelector('[data-testid="cell-cost-c1"]')!;
    expect(words(el.textContent)).toBe('1,84 $');
    expect(el.classList.contains('cell-meta-item')).toBe(true);
    expect(words(el.getAttribute('title')).split('\n')).toEqual(['Koszt sesji: 1,84 $', 'Tokeny: 15', 'Trafienia w cache: 90%', 'Model: claude-opus-5-5', 'Źródło: szacunek']);
  });
  it('follows the shown language and names the provider that reported the cost', async () => {
    setLanguage('en');
    answers.set('en', { ...known, source: 'reported', cacheHitRate: null, model: null });
    const el = (await show('en', { compact: true })).querySelector('[data-testid="cell-cost-c1"]')!;
    expect(el.textContent).toBe('$1.84');
    // The team panel has its own row of details.
    expect(el.classList.contains('cell-meta-item')).toBe(false);
    expect(el.getAttribute('title')!.split('\n')).toEqual(['Session cost: $1.84', 'Tokens: 15', 'Source: reported by Claude Code']);
  });
  it('says when the sources are mixed and leaves unknown tokens out', async () => {
    answers.set('mixed', { usd: 2, source: 'mixed', tokens: NO_TOKENS, cacheHitRate: null, model: null });
    const el = (await show('mixed')).querySelector('[data-testid="cell-cost-c1"]')!;
    expect(words(el.getAttribute('title'))).toBe('Koszt sesji: 2,00 $\nŹródło: mieszany');
  });
  it('is hidden when the cost is unknown', async () => {
    answers.set('unknown', { ...known, usd: null });
    expect((await show('unknown')).innerHTML).toBe('');
    expect(asked()).toEqual([['unknown']]);
  });
  it('is hidden for a session without records until the ledger reports some', async () => {
    const box = await show('fresh');
    expect(box.innerHTML).toBe('');
    answers.set('fresh', known);
    await changed('fresh');
    await settle();
    expect(words(box.textContent)).toBe('1,84 $');
    // An older answer that comes late does not replace a newer one.
    let late: (v: Record<string, SessionCost>) => void = () => undefined;
    costs.mockImplementationOnce(() => new Promise((resolve) => { late = resolve; }));
    await changed('fresh');
    answers.set('fresh', { ...known, usd: 3 });
    await changed('fresh');
    await settle();
    await act(async () => late({ fresh: { ...known, usd: 2 } }));
    expect(words(box.textContent)).toBe('3,00 $');
  });
  it('asks for nothing without a session or with the switch off', async () => {
    expect((await show(undefined)).innerHTML).toBe('');
    await mounted!.unmount();
    featureOn = false;
    await loadFeatures();
    answers.set('off', known);
    expect((await show('off')).innerHTML).toBe('');
    expect(costs).not.toHaveBeenCalled();
  });
});
