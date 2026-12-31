// 1.3.0 Library (LB-2.3): the item menu shared by the card, the editor in the column and the item's tab, and the strip tabs
// that follow prompts as they follow notes, over the real renderer store with the window stubs of test/library-ui.test.ts.
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { editLibraryItem, findLibraryItem, removeLibraryItem, type LibraryItem } from '../src/shared/library';
import type { AppState, Snippet } from '../src/shared/types';
import { loadInOrder } from './helpers/load';

vi.mock('../src/renderer/src/features', () => ({ featureOn: (id: string) => id === 'library', useFeature: (id: string) => id === 'library' }));
vi.mock('../src/renderer/src/terminals/TerminalManager', () => ({ terminals: { xterm: () => null, paste: vi.fn() } }));
vi.mock('../src/renderer/src/terminals/terminalFind', () => ({ focusedTerminalCell: () => null }));
vi.mock('../src/renderer/src/errorReport', () => ({ reportError: vi.fn() }));

/** The structural shape of a menu row the test reads (the renderer's MenuItem type is outside the node tsconfig). */
type MenuItem = { id?: string; label?: string; disabled?: boolean; checked?: boolean; onSelect?: () => void; submenu?: MenuItem[] } | { separator: true } | { header: string } | { colors: readonly string[] };

let store: any;
let menu: any;
let files: any;
let libraryUi: any;
let chatTarget: any;
let editorMod: any;
let react: any;
let server: any;
let toastUi: any;
const clipboardWrite = vi.fn();

beforeAll(async () => {
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined, removeItem: () => undefined });
  vi.stubGlobal('navigator', { languages: ['en-US'], language: 'en-US' });
  vi.stubGlobal('document', { activeElement: null, documentElement: { lang: 'pl' }, querySelector: () => null });
  vi.stubGlobal('window', { addEventListener: () => undefined,
    mc: {
      platform: 'linux',
      // Edits stay local: no acknowledgement, so the test's state is never replaced by a snapshot.
      applyStateEdit: () => new Promise(() => undefined),
      loadSnapshot: () => new Promise(() => undefined),
      on: () => () => undefined,
      clipboardWrite,
    },
    setTimeout, clearTimeout,
    getSelection: () => null,
  });
  // The renderer is not part of the node tsconfig: loaded through variables, so tsc does not follow the imports.
  const paths = [
    '../src/renderer/src/store', '../src/renderer/src/library/libraryMenu', '../src/renderer/src/files',
    '../src/renderer/src/library/libraryUi', '../src/renderer/src/library/chatTarget', '../src/renderer/src/notesUi',
  ];
  [store, menu, files, libraryUi, chatTarget] = await loadInOrder((p) => import(/* @vite-ignore */ p), paths);
  const editorPath = '../src/renderer/src/library/LibraryEditor';
  editorMod = await import(/* @vite-ignore */ editorPath);
  const toastPath = '../src/renderer/src/ui/Toast';
  toastUi = await import(/* @vite-ignore */ toastPath);
  react = await import('react');
  server = await import('react-dom/server');
});

const project = (id: string) => ({ id, name: id.toUpperCase(), path: `/work/${id}`, activeTabId: null, tabs: [], archive: [] });

beforeEach(() => {
  const s = store.getS();
  store.useStore.setState({
    s: {
      ...s,
      projects: [project('p')],
      activeProjectId: 'p',
      snippets: [{ id: 'p1', name: 'Deploy', text: 'npm run deploy', autoSend: true }],
      notes: [{ id: 'n1', name: 'Plan', text: 'plan #ops', updatedAt: 1 }],
    },
    ui: { ...store.getUi(), dialog: null },
  });
  files.useFileStore.setState({ documents: [], activeFileId: null });
  libraryUi.useLibraryUi.setState({ openId: null, rename: false, fresh: false, cursor: null, query: '', filter: 'all' });
  chatTarget.setLibraryChatTarget(null);
  clipboardWrite.mockClear();
});

const ids = (items: MenuItem[]) => items.flatMap((i) => ('id' in i && i.id ? [i.id] : []));
const entry = (items: MenuItem[], id: string): any => items.find((i) => 'id' in i && i.id === id);
const pick = (item: LibraryItem, id: string) => entry(menu.libraryMenuItems(item, { place: 'card' }), id).onSelect();

