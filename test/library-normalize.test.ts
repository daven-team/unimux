import { describe, expect, it } from 'vitest';
import { defaultState, normalizeState } from '../src/shared/state';
import { normalizeNotes } from '../src/shared/notes';
import { fixLibraryIds, libraryOpenOf, normalizeSnippetLibraryFields, setLibraryOpen } from '../src/shared/library';

const load = (extra: Record<string, unknown>) => normalizeState({ version: 1, projects: [], ...extra })!;

describe('library state on load', () => {
  it.each([
    [{}, true], [{ snippetsOpen: false }, false], [{ snippetsOpen: false, notesOpen: true }, true],
    [{ snippetsOpen: true, notesOpen: false }, true], [{ snippetsOpen: null, notesOpen: 'yes' }, false],
    [{ snippetsOpen: true, libraryOpen: false }, false], [{ snippetsOpen: false, libraryOpen: true }, true],
    [{ snippetsOpen: false, libraryOpen: 'x' }, false],
  ])('%j opens the library: %s', (flags, open) => {
    expect(libraryOpenOf(flags)).toBe(open);
    const s = load(flags);
    expect([s.libraryOpen, s.notesOpen, s.snippetsOpen]).toEqual([open, open, false]);
  });
  it('starts a new install with the library closed', () => {
    const d = defaultState();
    expect([d.libraryOpen, d.notesOpen, d.snippetsOpen]).toEqual([false, false, false]);
  });
  it('writes the 1.2.8 flags from the library flag', () => {
    expect(setLibraryOpen(defaultState(), true)).toMatchObject({ libraryOpen: true, notesOpen: true, snippetsOpen: false });
  });
  it('gives a snippet whose id a note or an earlier snippet holds a new id, in order', () => {
    let n = 0;
    const out = fixLibraryIds([{ id: 'a', text: '' }, { id: 'n1', text: '' }, { id: 'a', text: '' }, null, { id: 5 }],
      [{ id: 'n1', name: '', text: '', updatedAt: 0 }], () => `new-${++n}`);
    expect(out).toEqual([{ id: 'a', text: '' }, { id: 'new-1', text: '' }, { id: 'new-2', text: '' }, null, { id: 5 }]);
    const s = load({ notes: [{ id: 'x', name: 'n', text: '' }], snippets: [{ id: 'x', name: 's', text: 't', autoSend: false }] });
    expect(s.notes[0].id).toBe('x');
    expect(s.snippets[0].id).not.toBe('x');
  });
  it('cleans the new snippet fields and keeps the rest of the item as it is', () => {
    expect(normalizeSnippetLibraryFields({ id: 's', tags: [' #Ops ', 'Ops', '', 7, '#', 'a'.repeat(41), 'db'], pinned: 'true', updatedAt: 1.5, extra: { kept: 1 } }))
      .toEqual({ id: 's', tags: ['Ops', 'db'], updatedAt: 2, extra: { kept: 1 } });
    expect(normalizeSnippetLibraryFields({ id: 's', tags: 'ops', pinned: true, updatedAt: -1 })).toEqual({ id: 's', pinned: true });
    expect((normalizeSnippetLibraryFields({ id: 's', tags: Array.from({ length: 25 }, (_, i) => `t${i}`) }) as { tags: string[] }).tags).toHaveLength(20);
    for (const junk of [null, 5, 'x', [1]]) expect(normalizeSnippetLibraryFields(junk)).toBe(junk);
  });
  it('writes what 1.2.8 reads: notes in their 1.2.8 shape, junk snippet entries verbatim', () => {
    const s = load({ notes: [{ id: 'n', name: 'a', text: 'b #x', pinned: true, updatedAt: 3 }], snippets: [null, 5, { id: 's', name: 'x', text: 'y', autoSend: true, tags: ['x'] }], snippetsOpen: true });
    expect(normalizeNotes(s.notes)).toEqual(s.notes);
    expect(s.snippets.slice(0, 2)).toEqual([null, 5]);
    expect(normalizeState(JSON.parse(JSON.stringify(s)))).toEqual(s);
  });
});
