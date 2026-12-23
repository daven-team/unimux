// Performance budget rules of 1.3.0 (spec 3.2) and the pure helpers of the baseline runner (scripts/perf-baseline.mjs).
// The 1.3.0 release (plan 12 QA-3) runs the same runner on its own build and compares with checkBudgets().

/**
 * Budget per metric. `relative`: current <= max(base * (1 + limit), base + floor); `absolute`: current <= base + limit.
 * A `*` in a key stands for one cell/pace or scenario name (for example `latency.ssh/burst.p95`, `jank.tabs.p95`).
 * @type {Record<string, { kind: 'relative' | 'absolute'; limit: number; floor?: number }>}
 */
export const PERF_BUDGETS = {
  'idle.cpuShown': { kind: 'relative', limit: 0.05, floor: 0.1 },
  'idle.cpuMinimized': { kind: 'relative', limit: 0.05, floor: 0.1 },
  'idle.rssMb': { kind: 'absolute', limit: 15 },
  'grid.frameP95': { kind: 'relative', limit: 0.05 },
  'latency.*.p95': { kind: 'relative', limit: 0.05 },
  'jank.*.p95': { kind: 'relative', limit: 0.05 },
  'startup.firstPaintMs': { kind: 'absolute', limit: 40 },
  'startup.firstOutputMs': { kind: 'absolute', limit: 40 },
};

/**
 * What each measurement of perf-chat.mjs must be: at most `max`, or less than `below`.
 * @type {Record<string, { max: number } | { below: number }>}
 */
export const PERF_CHAT_BUDGETS = {
  longTasksOver50: { max: 0 },
  p95FrameMs: { below: 16.7 },
  maxPostsPer16ms: { max: 1 },
  openFirstPaintMs: { below: 200 },
  rustSessionBytes: { below: 2 * 1024 * 1024 },
  rendererItemsMax: { max: 300 },
};

/** Startup marks of measure-startup.mjs behind the budgeted startup metrics. */
const STARTUP_MARKS = { 'startup.firstPaintMs': 'ready-to-show', 'startup.firstOutputMs': 'first-output' };

/** Idle runs measured on a machine busier than this (percent of all cores) are noise. */
export const MAX_MACHINE_BUSY = 25;

/** Float rounding slack so a value exactly at the limit passes. */
const EPSILON = 1e-9;

const isNum = (x) => typeof x === 'number' && Number.isFinite(x);

export function median(values) {
  const v = values.filter(isNum).sort((a, b) => a - b);
  if (!v.length) return undefined;
  return v.length % 2 ? v[(v.length - 1) / 2] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2;
}

/** The budget of one metric, or undefined for a metric without a budget. */
export function budgetFor(metric) {
  if (PERF_BUDGETS[metric]) return PERF_BUDGETS[metric];
  for (const [key, budget] of Object.entries(PERF_BUDGETS)) {
    if (!key.includes('*')) continue;
    const [head, tail] = key.split('*');
    if (metric.length > head.length + tail.length && metric.startsWith(head) && metric.endsWith(tail)) return budget;
  }
  return undefined;
}

/**
 * The budgeted metrics of one set of runs. Idle metrics are the median of the idle runs; a metric a run did not
 * produce is left out, and so is a jank scenario whose actions failed (it recorded an idle window).
 * @param {{ idle: object[]; grid: object; latency: object; jank: object; startup: { medians: Record<string, number> } }} runs
 * @returns {Record<string, number>}
 */
export function extractMetrics(runs) {
  const out = {};
  const put = (key, value) => { if (isNum(value)) out[key] = value; };
  const idle = runs.idle ?? [];
  put('idle.cpuShown', median(idle.map((r) => r?.idleShown?.total?.cpu)));
  put('idle.cpuMinimized', median(idle.map((r) => r?.idleMinimized?.total?.cpu)));
  put('idle.rssMb', median(idle.map((r) => r?.memShown?.ws)));
  put('grid.frameP95', runs.grid?.frames?.p95);
  for (const [cell, v] of Object.entries(runs.latency ?? {})) put(`latency.${cell}.p95`, v?.drawn?.p95);
  for (const [name, v] of Object.entries(runs.jank?.scenarios ?? {})) if (!v?.error) put(`jank.${name}.p95`, v?.p95);
  for (const [key, mark] of Object.entries(STARTUP_MARKS)) put(key, runs.startup?.medians?.[mark]);
  return out;
}

/**
 * Every baseline metric with a budget against the current value. A metric missing from the current run fails.
 * @param {Record<string, number>} base
 * @param {Record<string, number>} current
 * @returns {{ metric: string; base: number; current: number; limit: number; ok: boolean }[]}
 */
export function checkBudgets(base, current) {
  const rows = [];
  for (const [metric, b] of Object.entries(base)) {
    const budget = budgetFor(metric);
    if (!budget || !isNum(b)) continue;
    const limit = budget.kind === 'relative' ? Math.max(b * (1 + budget.limit), b + (budget.floor ?? 0)) : b + budget.limit;
    const c = current[metric];
    rows.push({ metric, base: b, current: isNum(c) ? c : Number.NaN, limit: +limit.toFixed(6), ok: isNum(c) && c <= limit + EPSILON });
  }
  return rows;
}

/** An idle run counts only when the whole machine stayed quiet in both idle windows. */
export function isQuietRun(idleRun) {
  const shown = idleRun?.idleShown?.machineBusy;
  const minimized = idleRun?.idleMinimized?.machineBusy;
  return isNum(shown) && isNum(minimized) && shown <= MAX_MACHINE_BUSY && minimized <= MAX_MACHINE_BUSY;
}

/**
 * The last JSON object a script printed: a single line (`console.log(JSON.stringify(x))`) or a pretty printed block
 * (`JSON.stringify(x, null, 1)`), possibly followed by status lines such as `OK`.
 */
export function parseJsonOutput(stdout) {
  const lines = String(stdout).split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].startsWith('{')) continue;
    try { return JSON.parse(lines[i]); } catch { /* maybe the start of a pretty printed block */ }
    for (let j = lines.length - 1; j > i; j--) {
      if (lines[j].trimEnd() !== '}') continue;
      try { return JSON.parse(lines.slice(i, j + 1).join('\n')); } catch { /* not this block */ }
    }
  }
  throw new Error(`no JSON object in the output: ${String(stdout).slice(-300)}`);
}

/** The `  <mark> <ms>` lines measure-startup.mjs prints after `median (ms since process start):`. */
export function parseStartupMedians(stdout) {
  const lines = String(stdout).split(/\r?\n/);
  const at = lines.findIndex((l) => l.startsWith('median (ms since process start):'));
  if (at < 0) throw new Error('no startup medians in the output');
  const medians = {};
  for (const line of lines.slice(at + 1)) {
    const m = /^\s+([a-z-]+)\s+(-?\d+(?:\.\d+)?)\s*$/.exec(line);
    if (m) medians[m[1]] = Number(m[2]);
  }
  return medians;
}

/** A plain text table of the metrics. */
export function formatMetrics(metrics) {
  const width = Math.max(6, ...Object.keys(metrics).map((k) => k.length));
  const rows = [`${'metric'.padEnd(width)}  ${'value'.padStart(10)}`];
  for (const [k, v] of Object.entries(metrics)) rows.push(`${k.padEnd(width)}  ${String(v).padStart(10)}`);
  return rows.join('\n');
}
