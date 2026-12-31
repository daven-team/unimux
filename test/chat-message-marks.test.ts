// @vitest-environment jsdom
/** What the user does with single messages: the menu, reactions, pins, unread, deleting, and the way to the trace. */
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { axeViolations, mount, press, type Mounted } from './helpers/dom';

const src = '../src/renderer/src/';
const listeners: Record<string, (value: unknown) => void> = {};
const T = 'th';
let React: any; let Row: any; let Host: any; let Confirm: any; let Pins: any; let index: any; let wire: any; let toastRows: any; let useTraceOf: any; let reveal: any;
let mounted: Mounted;
const voice = vi.hoisted(() => ({ now: null as { threadId: string; itemId: string } | null, stop: vi.fn(async () => undefined) }));
vi.mock('../src/renderer/src/agent/voice/readAloud', () => ({ canReadAloud: () => false, readAloud: async () => undefined, stopReadAloud: voice.stop, readingNow: () => voice.now, useReadAloud: () => voice.now, useReading: (pick: (st: object) => unknown) => pick({ message: voice.now }) }));
const setMark = vi.fn(); const deleteMessage = vi.fn(); const markUnread = vi.fn(); const marks = vi.fn();

const q = (testId: string) => document.querySelector(`[data-testid="${testId}"]`) as HTMLButtonElement;
const click = (el: Element) => act(async () => { (el as HTMLElement).click(); });
const tell = (channel: string, value: unknown) => act(async () => { listeners[channel](value); });
const thread = (more: object = {}) => ({ id: T, agentRef: 'builtin:claude', projectId: 'p', cwd: 'C:/p', title: 'Prices', titleSource: 'auto', provider: 'claude', model: null, permission: 'ask', status: 'idle', createdAt: 1, updatedAt: 1, archived: false, unread: 0, needsYou: false, ...more });
const said = (from: string, text: string, at: number) => ({ from, text, at });
const user = { kind: 'user', id: `${T}:1:0`, turnId: `${T}:1`, text: 'Add the prices', attachments: [], at: 1 };
const answer = { kind: 'item', streaming: false, item: { id: `${T}:1:2`, turnId: `${T}:1`, startedAt: 1, endedAt: 2, kind: 'agentMessage', text: 'Done' } };
const [asked, answered] = [user.id, answer.item.id];
const row = (kind: string, id: string, entry: object) => React.createElement(Row, { key: id, row: { key: id, kind, entryIds: [id], version: 1 }, entries: { [id]: entry }, cwd: 'C:/p', threadId: T });
const both = (...more: unknown[]) => React.createElement('div', null, row('user', asked, user), row('assistant', answered, answer), ...more, React.createElement(Host), React.createElement(Confirm));
const labels = () => [...document.querySelectorAll('[role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"]')].map((el) => el.textContent);

