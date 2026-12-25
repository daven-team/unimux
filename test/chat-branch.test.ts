// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { chatWire } from '../src/renderer/src/agent/wire';
import type { ThreadEvent } from '../src/shared/chatEvents';
import { axeViolations, mount, type Mounted } from './helpers/dom';

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const src = '../src/renderer/src/';
let React: any; let store: any; let ui: any; let Header: any; let Row: any; let Host: any; let toastRows: any;
let mounted: Mounted;
let seq = 0;
const branch = vi.fn();
const visible = vi.fn();

const thread = (id: string) => ({ id, agentRef: 'builtin:claude', projectId: 'p', cwd: 'C:/p', title: 'Prices', titleSource: 'auto', provider: 'claude', model: null, permission: 'ask', status: 'idle', createdAt: 1, updatedAt: 1, archived: false, unread: 0, needsYou: false });
const q = (testId: string) => document.querySelector(`[data-testid="${testId}"]`) as HTMLButtonElement;
const click = (el: Element) => act(async () => { (el as HTMLElement).click(); });
const feed = async (...events: ThreadEvent[]) => {
  chatWire().push({ seq: ++seq, threads: [{ threadId: 'old', events }] });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 40)); });
};

beforeAll(async () => {
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  Object.assign(window, {
    mc: {
      platform: 'win32', on: () => () => undefined,
      chat: { branch, visible, models: async () => ({ source: 'none', models: [] }), read: async (threadId: string) => ({ ok: true, page: { threadId, events: [], cursor: null, hasOlder: false, wireSeq: 0 } }) },
      applyStateEdit: () => new Promise(() => undefined),
    },
  });
  React = await import('react');
  const load = (path: string) => import(/* @vite-ignore */ src + path);
  store = await load('store');
  ui = await load('agent/agentUi');
  ({ ChatHeader: Header } = await load('agent/ChatHeader'));
  ({ ChatRowViewForTest: Row } = await load('agent/cards/ChatRowView'));
  ({ ContextMenuHost: Host } = await load('ui/ContextMenu'));
  ({ toastRows } = await load('ui/Toast'));
});
beforeEach(async () => {
  branch.mockReset().mockResolvedValue({ ok: true, thread: thread('new') });
  ui.useAgentUi.setState({ visibleThreadId: 'old', draft: null });
  store.update((s: any) => ({ ...s, settings: { ...s.settings, language: 'en', agentMode: undefined } }));
  mounted = await mount(React.createElement('div'));
});
afterEach(() => mounted.unmount());

const row = (kind: string, entry: any) => {
  const id = entry.id ?? entry.item.id;
  return React.createElement(Row, { key: id, row: { key: id, kind, entryIds: [id], version: 1 }, entries: { [id]: entry }, cwd: 'C:/p', threadId: 'old' });
};
const item = (id: string, body: object, streaming = false) => ({ kind: 'item', streaming, item: { id, turnId: 'old:1', startedAt: 1, endedAt: streaming ? null : 2, ...body } });

