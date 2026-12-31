// Downgrade check (Windows): 1.2.8 starts on a data folder this version wrote, saves it, and this version starts on it again.
//   A  this version: the 1.2.8 seed of the tests plus something of everything 1.3.0 saves (every new setting, a grid of a new
//      provider, a team that an agent started, a chat with the fake Claude, an agent, a channel, a routine, a workflow, a dashboard, two secrets, a post-quantum SSH key);
//   B  1.2.8: it starts, holds every project, grid, snippet, note and host, opens the grid of the provider it does not know
//      as a plain shell and the agent that leads a team as its coordinator, and saves the state after an edit. state.json keeps what 1.2.8 does not know, and no file beside it
//      is gone or changed but the ones 1.2.8 writes itself;
//   C  this version: nothing of A is missing or different, the note 1.2.8 made is there, and every store still opens.
// Everything lies in a scratch folder. No program of the user is on the PATH, requests leave through a closed proxy, and no
// process may run but the app, a shell and the fake Claude. Prints each problem and, last, one line with the three phases; exit
// code 1 when there was one. Screenshots of B and C: 130-downgrade-b.png and 130-downgrade-c.png in the folder of screenshots.
//
//   npm run build:check
//   node scripts/verify-downgrade.mjs --old <unimux.exe of the 1.2.8 check build> [--keep]      (or MC_OLD_APP_BINARY)
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { noPrograms, removeScratch } from './app-env.mjs';
import { startChatApp } from './chat-app.mjs';
import { seedTrust } from './chat-seed.mjs';
import { appBinary, bridgeCall, ensureShots, killAppTreeAndWait, processTree, quitApp, requireBuild, ROOT } from './real-app.mjs';
import { fillPlaceholders } from './restart-lib.mjs';
import { changedAfter } from './state-compare.mjs';
import { inventory, missingAfter } from './state-inventory.mjs';
import { CLOSED_PORT, LOOPBACK } from './state-rewrite.mjs';
import { connectPage, freePort, launchApp, realProfileMarkers, sha256, sleep, waitFor } from './tauri-app.mjs';
import { tid } from './testids.mjs';
import { settledState } from './verify-restart-existing-data.mjs';

const js = JSON.stringify;
const some = (list) => `${list.slice(0, 20).join(', ')}${list.length > 20 ? ` and ${list.length - 20} more` : ''}`;
const FIXTURES = join(ROOT, 'test', 'fixtures');
const PROJECT = '00000000-0000-4000-8000-000000000101';
const SECRET = 'downgrade-check-value';
const TAB = 'qa-tab';
const CELL = 'qa-cell';
/** The team an agent started: the cell that leads it and one it started, by the role 1.2.8 has for each. */
const TEAM_TAB = 'qa-team';
const TEAM = { 'qa-lead': 'coordinator', 'qa-started': 'worker' };
const NEW_NOTE = 'qa-note-of-1-2-8';
const LISTS = ['projects', 'tabs', 'cells', 'projectFolders', 'profiles', 'presets', 'snippets', 'notes', 'sshHosts', 'sshIdentities', 'dbConnections'];

/**
 * The only thing in state.json 1.2.8 does not keep: the keys of the actions it does not know. This version reads the Library key
 * back from `snippets.toggle` and the mode key from `modeToggleKey`.
 */
