// @vitest-environment jsdom
// The one panel on the right (shell/RightPanel.tsx) beside a chat: its tabs, its focus, and what the tab Agent tells.
import { readFileSync } from 'node:fs';
import { act } from 'react';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { axeViolations, mount, press, type Mounted } from './helpers/dom';

// The browser is not built yet (test/browser.test.ts has its tab).
vi.mock('../src/renderer/src/features', () => ({ featureOn: (id: string) => id !== 'agentBrowser', useFeature: () => true, featureFlags: () => ({}), useFeatureFlags: () => ({}), loadFeatures: async () => undefined }));
vi.mock('../src/renderer/src/terminals/TerminalManager', () => ({ terminals: new Proxy({}, { get: () => () => undefined }) }));

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const src = '../src/renderer/src/';
const load = (file: string) => import(/* @vite-ignore */ `${src}${file}`);
let h: any; let store: any; let ui: any; let right: any; let RightPanel: any; let ToolStrip: any; let ContextMenuHost: any; let noteThread: any;
let mounted: Mounted | null = null;

beforeAll(async () => {
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const answers: Record<string, unknown> = {
    platform: 'win32', on: () => () => undefined, loadSnapshot: () => new Promise(() => undefined), applyStateEdit: () => new Promise(() => undefined),
    ledger: { costs: async () => ({}), report: async () => ({ totals: { tokens: 0 } }) }, routines: { list: async () => [] },
  };
  vi.stubGlobal('mc', new Proxy(answers, { get: (t, key) => (key in t ? t[key as string] : async () => undefined) }));
  h = (await import('react')).createElement;
  store = await load('store');
  ui = await load('agent/agentUi');
  right = await load('shell/rightPanelStore');
  ({ noteThread } = await load('agent/threadIndex'));
  ({ RightPanel } = await load('shell/RightPanel'));
  ({ ToolStrip } = await load('shell/ToolStrip'));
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
const frame = () => h('div', null, h('div', { 'data-under-panel': '' }, h('button', { 'data-testid': 'opener', onClick: () => right.openRight('files') })), h('button', { 'data-testid': 'titlebar-right-panel' }), h(RightPanel), h(ToolStrip), h(ContextMenuHost));
async function open(tab: string): Promise<void> {
  store.useStore.setState((st: any) => ({ s: { ...st.s, libraryOpen: false, activeProjectId: 'p', projects: [{ id: 'p', name: 'p', path: 'C:/p', color: '#888', tabs: [], activeTabId: null, archive: [] }], settings: { ...st.s.settings, language: 'pl', appMode: 'agent' } } }));
  store.setUi({ railView: null, pageRight: null });
  ui.useAgentUi.setState({ draft: draftOf('builtin:claude'), visibleThreadId: null });
  right.useRightPanel.setState({ isChatOpen: true, tab: null, lastTab: null, details: {}, available: 1400 });
  mounted = await mount(frame());
  await run(() => right.openRight(tab));
}

it('is called after the group while its conversation is in front, at every place that says so', async () => {
  const { setChannels } = await load('agent/channelIndex');
  const { useChatInFrame } = await load('agent/rightPanelActions');
  const group = { id: 'g', name: 'Sklep', projectId: 'p', leadAgentRef: 'builtin:claude', memberAgentRefs: ['builtin:codex'] };
  for (const [id, agentRef] of [['lead', 'builtin:claude'], ['member', 'builtin:codex']]) noteThread({ id, agentRef, projectId: 'p', channelId: 'g', title: 'Sklep', status: 'idle', provider: 'claude', createdAt: 1, updatedAt: 1 });
  await open('agent');
  const chat = await mount(h(() => { useChatInFrame(true); return null; }));
  await run(() => setChannels(() => [group]));
  const names = () => [get('right-panel-title')!.textContent, get('right-panel')!.getAttribute('aria-label'), get('right-panel')!.querySelector('[role="tabpanel"]')!.getAttribute('aria-label'), get('right-tab-agent')!.getAttribute('aria-label'), get('right-tab-agent')!.title.split(' · ')[0]];
  for (const [thread, name] of [['lead', 'Ustawienia grupy'], ['member', 'Ustawienia agenta'], ['lead', 'Ustawienia grupy'], [null, 'Ustawienia agenta']]) {
    await run(() => ui.useAgentUi.setState({ visibleThreadId: thread }));
    expect([...new Set(names())]).toEqual([name]);
  }
  await run(() => setChannels(() => []));
  await chat.unmount();
});

it('hides the Library from its menu, and says with which key it is back', async () => {
  await open('library');
  expect(store.getS().libraryOpen).toBe(true);
  await run(() => get('library-empty')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })));
  const hide = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((el) => el.textContent!.startsWith('Ukryj bibliotekę'))!;
  expect(hide.textContent).toBe('Ukryj bibliotekęCtrl+Shift+B');
  await run(() => hide.click());
  expect([store.getS().libraryOpen, shown(), get('right-panel')]).toEqual([false, null, null]);
});

