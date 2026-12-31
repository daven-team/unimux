// @vitest-environment jsdom
// The agents a chat started: one row that is never folded, from which each of them is one click away.
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyPage, createThreadModel, rowsOf, type ChatRow, type ThreadModel } from '../src/renderer/src/agent/threadModel';
import { chatWire } from '../src/renderer/src/agent/wire';
import type { ChatThread } from '../src/shared/chat';
import type { ThreadEvent } from '../src/shared/chatEvents';
import { axeViolations, mount, type Mounted } from './helpers/dom';

const user = (n: number): ThreadEvent => ({ type: 'userMessage', itemId: `t:${n}:0`, text: 'go', attachments: [] });
const command = (n: number): ThreadEvent => ({ type: 'itemCompleted', item: { id: `c${n}`, turnId: `t:${n}`, startedAt: n * 100 + 1, endedAt: n * 100 + 2, kind: 'command', command: 'ls', cwd: '', exitCode: 0, outputTail: '', durationMs: 1 } });
const answer = (n: number): ThreadEvent => ({ type: 'itemCompleted', item: { id: `a${n}`, turnId: `t:${n}`, startedAt: n * 100 + 3, endedAt: n * 100 + 4, kind: 'agentMessage', text: `answer ${n}` } });
const end = (n: number): ThreadEvent => ({ type: 'turnEnded', turnId: `t:${n}`, status: { status: 'completed' }, durationMs: 5000 });
const turn = (n: number): [number, ThreadEvent][] => [user(n), command(n), answer(n), end(n)].map((event) => [n * 100, event]);
const pageOf = (threadId: string, events: [number, ThreadEvent][]) => ({ threadId, events: events.map(([at, event], seq) => ({ seq, at, event })), cursor: null, hasOlder: false });
const model = (...turns: number[]): ThreadModel => applyPage(createThreadModel('t'), pageOf('t', turns.flatMap(turn)), 'tail');
const folding = { isOpenByDefault: false, chosen: new Map() };

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const src = '../src/renderer/src/';
let React: any; let withHelpers: any; let MessageList: any; let ChatRowView: any; let index: any; let ui: any; let store: any;
let mounted: Mounted;
let count = 0;
let parent = '';
let seq = 0;
const read = vi.fn();
let tell!: (change: object) => void;
const frames: Array<() => void> = [];

beforeAll(async () => {
  document.documentElement.lang = 'en';
  Object.assign(window, {
    mc: {
      platform: 'win32', on: (channel: string, heard: typeof tell) => { if (channel === 'chat:threads') tell = heard; return () => undefined; }, applyStateEdit: () => new Promise(() => undefined),
      chat: { read, visible: vi.fn(), list: async () => [], media: { removed: async () => ({ ok: true, removed: {} }) } },
    },
  });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('requestAnimationFrame', (cb: () => void) => frames.push(cb));
  for (const side of ['clientHeight', 'clientWidth']) Object.defineProperty(HTMLElement.prototype, side, { configurable: true, get: () => 800 });
  React = await import('react');
  const load = (path: string) => import(/* @vite-ignore */ src + path);
  ({ withHelpers } = await load('agent/helpers'));
  ({ MessageList } = await load('agent/MessageList'));
  ({ ChatRowView } = await load('agent/cards/ChatRowView'));
  index = await load('agent/threadIndex');
  ui = await load('agent/agentUi');
  store = await load('store');
  (await load('agent/agentDirectory')).setCatalogAgents([
    { agentRef: 'unimux:rev', name: 'Reviewer', provider: 'claude', color: '#a9a4f0', face: 'owl', builtin: false, ready: true },
    { agentRef: 'unimux:test', name: 'Tester', provider: 'claude', color: '#a9a4f0', face: 'cat', builtin: false, ready: true },
  ]);
  store.update((s: any) => ({ ...s, settings: { ...s.settings, language: 'en', appMode: 'agent' } }));
  await index.initThreadIndex();
  await import(/* @vite-ignore */ `${src}agent/mainHost`);
});

const thread = (id: string, more: object = {}) => ({ id, agentRef: 'unimux:rev', projectId: 'p', cwd: 'C:/p', title: id, provider: 'claude', status: 'idle', createdAt: 1, updatedAt: 1, archived: false, unread: 0, needsYou: false, ...more }) as unknown as ChatThread;
const change = (...upserts: ChatThread[]) => act(async () => { tell({ upserts, removed: [] }); });
const helper = (id: string, more: object = {}) => thread(`${parent}${id}`, { spawn: { byThreadId: parent, byAgentRef: 'builtin:claude', depth: 1, at: 150 }, ...more });
const q = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;
const said = () => [...q('chat-helpers').querySelectorAll('.chat-helper')].map((el) => el.textContent);
const push = (threadId: string, ...events: ThreadEvent[]) => act(async () => {
  chatWire().push({ seq: ++seq, threads: [{ threadId, events }] });
  for (const frame of frames.splice(0)) frame();
});

