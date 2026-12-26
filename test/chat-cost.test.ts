// @vitest-environment jsdom
// test/chat-cost.test.ts
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as costText from '../src/renderer/src/agent/costText';
import { threadCostText, todayCost, turnCostText } from '../src/renderer/src/agent/costText';
import { rowsOf } from '../src/renderer/src/agent/threadModel';
import { chatWire } from '../src/renderer/src/agent/wire';
import type { SessionCost, UsageReport } from '../src/shared/usageLedger';
import { formatUsd } from '../src/shared/usageView';
import { axeViolations, hover, leave, mount, type Mounted } from './helpers/dom';

const tokens = { inputUncached: 1, inputCached: null, cacheWrite5m: null, cacheWrite1h: null, output: 1, reasoning: null };
const base = { model: 'm', tokens, reportedCostUsd: null, source: 'result' as const };

describe('chat costs', () => {
  it('prints costs exactly like the Usage page', () => {
    expect('formatUsd' in costText).toBe(false);
    expect(turnCostText({ ...base, costUsd: 1234.5, costSource: 'reported' }, 'en')?.text).toBe(formatUsd(1234.5, 'en'));
    expect(turnCostText({ ...base, costUsd: 1.84, costSource: 'reported' }, 'pl')?.text).toBe(formatUsd(1.84, 'pl'));
    expect(turnCostText({ ...base, costUsd: 0.004, costSource: 'estimate' }, 'en')?.text).toBe('<$0.01');
  });
  it('never shows a cost it does not know', () => {
    expect(turnCostText(null, 'en')).toBeNull();
    expect(turnCostText(base, 'en')).toBeNull();
    expect(turnCostText({ ...base, costUsd: null }, 'en')).toBeNull();
    expect(turnCostText({ ...base, costUsd: 0.12, costSource: 'reported' }, 'en')).toEqual({ text: '$0.12', source: 'podane przez dostawcę' });
    expect(turnCostText({ ...base, costUsd: 0.12, costSource: 'estimate' }, 'en')?.source).toBe('szacunek wg cen API');
  });
  it('shows a partial total of a thread as a lower bound', () => {
    expect(threadCostText({ costUsd: 1.84 }, 'en')).toBe('$1.84');
    expect(threadCostText({ costUsd: 1.84, costPartial: true }, 'en')).toBe('≥ $1.84');
    expect(threadCostText({ costUsd: 0.004, costPartial: true }, 'en')).toBe('≥ $0.00');
    expect(threadCostText({ costUsd: null, costPartial: true }, 'en')).toBeNull();
  });
  it("takes today's row of the report", () => {
    const r = { toDay: '2026-12-21', series: [{ day: '2026-12-20', byProvider: { claude: { usd: 9, tokens: 1 } } }, { day: '2026-12-21', byProvider: { claude: { usd: 1.5, tokens: 1 }, opencode: { usd: null, tokens: 1 } } }] } as never;
    expect(todayCost(r)).toBe(1.5);
  });
  it('knows no cost for a day without a price or without records', () => {
    const report = (byProvider: object) => ({ toDay: '2026-12-21', series: [{ day: '2026-12-21', byProvider }] }) as never;
    expect(todayCost(report({ opencode: { usd: null, tokens: 1 } }))).toBeNull();
    expect(todayCost(report({}))).toBeNull();
    expect(todayCost({ toDay: '2026-12-21', series: [] } as never)).toBeNull();
    expect(todayCost(report({ claude: { usd: 0, tokens: 1 } }))).toBe(0);
  });
});

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const src = '../src/renderer/src/';
let React: any; let store: any; let index: any; let Header: any; let AgentTab: any; let Row: any; let Menu: any; let List: any;
let mounted: Mounted | null = null;
const listeners: Record<string, ((change: any) => void)[]> = {};
const costs = vi.fn<(q: object) => Promise<Record<string, SessionCost>>>();
const report = vi.fn<(q: { agentRef?: string }) => Promise<UsageReport>>();

