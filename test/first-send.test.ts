// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { axeViolations, mount, type Mounted } from './helpers/dom';

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const src = '../src/renderer/src/';
let React: any; let store: any; let ui: any; let first: any; let ready: any; let contents: any; let directory: any; let Conversation: any; let NoAgent: any; let useNoAgent: any;
let mounted: Mounted;
let signedIn = true;
const start = vi.fn(); const folderToTrust = vi.fn(); const trustFolder = vi.fn(); const secretNames = vi.fn();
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
      platform: 'win32', on: () => () => undefined,
      chat: { start, folderToTrust, trustFolder, visible: () => undefined, list: async () => [], models: async () => ({ source: 'none', models: [] }) },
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
});

beforeEach(() => {
  signedIn = true;
  start.mockReset().mockResolvedValue({ ok: false, code: 'failed', message: 'x' });
  folderToTrust.mockReset().mockResolvedValue(null);
  trustFolder.mockReset().mockResolvedValue({ ok: true });
  secretNames.mockReset().mockResolvedValue([]);
  ready.noteProviderViews([view('claude'), view('codex')]);
  directory.setProviderViews([view('claude'), view('codex')]);
  contents.changeContent(KEY, { text: '', attachments: [], quotes: undefined, sending: undefined, starting: false, failure: undefined });
  store.setUi({ modal: null, install: null });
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
    const Chat = () => React.createElement(Conversation, { thread: null, draft: ui.useAgentUi((s: any) => s.draft) });
    mounted = await mount(React.createElement(Chat));
    await click(q('chat-send'));
    await settle();
  };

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

describe('no agent that can work', () => {
  const none = [view('claude', { status: 'notInstalled', version: undefined, agentReady: false, signedIn: null }), view('codex', { signedIn: false })];
  const Middle = () => { const { isNone, onPick } = useNoAgent(); return isNone ? React.createElement(NoAgent, { onPick }) : null; };
  beforeEach(async () => {
    ui.useAgentUi.setState({ visibleThreadId: null, draft: null });
    ready.noteProviderViews(none);
    mounted = await mount(React.createElement(Middle));
  });

  it('asks which one, with one button for each', async () => {
    expect(q('no-agent-ready').querySelector('h2')!.textContent).toBe('Which agent do you want to use?');
    expect([...q('no-agent-ready').querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Install', 'Sign in', 'Open']);
    expect(await axeViolations(q('no-agent-ready'))).toEqual([]);
    await click(q('no-agent-claude'));
    expect(store.getUi().install).toMatchObject({ cli: 'claude', then: { provider: 'claude' } });
    await click(q('no-agent-other'));
    expect(store.getUi().settingsSection).toMatchObject({ section: 'providers' });
  });

  it('opens the empty chat of the agent once its windows are closed', async () => {
    await click(q('no-agent-codex'));
    expect(store.getUi().modal).toMatchObject({ kind: 'auth', provider: 'codex' });
    await act(async () => ready.noteProviderViews([none[0], view('codex')]));
    expect(ui.useAgentUi.getState().draft).toBeNull();
    await setUi({ modal: null });
    expect(ui.useAgentUi.getState().draft).toMatchObject({ agentRef: 'builtin:codex', projectId: 'p' });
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
