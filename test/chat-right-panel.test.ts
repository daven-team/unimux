// @vitest-environment jsdom
// The one panel on the right (shell/RightPanel.tsx) beside a chat: its tabs, its focus, and what the tab Agent tells.
import { readFileSync } from 'node:fs';
import { act } from 'react';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { axeViolations, mount, press, type Mounted } from './helpers/dom';

vi.mock('../src/renderer/src/features', () => ({ featureOn: () => true, useFeature: () => true, featureFlags: () => ({}), useFeatureFlags: () => ({}), loadFeatures: async () => undefined }));
vi.mock('../src/renderer/src/terminals/TerminalManager', () => ({ terminals: new Proxy({}, { get: () => () => undefined }) }));

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const src = '../src/renderer/src/';
const load = (file: string) => import(/* @vite-ignore */ `${src}${file}`);
let h: any; let store: any; let ui: any; let right: any; let RightPanel: any; let ContextMenuHost: any; let noteThread: any;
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
  right = await load('shell/rightPanelStore');
  ({ noteThread } = await load('agent/threadIndex'));
  ({ RightPanel } = await load('shell/RightPanel'));
  ({ ContextMenuHost } = await load('ui/ContextMenu'));
}, 60000);

const nextFrame = () => act(async () => { await new Promise((done) => requestAnimationFrame(() => done(null))); });
// The focus of a closed panel moves in the next frame: not in the next test.
afterEach(async () => { await mounted?.unmount(); mounted = null; await nextFrame(); });

const get = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const run = (change: () => unknown) => act(async () => { await change(); });
const click = (id: string) => run(() => get(id)!.click());
const shown = () => { const { right: width, view } = right.frameNow(); return width > 0 ? view.tab : null; };
const draftOf = (agentRef: string) => ({ agentRef, projectId: 'p', model: null, permission: 'ask' });
/** The work with one field, a button that opens the panel, and the panel beside them. */
const frame = () => h('div', null, h('div', { 'data-under-panel': '' }, h('button', { 'data-testid': 'opener', onClick: () => right.openRight('files') })), h('button', { 'data-testid': 'titlebar-right-panel' }), h(RightPanel), h(ContextMenuHost));
async function open(tab: string): Promise<void> {
  store.useStore.setState((st: any) => ({ s: { ...st.s, libraryOpen: false, settings: { ...st.s.settings, language: 'pl', appMode: 'agent' } } }));
  store.setUi({ railView: null, pageRight: null });
  ui.useAgentUi.setState({ draft: draftOf('builtin:claude'), visibleThreadId: null });
  right.useRightPanel.setState({ isChatOpen: true, tab: null, chatTab: null, details: {}, available: 1400 });
  mounted = await mount(frame());
  await run(() => right.openRight(tab));
}

it('hides the Library from its menu, and says with which key it is back', async () => {
  await open('library');
  expect(store.getS().libraryOpen).toBe(true);
  await run(() => get('library-empty')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })));
  const hide = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((el) => el.textContent!.startsWith('Ukryj bibliotekę'))!;
  expect(hide.textContent).toBe('Ukryj bibliotekęCtrl+Shift+B');
  await run(() => hide.click());
  expect([store.getS().libraryOpen, shown(), get('chat-right-panel')]).toEqual([false, null, null]);
});

it('has the tabs of a chat as words, and the first opening shows the agent', async () => {
  await open('agent');
  expect([...document.querySelectorAll('[role="tab"]')].map((el) => el.textContent)).toEqual(['Agent', 'Pliki', 'Git', 'Biblioteka']);
  expect(get('chat-right-panel')!.getAttribute('aria-label')).toBe('Agent');
  await click('right-tab-library');
  expect([shown(), get('library-panel') !== null, get('chat-right-panel')!.getAttribute('aria-label')]).toEqual(['library', true, 'Biblioteka']);
  expect(await axeViolations(get('chat-right-panel')!)).toEqual([]);
  // The button of the title bar is back to the tab the chat showed last.
  await run(() => right.toggleRightPanel());
  expect(shown()).toBeNull();
  await run(() => right.toggleRightPanel());
  expect(shown()).toBe('library');
});

it('has only a name where there is one tab', async () => {
  await open('library');
  await run(() => right.setChatOpen(false));
  expect([document.querySelector('[role="tablist"]'), get('right-panel-title')!.textContent]).toEqual([null, 'Biblioteka']);
});

