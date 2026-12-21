import { describe, expect, it } from 'vitest';
import { budgetFor, checkBudgets, extractMetrics, isQuietRun, parseJsonOutput, parseStartupMedians } from '../scripts/perf-budget.mjs';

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

describe('perf baseline runner helpers', () => {
  it('resolves the budget of every metric, including the per cell and per scenario ones', () => {
    expect(budgetFor('latency.ssh/burst.p95')).toEqual({ kind: 'relative', limit: 0.05 });
    expect(budgetFor('jank.maximize cell.p95')).toEqual({ kind: 'relative', limit: 0.05 });
    expect(budgetFor('startup.firstOutputMs')).toEqual({ kind: 'absolute', limit: 40 });
    expect(budgetFor('unknown.metric')).toBeUndefined();
  });
  it('fails a metric the current run lost', () => {
    const base = extractMetrics(runs);
    const current = Object.fromEntries(Object.entries(base).filter(([k]) => k !== 'jank.tabs.p95'));
    expect(checkBudgets(base, current).filter((x: { ok: boolean }) => !x.ok).map((x: { metric: string }) => x.metric)).toEqual(['jank.tabs.p95']);
  });
  it('reads the last JSON value of a script output, one line or pretty printed', () => {
    expect(parseJsonOutput('launching\n{"a":1}\n{"b":2}\n')).toEqual({ b: 2 });
    expect(parseJsonOutput('noise\n{\n "frames": {\n  "p95": 16.9\n }\n}\n')).toEqual({ frames: { p95: 16.9 } });
    expect(parseJsonOutput('{"local/spaced":{"drawn":{"p95":9}}}\nOK\n')).toEqual({ 'local/spaced': { drawn: { p95: 9 } } });
    expect(() => parseJsonOutput('no json here')).toThrow();
  });
  it('reads the startup medians', () => {
    const out = 'run 1: ready-to-show=410 first-output=905\n\nmedian (ms since process start):\n  ready-to-show    400\n  first-output     900.5\n';
    expect(parseStartupMedians(out)).toEqual({ 'ready-to-show': 400, 'first-output': 900.5 });
  });
});
