// @vitest-environment jsdom
// The space the pictures and files of the chats take: the row in the settings, the menu of a chat, and what is said in the chat
// about one that is gone.
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { axeViolations, mount, type Mounted } from './helpers/dom';
import { loadInOrder } from './helpers/load';

vi.mock('../src/renderer/src/files', async (original) => ({ ...await original<object>(), openLocalFile: vi.fn(), openFile: vi.fn(), showTerminalTabs: vi.fn() }));
vi.mock('../src/renderer/src/terminalLinks', () => ({ confirmTerminalLink: vi.fn() }));

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const src = '../src/renderer/src/';
const usage = vi.fn(); const clear = vi.fn(); const removed = vi.fn();
const listeners: Record<string, (...args: any[]) => void> = {};
let React: any; let store: any; let Row: any; let Section: any; let AgentTab: any; let index: any; let cards: any; let hosts: any; let toastRows: any;
let mounted: Mounted;

const MB = 1024 * 1024;
const q = (testId: string) => document.querySelector(`[data-testid="${testId}"]`) as HTMLElement;
const click = (el: Element) => act(async () => { (el as HTMLElement).click(); });
const takes = (bytes: number, lostBytes = 0, waitingBytes = 0) => ({ ok: true, usage: { bytes, waitingBytes, lostBytes } });
const lastToast = () => toastRows().at(-1);
const show = async (...nodes: any[]) => mounted.rerender(React.createElement('div', null, ...nodes, ...hosts()));
const showRow = () => show(React.createElement(Section.Provider, { value: 'agentMode' }, React.createElement(Row)));

beforeAll(async () => {
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
  Object.assign(window, {
    mc: {
      platform: 'win32', on: (channel: string, cb: () => void) => { listeners[channel] = cb; return () => undefined; },
      chat: { models: async () => ({ source: 'none', models: [] }), visible: () => undefined, read: vi.fn(), media: { usage, clear, removed } },
      ledger: { costs: async () => ({}), report: async () => ({ totals: { tokens: 0 } }) },
      routines: { list: async () => [] },
      applyStateEdit: () => new Promise(() => undefined),
    },
  });
  React = await import('react');
  const load = (path: string) => import(/* @vite-ignore */ src + path);
  store = await load('store');
  ({ MediaSpaceRow: Row } = await load('agent/MediaSpaceRow'));
  ({ SettingsSectionContext: Section } = await load('components/SettingRow'));
  AgentTab = (await load('agent/AgentTab')).default;
  index = await load('agent/threadIndex');
  await load('agent/mainHost');
  cards = await load('agent/cards/ChatRowView');
  const [{ ContextMenuHost }, { ConfirmHost }, toasts] = await loadInOrder(load, ['ui/ContextMenu', 'ui/ConfirmDialog', 'ui/Toast']);
  hosts = () => [ContextMenuHost, ConfirmHost].map((host: any, key: number) => React.createElement(host, { key }));
  toastRows = toasts.toastRows;
}, 60_000);

beforeEach(async () => {
  for (const f of [usage, clear, removed]) f.mockReset();
  store.update((s: any) => ({ ...s, settings: { ...s.settings, language: 'en' } }));
  mounted = await mount(React.createElement('div'));
});
afterEach(() => mounted.unmount());

