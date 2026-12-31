// The Agent mode, usage, dashboard and provider screens of the README (scripts/capture-readme.mjs), in English: a copy of the
// demo workspace with saved threads, own agents, a skill, a workflow, dashboard cards and a month of usage, plus the fake
// provider CLIs in place of the real ones. The copy keeps all of it out of the other README screens.
import { chmodSync, cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { seedTrust } from '../chat-seed.mjs';
import { STORE } from '../demo-workspace.mjs';
import { fakeProvidersDir } from '../fake-providers.mjs';
import { bridgeCall } from '../real-app.mjs';
import { tid } from '../testids.mjs';
import { AGENT, SKILL, chat, openDiff, openPage, openThread, scrollTo, showSteps, toAgent, writeThread } from './agent-demo.mjs';

const js = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const q = (selector) => `document.querySelector(${js(selector)})`;
const has = (selector) => `!!${q(selector)}`;

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const thread = (n) => `7b2f4e00-0000-4000-8000-${String(n).padStart(12, '0')}`;
/** The thread with the diff; the fake resumes its session and asks for a command. */
const CART = thread(1);
const CART_SESSION = '7b2f4e00-0000-4000-8000-0000000000aa';
const REVIEWER = 'unimux:reviewer';
const WORKFLOW = 'release-workflow';

const DIFF = `@@ -12,5 +12,8 @@ export function parsePrice(input) {
   const cents = Math.round(Number(input) * 100);
   if (Number.isNaN(cents)) throw new RangeError('Not a price: ' + input);
-  return cents; // negative amounts slip through
+  if (cents < 0) {
+    throw new RangeError('A price cannot be negative: ' + input);
+  }
+  return cents;
 }
`;

// ── threads ──────────────────────────────────────────────────────────────────────────────────────────────────────────
const say = (text) => ({ kind: 'agentMessage', text });
const read = (path) => ({ kind: 'toolCall', server: null, name: 'Read', inputSummary: path, resultSummary: '64 lines', isError: false });
const short = (user, answer) => [{ user, items: [say(answer)], costUsd: 0.31 }];

function writeThreads(data, cwd) {
  const threads = [
    writeThread(data, cwd, { id: CART, provider: 'claude', model: 'opus', title: 'Reject negative prices', providerSessionId: CART_SESSION, age: 2 * MIN }, [
      { user: 'Does the cart accept negative prices? Fix it and add a test.', costUsd: 0.42, items: [
        read('src/catalog.mjs'), read('test/catalog.test.mjs'),
        say('It does: `parsePrice` only checks that the value is a number, so `-1` becomes **-100 cents**. I will add the missing check and a test for it.'),
        { kind: 'fileChange', changes: [{ path: 'src/catalog.mjs', kind: 'edit', unifiedDiff: DIFF, stats: { added: 4, removed: 1 }, truncated: false }] },
        { kind: 'command', command: 'node --test', cwd, exitCode: 0, durationMs: 1800, outputTail: '✔ rejects a negative price (0.9 ms)\nℹ pass 7\nℹ fail 0\n' },
        say('Done: negative prices are rejected and all 7 tests pass.'),
      ] },
    ]),
    writeThread(data, cwd, { id: thread(3), provider: 'claude', title: 'Store prices in cents', unread: 1, age: 18 * MIN }, short('Store prices in cents instead of decimals.', 'Done: I changed 3 files and the tests pass.')),
    writeThread(data, cwd, { id: thread(4), provider: 'codex', title: 'Tests for partial refunds', unread: 2, age: 41 * MIN }, short('Add tests for partial refunds.', 'I added 4 tests. One of them found a rounding error in `refund()`.')),
    writeThread(data, cwd, { id: thread(5), provider: 'claude', agentRef: REVIEWER, title: 'Review of the filter bar', age: 3 * HOUR }, short('Review the filter bar.', 'No blocking issues.')),
    writeThread(data, cwd, { id: thread(6), provider: 'opencode', title: 'Update the dependencies', age: 5 * HOUR }, short('Update the dependencies.', 'I updated 5 packages.')),
    writeThread(data, cwd, { id: thread(7), provider: 'claude', title: 'Changelog for 2.4', age: 26 * HOUR }, short('Write the changelog for 2.4.', 'The text is in CHANGELOG.md.')),
  ];
  writeFileSync(join(data, 'chat', 'threads.json'), js({ version: 1, threads }));
}

/** What the fake Claude does: the resumed session asks for a command, a new one writes a long answer. */
function writeScenario(file) {
  const end = { end: { usage: { input_tokens: 12, cache_read_input_tokens: 2400, cache_creation_input_tokens: 300, output_tokens: 85 }, costUsd: 0.0125 } };
  const command = [
    { text: 'The browser tests start a local server, so I need your permission first.' },
    { toolUse: { name: 'Bash', input: { command: 'npm run test:e2e -- --project=cart', description: 'Run the cart tests in a browser' } } },
    { mcp: { tool: 'approval' }, branch: '/behavior', cases: {
      allow: [{ toolResult: { content: 'ok', output: { stdout: 'ok', stderr: '', interrupted: false } } }, { text: 'The tests pass.' }],
      deny: [{ toolResult: { content: '$answer', isError: true } }, { text: 'All right, I will leave them.' }],
    } },
  ];
  const report = 'I am collecting the numbers of the last week: orders first, then returns, then the comparison with the week before. ';
  const writing = [{ rate: 4 }, { text: `## Weekly report\n\n${report.repeat(20)}`, chunks: 300 }];
  writeFileSync(file, `${js({ phase: 'turn', n: '*', steps: [{ flag: '--resume', cases: { present: command, absent: writing } }, end] })}\n`);
}

// ── own agents, workflow, dashboard ──────────────────────────────────────────────────────────────────────────────────
function writeAgents(ws, data) {
  const dir = join(data, 'agents');
  mkdirSync(dir, { recursive: true });
  const more = ['  permission: ask', '  skills: [price-check]', '  mcpServers: [docs]'].join('\n');
  writeFileSync(join(dir, 'reviewer.md'), `${AGENT('reviewer', 'Reviews changes before they are merged.', `claude\n${more}`, 'model: sonnet\n')}You review code changes.\n\n- Look for bugs first, style last.\n- Give the file and line for every remark.\n- Say clearly whether the change can be merged.\n`);
  writeFileSync(join(dir, 'writer.md'), `${AGENT('writer', 'Writes release notes and documentation.', 'codex')}Write short, plain sentences.\n`);
  const skill = join(ws.home, '.claude', 'skills', 'price-check');
  mkdirSync(skill, { recursive: true });
  writeFileSync(join(skill, 'SKILL.md'), SKILL('price-check', 'Checks prices and rounding in the catalog.', '1. Read the price functions.\n2. Try zero, negative and very large amounts.'));
}

function writeWorkflow(data) {
  const dir = join(data, 'automation');
  mkdirSync(join(dir, 'runs'), { recursive: true });
  const now = Date.now();
  const steps = [
    { kind: 'prompt', id: 's-review', title: 'Review the changes', target: { kind: 'agent', agentRef: REVIEWER }, template: 'Review everything since the last release and rate the risk of version {{version}}.', outputs: 'risk: low|high\nsummary?: text' },
    { kind: 'branch', id: 's-risk', title: 'Is the risk high?', expr: 'risk == "high"', thenSteps: [
      { kind: 'approval', id: 's-approve', title: 'Approve the release', text: 'The risk is {{risk}}: {{summary}} Release version {{version}}?' },
    ], elseSteps: [
      { kind: 'notify', id: 's-low', title: 'Low risk', text: 'Version {{version}} goes out without a question.' },
    ] },
    { kind: 'prompt', id: 's-notes', title: 'Write the release notes', target: { kind: 'agent', agentRef: 'unimux:writer' }, template: 'Write the release notes of version {{version}}.', outputs: '' },
    { kind: 'notify', id: 's-done', title: 'Tell me', text: 'Version {{version}} is ready.' },
  ];
  writeFileSync(join(dir, 'workflows.json'), js({ version: 1, history: {}, workflows: [
    { id: WORKFLOW, name: 'Prepare a release', projectId: 'atlas', version: 1, steps, trigger: 'manual', inputs: ['version'], updatedAt: now - 3 * DAY },
    { id: 'returns-workflow', name: 'Check new returns', projectId: 'atlas', version: 1, steps: [steps[0], steps[3]], trigger: 'manual', inputs: ['version'], updatedAt: now - 6 * DAY },
  ] }));
  const summary = 'prices are stored in a new way and old orders have to be converted.';
  const done = (stepId, ago, output) => ({ stepId, status: 'completed', startedAt: now - ago, endedAt: now - ago + MIN, notified: false, output });
  writeFileSync(join(dir, 'runs', 'release-run.json'), js({
    version: 1, runId: 'release-run', workflowId: WORKFLOW, workflowVersion: 1, projectId: 'atlas', steps, vars: { version: '2.4', risk: 'high', summary },
    status: 'waitingApproval', cursor: [1, 0, 0], currentStep: 's-approve', startedAt: now - 14 * MIN, retryUsed: false, resent: false, threadIds: { [REVIEWER]: thread(5) },
    log: [
      done('s-review', 14 * MIN, { risk: 'high', summary }), done('s-risk', 13 * MIN, true),
      { stepId: 's-approve', status: 'running', startedAt: now - 12 * MIN, notified: true, output: `The risk is high: ${summary} Release version 2.4?` },
    ],
  }));
}

function writeDashboard(data) {
  const own = { ownerKind: 'agent', ownerId: 'builtin:claude', projectId: 'atlas', updatedAt: Date.now() - 4 * MIN };
  const cards = [
    { id: 'orders', title: 'Orders today', request: 'Show the number of orders.', size: 'small', body: { kind: 'stat', value: 128, caption: 'since midnight', change: { text: '+12%', direction: 'up', tone: 'ok' }, trend: [82, 91, 88, 104, 99, 117, 128] } },
    { id: 'tests', title: 'Tests', request: 'Show the state of the tests.', size: 'small', body: { kind: 'stat', value: '46 of 48', caption: 'passed on main', progress: { value: 46, max: 48, shape: 'bar' } } },
    { id: 'store', title: 'Store', request: 'The key numbers of the store.', size: 'wide', body: { kind: 'numbers', items: [{ label: 'Revenue', value: '$12,480', caption: 'today' }, { label: 'Returns', value: 3, caption: 'to check' }, { label: 'Open carts', value: 41, caption: 'right now' }] } },
    { id: 'week', title: 'Orders this week', request: 'Chart the orders by day.', size: 'large', body: { kind: 'chart', source: 'type: stackedBar\nday,web,mobile\nMon,54,28\nTue,60,31\nWed,57,31\nThu,66,38\nFri,61,38\nSat,70,47\nSun,75,53\n' } },
    { id: 'returns', title: 'Returns to check', request: 'List the returns.', size: 'large', body: { kind: 'table', columns: ['Number', 'Customer', 'Product', 'Amount'], rows: [['R-1041', 'Northwind', 'Orbit desk lamp', '$79.00'], ['R-1042', 'Contoso', 'Arc bookend', '$48.00'], ['R-1043', 'Fabrikam', 'Folio notebook', '$36.00']] } },
    { id: 'today', title: 'Today', request: 'My plan for today.', size: 'large', body: { kind: 'text', markdown: '1. Check the three **returns**\n2. Release version 2.4\n3. Describe the changes in `CHANGELOG.md`\n4. Plan the filter bar with the design team' } },
    { id: 'categories', title: 'Sales by category', request: 'Which categories sell best?', size: 'large', body: { kind: 'chart', source: 'type: donut\ncategory,orders\nLighting,184\nStationery,121\nWorkspace,96\n' } },
  ].map((card, position) => ({ ...own, position, ...card }));
  const page = { ...own, id: 'release-plan', title: 'Release plan', kind: 'markdown', content: '# Release 2.4\n\n- Prices in cents\n- Filter bar\n', rev: 1 };
  mkdirSync(join(data, 'dashboard'), { recursive: true });
  writeFileSync(join(data, 'dashboard', 'dashboard-v1.json'), js({ version: 1, revision: 1, cards, pages: [page] }));
}

// ── a month of usage ─────────────────────────────────────────────────────────────────────────────────────────────────
const jsonl = (rows) => `${rows.map((row) => js(row)).join('\n')}\n`;

/** The times of the calls of 30 days, fewer on weekends; `share` scales them, `seed` moves the pattern. None is in the future. */
function monthTimes(share, seed) {
  const now = Date.now();
  return Array.from({ length: 30 }, (_, i) => {
    const end = now - (29 - i) * DAY;
    const isWeekend = [0, 6].includes(new Date(end).getDay());
    const calls = Math.round((isWeekend ? 6 : 26 + ((i * 7 + seed) % 11) * 3) * share);
    return Array.from({ length: calls }, (_, n) => new Date(end - (calls - n) * 5 * MIN).toISOString());
  }).flat();
}

/** Transcripts of Claude Code (as a subagent's, so no list shows them as conversations) and of Codex, in the folders of the projects. */
function writeUsage(home, folders) {
  const write = (path, rows) => { mkdirSync(dirname(join(home, path)), { recursive: true }); writeFileSync(join(home, path), jsonl(rows)); };
  const claude = [['atlas', 'claude-opus-5-5', 0.8], ['atlas', 'claude-sonnet-5-5', 0.5], ['api', 'claude-opus-5-5', 0.35], ['design', 'claude-sonnet-5-5', 0.4]];
  claude.forEach(([project, model, share], k) => {
    const session = `7b2f4e00-0000-4000-8000-0000000000c${k}`;
    write(join('.claude', 'projects', `readme-${project}`, session, 'subagents', 'agent-demo.jsonl'), monthTimes(share, k * 3).map((timestamp, i) => ({
      type: 'assistant', isSidechain: true, sessionId: session, requestId: `req_${k}_${i}`, uuid: `readme-${k}-${i}`, timestamp, cwd: folders[project],
      message: { id: `msg_${k}_${i}`, type: 'message', role: 'assistant', model, content: [{ type: 'text', text: 'demo' }],
        usage: { input_tokens: 700 + (i % 5) * 140, cache_creation_input_tokens: 4_000 + (i % 7) * 700, cache_read_input_tokens: 52_000 + (i % 9) * 6_000, output_tokens: 1_100 + (i % 4) * 500 } },
    })));
  });
  [['atlas', 0.45], ['api', 0.3]].forEach(([project, share], k) => {
    const session = `019a0000-0000-7000-8000-0000000000e${k}`;
    const total = { input_tokens: 0, cached_input_tokens: 0, output_tokens: 0, reasoning_output_tokens: 0, total_tokens: 0 };
    const times = monthTimes(share, 5 + k);
    const cwd = folders[project];
    write(join('.codex', 'archived_sessions', `rollout-${times[0].slice(0, 19).replace(/:/g, '-')}-${session}.jsonl`), [
      { timestamp: times[0], type: 'session_meta', payload: { id: session, cwd } },
      { timestamp: times[0], type: 'turn_context', payload: { cwd, model: 'gpt-6.2-sol' } },
      ...times.map((timestamp, i) => {
        const last = { input_tokens: 46_000 + (i % 6) * 5_000, cached_input_tokens: 38_000 + (i % 6) * 4_000, output_tokens: 1_900 + (i % 3) * 500, reasoning_output_tokens: 600 };
        last.total_tokens = last.input_tokens + last.output_tokens;
        for (const key of Object.keys(total)) total[key] += last[key];
        return { timestamp, type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { ...total }, last_token_usage: last, model_context_window: 272_000 } } };
      }),
    ]);
  });
}

