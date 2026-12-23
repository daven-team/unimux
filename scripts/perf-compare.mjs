#!/usr/bin/env node
// Compares two recordings of perf-baseline.mjs, and a report of perf-chat.mjs, with the budgets of perf-budget.mjs (no
// limits of its own).
//
// Usage: node scripts/perf-compare.mjs <baseline.json> <current.json>
//
// Exit codes: 0 every metric of the baseline is within its budget, 1 one is not or is missing from the current run,
// 2 the two were recorded on different machines (nothing compared) or the arguments are wrong.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { checkBudgets, PERF_CHAT_BUDGETS } from './perf-budget.mjs';

/** Both recordings come from the same processor and system: other numbers cannot be compared. */
export function sameMachine(a, b) {
  return ['cpu', 'cores', 'os'].every((key) => a.machine[key] === b.machine[key]);
}

/**
 * `checks`: the budgets of the metrics both recordings have (none on different machines); `missing`: the metrics of the
 * baseline the current recording does not have, sorted.
 */
export function compareBaselines(base, current) {
  if (!sameMachine(base, current)) return { sameMachine: false, checks: [], missing: [] };
  const keys = Object.keys(base.metrics);
  const both = Object.fromEntries(keys.filter((key) => key in current.metrics).map((key) => [key, base.metrics[key]]));
  return { sameMachine: true, checks: checkBudgets(both, current.metrics), missing: keys.filter((key) => !(key in current.metrics)).sort() };
}

/** The budgets of the chat, for the report perf-chat.mjs prints (`base` is the budget too); a missing measurement fails. */
export function comparePerfChat(report) {
  return Object.entries(PERF_CHAT_BUDGETS).map(([metric, { max, below }]) => {
    const limit = max ?? below;
    const current = report[metric] ?? Number.NaN;
    return { metric, base: limit, current, limit, ok: max === undefined ? current < below : current <= max };
  });
}

function main() {
  const files = process.argv.slice(2);
  if (files.length !== 2) {
    console.error('usage: node scripts/perf-compare.mjs <baseline.json> <current.json>');
    return 2;
  }
  const [base, current] = files.map((file) => JSON.parse(readFileSync(file, 'utf8')));
  console.log(`${base.label} (${base.commit}) vs ${current.label} (${current.commit})`);
  const result = compareBaselines(base, current);
  if (!result.sameMachine) {
    console.error(`different machines, nothing compared: ${JSON.stringify(base.machine)} and ${JSON.stringify(current.machine)}`);
    return 2;
  }
  console.table(result.checks);
  if (result.missing.length) console.error(`missing from ${current.label}: ${result.missing.join(', ')}`);
  return result.missing.length || result.checks.some((check) => !check.ok) ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = main();
