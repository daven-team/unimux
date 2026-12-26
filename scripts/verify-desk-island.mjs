// The island in the real app (Windows) with chats of the fake Claude and a cell whose CLI is a stand-in: when it comes, what it
// asks, which answers it takes and where they go, and that an event is told once: there or by a notification. The app runs on a
// Win32 desktop of its own (own-desktop.mjs), so nothing shows up, clicks or takes the keyboard where somebody works.
// The windows themselves: verify-desk-base.mjs.
//
//   npm run build:check
//   node scripts/verify-desk-island.mjs
//   node scripts/verify-desk-island.mjs --numbers    what it costs while an agent works and at rest, and how fast it says something
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { standInClis } from './app-env.mjs';
import { pacedScenario } from './chat-app.mjs';
import { DeskRun, middle, shot, until } from './desk-app.mjs';
import { cost } from './desk-cost.mjs';
import { fakeProvidersDir } from './fake-providers.mjs';
import { mainControl } from './real-app.mjs';
import { sleep, waitFor } from './tauri-app.mjs';
import { tid } from './testids.mjs';

const js = JSON.stringify;
/** A button of the card. */
const answer = (kind) => `${tid('desk-answer')}[data-kind="${kind}"]`;
const PILL = tid('desk-pill');
const ROW = tid('desk-row');
const NO_ACTIVATION = 3;
const AWAY_MS = 130000;
/** Words a second: some two minutes for the scenario `slow-stream`. */
const LONG_RATE = 4;
const problems = [];
const expect = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) problems.push(what); };

const CELL = 'claude-cell';
const COMMAND = 'rm -rf build';
/** A CLI that shows the question of Claude Code and writes down every key it gets. */
const DIALOG = `const fs = require('fs');
process.stdin.setRawMode?.(true);
process.stdin.resume();
process.stdin.on('data', (d) => fs.appendFileSync(process.argv[2], d.toString('hex') + '\\n'));
process.stdout.write('\\x1b[2J\\x1b[H Bash command\\r\\n\\r\\n   ${COMMAND}\\r\\n   Delete the build folder\\r\\n\\r\\n Do you want to proceed?\\r\\n \\u276f 1. Yes\\r\\n   2. Yes, and don\\'t ask again\\r\\n   3. No, and tell Claude what to do differently (esc)\\r\\n');
`;

/** The project gets a grid with a cell of Claude Code; answers with the environment of its CLI. */
function seedCell(run) {
  const file = join(run.seed.dataDir, 'state.json');
  const state = JSON.parse(readFileSync(file, 'utf8'));
  state.profiles.push({ id: 'claude', name: 'Claude Code', cli: 'claude', args: '', color: '#888888' });
  Object.assign(state.projects[0].tabs[0].cells[0], { id: CELL, name: 'Reviewer', profileId: 'claude' });
  writeFileSync(file, js(state));
  run.keys = join(run.root, 'keys.txt');
  const [dialog, cli] = [join(run.root, 'dialog.cjs'), join(run.root, 'claude.cmd')];
  writeFileSync(dialog, DIALOG);
  writeFileSync(cli, `@echo off\r\nif "%~1"=="--version" (echo 2.1.354 ^(Claude Code^)& exit /b 0)\r\n"${process.execPath}" "${dialog}" "${run.keys}"\r\n`);
  return { ...standInClis(run.root), UNIMUX_CLAUDE_PATH: cli };
}

/** The app with a chat, the island of its own page, and the notifications it would have shown. */
class IslandRun extends DeskRun {
  async open() {
    // A message without a scenario of its own gets a long answer.
    const long = pacedScenario(this.root, 'slow-stream', LONG_RATE).file;
    await this.start({ env: { MC_FAKE_PROVIDERS: await fakeProvidersDir(), UNIMUX_FAKE_SCENARIO_FILE: long, ...seedCell(this) } });
    this.main = await mainControl({ evaluate: this.page.evaluate });
    // Away from the place of the island, and behind the program the user works in.
    await this.main.setBounds({ x: 0, y: 240, width: 860, height: 560 });
    await this.desktop.ask('come');
    await this.at({});
    this.thread = (await this.chat('start', { projectId: this.seed.projectId, provider: 'claude', permission: 'ask' })).thread.id;
  }
  /** What is true of the desktop; `idle`: for how long nobody touched the computer. Its windows wait for a pause. */
  at({ idle = 5000 }) { return this.desk({ sky: { top: true, idle } }); }
  async chat(method, ...args) {
    const answer = await this.page.evaluate(`window.mc.chat.${method}(...${js(args)})`);
    if (answer?.ok === false) throw new Error(`chat.${method}: ${js(answer)}`);
    return answer;
  }
  say(text) { return this.chat('send', this.thread, { text, attachments: [] }, 'queue'); }
  play(scenario) { return this.say(`/scenario ${scenario}`); }
  events() { return this.page.evaluate(`window.mc.chat.read(${js(this.thread)}).then(({ page }) => page.events.map((e) => e.event))`); }
  /** The open request of the chat. */
  async request() {
    const events = await until(() => this.events(), (all) => all.findLast((e) => ['approval', 'turnEnded'].includes(e.type))?.type === 'approval');
    return events.findLast((e) => e.type === 'approval').request;
  }
  settle(request, kind) { return this.chat('respond', request.requestId, { optionId: request.options.find((o) => o.kind === kind).id }); }
  turns() { return this.events().then((all) => all.filter((e) => e.type === 'turnEnded').length); }
  async ended(count) { return await until(() => this.turns(), (n) => n >= count, 30000) >= count; }