it('has the tabs of a chat as icons in the strip, and only the name of the open one in its head', async () => {
  await open('agent');
  const icons = () => [...document.querySelectorAll('[data-testid="tool-strip"] [role="tab"]')];
  expect(icons().map((el) => el.getAttribute('aria-label'))).toEqual(['Pliki', 'Git', 'Bazy danych', 'SSH', 'Monitor', 'Biblioteka', 'Ustawienia agenta']);
  expect(icons().map((el) => el.textContent).join('')).toBe('');
  // Two equal icons would mean two things: the rail on the left has the robot for the agents, and the gear is the app's.
  const { RIGHT_TABS } = await load('shell/rightRegistry');
  const { SIDEBAR_PANELS } = await load('panelRegistry');
  const left = SIDEBAR_PANELS.map((panel: any) => panel.icon().props.name);
  expect(left).toContain('agent');
  expect([...left, 'settings'].filter((icon) => Object.values<any>(RIGHT_TABS).some((tab) => tab.icon === icon))).toEqual([]);
  expect(icons().map((el) => el.getAttribute('title')!.startsWith(el.getAttribute('aria-label')!))).not.toContain(false);
  expect(get('right-panel')!.querySelector('[role="tab"]')).toBeNull();
  expect([get('right-panel')!.getAttribute('aria-label'), get('right-panel-title')!.textContent]).toEqual(['Ustawienia agenta', 'Ustawienia agenta']);
  await click('right-tab-library');
  expect([shown(), get('library-panel') !== null, get('right-panel')!.getAttribute('aria-label')]).toEqual(['library', true, 'Biblioteka']);
  expect(icons().filter((el) => el.getAttribute('aria-selected') === 'true').map((el) => el.getAttribute('aria-label'))).toEqual(['Biblioteka']);
  expect(await axeViolations(get('right-panel')!)).toEqual([]);
  expect(await axeViolations(get('tool-strip')!)).toEqual([]);
  // The button of the title bar is back to the tab that was open.
  await run(() => right.toggleRightPanel());
  expect(shown()).toBeNull();
  await run(() => right.toggleRightPanel());
  expect(shown()).toBe('library');
});

it('is one click away from any tool while it is closed, and a click on the open one closes it', async () => {
  await open('agent');
  await click('right-tab-agent');
  expect([shown(), get('right-panel'), get('tool-strip') !== null]).toEqual([null, null, true]);
  await click('right-tab-monitor');
  expect(shown()).toBe('monitor');
  await click('right-tab-db');
  expect(shown()).toBe('db');
  // The arrows go along the icons, Enter is a click.
  get('right-tab-db')!.focus();
  await press(get('right-tab-db')!, 'ArrowDown');
  expect(document.activeElement).toBe(get('right-tab-ssh'));
  await press(document.activeElement!, 'End');
  expect(document.activeElement).toBe(get('right-tab-agent'));
  await press(document.activeElement!, 'Home');
  expect(document.activeElement).toBe(get('right-tab-files'));
  // A detail over the tab goes first, with the way back in the head and no second button for the same.
  await run(() => right.showDetail({ kind: 'redisKey', owner: '', id: 'k', title: 'session:1' }));
  expect([get('right-panel-title')!.textContent, get('right-panel-back') !== null, get('right-panel-close'), get('right-tab-db')!.getAttribute('aria-selected')]).toEqual(['session:1', true, null, 'true']);
  await click('right-tab-db');
  expect([shown(), right.frameNow().view.detail]).toEqual(['db', null]);
  await click('right-tab-db');
  expect(shown()).toBeNull();
});