const thread = (id: string, o: object = {}) => ({ id, agentRef: 'builtin:claude', projectId: 'p', cwd: 'C:/p', title: id, titleSource: 'auto', provider: 'claude', model: null, permission: 'ask', status: 'idle', createdAt: 1, updatedAt: 1, archived: false, unread: 0, needsYou: false, ...o });
const cost = (o: Partial<SessionCost> = {}): SessionCost => ({ usd: 1.5, source: 'estimate', tokens, cacheHitRate: 0.885, model: 'm', ...o });
const today = (usd: number | null) => ({ toDay: '2026-12-22', series: [{ day: '2026-12-22', byProvider: { claude: { usd, tokens: 1 } } }] }) as unknown as UsageReport;
const q = (testId: string) => document.querySelector(`[data-testid="${testId}"]`) as HTMLElement;
const emit = (channel: string, change: object) => act(async () => { for (const cb of [...listeners[channel] ?? []]) cb(change); });
const ledgerChanged = (...threadIds: string[]) => emit('ledger:changed', { at: 1, sessionIds: threadIds.length > 0 ? ['s'] : [], threadIds });

beforeAll(async () => {
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  Object.assign(window, {
    mc: {
      platform: 'win32',
      on: (channel: string, cb: (change: unknown) => void) => { (listeners[channel] ??= []).push(cb); return () => { listeners[channel] = listeners[channel].filter((l) => l !== cb); }; },
      chat: { list: async () => [], models: async () => ({ source: 'none', models: [] }), visible: () => undefined, read: async (threadId: string) => ({ ok: true, page: { threadId, events: [], cursor: null, hasOlder: false, wireSeq: 0 } }) },
      ledger: { costs, report },
      applyStateEdit: () => new Promise(() => undefined),
    },
  });
  React = await import('react');
  const load = (path: string) => import(/* @vite-ignore */ src + path);
  store = await load('store');
  index = await load('agent/threadIndex');
  ({ ChatHeader: Header } = await load('agent/ChatHeader'));
  AgentTab = (await load('agent/AgentTab')).default;
  ({ ChatRowView: Row } = await load('agent/cards/ChatRowView'));
  ({ ContextMenuHost: Menu } = await load('ui/ContextMenu'));
  ({ AgentList: List } = await load('agent/AgentList'));
  const { setProviderViews } = await load('agent/agentDirectory');
  setProviderViews(['claude', 'codex'].map((id) => ({ id, displayName: id, enabled: true, agentReady: true })));
  await index.initThreadIndex();
});
beforeEach(() => {
  costs.mockReset().mockResolvedValue({});
  report.mockReset().mockResolvedValue(today(null));
  store.update((s: any) => ({ ...s, settings: { ...s.settings, language: 'en' }, projects: [{ ...s.projects[0], id: 'p', name: 'P', path: 'C:\\p', tabs: [], activeTabId: null, archive: [] }], activeProjectId: 'p' }));
});
afterEach(async () => {
  vi.useRealTimers();
  await mounted?.unmount();
  mounted = null;
  await emit('chat:threads', { upserts: [], removed: ['main', 'side', 'other'] });
});

