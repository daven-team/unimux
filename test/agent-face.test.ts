import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import tints from './fixtures/face-tints.json';
import { faceColor, faceOf, jobOf, shortLine, startersOf } from '../src/renderer/src/agent/agentFace';
import { hexColor } from '../src/renderer/src/catalog/agentForm';
import { builtInFace, FACE_COLORS, FACE_IDS, nearestTint, OLD_ICON_FACES } from '../src/shared/agentFaces';

describe('the face of an agent', () => {
  it.each([
    ['security-auditor', '', 'bear'],
    ['recenzent', '', 'owl'],
    ['code-reviewer', 'Writes tests', 'owl'],
    ['test-writer', '', 'bear'],
    ['Bug_Hunter', '', 'owl'],
    ['helper', 'Pisze dokumentację projektu', 'rabbit'],
    ['x', 'Znajduje błędy', 'owl'],
    ['x', 'Tłumaczy teksty', 'rabbit'],
    ['docker-helper', '', 'robot'],
    ['docs-writer', '', 'rabbit'],
    ['sql-tuner', '', 'hedgehog'],
    ['raporty', '', 'frog'],
    ['git-helper', '', 'sprout'],
    ['ui-polish', '', 'cat'],
  ])('fits the name first, then the description: %s, "%s"', (name, description, face) => {
    expect(faceOf(null, name, description)).toBe(face);
  });

  it('takes the character of the file, also by the name of an old picture', () => {
    for (const face of FACE_IDS) expect(faceOf(face, 'code-reviewer', '')).toBe(face);
    for (const [icon, face] of Object.entries(OLD_ICON_FACES)) expect(faceOf(icon, 'x', ''), icon).toBe(face);
    for (const other of ['rocket', '../x', 'constructor', 'trash']) expect(faceOf(other, 'code-reviewer', '')).toBe('owl');
  });

  it('gives an agent whose job says nothing a face by its name, in any of the first eight colours', () => {
    const names = Array.from({ length: 400 }, (_, i) => `ala${i}`);
    expect(new Set(names.map((name) => faceOf(null, name, ''))).size).toBe(FACE_IDS.length);
    expect(new Set(names.map((name) => `${faceOf(null, name, '')} ${faceColor(null, null, name)}`)).size).toBe(FACE_IDS.length * 8);
    expect(faceOf(null, 'ala7', '')).toBe(faceOf(undefined, 'ala7', ''));
  });

  it('keeps the colour of an agent', () => {
    expect(faceColor(null, null, 'reviewer')).toBe(faceColor(null, null, 'reviewer'));
    const names = Array.from({ length: 60 }, (_, i) => faceColor(null, null, `agent-${i}`));
    expect(new Set(names)).toEqual(new Set(FACE_COLORS.slice(0, 8)));
    // The number of its tint when there were eight, for names without a colour in their file.
    expect(['docs', 'tester', 'architect', 'reviewer', 'anna', 'secure-ops'].map((name) => FACE_COLORS.indexOf(faceColor(null, null, name)) + 1)).toEqual([5, 5, 3, 6, 4, 3]);
    expect(['purple', 'pink', 'red', 'orange', 'yellow', 'green', 'cyan', 'blue'].map((word) => FACE_COLORS.indexOf(faceColor(null, word, 'x')) + 1)).toEqual([2, 3, 9, 4, 5, 6, 7, 8]);
    expect(faceColor(null, 'toString', 'x')).toBe(faceColor(null, null, 'x'));
  });

  it('shows any colour of a file as the nearest tint, by the rule of the desktop', () => {
    expect(tints.length).toBeGreaterThan(150);
    for (const { color, tint } of tints) expect([color, nearestTint(color)]).toEqual([color, tint]);
    for (const [i, color] of FACE_COLORS.entries()) expect([nearestTint(color), nearestTint(color.toUpperCase())]).toEqual([i + 1, i + 1]);
    expect(faceColor('#1e3a8a', 'red', 'x')).toBe(FACE_COLORS[0]);
  });

  it('keeps the colour of the agents that were made with the eight tints before these', () => {
    expect(['#a9a4f0', '#cba4e6', '#e3a3c4', '#dda68c', '#cdbb95', '#a9c08f', '#6fbfc0', '#8cc0d6'].map(nearestTint)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });

  it('says the job in one short line', () => {
    expect(jobOf(' Reviews\nchanges ', 'Long text.')).toBe('Reviews changes');
    expect(jobOf(null, 'Reads diffs, e.g. of a branch. Use it before a commit.')).toBe('Reads diffs, e.g. of a branch');
    expect(jobOf('', '')).toBe('');
    expect([...jobOf(null, '\u{1f600}'.repeat(200))]).toHaveLength(80);
    expect(shortLine('abcdef', 4)).toBe('abc\u2026');
    // Nothing hidden, nothing that turns the text around.
    expect(shortLine('pay\u202efdp.exe\u200b\u0007', 40)).toBe('payfdp.exe');
  });

  it('offers at most three first tasks, cut and without empty ones', () => {
    expect(startersOf(['a', ' ', 'b\nc', 'd', 'e'])).toEqual(['a', 'b c', 'd']);
    expect([...startersOf(['x'.repeat(500)])[0]]).toHaveLength(160);
    expect(startersOf(undefined)).toEqual([]);
  });
});

/** The desktop draws the same agents without this code (`unimux-app/src/desk/faces.rs`). */
describe('the look of an agent in the window and on the desktop', () => {
  interface Line { provider?: string; name: string; description: string; icon: string | null; color: string | null; claudeColor: string | null; face: string; shown: string }
  const lines = readFileSync('test/golden/agent-looks.jsonl', 'utf8').trim().split('\n').map((line) => JSON.parse(line) as Line);
  it.each(lines)('$provider $name $description', ({ provider, name, description, icon, color, claudeColor, face, shown }) => {
    if (provider) {
      const own = builtInFace(provider);
      expect([own.face, FACE_COLORS[own.tint - 1]]).toEqual([face, shown]);
    } else {
      expect([faceOf(icon, name, description), faceColor(hexColor(color), claudeColor, name)]).toEqual([face, shown]);
    }
  });
});