it('says why Files and Git wait for a project, and opens a tool that does not need one', async () => {
  await open('agent');
  await run(() => { store.update((s: any) => ({ ...s, activeProjectId: null, projects: [] })); right.closeRight(); right.setChatOpen(false); right.useRightPanel.setState({ lastTab: null }); });
  expect([get('right-tab-files')!.getAttribute('aria-disabled'), get('right-tab-files')!.title, get('right-tab-db')!.getAttribute('aria-disabled')]).toEqual(['true', 'Wybierz folder, w którym mają pracować agenci', null]);
  await click('right-tab-files');
  expect(shown()).toBeNull();
  await click('right-tab-db');
  expect(shown()).toBe('db');
});

it('is the same panel with the same strip in CLI mode', async () => {
  await open('library');
  const [panel, icon] = [get('right-panel'), get('right-tab-library')];
  await run(() => store.update((s: any) => ({ ...s, settings: { ...s.settings, appMode: 'cli' } })));
  expect([get('right-panel'), get('right-tab-library'), get('right-panel-title')!.textContent, get('right-tab-agent')]).toEqual([panel, icon, 'Biblioteka', null]);
  expect(get('right-panel')!.querySelector('[role="tab"]')).toBeNull();
});

it('opens without the focus, and closed it gives the focus back to what opened it', async () => {
  await open('agent');
  await click('right-panel-close');
  get('opener')!.focus();
  await click('opener');
  expect(document.activeElement).toBe(get('opener'));
  get('right-panel-close')!.focus();
  await click('right-panel-close');
  await nextFrame();
  expect([get('right-panel'), document.activeElement]).toEqual([null, get('opener')]);
});

