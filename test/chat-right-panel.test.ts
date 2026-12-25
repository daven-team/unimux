// @vitest-environment jsdom
// The panel beside a chat (agent/RightPanel.tsx): "Hide the library" of its Library tab closes this panel, not the column.
// In a narrow view the panel lies over the chat (shell/rightPanel.css), so it has a close button of its own.
import { readFileSync } from 'node:fs';
import { act } from 'react';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { mount, type Mounted } from './helpers/dom';

vi.mock('../src/renderer/src/features', () => ({ featureOn: () => true, useFeature: () => true, featureFlags: () => ({}), useFeatureFlags: () => ({}), loadFeatures: async () => undefined }));
vi.mock('../src/renderer/src/terminals/TerminalManager', () => ({ terminals: new Proxy({}, { get: () => () => undefined }) }));

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const src = '../src/renderer/src/';
const load = (file: string) => import(/* @vite-ignore */ `${src}${file}`);
let h: any; let store: any; let ui: any; let RightPanel: any; let ContextMenuHost: any; let field: any;
let mounted: Mounted | null = null;

beforeAll(async () => {
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const answers: Record<string, unknown> = {
    platform: 'win32', on: () => () => undefined, loadSnapshot: () => new Promise(() => undefined), applyStateEdit: () => new Promise(() => undefined),
  };
  vi.stubGlobal('mc', new Proxy(answers, { get: (t, key) => (key in t ? t[key as string] : async () => undefined) }));
  h = (await import('react')).createElement;
  store = await load('store');
  ui = await load('agent/agentUi');
  field = await load('agent/composerField');
  ({ RightPanel } = await load('agent/RightPanel'));
  ({ ContextMenuHost } = await load('ui/ContextMenu'));
}, 60000);

const nextFrame = () => act(async () => { await new Promise((done) => requestAnimationFrame(() => done(null))); });
// The focus of a closed panel moves in the next frame: not in the next test.
afterEach(async () => { await mounted?.unmount(); mounted = null; document.head.querySelector('style[data-narrow]')?.remove(); await nextFrame(); });

it('hides the Library of the side panel and leaves its column closed', async () => {
  store.useStore.setState((st: any) => ({ s: { ...st.s, libraryOpen: false, notesOpen: false, settings: { ...st.s.settings, language: 'pl' } } }));
  ui.useAgentUi.setState({ rightPanel: 'library' });
  mounted = await mount(h('div', null, h(RightPanel, { thread: null, draft: null }), h(ContextMenuHost)));
  const empty = document.querySelector('[data-testid="library-empty"]')!;
  await act(async () => { empty.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })); });
  const hide = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((el) => el.textContent!.startsWith('Ukryj bibliotekę'))!;
  // The key of the Library opens the column from here, so the item does not show it.
  expect(hide.textContent).toBe('Ukryj bibliotekę');
  await act(async () => { hide.click(); });
  expect(store.getS().libraryOpen).toBe(false);
  expect(ui.useAgentUi.getState().rightPanel).toBeNull();
  expect(document.querySelector('[data-testid="chat-right-panel"]')).toBeNull();
});

const get = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
/** jsdom has no container queries: this is what the narrow rule of rightPanel.css does. */
function narrow(): void {
  const style = document.head.appendChild(document.createElement('style'));
  style.dataset.narrow = '';
  style.textContent = '.covered { visibility: hidden; }';
}
const draftOf = (agentRef: string) => ({ agentRef, projectId: 'p', model: null, permission: 'ask' });
/** The chat (its switch and its text field) with the panel after it, as in AgentMain. */
const chatWith = (draft: object, isOpen = true) => h('div', null,
  h('section', { className: isOpen ? 'covered' : '' }, h('button', { 'data-testid': 'chat-panel-toggle' }), h('textarea', { ref: field.setComposerField })),
  h(RightPanel, { thread: null, draft }));

for (const libraryOpen of [false, true]) {
  it(`has a close button that gives the focus back to the switch, ${libraryOpen ? 'with' : 'without'} the Library column`, async () => {
    store.useStore.setState((st: any) => ({ s: { ...st.s, libraryOpen } }));
    ui.useAgentUi.setState({ rightPanel: 'details' });
    mounted = await mount(chatWith(draftOf('builtin:claude')));
    // Beside the chat it leaves the focus alone.
    expect(document.activeElement).toBe(document.body);
    await act(async () => { get('chat-panel-close')!.click(); });
    await nextFrame();
    expect(ui.useAgentUi.getState().rightPanel).toBeNull();
    expect(get('chat-right-panel')).toBeNull();
    expect(document.activeElement).toBe(get('chat-panel-toggle'));
  });
}