it('opens without the focus, and closed it gives the focus back to what opened it', async () => {
  await open('agent');
  await click('right-panel-close');
  get('opener')!.focus();
  await click('opener');
  expect(document.activeElement).toBe(get('opener'));
  get('right-tab-files')!.focus();
  await click('right-panel-close');
  await nextFrame();
  expect([get('chat-right-panel'), document.activeElement]).toEqual([null, get('opener')]);
});

it('takes the focus when it lies over the work, and Esc closes it there alone', async () => {
  await open('agent');
  get('right-tab-agent')!.focus();
  await press(get('right-tab-agent')!, 'Escape');
  expect(shown()).toBe('agent');
  await click('right-panel-close');
  await run(() => right.useRightPanel.setState({ available: 700 }));
  get('opener')!.focus();
  await run(() => right.openRight('agent'));
  expect([right.frameNow().over, document.activeElement]).toEqual([true, get('right-panel-close')]);
  await press(get('right-panel-close')!, 'Escape');
  await nextFrame();
  expect([shown(), document.activeElement]).toEqual([null, get('opener')]);
});

it('a head of the chat that keeps its buttons in a narrow view', () => {
  const css = ['agent/chatView.css', 'agent/chatHeader.css'].map((file) => readFileSync(`src/renderer/src/${file}`, 'utf8')).join('');
  expect(css).toMatch(/\n\.chat-head__agent \{ min-width: 0;[^}]*ellipsis/);
  // Full access keeps its words. The title goes first, then the effort, then the name of the agent.
  expect(css).toMatch(/\n\.chat-head \.chat-head__full \{ flex: none;/);
  expect(css).toMatch(/\n\.chat-head__title \{ flex: 0 1000 auto; min-width: 0;/);
  const at = (width: number) => css.slice(css.indexOf(`@container chat-view (max-width: ${width}px)`)).split('\n}')[0];
  expect(at(640)).toContain('.chat-head .model-pill__effort { display: none; }');
  expect(at(440)).toMatch(/\.chat-head__agent,[^{]*\{ position: absolute; clip-path/);
});

it('leads to the prompts of the gallery from an empty library, its menu and the list of prompts', async () => {
  store.useStore.setState((st: any) => ({ s: { ...st.s, notes: [], snippets: [] } }));
  await open('library');
  const follow = async (testId: string) => {
    await run(() => store.setUi({ railView: null }));
    await act(async () => { document.querySelector<HTMLElement>(`[data-testid="${testId}"]`)!.click(); });
    return store.getUi().railView;
  };
  expect(await follow('library-empty-gallery')).toBe('gallery');
  await act(async () => { store.update((s: any) => ({ ...s, snippets: [{ id: 's', name: 'Plan', text: 'x', autoSend: false }] })); });
  await follow('library-new');
  expect(await follow('library-new-gallery')).toBe('gallery');
  expect(document.querySelector('[data-testid="library-gallery"]')).toBeNull();
  await follow('library-filter-prompts');
  expect(await follow('library-gallery')).toBe('gallery');
});

it('names the branch and the folder of an agent that works in a worktree of its own', async () => {
  const thread = {
    id: 't', projectId: 'p', title: 'T', agentRef: 'builtin:claude', provider: 'claude', model: null, permission: 'ask', cwd: 'C:/p', status: 'idle',
    archived: false, createdAt: 1, updatedAt: 1, tokens: 0, unread: 0,
  };
  const rows = () => [...document.querySelectorAll('.agent-panel__chat dt')].map((el) => el.textContent! + el.nextElementSibling!.textContent);
  const show = async (id: string) => { await run(() => ui.useAgentUi.setState({ visibleThreadId: id, draft: null })); };
  noteThread({ ...thread, id: 'own', cwd: 'C:/p-wt-chat-1', worktree: { path: 'C:/p-wt-chat-1', branch: 'mc/chat-1' } });
  noteThread(thread);
  await open('agent');
  await show('own');
  await vi.waitFor(() => expect(rows()).toEqual(expect.arrayContaining(['Gałąźmc/chat-1', 'FolderC:/p-wt-chat-1'])));
  await show('t');
  expect(rows().join()).not.toMatch(/Gałąź|Folder/);
});
