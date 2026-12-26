// @vitest-environment jsdom
// The strip of the workspace (components/TitleBar.tsx): what a tab shows, when there is a strip at all, and its menus.
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount, type Mounted } from './helpers/dom';

vi.mock('../src/renderer/src/features', () => ({ featureOn: () => true, useFeature: () => true, featureFlags: () => ({}), useFeatureFlags: () => ({}), loadFeatures: async () => undefined }));
vi.mock('../src/renderer/src/terminals/TerminalManager', () => ({ terminals: new Proxy({}, { get: () => () => undefined }), statusLog: { size: 0 } }));

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const load = (path: string) => import(/* @vite-ignore */ `../src/renderer/src/${path}`);
let h: any; let store: any; let files: any; let forms: any; let strip: any; let WorkspaceTabs: any; let ContextMenuHost: any;
let mounted: Mounted | null = null;
/** What the ResizeObserver of the strip measures. */
const width = { client: 800, scroll: 800 };

const area = { col: 0, row: 0, colSpan: 1, rowSpan: 1 };
const grid = (id: string, cells: object[] = [{ id: `${id}-c`, profileId: 'claude' }]) => ({ id, name: `Grid ${id}`, color: '#ef4444', layout: { cols: 1, rows: 1, areas: cells.map(() => area) }, cells });
const project = (id: string, name: string, color: string, tabs: object[]) => ({ id, name, path: `C:/${id}`, color, tabs, activeTabId: (tabs[0] as any)?.id ?? null, archive: [] });
const file = (id: string, projectId = 'p') => ({ id, projectId, name: `${id}.txt`, relativePath: `${id}.txt`, text: '', savedText: '', kind: 'text' });
const HOST = { id: 'h', label: 'Server', host: 'h.example', port: 22, user: 'u' };

beforeAll(async () => {
  Element.prototype.scrollIntoView = () => undefined;
  for (const [name, read] of [['clientWidth', () => width.client], ['scrollWidth', () => width.scroll]] as const) Object.defineProperty(HTMLElement.prototype, name, { configurable: true, get: read });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const known: Record<string, unknown> = {
    platform: 'win32', on: () => () => undefined, applyStateEdit: () => new Promise(() => undefined), loadSnapshot: () => new Promise(() => undefined),
    catalog: { list: async () => [] }, isGitRepo: async () => false,
  };
  vi.stubGlobal('mc', new Proxy(known, { get: (t, key) => (key in t ? t[key as string] : async () => undefined) }));
  h = (await import('react')).createElement;
  store = await load('store');
  files = await load('files');
  forms = await load('shell/formStore');
  strip = await load('workspaceStrip');
  ({ WorkspaceTabs } = await load('components/TitleBar'));
  ({ ContextMenuHost } = await load('ui/ContextMenu'));
}, 120000);

const run = (change: () => unknown) => act(async () => { await change(); });
const get = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const rightClick = (el: Element) => run(() => el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })));
const labels = () => [...document.querySelectorAll('.ui-menu [role^="menuitem"] .ui-menu__label')].map((el) => el.textContent);

const show = async (projects: object[], { mode = 'cli', documents = [], active = null }: { mode?: string; documents?: object[]; active?: string | null } = {}) => {
  store.setUi({ settingsActive: false, settingsTabOpen: false, railView: null });
  store.useStore.setState((st: any) => ({ s: {
    ...st.s, projects, activeProjectId: (projects[0] as any)?.id ?? null, sshHosts: [HOST], workspaceOrder: [], detachedWindows: [],
    profiles: [{ id: 'claude', name: 'Claude', cli: 'claude', args: '', color: '#d97757' }],
    settings: { ...st.s.settings, language: 'pl', appMode: mode, stripScope: 'all' },
  } }));
  files.useFileStore.setState({ documents, activeFileId: active });
  mounted = await mount(h('div', null, h(WorkspaceTabs), h(ContextMenuHost)));
};
beforeEach(() => { width.scroll = 800; });
afterEach(async () => {
  await run(() => { files.useFileStore.setState({ documents: [], activeFileId: null }); forms.dropForm('sshHost'); });
  await mounted?.unmount();
  mounted = null;
});

