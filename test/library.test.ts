import { describe, expect, it } from 'vitest';
import { defaultState } from '../src/shared/state';
import { NOTE_LIMITS } from '../src/shared/notes';
import type { AppState, Note, Snippet } from '../src/shared/types';
import {
  convertLibraryItem, editLibraryItem, findLibraryItem, libraryFields, libraryItems, libraryTagCounts, moveLibraryItem,
  parseLibraryQuery, removeLibraryItem, toggleLibraryPin, visibleLibrary, type LibraryItem,
} from '../src/shared/library';

const note = (id: string, extra: Partial<Note> = {}): Note => ({ id, name: id, text: '', updatedAt: 0, ...extra });
const prompt = (id: string, extra: Partial<Snippet> = {}): Snippet => ({ id, name: id, text: `echo ${id}`, autoSend: false, ...extra });
const lib = (notes: Note[], snippets: unknown[]): AppState => ({ ...defaultState(), notes, snippets: snippets as Snippet[] });
const idOf = (i: LibraryItem) => (i.kind === 'note' ? i.note.id : i.snippet.id);

describe('library items', () => {
  it('lists prompts, then notes, and skips snippet entries it cannot show', () => {
    const s = lib([note('n1'), note('n2')], [prompt('p1'), null, 5, [], { id: 7, text: 'x' }, { id: '', text: 'x' }, { id: 'p2', text: 'no name' }, prompt('p3')]);
    expect(libraryItems(s).map(idOf)).toEqual(['p1', 'p2', 'p3', 'n1', 'n2']);
    expect(findLibraryItem(s, 'p2')).toEqual({ kind: 'prompt', snippet: { id: 'p2', text: 'no name' } });
    expect(findLibraryItem(s, 'nope')).toBeNull();
  });
  it('shows both kinds with the same fields', () => {
    expect(libraryFields({ kind: 'note', note: note('n', { text: 'see #Ops and #ops/db', pinned: true, updatedAt: 5, projectId: 'p' }) }))
      .toEqual({ id: 'n', kind: 'note', name: 'n', text: 'see #Ops and #ops/db', tags: ['ops', 'ops/db'], pinned: true, projectId: 'p', updatedAt: 5, language: 'markdown' });
    expect(libraryFields({ kind: 'prompt', snippet: prompt('p', { tags: ['Deploy'], color: '#22c55e' }) }))
      .toEqual({ id: 'p', kind: 'prompt', name: 'p', text: 'echo p', tags: ['Deploy'], color: '#22c55e', pinned: false, updatedAt: 0, language: 'shell' });
  });
});

describe('library search', () => {
  it('reads #tags, typ: in Polish or English and words, ignoring case and accents', () => {
    expect(parseLibraryQuery('#Ops typ:Prompty Żółw')).toEqual({ tags: ['ops'], kind: 'prompt', terms: ['zolw'] });
    expect(parseLibraryQuery('typ:notatka').kind).toBe('note');
    expect(parseLibraryQuery('TYPE:notes').kind).toBe('note');
    expect(parseLibraryQuery('typ:inne')).toEqual({ tags: [], kind: null, terms: ['typ:inne'] });
  });
  it('filters by scope, chip and query, pinned first, at most max', () => {
    const s = lib(
      [note('n1', { text: '#ops notes', updatedAt: 3 }), note('n2', { projectId: 'p', pinned: true, updatedAt: 1 }), note('n3', { projectId: 'q' })],
      [prompt('p1', { tags: ['OPS'], updatedAt: 2 }), prompt('p2', { projectId: 'p' })],
    );
    const ids = (o: Partial<Parameters<typeof visibleLibrary>[1]>) =>
      visibleLibrary(libraryItems(s), { query: '', filter: 'all', sort: 'manual', projectId: 'p', ...o }).map((f) => f.id);
    expect(ids({})).toEqual(['n2', 'p1', 'p2', 'n1']);
    expect(ids({ filter: 'notes' })).toEqual(['n2', 'n1']);
    expect(ids({ filter: 'prompts' })).toEqual(['p1', 'p2']);
    // The filters of older versions are gone: the list shows everything instead of nothing.
    for (const filter of ['pinned', 'project']) expect(ids({ filter: filter as 'all' }), filter).toEqual(ids({}));
    expect(ids({ query: '#ops' })).toEqual(['p1', 'n1']);
    expect(ids({ query: 'typ:notatka' })).toEqual(['n2', 'n1']);
    expect(ids({ sort: 'recent' })).toEqual(['n2', 'n1', 'p1', 'p2']);
    expect(ids({ projectId: null })).toEqual(['p1', 'n1']);
    expect(ids({ max: 2 })).toHaveLength(2);
  });
  it('counts the tags of both kinds', () => {
    const s = lib([note('n1', { text: '#ops #db' })], [prompt('p1', { tags: ['Ops'] })]);
    expect(libraryTagCounts(libraryItems(s).map(libraryFields))).toEqual([{ tag: 'ops', count: 2 }, { tag: 'db', count: 1 }]);
  });
});

