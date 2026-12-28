// The performance of the Agent mode chat (1.3.0), on the check build with the fake providers. Two launches:
//   load  N threads (Claude, Codex and ACP in turn) that each stream 150 words a second, the first one on the screen
//   open  a click on the tab of a saved thread with 5,000 messages
// Prints two JSON lines:
//   { threads, seconds, batchesPerSecondMax, eventsTotal, rustSessionBytes, arrival }   the load; batchesPerSecondMax: the most
//                                                                              messages the host sent the page in one second
//   PerfChatReport (`perfChatReport` below)                                    the measurements with a budget (perf-budget.mjs)
// The pace of the messages is the host's, so it is taken where they are sent (`chatPosts` of the test bridge). `arrival` has
// the same two numbers as the page saw them, for information: a busy page takes messages later and closer together.
// With --json the first one goes to stderr, so stdout is the report alone. Exit code 1 over a budget.
//
//   npm run build:check
//   node scripts/perf-chat.mjs [--threads 4] [--seconds 20] [--json]
import { randomUUID } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { removeScratch } from './app-env.mjs';
import { seedChatApp, startChatApp } from './chat-app.mjs';
import { seedThread } from './chat-seed.mjs';
import { comparePerfChat } from './perf-compare.mjs';
import { bridgeCall, killAppTreeAndWait, quitApp, requireBuild } from './real-app.mjs';
import { sleep, waitFor } from './tauri-app.mjs';
import { tid, tidStart } from './testids.mjs';

const js = JSON.stringify;
const WORDS_PER_SECOND = 150;
const PROVIDERS = ['claude', 'codex', 'opencode'];
/** The most live sessions the settings allow. */
const MAX_THREADS = 16;
/** The messages of the thread that is opened. */
const OPEN_ITEMS = 5000;
/** One message per 16 ms. */
const BATCHES_PER_SECOND = 63;

/** The coalescing window of the host, in the unit of its sending times (µs). */
const WINDOW_US = 16_000;

/** The nearest-rank 95th percentile. */
export function p95(values) {
  return [...values].sort((a, b) => a - b)[Math.ceil(0.95 * values.length) - 1];
}

/** The most of `times` (ascending) inside any window as long as `window` (in the unit of `times`), its end not included. */
export function maxPerWindow(times, window) {
  let most = 0;
  let first = 0;
  times.forEach((at, i) => {
    while (at - times[first] >= window) first++;
    most = Math.max(most, i - first + 1);
  });
  return most;
}

/**
 * The report of what was measured: the durations of the long tasks and the time between frames (ms), when the host sent
 * something on the chat port (µs, whole numbers), and the bytes Rust held for each session without its provider process.
 */
export function perfChatReport({ longTasks, frames, sentUs, openFirstPaintMs, sessionBytes, heldItemsMax }) {
  return {
    longTasksOver50: longTasks.filter((ms) => ms > 50).length,
    p95FrameMs: p95(frames),
    maxPostsPer16ms: maxPerWindow(sentUs, WINDOW_US),
    openFirstPaintMs,
    rustSessionBytes: Math.max(...sessionBytes),
    rendererItemsMax: heldItemsMax,
  };
}

/** The fields of a report that are over their budget. */
export function perfChatBreaches(report) {
  return comparePerfChat(report).filter((check) => !check.ok).map((check) => check.metric);
}

function numberArg(name, fallback, max) {
  const at = process.argv.indexOf(`--${name}`);
  if (at < 0) return fallback;
  const value = Number(process.argv[at + 1]);
  if (!Number.isInteger(value) || value < 1 || value > max) throw new Error(`--${name} takes a whole number from 1 to ${max}`);
  return value;
}

/** The most of `times` (ms, ascending) in one second, counted in whole seconds from the first. */
export function maxPerSecond(times) {
  const counts = new Map();
  for (const at of times) {
    const second = Math.floor((at - times[0]) / 1000);
    counts.set(second, (counts.get(second) ?? 0) + 1);
  }
  return Math.max(0, ...counts.values());
}

