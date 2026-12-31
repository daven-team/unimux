// The downgrade check for 1.3.0 (started by verify-downgrade.mjs), three data folders side by side:
//   everything  A this version saves something of everything 1.3.1 has anew; B 1.3.0 opens it, shows it, sends a message and saves an
//               edit; C this version has all of A again;
//   by itself   the same with what waits, was stopped, tried, planned or half removed: 1.3.0 runs nothing of it, also two days later;
//   the way up  A 1.3.0 writes the folder; B this version opens it with everything, and the old chats get their main chat;
//               C it opens it once more.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { startChatApp } from './chat-app.mjs';
import { seedClaudeLogin, seedState, seedTrust } from './chat-seed.mjs';
import { DowngradeCheck, editState, SNAPSHOT, some } from './downgrade-lib.mjs';
import { changedAfter } from './state-compare.mjs';
import { inventory, missingAfter } from './state-inventory.mjs';
import { freePort, readText, sleep, waitFor } from './tauri-app.mjs';

const js = JSON.stringify;
const DAY = 24 * 60 * 60 * 1000;
const PROJECT = 'chat';
const AGENT = 'unimux:qa-agent';
const GONE = 'unimux:qa-gone';
const ACCOUNTS = ['ala', 'ola', 'ewa'];
const layout = { cols: 1, rows: 1, areas: [{ col: 0, row: 0, colSpan: 1, rowSpan: 1 }] };
/** An answer at once; what works for minutes; a request for a permission that nobody answers. */
const [QUICK, ASKS] = ['stream-text', 'approval'].map((name) => (text) => `/scenario ${name}\n${text}`);

/** What 1.3.1 saves anew in state.json. */
const SETTINGS = {
  accountSwitch: {
    enabled: false, codex: false, fiveHour: { enabled: true, percent: 95 }, sevenDay: { enabled: true, percent: 98 }, mode: 'ask', cooldownMinutes: 15, target: {}, primary: {}, returnHome: false,
    sessions: 'ask', group: { claude: 'g-work' },
    groups: [{ id: 'g-work', provider: 'claude', name: 'Work', accounts: ['ala@example.com', 'ewa@example.com'], rule: 'spread' }, { id: 'g-home', provider: 'claude', name: 'Home', accounts: ['ola@example.com'], reserve: 'ewa@example.com' }],
  },
  shortcuts: { 'quick.ask': 'Ctrl+Shift+J', 'terminals.search': 'Ctrl+Shift+F9', 'cell.spotlight': null },
  agentBrowser: false,
  browserSearch: 'bing',
  copyOnSelect: false,
  usagePlans: { 'acct-0123456789abcdef': { planId: 'max-5x', monthlyUsd: 100, currency: 'USD' } },
  voice: { hearModel: 'quick' },
  railPins: { agent: { agentFiles: true } },
  routinesEnabled: true,
  agentModeNoticeSeen: true,
  agentModeIntroDismissed: true,
};
const AGENT_MODE = { agents: { [AGENT]: { accountGroup: 'g-home', hidesResults: true, onLimit: 'resume' } }, caps: { perRequest: 7 } };
const DESK = { dock: { autoHide: true, hiddenUntil: 4102444800000, edge: 'left', pins: [AGENT] }, island: { screens: 'main', hiddenUntil: 4102444800000 }, keepAwake: 'never' };

const definition = (name, unimux = {}) => ({
  name, description: `Checks ${name}.`, tools: null, model: null, color: null, instructions: `You are ${name}.`, extra: {},
  unimux: { provider: 'claude', permission: 'ask', skills: [], mcpServers: [], starters: [], subagents: [], extra: {}, ...unimux },
});
const flow = (name, steps, more) => ({ id: '', name, projectId: PROJECT, version: 0, trigger: 'manual', inputs: [], updatedAt: 0, steps, ...more });
const prompt = (id, agentRef, text) => ({ kind: 'prompt', id, title: '', target: { kind: 'agent', agentRef }, template: text, outputs: '' });
const routine = (name, target, schedule, more) => ({
  id: '', name, enabled: true, target: { projectId: PROJECT, ...target }, prompt: `The work of ${name}.`, schedule, timezone: 'local', missedPolicy: 'runOnce', limitPolicy: 'skip', quiet: false, maxRunsPerDay: 5, createdAt: 1, updatedAt: 1, ...more,
});

