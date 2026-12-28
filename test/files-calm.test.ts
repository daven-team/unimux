// @vitest-environment jsdom
// The files: one head with the project, "+" and "..."; the bin takes a file without a question unless it would not take it.
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount, type Mounted } from './helpers/dom';

const load = (path: string) => import(/* @vite-ignore */ `../src/renderer/src/${path}`);
const entry = (path: string) => ({ name: path, path, kind: 'file' });
let h: any; let store: any; let explorer: any; let panels: any; let panel: any; let ui: any; let m: Mounted;
let names: string[]; let toastRows: any;
let answer: (isConfirmed: boolean) => any;
const rename = vi.fn(async (_: string, path: string, name: string) => {
  names = names.map((at) => (at === path ? name : at));
  return { ok: true, from: path, to: name };
});
const plain = async (_: string, paths: string[], isConfirmed: boolean) => {
  const result = answer(isConfirmed);
  if (result.ok) names = names.filter((name) => !paths.includes(name));
  return result.ok ? { ok: true, trashed: paths, failed: [] } : result;
};
const remove = vi.fn(plain);
let clipboard = '';
const transfer = vi.fn(async (_: string, { paths }: { paths: string[] }) => ({ ok: true, done: paths.map((from) => ({ from, to: `lib/${from}` })), failed: [], skipped: [], notes: [] }));
beforeAll(async () => {
  const mc: Record<string, unknown> = {
    platform: 'win32', features: async () => ({ agentMode: true }), on: () => () => undefined, deleteProjectEntries: remove, renameProjectEntry: rename,
    clipboardWrite: (text: string) => { clipboard = text; }, clipboardRead: async () => clipboard, transferProjectEntries: transfer,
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
  toastRows = await load('ui/Toast');
  store.useStore.setState((st: any) => ({ s: { ...st.s, activeProjectId: 'p', projects: [{ id: 'p', name: 'Sklep', path: 'C:/sklep', templates: [], cells: [], grids: [] }], settings: { ...st.s.settings, language: 'pl' } } }));
}, 120_000);
beforeEach(async () => {
  names = ['a.ts', 'b.ts', 'c.ts'];
  answer = () => ({ ok: true });
  remove.mockClear();
  rename.mockClear();
  toastRows.clearToasts();
  explorer.useExplorer.setState({ selection: {}, undo: [] });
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
    expect([...tid('explorer-actions')!.querySelectorAll('button')].map((el) => el.dataset.testid)).toEqual(['explorer-new', 'explorer-more']);
    expect(await menuIds('explorer-new')).toEqual(['new-file', 'new-folder']);
    expect(await menuIds('explorer-more')).toEqual(expect.arrayContaining(['find', 'toggle-all', 'refresh', 'open-folder', 'open-project', 'copy-path']));
  });

  it('is the head of the right panel too', async () => {
    const { RightPanel } = await load('shell/RightPanel');
    const right = await load('shell/rightPanelStore');
    await (await load('features')).loadFeatures();
    store.update((s: any) => ({ ...s, settings: { ...s.settings, appMode: 'agent' } }));
    try {
      m = await mount(h('div', null, h(ui.ContextMenuHost), h(RightPanel)));
      await act(async () => { right.openRight('files'); });
      await settle();
      expect(tid('right-panel-title')!.textContent).toBe('Sklep');
      expect([...document.querySelectorAll('.right-panel__head button')].map((el) => (el as HTMLElement).dataset.testid)).toEqual(['explorer-new', 'explorer-more', 'right-panel-close']);
      expect(document.querySelectorAll('h2, h3')).toHaveLength(1);
    } finally { store.update((s: any) => ({ ...s, settings: { ...s.settings, appMode: 'cli' } })); }
  });
});

