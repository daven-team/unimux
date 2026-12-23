// The first start of 1.3.0 on a computer with a long history of agent sessions (spec 3.2, 5.6): the usage ledger reads all of
// it once. On the check build, with a scratch home without transcripts and one with `--files` Claude transcripts plus a fifth
// as many Codex rollouts, about `--mb` MB each and from the last 30 days (synthetic-transcripts.mjs):
//   - the first paint (`page-loaded` of startup.log, median of 3 first starts) may be 40 ms later with the history;
//   - the ledger has to count every token once;
//   - after it the app has to be as idle as without the history (CPU of unimux.exe over 30 s, percent of one core).
// The limits of the first paint and the idle CPU are the ones of perf-budget.mjs. No program is on the PATH.
// Prints one JSON line:
//   { firstPaintEmptyMs, firstPaintSeededMs, backfillMs, files, tokensExpected, tokensLedger, processedExpected, processedLedger,
//     idleCpuEmpty, idleCpuAfter }
// `tokens*`: every kind of token, per session (`ledger.costs`); `processed*`: without the cache reads, which the report of the
// Usage page leaves out (`ledger.report`). Exit code 1 on a breach. Windows only.
//
//   npm run build:check && node scripts/perf-backfill.mjs [--files=300] [--mb=1]
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { cpus, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { noPrograms, removeScratch } from './app-env.mjs';
import { seedState } from './chat-seed.mjs';
import { checkBudgets, MAX_MACHINE_BUSY, median } from './perf-budget.mjs';
import { killAppTreeAndWait, measurementNeedsCompleteApp, requireBuild } from './real-app.mjs';
import { claudeTranscript, codexRollout } from './synthetic-transcripts.mjs';
import { connectPage, freePort, launchApp, sleep, waitFor } from './tauri-app.mjs';

const js = JSON.stringify;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const DAYS = 30;
const STARTS = 3;
const BACKFILL_TIMEOUT_MS = 10 * 60_000;
/** `ledger:changed` comes up to 15 s after the last record, and the window reads the costs again on it. */
const SETTLE_MS = 20_000;
const IDLE_SECONDS = 30;

/** Every app of this run that may still be there. */
const children = new Set();

function numberArg(name, fallback) {
  const text = process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
  if (text === undefined) return fallback;
  const value = Number(text);
  if (!Number.isInteger(value) || value < 1) throw new Error(`--${name} takes a whole number from 1`);
  return value;
}

/** Writes the history into the home the app gets on `scratch`: the number of files, their session ids and their tokens. */
function seedHistory(scratch, claudeFiles, mb) {
  const home = join(scratch, 'home');
  const now = Date.now();
  const written = { sessions: [], tokens: 0, cached: 0 };
  const startOf = (i) => now - (1 + (i % DAYS)) * DAY;
  const write = (file, session, { text, tokens, cached }, startMs) => {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
    utimesSync(file, new Date(startMs + 8 * HOUR), new Date(startMs + 8 * HOUR));
    written.sessions.push(session);
    written.tokens += tokens;
    written.cached += cached;
  };
  // How many lines (or calls) make `mb` MB, by the size of a small one.
  const countFor = (sample, n) => Math.ceil((mb * 1024 * 1024 * n) / sample.text.length);
  const lines = countFor(claudeTranscript({ session: 'sample', lines: 100, startMs: 0, dayMs: HOUR }), 100);
  const events = countFor(codexRollout({ session: 'sample', events: 100, startMs: 0 }), 100);
  for (let i = 0; i < claudeFiles; i++) {
    const session = `qa-claude-${i}`;
    write(join(home, '.claude', 'projects', 'qa', `${session}.jsonl`), session, claudeTranscript({ session, lines, startMs: startOf(i), dayMs: 8 * HOUR }), startOf(i));
  }
  for (let i = 0; i < Math.max(1, Math.round(claudeFiles / 5)); i++) {
    const session = `qa-codex-${i}`;
    write(join(home, '.codex', 'sessions', '2026', '12', `rollout-${session}.jsonl`), session, codexRollout({ session, events, startMs: startOf(i) }), startOf(i));
  }
  return written;
}

/** Starts the app for the first time (a new data dir) in the home of `scratch`. */
function firstStart(scratch, name, port) {
  const dataDir = join(scratch, name);
  const project = join(scratch, 'project');
  mkdirSync(project, { recursive: true });
  seedState(dataDir, { projectPath: project });
  const child = launchApp({ dataDir, scratch, port, extraEnv: noPrograms() });
  children.add(child);
  return { child, dataDir };
}

async function stop(child) {
  await killAppTreeAndWait(child);
  children.delete(child);
}

/** Polls a file or a condition outside the page. */
async function until(ready, ms, label) {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = ready();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await sleep(50);
  }
}

/** The time from the start of the process to the loaded page, in ms. */
async function firstPaint(scratch, name) {
  const { child, dataDir } = firstStart(scratch, name);
  const log = join(dataDir, 'startup.log');
  const mark = await until(() => existsSync(log) && /\bpage-loaded=(\d+)/.exec(readFileSync(log, 'utf8')), 60_000, `the first paint (${name})`);
  await stop(child);
  return Number(mark[1]);
}

