import { describe, expect, it } from 'vitest';
import { APPEARANCE_DEFAULTS, normalizeAppearance, resolveAppearance } from '../src/shared/appearance';
import { defaultState, normalizeState } from '../src/shared/state';

describe('appearance setting', () => {
  it.each([
    [undefined, undefined], ['x', undefined], [{}, undefined], [{ cellGap: '12' }, undefined], [{ density: 'tiny' }, undefined],
    [{ cellGap: 12, density: 'compact' }, { cellGap: 12, density: 'compact' }], [{ cellGap: 3 }, { cellGap: 6 }], [{ cellGap: 40.6 }, { cellGap: 16 }],
    [{ cellGap: 11 }, { cellGap: 12 }], [{ cellGap: 9.4 }, { cellGap: 10 }], [{ cellGap: Number.NaN, density: 'comfortable' }, { density: 'comfortable' }], [{ cellGap: 8, extra: 1 }, { cellGap: 8 }],
  ])('normalizes %j', (input, out) => {
    expect(normalizeAppearance(input)).toEqual(out);
  });
  it('keeps only a known theme', () => {
    expect(normalizeAppearance({ theme: 'light' })).toEqual({ theme: 'light' });
    expect(normalizeAppearance({ theme: 'navy' })).toBeUndefined();
  });
  it('resolves defaults', () => {
    expect(resolveAppearance(undefined)).toEqual({ cellGap: 10, density: 'comfortable', theme: 'system', startAnimation: true, movingFaces: true });
    expect(resolveAppearance({ density: 'compact' })).toEqual({ ...APPEARANCE_DEFAULTS, density: 'compact' });
  });
  it('survives normalizeState and stays absent by default', () => {
    const s = defaultState('win32');
    expect('appearance' in s.settings).toBe(false);
    const raw = JSON.parse(JSON.stringify({ ...s, settings: { ...s.settings, appearance: { cellGap: 13 } } }));
    expect(normalizeState(raw, 'win32')!.settings.appearance).toEqual({ cellGap: 14 });
    const absent = normalizeState(JSON.parse(JSON.stringify(s)), 'win32')!;
    expect('appearance' in absent.settings).toBe(false);
  });
});