  async pill() {
    if (this.island && await this.island.evaluate('1').catch(() => 0) !== 1) {
      this.island.close();
      this.island = null;
    }
    this.island ??= await this.pageOf('desk-island.html');
    return this.island;
  }
  /** What the island says, or null while it is not on the screen. */
  async text() {
    if (!(await this.desk({ look: true })).island?.visible) return null;
    const page = await this.pill();
    return page.evaluate(`[document.querySelector(${js(PILL)})?.ariaLabel, document.getElementById('view').innerText].filter(Boolean).join(' | ')`).catch(() => null);
  }
  says(words, timeoutMs = 20000) { return until(() => this.text(), (text) => text?.includes(words) ?? false, timeoutMs); }
  goes(timeoutMs = 20000) { return until(() => this.desk({ look: true }), (l) => !l.island?.visible, timeoutMs).then((l) => !l.island?.visible); }
  async point(on) { await (await this.pill()).evaluate(`document.documentElement.dispatchEvent(new MouseEvent('mouse${on ? 'enter' : 'leave'}'))`); }
  /** The pointer goes, and with it the card of a request that is over. */
  async leave() {
    await this.point(false);
    await until(() => this.text(), (text) => !/approval|question/.test(text ?? ''));
  }
  /** The card, once the pointer rested on the pill and the card could be read. */
  async card(button) {
    await this.point(true);
    const page = await this.pill();
    await waitFor(page, `!!document.querySelector(${js(button)})`, 8000, `the card with ${button}`);
    await sleep(900);
    return page.evaluate(`({ text: document.querySelector(${js(tid('desk-text'))})?.textContent, buttons: [...document.querySelectorAll(${js(tid('desk-answer'))})].map((n) => n.textContent) })`);
  }
  async click(selector, n = 0, button = '') {
    const { island } = await this.desk({ look: true });
    return this.desktop.ask('click', island.window, ...await (await this.pill()).evaluate(middle(selector, n)), button);
  }
  /** The notifications since the last call: `loud` pops up, `quiet` only waits in the centre. */
  async popups() {
    const all = await this.main.toasts();
    const news = all.slice(this.told ?? 0).map(({ quiet }) => (quiet ? 'quiet' : 'loud'));
    this.told = all.length;
    return news;
  }
}

async function firstTime(run) {
  await sleep(6000);
  expect(!(await run.desk({ look: true })).island, 'before an agent has worked there is no island');
  await run.play('slow-stream');
  expect((await run.says('Working', 45000))?.includes('Working'), `an agent works: it comes and says so (${js(await run.text())})`);
  await shot(await run.pill(), 'island-working.png');
  expect((await run.page.evaluate('window.mc.behaviour.get()')).hasWorked === true, 'and will be there from now on');
}

async function ready(run) {
  expect(await run.ended(1), 'the turn ends');
  expect((await run.says('Done'))?.includes('Done'), `it says so (${js(await run.text())})`);
  await shot(await run.pill(), 'island-ready.png');
  expect(js(await run.popups()) === '[]', 'and no notification pops up beside it');
  await sleep(9000);
  await run.desktop.ask('come', 'wide');
  expect(await run.goes(), 'nobody looked: it goes with the free place');
  expect(js(await until(() => run.main.toasts().then((all) => all.map((t) => t.quiet)), (all) => all.length > 0)) === '[true]', 'and waits in the notification centre without popping up');
  await run.popups();
}

