import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { faceColor, faceOf, jobOf, readableColor, shortLine, startersOf } from '../src/renderer/src/agent/agentFace';
import { FACE_COLORS, STATUS_COLORS } from '../src/renderer/src/theme/tokens';
import { hexColor } from '../src/renderer/src/catalog/agentForm';
import { builtInFace, FACE_IDS, OLD_ICON_FACES } from '../src/shared/agentFaces';
// @ts-expect-error plain ESM script without types
import { contrastRatio } from '../scripts/tokens-lib.mjs';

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

  it('gives an agent whose job says nothing a face by its name, in any of the colours', () => {
    const names = Array.from({ length: 400 }, (_, i) => `ala${i}`);
    expect(new Set(names.map((name) => faceOf(null, name, ''))).size).toBe(FACE_IDS.length);
    expect(new Set(names.map((name) => `${faceOf(null, name, '')} ${faceColor(null, null, name)}`)).size).toBe(FACE_IDS.length * FACE_COLORS.length);
    expect(faceOf(null, 'ala7', '')).toBe(faceOf(undefined, 'ala7', ''));
  });

  it('keeps the colour of an agent, and any colour of a file can be read', () => {
    expect(faceColor(null, null, 'reviewer')).toBe(faceColor(null, null, 'reviewer'));
    const names = Array.from({ length: 60 }, (_, i) => faceColor(null, null, `agent-${i}`));
    expect(new Set(names).size).toBe(FACE_COLORS.length);
    expect(FACE_COLORS).toContain(faceColor(null, 'red', 'x'));
    // The red of Claude Code is not the red of an error.
    expect(faceColor(null, 'red', 'x')).not.toBe(STATUS_COLORS.danger);
    expect(faceColor(null, 'toString', 'x')).toBe(faceColor(null, null, 'x'));
    for (const color of FACE_COLORS) expect(readableColor(color)).toBe(color);
    for (const color of ['#000000', '#0000ff', '#7f1d1d', '#ffffff']) expect(contrastRatio(faceColor(color, null, 'x'), '#1f1f22'), color).toBeGreaterThanOrEqual(4.5);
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
