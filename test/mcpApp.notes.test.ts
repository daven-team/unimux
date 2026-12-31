// 1.2.8 MCP app tools: the main window's `notes` and `files` actions (src/renderer/src/mcpApp/notes.ts, files.ts) over the
// real renderer store with a stubbed window: the same shared functions the Library panel, the editor and a file drop use.
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { NOTE_LIMITS } from '../src/shared/notes';
import { documentId } from '../src/shared/fileOps';
import type { Note } from '../src/shared/types';
import { loadInOrder } from './helpers/load';

vi.mock('../src/renderer/src/terminals/TerminalManager', () => ({ terminals: { xterm: () => null } }));
vi.mock('../src/renderer/src/terminals/terminalFind', () => ({ focusedTerminalCell: () => null }));
vi.mock('../src/renderer/src/errorReport', () => ({ reportError: vi.fn() }));

type Handler = (args: Record<string, unknown>, ctx: { cellId: string; projectId: string | null }) => Promise<unknown>;
type Handlers = Record<string, Handler>;
let store: any;
let libraryUi: any;
let files: any; let toastUi: any;
let split: any;
let notes: Handlers;
let fileActions: Handlers;
const kinds = new Map<string, 'dir' | 'file'>();

beforeAll(async () => {
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined, removeItem: () => undefined });
  vi.stubGlobal('navigator', { languages: ['en-US'], language: 'en-US' });
  vi.stubGlobal('window', {
    innerWidth: 1400,
    mc: {
      platform: 'linux',
      // Edits stay local: no acknowledgement, so the test's state is never replaced by a snapshot.
      applyStateEdit: () => new Promise(() => undefined),
      loadSnapshot: () => new Promise(() => undefined),
      on: () => () => undefined,
      pathKinds: async (paths: string[]) => paths.map((p) => kinds.get(p) ?? null),
      readProjectFile: async () => ({ kind: 'text', text: 'export {};\n', size: 11, truncated: false }),
      statProjectFile: async () => null,
      localFs: { readFile: async () => ({ kind: 'text', text: 'local\n', size: 6, truncated: false }), statFile: async () => null },
    },
    setTimeout, clearTimeout,
    getSelection: () => null,
  });
  // The renderer is not part of the node tsconfig: loaded through variables, so tsc does not follow the imports.
  const paths = ['../src/renderer/src/store', '../src/renderer/src/library/libraryUi', '../src/renderer/src/files', '../src/renderer/src/splitView', '../src/renderer/src/mcpApp/notes', '../src/renderer/src/mcpApp/files', '../src/renderer/src/ui/Toast'];
  [store, libraryUi, files, split, { notesActions: notes }, { filesActions: fileActions }, toastUi] = await loadInOrder((p) => import(/* @vite-ignore */ p), paths);
});

const project = (id: string, path: string) => ({ id, name: id.toUpperCase(), path, activeTabId: null, tabs: [], archive: [] });
const ctx = { cellId: 'c1', projectId: 'p1' };

beforeEach(() => {
  const s = store.getS();
  store.useStore.setState({
    s: {
      ...s,
      projects: [project('p1', '/work/p1'), project('p2', '/work/p2')],
      activeProjectId: 'p1',
      notesOpen: false,
      libraryOpen: false,
      notes: [
        { id: 'g1', name: 'Global', text: 'line one\nline two\nline three', updatedAt: 1 },
        { id: 'n2', name: 'Other', text: 'other', projectId: 'p2', color: '#112233', updatedAt: 2 },
      ],
    },
  });
  files.useFileStore.setState({ documents: [], activeFileId: null });
  split.useSplitStore.setState({ on: false });
  kinds.clear();
});

const noteById = (id: string): Note | undefined => store.getS().notes.find((n: Note) => n.id === id);

