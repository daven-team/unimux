// @vitest-environment jsdom
// What the threads ended with, in the main chat of their agent: at their time, with the way to them and on.
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyPage, createThreadModel, rowsOf, type ChatRow, type ThreadModel } from '../src/renderer/src/agent/threadModel';
import { chatWire } from '../src/renderer/src/agent/wire';
import type { ChatThread } from '../src/shared/chat';
import type { ThreadEvent } from '../src/shared/chatEvents';
import { axeViolations, mount, type Mounted } from './helpers/dom';

const turn = (id: string, n: number): [number, ThreadEvent][] => [
  [n * 100, { type: 'userMessage', itemId: `${id}:${n}:0`, text: 'go', attachments: [] }],
  [n * 100, { type: 'itemCompleted', item: { id: `${id}-a${n}`, turnId: `${id}:${n}`, startedAt: n * 100 + 3, endedAt: n * 100 + 4, kind: 'agentMessage', text: `answer ${n}` } }],
  [n * 100, { type: 'turnEnded', turnId: `${id}:${n}`, status: { status: 'completed' }, durationMs: 5 }],
];
const pageOf = (id: string, turns: number[], hasOlder = false) => ({ threadId: id, events: turns.flatMap((n) => turn(id, n)).map(([at, event], seq) => ({ seq, at, event })), cursor: hasOlder ? 'c' : null, hasOlder });
const model = (turns: number[], hasOlder = false): ThreadModel => applyPage(createThreadModel('t'), pageOf('t', turns, hasOlder), 'tail');

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const src = '../src/renderer/src/';
const load = (path: string) => import(/* @vite-ignore */ src + path);
let React: any; let withResults: any; let MessageList: any; let ChatRowView: any; let ui: any; let store: any; let prefs: any;
let tell!: (change: object) => void;
let mounted: Mounted;
const passOn = vi.fn();

const thread = (id: string, over: object = {}) => ({
  id, agentRef: 'unimux:rev', projectId: 'p', cwd: 'C:/p', title: id, titleSource: 'auto', provider: 'claude', status: 'idle', createdAt: 1, updatedAt: 1, archived: false, unread: 0, needsYou: false, ...over,
}) as unknown as ChatThread;
const answered = (id: string, at: number, text: string) => thread(id, { updatedAt: at, lastMessage: { from: 'agent', text, at } });
const change = (upserts: ChatThread[], removed: string[] = []) => act(async () => { tell({ upserts, removed }); });
const q = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;
const click = (id: string) => act(async () => { q(id).click(); });

beforeAll(async () => {
  document.documentElement.lang = 'en';
  Object.assign(window, {
    mc: {
      platform: 'win32', on: (channel: string, heard: typeof tell) => { if (channel === 'chat:threads') tell = heard; return () => undefined; }, applyStateEdit: () => new Promise(() => undefined),
      chat: { read: async (id: string) => ({ ok: true, page: pageOf(id, [1, 2]) }), visible: vi.fn(), list: async () => [], passOn, media: { removed: async () => ({ ok: true, removed: {} }) } },
    },
  });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
  for (const side of ['clientHeight', 'clientWidth']) Object.defineProperty(HTMLElement.prototype, side, { configurable: true, get: () => 800 });
  React = await import('react');
  ({ withResults } = await load('agent/threadResults'));
  ({ MessageList } = await load('agent/MessageList'));
  ({ ChatRowView } = await load('agent/cards/ChatRowView'));
  ui = await load('agent/agentUi');
  store = await load('store');
  prefs = await load('catalog/agentPanel/agentPrefs');
  store.update((s: any) => ({ ...s, projects: [{ id: 'p', name: 'P', path: 'C:/p', color: '#888', tabs: [], activeTabId: null, archive: [] }], activeProjectId: 'p', settings: { ...s.settings, language: 'en', appMode: 'agent' } }));
  await (await load('agent/threadIndex')).initThreadIndex();
  await load('agent/mainHost');
});

