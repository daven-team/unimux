// Real-app check of the tasks with a clock on the page of the automations (1.3.0): routines in the check build, against the fake Claude, on a
// scratch data dir and home. The clock of the routines (MC_CLOCK_OFFSET_MS) stands shortly before a full UTC hour:
//   empty page       one field with its examples, and nothing may start by itself yet
//   scheduled run    the first routine, made in the editor, turns the automations on and runs at its hour, in a thread with its name and the origin `routine`
//   run now          the button starts one more run
//   missed run once  after a start two days later the two missed times bring exactly one run
//   limit wait       with the limit used up a run waits for its reset and then goes on
//   webhook          a request with the token and `--run` start one in the same thread, a web page does not, and closed nothing answers
// Prints `ok <phase>` for each and `verify-schedule: ok` at the end. Exit code 1 at the first phase that fails, or when the
// real profile was touched. Takes about five minutes.
//
//   npm run build:check
//   node scripts/verify-schedule.mjs [--keep]
import { spawnSync } from 'node:child_process';
import { guardEnv } from './cli-guard.mjs';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeScratch, scratchHome } from './app-env.mjs';
import { pacedScenario, seedChatApp, startChatApp } from './chat-app.mjs';
import { killAppTreeAndWait, quitApp, requireBuild } from './real-app.mjs';
import { appBinary, freePort, readText, realProfileMarkers, sleep, waitFor } from './tauri-app.mjs';
import { tid, tidStart } from './testids.mjs';

const js = JSON.stringify;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** How long before the full hour the app starts. */
const LEAD_MS = 40_000;
/** The editor needs this long: when the start was slow, the routine gets a later minute. */
const EDIT_MS = 15_000;
const RESET_MS = 60_000;
const NAME = 'Morning report';
const PROMPT = 'Write the report.';

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

/** Claude's limits for a fake login: nearly unused until `usedUp` has the time of the reset. */
async function serveUsage() {
  const usage = { usedUp: null, server: null, url: '' };
  usage.server = createServer((req, res) => {
    if (req.url !== '/usage') { res.writeHead(404); res.end(); return; }
    const window = (utilization, at) => ({ utilization, resets_at: new Date(at).toISOString() });
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(js({ five_hour: usage.usedUp ? window(100, usage.usedUp) : window(10, Date.now() + 2 * HOUR), seven_day: window(10, Date.now() + 5 * DAY) }));
  });
  await new Promise((resolve) => usage.server.listen(0, '127.0.0.1', resolve));
  usage.url = `http://127.0.0.1:${usage.server.address().port}`;
  return usage;
}

/** Never the real login: the home of the app is in `scratch`. */
function seedLogin(scratch) {
  const home = join(scratch, 'home');
  mkdirSync(join(home, '.claude'), { recursive: true });
  writeFileSync(join(home, '.claude', '.credentials.json'), js({ claudeAiOauth: { accessToken: 'fake-access', refreshToken: 'fake-refresh', expiresAt: Date.now() + 8 * HOUR, scopes: ['user:inference'], subscriptionType: 'max' } }));
  writeFileSync(join(home, '.claude.json'), js({ oauthAccount: { emailAddress: 'schedule@example.com', accountUuid: 'fake-uuid-schedule', organizationUuid: 'fake-org' }, projects: {} }));
}

/** The app with its routines; `offset` is how far the clock of the routines is ahead. */
class Run {
  scratch = mkdtempSync(join(tmpdir(), 'unimux-schedule-'));
  seed = seedChatApp(this.scratch, { settings: { agentModeNoticeSeen: true, showAiUsage: true } });
  child = null;
  page = null;
  ui = null;
  offset = 0;

  now() { return Date.now() + this.offset; }

  async start(offset, usage) {
    this.offset = offset;
    // About five seconds of writing: long enough to see that the run goes on.
    const { file } = pacedScenario(this.scratch, 'slow-stream', 110);
    const env = {
      MC_FEATURES: 'agentMode=on', MC_CLOCK_OFFSET_MS: String(offset), UNIMUX_FAKE_SCENARIO_FILE: file,
      MC_USAGE_CLAUDE_URL: `${usage.url}/usage`, MC_USAGE_CLAUDE_TOKEN_URL: `${usage.url}/token`,
    };
    const { page, ui } = await startChatApp(this.seed, { env, onChild: (child) => { this.child = child; } });
    [this.page, this.ui] = [page, ui];
  }

