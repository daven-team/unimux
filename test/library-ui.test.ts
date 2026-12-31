// 1.3.0 Library (LB-2.1): the UI state of the Library column, sending an item to cells and handing it to an agent chat, over
// the real renderer store with a stubbed window (as in test/mcpApp.notes.test.ts) and the `library` switch on.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { libraryPayload, nextLibraryView, promptVariables } from '../src/shared/library';
import { loadInOrder } from './helpers/load';

const features = vi.hoisted(() => ({ on: ['library'] }));
vi.mock('../src/renderer/src/features', () => ({ featureOn: (id: string) => features.on.includes(id), useFeature: (id: string) => features.on.includes(id) }));
vi.mock('../src/renderer/src/terminals/TerminalManager', () => ({ terminals: { xterm: () => null, paste: vi.fn() } }));
vi.mock('../src/renderer/src/terminals/terminalFind', () => ({ focusedTerminalCell: () => null }));
vi.mock('../src/renderer/src/errorReport', () => ({ reportError: vi.fn() }));

let store: any;
let notesUi: any;
let libraryUi: any;
let send: any;
let chatTarget: any;
let snippetSend: any;
let convExport: any;
let toastUi: any;
const branches = vi.fn(async () => ({ ok: true, data: [{ name: 'main', current: true, remote: false }] }));
const clipboardRead = vi.fn(async () => 'from clipboard');

beforeAll(async () => {
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined, removeItem: () => undefined });
  vi.stubGlobal('navigator', { languages: ['en-US'], language: 'en-US' });
  vi.stubGlobal('document', { activeElement: null, querySelector: () => null });
  vi.stubGlobal('window', { addEventListener: () => undefined,
    innerWidth: 1400,
    mc: {
      platform: 'linux',
      // Edits stay local: no acknowledgement, so the test's state is never replaced by a snapshot.
      applyStateEdit: () => new Promise(() => undefined),
      loadSnapshot: () => new Promise(() => undefined),
      on: () => () => undefined,
      clipboardRead,
      git: { branches },
    },
    setTimeout, clearTimeout,
    getSelection: () => null,
  });
  // The renderer is not part of the node tsconfig: loaded through variables, so tsc does not follow the imports.
  const paths = [
    '../src/renderer/src/store', '../src/renderer/src/notesUi', '../src/renderer/src/library/libraryUi',
    '../src/renderer/src/library/librarySend', '../src/renderer/src/library/chatTarget', '../src/renderer/src/snippetSend',
    '../src/renderer/src/convExport', '../src/renderer/src/ui/Toast',
  ];
  [store, notesUi, libraryUi, send, chatTarget, snippetSend, convExport, toastUi] = await loadInOrder((p) => import(/* @vite-ignore */ p), paths);
});

const project = (id: string, path: string) => ({ id, name: id.toUpperCase(), path, activeTabId: null, tabs: [], archive: [] });

beforeEach(() => {
  const s = store.getS();
  store.useStore.setState({
    s: {
      ...s,
      projects: [project('p', '/work/p')],
      activeProjectId: 'p',
      snippets: [{ id: 's0', name: 'old', text: 'ls', autoSend: true }],
      notes: [{ id: 'n1', name: 'One', text: 'one', updatedAt: 1 }, { id: 'n2', name: 'Two', text: 'two', updatedAt: 2 }],
    },
    ui: { ...store.getUi(), dialog: null },
  });
  libraryUi.useLibraryUi.setState({ openId: null, rename: false, fresh: false, cursor: null, query: '', filter: 'all' });
  chatTarget.setLibraryChatTarget(null);
  branches.mockClear();
  clipboardRead.mockClear();
});