describe('where the agents a turn started stand', () => {
  const place = (m: ThreadModel, helpers: { id: string; at: number; isActive: boolean }[]) => {
    const { rows, last } = withHelpers(rowsOf(m, folding), m, helpers);
    return [rows.map((row: ChatRow) => (row.threads ? row.threads.join('+') : row.key)).filter((key: string) => !key.startsWith('work:')), last];
  };

  it('is under the answer of their turn, and at the end of the chat for the last one', () => {
    const m = model(1, 2, 3);
    expect(place(m, [])).toEqual([['t:1:0', 'a1', 't:2:0', 'a2', 't:3:0', 'a3'], []]);
    expect(place(m, [{ id: 'x', at: 150, isActive: false }, { id: 'y', at: 160, isActive: false }, { id: 'z', at: 350, isActive: false }]))
      .toEqual([['t:1:0', 'a1', 'x+y', 't:2:0', 'a2', 't:3:0', 'a3'], ['z']]);
  });
  it('is the end of the chat for one that works or waits, however long ago it was started', () => {
    expect(place(model(1, 2, 3), [{ id: 'x', at: 150, isActive: true }, { id: 'y', at: 160, isActive: false }])).toEqual([['t:1:0', 'a1', 'y', 't:2:0', 'a2', 't:3:0', 'a3'], ['x']]);
  });
  it('stays with a long turn of which only the end is held', () => {
    const held = applyPage(createThreadModel('t'), { ...pageOf('t', turn(3).slice(1)), cursor: 'c', hasOlder: true }, 'tail');
    expect(place(held, [{ id: 'x', at: 250, isActive: false }])[1]).toEqual(['x']);
  });
  it('has one place for an agent that the chat started and wrote to again', () => {
    const m = model(1, 2);
    const sent = { key: 'sent:k', kind: 'helpers', entryIds: [], version: 0, threads: ['x'] } as ChatRow;
    const shown = (id: string) => withHelpers([...rowsOf(m, folding), sent], m, [{ id, at: 250, isActive: true }]).rows.includes(sent);
    expect([shown('x'), shown('y')]).toEqual([false, true]);
  });
  it('is nowhere for one of a turn that is not held, unless it still works', () => {
    expect(place(model(2, 3), [{ id: 'x', at: 150, isActive: false }])).toEqual([['t:2:0', 'a2', 't:3:0', 'a3'], []]);
    expect(place(model(2, 3), [{ id: 'x', at: 150, isActive: true }])[1]).toEqual(['x']);
  });
});

beforeEach(async () => {
  parent = `p${++count}`;
  await change(thread(parent));
  read.mockResolvedValue({ ok: true, page: pageOf(parent, turn(1).map(([at, e]) => [at, JSON.parse(JSON.stringify(e).replaceAll('t:1', `${parent}:1`))])) });
  await chatWire().setVisible(parent);
  mounted = await mount(React.createElement(MessageList, { threadId: parent, renderRow: (row: object) => React.createElement(ChatRowView, { threadId: parent, row }) }));
});
afterEach(async () => { await mounted.unmount(); });

