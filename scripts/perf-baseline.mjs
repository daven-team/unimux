#!/usr/bin/env node
// Records a performance baseline of the check build of one checkout.
//
// Usage: node scripts/perf-baseline.mjs --checkout <dir> --label <label> --out <file>
//
// Always the perf scripts next to this file, whatever <dir> is: two versions are measured the same way, get the same metric
// keys, and no launch reaches the agent CLIs of this computer (cli-guard.mjs). <dir> needs only its check build
// (npm run build:check there). 1.2.8 had no test ids: a checkout without scripts/testids.mjs is measured with
// MC_APP_DOM=1.2.8 (testids.mjs).
//
// Runs perf-idle.mjs until 3 quiet runs (--seconds=30; a run on a busy machine is repeated, at most 6 attempts),
// perf-grid.mjs <label> 20,
// perf-latency.mjs 60 --json, bench-jank.mjs --reps=5 --out=<tmp>, measure-startup.mjs 5. Writes the PerfBaseline
// JSON to <file> and prints the metrics table; exits with 1 when a scenario of bench-jank.mjs failed (its metric is left out).
// Windows only, like the perf scripts.
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { cpus, release, tmpdir, type } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractMetrics, formatMetrics, isQuietRun, parseJsonOutput, parseStartupMedians } from './perf-budget.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const IDLE_RUNS = 3;
const IDLE_ATTEMPTS = 6;

const argv = process.argv.slice(2);
const opt = (name) => {
  const i = argv.indexOf(`--${name}`);
  if (i >= 0) return argv[i + 1];
  return argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
};

function fail(message) {
  console.error(message);
  process.exit(1);
}

if (process.platform !== 'win32') fail('perf-baseline: the perf scripts measure Windows process trees; run this on Windows.');
const checkoutArg = opt('checkout');
const label = opt('label');
const outArg = opt('out');
if (!checkoutArg || !label || !outArg) fail('usage: node scripts/perf-baseline.mjs --checkout <dir> --label <label> --out <file>');
const checkout = resolve(checkoutArg);
const outFile = resolve(outArg);
const binary = join(checkout, 'src-tauri', 'target', 'check', 'release', 'unimux.exe');
if (!existsSync(binary)) fail(`perf-baseline: no check build in ${checkout}: run \`npm run build:check\` there first`);
const env = { ...process.env, MC_APP_BINARY: binary };
delete env.MC_APP_DOM;
if (!existsSync(join(checkout, 'scripts', 'testids.mjs'))) env.MC_APP_DOM = '1.2.8';

/** Runs one script on the check build of the checkout; resolves with its exit code and output. */
function runScript(script, args) {
  const path = join(ROOT, 'scripts', script);
  console.error(`perf-baseline: ${script} ${args.join(' ')}`);
  return new Promise((done, reject) => {
    const child = spawn(process.execPath, [path, ...args], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (d) => { stdout += d; });
    child.stderr.setEncoding('utf8').on('data', (d) => { stderr += d; process.stderr.write(d); });
    child.on('error', reject);
    child.on('close', (code) => done({ code: code ?? 1, stdout, stderr }));
  });
}

/** The JSON a script printed; a non-zero exit is fatal unless `tolerateExit` (the script judged its own limits). */
async function runJson(script, args, { tolerateExit = false } = {}) {
  const r = await runScript(script, args);
  if (r.code !== 0 && !tolerateExit) fail(`perf-baseline: ${script} exited with ${r.code}\n${r.stdout.slice(-2000)}`);
  if (r.code !== 0) console.error(`perf-baseline: ${script} exited with ${r.code} (its own limits); its numbers are kept`);
  return parseJsonOutput(r.stdout);
}

async function idleRuns() {
  const quiet = [];
  for (let attempt = 1; attempt <= IDLE_ATTEMPTS && quiet.length < IDLE_RUNS; attempt++) {
    const run = await runJson('perf-idle.mjs', [`${label}-idle-${attempt}`, '--seconds=30']);
    if (isQuietRun(run)) quiet.push(run);
    else console.error(`perf-baseline: idle attempt ${attempt} on a busy machine (shown ${run?.idleShown?.machineBusy} %, minimized ${run?.idleMinimized?.machineBusy} %), repeating`);
  }
  if (quiet.length < IDLE_RUNS) fail(`perf-baseline: only ${quiet.length} of ${IDLE_RUNS} quiet idle runs in ${IDLE_ATTEMPTS} attempts; close other heavy programs and retry`);
  return quiet;
}

async function jankRun() {
  const dir = mkdtempSync(join(tmpdir(), 'unimux-perf-jank-'));
  try {
    const file = join(dir, 'jank.json');
    const r = await runScript('bench-jank.mjs', ['--reps=5', `--out=${file}`]);
    if (r.code !== 0 || !existsSync(file)) fail(`perf-baseline: bench-jank.mjs exited with ${r.code} and no result file\n${r.stdout.slice(-2000)}`);
    return JSON.parse(readFileSync(file, 'utf8'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function startupRun() {
  const r = await runScript('measure-startup.mjs', ['5']);
  if (r.code !== 0) fail(`perf-baseline: measure-startup.mjs exited with ${r.code}\n${r.stdout.slice(-2000)}`);
  return { medians: parseStartupMedians(r.stdout) };
}

function commitOf(dir) {
  try { return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim(); } catch { return 'unknown'; }
}

const runs = {
  idle: await idleRuns(),
  grid: await runJson('perf-grid.mjs', [label, '20']),
  latency: await runJson('perf-latency.mjs', ['60', '--json'], { tolerateExit: true }),
  jank: await jankRun(),
  startup: await startupRun(),
};
const metrics = extractMetrics(runs);
const list = cpus();
const baseline = {
  version: 1,
  label,
  commit: commitOf(checkout),
  recordedAt: new Date().toISOString(),
  machine: { cpu: list[0]?.model?.trim() ?? 'unknown', cores: list.length, os: `${type()} ${release()}` },
  runs,
  metrics,
};
mkdirSync(dirname(outFile), { recursive: true });
writeFileSync(outFile, `${JSON.stringify(baseline, null, 1)}\n`);

console.log(formatMetrics(metrics));
console.log(`wrote ${outArg}`);
const failed = Object.entries(runs.jank.scenarios).filter(([, r]) => r.error);
if (failed.length) fail(`perf-baseline: not measured: ${failed.map(([name, r]) => `${name} (${r.error})`).join(', ')}`);