describe('library view model', () => {
  it('toggles the column and opens it on notes for the notes key', () => {
    expect(nextLibraryView(false, 'all', null)).toEqual({ open: true, filter: 'all' });
    expect(nextLibraryView(true, 'all', null)).toEqual({ open: false, filter: 'all' });
    expect(nextLibraryView(true, 'all', 'notes')).toEqual({ open: true, filter: 'notes' });
    expect(nextLibraryView(true, 'notes', 'notes')).toEqual({ open: false, filter: 'notes' });
    expect(nextLibraryView(false, 'notes', 'notes')).toEqual({ open: true, filter: 'notes' });
  });
  it('fills a prompt with its values and keeps its Enter; a note goes as it is', () => {
    const p = { kind: 'prompt', snippet: { id: 'p', name: 'p', text: 'deploy {{env:dev}}', autoSend: true } } as const;
    expect(libraryPayload(p, { env: 'prod' })).toEqual({ text: 'deploy prod', autoSend: true });
    expect(libraryPayload({ kind: 'note', note: { id: 'n', name: 'n', text: 'a {{b}}', updatedAt: 0 } }, {})).toEqual({ text: 'a {{b}}', autoSend: false });
    expect(promptVariables(p.snippet, {})).toMatchObject({ values: { env: 'dev' }, preview: 'deploy dev' });
  });
  it('offers the last values, takes what was entered and leaves the built-ins for the target', () => {
    const snippet = { id: 'p', name: 'p', text: 'cd {{path}} && run {{a}} {{b:x}}', autoSend: false, values: { a: 'last' } };
    expect(promptVariables(snippet, {})).toEqual({
      vars: [{ name: 'a' }, { name: 'b', default: 'x' }], values: { a: 'last', b: 'x' }, preview: 'cd {{path}} && run last x',
    });
    expect(promptVariables(snippet, { b: 'typed', stray: 'no' }).values).toEqual({ a: 'last', b: 'typed' });
  });
});

describe('library UI state', () => {
  it('opens an item in the column and writes the 1.2.8 flags', () => {
    store.update((s: any) => ({ ...s, libraryOpen: false, notesOpen: false }));
    libraryUi.openLibraryItem('n1', { fresh: true });
    expect(libraryUi.useLibraryUi.getState()).toMatchObject({ openId: 'n1', fresh: true });
    expect(store.getS()).toMatchObject({ libraryOpen: true, notesOpen: true, snippetsOpen: false });
    libraryUi.closeLibraryItem();
    expect(libraryUi.useLibraryUi.getState()).toMatchObject({ openId: null, fresh: false, rename: false });
  });
  it('adds a prompt first and opens it for naming', () => {
    const id = libraryUi.createPrompt('p');
    expect(store.getS().snippets[0]).toMatchObject({ id, projectId: 'p', text: '', autoSend: false });
    expect(store.getS().snippets[0].updatedAt).toBeGreaterThan(0);
    expect(store.getS().snippets[1].id).toBe('s0');
    expect(libraryUi.useLibraryUi.getState()).toMatchObject({ openId: id, rename: true, fresh: true });
  });
  it('shows the column on a filter and toggles it', () => {
    store.update((s: any) => ({ ...s, libraryOpen: false, notesOpen: false }));
    libraryUi.showLibrary('notes');
    expect(store.getS()).toMatchObject({ libraryOpen: true, notesOpen: true });
    expect(libraryUi.useLibraryUi.getState().filter).toBe('notes');
    libraryUi.showLibrary('notes');
    expect(store.getS().libraryOpen).toBe(false);
    libraryUi.showLibrary(null);
    expect(store.getS().libraryOpen).toBe(true);
  });
  it('opens notes in the library while the switch is on', () => {
    notesUi.openNoteInPanel('n2');
    expect(libraryUi.useLibraryUi.getState().openId).toBe('n2');
    notesUi.closeNoteInPanel();
    expect(libraryUi.useLibraryUi.getState().openId).toBeNull();
    notesUi.filterNotesByTag('ops');
    expect(libraryUi.useLibraryUi.getState()).toMatchObject({ openId: null, query: '#ops ' });
  });
  it('hands text to the chat target, sending only auto-send prompts', async () => {
    const insert = vi.fn();
    chatTarget.setLibraryChatTarget({ threadId: 't', title: 'T', insert });
    await send.sendLibraryItemToChat({ kind: 'prompt', snippet: { id: 'p', name: 'p', text: 'run tests', autoSend: true } });
    await send.sendLibraryItemToChat({ kind: 'note', note: { id: 'n', name: 'n', text: 'context', updatedAt: 0 } });
    expect(insert.mock.calls).toEqual([['run tests', { send: true }], ['context', { send: false }]]);
    chatTarget.setLibraryChatTarget(null);
    expect(await send.sendLibraryItemToChat({ kind: 'note', note: { id: 'n', name: 'n', text: 'x', updatedAt: 0 } })).toBe(false);
  });
  it('sends a picked prompt to the chat in Agent mode only, and with Shift to the cells in both', async () => {
    const insert = vi.fn();
    chatTarget.setLibraryChatTarget({ threadId: 't', title: 'T', insert });
    const snippet = { id: 'p', name: 'p', text: 'run tests', autoSend: false };
    features.on = ['library', 'agentMode'];
    const pick = async (appMode: string, isForAll: boolean) => {
      store.update((s: any) => ({ ...s, settings: { ...s.settings, appMode } }));
      send.sendPrompt(snippet, isForAll);
      await new Promise((done) => { setTimeout(done, 0); });
      return insert.mock.calls.length;
    };
    const toasts = toastUi.toastRows().length;
    expect([await pick('agent', false), toastUi.toastRows().length]).toEqual([1, toasts]);
    // Without a grid the cells answer with a toast.
    expect([await pick('agent', true), toastUi.toastRows().length]).toEqual([1, toasts + 1]);
    expect(await pick('cli', false)).toBe(1);
    features.on = ['library'];
  });
  it('fills a prompt for the chat from the active project without a dialog when every value is given', async () => {
    const insert = vi.fn();
    chatTarget.setLibraryChatTarget({ threadId: 't', title: 'T', insert });
    const snippet = { id: 'p', name: 'p', text: 'on {{branch}} in {{project}} ({{path}}): {{task}}', autoSend: false };
    expect(await send.sendLibraryItemToChat({ kind: 'prompt', snippet }, { task: 'fix it' })).toBe(true);
    expect(insert).toHaveBeenCalledWith('on main in P (/work/p): fix it', { send: false });
    expect(branches).toHaveBeenCalledWith('p', {});
    expect(store.getUi().dialog).toBeNull();
  });
});

