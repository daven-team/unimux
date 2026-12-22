// test/state-inventory.test.ts
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain ESM script without types
import { inventory, missingAfter } from '../scripts/state-inventory.mjs';
import { fillPlaceholders } from '../scripts/restart-lib.mjs';
import { normalizeState } from '../src/shared/state';

const state = {
  version: 1, projects: [{ id: 'p1', tabs: [{ id: 't1', cells: [{ id: 'c1' }] }] }], profiles: [{ id: 'claude' }, { id: 'x-opencode', cli: 'opencode' }],
  presets: [], snippets: [{ id: 's1' }, { id: 'n1' }], notes: [{ id: 'n1' }], sshHosts: [{ id: 'h1' }], sshIdentities: [], dbConnections: [{ id: 'd1' }],
  projectFolders: [{ id: 'f1' }], settings: { language: 'pl', railPins: { cli: {} } },
};

describe('state inventory', () => {
  it('lists every id a user would miss', () => {
    const inv = inventory(state);
    expect(inv.cells).toEqual(['c1']);
    expect(inv.settingsKeys).toEqual(['language', 'railPins']);
    expect(inv.snippetCount).toBe(2);
  });
  it('reports what disappeared, not what was added', () => {
    const after = structuredClone(state);
    after.projects[0].tabs[0].cells = []; after.notes.push({ id: 'n2' }); delete (after.settings as Record<string, unknown>).railPins;
    expect(missingAfter(inventory(state), inventory(after))).toEqual(['settingsKeys: railPins', 'cells: c1']);
  });
  it('tolerates a colliding snippet id that got a new id', () => {
    const after = structuredClone(state);
    after.snippets[1].id = 'n1-2';
    expect(missingAfter(inventory(state), inventory(after), { snippetIdsMayChange: true })).toEqual([]);
    expect(missingAfter(inventory(state), inventory(after))).toEqual(['snippets: n1']);
  });
  it('still sees a lost snippet when the ids may change, and one of two entries with the same id', () => {
    const after = structuredClone(state);
    after.snippets.pop();
    expect(missingAfter(inventory(state), inventory(after), { snippetIdsMayChange: true })).toEqual(['snippets: 1 of 2 left']);
    const twice = { ...state, snippets: [{ id: 'dup' }, { id: 'dup' }] };
    expect(missingAfter(inventory(twice), inventory({ ...twice, snippets: [{ id: 'dup' }] }))).toEqual(['snippets: dup']);
  });
  it('compares only the lists it is asked for', () => {
    expect(missingAfter(inventory(state), inventory({}), { only: ['sshHosts', 'notes'] })).toEqual(['notes: n1', 'sshHosts: h1']);
  });
  it('reads a state with missing or broken lists', () => {
    expect(inventory(null)).toMatchObject({ topLevelKeys: [], projects: [], cells: [], snippetCount: 0 });
    expect(inventory({ projects: [null, { id: 'p', tabs: 'x' }], notes: {}, settings: [] })).toMatchObject({ projects: ['p'], tabs: [], notes: [], settingsKeys: [] });
  });
  it('finds nothing missing in the rich 1.2.8 seed after this version loaded it', () => {
    const paths = { PROJECT_A: 'C:\\work\\a', PROJECT_B: 'C:\\work\\b', DATA: 'C:\\work\\data' };
    const seed = JSON.parse(fillPlaceholders(readFileSync('test/fixtures/state-1.2.8-rich.json', 'utf8'), paths));
    const loaded = normalizeState(structuredClone(seed), 'win32');
    expect(missingAfter(inventory(seed), inventory(loaded), { snippetIdsMayChange: true })).toEqual([]);
    // The seed holds repeated snippet ids on purpose: by id they do change.
    expect(missingAfter(inventory(seed), inventory(loaded)).length).toBeGreaterThan(0);
  });
});
