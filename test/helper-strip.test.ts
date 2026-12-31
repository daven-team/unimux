// @vitest-environment jsdom
// The agents that work for a chat, in a line above the message field.
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatThread } from '../src/shared/chat';
import { axeViolations, mount, type Mounted } from './helpers/dom';

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const src = '../src/renderer/src/';
let React: any; let HelperStrip: any; let ui: any; let store: any; let toastRows: any;
let mounted: Mounted;
let tell!: (change: object) => void;
const stopHelpers = vi.fn();

const thread = (id: string, more: object = {}) => ({ id, agentRef: 'unimux:rev', projectId: 'p', cwd: 'C:/p', title: id, provider: 'claude', status: 'idle', createdAt: 1, updatedAt: 1, archived: false, unread: 0, needsYou: false, ...more }) as unknown as ChatThread;
const change = (...upserts: ChatThread[]) => act(async () => { tell({ upserts, removed: [] }); });
const q = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;
const click = (id: string) => act(async () => { q(id).click(); });

beforeAll(async () => {
  document.documentElement.lang = 'en';
  Object.assign(window, {
    mc: {
      platform: 'win32', on: (channel: string, heard: typeof tell) => { if (channel === 'chat:threads') tell = heard; return () => undefined; }, applyStateEdit: () => new Promise(() => undefined),
      chat: { visible: vi.fn(), read: vi.fn(), list: async () => [], stopHelpers },
    },
  });
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
  React = await import('react');
  const load = (path: string) => import(/* @vite-ignore */ src + path);
  const index = await load('agent/threadIndex');
  ui = await load('agent/agentUi');
  store = await load('store');
  ({ toastRows } = await load('ui/Toast'));
  (await load('agent/agentDirectory')).setCatalogAgents([
    { agentRef: 'unimux:rev', name: 'Reviewer', provider: 'claude', color: '#a9a4f0', face: 'owl', builtin: false, ready: true },
    { agentRef: 'unimux:test', name: 'Tester', provider: 'claude', color: '#a9a4f0', face: 'cat', builtin: false, ready: true },
  ]);
  store.update((s: any) => ({ ...s, settings: { ...s.settings, language: 'en', appMode: 'agent' } }));
  await index.initThreadIndex();
  await load('agent/mainHost');
  ({ HelperStrip } = await load('agent/HelperStrip'));
}, 60000);
beforeEach(async () => {
  stopHelpers.mockReset().mockResolvedValue(1);
  mounted = await mount(React.createElement(HelperStrip, { threadId: 'me' }));
});
afterEach(async () => { await mounted.unmount(); });

describe('the line of the agents that work for a chat', () => {
  it('is there only while somebody works, and opens to who does what', async () => {
    await change(thread('me'), thread('a', { spawn: { byThreadId: 'me', depth: 1, at: 1 } }));
    expect(q('helper-strip')).toBeNull();
    await change(thread('a', { spawn: { byThreadId: 'me', depth: 1, at: 1 }, status: 'working' }), thread('b', { agentRef: 'unimux:test', spawn: { byThreadId: 'a', depth: 2, at: 2 }, status: 'working' }));
    expect([q('helper-strip-toggle').textContent, q('helper-strip-toggle').getAttribute('aria-expanded'), q('helper-strip-stop-all')]).toEqual(['Working for this chat: 2', 'false', null]);
    q('helper-strip-toggle').focus();
    await click('helper-strip-toggle');
    expect(document.activeElement).toBe(q('helper-strip-toggle'));
    expect([...document.querySelectorAll('.helper-strip__item .ui-item-title')].map((el) => el.textContent)).toEqual(['Reviewer', 'Tester']);
    expect([...document.querySelectorAll('.helper-strip__item .ui-item-value')].map((el) => el.textContent)).toEqual(['Working', 'Working']);
    expect(await axeViolations(mounted.container)).toEqual([]);
    await click('helper-strip-open-b');
    expect(ui.useAgentUi.getState().visibleThreadId).toBe('b');
  });

  it('tells two tasks of one agent apart by their titles', async () => {
    const spawn = { byThreadId: 'me', depth: 1, at: 1 };
    await change(thread('me'), thread('a', { title: 'Build the cart', spawn, status: 'working' }), thread('b', { title: 'Fix the footer', spawn, status: 'working' }), thread('c', { agentRef: 'unimux:test', title: 'Run it', spawn, status: 'working' }));
    await click('helper-strip-toggle');
    expect([...document.querySelectorAll('.helper-strip__item .ui-item-title')].map((el) => el.textContent)).toEqual(['Reviewer: Build the cart', 'Reviewer: Fix the footer', 'Tester']);
    expect(q('helper-strip-stop-b').getAttribute('aria-label')).toBe('Stop: Reviewer: Fix the footer');
    await change(...['a', 'b', 'c'].map((id) => thread(id, { archived: true })));
  });

  it('stops one with those below it, or all of them, and says when that failed', async () => {
    await change(thread('me'), thread('a', { spawn: { byThreadId: 'me', depth: 1, at: 1 }, status: 'working' }), thread('b', { archived: true }));
    await click('helper-strip-toggle');
    await click('helper-strip-stop-a');
    await click('helper-strip-stop-all');
    expect(stopHelpers.mock.calls).toEqual([['me', 'a'], ['me', undefined]]);
    stopHelpers.mockRejectedValue(new Error('no'));
    await click('helper-strip-stop-all');
    expect(toastRows().at(-1).text).toMatch(/could not be stopped/);
  });
});