beforeAll(async () => {
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  Object.assign(window, {
    mc: {
      platform: 'win32', on: (channel: string, fn: (value: unknown) => void) => { listeners[channel] = fn; return () => undefined; },
      chat: {
        marks, setMark, deleteMessage, markUnread, visible: vi.fn(), list: async () => [thread()], models: async () => ({ source: 'none', models: [] }),
        read: async (threadId: string) => ({ ok: true, page: { threadId, cursor: null, hasOlder: false, wireSeq: 0, events: [
          { type: 'turnStarted', turnId: `${T}:1`, origin: 'user' },
          { type: 'userMessage', itemId: asked, text: user.text, attachments: [] },
          { type: 'itemCompleted', item: { id: `${T}:1:1`, turnId: `${T}:1`, startedAt: 1, endedAt: 2, kind: 'reasoning', text: 'hm' } },
          { type: 'itemCompleted', item: answer.item },
          { type: 'turnEnded', turnId: `${T}:1`, status: { status: 'completed' }, durationMs: 5 },
        ].map((event, i) => ({ seq: i + 1, at: 1, event })) } }),
      },
      applyStateEdit: () => new Promise(() => undefined),
    },
  });
  React = await import('react');
  const load = (path: string) => import(/* @vite-ignore */ src + path);
  const store = await load('store');
  store.update((s: any) => ({ ...s, settings: { ...s.settings, language: 'en' } }));
  ({ ChatRowViewForTest: Row } = await load('agent/cards/ChatRowView'));
  ({ ContextMenuHost: Host } = await load('ui/ContextMenu'));
  ({ ConfirmHost: Confirm } = await load('ui/ConfirmDialog'));
  ({ PinsButton: Pins } = await load('agent/message/PinsButton'));
  ({ toastRows } = await load('ui/Toast'));
  ({ useTraceOf } = await load('agent/trace/traceStore'));
  reveal = await load('agent/message/reveal');
  index = await load('agent/threadIndex');
  await load('agent/mainHost');
  wire = (await load('agent/wire')).chatWire();
  await index.initThreadIndex();
  await wire.setVisible(T);
  marks.mockResolvedValue({ items: {} });
});
beforeEach(async () => {
  for (const call of [setMark, deleteMessage, markUnread]) call.mockReset().mockResolvedValue({ ok: true });
  mounted = await mount(both());
});
afterEach(async () => {
  await tell('chat:marksChanged', { threadId: T, marks: { items: {} } });
  await mounted.unmount();
});

describe('the menu of a message', () => {
  it('has all that can be done with an answer, and less for the words of the user', async () => {
    await click(q(`chat-row-menu-${answered}`));
    expect(labels()).toEqual(['React', 'Show steps', 'Timeline', 'Pin', 'Branch from here', 'Mark as unread', 'Delete']);
    await click(q(`chat-row-trace-${answered}`));
    expect(useTraceOf.getState().shown).toEqual({ threadId: T, turnId: `${T}:1` });
    await click(q(`chat-row-menu-${asked}`));
    expect(labels()).toEqual(['React', 'Pin', 'Branch from hereThe agent gets a summary of the conversation', 'Mark as unread', 'Delete']);
    await click(q(`chat-row-unread-${asked}`));
    expect(markUnread).toHaveBeenCalledWith(T, asked);
  });

  it('puts a reaction on the message, which says whether the agent knows and takes it back', async () => {
    await click(q(`chat-row-menu-${answered}`));
    await click(q(`chat-row-react-${answered}`));
    await click(q('chat-react-heart'));
    expect(setMark).toHaveBeenCalledWith(T, answered, { reaction: 'heart' });
    await tell('chat:marksChanged', { threadId: T, marks: { items: { [answered]: { reaction: 'heart' } } } });
    expect(q(`chat-reaction-${answered}`).getAttribute('aria-label')).toContain('will hear of it with your next message');
    await tell('chat:marksChanged', { threadId: T, marks: { items: { [answered]: { reaction: 'heart', reactionTold: true } } } });
    expect(q(`chat-reaction-${answered}`).getAttribute('aria-label')).toContain('The agent knows of it');
    expect(await axeViolations(mounted.container)).toEqual([]);
    // The service tells nothing when the agent heard of one: the end of the turn is when the window asks.
    await tell('chat:marksChanged', { threadId: T, marks: { items: { [answered]: { reaction: 'heart' } } } });
    marks.mockResolvedValue({ items: { [answered]: { reaction: 'heart', reactionTold: true } } });
    await act(async () => { wire.push({ seq: 1, threads: [{ threadId: T, events: [{ type: 'turnEnded', turnId: `${T}:2`, status: { status: 'completed' }, durationMs: 1 }] }] }); });
    expect(q(`chat-reaction-${answered}`).getAttribute('aria-label')).toContain('The agent knows of it');
    await click(q(`chat-reaction-${answered}`));
    expect(setMark).toHaveBeenLastCalledWith(T, answered, { reaction: null });
  });

  it('deletes a message only after a yes, and says why it cannot', async () => {
    await click(q(`chat-row-menu-${answered}`));
    await click(q(`chat-row-delete-${answered}`));
    expect(q('dialog-confirm').textContent).toContain('The agent may still remember it.');
    await click(q('confirm-cancel'));
    expect(deleteMessage).not.toHaveBeenCalled();
    deleteMessage.mockResolvedValue({ ok: false, code: 'busy', key: 'Agent jeszcze pracuje w tym czacie. Usuń wiadomość, gdy skończy.' });
    await click(q(`chat-row-menu-${answered}`));
    await click(q(`chat-row-delete-${answered}`));
    await click(q('confirm-ok'));
    expect(deleteMessage).toHaveBeenCalledWith(T, answered);
    expect(JSON.stringify(toastRows())).toContain('still working in this chat');
  });

  it('stops the voice that reads the deleted message, and no other', async () => {
    const remove = async () => {
      await click(q(`chat-row-menu-${answered}`));
      await click(q(`chat-row-delete-${answered}`));
      await click(q('confirm-ok'));
    };
    voice.now = { threadId: T, itemId: answered };
    deleteMessage.mockResolvedValueOnce({ ok: false, code: 'busy' });
    await remove();
    expect(voice.stop).not.toHaveBeenCalled(); // The message is still there.
    voice.now = { threadId: T, itemId: 'another' };
    await remove();
    expect(voice.stop).not.toHaveBeenCalled();
    voice.now = { threadId: T, itemId: answered };
    await remove();
    expect(voice.stop).toHaveBeenCalledTimes(1);
    voice.now = null;
  });

  it('draws a line above the message the chat is unread from', async () => {
    expect(q('chat-unread-line')).toBeNull();
    await tell('chat:threads', { upserts: [thread({ unread: 1, unreadFrom: answered })], removed: [] });
    expect(q('chat-unread-line').nextElementSibling).toBe(q(`chat-row-${answered}`));
    await tell('chat:threads', { upserts: [thread()], removed: [] });
    expect(q('chat-unread-line')).toBeNull();
  });
});

