// 1.3.0 Library (LB-2.1): the UI state of the Library column, sending an item to cells and handing it to an agent chat, over
// the real renderer store with a stubbed window (as in test/mcpApp.notes.test.ts) and the `library` switch on.
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { libraryPayload, nextLibraryView, promptVariables } from '../src/shared/library';

vi.mock('../src/renderer/src/features', () => ({ featureOn: (id: string) => id === 'library', useFeature: (id: string) => id === 'library' }));
vi.mock('../src/renderer/src/terminals/TerminalManager', () => ({ terminals: { xterm: () => null, paste: vi.fn() } }));
vi.mock('../src/renderer/src/terminals/terminalFind', () => ({ focusedTerminalCell: () => null }));
vi.mock('../src/renderer/src/errorReport', () => ({ reportError: vi.fn() }));

let store: any;
let notesUi: any;
let libraryUi: any;
let send: any;
let chatTarget: any;
let snippetSend: any;
const branches = vi.fn(async () => ({ ok: true, data: [{ name: 'main', current: true, remote: false }] }));
const clipboardRead = vi.fn(async () => 'from clipboard');

beforeAll(async () => {
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined, removeItem: () => undefined });
  vi.stubGlobal('navigator', { languages: ['en-US'], language: 'en-US' });
  vi.stubGlobal('window', {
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
  ];
  [store, notesUi, libraryUi, send, chatTarget, snippetSend] = await Promise.all(paths.map((p) => import(/* @vite-ignore */ p)));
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
