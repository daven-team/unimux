// The longest time the chat stands still over what is in it: one endless word, a huge block of code, table or diff, deep
// nesting, thousands of links. Each content is drawn the way it comes: an answer whole and in pieces (as it streams), a
// message of the user, a step that is opened, a request that waits. On the check build with the fake providers.
// Prints a line for each content; exit code 1 when one kept the page busy for longer than BUDGET_MS (or its own in KNOWN).
//
//   npm run build:check && node scripts/perf-chat-content.mjs [--only=word,table] [--json=<file>]
//   node scripts/perf-chat-content.mjs --compare=before.json,after.json
//
// MC_APP_BINARY takes another check build and MC_UI_DIR another interface.
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { removeScratch } from './app-env.mjs';
import { seedChatApp, startChatApp } from './chat-app.mjs';
import { seedThread } from './chat-seed.mjs';
import { killAppTreeAndWait, requireBuild } from './real-app.mjs';
import { sleep } from './tauri-app.mjs';
import { tid, tidStart } from './testids.mjs';

const js = JSON.stringify;
/** A frame that takes longer is felt; a machine that also builds something needs the room. */
const BUDGET_MS = 300;
/** What is known to take longer, and how long it may. */
const KNOWN = {
  'table streams': 600, // 5000 rows written while one watches: the browser lays the whole table out again
  'typedLog typed': 1500, // 1.3 MB pasted into the field, which is one text for the browser
};
/** A page that says nothing for this long is given up, and the next content gets a new app. */
const GIVE_UP_MS = 90_000;
/** The pieces of an answer that streams, and how long the whole of it is waited for. */
const PIECES = 60;
const PIECE_MS = 30;
const STREAM_MS = 25_000;

const rep = (part, size) => part.repeat(Math.ceil(size / part.length)).slice(0, size);
const lines = (count, line) => Array.from({ length: count }, (_, i) => line(i)).join('\n');
const base64 = (size) => rep('iVBORw0KGgoAAAANSUhEUgAABkAAAAOECAIAAAB2lEQVR4nOzdd3xT9f7H8W', size);

/** What an answer can hold. */
export const TEXTS = {
  prose: rep('Some words of an answer, and more. ', 200_000),
  word: rep('A', 200_000),
  base64: `Here it is: ${base64(200_000)}`,
  cjk: rep('\u6F22\u5B57\u4EEE\u540D', 100_000),
  marks: rep('\u0301', 20_000),
  code: `\`\`\`ts\n${lines(12_000, (i) => `const row${i} = { b: "c", d: [1, 2] }; // x`)}\n\`\`\``,
  codeLine: `\`\`\`js\n${rep('function a(b){return b?c(b):"d"};', 300_000)}\n\`\`\``,
  codeColours: `\`\`\`ts\n${lines(690, (i) => `const row${i} = { b: "c", d: [1, 2] }; // x`)}\n\`\`\``,
  codeWord: `\`\`\`\n${base64(300_000)}\n\`\`\``,
  inlineCode: `Look at \`${base64(100_000)}\` there`,
  table: `| a | b | c |\n|---|---|---|\n${lines(5000, (i) => `| row ${i} | \`x${i}\` | some words |`)}`,
  tableCell: `| a | b |\n|---|---|\n| ${base64(100_000)} | b |`,
  list: lines(5000, (i) => `- item ${i} with **bold** words`),
  nestedList: lines(300, (i) => `${'  '.repeat(i)}- level ${i}`),
  quotes: `${rep('> ', 6000)}deep`,
  fewQuotes: `${rep('> ', 600)}deep`,
  links: rep('[a link](https://example.com/a) and ', 180_000),
  addresses: rep('https://a.b/c?d=e ', 100_000),
  paragraphs: lines(4000, (i) => `Paragraph ${i} of the answer.\n`),
  heading: `# ${rep('word ', 50_000)}`,
  stars: rep('**a ', 50_000),
  ticks: rep('`a ', 50_000),
  brackets: rep('[a](', 50_000),
  tags: rep('<a ', 50_000),
  comments: rep('<!--', 50_000),
  signs: rep('|', 50_000),
};

const item = (body) => ({ startedAt: 1, endedAt: 2, ...body });
const diff = (body) => ({ kind: 'fileChange', changes: [{ path: 'src/a.ts', kind: 'edit', unifiedDiff: body, stats: { added: 5000, removed: 0 }, truncated: false }] });
const command = (text, outputTail) => ({ kind: 'command', command: text, cwd: '', exitCode: 0, outputTail, durationMs: 5 });

