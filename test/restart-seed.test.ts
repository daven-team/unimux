// The rich 1.2.8 seed of the restart-with-existing-data harness (scripts/verify-restart-existing-data.mjs) and its helpers.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { defaultState, normalizeState } from '../src/shared/state';
import { fillPlaceholders, missingPaths } from '../scripts/restart-lib.mjs';

const raw = readFileSync('test/fixtures/state-1.2.8-rich.json', 'utf8');
const paths = { PROJECT_A: 'C:\\work\\a', PROJECT_B: 'C:\\work\\b', DATA: 'C:\\work\\data' };
const seed = JSON.parse(fillPlaceholders(raw, paths));

describe('the rich 1.2.8 seed', () => {
  it('names every top-level key a 1.2.8 state has', () => {
    expect(Object.keys(defaultState('win32')).filter((k) => !(k in seed))).toEqual([]);
  });
  it('survives normalization: nothing it holds is dropped or changed', () => {
    expect(missingPaths(seed, normalizeState(seed, 'win32'))).toEqual([]);
  });
  it('is rich', () => {
    const cells = seed.projects.flatMap((p: any) => p.tabs.flatMap((t: any) => t.cells));
    expect(seed.projects.length).toBe(2);
    expect(seed.projects.flatMap((p: any) => p.tabs).length).toBeGreaterThanOrEqual(3);
    expect(seed.projects.some((p: any) => p.archive.length > 0)).toBe(true);
    expect(seed.snippets.length).toBeGreaterThanOrEqual(3);
    expect(seed.notes.length).toBeGreaterThanOrEqual(3);
    expect(seed.sshHosts.length).toBe(2);
    expect(cells.map((c: any) => c.role).filter(Boolean).sort()).toEqual(['coordinator', 'worker']);
    expect(new Set(seed.profiles.map((p: any) => p.cli))).toEqual(new Set(['claude', 'codex', 'shell']));
  });
  it('holds no absolute path outside its placeholders', () => {
    expect(raw).not.toMatch(/[A-Za-z]:\\\\|"\/(Users|home)\//);
    expect(fillPlaceholders(raw, paths)).not.toMatch(/\$\{[A-Z_]+\}/);
  });
});

describe('restart-lib', () => {
  it('missingPaths reports changed and missing values by path', () => {
    expect(missingPaths({ a: 1, b: { c: [1, { d: 2 }] } }, { a: 1, b: { c: [1, { d: 3 }] }, e: 9 })).toEqual(['b.c[1].d']);
    expect(missingPaths({ a: 1 }, {})).toEqual(['a']);
  });
  it('fillPlaceholders escapes paths for JSON', () => {
    expect(fillPlaceholders('{"p":"${PROJECT_A}"}', { PROJECT_A: 'C:\\x y' })).toBe('{"p":"C:\\\\x y"}');
    expect(() => fillPlaceholders('{"p":"${DATA}"}', {})).toThrow(/DATA/);
  });
});
