// @vitest-environment jsdom
/** Quotes above the field of the composer, in the bubble of a message and in the queue. */
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { chatWire } from '../src/renderer/src/agent/wire';
import type { ThreadEvent } from '../src/shared/chatEvents';
import { axeViolations, mount, press, typeInto, type Mounted } from './helpers/dom';

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const load = (path: string): Promise<any> => import(/* @vite-ignore */ `../src/renderer/src/${path}`);
let React: any; let Composer: any; let cards: any; let content: any;
let mounted: Mounted;
let threadId = '';
let threads = 0;
let seq = 0;
const frames: Array<() => void> = [];
const listeners: Record<string, (change: unknown) => void> = {};
const send = vi.fn(); const setQueue = vi.fn(); const add = vi.fn(); const saveToProject = vi.fn();

beforeAll(async () => {
  Object.assign(window, {
    mc: {
      platform: 'win32',
      features: async () => ({ agentMode: true }),
      on: (channel: string, cb: (change: unknown) => void) => { listeners[channel] = cb; return () => {}; },
      chat: { media: { add, saveToProject, remove: vi.fn(), read: vi.fn(async () => ({ ok: true, media: {}, data: new Uint8Array([1]) })) }, send, setQueue, holdQueued: vi.fn(async () => ({ ok: true })), visible: vi.fn(), read: vi.fn(), list: async () => [] },
      applyStateEdit: () => new Promise(() => undefined),
    },
  });
  Object.assign(URL, { createObjectURL: () => 'blob:picture', revokeObjectURL: () => undefined });
  vi.stubGlobal('requestAnimationFrame', (cb: () => void) => frames.push(cb));
  React = await import('react');
  ({ Composer } = await load('agent/Composer'));
  cards = await load('agent/cards/ChatRowView');
  content = await load('agent/composerContent');
  const store = await load('store');
  await (await load('features')).loadFeatures();
  await (await load('agent/threadIndex')).initThreadIndex();
  store.update((s: any) => ({ ...s, settings: { ...s.settings, language: 'en', agentModeNoticeSeen: true, appMode: 'agent' }, projects: [{ ...s.projects[0], id: 'p', path: 'C:\\p' }], activeProjectId: 'p' }));
  await load('agent/mainHost');
});

const thread = (id: string) => ({
  id, agentRef: 'builtin:claude', projectId: 'p', cwd: 'C:\\p', title: id, provider: 'claude',
  model: null, permission: 'ask', status: 'idle', createdAt: 1, updatedAt: 1, archived: false, unread: 0, needsYou: false,
});
async function show(id: string): Promise<void> {
  threadId = id;
  vi.mocked(window.mc.chat.read).mockResolvedValue({ ok: true, page: { threadId, events: [], cursor: null, hasOlder: false, wireSeq: 0 } });
  await act(async () => {
    listeners['chat:threads']({ upserts: [thread(id)], removed: [] });
    await chatWire().setVisible(id);
  });
}
const element = () => React.createElement(Composer, { threadId, draft: null, onFirstSend: vi.fn() });
beforeEach(async () => {
  for (const f of [send, setQueue]) f.mockReset().mockResolvedValue({ ok: true });
  add.mockReset().mockImplementation(async (_owner, _bytes, name) => ({ ok: true, media: { id: 'm1', name, mime: 'image/png', size: 10, sha256: '0', width: 4, height: 3, kind: 'image', origin: 'user' } }));
  saveToProject.mockReset().mockResolvedValue({ ok: true, path: 'C:\\p\\a.png' });
  await show(`c${++threads}`);
  mounted = await mount(element());
});
afterEach(() => mounted.unmount());

const push = (...events: ThreadEvent[]) => act(async () => {
  chatWire().push({ seq: ++seq, threads: [{ threadId, events }] });
  for (const f of frames.splice(0)) f();
});
const q = (testId: string) => document.querySelector(`[data-testid="${testId}"]`) as HTMLElement;
const field = () => q('chat-composer') as HTMLTextAreaElement;
const click = (el: Element) => act(async () => { (el as HTMLElement).click(); });
const write = async (text: string) => { await act(async () => field().focus()); await typeInto(field(), text); };
const quote = (...texts: string[]) => act(async () => { for (const text of texts) content.addQuote(threadId, text); });
const shown = () => [...document.querySelectorAll('[data-testid="chat-composer-quotes"] blockquote')].map((el) => el.textContent);
const sentTexts = () => send.mock.calls.map(([, { text }]) => text);