describe('where the results stand', () => {
  const place = (m: ThreadModel, ...results: [string, number][]) => (withResults(rowsOf(m, { isOpenByDefault: false, chosen: new Map() }), m, results.map(([threadId, at]) => ({ threadId, at }))) as ChatRow[])
    .map((row) => (row.kind === 'results' ? row.threads!.join('+') : row.key));

  it('is before the turn that began after them, and at the end for the new ones', () => {
    expect(place(model([1, 2]), ['a', 150], ['b', 160], ['c', 250])).toEqual(['t:1:0', 't-a1', 'a+b', 't:2:0', 't-a2', 'c']);
    // One that came while the agent was answering does not cut its answer.
    expect(place(model([1, 2]), ['a', 101])).toEqual(['t:1:0', 't-a1', 'a', 't:2:0', 't-a2']);
  });
  it('is nowhere for what belongs above the messages that were read', () => {
    expect(place(model([2], true), ['a', 150], ['b', 250])).toEqual(['t:2:0', 't-a2', 'b']);
  });
});

describe('the results in the chat', () => {
  beforeEach(async () => {
    passOn.mockReset().mockResolvedValue({ ok: true, threadId: 'main' });
    await change([thread('main', { isMain: true })]);
    await chatWire().setVisible('main');
    mounted = await mount(React.createElement(MessageList, { threadId: 'main', renderRow: (row: object) => React.createElement(ChatRowView, { threadId: 'main', row }) }));
  });
  afterEach(async () => {
    await mounted.unmount();
    prefs.setAgentPrefs('unimux:rev', { hidesResults: undefined });
    await change([], ['t1', 't2', 't3', 't4', 'bad']);
  });

  it('say which thread is done and what it answered, open it and pass it on', async () => {
    expect(q('chat-results')).toBeNull();
    await change([answered('t1', 300, 'All tests pass')]);
    expect(q('chat-result-t1').querySelector('p')!.textContent).toBe('Thread “t1” finished: All tests pass');
    expect(await axeViolations(q('chat-results'))).toEqual([]);
    await click('chat-result-pass-t1');
    expect([passOn.mock.calls, ui.useAgentUi.getState().visibleThreadId]).toEqual([[['t1']], 'main']);
    await click('chat-result-open-t1');
    expect(ui.useAgentUi.getState().visibleThreadId).toBe('t1');
    // It goes with the thread.
    await change([{ ...answered('t1', 300, 'All tests pass'), archived: true }]);
    expect(q('chat-results')).toBeNull();
  });

  it('name one that failed, without a button for the answer it has not', async () => {
    await change([thread('bad', { status: 'error', unseenFailure: 'provider', updatedAt: 300, lastMessage: { from: 'user', text: 'go', at: 200 } })]);
    expect([q('chat-result-bad').querySelector('p')!.textContent, q('chat-result-pass-bad')]).toEqual(['Thread “bad” did not finish: Provider error', null]);
    // After the next start only the mark of what nobody saw is left.
    await change([{ ...answered('bad', 300, 'I begin'), status: 'stopped', unseenFailure: 'provider' }]);
    expect(q('chat-result-bad').querySelector('p')!.textContent).toBe('Thread “bad” did not finish: Provider error');
  });

  it('are three, and the others behind a word; the agent can be told to show none', async () => {
    await change([1, 2, 3, 4].map((n) => answered(`t${n}`, 300 + n, 'Done')));
    const shown = () => [...document.querySelectorAll('.chat-result')].map((el) => el.getAttribute('data-testid'));
    expect(shown()).toEqual(['chat-result-t2', 'chat-result-t3', 'chat-result-t4']);
    await click('chat-results-more');
    expect(shown()).toHaveLength(4);
    await act(async () => { prefs.setAgentPrefs('unimux:rev', { hidesResults: true }); });
    expect(shown()).toEqual([]);
  });
});
