// @vitest-environment jsdom
// The list of agents before its chats were read, and when they cannot be: the agents are there all the same.
import { act } from 'react';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { axeViolations, mount, type Mounted } from './helpers/dom';

const list = vi.fn();
const src = '../src/renderer/src/';
const load = (path: string) => import(/* @vite-ignore */ src + path);
let h: any; let store: any; let directory: any; let AgentList: any;
let mounted: Mounted | null = null;
const q = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`)!;

beforeAll(async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const never = () => new Promise(() => undefined);
  const known: Record<string, unknown> = {
    platform: 'win32', on: () => () => undefined, features: async () => ({ agentMode: true }),
    chat: { visible: vi.fn(), list, channels: { list: async () => [] } }, workflows: { runs: async () => [], list: async () => [] },
  };
  vi.stubGlobal('mc', new Proxy(known, { get: (all, key: string) => all[key] ?? new Proxy(never, { get: () => never }) }));
  h = (await import('react')).createElement;
  store = await load('store');
  directory = await load('agent/agentDirectory');
  ({ AgentList } = await load('agent/AgentList'));
}, 60000);
afterEach(async () => { await mounted?.unmount(); mounted = null; vi.useRealTimers(); });

it('shows three grey rows only when the reading takes long, then says that it failed and tries again', async () => {
  let fail!: (e: Error) => void;
  list.mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }));
  store.update((s: any) => ({
    ...s, projects: [{ id: 'p', name: 'sklep', path: 'C:\\p', color: '#3b82f6', tabs: [], activeTabId: null, archive: [] }], activeProjectId: 'p', settings: { ...s.settings, language: 'pl', appMode: 'agent' },
  }));
  vi.useFakeTimers();
  mounted = await mount(h(AgentList));
  const box = () => q('agent-list').querySelector('[data-panel-scroll]')!;
  const grey = () => box().querySelectorAll('.ui-skeleton').length;
  expect([box().getAttribute('aria-busy'), grey()]).toEqual(['true', 0]);
  await act(async () => { await vi.advanceTimersByTimeAsync(250); });
  expect(grey()).toBe(3);

  await act(async () => {
    directory.setProviderViews([{ id: 'claude', displayName: 'Claude Code', enabled: true, agentReady: true }]);
    directory.setCatalogAgents([{ agentRef: 'unimux:tester', name: 'tester', provider: 'claude', color: '#dda68c', face: 'cat', builtin: false, ready: true, scope: 'unimux' }]);
    fail(new Error('io'));
  });
  vi.useRealTimers();
  await act(async () => undefined);
  expect([box().getAttribute('aria-busy'), grey(), !!q('agent-item-unimux-tester')]).toEqual(['false', 0, true]);
  expect(q('agent-list-failed').textContent).toBe('Nie udało się wczytać czatówSpróbuj ponownie');
  expect(await axeViolations(q('agent-list'))).toEqual([]);

  list.mockResolvedValue([]);
  await act(async () => q('agent-list-failed').querySelector('button')!.click());
  await act(async () => undefined);
  expect(q('agent-list-failed')).toBeNull();
  expect(list).toHaveBeenCalledTimes(2);
});
