// @vitest-environment jsdom
/** The page of the small chat as it starts, with an app that answers like Rust does. */
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatThread } from '../src/shared/chat';
import type { ThreadEvent } from '../src/shared/chatEvents';
import type { DeskChatState } from '../src/shared/desk';
import { axeViolations, press, typeInto } from './helpers/dom';

const thread = (id: string, more: Partial<ChatThread> = {}): ChatThread => ({
  id, agentRef: 'unimux:tester', projectId: 'p1', cwd: 'D:/sklep', title: `Czat ${id}`, titleSource: 'auto', provider: 'codex', model: null,
  permission: 'ask', status: 'idle', createdAt: 1, updatedAt: 1, archived: false, unread: 0, ...more,
}) as ChatThread;

const said = (text: string): ThreadEvent[] => [
  { type: 'turnStarted', turnId: 't1', origin: 'user' },
  { type: 'userMessage', itemId: 'u1', text, attachments: [] },
  { type: 'turnEnded', turnId: 't1', status: 'completed' },
] as unknown as ThreadEvent[];

const state = (more: Partial<DeskChatState> = {}): DeskChatState => ({
  language: 'pl', projects: [{ id: 'p1', name: 'sklep' }, { id: 'p2', name: 'blog' }], activeProjectId: 'p1',
  agents: [
    { agentRef: 'unimux:tester', name: 'Tester', provider: 'codex', projectId: null, description: 'Sprawdza testy.', starters: ['Uruchom testy'] },
    { agentRef: 'builtin:claude', name: 'Claude Code', provider: 'claude', projectId: null, description: '', starters: [] },
  ],
  providers: [
    { id: 'claude', name: 'Claude Code', status: 'connected', version: '2.0.0', agentReady: true, signedIn: true },
    { id: 'codex', name: 'Codex', status: 'connected', version: '1.0.0', agentReady: true, signedIn: true },
  ],
  turnSteps: 'folded', noticeDue: false, pins: ['unimux:tester'], ...more,
});

const on: Record<string, ((...args: any[]) => void)[]> = {};
const desk = {
  chatState: vi.fn(async () => state()), chatTarget: vi.fn(async (): Promise<unknown> => ({ kind: 'thread', threadId: 'a' })), chatSays: vi.fn(async () => undefined),
  closeChat: vi.fn(async () => undefined), dragChat: vi.fn(async () => undefined), pinAgent: vi.fn(async () => undefined), openInMain: vi.fn(async (_what: object) => true),
};
const chat = {
  list: vi.fn(async () => [thread('a', { title: 'Walidacja cen', updatedAt: 5 }), thread('b', { projectId: 'p2' }), thread('q', { status: 'needsYou' })]),
  read: vi.fn(async (threadId: string) => ({ ok: true, page: { threadId, events: said(`pytanie ${threadId}`).map((event, seq) => ({ seq, at: 1, event })), cursor: null, hasOlder: false, wireSeq: 0 } })),
  visible: vi.fn(), draftThreads: vi.fn(async () => undefined), limits: vi.fn(async () => ({})), send: vi.fn(async (): Promise<object> => ({ ok: true })), respond: vi.fn(async () => ({ ok: true })),
  start: vi.fn(async ({ threadId, agentRef, projectId }: { threadId: string; agentRef: string; projectId: string }): Promise<object> => ({ ok: true, thread: thread(threadId, { agentRef, projectId }) })), media: { keepDrafts: vi.fn() },
};
const applyStateEdit = vi.fn();
const openExternal = vi.fn();

/** Calls the page may not make: the guard in Rust refuses them (`unimux-ipc/src/guard.rs`). */
const refused: string[] = [];
const errors: (string | undefined)[] = [];
const reportError = (_kind: string, message: string, stack?: string): void => { errors.push(stack ?? message); };
const strict = (name: string, known: object): any => new Proxy(known, {
  get: (target, key) => (key in target || typeof key === 'symbol' ? Reflect.get(target, key) : (refused.push(`${name}.${String(key)}`), () => Promise.reject(new Error('refused')))),
});