/** Steps, each opened by a click. The sizes are those the service lets through; a command and a thought have no limit. */
export const STEPS = {
  output: command('build', lines(800, (i) => `line ${i} of it`).slice(0, 16_384)),
  outputLine: command('cat a.min.js', base64(16_384)),
  heredoc: command(`cat > a <<'E'\n${lines(6000, (i) => `line ${i} of the file`)}\nE`, ''),
  commandWord: command(`echo ${base64(150_000)}`, ''),
  diff: diff(`@@ -0,0 +1,5000 @@\n${lines(5000, (i) => `+const row${i} = ${i};`)}`),
  diffLine: diff(`@@ -1 +1 @@\n+${base64(195_000)}`),
  thought: { kind: 'reasoning', text: rep('A', 100_000) },
};

/** Messages of the user. */
export const SAID = {
  saidWord: rep('A', 200_000),
  saidBase64: base64(1_000_000),
  saidLog: lines(12_000, (i) => `2026-01-01 12:00:00 info line ${i} of a pasted log`),
  saidMegabyte: lines(20_000, (i) => `2026-01-01 12:00:00 info line ${i} of a pasted log`),
  saidQuote: `${lines(3000, (i) => `> quoted line ${i}`)}\n\nAnd?`,
};

/** What is pasted into the field of the message. */
export const TYPED = {
  typedWord: rep('A', 200_000),
  typedLog: SAID.saidMegabyte,
};

/** Requests that wait for the user. */
const options = [{ id: 'allow', label: 'Zezw\u00F3l', kind: 'allowOnce' }, { id: 'deny', label: 'Odm\u00F3w', kind: 'deny' }];
export const REQUESTS = {
  askWrite: { kind: 'tool', summary: 'Write', details: { tool: 'Write', input: { file_path: 'a.ts', content: lines(6000, (i) => `const row${i} = ${i};`) } }, options },
  askWord: { kind: 'tool', summary: 'Write', details: { tool: 'Write', input: { file_path: 'a.b64', content: rep('A', 200_000) } }, options },
  askCommand: { kind: 'command', summary: 'cat', details: { command: `echo ${base64(150_000)}` }, options },
  askDiff: { kind: 'fileChange', summary: 'a.ts', details: { changes: STEPS.diff.changes }, options },
  askDiffLine: { kind: 'fileChange', summary: 'a.b64', details: { changes: STEPS.diffLine.changes }, options },
};

/**
 * Watches the page: a timer that comes late says how long nothing else could run, whatever kept it busy (`gaps`, with the
 * drawing of the frame in them). The frames only say who it was: the browser does not tell about all of them.
 */
const WATCH = `(() => {
  const w = window.__still = { gaps: [], by: [], last: performance.now(), busyAt: performance.now() };
  const tick = () => {
    const now = performance.now();
    if (now - w.last > 50) { w.gaps.push(Math.round(now - w.last)); w.busyAt = now; }
    w.last = now;
    setTimeout(tick, 0);
  };
  tick();
  w.observer = new PerformanceObserver((list) => {
    for (const f of list.getEntries()) for (const s of f.scripts) w.by.push({ ms: Math.round(s.duration), layout: Math.round(s.forcedStyleAndLayoutDuration), name: s.sourceFunctionName || s.invoker });
  });
  w.observer.observe({ type: 'long-animation-frame' });
  return true;
})()`;

/** Pushes the events of a turn into `thread` as the service would, and answers when the page is through with them. */
const PUSH = `window.__push = (thread, events) => window.__mc.chatWire.push({ seq: 1e9 + (window.__pushed = (window.__pushed ?? 0) + 1), threads: [{ threadId: thread, events }] });
window.__quiet = async (ms = 700) => { const until = performance.now() + 80000, from = performance.now(); while (performance.now() < until) { await new Promise((r) => setTimeout(r, 50)); if (performance.now() - Math.max(from, window.__still.busyAt) > ms) return true; } return false; }; true`;

function withTimeout(promise, ms) {
  let timer;
  return Promise.race([promise, new Promise((_, fail) => { timer = setTimeout(() => fail(new Error('gave up')), ms); })]).finally(() => clearTimeout(timer));
}