const DROPPED_BY_1_2_8 = ['settings: shortcuts'];
/** What 1.2.8 writes or removes itself in a data folder: its state, logs, caches, the browser profile and the files of its cells. */
const FILES_OF_1_2_8 = [
  /^state\.json(\.bak)?$/, /\.log$/, /^webview2\//, /^instance\.lock$/, /^conversation-index/, /^(usage-cache|limit-alerts|auto-switch|refresh-limits|changelog)\.json$/,
  /^hooks\/claude-[^/]+\.json$/, /^prompts\//, /^mcp\/(qa-cell|[0-9a-f-]{36})\.json$/,
];
/** The processes the app may have. */
const PROCESSES = ['unimux.exe', 'msedgewebview2.exe', 'cmd.exe', 'conhost.exe', 'openconsole.exe'];
/** The stores 1.3.0 added, and the SSH vault with a key type 1.2.8 does not know: phase A has to leave a file in each, or B proves nothing about it. */
const NEW_STORES = ['agents/', 'automation/routines.json', 'automation/workflows.json', 'chat/channels.json', 'chat/threads.json', 'chat/threads/', 'dashboard/',
  'mcp-servers/vault.json', 'providers/vault.json', 'trusted-folders.json', 'ssh/vault.json', 'desk.json'];

/** `desk.json` with every field it can have, none at its default, and one that no version knows. */
const DESK = {
  version: 1,
  dock: { on: false, pins: ['unimux:qa-agent'], screen: 'QA screen', edge: 'left', offset: 0.25 },
  island: { on: false, hiddenUntil: 4102444800000 },
  background: false,
  keepAwake: 'never',
  graphics: 'off',
  backgroundNoticeSeen: true,
  dockNoticeSeen: true,
  hasWorked: true,
  qaFuture: { kept: true },
};

/** Every new setting with a value that is not its default. */
const NEW_SETTINGS = {
  appMode: 'agent',
  agentModeIntroDismissed: true,
  railPins: { cli: { usage: true } },
  providers: { opencode: { enabled: true, defaultModel: 'glm-5', defaultEffort: 'high', env: [{ name: 'OPENCODE_LOG', value: '1' }] }, gemini: { enabled: true } },
  defaultProvider: 'opencode',
  defaultModel: 'glm-5',
  customProviders: [{ id: 'custom-qa', name: 'QA CLI', command: 'qa-cli', args: ['--chat'], env: [], mode: 'cli' }],
  endpoints: [{ id: 'endpoint-qa', name: 'QA endpoint', baseUrl: `http://${LOOPBACK}:${CLOSED_PORT}/v1`, api: 'openai', model: 'qa-model', runsIn: 'opencode', secretEnv: ['QA_KEY'] }],
  agentMode: {
    maxLiveSessions: 3, idleStopMinutes: 10, approvalTimeoutMinutes: 30, defaultPermission: 'ask', permissionChosen: true, openThreads: [], archiveAfterDays: 14,
    caps: { perProject: 8, maxDepth: 2, perMinute: 6, perDay: 7 },
    sendKey: 'modEnter', lastChoice: { 'unimux:qa-agent': { provider: 'opencode', model: 'glm-5', effort: 'high', at: 1770000000000, base: { model: null, effort: null } } },
    listOrder: ['unimux:qa-agent', 'builtin:claude'], listFolded: ['qa-group'],
  },
  agentModeNoticeSeen: true,
  usagePlans: { 'acct-0123456789abcdef': { planId: 'max-5x', monthlyUsd: 100, currency: 'USD' } },
  appearance: { cellGap: 14, density: 'compact', theme: 'light' },
  mcpServers: [{ id: 'qa-server', name: 'qa', transport: 'stdio', command: 'qa-mcp', args: ['--stdio'], secretEnv: ['QA_TOKEN'], enabled: true, scope: {} }],
  memberWorktrees: false,
  computerControl: false,
  agentBrowser: false,
  browserSearch: 'google',
  dashboardScriptsPaused: true,
  routinesEnabled: true,
  webhookPort: 47616,
  modeToggleKey: 'Ctrl+Shift+J',
};
/** As Settings saves them: the Library key also under the name 1.2.8 has for it, the mode key also as `modeToggleKey`. */
const NEW_KEYS = { 'library.toggle': 'Ctrl+Shift+X', 'snippets.toggle': 'Ctrl+Shift+X', 'mode.toggle': 'Ctrl+Shift+J' };

