// @vitest-environment jsdom
// The home panel of Agent mode (agent/AgentList.tsx): who needs the user on top, once, then the agents with what they said last.
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentSummary } from '../src/renderer/src/agent/agentDirectory';
import type { ChatThread } from '../src/shared/chat';
import { axeViolations, blur, mount, press, typeInto, type Mounted } from './helpers/dom';
import { loadInOrder } from './helpers/load';

vi.mock('../src/renderer/src/terminals/TerminalManager', () => ({ terminals: new Proxy({}, { get: () => () => ({ cols: 80, rows: 24 }) }) }));

const listeners: Record<string, Array<(...args: any[]) => void>> = {};
const emit = (channel: string, ...args: unknown[]) => act(async () => { for (const cb of listeners[channel] ?? []) cb(...args); });
const list = vi.fn(async (): Promise<object[]> => []);
const runs = vi.fn(async (): Promise<object[]> => []);
const goOn = vi.fn(); const archive = vi.fn(); const markRead = vi.fn(async () => ({ ok: true }));
/** The last turn of every chat was cut off after the agent had begun. */
const cutPage = (id: string) => ({
  ok: true, page: {
    threadId: id, cursor: null, hasOlder: false, wireSeq: 0,
    events: [
      { type: 'userMessage', itemId: `${id}:1:0`, turnId: `${id}:1`, text: 'Do it', attachments: [] },
      { type: 'itemCompleted', item: { id: `${id}:i`, turnId: `${id}:1`, startedAt: 1, endedAt: 2, kind: 'agentMessage', text: 'Half of it' } },
      { type: 'turnEnded', turnId: `${id}:1`, status: { status: 'interrupted' }, durationMs: 1 },
    ].map((event, i) => ({ seq: i + 1, at: i + 1, event })),
  },
});

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const src = '../src/renderer/src/';
const load = (path: string) => import(/* @vite-ignore */ src + path);
let h: any; let store: any; let ui: any; let directory: any; let parts: any[];
let mounted: Mounted | null = null;

const MIN = 60_000;
const ago = (minutes: number) => Date.now() - minutes * MIN;
const chat = (id: string, o: Partial<ChatThread> = {}): ChatThread => ({
  id, agentRef: 'unimux:tester', projectId: 'p', cwd: 'C:/p', title: id, titleSource: 'auto', provider: 'claude', model: null, permission: 'ask', status: 'idle',
  createdAt: 1, updatedAt: 1, archived: false, unread: 0, needsYou: false, ...o,
}) as ChatThread;
const said = (text: string, minutes: number, from: 'agent' | 'user' = 'agent') => ({ lastMessage: { from, text, at: ago(minutes) }, updatedAt: ago(minutes) });
const asks = (text: string, minutes = 2) => ({ status: 'needsYou' as const, needsYou: true, asks: { kind: 'question' as const, text }, updatedAt: ago(minutes) });
const cutOff = { status: 'stopped' as const, standstill: 'cut-off' as const };
const agent = (name: string, o: object = {}) => ({ agentRef: `unimux:${name}`, name, provider: 'claude', color: '#dda68c', face: 'cat', builtin: false, ready: true, scope: 'unimux', ...o }) as AgentSummary;

