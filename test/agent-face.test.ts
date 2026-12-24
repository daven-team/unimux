import { describe, expect, it } from 'vitest';
import { FACE_ICONS, faceColor, faceIcon, jobOf, readableColor, shortLine, startersOf } from '../src/renderer/src/agent/agentFace';
import { FACE_COLORS, STATUS_COLORS } from '../src/renderer/src/theme/tokens';
import { ICONS } from '../src/renderer/src/ui/icons/registry';
// @ts-expect-error plain ESM script without types
import { contrastRatio } from '../scripts/tokens-lib.mjs';

describe('the face of an agent', () => {
  it.each([
    ['security-auditor', '', 'shield'],
    ['recenzent', '', 'eye'],
    ['code-reviewer', 'Finds bugs and writes tests', 'eye'],
    ['test-writer', '', 'checklist'],
    ['Bug_Hunter', '', 'search'],
    ['guide', '', 'agent'],
    ['helper', 'Pisze dokumentację projektu', 'note'],
    ['helper', '', 'agent'],
    ['x', 'Znajduje błędy', 'search'],
    ['x', 'Naprawia błąd w kodzie', 'search'],
    ['x', 'Tłumaczy teksty', 'note'],
    ['docker-helper', '', 'terminal'],
    ['doctor', '', 'agent'],
    ['docs-writer', '', 'note'],
  ])('fits the name first, then the description: %s, "%s"', (name, description, icon) => {
    expect(faceIcon(null, name, description)).toBe(icon);
  });

  it('takes the picture of the file when there is one with that name', () => {
    expect(faceIcon('chart', 'code-reviewer', '')).toBe('chart');
    for (const other of ['rocket', '../x', 'constructor', 'trash']) expect(faceIcon(other, 'code-reviewer', '')).toBe('eye');
    for (const icon of FACE_ICONS) expect(ICONS[icon], icon).toBeDefined();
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