/** The state of A: the seed as the app loaded it with a tagged prompt, a team, a grid of a new provider in front, and the new settings. */
function editedState(base) {
  const cell = { id: CELL, profileId: 'qa-opencode', name: 'QA', agentRef: 'unimux:qa-agent', session: { cli: 'opencode', id: 'ses_qa', confirmed: true } };
  const tab = { id: TAB, name: 'QA', layout: { cols: 1, rows: 1, areas: [{ col: 0, row: 0, colSpan: 1, rowSpan: 1 }] }, cells: [cell] };
  const team = {
    id: TEAM_TAB, name: 'QA team', layout: { cols: 2, rows: 1, areas: [0, 1].map((col) => ({ col, row: 0, colSpan: 1, rowSpan: 1 })) },
    cells: Object.entries(TEAM).map(([id, role]) => ({ id, profileId: 'claude', name: id, role, team: 'qa-lead' })),
  };
  return {
    ...base,
    snippets: [...base.snippets, { id: 'qa-tagged', name: 'QA prompt', text: 'echo qa', autoSend: false, tags: ['qa'], pinned: true, updatedAt: Date.now() }],
    profiles: [...base.profiles, { id: 'qa-opencode', name: 'OpenCode', cli: 'opencode', args: '', color: '#7a7a7a' }],
    projects: base.projects.map((p) => (p.id === PROJECT ? { ...p, tabs: [...p.tabs, team, tab], activeTabId: TAB } : p)),
    settings: { ...base.settings, ...NEW_SETTINGS, shortcuts: { ...base.settings.shortcuts, ...NEW_KEYS } },
  };
}

/** The fields of a thread the chat of this check gives no reason to write. A start with the thread at rest keeps the first ones. */
const THREAD_KEPT = { effort: 'high', lastMessage: { from: 'user', text: 'hello', at: 1 }, userWrote: true };
const THREAD_FIELDS = { ...THREAD_KEPT, asks: { kind: 'question', text: 'Which one?' }, missed: { text: 'Bash', at: 1 }, resumeAt: Date.now() + 24 * 60 * 60 * 1000 };

const AGENT = {
  name: 'qa-agent', description: 'Checks the downgrade.', tools: ['Read'], model: null, color: null, instructions: 'Check it.', extra: {},
  unimux: { provider: 'opencode', model: null, effort: null, permission: 'ask', skills: [], mcpServers: ['qa'], icon: 'eye', color: null, displayName: 'QA agent', title: 'Checks things', starters: ['Check it'], subagents: [], strictMcp: null, extra: {} },
};
const ROUTINE = {
  id: '', name: 'QA routine', enabled: true, target: { kind: 'agent', agentRef: 'builtin:claude', projectId: PROJECT }, prompt: 'Check it.',
  schedule: { kind: 'once', at: Date.now() + 300 * 24 * 60 * 60 * 1000 }, timezone: 'local', missedPolicy: 'skip', limitPolicy: 'skip', quiet: false, maxRunsPerDay: 1, createdAt: 1, updatedAt: 1,
};
const WORKFLOW = {
  id: 'qa-workflow', name: 'QA workflow', projectId: PROJECT, version: 0, trigger: 'manual', inputs: [], updatedAt: 0,
  steps: [{ kind: 'notify', id: 'n1', title: 'Tell', text: 'Done' }],
};
const CHANNEL = { id: 'qa-channel', name: 'QA channel', projectId: PROJECT, leadAgentRef: 'builtin:claude', memberAgentRefs: ['unimux:qa-agent'], maxParallel: 1, maxAutoAssignmentsPerRequest: 2 };

