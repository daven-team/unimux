// Real-app check of work that goes on, or must not, when unimux starts again in the middle of it (1.3.0): the check build with
// the fake Claude and a stand-in `claude` for the cells, on a scratch data dir and home.
//   agreed        an agent starts a workflow that waits for an approval; after a restart and the user's yes its step runs
//   raised        the same, but the agent of the step gets full access meanwhile: the step does not start, and the run says why
//   limit         the turn of a step stops at the usage limit; after a restart the step goes on once the limit was reset
//   held back     "Stop all agents" before the cells an agent made have started: they stay off, also after a restart
// Prints `ok <phase>` for each and `verify-restart-work: ok` at the end. Exit code 1 at the first phase that fails, or when the
// real profile was touched. Takes about three minutes.
//
//   npm run build:check
//   node scripts/verify-restart-work.mjs [--only agreed,limit] [--keep]
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { removeScratch } from './app-env.mjs';
import { saveClaudeSession, seedChatApp, startChatApp } from './chat-app.mjs';
import { bridgeCall, killAppTreeAndWait, quitApp, requireBuild } from './real-app.mjs';
import { realProfileMarkers, sleep, waitFor } from './tauri-app.mjs';
import { tid } from './testids.mjs';

const js = JSON.stringify;
const WINDOWS = process.platform === 'win32';
const HELPER = 'unimux:helper';
const STEP = 'write-notes';
/** How long after the start of the turn its limit resets: the restart has to fit in. */
const RESET_SECONDS = 90;
/** What the stand-in of a cell prints once it runs. */
const READY = 'stand-in-is-running';

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

/** An app with one project, the cell of an agent in it, and the agent `helper` of the user. */
class Run {
  constructor(name) {
    this.scratch = mkdtempSync(join(tmpdir(), `unimux-restart-${name}-`));
    this.seed = seedChatApp(this.scratch, { settings: { agentModeNoticeSeen: true, routinesEnabled: true, shell: WINDOWS ? 'cmd' : 'bash' } });
    this.starts = join(this.scratch, 'starts.log');
    this.stateFile = join(this.seed.dataDir, 'state.json');
    const state = JSON.parse(readFileSync(this.stateFile, 'utf8'));
    const project = state.projects.find((p) => p.id === this.seed.projectId);
    this.profileId = 'claude';
    state.profiles = [{ id: this.profileId, name: 'Claude Code', cli: 'claude', args: '', color: '#d97757' }];
    this.asker = 'asking-cell';
    project.tabs = [{ id: 'grid', name: 'Main', layout: { cols: 1, rows: 1, areas: [{ col: 0, row: 0, colSpan: 1, rowSpan: 1 }] }, cells: [{ id: this.asker, name: 'Asker', profileId: this.profileId }] }];
    project.activeTabId = 'grid';
    writeFileSync(this.stateFile, js(state));
    this.setHelper('ask');
  }

