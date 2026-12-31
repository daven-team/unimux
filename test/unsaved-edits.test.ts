// @vitest-environment jsdom
// Edits in a form of a rail view that were not saved yet (1.3.0): a shortcut does not work behind the dialog, and whatever
// else brings a grid to the front leaves the dialog open with what was typed.
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { translate } from '../src/shared/i18n';
import { mount, press, typeInto, type Mounted } from './helpers/dom';

const focused: string[] = [];
vi.mock('../src/renderer/src/terminals/TerminalManager', () => ({
  terminals: new Proxy({}, { get: (_t, key) => (key === 'focus' ? (id: string) => { focused.push(id); } : () => ({ cols: 80, rows: 24 })) }),
}));
vi.mock('../src/renderer/src/components/LazyTextCodeEditor', () => ({ LazyTextCodeEditor: () => null }));

const mc: Record<string, unknown> = {
  platform: 'win32',
  workflows: { list: async () => [], runs: async () => [] },
  routines: { list: async () => [], waits: async () => [], runs: async () => [] },
  waits: { list: async () => [] },
  skills: { list: async () => [] },
  mcpServers: { secretNames: async () => [] },
  chat: { list: async () => [] },
  catalog: { list: async () => [] },
  detach: { focus: () => undefined },
  updateBusy: async () => ({ swap: false, login: false }),
  installUpdate: vi.fn(), getUpdate: async () => ({ status: 'ready' }),
  applyStateEdit: () => new Promise(() => undefined),
  loadSnapshot: () => new Promise(() => undefined),
  on: () => () => undefined,
};

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const load = (path: string) => import(/* @vite-ignore */ `../src/renderer/src/${path}`);
const en = (key: string) => translate('en', key as never);
let h: any; let Host: any; let ui: any; let store: any; let actions: any; let shortcuts: any; let switcher: any; let updates: any; let views: any;
let pages: Array<{ id: string; view: any }>;
beforeAll(async () => {
  vi.stubGlobal('mc', mc);
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('requestAnimationFrame', (cb: () => void) => { cb(); return 0; });
  Element.prototype.scrollIntoView = () => {};
  h = (await import('react')).createElement;
  store = await load('store');
  ui = await load('ui');
  Host = (await load('shell/RailViewHost')).RailViewHost;
  actions = await load('actions');
  shortcuts = await load('shortcuts');
  switcher = await load('tabSwitcher');
  updates = await load('updateGuard');
  views = await load('catalog/views');
  views.chooseReadyTab('skills');
  pages = [
    { id: 'workflows', view: (await load('routines/AutomationsPage')).default },
    { id: 'skills', view: (await load('catalog/readyPage/ReadyPage')).default },
    { id: 'mcpServers', view: (await load('catalog/McpServersPage')).default },
  ];
}, 120_000);

let mounted: Mounted | null = null;
beforeEach(() => {
  focused.length = 0;
  const tab = { id: 't1', name: 'Main', layout: { cols: 1, rows: 1 }, cells: [{ id: 'a', profileId: 'claude' }] };
  store.useStore.setState((st: any) => ({
    s: {
      ...st.s,
      activeProjectId: 'p',
      projects: [{ id: 'p', name: 'Shop', path: 'C:/shop', color: '#888', tabs: [tab], activeTabId: 't1', archive: [] }],
      settings: { ...st.s.settings, language: 'en' },
    },
  }));
  store.setUi({ palette: false });
});
afterEach(async () => { await mounted?.unmount(); mounted = null; });

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.querySelector<T>(`[data-testid="${id}"]`);
const click = (id: string) => act(async () => { $(id)!.click(); });
const field = (id: string) => ($(id)!.matches('input, textarea') ? $(id)! : $(id)!.querySelector('input, textarea')!) as HTMLInputElement;
const shown = (active: string | null) => h('div', null, h(Host, { active, pages }), h(ui.ContextMenuHost), h(ui.ConfirmHost));