describe('the space in the settings', () => {
  it('shows the size and deletes after a yes', async () => {
    usage.mockResolvedValue(takes(300 * MB));
    await showRow();
    expect(q('media-space-size').textContent).toBe('300 MB');
    expect(q('media-space-lost')).toBeNull();
    expect(q('media-space-delete').getAttribute('aria-label')).toBe('Delete the pictures and files of chats');
    expect(await axeViolations(mounted.container)).toEqual([]);

    await click(q('media-space-delete'));
    expect(q('dialog-confirm').textContent).toContain('Delete the pictures and files of all chats?');
    expect(q('dialog-confirm').textContent).toContain('300 MB');
    expect(q('dialog-confirm').textContent).toContain('only in the chat, such as pasted ones, are lost');
    expect(q('dialog-confirm').textContent).not.toContain('waiting to be sent');
    expect(document.activeElement).toBe(q('confirm-cancel'));
    await click(q('confirm-cancel'));
    expect(clear).not.toHaveBeenCalled();

    clear.mockImplementation(async () => { usage.mockResolvedValue(takes(0)); return { ok: true, freed: 300 * MB }; });
    await click(q('media-space-delete'));
    await click(q('confirm-ok'));
    expect(clear.mock.calls).toEqual([[undefined]]);
    expect(lastToast()).toMatchObject({ text: 'Pictures and files deleted. Space freed up: 300 MB.' });
    // No button that would have nothing to do.
    expect([q('media-space-size').textContent, q('media-space-delete')]).toEqual(['None', null]);
  });

  it('says that the files of waiting messages stay', async () => {
    const stays = '2.0 MB belongs to messages that are waiting to be sent. Those files stay.';
    usage.mockResolvedValue(takes(3 * MB, 0, 2 * MB));
    await showRow();
    expect(q('media-space-size').textContent).toBe('3.0 MB');
    expect(q('media-space-waiting').textContent).toBe(stays);
    await click(q('media-space-delete'));
    expect(q('dialog-confirm').textContent).toContain('3.0 MB');
    expect(q('dialog-confirm').textContent).toContain(stays);
    // All of it began to wait while the question was open.
    clear.mockImplementation(async () => { usage.mockResolvedValue(takes(0, 0, 2 * MB)); return { ok: true, freed: 0 }; });
    await click(q('confirm-ok'));
    const nothing = { text: `There are no pictures or files to delete here. ${stays}` };
    expect(lastToast()).toMatchObject(nothing);
    expect([q('media-space-delete'), q('media-space-waiting').textContent]).toEqual([null, stays]);
  });

  it('says what stays, what could not be deleted and that nobody can count', async () => {
    usage.mockResolvedValue(takes(2 * MB, 5 * MB));
    clear.mockResolvedValue({ ok: false, code: 'refused', key: 'Nie udało się usunąć wszystkich plików. Może używa ich inny program. Spróbuj jeszcze raz.' });
    await showRow();
    expect(q('media-space-lost').textContent).toContain('5.0 MB');
    await click(q('media-space-delete'));
    await click(q('confirm-ok'));
    expect(lastToast()).toMatchObject({ tone: 'danger', text: 'Some files could not be deleted. Another program may be using them. Try again.' });
    usage.mockRejectedValue(new Error('gone'));
    await mounted.unmount();
    mounted = await mount(React.createElement('div'));
    await showRow();
    expect(q('media-space-size')).toBeNull();
    expect(mounted.container.querySelector('[role="alert"]')!.textContent).toBe('Could not check how much space the pictures and files take up.');
  });
});

it('the details of a chat delete only what that chat keeps', async () => {
  usage.mockResolvedValue(takes(2 * MB));
  clear.mockResolvedValue({ ok: true, freed: 2 * MB });
  const thread = {
    id: 't1', agentRef: 'builtin:claude', projectId: 'p', cwd: '/p', title: 'Prices', titleSource: 'user', provider: 'claude', model: null,
    providerSessionId: null, permission: 'ask', status: 'idle', createdAt: 1, updatedAt: 1, archived: false, unread: 0, needsYou: false,
  };
  index.noteThread(thread);
  const { useAgentUi } = await import(/* @vite-ignore */ `${src}agent/agentUi`);
  useAgentUi.setState({ visibleThreadId: 't1' });
  await show(React.createElement(AgentTab, { key: 'h' }));
  await click(q('agent-panel-advanced'));
  expect(q('chat-delete-media').textContent).toContain('Delete pictures and files of this chat');
  await click(q('chat-delete-media'));
  expect(q('dialog-confirm').textContent).toContain('Delete the pictures and files of this chat?');
  await click(q('confirm-ok'));
  expect([usage.mock.calls, clear.mock.calls]).toEqual([[['t1']], [['t1']]]);
  useAgentUi.setState({ visibleThreadId: null });
});