it('takes the focus when it lies over the work, and Esc closes it there alone', async () => {
  await open('agent');
  get('right-panel-close')!.focus();
  await press(get('right-panel-close')!, 'Escape');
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
  const css = ['ui/WorkHead.css', 'agent/chatHeader.css'].map((file) => readFileSync(`src/renderer/src/${file}`, 'utf8')).join('');
  // Full access keeps its words. The title goes first, then the effort, then the name of the agent.
  expect(css).toMatch(/\n\.chat-head \.chat-head__full \{ flex: none;/);
  expect(css).toMatch(/\n\.ui-work-head__detail \{ flex: 0 1e15 auto; min-width: 0;/);
  expect(css).toMatch(/\n\.ui-work-head__step\.is-last \{ flex-shrink: 1; min-width: 0;/);
  // Between two panels the face says whose chat it is, and the title keeps its words.
  expect(css).toMatch(/\n\.ui-work-head__detail \{[^}]*min-width: calc-size\(max-content, min\(size, 6em\)\);/);
  expect(css).toMatch(/@container \(max-width: 440px\) \{\n  \.ui-work-head__row:has\([^{]*\.has-media > \.ui-clip \{ position: absolute; clip-path/);
  const at = (width: number) => css.slice(css.indexOf(`@container chat-view (max-width: ${width}px)`)).split('\n}')[0];
  expect(at(640)).toContain('.chat-head .model-pill__effort { display: none; }');
});

it('has the ready prompts one step from an empty library and in its plus, and its order under "..."', async () => {
  store.useStore.setState((st: any) => ({ s: { ...st.s, notes: [], snippets: [] } }));
  await open('library');
  const loaded = () => vi.waitFor(async () => { await nextFrame(); expect(get('shelf')).not.toBeNull(); }, 20000);
  expect([...get('library-empty')!.querySelectorAll('button')].map((el) => el.textContent)).toEqual(['Nowa notatka', 'Gotowe prompty']);
  await click('library-empty-gallery');
  await loaded();
  await click('starter-add-plan-first');
  expect(store.getS().snippets).toHaveLength(1);
  expect(get('starter-add-plan-first')).toBeNull();
  expect(get('starter-has-plan-first')).not.toBeNull();
  expect(document.activeElement).toBe(get('starter-plan-first'));
  await press(document.activeElement!, 'Escape');
  expect(get('shelf')).toBeNull();
  const items = () => [...document.querySelectorAll<HTMLElement>('.ui-menu [role^="menuitem"]')].map((el) => el.querySelector('.ui-menu-label')?.textContent ?? el.textContent);
  // In the head, as in the other tools; an open note has a head of its own.
  expect(['library-new', 'library-sort'].map((id) => get(id)!.closest('.right-panel__head') !== null)).toEqual([true, true]);
  await click('library-new');
  expect(items()).toHaveLength(5);
  await click('library-new-gallery');
  await loaded();
  expect(store.getUi().railView).toBeNull();
  await press(get('starter-plan-first')!, 'Escape');
  await click('library-sort');
  await click('library-sort-name');
  expect(document.querySelector('[data-testid="library-list"]')).not.toBeNull();
}, 30000);

it('offers at most five tags in the "..." of the library, which put them into the search, and none when there is one to choose', async () => {
  const note = (id: string, tags: string[]) => ({ id, name: id, text: tags.map((tag) => `#${tag}`).join(' '), updatedAt: 1 });
  store.useStore.setState((st: any) => ({ s: { ...st.s, snippets: [], notes: [note('a', ['one'])] } }));
  await open('library');
  const tags = async () => {
    await click('library-sort');
    const count = document.querySelectorAll('[data-testid^="library-tag-"]').length;
    await click('library-sort');
    return count;
  };
  expect(await tags()).toBe(0);
  await run(() => store.update((s: any) => ({ ...s, notes: [note('a', ['one', 'two'])] })));
  expect(await tags()).toBe(2);
  await run(() => store.update((s: any) => ({ ...s, notes: [note('a', ['one', 'two', 'three', 'four', 'five', 'six'])] })));
  expect(await tags()).toBe(5);
  await click('library-sort');
  await click('library-tag-one');
  expect([get('library-search')!.querySelector('input')?.value ?? (get('library-search') as HTMLInputElement).value, document.querySelector('[data-testid="library-list"]')!.getAttribute('data-total')]).toEqual(['#one ', '1']);
});

it('names the branch and the folder of an agent that works in a worktree of its own', async () => {
  const thread = {
    id: 't', projectId: 'p', title: 'T', agentRef: 'builtin:claude', provider: 'claude', model: null, permission: 'ask', cwd: 'C:/p', status: 'idle',
    archived: false, createdAt: 1, updatedAt: 1, tokens: 0, unread: 0,
  };
  const rows = () => [...document.querySelectorAll('.agent-panel__facts dt')].map((el) => el.textContent! + el.nextElementSibling!.textContent);
  const show = async (id: string) => { await run(() => ui.useAgentUi.setState({ visibleThreadId: id, draft: null })); };
  noteThread({ ...thread, id: 'own', cwd: 'C:/p-wt-chat-1', worktree: { path: 'C:/p-wt-chat-1', branch: 'mc/chat-1' } });
  noteThread(thread);
  await open('agent');
  await show('own');
  await vi.waitFor(() => expect(rows()).toEqual(expect.arrayContaining(['Gałąźmc/chat-1', 'FolderC:/p-wt-chat-1'])));
  await show('t');
  expect(rows().join()).not.toMatch(/Gałąź|Folder/);
});
