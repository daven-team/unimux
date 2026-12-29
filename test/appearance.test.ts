import { describe, expect, it } from 'vitest';
import { applyAppearance } from '../src/renderer/src/appearance';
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
    expect(resolveAppearance({ density: 'compact' })).toEqual({ ...APPEARANCE_DEFAULTS, density: 'compact', cellGap: 6 });
  });
  it('takes the gap of the density until the user saves one, which then wins in both', () => {
    const gap = (a: Parameters<typeof resolveAppearance>[0]) => {
      const set: Record<string, string> = {};
      const root = { style: { setProperty: (name: string, value: string) => { set[name] = value; } }, dataset: {} as Record<string, string | undefined> };
      applyAppearance(root, a);
      expect(set).toEqual({ '--cell-gap': `${resolveAppearance(a).cellGap}px`, '--grid-padding': `${resolveAppearance(a).cellGap}px` });
      return resolveAppearance(a).cellGap;
    };
    expect([gap(undefined), gap({ density: 'comfortable' }), gap({ density: 'compact' }), gap({ density: 'compact', cellGap: undefined })]).toEqual([10, 10, 6, 6]);
    expect([gap({ cellGap: 14 }), gap({ density: 'compact', cellGap: 14 }), gap({ density: 'compact', cellGap: 10 })]).toEqual([14, 14, 10]);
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
