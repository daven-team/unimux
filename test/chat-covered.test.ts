// @vitest-environment jsdom
// The panel over the chat in a narrow view (rightPanel.css, ui/coveringPane.ts): it gives way to a chat that was opened, it never
// takes the field the user is typing in, and what it hides does not count as seen.
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount, typeInto, type Mounted } from './helpers/dom';

const first = vi.hoisted(() => vi.fn(async (..._args: any[]) => 'started'));
const pickFolder = vi.fn(async () => null);

vi.mock('../src/renderer/src/features', () => ({ featureOn: () => true, useFeature: () => true, featureFlags: () => ({}), useFeatureFlags: () => ({}), loadFeatures: async () => undefined }));
vi.mock('../src/renderer/src/terminals/TerminalManager', () => ({ terminals: new Proxy({}, { get: () => () => undefined }) }));
vi.mock('../src/renderer/src/providers/useProviders', () => ({ useProviders: () => ({ views: [], loading: true, failed: false }) }));
vi.mock('../src/renderer/src/catalog/agentFeed', () => ({ useCatalogFeed: () => undefined }));
vi.mock('../src/renderer/src/agent/chatPort', () => ({ takeChatPort: async () => ({}) }));
// The chat with its real composer; its head and messages are not what is tested here.
vi.mock('../src/renderer/src/agent/ChatView', async () => {
  const { createElement, useEffect } = await import('react');
  const { Composer } = await import(/* @vite-ignore */ `${src}agent/Composer`);
  const { focusComposer } = await import(/* @vite-ignore */ `${src}agent/focusComposer`);
  const ChatView = ({ thread, draft }: any) => {
    useEffect(focusComposer, [thread?.id, draft?.agentRef]);
    return createElement('section', { className: 'chat-view' },
      createElement('button', { 'data-testid': 'chat-panel-toggle' }),
      createElement(Composer, { threadId: thread?.id ?? null, draft, onFirstSend: first }));
  };
  return { ChatView };
});
vi.mock('../src/renderer/src/components/GitPanel', async () => {
  const { createElement } = await import('react');
  return { GitPanel: () => createElement('textarea', { 'data-testid': 'message' }) };
});

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const src = '../src/renderer/src/';
const load = (file: string) => import(/* @vite-ignore */ `${src}${file}`);
let h: any; let store: any; let ui: any; let AgentMain: any; let chatTarget: any; let openAgentDraft: any; let useContents: any;
let mounted: Mounted;
const seen = vi.fn(); const send = vi.fn(async (..._args: unknown[]) => ({ ok: true }));
const observers = new Set<(entries: object[]) => void>();

const thread = (id: string, projectId = 'p') => ({
  id, projectId, title: id, agentRef: 'builtin:claude', provider: 'claude', model: null, permission: 'ask', cwd: 'C:/p', status: 'idle',
  archived: false, createdAt: 1, updatedAt: 1, tokens: 0, unread: 0,
});

beforeAll(async () => {
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal('ResizeObserver', class {
    constructor(private readonly heard: (entries: object[]) => void) {}
    observe() { observers.add(this.heard); }
    unobserve() {}
    disconnect() { observers.delete(this.heard); }
  });
  const chat = { list: async () => [thread('a'), thread('b'), thread('other', 'q')], read: () => new Promise(() => undefined), visible: seen, send };
  const answers: Record<string, unknown> = {
    platform: 'win32', chat, pickFolder, on: () => () => undefined, loadSnapshot: () => new Promise(() => undefined), applyStateEdit: () => new Promise(() => undefined),
  };
  vi.stubGlobal('mc', new Proxy(answers, { get: (t, key) => (key in t ? t[key as string] : async () => undefined) }));
  h = (await import('react')).createElement;
  store = await load('store');
  ui = await load('agent/agentUi');
  chatTarget = await load('library/chatTarget');
  ({ useContents } = await load('agent/composerContent'));
  ({ openAgentDraft } = await load('agent/openThread'));
  ({ AgentMain } = await load('agent/AgentMain'));
}, 60000);

const nextFrame = () => act(async () => { await new Promise((done) => requestAnimationFrame(() => done(null))); });
const get = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const composer = () => get('chat-composer') as HTMLTextAreaElement;
const panel = () => ui.useAgentUi.getState().rightPanel;
const style = document.createElement('style');
/** jsdom has no container queries: this is what the narrow rule of rightPanel.css does. */
const narrow = (isNarrow: boolean) => { style.textContent = isNarrow ? '.chat-view:has(+ .agent-side) { visibility: hidden; }' : ''; };
const resize = (width: number) => act(async () => { for (const heard of [...observers]) heard([{ contentRect: { width } }]); });
const settings = (change: object) => store.useStore.setState((st: any) => ({ s: { ...st.s, settings: { ...st.s.settings, ...change } } }));
const run = (change: () => unknown) => act(async () => { await change(); });
const openPanel = (id = 'details') => run(() => ui.useAgentUi.setState({ rightPanel: id }));

