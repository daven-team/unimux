// test/library-seed.test.ts
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain ESM script without types
import { expectedVisible, librarySeed } from '../scripts/restart-checks/library-seed.mjs';
import { normalizeState } from '../src/shared/state';
import { libraryItems, visibleLibrary } from '../src/shared/library';

const fixture = JSON.parse(readFileSync(join(__dirname, 'fixtures/state-1.2.8-rich.json'), 'utf8'));

describe('the library part of the 1.2.8 restart seed', () => {
  it('is in the fixture as the generator writes it', () => {
    const seed = librarySeed(fixture.activeProjectId);
    expect({ notes: fixture.notes, snippets: fixture.snippets, snippetsOpen: fixture.snippetsOpen, notesOpen: fixture.notesOpen }).toEqual(seed);
  });
  it('loads into unique ids and the visible count the check expects', () => {
    const s = normalizeState(fixture)!;
    const ids = [...s.notes.map((n) => n.id), ...s.snippets.map((x) => x.id)];
    expect(new Set(ids).size).toBe(500);
    expect([s.libraryOpen, s.notesOpen, s.snippetsOpen]).toEqual([true, true, false]);
    const visible = visibleLibrary(libraryItems(s), { query: '', filter: 'all', sort: 'manual', projectId: s.activeProjectId, max: Infinity }).length;
    expect(visible).toBe(expectedVisible(librarySeed(fixture.activeProjectId), fixture.activeProjectId));
    expect(visible).toBeLessThan(500);
  });
});