describe('moving to the bin', () => {
  const start = async (path: string) => {
    m = await mount(h('div', null, h(ui.ContextMenuHost), h(panel.FilesPanel)));
    await vi.waitFor(async () => { await settle(); expect(row(path)).not.toBeNull(); });
    await act(async () => { row(path)!.focus(); explorer.selectPaths('p', [path], path); });
  };
  const choosePath = (path: string) => act(async () => { row(path)!.focus(); explorer.selectPaths('p', [path], path); });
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

  it.each([['noBin', 'Usunąć na stałe?', 'Usuń na stałe'], ['repo', 'Przenieść do kosza?', 'Przenieś do kosza'], ['large', 'Przenieść do kosza?', 'Przenieś do kosza']])('asks when the system says %s', async (reason, title, button) => {
    answer = (isConfirmed) => isConfirmed ? { ok: true } : { ok: false, code: 'ask', reason, paths: ['a.ts'] };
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

  const toasts = () => toastRows.toastRows().map((toast: { text: string }) => toast.text);
  const answerDialog = async (value: string) => { await act(async () => { store.getUi().dialog.onChoose(value); }); await settle(); };

  it('names only what the bin does not take, and says afterwards where each of them is', async () => {
    answer = (isConfirmed) => isConfirmed ? { ok: true } : { ok: false, code: 'ask', reason: 'noBin', paths: ['c.ts'] };
    await start('a.ts');
    await act(async () => { explorer.selectPaths('p', ['a.ts', 'b.ts', 'c.ts'], 'a.ts'); });
    await press();
    await settle();
    expect(store.getUi().dialog.body).toBe('Kosz tego nie przyjmie: c.ts. Tego nie da się cofnąć.');
    await answerDialog('go');
    expect(toasts()).toEqual(['Usunięto na stałe: c.ts\nW koszu: a.ts, b.ts']);
  });

  it('says how many there are when that is the reason to ask', async () => {
    const many = Array.from({ length: 24 }, (_, i) => `f${i}.ts`);
    answer = () => ({ ok: false, code: 'ask', reason: 'many', paths: many });
    await start('a.ts');
    await press();
    await settle();
    expect(store.getUi().dialog.title).toBe('Przenieść do kosza 24 elementy?');
    await answerDialog('');
  });

  describe('while the bin is slow', () => {
    let finish: Array<() => void> = [];
    const slow = async (_: string, paths: string[], isConfirmed: boolean) => {
      await new Promise<void>((done) => { finish.push(done); });
      names = names.filter((name) => !paths.includes(name));
      return { ok: true, trashed: paths, failed: [], isConfirmed };
    };
    beforeEach(() => { finish = []; names = ['a.ts', 'b.ts', 'c.ts', 'z.ts']; remove.mockImplementation(slow as any); });
    afterEach(() => { remove.mockReset(); remove.mockImplementation(plain); });
    const next = async () => { await vi.waitFor(() => expect(finish).toHaveLength(1)); await act(async () => { finish.pop()!(); }); await settle(); };


    it('leaves the user on the file chosen meanwhile, and deletes that one with the next press', async () => {
      await start('a.ts');
      await press();
      // The same key again is the same file.
      await press();
      await choosePath('z.ts');
      await press();
      await next();
      expect(explorer.selectedPaths('p')).toEqual(['z.ts']);
      await next();
      await vi.waitFor(async () => { await settle(); expect(row('z.ts')).toBeNull(); });
      expect(remove.mock.calls.map((call) => call[1])).toEqual([['a.ts'], ['z.ts']]);
      expect(names).toEqual(['b.ts', 'c.ts']);
      expect(explorer.selectedPaths('p')).toEqual(['c.ts']);
    });
  });

  it('never undoes an older rename for a delete', async () => {
    await start('b.ts');
    await act(async () => { await explorer.renameEntry('p', 'a.ts', 'renamed.ts'); });
    await choosePath('b.ts');
    await press();
    await vi.waitFor(async () => { await settle(); expect(row('b.ts')).toBeNull(); });
    expect(toasts()).toEqual(['W koszu: b.ts']);
    await act(async () => { await explorer.undoLast('p'); });
    expect(rename).toHaveBeenCalledTimes(1);
    expect(toasts().at(-1)).toBe('Te pliki są w koszu systemowym, przywrócisz je stamtąd: b.ts');
    // What came before it is still there to undo, by name.
    await act(async () => { await explorer.undoLast('p'); });
    expect(rename.mock.calls.at(-1)).toEqual(['p', 'renamed.ts', 'a.ts']);
    expect(toasts().at(-1)).toBe('Cofnięto: a.ts');
  });
});

describe('pasting files', () => {
  const toasts = () => toastRows.toastRows().map((toast: { text: string }) => toast.text);
  beforeEach(() => { transfer.mockClear(); });

  it('says that the clipboard holds something else since, and the file no longer looks cut', async () => {
    m = await mount(h('div', null, h(ui.ContextMenuHost), h(panel.FilesPanel)));
    await vi.waitFor(async () => { await settle(); expect(row('a.ts')).not.toBeNull(); });
    const canPaste = async () => {
      await act(async () => { row('b.ts')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })); });
      const item = document.querySelector<HTMLElement>('[data-action="paste"]')!;
      const isOn = item.getAttribute('aria-disabled') !== 'true' && !item.hasAttribute('disabled');
      await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
      return isOn;
    };
    act(() => { explorer.copyToClipboard('p', ['a.ts'], 'cut'); });
    expect([row('a.ts')!.className.includes('cut'), await canPaste()]).toEqual([true, true]);
    clipboard = 'C:/sklep/b.ts';
    await act(async () => { await explorer.pasteInto('p', 'lib'); });
    expect([transfer.mock.calls.length, toasts()]).toEqual([0, ['W schowku jest już coś innego. Skopiuj albo wytnij pliki jeszcze raz.']]);
    expect([row('a.ts')!.className.includes('cut'), await canPaste()]).toEqual([false, false]);
  });

  it('says that files of another project stay in theirs, and keeps them for it', async () => {
    explorer.copyToClipboard('p', ['a.ts'], 'cut');
    await explorer.pasteInto('other', '');
    expect([transfer.mock.calls.length, toasts()]).toEqual([0, ['Te pliki wkleisz tylko w ich projekcie.']]);
    await explorer.pasteInto('p', 'lib');
    expect(transfer).toHaveBeenCalledWith('p', expect.objectContaining({ kind: 'move', paths: ['a.ts'], destination: 'lib' }));
  });
});
