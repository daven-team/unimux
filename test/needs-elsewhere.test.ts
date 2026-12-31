// @vitest-environment jsdom
// Who needs the user, outside of the list of agents: the Projects panel, its tile and the dots of the mode switch.
import { act } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { axeViolations, mount, press, type Mounted } from './helpers/dom';
import { loadInOrder } from './helpers/load';

vi.mock('../src/renderer/src/terminals/TerminalManager', () => ({ terminals: new Proxy({}, { get: () => () => ({ cols: 80, rows: 24 }) }) }));

const src = '../src/renderer/src/';
const load = (path: string) => import(/* @vite-ignore */ src + path);
const listeners: Record<string, Array<(...args: any[]) => void>> = {};
const list = vi.fn(async (): Promise<object[]> => []);
const pickFolder = vi.fn(async () => null);
let h: any; let store: any; let parts: any;
let mounted: Mounted | null = null;

beforeAll(async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  // A rail with room for every pinned tile.
  Element.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 48, 900);
  Element.prototype.scrollTo = vi.fn();
  const never = () => new Promise(() => undefined);
  const known: Record<string, unknown> = {
    platform: 'win32', features: async () => ({ agentMode: true }), pickFolder,
    on: (channel: string, cb: () => void) => { (listeners[channel] ??= []).push(cb); return () => { listeners[channel] = listeners[channel].filter((l) => l !== cb); }; },
    chat: { visible: vi.fn(), list, channels: { list: async () => [] } }, workflows: { runs: async () => [], list: async () => [] },
  };
  vi.stubGlobal('mc', new Proxy(known, { get: (all, key: string) => all[key] ?? new Proxy(never, { get: () => never }) }));
  h = (await import('react')).createElement;
  store = await load('store');
  parts = { ...await load('components/Sidebar'), ...await load('components/ProjectsPanel'), ...await load('shell/ModeSwitch') };
  await (await load('features')).loadFeatures();
  await loadInOrder(load, ['agent/ChatRows', 'agent/CutOffRow']);
}, 60000);
afterEach(async () => { await mounted?.unmount(); mounted = null; });

const q = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const settle = () => act(async () => { for (let i = 0; i < 6; i++) await new Promise((done) => { setTimeout(done, 5); }); });
const cell = (id: string) => ({ id, name: `Cell ${id}`, profileId: 'claude' });
const grid = (id: string, ...cells: string[]) => ({ id, name: id, layout: { cols: 1, rows: 1, areas: [] }, cells: cells.map(cell) });
const project = (id: string, ...tabs: { id: string }[]) => ({ id, name: `Project ${id}`, path: `C:\\${id}`, color: '#888', tabs, activeTabId: tabs[0]?.id ?? null, archive: [] });
const waits = (...ids: string[]) => ({
  statuses: Object.fromEntries(ids.map((id) => [id, 'waiting'])), waits: Object.fromEntries(ids.map((id, i) => [id, { kind: 'permission', tool: 'Bash', since: Date.now() - 100_000 + i }])),
});
const resize = { width: 276, onResize: () => undefined, onFinish: () => undefined };
async function show(part: string, appMode: string, ui: object, state: object = {}, agentMode: object = {}) {
  await act(async () => {
    store.setUi({ settingsActive: false, railView: null, waits: {}, statuses: {}, ...ui });
    store.update((s: any) => ({
      ...s, activeProjectId: 'p', sidebarCollapsed: true, projectFolders: [], sidebarOrder: [], projects: [project('p', grid('g')), project('q', grid('h', 'a', 'b', 'c', 'd', 'e'))], ...state,
      settings: { ...s.settings, language: 'pl', appMode, agentMode },
    }));
  });
  mounted = await mount(h(parts[part], { resize }));
  await settle();
}

it('says a waiting cell of another project on the tile while the panel is folded, and the tile opens the panel at the group', async () => {
  await show('Sidebar', 'cli', waits('a', 'b'));
  const tile = q('rail-tile-projects')!;
  expect(tile.querySelector('.rail-badge')!.getAttribute('aria-label')).toBe('Potrzebują Cię: 2');
  expect(q('needs-group')).toBeNull();
  await act(async () => tile.click());
  await settle();
  await act(async () => { await new Promise((done) => { setTimeout(done, 40); }); });
  expect([store.getS().sidebarCollapsed, !!q('needs-group')]).toEqual([false, true]);
  expect(vi.mocked(Element.prototype.scrollTo).mock.contexts).toContain(document.querySelector('[data-panel-scroll]'));
});

it('does not count a cell that a window of its own has in front of the user', async () => {
  const { waits: marks, statuses } = waits('a', 'b');
  const detachedWindows = [{ id: 'w1', target: { kind: 'grid', projectId: 'q', tabId: 'h' } }];
  await show('Sidebar', 'cli', { statuses, waits: marks }, { detachedWindows });
  const badge = () => q('rail-tile-projects')!.querySelector('.rail-badge')?.textContent;
  expect(badge()).toBe('2');
  await act(async () => store.setUi({ waits: { ...marks, a: { ...marks.a, inFront: true } } }));
  expect(badge()).toBe('1');
  // Its grid is back here, in a project that is not in front.
  await act(async () => store.update((s: any) => ({ ...s, detachedWindows: [] })));
  expect(badge()).toBe('2');
});