/** The fields of a chat that have to come back, and what was said in it. */
const CHATS = (fields) => `window.mc.chat.list({ includeArchived: true }).then(async (all) => {
  const chats = {};
  for (const chat of all) {
    const events = (await window.mc.chat.read(chat.id)).page.events.map((e) => e.event);
    const said = events.flatMap((e) => (e.type === 'userMessage' ? e.text : e.type === 'itemCompleted' ? e.item.text ?? [] : []));
    chats[chat.title] = { said, ...Object.fromEntries(${js(fields)}.filter((key) => chat[key] !== undefined).map((key) => [key, chat[key]])) };
  }
  return JSON.stringify(Object.fromEntries(Object.entries(chats).sort(([a], [b]) => (a < b ? -1 : 1))));
})`;
const OLD_FIELDS = ['id', 'agentRef', 'projectId', 'title', 'archived', 'provider', 'effort', 'permission', 'userWrote', 'automation'];
/** The place of the first unread answer, whether the last work was stopped and the wait for a free session go with 1.3.0. */
const NEW_FIELDS = ['isMain', 'accountGroup', 'adopted'];
/** Of every store, as [name, expression of a text]. */
const STORES = [
  ['the chats', CHATS(OLD_FIELDS)],
  ['the agents', `window.mc.catalog.list(${js(PROJECT)}).then((all) => all.filter((a) => a.scope === 'unimux').map((a) => a.agentRef + ' ' + a.hash).sort().join())`],
  ['the flows', 'window.mc.workflows.list().then((all) => JSON.stringify(all.map((w) => [w.id, w.name, w.version, w.steps, w.trigger])))'],
  ['the runs of the flows', 'window.mc.workflows.runs().then((all) => JSON.stringify(all.map((r) => [r.runId, r.status, r.steps])))'],
  ['the automations', 'window.mc.routines.list().then((all) => JSON.stringify(all.map((r) => [r.id, r.name, r.enabled, r.target, r.prompt, r.schedule])))'],
];
const NEW_STORES = [
  ['what is new of the chats', CHATS(NEW_FIELDS)],
  ['the marks', `window.mc.chat.list().then(async (all) => JSON.stringify(await Promise.all(all.sort((a, b) => (a.id < b.id ? -1 : 1)).map((t) => window.mc.chat.marks(t.id)))))`],
  ['the folders of files', `Promise.all([window.mc.agentFiles.folders(true), window.mc.agentFiles.list({ all: true })]).then(([f, l]) => JSON.stringify([f.folders, l.files.map((one) => [one.id, one.folderId ?? null]).sort()]))`],
  ['the places on the canvas', 'window.mc.workflows.list().then((all) => JSON.stringify(all.map((w) => [w.id, w.layout ?? null])))'],
  ['what is new of the automations', 'window.mc.routines.list().then((all) => JSON.stringify(all.map((r) => [r.id, r.model ?? null, r.oneThread ?? null, r.failures ?? null])))'],
  ['the runs of the automations', 'window.mc.routines.list().then(async (all) => JSON.stringify((await Promise.all(all.map((r) => window.mc.routines.history(r.id)))).flat().map((r) => [r.id, r.status, r.workflowRunId ?? null])))'],
  ['the desktop', 'window.mc.behaviour.get().then((b) => JSON.stringify(b))'],
];

/** A folder that this version and 1.3.0 open in turn. */
class Folder extends DowngradeCheck {
  oldHasChats = true;
  project = join(this.root, 'project');
  other = join(this.root, 'other');
  home = join(this.root, 'home');
  said = join(this.root, 'said.jsonl');
  mode = null;

  constructor(name, old) { super(old, [...STORES, ...NEW_STORES]); this.name = `${name}, `; }

  /** With stand-ins for the CLIs on the PATH (`startChatApp`): an agent needs one that is there. */
  env() {
    const { PATH, ...env } = super.env();
    return env;
  }

  seed(settings = {}) {
    for (const dir of [this.project, this.other]) mkdirSync(dir, { recursive: true });
    seedState(this.dataDir, { projectPath: this.project, settings });
    seedTrust(this.dataDir, this.project, this.other);
    seedClaudeLogin(this.home);
  }

