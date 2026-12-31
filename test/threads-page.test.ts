// @vitest-environment jsdom
// The page of all threads: one field that gives work away, what became of it, and a thread open beside it (threads/ThreadsPage.tsx).
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadInOrder } from './helpers/load';
import { chatWire } from '../src/renderer/src/agent/wire';
import type { ChatThread } from '../src/shared/chat';
import { axeViolations, mount, press, typeInto, type Mounted } from './helpers/dom';

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const src = '../src/renderer/src/';
const load = (path: string) => import(/* @vite-ignore */ src + path);
let React: any; let Page: any; let ContextMenuHost: any; let store: any; let ui: any; let frame: any; let index: any; let directory: any; let content: any; let box: any;
let tell!: (change: object) => void;
let mounted: Mounted;
const start = vi.fn(); const removalFacts = vi.fn(); const removeForGood = vi.fn(); const interrupt = vi.fn(); const archive = vi.fn();

const thread = (id: string, over: object = {}) => ({
  id, agentRef: 'unimux:rev', projectId: 'p', cwd: 'C:/p', title: id, titleSource: 'auto', provider: 'claude', status: 'idle', createdAt: 1, updatedAt: 1, archived: false, unread: 0, needsYou: false, ...over,
}) as unknown as ChatThread;
const answered = (id: string, at: number, over: object = {}) => thread(id, { updatedAt: at, lastMessage: { from: 'agent', text: `answer of ${id}`, at }, ...over });
const change = (upserts: ChatThread[], removed: string[] = []) => act(async () => { tell({ upserts, removed }); });
const q = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;
const click = (id: string) => act(async () => { q(id).click(); });
const rows = () => [...document.querySelectorAll<HTMLElement>('[data-testid^="threads-row-"]')].map((el) => el.dataset.testid!.slice(12));
const parts = () => [...document.querySelectorAll('.threads-page__name')].map((el) => el.textContent);
const field = () => q('chat-composer') as HTMLTextAreaElement;
const give = async (text: string) => {
  await typeInto(field(), text);
  await press(field(), 'Enter');
  return start.mock.lastCall![0] as { threadId: string };
};
const agent = (name: string, over: object = {}) => ({ agentRef: `unimux:${name}`, name, provider: 'claude', builtin: false, scope: 'unimux', ready: true, color: '#888888', face: 'owl', ...over });

beforeAll(async () => {
  document.documentElement.lang = 'en';
  Object.assign(window, {
    mc: {
      platform: 'win32', on: (channel: string, heard: typeof tell) => { if (channel === 'chat:threads') tell = heard; return () => undefined; }, applyStateEdit: () => new Promise(() => undefined),
      catalog: { list: async () => [] }, features: async () => ({ agentMode: true }), providers: { list: async () => [], secretNames: async () => [] }, skills: { list: async () => [] }, git: { branches: async () => ({ ok: false }) },
      chat: {
        start, removalFacts, removeForGood, interrupt, archive, visible: vi.fn(), folderToTrust: async () => null, list: async () => [], channels: { list: async () => [] },
        read: async (id: string) => ({ ok: true, page: { threadId: id, events: [], cursor: null, hasOlder: false, wireSeq: 0 } }), media: { removed: async () => ({ ok: true, removed: {} }) },
      },
    },
  });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  React = await import('react');
  ({ ThreadsPage: Page } = await load('threads/ThreadsPage'));
  ({ ContextMenuHost } = await load('ui/ContextMenu'));
  [store, ui, frame, index, directory, content] = await loadInOrder(load, ['store', 'agent/agentUi', 'shell/rightPanelStore', 'agent/threadIndex', 'agent/agentDirectory', 'agent/composerContent']);
  box = (await load('threads/pageBox')).usePageBox;
  store.update((s: any) => ({
    ...s, settings: { ...s.settings, language: 'en', agentModeNoticeSeen: true, appMode: 'cli' }, activeProjectId: 'p',
    projects: ['p', 'q'].map((id) => ({ id, name: id.toUpperCase(), path: `C:/${id}`, color: '#888', tabs: [], activeTabId: null, archive: [] })),
  }));
  await index.initThreadIndex();
});

beforeEach(async () => {
  start.mockReset().mockImplementation(async (request) => ({ ok: true, thread: thread(request.threadId, { status: 'working' }) }));
  for (const f of [removeForGood, interrupt, archive]) f.mockReset().mockResolvedValue({ ok: true });
  directory.useDirectory.setState({ builtin: [], isCatalogRead: true });
  directory.setCatalogAgents([agent('rev'), agent('doc')]);
  box.setState({ agentRef: null, projectId: null, given: null });
  content.changeContent(content.PAGE_DRAFT, { text: '', attachments: [], failure: undefined });
  store.setUi({ railView: 'threads', pageThread: null });
  await change([]);
  mounted = await mount(React.createElement(React.Fragment, null, React.createElement(Page), React.createElement(ContextMenuHost)));
});
afterEach(async () => {
  await mounted.unmount();
  await change([], index.listThreads({ includeArchived: true }).map((t: ChatThread) => t.id));
});