async function consent(run) {
  await run.play('approval');
  expect((await run.says('approval'))?.includes('approval'), `a request comes over the window in front (${js(await run.text())})`);
  await shot(await run.pill(), 'island-ask.png');
  const card = await run.card(answer('allow'));
  await shot(await run.pill(), 'island-consent.png');
  expect(card.text === COMMAND && js(card.buttons.toSorted()) === js(['Allow', 'Deny', 'Show']), `the card has the whole command (${js(card)})`);
  expect(await run.click(answer('allow')) === NO_ACTIVATION, 'a click on it does not bring it to the front');
  expect(await run.ended(2), 'the answer gets to the agent');
  const answers = (await run.events()).filter((e) => e.type === 'approvalDone');
  expect(answers.length === 1 && js(answers).includes('allowOnce'), `once, for this one time (${js(answers)})`);
  await run.leave();
  expect(js(await run.popups()) === '[]', 'without a notification');
}

async function question(run) {
  await run.play('question');
  await run.says('question');
  const card = await run.card(answer('choice'));
  await shot(await run.pill(), 'island-question.png');
  expect(js(card.buttons.slice(0, 2)) === js(['PostgreSQLA server database', 'SQLiteOne local file']), `a question has its choices (${js(card)})`);
  await run.click(answer('choice'), 1);
  expect(await run.ended(3) && js(await run.events()).includes('SQLite'), 'the choice gets to the agent');
  await run.leave();
}

async function onlyShow(run) {
  await run.play('plan');
  await run.says('approval');
  const card = await run.card(answer('show'));
  await shot(await run.pill(), 'island-plan.png');
  expect(js(card.buttons) === js(['Show']), `a plan can only be opened (${js(card)})`);
  await run.settle(await run.request(), 'deny');
  await run.ended(4);
  await run.leave();
}

async function answeredElsewhere(run) {
  await run.play('approval');
  await run.says('approval');
  await run.card(answer('allow'));
  await run.settle(await run.request(), 'deny');
  const page = await run.pill();
  const after = await until(() => page.evaluate(`[...document.querySelectorAll(${js(tid('desk-answer'))})].filter((n) => !n.disabled).map((n) => n.textContent)`).catch(() => []), (all) => !all.includes('Allow'), 5000);
  expect(!after.includes('Allow'), `answered in the app while the card is open: nothing is left to allow (${js(await run.text())})`);
  await run.ended(5);
  await run.leave();
}

async function cell(run) {
  const { cell: urls, token } = await run.main.bridge('hooks', { cell: CELL });
  const hook = (event, body) => fetch(urls.headerUrl.replace('/EVENT/', `/${event}/`), { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: js(body) });
  const screen = `(() => { const e = window.__mc.terminals.entries.get(${js(CELL)}); const b = e?.term.buffer.active; return b ? Array.from({ length: e.term.rows }, (_, y) => b.getLine(b.baseY + y)?.translateToString(true) ?? '').join('\\n') : ''; })()`;
  await waitFor(run.page, `${screen}.includes('1. Yes')`, 20000, 'the dialog in the cell');
  await hook('prompt', { prompt: 'x' });
  await sleep(1000);
  await hook('permission', { hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: COMMAND, description: 'Delete the build folder' }, cwd: run.seed.project });
  expect((await run.says('Reviewer'))?.includes('approval'), `a cell of a grid asks there too (${js(await run.text())})`);
  const card = await run.card(answer('allow'));
  expect(card.text === COMMAND, `with its command (${js(card)})`);
  await run.click(answer('allow'));
  const keys = await until(() => (existsSync(run.keys) ? readFileSync(run.keys, 'utf8') : ''), Boolean, 8000);
  await sleep(500);
  expect(readFileSync(run.keys, 'utf8') === keys && /^0d\s*$|^1b5b31333b/.test(keys), `and the answer is typed into its dialog, once (${js(keys)})`);
  await hook('stop', {});
  await run.leave();
  await run.goes(15000);
  await run.popups();
}

async function away(run) {
  await run.at({ idle: AWAY_MS });
  await run.play('approval');
  expect(js(await until(() => run.main.toasts().then((all) => all.slice(run.told).map((t) => t.quiet)), (all) => all.length > 0)) === '[false]', 'nobody is at the computer: the notification pops up');
  await sleep(4000);
  expect((await run.popups()).length === 1, 'once');
  await run.at({});
  await run.settle(await run.request(), 'deny');
  await run.ended(6);
}

async function menu(run) {
  await run.desktop.ask('come');
  await until(() => run.text(), Boolean, 15000);
  await run.click(PILL, 0, 'right');
  const page = await run.pill();
  await waitFor(page, `document.querySelectorAll(${js(ROW)}).length === 4`, 5000, 'the menu');
  await shot(page, 'island-menu.png');
  await run.click(ROW, 1);
  expect(await run.goes(), 'the menu hides it');
  const { island } = await run.page.evaluate('window.mc.behaviour.get()');
  expect(Math.abs(island.hiddenUntil - Date.now() - 3600000) < 60000, `for an hour (${js(island)})`);
  await run.play('approval');
  expect(js(await until(() => run.main.toasts().then((all) => all.slice(run.told).map((t) => t.quiet)), (all) => all.length > 0)) === '[false]', 'then the notifications pop up as ever');
  await run.settle(await run.request(), 'deny');
  await run.ended(7);
  await run.page.evaluate('window.mc.behaviour.set({ island: { hiddenUntil: null } })');
  expect(await until(() => run.text(), Boolean, 20000) !== null, 'and it comes back');
}