describe('the pins in the head', () => {
  const pinned = { [answered]: { pinnedAt: 1, said: said('agent', 'Done', 20) }, [asked]: { pinnedAt: 2, said: said('user', 'Add the prices', 10) }, x: { reaction: 'yes' } };

  it('are listed in the order of the chat, lead to their message and can be taken off', async () => {
    await mounted.rerender(both(React.createElement(Pins, { key: 'pins', threadId: T })));
    expect(q('chat-pins')).toBeNull();
    await tell('chat:marksChanged', { threadId: T, marks: { items: pinned } });
    expect(q('chat-pins').textContent).toBe('2');
    await click(q('chat-pins'));
    expect([...document.querySelectorAll('.chat-pins__row .ui-item-title')].map((el) => el.textContent)).toEqual(['Add the prices', 'Done']);
    expect(document.activeElement).toBe(q(`chat-pin-${asked}`));
    expect(await axeViolations(q('chat-pins-list'))).toEqual([]);
    await click(q(`chat-unpin-${asked}`));
    expect(setMark).toHaveBeenCalledWith(T, asked, { pinned: false });
    expect(document.activeElement).toBe(q(`chat-pin-${answered}`));
    let shown: unknown = null;
    const Seen = () => { shown = reveal.useRevealed(T); return null; };
    await mounted.rerender(both(React.createElement(Pins, { key: 'pins', threadId: T }), React.createElement(Seen, { key: 'seen' })));
    await click(q(`chat-pin-${answered}`));
    expect(shown).toMatchObject({ itemId: answered });
    expect(q('chat-pins-list')).toBeNull();
  });

  it('lose a message that was deleted', async () => {
    await mounted.rerender(both(React.createElement(Pins, { key: 'pins', threadId: T })));
    await tell('chat:marksChanged', { threadId: T, marks: { items: pinned } });
    await tell('chat:messageDeleted', { threadId: T, itemId: asked });
    expect(q('chat-pins').textContent).toBe('1');
    await click(q('chat-pins'));
    await press(q(`chat-pin-${answered}`), 'Escape');
    expect(q('chat-pins-list')).toBeNull();
    expect(document.activeElement).toBe(q('chat-pins'));
  });
});