  /** `env`: also UNIMUX_FAKE_SCENARIO_FILE, what the fake Claude answers to a message without a `/scenario`. */
  async start(binary, env = {}) {
    this.asked = join(this.root, `asked-${Date.now()}.jsonl`);
    writeFileSync(this.asked, '');
    const seed = { scratch: this.root, dataDir: this.dataDir, projectId: PROJECT };
    const { page, ui, chat } = await startChatApp(seed, { binary, env: { ...this.env(), UNIMUX_FAKE_LOG: this.asked, UNIMUX_FAKE_SCENARIO_FILE: this.answers(1000), ...env }, onChild: (child) => { this.child = child; } });
    Object.assign(this, { page, ui, chat });
    const isOld = await page.evaluate('window.mc.agentFiles === undefined');
    if (isOld !== (binary !== undefined)) throw new Error(isOld ? 'the app to check has no page of files: it is older than 1.3.1' : '--old is not 1.3.0: it has the page of files');
  }

  /** An answer of 60 words at `rate` words a second. */
  answers(rate) {
    const file = join(this.root, `answer-${rate}.jsonl`);
    writeFileSync(file, `${js({ phase: 'turn', n: '*', steps: [{ rate }, { text: 'one more word '.repeat(20) }] })}\n`);
    return file;
  }

  /** What the fake Claude was asked since the start of the app. */
  heard() {
    return readText(this.asked).split('\n').filter(Boolean).map((line) => JSON.parse(line).in).filter((message) => message?.type === 'user')
      .map(({ message }) => (typeof message.content === 'string' ? message.content : message.content.map((part) => part.text ?? '').join(' ')));
  }

  async ok(label, expression) {
    const answer = await this.page.evaluate(expression);
    if (answer?.ok !== true) throw new Error(`${label}: ${js(answer)}`);
    return answer;
  }
  agent(name, unimux) { return this.ok(name, `window.mc.catalog.save(${js(`unimux:${name}`)}, ${js(definition(name, unimux))}, null)`); }
  async flow(...args) { return (await this.ok('a flow', `window.mc.workflows.save(${js(flow(...args))})`)).workflow; }
  async routine(...args) { return (await this.ok('an automation', `window.mc.routines.save(${js(routine(...args))})`)).routine; }
  async run(id) { return (await this.ok('a run', `window.mc.workflows.run(${js(id)}, {})`)).runId; }
  runIs(runId, status) { return waitFor(this.page, `window.mc.workflows.runs().then((all) => all.some((r) => r.runId === ${js(runId)} && r.status === ${js(status)}))`, 30000, `a run that is ${status}`); }

  /** A chat named `title` with one finished turn. */
  async talk(title, more = {}, text = QUICK(title), attachments = []) {
    const { thread: { id } } = await this.chat.call('start', { projectId: PROJECT, agentRef: 'builtin:claude', permission: 'ask', title, ...more });
    await this.chat.call('send', id, { text, attachments }, 'queue');
    await this.turns(id, 1);
    return id;
  }
  turns(id, count) { return waitFor(this.page, `window.mc.chat.read(${js(id)}).then((r) => r.ok && r.page.events.filter((e) => e.event.type === 'turnEnded').length >= ${count})`, 30000, 'the end of a turn'); }
  row(id) { return this.page.evaluate(`window.mc.chat.list({ includeArchived: true }).then((all) => all.find((t) => t.id === ${js(id)}) ?? null)`); }
  async settings(next) { await editState(this.page, `{ ...base, settings: { ...base.settings, ...${js(next)}, agentMode: { ...base.settings.agentMode, ...${js(next.agentMode ?? {})} } } }`); }

  /** Ends A: what is there is what has to be there later. */
  async keep() {
    this.held = await this.stores();
    await this.quit('A');
    ({ newer: this.copy, ...this.state } = this.saved()); // the app has the copy in the file only (`unimux-state/src/older.rs`)
  }

  same(phase, held, names = Object.keys(this.held)) {
    for (const name of names) this.expect(phase, held[name] === this.held[name], `${name}: ${held[name]}\n       before: ${this.held[name]}`);
  }
  sameState(phase, state, allowed = []) {
    const lost = [...missingAfter(inventory(this.state), inventory(state), { snippetIdsMayChange: true }), ...changedAfter(this.state, state)].filter((entry) => !allowed.includes(entry));
    this.expect(phase, lost.length === 0, `state.json, missing or different: ${some(lost)}`);
    for (const key of lost.filter((entry) => entry.startsWith('settings: ')).map((entry) => entry.slice('settings: '.length))) console.log(`       ${key}: ${js(state.settings[key])}\n       before: ${js(this.state.settings[key])}`);
  }