/** What each store holds, as the app tells it: [name, expression of a number or a text]. */
const STORES = [
  ['the messages of the thread', `window.mc.chat.list().then(async ([t]) => {
    const events = (await window.mc.chat.read(t.id)).page.events.map((e) => e.event);
    return JSON.stringify(events.flatMap((e) => (e.type === 'userMessage' ? e.text : e.type === 'itemCompleted' ? e.item.text ?? [] : [])));
  })`],
  ['the agent', `window.mc.catalog.list().then((all) => all.find((a) => a.agentRef === 'unimux:qa-agent')?.hash)`],
  ['the channel', `window.mc.chat.channels.list().then((all) => JSON.stringify(all))`],
  ['the routine', `window.mc.routines.list().then((all) => all.map((r) => [r.id, r.name, r.enabled, r.nextRuns[0]].join()).join())`],
  ['the workflow', `window.mc.workflows.list().then((all) => JSON.stringify(all))`],
  ['the dashboard', `window.mc.dashboard.get().then((d) => d.cards.map((c) => c.id).join())`],
  ['the secret of the MCP server', `window.mc.mcpServers.secretNames('qa-server').then((names) => names.join())`],
  ['the secret of the provider', `window.mc.providers.secretNames('gemini').then((names) => names.join())`],
  ['the SSH key', `window.mc.ssh.vaultInfo().then((v) => JSON.stringify([v.readOnly, v.keys.map((k) => [k.id, k.type, k.fingerprint, k.locked])]))`],
  ['the trusted folder', `window.mc.chat.trustedFolders().then((all) => all.join())`],
  ['the desktop', `window.mc.behaviour.get().then((b) => JSON.stringify(b))`],
];

/** Every file of a folder by its path with `/`, as a hash. */
function filesOf(dir) {
  const files = readdirSync(dir, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile());
  const hashes = files.map((entry) => join(entry.parentPath, entry.name)).map((file) => [relative(dir, file).replaceAll('\\', '/'), file])
    .filter(([name]) => !FILES_OF_1_2_8.some((own) => own.test(name)));
  return new Map(hashes.map(([name, file]) => [name, sha256(readFileSync(file))]));
}

const SNAPSHOT = 'window.mc.loadSnapshot().then((snapshot) => snapshot.state)';
/** Saves `next`, an expression over the saved state `base`, the way the app saves its own edits. */
const editState = (page, next) => page.evaluate(`(async () => {
  const base = (await window.mc.loadSnapshot()).state;
  await window.mc.applyStateEdit({ id: crypto.randomUUID(), base, next: ${next} });
  return true;
})()`);
const lines = (id) => `(() => {
  const buffer = window.__mc.terminals.xterm(${js(id)})?.buffer.active;
  return buffer ? Array.from({ length: buffer.length }, (_, y) => buffer.getLine(y)?.translateToString(true).trimEnd() ?? '') : [];
})()`;

class Check {
  root = realpathSync.native(mkdtempSync(join(tmpdir(), 'unimux-downgrade-')));
  dataDir = join(this.root, 'data');
  project = join(this.root, 'project-a');
  stateFile = join(this.dataDir, 'state.json');
  child = null;
  page = null;
  logRead = 0;
  processes = new Set();
  problems = { A: [], B: [], C: [] };

  constructor(old) { this.old = old; }

  fail(phase, text) { this.problems[phase].push(text); console.log(`FAIL ${phase}: ${text}`); }
  expect(phase, ok, text) { if (!ok) this.fail(phase, text); }

  saved() { return JSON.parse(readFileSync(this.stateFile, 'utf8')); }

  seed() {
    const paths = { PROJECT_A: this.project, PROJECT_B: join(this.root, 'project-b'), DATA: this.dataDir };
    for (const dir of [join(this.dataDir, 'dashboard'), join(this.project, 'src'), paths.PROJECT_B]) mkdirSync(dir, { recursive: true });
    const state = JSON.parse(fillPlaceholders(readFileSync(join(FIXTURES, 'state-1.2.8-rich.json'), 'utf8'), paths));
    // Only the grid on the screen starts.
    Object.assign(state.settings, { shell: 'cmd', backgroundLoad: 'visible' });
    writeFileSync(this.stateFile, js(state));
    writeFileSync(join(this.dataDir, 'desk.json'), js(DESK));
    copyFileSync(join(FIXTURES, 'dashboard', 'dashboard-v1-rich.json'), join(this.dataDir, 'dashboard', 'dashboard-v1.json'));
    seedTrust(this.dataDir, this.project);
  }