describe('a quote in the composer', () => {
  it('stands above the field, and the agent gets it above the words', async () => {
    await write('Hej ');
    await quote('Hello!\n\nHow can I help?');
    expect([shown(), field().value]).toEqual([['Hello!\n\nHow can I help?'], 'Hej ']);
    expect(document.querySelector('.chat-quote--short')!.getAttribute('title')).toBe('Hello!\n\nHow can I help?');
    // The field says that there is one.
    expect(document.getElementById(field().getAttribute('aria-describedby')!)!.getAttribute('aria-label')).toBe('Quote');
    expect(await axeViolations(mounted.container)).toEqual([]);
    await write('Hej hej ');
    await press(field(), 'Enter');
    expect(sentTexts()).toEqual(['> Hello!\n>\n> How can I help?\n\nHej hej']);
    expect([shown(), field().value, field().getAttribute('aria-describedby')]).toEqual([[], '', null]);
  });

  it('is taken away by its button or by Backspace in the empty field, the last one first', async () => {
    await quote('one', 'two', 'three');
    await click(q('chat-quote-remove-0'));
    expect(shown()).toEqual(['two', 'three']);
    expect(document.activeElement).toBe(field());
    await write('x');
    await press(field(), 'Backspace');
    expect(shown()).toEqual(['two', 'three']);
    await write('');
    await press(field(), 'Backspace', { repeat: true });
    expect(shown()).toEqual(['two', 'three']);
    await press(field(), 'Backspace');
    expect(shown()).toEqual(['two']);
  });

  it('is not sent without words or a picture', async () => {
    await quote('one');
    expect((q('chat-send') as HTMLButtonElement).disabled).toBe(true);
    await press(field(), 'Enter');
    expect(send).not.toHaveBeenCalled();
    expect(shown()).toEqual(['one']);
  });

  it('comes back with a message that did not go out, above what was begun since', async () => {
    let answer = (_: unknown) => {};
    send.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    await quote('one');
    await write('lost');
    await press(field(), 'Enter');
    await quote('two');
    await write('next');
    await act(async () => answer({ ok: false, code: 'failed', message: 'no' }));
    expect([shown(), field().value]).toEqual([['one', 'two'], 'lost\nnext']);
  });

  it('waits in its chat while another one is shown', async () => {
    const first = threadId;
    await quote('one');
    await write('half');
    await show(`${first}-other`);
    await mounted.rerender(element());
    expect([shown(), field().value]).toEqual([[], '']);
    await show(first);
    await mounted.rerender(element());
    expect([shown(), field().value]).toEqual([['one'], 'half']);
  });

  it('comes back with Up, and a chosen one is never written over', async () => {
    await write('first');
    await press(field(), 'Enter');
    await quote('one');
    await press(field(), 'ArrowUp');
    expect([shown(), field().value]).toEqual([['one'], '']);
    await write('second');
    await press(field(), 'Enter');
    await press(field(), 'ArrowUp');
    expect([shown(), field().value]).toEqual([['one'], 'second']);
    await press(field(), 'ArrowUp');
    expect([shown(), field().value]).toEqual([[], 'first']);
  });

  it('goes with a message that waits for its picture, which nobody changes until then', async () => {
    let there = () => {};
    const kept = add.getMockImplementation()!;
    add.mockImplementationOnce(async (...args) => { await new Promise<void>((resolve) => { there = resolve; }); return kept(...args); });
    await quote('one');
    const e = Object.assign(new Event('paste', { bubbles: true, cancelable: true }), {
      clipboardData: { files: [new File([new Uint8Array([1])], 'a.png', { type: 'image/png' })], getData: () => '' },
    });
    await act(async () => { field().dispatchEvent(e); });
    await press(field(), 'Enter');
    expect(send).not.toHaveBeenCalled();
    expect((q('chat-quote-remove-0') as HTMLButtonElement).disabled).toBe(true);
    await act(async () => { there(); await new Promise((resolve) => { setTimeout(resolve, 20); }); });
    expect(sentTexts()).toEqual(['> one']);
    expect(send.mock.calls[0][1].attachments).toHaveLength(1);
    expect(shown()).toEqual([]);
  });
});