describe('library item menu', () => {
  it('offers the same actions for both kinds, plus export for notes and icons for prompts', () => {
    const s = store.getS();
    const p = findLibraryItem(s, 'p1')!;
    const n = findLibraryItem(s, 'n1')!;
    expect(ids(menu.libraryMenuItems(p, { place: 'card' }))).toEqual(expect.arrayContaining(['open-tab', 'pin', 'duplicate', 'copy', 'send-cell', 'send-all', 'send-chat', 'convert', 'icon', 'scope', 'delete']));
    expect(ids(menu.libraryMenuItems(n, { place: 'card' }))).toContain('export');
    expect(ids(menu.libraryMenuItems(n, { place: 'card' }))).not.toContain('icon');
    expect(ids(menu.libraryMenuItems(p, { place: 'card' }))).not.toContain('export');
    expect(menu.libraryMenuItems(p, { place: 'card' }).find((i: any) => i.id === 'send-chat').disabled).toBe(true);
  });

  it('offers open, rename and moves only when asked, and the way back to the column in a tab', () => {
    const p = findLibraryItem(store.getS(), 'p1')!;
    const bare = ids(menu.libraryMenuItems(p, { place: 'card' }));
    for (const id of ['open', 'rename', 'move-up', 'move-down', 'show-panel']) expect(bare).not.toContain(id);
    const full = ids(menu.libraryMenuItems(p, { place: 'tab', onOpen() {}, onRename() {}, onMoveUp() {}, onMoveDown() {} }));
    expect(full).toEqual(expect.arrayContaining(['open', 'rename', 'move-up', 'move-down', 'show-panel']));
    expect(full).not.toContain('open-tab');
  });

  it('converts and duplicates through the menu', () => {
    pick(findLibraryItem(store.getS(), 'n1')!, 'convert');
    expect(findLibraryItem(store.getS(), 'n1')!.kind).toBe('prompt');
    pick(findLibraryItem(store.getS(), 'p1')!, 'duplicate');
    const ids2 = store.getS().snippets.map((x: Snippet) => x.id);
    expect(ids2[ids2.indexOf('p1') + 1]).not.toBe('p1');
    expect(store.getS().snippets[ids2.indexOf('p1') + 1]).toMatchObject({ name: 'Deploy (2)', text: 'npm run deploy', autoSend: true });
  });

  it('refuses to make a note of a prompt when the notes are full', () => {
    const notes = Array.from({ length: 500 }, (_, i) => ({ id: `x${i}`, name: `x${i}`, text: '', updatedAt: 1 }));
    store.update((s: AppState) => ({ ...s, notes }));
    pick(findLibraryItem(store.getS(), 'p1')!, 'convert');
    expect(findLibraryItem(store.getS(), 'p1')!.kind).toBe('prompt');
    expect(store.getS().notes).toHaveLength(500);
  });

  it('refuses to make a note of a prompt that would not fit in one, and says why', () => {
    const toasts = () => toastUi.toastRows().map((t: { text: string }) => t.text);
    const set = (patch: Partial<Snippet>) => store.update((s: AppState) => ({ ...s, snippets: [{ id: 'p1', name: 'Log', text: 'x', autoSend: false, ...patch }] }));
    const text = 'x'.repeat(200_000);
    for (const [patch, said] of [[{ text: `${text}x` }, 'This prompt is too long'], [{ text, tags: ['ops'] }, 'This prompt is too long'], [{ name: 'n'.repeat(121) }, 'The name of this prompt is too long']] as const) {
      set(patch as Partial<Snippet>);
      toastUi.toastRows().forEach((t: { id: number }) => toastUi.dismissToast(t.id));
      const before = store.getS().snippets[0];
      expect(menu.convertLibraryItemUi('p1')).toBeNull();
      expect(store.getS().snippets[0]).toBe(before);
      expect(store.getS().notes).toHaveLength(1);
      expect(toasts().at(-1)).toContain(said);
    }
  });

  it('keeps the item open in the column when converting gives it a new id', () => {
    const long = 'q'.repeat(80);
    store.update((s: AppState) => ({ ...s, snippets: [{ id: long, name: 'Long', text: 'x', autoSend: false }, ...s.snippets] }));
    libraryUi.openLibraryItem(long);
    const next = menu.convertLibraryItemUi(long);
    expect(next).not.toBe(long);
    expect(findLibraryItem(store.getS(), next)!.kind).toBe('note');
    expect(libraryUi.useLibraryUi.getState().openId).toBe(next);
  });

  it('keeps the item in both the column and its tab when converting gives it a new id', () => {
    const long = 'r'.repeat(80);
    store.update((s: AppState) => ({ ...s, snippets: [{ id: long, name: 'Long', text: 'x', autoSend: false }, ...s.snippets] }));
    files.openNoteDocument(long, 'Long', '');
    libraryUi.openLibraryItem(long);
    const next = menu.convertLibraryItemUi(long);
    expect(next).not.toBe(long);
    expect(libraryUi.useLibraryUi.getState().openId).toBe(next);
    expect(files.useFileStore.getState().documents.some((d: any) => d.note?.noteId === next)).toBe(true);
  });

  it('pins, scopes, sets an icon and copies through the menu', () => {
    pick(findLibraryItem(store.getS(), 'p1')!, 'pin');
    expect(store.getS().snippets[0].pinned).toBe(true);
    pick(findLibraryItem(store.getS(), 'p1')!, 'scope');
    expect(store.getS().snippets[0].projectId).toBe('p');
    pick(findLibraryItem(store.getS(), 'p1')!, 'scope');
    expect(store.getS().snippets[0].projectId).toBeUndefined();
    const icons = entry(menu.libraryMenuItems(findLibraryItem(store.getS(), 'p1')!, { place: 'card' }), 'icon').submenu;
    expect(icons.length).toBe(menu.SNIPPET_EMOJIS.length + 1);
    icons[0].onSelect();
    expect(store.getS().snippets[0].icon).toBe(menu.SNIPPET_EMOJIS[0]);
    entry(menu.libraryMenuItems(findLibraryItem(store.getS(), 'p1')!, { place: 'card' }), 'icon').submenu.at(-1).onSelect();
    expect(store.getS().snippets[0].icon).toBeUndefined();
    pick(findLibraryItem(store.getS(), 'n1')!, 'copy');
    expect(clipboardWrite).toHaveBeenCalledWith('plan #ops');
  });

  it('asks before deleting', async () => {
    pick(findLibraryItem(store.getS(), 'p1')!, 'delete');
    await vi.waitFor(() => expect(store.getUi().dialog).not.toBeNull());
    expect(store.getUi().dialog.title).toBe('Delete “Deploy”?');
    expect(findLibraryItem(store.getS(), 'p1')).not.toBeNull();
  });

  it('closes the tab of a deleted prompt and renames it with its prompt', () => {
    files.openNoteDocument('p1', 'p1', '');
    store.update((s: AppState) => editLibraryItem(s, 'p1', { name: 'Renamed' }, 1));
    expect(files.useFileStore.getState().documents.find((d: any) => d.note?.noteId === 'p1').name).toBe('Renamed');
    store.update((s: AppState) => removeLibraryItem(s, 'p1'));
    expect(files.useFileStore.getState().documents.some((d: any) => d.note?.noteId === 'p1')).toBe(false);
  });

  it('opens a prompt in a tab named after it and goes back to the column from there', () => {
    const p = findLibraryItem(store.getS(), 'p1')!;
    entry(menu.libraryMenuItems(p, { place: 'card' }), 'open-tab').onSelect();
    expect(files.useFileStore.getState().documents.find((d: any) => d.note?.noteId === 'p1').name).toBe('Deploy');
    entry(menu.libraryMenuItems(p, { place: 'tab' }), 'show-panel').onSelect();
    expect(libraryUi.useLibraryUi.getState().openId).toBe('p1');
  });
});