  /** No program of the user, no request to the outside. */
  env() {
    const closed = `http://${LOOPBACK}:${CLOSED_PORT}`;
    const own = 'localhost,127.0.0.1,tauri.localhost';
    const proxy = ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY'].flatMap((key) => [[key, closed], [key.toLowerCase(), closed]]);
    return { ...noPrograms(), ...Object.fromEntries(proxy), NO_PROXY: own, no_proxy: own };
  }

  async startNew() {
    const seed = { scratch: this.root, dataDir: this.dataDir, projectId: PROJECT };
    const { page, ui } = await startChatApp(seed, { env: this.env(), onChild: (child) => { this.child = child; } });
    this.page = page;
    return ui;
  }

  async startOld() {
    const port = await freePort();
    this.child = launchApp({ binary: this.old, dataDir: this.dataDir, scratch: this.root, port, extraEnv: this.env() });
    this.page = await connectPage(port, { timeoutMs: 30000 });
    await waitFor(this.page, 'window.__mc?.useStore?.getState?.().ready === true', 30000, 'the main window of 1.2.8');
    if (await this.page.evaluate('window.mc.chat !== undefined')) throw new Error('--old is not 1.2.8: it has Agent mode');
  }

  /** Keeps the names of the processes the app has now. */
  look() { for (const { name } of processTree(this.child.pid)) this.processes.add(name.toLowerCase()); }

  /** The app quits by itself, it started no program it should not have, and it wrote no error into its log (`<ISO> <level> <text>`). */
  async quit(phase) {
    this.look();
    await settledState(this.stateFile);
    this.look();
    const others = [...this.processes].filter((name) => !PROCESSES.includes(name) && !(phase !== 'B' && name === 'fake-claude.exe'));
    this.expect(phase, others.length === 0, `the app started ${others.join(', ')}`);
    this.processes.clear();
    const { child, page } = this;
    const exited = await quitApp({ child, evaluate: page.evaluate });
    page.close();
    this.child = null;
    this.expect(phase, exited, 'the app did not quit by itself');
    const log = join(this.dataDir, 'crash.log');
    const all = existsSync(log) ? readFileSync(log, 'utf8').split('\n') : [];
    const errors = all.slice(this.logRead > all.length ? 0 : this.logRead).filter((line) => /^\S+ (error|fatal) /.test(line));
    this.logRead = Math.max(0, all.length - 1);
    this.expect(phase, errors.length === 0, `crash.log has ${errors.length} errors: ${errors.slice(0, 3).join(' | ').slice(0, 600)}`);
  }

  async shot(name) {
    await sleep(1500);
    const { data } = await this.page.send('Page.captureScreenshot', { format: 'png' });
    const file = join(ensureShots(), name);
    writeFileSync(file, Buffer.from(data, 'base64'));
    console.log(`     ${file}`);
  }

  async stores() {
    const held = {};
    for (const [name, expression] of STORES) held[name] = await this.page.evaluate(`Promise.resolve(${expression}).catch((e) => 'cannot be read: ' + (e?.message ?? e))`);
    return held;
  }