const by = (id: string): HTMLElement | null => document.querySelector(`[data-testid="${id}"]`);
const click = (id: string): Promise<void> => act(async () => { by(id)!.click(); });
const field = (): HTMLTextAreaElement => document.querySelector('textarea')!;
const settle = (): Promise<void> => act(async () => { for (let i = 0; i < 5; i++) await new Promise((done) => setTimeout(done)); });
const emit = async (event: string, ...args: unknown[]): Promise<void> => {
  await act(async () => { for (const listener of on[event] ?? []) listener(...args); });
  await settle();
};
const open = async (target: object): Promise<void> => { await emit('window:shown', true); await emit('desk:chatOpen', target); };
const lastSaid = (): unknown => (desk.chatSays.mock.calls as unknown[][]).at(-1)?.[0];
let port: MessagePort;
let seq = 0;
const stream = async (threadId: string, events: ThreadEvent[]): Promise<void> => {
  await act(async () => { port.postMessage({ seq: ++seq, threads: [{ threadId, events }] }); });
  await vi.waitFor(settle);
  await act(async () => { await new Promise((done) => setTimeout(done, 30)); });
};
let now = 0;

beforeAll(async () => {
  window.history.replaceState(null, '', '/desk-chat.html');
  localStorage.setItem('unimux.composerDrafts', JSON.stringify({ main1: { text: 'w głównym', attachments: [{ kind: 'image', path: 'x', draft: 'd1' }], at: 1 } }));
  localStorage.setItem('unimux.composerDrafts.small', JSON.stringify({ b: { text: 'zaczęte', attachments: [], at: 1 } }));
  document.body.innerHTML = '<div id="root"></div>';
  Element.prototype.scrollIntoView ??= () => undefined;
  Element.prototype.scrollTo ??= () => undefined;
  for (const watcher of ['ResizeObserver', 'IntersectionObserver']) vi.stubGlobal(watcher, class { observe() {} unobserve() {} disconnect() {} });
  document.getAnimations ??= () => [];
  // jsdom has no layout, and a list without a height draws no row.
  const size = (name: string, px: number) => Object.defineProperty(HTMLElement.prototype, name, { configurable: true, get: () => px });
  size('clientHeight', 400);
  size('clientWidth', 380);
  // The clock stands still: how fast the machine is says nothing about the keys that come too early.
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  const mc = strict('mc', {
    platform: 'win32', desk: strict('desk', desk), chat: strict('chat', { ...chat, media: strict('media', chat.media) }), applyStateEdit, openExternal, reportError,
    on: (event: string, listener: () => void) => { (on[event] ??= []).push(listener); return () => { on[event] = on[event].filter((l) => l !== listener); }; },
    dashboards: strict('dashboards', {}), skills: strict('skills', {}),
  });
  Object.assign(window, { mc });
  const load = (path: string) => import(/* @vite-ignore */ `../src/renderer/src/${path}`);
  // As in the app: the window hears what it is opened with while its page still reads the state.
  let answer!: (read: DeskChatState) => void;
  desk.chatState.mockImplementationOnce(() => new Promise((done) => { answer = done; }));
  await act(async () => { await load('desk/chat'); });
  await open({ kind: 'thread', threadId: 'a' });
  await act(async () => { answer(state()); });
  const pair = new MessageChannel();
  port = pair.port2;
  port.start();
  await act(async () => { window.dispatchEvent(new MessageEvent('message', { data: 'mc:chat-port', source: window, ports: [pair.port1] })); });
  await vi.waitFor(async () => { await settle(); expect(by('small-chat-name')?.textContent).toBe('Tester'); expect(document.body.textContent).toContain('pytanie a'); }, { timeout: 20_000 });
});
beforeEach(() => { now += 10_000; });
afterEach(() => {
  vi.clearAllMocks();
  expect(errors.splice(0)).toEqual([]);
});