  /** Every project and grid is on the screen, the agent, and what was said in its chat. */
  async shown(phase, chatId) {
    const state = await this.page.evaluate(SNAPSHOT);
    const see = (names, what) => waitFor(this.page, `${js(names)}.every((name) => document.body.innerText.toLowerCase().includes(name.toLowerCase()))`, 15000, what).catch((e) => this.fail(phase, e.message));
    const mode = (next) => this.page.evaluate(`(window.__mc.useStore.getState().update((s) => ({ ...s, settings: { ...s.settings, appMode: ${js(next)} } })), true)`);
    await mode('cli');
    await see([...state.projects.map((p) => p.name), ...state.projects.find((p) => p.id === state.activeProjectId).tabs.map((t) => t.name)], 'the projects and the grids');
    await mode('agent');
    const { agentRef } = await this.row(chatId);
    const name = agentRef.startsWith('builtin:') ? 'Claude' : agentRef.split(':').at(-1);
    await see([name], 'the agent');
    await this.page.evaluate(`[...document.querySelectorAll('[data-testid="agent-main"] *')].filter((el) => el.childElementCount === 0 && el.textContent.trim() === ${js(name)}).at(0)?.closest('button, [role], li')?.click()`);
    await see(['Here is a short answer.'], 'the answer in the chat');
    await mode(state.settings.appMode);
  }

  /** 1.3.0 answers in a chat and saves an edit. */
  async used(phase, chatId) {
    const turns = await this.page.evaluate(`window.mc.chat.read(${js(chatId)}).then((r) => r.page.events.filter((e) => e.event.type === 'turnEnded').length)`);
    await this.chat.call('send', chatId, { text: QUICK('from the other version'), attachments: [] }, 'queue');
    await this.turns(chatId, turns + 1);
    await editState(this.page, `{ ...base, notes: [...(base.notes ?? []), ${js({ id: 'qa-note', name: 'Made in between', text: 'edit', updatedAt: Date.now() })}] }`);
  }
  edited(phase, state) { this.expect(phase, state.notes?.some((n) => n.id === 'qa-note'), 'the edit is not there'); }
}

class Everything extends Folder {
  constructor(old) { super('everything', old); }