describe('a picture that is gone', () => {
  const media = (id: string) => ({ id, name: `${id}.png`, mime: 'image/png', size: 1, sha256: 'x', kind: 'image', origin: 'viewed' });
  const row = (threadId: string, kind: string, entry: any) => React.createElement(cards.ChatRowViewForTest, {
    key: kind, threadId, row: { key: kind, kind, entryIds: ['e'], version: 1, media: entry.item?.media }, entries: { e: entry }, cwd: '/p',
  });
  const shown = (threadId: string, ...ids: string[]) => row(threadId, 'media', {
    kind: 'item', streaming: false, item: { id: 'e', turnId: `${threadId}:1`, startedAt: 1, endedAt: 2, kind: 'media', items: ids.map(media) },
  });
  const notes = () => [...document.querySelectorAll('[data-testid="chat-media-removed"]')].map((note) => note.textContent);

  it('says why, in the card and in the message of the user', async () => {
    removed.mockResolvedValue({ ok: true, removed: { a: 'space', c: 'user' } });
    const attachments = [{ kind: 'image', path: 'c.png', media: media('c') }, { kind: 'path', path: 'notes.txt' }];
    await show(shown('t1', 'a', 'b'), row('t1', 'user', { kind: 'user', id: 'e', turnId: null, text: 'look', attachments, at: 1 }));
    expect(notes()).toEqual(['Removed to free up space', 'Deleted from the chat']);
    const tile = (id: string) => q(`chat-media-${id}`);
    // The one that is still there is drawn; the names of the others tell why they are not.
    expect(['a', 'b', 'c'].map((id) => tile(id).querySelector('img') !== null)).toEqual([false, true, false]);
    expect(tile('a').getAttribute('aria-label')).toContain('Removed to free up space');
    expect(tile('c').title).toBe('c.png: Deleted from the chat');
    expect(removed.mock.calls).toEqual([['t1']]);
  });

  it('says why in an answer, below a step, and for a file', async () => {
    removed.mockResolvedValue({ ok: true, removed: { a: 'space', f: 'user', s: 'space' } });
    const item = (kind: string, more: object) => ({ kind: 'item', streaming: false, item: { id: 'e', turnId: 't6:1', startedAt: 1, endedAt: 2, kind, ...more } });
    const kept = { ...media('a'), origin: 'answer', src: '![plan](a.png)', width: 40, height: 40 };
    const file = { ...media('f'), name: 'f.pdf', kind: 'file', mime: 'application/pdf' };
    await show(
      row('t6', 'assistant', item('agentMessage', { text: 'Here: ![plan](a.png)', media: [kept, file] })),
      row('t6', 'steps', item('command', { command: 'shot', cwd: '/p', exitCode: 0, outputTail: '', durationMs: 1, media: [media('s')] })),
    );
    const answer = document.querySelector('.chat-markdown')!;
    expect(answer.textContent).toContain('plan Removed to free up space');
    expect(answer.querySelector('img')).toBeNull();
    expect(notes()).toContain('Deleted from the chat');
    expect(q('chat-media-s').title).toBe('s.png: Removed to free up space');
    // The same picture came again.
    removed.mockResolvedValue({ ok: true, removed: {} });
    await act(async () => { listeners['chat:mediaRemoved']('t6'); });
    expect(answer.querySelector('img')).not.toBeNull();
    expect(notes()).toEqual([]);
  });

  it('has its own reason in the large view', async () => {
    const { pictureProblem } = await import(/* @vite-ignore */ `${src}agent/mediaThumb`);
    const read = vi.fn();
    Object.assign(window.mc.chat.media, { read });
    for (const key of ['Ten plik usunięto z czatu.', 'Ten plik usunięto, aby zwolnić miejsce.', 'Tego pliku już nie ma.']) {
      read.mockResolvedValue({ ok: false, code: 'refused', key });
      expect(await pictureProblem({ thread: 't7' }, { id: 'a' })).toBe(key);
    }
  });

  it('follows what is removed while the chat is open, and hears nothing of others', async () => {
    removed.mockResolvedValue({ ok: true, removed: {} });
    await show(shown('t2', 'a'));
    expect(notes()).toEqual([]);
    removed.mockResolvedValue({ ok: true, removed: { a: 'user' } });
    await act(async () => { listeners['chat:mediaRemoved']('t3'); });
    expect(removed).toHaveBeenCalledTimes(1);
    await act(async () => { listeners['chat:mediaRemoved']('t2'); });
    expect(notes()).toEqual(['Deleted from the chat']);
    // The same picture came again.
    removed.mockResolvedValue({ ok: true, removed: {} });
    await act(async () => { listeners['chat:mediaRemoved']('t2'); });
    expect(notes()).toEqual([]);
  });

  it('asks again after a question that failed', async () => {
    removed.mockRejectedValueOnce(new Error('closing'));
    await show(shown('t4', 'a'));
    expect(notes()).toEqual([]);
    removed.mockResolvedValue({ ok: true, removed: { a: 'space' } });
    await show();
    await show(shown('t4', 'a'));
    expect(notes()).toEqual(['Removed to free up space']);
  });

  it('hears of a removal after a question that failed, with the card still there', async () => {
    removed.mockResolvedValueOnce({ ok: false, code: 'refused' });
    await show(shown('t5', 'a'));
    removed.mockRejectedValueOnce(new Error('locked'));
    await act(async () => { listeners['chat:mediaRemoved']('t5'); });
    expect(notes()).toEqual([]);
    removed.mockResolvedValue({ ok: true, removed: { a: 'user' } });
    await act(async () => { listeners['chat:mediaRemoved']('t5'); });
    expect(notes()).toEqual(['Deleted from the chat']);
  });
});
