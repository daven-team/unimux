import { describe, expect, it } from 'vitest';
import { neighborSlot } from '../src/shared/gridDrag';
import { layoutForCount } from '../src/shared/layout';
import { spotlightAreas, spotlightRects } from '../src/shared/spotlight';

describe('one large cell, the rest beside it', () => {
  it('fills the grid without a gap or an overlap, for every size and every large cell', () => {
    for (let n = 1; n <= 20; n++) {
      for (let large = 0; large < n; large++) {
        const rects = spotlightRects(layoutForCount(n), large);
        const area = ({ x0, y0, x1, y1 }: (typeof rects)[number]) => (x1 - x0) * (y1 - y0);
        expect(rects).toHaveLength(n);
        expect(rects.reduce((sum, rect) => sum + area(rect), 0)).toBeCloseTo(1, 9);
        expect(rects.every((rect, i) => i === large || (area(rect) < area(rects[large]) && rect.x0 >= rects[large].x1 - 1e-9))).toBe(true);
      }
    }
  });

  it('keeps the others in their reading order, from the top down', () => {
    const rects = spotlightRects(layoutForCount(4), 1);
    expect([0, 2, 3].map((i) => rects[i].y0)).toEqual([0, 1 / 3, 2 / 3]);
  });

  it('lets the arrows go to the cell that is seen there', () => {
    const areas = spotlightAreas(layoutForCount(4), 3);
    expect(neighborSlot(areas, 0, -1, 0)).toBe(3);
    expect(neighborSlot(areas, 0, 0, 1)).toBe(1);
    expect(neighborSlot(areas, 3, 1, 0)).toBe(1);
    expect(neighborSlot(areas, 3, -1, 0)).toBe(-1);
  });
});