  async phaseA() {
    this.seed();
    await this.startNew();
    const { page } = this;
    const base = await page.evaluate(SNAPSHOT);
    await editState(page, js(editedState(base)));

    const made = async (label, expression) => {
      const answer = await page.evaluate(expression);
      if (answer?.ok !== true) throw new Error(`${label}: ${js(answer)}`);
      return answer;
    };
    await made('the agent', `window.mc.catalog.save('unimux:qa-agent', ${js(AGENT)}, null)`);
    await made('the channel', `window.mc.chat.channels.save(${js(CHANNEL)})`);
    await made('the routine', `window.mc.routines.save(${js(ROUTINE)})`);
    await made('the workflow', `window.mc.workflows.save(${js(WORKFLOW)})`);
    await made('the secret of the MCP server', `window.mc.mcpServers.setSecret('qa-server', 'QA_TOKEN', ${js(SECRET)})`);
    await made('the secret of the provider', `window.mc.providers.setSecret('gemini', 'GEMINI_API_KEY', ${js(SECRET)})`);
    for (const type of ['ed25519', 'mldsa44-ed25519']) await made(`the ${type} key`, `window.mc.ssh.generateKey(${js({ label: type, type, savePassphrase: false })})`);
    const request = { projectId: PROJECT, provider: 'claude', permission: 'ask', initialMessage: { text: 'hello', attachments: [] } };
    const { thread } = await made('the thread', `window.mc.chat.start(${js(request)})`);
    this.thread = thread.id;
    await waitFor(page, `window.mc.chat.read(${js(thread.id)}).then((r) => r.ok && r.page.events.some((e) => e.event.type === 'turnEnded'))`, 60000, 'the end of the turn');
    this.held = await this.stores();
    await this.quit('A');

    this.addThreadFields();
    this.state = this.saved();
    this.inventory = inventory(this.state);
    this.files = filesOf(this.dataDir);
    // What the rest of the check is about is really there.
    const unsavedChat = ['sendKey', 'lastChoice', 'listOrder', 'listFolded'].filter((key) => js(this.state.settings.agentMode[key]) !== js(NEW_SETTINGS.agentMode[key]));
    this.expect('A', unsavedChat.length === 0, `not saved as given: settings.agentMode.${unsavedChat.join(', settings.agentMode.')}`);
    const unsaved = Object.entries(NEW_SETTINGS).filter(([key, value]) => key !== 'agentMode' && js(this.state.settings[key]) !== js(value) && missingIn(value, this.state.settings[key])).map(([key]) => key);
    this.expect('A', unsaved.length === 0, `not saved as given: settings.${unsaved.join(', settings.')}`);
    for (const [key, combo] of Object.entries(NEW_KEYS)) this.expect('A', this.state.settings.shortcuts?.[key] === combo, `the key of ${key} was not saved`);
    const without = NEW_STORES.filter((store) => ![...this.files.keys()].some((file) => (store.endsWith('/') ? file.startsWith(store) : file === store)));
    this.expect('A', without.length === 0, `no file of ${without.join(', ')}`);
    const team = this.state.projects.flatMap((p) => p.tabs).find((t) => t.id === TEAM_TAB)?.cells ?? [];
    this.expect('A', team.length === 2 && team.every((cell) => cell.team === 'qa-lead'), `the team was not saved as given: ${js(team)}`);
  }

  /** Writes THREAD_FIELDS into the thread, while no app runs. */
  addThreadFields() {
    const file = join(this.dataDir, 'chat', 'threads.json');
    const index = JSON.parse(readFileSync(file, 'utf8'));
    Object.assign(index.threads.find((t) => t.id === this.thread), THREAD_FIELDS);
    writeFileSync(file, JSON.stringify(index));
  }

