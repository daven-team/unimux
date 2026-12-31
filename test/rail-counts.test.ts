// @vitest-environment jsdom
// The counts on the rail (components/Sidebar.tsx) and in its "..." menu (shell/RailMore.tsx).
import { act } from 'react';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { axeViolations, mount, type Mounted } from './helpers/dom';

vi.mock('../src/renderer/src/terminals/TerminalManager', () => ({
  terminals: new Proxy({}, { get: () => () => ({ cols: 80, rows: 24 }) }),
}));

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const base = '../src/renderer/src/';
const COUNT = 'Automations waiting for your approval: 1';
const NEEDS = 'Need you: 1';
const waiting = { runId: 'r', workflowId: 'w', projectId: 'p', status: 'waitingApproval', currentStep: 'q', startedAt: 1, log: [{ stepId: 'q', status: 'running', startedAt: 2, output: 'Publish?' }] };
let h: any; let store: any; let Sidebar: any;
let mounted: Mounted | null = null;

beforeAll(async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  // A rail with room for every pinned tile.
  Element.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 48, 900);
  const never = () => new Promise(() => undefined);
  const known: Record<string, unknown> = {
    platform: 'win32',
    features: async () => ({ agentMode: true }),
    on: () => () => undefined,
    workflows: { runs: async () => [waiting], list: async () => [{ id: 'w', name: 'Release' }] },
  };
  // What the panels ask for besides stays without an answer.
  const domain = new Proxy({}, { get: () => never });
  vi.stubGlobal('mc', new Proxy(known, { get: (all, key: string) => all[key] ?? new Proxy(never, { get: (_f, name) => Reflect.get(domain, name) }) }));
  const load = (path: string) => import(/* @vite-ignore */ base + path);
  store = await load('store');
  ({ Sidebar } = await load('components/Sidebar'));
  await (await load('features')).loadFeatures();
  h = (await import('react')).createElement;
}, 60000);
afterEach(async () => { await mounted?.unmount(); mounted = null; });

const $ = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const countIn = (id: string) => $(id)?.querySelector('[data-testid="rail-badge"]')?.getAttribute('aria-label') ?? null;
async function show(appMode: string, railPins?: object) {
  store.useStore.setState((st: any) => ({
    s: {
      ...st.s, activeProjectId: 'p', sidebarCollapsed: true,
      projects: [{ id: 'p', name: 'Shop', path: 'C:/shop', color: '#888', tabs: [], activeTabId: null, archive: [] }],
      settings: { ...st.s.settings, language: 'en', appMode, railPins },
    },
  }));
  mounted = await mount(h(Sidebar, { resize: { width: 276, onResize: () => undefined, onFinish: () => undefined } }));
}

it('counts whoever waits on the tile of the first panel of either mode, once', async () => {
  for (const [mode, home] of [['agent', 'agents'], ['cli', 'projects']]) {
    await show(mode);
    expect([countIn(`rail-tile-${home}`), countIn('rail-more')]).toEqual([NEEDS, null]);
    const tile = $(`rail-tile-${home}`)!;
    expect(document.getElementById(tile.getAttribute('aria-describedby')!)!.contains(tile.querySelector('[data-testid="rail-badge"]'))).toBe(true);
    expect(await axeViolations(tile)).toEqual([]);
    await mounted!.unmount();
  }
});

it('says under "..." which page has the approval, and has no second number on that tile', async () => {
  await show('cli', { cli: { schedule: false, workflows: false } });
  expect($('rail-tile-workflows')).toBeNull();
  await act(async () => { $('rail-more')!.click(); });
  expect([countIn('rail-more-threads'), $('rail-more-waiting'), countIn('rail-more-workflows'), countIn('rail-more-skills')]).toEqual([null, null, COUNT, null]);
  await mounted!.unmount();
  await show('cli', { cli: { workflows: true } });
  expect([countIn('rail-tile-workflows'), countIn('rail-more')]).toEqual([COUNT, null]);
});
