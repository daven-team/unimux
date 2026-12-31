// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { axeViolations, mount, press, type Mounted } from './helpers/dom';

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const src = '../src/renderer/src/';
let React: any; let store: any; let ui: any; let first: any; let ready: any; let contents: any; let directory: any; let Conversation: any; let NoAgent: any; let useNoAgent: any;
let mounted: Mounted;
let signedIn = true;
const listeners: Record<string, ((change: any) => void)[]> = {};
const emit = (channel: string, change: object) => act(async () => { for (const cb of listeners[channel] ?? []) cb(change); });
const start = vi.fn(); const sendTo = vi.fn(); const folderToTrust = vi.fn(); const trustFolder = vi.fn(); const secretNames = vi.fn(); const retryMcp = vi.fn();
const KEY = 'draft:builtin:claude:p';
const folder = { path: 'C:\\p', files: ['.mcp.json'] };

const NAMES: Record<string, string> = { claude: 'Claude', codex: 'Codex' };
const view = (id: string, o: object = {}) => ({ id, displayName: NAMES[id], status: 'installed', version: '9.0.0', enabled: true, agentReady: true, signedIn: true, installMethods: [], runningSessions: 0, ...o });
const q = (testId: string) => document.querySelector(`[data-testid="${testId}"]`) as HTMLElement;
const click = (el: Element) => act(async () => { (el as HTMLElement).click(); });
const settle = (ms = 5) => act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });
const setUi = (part: object) => act(async () => store.setUi(part));
/** The card ignores what comes with it: the second click of a double click. */
const answer = async (testId: string) => { await settle(600); await click(q(testId)); await settle(); };
const field = () => q('chat-composer') as HTMLTextAreaElement;
const texts = () => start.mock.calls.map(([request]) => request.initialMessage.text);

beforeAll(async () => {
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  Object.assign(window, {
    mc: {
      platform: 'win32', retryMcp, on: (channel: string, cb: (change: any) => void) => { (listeners[channel] ??= []).push(cb); return () => undefined; },
      chat: { start, send: sendTo, folderToTrust, trustFolder, visible: () => undefined, list: async () => [], models: async () => ({ source: 'none', models: [] }) },
      providers: { secretNames, list: async () => [view('claude', { signedIn })] },
      catalog: { list: async () => [] },
      applyStateEdit: () => new Promise(() => undefined),
    },
  });
  React = await import('react');
  const load = (path: string) => import(/* @vite-ignore */ src + path);
  store = await load('store');
  ui = await load('agent/agentUi');
  first = await load('agent/firstSend');
  ready = await load('agent/providerReady');
  contents = await load('agent/composerContent');
  directory = await load('agent/agentDirectory');
  ({ ChatConversation: Conversation } = await load('agent/ChatConversation'));
  ({ NoAgentReady: NoAgent, useNoAgent } = await load('agent/NoAgentReady'));
  await import(/* @vite-ignore */ `${src}agent/mainHost`);
});

beforeEach(() => {
  signedIn = true;
  start.mockReset().mockResolvedValue({ ok: false, code: 'failed', message: 'x' });
  sendTo.mockReset().mockResolvedValue({ ok: true });
  folderToTrust.mockReset().mockResolvedValue(null);
  trustFolder.mockReset().mockResolvedValue({ ok: true });
  secretNames.mockReset().mockResolvedValue([]);
  retryMcp.mockReset().mockResolvedValue({ running: true });
  store.setUi({ mcpInfo: { running: true } });
  ready.noteProviderViews([view('claude'), view('codex')]);
  directory.setProviderViews([view('claude'), view('codex')]);
  contents.changeContent(KEY, { text: '', attachments: [], quotes: undefined, sending: undefined, starting: false, failure: undefined });
  store.setUi({ modal: null, install: null, settingsActive: false });
  store.update((s: any) => ({
    ...s, settings: { ...s.settings, language: 'en', appMode: 'agent', agentModeNoticeSeen: undefined, agentMode: undefined },
    projects: [{ ...s.projects[0], id: 'p', name: 'P', path: 'C:\\p', tabs: [], activeTabId: null, archive: [] }], activeProjectId: 'p',
  }));
});
afterEach(() => mounted?.unmount());

it('knows what comes before a message, always in one order', () => {
  const at = (o: object) => first.firstSendSteps({ signedIn: true, folder: null, isNoticeDue: false, ...o });
  expect(at({})).toEqual([]);
  expect(at({ signedIn: null })).toEqual([]);
  expect(at({ isNoticeDue: true, folder, signedIn: false })).toEqual(['signIn', 'folder', 'notice']);
  expect(at({ isNoticeDue: true })).toEqual(['notice']);
});