  seedAccounts() {
    const who = (name) => ({ email: `${name}@example.com`, org: 'Studio', accountUuid: `fake-uuid-${name}`, organizationUuid: 'fake-org' });
    const login = (name) => ({ claudeAiOauth: { accessToken: `fake-access-${name}`, refreshToken: `fake-refresh-${name}`, expiresAt: Date.now() + DAY, scopes: ['user:inference'], subscriptionType: 'max' } });
    const profile = (name) => ({ oauthAccount: { emailAddress: `${name}@example.com`, organizationName: 'Studio', accountUuid: `fake-uuid-${name}`, organizationUuid: 'fake-org' }, projects: {} });
    const id = (name) => `${String(ACCOUNTS.indexOf(name) + 1).repeat(8)}-1111-4111-8111-111111111111`;
    writeFileSync(join(this.home, '.claude', '.credentials.json'), js(login('ala')));
    writeFileSync(join(this.home, '.claude.json'), js(profile('ala')));
    for (const name of ACCOUNTS) {
      const dir = join(this.dataDir, 'accounts', 'claude', id(name));
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, '.credentials.json'), js(login(name)));
      writeFileSync(join(dir, '.claude.json'), js(profile(name)));
    }
    writeFileSync(join(this.dataDir, 'accounts', 'accounts.json'), js({
      version: 2, live: { ...who('ala'), recordId: id('ala') },
      claude: ACCOUNTS.map((name, i) => ({ id: id(name), addedAt: i + 1, ...who(name), ...(name === 'ala' ? { custody: 'live', family: 'live' } : { custody: 'app', family: 'own' }) })),
    }));
  }
  signedIn() { return JSON.parse(readText(join(this.home, '.claude.json'))).oauthAccount.emailAddress; }

  async phaseA() {
    this.seed();
    this.seedAccounts();
    await this.start();
    const { page } = this;
    await editState(page, `{ ...base, projects: [...base.projects.map((p) => ({ ...p, tabs: [...p.tabs, ${js({ id: 'qa-tab', name: 'Bound', layout, cells: [{ id: 'qa-cell', name: 'QA', profileId: 'shell', note: 'What it is for', accountGroup: 'g-home' }] })}] })),
      ${js({ id: 'other', name: 'Other project', path: this.other, color: '#22c55e', archive: [], activeTabId: 'o', tabs: [{ id: 'o', name: 'Second grid', layout, cells: [{ id: 'o-cell', name: 'Shell', profileId: 'shell' }] }] })}] }`);
    await this.settings({ ...SETTINGS, webhookPort: await freePort(), agentMode: AGENT_MODE });
    await this.agent('qa-agent', { effort: 'high', project: PROJECT });

    // The main chat is older than the thread: whoever has to choose anew takes the other one.
    this.main = await this.talk('The main chat', { agentRef: AGENT, place: 'main' });
    writeFileSync(join(this.project, 'plan.txt'), 'plan');
    const file = join(this.project, 'plan.txt');
    const { media } = await this.chat.call('media.addPath', { thread: this.main }, file);
    await this.chat.call('send', this.main, { text: QUICK('with a file'), attachments: [{ kind: 'path', path: file, mime: null, media }] }, 'queue');
    await this.turns(this.main, 2);
    this.thread = await this.talk('A thread of it', { agentRef: AGENT, place: 'thread' });
    const items = await page.evaluate(`window.mc.chat.read(${js(this.main)}).then((r) => r.page.events.flatMap((e) => (e.event.type === 'itemCompleted' ? e.event.item.id : [])))`);
    await this.chat.call('setMark', this.main, items[0], { pinned: true, reaction: 'heart' });
    await this.chat.call('markUnread', this.thread);
    await this.chat.call('setAccountGroup', this.thread, 'g-home');
    const { folder } = await this.ok('a folder', `window.mc.agentFiles.saveFolder({ name: 'Plans' })`);
    const { folder: inner } = await this.ok('a folder in it', `window.mc.agentFiles.saveFolder(${js({ name: 'Old ones', parentId: folder.id })})`);
    const { files } = await page.evaluate('window.mc.agentFiles.list({ all: true })');
    await this.ok('the move of a file', `window.mc.agentFiles.move(${js(files.map((one) => one.id))}, ${js(inner.id)})`);

    // A run that failed and was taken up again; one that waits for a yes; a flow with a time and one with a webhook.
    const again = await this.flow('Taken up again', [prompt('look', 'user:gone', 'Look.')], { layout: { look: { x: 40, y: 260 }, trigger: { x: 40, y: 20 } } });
    const failed = await this.run(again.id);
    await this.runIs(failed, 'failed');
    await this.ok('the repaired flow', `window.mc.workflows.save(${js({ ...again, steps: [prompt('look', 'builtin:claude', 'Look.')] })})`);
    await this.ok('the run again', `window.mc.workflows.retry(${js(failed)})`);
    await this.runIs(failed, 'completed');
    const waits = await this.flow('Waits for a yes', [{ kind: 'approval', id: 'yes', title: '', text: 'Go on?' }, prompt('go', 'builtin:claude', 'After the yes.')]);
    this.approval = await this.run(waits.id);
    await this.runIs(this.approval, 'waitingApproval');
    const target = { kind: 'workflow', workflowId: again.id };
    await this.routine('By its time', target, { kind: 'daily', time: '03:33' });
    await this.routine('Once', target, { kind: 'once', at: Date.now() + DAY });
    await this.routine('By its webhook', target, { kind: 'webhook' });
    await this.routine('With a model', { kind: 'agent', agentRef: AGENT }, { kind: 'daily', time: '04:44' }, { model: { provider: 'claude', model: 'opus', effort: 'high' }, oneThread: true });
    await page.evaluate(`window.mc.behaviour.set(${js(DESK)})`);

    const [main, thread] = [await this.row(this.main), await this.row(this.thread)];
    this.expect('A', main.isMain === true && !thread.isMain && thread.accountGroup === 'g-home' && thread.unread > 0, `the chats are not as meant: ${js([main, thread])}`);
    this.expect('A', files.length > 0, 'there is no file');
    await this.keep();
    const { settings } = this.state;
    this.expect('A', js(settings.accountSwitch) === js({ ...settings.accountSwitch, ...SETTINGS.accountSwitch }) && js(settings.shortcuts['quick.ask']) === js(SETTINGS.shortcuts['quick.ask']) && settings.agentMode.agents?.[AGENT]?.accountGroup === 'g-home', `not saved as given: ${js(settings)}`);
  }

  async phaseB() {
    // Two days later: what 1.3.0 would run by its time is due.
    await this.start(this.old, { MC_CLOCK_OFFSET_MS: String(2 * DAY) });
    await this.shown('B', this.main);
    await sleep(10000);
    this.expect('B', this.heard().length === 0, `1.3.0 ran by itself: ${js(this.heard())}`);
    const held = await this.page.evaluate(`Promise.all(${js(STORES)}.map(([, expression]) => eval(expression)))`);
    const now = Object.fromEntries(STORES.map(([name], i) => [name, held[i]]));
    this.same('B', now, ['the chats', 'the agents']);
    for (const name of ['the flows', 'the runs of the flows', 'the automations']) this.expect('B', now[name].length > 2, `${name} are not there: ${now[name]}`);
    await this.used('B', this.thread);
    this.expect('B', this.heard().length === 1, `1.3.0 asked more than the one message: ${js(this.heard())}`);
    this.expect('B', this.signedIn() === 'ala@example.com', `1.3.0 changed the account to ${this.signedIn()}`);
    await this.shot('131-downgrade-b.png');
    await this.quit('B');
    this.edited('B', this.saved());
  }

  async phaseC() {
    await this.start();
    await this.shown('C', this.main);
    const said = 'from the other version';
    const held = await this.stores();
    const chats = JSON.parse(held['the chats']);
    const talked = chats['A thread of it'];
    this.expect('C', talked.said.some((text) => text.includes(said)), 'the message sent in 1.3.0 is not there');
    // The rest of the chats as before it.
    for (const name of ['the chats', 'what is new of the chats']) {
      const now = JSON.parse(held[name]);
      now['A thread of it'].said = JSON.parse(this.held[name])['A thread of it'].said;
      held[name] = js(now);
    }
    this.same('C', held);
    this.sameState('C', await this.page.evaluate(SNAPSHOT));
    this.expect('C', this.heard().length === 0, `it ran by itself: ${js(this.heard())}`);
    await this.shot('131-downgrade-c.png');
    await this.quit('C');
    this.edited('C', this.saved());
    this.expect('C', js(this.saved().newer) === js(this.copy), `the copy for older versions: ${js(this.saved().newer)}\n       before: ${js(this.copy)}`);
  }
}

