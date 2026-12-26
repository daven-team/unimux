// The desktop draws the agents from Rust (unimux-app/src/desk/island_faces.rs), the window from here: one agent has one face. The Rust
// test reads the same rows, so a changed rule fails on one of the two sides.
import { describe, expect, it } from 'vitest';
import rows from './fixtures/desk-faces.json';
import { BUILT_IN_FACES, builtInFace } from '../src/shared/agentFaces';
import { faceColor, faceOf } from '../src/renderer/src/agent/agentFace';
import { FACE_COLORS } from '../src/renderer/src/theme/tokens';

interface Row { ref: string; icon?: string; color?: string; claudeColor?: string; description?: string; gone?: true; face: string; tint: string }

function shown({ ref, icon, color, claudeColor, description = '', gone }: Row): { face: string; tint: string } {
  const name = ref.split(':').at(-1)!;
  if (ref.startsWith('builtin:')) {
    const { face, tint } = builtInFace(name);
    return { face, tint: FACE_COLORS[tint - 1] };
  }
  if (gone) return { face: faceOf(null, name, ''), tint: faceColor(null, null, name) };
  return { face: faceOf(icon, name, description), tint: faceColor(color ?? null, claudeColor, name) };
}

describe('the faces on the desktop', () => {
  it.each(rows as Row[])('$ref is the one of the window', (row) => {
    const { face, tint } = row;
    expect(shown(row)).toEqual({ face, tint });
  });

  it('knows every built-in agent', () => {
    const known = (rows as Row[]).filter(({ ref }) => ref.startsWith('builtin:')).map(({ ref }) => ref.slice('builtin:'.length));
    expect(known).toEqual(expect.arrayContaining(Object.keys(BUILT_IN_FACES)));
  });
});