describe('library changes', () => {
  it('moves an item to the other array keeping its id', () => {
    const s = lib(
      [note('n1', { text: 'body #ops', pinned: true, color: '#3b82f6', projectId: 'p' })],
      [prompt('p1', { tags: ['ops', 'db'], language: 'sql', autoSend: true, icon: 'x', values: { a: '1' }, text: 'select 1 #ops' })],
    );
    const a = convertLibraryItem(s, 'n1', 'prompt', 100);
    expect(a.notes).toEqual([]);
    expect(a.snippets[0]).toEqual({ id: 'n1', name: 'n1', text: 'body #ops', autoSend: false, projectId: 'p', color: '#3b82f6', language: 'markdown', pinned: true, tags: ['ops'], updatedAt: 100 });
    const b = convertLibraryItem(s, 'p1', 'note', 200);
    expect(b.snippets).toEqual([]);
    expect(b.notes[0]).toEqual({ id: 'p1', name: 'p1', text: 'select 1 #ops\n\n#db', language: 'sql', updatedAt: 200 });
    expect(convertLibraryItem(s, 'n1', 'note', 1)).toBe(s);
  });
  it('refuses to make a note the next load would drop or cut', () => {
    const full = lib(Array.from({ length: NOTE_LIMITS.count }, (_, i) => note(`n${i}`)), [prompt('p1')]);
    expect(convertLibraryItem(full, 'p1', 'note', 1)).toBe(full);
    const longId = 'x'.repeat(NOTE_LIMITS.id + 1);
    const out = convertLibraryItem(lib([], [prompt(longId, { name: 'y'.repeat(NOTE_LIMITS.name) })]), longId, 'note', 1, () => 'fresh');
    expect(out.notes[0].id).toBe('fresh');
    expect(out.notes[0].name).toHaveLength(NOTE_LIMITS.name);
    // A name or a text (its tag line included) over the limits stays a prompt: nothing is cut.
    const text = 'z'.repeat(NOTE_LIMITS.text);
    for (const extra of [{ name: 'y'.repeat(NOTE_LIMITS.name + 1) }, { text: `${text}z` }, { text, tags: ['ops'] }]) {
      const s = lib([], [prompt('p1', extra)]);
      expect(convertLibraryItem(s, 'p1', 'note', 1)).toBe(s);
    }
    expect(convertLibraryItem(lib([], [prompt('p1', { text })]), 'p1', 'note', 1).notes[0].text).toBe(text);
  });
  it('edits an item whatever its kind and ignores ids it does not know', () => {
    const s = lib([note('n1')], [prompt('p1')]);
    expect(editLibraryItem(s, 'gone', { name: 'x' }, 5)).toBe(s);
    expect(editLibraryItem(s, 'p1', { name: 'p1' }, 5)).toBe(s);
    const e = editLibraryItem(s, 'p1', { name: 'Deploy', tags: [' #Ops ', 'Ops', 'ops', ''] }, 5);
    expect(e.snippets[0]).toMatchObject({ name: 'Deploy', tags: ['Ops', 'ops'], updatedAt: 5 });
    const c = convertLibraryItem(e, 'p1', 'note', 6);
    expect(editLibraryItem(c, 'p1', { text: 'after' }, 7).notes[0]).toMatchObject({ id: 'p1', text: 'after', updatedAt: 7 });
  });
  it('pins, removes and reorders within one kind only', () => {
    const s = lib([note('n1'), note('n2')], [prompt('p1'), prompt('p2')]);
    expect(toggleLibraryPin(s, 'p2').snippets[1].pinned).toBe(true);
    expect(toggleLibraryPin(toggleLibraryPin(s, 'p2'), 'p2').snippets[1]).not.toHaveProperty('pinned');
    expect(removeLibraryItem(s, 'n1').notes.map((n) => n.id)).toEqual(['n2']);
    expect(moveLibraryItem(s, 'p2', 'p1', 'before').snippets.map((x) => x.id)).toEqual(['p2', 'p1']);
    expect(moveLibraryItem(s, 'p2', 'n1', 'before')).toBe(s);
  });
});