describe('the Projects panel', () => {
  it('has three rows of the group over the projects, then the others behind one click', async () => {
    await show('ProjectsPanel', 'cli', waits('a', 'b', 'c', 'd', 'e'));
    const rows = () => [...q('needs-group')!.querySelectorAll<HTMLElement>('.list-row')].map((el) => el.dataset.testid);
    expect(rows()).toEqual(['need-cell-a', 'need-cell-b', 'need-cell-c']);
    expect([q('needs-count')!.textContent, q('needs-more')!.textContent]).toEqual(['5', 'jeszcze 2']);
    expect(q('needs-group')!.compareDocumentPosition(q('project-item-p')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(await axeViolations(mounted!.container)).toEqual([]);
    await act(async () => q('needs-more')!.click());
    await act(async () => { await new Promise((done) => { setTimeout(done, 40); }); });
    expect([rows().length, document.activeElement]).toEqual([5, q('need-cell-d')]);
    // The keyboard is in the panel: one that was answered leaves only later.
    q('need-cell-a')!.focus();
    await press(q('need-cell-a')!, 'ArrowDown');
    await act(async () => store.setUi(waits('b', 'c', 'd', 'e')));
    expect([rows().length, q('needs-count')!.textContent]).toEqual([5, '4']);
  });

  it('folds the group again once it had room, for those who come after', async () => {
    await show('ProjectsPanel', 'cli', waits('a', 'b', 'c', 'd'));
    await act(async () => q('needs-more')!.click());
    expect(q('needs-more')).toBeNull();
    await act(async () => { store.setUi(waits('a', 'b')); await new Promise((done) => { setTimeout(done, 2100); }); });
    expect(q('needs-group')!.querySelectorAll('.list-row')).toHaveLength(2);
    await act(async () => store.setUi(waits('a', 'b', 'c', 'd', 'e')));
    expect([q('needs-group')!.querySelectorAll('.list-row').length, q('needs-more')!.textContent]).toEqual([3, 'jeszcze 2']);
  });

  it('has the button of a new project over what scrolls, and no second one in the head', async () => {
    await show('ProjectsPanelActions', 'cli', {});
    expect(q('project-add')).toBeNull();
    await mounted!.unmount();
    await show('ProjectsPanel', 'cli', {});
    const button = q('project-add')!;
    expect([button.getAttribute('aria-label'), button.closest('[data-panel-scroll]')]).toEqual(['Nowy projekt', null]);
    await act(async () => button.click());
    expect(pickFolder).toHaveBeenCalledOnce();
    // Without a project the middle asks for a folder: one button on the screen for one thing.
    await act(async () => store.update((s: any) => ({ ...s, projects: [], activeProjectId: null })));
    expect(q('project-add')).toBeNull();
  });

  it('asks nothing about chats for who has never used them, and lists them for who has', async () => {
    await show('ProjectsPanel', 'cli', {});
    expect([list.mock.calls.length, q('needs-group')]).toEqual([0, null]);
    await mounted!.unmount();
    const thread = { id: 't', agentRef: 'unimux:tester', projectId: 'q', title: 't', provider: 'claude', permission: 'ask', createdAt: 1, updatedAt: 1, archived: false, unread: 0, status: 'needsYou', needsYou: true, asks: { kind: 'question', text: 'Która gałąź?' } };
    list.mockResolvedValue([thread]);
    await show('ProjectsPanel', 'cli', {}, {}, { openThreads: ['t'] });
    expect(q('thread-item-t')!.querySelector('.list-row__line')!.textContent).toBe('Project q · Która gałąź?');
    // The chat that Agent mode has in front is not what is open here: only the grid is.
    const { useAgentUi } = await load('agent/agentUi');
    await act(async () => useAgentUi.setState({ visibleThreadId: 't' }));
    const current = () => [...document.querySelectorAll<HTMLElement>('.is-selected')].map((el) => el.dataset.testid);
    expect(current()).toEqual(['project-grid-g']);
    await act(async () => store.update((s: any) => ({ ...s, settings: { ...s.settings, appMode: 'agent' } })));
    expect(current()).toContain('thread-item-t');
    await act(async () => useAgentUi.setState({ visibleThreadId: null }));
    // The user reads it in the small chat on the desktop.
    const { noteThreadOnDesk } = await load('agent/threadIndex');
    await mounted!.unmount();
    noteThreadOnDesk('t');
    await show('ProjectsPanel', 'cli', {}, {}, { openThreads: ['t'] });
    expect(q('needs-group')).toBeNull();
    await act(async () => noteThreadOnDesk(null));
    expect(q('needs-group')).not.toBeNull();
  });
});

describe('the mode switch', () => {
  const dots = () => ['agent', 'cli'].map((mode) => q(`mode-switch-${mode}`)!.querySelector('[role="img"]')?.getAttribute('aria-label') ?? null);
  it('has a dot on the other mode when somebody waits there, never on the one in front', async () => {
    await show('ModeSwitch', 'agent', waits('a'), {}, { openThreads: ['t'] });
    expect(dots()).toEqual([null, 'Ktoś czeka na Ciebie']);
    expect(await axeViolations(q('mode-switch')!)).toEqual([]);
    await act(async () => store.update((s: any) => ({ ...s, settings: { ...s.settings, appMode: 'cli' } })));
    expect(dots()).toEqual(['Ktoś czeka na Ciebie', null]);
    await mounted!.unmount();
    await act(async () => { for (const cb of listeners['chat:threads'] ?? []) cb({ upserts: [], removed: ['t'] }); });
    await show('ModeSwitch', 'cli', waits('a'));
    expect(dots()).toEqual([null, null]);
  });
});