describe('library editor', () => {
  const render = (id: string, variant: 'panel' | 'tab' = 'panel') =>
    server.renderToStaticMarkup(react.createElement(editorMod.LibraryEditor, { item: findLibraryItem(store.getS(), id), variant, ...(variant === 'panel' ? { onBack() {} } : {}) }));

  it('edits a prompt with its tags, the send flag, its variables and the filled text', () => {
    store.update((s: AppState) => ({ ...s, snippets: [{ id: 'p1', name: 'Deploy', text: 'deploy {{env:dev}}', autoSend: true, tags: ['ops', 'db'] }] }));
    const out = render('p1');
    expect(out).toContain('data-testid="library-editor"');
    expect(out).toContain('data-kind="prompt"');
    expect(out).toMatch(/data-testid="library-tags"[^>]*value="ops, db"|value="ops, db"[^>]*data-testid="library-tags"/);
    expect(out).toMatch(/aria-checked="true"[^>]*data-testid="library-autosend"|data-testid="library-autosend"[^>]*aria-checked="true"/);
    expect(out).toMatch(/data-testid="library-var-env"/);
    expect(out).toContain('deploy dev');
    expect(out).toContain('data-testid="library-send-cell"');
    expect(out).toContain('data-testid="library-back"');
    expect(out).toContain('data-testid="library-open-tab"');
    // One button to send with, the other places are in the menu beside it.
    expect(out).toContain('data-testid="library-send-more"');
    // The chat button waits for the agent mode switch.
    expect(out).not.toContain('library-send-chat');
  });

  it('edits a note without the prompt rows and offers the way back to the column in a tab', () => {
    const out = render('n1', 'tab');
    expect(out).toContain('data-kind="note"');
    expect(out).not.toContain('library-autosend');
    expect(out).not.toContain('library-vars');
    expect(out).not.toContain('library-back');
    expect(out).toContain('aria-label="Show in the library"');
    expect(out).toContain('note-mode-split');
  });
});