describe('notes', () => {
  it('create_note_current_project_resolves_to_caller', async () => {
    const r = await notes.create({ action: 'create', name: 'Deploy steps', text: '1. build', projectId: 'current', language: 'ts' }, ctx) as { noteId: string; projectId: string };
    expect(r.projectId).toBe('p1');
    const note = noteById(r.noteId)!;
    expect(note).toMatchObject({ name: 'Deploy steps', text: '1. build', projectId: 'p1', language: 'typescript' });
    // Like the panel's new notes: first in the list, the user's focus untouched.
    expect(store.getS().notes[0].id).toBe(r.noteId);
    expect(libraryUi.useLibraryUi.getState().openId).toBeNull();
    // Without projectId a note is global; Markdown is the default (no field).
    const g = await notes.create({ action: 'create', name: 'G', text: '', language: 'markdown' }, ctx) as { noteId: string };
    expect(noteById(g.noteId)!.projectId).toBeUndefined();
    expect(noteById(g.noteId)!.language).toBeUndefined();
    await expect(notes.create({ action: 'create', name: 'X', text: '', projectId: 'current' }, { cellId: 'c1', projectId: null })).rejects.toThrow('no project');
    await expect(notes.create({ action: 'create', name: 'X', text: '', projectId: 'nope' }, ctx)).rejects.toThrow('Project not found: nope.');
    await expect(notes.create({ action: 'create', name: 'X', text: '', language: 'klingon' }, ctx)).rejects.toThrow('Unknown language "klingon"');
  });

  it('refuses a note over the limit of the panel', async () => {
    const many = Array.from({ length: NOTE_LIMITS.count }, (_, i) => ({ id: `m${i}`, name: `M${i}`, text: '', updatedAt: 0 }));
    store.useStore.setState({ s: { ...store.getS(), notes: many } });
    await expect(notes.create({ action: 'create', name: 'One more', text: '' }, ctx)).rejects.toThrow(`note limit (${NOTE_LIMITS.count})`);
  });

  it('append_respects_note_limit', async () => {
    store.useStore.setState({ s: { ...store.getS(), notes: [...store.getS().notes, { id: 'big', name: 'Big', text: 'a'.repeat(199_990), updatedAt: 0 }] } });
    const r = await notes.append({ action: 'append', noteId: 'big', text: 'b'.repeat(20) }, ctx);
    expect(r).toEqual({ noteId: 'big', chars: NOTE_LIMITS.text, truncated: true });
    const text = noteById('big')!.text;
    expect(text.length).toBe(200_000);
    expect(text.slice(199_990, 199_992)).toBe('\nb');
    // A short append: a line break and the text, no truncation.
    expect(await notes.append({ action: 'append', noteId: 'g1', text: 'line four' }, ctx)).toEqual({ noteId: 'g1', chars: 38 });
    expect(noteById('g1')!.text).toBe('line one\nline two\nline three\nline four');
    await expect(notes.append({ action: 'append', noteId: 'gone', text: 'x' }, ctx)).rejects.toThrow('Note not found: gone.');
  });

  it('lists without texts and gets one with its text', async () => {
    const all = await notes.list({ action: 'list' }, ctx) as { notes: Array<Record<string, unknown>> };
    expect(all.notes.map((n) => n.noteId)).toEqual(['g1', 'n2']);
    expect(all.notes[0]).toEqual({ noteId: 'g1', name: 'Global', updatedAt: 1, chars: 28, preview: 'line one\nline two' });
    expect(all.notes[1]).toMatchObject({ projectId: 'p2', color: '#112233' });
    // With a project: the global notes and that project's, as the panel shows them.
    const own = await notes.list({ action: 'list', projectId: 'current' }, ctx) as { notes: Array<Record<string, unknown>> };
    expect(own.notes.map((n) => n.noteId)).toEqual(['g1']);
    expect(await notes.get({ action: 'get', noteId: 'n2' }, ctx)).toEqual({ noteId: 'n2', name: 'Other', projectId: 'p2', color: '#112233', updatedAt: 2, text: 'other' });
  });

  it('updates like the editor and the note menu, "" clears', async () => {
    await notes.update({ action: 'update', noteId: 'n2', name: 'Renamed', text: 'new text', color: '', projectId: '' }, ctx);
    const n = noteById('n2')!;
    expect(n).toMatchObject({ name: 'Renamed', text: 'new text' });
    expect(n.color).toBeUndefined();
    expect(n.projectId).toBeUndefined();
    expect(n.updatedAt).toBeGreaterThan(2);
    await notes.update({ action: 'update', noteId: 'n2', projectId: 'current', language: 'bash' }, ctx);
    expect(noteById('n2')).toMatchObject({ projectId: 'p1', language: 'shell', name: 'Renamed' });
  });

  it('removes without a second question (unimux asked already)', async () => {
    expect(await notes.remove({ action: 'remove', noteId: 'g1' }, ctx)).toEqual({ removed: true, noteId: 'g1', name: 'Global' });
    expect(noteById('g1')).toBeUndefined();
    expect(store.getUi().dialog).toBeNull();
  });

  it('opens a note of another project in the panel with that project in front', async () => {
    // The user writes a commit message in the panel: the note waits behind a button.
    const typing = { closest: () => ({}) };
    vi.stubGlobal('document', { activeElement: typing, body: null });
    expect(await notes.open({ action: 'open', noteId: 'n2' }, ctx)).toEqual({ opened: false, noteId: 'n2', reason: expect.stringContaining('not open yet') });
    expect([store.getS().activeProjectId, libraryUi.useLibraryUi.getState().openId]).not.toEqual(['p2', 'n2']);
    expect(toastUi.toastRows()).toMatchObject([{ text: 'An agent wants to show you a note: Other', action: { label: 'Show' } }]);
    vi.stubGlobal('document', { activeElement: null });
    toastUi.toastRows()[0].action.onClick();
    vi.stubGlobal('document', undefined);
    expect(store.getS().activeProjectId).toBe('p2');
    expect(store.getS()).toMatchObject({ libraryOpen: true, notesOpen: true });
    expect(libraryUi.useLibraryUi.getState().openId).toBe('n2');
  });

  it('leaves a detail that the user has in the panel alone, and tells the agent that the note waits', async () => {
    const right = await import(/* @vite-ignore */ `${'../src/renderer/src/'}shell/rightPanelStore`);
    vi.stubGlobal('document', { activeElement: null, body: null });
    libraryUi.useLibraryUi.setState({ openId: null });
    right.showDetail({ kind: 'sshHost', owner: '', id: 'w', title: 'w' });
    expect(await notes.open({ action: 'open', noteId: 'g1' }, ctx)).toMatchObject({ opened: false });
    expect([right.frameNow().view.detail?.title, libraryUi.useLibraryUi.getState().openId]).toEqual(['w', null]);
    right.dropDetail('');
    expect(await notes.open({ action: 'open', noteId: 'g1' }, ctx)).toEqual({ opened: true, noteId: 'g1' });
    vi.stubGlobal('document', undefined);
  });
});