const FORMS = [
  ['skills', 'skill-new', 'skill-editor-name', 'skill-editor-cancel'],
  ['mcpServers', 'mcp-server-add', 'mcp-server-name', 'mcp-server-cancel'],
] as const;
/** The forms of the automations are behind the plus of their page. */
async function openForm(add: string): Promise<void> {
  if (add.startsWith('automation-new-')) {
    await click('automation-new');
    await vi.waitFor(() => expect($(add)).not.toBeNull(), { timeout: 20_000 });
  }
  await click(add);
}

describe('a form of a rail view that leaves the front', () => {
  it('keeps its half of the page of the agents and skills in front while something is written there', async () => {
    mounted = await mount(shown('skills'));
    await openForm('skill-new');
    await typeInto(field('skill-editor-name'), 'typed');
    const tab = () => $('ready-tab-skills')!.getAttribute('aria-selected');
    await act(async () => { views.openReadyPage('agents'); });
    expect(tab()).toBe('true');
    await typeInto(field('skill-editor-name'), '');
    await act(async () => { views.openReadyPage('agents'); });
    expect(tab()).toBe('false');
    await act(async () => { views.openReadyPage('skills'); });
    await click('skill-editor-cancel');
  });

  it.each(FORMS)('stays open with its edits, and still asks before it drops them (%s)', async (view, add, name, cancel) => {
    mounted = await mount(shown(view));
    await openForm(add);
    await typeInto(field(name), 'typed');
    await mounted.rerender(shown(null));
    expect(field(name).value).toBe('typed');
    expect($(`rail-view-${view}`)!.style.display).toBe('none');
    // Another view comes to the front: only that one is seen.
    const other = view === 'skills' ? 'workflows' : 'skills';
    await mounted.rerender(shown(other));
    expect(field(name).value).toBe('typed');
    expect($(`rail-view-${other}`)!.style.display).toBe('');
    await mounted.rerender(shown(null));
    expect($(`rail-view-${other}`)).toBeNull();

    await click(cancel);
    const discard = [...document.querySelectorAll('button')].find((b) => b.textContent === en('Odrzuć zmiany'))!;
    await act(async () => { discard.click(); });
    expect($(name)).toBeNull();
    expect($(`rail-view-${view}`)).toBeNull();
  });

  it.each(FORMS)('stays open also when its edits are taken back, until it closes (%s)', async (view, add, name, cancel) => {
    mounted = await mount(shown(view));
    await openForm(add);
    const before = field(name).value;
    await typeInto(field(name), 'typed');
    await mounted.rerender(shown(null));
    await typeInto(field(name), before);
    expect(field(name).value).toBe(before);
    await typeInto(field(name), 'other');
    expect(field(name).value).toBe('other');
    await typeInto(field(name), before);
    await click(cancel);
    expect($(name)).toBeNull();
    expect($(`rail-view-${view}`)).toBeNull();
  });

  it('in the right panel steps aside with its page and is back with it, with everything typed', async () => {
    const { RightPanel } = await load('shell/RightPanel');
    const inFront = async (id: string) => { await act(async () => store.setUi({ railView: id })); await mounted!.rerender(h('div', null, shown(id), h(RightPanel))); };
    mounted = await mount(h('div', null, shown('workflows'), h(RightPanel)));
    await inFront('workflows');
    await openForm('automation-new-task');
    await typeInto(field('routine-prompt'), 'typed');
    await inFront('skills');
    expect([$('routine-prompt'), $('rail-view-workflows') !== null]).toEqual([null, true]);
    expect((await updates.currentUpdateWork()).saving).toBe(1);
    await inFront('workflows');
    expect(field('routine-prompt').value).toBe('typed');
    await act(async () => store.setUi({ railView: null }));
  });

  it('goes with its view while nothing was typed', async () => {
    mounted = await mount(shown('workflows'));
    await openForm('automation-new-steps');
    await mounted.rerender(shown(null));
    expect($('flow-page')).toBeNull();
  });

  it('a flow stays while something in it cannot be saved yet, and asks before it goes', async () => {
    mounted = await mount(shown('workflows'));
    await openForm('automation-new-steps');
    await click('flow-rename');
    await typeInto(field('workflow-name'), 'typed');
    await press(field('workflow-name'), 'Enter');
    await mounted.rerender(shown(null));
    expect($('flow-rename')!.textContent).toBe('typed');
    expect($('rail-view-workflows')!.style.display).toBe('none');
    // Its step says nothing yet.
    await click('flow-back');
    expect($('flow-page')).not.toBeNull();
    const discard = [...document.querySelectorAll('button')].find((b) => b.textContent === en('Odrzuć zmiany'))!;
    await act(async () => { discard.click(); });
    expect([$('flow-page'), $('rail-view-workflows')]).toEqual([null, null]);
  });

  it('holds a waiting update', async () => {
    mounted = await mount(shown('workflows'));
    expect((await updates.currentUpdateWork()).saving).toBe(0);
    await openForm('automation-new-steps');
    await typeInto(field('workflow-template'), 'typed');
    expect((await updates.currentUpdateWork()).saving).toBe(1);
  });

  it('an update starts at the click when nothing would be interrupted, and asks before it stops an agent', async () => {
    await act(async () => { await updates.requestUpdateInstall('ready'); });
    expect([(mc.installUpdate as any).mock.calls.length, store.getUi().dialog]).toEqual([1, null]);
    await act(async () => { store.setUi({ statuses: { a: 'working' } }); });
    const asked = updates.requestUpdateInstall('ready');
    const dialog = await vi.waitFor(() => { const { dialog } = store.getUi(); if (!dialog) throw new Error('no question'); return dialog; });
    expect(dialog.title).toBe(en('Aktualizacja przerwie pracę w toku'));
    await act(async () => { dialog.onChoose(null); await asked; });
    expect((mc.installUpdate as any).mock.calls.length).toBe(1);
    await act(async () => { store.setUi({ statuses: {} }); });
  });
});