class ByItself extends Folder {
  constructor(old) { super('by itself', old); }
  /** Work of minutes, so that it is under way as the app quits. */
  slow() { return { UNIMUX_FAKE_SCENARIO_FILE: this.answers(0.2) }; }

  async phaseA() {
    this.seed();
    await this.start(undefined, this.slow());
    const { page } = this;
    // Nobody answers whether to quit while agents work.
    await this.settings({ ...SETTINGS, accountSwitch: undefined, confirmCloseWorking: false, agentMode: { ...AGENT_MODE, maxLiveSessions: 3 } });
    for (const name of ['qa-agent', 'qa-gone']) await this.agent(name, { effort: 'high' });
    this.plain = await this.talk('A plain chat');
    this.doomed = await this.talk('A chat that goes', { agentRef: GONE });

    const cron = { kind: 'once', at: Date.now() + DAY };
    await this.routine('With a model', { kind: 'agent', agentRef: AGENT }, { kind: 'daily', time: '04:44' }, { model: { provider: 'claude', model: 'opus', effort: 'high' }, oneThread: true, missedPolicy: 'skip' });
    await this.routine('Turned off', { kind: 'agent', agentRef: AGENT }, cron, { enabled: false });
    this.last = await this.routine('Of the agent that goes', { kind: 'agent', agentRef: GONE }, cron);
    const { facts } = await this.chat.call('removalFacts', { agentRef: GONE });

    // One step of two is tried, a turn is stopped with a message behind it, and a chat waits for a free session.
    const two = await this.flow('Two steps', [prompt('one', 'builtin:claude', 'The step that is tried.'), prompt('two', 'builtin:claude', 'The step nobody asked for.')]);
    this.tried = (await this.ok('the try', `window.mc.workflows.runStep(${js(two.id)}, 'one', {})`)).runId;
    await waitFor(page, `window.mc.workflows.runs().then((all) => all.some((r) => r.status === 'waitingTurn' && r.onlyStep === 'one'))`, 30000, 'the step under way');
    const { thread: { id: stopped } } = await this.chat.call('start', { projectId: PROJECT, agentRef: 'builtin:claude', permission: 'ask', title: 'Stopped' });
    await this.chat.call('send', stopped, { text: 'work for minutes', attachments: [] }, 'queue');
    await waitFor(page, `window.mc.chat.list().then((all) => all.find((t) => t.id === ${js(stopped)})?.status === 'working')`, 30000, 'the work to stop');
    await this.chat.call('send', stopped, { text: 'behind the stop', attachments: [] }, 'queue');
    await this.chat.call('interrupt', stopped);
    this.stopped = stopped;
    await waitFor(page, `window.mc.chat.list().then((all) => all.find((t) => t.id === ${js(stopped)})?.status === 'idle')`, 30000, 'the stop');
    for (const title of ['Asks 1', 'Asks 2']) {
      const { thread: { id } } = await this.chat.call('start', { projectId: PROJECT, agentRef: 'builtin:claude', permission: 'ask', title, initialMessage: { text: ASKS(title), attachments: [] } });
      await waitFor(page, `window.mc.chat.list().then((all) => all.find((t) => t.id === ${js(id)})?.status === 'waitingApproval' || all.find((t) => t.id === ${js(id)})?.asks !== undefined)`, 30000, 'a chat that asks');
    }
    const { thread } = await this.chat.call('start', { projectId: PROJECT, agentRef: AGENT, permission: 'ask', title: 'Waits for a place', accountGroup: 'g-home', whenFull: 'wait', initialMessage: { text: QUICK('the first message'), attachments: [] } });
    this.waiting = thread.id;
    this.expect('A', (await this.row(thread.id)).waitsForPlace === true, `the chat does not wait: ${js(await this.row(thread.id))}`);
    await this.keep();

    // The app was cut off after the file of the agent went: what is left of a removal then.
    const { path, hash } = { path: facts.file, hash: 'gone' };
    rmSync(path);
    const chat = { id: this.doomed, projectId: PROJECT, isArchived: false, isWorking: false, isAsking: false, queued: 0, logBytes: 0, files: 0, fileBytes: 0 };
    mkdirSync(join(this.dataDir, 'chat', 'removals'), { recursive: true });
    writeFileSync(join(this.dataDir, 'chat', 'removals', 'qa.json'), js({ version: 1, stage: 'agreed', keepChats: false, plan: { target: { agentRef: GONE }, file: { path, hash }, chats: { chats: [chat] }, rest: { routines: [{ id: this.last.id, name: this.last.name }] } } }));
  }

