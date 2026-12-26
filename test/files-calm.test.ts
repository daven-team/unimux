// @vitest-environment jsdom
// The files: one head with the project, "+" and "..."; the bin takes a file without a question unless it would not take it.
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount, type Mounted } from './helpers/dom';

const load = (path: string) => import(/* @vite-ignore */ `../src/renderer/src/${path}`);
const entry = (path: string) => ({ name: path, path, kind: 'file' });
let h: any; let store: any; let explorer: any; let panels: any; let panel: any; let ui: any; let m: Mounted;
let names: string[];
let answer: (isConfirmed: boolean) => any;
const remove = vi.fn(async (_: string, paths: string[], isConfirmed: boolean) => {
  const result = answer(isConfirmed);
  if (result.ok) names = names.filter((name) => !paths.includes(name));
  return result.ok ? { ok: true, trashed: paths, failed: [] } : result;
});
beforeAll(async () => {
  const mc: Record<string, unknown> = {
    platform: 'win32', on: () => () => undefined, deleteProjectEntries: remove,
    listProjectDirectoryBatch: async (_: string, paths: string[]) => Object.fromEntries(paths.map((p) => [p, { ok: true, entries: names.map(entry), truncated: false }])),
    git: { trust: () => new Promise(() => undefined) },
  };
  vi.stubGlobal('mc', new Proxy(mc, { get: (target, key: string) => target[key] ?? (() => new Promise(() => undefined)) }));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('CSS', { escape: (s: string) => s });
  h = (await import('react')).createElement;
  store = await load('store');
  explorer = await load('explorer');
  panels = await load('panelRegistry');
  panel = await load('components/FilesPanel');
  ui = await load('ui/ContextMenu');
  store.useStore.setState((st: any) => ({ s: { ...st.s, activeProjectId: 'p', projects: [{ id: 'p', name: 'Sklep', path: 'C:/sklep', templates: [], cells: [], grids: [] }], settings: { ...st.s.settings, language: 'pl' } } }));
}, 120_000);
beforeEach(async () => {
  names = ['a.ts', 'b.ts', 'c.ts'];
  answer = () => ({ ok: true });
  remove.mockClear();
  explorer.useExplorer.setState({ selection: {} });
  store.setUi({ dialog: null });
});
afterEach(async () => { await m?.unmount(); });

const tid = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const row = (path: string) => document.querySelector<HTMLElement>(`.tree-rows [data-path="${path}"]`);
const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 0)); });
const menuIds = async (button: string) => {
  await act(async () => { tid(button)!.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 })); });
  const ids = [...document.querySelectorAll('[role^="menuitem"]')].map((el) => el.getAttribute('data-action'));
  await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
  return ids;
};

describe('the head of the files', () => {
  it('is the head of the panel on the left: the project, plus and one menu', async () => {
    const files = panels.SIDEBAR_PANELS.find((p: any) => p.id === 'files');
    m = await mount(h('div', null, h(ui.ContextMenuHost), h('h2', null, h(files.title)), h(files.actions), h(files.component, {})));
    await settle();
    expect(document.querySelector('h2')!.textContent).toBe('Sklep');
    expect(document.querySelector('.explorer-head')).toBeNull();
    expect([...tid('explorer-actions')!.querySelectorAll('button')].map((el) => el.dataset.testid)).toEqual(['explorer-new', 'explorer-more']);
    expect(await menuIds('explorer-new')).toEqual(['new-file', 'new-folder']);
    expect(await menuIds('explorer-more')).toEqual(expect.arrayContaining(['find', 'toggle-all', 'refresh', 'open-folder', 'open-project', 'copy-path']));
  });

  it('is a row of its own as a tab on the right', async () => {
    m = await mount(h('div', null, h(ui.ContextMenuHost), h(panel.FilesTab)));
    await settle();
    expect(document.querySelector('.explorer-head')!.textContent).toBe('Sklep');
    expect(tid('explorer-new')).not.toBeNull();
  });
});

describe('moving to the bin', () => {
  const start = async (path: string) => {
    m = await mount(h('div', null, h(ui.ContextMenuHost), h(panel.FilesTab)));
    await vi.waitFor(async () => { await settle(); expect(row(path)).not.toBeNull(); });
    await act(async () => { row(path)!.focus(); explorer.selectPaths('p', [path], path); });
  };
  const press = (init: KeyboardEventInit = {}) => act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', code: 'Delete', bubbles: true, cancelable: true, ...init })); });

  it('asks nothing where the bin takes it, and the keyboard goes to the next row', async () => {
    await start('b.ts');
    await press();
    await vi.waitFor(async () => { await settle(); expect(row('b.ts')).toBeNull(); expect(document.activeElement).toBe(row('c.ts')); }, { timeout: 10_000 });
    expect(remove.mock.calls).toEqual([['p', ['b.ts'], false]]);
    expect(store.getUi().dialog).toBeNull();
    // A key held down is one press, or it would empty the folder.
    await press({ repeat: true });
    expect(remove).toHaveBeenCalledTimes(1);
  });

  it.each([['noBin', 'Usunąć na stałe?', 'Usuń na stałe'], ['repo', 'Przenieść do kosza?', 'Przenieś do kosza'], ['many', 'Przenieść do kosza?', 'Przenieś do kosza']])('asks when the system says %s', async (reason, title, button) => {
    answer = (isConfirmed) => isConfirmed ? { ok: true } : { ok: false, code: 'ask', reason };
    await start('a.ts');
    await press();
    await settle();
    const { dialog } = store.getUi();
    expect(dialog.title).toBe(title);
    expect(dialog.body).toContain('a.ts');
    expect(dialog.actions.map((c: any) => c.label)).toEqual([button]);
    await act(async () => { dialog.onChoose(null); });
    await settle();
    expect(remove).toHaveBeenCalledTimes(1);
    await press();
    await settle();
    await act(async () => { store.getUi().dialog.onChoose('go'); });
    await settle();
    expect(remove.mock.calls.at(-1)).toEqual(['p', ['a.ts'], true]);
  });
});
