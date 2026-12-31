// Real-app check of the usage ledger and the Usage page (1.3.0, plan 07 US-3.5) on the `check` build: a scratch data dir and
// a scratch home with a few transcripts of the last days (Claude: one message on two lines, a sidechain, a subagent and a
// `<synthetic>` line; Codex: the same token count twice), one project at their folder and one Claude cell with the session.
// PATH is cut to the system folders, so no real CLI starts; the window stays off screen. It checks, in order, that:
//   1. the page's chunk (with the chart code) is not loaded before the page is opened;
//   2. the cell header shows the cost of the session, as computed here from prices.json;
//   3. the "..." menu of the rail opens the page and its token figure and API value equal the expected sums;
//   4. the periods (weekly buckets for 90 days), the Tokens metric, the data table, every breakdown and the notes about the
//      estimates work;
//   5. after a normal quit the ledger file is in the scratch data dir and nothing is new in the real profile.
// The screenshots (100 % and 150 % scale) stay in a temp folder of their own, which is printed.
//
//   npm run build:check && node scripts/verify-usage-page.mjs        (--keep leaves the scratch folder for inspection)
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cutPath, removeScratch } from './app-env.mjs';
import { killAppTreeAndWait, quitApp, requireBuild, ROOT } from './real-app.mjs';
import { claudeProjectDir, openUsagePage } from './restart-checks/usage.mjs';
import { connectPage, freePort, launchApp, realProfileMarkers, waitFor } from './tauri-app.mjs';
import { tid, tidStart } from './testids.mjs';

const js = JSON.stringify;
const keep = process.argv.includes('--keep');
const CELL = 'usage-cell';
const SESSION = 's1';
const CODEX_SESSION = 'cx1';
const DAY_MS = 86_400_000;
/** What an open page needs: its own chunk, with the chart code in it or in a chunk of its own. */
const LAZY = /UsagePage|charts|StackedBars/;

requireBuild();

const scratch = mkdtempSync(join(tmpdir(), 'unimux-usage-'));
const shots = mkdtempSync(join(tmpdir(), 'unimux-usage-shots-'));
const dataDir = join(scratch, 'data');
const project = join(scratch, 'project');
const home = join(scratch, 'home');
for (const dir of [dataDir, project, home]) mkdirSync(dir, { recursive: true });

/** A named check: throws with its name, so the run stops at the first one that fails. */
function expect(name, ok, detail = '') {
  if (!ok) throw new Error(`${name}${detail ? `: ${detail}` : ''}`);
  console.log(`PASS ${name}`);
}

// ── the seeded transcripts ──
const now = Date.now();
const daysAgo = (n) => new Date(now - n * DAY_MS);
/** The local calendar day the ledger files a time under. */
const localDay = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** The API calls the ledger has to count, each once; the counts are the ones of the last line of a call. */
const CALLS = {
  message: { provider: 'claude', model: 'claude-opus-5-5', at: daysAgo(1), tokens: { input: 12, cachedInput: 900_000, cacheWrite5m: 2000, cacheWrite1h: 500, output: 420 } },
  sidechain: { provider: 'claude', model: 'claude-opus-5-5', at: daysAgo(2), tokens: { input: 8, cachedInput: 100_000, cacheWrite5m: 300, output: 90 } },
  subagent: { provider: 'claude', model: 'claude-haiku-4-5-20251001', at: daysAgo(3), tokens: { input: 20, cachedInput: 50_000, output: 200 } },
  codex: { provider: 'codex', model: 'gpt-6.1-sol', at: daysAgo(4), tokens: { input: 500, cachedInput: 1000, output: 180, reasoning: 120 } },
};
const CLAUDE_CALLS = [CALLS.message, CALLS.sidechain, CALLS.subagent];

/** A line of a Claude transcript for a call; `output` replaces the final count (an earlier line of the message). */
function claudeLine(id, call, { sidechain = false, output = call.tokens.output, model = call.model } = {}) {
  const t = call.tokens;
  return {
    type: 'assistant', isSidechain: sidechain, uuid: `u-${id}-${output}`, requestId: `req_${id}`, sessionId: SESSION, cwd: project, timestamp: call.at.toISOString(),
    message: {
      id: `msg_${id}`, type: 'message', role: 'assistant', model, content: [],
      usage: {
        input_tokens: t.input, cache_read_input_tokens: t.cachedInput, cache_creation_input_tokens: (t.cacheWrite5m ?? 0) + (t.cacheWrite1h ?? 0),
        cache_creation: { ephemeral_5m_input_tokens: t.cacheWrite5m ?? 0, ephemeral_1h_input_tokens: t.cacheWrite1h ?? 0 }, output_tokens: output,
      },
    },
  };
}