  async phaseB() {
    await this.start(this.old, { ...this.slow(), MC_CLOCK_OFFSET_MS: String(2 * DAY) });
    await this.shown('B', this.plain);
    await sleep(20000);
    this.expect('B', this.heard().length === 0, `1.3.0 ran by itself: ${js(this.heard())}`);
    await this.used('B', this.plain);
    await this.quit('B');
  }

  async phaseC() {
    await this.start(undefined, this.slow());
    await waitFor(this.page, `window.mc.chat.list({ includeArchived: true }).then((all) => all.every((t) => t.id !== ${js(this.doomed)}))`, 20000, 'the end of the removal').catch((e) => this.fail('C', e.message));
    this.expect('C', !existsSync(join(this.dataDir, 'chat', 'removals', 'qa.json')), 'the removal is still open');
    await this.shown('C', this.plain);
    await sleep(3000);
    const [held, was] = [await this.stores(), this.held];
    const without = (text, name) => js(Object.fromEntries(Object.entries(JSON.parse(text)).filter(([title]) => title !== name)));
    for (const name of ['the automations', 'what is new of the automations']) this.expect('C', held[name] === js(JSON.parse(was[name]).filter(([id]) => id !== this.last.id)), `${name}: ${held[name]}\n       before: ${was[name]}`);
    const waits = await this.row(this.waiting);
    this.expect('C', waits?.accountGroup === 'g-home', `the chat that waited lost its group of accounts: ${js(waits)}`);
    this.expect('C', without(held['the chats'], 'A chat that goes').includes('Waits for a place'), 'the chat that waited is gone');
    const asked = this.heard().join(' ');
    this.expect('C', !asked.includes('behind the stop') && !asked.includes('nobody asked for'), `it ran by itself: ${js(this.heard())}`);
    this.sameState('C', await this.page.evaluate(SNAPSHOT));
    await this.quit('C');
  }
}

class WayUp extends Folder {
  constructor(old) { super('the way up', old); }

