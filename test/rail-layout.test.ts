import { describe, expect, it } from 'vitest';
import { railLayout } from '../src/shared/railLayout';

describe('rail layout', () => {
  it('shows everything when there is room', () => {
    expect(railLayout({ height: 900, pinned: 6, rings: 3 })).toEqual({ tiles: 6, ringSlots: 3 });
  });
  it('railLayout keeps home, more and one ring slot at 300 px', () => {
    // 300 - 12 padding = 288; ring reserve 40 -> 248 for tiles -> 6 slots, 2 of them home and more -> 4 pinned
    expect(railLayout({ height: 300, pinned: 9, rings: 3 })).toEqual({ tiles: 4, ringSlots: 1 });
  });
  it('never goes below home and more', () => {
    expect(railLayout({ height: 40, pinned: 5, rings: 2 })).toEqual({ tiles: 0, ringSlots: 0 });
    expect(railLayout({ height: 0, pinned: 0, rings: 0 })).toEqual({ tiles: 0, ringSlots: 0 });
  });
  it('gives tiles the ring room when there are no rings', () => {
    expect(railLayout({ height: 300, pinned: 9, rings: 0 })).toEqual({ tiles: 5, ringSlots: 0 });
  });
});
