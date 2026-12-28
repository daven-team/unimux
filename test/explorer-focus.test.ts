// @vitest-environment jsdom
// The keyboard after a choice from the context menu of the Files tree, which gives the focus back to the row it was opened on.
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { documentId } from '../src/shared/fileOps';
import { mount, type Mounted } from './helpers/dom';

const load = (path: string) => import(/* @vite-ignore */ `../src/renderer/src/${path}`);
const entry = (path: string) => ({ name: path, path, kind: 'file' });
let names = ['a.ts', 'b.ts'];
let h: any; let page: any; let files: any; let m: Mounted;
beforeAll(async () => {
  const mc: Record<string, unknown> = {
    platform: 'win32', on: () => () => undefined,
    listProjectDirectoryBatch: async (_: string, paths: string[]) => Object.fromEntries(paths.map((p) => [p, { ok: true, entries: names.map(entry), truncated: false }])),
    transferProjectEntries: async () => { names = ['a - copy.ts', ...names]; return { ok: true, done: [{ from: 'a.ts', to: 'a - copy.ts' }], replaced: [], failed: [], notes: [], skipped: [] }; },
    git: { trust: () => new Promise(() => undefined) },
  };
  vi.stubGlobal('mc', new Proxy(mc, { get: (target, key: string) => target[key] ?? (() => new Promise(() => undefined)) }));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('CSS', { escape: (s: string) => s });
  h = (await import('react')).createElement;
  files = await load('files');
  const { useStore } = await load('store');
  useStore.setState((st: any) => ({ s: { ...st.s, settings: { ...st.s.settings, language: 'pl' } } }));
  const { ProjectExplorer } = await load('components/ProjectExplorer');
  const { ContextMenuHost } = await load('ui/ContextMenu');
  page = h('div', null, h(ContextMenuHost), h(ProjectExplorer, { project: { id: 'p', name: 'P', path: 'C:/p' } }));
}, 120_000);
beforeEach(async () => { names = ['a.ts', 'b.ts']; m = await mount(page); await act(async () => undefined); });
afterEach(async () => { await m.unmount(); files.treeOpen.keyboard = false; });

const row = (path: string) => document.querySelector<HTMLElement>(`.tree-rows [data-path="${path}"]`);
/** A right click on the row (which focuses it), then a click on the item of the menu. */
const choose = async (path: string, label: string) => {
  row(path)!.focus();
  await act(async () => { row(path)!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 5, clientY: 5 })); });
  const item = [...document.querySelectorAll<HTMLElement>('[data-testid="context-menu-item"]')].find((el) => el.textContent === label)!;
  await act(async () => { item.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 })); });
};

it('has the same menu in both modes: the projects are on the left all the time, so nothing leads back to them', async () => {
  const { useStore } = await load('store');
  const menu = async (mode: string) => {
    await act(async () => useStore.setState((st: any) => ({ s: { ...st.s, settings: { ...st.s.settings, appMode: mode } } })));
    await act(async () => { document.querySelector<HTMLElement>('.tree-rows')!.parentElement!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 5, clientY: 5 })); });
    const items = [...document.querySelectorAll('[data-testid="context-menu-item"]')].map((el) => el.textContent);
    await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    return items;
  };
  const cli = await menu('cli');
  expect(cli).toContain('Nowy plik…');
  expect(cli).not.toContain('Wróć do projektów');
  expect(await menu('agent')).toEqual(cli);
});

it('goes to the new copy after Duplicate', async () => {
  await choose('a.ts', 'Duplikuj');
  await vi.waitFor(async () => { await act(async () => undefined); expect(document.activeElement).toBe(row('a - copy.ts')); }, { timeout: 10_000 });
  expect(row('a - copy.ts')!.getAttribute('aria-selected')).toBe('true');
});

it('goes into the editor of a file opened beside the grid', async () => {
  const focus = vi.fn();
  await choose('a.ts', 'Otwórz obok siatki');
  // Still loading: the editor takes the keyboard when it appears (CodeEditor).
  expect(files.treeOpen.keyboard).toBe(true);
  const unregister = files.registerEditorFocus(documentId('p', 'a.ts'), focus);
  await choose('a.ts', 'Otwórz obok siatki');
  expect(focus).toHaveBeenCalledTimes(1);
  unregister();
});