  async quit() {
    const { child, page } = this;
    if (!child) return;
    const isGone = await quitApp({ child, evaluate: page.evaluate });
    page.close();
    this.child = null;
    assert(isGone, 'the app did not quit by itself');
  }

  openPage() { return this.ui.openPage('workflows', 'automations-page'); }

  /** Whether the automations may start by themselves. */
  isOn() { return this.page.evaluate('window.mc.loadSnapshot().then((snap) => snap.state.settings.routinesEnabled === true)'); }

  routines() { return this.page.evaluate('window.mc.routines.list()'); }
  history(id) { return this.page.evaluate(`window.mc.routines.history(${js(id)})`); }

  /** Waits until the page shows one of `statuses` as the last run of the routine, and gives that run. */
  async status(id, statuses, label, timeoutMs) {
    await waitFor(this.page, `${js(statuses)}.includes(document.querySelector(${js(tid(`routine-status-${id}`))})?.dataset.status)`, timeoutMs, label);
    const run = (await this.history(id)).at(-1);
    assert(statuses.includes(run.status), `the page shows ${statuses.join('/')}, the last run is ${js(run)}`);
    return run;
  }

  /** Waits for `count` runs, all of them completed. */
  completed(id, count, label, timeoutMs = 60000) {
    return waitFor(this.page, `window.mc.routines.history(${js(id)}).then((runs) => (runs.length >= ${count} && runs.every((run) => run.status === 'completed') ? runs : null))`, timeoutMs, label);
  }
}

async function emptyPage(run) {
  await run.openPage();
  await run.ui.see(tid('automation-ask'), 'the field of the empty page');
  assert(await run.page.evaluate(`document.querySelectorAll(${js(`${tid('automation-examples')} li`)}).length`) === 3, 'the empty page has not three examples');
  assert(!await run.isOn(), 'the automations are on before the first one');
}

async function scheduledRun(run) {
  await run.ui.click(tid('automation-new'));
  await run.ui.see(tid('automation-new-task'), 'the ways to make a new one');
  await run.ui.click(tid('automation-new-task'));
  await run.ui.see(tid('dialog-routine'), 'the editor');
  await run.ui.fill('routine-prompt', PROMPT);
  await run.ui.choose('routine-agent', 'builtin:claude');
  await run.ui.fill('routine-name', NAME);
  await run.ui.click(tid('routine-more'));
  await run.ui.choose('routine-timezone', 'UTC');
  assert((await run.ui.text(tid('automation-wakes')))?.includes('uses your subscription'), 'the dialog does not say what the first one costs');
  const due = Math.ceil((run.now() + EDIT_MS) / MINUTE) * MINUTE;
  await run.ui.fill('routine-time', new Date(due).toISOString().slice(11, 16));
  await run.ui.click(tid('routine-save'));
  await run.ui.gone(tid('dialog-routine'), 'editor');
  await waitFor(run.page, 'window.mc.loadSnapshot().then((snap) => snap.state.settings.routinesEnabled === true)', 10000, 'the automations turned on by the first one');
  const [routine, ...others] = await run.routines();
  assert(routine && others.length === 0, 'the editor did not save exactly one routine');
  assert(routine.missedPolicy === 'runOnce', `a daily routine that was missed would ${routine.missedPolicy}`);
  assert(routine.nextRuns[0] === due, `the routine is due at ${routine.nextRuns[0]}, not at ${due}`);
  const { id } = routine;
  await run.ui.see(tid(`routine-row-${id}`), 'the routine in the list');
  assert((await run.history(id)).length === 0, 'the routine ran before its time');

  await run.status(id, ['running'], 'the run in progress', due - run.now() + 30000);
  assert((await run.ui.text(tid(`routine-status-${id}`))) === 'Working', 'the page has another word for a run in progress');
  const done = await run.status(id, ['completed'], 'the end of the run', 60000);
  assert(done.dueAt === due, `the run was due at ${done.dueAt}, not at ${due}`);

  const thread = (await run.page.evaluate('window.mc.chat.list()')).find((t) => t.id === done.threadId);
  assert(thread, 'the thread of the run is not in the list');
  assert(thread.title === NAME, `the thread is called "${thread.title}"`);
  assert(thread.automation?.kind === 'routine' && thread.automation.routineId === id && thread.automation.runId === done.id, `the thread came from ${js(thread.automation)}`);
  const turn = readText(join(run.seed.dataDir, 'chat', 'threads', `${thread.id}.jsonl`)).split('\n').filter(Boolean).map((line) => JSON.parse(line).event).find((event) => event.type === 'turnStarted');
  assert(turn?.origin === 'routine', `the turn came from ${js(turn?.origin)}`);
  return id;
}