describe('an open dialog of a page', () => {
  const Shortcuts = () => { shortcuts.useShortcuts(); return null; };
  const withDialog = (isOpen: boolean) => h('div', null, h(Shortcuts), h(ui.Dialog, { open: isOpen, title: 'Form', onClose: () => undefined }));
  const paletteKey = () => press(document.body, 'k', { code: 'KeyK', ctrlKey: true });

  it('keeps the shortcuts of the app from working behind it', async () => {
    mounted = await mount(withDialog(true));
    await paletteKey();
    expect(store.getUi().palette).toBe(false);
    await mounted.rerender(withDialog(false));
    await paletteKey();
    expect(store.getUi().palette).toBe(true);
  });

  it('is no obstacle to the next step of the tab switcher, which is a dialog itself', async () => {
    mounted = await mount(withDialog(true));
    switcher.useTabSwitcher.setState({ active: true, visible: true, order: ['grid:t1', 'settings', 'file:x'], index: 1 });
    try {
      await press(document.body, 'Tab', { code: 'Tab', ctrlKey: true });
      expect(switcher.useTabSwitcher.getState().index).toBe(2);
    } finally { switcher.useTabSwitcher.setState({ active: false, visible: false, order: [], index: 0 }); }
  });

  it('keeps the keyboard when a cell comes to the front', async () => {
    mounted = await mount(withDialog(true));
    const show = () => act(async () => {
      actions.focusCell('a');
      actions.selectTab('p', store.getS().projects[0].tabs[0]);
      actions.switchProject('p');
      actions.toggleMaximize('a');
    });
    await show();
    expect(focused).toEqual([]);
    await mounted.rerender(withDialog(false));
    await show();
    expect(focused).toEqual(['a', 'a', 'a', 'a']);
  });
});
