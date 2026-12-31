// @vitest-environment jsdom
// The parts that load on demand (components/lazyPart.ts) and what loads them ahead (shell/warmParts.ts).
import { act, createElement as h, Suspense, type ComponentType } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount } from './helpers/dom';

type Loader = () => Promise<{ default: ComponentType }>;
const base = '../src/renderer/src/';
const app = vi.hoisted(() => ({ mode: 'cli', loaded: [] as string[], tell: () => undefined as void, shown: null as (() => void) | null }));
const part = vi.hoisted(() => (name: string) => Object.assign(() => null, { warm: async () => { app.loaded.push(name); } }));
const loader = vi.hoisted(() => (name: string) => async () => { app.loaded.push(name); return { default: () => null }; });

vi.mock('../src/renderer/src/components/Modals', () => ({ NewsDialog: part('news') }));
vi.mock('../src/renderer/src/panelRegistry', () => ({
  AgentListLazy: part('agent list'),
  SIDEBAR_PANELS: [{ id: 'projects' }, ...['threads', 'usage', 'dashboard', 'skills', 'mcpServers', 'workflows', 'agentFiles'].map((id) => ({ id, view: part(id) }))],
}));
vi.mock('../src/renderer/src/settings/registry', () => ({ SETTINGS_SECTIONS: [{ component: part('general') }], SETTINGS_PAGES: { accounts: { component: part('accounts') } } }));
vi.mock('../src/renderer/src/settings/SettingsScreen', () => ({ loadSettingsPage: loader('settings') }));
vi.mock('../src/renderer/src/shell/AgentWorkspace', () => ({ loadAgentMain: loader('agent main'), loadNewAgent: loader('new agent') }));
vi.mock('../src/renderer/src/shell/appModeActions', () => ({ getAppMode: () => app.mode }));
vi.mock('../src/renderer/src/shell/rightRegistry', () => ({ RIGHT_TABS: { agent: { load: loader('agent tab') }, files: {}, git: { load: loader('git') } } }));
vi.mock('../src/renderer/src/store', () => ({ useStore: { subscribe: (tell: () => void) => { app.tell = tell; } } }));
vi.mock('../src/renderer/src/windowShown', () => ({ whenFirstShown: (run: () => void) => { app.shown = run; } }));

const { lazyPart, warm } = await import(/* @vite-ignore */ `${base}components/lazyPart`) as { lazyPart: (load: Loader) => ComponentType & { warm(): Promise<void> }; warm: (load: Loader) => Promise<void> };

/** What stood on the page after the first render, before anything loaded could arrive. */
async function firstLook(Part: ComponentType): Promise<string> {
  let first = '';
  const Look = () => { queueMicrotask(() => { first ||= document.body.textContent ?? ''; }); return null; };
  const m = await mount(h('div', null, h(Suspense, { fallback: 'place holder' }, h(Part)), h(Look)));
  await m.unmount();
  return first;
}

describe('a part that loads on demand', () => {
  it('shows itself at once when it was loaded ahead, and its place holder when it was not', async () => {
    const Page = () => h('p', null, 'the page');
    const ahead = lazyPart(async () => ({ default: Page }));
    await ahead.warm();
    expect(await firstLook(ahead)).toBe('the page');
    expect(await firstLook(lazyPart(async () => ({ default: Page })))).toBe('place holder');
  });

  it('is imported once however often it is loaded ahead, and again after a failure', async () => {
    const good = vi.fn(async () => ({ default: () => null }));
    await warm(good);
    await warm(good);
    expect(good).toHaveBeenCalledTimes(1);
    const bad = vi.fn(async (): Promise<{ default: ComponentType }> => { throw new Error('no such chunk'); });
    await warm(bad);
    await warm(bad);
    expect(bad).toHaveBeenCalledTimes(2);
  });
});

describe('what loads ahead', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('requestIdleCallback', (run: () => void) => setTimeout(run, 1));
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it('waits for the window, leaves the pages of Agent mode to who uses it, and loads them after the first switch', async () => {
    const { warmParts } = await import(/* @vite-ignore */ `${base}shell/warmParts`) as { warmParts: () => void };
    warmParts();
    warmParts();
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(app.loaded).toEqual([]);
    app.shown?.();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(app.loaded).toEqual(['settings', 'general', 'accounts', 'git', 'mcpServers', 'news']);
    app.loaded.length = 0;
    app.mode = 'agent';
    app.tell();
    app.tell();
    await vi.advanceTimersByTimeAsync(1000);
    expect(app.loaded).toEqual(['agent main', 'agent list', 'agent tab', 'new agent', 'threads', 'usage', 'dashboard', 'skills', 'workflows', 'agentFiles']);
  });
});