beforeEach(async () => {
  document.head.append(style);
  narrow(true);
  store.useStore.setState((st: any) => ({
    s: {
      ...st.s, libraryOpen: false, activeProjectId: 'p',
      projects: ['p', 'q', 'empty'].map((id) => ({ id, name: id, path: `C:/${id}`, color: '#3b82f6', tabs: [], archive: [] })),
      settings: { ...st.s.settings, language: 'pl', appMode: 'agent', agentMode: { ...st.s.settings.agentMode, openThreads: [] } },
    },
  }));
  ui.useAgentUi.setState({ visibleThreadId: null, draft: null, rightPanel: null });
  mounted = await mount(h(AgentMain));
  await run(() => ui.openThread('a'));
  await nextFrame();
  seen.mockClear();
  send.mockClear();
  first.mockClear();
});
// The focus of a closed panel moves in the next frame: not in the next test.
afterEach(async () => { await mounted.unmount(); style.remove(); await nextFrame(); });

describe('a chat that is opened under the panel', () => {
  const isOnScreen = async () => {
    await nextFrame();
    expect(panel()).toBeNull();
    expect(get('chat-right-panel')).toBeNull();
    expect(document.activeElement).toBe(composer());
  };

  it.each([
    ['another thread', () => ui.openThread('b')],
    ['the thread that is shown already', () => ui.openThread('a')],
    ['a new thread', () => ui.openDraft('builtin:codex')],
    ['a text prepared for the shown thread', () => openAgentDraft({ threadId: 'a' }, 'Look at this')],
    ['the tab beside the closed one', () => { settings({ agentMode: { openThreads: ['a', 'b'] } }); ui.closeTab('a'); }],
  ])('closes it: %s', async (_name, open) => {
    await openPanel();
    expect(document.activeElement).toBe(get('chat-panel-close'));
    await run(open);
    await isOnScreen();
  });

  it('closes it after a time with no chat', async () => {
    await openPanel();
    await run(() => ui.closeTab('a'));
    expect(get('chat-right-panel')).toBeNull();
    await run(() => ui.openThread('b'));
    await isOnScreen();
  });

  it('closes it when the user comes back to a chat that changed behind another screen', async () => {
    settings({ agentMode: { openThreads: ['a', 'other'] } });
    await openPanel();
    // In the background no container query applies.
    await run(() => { narrow(false); settings({ appMode: 'cli' }); });
    await run(() => store.useStore.setState((st: any) => ({ s: { ...st.s, activeProjectId: 'q' } })));
    expect(ui.useAgentUi.getState().visibleThreadId).toBe('other');
    expect(panel()).toBe('details');
    await run(() => { narrow(true); settings({ appMode: 'agent' }); });
    expect(panel()).toBeNull();
  });

  it('keeps it when the user comes back to the same chat, and beside the chat', async () => {
    await openPanel();
    await run(() => { narrow(false); settings({ appMode: 'cli' }); });
    await run(() => { narrow(true); settings({ appMode: 'agent' }); });
    expect(panel()).toBe('details');
    narrow(false);
    await run(() => ui.openThread('b'));
    expect(panel()).toBe('details');
  });

  it('leaves the field the user is typing in, whatever the chat becomes', async () => {
    await openPanel('git');
    await vi.waitFor(() => expect(get('message')).not.toBeNull());
    const message = get('message')!;
    message.focus();
    // What a start that was refused does (`startFromDraft`), then a thread that opened late.
    await run(() => ui.useAgentUi.setState({ visibleThreadId: null, draft: { agentRef: 'builtin:claude', projectId: 'p', model: null, permission: 'ask' } }));
    await run(() => ui.openThread('b'));
    await nextFrame();
    expect(panel()).toBe('git');
    expect(document.activeElement).toBe(message);
  });

  it('keeps it when a draft becomes its own thread', async () => {
    await openPanel();
    await run(() => ui.useAgentUi.setState({ visibleThreadId: 'b' }));
    await nextFrame();
    expect(panel()).toBe('details');
  });
});

