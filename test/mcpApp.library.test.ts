// 1.3.0 MCP app tools: the main window's `library` actions (src/renderer/src/mcpApp/library.ts) over the real renderer store
// with a stubbed window: the same shared functions the Library panel uses, the cell's prompt queue and the chat of a thread.
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { NOTE_LIMITS } from '../src/shared/notes';
import type { Note, Snippet } from '../src/shared/types';
import { loadInOrder } from './helpers/load';

vi.mock('../src/renderer/src/terminals/TerminalManager', () => ({ terminals: { xterm: () => null } }));
vi.mock('../src/renderer/src/terminals/terminalFind', () => ({ focusedTerminalCell: () => null }));
vi.mock('../src/renderer/src/errorReport', () => ({ reportError: vi.fn() }));
// The queue itself runs (the text must end up in the cell); the spy sees what it was called with.
const { queueSpy } = vi.hoisted(() => ({ queueSpy: vi.fn() }));
vi.mock('../src/renderer/src/promptQueue', async (original) => {
  const real = await original<{ addToQueue: (cellId: string, text: string) => void }>();
  return { ...real, addToQueue: (cellId: string, text: string) => { queueSpy(cellId, text); real.addToQueue(cellId, text); } };
});

type Handler = (args: Record<string, unknown>, ctx: { cellId: string; projectId: string | null }) => Promise<any>;
let store: any;
let libraryUi: any;
let library: Record<string, Handler>;
const chatSend = vi.fn();

beforeAll(async () => {
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined, removeItem: () => undefined });
  vi.stubGlobal('navigator', { languages: ['en-US'], language: 'en-US' });
  vi.stubGlobal('window', {
    addEventListener: () => undefined,
    mc: {
      platform: 'linux',
      // Edits stay local: no acknowledgement, so the test's state is never replaced by a snapshot.
      applyStateEdit: () => new Promise(() => undefined),
      loadSnapshot: () => new Promise(() => undefined),
      on: () => () => undefined,
      chat: { send: chatSend },
    },
    setTimeout, clearTimeout,
    getSelection: () => null,
  });
  // The renderer is not part of the node tsconfig: loaded through variables, so tsc does not follow the imports.
  const paths = ['../src/renderer/src/store', '../src/renderer/src/library/libraryUi', '../src/renderer/src/mcpApp/library'];
  [store, libraryUi, { libraryActions: library }] = await loadInOrder((p) => import(/* @vite-ignore */ p), paths);
});

const cells = [
  { id: 'c1', profileId: 'claude' },
  { id: 'c2', profileId: 'codex' },
  { id: 'sh', profileId: 'shell' },
  { id: 'remote', profileId: 'claude', ssh: { hostId: 'h1' } },
];
const project = (id: string, tabs: unknown[] = []) => ({ id, name: id.toUpperCase(), path: `/work/${id}`, activeTabId: null, tabs, archive: [] });
const ctx = { cellId: 'c1', projectId: 'p1' };
const run = (action: string, args: Record<string, unknown> = {}, who = ctx as { cellId: string; projectId: string | null }) =>
  library[action]({ action, ...args }, who);
/** A send as it comes from the core: with the text the user agreed to. */
const send = (args: Record<string, unknown>) => {
  const s = store.getS();
  const item = [...s.snippets, ...s.notes].find((i: { id: string }) => i.id === args.itemId) as { text: string } | undefined;
  return run('send', { agreedText: item?.text, ...args });
};

beforeEach(() => {
  queueSpy.mockClear();
  chatSend.mockReset().mockResolvedValue({ ok: true });
  store.useStore.setState({
    s: {
      ...store.getS(),
      projects: [project('p1', [{ id: 'g1', name: 'Grid', cells }]), project('p2')],
      activeProjectId: 'p1',
      profiles: [{ id: 'claude', name: 'Claude', cli: 'claude' }, { id: 'codex', name: 'Codex', cli: 'codex' }, { id: 'shell', name: 'Shell', cli: 'shell' }],
      libraryOpen: false,
      snippets: [
        { id: 's1', name: 'Review', text: 'Review the diff.\nBe strict.', autoSend: true, tags: ['Ops/db', 'review'], projectId: 'p1', pinned: true, updatedAt: 5 },
        { id: 's2', name: 'Fix issue', text: 'Fix issue {{number}} now', autoSend: false },
        { id: 's3', name: 'Other', text: 'other project', autoSend: false, projectId: 'p2' },
      ],
      notes: [
        { id: 'n1', name: 'Deploy', text: 'step one #ops\nstep two', updatedAt: 1 },
        { id: 'n2', name: 'Vars', text: 'mustache {{name}} stays', projectId: 'p1', color: '#112233', updatedAt: 2 },
      ],
    },
  });
});