describe('the first message', () => {
  const send = async (text = 'Look around') => {
    ui.openDraft('builtin:claude', 'p');
    contents.changeContent(KEY, { text });
    const Chat = () => React.createElement(Conversation, { thread: null, draft: ui.useAgentUi((s: any) => s.draft), onFirstSend: ui.startFromDraft });
    mounted = await mount(React.createElement(Chat));
    await click(q('chat-send'));
    await settle();
  };

  it('starts the server of unimux again first when it is down, since a chat begun without it could never ask', async () => {
    await act(async () => { store.update((s: any) => ({ ...s, settings: { ...s.settings, agentModeNoticeSeen: true } })); store.setUi({ mcpInfo: { running: false, error: 'EADDRINUSE' } }); });
    let answered: (info: object) => void = () => undefined;
    retryMcp.mockReturnValueOnce(new Promise((resolve) => { answered = resolve; }));
    await send();
    expect([retryMcp.mock.calls.length, start.mock.calls.length]).toEqual([1, 0]);
    await act(async () => { answered({ running: true }); });
    await settle();
    expect([texts(), store.getUi().mcpInfo]).toEqual([['Look around'], { running: true }]);
  });

  it('goes out also when the server cannot be started, and asks for no start while it runs or begins', async () => {
    await act(async () => { store.update((s: any) => ({ ...s, settings: { ...s.settings, agentModeNoticeSeen: true } })); store.setUi({ mcpInfo: { running: false } }); });
    retryMcp.mockRejectedValueOnce(new Error('no'));
    await send();
    expect([retryMcp.mock.calls.length, texts()]).toEqual([1, ['Look around']]);
    for (const mcpInfo of [{ running: true }, { running: false, starting: true }]) {
      store.setUi({ mcpInfo });
      await first.withFirstSteps({ key: KEY, provider: 'claude', place: { threadId: 't' } }, sendTo);
    }
    expect([retryMcp.mock.calls.length, sendTo.mock.calls.length]).toEqual([1, 2]);
  });

  it('that the small chat sent asks here what comes first and goes out by itself, once', async () => {
    ui.openDraft('builtin:claude', 'p');
    contents.changeContent(KEY, { text: 'From the desktop', goes: true });
    const Chat = () => React.createElement(Conversation, { thread: null, draft: ui.useAgentUi((s: any) => s.draft), onFirstSend: ui.startFromDraft });
    mounted = await mount(React.createElement(Chat));
    await settle();
    expect(contents.contentOf(KEY).goes).toBeUndefined();
    expect(start).not.toHaveBeenCalled();
    await answer('first-send-ok');
    expect(texts()).toEqual(['From the desktop']);
  });

  it('stands in the chat while one card asks about the folder and the account, and goes out by itself, once', async () => {
    folderToTrust.mockResolvedValue(folder);
    await send();
    // The second click of a double click was not meant for it.
    await click(q('first-send-ok'));
    expect(q('first-send-card')).not.toBeNull();
    expect(folderToTrust).toHaveBeenCalledWith({ projectId: 'p', provider: 'claude' });
    expect([q('chat-first-message').textContent, field().value, q('chat-welcome')]).toEqual(['Look around', '', null]);
    expect(q('first-send-card').textContent).toContain('Before Claude starts');
    expect(q('folder-trust-path').textContent).toBe('C:\\p');
    expect(q('folder-trust-files').textContent).toBe('.mcp.json');
    expect(q('first-send-notice').textContent).toBe('unimux uses your Claude account. Anthropic’s terms are not clear about this.');
    expect([q('first-send-later').textContent, q('first-send-ok').textContent]).toEqual(['Not now', 'I trust this folder']);
    expect(await axeViolations(q('first-send-card'))).toEqual([]);
    // Who does not see the card hears all of it with its name, once.
    const card = q('first-send-card');
    expect([document.activeElement, card.querySelector('[role="alert"]')]).toEqual([card, null]);
    const told = document.getElementById(card.getAttribute('aria-describedby')!)!.textContent;
    for (const part of ['C:\\p', '.mcp.json', 'Agents will be able to run programs', 'unimux uses your Claude account.']) expect(told).toContain(part);
    expect(start).not.toHaveBeenCalled();
    await answer('first-send-ok');
    expect(trustFolder.mock.calls).toEqual([['C:\\p']]);
    expect([texts(), store.getS().settings.agentModeNoticeSeen, q('first-send-card')]).toEqual([['Look around'], true, null]);
  });

  it('comes back into the field when the user says not now, and nothing was started or trusted', async () => {
    folderToTrust.mockResolvedValue(folder);
    await send();
    await answer('first-send-later');
    expect([field().value, field().readOnly, q('chat-failure'), q('chat-first-message')]).toEqual(['Look around', false, null, null]);
    expect([start.mock.calls, trustFolder.mock.calls, store.getS().settings.agentModeNoticeSeen]).toEqual([[], [], undefined]);
  });

  it('gives the keyboard back to the field after each answer', async () => {
    folderToTrust.mockResolvedValue(folder);
    await send();
    q('first-send-later').focus();
    await answer('first-send-later');
    await settle(30);
    expect([document.activeElement, field().selectionStart]).toEqual([field(), 'Look around'.length]);
    await click(q('chat-send'));
    await settle(600);
    await press(q('first-send-card'), 'Escape');
    await settle(30);
    expect([document.activeElement, field().value]).toEqual([field(), 'Look around']);
    // The start takes its time.
    let isStarted = (_: object) => {};
    start.mockReturnValue(new Promise((resolve) => { isStarted = resolve; }));
    await click(q('chat-send'));
    await settle();
    q('first-send-ok').focus();
    await answer('first-send-ok');
    await settle(30);
    expect([start.mock.calls.length, document.activeElement]).toEqual([1, field()]);
    await act(async () => isStarted({ ok: false, code: 'failed', message: 'x' }));
  });

  it('shows the sentence alone in a folder that is trusted, and never twice', async () => {
    await send();
    expect([q('folder-trust-path'), q('first-send-later'), q('first-send-ok').textContent]).toEqual([null, null, 'Got it']);
    await answer('first-send-ok');
    expect(texts()).toEqual(['Look around']);
    await click(q('chat-send'));
    await settle();
    expect([texts().length, q('first-send-card')]).toEqual([2, null]);
  });

  it('asks about the folder alone when the app refuses the start, and only once for one folder', async () => {
    store.update((s: any) => ({ ...s, settings: { ...s.settings, agentModeNoticeSeen: true } }));
    start.mockResolvedValue({ ok: false, code: 'folderUntrusted', message: 'x', folder });
    await send();
    expect([start.mock.calls.length, q('first-send-notice')]).toEqual([1, null]);
    await answer('first-send-ok');
    expect([start.mock.calls.length, q('first-send-card')]).toEqual([2, null]);
    expect(field().value).toBe('Look around');
  });

  it('says nothing about the account when a key of the user pays', async () => {
    secretNames.mockResolvedValue(['ANTHROPIC_API_KEY']);
    await send();
    expect([texts(), store.getS().settings.agentModeNoticeSeen]).toEqual([['Look around'], undefined]);
  });

  it('opens the sign-in first, and takes one click more at most until it is out', async () => {
    signedIn = false;
    ready.noteProviderViews([view('claude', { signedIn: false }), view('codex')]);
    folderToTrust.mockResolvedValue(folder);
    await send();
    expect(store.getUi().modal).toMatchObject({ kind: 'auth', provider: 'claude' });
    expect([start.mock.calls.length, q('first-send-card'), q('chat-first-message').textContent]).toEqual([0, null, 'Look around']);
    signedIn = true;
    await setUi({ modal: null });
    await settle(20);
    await answer('first-send-ok');
    expect(texts()).toEqual(['Look around']);
  });

  it('believes a sign-in that went well before the list knows of it', async () => {
    store.update((s: any) => ({ ...s, settings: { ...s.settings, agentModeNoticeSeen: true } }));
    signedIn = false;
    ready.noteProviderViews([view('claude', { signedIn: false })]);
    await send();
    await emit('auth:state', { sessionId: 's', status: 'success' });
    // The window closes by itself; the limits of the account were not read again yet.
    await setUi({ modal: null });
    await settle(20);
    expect([texts(), q('chat-sign-in-line')]).toEqual([['Look around'], null]);
    await click(q('chat-send'));
    await settle();
    expect([texts().length, store.getUi().modal]).toEqual([2, null]);
  });

  it('gives the message back when the user closes the sign-in', async () => {
    signedIn = false;
    ready.noteProviderViews([view('claude', { signedIn: false })]);
    await send();
    await setUi({ modal: null });
    await settle(20);
    expect([field().value, q('chat-failure'), start.mock.calls.length]).toEqual(['Look around', null, 0]);
    // Before anything is written the chat says so too.
    await act(async () => contents.changeContent(KEY, { text: '' }));
    expect(q('chat-sign-in-line').textContent).toContain('Sign in to Claude Code to start.');
    await click(q('chat-welcome-sign-in'));
    expect(store.getUi().modal).toMatchObject({ kind: 'auth', provider: 'claude' });
  });
});