describe('a quote in a waiting message', () => {
  it('is drawn without its signs, and an edit changes only the words', async () => {
    const text = '> one\n> two\n\nwords';
    await push({ type: 'queueChanged', items: [{ id: 'a', text, attachments: [], createdAt: 1 }] });
    const row = () => q('chat-queue-item-a');
    expect(row().querySelector('blockquote')!.textContent).toBe('one\ntwo');
    expect(row().querySelector('.chat-queue__text')!.textContent).toBe('one\ntwowords');
    expect(row().querySelector('.chat-queue__text')!.getAttribute('title')).toBe('one\ntwo\nwords');
    await click(q('chat-queue-edit-a'));
    const edit = row().querySelector('textarea')!;
    expect([row().querySelector('blockquote')!.textContent, edit.value]).toEqual(['one\ntwo', 'words']);
    expect(await axeViolations(mounted.container)).toEqual([]);
    await typeInto(edit, '');
    await press(edit, 'Enter');
    expect(setQueue).not.toHaveBeenCalled();
    await typeInto(edit, 'better');
    await press(edit, 'Enter');
    expect(setQueue.mock.calls[0][1][0].text).toBe('> one\n> two\n\nbetter');
  });

  const picture = { kind: 'image', path: 'a.png', mime: null, media: { id: 'm1', name: 'a.png', mime: 'image/png', size: 1, sha256: '0', width: 1, height: 1, kind: 'image', origin: 'user' } } as any;
  const queued = () => setQueue.mock.calls.map(([, [item]]) => [item.text, item.attachments.length]);
  const row = () => q('chat-queue-item-a');
  const waits = async (text: string, more: object = {}) => {
    await push({ type: 'queueChanged', items: [{ id: 'a', text, attachments: [], createdAt: 1, ...more }] });
  };

  it('gets new words below it, not in it, also when it had only a picture', async () => {
    await waits('> one', { attachments: [picture] });
    await click(q('chat-queue-edit-a'));
    const edit = row().querySelector('textarea')!;
    await typeInto(edit, 'what is this?');
    expect([row().querySelector('blockquote')!.textContent, edit.value]).toEqual(['one', 'what is this?']);
    await press(edit, 'Enter');
    expect(queued()).toEqual([['> one\n\nwhat is this?', 1]]);
  });

  it('gets the path of a saved picture below it, not in it', async () => {
    await waits('> one', { attachments: [picture], unseen: ['m1'] });
    await click(q('chat-unseen-save'));
    expect(queued()).toEqual([['> one\n\n@a.png', 0]]);
  });

  it('can be taken away in an edit, while the answer to a question keeps its place right below it', async () => {
    await waits('> one\n\n> npm test\nfails');
    await click(q('chat-queue-edit-a'));
    const edit = row().querySelector('textarea')!;
    await press(edit, 'Enter');
    expect([queued(), row().querySelector('textarea')]).toEqual([[], null]);
    await click(q('chat-queue-edit-a'));
    await click(row().querySelector('[data-testid="chat-quote-remove-0"]')!);
    const quotes = () => [...row().querySelectorAll('blockquote')].map((el) => el.textContent);
    expect([quotes(), document.activeElement]).toEqual([['npm test'], row().querySelector('textarea')]);
    await click(row().querySelector('[data-testid="chat-quote-remove-0"]')!);
    expect([quotes(), row().querySelector('textarea')!.value]).toEqual([[], 'fails']);
    await press(row().querySelector('textarea')!, 'Enter');
    expect(queued()).toEqual([['fails', 0]]);

    await waits('> Which?\nsqlite');
    await click(q('chat-queue-edit-a'));
    await typeInto(row().querySelector('textarea')!, 'postgres');
    await press(row().querySelector('textarea')!, 'Enter');
    expect(queued().at(-1)).toEqual(['> Which?\npostgres', 0]);
  });
});

describe('a quote in a message of the user', () => {
  const bubble = (text: string) => mounted.rerender(React.createElement(cards.ChatRowViewForTest, {
    row: { key: 'u1', kind: 'user', entryIds: ['u1'], version: 1 }, cwd: 'C:/p', threadId,
    entries: { u1: { kind: 'user', id: 'u1', turnId: 't:1', text, attachments: [], at: 1 } },
  }));
  const blocks = () => [...document.querySelector('.chat-user')!.children].map((el) => `${el.tagName}:${el.textContent}`);

  it('is a block above the words, and the rest stays as it was written', async () => {
    await bubble('> Hej! W czym mogę pomóc?\n>\n> > nested\n\nHej **hej** >= 5\n');
    expect(blocks()).toEqual(['BLOCKQUOTE:Hej! W czym mogę pomóc?nested', 'DIV:Hej **hej** >= 5\n']);
    expect(document.querySelectorAll('blockquote blockquote')).toHaveLength(1);
    expect(q('chat-quote-more')).toBeNull();
    expect(await axeViolations(mounted.container)).toEqual([]);
    await bubble('<div\n>\n  a > b\n</div>\n');
    expect(blocks()).toEqual(['DIV:<div\n>\n  a > b\n</div>\n']);
  });

  it('is folded when it is long', async () => {
    await bubble(`${Array.from({ length: 9 }, (_, i) => `> line ${i}`).join('\n')}\n\nwhy?`);
    expect(document.querySelector('.is-folded')).not.toBeNull();
    expect(q('chat-quote-more').getAttribute('aria-expanded')).toBe('false');
    await click(q('chat-quote-more'));
    expect(document.querySelector('.is-folded')).toBeNull();
    expect(q('chat-quote-more').getAttribute('aria-expanded')).toBe('true');
  });

  it('comes back as it was left when its row was out of view, and opens no other one', async () => {
    const long = Array.from({ length: 9 }, (_, i) => `> line ${i}`).join('\n');
    const open = () => [...document.querySelectorAll('[data-testid="chat-quote-more"]')].map((el) => el.getAttribute('aria-expanded'));
    await bubble(`${long}\n\n${long}`);
    await click(document.querySelectorAll('[data-testid="chat-quote-more"]')[1]);
    await mounted.rerender(element());
    expect(open()).toEqual([]);
    await bubble(`${long}\n\n${long}`);
    expect(open()).toEqual(['false', 'true']);
    threadId = `${threadId}-other`;
    await mounted.rerender(element());
    await bubble(`${long}\n\n${long}`);
    expect(open()).toEqual(['false', 'false']);
  });
});