function writeLines(file, lines) {
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, lines.map((line) => `${js(line)}\n`).join(''));
}

function seedTranscripts() {
  const conversations = join(home, '.claude', 'projects', claudeProjectDir(project));
  writeLines(join(conversations, `${SESSION}.jsonl`), [
    claudeLine('main', CALLS.message, { output: 1 }),
    claudeLine('main', CALLS.message),
    claudeLine('side', CALLS.sidechain, { sidechain: true }),
    claudeLine('synthetic', { ...CALLS.message, tokens: { input: 7777, cachedInput: 0, output: 7777 } }, { model: '<synthetic>' }),
  ]);
  writeLines(join(conversations, SESSION, 'subagents', 'agent-1.jsonl'), [claudeLine('sub', CALLS.subagent, { sidechain: true })]);

  const { at, model, tokens: t } = CALLS.codex;
  const timestamp = at.toISOString();
  const counts = {
    input_tokens: t.input + t.cachedInput, cached_input_tokens: t.cachedInput, output_tokens: t.output + t.reasoning, reasoning_output_tokens: t.reasoning,
    total_tokens: t.input + t.cachedInput + t.output + t.reasoning,
  };
  const count = { timestamp, type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: counts, last_token_usage: counts, model_context_window: 475_000 } } };
  const [year, month, day] = localDay(at).split('-');
  writeLines(join(home, '.codex', 'sessions', year, month, day, `rollout-${timestamp.slice(0, 19).replaceAll(':', '-')}-${CODEX_SESSION}.jsonl`), [
    { timestamp, type: 'session_meta', payload: { id: CODEX_SESSION, cwd: project, originator: 'codex_cli_rs' } },
    { timestamp, type: 'turn_context', payload: { cwd: project, model } },
    count,
    count,
  ]);
}

function seedState() {
  writeFileSync(join(dataDir, 'state.json'), js({
    version: 1, activeProjectId: 'p',
    projects: [{ id: 'p', name: 'Usage check', path: project, color: '#3b82f6', archive: [], activeTabId: 't', tabs: [{
      id: 't', name: 'Grid', layout: { cols: 1, rows: 1, areas: [{ col: 0, row: 0, colSpan: 1, rowSpan: 1 }] },
      cells: [{ id: CELL, name: 'Agent', profileId: 'claude', session: { cli: 'claude', id: SESSION, confirmed: true } }],
    }] }],
    profiles: [{ id: 'claude', name: 'Claude', cli: 'claude', args: '', color: '#d97757' }],
    snippets: [], presets: [], notes: [],
    settings: { language: 'pl', agentModeIntroDismissed: true, fontSize: 13, ...(process.platform === 'win32' ? { shell: 'cmd' } : {}), lastProfileId: 'claude', backgroundLoad: 'off' },
  }));
}

// ── the expected numbers (the rules of unimux-usage: pricing.rs and report.rs) ──
const PRICES = JSON.parse(readFileSync(join(ROOT, 'src-tauri', 'crates', 'unimux-usage', 'prices.json'), 'utf8')).entries;

/** The rates of a model on a day: an exact entry before the longest prefix, the changes up to that day, long context last. */
function ratesOf({ provider, model, at, tokens }) {
  const own = PRICES.filter((e) => e.provider === provider);
  const entry = own.find((e) => !e.prefix && e.model === model)
    ?? own.filter((e) => e.prefix && model.startsWith(e.model)).sort((a, b) => b.model.length - a.model.length)[0];
  if (!entry) throw new Error(`prices.json has no price for ${model}`);
  const changes = (entry.changes ?? []).filter((c) => c.on <= localDay(at)).sort((a, b) => a.on.localeCompare(b.on));
  const request = tokens.input + (tokens.cachedInput ?? 0) + (tokens.cacheWrite5m ?? 0) + (tokens.cacheWrite1h ?? 0);
  const long = entry.longContext && request > entry.longContext.fromInputTokens ? entry.longContext.rates : {};
  const rates = Object.assign({}, entry, ...changes.map((c) => c.rates), long);
  return { ...rates, reasoning: rates.reasoning ?? rates.output };
}

