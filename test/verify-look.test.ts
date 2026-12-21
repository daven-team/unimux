import { describe, expect, it } from 'vitest';
// @ts-expect-error plain ESM script without types
import { colourKey, paletteOf } from '../scripts/verify-look.mjs';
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
  it('has unique surface ids, gallery first', () => {
    const ids = SURFACES.map((s: { id: string }) => s.id);
    expect(ids[0]).toBe('gallery');
    expect(new Set(ids).size).toBe(ids.length);
  });
});