describe('a text sent from the Library to a covered chat', () => {
  it('shows the composer with it', async () => {
    await typeInto(composer(), 'Note: ');
    await openPanel();
    await run(() => chatTarget.getLibraryChatTarget().insert('hello', { send: false }));
    await nextFrame();
    expect(panel()).toBeNull();
    expect(composer().value).toContain('hello');
    expect(document.activeElement).toBe(composer());
    await typeInto(composer(), '');
  });

  it('shows the chat it was sent to, and leaves a panel beside the chat alone', async () => {
    await openPanel();
    await run(() => chatTarget.getLibraryChatTarget().insert('hello', { send: true }));
    expect(send).toHaveBeenCalledTimes(1);
    expect(panel()).toBeNull();
    narrow(false);
    await openPanel();
    await run(() => chatTarget.getLibraryChatTarget().insert('again', { send: true }));
    expect(panel()).toBe('details');
  });
});

describe('a prompt of the Library in Agent mode', () => {
  const card = async (snippet: object) => {
    store.useStore.setState((st: any) => ({ s: { ...st.s, notes: [], snippets: [{ id: 's', name: 's', text: 'Describe it', autoSend: false, ...snippet }] } }));
    const { LibraryPanel } = await load('library/LibraryPanel');
    const panelOfLibrary = await mount(h(LibraryPanel));
    await run(() => get('library-card-s')!.click());
    return panelOfLibrary;
  };
  afterEach(async () => { await run(() => useContents.setState({}, true)); });

  it('goes to the open chat, not to a cell', async () => {
    const library = await card({});
    expect(composer().value).toBe('Describe it');
    expect(store.getS().settings.appMode).toBe('agent');
    expect(send).not.toHaveBeenCalled();
    expect(get('library-card-s')!.title).toContain('do czatu');
    await library.unmount();
  });

  it('goes to a new chat, behind what was written there', async () => {
    await run(() => ui.openDraft('builtin:codex'));
    await typeInto(composer(), 'Hi. ');
    const library = await card({ autoSend: true });
    expect(composer().value).toBe('Hi. Describe it');
    await library.unmount();
  });

  it('starts a new chat when it is sent at once', async () => {
    await run(() => ui.openDraft('builtin:codex'));
    const library = await card({ autoSend: true });
    expect(first.mock.calls.map(([input]) => input)).toEqual([{ text: 'Describe it', attachments: [] }]);
    await library.unmount();
  });

  it('brings the chat back from under a page', async () => {
    await run(() => store.setUi({ railView: 'threads' }));
    const library = await card({});
    expect(store.getUi().railView).toBeNull();
    await library.unmount();
  });
});

describe('without a project', () => {
  it('leads to the first one', async () => {
    await run(() => store.useStore.setState((st: any) => ({ s: { ...st.s, projects: [], activeProjectId: null } })));
    const { AgentList } = await load('agent/AgentList');
    const list = await mount(h(AgentList));
    pickFolder.mockClear();
    await run(() => get('agent-add-project')!.click());
    await run(() => get('agent-list-add-project')!.click());
    expect(pickFolder).toHaveBeenCalledTimes(2);
    await list.unmount();
  });
});

describe('a covered chat', () => {
  it('does not count as seen until the panel is closed', async () => {
    expect(ui.isThreadInFront('a')).toBe(true);
    await openPanel();
    expect(ui.isThreadInFront('a')).toBe(false);
    expect(seen.mock.lastCall).toEqual([null]);
    await run(() => get('chat-panel-close')!.click());
    expect(ui.isThreadInFront('a')).toBe(true);
    expect(seen.mock.lastCall).toEqual(['a']);
  });

  it('is seen beside the panel, until the room for both is gone', async () => {
    narrow(false);
    await openPanel();
    composer().focus();
    expect(ui.isThreadInFront('a')).toBe(true);
    narrow(true);
    await resize(500);
    expect(ui.isThreadInFront('a')).toBe(false);
    expect(document.activeElement).toBe(get('chat-panel-close'));
    // Another screen in front: no width, and nothing changes.
    narrow(false);
    await resize(0);
    expect(ui.useAgentUi.getState().isChatCovered).toBe(true);
    await resize(900);
    expect(ui.isThreadInFront('a')).toBe(true);
  });
});

it('tells the Git panel in which worktree the agent of the shown chat works', async () => {
  const { useWorktreeInView } = await load('git/worktreeInView');
  const { noteThread } = await load('agent/threadIndex');
  const Shown = () => h('i', { 'data-testid': 'in-view' }, useWorktreeInView() ?? 'project');
  const view = await mount(h(Shown));
  await run(() => { noteThread({ ...thread('own'), worktree: { path: 'C:/p-wt-chat-1', branch: 'mc/chat-1' } }); ui.openThread('own'); });
  expect(get('in-view')!.textContent).toBe('C:/p-wt-chat-1');
  await run(() => ui.openThread('b'));
  expect(get('in-view')!.textContent).toBe('project');
  await view.unmount();
});