describe('a tab', () => {
  it('has its name, its icon and a cross, and says the project and the layout only in its tooltip', async () => {
    await show([project('p', 'Shop', '#3b82f6', [grid('a')])]);
    expect([get('tab-label')!.textContent, get('workspace-tab-a')!.textContent]).toEqual(['Grid a', 'Grid a']);
    expect(get('workspace-tab-a')!.title).toBe('Grid a\nProjekt: Shop');
    expect(get('workspace-tab-a')!.querySelector('.workspace-tab-close')).not.toBeNull();
  });

  it('wears the colour of its project only next to the grids of another one', async () => {
    const icons = () => [...document.querySelectorAll('[data-testid="tab-type-icon"].is-tinted')].length;
    const shop = project('p', 'Shop', '#3b82f6', [grid('a'), grid('b')]);
    await show([shop, project('q', 'Blog', '#f59e0b', [])]);
    expect(icons()).toBe(0);
    await run(() => store.useStore.setState((st: any) => ({ s: { ...st.s, projects: [shop, project('q', 'Blog', '#f59e0b', [grid('c')])] } })));
    expect(icons()).toBe(3);
    // Never the colour a grid got by itself.
    expect(get('workspace-tab-c')!.style.getPropertyValue('--project-color')).toBe('#f59e0b');
    // One project in the strip needs no colours, whatever the others have open.
    await run(() => store.useStore.setState((st: any) => ({ s: { ...st.s, settings: { ...st.s.settings, stripScope: 'project' } } })));
    expect([get('workspace-tab-c'), icons()]).toEqual([null, 0]);
  });

  it('of a grid has a menu of six rows, with servers eight', async () => {
    await show([project('p', 'Shop', '#3b82f6', [grid('a'), grid('b', [{ id: 'x', profileId: 'claude' }, { id: 'y', profileId: 'claude', ssh: { hostId: 'h' } }])])]);
    await rightClick(get('workspace-tab-a')!);
    const plain = labels();
    expect(plain).toEqual(expect.arrayContaining(['Zmień nazwę', 'Zapisz jako szablon…', 'Przenieś do nowego okna', 'Zamknij']));
    expect([plain.length <= 6, plain.includes('Wysyłanie masowe')]).toEqual([true, false]);
    await rightClick(get('workspace-tab-b')!);
    expect(labels()).toContain('Wysyłanie masowe');
    expect(labels().length).toBeLessThanOrEqual(8);
  });
});

describe('the strip', () => {
  it('has the list of all tabs only while they do not fit, and the choice of the projects in its own menu', async () => {
    await show([project('p', 'Shop', '#3b82f6', [grid('a')])]);
    expect(get('workspace-tabs-all')).toBeNull();
    await rightClick(get('workspace-tabs')!);
    expect(labels()).toEqual(['Tylko karty aktywnego projektu']);
    await run(() => document.querySelector<HTMLElement>('.ui-menu [role^="menuitem"]')!.click());
    expect(store.getS().settings.stripScope).toBe('project');
    width.scroll = 2000;
    await run(() => window.dispatchEvent(new Event('resize')));
    await run(() => store.useStore.setState((st: any) => ({ s: { ...st.s, projects: [project('p', 'Shop', '#3b82f6', [grid('a'), grid('b')])] } })));
    expect(get('workspace-tabs-all')).not.toBeNull();
  });

  it('is not there in Agent mode, until something else than a chat is open: then the chat is the first tab, without a plus', async () => {
    await show([project('p', 'Shop', '#3b82f6', [grid('a')])], { mode: 'agent' });
    expect(get('workspace-tabs')).toBeNull();
    await run(() => files.useFileStore.setState({ documents: [file('note')], activeFileId: 'note' }));
    const tabs = [...document.querySelectorAll<HTMLElement>('.workspace-tab')].map((el) => el.dataset.kind);
    expect([tabs[0], tabs.length, get('workspace-tab-a'), get('workspace-tabs-add')]).toEqual(['chat', 2, null, null]);
    await run(() => get('workspace-tab-chat')!.click());
    expect([files.useFileStore.getState().activeFileId, get('workspace-tab-chat')!.getAttribute('aria-selected')]).toEqual([null, 'true']);
    await run(() => files.useFileStore.setState({ documents: [] }));
    expect(get('workspace-tabs')).toBeNull();
    // The form of a new thing is a tab too.
    await run(() => forms.openNewForm('sshHost'));
    expect(get('workspace-tab-form:sshHost')).not.toBeNull();
    // So are the settings, also with the chat in front again.
    await run(() => { forms.dropForm('sshHost'); store.setUi({ settingsTabOpen: true, settingsActive: false }); });
    expect(get('workspace-tabs')).not.toBeNull();
  });

  it('is not there without a project', async () => {
    await show([]);
    expect(get('workspace-tabs')).toBeNull();
  });

  it('keeps the stored order of the grids while Agent mode hides them', async () => {
    await show([project('p', 'Shop', '#3b82f6', [grid('a'), grid('b')])]);
    await run(() => store.update((s: any) => ({ ...s, workspaceOrder: ['grid:b', 'grid:a'] })));
    await run(() => store.update((s: any) => ({ ...s, settings: { ...s.settings, appMode: 'agent' } })));
    await run(() => files.useFileStore.setState({ documents: [file('note')], activeFileId: 'note' }));
    expect([store.getS().workspaceOrder.slice(0, 2), strip.currentStrip().shown]).toEqual([['grid:b', 'grid:a'], ['file:note']]);
  });
});