function costOf(call) {
  const rates = ratesOf(call);
  return Object.entries(call.tokens).reduce((sum, [kind, n]) => {
    if (n > 0 && typeof rates[kind] !== 'number') throw new Error(`${call.model} has no ${kind} rate`);
    return sum + (n * (rates[kind] ?? 0)) / 1_000_000;
  }, 0);
}
const sum = (values) => values.reduce((a, b) => a + b, 0);
/** Everything but the cached reads, which are not processed again. */
const processedOf = ({ tokens }) => sum(Object.values(tokens)) - tokens.cachedInput;

// ── the app ──
let child = null;
let page = null;
const ev = (expression) => page.evaluate(expression);
const until = (expression, label, ms = 15000) => waitFor(page, expression, ms, label);
const text = (selector) => `(document.querySelector(${js(selector)})?.textContent ?? '')`;
const press = async (id) => {
  const el = `document.querySelector(${js(tid(id))})`;
  await until(`!!${el}`, id);
  await ev(`${el}.click()`);
};
/** An item of the "..." of the page. */
const choose = async (id) => {
  await press('usage-more');
  await press(id);
};
/** Waits for a text; a timeout says what is shown instead. */
async function untilText(selector, wanted, label, ms) {
  try {
    await until(`${text(selector)} === ${js(wanted)}`, label, ms);
  } catch {
    throw new Error(`${label}: shows ${js(await ev(text(selector)))}, expected ${js(wanted)}`);
  }
  console.log(`PASS ${label}: ${wanted}`);
}
const loadedLazy = async () => (await ev("performance.getEntriesByType('resource').map((e) => e.name)")).filter((name) => LAZY.test(name));
/** The texts the page writes (formatUsd and formatTokens of shared/usageView.ts), by the engine that shows them. */
const usdText = (n) => ev(`new Intl.NumberFormat('pl', { style: 'currency', currency: 'USD', currencyDisplay: 'narrowSymbol' }).format(${n})`);
const tokensText = (n) => ev(`new Intl.NumberFormat('pl', { maximumFractionDigits: 0 }).format(${n})`);

async function screenshot(scale) {
  // The same window at both scales: a higher scale leaves fewer CSS pixels.
  await page.send('Emulation.setDeviceMetricsOverride', { width: Math.round(1400 / scale), height: Math.round(900 / scale), deviceScaleFactor: scale, mobile: false });
  await ev('new Promise((done) => setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(() => done(true))), 300))');
  const { data } = await page.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(shots, `usage-${Math.round(scale * 100)}.png`), Buffer.from(data, 'base64'));
}