it('takes the focus when it opens over the chat', async () => {
  narrow();
  store.useStore.setState((st: any) => ({ s: { ...st.s, libraryOpen: false } }));
  ui.useAgentUi.setState({ rightPanel: null });
  mounted = await mount(chatWith(draftOf('builtin:claude'), false));
  get('chat-panel-toggle')!.focus();
  await mounted.rerender(chatWith(draftOf('builtin:claude')));
  await act(async () => { ui.useAgentUi.setState({ rightPanel: 'details' }); });
  expect(document.activeElement).toBe(get('chat-panel-close'));
});

it('has rules for a narrow view: the panel over the whole chat, a head that keeps its buttons', () => {
  const css = ['agent/chatView.css', 'agent/chatHeader.css', 'shell/rightPanel.css'].map((file) => readFileSync(`src/renderer/src/${file}`, 'utf8')).join('');
  const block = (query: string) => css.slice(css.indexOf(`@container ${query}`)).split('\n}')[0];
  const covering = block('agent-main (max-width: 680px)');
  expect(covering).toContain('.chat-view:has(+ .agent-side) { visibility: hidden; }');
  expect(covering).toContain('.chat-view + .agent-side { position: absolute; inset: 0;');
  expect(css).toMatch(/\n\.agent-main \{ position: relative;[^}]*container: agent-main/);
  expect(css).toMatch(/\n\.chat-head__agent \{ min-width: 0;[^}]*ellipsis/);
  expect(css).toMatch(/\n\.chat-head \.chat-head__permission \{ flex: none;/);
  expect(css.match(/chat-head__permission \{[^}]*(?:flex-shrink|flex: 0 1)/)).toBeNull();
  const narrow = block('chat-view (max-width: 560px)');
  expect(narrow).toContain('.chat-head > .ui-chip { display: none; }');
  expect(narrow).toContain('.chat-head .chat-head__cost { display: none; }');
});

it('leads to the prompts of the gallery from an empty library, its menu and the list of prompts', async () => {
  store.useStore.setState((st: any) => ({ s: { ...st.s, notes: [], snippets: [], settings: { ...st.s.settings, language: 'pl' } } }));
  ui.useAgentUi.setState({ rightPanel: 'library' });
  mounted = await mount(h('div', null, h(RightPanel, { thread: null, draft: null }), h(ContextMenuHost)));
  const follow = async (testId: string) => {
    store.setUi({ railView: null });
    await act(async () => { document.querySelector<HTMLElement>(`[data-testid="${testId}"]`)!.click(); });
    return store.getUi().railView;
  };
  expect(await follow('library-empty-gallery')).toBe('gallery');
  await follow('library-new');
  expect(await follow('library-new-gallery')).toBe('gallery');
  await act(async () => { store.update((s: any) => ({ ...s, snippets: [{ id: 's', name: 'Plan', text: 'x', autoSend: false }] })); });
  expect(document.querySelector('[data-testid="library-gallery"]')).toBeNull();
  await follow('library-filter-prompts');
  expect(await follow('library-gallery')).toBe('gallery');
});

it('names the branch and the folder of an agent that works in a worktree of its own', async () => {
  const thread = {
    id: 't', projectId: 'p', title: 'T', agentRef: 'builtin:claude', provider: 'claude', model: null, permission: 'ask', cwd: 'C:/p', status: 'idle',
    archived: false, createdAt: 1, updatedAt: 1, tokens: 0, unread: 0,
  };
  const rows = () => [...document.querySelectorAll('.chat-details > div')].map((el) => el.textContent);
  ui.useAgentUi.setState({ rightPanel: 'details' });
  mounted = await mount(h(RightPanel, { thread: { ...thread, cwd: 'C:/p-wt-chat-1', worktree: { path: 'C:/p-wt-chat-1', branch: 'mc/chat-1' } }, draft: null }));
  expect(rows()).toEqual(expect.arrayContaining(['Gałąźmc/chat-1', 'FolderC:/p-wt-chat-1']));
  await mounted.rerender(h(RightPanel, { thread, draft: null }));
  expect(rows().join()).not.toMatch(/Gałąź|Folder/);
});
