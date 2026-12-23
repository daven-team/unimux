// test/perf-compare.test.ts
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain ESM script without types
import { compareBaselines, comparePerfChat, sameMachine } from '../scripts/perf-compare.mjs';

const metrics: Record<string, number> = {
  'idle.cpuShown': 1.1, 'idle.cpuMinimized': 0.55, 'idle.rssMb': 300, 'grid.frameP95': 16.9,
  'latency.local/spaced.p95': 9, 'latency.local/burst.p95': 11, 'latency.ssh/spaced.p95': 10, 'latency.ssh/burst.p95': 12,
  'jank.tabs.p95': 20, 'jank.scroll.p95': 18, 'startup.firstPaintMs': 400, 'startup.firstOutputMs': 900,
};
const machine = { cpu: 'X', cores: 16, os: 'win32 10.0.26300' };
const file = (label: string, m = metrics, mc = machine) => ({ version: 1, label, commit: 'a', recordedAt: '2026-12-21', machine: mc, runs: {}, metrics: m });
const failing = (r: { checks: { metric: string; ok: boolean }[] }) => r.checks.filter((c) => !c.ok).map((c) => c.metric).sort();

describe('1.3.0 against the 1.2.8 baseline', () => {
  it('checks every baseline metric with the budgets of perf-budget.mjs', () => {
    const r = compareBaselines(file('1.2.8'), file('1.3.0-rc', { ...metrics, 'idle.rssMb': 315, 'idle.cpuShown': 1.2, 'grid.frameP95': 17.7 }));
    expect(r.sameMachine).toBe(true);
    expect(r.checks.map((c: { metric: string }) => c.metric).sort()).toEqual(Object.keys(metrics).sort());
    expect(failing(r)).toEqual([]);
    expect(r.missing).toEqual([]);
  });
  it('flags a breach', () => {
    const r = compareBaselines(file('1.2.8'), file('1.3.0-rc', { ...metrics, 'idle.rssMb': 315.5, 'startup.firstPaintMs': 441, 'latency.ssh/burst.p95': 12.7 }));
    expect(failing(r)).toEqual(['idle.rssMb', 'latency.ssh/burst.p95', 'startup.firstPaintMs']);
  });
  it('reports a metric the new run no longer has', () => {
    const { 'jank.tabs.p95': _gone, ...rest } = metrics;
    const r = compareBaselines(file('1.2.8'), file('1.3.0-rc', rest));
    expect(r.missing).toEqual(['jank.tabs.p95']);
    expect(failing(r)).toEqual([]);
  });
  it('refuses another machine', () => {
    expect(sameMachine(file('1.2.8'), file('1.3.0-rc', metrics, { ...machine, cores: 8 }))).toBe(false);
    const r = compareBaselines(file('1.2.8'), file('1.3.0-rc', metrics, { ...machine, os: 'darwin 25.0' }));
    expect(r.sameMachine).toBe(false);
    expect(r.checks).toEqual([]);
  });
  it('holds the chat streaming budgets', () => {
    const ok = { longTasksOver50: 0, p95FrameMs: 12, maxPostsPer16ms: 1, openFirstPaintMs: 150, rustSessionBytes: 1_500_000, rendererItemsMax: 300 };
    const over = (r: Record<string, number>) => comparePerfChat(r).filter((c: { ok: boolean }) => !c.ok).map((c: { metric: string }) => c.metric);
    expect(comparePerfChat(ok).every((c: { ok: boolean }) => c.ok)).toBe(true);
    expect(comparePerfChat(ok).map((c: { metric: string; base: number; limit: number }) => [c.metric, c.base, c.limit])).toEqual([
      ['longTasksOver50', 0, 0], ['p95FrameMs', 16.7, 16.7], ['maxPostsPer16ms', 1, 1], ['openFirstPaintMs', 200, 200], ['rustSessionBytes', 2_097_152, 2_097_152], ['rendererItemsMax', 300, 300],
    ]);
    expect(over({ ...ok, p95FrameMs: 16.7, rendererItemsMax: 301 })).toEqual(['p95FrameMs', 'rendererItemsMax']);
    const { openFirstPaintMs: _gone, ...rest } = ok;
    expect(over(rest)).toEqual(['openFirstPaintMs']);
  });
});
