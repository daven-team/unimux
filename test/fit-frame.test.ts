// The frame of the window: the rail, at most one panel on each side, and the work, which keeps at least 420 px.
import { describe, expect, it } from 'vitest';
import { fitFrame, RAIL_WIDTH, STRIP_WIDTH, WORK_MIN, type FrameInput } from '../src/shared/panels';

const both: Omit<FrameInput, 'available'> = { left: 228, right: 280, last: 'right' };
const work = (available: number, frame: { left: number; right: number }) => available - RAIL_WIDTH - frame.left - frame.right;

describe('the frame', () => {
  it('gives both panels the width they are stored with where there is room', () => {
    expect(fitFrame({ available: 1400, left: 400, right: 480, last: 'left' })).toEqual({ left: 400, right: 480, aside: null, over: false });
    expect(fitFrame({ available: 1400, left: null, right: null, last: 'left' })).toEqual({ left: 0, right: 0, aside: null, over: false });
  });
  it('has room for both from 948, where each has its least width', () => {
    expect(fitFrame({ available: 948, ...both })).toEqual({ left: 200, right: 280, aside: null, over: false });
    expect(fitFrame({ available: 1000, ...both, left: 480, right: 520 })).toMatchObject({ aside: null });
  });
  it.each(['left', 'right'] as const)('keeps the panel opened last below that, here the %s one', (last) => {
    for (const available of [947, 800]) {
      expect(fitFrame({ available, ...both, last })).toEqual({ left: last === 'left' ? 228 : 0, right: last === 'right' ? 280 : 0, aside: last === 'left' ? 'right' : 'left', over: false });
    }
  });
  it('shows the other one again once that one is closed', () => {
    expect(fitFrame({ available: 800, left: 228, right: null, last: 'right' })).toEqual({ left: 228, right: 0, aside: null, over: false });
    expect(fitFrame({ available: 800, left: null, right: 320, last: 'left' })).toEqual({ left: 0, right: 320, aside: null, over: false });
  });
  it('lays the right panel over the work only below 748', () => {
    expect(fitFrame({ available: 748, ...both })).toEqual({ left: 0, right: 280, aside: 'left', over: false });
    expect(fitFrame({ available: 747, ...both })).toEqual({ left: 0, right: 699, aside: 'left', over: true });
    expect(fitFrame({ available: 747, ...both, last: 'left' })).toMatchObject({ right: 0, aside: 'right', over: false });
  });
  it('never takes the work under 420 beside a panel, at any width and any stored widths', () => {
    for (let available = 748; available <= 1600; available += 7) for (const left of [null, 200, 333, 480]) for (const right of [null, 220, 401, 520]) for (const last of ['left', 'right'] as const) {
      expect(work(available, fitFrame({ available, left, right, last }))).toBeGreaterThanOrEqual(WORK_MIN);
    }
  });
  it('shows a width stored by 1.2.8 below the least one as the least one', () => {
    expect(fitFrame({ available: 1400, left: null, right: 220, last: 'right' }).right).toBe(280);
  });
  it('has one panel beside a work of two columns, however wide the window is', () => {
    expect(fitFrame({ available: 1400, ...both, isDivided: true })).toEqual({ left: 0, right: 280, aside: 'left', over: false });
  });
  it('has one panel beside the work in the smallest window with the strip of the tools, and two at 1400', () => {
    const rail = RAIL_WIDTH + STRIP_WIDTH;
    for (const last of ['left', 'right'] as const) expect(fitFrame({ available: 800, ...both, last, rail })).toMatchObject({ aside: last === 'left' ? 'right' : 'left', over: false });
    expect(fitFrame({ available: 1400, ...both, rail })).toMatchObject({ aside: null, over: false });
  });
  it('has no rail in a window of its own', () => {
    expect(fitFrame({ available: 700, left: null, right: 280, last: 'left', rail: 0 })).toMatchObject({ right: 280, over: false });
  });
});