describe('a second message while the first one waits', () => {
  const thread = (id: string) => ({ id, agentRef: 'builtin:claude', projectId: 'p', cwd: 'C:/p', title: 'T', titleSource: 'auto', provider: 'claude', model: null, permission: 'ask', status: 'idle', createdAt: 1, updatedAt: 1, archived: false, unread: 0, needsYou: false });
  const sent = () => sendTo.mock.calls.map(([, input]) => input.text);
  let count = 0;
  let id = '';
  const type = (text: string) => act(async () => contents.changeContent(id, { text }));
  beforeEach(async () => {
    id = `t${++count}`;
    const { noteThread } = await import(/* @vite-ignore */ `${src}agent/threadIndex`);
    noteThread(thread(id));
    mounted = await mount(React.createElement(Conversation, { thread: thread(id), draft: null }));
  });

  it('cannot be sent before the first one was looked at', async () => {
    let names = (_: string[]) => {};
    secretNames.mockReturnValue(new Promise((resolve) => { names = resolve; }));
    await type('FIRST');
    await click(q('chat-send'));
    expect(field().readOnly).toBe(true);
    await type('SECOND');
    await click(q('chat-send'));
    await act(async () => names([]));
    await answer('first-send-ok');
    expect([sent(), field().value, field().readOnly]).toEqual([['FIRST'], 'SECOND', false]);
    await click(q('chat-send'));
    await settle();
    expect(sent()).toEqual(['FIRST', 'SECOND']);
  });

  it('comes into the field when it is a prompt of the Library', async () => {
    const { getLibraryChatTarget } = await import(/* @vite-ignore */ `${src}library/chatTarget`);
    await type('FIRST');
    await click(q('chat-send'));
    await settle();
    await act(async () => getLibraryChatTarget().insert('SECOND', { send: true }));
    await answer('first-send-ok');
    expect([sent(), field().value]).toEqual([['FIRST'], 'SECOND']);
  });

  it('waits for the same answer when both were refused for the folder', async () => {
    store.update((s: any) => ({ ...s, settings: { ...s.settings, agentModeNoticeSeen: true } }));
    const call = (name: string) => vi.fn().mockResolvedValueOnce({ ok: false, code: 'folderUntrusted', folder }).mockResolvedValue({ ok: true, name });
    const calls = [call('a'), call('b')];
    const both = Promise.all(calls.map((one) => first.withFirstSteps({ key: id, provider: 'claude', place: { threadId: id } }, one)));
    await settle();
    await answer('first-send-ok');
    expect(await both).toEqual([{ ok: true, name: 'a' }, { ok: true, name: 'b' }]);
  });
});