describe('branching', () => {
  it('opens the new thread the service returns', async () => {
    await ui.branchThread('old', 'i3');
    expect(branch).toHaveBeenCalledWith('old', 'i3');
    expect(ui.useAgentUi.getState().visibleThreadId).toBe('new');
    expect(store.getS().settings.agentMode.openThreads).toContain('new');
  });

  it('stays in the thread and tells why when the service refuses', async () => {
    branch.mockResolvedValue({ ok: false, code: 'capReached' });
    await ui.branchThread('old');
    expect(ui.useAgentUi.getState().visibleThreadId).toBe('old');
    expect(JSON.stringify(toastRows())).toContain('Live session limit reached');
  });

  it('is offered on finished messages of the user and the agent', async () => {
    await mounted.rerender(React.createElement('div', null,
      row('user', { kind: 'user', id: 'u1', turnId: 'old:1', text: 'hi', attachments: [], at: 1 }),
      row('assistant', item('a1', { kind: 'agentMessage', text: 'hello' })),
      row('assistant', item('a2', { kind: 'agentMessage', text: 'hel' }, true)),
      // Cut off by a stop or a crash: it streams no more, but it never completed.
      row('assistant', item('a3', { kind: 'agentMessage', text: 'hel', endedAt: null })),
      row('steps', item('c1', { kind: 'command', command: 'ls', cwd: 'C:/p', exitCode: 0, outputTail: '', durationMs: 1 })),
      React.createElement(Host)));
    expect([...document.querySelectorAll('[data-testid^="chat-row-menu-"]')].map((el) => el.getAttribute('data-testid'))).toEqual(['chat-row-menu-u1', 'chat-row-menu-a1']);
    expect([...document.querySelectorAll('[data-testid^="chat-row-copy-"]')].map((el) => el.getAttribute('data-testid'))).toEqual(['chat-row-copy-u1', 'chat-row-copy-a1', 'chat-row-copy-a3']);
    expect(await axeViolations(mounted.container)).toEqual([]);
    await click(q('chat-row-menu-a1'));
    expect(q('chat-row-branch-a1').textContent).toContain('Branch from here');
    await click(q('chat-row-branch-a1'));
    expect(branch).toHaveBeenCalledWith('old', 'a1');
  });

  it('stands next to copying and quoting, and the time is on the button', async () => {
    const clipboardWrite = vi.fn();
    Object.assign(window.mc, { clipboardWrite });
    const { contentOf, changeContent } = await import('../src/renderer/src/agent/composerContent');
    changeContent('old', { text: 'Look:' });
    await mounted.rerender(React.createElement('div', null,
      row('user', { kind: 'user', id: 'u1', turnId: 'old:1', text: 'first\n\nsecond', attachments: [], at: new Date(2026, 4, 3, 14, 5).getTime() }),
      row('user', { kind: 'user', id: 'u2', turnId: 'old:1', text: '', attachments: [{ kind: 'file', path: 'a', mime: null }], at: 1 }),
      row('assistant', item('a1', { kind: 'agentMessage', text: 'some **bold** words' })),
      React.createElement(Host)));
    expect(q('chat-row-menu-u1').title).toMatch(/^More, May 3, 2026, 2:05\sPM$/);
    await click(q('chat-row-copy-a1'));
    expect(clipboardWrite).toHaveBeenCalledWith('some **bold** words');
    expect(toastRows().at(-1)).toMatchObject({ text: 'Copied' });
    await click(q('chat-row-quote-u1'));
    expect(contentOf('old')).toMatchObject({ text: 'Look:', quotes: ['first\n\nsecond'] });
    // An answer is quoted as it reads.
    changeContent('old', { quotes: undefined });
    await click(q('chat-row-quote-a1'));
    expect(contentOf('old').quotes).toEqual(['some bold words']);
    // Only the marked words, when they are in this message.
    changeContent('old', { text: '', quotes: undefined });
    const words = document.querySelector('[data-testid="chat-row-a1"] strong')!;
    window.getSelection()!.selectAllChildren(words);
    await click(q('chat-row-quote-a1'));
    expect(contentOf('old')).toMatchObject({ text: '', quotes: ['bold'] });
    // Another one stands below it, the same one does not come twice.
    await click(q('chat-row-quote-u1'));
    await click(q('chat-row-quote-u1'));
    expect(contentOf('old').quotes).toEqual(['bold', 'first\n\nsecond']);
    // One that is sent and waits for its picture goes without a quote.
    changeContent('old', { text: 'sent', quotes: undefined, due: true });
    await click(q('chat-row-quote-u1'));
    expect(contentOf('old')).toMatchObject({ text: 'sent', quotes: undefined });
    changeContent('old', { text: '', due: false });
    // A message without words can only be branched at.
    expect([q('chat-row-copy-u2'), q('chat-row-quote-u2')]).toEqual([null, null]);
    await click(q('chat-row-menu-u2'));
    expect(q('chat-row-branch-u2')).not.toBeNull();
  });

  it('has the same on a right click, but leaves links, pictures and what is marked elsewhere alone', async () => {
    const clipboardWrite = vi.fn();
    Object.assign(window.mc, { clipboardWrite });
    await mounted.rerender(React.createElement('div', null,
      row('assistant', item('a1', { kind: 'agentMessage', text: 'some **bold** [words](https://a.b)' })),
      row('steps', item('c1', { kind: 'command', command: 'ls', cwd: 'C:/p', exitCode: 0, outputTail: '', durationMs: 1 })),
      React.createElement(Host)));
    const rightClick = async (el: Element) => { const e = new MouseEvent('contextmenu', { bubbles: true, cancelable: true }); await act(async () => { el.dispatchEvent(e); }); return e.defaultPrevented; };
    const menu = () => [...document.querySelectorAll('[role="menuitem"]')] as HTMLElement[];
    expect(await rightClick(q('chat-row-a1').querySelector('a')!)).toBe(false);
    expect(await rightClick(q('chat-step-c1'))).toBe(false);
    window.getSelection()!.selectAllChildren(q('chat-row-a1').querySelector('strong')!);
    expect(await rightClick(q('chat-row-a1').querySelector('strong')!)).toBe(true);
    expect(menu().map((el) => el.textContent)).toEqual(['Copy', 'Quote', 'Branch from here']);
    expect(document.querySelector('[role="menu"]')!.getAttribute('aria-label')).toBeNull();
    await click(menu()[0]);
    expect(clipboardWrite).toHaveBeenCalledWith('bold');
    window.getSelection()!.removeAllRanges();
  });

  it('is in the menu of the header once something was said', async () => {
    await chatWire().setVisible('old');
    await mounted.rerender(React.createElement('div', null, React.createElement(Header, { thread: thread('old'), draft: null }), React.createElement(Host)));
    await feed({ type: 'notice', level: 'info', key: 'Gałąź nie cofa zmian w plikach.', params: {} });
    await click(q('chat-header-menu'));
    await click(q('chat-branch'));
    expect(branch).not.toHaveBeenCalled();
    await feed({ type: 'turnStarted', turnId: 'old:1', origin: 'user' }, { type: 'userMessage', itemId: 'old:1:0', text: 'hi', attachments: [] });
    await click(q('chat-header-menu'));
    await click(q('chat-branch'));
    expect(branch).toHaveBeenCalledWith('old', undefined);
  });
});