async function run() {
  seedTranscripts();
  seedState();
  const port = await freePort();
  child = launchApp({ dataDir, scratch, port, extraEnv: cutPath() });
  page = await connectPage(port, { timeoutMs: 60000 });
  await page.send('Page.enable').catch(() => undefined);
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1400, height: 900, deviceScaleFactor: 1, mobile: false });
  // The page keeps the first 250 loads only, and every call to the host is one of them: more room before the first script.
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: 'performance.setResourceTimingBufferSize(100000); window.__allLoadsKept = true;' });
  // A reload before the first page is there loads about:blank.
  await until("document.readyState === 'complete' && !!window.mc", 'the first page of the app', 60000);
  await page.send('Page.reload');
  await until('window.__allLoadsKept === true && window.__mc?.useStore?.getState?.().ready === true', 'renderer ready', 60000);

  const processed = sum(Object.values(CALLS).map(processedOf));
  // Up to 10 000 every digit is shown, so the text itself proves the sum.
  if (processed > 10_000) throw new Error(`the seed has ${processed} tokens; the page would round them`);

  // `ledger:changed` comes at most every 15 s, so the full cost may take two of them.
  await untilText(tid(`cell-cost-${CELL}`), await usdText(sum(CLAUDE_CALLS.map(costOf))), 'the cell header shows the session cost', 60000);
  const early = await loadedLazy();
  expect('the Usage page and the chart code are not loaded before the page is opened', early.length === 0, early.join(', '));

  await openUsagePage(page);
  expect('opening the page loads its chunk', (await loadedLazy()).length > 0, `no resource matches ${LAZY}`);
  await untilText(tid('usage-figure-tokens'), `${await tokensText(processed)} tokenów`, 'the processed tokens', 60000);
  await untilText(tid('usage-figure-api'), await usdText(sum(Object.values(CALLS).map(costOf))), 'the value at API prices');

  const chart = tid('usage-chart');
  const chartTitle = (title) => until(`${text(`${chart} h3`)} === ${js(title)}`, `the chart titled ${title}`);
  for (const [days, title] of [[7, 'Dziennie'], [90, 'Tygodniowo'], [30, 'Dziennie']]) {
    await press(`usage-period-${days}`);
    await until(`document.querySelector(${js(tid(`usage-period-${days}`))})?.getAttribute('aria-checked') === 'true'`, `the period of ${days} days chosen`);
    await chartTitle(title);
    await untilText(tid('usage-figure-tokens'), `${await tokensText(processed)} tokenów`, `the processed tokens of ${days} days`);
  }

  await choose('usage-metric');
  await untilText(tid('usage-figure-tokens'), await tokensText(processed), 'the tokens as the big number');
  await choose('usage-chart-toggle');
  await until(`document.querySelectorAll(${js(`${chart} [role="region"][aria-label="Dziennie: Tokeny"] tbody tr`)}).length === 30`, 'the data table of the 30 days in tokens');
  expect('"Pokaż dane" shows the tokens of the 30 days as a table', true);
  await choose('usage-chart-toggle');
  await until(`!document.querySelector(${js(`${chart} table`)})`, 'the chart back');

  // Every breakdown: its rows, or the remark when nothing in the transcripts names one (agents and accounts).
  await choose('usage-more-tabs');
  const ROWS = { model: 3, provider: 2, project: 1, agent: 0, account: 0, day: 4 };
  for (const [dim, rows] of Object.entries(ROWS)) {
    await press(`usage-tab-${dim}`);
    const panel = tid(`usage-table-${dim}`);
    await until(`(() => { const el = document.querySelector(${js(panel)}); return !!el && !el.hidden && el.childElementCount > 0; })()`, `usage-table-${dim}`);
    const shown = await ev(`document.querySelectorAll(${js(`${panel} tbody tr`)}).length`);
    expect(`usage-table-${dim} has ${rows} rows`, shown === rows, `${shown} rows`);
    if (rows === 0) expect(`usage-table-${dim} says that there is no data`, await ev(`${text(panel)}.includes('Brak danych o użyciu w tym okresie')`));
  }
  await press('usage-tab-project');
  await until(`${text(tid('usage-table-project'))}.includes('Usage check')`, 'the project named in its table');
  await press('usage-tab-model');

  await choose('usage-more-tabs');
  await until(`document.querySelectorAll(${js(tidStart('usage-tab-'))}).length === 3`, 'three tabs again');
  await choose('usage-about-open');
  await until(`${text(tid('usage-about'))}.includes('Ceny sprawdzone')`, '"O tych kwotach" with the day of the price check');
  expect('"O tych kwotach" says when the prices were checked', true);
  await ev(`document.querySelector(${js(`${tid('usage-about')} button`)}).focus()`);
  for (const type of ['rawKeyDown', 'keyUp']) await page.send('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
  await until(`!document.querySelector(${js(tid('usage-about'))})`, 'the dialog closed');

  await choose('usage-metric');
  for (const scale of [1, 1.5]) await screenshot(scale);
  console.log(`screenshots: ${shots}`);
}

const markersBefore = realProfileMarkers();
let failed = false;
try {
  await run();
  expect('the app quits', await quitApp({ child, evaluate: page.evaluate }));
  expect('the ledger file is in the scratch data dir', existsSync(join(dataDir, 'usage', 'ledger.sqlite')));
  const markersAfter = realProfileMarkers();
  expect('nothing new in the real profile', js(markersBefore) === js(markersAfter), markersAfter.join(', '));
  console.log('verify-usage-page: OK');
} catch (error) {
  failed = true;
  console.error(`verify-usage-page: FAIL ${error?.message ?? error}`);
} finally {
  page?.close();
  if (child) await killAppTreeAndWait(child);
  if (keep) console.log(`kept: ${scratch}`);
  else removeScratch(scratch);
}
process.exit(failed ? 1 : 0);