// ── providers ────────────────────────────────────────────────────────────────────────────────────────────────────────
/** The installed demo CLIs besides claude and codex: they only answer with a version. The newest version differs for OpenCode. */
const INSTALLED = { opencode: '1.4.2', grok: '0.9.4', gemini: '0.24.1', copilot: '1.2.0', cline: '3.1.5', kimi: '1.8.0', mistral: '2.3.1', devin: '0.7.5', pi: '0.90.2', qwen: '0.8.3', goose: '1.16.0' };
const ENABLED = ['claude', 'codex', 'opencode', 'gemini', 'copilot'];

/** Writes them and gives the variables that point the app at them (`UNIMUX_<ID>_PATH`). */
function writeProviders(ws) {
  const win = process.platform === 'win32';
  const dir = join(ws.root, 'providers');
  mkdirSync(dir, { recursive: true });
  const env = {};
  for (const [id, version] of Object.entries(INSTALLED)) {
    const file = join(dir, win ? `${id}.cmd` : id);
    const text = `${id === 'mistral' ? 'vibe ' : ''}${version}`;
    writeFileSync(file, win ? `@echo ${text}\r\n` : `#!/bin/sh\necho ${text}\n`);
    if (!win) chmodSync(file, 0o755);
    env[`UNIMUX_${id.toUpperCase()}_PATH`] = file;
  }
  const versions = join(dir, 'versions.json');
  writeFileSync(versions, js({ ...INSTALLED, claude: '2.1.120', codex: '0.60.0', opencode: '1.5.0' }));
  return { ...env, MC_PROVIDER_VERSIONS_FILE: versions };
}