describe('the page of all threads', () => {
  it('has only the field at first, and then only the parts with something in them', async () => {
    expect(field().placeholder).toBe('What needs doing?');
    expect(parts()).toEqual([]);
    await change([
      answered('main', 90, { isMain: true }), answered('done', 80), thread('works', { status: 'working' }), thread('waits', { waitsForPlace: true, lastMessage: { from: 'user', text: 'go', at: 5 } }),
      thread('asks', { status: 'needsYou', needsYou: true, projectId: 'q' }), answered('old', 10, { archived: true }),
    ]);
    expect(parts()).toEqual(['Waiting for you', 'Working', 'Queued', 'Done']);
    expect(rows()).toEqual(['asks', 'works', 'waits', 'done']);
    expect(q('threads-row-waits').textContent).toContain('Waiting for a free slot');
    expect(q('threads-row-done').textContent).toContain('answer of done');
    expect(q('threads-row-asks').textContent).toContain('rev · Q');
    expect(await axeViolations(mounted.container)).toEqual([]);
    await click('threads-archive');
    expect(rows().at(-1)).toBe('old');
  });

  it('has a thread whose agent asks in a dialog among those that wait for the user', async () => {
    const queue = await load('mcpDialogs');
    await change([thread('a', { status: 'working' })]);
    const ask = { id: 'r', cell: 'thread:a', cellName: 'Dev', actionKey: 'Wznowić automatyzacje?', target: '', notes: [] };
    await act(async () => queue.receiveDialog('confirm', ask));
    expect([parts(), q('threads-row-a').textContent]).toEqual([['Waiting for you'], expect.stringContaining('Resume automations?')]);
    await act(async () => queue.receiveDialog('confirm', { id: 'r', done: true }));
    expect(parts()).toEqual(['Working']);
  });

  it('shows ten that are done, then more', async () => {
    await change(Array.from({ length: 14 }, (_, i) => answered(`t${i}`, 100 - i)));
    expect(rows()).toHaveLength(10);
    await click('threads-more');
    expect(rows()).toHaveLength(14);
  });

  it('gives the work to a thread that waits for a free session, and stays', async () => {
    await change([answered('main', 90, { isMain: true, agentRef: 'unimux:doc' })]);
    // Whom the user talked to last.
    expect(q('threads-box-agent').textContent).toContain('doc');
    const { threadId } = await give('look through it');
    expect(start).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ agentRef: 'unimux:doc', projectId: 'p', place: 'thread', whenFull: 'wait', initialMessage: { text: 'look through it', attachments: [] } }));
    expect(field().value).toBe('');
    expect(q('threads-given').textContent).toContain('Handed over to doc');
    expect(rows()).toEqual([threadId]);
    expect(store.getUi().pageThread).toBeNull();
    await click('threads-given-open');
    expect([store.getUi().railView, store.getUi().pageThread, ui.useAgentUi.getState().visibleThreadId]).toEqual(['threads', threadId, threadId]);
  });

  it('takes the work back while the agent used no tool, and puts the text into the field again', async () => {
    const first = await give('one');
    removalFacts.mockResolvedValue({ ok: true, facts: { plan: 'plan-1' } });
    removeForGood.mockResolvedValueOnce({ ok: true, answer: { left: [] } });
    await click('threads-given-undo');
    expect(field().value).toBe('one');
    expect(q('threads-given').textContent).toBe('');
    expect([removeForGood.mock.calls, interrupt.mock.calls, archive.mock.calls]).toEqual([[[{ threadId: first.threadId }, { plan: 'plan-1', keepChats: false }]], [[first.threadId]], []]);
    // More came to it than was there: nothing goes that nobody was told of.
    const changed = await give('more');
    removeForGood.mockResolvedValueOnce({ ok: true, answer: { changed: { plan: 'plan-2' } } });
    await click('threads-given-undo');
    expect([removeForGood.mock.calls.length, archive.mock.calls]).toEqual([2, [[changed.threadId, true]]]);
    const { threadId } = await give('two');
    await act(async () => { chatWire().push({ seq: 1, threads: [{ threadId, events: [{ type: 'itemStarted', item: { id: 'i', turnId: 't', startedAt: 1, kind: 'command', command: 'ls' } as never }] }] }); });
    expect(q('threads-given-undo')).toBeNull();
    expect(q('threads-given-open')).not.toBeNull();
  });

  it('keeps the text when the agent cannot start', async () => {
    start.mockResolvedValue({ ok: false, code: 'notInstalled' });
    await give('one');
    expect(field().value).toBe('one');
    expect(q('threads-given').textContent).toBe('');
  });

  it('opens a thread beside itself, or in its place where the window is narrow, and Escape goes back', async () => {
    await change([answered('a', 10), answered('b', 20, { projectId: 'q' })]);
    const at = (available: number) => { frame.useRightPanel.setState({ available }); return frame.frameNow().pageChat; };
    await click('threads-row-b');
    expect([store.getUi().railView, store.getUi().pageThread, store.getS().activeProjectId]).toEqual(['threads', 'b', 'q']);
    expect([at(1600), at(900)]).toEqual(['beside', 'only']);
    await press(document.body, 'Escape');
    expect([store.getUi().railView, store.getUi().pageThread]).toEqual(['threads', null]);
    await click('threads-row-a');
    await change([], ['a']);
    expect(store.getUi().pageThread).toBeNull();
    // From there on to another chat of the agent: the page goes, and the chat is in front, not the terminals.
    await click('threads-row-b');
    expect(store.getS().settings.appMode).toBe('cli');
    await act(async () => { ui.openThread('b'); });
    expect([store.getUi().railView, store.getS().settings.appMode]).toEqual([null, 'agent']);
  });

  it('puts away what is done and older than a week', async () => {
    const day = 24 * 60 * 60 * 1000;
    await change([answered('old', Date.now() - 9 * day), answered('fresh', Date.now() - day)]);
    await click('threads-page-more');
    await click('threads-tidy');
    expect(archive.mock.calls).toEqual([['old', true]]);
  });

  it('offers an agent first where there is none, and leaves the archive in reach', async () => {
    await act(async () => { directory.setCatalogAgents([]); });
    await change([answered('old', 10, { archived: true })]);
    expect(q('no-agents-yet')).not.toBeNull();
    expect(q('threads-box')).toBeNull();
    expect(q('threads-archive')).not.toBeNull();
  });
});