describe('the facts of an answer', () => {
  let seq = 0;
  let count = 0;
  /** The first line of the menu of an answer. */
  const factsOf = async (answer: string, usage: object | null, durationMs = 72_000) => {
    const id = `f${++count}`;
    await chatWire().setVisible(id);
    const said = (item: string) => ({ type: 'itemCompleted', item: { id: item, turnId: `${id}:1`, startedAt: 1, endedAt: 2, kind: 'agentMessage', text: item } });
    await act(async () => chatWire().push({ seq: ++seq, threads: [{ threadId: id, events: [said('a'), said('b'), ...(usage ? [{ type: 'usage', turnId: `${id}:1`, ...usage }] : []), { type: 'turnEnded', turnId: `${id}:1`, status: { status: 'completed' }, durationMs }] as never }] }));
    await vi.waitFor(() => expect(rowsOf(chatWire().store(id).get())).toHaveLength(2));
    mounted = await mount(React.createElement('div', null, ...rowsOf(chatWire().store(id).get()).map((row) => React.createElement(Row, { key: row.key, threadId: id, row })), React.createElement(Menu)));
    await act(async () => q(`chat-row-menu-${answer}`).click());
    const line = q('chat-row-facts');
    if (line) expect(line.getAttribute('aria-disabled') ?? String((line as HTMLButtonElement).disabled)).toBe('true');
    // The keyboard passes over the line, so the menu itself says it.
    expect(document.querySelector('[role="menu"]')!.getAttribute('aria-label')).toBe(line?.textContent ?? null);
    return line?.textContent ?? null;
  };
  const usage = { ...base, model: 'claude-sonnet-5-5', costUsd: 1.22, costSource: 'estimate' };

  it('are the first line of its menu: how long, with what, for how much', async () => {
    expect(await factsOf('b', usage)).toBe('1 min 12 s · Sonnet 5.5 · $1.22');
    // Nothing of them stands in the chat.
    expect(document.querySelector('.chat-row')!.parentElement!.textContent).not.toMatch(/Sonnet|1\.22/);
    expect(await axeViolations(document.body)).toEqual([]);
  });
  it('say only what is known', async () => {
    expect(await factsOf('b', { ...usage, costUsd: null })).toBe('1 min 12 s · Sonnet 5.5');
    await mounted!.unmount();
    expect(await factsOf('b', null, 400)).toBeNull();
  });
  it('belong to the last answer of the turn, not to what it said on the way', async () => {
    expect(await factsOf('a', usage)).toBeNull();
  });
});

describe('cost of a thread', () => {
  const show = async (o: object = { costUsd: 1.84 }) => { mounted = await mount(React.createElement(Header, { thread: thread('main', o), draft: null })); };
  const card = () => q('chat-cost-card');
  const lines = () => [...card().children].map((el) => [...el.children].map((c) => c.textContent).join(' ') || el.textContent);
  const click = (el: HTMLElement) => act(async () => { el.click(); });

  it('explains itself on hover with what the ledger knows, and follows its changes', async () => {
    costs.mockResolvedValue({ main: cost() });
    vi.useFakeTimers();
    await show();
    expect(q('chat-cost').textContent).toBe('$1.84');
    expect(costs).not.toHaveBeenCalled();
    await hover(q('chat-cost'));
    await act(async () => { await vi.advanceTimersByTimeAsync(300); });
    expect(costs).toHaveBeenCalledWith({ threadIds: ['main'] });
    expect(lines()).toEqual(['Thread cost $1.84', 'API price estimate $1.50', 'Cache hit rate: 89%']);

    // A price the ledger lacks says nothing about the total.
    costs.mockResolvedValue({ main: cost({ usd: null, cacheHitRate: null }) });
    await ledgerChanged('other');
    expect(costs).toHaveBeenCalledTimes(1);
    await ledgerChanged('main');
    expect(lines()).toEqual(['Thread cost $1.84']);
    await leave(q('chat-cost'));
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    expect(card()).toBeNull();
    await ledgerChanged('main');
    expect(costs).toHaveBeenCalledTimes(2);
  });
  it('names both sources of a mixed cost, and opens on a click', async () => {
    costs.mockResolvedValue({ main: cost({ source: 'mixed', cacheHitRate: null }) });
    await show();
    await click(q('chat-cost'));
    expect(lines()).toEqual(['Thread cost $1.84', 'reported by the provider + API price estimate $1.50']);
    expect(await axeViolations(document.body)).toEqual([]);
  });
  it('marks a total that misses turns without a price', async () => {
    costs.mockResolvedValue({ main: cost({ cacheHitRate: null }) });
    await show({ costUsd: 1.84, costPartial: true });
    expect(q('chat-cost').textContent).toBe('≥ $1.84');
    expect(q('chat-cost').getAttribute('aria-label')).toBe('Thread cost: ≥ $1.84 (Some turns have no price)');
    await click(q('chat-cost'));
    expect(lines()).toEqual(['Thread cost ≥ $1.84', 'API price estimate $1.50', 'Some turns have no price']);
  });
  it('is told in full by the details too: a narrow head has no room for it', async () => {
    costs.mockResolvedValue({ main: cost() });
    const { useAgentUi } = await import(/* @vite-ignore */ `${src}agent/agentUi`);
    const tell = (o: object) => emit('chat:threads', { upserts: [thread('main', o)], removed: [] });
    await tell({ costUsd: 1.84, costPartial: true });
    useAgentUi.setState({ visibleThreadId: 'main' });
    mounted = await mount(React.createElement(AgentTab));
    const told = [...q('chat-details-cost').children].map((el) => [...el.children].map((c) => c.textContent).join(' ') || el.textContent);
    expect(told).toEqual(['≥ $1.84', 'API price estimate $1.50', 'Cache hit rate: 89%', 'Some turns have no price']);
    expect(await axeViolations(document.body)).toEqual([]);
    await tell({ costUsd: null });
    expect(q('chat-details-cost')).toBeNull();
    await act(async () => useAgentUi.setState({ visibleThreadId: null }));
  });
  it('shows its total alone while the ledger has nothing, and no cost it does not know', async () => {
    await show();
    await click(q('chat-cost'));
    expect(lines()).toEqual(['Thread cost $1.84']);
    await mounted!.unmount();
    await show({ costUsd: null, tokens });
    expect(q('chat-cost')).toBeNull();
  });
});