/** One turn that streams for `seconds`, a delta per word. */
function scenario(seconds) {
  const words = WORDS_PER_SECOND * seconds;
  return `${JSON.stringify({ phase: 'turn', n: '*', steps: [{ rate: WORDS_PER_SECOND }, { text: Array(words).fill('word').join(' '), chunks: words }, { end: {} }] })}\n`;
}

/** Collects the frames and the long tasks of the page from now on (a long task of the start is not of the load). */
const START_PROBE = `(() => {
  const probe = window.__perfChat = { frames: [], longTasks: [], on: true };
  const from = performance.now();
  new PerformanceObserver((list) => {
    for (const task of list.getEntries()) if (probe.on && task.startTime >= from) probe.longTasks.push(task.duration);
  }).observe({ type: 'longtask', buffered: true });
  let last = null;
  const frame = (at) => {
    if (!probe.on) return;
    if (last !== null) probe.frames.push(at - last);
    last = at;
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
  return true;
})()`;
const STOP_PROBE = '(() => { const { frames, longTasks } = window.__perfChat; window.__perfChat.on = false; return { frames, longTasks }; })()';

/** Starts the app on `seed`, runs `measure({ page, chat, ui })` and quits. */
async function withApp(seed, env, measure) {
  let child = null;
  try {
    const app = await startChatApp(seed, { env, onChild: (c) => { child = c; } });
    const measured = await measure(app);
    await quitApp({ child, evaluate: app.page.evaluate });
    app.page.close();
    return measured;
  } finally {
    await killAppTreeAndWait(child);
  }
}

const SEEN = { agentModeNoticeSeen: true };

async function measureLoad(scratch, threads, seconds) {
  const file = join(scratch, 'load.jsonl');
  writeFileSync(file, scenario(seconds));
  const seed = seedChatApp(join(scratch, 'load'), { agentMode: { maxLiveSessions: Math.max(6, threads) }, settings: SEEN });
  return withApp(seed, { UNIMUX_FAKE_SCENARIO_FILE: file }, async ({ page, chat, ui }) => {
    const ids = [];
    for (let i = 0; i < threads; i++) ids.push(await chat.thread(PROVIDERS[i % PROVIDERS.length], { visible: false }));
    await ui.openAgentMode();
    await ui.openThread(ids[0]);
    await sleep(1000); // the chunks of the chat are loaded and drawn

    const mark = await chat.mark();
    await page.evaluate(START_PROBE);
    await bridgeCall(page.evaluate, 'chatPosts', { start: true });
    await Promise.all(ids.map((id) => chat.send(id, 'go')));

    // The buffers are fullest while the turns run, so they are measured every second until the last one ends.
    const sessionBytes = [];
    const statuses = `window.__chatBatches.slice(${mark}).flatMap((b) => b.threads).flatMap((t) => t.events).filter((e) => e.type === 'turnEnded').map((e) => e.status)`;
    const deadline = Date.now() + seconds * 1000 + 60000;
    let done = [];
    while (done.length < threads) {
      if (Date.now() > deadline) throw new Error(`only ${done.length} of ${threads} turns ended`);
      await sleep(1000);
      const { threads: held } = await bridgeCall(page.evaluate, 'chatFootprint');
      sessionBytes.push(...held.filter((t) => ids.includes(t.threadId)).map((t) => t.bytes));
      done = await page.evaluate(statuses);
    }
    const { frames, longTasks } = await page.evaluate(STOP_PROBE);
    const failed = done.find((s) => s.status !== 'completed');
    if (failed) throw new Error(`a turn ended as ${js(failed)}`);

    const got = await page.evaluate(`(() => {
      const batches = window.__chatBatches.slice(${mark});
      return { arrivedMs: batches.map((b) => b.at), eventsTotal: batches.reduce((n, b) => n + b.threads.reduce((m, t) => m + t.events.length, 0), 0) };
    })()`);
    const sentUs = (await bridgeCall(page.evaluate, 'chatPosts')).posts.main ?? [];
    const { heldItemsMax } = await page.evaluate('window.__mc.chatWire.stats()');
    // Nothing measured is no good result. A session with an adapter always holds its pipe buffers.
    if (!sessionBytes.some((bytes) => bytes > 0)) throw new Error('chatFootprint named none of the threads');
    // The host's record is of these messages: it has at least every one the page got.
    if (sentUs.length < got.arrivedMs.length) throw new Error(`the host noted ${sentUs.length} messages, the page got ${got.arrivedMs.length}`);
    if (frames.length === 0) throw new Error('the page drew no frames');
    if (heldItemsMax === 0) throw new Error('the thread on the screen got nothing');
    return { frames, longTasks, sessionBytes, heldItemsMax, sentUs, ...got };
  });
}