  async phaseB() {
    await this.startOld();
    const { page } = this;
    const now = await page.evaluate(SNAPSHOT);
    const missing = missingAfter(this.inventory, inventory(now), { only: LISTS });
    this.expect('B', missing.length === 0, `missing in 1.2.8: ${some(missing)}`);
    // Its own team tools take the two for a coordinator and a worker.
    const agents = await page.evaluate(`window.mc.automation('list_agents', { projectId: ${js(PROJECT)} })`);
    const roles = Object.fromEntries(agents.filter((agent) => agent.cellId in TEAM).map((agent) => [agent.cellId, agent.role]));
    this.expect('B', js(roles) === js(TEAM), `the team in 1.2.8: ${js(roles)}`);
    // 1.2.8 does not know the post-quantum key: it uses the other one and never writes the file (compared below).
    const vault = await page.evaluate('window.mc.ssh.vaultInfo()');
    this.expect('B', vault.readOnly === true && js(vault.keys.map((k) => k.label)) === '["ed25519"]', `the SSH vault in 1.2.8: ${js(vault)}`);

    await page.evaluate(`(window.__mc.useStore.getState().update((s) => ({ ...s, activeProjectId: ${js(PROJECT)}, projects: s.projects.map((p) => (p.id === ${js(PROJECT)} ? { ...p, activeTabId: ${js(TAB)} } : p)) })), true)`);
    const project = this.state.projects.find((p) => p.id === PROJECT);
    const names = [...this.state.projects.map((p) => p.name), ...project.tabs.map((t) => t.name)];
    await waitFor(page, `${js(names)}.every((name) => document.body.innerText.toLowerCase().includes(name.toLowerCase()))`, 15000, 'the projects and the grids on the screen of 1.2.8')
      .catch((e) => this.fail('B', e.message));
    await waitFor(page, `${lines(CELL)}.some((line) => line.endsWith('>'))`, 30000, 'the prompt of a shell in the cell of OpenCode').catch((e) => this.fail('B', e.message));
    // 1.2.8 covers the terminal until an agent draws, for 20 s at most: a shell never does.
    await waitFor(page, `!document.body.innerText.includes('Uruchamianie OpenCode')`, 40000, 'the terminal of that cell without the start card').catch((e) => this.fail('B', e.message));
    this.look();
    await this.shot('130-downgrade-b.png');

    const note = { id: NEW_NOTE, name: 'Made in 1.2.8', text: 'after the downgrade', updatedAt: Date.now() };
    await editState(page, `{ ...base, notes: [...base.notes, ${js(note)}] }`);
    this.look();
    await this.quit('B');

    const saved = this.saved();
    this.expect('B', saved.notes.some((n) => n.id === NEW_NOTE), '1.2.8 did not save the state');
    const lost = [...missingAfter(this.inventory, inventory(saved)), ...changedAfter(this.state, saved)].filter((entry) => !DROPPED_BY_1_2_8.includes(entry));
    this.expect('B', lost.length === 0, `state.json of 1.2.8 lost or changed: ${some(lost)}`);
    this.expect('B', js(saved.snippets.find((s) => s.id === 'qa-tagged')?.tags) === '["qa"]', 'the prompt lost its tags');

    const after = filesOf(this.dataDir);
    const gone = [...this.files.keys()].filter((file) => !after.has(file));
    const changed = [...this.files].filter(([file, hash]) => after.has(file) && after.get(file) !== hash).map(([file]) => file);
    this.expect('B', gone.length === 0, `1.2.8 removed ${some(gone)}`);
    this.expect('B', changed.length === 0, `1.2.8 changed ${some(changed)}`);
    console.log(`     ${this.files.size} files beside state.json, ${this.files.size - gone.length - changed.length} as they were`);
  }