const machineTimes = () => cpus().reduce((sum, { times: t }) => ({ busy: sum.busy + t.user + t.sys + t.irq, all: sum.all + t.user + t.sys + t.irq + t.idle }), { busy: 0, all: 0 });

/** The CPU of the process alone (not of its WebView2) over the idle window, in percent of one core. */
function idleCpu(pid) {
  const before = machineTimes();
  const ticks = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `$p = Get-Process -Id ${pid}; $cpu = $p.TotalProcessorTime.Ticks; $t = [Diagnostics.Stopwatch]::StartNew(); Start-Sleep -Seconds ${IDLE_SECONDS}; $p.Refresh(); "$($p.TotalProcessorTime.Ticks - $cpu) $($t.Elapsed.Ticks)"`], { encoding: 'utf8', windowsHide: true });
  const after = machineTimes();
  const busy = Math.round(((after.busy - before.busy) / (after.all - before.all)) * 100);
  if (busy > MAX_MACHINE_BUSY) console.error(`the computer was ${busy} % busy in an idle window: the idle CPU is not reliable`);
  const [used, elapsed] = ticks.trim().split(' ').map(Number);
  return +((used / elapsed) * 100).toFixed(2);
}

/** A first start until the ledger has read the history, then the idle CPU, then what the ledger counted. */
async function backfill(scratch, name, { sessions }) {
  const port = await freePort();
  const { child, dataDir } = firstStart(scratch, name, port);
  const page = await connectPage(port, { timeoutMs: 60_000 });
  await waitFor(page, 'window.__mc?.useStore?.getState?.().ready === true', 60_000, 'the main window');
  // A question to the ledger would start it early, so its file says when it runs.
  await until(() => existsSync(join(dataDir, 'usage', 'ledger.sqlite')), 60_000, 'the start of the ledger');
  const started = performance.now();
  const status = await waitFor(page, `window.mc.ledger.status().then((s) => (!s.backfill.running && s.backfill.filesTotal >= ${sessions.length} ? s : null))`, BACKFILL_TIMEOUT_MS, 'the end of the backfill');
  const backfillMs = Math.round(performance.now() - started);
  if (status.readOnly || status.backfill.filesDone !== sessions.length || status.backfill.filesTotal !== sessions.length) throw new Error(`the ledger read ${js(status)}, there are ${sessions.length} files`);
  await sleep(SETTLE_MS);
  const cpu = idleCpu(child.pid);
  // Only now: a report looks at the files again.
  const processed = (await page.evaluate('window.mc.ledger.report({ days: 90 })')).totals.tokens;
  const tokens = await page.evaluate(`window.mc.ledger.costs({ sessionIds: ${js(sessions)} })
    .then((costs) => Object.values(costs).flatMap((cost) => Object.values(cost.tokens)).reduce((sum, n) => sum + (n ?? 0), 0))`);
  page.close();
  await stop(child);
  return { backfillMs, cpu, processed, tokens };
}

async function main() {
  if (process.platform !== 'win32') throw new Error('perf-backfill is Windows only');
  const claudeFiles = numberArg('files', 300);
  const mb = numberArg('mb', 1);
  requireBuild();
  measurementNeedsCompleteApp();
  const root = mkdtempSync(join(tmpdir(), 'unimux-perf-backfill-'));
  const [empty, seeded] = ['empty', 'seeded'].map((name) => join(root, name));
  try {
    const history = seedHistory(seeded, claudeFiles, mb);
    console.error(`${history.sessions.length} transcripts of about ${mb} MB written`);
    await firstPaint(empty, 'warm-up'); // the disk cache, not counted
    const paints = { [empty]: [], [seeded]: [] };
    for (let i = 1; i <= STARTS; i++) for (const scratch of [empty, seeded]) paints[scratch].push(await firstPaint(scratch, `start-${i}`));
    const without = await backfill(empty, 'data', { sessions: [] });
    const after = await backfill(seeded, 'data', history);
    const result = {
      firstPaintEmptyMs: median(paints[empty]), firstPaintSeededMs: median(paints[seeded]), backfillMs: after.backfillMs, files: history.sessions.length,
      tokensExpected: history.tokens, tokensLedger: after.tokens, processedExpected: history.tokens - history.cached, processedLedger: after.processed,
      idleCpuEmpty: without.cpu, idleCpuAfter: after.cpu,
    };
    console.log(js(result));
    const breaches = checkBudgets(
      { 'startup.firstPaintMs': result.firstPaintEmptyMs, 'idle.cpuShown': result.idleCpuEmpty },
      { 'startup.firstPaintMs': result.firstPaintSeededMs, 'idle.cpuShown': result.idleCpuAfter },
    ).filter((check) => !check.ok).map(({ metric, current, limit }) => `${metric} ${current} (limit ${limit})`);
    if (result.tokensLedger !== result.tokensExpected) breaches.push('the tokens of the sessions');
    if (result.processedLedger !== result.processedExpected) breaches.push('the tokens of the report');
    if (breaches.length) console.error(`breach: ${breaches.join(', ')}`);
    return breaches.length === 0;
  } finally {
    for (const child of children) await stop(child);
    removeScratch(root);
  }
}

main().then((ok) => process.exit(ok ? 0 : 1), (error) => {
  console.error(`FAIL ${error.message}`);
  process.exit(1);
});