const copyDir = (ws) => join(ws.root, 'agent-data');
/** Copies the demo data before the first app changes it: the Agent mode screens start without its panels and tabs. */
export const copyDemoData = (ws) => cpSync(ws.data, copyDir(ws), { recursive: true });

/** Seeds the copy and gives the variables its app starts with. */
export async function prepareReadmeDemo(ws) {
  const data = copyDir(ws);
  const stateFile = join(data, 'state.json');
  const state = JSON.parse(readFileSync(stateFile, 'utf8'));
  // The usage by project needs a folder of its own for each of them.
  const folders = { atlas: ws.project, design: join(ws.root, 'design-system'), api: join(ws.root, 'catalog-api') };
  for (const project of state.projects) { mkdirSync(folders[project.id], { recursive: true }); project.path = folders[project.id]; }
  Object.assign(state.settings, {
    appMode: 'agent', agentModeNoticeSeen: true, agentModeIntroDismissed: true, routinesEnabled: true, showAiUsage: true,
    agentMode: { openThreads: [CART, thread(3), thread(4)] },
    providers: Object.fromEntries(ENABLED.map((id) => [id, { enabled: true }])),
    mcpServers: [{ id: 'srv-docs', name: 'docs', transport: 'http', url: 'https://docs.example.com/mcp', enabled: true, scope: {} }],
  });
  writeFileSync(stateFile, js(state));
  seedTrust(data, ...Object.values(folders));
  writeThreads(data, ws.project);
  writeAgents(ws, data);
  writeWorkflow(data);
  writeDashboard(data);
  writeUsage(ws.home, folders);
  // The fake Claude resumes a session only when its transcript exists.
  const transcripts = join(ws.home, '.claude', 'projects', 'readme-chat');
  mkdirSync(transcripts, { recursive: true });
  writeFileSync(join(transcripts, `${CART_SESSION}.jsonl`), '{}\n');
  const scenario = join(ws.root, 'readme-demo.jsonl');
  writeScenario(scenario);
  return { ...writeProviders(ws), MC_DATA_DIR: data, MC_FAKE_PROVIDERS: await fakeProvidersDir(), UNIMUX_FAKE_SCENARIO_FILE: scenario };
}