/** From the click on the tab of a long thread to the frame that has its first messages, in ms. */
async function measureOpen(scratch) {
  const [shown, long] = [randomUUID(), randomUUID()];
  const seed = seedChatApp(join(scratch, 'open'), { agentMode: { openThreads: [shown, long] }, settings: { ...SEEN, appMode: 'agent' } });
  const thread = { projectId: seed.projectId, cwd: seed.project };
  seedThread(seed.dataDir, { ...thread, threadId: shown, items: 20 });
  seedThread(seed.dataDir, { ...thread, threadId: long, items: OPEN_ITEMS, updatedAt: Date.now() - 60000 });
  return withApp(seed, {}, async ({ page, ui }) => {
    await ui.openAgentMode();
    await ui.shown(shown);
    await ui.see(tidStart(`chat-row-${shown}`), 'the messages of the short thread');
    // The list shows the threads of an agent after a click on it.
    await ui.see(`${tid('agent-item-builtin-claude')}, ${tid(`thread-item-${long}`)}`, 'the agent in the list');
    if (!(await ui.has(tid(`thread-item-${long}`)))) await ui.click(tid('agent-item-builtin-claude'));
    await ui.see(tid(`thread-item-${long}`), 'the long thread in the list');
    await sleep(1000);
    await page.evaluate(`(() => {
      const start = performance.now();
      document.querySelector(${js(tid(`thread-item-${long}`))}).click();
      const look = () => requestAnimationFrame(() => {
        if (!document.querySelector(${js(tidStart(`chat-row-${long}`))})) return look();
        requestAnimationFrame(() => { window.__openMs = performance.now() - start; });
      });
      look();
      return true;
    })()`);
    return waitFor(page, 'window.__openMs', 15000, 'the messages of the long thread');
  });
}

async function main() {
  const threads = numberArg('threads', 4, MAX_THREADS);
  const seconds = numberArg('seconds', 20, 600);
  const isJson = process.argv.includes('--json');
  requireBuild();
  const scratch = mkdtempSync(join(tmpdir(), 'unimux-perf-chat-'));
  try {
    const { eventsTotal, arrivedMs, ...load } = await measureLoad(scratch, threads, seconds);
    const report = perfChatReport({ ...load, openFirstPaintMs: await measureOpen(scratch) });
    const batchesPerSecondMax = maxPerSecond(load.sentUs.map((us) => us / 1000));
    const arrival = { batchesPerSecondMax: maxPerSecond(arrivedMs), maxPer16ms: maxPerWindow(arrivedMs, 16) };
    const line = js({ threads, seconds, batchesPerSecondMax, eventsTotal, rustSessionBytes: report.rustSessionBytes, arrival });
    if (isJson) console.error(line);
    else console.log(line);
    console.log(js(report));
    const over = [...perfChatBreaches(report), ...(batchesPerSecondMax > BATCHES_PER_SECOND ? ['batchesPerSecondMax'] : [])];
    if (over.length > 0) console.error(`over the budget: ${over.join(', ')}`);
    return over.length === 0;
  } finally {
    removeScratch(scratch);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  main().then((ok) => process.exit(ok ? 0 : 1), (error) => {
    console.error(`FAIL ${error.message}`);
    process.exit(1);
  });
}