describe('cost of an agent today', () => {
  const tip = () => q('agent-item-builtin-claude')?.querySelector<HTMLElement>('.list-row__name')?.title;
  const show = async () => { mounted = await mount(React.createElement(List)); };

  it('is in the tooltip of the agent, and follows its threads in every project', async () => {
    report.mockResolvedValue(today(1.5));
    await emit('chat:threads', { upserts: [thread('main', { projectId: 'q' }), thread('other', { agentRef: 'builtin:gone' })], removed: [] });
    await show();
    expect(tip()).toBe('Today: $1.50');
    // An agent without threads has spent nothing: nobody asks.
    expect(report.mock.calls).toEqual([[{ days: 7, agentRef: 'builtin:claude' }]]);

    report.mockResolvedValue(today(2));
    await ledgerChanged('other');
    expect(tip()).toContain('$1.50');
    await ledgerChanged('main');
    expect(tip()).toContain('$2.00');
    report.mockResolvedValue(today(null));
    await ledgerChanged(); // a reset
    expect(tip()).toBe('');
  });
  it('is read with the first thread of the agent, and keeps the newest answer', async () => {
    await show();
    expect(report).not.toHaveBeenCalled();
    let answerFirst = (_: UsageReport) => {};
    report.mockReturnValueOnce(new Promise((resolve) => { answerFirst = resolve; }));
    await emit('chat:threads', { upserts: [thread('main')], removed: [] });
    report.mockResolvedValue(today(3));
    await ledgerChanged('main');
    await act(async () => answerFirst(today(1)));
    expect(tip()).toContain('$3.00');
  });
  it('starts again at midnight', async () => {
    vi.useFakeTimers({ now: new Date(2026, 11, 22, 23, 59) });
    report.mockResolvedValue(today(1.5));
    await emit('chat:threads', { upserts: [thread('main')], removed: [] });
    await show();
    expect(tip()).toContain('$1.50');
    report.mockResolvedValue(today(null));
    await act(async () => { await vi.advanceTimersByTimeAsync(62_000); });
    expect(tip()).toBe('');
  });
});