  /** 1.3.0 has no `place` and no `marks`: only what it knows. */
  async phaseA() {
    this.what = STORES;
    this.seed();
    await this.start(this.old);
    await editState(this.page, `{ ...base, snippets: [...base.snippets, ${js({ id: 'qa-prompt', name: 'QA prompt', text: 'echo qa', autoSend: false, tags: ['qa'], pinned: true, updatedAt: Date.now() })}],
      projects: [...base.projects, ${js({ id: 'other', name: 'Other project', path: this.other, color: '#22c55e', archive: [], activeTabId: 'o', tabs: [{ id: 'o', name: 'Second grid', layout, cells: [{ id: 'o-cell', name: 'Shell', profileId: 'shell' }] }] })}] }`);
    await this.settings({
      routinesEnabled: true, agentModeNoticeSeen: true, agentModeIntroDismissed: true, shortcuts: { 'library.toggle': 'Ctrl+Shift+X', 'mode.toggle': 'Ctrl+Shift+J' }, usagePlans: SETTINGS.usagePlans, computerControl: false,
      agentMode: { maxLiveSessions: 3, sendKey: 'modEnter', caps: { perProject: 8, maxDepth: 2, perMinute: 6, perDay: 7 }, agents: { [AGENT]: { onLimit: 'resume' } } },
    });
    await this.agent('qa-agent', { effort: 'high' });
    await this.talk('Older', { agentRef: AGENT });
    this.newest = await this.talk('Newer', { agentRef: AGENT });
    this.builtin = await this.talk('Of Claude');
    const put = await this.talk('In the archive');
    await this.chat.call('archive', put, true);
    const steps = await this.flow('Two steps', [prompt('one', 'builtin:claude', 'Look.'), { kind: 'approval', id: 'yes', title: '', text: 'Go on?' }]);
    this.approval = await this.run(steps.id);
    await this.runIs(this.approval, 'waitingApproval');
    await this.routine('Daily', { kind: 'agent', agentRef: AGENT }, { kind: 'daily', time: '03:33' });
    await this.ok('the channel', `window.mc.chat.channels.save(${js({ id: 'qa-channel', name: 'QA channel', projectId: PROJECT, leadAgentRef: 'builtin:claude', memberAgentRefs: [AGENT], maxParallel: 1, maxAutoAssignmentsPerRequest: 2 })})`);
    await this.page.evaluate(`window.mc.behaviour.set(${js({ dock: { on: false, edge: 'left', pins: [AGENT] }, island: { on: false } })})`);
    this.what = [...STORES, ['the channel', 'window.mc.chat.channels.list().then((all) => JSON.stringify(all))'], ['the desktop', 'window.mc.behaviour.get().then((b) => JSON.stringify([b.dock, b.island]))']];
    await this.keep();
  }

  async open(phase) {
    await this.start();
    await this.shown(phase, this.newest);
    this.same(phase, await this.stores());
    this.sameState(phase, await this.page.evaluate(SNAPSHOT));
    const mains = (await this.page.evaluate('window.mc.chat.list({ includeArchived: true })')).filter((t) => t.isMain).map((t) => t.title).sort();
    this.expect(phase, js(mains) === js(['Newer', 'Of Claude']), `the main chats are ${js(mains)}`);
    this.expect(phase, this.heard().length === 0, `it ran by itself: ${js(this.heard())}`);
  }

  async phaseB() {
    await this.open('B');
    await this.shot('131-upgrade.png');
    await this.quit('B');
  }
  async phaseC() {
    await this.open('C');
    await this.quit('C');
  }
}

/** The three folders side by side; answers whether all is well. */
export async function check130(old, { keep, only }) {
  const folders = [Everything, ByItself, WayUp].map((Kind) => new Kind(old)).filter(({ name }) => !only || name.startsWith(only));
  const ended = await Promise.allSettled(folders.map(async (folder) => {
    try {
      for (const phase of ['A', 'B', 'C']) {
        const from = Date.now();
        await folder[`phase${phase}`]();
        console.log(`${folder.problems[phase].length ? 'FAILED' : 'ok    '} ${folder.name}${phase} (${Math.round((Date.now() - from) / 1000)} s)`);
      }
    } catch (error) {
      console.log(`FAIL ${folder.name}${error.stack ?? error}`);
      throw error;
    } finally {
      await folder.end({ keep });
    }
  }));
  const count = folders.flatMap((folder) => Object.values(folder.problems).flat()).length;
  console.log(`downgrade to 1.3.0 and back, and the way up: ${count === 0 && ended.every((one) => one.status === 'fulfilled') ? 'ok' : `FAILED (${count} problems)`}`);
  return count === 0 && ended.every((one) => one.status === 'fulfilled');
}
