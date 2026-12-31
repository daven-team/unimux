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
  turnSteps: 'folded', noticeDue: false, pins: ['unimux:tester'], features: { voice: false, screenPicture: false }, ...more,
});

const on: Record<string, ((...args: any[]) => void)[]> = {};
const desk = {
  chatState: vi.fn(async () => state()), chatTarget: vi.fn(async (): Promise<unknown> => ({ target: { kind: 'thread', threadId: 'a' }, at: 'dock', pinned: false, asked: 1 })), chatSays: vi.fn(async () => undefined),
  closeChat: vi.fn(async () => undefined), pinAgent: vi.fn(async () => undefined), openInMain: vi.fn(async (_what: object) => true),
};
const resolveLink = vi.fn(async (): Promise<object> => ({ ok: false, code: 'failed', message: '' }));
const chat = {
  list: vi.fn(async () => [thread('a', { title: 'Walidacja cen', updatedAt: 5 }), thread('b', { projectId: 'p2' }), thread('q', { status: 'needsYou', asks: { kind: 'permission' } } as Partial<ChatThread>)]),
  read: vi.fn(async (threadId: string) => ({ ok: true, page: { threadId, events: said(`pytanie ${threadId}`).map((event, seq) => ({ seq, at: 1, event })), cursor: null, hasOlder: false, wireSeq: 0 } })),
  visible: vi.fn(), resolveLink, draftThreads: vi.fn(async () => undefined), limits: vi.fn(async () => ({})), send: vi.fn(async (): Promise<object> => ({ ok: true })), respond: vi.fn(async () => ({ ok: true })),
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
let asked = 0;
const open = async (target: object, at: 'dock' | 'island' = 'dock', pinned = false): Promise<void> => { await emit('window:shown', true); await emit('desk:chatOpen', target, at, pinned, ++asked); };
/** The same, a moment later, when the keys count again. */
const openCalmly = async (target: object): Promise<void> => { await open(target); now += 1_000; };
/** `now` is over before the main window answers. */
const slowly = <T,>(): { promise: Promise<T>; done: (value: T) => Promise<void> } => {
  let end!: (value: T) => void;
  const promise = new Promise<T>((resolve) => { end = resolve; });
  return { promise, done: async (value) => { await act(async () => { end(value); }); await settle(); } };
};
const TWO = [{ id: 'one', text: 'Którą bazę?', choices: ['Postgres', 'SQLite'] }, { id: 'two', text: 'Gdzie ma stać?', choices: ['W domu', 'W chmurze'] }];
const asks = (requestId: string, more: object): ThreadEvent[] => [
  { type: 'turnStarted', turnId: `turn-${requestId}`, origin: 'user' }, { type: 'approval', request: { requestId, summary: '', details: {}, options: [], ...more } },
] as unknown as ThreadEvent[];
const settled = (requestId: string): Promise<void> => stream('q', [{ type: 'approvalDone', requestId, decision: { kind: 'cancel', by: 'user' } }] as unknown as ThreadEvent[]);
const YES_NO = [{ id: 'yes', kind: 'allowOnce', label: 'Zezwól' }, { id: 'no', kind: 'deny', label: 'Odrzuć' }];
const lastSaid = (): unknown => (desk.chatSays.mock.calls as unknown[][]).at(-1)?.[0];
let port: MessagePort;
let seq = 0;
const stream = async (threadId: string, events: ThreadEvent[]): Promise<void> => {
  await act(async () => { port.postMessage({ seq: ++seq, threads: [{ threadId, events }] }); });
  await vi.waitFor(settle);
  await act(async () => { await new Promise((done) => setTimeout(done, 30)); });
};
let now = 0;
let firstPaint: { name: string | null; text: string; hasClose: boolean; closed?: number };

beforeAll(async () => {
  window.history.replaceState(null, '', '/desk-chat.html');
  localStorage.setItem('unimux.composerDrafts', JSON.stringify({ main1: { text: 'w głównym', attachments: [{ kind: 'image', path: 'x', draft: 'd1' }], at: 1 } }));
  localStorage.setItem('unimux.composerDrafts.small', JSON.stringify({ b: { text: 'zaczęte', attachments: [], at: 1 } }));
  const begun = (threadId: string) => ({ [JSON.stringify([threadId, ['three', 'Jaki kolor?']])]: { step: 0, answers: { three: { picked: ['Zielony'], own: '', isOwn: false } } } });
  localStorage.setItem('unimux.questionDrafts.small', JSON.stringify({ ...begun('q'), ...begun('b'), broken: 5 }));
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
    dashboards: strict('dashboards', {}), skills: strict('skills', {}), windowControls: strict('windowControls', { isShown: async () => true }),
  });
  Object.assign(window, { mc });
  const load = (path: string) => import(/* @vite-ignore */ `../src/renderer/src/${path}`);
  // As in the app: the window hears what it is opened with while its page still reads the state.
  let answer!: (read: DeskChatState) => void;
  desk.chatState.mockImplementationOnce(() => new Promise((done) => { answer = done; }));
  await act(async () => { await load('desk/chat'); });
  await open({ kind: 'thread', threadId: 'a' });
  firstPaint = { name: by('small-chat-name')?.textContent ?? null, text: document.body.textContent!, hasClose: by('small-chat-close') !== null };
  await press(document.body, 'Escape');
  firstPaint.closed = desk.closeChat.mock.calls.length;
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
  it('says nothing of what it shows before it knows, and can be closed already', () => {
    expect(firstPaint).toEqual({ name: null, text: '', hasClose: true, closed: 1 });
  });

  it('shows the chat it was opened with, whose it is and where, and nothing of what the main window has', async () => {
    expect(by('small-chat-chats')!.textContent).toBe('Walidacja cen · sklep');
    expect(document.body.textContent).toContain('pytanie a');
    for (const id of ['chat-header', 'model-picker', 'chat-permission', 'chat-queue']) expect(by(id), id).toBeNull();
    expect(document.activeElement).toBe(field());
    expect(await axeViolations(document.body)).toEqual([]);
  });

  it('knows of the voice only the microphone and what the user speaks', async () => {
    const path = '../src/renderer/src/store';
    const { useStore } = await import(/* @vite-ignore */ path);
    const voice = () => useStore.getState().s.settings.voice;
    const microphone = { id: 'mic', label: 'Headset' };
    await emit('desk:chatState', state({ voiceLanguage: 'de', microphone }));
    expect(voice()).toEqual({ microphone, language: 'de' });
    await emit('desk:chatState', state({ voiceLanguage: 'auto' }));
    expect(voice()).toEqual({ language: 'auto' });
    await emit('desk:chatState', state());
    expect(voice()).toBeUndefined();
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
    expect(by('small-chat-thread-q')!.textContent).toContain('Czeka na zgodę · sklep');
    expect(by('small-chat-thread-q')!.querySelector('.status-mark, svg'), 'its mark').not.toBeNull();
    expect(by('small-chat-thread-a')!.getAttribute('aria-checked')).toBe('true');
    await press(document.activeElement!, 'Escape');
    await emit('chat:threads', { upserts: [thread('b', { projectId: 'p2', unread: 3 })], removed: [] });
    await click('small-chat-chats');
    expect(by('small-chat-thread-b')!.textContent).toContain('Nieprzeczytane: 3 · blog');
    // One that another agent began is among them, and its answer was not for the user; a copy of the agent stands with its first chat.
    const begunBy = (threadId: string) => ({ spawn: { byThreadId: threadId, depth: 1, at: 1 }, unread: 1 });
    await press(document.activeElement!, 'Escape');
    await emit('chat:threads', { upserts: [thread('boss', { agentRef: 'builtin:claude' }), thread('asked', begunBy('boss')), thread('copy', begunBy('b'))], removed: [] });
    await click('small-chat-chats');
    expect([by('small-chat-thread-asked')!.textContent, by('small-chat-thread-copy')]).toEqual(['Czat askedNowa odpowiedź · sklep', null]);
    await emit('chat:threads', { upserts: [], removed: ['boss', 'asked', 'copy'] });
    await click('small-chat-thread-b');
    await settle();
    expect(document.activeElement).toBe(field());
    expect(by('small-chat-chats')!.textContent).toBe('Czat b · blog');
    expect(field().value).toBe('zaczęte');
    expect(lastSaid()).toEqual({ shows: { kind: 'thread', threadId: 'b' }, asked, pinned: false, busy: true });
    expect(chat.visible).toHaveBeenLastCalledWith('b');
  });

  it('holds the window open while something is typed, and lets it go once it is gone', async () => {
    await open({ kind: 'thread', threadId: 'a' });
    expect(lastSaid()).toMatchObject({ busy: false });
    await typeInto(field(), 'x');
    expect(lastSaid()).toMatchObject({ busy: true });
    await typeInto(field(), '');
    expect(lastSaid()).toMatchObject({ busy: false });
    expect([by('small-chat-pin')!.getAttribute('aria-label'), by('small-chat-pin')!.getAttribute('aria-pressed')]).toEqual(['Nie zamykaj', 'false']);
    await click('small-chat-pin');
    expect([by('small-chat-pin')!.getAttribute('aria-label'), by('small-chat-pin')!.getAttribute('aria-pressed')]).toEqual(['Nie zamykaj', 'true']);
    expect(lastSaid()).toMatchObject({ pinned: true });
    // Out of sight with the dock it is still pinned; Rust says when it is not.
    await emit('window:shown', false);
    expect(lastSaid()).toMatchObject({ pinned: true });
    expect(chat.visible).toHaveBeenLastCalledWith(null);
  });

  it('says once what it was opened with and never the chat before, which would light that face again', async () => {
    const says = () => (desk.chatSays.mock.calls as unknown[][]).map(([one]) => one);
    await open({ kind: 'thread', threadId: 'b' }, 'dock', true);
    expect(field().value, 'something is typed there').not.toBe('');
    desk.chatSays.mockClear();
    await open({ kind: 'thread', threadId: 'a' }, 'island');
    expect(says()).toEqual([{ shows: { kind: 'thread', threadId: 'a' }, asked, pinned: false, busy: false }]);
    desk.chatSays.mockClear();
    await open({ kind: 'thread', threadId: 'a' });
    expect(says(), 'the same once more is another opening').toMatchObject([{ asked }]);
    desk.chatSays.mockClear();
    await click('small-chat-chats');
    await click('small-chat-thread-b');
    await settle();
    expect(says(), 'another chat of the agent, chosen here').toMatchObject([{ shows: { threadId: 'b' }, asked }]);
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
    await settled('r1');
  });

  it('begins in the project the file of the agent names, as the main window does', async () => {
    await emit('desk:chatState', state({ agents: [{ ...state().agents[0], homeProject: 'p2' }, state().agents[1]] }));
    await openCalmly({ kind: 'newChat', agentRef: 'unimux:tester' });
    expect(by('small-chat-chats')!.textContent).toBe('Główny czat · blog');
    await emit('desk:chatState', state());
  });

  it('starts a chat with an agent in the project of its last one, without a choice of its own', async () => {
    await openCalmly({ kind: 'newChat', agentRef: 'unimux:tester' });
    expect(by('small-chat-chats')!.textContent, 'the first one is its main chat').toBe('Główny czat · sklep');
    expect(by('chat-starter-0')!.textContent).toContain('Uruchom testy');
    await typeInto(field(), 'zacznij');
    await press(field(), 'Enter');
    await settle();
    expect(chat.start).toHaveBeenCalledTimes(1);
    const [request] = chat.start.mock.calls[0];
    expect(request).toMatchObject({ agentRef: 'unimux:tester', projectId: 'p1', initialMessage: { text: 'zacznij' } });
    expect(request).toMatchObject({ model: undefined, effort: undefined });
    expect(lastSaid()).toMatchObject({ shows: { kind: 'thread', threadId: request.threadId }, busy: false });
    expect(document.activeElement, 'to write on').toBe(field());
  });

  it('hands the first message to Claude over to the main window, which asks what comes first and sends it', async () => {
    await emit('desk:chatState', state({ noticeDue: true }));
    await openCalmly({ kind: 'newChat', agentRef: 'builtin:claude' });
    desk.openInMain.mockResolvedValueOnce(false);
    await typeInto(field(), 'cześć');
    await press(field(), 'Enter');
    await settle();
    expect(chat.start).not.toHaveBeenCalled();
    const sent = { kind: 'draft', agentRef: 'builtin:claude', projectId: 'p1', unsent: { text: 'cześć', attachments: [], goes: true } };
    expect(desk.openInMain.mock.calls).toEqual([[sent]]);
    expect(by('chat-failure')).toBeNull();
    expect(field().value, 'the main window did not take it').toBe('cześć');
    await press(field(), 'Enter');
    await settle();
    expect(desk.openInMain.mock.calls).toEqual([[sent], [sent]]);
    expect(field().value).toBe('');
    await emit('desk:chatState', state());
  });

  it('says a folder nobody trusts yet, and its button sends the message in the main window', async () => {
    await openCalmly({ kind: 'thread', threadId: 'a' });
    chat.send.mockResolvedValueOnce({ ok: false, code: 'folderUntrusted', message: '' });
    await typeInto(field(), 'sprawdź');
    await press(field(), 'Enter');
    await settle();
    await click('chat-to-main');
    await settle();
    expect(desk.openInMain).toHaveBeenLastCalledWith({ kind: 'thread', threadId: 'a', unsent: { text: 'sprawdź', attachments: [], goes: true } });
    expect([by('chat-failure'), field().value]).toEqual([null, '']);
  });

  it('hands a text over once, however often it is clicked, and it is nowhere lost or twice', async () => {
    await openCalmly({ kind: 'thread', threadId: 'a' });
    await typeInto(field(), 'dłuższy opis');
    const main = slowly<boolean>();
    desk.openInMain.mockReturnValueOnce(main.promise);
    const twice = async () => { await click('small-chat-more'); await click('small-chat-to-main'); };
    await twice();
    await twice();
    await act(async () => { by('small-chat-head')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); });
    await settle();
    expect(desk.openInMain.mock.calls).toEqual([[{ kind: 'thread', threadId: 'a', unsent: { text: 'dłuższy opis', attachments: [] } }]]);
    expect(lastSaid(), 'on its way').toMatchObject({ busy: true });
    await act(async () => { window.dispatchEvent(new Event('pagehide')); });
    await typeInto(field(), 'i jeszcze to');
    await main.done(true);
    expect(field().value, 'added meanwhile').toBe('i jeszcze to');
    const no = slowly<boolean>();
    desk.openInMain.mockReturnValueOnce(no.promise);
    await twice();
    await typeInto(field(), 'oraz to');
    await no.done(false);
    expect(field().value).toBe('i jeszcze to\noraz to');
    await typeInto(field(), '');
  });

  it('says who cannot be written to, and helps in the main window', async () => {
    const [claude, codex] = state().providers;
    await emit('desk:chatState', state({ providers: [claude, { ...codex, signedIn: false }] }));
    await open({ kind: 'newChat', agentRef: 'unimux:tester' });
    expect(by('small-chat-signed-out')!.textContent).toContain('Zaloguj się do Codex, żeby zacząć.');
    await click('small-chat-sign-in');
    await settle();
    expect(desk.openInMain).toHaveBeenLastCalledWith({ kind: 'fix', fix: 'signIn', provider: 'codex', at: { agentRef: 'unimux:tester', projectId: 'p1' } });
    await open({ kind: 'thread', threadId: 'q' });
    expect(by('small-chat-signed-out'), 'one that asks is signed in').toBeNull();
    await openCalmly({ kind: 'thread', threadId: 'a' });
    expect(by('small-chat-signed-out')!.textContent).toContain('Zaloguj się do Codex, żeby pisać dalej.');
    chat.send.mockResolvedValueOnce({ ok: false, code: 'signedOut', message: '' });
    await typeInto(field(), 'dalej');
    await press(field(), 'Enter');
    await settle();
    expect(by('chat-sign-in')).not.toBeNull();
    expect(by('small-chat-signed-out'), 'said once').toBeNull();
    await click('chat-sign-in');
    await settle();
    await open({ kind: 'thread', threadId: 'q' });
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
    await settle();
    expect(document.activeElement).toBe(field());
    expect(by('small-chat-name')!.textContent).toBe('Claude Code');
    expect(desk.pinAgent).not.toHaveBeenCalled();
    await click('small-chat-more');
    await click('small-chat-dock');
    expect(desk.pinAgent).toHaveBeenCalledWith('builtin:claude', true);
  });

  it('offers all of them, with what stands in the way of the one that cannot start', async () => {
    const [claude, codex] = state().providers;
    const more = Array.from({ length: 9 }, (_, i) => ({ ...state().agents[0], agentRef: `unimux:a${i}`, name: `Agent ${i}` }));
    await emit('desk:chatState', state({ agents: [...more, state().agents[1]], providers: [{ ...claude, signedIn: false }, codex] }));
    await open({ kind: 'newChat' });
    expect(document.querySelectorAll('[data-testid^="small-chat-agent-"]')).toHaveLength(11);
    const rows = [...document.querySelectorAll('[data-testid^="small-chat-agent-"]')];
    expect(rows.at(-1)!.textContent, 'last').toBe('Claude CodeZaloguj się');
    await emit('desk:chatState', state());
  });

  it('shows all the time that an agent does everything without asking', async () => {
    await open({ kind: 'thread', threadId: 'a' });
    expect(by('small-chat-full-access')).toBeNull();
    await emit('chat:threads', { upserts: [thread('a', { title: 'Walidacja cen', updatedAt: 5, permission: 'full' })], removed: [] });
    expect(by('small-chat-full-access')!.textContent).toBe('Pełny dostęp');
    await click('small-chat-full-access');
    await settle();
    expect(desk.openInMain).toHaveBeenLastCalledWith({ kind: 'thread', threadId: 'a' });
    await emit('chat:threads', { upserts: [thread('a', { title: 'Walidacja cen', updatedAt: 5 })], removed: [] });
    await emit('desk:chatState', state({ agents: [{ ...state().agents[0], fullAccess: true }, state().agents[1]] }));
    await open({ kind: 'newChat', agentRef: 'unimux:tester' });
    expect(by('small-chat-full-access'), 'an empty chat with one whose file says so').not.toBeNull();
    await emit('desk:chatState', state());
  });

  it('answers nothing between the moment its window is back and the moment it hears what it opens with', async () => {
    await open({ kind: 'thread', threadId: 'q' });
    await stream('q', asks('early', { kind: 'command', summary: 'npm publish', options: YES_NO }));
    await vi.waitFor(() => expect(by('approval-card-early')).not.toBeNull());
    await emit('window:shown', false);
    now += 60_000;
    await emit('window:shown', true);
    await press(by('approval-card-early')!, 'Enter');
    await click('approval-option-yes');
    expect(chat.respond).not.toHaveBeenCalled();
    await emit('desk:chatOpen', { kind: 'thread', threadId: 'q' }, 'dock', false);
    now += 1_000;
    await press(by('approval-card-early')!, 'Enter');
    expect(chat.respond).toHaveBeenCalledTimes(1);
    await settled('early');
  });

  it('sends nothing that was begun here with an Enter meant for the program before', async () => {
    await openCalmly({ kind: 'thread', threadId: 'a' });
    await typeInto(field(), 'jeszcze nie');
    await open({ kind: 'thread', threadId: 'a' });
    await press(field(), 'Enter');
    expect(chat.send).not.toHaveBeenCalled();
    now += 1_000;
    await typeInto(field(), '');
  });

  it('still has the answers that were begun before its page went, but not those of a chat that waits for none', async () => {
    expect(Object.keys(JSON.parse(localStorage.getItem('unimux.questionDrafts.small')!))).toEqual([expect.stringContaining('["q"')]);
    await openCalmly({ kind: 'thread', threadId: 'q' });
    await stream('q', asks('color', { kind: 'question', summary: 'Kolor', questions: [{ id: 'three', text: 'Jaki kolor?', choices: ['Czerwony', 'Zielony'], multiSelect: true }] }));
    await vi.waitFor(() => expect(by('question-choice-three-1')).not.toBeNull());
    expect((by('question-choice-three-1') as HTMLInputElement).checked).toBe(true);
    await act(async () => { (await import(/* @vite-ignore */ '../src/renderer/src/' + 'agent/questionDraft')).dropDraft(JSON.stringify(['q', ['three', 'Jaki kolor?']])); });
    await settled('color');
  });

  it('shows a plan and leaves the yes to the main window', async () => {
    await openCalmly({ kind: 'thread', threadId: 'q' });
    await stream('q', asks('plan1', { kind: 'plan', summary: 'Plan', details: 'Najpierw testy, potem kod.', options: YES_NO }));
    await vi.waitFor(() => expect(by('approval-card-plan1')).not.toBeNull());
    now += 1_000;
    expect(by('approval-card-plan1')!.textContent).toContain('Najpierw testy');
    expect(by('approval-option-yes')).toBeNull();
    expect(by('approval-option-no')).not.toBeNull();
    await press(by('approval-card-plan1')!, 'Enter');
    expect(chat.respond).not.toHaveBeenCalled();
    await click('approval-to-main');
    await settle();
    expect(desk.openInMain).toHaveBeenLastCalledWith({ kind: 'thread', threadId: 'q' });
    await settled('plan1');
  });

  it('stays open for the answers that were begun, keeps them and hands them over', async () => {
    await openCalmly({ kind: 'thread', threadId: 'q' });
    await stream('q', asks('two', { kind: 'question', summary: 'Pytania', questions: TWO }));
    await vi.waitFor(() => expect(by('question-choice-one-1')).not.toBeNull());
    now += 1_000;
    expect(lastSaid()).toMatchObject({ busy: false });
    await click('question-choice-one-1');
    await settle();
    expect(lastSaid()).toMatchObject({ busy: true });
    const kept = Object.entries(JSON.parse(localStorage.getItem('unimux.questionDrafts.small')!));
    expect(kept).toEqual([[expect.stringContaining('Którą bazę?'), expect.objectContaining({ answers: { one: { picked: ['SQLite'], own: '', isOwn: false } } })]]);
    await click('small-chat-more');
    await click('small-chat-to-main');
    await settle();
    const [what] = desk.openInMain.mock.calls.at(-1)! as [any];
    expect(Object.entries(what.unsent.answers)).toEqual(kept);
    expect(lastSaid(), 'the main window has them').toMatchObject({ busy: false });
    expect(localStorage.getItem('unimux.questionDrafts.small')).toBe('{}');
    await settled('two');
  });

  it('leaves a file outside the project to the main window, which finds it and asks', async () => {
    const { followLocalLink } = await import(/* @vite-ignore */ '../src/renderer/src/' + 'agent/markdownClick');
    resolveLink.mockResolvedValue({ ok: true, target: { kind: 'outside', path: 'C:/inny/a.txt' } });
    await openCalmly({ kind: 'thread', threadId: 'a' });
    await act(async () => { await followLocalLink('a', '../inny/a.txt'); });
    expect(by('dialog-confirm')).toBeNull();
    expect(desk.openInMain).toHaveBeenLastCalledWith({ kind: 'link', threadId: 'a', address: '../inny/a.txt' });
    expect(refused).toEqual([]);
  });

  it('opens the same chat with all of them beside it, and takes the text along', async () => {
    await openCalmly({ kind: 'thread', threadId: 'b' });
    await typeInto(field(), 'nie wysłane');
    await click('small-chat-chats');
    await click('small-chat-all');
    await settle();
    expect(desk.openInMain).toHaveBeenLastCalledWith({ kind: 'chats', agentRef: 'unimux:tester', at: { threadId: 'b' }, unsent: { text: 'nie wysłane', attachments: [] } });
  });

  it('has at the dock a pin and a menu, and on the island only the way to the main window', async () => {
    const heads = () => [...by('small-chat-head')!.querySelectorAll('button')].map((node) => node.getAttribute('data-testid'));
    await open({ kind: 'thread', threadId: 'a' }, 'island');
    expect(heads()).toEqual(['small-chat-chats', 'small-chat-to-main', 'small-chat-close']);
    expect(by('small-chat-to-main')!.getAttribute('aria-label')).toBe('Otwórz w głównym oknie');
    expect(await axeViolations(document.body)).toEqual([]);
    await click('small-chat-to-main');
    await settle();
    expect(desk.openInMain).toHaveBeenLastCalledWith({ kind: 'thread', threadId: 'a' });
    await open({ kind: 'thread', threadId: 'a' });
    expect(heads()).toEqual(['small-chat-chats', 'small-chat-pin', 'small-chat-more', 'small-chat-close']);
    await act(async () => { by('small-chat-head')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); });
    await settle();
    expect(desk.openInMain).toHaveBeenCalledTimes(2);
  });

  it('is pinned as long as Rust says so', async () => {
    const pinned = () => by('small-chat-pin')!.getAttribute('aria-pressed');
    await open({ kind: 'thread', threadId: 'a' }, 'dock', true);
    expect([pinned(), lastSaid()]).toEqual(['true', expect.objectContaining({ pinned: true })]);
    await open({ kind: 'thread', threadId: 'a' }, 'dock', false);
    expect([pinned(), lastSaid()]).toEqual(['false', expect.objectContaining({ pinned: false })]);
  });


  // A page of this computer can do things at a click as well.
  it.each(['https://example.com/a', 'http://localhost:9000/delete-all?confirm=1'])('asks before %s opens', async (address) => {
    openExternal.mockClear();
    const { chatHost } = await import(/* @vite-ignore */ '../src/renderer/src/' + 'agent/chatHost');
    let asked!: Promise<void>;
    await act(async () => { asked = chatHost().openLink(address); });
    expect(by('dialog-confirm')!.textContent).toContain(address);
    expect(openExternal).not.toHaveBeenCalled();
    await click('confirm-ok');
    await asked;
    expect(openExternal.mock.calls).toEqual([[address]]);
  });

  describe('the quick question', () => {
    // Of the tests before.
    beforeEach(async () => { const { clearToasts } = await import(/* @vite-ignore */ `${'../src/renderer/src/ui/'}Toast`); await act(async () => clearToasts()); });
    const ask = async (): Promise<void> => { await emit('window:shown', true); await emit('desk:chatOpen', { kind: 'newChat' }, 'island', false, ++asked, true); now += 1_000; };

    it('is only a field, with the agent that was used last, and says how high it is', async () => {
      desk.chatSays.mockClear();
      await ask();
      expect(by('quick-ask-agent')!.textContent).toBe('Testersklep');
      expect([by('small-chat-head'), by('chat-welcome'), by('small-chat-choose')]).toEqual([null, null, null]);
      expect(document.activeElement).toBe(field());
      expect((desk.chatSays.mock.calls as unknown[][]).map(([one]) => one), 'said once, never without its height')
        .toEqual([{ shows: { kind: 'newChat', agentRef: 'unimux:tester' }, asked, pinned: false, busy: false, tall: 0 }]);
      expect(await axeViolations(document.body)).toEqual([]);
    });

    it('makes room for a menu, and another agent gets what is written and stays chosen', async () => {
      await ask();
      await typeInto(field(), 'co to znaczy');
      await click('quick-ask-agent');
      expect(lastSaid()).toMatchObject({ tall: 280, busy: true });
      await click('quick-agent-builtin:claude');
      await settle();
      expect(by('quick-ask-agent')!.textContent).toContain('Claude Code');
      expect(field().value).toBe('co to znaczy');
      expect(lastSaid()).toMatchObject({ shows: { agentRef: 'builtin:claude' }, tall: 0, busy: true });
      await typeInto(field(), '');
      await ask();
      expect(by('quick-ask-agent')!.textContent).toContain('Claude Code');
      await click('quick-ask-agent');
      await click('quick-agent-unimux:tester');
      await settle();
      expect(field().value, 'nothing stayed behind with the other one').toBe('');
    });

    it('becomes an ordinary chat with the first message, and the next one is empty again', async () => {
      await ask();
      await typeInto(field(), 'ile to jest?');
      await press(field(), 'Enter');
      await settle();
      expect(chat.start).toHaveBeenCalledWith(expect.objectContaining({ agentRef: 'unimux:tester', projectId: 'p1' }));
      expect(by('quick-ask')).toBeNull();
      expect(by('small-chat-name')!.textContent).toBe('Tester');
      expect(lastSaid()).toMatchObject({ shows: { kind: 'thread' } });
      expect(lastSaid()).not.toHaveProperty('tall');
      await ask();
      expect(by('quick-ask')).not.toBeNull();
      expect(field().value).toBe('');
    });

    it('goes into the main chat of the agent, and none of its messages counts as seen under the field', async () => {
      await emit('chat:threads', { upserts: [thread('m', { isMain: true, unread: 1 })], removed: [] });
      chat.visible.mockClear();
      await ask();
      expect([by('quick-ask-agent')!.textContent, document.body.textContent!.includes('pytanie m')]).toEqual(['Testersklep', false]);
      expect(lastSaid()).toMatchObject({ shows: { kind: 'thread', threadId: 'm' }, tall: 0 });
      expect(chat.visible).not.toHaveBeenCalledWith('m');
      await typeInto(field(), 'a to?');
      await press(field(), 'Enter');
      await settle();
      expect([chat.start.mock.calls, chat.send.mock.calls]).toEqual([[], [['m', expect.objectContaining({ text: 'a to?' }), 'steer']]]);
      expect([by('quick-ask'), document.body.textContent!.includes('pytanie m')]).toEqual([null, true]);
      expect(lastSaid()).not.toHaveProperty('tall');
      expect(chat.visible).toHaveBeenLastCalledWith('m');
      // Beside a main chat the next one is a thread.
      await click('small-chat-chats');
      expect(by('small-chat-new')!.textContent).toBe('Nowy wątek');
      await click('small-chat-new');
      await settle();
      expect(by('small-chat-chats')!.textContent).toBe('Nowy wątek · sklep');
    });

    it('shows the whole main chat when it asks the user something: the question would be taken for the answer', async () => {
      await emit('chat:threads', { upserts: [thread('m', { isMain: true, status: 'needsYou', asks: { kind: 'permission' } } as Partial<ChatThread>)], removed: [] });
      await ask();
      expect([by('quick-ask'), by('small-chat-head') !== null]).toEqual([null, true]);
      expect(lastSaid()).not.toHaveProperty('tall');
      await emit('chat:threads', { upserts: [], removed: ['m'] });
    });

    it('offers the screen only where a picture of it can be taken', async () => {
      await ask();
      expect(by('quick-ask-screen')).toBeNull();
      await emit('desk:chatState', state({ features: { voice: false, screenPicture: true } }));
      expect(by('quick-ask-screen')!.getAttribute('aria-label')).toBe('Zapytaj o zawartość ekranu');
      await emit('desk:chatState', state());
    });

    it('lets the user choose when no agent can start', async () => {
      const [claude, codex] = state().providers;
      await emit('desk:chatState', state({ providers: [{ ...claude, signedIn: false }, { ...codex, signedIn: false }] }));
      await ask();
      expect(by('small-chat-choose')).not.toBeNull();
      expect(lastSaid()).not.toHaveProperty('tall');
      await emit('desk:chatState', state());
    });
  });

  it('says a chat that is gone', async () => {
    await open({ kind: 'thread', threadId: 'nowhere' });
    expect(by('small-chat-no-thread')!.textContent).toContain('Tego czatu już nie ma.');
    expect(by('small-chat-name'), 'no new chat').toBeNull();
    expect(refused).toEqual([]);
    await click('small-chat-start');
    expect(by('small-chat-choose')).not.toBeNull();
    expect(by('small-chat-name')!.textContent).toBe('Nowy czat');
  });
});
