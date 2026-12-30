// The island in the real app (Windows) with chats of the fake Claude and a cell whose CLI is a stand-in: when it comes, what it
// asks, which answers it takes and where they go, that an event is told once, there or by a notification, and what two displays
// (made up of the halves of the one that is there) show while unimux or a film has one of them. The app runs on a
// Win32 desktop of its own (own-desktop.mjs), so nothing shows up, clicks or takes the keyboard where somebody works.
// The windows themselves: verify-desk-base.mjs.
//
//   npm run build:check
//   node scripts/verify-desk-island.mjs
//   node scripts/verify-desk-island.mjs --displays   only the two displays
//   node scripts/verify-desk-island.mjs --table      only who has the top of a display: every case on two displays of two scales
//   node scripts/verify-desk-island.mjs --menu       only the menu of the pill
//   node scripts/verify-desk-island.mjs --quarter    a quarter of an hour of swapped windows: no island comes or goes by itself
//   node scripts/verify-desk-island.mjs --restless   everything that only passes by, for some minutes: every change has its reason
//   node scripts/verify-desk-island.mjs --numbers    what it costs while an agent works and at rest, with one display and with two,
//                                                    and how fast it says something
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { standInClis } from './app-env.mjs';
import { pacedScenario } from './chat-app.mjs';
import { DeskRun, middle, shot, until } from './desk-app.mjs';
import { cost } from './desk-cost.mjs';
import { fakeProvidersDir } from './fake-providers.mjs';
import { bridgeCall, mainControl } from './real-app.mjs';
import { sleep, waitFor } from './tauri-app.mjs';
import { tid } from './testids.mjs';
import views from '../test/fixtures/desk-views.json' with { type: 'json' };

const js = JSON.stringify;
/** A button of the card. */
const answer = (kind) => `${tid('desk-answer')}[data-kind="${kind}"]`;
const PILL = tid('desk-pill');
const ROW = tid('desk-row');
const MORE = tid('desk-more');
/** The texts of the app: the Polish one, then these languages. */
const TEXTS = JSON.parse(readFileSync(join(import.meta.dirname, '../src-tauri/gen/messages.json'), 'utf8'));
const LANGUAGES = ['en', 'de', 'es', 'fr', 'pt'];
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
  at({ idle = 5000, mine = false }) { return this.desk({ sky: { top: true, idle, mine, monitors: this.monitors } }); }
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

  inside(script) { return this.desk({ run: 'island', script }); }
  /** The page of one of the islands, which all have the same address. */
  async pageOfIsland(name) {
    await this.desk({ run: name, script: `void (window.name = ${js(name)})` });
    const list = await (await fetch(`http://127.0.0.1:${this.port}/json/list`)).json();
    for (const { id } of list.filter(({ url }) => url.includes('desk-island.html'))) {
      const page = await this.pageAt(id);
      if (await page.evaluate('window.name').catch(() => '') === name) return page;
      page.close();
    }
    throw new Error(`no page of ${name}`);
  }
  /** That of the main display. */
  async pill() {
    if (this.island && await this.island.evaluate('1').catch(() => 0) !== 1) {
      this.island.close();
      this.island = null;
    }
    this.island ??= await this.pageOfIsland('island');
    return this.island;
  }
  /** What the island says, or null while it is not on the screen. */
  async text() {
    if (!(await this.desk({ look: true })).island?.visible) return null;
    return this.inside(`[document.querySelector(${js(PILL)})?.ariaLabel, document.getElementById('view').innerText].filter(Boolean).join(' | ')`).catch(() => null);
  }
  says(words, timeoutMs = 20000) { return until(() => this.text(), (text) => (words instanceof RegExp ? words.test(text ?? '') : text?.includes(words)) ?? false, timeoutMs); }
  goes(timeoutMs = 20000) { return until(() => this.desk({ look: true }), (l) => !l.island?.visible, timeoutMs).then((l) => !l.island?.visible); }
  /** The pointer comes and moves on it, or goes. */
  async point(on) {
    const events = on ? [['mouseenter', 1], ['mousemove', 2], ['mousemove', 3]] : [['mouseleave', 0]];
    await this.inside(`${js(events)}.forEach(([type, screenX]) => document.documentElement.dispatchEvent(new MouseEvent(type, { screenX })))`);
  }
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
    // Where it stands once it stands still: the island grows under its menu, on a busy computer for longer.
    let at = '';
    for (const end = Date.now() + 3000; Date.now() < end; await sleep(120)) {
      const now = js([(await this.desk({ look: true })).island?.rect, await (await this.pill()).evaluate(middle(selector, n))]);
      if (now === at) break;
      at = now;
    }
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

/** What the app wrote about the windows that came and went. */
function reasons(run) {
  const file = join(run.root, 'data', 'crash.log');
  return existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter((line) => / info desk-(island|dock)/.test(line)) : [];
}

/** An agent works, whatever its sign says. */
const WORKS = /Working|Thinking|Reading|Changing|Editing|Running|Searching/;

