// @vitest-environment jsdom
// The detached window (DetachedApp.tsx) on the design system (1.3.0): its title bar with the tab, the grid's "Add" menu and
// "attach back", for a grid and a file tab, and the page that stays when its tab went back.
import { act } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { axeViolations, mount, press, type Mounted } from './helpers/dom';

vi.mock('../src/renderer/src/terminals/TerminalManager', () => ({
  terminals: new Proxy({}, { get: () => () => ({ cols: 80, rows: 24 }) }),
}));
vi.mock('../src/renderer/src/components/GridView', () => ({ GridView: () => null }));
vi.mock('../src/renderer/src/components/FileEditor', () => ({ FileEditor: () => null }));

// Computed paths keep tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const base = '../src/renderer/src/';
const load = (file: string) => import(/* @vite-ignore */ `${base}${file}`);
const WINDOW = 'win-1';
const mc = { attach: vi.fn(async () => true) };
let h: any; let store: any; let files: any; let DetachedApp: any; let windowWork: any;
let mounted: Mounted | null = null;

const project = {
  id: 'p', name: 'Shop', path: 'C:/shop', color: '#3b82f6', activeTabId: 'g', archive: [],
  tabs: [{ id: 'g', name: 'Agents', layout: { cols: 2, rows: 1, areas: [0, 1].map((col) => ({ col, row: 0, colSpan: 1, rowSpan: 1 })) }, cells: ['c1', 'c2'].map((id) => ({ id, name: id, profileId: 'shell' })) }],
};
const doc = { id: 'f', projectId: 'p', relativePath: 'src/notes.txt', name: 'notes.txt', text: 'changed', savedText: 'saved', diskText: 'saved', status: 'ready', saving: false, error: null, wrap: false };
const GRID = { kind: 'grid', projectId: 'p', tabId: 'g' };
const FILE = { kind: 'file', fileId: 'f', projectId: 'p', name: 'notes.txt', reopen: { kind: 'project', projectId: 'p', relativePath: 'src/notes.txt' } };

beforeAll(async () => {
  window.history.replaceState(null, '', `?detached=${WINDOW}`);
  const answers: Record<string, unknown> = {
    platform: 'win32', isGitRepo: async () => false, on: () => () => undefined, getUsage: async () => ({ providers: [] }),
    // The window never boots on its own here: the store gets its state below.
    loadSnapshot: () => new Promise(() => undefined), cliStatus: async () => ({}),
    catalog: { list: async () => [] },
    applyStateEdit: async (edit: { id: string }) => ({ revision: 1, editId: edit.id }),
    detach: { attach: mc.attach, stay: () => undefined, work: () => undefined, take: async () => [], dismiss: async () => undefined },
  };
  vi.stubGlobal('mc', new Proxy(answers, { get: (t, key) => (key in t ? t[key as string] : async () => undefined) }));
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  h = (await import('react')).createElement;
  store = await load('store');
  files = await load('files');
  ({ DetachedApp, windowWork } = await load('components/DetachedApp'));
}, 60000);

afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  mc.attach.mockClear();
  document.body.innerHTML = '';
});

const tid = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const click = (el: Element | null) => act(async () => { (el as HTMLElement).click(); });
/** Shows the window of `target` (null: its tab went back to the main window). */
const open = async (target: unknown) => {
  store.useStore.setState((st: any) => ({
    ready: true,
    s: { ...st.s, projects: [project], activeProjectId: 'p', settings: { ...st.s.settings, language: 'pl' }, detachedWindows: target ? [{ id: WINDOW, target }] : [] },
  }));
  files.useFileStore.setState({ documents: [doc], activeFileId: 'f' });
  mounted = await mount(h(DetachedApp));
};

describe('the detached window', () => {
  it('shows its grid with the project, the plus and the way back', async () => {
    await open(GRID);
    expect([tid('detached-tab')!.textContent, tid('detached-project')!.textContent]).toEqual(['Agents', 'Shop']);
    expect(tid('detached-tab')!.getAttribute('draggable')).toBe('true');
    expect(tid('detached-attach')!.textContent).toBe('Przypnij z powrotem');
    expect(tid('detached-add')!.getAttribute('aria-label')).toBe('Dodaj');
    expect(await axeViolations(tid('detached-titlebar')!)).toEqual([]);
  });

  it('opens the menu of the plus with the agents and no other grid, and closes it on Esc, the focus back on the button', async () => {
    await open(GRID);
    tid('detached-add')!.focus();
    await click(tid('detached-add'));
    await vi.waitFor(() => expect(document.querySelector('[role="menu"]')).not.toBeNull());
    expect([...document.querySelectorAll('[role="menuitem"] .ui-menu__label')].map((el) => el.textContent)).toEqual(['Claude', 'Codex', 'Terminal']);
    await press(document.activeElement!, 'Escape');
    expect(document.querySelector('[role="menu"]')).toBeNull();
    // The focus comes back in the next frame.
    await vi.waitFor(() => expect(document.activeElement).toBe(tid('detached-add')));
  });

  it('shows a file tab with its unsaved mark, without the grid tools, and sends its document back', async () => {
    await open(FILE);
    expect([tid('detached-tab')!.textContent, tid('detached-add'), !!tid('tab-dirty')]).toEqual(['notes.txt●', null, true]);
    await click(tid('detached-attach'));
    await vi.waitFor(() => expect(mc.attach).toHaveBeenCalledTimes(1));
    const [docs, overMain] = mc.attach.mock.calls[0] as unknown as [Array<{ id: string; text: string }>, boolean];
    expect([docs[0].id, docs[0].text, overMain]).toEqual(['f', 'changed', false]);
  });

  it('reports a text that is kept nowhere by its name, not as a changed table', async () => {
    const { markUnsaved } = await load('shell/unsavedEdits');
    markUnsaved('value:file:f', true, 'Niezapisana wartość: body w orders');
    expect(windowWork()).toMatchObject({ staged: 0, typed: ['Niezapisana wartość: body w orders'] });
    markUnsaved('value:file:f', false);
    expect(windowWork()?.typed).toBeUndefined();
  });

  it('says that its tab went back, under a title bar the window can be moved by', async () => {
    await open(null);
    expect(tid('detached-gone')!.textContent).toBe('Ta karta wróciła do głównego okna.');
    expect(document.querySelector('.titlebar')).not.toBeNull();
    expect(await axeViolations(tid('detached-gone')!)).toEqual([]);
  });
});