  /** Writes the agent as its editor would. */
  setHelper(permission) {
    const dir = join(this.seed.dataDir, 'agents');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'helper.md'), `---\nname: helper\ndescription: Writes notes.\nunimux:\n  provider: claude\n  permission: ${permission}\n---\n\nYou write notes.\n`);
  }

  /** A `claude` for the cells that notes its start and stays. */
  standIn() {
    const dir = join(this.scratch, 'bin');
    mkdirSync(dir, { recursive: true });
    const script = join(dir, 'claude.mjs');
    writeFileSync(script, `import { appendFileSync } from 'node:fs';
if (process.argv.includes('--version')) { console.log('2.1.318 (Claude Code)'); process.exit(0); }
appendFileSync(${js(this.starts)}, (process.env.MC_CELL_ID ?? '?') + '\\n');
console.log(${js(READY)});
setInterval(() => {}, 1 << 30);
`);
    const file = join(dir, WINDOWS ? 'claude.cmd' : 'claude');
    writeFileSync(file, WINDOWS ? `@echo off\r\n"${process.execPath}" "${script}" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`);
    if (!WINDOWS) chmodSync(file, 0o755);
    return file;
  }

  /** The cells whose stand-in started, one entry for each start. */
  started() { return existsSync(this.starts) ? readFileSync(this.starts, 'utf8').split('\n').filter(Boolean) : []; }

  async start(turns) {
    const file = join(this.scratch, 'turns.jsonl');
    writeFileSync(file, `${turns.map(js).join('\n')}\n`);
    const env = { MC_FEATURES: 'agentMode=on', UNIMUX_FAKE_SCENARIO_FILE: file, UNIMUX_CLAUDE_PATH: this.standIn() };
    const { page, ui } = await startChatApp(this.seed, { env, onChild: (child) => { this.child = child; } });
    [this.page, this.ui] = [page, ui];
  }

  async quit() {
    if (!this.child) return;
    await this.client?.close().catch(() => undefined);
    const isGone = await quitApp({ child: this.child, evaluate: this.page.evaluate });
    this.page.close();
    [this.child, this.client] = [null, null];
    assert(isGone, 'the app did not quit by itself');
  }

  /** The cell runs what this page started in it: a start gives the cell a new token and ends the one before, with its calls. */
  settled() {
    const terminal = `window.__mc.terminals.xterm(${js(this.asker)})?.buffer.active`;
    return waitFor(this.page, `(() => { const lines = ${terminal}; return !!lines && Array.from({ length: lines.length }, (_, y) => lines.getLine(y)?.translateToString(true)).some((line) => line?.includes(${js(READY)})); })()`, 60000, 'the agent of the cell');
  }

  /** Calls a unimux tool as the agent of the cell. */
  async tool(name, args) {
    if (!this.client) {
      const info = await waitFor(this.page, 'window.mc.getMcpInfo().then((info) => info.running && info)', 20000, 'the MCP server');
      await this.settled();
      const { token } = await bridgeCall(this.page.evaluate, 'mcp-token', { cell: this.asker });
      this.client = new Client({ name: 'verify-restart-work', version: '1' }, { capabilities: {} });
      await this.client.connect(new StreamableHTTPClientTransport(new URL(info.url), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
    }
    const answer = await this.client.callTool({ name, arguments: args }, undefined, { timeout: 60000 });
    assert(!answer.isError, `${name}: ${answer.content[0].text}`);
    return JSON.parse(answer.content[0].text);
  }

  workflow(name, steps) {
    const workflow = { id: `flow-${name}`, name, projectId: this.seed.projectId, version: 0, steps, trigger: 'manual', inputs: [], updatedAt: 0 };
    return this.page.evaluate(`window.mc.workflows.save(${js(workflow)})`);
  }

  async run(id) { return (await this.page.evaluate('window.mc.workflows.runs()')).find((run) => run.runId === id); }

  /** Waits until the run is as `is` (an expression of `run`) says, and gives it. */
  async until(id, is, label, timeoutMs = 60000) {
    try {
      return await waitFor(this.page, `window.mc.workflows.runs().then((runs) => runs.filter((run) => run.runId === ${js(id)}).find((run) => ${is}))`, timeoutMs, label);
    } catch (error) {
      throw new Error(`${error.message}: ${js(await this.run(id))}`);
    }
  }

  threads() { return this.page.evaluate('window.mc.chat.list()'); }
}

const approval = { kind: 'approval', id: 'go-on', title: 'Go on?', text: 'Write the notes now?' };
const prompt = { kind: 'prompt', id: STEP, title: 'Notes', target: { kind: 'agent', agentRef: HELPER }, template: 'Write the notes.', outputs: '' };
const answers = [{ phase: 'turn', n: '*', steps: [{ text: 'The notes are written.' }] }];

/** The agent of the cell starts a workflow, unimux starts again, and the user approves. Gives the run after that. */
async function approveAfterRestart(run, meanwhile) {
  await run.start(answers);
  await run.workflow('notes', [approval, prompt]);
  const { workflows } = await run.tool('workflows', { action: 'list' });
  const { runId } = await run.tool('workflows', { action: 'run', workflowId: workflows.find((w) => w.name === 'notes').workflowId });
  await run.until(runId, "run.status === 'waitingApproval'", 'the approval');
  meanwhile();
  await run.quit();
  await run.start(answers);
  await run.until(runId, "run.status === 'waitingApproval'", 'the approval after the restart');
  assert((await run.threads()).length === 0, 'a thread was there before the approval');
  await run.page.evaluate(`window.mc.workflows.answerApproval(${js(runId)}, ${js(approval.id)}, true)`);
  return run.until(runId, "['completed', 'failed', 'stopped', 'cancelled'].includes(run.status)", 'the end of the run');
}

async function agreed(run) {
  const done = await approveAfterRestart(run, () => undefined);
  assert(done.status === 'completed', `the run ended as ${js(done)}`);
  assert((await run.threads()).length === 1, 'the step has no thread');
}

async function raised(run) {
  const done = await approveAfterRestart(run, () => run.setHelper('full'));
  assert(done.status === 'failed', `the run ended as ${js(done)}`);
  assert(js(done).includes('pełny dostęp'), `the run does not say why: ${js(done)}`);
  assert((await run.threads()).length === 0, 'the agent with full access has a thread');
  await run.ui.openPage('workflows', 'automations-page');
  const [{ id }] = await run.page.evaluate('window.mc.workflows.list()');
  await run.ui.see(tid(`workflow-open-${id}`), 'the workflow on the page');
  await run.ui.click(tid(`workflow-open-${id}`));
  await waitFor(run.page, `document.querySelector(${js(tid('automations-page'))}).textContent.includes('has full access here')`, 10000, 'the reason on the page');
}

async function limit(run) {
  const text = "You've hit your usage limit.";
  const atLimit = [
    { rateLimit: { status: 'rejected', rateLimitType: 'five_hour', utilization: 1, resetsInSeconds: RESET_SECONDS } },
    { apiError: { error: 'rate_limit', text } }, { end: {} },
  ];
  await run.start([{ phase: 'turn', n: '*', steps: atLimit }]);
  await run.workflow('notes', [prompt]);
  const { id } = (await run.page.evaluate('window.mc.workflows.list()'))[0];
  const answer = await run.page.evaluate(`window.mc.workflows.run(${js(id)}, {})`);
  const runId = answer?.runId ?? (await run.page.evaluate('window.mc.workflows.runs()'))[0].runId;
  const before = await run.until(runId, "run.waitsFor?.kind === 'limitReset'", 'the wait for the reset');
  const reset = before.waitsFor.at;
  const [thread] = await run.threads();
  await run.quit();
  saveClaudeSession(run.scratch, thread.providerSessionId);
  await run.start(answers);
  const still = await run.run(runId);
  const left = Math.round((reset - Date.now()) / 1000);
  assert(left > 0, `the restart ended ${-left} s after the reset: nothing was checked`);
  assert(still.status === 'waitingTurn' && still.waitsFor?.at === reset, `after the restart the run is ${js(still)}`);
  const done = await run.until(runId, "['completed', 'failed'].includes(run.status)", 'the end of the step', RESET_SECONDS * 1000 + 60000);
  assert(done.status === 'completed', `the run ended as ${js(done)}`);
  assert(done.endedAt >= reset, `the step went on at ${done.endedAt}, before the reset at ${reset}`);
  assert((await run.threads()).length === 1, 'the step went on in another thread');
}

async function heldBack(run) {
  await run.start(answers);
  // So many that the last ones have not started when the stop comes.
  const cells = Array.from({ length: 20 }, (_, i) => ({ profileId: run.profileId, name: `Helper ${i + 1}` }));
  const held = () => run.page.evaluate(`window.mc.loadSnapshot().then(({ state }) => state.projects.flatMap((p) => p.tabs).flatMap((t) => t.cells).filter((c) => c.heldBack).map((c) => c.id))`);
  const stopAll = 'window.mc.chat.stopAgentStarted()';
  // The stop has to come before the terminals: sent by the page at the moment it hears of the cells, before it asks for them.
  const stopped = run.page.evaluate(`new Promise((resolve, reject) => {
    const { useStore } = window.__mc;
    const cells = () => (useStore.getState().s?.projects ?? []).flatMap((p) => p.tabs).flatMap((t) => t.cells).length;
    const off = useStore.subscribe(() => { if (cells() < ${cells.length + 1}) return; off(); ${stopAll}.then(resolve, reject); });
  })`);
  const made = await run.tool('create_grid', { name: 'Helpers', cells });
  assert(made.cellIds.length === cells.length, `create_grid answered ${js(made)}`);
  assert((await stopped) === cells.length, `the stop ended ${await stopped} agents`);
  await sleep(3000);
  const off = await held();
  assert(off.length > 0, 'every cell had started before the stop: nothing was checked');
  const startedBefore = run.started();
  assert(!off.some((id) => startedBefore.includes(id)), 'a cell that was held back started');
  await run.quit();

  writeFileSync(run.starts, '');
  await run.start(answers);
  // Every grid is shown once: a grid in front starts its cells.
  for (const tab of await run.page.evaluate('window.mc.loadSnapshot().then(({ state }) => state.projects.flatMap((p) => p.tabs).map((t) => t.id))')) {
    await run.page.evaluate(`(window.__mc.actions.switchTab?.(${js(tab)}), window.__mc.useStore.getState().update((s) => ({ ...s, projects: s.projects.map((p) => (p.tabs.some((t) => t.id === ${js(tab)}) ? { ...p, activeTabId: ${js(tab)} } : p)) })), true)`);
    await sleep(4000);
  }
  const started = run.started();
  assert(started.includes(run.asker), `the cell of the user did not start again: ${js(started)}`);
  assert(!off.some((id) => started.includes(id)), `the restart started ${js(started.filter((id) => off.includes(id)))}, which were held back`);
  assert(js((await held()).sort()) === js(off.sort()), 'the cells are not held back any more');
  console.log(`   (${off.length} of ${cells.length} cells were held back)`);
}

const PHASES = { agreed, raised, limit, 'held back': heldBack };

async function main() {
  requireBuild();
  const at = process.argv.indexOf('--only');
  const only = at > 0 ? process.argv[at + 1].split(',') : Object.keys(PHASES);
  const markers = realProfileMarkers().join('\n');
  for (const [name, check] of Object.entries(PHASES).filter(([name]) => only.includes(name))) {
    const run = new Run(name.replace(' ', '-'));
    try {
      await check(run);
      await run.quit();
      console.log(`ok ${name}`);
    } catch (error) {
      throw new Error(`${name}: ${error.message}`);
    } finally {
      await killAppTreeAndWait(run.child);
      if (process.argv.includes('--keep')) console.error(`kept ${run.scratch}`);
      else removeScratch(run.scratch);
    }
  }
  const after = realProfileMarkers().join('\n');
  assert(after === markers, `real profile: before:\n${markers}\nafter:\n${after}`);
  console.log('verify-restart-work: ok');
}

main().then(() => process.exit(0), (error) => {
  console.error(`FAIL ${error.message}`);
  process.exit(1);
});