describe('the small chat', () => {
  it('shows the chat it was opened with, whose it is and where, and nothing of what the main window has', async () => {
    expect(by('small-chat-chats')!.textContent).toBe('Walidacja cen · sklep');
    expect(document.body.textContent).toContain('pytanie a');
    for (const id of ['chat-header', 'model-picker', 'chat-permission', 'chat-queue']) expect(by(id), id).toBeNull();
    expect(document.activeElement).toBe(field());
    expect(await axeViolations(document.body)).toEqual([]);
  });

  it('asks only for what it may, writes nothing into the state of the app and never says which pictures stay', () => {
    expect(refused).toEqual([]);
    expect(applyStateEdit).not.toHaveBeenCalled();
    expect(chat.media.keepDrafts).not.toHaveBeenCalled();
    expect(JSON.parse(localStorage.getItem('unimux.composerDrafts')!).main1.attachments).toHaveLength(1);
  });

  it('lists the last chats with the agent and opens another one in the same window, with what was begun there', async () => {
    await click('small-chat-chats');
    const rows = [...document.querySelectorAll('[role^="menuitem"]')].map((row) => row.getAttribute('data-testid'));
    expect(rows).toEqual(['small-chat-new', 'small-chat-thread-a', 'small-chat-thread-b', 'small-chat-thread-q', 'small-chat-all']);
    await click('small-chat-thread-b');
    await settle();
    expect(by('small-chat-chats')!.textContent).toBe('Czat b · blog');
    expect(field().value).toBe('zaczęte');
    expect(lastSaid()).toEqual({ shows: { kind: 'thread', threadId: 'b' }, pinned: false, busy: true });
    expect(chat.visible).toHaveBeenLastCalledWith('b');
  });

  it('holds the window open while something is typed, and lets it go once it is gone', async () => {
    await open({ kind: 'thread', threadId: 'a' });
    expect(lastSaid()).toMatchObject({ busy: false });
    await typeInto(field(), 'x');
    expect(lastSaid()).toMatchObject({ busy: true });
    await typeInto(field(), '');
    expect(lastSaid()).toMatchObject({ busy: false });
    await click('small-chat-pin');
    expect(lastSaid()).toMatchObject({ pinned: true });
    await emit('window:shown', false);
    expect(lastSaid()).toMatchObject({ pinned: false });
    expect(chat.visible).toHaveBeenLastCalledWith(null);
  });

  it('closes with Escape, a menu first', async () => {
    await open({ kind: 'thread', threadId: 'a' });
    await click('small-chat-more');
    await press(document.activeElement!, 'Escape');
    expect(desk.closeChat).not.toHaveBeenCalled();
    await press(field(), 'Escape');
    expect(desk.closeChat).toHaveBeenCalledTimes(1);
  });

  it('draws a message that arrives while it is open', async () => {
    await open({ kind: 'thread', threadId: 'a' });
    await stream('a', [
      { type: 'turnStarted', turnId: 't2', origin: 'user' },
      { type: 'itemCompleted', item: { id: 'm2', turnId: 't2', startedAt: 1, endedAt: 2, kind: 'agentMessage', text: 'Gotowe, sprawdzone.' } },
      { type: 'turnEnded', turnId: 't2', status: 'completed' },
    ] as unknown as ThreadEvent[]);
    await vi.waitFor(() => expect(document.body.textContent).toContain('Gotowe, sprawdzone.'));
  });

  it('answers no request with a key or a click that was meant for the program before', async () => {
    await open({ kind: 'thread', threadId: 'q' });
    await stream('q', [
      { type: 'turnStarted', turnId: 't3', origin: 'user' },
      { type: 'approval', request: { requestId: 'r1', kind: 'command', summary: 'npm test', details: { command: 'npm test' }, options: [{ id: 'yes', kind: 'allowOnce', label: 'Zezwól' }, { id: 'no', kind: 'deny', label: 'Odrzuć' }] } },
    ] as unknown as ThreadEvent[]);
    await vi.waitFor(() => expect(by('approval-card-r1')).not.toBeNull());
    now += 10_000;
    await open({ kind: 'thread', threadId: 'q' });
    await press(by('approval-card-r1')!, 'Enter');
    await press(by('approval-card-r1')!, 'Escape');
    await click('approval-option-yes');
    now += 500;
    await press(by('approval-card-r1')!, 'Enter');
    expect(chat.respond).not.toHaveBeenCalled();
    now += 200;
    // The Escape of a card is its answer and never closes the window.
    await press(by('approval-card-r1')!, 'Escape');
    expect(chat.respond).toHaveBeenCalledTimes(1);
    expect(desk.closeChat).not.toHaveBeenCalled();
  });

  it('starts a chat with an agent in the project of its last one, without a choice of its own', async () => {
    await open({ kind: 'newChat', agentRef: 'unimux:tester' });
    expect(by('small-chat-chats')!.textContent).toBe('Nowy czat · sklep');
    expect(by('chat-starter-0')!.textContent).toContain('Uruchom testy');
    await typeInto(field(), 'zacznij');
    await press(field(), 'Enter');
    await settle();
    expect(chat.start).toHaveBeenCalledTimes(1);
    const [request] = chat.start.mock.calls[0];
    expect(request).toMatchObject({ agentRef: 'unimux:tester', projectId: 'p1', initialMessage: { text: 'zacznij' } });
    expect(request).toMatchObject({ model: undefined, effort: undefined });
    expect(lastSaid()).toMatchObject({ shows: { kind: 'thread', threadId: request.threadId }, busy: false });
  });

  it('leaves the first message to Claude to the main window, which says a sentence before it, and takes the text along', async () => {
    await emit('desk:chatState', state({ noticeDue: true }));
    await open({ kind: 'newChat', agentRef: 'builtin:claude' });
    await typeInto(field(), 'cześć');
    await press(field(), 'Enter');
    await settle();
    expect(chat.start).not.toHaveBeenCalled();
    expect(field().value).toBe('cześć');
    desk.openInMain.mockResolvedValueOnce(false);
    await click('chat-to-main');
    await settle();
    expect(field().value, 'the main window did not take it').toBe('cześć');
    await click('chat-to-main');
    await settle();
    expect(desk.openInMain).toHaveBeenLastCalledWith({ kind: 'draft', agentRef: 'builtin:claude', projectId: 'p1', unsent: { text: 'cześć', attachments: [] } });
    expect(field().value).toBe('');
  });

  it('says who cannot be written to, and helps in the main window', async () => {
    const [claude, codex] = state().providers;
    await emit('desk:chatState', state({ providers: [claude, { ...codex, signedIn: false }] }));
    await open({ kind: 'newChat', agentRef: 'unimux:tester' });
    expect(by('small-chat-signed-out')!.textContent).toContain('Zaloguj się, aby pisać z tym agentem.');
    await click('small-chat-sign-in');
    expect(desk.openInMain).toHaveBeenLastCalledWith({ kind: 'fix', fix: 'signIn', provider: 'codex', at: { agentRef: 'unimux:tester', projectId: 'p1' } });
    await open({ kind: 'thread', threadId: 'q' });
    expect(by('small-chat-signed-out'), 'one that asks is signed in').toBeNull();
    await emit('desk:chatState', state({ providers: [claude, { ...codex, status: 'notInstalled', version: null, agentReady: false }] }));
    expect(by('small-chat-not-installed')!.textContent).toContain('Codex nie jest zainstalowany.');
    expect(document.querySelector('textarea')).toBeNull();
    await emit('desk:chatState', state({ agents: state().agents.slice(1) }));
    await open({ kind: 'thread', threadId: 'a' });
    expect(by('small-chat-gone')!.textContent).toBe('Tego agenta już nie ma.');
    expect(document.body.textContent).toContain('pytanie a');
    await emit('desk:chatState', state());
    expect(field()).not.toBeNull();
  });

  it('offers whom to talk to, without a place in the dock for them', async () => {
    await open({ kind: 'newChat' });
    expect(by('small-chat-choose')!.textContent).toContain('Tester');
    await click('small-chat-new-agent');
    expect(desk.openInMain).toHaveBeenLastCalledWith({ kind: 'newAgent' });
    await click('small-chat-agent-builtin:claude');
    expect(by('small-chat-name')!.textContent).toBe('Claude Code');
    expect(desk.pinAgent).not.toHaveBeenCalled();
    await click('small-chat-more');
    await click('small-chat-dock');
    expect(desk.pinAgent).toHaveBeenCalledWith('builtin:claude', true);
  });

  it('moves with its head and stays open then; a double click opens the main window', async () => {
    await open({ kind: 'thread', threadId: 'a' });
    const head = by('small-chat-head')!;
    const at = (type: string, x: number) => act(async () => { head.dispatchEvent(new MouseEvent(type, { bubbles: true, button: 0, screenX: x, screenY: 0 })); });
    await at('pointerdown', 0);
    await at('pointermove', 3);
    expect(desk.dragChat).not.toHaveBeenCalled();
    await at('pointermove', 9);
    await at('pointermove', 20);
    expect(desk.dragChat).toHaveBeenCalledTimes(1);
    expect(lastSaid()).toMatchObject({ pinned: true });
    await at('dblclick', 20);
    expect(desk.openInMain).toHaveBeenLastCalledWith({ kind: 'thread', threadId: 'a' });
  });

  it('asks before a link opens', async () => {
    const { chatHost } = await import(/* @vite-ignore */ '../src/renderer/src/' + 'agent/chatHost');
    let asked!: Promise<void>;
    await act(async () => { asked = chatHost().openLink('https://example.com/a'); });
    expect(by('dialog-confirm')!.textContent).toContain('https://example.com/a');
    expect(openExternal).not.toHaveBeenCalled();
    await click('confirm-ok');
    await asked;
    expect(openExternal).toHaveBeenCalledWith('https://example.com/a');
  });

  it('says a chat that is gone', async () => {
    await open({ kind: 'thread', threadId: 'nowhere' });
    expect(by('small-chat-no-thread')!.textContent).toBe('Tego czatu już nie ma.');
    expect(refused).toEqual([]);
  });
});