  async phaseC() {
    const ui = await this.startNew();
    const { page } = this;
    const now = await page.evaluate(SNAPSHOT);
    const lost = [...missingAfter(this.inventory, inventory(now), { snippetIdsMayChange: true }), ...changedAfter(this.state, now)];
    this.expect('C', lost.length === 0, `missing or different: ${some(lost)}`);
    if (lost.includes('settings: shortcuts')) console.log(`     the keys were ${js(this.state.settings.shortcuts)} and are ${js(now.settings.shortcuts)}`);
    this.expect('C', now.notes.some((n) => n.id === NEW_NOTE), 'the note of 1.2.8 is gone');

    const thread = await page.evaluate(`window.mc.chat.list().then((all) => all.find((t) => t.id === ${js(this.thread)}) ?? null)`);
    this.expect('C', thread !== null, 'the thread is not in the list');
    const other = Object.entries(THREAD_KEPT).filter(([key, value]) => js(thread?.[key]) !== js(value)).map(([key]) => key);
    this.expect('C', other.length === 0, `the thread has another ${other.join(', ')}`);
    for (const [name, held] of Object.entries(await this.stores())) this.expect('C', held === this.held[name], `${name}: ${js(held)}, before the downgrade ${js(this.held[name])}`);
    for (const [file, owner, name] of [['mcp-servers/vault.json', 'qa-server', 'QA_TOKEN'], ['providers/vault.json', 'gemini', 'GEMINI_API_KEY']]) {
      if (!existsSync(join(this.dataDir, file))) continue;
      const secret = JSON.parse(readFileSync(join(this.dataDir, file), 'utf8')).owners?.[owner]?.[name];
      const [opened] = await bridgeCall(page.evaluate, 'safeStorage', { op: 'decrypt', secrets: [secret ?? ''] });
      this.expect('C', opened?.text === SECRET, `the secret in ${file} cannot be opened: ${opened?.error ?? 'another value'}`);
    }

    await ui.see(tid('agent-main'), 'Agent mode at the start', 30000).catch((e) => this.fail('C', e.message));
    await ui.see(tid('library-card-qa-tagged'), 'the tagged prompt in the Library').catch((e) => this.fail('C', e.message));
    this.expect('C', (await ui.text(tid('library-card-qa-tagged')))?.includes('qa'), 'the Library does not show the tag');
    await this.shot('130-downgrade-c.png');
    await this.quit('C');
    const saved = [...missingAfter(this.inventory, inventory(this.saved()), { snippetIdsMayChange: true }), ...changedAfter(this.state, this.saved())].filter((entry) => !lost.includes(entry));
    this.expect('C', saved.length === 0, `not in the saved state: ${some(saved)}`);
  }

  async end({ keep }) {
    if (this.child) await killAppTreeAndWait(this.child).catch(() => undefined);
    if (keep) console.log(`kept: ${this.root}`);
    else removeScratch(this.root);
  }
}

/** Whether something of `want` is not in `got` (a normalizer may add defaults). */
function missingIn(want, got) {
  if (want === null || typeof want !== 'object') return want !== got;
  return got === null || typeof got !== 'object' || Object.entries(want).some(([key, value]) => missingIn(value, got[key]));
}

async function main() {
  if (process.platform !== 'win32') { console.log('SKIP: Windows only'); return 0; }
  const at = process.argv.findIndex((arg) => arg === '--old' || arg.startsWith('--old='));
  const old = at < 0 ? process.env.MC_OLD_APP_BINARY : process.argv[at].includes('=') ? process.argv[at].slice('--old='.length) : process.argv[at + 1];
  if (!old || !existsSync(old)) { console.error('no 1.2.8 check build: --old <unimux.exe> or MC_OLD_APP_BINARY'); return 1; }
  requireBuild();
  console.log(`this version: ${appBinary()}\n1.2.8:        ${resolve(old)}`);
  const markers = js(realProfileMarkers());
  const check = new Check(resolve(old));
  const result = (phase) => (check.problems[phase].length ? 'FAILED' : 'ok');
  let done = false;
  try {
    for (const phase of ['A', 'B', 'C']) {
      await check[`phase${phase}`]();
      console.log(`${result(phase).padEnd(4)} ${phase}`);
    }
    done = true;
  } finally {
    await check.end({ keep: process.argv.includes('--keep') });
  }
  if (js(realProfileMarkers()) !== markers) { console.log('FAIL the real profile changed'); return 1; }
  console.log(`downgrade: A ${result('A')}, B (1.2.8) ${result('B')}, C ${result('C')}`);
  return done && !Object.values(check.problems).flat().length ? 0 : 1;
}

main().then((code) => process.exit(code), (error) => { console.error(`FAIL ${error?.stack ?? error}`); process.exit(1); });