async function runNow(run, id) {
  await run.ui.click(tid(`routine-open-${id}`));
  await run.ui.see(tid(`routine-run-${id}`), 'the open row');
  await run.ui.click(tid(`routine-run-${id}`));
  await run.status(id, ['running'], 'the run of the button', 30000);
  const runs = await run.completed(id, 2, 'the end of the run of the button');
  assert(runs.length === 2 && runs[1].threadId === runs[0].threadId, `the button did not go on in the thread: ${js(runs)}`);
  await waitFor(run.page, `document.querySelectorAll(${js(tidStart('routine-history-run-'))}).length === 2`, 10000, 'both runs in the history');
}

async function missedRunOnce(run, id, usage) {
  const before = (await run.history(id)).length;
  await run.quit();
  // One hour more, so that also the last due time is long past.
  await run.start(run.offset + 2 * DAY + HOUR, usage);
  await run.completed(id, before + 1, 'the run for the missed times', 90000);
  await sleep(5000);
  const runs = await run.history(id);
  assert(runs.length === before + 1, `two missed times brought ${runs.length - before} runs`);
  await run.openPage();
  await run.status(id, ['completed'], 'the run for the missed times on the page', 15000);
}

async function limitWait(run, id, usage) {
  const before = (await run.history(id)).length;
  // Claude is asked at most every 30 seconds; the reset must still be ahead when the answer is there.
  const isUsedUp = '((usage) => usage.providers.some((p) => p.provider === "claude" && p.active && p.windows.some((w) => w.usedPercent >= 100)))';
  const until = Date.now() + 90_000;
  for (;;) {
    usage.usedUp = run.now() + RESET_MS;
    if (await run.page.evaluate(`window.mc.refreshUsage().then(${isUsedUp})`)) break;
    assert(Date.now() < until, 'the app does not see that the limit is used up');
    await sleep(5000);
  }
  await run.ui.click(tid(`routine-open-${id}`));
  await run.ui.see(tid(`routine-run-${id}`), 'the open row');
  await run.ui.click(tid(`routine-run-${id}`));
  const waiting = await run.status(id, ['waitingForReset'], 'the run that waits for the reset', 15000);
  assert((await run.ui.text(tid(`routine-status-${id}`))) ?.startsWith('Limit until '), 'the page has another word for a run that waits');
  assert(waiting.resumeAt > run.now(), `the run goes on at ${waiting.resumeAt}, which has passed`);
  assert(!waiting.threadId, 'the run has a thread before the reset');
  const runs = await run.completed(id, before + 1, 'the run after the reset', RESET_MS + 90_000);
  const done = runs.at(-1);
  assert(runs.length === before + 1 && done.id === waiting.id, `the wait ended as ${js(runs.slice(before))}`);
  assert(done.threadId && done.startedAt >= waiting.resumeAt, `the run started at ${done.startedAt}, before the reset at ${waiting.resumeAt}`);
}

