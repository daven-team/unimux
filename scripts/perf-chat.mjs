// The fake chat load of Agent mode (1.3.0): N threads (Claude, Codex and ACP in turn) that each stream 150 words a second in
// the check build, one of them shown. Prints one JSON line:
//   { threads, seconds, batchesPerSecondMax, eventsTotal, rustSessionBytes }
// batchesPerSecondMax: the most messages the page got on its chat port in one second (one per 16 ms at most);
// rustSessionBytes: the most bytes Rust held for one of the threads, without its provider process. Exit code 1 over a budget.
//
//   npm run build:check
//   node scripts/perf-chat.mjs [--threads 4] [--seconds 20]
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { removeScratch } from './app-env.mjs';
import { seedChatApp, startChatApp } from './chat-app.mjs';
import { bridgeCall, killAppTreeAndWait, quitApp, requireBuild } from './real-app.mjs';
import { sleep } from './tauri-app.mjs';

const WORDS_PER_SECOND = 150;
const PROVIDERS = ['claude', 'codex', 'opencode'];
/** The most live sessions the settings allow. */
const MAX_THREADS = 16;
const BATCHES_PER_SECOND = 63;
const SESSION_BYTES = 2 * 1024 * 1024;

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

async function main() {
  const threads = numberArg('threads', 4, MAX_THREADS);
  const seconds = numberArg('seconds', 20, 600);
  requireBuild();
  const scratch = mkdtempSync(join(tmpdir(), 'unimux-perf-chat-'));
  let child = null;
  try {
    const file = join(scratch, 'load.jsonl');
    writeFileSync(file, scenario(seconds));
    const seed = seedChatApp(scratch, { agentMode: { maxLiveSessions: Math.max(6, threads) } });
    const { page, chat } = await startChatApp(seed, { env: { UNIMUX_FAKE_SCENARIO_FILE: file }, onChild: (c) => { child = c; } });

    const ids = [];
    for (let i = 0; i < threads; i++) ids.push(await chat.thread(PROVIDERS[i % PROVIDERS.length], { visible: i === 0 }));
    const mark = await chat.mark();
    await Promise.all(ids.map((id) => chat.send(id, 'go')));

    // The buffers are fullest while the turns run, so they are measured every second until the last one ends.
    let rustSessionBytes = 0;
    const measure = async () => {
      const { threads: held } = await bridgeCall(page.evaluate, 'chatFootprint');
      rustSessionBytes = Math.max(rustSessionBytes, ...held.filter((t) => ids.includes(t.threadId)).map((t) => t.bytes));
    };
    const statuses = `window.__chatBatches.slice(${mark}).flatMap((b) => b.threads).flatMap((t) => t.events).filter((e) => e.type === 'turnEnded').map((e) => e.status)`;
    const deadline = Date.now() + seconds * 1000 + 60000;
    let done = [];
    while (done.length < threads) {
      if (Date.now() > deadline) throw new Error(`only ${done.length} of ${threads} turns ended`);
      await sleep(1000);
      await measure();
      done = await page.evaluate(statuses);
    }
    const failed = done.find((s) => s.status !== 'completed');
    if (failed) throw new Error(`a turn ended as ${JSON.stringify(failed)}`);

    const got = await page.evaluate(`(() => {
      const batches = window.__chatBatches.slice(${mark});
      return { times: batches.map((b) => b.at), events: batches.reduce((n, b) => n + b.threads.reduce((m, t) => m + t.events.length, 0), 0) };
    })()`);
    await quitApp({ child, evaluate: page.evaluate });
    page.close();

    const batchesPerSecondMax = maxPerSecond(got.times);
    console.log(JSON.stringify({ threads, seconds, batchesPerSecondMax, eventsTotal: got.events, rustSessionBytes }));
    // A session with an adapter always holds its pipe buffers: 0 means that nothing was measured.
    if (rustSessionBytes === 0) throw new Error('chatFootprint named none of the threads');
    return batchesPerSecondMax <= BATCHES_PER_SECOND && rustSessionBytes < SESSION_BYTES;
  } finally {
    await killAppTreeAndWait(child);
    removeScratch(scratch);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  main().then((ok) => process.exit(ok ? 0 : 1), (error) => {
    console.error(`FAIL ${error.message}`);
    process.exit(1);
  });
}