async function firstTime(run) {
  await sleep(6000);
  expect(!(await run.desk({ look: true })).island, 'before an agent has worked there is no island');
  await run.play('slow-stream');
  expect(WORKS.test(await run.says(WORKS, 45000)), `an agent works: it comes and says so (${js(await run.text())})`);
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
  await run.desk({ take: true });
  await sleep(3000);
  const { orders } = await run.desk({ take: true });
  const small = await (await run.pill()).evaluate(`[document.querySelector(${js(PILL)}).ariaLabel, document.querySelectorAll('[data-testid="desk-signed"]').length, document.getElementById('view').innerText]`);
  expect(small[0].includes('Done') && small[1] === 1 && small[2] === '', `nobody looked: it stands there small, with its sign (${js(small)})`);
  expect(!orders.some((order) => /hide|leave/.test(order)), `and a large program in front does not send it away (${js(orders)})`);
  await shot(await run.pill(), 'island-small.png');
  expect(js(await run.popups()) === '[]', 'and nothing pops up');
}

async function consent(run) {
  await run.play('approval');
  expect((await run.says('approval'))?.includes('approval'), `a request comes over the window in front (${js(await run.text())})`);
  await shot(await run.pill(), 'island-ask.png');
  const card = await run.card(answer('allow'));
  await shot(await run.pill(), 'island-consent.png');
  expect(card.text === COMMAND && js(card.buttons.toSorted()) === js(['Allow', 'Deny', 'Show']), `the card has the whole command (${js(card)})`);
  const page = await run.pill();
  expect(await run.click(answer('allow')) === NO_ACTIVATION, 'a click on it does not bring it to the front');
  expect(await run.ended(2), 'the answer gets to the agent');
  const answers = (await run.events()).filter((e) => e.type === 'approvalDone');
  expect(answers.length === 1 && js(answers).includes('allowOnce'), `once, for this one time (${js(answers)})`);
  // The pointer is still there.
  const open = await until(() => page.evaluate(`!!document.querySelector(${js(tid('desk-card'))})`).catch(() => false), (is) => !is, 5000);
  expect(!open, 'and the card closes by itself');
  await run.leave();
  const told = await run.popups();
  expect(!told.includes('loud'), `and nothing pops up: only the answer before, which nobody looked at, went into the notification centre (${js(told)})`);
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

/** Its button is hit where a hand would hit it, and is still there afterwards: the menu never slips away from the pointer. */
async function menuOfCard(run) {
  const page = await run.pill();
  const at = await page.evaluate(middle(MORE));
  await run.click(MORE);
  await waitFor(page, `document.querySelectorAll(${js(ROW)}).length === 4`, 5000, 'the menu of the card');
  await sleep(1000);
  await shot(page, 'island-card-menu.png');
  const { island } = await run.desk({ look: true });
  const [x, y] = island.rect;
  expect(js(await page.evaluate(middle(MORE))) === js(at), `the button of the menu stays where it was (${js(at)})`);
  expect(await run.desktop.ask('hit', x + at[0], y + at[1]) === island.window, 'and the pointer on the island');
  expect(await page.evaluate(`document.querySelectorAll(${js(ROW)}).length`) === 4, 'so the menu stays open');
  await run.click(MORE);
  await waitFor(page, `!document.querySelector(${js(ROW)})`, 5000, 'the menu closes');
}

/** Every line that is as long as its language makes it is there to the last letter. */
async function widths(run) {
  const { rest, asks } = views.island;
  const text = (key, n, time = '') => (n < 0 ? key : TEXTS[key][n]).replace('{time}', time);
  const cut = [];
  let v = 1000;
  for (const [n, lang] of [[-1, 'pl'], ...LANGUAGES.map((name, at) => [at, name])]) {
    const late = new Date(2026, 8, 30, 23, 0);
    const time = `${late.toLocaleDateString(lang, { day: 'numeric', month: 'long' })}, ${late.toLocaleTimeString(lang, { hour: '2-digit', minute: '2-digit' })}`;
    const lines = [
      { ...rest, faces: [], title: text('Wyspa jest wyłączona. Włączysz ją w menu Widok.', n) },
      { ...asks, title: 'Recenzent', word: text('Czeka na zgodę', n), more: 12 },
      { ...asks, title: 'Recenzent', word: text('Nie doczekał się zgody', n), state: 'missed' },
      { ...asks, title: 'Recenzent', kind: 'limit', state: 'limit', word: text('Limit do {time}', n, time) },
    ];
    for (const line of lines) {
      const view = { ...line, lang, v: ++v };
      await run.desk({ hold: { dock: null, island: view } });
      const page = await run.pill();
      const drawn = `document.querySelector(${js(PILL)})?.textContent.includes(${js(view.word ?? view.title)})`;
      await waitFor(page, drawn, 8000, `the line "${view.word ?? view.title}"`);
      const wide = await page.evaluate(`[...document.querySelectorAll(${js(`${PILL} span`)})].filter((n) => n.scrollWidth > n.clientWidth && n.clientWidth > 0).map((n) => n.textContent)`);
      const width = await page.evaluate(`Math.ceil(document.querySelector(${js(PILL)}).getBoundingClientRect().width)`);
      if (wide.length || width > 424) cut.push([lang, width, ...wide]);
    }
    await shot(await run.pill(), `island-limit-${lang}.png`);
  }
  expect(cut.length === 0, `nothing is cut off in any language (${js(cut)})`);
  await run.desk({ hold: null });
}

async function onlyShow(run) {
  await run.play('plan');
  await run.says('approval');
  const card = await run.card(answer('show'));
  await shot(await run.pill(), 'island-plan.png');
  expect(js(card.buttons) === js(['Show']), `a plan can only be opened (${js(card)})`);
  await menuOfCard(run);
  await run.settle(await run.request(), 'deny');
  await run.ended(4);
  await run.leave();
}

/** "Show": the island itself grows into the chat, and goes back into the pill. A plan needs the room of the main window. */
async function grows(run) {
  await run.play('approval');
  await run.says('approval');
  await run.card(answer('show'));
  const before = (await run.desk({ look: true })).island;
  const [left, top, width, height] = before.rect;
  const [x, y] = [left + width / 2, top + Math.min(300 * before.scale, height - 40 * before.scale)];
  await run.click(answer('show'));
  const chat = await run.pageOf('desk-chat.html');
  await waitFor(chat, `!!document.querySelector(${js(tid('small-chat-head'))})`, 15000, 'the chat of the island');
  const own = (window) => window !== 0 && window !== before.window;
  await until(() => run.desktop.ask('hit', x, y), own, 5000);
  await sleep(1500);
  const { island } = await run.desk({ look: true });
  expect(island?.visible && js(island.rect.slice(0, 2)) === js([left, top]), `"Show" leaves the island where it is (${js(island?.rect)})`);
  expect(own(await run.desktop.ask('hit', x, y)), 'and the chat lies in it');
  expect(await run.desktop.ask('hit', x, top + 11 * before.scale) === before.window, 'with the island itself around it');
  await shot(await run.pill(), 'island-grown.png');
  await shot(chat, 'island-chat.png');
  // The place belongs to the program behind again, or to the card of the island.
  const inChat = await run.desktop.ask('hit', x, y);
  await chat.evaluate(`document.querySelector(${js(tid('small-chat-close'))}).click()`);
  expect(await until(() => run.desktop.ask('hit', x, y), (window) => window !== inChat, 5000) !== inChat, 'closed, it goes');
  chat.close();
  await run.settle(await run.request(), 'deny');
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

/** Where the CLI of the cell tells what it does. */
async function hooksOf(run) {
  const { cell: urls, token } = await run.main.bridge('hooks', { cell: CELL });
  return { base: urls.headerUrl, headers: { authorization: `Bearer ${token}` } };
}

async function cell(run) {
  const { base, headers } = await hooksOf(run);
  const hook = (event, body) => fetch(base.replace('/EVENT/', `/${event}/`), { method: 'POST', headers, body: js(body) });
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

/** Every answer is looked at, so nothing is left to tell. */
async function looked(run) {
  const calm = await until(async () => {
    await run.point(true);
    await sleep(1000);
    await run.point(false);
    await sleep(1000);
    return run.text();
  }, (text) => text === 'Open unimux', 45000);
  expect(calm === 'Open unimux', `once the answers were seen it is at rest (${js(calm)})`);
}

async function menu(run) {
  await run.desktop.ask('come');
  await until(() => run.text(), Boolean, 15000);
  await looked(run);
  await run.point(true);
  await waitFor(await run.pill(), `!!document.querySelector(${js(`${PILL} + ${MORE}`)})`, 5000, 'the button of the menu beside the pill');
  await shot(await run.pill(), 'island-touched.png');
  await run.point(false);
  await waitFor(await run.pill(), `!document.querySelector(${js(MORE)})`, 5000, 'the pill alone again');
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
  await run.page.evaluate('window.mc.behaviour.set({ island: { hiddenUntil: null } })');
  expect(await until(() => run.text(), Boolean, 20000) !== null, 'and it comes back');
}

/** The window of the island keeps nothing open. */
async function end(run) {
  const isRunning = () => { try { process.kill(run.app, 0); return true; } catch { return false; } };
  // Closing the main window alone would leave it in the background, and a quit of the user asks about the cell that works.
  await bridgeCall(run.page.evaluate, 'quit').catch(() => undefined);
  // An agent that is still at work makes it ask, as it should.
  if (await until(isRunning, (is) => !is, 3000)) await run.page.evaluate(`window.mc.answerQuit('quit')`).catch(() => undefined);
  const isOver = await until(isRunning, (is) => !is, 20000) === false;
  const why = isOver ? '' : js(await bridgeCall(run.page.evaluate, 'lifecycle').catch(String));
  expect(isOver, `the app ends when it is told to (${why})`);
}

/** Two displays, side by side: what one shows does not depend on the other. */
async function displays(run) {
  const [width, height] = await run.desktop.ask('come');
  const half = Math.floor(width / 2);
  const { scale } = (await run.look((l) => l.island?.visible, 45000)).island;
  const place = (n) => [n * half, 0, half, height];
  run.monitors = [0, 1].map((n) => ({ at: place(n), work: [n * half, 0, half, height - 48], scale }));
  const both = [...run.monitors];
  const beside = [half + 40, 200, 500, 300];
  /** Only these are on the screen, after a moment. */
  const shown = (all) => ['island', 'island-1'].filter((name) => all[name]?.visible).join(' ');
  const only = async (names, what) => {
    const seen = shown(await run.look((all) => shown(all) === names, 8000));
    expect(seen === names, `${what} (${seen || 'none'})`);
  };
  const on = (name, script) => run.desk({ run: name, script });
  const label = (name) => on(name, `document.querySelector(${js(PILL)})?.ariaLabel ?? ''`);
  const picture = async (name, file) => {
    const page = await run.pageOfIsland(name);
    await shot(page, file);
    page.close();
  };
  /** The window of unimux fills a display, or stands where it covers no island. */
  const fills = async (n) => {
    await run.main.setBounds(n === null ? { x: 0, y: 240, width: 860, height: 500 } : { x: (n * half) / scale, y: 0, width: half / scale, height: (height - 48) / scale });
    await run.at({ mine: n !== null });
  };

  await run.desktop.ask('come', ...beside);
  await fills(null);
  await run.at({});
  await only('island island-1', 'two displays: an island on both');
  const { island, 'island-1': second } = await run.desk({ look: true });
  const middles = [island, second].map(({ rect }) => rect[0] + rect[2] / 2);
  expect(middles.every((x, n) => Math.abs(x - (n * half + half / 2)) <= 1), `each at the top in the middle of its own (${js(middles)})`);

  await fills(0);
  await only('island-1', 'unimux fills the first one: only the second has its island');
  await picture('island-1', 'displays-second.png');
  await run.popups();
  await run.play('approval');
  const told = await until(() => label('island-1'), (text) => text?.includes('approval'), 20000);
  expect(told?.includes('approval'), `an agent asks while unimux is in front: the second one tells it (${js(told)})`);
  // The answer before it, which nobody looked at, may go quietly into the notification centre.
  const still = [shown(await run.desk({ look: true })), (await run.popups()).filter((how) => how === 'loud')];
  expect(js(still) === '["island-1",[]]', `the first one stays away, and nothing pops up beside it (${js(still)})`);
  await run.settle(await run.request(), 'deny');

  await run.desktop.ask('come', half, 0, half, height - 60);
  await sleep(1000);
  await run.desk({ take: true });
  await sleep(60000);
  const { orders } = await run.desk({ take: true });
  expect(!orders.some((order) => /^(hide|leave|destroy) desk-island-1$/.test(order)), `a program fills the second one for a minute: its island never goes (${js(orders)})`);

  await fills(null);
  await run.desktop.ask('come', ...place(1));
  await only('island', 'a film on the second one: only the first has its island');
  await run.desktop.ask('come', ...beside);
  await only('island island-1', 'after it both are back');

  // The chat of a display that is unplugged goes on in the main one, with what was typed there.
  await run.play('approval');
  await until(() => label('island-1'), (text) => text?.includes('approval'), 20000);
  await on('island-1', `['mouseenter', 'mousemove', 'mousemove'].forEach((type, n) => document.documentElement.dispatchEvent(new MouseEvent(type, { screenX: n + 1 })))`);
  await until(() => on('island-1', `!!document.querySelector(${js(answer('show'))})`), Boolean, 8000);
  expect(await on('island', `!!document.querySelector(${js(tid('desk-card'))})`) === false, 'a card opens only where the pointer is');
  await picture('island-1', 'displays-card.png');
  await sleep(1200);
  await on('island-1', `document.querySelector(${js(answer('show'))}).click()`);
  const chat = await run.pageOf('desk-chat.html');
  const field = `document.querySelector(${js(tid('chat-composer'))})`;
  await waitFor(chat, `!!${field}`, 15000, 'the chat on the second display');
  await sleep(1000);
  await chat.evaluate(`${field}.focus()`);
  await chat.send('Input.insertText', { text: 'Half a sentence' });
  const chatAt = async () => (await run.desktop.ask('hit', ...(await middleOfChat())));
  const middleOfChat = async () => { const { rect } = (await run.desk({ look: true }))['island-1'] ?? (await run.desk({ look: true })).island; return [Math.round(rect[0] + rect[2] / 2), 300]; };
  const window = await chatAt();
  run.monitors = both.slice(0, 1);
  await run.at({});
  await only('island', 'the second one is unplugged: its island is gone');
  // It could be back in a moment: the chat waits as long as its island.
  const moved = await until(() => run.desktop.ask('hit', Math.round(half / 2), 300), (at) => at === window, 6000);
  expect(moved === window, 'the chat lies in the island of the first one');
  expect(await chat.evaluate(`${field}?.value`) === 'Half a sentence', 'and what was typed there is still in it');
  await chat.evaluate(`document.querySelector(${js(tid('small-chat-close'))}).click()`);
  chat.close();
  await run.settle(await run.request(), 'deny');
  run.monitors = undefined;
  await run.main.setBounds({ x: 0, y: 240, width: 860, height: 560 });
  await run.desktop.ask('come');
  await run.at({});
}

/** Whoever has the top of a display decides alone what its island does: every case on both, awake and asleep. */
async function table(run) {
  const [width, height] = await run.desktop.ask('come', 0, 0, 100, 100);
  const half = Math.floor(width / 2);
  await run.desk({ hold: { island: [views.island.asks, views.island.asks] } });
  const { scale } = (await run.look((l) => l.island?.visible, 45000)).island;
  const scales = [scale, 1.5 * scale];
  run.monitors = scales.map((own, n) => ({ at: [n * half, 0, half, height], work: [n * half, 0, half, height - 48], scale: own }));
  await run.at({});
  await run.look((all) => all['island-1']?.visible, 20000);
  const NAMES = ['island', 'island-1'];
  /** Away, the pill or the line at the edge, as the pointer finds it. */
  const stands = async (n) => {
    const { [NAMES[n]]: island } = await run.desk({ look: true });
    if (!island?.visible) return 'away';
    const at = (y) => run.desktop.ask('hit', Math.round((n + 0.5) * half), Math.round(y * scales[n]));
    const [edge, middleOfPill] = [await at(2), await at(24)];
    if (middleOfPill === island.window) return edge === island.window ? 'both' : 'pill';
    return edge === island.window ? 'line' : 'nowhere';
  };
  const program = (n, x, y, w, h) => () => run.desktop.ask('come', n * half + x, y, w, h);
  const unimux = (n, x, y, w, h) => () => run.main.setBounds({ x: (n * half + x) / scale, y: y / scale, width: w / scale, height: h / scale });
  /** Where neither is in the way of anything. */
  const clear = async (n) => {
    await run.main.setBounds({ x: ((1 - n) * half) / scale, y: 300 / scale, width: 860 / scale, height: 500 / scale });
    await run.desktop.ask('come', n * half + 100, 500, 300, 200);
  };
  const cases = (n) => [
    ['nothing', async () => {}, 'pill', 'pill'],
    ['a small window over its place', program(n, 250, 0, 460, 300), 'pill', 'line'],
    ['a large program', program(n, 0, 0, half, height - 48), 'pill', 'line'],
    ['a film', program(n, 0, 0, half, height), 'away', 'away'],
    ['unimux, maximized', unimux(n, 0, 0, half, height - 48), 'away', 'away'],
    ['unimux in full screen', unimux(n, 0, 0, half, height), 'away', 'away'],
    ['unimux under its place', unimux(n, 40, 0, 860, 500), 'away', 'away'],
  ];
  const wrong = [];
  for (const n of [0, 1]) {
    for (const [what, comes, awake, asleep] of cases(n)) {
      for (const [is, view, wanted] of [['awake', views.island.asks, awake], ['asleep', views.island.rest, asleep]]) {
        // A line at the edge becomes a pill only when something wakes it.
        await clear(n);
        await run.desk({ hold: { island: [views.island.asks, views.island.asks] } });
        await until(async () => `${await stands(n)} ${await stands(1 - n)}`, (now) => now === 'pill pill', 8000);
        await run.desk({ hold: { island: [view, view], ...(is === 'asleep' ? { asleep: true } : {}) } });
        await comes();
        const seen = await until(() => stands(n), (now) => now === wanted, 6000);
        const other = await stands(1 - n);
        if (seen !== wanted || other !== 'pill') wrong.push([scales[n], what, is, seen, other]);
        console.log(`     display ${n + 1} at ${scales[n] * 100} %, ${what}, ${is}: ${seen}, the other one: ${other}`);
      }
    }
  }
  expect(wrong.length === 0, `28 cases on two displays, and the other one never changes (${js(wrong)})`);
  await run.desk({ hold: null });
  run.monitors = undefined;
  await run.main.setBounds({ x: 0, y: 240, width: 860, height: 560 });
  await run.at({});
  await run.look((all) => !all['island-1'] && all.island?.visible);
}

const QUARTER_MS = 15 * 60000;
/** From a window that changed to the order for the island: the look every 2 s, the time until it comes, and a busy computer. */
const ANSWER_MS = 4500;

/** Windows are swapped at random for a quarter of an hour while an agent works, asks and is ready. */
async function quarter(run) {
  const [width, height] = await run.desktop.ask('come');
  const half = Math.floor(width / 2);
  await run.say('Write the report.');
  const { scale } = (await run.look((l) => l.island?.visible, 45000)).island;
  run.monitors = [0, 1].map((n) => ({ at: [n * half, 0, half, height], work: [n * half, 0, half, height - 48], scale }));
  await run.at({});
  await run.look((all) => all['island-1']?.visible, 20000);
  let seed = 7;
  const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  const at = { swap: 0, cross: 0, ask: 30000 };
  let [fills, swaps, crossings, asks, swapped] = [false, 0, 0, 0, 0];
  const changes = [];
  await run.desk({ take: true });
  for (const began = Date.now(); Date.now() - began < QUARTER_MS; await sleep(150)) {
    const now = Date.now() - began;
    if (now >= at.swap) {
      // Half of the visits are short.
      at.swap = now + (random() < 0.5 ? 1000 + random() * 5000 : 10000 + random() * 40000);
      fills = !fills;
      await run.main.setBounds(fills ? { x: 0, y: 0, width: half / scale, height: (height - 48) / scale } : { x: 0, y: 240, width: 860, height: 500 });
      await run.at({ mine: fills });
      [swaps, swapped] = [swaps + 1, now];
    }
    if (now >= at.cross) {
      at.cross = now + 4000 + random() * 20000;
      const place = random() < 0.4 ? [half, 0, half, height - 48] : random() < 0.6 ? [half + 200, 0, 500, 400] : [half + 40, 500, 500, 300];
      await run.desktop.ask('come', ...place);
      crossings++;
    }
    if (now >= at.ask) {
      at.ask = now + 60000 + random() * 60000;
      const status = await run.page.evaluate(`window.mc.chat.list().then((all) => all.find((t) => t.id === ${js(run.thread)})?.status)`);
      if (status === 'needsYou') await run.settle(await run.request(), 'deny');
      else if (status === 'working') await run.chat('interrupt', run.thread);
      else if (asks++ % 2) await run.say('Write the report.');
      else await run.play('approval');
    }
    for (const order of (await run.desk({ take: true })).orders) {
      if (/^(leave|hide|destroy|build) /.test(order)) changes.push({ at: now, order, after: now - swapped });
    }
  }
  const of = (name) => changes.filter(({ order }) => order.endsWith(` ${name}`));
  const leaves = of('desk-island').filter(({ order }) => order.startsWith('leave'));
  const late = leaves.filter(({ after }) => after > ANSWER_MS);
  console.log(`     ${swaps} swaps, ${crossings} windows on the second display, ${asks} turns, ${leaves.length} times away on the first`);
  expect(of('desk-island-1').length === 0, `the second display: its island never goes (${js(of('desk-island-1'))})`);
  expect(late.length === 0 && leaves.length <= Math.ceil(swaps / 2), `the first one: it goes only when unimux comes (${js(late)})`);
}

/** What only passes by: its class, its place on a display (`null`: all of it), for how long at the least and at the most, how. */
const PASSING = {
  'Start or the search': ['Windows.UI.Core.CoreWindow', null, [400, 2500], 'front top'],
  'Alt+Tab': ['XamlExplorerHostIslandWindow', null, [300, 1800], 'front top'],
  'a notification of Windows': ['Windows.UI.Core.CoreWindow', [500, 700, 380, 180], [2500, 3500], 'top'],
  'a menu': ['#32768', [250, 0, 460, 300], [500, 2500], 'top'],
  'a tip': ['tooltips_class32', [400, 4, 180, 24], [500, 2500], 'top'],
  'something that is dragged': ['SysDragImage', [300, 0, 300, 200], [500, 2500], 'top'],
  'a window nobody can see': ['Ghost', null, [1000, 3000], 'alpha=0 front'],
  'a cloaked window': ['Ghost', null, [1000, 3000], 'cloak front'],
  'a tool for pictures of the screen': ['Glass', null, [1000, 2500], 'glass front'],
  'a window for a blink': ['Splash', null, [30, 250], 'front'],
  'the island of another unimux': ['UnimuxDesk', [250, 0, 460, 200], [1500, 3000], 'top tool'],
};
const TIMES = 6;

/** Whatever passes by, no island goes or comes; and what has a reason is in the log with it. */
async function restless(run) {
  const [width, height] = await run.desktop.ask('come');
  const half = Math.floor(width / 2);
  const { headers, base } = await hooksOf(run);
  const hook = (event) => fetch(base.replace('/EVENT/', `/${event}/`), { method: 'POST', headers, body: js(event === 'prompt' ? { prompt: 'x' } : {}) });
  await hook('prompt');
  const { scale } = (await run.look((l) => l.island?.visible, 45000)).island;
  const both = [0, 1].map((n) => ({ name: `made-${n}`, at: [n * half, 0, half, height], work: [n * half, 0, half, height - 48], scale }));
  const set = (monitors, more = {}) => { run.monitors = monitors; return run.desk({ sky: { top: true, idle: 5000, mine: false, monitors, ...more } }); };
  await set(both);
  await run.look((all) => all['island-1']?.visible, 20000);
  // The second display is full of a program, the first one is free.
  await run.desktop.ask('come', half, 0, half, height - 48);
  await sleep(4000);
  let seed = 7;
  const random = (most) => (seed = seed * 16807 % 2147483647) % most;
  const between = ([least, most]) => least + random(most - least + 1);
  const pass = (what, n) => {
    const [name, at, ms, how] = PASSING[what];
    const [x, y, w, h] = at ?? [0, 0, half, height];
    const time = between(ms);
    return run.desktop.ask('pass', name, n * half + x, y, w, h, time, how).then(() => time);
  };
  const [lines, all] = [[], []];
  /** Only what the user would see: the orders say it in every build, the reasons only this one. */
  const seen = async (what, wanted = 0) => {
    await sleep(2600);
    const { orders, changes = [] } = await run.desk({ take: true });
    const gone = orders.filter((order) => /^(leave|destroy|hide|build) desk-island/.test(order));
    const times = gone.filter((order) => order.startsWith('leave')).length || Math.min(gone.length, 1);
    const own = changes.filter(({ from }) => from.startsWith('desk-island'));
    all.push(...changes);
    lines.push([what, times, own.map(({ from, is, why }) => `${from} ${is} ${why}`)]);
    expect(times === wanted && (wanted > 0 || own.length === 0), `${what}: away ${times} times (${js(own.map(({ is, why }) => `${is} ${why}`))})`);
  };
  const began = Date.now();
  await run.desk({ take: true });
  const hold = async (kind, asleep) => {
    await run.desk({ hold: { island: [views.island[kind], views.island[kind]], ...(asleep ? { asleep } : {}) } });
    await sleep(3000);
    await run.desk({ take: true });
  };
  for (const what of Object.keys(PASSING)) {
    for (let n = 0; n < TIMES; n++) await sleep(await pass(what, n % 2) + 150 + random(700));
    await seen(what);
  }

  // One that puts itself above all others: Windows tells nobody.
  const above = () => run.desktop.ask('hit', Math.round(half / 2), Math.round(24 * scale));
  const own = (await run.desk({ look: true })).island.window;
  const other = await run.desktop.ask('pass', 'Topper', 250, 0, 460, 200, 6000, 'top');
  expect(await above() === other, 'a window that stays on top lies over the island');
  const back = await until(above, (window) => window === own, 4000) === own;
  lines.push(['below another window that stays on top', back ? 0 : 1, []]);
  expect(back, 'a moment later the island is on top again');
  await sleep(4000);
  await seen('another window that stays on top');

  for (let n = 0; n < 2 * TIMES; n++) {
    await set(both, { mine: n % 2 === 0 });
    await sleep(100 + random(900));
  }
  await set(both);
  await seen('the keyboard goes to unimux and back');

  for (let n = 0; n < TIMES; n++) {
    await set(both.slice(0, 1));
    await sleep(100 + random(500));
    // Some come back under another name.
    await set(n % 2 ? both : [both[0], { ...both[1], name: 'made-again' }]);
    await sleep(400 + random(1500));
  }
  await set(both);
  await sleep(2600);
  {
    const { orders, changes = [] } = await run.desk({ take: true });
    const built = orders.filter((order) => /^(build|destroy) desk-island/.test(order));
    all.push(...changes);
    lines.push(['displays that go and come', built.length, changes.map(({ from, is, why }) => `${from} ${is} ${why}`)]);
    expect(built.length === 0 && changes.every(({ from }) => from === 'desk-island-1'), `displays that go and come: no island is built again and the first one stays (${js([built, changes])})`);
  }

  for (let n = 0; n < TIMES; n++) {
    await set(both, { locked: true });
    await sleep(50 + random(250));
    await set(both);
    await sleep(300 + random(900));
  }
  await seen('a lock for a blink');

  // The own windows: the card, the menu and the chat.
  const page = await run.pill();
  for (let n = 0; n < 3; n++) {
    await run.point(true);
    await sleep(900);
    await run.point(false);
    await sleep(700);
  }
  await run.click(PILL, 0, 'right');
  await waitFor(page, `document.querySelectorAll(${js(ROW)}).length > 0`, 5000, 'the menu');
  await sleep(2500);
  await run.desktop.ask('come', half, 0, half, height - 48);
  await run.point(false);
  await run.play('approval');
  await run.says('approval');
  await run.card(answer('show'));
  await run.click(answer('show'));
  const chat = await run.pageOf('desk-chat.html');
  await waitFor(chat, `!!document.querySelector(${js(tid('small-chat-close'))})`, 15000, 'the chat');
  await sleep(3000);
  await chat.evaluate(`document.querySelector(${js(tid('small-chat-close'))}).click()`);
  chat.close();
  await run.settle(await run.request(), 'deny');
  await run.leave();
  await seen('its own card, menu and chat');

  // An agent that works and is ready in quick turns: its sign changes, the words come once.
  await run.popups();
  await hook('stop');
  await sleep(10000);
  let [words, was] = [0, false];
  const listen = async (ms) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(80)) {
      const is = (await run.inside(`document.getElementById('view').innerText`).catch(() => '')).includes('Reviewer');
      if (is && !was) words++;
      was = is;
    }
  };
  for (let n = 0; n < TIMES; n++) {
    await hook('prompt');
    await listen(2500);
    await hook('stop');
    await listen(2500);
  }
  lines.push(['words of an agent that works and is ready', words, []]);
  expect(!(await run.popups()).includes('loud'), 'and no notification pops up in its place');
  expect(words <= 1, `works and is ready ${TIMES} times in a row: told in words ${words} times`);
  await hook('prompt');
  await seen('an agent that works and is ready');

  // Asleep nothing that passes by makes a line of the pill.
  await run.desktop.ask('come', half + 100, 500, 300, 200);
  await hold('rest', true);
  const stands = async (n) => {
    const { [n ? 'island-1' : 'island']: island } = await run.desk({ look: true });
    return island?.visible ? island.rect[3] > 10 ? 'pill' : 'line' : 'away';
  };
  const first = [await stands(0), await stands(1)];
  for (const what of Object.keys(PASSING)) for (const n of [0, 1]) await sleep(await pass(what, n) + 300);
  await seen('asleep, all of them');
  const last = [await stands(0), await stands(1)];
  lines.push(['asleep: a line at the edge', last.filter((is) => is === 'line').length, []]);
  expect(js([first, last]) === js([['pill', 'pill'], ['pill', 'pill']]), `asleep the pills stay pills (${js([first, last])})`);

  // And what is a reason: unimux has the display for longer than the island is kept.
  await hold('asks');
  await run.main.setBounds({ x: 0, y: 0, width: half / scale, height: (height - 48) / scale });
  await set(both, { mine: true });
  await sleep(63000);
  await run.main.setBounds({ x: 0, y: 240, width: 860, height: 500 });
  await set(both);
  await run.look((l) => l.island?.visible, 10000);
  const again = await run.pill();
  expect((await again.evaluate(`document.getElementById('view').innerText`)).length > 0, 'built again after a minute it has its words when it comes');
  await seen('unimux for a minute', 1);

  console.log(`     ${Math.round((Date.now() - began) / 1000)} s`);
  for (const [what, times, whys] of lines) console.log(`     ${String(times).padStart(3)}  ${what}${whys.length ? `  ${js(whys)}` : ''}`);
  const written = reasons(run).filter((line) => line.includes(' desk-island'));
  console.log(written.slice(-6).map((line) => `     ${line}`).join('\n'));
  const mine = all.filter(({ from }) => from.startsWith('desk-island')).length;
  expect(mine > 0 && written.length >= mine, `every change is in the log with its reason (${written.length} lines, ${mine} changes)`);
  expect(!written.some((line) => /Splash|Ghost|Glass|program \w+\.exe/.test(line)), 'and no name of a window');
  await run.desk({ hold: null });
  run.monitors = undefined;
  await run.main.setBounds({ x: 0, y: 240, width: 860, height: 560 });
  await run.at({});
}

const REST = 60000;

/** The budget of the plan: the page and its processes, at work and at rest. */
async function numbers(run) {
  await sleep(8000);
  const without = cost(run.app);
  // The sound of a notification has a process of its own, which is no part of the island.
  const own = (all) => [...all].filter(([pid, row]) => !without.has(pid) && !row.what.includes('audio')).map(([, row]) => row);
  const sum = (rows, key) => rows.reduce((total, row) => total + row[key], 0);
  let before;
  const quiet = async (name, most, room = 25) => {
    await sleep(8000);
    const moves = () => run.inside('document.getAnimations().length');
    console.log(`     ${js(await run.text())}`);
    await run.desk({ take: true });
    const [from, at] = [cost(run.app), Date.now()];
    await sleep(REST);
    const to = cost(run.app);
    const share = (sum(own(to), 'time') - sum(own(from), 'time')) / (Date.now() - at) * 100;
    const { orders, words } = await run.desk({ take: true });
    expect(share <= most, `${name}: ${share.toFixed(3)} percent of a core (at most ${most})`);
    expect(await moves() === 0 && orders.length === 0 && words.length === 0, `${name}: nothing moves and nobody says anything in a minute (${js(orders)}, ${js(words)})`);
    const now = { share, memory: sum(own(to), 'memory') };
    if (before) {
      const more = { share: now.share - before.share, memory: now.memory - before.memory };
      expect(more.share <= 0.1 && more.memory <= 25, `one more island: ${more.share.toFixed(3)} percent of a core and ${more.memory.toFixed(1)} MiB (at most 0.1 and 25)`);
    }
    before = now;
    expect(now.memory <= room, `${name}: ${now.memory.toFixed(1)} MiB of ${room} (${[...to].filter(([pid]) => !without.has(pid)).map(([pid, row]) => `${row.what} ${row.memory.toFixed(1)} MiB ${Math.round(row.time - (from.get(pid)?.time ?? 0))} ms`).join(', ')})`);
  };
  await run.play('approval');
  await run.says('approval', 45000);
  await run.settle(await run.request(), 'allowOnce');
  await run.ended(1);
  await run.says('Done');
  await looked(run);
  await sleep(12000);
  await quiet('at rest', 0.1);
  const [width, height] = await run.desktop.ask('come');
  const half = Math.floor(width / 2);
  const { scale } = (await run.desk({ look: true })).island;
  run.monitors = [0, 1].map((n) => ({ at: [n * half, 0, half, height], scale }));
  await run.at({});
  await run.look((all) => all.island?.visible && all['island-1']?.visible, 20000);
  await sleep(12000);
  await quiet('at rest on two displays', 0.2, 50);
  run.monitors = undefined;
  await run.at({});
  await run.look((all) => !all['island-1']);
  before = undefined;
  await run.say('Write the report.');
  await run.says(WORKS);
  await quiet('while an agent works', 0.5);
  await run.chat('interrupt', run.thread);
  await run.ended(2);

  const times = [];
  for (let n = 0; n < 5; n++) {
    await until(() => run.text(), (text) => !text?.includes('approval'));
    await run.play('approval');
    let asked;
    const shown = await until(async () => {
      asked ??= (await run.page.evaluate(`window.mc.chat.list().then((all) => all.some((t) => t.status === 'needsYou'))`)) ? Date.now() : undefined;
      return (await run.text())?.includes('approval');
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
    const parts = [displays, table, menu, quarter, restless].filter(({ name }) => process.argv.includes(`--${name}`));
    if (parts.length > 0) {
      await run.play('approval');
      await run.settle(await run.request(), 'deny');
      for (const part of parts) await part(run);
      return;
    }
    for (const step of [firstTime, ready, consent, question, onlyShow, answeredElsewhere, cell, away]) await step(run);
    const front = await run.desktop.ask('front');
    expect(front.hasFocus && front.lost === 0, `the program in front kept the keyboard all the time (${js(front)})`);
    await displays(run);
    await table(run);
    await menu(run);
    await widths(run);
    await grows(run);
    const log = readFileSync(join(run.root, 'data', 'crash.log'), 'utf8').split('\n').filter((line) => /^\S+ (error|fatal) /.test(line));
    expect(log.length === 0, `no error in crash.log (${log.slice(0, 3).join(' | ')})`);
    await end(run);
  } finally {
    run.island?.close();
    // Why it came and went, by the log of the app.
    if (problems.length > 0) console.log(reasons(run).map((line) => `     ${line}`).join('\n'));
    await run.clean();
  }
}

await main();
console.log(problems.length ? `${problems.length} problems` : 'the island: ok');
process.exit(problems.length ? 1 : 0);