const noteById = (id: string): Note | undefined => store.getS().notes.find((n: Note) => n.id === id);
const promptById = (id: string): Snippet | undefined => store.getS().snippets.find((s: Snippet) => s.id === id);
const ids = (answer: { items: Array<{ itemId: string }> }) => answer.items.map((i) => i.itemId);

describe('library', () => {
  it('creates a prompt in snippets and a note in notes', async () => {
    const p = await run('create', { kind: 'prompt', name: 'Ship', text: 'Ship it', tags: ['#release', 'now'], projectId: 'current', color: '#abcdef' });
    expect(p).toEqual({ itemId: expect.any(String), kind: 'prompt', name: 'Ship', projectId: 'p1' });
    // First in the list, never with Enter, and the user's focus stays where it is.
    expect(store.getS().snippets).toHaveLength(4);
    expect(store.getS().snippets[0]).toEqual({
      id: p.itemId, name: 'Ship', text: 'Ship it', autoSend: false, projectId: 'p1', color: '#abcdef', tags: ['release', 'now'], updatedAt: expect.any(Number),
    });
    const n = await run('create', { kind: 'note', name: 'Plan', text: 'a', tags: ['x', 'big plan'], language: 'ts' });
    expect(n).toEqual({ itemId: expect.any(String), kind: 'note', name: 'Plan' });
    expect(store.getS().notes).toHaveLength(3);
    expect(store.getS().notes[0]).toMatchObject({ id: n.itemId, name: 'Plan', text: 'a\n#x #big-plan', language: 'typescript' });
    expect(store.getS().notes[0].projectId).toBeUndefined();
    expect(libraryUi.useLibraryUi.getState().openId).toBeNull();
    expect(store.getS().libraryOpen).toBe(false);
    // The default language of a kind is not stored.
    const shell = await run('create', { kind: 'prompt', name: 'A', text: 'ls', language: 'bash' });
    expect(promptById(shell.itemId)!.language).toBeUndefined();
    const md = await run('create', { kind: 'prompt', name: 'B', text: '# x', language: 'markdown' });
    expect(promptById(md.itemId)!.language).toBe('markdown');
  });

  it('refuses unknown projects and languages, and a note over the limit', async () => {
    const note = { kind: 'note', name: 'X', text: '' };
    await expect(run('create', { ...note, projectId: 'current' }, { cellId: 'c1', projectId: null })).rejects.toThrow('no project');
    await expect(run('create', { ...note, projectId: 'nope' })).rejects.toThrow('Project not found: nope.');
    await expect(run('create', { ...note, language: 'klingon' })).rejects.toThrow('Unknown language "klingon"');
    const many = Array.from({ length: NOTE_LIMITS.count }, (_, i) => ({ id: `m${i}`, name: `M${i}`, text: '', updatedAt: 0 }));
    store.useStore.setState({ s: { ...store.getS(), notes: many } });
    await expect(run('create', note)).rejects.toThrow(`note limit (${NOTE_LIMITS.count})`);
    expect((await run('create', { ...note, kind: 'prompt' })).kind).toBe('prompt');
  });

  it('lists by kind, tag, project and query without texts', async () => {
    const all = await run('list');
    expect(ids(all)).toEqual(['s1', 's2', 's3', 'n1', 'n2']);
    expect(all.items[0]).toEqual({
      itemId: 's1', kind: 'prompt', name: 'Review', tags: ['Ops/db', 'review'], projectId: 'p1', pinned: true, preview: 'Review the diff.\nBe strict.',
    });
    expect(all.items[1]).toEqual({ itemId: 's2', kind: 'prompt', name: 'Fix issue', preview: 'Fix issue {{number}} now' });
    expect(ids(await run('list', { kind: 'note' }))).toEqual(['n1', 'n2']);
    // As in the panel: #ops also finds #ops/db, whatever the case and with or without the #.
    expect(ids(await run('list', { tag: '#OPS' }))).toEqual(['s1', 'n1']);
    // The project's items and the global ones.
    expect(ids(await run('list', { projectId: 'current' }))).toEqual(['s1', 's2', 'n1', 'n2']);
    expect(ids(await run('list', { projectId: 'p2' }))).toEqual(['s2', 's3', 'n1']);
    // The words of the search field, #tag included.
    expect(ids(await run('list', { query: 'STEP two' }))).toEqual(['n1']);
    expect(ids(await run('list', { query: '#ops diff' }))).toEqual(['s1']);
    expect(ids(await run('list', { query: 'nothing like this' }))).toEqual([]);
    const long = await run('create', { kind: 'note', name: 'Long', text: 'x'.repeat(1000) });
    const shown = (await run('list', { query: 'long' })).items[0];
    expect(shown.itemId).toBe(long.itemId);
    expect(shown.preview).toHaveLength(160);
    expect(shown.text).toBeUndefined();
  });

  it('reads one item with its text', async () => {
    expect(await run('read', { itemId: 'n2' })).toEqual({ itemId: 'n2', kind: 'note', name: 'Vars', projectId: 'p1', text: 'mustache {{name}} stays' });
    expect((await run('read', { itemId: 's1' })).text).toBe('Review the diff.\nBe strict.');
    await expect(run('read', { itemId: 'gone' })).rejects.toThrow('Library item not found: gone.');
  });

  it('tags of a note become its last #tag line', async () => {
    await run('update', { itemId: 'n1', text: 'a', tags: ['x', 'y'] });
    expect(noteById('n1')!.text).toBe('a\n#x #y');
    // The line is replaced, the rest (a blank line before it too) stays.
    await run('update', { itemId: 'n1', tags: ['z'] });
    expect(noteById('n1')!.text).toBe('a\n#z');
    await run('update', { itemId: 'n1', text: 'a\n\n#x #y\n', tags: ['#Z', 'z', 'w'] });
    expect(noteById('n1')!.text).toBe('a\n\n#Z #w');
    await run('update', { itemId: 'n1', tags: [] });
    expect(noteById('n1')!.text).toBe('a');
    // A last line with other words, an issue number and code are text, not tags.
    for (const text of ['see #x here', 'fixes\n#42', '```\n#x\n```']) {
      await run('update', { itemId: 'n1', text, tags: ['t'] });
      expect(noteById('n1')!.text).toBe(`${text}\n#t`);
    }
    await run('update', { itemId: 'n1', text: '', tags: ['only'] });
    expect(noteById('n1')!.text).toBe('#only');
    await expect(run('update', { itemId: 'n1', tags: ['c++'] })).rejects.toThrow('Not a note tag: "c++".');
    expect(noteById('n1')!.text).toBe('#only');
  });

  it('updates like the editor, "" clears', async () => {
    const r = await run('update', { itemId: 's1', name: 'Renamed', tags: [], pinned: false, color: '#445566', projectId: '' });
    expect(r).toEqual({ itemId: 's1', kind: 'prompt', name: 'Renamed', preview: 'Review the diff.\nBe strict.' });
    const s = promptById('s1')!;
    expect(s).toMatchObject({ name: 'Renamed', color: '#445566', autoSend: true });
    for (const key of ['tags', 'pinned', 'projectId']) expect(Object.hasOwn(s, key), key).toBe(false);
    await run('update', { itemId: 'n2', color: '', pinned: true, projectId: 'p2' });
    expect(noteById('n2')).toMatchObject({ pinned: true, projectId: 'p2' });
    expect(noteById('n2')!.color).toBeUndefined();
    await run('update', { itemId: 'n2', pinned: true });
    expect(noteById('n2')!.pinned).toBe(true);
    const cut = await run('update', { itemId: 'n2', text: 'a'.repeat(NOTE_LIMITS.text), tags: ['t'] });
    expect(cut.truncated).toBe(true);
    await expect(run('update', { itemId: 'n2', projectId: 'nope' })).rejects.toThrow('Project not found: nope.');
  });

  it('deletes without a second question (unimux asked already)', async () => {
    expect(await run('delete', { itemId: 's2' })).toEqual({ deleted: true, itemId: 's2', name: 'Fix issue' });
    expect(await run('delete', { itemId: 'n1' })).toEqual({ deleted: true, itemId: 'n1', name: 'Deploy' });
    expect(promptById('s2')).toBeUndefined();
    expect(noteById('n1')).toBeUndefined();
    expect(store.getUi().dialog).toBeNull();
  });

  it('send refuses two targets and prompts with variables', async () => {
    const one = 'Give exactly one of cellId and threadId.';
    await expect(send({ itemId: 's1', cellId: 'c2', threadId: 't1' })).rejects.toThrow(one);
    await expect(send({ itemId: 's1' })).rejects.toThrow(one);
    for (const target of [{ cellId: 'c2' }, { threadId: 't1' }]) {
      await expect(send({ itemId: 's2', ...target })).rejects.toThrow('This prompt has variables; fill them in unimux.');
    }
    expect(queueSpy).not.toHaveBeenCalled();
    expect(chatSend).not.toHaveBeenCalled();
  });

  it('send to a cell queues the text', async () => {
    expect(await send({ itemId: 's1', cellId: 'c2' })).toEqual({ queued: true, itemId: 's1', cellId: 'c2' });
    expect(queueSpy).toHaveBeenCalledWith('c2', 'Review the diff.\nBe strict.');
    // A note goes out as it is: its braces are no variables.
    await send({ itemId: 'n2', cellId: 'c2' });
    const cell = store.getS().projects[0].tabs[0].cells[1];
    expect(cell.promptQueue.items.map((i: { text: string }) => i.text)).toEqual(['Review the diff.\nBe strict.', 'mustache {{name}} stays']);
  });

  it('send refuses a cell that cannot take the text instead of dropping it', async () => {
    await expect(send({ itemId: 's1', cellId: 'gone' })).rejects.toThrow('Cell not found: gone.');
    for (const cellId of ['sh', 'remote']) await expect(send({ itemId: 's1', cellId })).rejects.toThrow('has no prompt queue');
    const long = await run('create', { kind: 'note', name: 'Long', text: 'x'.repeat(20_001) });
    await expect(send({ itemId: long.itemId, cellId: 'c2' })).rejects.toThrow('20000 characters');
    const empty = await run('create', { kind: 'note', name: 'Empty', text: ' \n' });
    await expect(send({ itemId: empty.itemId, cellId: 'c2' })).rejects.toThrow('has no text');
    expect(queueSpy).not.toHaveBeenCalled();
    for (let i = 0; i < 50; i++) await send({ itemId: 's1', cellId: 'c2' });
    await expect(send({ itemId: 's1', cellId: 'c2' })).rejects.toThrow('queue of the cell is full');
  });

  it('send to a thread is a queued message of the agent, a refusal reaches it', async () => {
    expect(await send({ itemId: 's1', threadId: 't1' })).toEqual({ queued: true, itemId: 's1', threadId: 't1' });
    expect(chatSend).toHaveBeenCalledWith('t1', { text: 'Review the diff.\nBe strict.', attachments: [] }, 'queue', true);
    chatSend.mockResolvedValue({ ok: false, code: 'unknownThread', message: 'no such thread' });
    await expect(send({ itemId: 's1', threadId: 't9' })).rejects.toThrow('no such thread');
    chatSend.mockResolvedValue({ ok: false, code: 'busy' });
    await expect(send({ itemId: 's1', threadId: 't9' })).rejects.toThrow('busy');
    // Nobody is there to ask about the folder: the agent reads what the user has to do, not the key of the text.
    const key = 'Nic się nie uruchomiło: ten folder nie jest jeszcze zaufany. Otwórz czat w tym projekcie, wyślij wiadomość i potwierdź, że ufasz folderowi.';
    chatSend.mockResolvedValue({ ok: false, code: 'folderUntrusted', message: key, key });
    await expect(send({ itemId: 's1', threadId: 't1' })).rejects.toThrow('Nothing was started: this folder is not trusted yet. Open a chat in this project, send a message and confirm that you trust the folder.');
  });

  it('sends only the text the user agreed to', async () => {
    const changed = 'The item changed while the user was asked, so nothing was sent.';
    for (const target of [{ cellId: 'c2' }, { threadId: 't1' }]) {
      await expect(send({ itemId: 's1', agreedText: 'Something else', ...target })).rejects.toThrow(changed);
      await expect(run('send', { itemId: 's1', ...target })).rejects.toThrow(changed);
    }
    expect(queueSpy).not.toHaveBeenCalled();
    expect(chatSend).not.toHaveBeenCalled();
  });
});
