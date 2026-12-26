import { describe, expect, it } from 'vitest';
import { FACE_COLORS } from '../src/renderer/src/theme/tokens';
import { facePalette } from '../src/shared/agentFaces';
// @ts-expect-error plain ESM script without types
import { colourKey, facesOf, offendersOf, paletteOf } from '../scripts/verify-look.mjs';
// @ts-expect-error plain ESM script without types
import { SURFACES } from '../scripts/look-surfaces.mjs';

describe('palette check', () => {
  it('normalizes computed colours', () => {
    expect(colourKey('rgb(23, 24, 27)')).toBe('23,24,27,1');
    expect(colourKey('rgba(109, 141, 250, 0.16)')).toBe('109,141,250,0.16');
    expect(colourKey('rgba(0, 0, 0, 0)')).toBeNull();
    expect(colourKey('transparent')).toBeNull();
  });
  it('builds the palette from colour tokens, shadows included', () => {
    const p: Set<string> = paletteOf({ '--surface-page': '#17181b', '--accent-soft': 'rgba(109,141,250,.16)', '--focus-ring': '0 0 0 3px rgba(109,141,250,.15)', '--space-1': '2px' });
    expect([...p].sort()).toEqual(['109,141,250,0.15', '109,141,250,0.16', '23,24,27,1']);
  });
  it('lets a face paint the shades of the face tokens, and only a face', () => {
    const faces = facesOf(FACE_COLORS, facePalette);
    const deep = facePalette(FACE_COLORS[0]).deep;
    const entry = (value: string, isFace: boolean) => ({ selector: 'path', prop: 'fill', value, isFace });
    expect(offendersOf('a', [entry(deep, true)], new Set(), faces)).toEqual([]);
    expect(offendersOf('a', [entry(deep, false)], new Set(), faces)).toHaveLength(1);
    expect(offendersOf('a', [entry('#123456', true)], new Set(), faces)).toEqual(['a path 18,52,86,1']);
  });
  it('has unique surface ids, gallery first', () => {
    const ids = SURFACES.map((s: { id: string }) => s.id);
    expect(ids[0]).toBe('gallery');
    expect(new Set(ids).size).toBe(ids.length);
  });
});