const q = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`)!;
const click = (el: Element) => act(async () => { (el as HTMLElement).click(); });
const menuOf = (el: Element) => act(async () => { el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })); });
/** Every row of the panel from the top, by its test id. */
const rows = () => [...q('agent-list').querySelectorAll<HTMLElement>('.list-row, .list-sub')].map((el) => el.dataset.testid!);
const line = (id: string) => q(id).querySelector('.list-row__line')?.textContent;
const hidden = () => q('needs-group')?.querySelectorAll('.list-row').length ?? 0;
const moved = (el: Element) => act(async () => { el.dispatchEvent(new MouseEvent('pointermove', { bubbles: true })); });
const left = (el: Element) => act(async () => { el.dispatchEvent(new MouseEvent('pointerout', { bubbles: true, relatedTarget: document.body })); });
const shown = () => ui.useAgentUi.getState().visibleThreadId;

const known = new Set<string>();
async function have(...chats: ChatThread[]) {
  chats.forEach((c) => known.add(c.id));
  await emit('chat:threads', { upserts: chats, removed: [] });
}
const settle = () => act(async () => { for (let i = 0; i < 6; i++) await new Promise((done) => { setTimeout(done, 5); }); });
/** Waits until something is gone: `vi.waitFor` would start the next look before the last one is over. */
async function gone(testId: string) {
  for (let i = 0; i < 100 && q(testId); i++) await settle();
  expect(q(testId)).toBeNull();
}
let hasFocus = false;
async function look(isLooking: boolean) {
  hasFocus = isLooking;
  await act(async () => { window.dispatchEvent(new Event(isLooking ? 'focus' : 'blur')); });
}
const grid = (id: string, ...cells: string[]) => ({ id, name: `Grid ${id}`, layout: { cols: 1, rows: 1, areas: [] }, cells: cells.map((cell) => ({ id: cell, name: `Cell ${cell}`, profileId: 'claude' })) });
const project = (id: string, name: string, ...tabs: { id: string }[]) => ({ id, name, path: `C:\\${id}`, color: '#3b82f6', tabs, activeTabId: tabs[0]?.id ?? null, archive: [] });

beforeAll(async () => {
  Element.prototype.scrollIntoView = vi.fn();
  vi.spyOn(document, 'hasFocus').mockImplementation(() => hasFocus);
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  Object.assign(window, {
    mc: {
      platform: 'win32',
      features: async () => ({ agentMode: true }),
      on: (channel: string, cb: () => void) => { (listeners[channel] ??= []).push(cb); return () => { listeners[channel] = listeners[channel].filter((l) => l !== cb); }; },
      chat: { visible: vi.fn(), list, read: async (id: string) => cutPage(id), goOn, archive, markRead, models: async () => ({ source: 'none', models: [] }), channels: { list: async () => [], requests: async () => [] } },
      providers: { list: async () => [], secretNames: async () => [] },
      ledger: { costs: async () => ({}), report: async () => ({ toDay: '', series: [] }) },
      catalog: { list: async () => [], read: async () => ({ ok: false, code: 'notFound' }) },
      detach: { revealCell: vi.fn() },
      workflows: { runs, list: async () => [{ id: 'w', name: 'Release' }] },
      applyStateEdit: () => new Promise(() => undefined),
    },
  });
  h = (await import('react')).createElement;
  store = await load('store');
  ui = await load('agent/agentUi');
  directory = await load('agent/agentDirectory');
  const head = await load('agent/AgentListHead');
  parts = [
    head.AgentListTitle, head.AgentListActions, (await load('agent/NeedsBadge')).NeedsBadge, (await load('agent/AgentList')).AgentList,
    (await load('ui/ContextMenu')).ContextMenuHost, (await load('ui/ConfirmDialog')).ConfirmHost, (await load('ui/Toast')).ToastHost,
  ];
  // The group brings its rows with the first one.
  await loadInOrder(load, ['agent/ChatRows', 'agent/CutOffRow', 'agent/newChatMenu']);
  await (await load('features')).loadFeatures();
  // From now on it hears of every change.
  await (await load('agent/threadIndex')).initThreadIndex();
}, 60000);

async function show(state: object = {}, uiState: object = {}, language = 'pl') {
  await act(async () => {
    store.setUi({ settingsActive: false, railView: null, waits: {}, statuses: {}, ...uiState });
    store.update((s: any) => ({
      ...s, projects: [project('p', 'sklep'), project('q', 'blog')], activeProjectId: 'p', ...state,
      settings: { ...s.settings, language, appMode: 'agent', agentMode: { maxLiveSessions: 2 } },
    }));
  });
  mounted = await mount(h('div', null, ...parts.map((part, i) => h(part, { key: i }))));
  await settle();
}

beforeEach(() => {
  hasFocus = false;
  for (const f of [goOn, archive]) f.mockReset().mockResolvedValue({ ok: true });
  markRead.mockClear();
  ui.useAgentUi.setState({ visibleThreadId: null, draft: null, selectedAgentRef: null });
  directory.setProviderViews([{ id: 'claude', displayName: 'Claude Code', enabled: true, agentReady: true }]);
  directory.setCatalogAgents([agent('tester'), agent('recenzent'), agent('autor')]);
});
afterEach(async () => {
  vi.useRealTimers();
  await mounted?.unmount();
  mounted = null;
  await emit('chat:threads', { upserts: [], removed: [...known] });
  known.clear();
});

describe('the rows', () => {
  it('says in one sentence who needs the user and with what, and since when', async () => {
    await have(chat('m', { agentRef: 'unimux:recenzent', ...asks('usunąć stare migracje?') }), chat('t', { ...said('42 testy zielone', 5), isMain: true }), chat('a', { agentRef: 'unimux:autor', isMain: true, ...said('Dodaj opis', 60, 'user') }));
    await show();
    expect(rows()).toEqual(['thread-item-m', 'agent-item-unimux-tester', 'agent-item-unimux-autor']);
    expect(q('thread-item-m').getAttribute('aria-label')).toBe('recenzent czeka na Ciebie, usunąć stare migracje?, 2 minuty temu');
    expect(q('agent-item-unimux-tester').getAttribute('aria-label')).toBe('tester, 42 testy zielone, 5 minut temu');
    expect(line('agent-item-unimux-autor')).toBe('Ty: Dodaj opis');
    expect(q('needs-count').textContent).toBe('1');
    expect(q('rail-badge').getAttribute('aria-label')).toBe('Potrzebują Cię: 1');
    expect(await axeViolations(q('agent-list'))).toEqual([]);
    await click(q('thread-item-m'));
    expect(shown()).toBe('m');
  });

  it('has a chat once: in the group, else under its agent', async () => {
    await have(chat('m', asks('Która gałąź?')), chat('n', { ...said('Gotowe', 3), isMain: true }));
    await show();
    await press(q('agent-item-unimux-tester'), 'ArrowRight');
    const ids = () => rows().filter((id) => id.startsWith('thread-item-'));
    expect(ids()).toEqual(['thread-item-m']);
    expect(line('agent-item-unimux-tester')).toBe('Gotowe');
    await blur(q('agent-item-unimux-tester'));
    await have(chat('m', { ...said('Zrobione', 0) }));
    // The row stands a moment longer, without the mark.
    expect([q('thread-item-m').getAttribute('aria-label'), q('thread-item-m').querySelector('[data-state]')]).toEqual(['tester, Zrobione, teraz', null]);
    await gone('needs-group');
    await press(q('agent-item-unimux-tester'), 'ArrowRight');
    expect(ids()).toEqual(['thread-item-m']);
  });

  it('keeps the chat the user looks at in its place with the mark, and lifts it once the window loses the focus', async () => {
    await have(chat('m', { ...said('Gotowe', 5), isMain: true }));
    await act(async () => ui.openThread('m'));
    await show();
    const { noteSeenThread } = await load('agent/threadIndex');
    await act(async () => noteSeenThread('m'));
    await look(true);
    await have(chat('m', { ...asks('Która gałąź?'), isMain: true }));
    expect([q('needs-group'), q('rail-badge')]).toEqual([null, null]);
    expect(line('agent-item-unimux-tester')).toBe('Która gałąź?');
    expect(q('agent-item-unimux-tester').querySelector('[data-state]')!.getAttribute('data-state')).toBe('ask');
    await look(false);
    expect(q('needs-group').querySelector('[data-testid="thread-item-m"]')).not.toBeNull();
    expect(q('rail-badge').textContent).toBe('1');
    await act(async () => noteSeenThread(null));
  });

  it('does not move while the pointer or a key is in the list, and moves when they leave', async () => {
    await have(chat('t', said('Raz', 10)), chat('r', { agentRef: 'unimux:recenzent', isMain: true, ...said('Dwa', 20) }));
    await show();
    const agents = () => rows().filter((id) => id.startsWith('agent-item-'));
    const before = agents();
    expect(before.slice(0, 2)).toEqual(['agent-item-unimux-tester', 'agent-item-unimux-recenzent']);
    const row = q('agent-item-unimux-tester');
    await moved(row);
    await have(chat('r', { agentRef: 'unimux:recenzent', isMain: true, ...said('Trzy', 0) }));
    expect(agents()).toEqual(before);
    expect(line('agent-item-unimux-recenzent')).toBe('Trzy');
    // One that starts to ask does not push the rows down either; the number says it.
    await have(chat('r', { agentRef: 'unimux:recenzent', ...asks('Mogę?') }));
    expect([q('needs-group'), agents(), q('rail-badge').textContent]).toEqual([null, before, '1']);
    await left(q('agent-list').querySelector('[data-panel-scroll]')!);
    expect(rows().slice(0, 2)).toEqual(['thread-item-r', 'agent-item-unimux-tester']);

    await press(q('agent-item-unimux-tester'), 'ArrowDown');
    const keyed = agents();
    await have(chat('new', { agentRef: 'unimux:autor', ...said('Nowe', 0) }));
    expect(agents()).toEqual(keyed);
  });

  it('is held by a key only for a while, and never by typing in the search', async () => {
    await have(chat('t', said('Raz', 10)));
    await show();
    const input = q('agent-search').querySelector('input')!;
    await act(async () => input.focus());
    await press(input, 'a');
    await have(chat('m', asks('Mogę?')));
    expect(q('needs-group')).not.toBeNull();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      await press(q('agent-item-unimux-tester'), 'ArrowDown');
      await have(chat('n', { agentRef: 'unimux:autor', ...asks('A ja?') }));
      expect(q('needs-group').querySelector('[data-testid="thread-item-n"]')).toBeNull();
      await act(async () => { vi.advanceTimersByTime(5100); });
      expect(q('needs-group').querySelector('[data-testid="thread-item-n"]')).not.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the chats under an open agent and the unread ones where they are under the pointer', async () => {
    await have(...['a', 'b', 'c'].map((id, i) => chat(id, { ...said(id, i + 1), unread: 1 })));
    await show();
    await press(q('agent-item-unimux-tester'), 'ArrowRight');
    await blur(q('agent-item-unimux-tester'));
    const ids = () => rows().filter((id) => id.startsWith('thread-item-'));
    expect(ids()).toEqual(['thread-item-a', 'thread-item-b', 'thread-item-c']);
    await moved(q('thread-item-a'));
    await have(chat('c', { ...said('Nowe', 0), unread: 2 }));
    expect(ids()).toEqual(['thread-item-a', 'thread-item-b', 'thread-item-c']);
    await left(q('agent-list').querySelector('[data-panel-scroll]')!);
    expect(ids()).toEqual(['thread-item-c', 'thread-item-a', 'thread-item-b']);

    await click(q('list-tab-unread'));
    await moved(q('thread-item-c'));
    await have(chat('b', { ...said('Nowsze', 0), updatedAt: Date.now() + 5, unread: 2 }), chat('d', { ...said('Najnowsze', 0), unread: 1 }));
    expect(ids()).toEqual(['thread-item-c', 'thread-item-a', 'thread-item-b', 'thread-item-d']);
    // Rows of one agent are told apart by their titles.
    expect([q('thread-item-a').querySelector('.list-row__name')!.textContent, q('thread-item-a').getAttribute('aria-label')]).toEqual(['tester a', expect.stringMatching(/^tester, a, /)]);
  });

  it('tells of a failure of the main chat with its time, and of one of a thread in its own row', async () => {
    // Noon: two hours before a time after midnight are yesterday.
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 5, 10, 12, 0) });
    await have(chat('bad', { ...said('Zaczynam', 120), isMain: true, unseenFailure: 'provider' }), chat('good', said('Gotowe', 1)), chat('worse', { ...said('Raz', 1), unseenFailure: 'provider' }));
    await show();
    expect(q('agent-item-unimux-tester').getAttribute('aria-label')).toBe('tester, Błąd dostawcy, 2 godziny temu');
    expect([q('thread-item-worse').getAttribute('aria-label'), q('thread-item-good')]).toEqual(['worse, Błąd dostawcy, 1 minutę temu', null]);
    await click(q('agent-item-unimux-tester'));
    expect(shown()).toBe('bad');
  });

  it('says the day of a limit that ends on another one', async () => {
    const at = new Date(Date.now() + 3 * 24 * 60 * MIN);
    // It goes on a minute after the limit has ended.
    await have(chat('t', { ...said('Raz', 1), isMain: true, standstill: 'limit', resumeAt: at.getTime() + 60_000 }));
    await show();
    expect(line('agent-item-unimux-tester')).toBe(`Limit do ${at.toLocaleDateString('pl', { day: 'numeric', month: 'long' })}, ${at.toLocaleTimeString('pl', { hour: '2-digit', minute: '2-digit' })}`);
  });

  it('has the thread that another agent started under its own agent, and says so when it needs the user', async () => {
    const helper = (id: string, o: object = {}) => chat(id, { agentRef: 'unimux:recenzent', spawn: { byThreadId: 'boss', depth: 1, at: 1 }, status: 'working', ...o });
    await have(chat('boss', { ...said('Dzielę pracę', 1), isMain: true, status: 'working' }), helper('h1'), helper('h2'));
    await show();
    expect(line('agent-item-unimux-tester')).toBe('Pracuje z 2 agentami');
    expect(rows().filter((id) => id.startsWith('thread-item-')).sort()).toEqual(['thread-item-h1', 'thread-item-h2']);
    await have(helper('h1', asks('Usunąć plik?')));
    expect([line('thread-item-h1'), q('thread-item-h1').querySelector('.list-row__name')!.textContent]).toEqual(['Usunąć plik?', 'recenzent']);
    expect(rows().filter((id) => id.startsWith('thread-item-'))).toEqual(['thread-item-h1', 'thread-item-h2']);
    // Both are done: the answers were for the one that asked, so they are quiet, with a dot on the row and on what holds them.
    await have(helper('h1', { ...said('test', 5), status: 'idle', unread: 1 }), helper('h2', { ...said('Starsze', 9), status: 'idle', unread: 1 }));
    await gone('thread-item-h1');
    expect([q('agent-item-unimux-recenzent').querySelector('.unseen-dot') !== null, q('list-row-unread')]).toEqual([true, null]);
    expect(q('list-tab-unread').textContent).toBe('Nieprzeczytane');
    await click(q('agent-item-unimux-recenzent'));
    expect([shown(), q('thread-older-toggle').textContent, q('thread-older-toggle').querySelector('.unseen-dot') !== null]).toEqual([null, 'Wątki (2)', true]);
    await click(q('thread-older-toggle'));
    await click(q('thread-item-h1'));
    expect(shown()).toBe('h1');
    // The dots go one by one when the chats are opened, or all at once.
    await have(helper('h1', { ...said('test', 5), status: 'idle' }));
    expect(['agent-item-unimux-recenzent', 'thread-item-h1', 'thread-item-h2'].map((id) => q(id).querySelector('.unseen-dot') !== null)).toEqual([false, false, true]);
    expect(q('thread-item-h2').getAttribute('aria-label')).toMatch(/Nowa odpowiedź/);
    await menuOf(q('list-tab-unread'));
    await click(q('list-mark-read'));
    expect(markRead).toHaveBeenLastCalledWith(['h2']);
  });

  it('marks the tab of a chat as its row does', async () => {
    const [{ ChatTabs }, { useOpenChats }] = [await load('agent/chatTabs'), await load('shell/openChats')];
    const asked = (o: object = {}) => chat('h', { ...said('test', 5), agentRef: 'unimux:recenzent', unread: 1, spawn: { byThreadId: 'boss', depth: 1, at: 1 }, ...o });
    await have(asked());
    const tabs = await mount(h(ChatTabs));
    const { Mark } = useOpenChats.getState().parts;
    await tabs.unmount();
    mounted = await mount(h(Mark, { chatKey: 'chat:h' }));
    const mark = () => mounted!.container.querySelector('[role="img"]')!.getAttribute('aria-label');
    expect(mark()).toBe('Nowa odpowiedź');
    await have(asked({ userWrote: true }));
    expect(mark()).toBe('Nieprzeczytane: 1');
  });

  it('lifts the chat that started a copy of its agent when the copy asks', async () => {
    const copy = (o: object) => chat('copy', { spawn: { byThreadId: 'boss', depth: 1, at: 1 }, ...o });
    await have(chat('boss', said('Dzielę pracę', 1)), copy({ status: 'working' }));
    await show();
    expect(rows().filter((id) => id.includes('copy'))).toEqual([]);
    await have(copy(asks('Usunąć plik?')));
    expect(line('thread-item-boss')).toBe('tester: Usunąć plik?');
    await click(q('thread-item-boss'));
    expect(shown()).toBe('copy');
  });

  it('has every one of 40 agents once, and shows a file that cannot be used', async () => {
    directory.setCatalogAgents([...Array.from({ length: 39 }, (_, i) => agent(`a${i}`)), agent('zepsuty', { broken: true, ready: false })]);
    await show();
    const all = rows().filter((id) => id.startsWith('agent-item-'));
    expect([all.length, new Set(all).size]).toEqual([40, 40]);
    expect(line('agent-item-unimux-zepsuty')).toBe('Nie można użyć pliku agenta');
    expect(q('agent-item-unimux-zepsuty-plus')).toBeNull();
  });

  it('puts a chat away at once and brings it back with one click', async () => {
    await have(chat('m', said('Gotowe', 1)), chat('n', said('Też', 2)));
    await show();
    await press(q('agent-item-unimux-tester'), 'ArrowRight');
    await menuOf(q('thread-item-m'));
    await click(q('thread-menu-archive'));
    expect([archive.mock.calls, q('dialog-confirm')]).toEqual([[['m', true]], null]);
    expect(document.body.textContent).toContain('Zarchiwizowano');
    const undo = [...document.querySelectorAll<HTMLElement>('button')].find((el) => el.textContent === 'Cofnij')!;
    await click(undo);
    expect(archive.mock.lastCall).toEqual(['m', false]);
  });
});

describe('the group on top', () => {
  const run = { runId: 'r', workflowId: 'w', projectId: 'q', status: 'waitingApproval', currentStep: 's', startedAt: ago(1), log: [{ stepId: 's', status: 'running', startedAt: ago(1), output: 'Opublikować?' }] };

  it('has the chats, the cells and the runs of every project, the longest wait first, three of them', async () => {
    await have(...['a', 'b', 'c', 'd'].map((id, i) => chat(id, { projectId: i < 2 ? 'p' : 'q', ...asks(`Pytanie ${id}`, 10 + i) })));
    await show(
      { projects: [project('p', 'sklep'), project('q', 'blog', grid('g', 'x', 'busy'))] },
      { statuses: { x: 'waiting', busy: 'working' }, waits: { x: { kind: 'permission', tool: 'Bash', since: ago(30) } } },
    );
    expect([hidden(), q('needs-count').textContent, q('needs-more').textContent]).toEqual([3, '5', 'jeszcze 2']);
    await click(q('needs-more'));
    expect(rows().slice(0, 5)).toEqual(['need-cell-x', 'thread-item-d', 'thread-item-c', 'thread-item-b', 'thread-item-a']);
    // In the place it has in the list of projects: under the search, over the tabs.
    for (const [first, then] of [['agent-search', 'needs-group'], ['needs-group', 'list-tab-all']]) expect(q(first).compareDocumentPosition(q(then)) & Node.DOCUMENT_POSITION_FOLLOWING, then).toBeTruthy();
    await click(q('list-tab-unread'));
    expect(hidden()).toBe(5);
    await click(q('list-tab-all'));
    expect(line('need-cell-x')).toBe('blog · Czeka na zgodę: polecenie');
    expect(line('thread-item-d')).toBe('blog · Pytanie d');
    expect(line('thread-item-a')).toBe('Pytanie a');
    runs.mockResolvedValue([run]);
    await emit('workflows:run', run);
    await settle();
    expect(q('needs-count').textContent).toBe('6');
    expect([hidden(), line('need-run-r')]).toEqual([6, 'blog · Opublikować?']);
    expect(await axeViolations(q('agent-list'))).toEqual([]);
    await click(q('need-cell-x'));
    expect([store.getS().settings.appMode, store.getS().activeProjectId]).toEqual(['cli', 'q']);
    runs.mockResolvedValue([]);
    await emit('workflows:run', { ...run, status: 'completed' });
    await settle();
  });

  it('joins chats that were cut off, and goes on with them only after the click, as many at once as may run', async () => {
    await have(...[1, 2, 3, 4, 5].map((i) => chat(`c${i}`, { ...cutOff, updatedAt: ago(i) })));
    await show();
    expect([hidden(), q('need-cut-off').querySelector('.list-row__name')!.textContent]).toEqual([1, 'Przerwane: 5']);
    expect(rows().filter((id) => id.startsWith('thread-item-'))).toEqual([]);
    await click(q('need-cut-off'));
    expect(rows().filter((id) => id.startsWith('thread-item-'))).toHaveLength(5);
    expect(goOn).not.toHaveBeenCalled();
    expect(await axeViolations(q('agent-list'))).toEqual([]);
    await click(q('need-cut-off-continue'));
    await settle();
    // Two sessions may live at once: the others wait until one is done.
    expect([q('dialog-confirm'), goOn.mock.calls.length]).toEqual([null, 2]);
    const [first] = goOn.mock.calls[0]!;
    expect(goOn.mock.calls[0]).toEqual([first, `${first}:1`, { text: 'continue', attachments: [] }]);
    await have(chat(first, { status: 'working' }));
    expect(goOn).toHaveBeenCalledTimes(2);
    await have(chat(first, said('Gotowe', 0)));
    await settle();
    expect(goOn).toHaveBeenCalledTimes(3);
    for (let i = 1; i < 5; i++) {
      await have(chat(goOn.mock.calls[i]![0], said('Gotowe', 0)));
      await settle();
    }
    expect(new Set(goOn.mock.calls.map(([id]) => id)).size).toBe(5);
  });

  it('stays one row that only counts down, with its button, while they go on under the pointer', async () => {
    await have(...[1, 2, 3].map((i) => chat(`c${i}`, { ...cutOff, projectId: i === 3 ? 'q' : 'p', updatedAt: ago(i) })), chat('t', { agentRef: 'unimux:recenzent', ...said('Tak', 9) }));
    await show();
    await moved(q('need-cut-off'));
    const before = rows();
    const name = () => q('need-cut-off').querySelector('.list-row__name')!.textContent;
    await have(chat('c1', { status: 'working' }));
    expect([rows(), name()]).toEqual([before, 'Przerwane: 2']);
    await have(chat('c2', { status: 'working' }));
    expect([rows(), name(), !!q('need-cut-off-continue')]).toEqual([before, 'Przerwane: 1', true]);
    // Behind the click each says whose it is and of which project.
    await click(q('need-cut-off'));
    expect([q('thread-item-c1').textContent, q('thread-item-c3').getAttribute('aria-label')]).toEqual(['tester: c1', expect.stringMatching(/^blog · tester: c3, Przerwane/)]);
    await have(chat('c3', { status: 'working', projectId: 'q' }));
    expect([rows().filter((id) => !id.startsWith('thread-item-')), name(), q('need-cut-off-continue')]).toEqual([before, 'Przerwane: 0', null]);
  });

  it('waits for a free session instead of failing, and tells once whom it could not continue and why', async () => {
    const busy = (id: string) => chat(id, { status: 'working', agentRef: 'unimux:recenzent' });
    await have(busy('b1'), busy('b2'), ...[1, 2, 3].map((i) => chat(`c${i}`, { ...cutOff, updatedAt: ago(i) })));
    await show();
    await click(q('need-cut-off-continue'));
    await settle();
    expect(goOn).not.toHaveBeenCalled();
    // The service knows better: it has no place yet.
    goOn.mockResolvedValueOnce({ ok: false, code: 'capReached' }).mockResolvedValue({ ok: false, code: 'signedOut' });
    await have(chat('b1', { agentRef: 'unimux:recenzent' }));
    await settle();
    expect([goOn.mock.calls.length, document.body.textContent!.includes('Nie udało się wznowić')]).toEqual([1, false]);
    await have(chat('b2', { agentRef: 'unimux:recenzent' }));
    await settle();
    expect(new Set(goOn.mock.calls.map(([id]) => id))).toEqual(new Set(['c1', 'c2', 'c3']));
    const told = [...document.querySelectorAll('[data-testid="toast"]')].map((el) => el.textContent).filter((text) => text!.includes('Nie udało się wznowić'));
    expect(told).toEqual([expect.stringMatching(/Nie udało się wznowić: c\d, c\d, c\d\. Zaloguj się u dostawcy/)]);
  });

  it('names a chat with an open question or full access before it goes on', async () => {
    await have(chat('Migracje', { ...cutOff, permission: 'full' }), chat('Cennik', { ...cutOff, openQuestions: 1 }), chat('Opis', cutOff));
    await show();
    await click(q('need-cut-off-continue'));
    const text = q('dialog-confirm').textContent!;
    expect(text).toContain('Mają pełny dostęp do komputera: Migracje.');
    expect(text).toContain('Mają pytanie bez odpowiedzi: Cennik.');
    expect(text).not.toContain('Opis');
    await click(q('confirm-cancel'));
    await settle();
    expect(goOn).not.toHaveBeenCalled();
  });
});

describe('the tabs, the search and the first agent', () => {
  it('shows the unread chats of all projects, keeps a row that was just read, and marks all as read', async () => {
    await have(chat('m', { ...said('Gotowe', 1), unread: 2 }), chat('n', said('Stare', 2)), chat('o', { ...said('Inne', 3), agentRef: 'unimux:autor', unread: 1, projectId: 'q' }));
    await show();
    expect(q('list-tab-unread').textContent).toBe('Nieprzeczytane2');
    await menuOf(q('list-tab-unread'));
    await click(q('list-mark-read'));
    expect(markRead).toHaveBeenCalledWith(['m', 'o']);
    await click(q('list-tab-unread'));
    expect(rows()).toEqual(['thread-item-m', 'thread-item-o']);
    // Of which project each is, as there are two.
    expect(q('thread-item-o').getAttribute('aria-label')).toBe('autor, blog, Inne, Nieprzeczytane: 1, 3 minuty temu');
    expect(await axeViolations(q('agent-list'))).toEqual([]);
    await have(chat('m', said('Gotowe', 1)), chat('o', { ...said('Inne', 3), agentRef: 'unimux:autor', projectId: 'q' }));
    expect([rows(), q('list-tab-unread').textContent]).toEqual([['thread-item-m', 'thread-item-o'], 'Nieprzeczytane']);
    await click(q('list-tab-all'));
    await click(q('list-tab-unread'));
    expect([rows(), q('agent-list').textContent]).toEqual([[], expect.stringContaining('Wszystko przeczytane')]);
  });

  it('has the search and the button of a new agent over what scrolls, in every tab and in a search, and it opens the page at once', async () => {
    await show();
    const button = q('list-new-agent');
    expect([button.tagName, button.getAttribute('aria-label'), button.closest('[data-panel-scroll]'), q('agent-search').closest('[data-panel-scroll]')]).toEqual(['BUTTON', 'Nowy agent', null, null]);
    expect(q('agent-search').compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(await axeViolations(q('agent-list'))).toEqual([]);
    await click(q('list-tab-unread'));
    await click(q('list-tab-all'));
    await typeInto(q('agent-search').querySelector('input')!, 'zzz');
    // The same button in the same place: the focus on it is not lost either.
    expect([q('list-new-agent') === button, q('agent-list').firstElementChild!.contains(button)]).toEqual([true, true]);
    await click(button);
    expect([ui.useAgentUi.getState().newAgentIn, document.querySelector('[role="menu"]')]).toEqual(['p', null]);
    await act(async () => ui.useAgentUi.setState({ newAgentIn: null }));
  });

  it('is empty while no agent is ready: the middle asks', async () => {
    directory.setProviderViews([{ id: 'claude', displayName: 'Claude Code', enabled: true, agentReady: false }]);
    directory.setCatalogAgents([]);
    await show();
    expect(rows()).toEqual([]);
    expect(q('list-tab-all')).toBeNull();
  });

  it('finds nothing in two words', async () => {
    await show();
    await typeInto(q('agent-search').querySelector('input')!, 'zzz');
    expect([rows(), q('agent-list').textContent]).toEqual([[], 'Brak wyników']);
  });

  it('is named after nothing and empty without a project', async () => {
    await show({ projects: [], activeProjectId: null });
    expect([q('agent-list').textContent, q('list-new')]).toEqual(['', null]);
    expect(mounted!.container.textContent).toContain('Agenci');
  });
});

describe('the head', () => {
  it('names the project of a chat only when it is another one than the open', async () => {
    await have(chat('m', { ...said('Gotowe', 1), unread: 1 }), chat('n', { ...said('Inne', 3), projectId: 'q', unread: 1 }), chat('k', { ...said('Trzecie', 4), isMain: true }));
    await show();
    await act(async () => { ui.useAgentUi.setState({ selectedAgentRef: 'unimux:tester' }); });
    expect([...document.querySelectorAll('[data-testid="list-sub-project"]')].map((el) => el.textContent)).toEqual(['blog']);
  });
  it('has only a name and the button of a new chat, whatever project is open', async () => {
    await show();
    expect([mounted!.container.textContent!.startsWith('Agenci'), q('list-project')]).toEqual([true, null]);
  });

  it('starts a chat with whom the user talked last, an agent or a group', async () => {
    // Signed out is no matter of the version: the program itself is ready.
    const views = [{ id: 'claude', displayName: 'Claude Code', enabled: true, agentReady: true, version: '2.0.0' }, { id: 'codex', displayName: 'Codex', enabled: true, agentReady: true, version: '9.0.0', signedIn: false, status: 'signedOut' }];
    directory.setProviderViews(views);
    (window as any).mc.providers.list = async () => views;
    await have(chat('m', { agentRef: 'unimux:recenzent', ...said('Tak', 2) }), chat('x', { agentRef: 'builtin:codex', provider: 'codex', ...said('Ok', 1) }));
    await show();
    const open = async () => { await click(q('list-new')); await settle(); };
    await open();
    const items = [...document.querySelectorAll<HTMLElement>('[role="menuitem"], [role="menuitemradio"]')].map((el) => el.dataset.testid);
    expect([items[0], items.at(-2), items.at(-1)]).toEqual(['list-new-chat-unimux-recenzent', 'list-new-chat-builtin-codex', 'list-new-group']);
    expect(q('list-new-chat-builtin-codex').textContent).toContain('Zaloguj się');
    expect(await axeViolations(document.querySelector('[role="menu"]')!)).toEqual([]);
    await click(q('list-new-chat-unimux-autor'));
    expect(ui.useAgentUi.getState().draft).toMatchObject({ agentRef: 'unimux:autor', projectId: 'p' });
    await open();
    await click(q('list-new-group'));
    expect(q('list-new-group-unimux-autor').textContent).toBe('autor');
    await act(async () => { (await load('ui/ContextMenu')).closeMenu(); });
  });

  it('says that there is no agent to talk to, and leads to the providers', async () => {
    directory.setProviderViews([]);
    directory.setCatalogAgents([]);
    await show();
    await click(q('list-new'));
    await settle();
    expect(document.querySelector('[role="menu"]')!.textContent).toBe('Brak agentówDostawcy');
    await click(q('list-new-providers'));
    expect(store.getUi()).toMatchObject({ settingsActive: true, settingsSection: { section: 'providers' } });
    await act(async () => store.setUi({ settingsActive: false, settingsSection: null }));
  });

  it('does not say that there is no agent while nobody knows, or while a file cannot be used', async () => {
    const said = async () => {
      await click(q('list-new'));
      await settle();
      const text = document.querySelector('[role="menu"]')!.textContent;
      await act(async () => { (await load('ui/ContextMenu')).closeMenu(); });
      return text;
    };
    directory.setProviderViews([]);
    directory.setCatalogAgents([{ ...agent('zepsuty'), broken: true }]);
    await show();
    expect(await said()).toBe('Nie można użyć pliku agentaDostawcy');
    await act(async () => directory.setCatalogAgents([], false));
    expect(await said()).toBe('Wczytywanie…Dostawcy');
    await act(async () => directory.setCatalogAgents([]));
    expect(await said()).toBe('Brak agentówDostawcy');
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    try {
      // The providers do not answer in time.
      vi.spyOn((window as any).mc.providers, 'list').mockImplementationOnce(() => new Promise(() => undefined));
      await act(async () => directory.useDirectory.setState({ builtin: null, all: [] }));
      await act(async () => { q('list-new').click(); await vi.advanceTimersByTimeAsync(6000); });
      expect(document.querySelector('[role="menu"]')!.textContent).toBe('Wczytywanie…Dostawcy');
    } finally { vi.useRealTimers(); }
    await act(async () => { (await load('ui/ContextMenu')).closeMenu(); });
  });

  it('has the agents in the menu also when it is opened before anybody read the providers', async () => {
    const views = [{ id: 'claude', displayName: 'Claude Code', enabled: true, agentReady: true, version: '2.0.0' }];
    let answer!: (list: unknown) => void;
    (window as any).mc.providers.list = () => new Promise((resolve) => { answer = resolve; });
    await show();
    directory.useDirectory.setState({ builtin: null, all: [] });
    await click(q('list-new'));
    await settle();
    expect(document.querySelector('[role="menu"]')).toBeNull();
    await act(async () => answer(views));
    await settle();
    expect(q('list-new-chat-builtin-claude')).not.toBeNull();
    (window as any).mc.providers.list = async () => views;
    await act(async () => { document.querySelector('[role="menu"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
  });

  it('does what the dock asks for: a chat with an agent, also in another project, or the menu of a new chat', async () => {
    const { openNotice } = await load('openNotice');
    await show();
    await act(async () => { store.setUi({ railView: 'schedule' }); openNotice({ kind: 'newChat', agentRef: 'unimux:autor', projectId: 'q' }); });
    await settle();
    expect(ui.useAgentUi.getState().draft).toMatchObject({ agentRef: 'unimux:autor', projectId: 'q' });
    expect([store.getUi().railView, store.getS().settings.appMode]).toEqual([null, 'agent']);
    await act(async () => { store.update((s: any) => ({ ...s, sidebarCollapsed: true })); openNotice({ kind: 'newChat' }); });
    await settle();
    expect([store.getS().sidebarCollapsed, q('list-new-group') !== null]).toEqual([false, true]);
    // Once: closed, it stays closed.
    await act(async () => { (await load('ui/ContextMenu')).closeMenu(); });
    await act(async () => store.update((s: any) => ({ ...s, activeProjectId: 'p' })));
    await settle();
    expect(q('list-new-group')).toBeNull();
    await act(async () => openNotice({ kind: 'settings', row: 'dock' }));
    expect(store.getUi()).toMatchObject({ settingsActive: true });
    await act(async () => store.setUi({ settingsActive: false }));
  });

  it('offers eight agents at most, and the search for the others', async () => {
    directory.setCatalogAgents(Array.from({ length: 12 }, (_, i) => agent(`a${i}`)));
    await show();
    await click(q('list-new'));
    await settle();
    expect(document.querySelectorAll('[data-testid^="list-new-chat-unimux-"]')).toHaveLength(8);
    await click(q('list-new-more'));
    expect(document.activeElement).toBe(q('agent-search').querySelector('input'));
    // Once: the next list leaves the focus where the user writes.
    const field = document.body.appendChild(document.createElement('textarea'));
    field.focus();
    await act(async () => store.update((s: any) => ({ ...s, activeProjectId: 'q' })));
    await settle();
    expect([store.getS().activeProjectId, document.activeElement]).toEqual(['q', field]);
    field.remove();
  });
});
