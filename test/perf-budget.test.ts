import { describe, expect, it } from 'vitest';
// @ts-expect-error plain ESM script without type declarations
import { checkBudgets, extractMetrics, isQuietRun } from '../scripts/perf-budget.mjs';

const idle = (cpu: number, busy = 5, ws = 300) => ({ idleShown: { total: { cpu }, machineBusy: busy }, idleMinimized: { total: { cpu: cpu / 2 }, machineBusy: busy }, memShown: { ws } });
const runs = {
  idle: [idle(1.0), idle(1.2), idle(1.1)],
  grid: { frames: { p95: 16.9 } },
  latency: { 'local/spaced': { drawn: { p95: 9 } }, 'local/burst': { drawn: { p95: 11 } }, 'ssh/spaced': { drawn: { p95: 10 } }, 'ssh/burst': { drawn: { p95: 12 } } },
  jank: { scenarios: { tabs: { p95: 20 }, scroll: { p95: 18 } } },
  startup: { medians: { 'ready-to-show': 400, 'first-output': 900 } },
};

describe('perf budgets', () => {
  it('extracts the budgeted metrics (median of the idle runs)', () => {
    expect(extractMetrics(runs)).toEqual({
      'idle.cpuShown': 1.1, 'idle.cpuMinimized': 0.55, 'idle.rssMb': 300, 'grid.frameP95': 16.9,
      'latency.local/spaced.p95': 9, 'latency.local/burst.p95': 11, 'latency.ssh/spaced.p95': 10, 'latency.ssh/burst.p95': 12,
      'jank.tabs.p95': 20, 'jank.scroll.p95': 18, 'startup.firstPaintMs': 400, 'startup.firstOutputMs': 900,
    });
  });
  it('leaves out a jank scenario whose actions failed: it recorded idle frames', () => {
    const jank = { scenarios: { ...runs.jank.scenarios, tabs: { p95: 16.7, error: 'not found: tab' } } };
    expect(extractMetrics({ ...runs, jank })).not.toHaveProperty(['jank.tabs.p95']);
    expect(extractMetrics({ ...runs, jank })).toHaveProperty(['jank.scroll.p95'], 18);
  });
  it('applies the spec budgets', () => {
    const base = extractMetrics(runs);
    const failing = (patch: Record<string, number>) => checkBudgets(base, { ...base, ...patch }).filter((x: { ok: boolean }) => !x.ok).map((x: { metric: string }) => x.metric);
    expect(failing({ 'idle.cpuShown': 1.2 })).toEqual([]);                 // within the 0.1 point noise floor
    expect(failing({ 'idle.cpuShown': 1.21 })).toEqual(['idle.cpuShown']);
    expect(failing({ 'idle.rssMb': 315 })).toEqual([]);
    expect(failing({ 'idle.rssMb': 315.5 })).toEqual(['idle.rssMb']);
    expect(failing({ 'grid.frameP95': 17.7 })).toEqual([]);                // +4.7 %
    expect(failing({ 'grid.frameP95': 17.8 })).toEqual(['grid.frameP95']);
    expect(failing({ 'startup.firstPaintMs': 440 })).toEqual([]);
    expect(failing({ 'startup.firstPaintMs': 441 })).toEqual(['startup.firstPaintMs']);
  });
  it('rejects a run on a busy machine', () => {
    expect(isQuietRun(idle(1, 30))).toBe(false);
    expect(isQuietRun(idle(1, 10))).toBe(true);
  });
});