describe('the row of the agents a chat started', () => {
  it('says who they are and what each of them does now, and a click opens its chat', async () => {
    expect(q('chat-helpers')).toBeNull();
    await change(helper('r', { status: 'working' }), helper('t', { agentRef: 'unimux:test', needsYou: true, asks: { kind: 'question', text: 'Which?' } }));
    expect(said()[0]).toMatch(/^Reviewer:Working/);
    expect(said()[1]).toMatch(/^Tester:Has a question/);
    expect(q('chat-helpers').querySelectorAll('.agent-avatar-row > *')).toHaveLength(2);
    await push(`${parent}r`, { type: 'itemStarted', item: { id: 'x', turnId: `${parent}r:1`, startedAt: 1, endedAt: null, kind: 'toolCall', server: null, name: 'Read', inputSummary: 'src/cart.ts', resultSummary: null, isError: false } });
    // A step stands for a moment, as in the live line.
    expect(said()[0]).toMatch(/^Reviewer:Working/);
    await vi.waitFor(() => expect(said()[0]).toMatch(/^Reviewer:Reading cart\.ts/), 2000);
    expect(await axeViolations(mounted.container)).toEqual([]);
    await act(async () => { q(`chat-helper-${parent}r`).click(); });
    expect(ui.useAgentUi.getState().visibleThreadId).toBe(`${parent}r`);
  });

  it('stays under the answer when they are done, and in reach while one still works two turns later', async () => {
    await change(helper('r', { status: 'working' }), helper('t', { agentRef: 'unimux:test' }));
    expect(said()).toHaveLength(2);
    for (const n of [2, 3]) await push(parent, { type: 'turnStarted', turnId: `${parent}:${n}`, origin: 'user' }, { type: 'userMessage', itemId: `${parent}:${n}:0`, text: 'next', attachments: [] }, { ...answer(n), item: { ...(answer(n) as any).item, turnId: `${parent}:${n}` } } as ThreadEvent, { type: 'turnEnded', turnId: `${parent}:${n}`, status: { status: 'completed' }, durationMs: 1 });
    const rows = [...document.querySelectorAll<HTMLElement>('[data-testid="chat-helpers"]')];
    expect(rows.map((el) => [...el.querySelectorAll('.chat-helper__name')].map((name) => name.textContent))).toEqual([['Tester:'], ['Reviewer:']]);
    // The one at work stands at the end, below everything said since.
    expect(document.querySelector('[data-testid="chat-row-a3"]')!.compareDocumentPosition(rows[1]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await act(async () => { q(`chat-helper-${parent}r`).click(); });
    expect(ui.useAgentUi.getState().visibleThreadId).toBe(`${parent}r`);
  });

  it('tells a screen reader that one waits or is done, not every step', async () => {
    const news = () => q('chat-helpers').querySelector('[role="status"]')!.textContent;
    await change(helper('r', { status: 'working' }));
    expect([q('chat-helpers').getAttribute('aria-live'), news()]).toEqual(['off', '']);
    await push(`${parent}r`, { type: 'itemStarted', item: { id: 'x', turnId: `${parent}r:1`, startedAt: 1, endedAt: null, kind: 'toolCall', server: null, name: 'Read', inputSummary: 'src/cart.ts', resultSummary: null, isError: false } });
    expect(news()).toBe('');
    await change(helper('r', { needsYou: true, asks: { kind: 'question', text: 'Which?' } }));
    expect(news()).toBe('Reviewer: Has a question');
    await change(helper('r', { status: 'working' }));
    expect(news()).toBe('');
    await change(helper('r', { unread: 1 }));
    expect(news()).toBe('Reviewer: Done');
  });

  it('stays at the end with a failure or an answer nobody saw, until the user writes', async () => {
    const next = (n: number, at: number): ThreadEvent[] => [{ type: 'turnStarted', turnId: `${parent}:${n}`, origin: 'user' }, { type: 'userMessage', itemId: `${parent}:${n}:0`, text: 'next', attachments: [] }, { ...answer(n), item: { ...(answer(n) as any).item, turnId: `${parent}:${n}`, startedAt: at, endedAt: at } } as ThreadEvent, { type: 'turnEnded', turnId: `${parent}:${n}`, status: { status: 'completed' }, durationMs: 1 }];
    const isAtEnd = () => q('chat-helpers').parentElement!.classList.contains('chat-list__starting');
    await change(helper('r', { status: 'working' }));
    await push(parent, ...next(2, Date.now()));
    for (const ended of [{ status: 'error', unseenFailure: 'provider' }, { unread: 1 }, { standstill: 'limit' }]) {
      await change(helper('r', { ...ended, updatedAt: Date.now() + 5 }));
      expect(isAtEnd()).toBe(true);
    }
    // Its answer was read.
    await change(helper('r', { updatedAt: Date.now() + 5 }));
    expect(isAtEnd()).toBe(false);
    await change(helper('r', { unread: 1, updatedAt: Date.now() }));
    expect(isAtEnd()).toBe(true);
    await new Promise((done) => setTimeout(done, 20));
    await push(parent, ...next(3, Date.now()));
    expect(isAtEnd()).toBe(false);
  });

  it('stands beside the pictures of steps that are still behind the live line', async () => {
    const media = [{ id: 'm1', name: 'shot.png', mime: 'image/png', size: 1, sha256: '0', kind: 'image', origin: 'toolResult', width: 8, height: 6 }];
    const [step] = [command(2) as any];
    await push(parent, { type: 'turnStarted', turnId: `${parent}:2`, origin: 'user' }, { type: 'itemCompleted', item: { ...step.item, turnId: `${parent}:2`, media } });
    const pictures = () => [...document.querySelectorAll('.chat-list__starting .chat-step__pictures img')];
    expect(pictures()).toHaveLength(1);
    await push(parent, { type: 'turnEnded', turnId: `${parent}:2`, status: { status: 'completed' }, durationMs: 1 });
    expect([pictures().length, document.querySelectorAll('.chat-work .chat-step__pictures img').length]).toEqual([0, 1]);
  });

  it('says of one that was stopped that it was, also with something unread', async () => {
    await change(helper('a', { stopped: true, unread: 1 }), helper('b', { unread: 1 }), helper('c', { stopped: true, status: 'working' }));
    expect(said()).toEqual(['Reviewer:Stopped', 'Reviewer:Done', 'Reviewer:Working']);
  });

  it('shows three of many, first those that wait or work, and the others on a click', async () => {
    await change(...['a', 'b', 'c', 'd'].map((id) => helper(id)), helper('e', { status: 'working' }));
    expect(said()).toHaveLength(4);
    expect(said()[0]).toMatch(/^Reviewer:Working/);
    expect(q('chat-helpers-more').textContent).toBe('and 2 more');
    await act(async () => { q('chat-helpers-more').click(); });
    expect(said()).toHaveLength(5);
    expect(q('chat-helpers-more')).toBeNull();
  });
});