describe('files', () => {
  it('files_open_beside_uses_split', async () => {
    kinds.set('/work/p1/src/main.ts', 'file');
    const r = await fileActions.open({ action: 'open', path: 'src/main.ts', beside: true }, ctx);
    expect(r).toEqual({ opened: true, path: '/work/p1/src/main.ts', projectId: 'p1', beside: true, status: 'ready' });
    const id = documentId('p1', 'src/main.ts');
    expect(files.useFileStore.getState().activeFileId).toBe(id);
    expect(split.useSplitStore.getState().on).toBe(true);
  });

  it('opens a tab without the split, an absolute file outside the projects as a local tab', async () => {
    kinds.set('/tmp/notes.txt', 'file');
    const r = await fileActions.open({ action: 'open', path: '/tmp/notes.txt' }, ctx) as Record<string, unknown>;
    expect(r).toMatchObject({ opened: true, path: '/tmp/notes.txt', beside: false });
    expect(r.projectId).toBeUndefined();
    expect(split.useSplitStore.getState().on).toBe(false);
    expect(files.useFileStore.getState().documents.map((d: { relativePath: string }) => d.relativePath)).toEqual(['/tmp/notes.txt']);
  });

  it('refuses folders, missing files and relative paths without a project', async () => {
    kinds.set('/work/p1/src', 'dir');
    await expect(fileActions.open({ action: 'open', path: 'src' }, ctx)).rejects.toThrow('is a folder');
    await expect(fileActions.open({ action: 'open', path: 'missing.ts' }, ctx)).rejects.toThrow('File not found: /work/p1/missing.ts.');
    await expect(fileActions.open({ action: 'open', path: 'src/main.ts' }, { cellId: 'c1', projectId: null })).rejects.toThrow('give an absolute path');
    expect(files.useFileStore.getState().documents).toEqual([]);
  });
});
