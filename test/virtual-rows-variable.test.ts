import { describe, expect, it } from 'vitest';
import { variableRowWindow } from '../src/shared/virtualRows';

describe('variableRowWindow', () => {
  const heights = Array.from({ length: 100 }, (_, i) => (i % 2 ? 40 : 120)); // 8000 px in all
  it('windows rows of different heights with 6 rows of overscan', () => {
    const w = variableRowWindow(4000, 600, heights, 6);
    expect(w).toMatchObject({ start: 44, end: 63 });
    expect(w.padTop).toBe(heights.slice(0, 44).reduce((a, b) => a + b, 0));
    expect(w.padTop + heights.slice(w.start, w.end).reduce((a, b) => a + b, 0) + w.padBottom).toBe(8000);
  });
  it('is empty for no rows and clamps at both ends', () => {
    expect(variableRowWindow(0, 600, [], 6)).toEqual({ start: 0, end: 0, padTop: 0, padBottom: 0 });
    expect(variableRowWindow(99999, 600, heights, 6).end).toBe(100);
    expect(variableRowWindow(-50, 600, heights, 6)).toMatchObject({ start: 0, padTop: 0 });
  });
  it('keeps a row that is only partly in view and leaves out one that only touches the edge', () => {
    expect(variableRowWindow(119, 1, [120, 40, 40], 0)).toMatchObject({ start: 0, end: 1 });
    expect(variableRowWindow(120, 40, [120, 40, 40], 0)).toMatchObject({ start: 1, end: 2, padTop: 120, padBottom: 40 });
  });
});
