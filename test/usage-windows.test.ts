import { describe, expect, it } from 'vitest';
import { limitWindowsOf, windowKindOf } from '../src/shared/usage';

describe('usage window kinds', () => {
  it('derives the kind from the window length with 5 % tolerance', () => {
    expect(windowKindOf(300)).toBe('5h');
    expect(windowKindOf(314)).toBe('5h');
    expect(windowKindOf(316)).toBeNull();
    expect(windowKindOf(1440)).toBe('daily');
    expect(windowKindOf(10080)).toBe('7d');
    expect(windowKindOf(43200 * 1.03)).toBe('monthly');
    expect(windowKindOf(Number.NaN)).toBeNull();
  });
  it('lists main windows first, then the extra ones', () => {
    const u = { windows: [{ id: '5h', usedPercent: 1, resetsAt: 0 }], extraWindows: [{ id: '7d-opus', usedPercent: 2, resetsAt: 0 }] } as never;
    expect(limitWindowsOf(u).map((w) => w.kind)).toEqual(['5h', '7d-opus']);
  });
});