describe('an example', () => {
  it('sends only while nothing is written, and says so', async () => {
    store.update((s: any) => ({ ...s, settings: { ...s.settings, agentModeNoticeSeen: true } }));
    ui.openDraft('builtin:claude', 'p');
    mounted = await mount(React.createElement(Conversation, { thread: null, draft: ui.useAgentUi.getState().draft, onFirstSend: ui.startFromDraft }));
    const row = () => { const el = q('chat-starter-0'); return [el.querySelector('.ui-choice__icon')!.getAttribute('data-icon'), document.getElementById(el.getAttribute('aria-describedby')!)!.textContent]; };
    expect(row()).toEqual(['send', 'A click sends it. Shift+Enter puts it into the message.']);
    await act(async () => contents.changeContent(KEY, { text: 'begun' }));
    expect(row()).toEqual(['edit', 'Puts it into the message.']);
    await click(q('chat-starter-0'));
    expect([field().value, start.mock.calls]).toEqual(['begun\n\nCheck my changes and point out mistakes', []]);
  });
});

describe('no agent that can work', () => {
  const none = [view('claude', { status: 'notInstalled', version: undefined, agentReady: false, signedIn: null, enabled: false }), view('codex', { signedIn: false })];
  const Middle = () => { const { isNone, onPick } = useNoAgent(); return isNone ? React.createElement(NoAgent, { onPick }) : null; };
  beforeEach(async () => {
    ui.useAgentUi.setState({ visibleThreadId: null, draft: null });
    ready.noteProviderViews(none);
    mounted = await mount(React.createElement(Middle));
  });

  it('asks which one, with one button for each', async () => {
    expect(q('no-agent-ready').querySelector('h2')!.textContent).toBe('Choose what your agents run on');
    expect([...q('no-agent-ready').querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Install', 'Sign in', 'Open']);
    const nameOf = (el: Element) => el.getAttribute('aria-labelledby')!.split(' ').map((part) => document.getElementById(part)!.textContent).join(' ');
    expect([...q('no-agent-ready').querySelectorAll('button')].map(nameOf)).toEqual(['Install Claude Code', 'Sign in Codex', 'Open Others']);
    expect(await axeViolations(q('no-agent-ready'))).toEqual([]);
    await click(q('no-agent-claude'));
    expect(store.getUi().install).toMatchObject({ cli: 'claude', then: { provider: 'claude' } });
    await click(q('no-agent-other'));
    expect(store.getUi().settingsSection).toMatchObject({ section: 'providers' });
  });

  it('gives whoever stood in an empty chat one that can answer, once its windows are closed; nobody else gets a chat', async () => {
    await click(q('no-agent-codex'));
    await setUi({ modal: null });
    await act(async () => ready.noteProviderViews([none[0], view('codex')]));
    expect([q('no-agent-ready'), ui.useAgentUi.getState().draft]).toEqual([null, null]);
    await act(async () => { ready.noteProviderViews(none); ui.openDraft('builtin:claude', 'p'); });
    await click(q('no-agent-codex'));
    expect(store.getUi().modal).toMatchObject({ kind: 'auth', provider: 'codex' });
    await act(async () => ready.noteProviderViews([none[0], view('codex')]));
    expect(ui.useAgentUi.getState().draft).toMatchObject({ agentRef: 'builtin:claude' });
    await setUi({ modal: null });
    expect(ui.useAgentUi.getState().draft).toMatchObject({ agentRef: 'builtin:codex', projectId: 'p' });
  });

  it('brings nobody back who left the window, or went on to something else', async () => {
    const isLater = () => act(async () => ready.noteProviderViews([none[0], view('codex')]));
    const pick = async () => {
      await act(async () => ready.noteProviderViews(none));
      await click(q('no-agent-codex'));
      await setUi({ modal: null });
    };
    await pick();
    await act(async () => store.setUi({ settingsActive: true }));
    await isLater();
    expect([ui.useAgentUi.getState().draft, store.getUi().settingsActive]).toEqual([null, true]);
    await setUi({ settingsActive: false });
    expect(ui.useAgentUi.getState().draft).toBeNull();

    // The page of a new agent is something else too.
    await pick();
    await act(async () => ui.useAgentUi.setState({ newAgentIn: 'p' }));
    await isLater();
    expect([ui.useAgentUi.getState().draft, ui.useAgentUi.getState().newAgentIn]).toEqual([null, 'p']);
    await act(async () => ui.useAgentUi.setState({ newAgentIn: null }));

    vi.useFakeTimers();
    try {
      await pick();
      await act(async () => vi.advanceTimersByTime(11_000));
      await isLater();
      expect(ui.useAgentUi.getState().draft).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('stays away while a provider of the user can chat, or the one of the open chat can', async () => {
    const own = (mode: string) => store.update((s: any) => ({ ...s, settings: { ...s.settings, customProviders: [{ id: 'custom-mine', name: 'Mine', command: 'mine', args: [], env: [], mode }] } }));
    const isShown = async (...views: object[]) => { await act(async () => ready.noteProviderViews([...none, ...views])); return q('no-agent-ready') !== null; };
    await act(async () => own('acp'));
    expect(await isShown(view('custom-mine'))).toBe(false);
    // A command that is only for the terminal has no chat.
    await act(async () => own('cli'));
    expect(await isShown(view('custom-mine', { version: undefined, agentReady: false }))).toBe(true);
    await act(async () => ui.useAgentUi.setState({ draft: { agentRef: 'builtin:gemini', projectId: 'p', model: null, permission: null } }));
    expect(await isShown(view('gemini', { enabled: false }))).toBe(false);
  });

  it('says nothing while one is still looked for, one can work, or something is written', async () => {
    const isShown = async (...views: object[]) => { await act(async () => ready.noteProviderViews(views)); return q('no-agent-ready') !== null; };
    expect(await isShown(none[0], view('codex', { status: 'connecting', version: undefined }))).toBe(false);
    expect(await isShown(none[0], view('codex'))).toBe(false);
    expect(await isShown(...none)).toBe(true);
    await act(async () => { ui.openDraft('builtin:claude', 'p'); });
    expect(q('no-agent-ready')).not.toBeNull();
    await act(async () => contents.changeContent(KEY, { text: 'begun' }));
    expect(q('no-agent-ready')).toBeNull();
  });
});
