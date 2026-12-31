import { describe, expect, it } from 'vitest';
import { RAIL_GEAR_PX, railLayout as layout } from '../src/shared/railLayout';

/** The heights below are what is over the gear, which has its place whatever else fits. */
const railLayout = (i: Parameters<typeof layout>[0]) => layout({ ...i, height: i.height + RAIL_GEAR_PX });

describe('rail layout', () => {
  it('keeps the place of the gear in a low window: the rings give way first, then the tiles', () => {
    // 12 padding + home and more + the gear; one pinned tile takes 38 and the line 11, a ring 40.
    const least = 12 + 2 * 38 + RAIL_GEAR_PX;
    expect(layout({ height: least, pinned: 3, rings: 2 })).toEqual({ tiles: 0, ringSlots: 0 });
    expect(layout({ height: least + 40, pinned: 3, rings: 2 })).toEqual({ tiles: 0, ringSlots: 1 });
    expect(layout({ height: least + 40 + 11 + 38, pinned: 3, rings: 2 })).toEqual({ tiles: 1, ringSlots: 1 });
  });
  it('shows everything when there is room', () => {
    expect(railLayout({ height: 900, pinned: 6, rings: 3 })).toEqual({ tiles: 6, ringSlots: 3 });
  });
  it('railLayout keeps home, more and one ring slot at 300 px', () => {
    // 300 - 12 padding - 11 line = 277; ring reserve 40 -> 237 for tiles -> 6 slots, 2 of them home and more -> 4 pinned
    expect(railLayout({ height: 300, pinned: 9, rings: 3 })).toEqual({ tiles: 4, ringSlots: 1 });
  });
  it('never goes below home and more', () => {
    expect(railLayout({ height: 40, pinned: 5, rings: 2 })).toEqual({ tiles: 0, ringSlots: 0 });
    expect(railLayout({ height: 0, pinned: 0, rings: 0 })).toEqual({ tiles: 0, ringSlots: 0 });
  });
  it('gives tiles the ring room when there are no rings', () => {
    expect(railLayout({ height: 300, pinned: 9, rings: 0 })).toEqual({ tiles: 5, ringSlots: 0 });
  });
  it('counts the line over the pages only while a page has a tile', () => {
    // 12 padding + 8 tiles of 38 = 316, and the line takes 11 more.
    expect(railLayout({ height: 316, pinned: 6, rings: 0 })).toEqual({ tiles: 5, ringSlots: 0 });
    expect(railLayout({ height: 327, pinned: 6, rings: 0 })).toEqual({ tiles: 6, ringSlots: 0 });
    // The rings get what is left under the line; without a page there is none.
    expect(railLayout({ height: 316 + 40, pinned: 6, rings: 2 })).toEqual({ tiles: 5, ringSlots: 1 });
    expect(railLayout({ height: 316 + 40 + 11, pinned: 6, rings: 2 })).toEqual({ tiles: 6, ringSlots: 1 });
    expect(railLayout({ height: 12 + 2 * 38 + 40, pinned: 0, rings: 1 })).toEqual({ tiles: 0, ringSlots: 1 });
  });
});