/** A script starts one through its address or with a command; a web page does not, and nothing answers once unimux is closed. */
async function webhook(run) {
  const port = await freePort();
  await run.page.evaluate(`window.__mc.useStore.getState().update((st) => ({ ...st, settings: { ...st.settings, webhookPort: ${port} } }))`);
  const draft = { id: '', name: 'Hook', enabled: true, target: { kind: 'agent', agentRef: 'builtin:claude', projectId: run.seed.projectId }, prompt: PROMPT, schedule: { kind: 'webhook' }, oneThread: true, quiet: false };
  const saved = await run.page.evaluate(`window.mc.routines.save(${js(draft)})`);
  assert(saved.ok && saved.routine.hookToken === undefined, `the answer of a save: ${js(Object.keys(saved.routine ?? saved))}`);
  const { id } = saved.routine;
  const portFile = join(run.seed.dataDir, 'hooks', 'webhook.port');
  await waitUntil(() => existsSync(portFile) && JSON.parse(readText(portFile)).port === port, 'the listener');
  const at = await run.page.evaluate(`window.mc.routines.hook(${js(id)})`);
  assert(at.ok && at.url === `http://127.0.0.1:${port}/run/${id}`, `the address is ${at.url}`);
  const send = (headers, body = 'build 42 is red') => new Promise((resolve, reject) => {
    const req = request(at.url, { method: 'POST', headers }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
    req.on('error', reject);
    req.end(body);
  });
  const authorization = `Bearer ${at.token}`;
  assert(await send({ authorization, origin: 'https://example.com' }) === 403, 'a web page got through');
  assert(await send({ authorization, host: `example.com:${port}` }) === 403, 'a bent name got through');
  assert(await send({}) === 401, 'nobody asked for the token');
  assert((await run.history(id)).length === 0, 'a refused request started something');
  assert(await send({ authorization }) === 202, 'a script with the token was refused');
  await run.completed(id, 1, 'the run of the request');
  const command = () => spawnSync(appBinary(), ['--run', id], { env: guardEnv({ ...process.env, ...scratchHome(run.seed.scratch).env, MC_DATA_DIR: run.seed.dataDir }), encoding: 'utf8', windowsHide: true, timeout: 20000 }).status;
  assert(command() === 0, 'the command did not start it');
  const runs = await run.completed(id, 2, 'the run of the command');
  assert(runs[0].threadId === runs[1].threadId, 'the runs have different threads');
  await run.quit();
  assert(!existsSync(portFile), 'the file with the port is still there');
  assert(command() === 3, 'the command says something else once unimux is closed');
  const log = join(run.seed.dataDir, 'crash.log');
  assert(!existsSync(log) || !readText(log).includes(at.token), 'the log has the token');
}

async function waitUntil(isDone, label, timeoutMs = 15000) {
  const until = Date.now() + timeoutMs;
  while (!isDone()) {
    assert(Date.now() < until, `no ${label}`);
    await sleep(100);
  }
}

async function main() {
  requireBuild();
  const markers = realProfileMarkers().join('\n');
  const usage = await serveUsage();
  const run = new Run();
  seedLogin(run.scratch);
  let current = 'start';
  const phase = async (name, check) => {
    current = name;
    const answer = await check();
    console.log(`ok ${name}`);
    return answer;
  };
  try {
    const hour = Math.ceil((Date.now() + LEAD_MS) / HOUR) * HOUR;
    await run.start(hour - LEAD_MS - Date.now(), usage);
    await phase('empty page', () => emptyPage(run));
    const id = await phase('scheduled run', () => scheduledRun(run));
    await phase('run now', () => runNow(run, id));
    await phase('missed run once', () => missedRunOnce(run, id, usage));
    await phase('limit wait', () => limitWait(run, id, usage));
    await phase('webhook', () => webhook(run));
    current = 'real profile';
    const after = realProfileMarkers().join('\n');
    assert(after === markers, `before:\n${markers}\nafter:\n${after}`);
  } catch (error) {
    throw new Error(`${current}: ${error.message}`);
  } finally {
    await killAppTreeAndWait(run.child);
    usage.server.close();
    if (process.argv.includes('--keep')) console.error(`kept ${run.scratch}`);
    else removeScratch(run.scratch);
  }
  console.log('verify-schedule: ok');
}

main().then(() => process.exit(0), (error) => {
  console.error(`FAIL ${error.message}`);
  process.exit(1);
});