/** The runs: `[name, way]`, with what to do on the page of an app that shows an empty thread. */
function runsOf(only) {
  const wanted = (name) => !only || only.has(name);
  const of = (all, ...ways) => Object.keys(all).filter(wanted).flatMap((name) => ways.map((way) => [name, way]));
  return [...of(TEXTS, 'whole', 'streams'), ...of(SAID, 'said'), ...of(STEPS, 'step'), ...of(REQUESTS, 'asks'), ...of(TYPED, 'typed')];
}

async function measure(scratch, runs, note) {
  const left = [...runs];
  let round = 0;
  while (left.length > 0) {
    const seed = seedChatApp(join(scratch, `app${round++}`), { settings: { agentModeNoticeSeen: true } });
    const threads = new Map(left.map(([name, way], i) => [`${name} ${way}`, { id: randomUUID(), at: Date.now() - 1000 * (i + 2) }]));
    const home = randomUUID();
    const thread = { projectId: seed.projectId, cwd: seed.project, items: 2 };
    seedThread(seed.dataDir, { ...thread, threadId: home, title: 'Home' });
    for (const [key, { id, at }] of threads) {
      seedThread(seed.dataDir, { ...thread, threadId: id, title: key, updatedAt: at });
      const [name, way] = key.split(' ');
      if (way !== 'whole') continue;
      const file = join(seed.dataDir, 'chat', 'threads', `${id}.jsonl`);
      const logged = readFileSync(file, 'utf8').trim().split('\n').map((line) => { const e = JSON.parse(line); if (e.event.item) e.event.item.text = TEXTS[name]; return js(e); });
      writeFileSync(file, `${logged.join('\n')}\n`);
    }
    // The list shows a chat with something unread, however old it is.
    const index = join(seed.dataDir, 'chat', 'threads.json');
    const saved = JSON.parse(readFileSync(index, 'utf8'));
    writeFileSync(index, js({ ...saved, threads: saved.threads.map((t) => (t.id === home ? t : { ...t, unread: 1 })) }));
    let child = null;
    try {
      const { page, ui } = await startChatApp(seed, { onChild: (c) => { child = c; } });
      await ui.openAgentMode();
      // Its row can come a moment after the click on the agent that brings it.
      await ui.openThread(home).catch(() => ui.openThread(home));
      await sleep(1500);
      await page.evaluate(WATCH);
      await page.evaluate(PUSH);
      while (left.length > 0) {
        const [name, way] = left[0];
        const { id } = threads.get(`${name} ${way}`);
        left.shift();
        const turnId = `${id}:9`;
        const whole = { ...item(STEPS[name] ?? {}), id: `${turnId}:1`, turnId };
        const work = async () => {
          // The frames of a thread that opens are only those of the content when it is in the thread already.
          if (way !== 'whole') { await ui.openThread(id); await page.evaluate('window.__quiet()'); }
          await page.evaluate('(window.__still.gaps.length = 0, window.__still.by.length = 0, true)');
          if (way === 'whole') await ui.openThread(id);
          if (way === 'streams') {
            await page.evaluate(`(async () => {
              const text = ${js(TEXTS[name])}, item = { id: ${js(whole.id)}, turnId: ${js(turnId)}, startedAt: 1, endedAt: null, kind: 'agentMessage', text: '' };
              const push = (e) => window.__push(${js(id)}, e), from = performance.now(), size = Math.ceil(text.length / ${PIECES});
              push([{ type: 'turnStarted', turnId: item.turnId, origin: 'user' }, { type: 'itemStarted', item }]);
              for (let at = 0; at < text.length && performance.now() - from < ${STREAM_MS}; at += size) {
                push([{ type: 'textDelta', itemId: item.id, text: text.slice(at, at + size) }]);
                await new Promise((r) => setTimeout(r, ${PIECE_MS}));
              }
              push([{ type: 'itemCompleted', item: { ...item, text, endedAt: 2 } }, { type: 'turnEnded', turnId: item.turnId, status: { status: 'completed' }, durationMs: 1 }]);
              return true;
            })()`);
          }
          if (way === 'said') await page.evaluate(`(window.__push(${js(id)}, [{ type: 'turnStarted', turnId: ${js(turnId)}, origin: 'user' }, { type: 'userMessage', itemId: ${js(`${turnId}:0`)}, text: ${js(SAID[name])}, attachments: [] }]), true)`);
          if (way === 'step') {
            await page.evaluate(`(window.__push(${js(id)}, [{ type: 'turnStarted', turnId: ${js(turnId)}, origin: 'user' }, { type: 'itemCompleted', item: ${js(whole)} }]), true)`);
            await sleep(400);
            await page.evaluate(`(document.querySelector(${js(tid('chat-live-toggle'))})?.click(), true)`);
            await ui.see(`[data-testid="chat-step-toggle-${whole.id}"]`, 'the step');
            await ui.click(`[data-testid="chat-step-toggle-${whole.id}"]`);
            await ui.see(`[data-testid="chat-step-toggle-${whole.id}"][aria-expanded="true"]`, 'what the step holds');
            // "Show more" is part of it.
            await page.evaluate(`(document.querySelector(${js(`${tid('chat-output-more')}, ${tidStart('chat-diff-more-')}`)})?.click(), true)`);
          }
          if (way === 'typed') {
            await page.evaluate(`(() => { const el = document.querySelector('textarea[data-testid="chat-composer"]'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(el, ${js(TYPED[name])}); el.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
          }
          if (way === 'asks') {
            await page.evaluate(`(window.__push(${js(id)}, [{ type: 'turnStarted', turnId: ${js(turnId)}, origin: 'user' }, { type: 'approval', request: ${js({ requestId: `r-${id}`, ...REQUESTS[name] })} }]), true)`);
            await ui.see(`[data-testid="approval-card-r-${id}"]`, 'the request');
          }
          await page.evaluate('window.__quiet()');
          return page.evaluate(`({ ms: Math.max(0, ...window.__still.gaps), total: window.__still.gaps.reduce((n, ms) => n + ms, 0), by: window.__still.by.sort((a, b) => b.ms - a.ms)[0] ?? null, nodes: document.querySelectorAll(${js(`${tid('chat-list')} *`)}).length, isThere: !!document.querySelector(${js(tid('chat-list'))}) })`);
        };
        try {
          const { isThere, ...one } = await withTimeout(work(), GIVE_UP_MS);
          if (!isThere) throw new Error('the chat is gone');
          note(name, way, one);
          await withTimeout(ui.openThread(home), GIVE_UP_MS);
        } catch (error) {
          note(name, way, { ms: null, total: null, nodes: null, by: null, error: String(error.message).split('\n')[0] });
          break; // a new app
        }
      }
      page.close();
    } finally {
      await killAppTreeAndWait(child);
    }
  }
}

const option = (name) => process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);

async function main() {
  const compared = option('compare');
  if (compared) {
    const [before, after] = compared.split(',').map((file) => JSON.parse(readFileSync(file, 'utf8')));
    const cell = (one) => (one === undefined ? '-' : one.ms === null ? `over ${GIVE_UP_MS}` : String(one.ms));
    for (const key of Object.keys(after)) console.log(`${key.padEnd(24)} ${cell(before[key]).padStart(10)} > ${cell(after[key])}`);
    return true;
  }
  requireBuild();
  const scratch = mkdtempSync(join(tmpdir(), 'unimux-perf-content-'));
  const found = {};
  try {
    const only = option('only');
    await measure(scratch, runsOf(only && new Set(only.split(','))), (name, way, one) => {
      found[`${name} ${way}`] = one;
      const by = one.by ? `${one.by.name} ${one.by.ms} ms, layout ${one.by.layout}` : one.error ?? '';
      console.log(`${name.padEnd(14)} ${way.padEnd(8)} ${String(one.ms ?? 'gave up').padStart(8)} ms  sum ${String(one.total ?? '-').padStart(6)}  nodes ${String(one.nodes ?? '-').padStart(6)}  ${by}`);
      if (option('json')) writeFileSync(option('json'), js(found, null, 1));
    });
  } finally {
    removeScratch(scratch);
  }
  const over = Object.entries(found).filter(([, { ms }]) => ms === null || ms > BUDGET_MS).map(([key]) => key);
  const known = over.filter((key) => found[key].ms !== null && found[key].ms <= KNOWN[key]);
  if (known.length > 0) console.log(`known to take longer: ${known.join(', ')}`);
  const faults = over.filter((key) => !known.includes(key));
  if (faults.length > 0) console.error(`longer than ${BUDGET_MS} ms: ${faults.join(', ')}`);
  return faults.length === 0;
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  main().then((ok) => process.exit(ok ? 0 : 1), (error) => { console.error(`FAIL ${error.stack}`); process.exit(1); });
}
