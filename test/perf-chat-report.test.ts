import { describe, expect, it } from 'vitest';
// @ts-expect-error plain ESM script without type declarations
import { maxPerWindow, p95, perfChatBreaches, perfChatReport } from '../scripts/perf-chat.mjs';

describe('perf-chat report', () => {
  it('has exactly the fields the release check reads', () => {
    const r = perfChatReport({ longTasks: [30, 70], frames: Array.from({ length: 100 }, (_, i) => (i < 95 ? 10 : 20)), sentUs: [0, 20_000, 40_000, 55_999, 72_000], openFirstPaintMs: 150, sessionBytes: [1000, 1_500_000], heldItemsMax: 300 });
    expect(Object.keys(r).sort()).toEqual(['longTasksOver50', 'maxPostsPer16ms', 'openFirstPaintMs', 'p95FrameMs', 'rendererItemsMax', 'rustSessionBytes']);
    expect(r).toEqual({ longTasksOver50: 1, p95FrameMs: 10, maxPostsPer16ms: 2, openFirstPaintMs: 150, rustSessionBytes: 1_500_000, rendererItemsMax: 300 });
  });

  it('names every broken budget', () => {
    const ok = { longTasksOver50: 0, p95FrameMs: 12, maxPostsPer16ms: 1, openFirstPaintMs: 150, rustSessionBytes: 1_500_000, rendererItemsMax: 300 };
    expect(perfChatBreaches(ok)).toEqual([]);
    expect(perfChatBreaches({ ...ok, p95FrameMs: 16.7, rustSessionBytes: 2_097_152, rendererItemsMax: 301 })).toEqual(['p95FrameMs', 'rustSessionBytes', 'rendererItemsMax']);
    expect(perfChatBreaches({ ...ok, longTasksOver50: 1, maxPostsPer16ms: 2, openFirstPaintMs: 200 })).toEqual(['longTasksOver50', 'maxPostsPer16ms', 'openFirstPaintMs']);
  });

  it('takes a full window between two posts of the host as in time', () => {
    const measured = { longTasks: [], frames: [10], openFirstPaintMs: 1, sessionBytes: [1], heldItemsMax: 1 };
    expect(perfChatReport({ ...measured, sentUs: [1, 16_001, 32_001] }).maxPostsPer16ms).toBe(1);
    expect(perfChatReport({ ...measured, sentUs: [1, 16_001, 32_000] }).maxPostsPer16ms).toBe(2);
  });

  it('counts posts inside any 16 ms window', () => {
    expect(maxPerWindow([0, 16, 32], 16)).toBe(1);
    expect(maxPerWindow([0, 10, 25, 26], 16)).toBe(2);
    expect(maxPerWindow([0, 10, 11, 12, 40], 16)).toBe(4);
    expect(maxPerWindow([], 16)).toBe(0);
    expect(p95([5])).toBe(5);
  });
});