describe('the order of the list', () => {
  afterEach(() => { vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined, removeItem: () => undefined }); });
  const startWith = async (kept: Record<string, string>) => {
    vi.stubGlobal('localStorage', { getItem: (key: string) => kept[key] ?? null, setItem: () => undefined, removeItem: () => undefined });
    vi.resetModules();
    const path = '../src/renderer/src/library/libraryUi';
    return (await import(/* @vite-ignore */ path)).useLibraryUi.getState().sort;
  };
  it('starts with the order the notes had in 1.2.8 until another is chosen', async () => {
    expect(await startWith({})).toBe('manual');
    expect(await startWith({ 'mc-notes-sort-v1': 'name' })).toBe('name');
    expect(await startWith({ 'mc-notes-sort-v1': 'name', 'mc-library-sort-v1': 'manual' })).toBe('manual');
  });
});

describe('note limits', () => {
  const toasts = () => toastUi.toastRows().map((t: { text: string }) => t.text);
  const fill = (count: number) => store.update((s: any) => ({ ...s, notes: Array.from({ length: count }, (_, i) => ({ id: `x${i}`, name: `x${i}`, text: '', updatedAt: 1 })) }));
  const file = (name: string, text: string) => new File([text], name);
  beforeEach(() => { toastUi.toastRows().forEach((t: { id: number }) => toastUi.dismissToast(t.id)); });

  it('refuses a new note when the notes are full, so the last one stays', () => {
    fill(500);
    const before = store.getS().notes;
    notesUi.createNote();
    notesUi.createNote('meeting');
    window.getSelection = () => ({ toString: () => 'picked' }) as unknown as Selection;
    notesUi.captureSelectionToNote();
    expect(convExport.saveExportAsNote({ title: 'Talk' }, '# Talk')).toBe(false);
    expect(store.getS().notes).toBe(before);
    expect(libraryUi.useLibraryUi.getState().openId).toBeNull();
    expect(toasts().at(-1)).toBe('Notes are limited to 500. Delete a note to add a new one.');
  });
  it('imports files up to the limit and says what was left out', async () => {
    fill(499);
    await notesUi.importNoteFiles([file('a.md', 'a'), file('b.md', 'b')]);
    expect(store.getS().notes).toHaveLength(500);
    expect(store.getS().notes[0]).toMatchObject({ name: 'a', text: 'a' });
    expect(toasts().at(-1)).toBe('Imported notes: 1. Skipped files: 1. Notes are limited to 500. Delete a note to add a new one.');
  });
  it('skips a file too long for a note instead of keeping its beginning', async () => {
    await notesUi.importNoteFiles([file('long.md', 'x'.repeat(200_001)), file('ok.md', 'y\r\n'.repeat(100_000))]);
    expect(store.getS().notes.map((n: any) => n.name)).toEqual(['ok', 'One', 'Two']);
    expect(store.getS().notes[0].text).toHaveLength(200_000);
    expect(toasts().at(-1)).toBe('Imported notes: 1. Skipped files: 1. Files too long for a note (200,000 characters at most): 1.');
    await notesUi.importNoteFiles([file('huge.txt', 'x'.repeat(1024 * 1024 + 1))]);
    expect(store.getS().notes).toHaveLength(3);
    expect(toasts().at(-1)).toBe('Files too long for a note (200,000 characters at most): 1.');
  });
  it('skips a file whose name is too long for a note instead of cutting it', async () => {
    const long = 'n'.repeat(121);
    await notesUi.importNoteFiles([file(`${long}.md`, 'a'), file(`${'m'.repeat(120)}.md`, 'b')]);
    expect(store.getS().notes.map((n: any) => n.name)).toEqual(['m'.repeat(120), 'One', 'Two']);
    const reason = 'Files with a name too long for a note (120 characters at most): 1. Shorten the names and try again.';
    expect(toasts().at(-1)).toBe(`Imported notes: 1. Skipped files: 1. ${reason}`);
    await notesUi.importNoteFiles([file(`${long}.txt`, 'a')]);
    expect(store.getS().notes).toHaveLength(3);
    expect(toasts().at(-1)).toBe(reason);
  });
  it('refuses a selection too long for a note', () => {
    window.getSelection = () => ({ toString: () => 'x'.repeat(200_000) }) as unknown as Selection;
    notesUi.captureSelectionToNote();
    expect(store.getS().notes).toHaveLength(2);
    expect(toasts().at(-1)).toContain('The selected text is too long for a note');
  });
});