/** The window of the island keeps nothing open. */
async function end(run) {
  const isRunning = () => { try { process.kill(run.app, 0); return true; } catch { return false; } };
  await run.main.requestClose().catch(() => undefined);
  expect(await until(isRunning, (is) => !is, 20000) === false, 'the app ends with its main window');
}

const REST = 60000;

/** The budget of the plan: the page and its processes, at work and at rest. */
async function numbers(run) {
  await sleep(8000);
  const without = cost(run.app);
  // The sound of a notification has a process of its own, which is no part of the island.
  const own = (all) => [...all].filter(([pid, row]) => !without.has(pid) && !row.what.includes('audio')).map(([, row]) => row);
  const sum = (rows, key) => rows.reduce((total, row) => total + row[key], 0);
  const quiet = async (name, most) => {
    await sleep(8000);
    const page = await run.pill();
    const moves = () => page.evaluate('document.getAnimations().length');
    console.log(`     ${js(await run.text())}`);
    await run.desk({ take: true });
    const [from, at] = [cost(run.app), Date.now()];
    await sleep(REST);
    const to = cost(run.app);
    const share = (sum(own(to), 'time') - sum(own(from), 'time')) / (Date.now() - at) * 100;
    const { orders, words } = await run.desk({ take: true });
    expect(share <= most, `${name}: ${share.toFixed(3)} percent of a core (at most ${most})`);
    expect(await moves() === 0 && orders.length === 0 && words.length === 0, `${name}: nothing moves and nobody says anything in a minute (${js(orders)}, ${js(words)})`);
    expect(sum(own(to), 'memory') <= 25, `${name}: ${sum(own(to), 'memory').toFixed(1)} MiB of 25 (${[...to].filter(([pid]) => !without.has(pid)).map(([pid, row]) => `${row.what} ${row.memory.toFixed(1)} MiB ${Math.round(row.time - (from.get(pid)?.time ?? 0))} ms`).join(', ')})`);
  };
  await run.play('approval');
  await run.says('approval', 45000);
  await run.settle(await run.request(), 'allowOnce');
  await run.ended(1);
  await run.says('Done');
  await run.click(PILL);
  await run.leave();
  await run.desktop.ask('come');
  await sleep(12000);
  await quiet('at rest', 0.1);
  await run.say('Write the report.');
  await run.says('Working');
  await quiet('while an agent works', 0.5);
  await run.chat('interrupt', run.thread);
  await run.ended(2);

  const times = [];
  for (let n = 0; n < 5; n++) {
    await run.desktop.ask('come', 'wide');
    await run.goes();
    await run.play('approval');
    let asked;
    const shown = await until(async () => {
      asked ??= (await run.page.evaluate(`window.mc.chat.list().then((all) => all.some((t) => t.status === 'needsYou'))`)) ? Date.now() : undefined;
      return (await run.desk({ look: true })).island?.visible;
    }, Boolean, 10000) ? Date.now() : Infinity;
    times.push(shown - (asked ?? shown));
    await run.settle(await run.request(), 'deny');
    await run.ended(n + 3);
  }
  expect(times.toSorted((a, b) => a - b)[2] <= 600, `a request is on the screen after ${times.join(', ')} ms`);
}

async function main() {
  const run = new IslandRun();
  try {
    await run.open();
    if (process.argv.includes('--numbers')) return await numbers(run);
    for (const step of [firstTime, ready, consent, question, onlyShow, answeredElsewhere, cell, away]) await step(run);
    const front = await run.desktop.ask('front');
    expect(front.hasFocus && front.lost === 0, `the program in front kept the keyboard all the time (${js(front)})`);
    await menu(run);
    const log = readFileSync(join(run.root, 'data', 'crash.log'), 'utf8').split('\n').filter((line) => /^\S+ (error|fatal) /.test(line));
    expect(log.length === 0, `no error in crash.log (${log.slice(0, 3).join(' | ')})`);
    await end(run);
  } finally {
    run.island?.close();
    await run.clean();
  }
}

await main();
console.log(problems.length ? `${problems.length} problems` : 'the island: ok');
process.exit(problems.length ? 1 : 0);