// ── steps: each brings its screen up ─────────────────────────────────────────────────────────────────────────────────
/** Takes the focus ring off the control clicked last. */
const blur = (app) => app.evaluate('(document.activeElement?.blur(), true)');

let isLive = false;
/** One thread waits for a permission, one writes. */
async function startLive(app) {
  if (isLive) return;
  isLive = true;
  const input = (text) => ({ text, attachments: [] });
  await chat(app, 'send', CART, input('Run the browser tests as well.'), 'queue');
  await app.until(`window.mc.chat.list().then((all) => all.find((t) => t.id === ${js(CART)}).needsYou)`, 'the request for a command');
  await chat(app, 'start', { projectId: 'atlas', provider: 'claude', model: 'opus', permission: 'auto', title: 'Weekly report', initialMessage: input('Prepare the weekly report.') });
}

/** The Agent mode screens by image name; the app shows the screen when the function returns. */
export const README_SCREENS = {
  async 'agent-chat'(app) {
    await startLive(app);
    await openThread(app, CART);
    await showSteps(app);
    await openDiff(app);
    await sleep(500);
    await scrollTo(app, 1e6);
    await sleep(500);
  },
  async threads(app) {
    await startLive(app);
    // What the hooks of the CLI cells report: one agent asks, one waits for its limit.
    const at = Date.now();
    await bridgeCall(app.evaluate, 'emit', { event: 'detach:wait', args: ['readme-claude-frontend', { kind: 'question', since: at - 6 * MIN }], label: 'main' });
    await bridgeCall(app.evaluate, 'emit', { event: 'detach:wait', args: ['readme-codex-review', { kind: 'limit', error: 'usage-limit', since: at - 25 * MIN }], label: 'main' });
    // Who asks is on top of the list of agents, but not the chat in front: another one is open.
    await openThread(app, thread(3));
    await app.until(`${has(tid('needs-group'))} && ${has(tid('need-cell-readme-claude-frontend'))} && ${has(`${tid('needs-group')} ${tid(`thread-item-${CART}`)}`)}`, 'who needs you');
    await blur(app);
    await sleep(500);
  },
  async 'agent-editor'(app) {
    await toAgent(app);
    await app.contextMenu(tid(`agent-item-${REVIEWER.replace(':', '-')}`));
    await app.click(tid('agent-menu-open'));
    await app.until(has(tid('agent-panel-instructions')), 'the agent in the right panel');
    await app.parkMouse();
    await sleep(1000);
  },
  async workflows(app) {
    await openPage(app, 'workflows', tid(`workflow-row-${WORKFLOW}`));
    await app.click(tid(`workflow-menu-${WORKFLOW}`));
    await app.until(has(tid('workflow-menu-edit')), 'the menu of the workflow');
    await app.click(tid('workflow-menu-edit'));
    await app.until(has('[data-flow-node]'), 'the canvas of the workflow');
    await app.parkMouse();
    await sleep(500);
  },
  async dashboard(app) {
    await openPage(app, 'dashboard', tid('dashboard-tab-cards'));
    await app.click(tid('dashboard-tab-cards'));
    await blur(app);
    await sleep(800);
  },
  async usage(app) {
    // The price of the team plan is not in the app: with it the page says what the plans cost.
    await app.evaluate(`window.mc.ledger.plans().then((all) => ${STORE}.update((st) => ({ ...st, settings: { ...st.settings, usagePlans: Object.fromEntries(all.filter((p) => p.monthlyUsd === null).map((p) => [p.accountKey, { monthlyUsd: 125, currency: 'USD' }])) } }))).then(() => true)`);
    await openPage(app, 'usage', tid('usage-period-30'));
    await app.click(tid('usage-period-30'));
    await app.until(`${has(tid('usage-figure-tokens'))} && ${has(tid('usage-figure-paid'))} && /Codex/.test(${q(tid('usage-page'))}.textContent) && /Claude/.test(${q(tid('usage-page'))}.textContent)`, 'the usage of Claude and Codex', 60000);
    await blur(app);
    await app.parkMouse();
    await sleep(1500);
  },
  async providers(app) {
    await toAgent(app);
    await app.click(tid('titlebar-settings'));
    await app.until(has(tid('settings-section-providers')), 'the settings page');
    // Only here all of them are on: the list of agents of the other screens stays short.
    const all = Object.fromEntries(Object.keys(INSTALLED).map((id) => [id, { enabled: true }]));
    await app.evaluate(`(${STORE}.update((st) => ({ ...st, settings: { ...st.settings, providers: { ...st.settings.providers, ...${js(all)} } } })), true)`);
    await app.click(tid('settings-section-providers'));
    // One update: its row says from what to what and has the only button ("Update all" comes with the second one). The demo is in English.
    const list = '[data-settings-row="providers.connected"]';
    const rowText = (id) => `(document.querySelector(${js(`${list} ${tid(`provider-row-${id}`)}`)})?.textContent ?? '')`;
    await app.until(`${rowText('opencode')}.includes('Update available') && ${has(tid('provider-update-opencode'))} && !${has(tid('provider-update-all'))} && ${Object.keys(INSTALLED).length + 2} <= document.querySelectorAll('${list} [data-testid^="provider-row-"]').length && !/Check|Sign in|Not installed/.test(${q(list)}.textContent)`, 'the providers with the update of one', 60000);
    await app.parkMouse();
    await sleep(500);
  },
};