describe('values dialog', () => {
  it('skips the dialog only when every value is entered and the clipboard is not used', async () => {
    const texts = await snippetSend.fillSnippetForChat({ id: 'q', name: 'q', text: 'say {{a}}', autoSend: false }, { a: 'hi' });
    expect(texts).toBe('say hi');
    expect(store.getUi().dialog).toBeNull();
    // The clipboard is never sent unseen: the dialog opens (prefilled with what was entered) even when every value is given.
    void snippetSend.fillSnippetForChat({ id: 'q', name: 'q', text: '{{a}} {{clipboard}}', autoSend: false }, { a: 'hi' });
    await vi.waitFor(() => expect(store.getUi().dialog).not.toBeNull());
    const dialog = store.getUi().dialog;
    expect(dialog.fields.find((v: { name: string }) => v.name === 'a').value).toBe('hi');
    expect(dialog.fields.find((v: { name: string }) => v.name === 'clipboard').value).toBe('from clipboard');
    expect(clipboardRead).toHaveBeenCalled();
  });
  it('opens the dialog prefilled when a value is missing', async () => {
    void snippetSend.fillSnippetForChat({ id: 'q', name: 'q', text: '{{a}} {{b}}', autoSend: false }, { a: 'hi' });
    await vi.waitFor(() => expect(store.getUi().dialog).not.toBeNull());
    expect(store.getUi().dialog.fields).toEqual([{ name: 'a', value: 'hi' }, { name: 'b', value: '' }]);
  });
});
