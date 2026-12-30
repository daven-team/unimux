// The first steps of a new agent and the questions with choices in the real app (Windows), with the fake providers:
//
//   greeting    an agent made in the middle, a built-in one and one with examples of its own greet; the rows fit a project with
//               changes, a clean one, a folder without Git, an empty one; a row by mouse, keyboard and digit, with Shift and with
//               a text in the field; a low window; a chat that another agent made; the small chat; the switch in the settings
//   questions   a card of Claude, of Codex and of `chat ask`: descriptions, several answers, an own answer, one left out, two
//               questions, long texts in a low window; the answers later and after a restart, and a question that is still open
//   noProject   nobody greets before there is a folder to work in
//
//   npm run build:check
//   node scripts/verify-first-steps.mjs [greeting|questions|noProject ...]
//
// The parts run side by side, each with an app of its own. The pictures go to the folder of `MC_SHOTS_DIR`.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { seedChatApp, startChatApp, uiOf } from './chat-app.mjs';
import { seedThread, seedTrust } from './chat-seed.mjs';
import { bridgeCall, quitApp } from './real-app.mjs';
import { connectPage, killTree, sleep, waitFor } from './tauri-app.mjs';
import { tid, tidStart } from './testids.mjs';

const js = JSON.stringify;
const problems = [];
const SETTINGS = { language: 'pl', agentModeIntroDismissed: true, agentModeNoticeSeen: true, appMode: 'agent' };

const CHANGES = 'Sprawdź moje zmiany i wskaż błędy';
const TOUR = 'Oprowadź mnie po tym projekcie';
const COMMIT = 'Sprawdź ostatni commit: czy mógł coś zepsuć?';
const SET_UP = 'Zapytaj mnie, jak masz pracować, i zapisz to w swoich instrukcjach';
const LOOK = 'Rozejrzyj się i zaproponuj pierwsze zadania';
const BEGIN = 'Pomóż mi zacząć nowy projekt';

// ── what a user does: the pointer and the keys go through the window, not through the page ──────────────────────────────────
const SHIFT = 8;
const FIRST_ROW = tid('chat-starter-0');

/** What the page says of itself, for the code that runs in it. */
const IN_PAGE = `(() => {
  const marked = (from) => [...from.querySelectorAll('[data-testid]')];
  const by = (id) => marked(document).find((el) => el.dataset.testid === id);
  const all = (start, from = document) => marked(from).filter((el) => el.dataset.testid.startsWith(start));
  const text = (id) => (id && document.getElementById(id)?.textContent) || '';
  /** A row: its label and what it means. The words of a row in the 'act' list are named by the button, those of a choice by its input. */
  const row = (el) => [text(el.getAttribute('aria-labelledby')) || el.textContent.replace(/^\\d/, ''), text((el.getAttribute('aria-describedby') ?? '').split(' ').find((id) => id.endsWith('-about')))];
  const card = () => all('approval-card-').find((el) => el.checkVisibility());
  const choices = () => { const at = card(); return at ? [...all('question-choice-', at), ...all('question-other-', at)] : []; };
  const button = (name) => [...(card()?.querySelectorAll('button') ?? [])].find((el) => el.textContent === name);
  return {
    greeting: () => ({ name: by('chat-welcome')?.querySelector('h3')?.textContent ?? null, rows: all('chat-starter-').map(row) }),
    isSettled: () => { const steps = by('chat-first-steps'); return !!steps && getComputedStyle(steps).visibility === 'visible'; },
    onStep: () => document.activeElement?.dataset.testid?.startsWith('chat-starter-') === true,
    blank: () => by('chat-welcome').parentElement,
    card, choices, button,
    asked: () => card() && { title: card().getAttribute('aria-label'), rows: choices().map(row), picked: choices().flatMap((el, i) => (el.checked || el.getAttribute('aria-pressed') === 'true' ? [i] : [])) },
    answers: () => all('chat-answers').flatMap((el) => [...el.children]).map((el) => el.textContent.replace(/\\s+/g, ' ')),
    said: (thread) => { const { order, entries } = window.__mc.chatWire.store(thread).get(); return order.map((key) => entries.get(key)).filter((entry) => entry.kind === 'user').map((entry) => entry.text); },
  };
})()`;

function handsOf(page) {
  const place = (selector) => waitFor(page, `(() => {
    const el = document.querySelector(${js(selector)});
    if (!el) return null;
    el.scrollIntoView({ block: 'nearest' });
    const r = el.getBoundingClientRect();
    return r.width > 0 && getComputedStyle(el).visibility === 'visible' ? [r.left + Math.min(r.width / 2, 120), r.top + r.height / 2] : null;
  })()`, 10000, `something to click at ${selector}`);
  return {
    /** A row of the question on screen. */
    async choose(i) {
      await page.evaluate(`(() => { for (const el of document.querySelectorAll('[data-check-row]')) delete el.dataset.checkRow; ${IN_PAGE}.choices()[${i}].dataset.checkRow = ''; })(), 0`);
      await this.click('[data-check-row]');
    },
    async click(selector, { times = 1, modifiers = 0 } = {}) {
      const [x, y] = await place(selector);
      await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
      for (let clickCount = 1; clickCount <= times; clickCount++) {
        for (const type of ['mousePressed', 'mouseReleased']) await page.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount, modifiers });
      }
    },
    async key(key, { modifiers = 0, code = { Tab: 9, Enter: 13, ' ': 32, ArrowUp: 38, ArrowDown: 40, Escape: 27 }[key] ?? key.charCodeAt(0) } = {}) {
      const text = key === 'Enter' ? '\r' : key.length === 1 ? key : undefined;
      await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code: key, windowsVirtualKeyCode: code, modifiers, ...(text && { text }) });
      await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key, windowsVirtualKeyCode: code, modifiers });
    },
  };
}

/** One part of the check: its folder, its apps and what it says. */
function lab(name) {
  const root = mkdtempSync(join(tmpdir(), `first-steps-${name}-`));
  const children = [];
  const lines = [];
  return {
    root,
    expect(ok, what, seen) {
      lines.push(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok || seen === undefined ? '' : ` (${js(seen)})`}`);
      if (!ok) problems.push(what);
    },
    async start(seed, env = {}) {
      const app = await startChatApp(seed, { env, onChild: (child) => children.push(child) });
      const { page } = app;
      await page.send('Emulation.setDeviceMetricsOverride', { width: 1400, height: 900, deviceScaleFactor: 1, mobile: false });
      return { ...app, hands: handsOf(page) };
    },
    async end() {
      for (const child of children) if (child.exitCode === null) await killTree(child);
      rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
      console.log(`${name}\n${lines.join('\n')}`);
    },
  };
}

/** The picture of a low window, and back. */
async function low(page, look) {
  await page.send('Emulation.setDeviceMetricsOverride', { width: 800, height: 500, deviceScaleFactor: 1, mobile: false });
  await sleep(400);
  const seen = await look();
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1400, height: 900, deviceScaleFactor: 1, mobile: false });
  await sleep(200);
  return seen;
}

function folder(path, files, { git = false, changed = [] } = {}) {
  mkdirSync(path, { recursive: true });
  for (const file of files) writeFileSync(join(path, file), 'one\n');
  const run = (...args) => execFileSync('git', ['-c', 'user.name=Check', '-c', 'user.email=check@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=', ...args], { cwd: path, windowsHide: true, stdio: 'ignore' });
  if (!git) return;
  run('init', '-q', '-b', 'main');
  run('add', '.');
  run('commit', '-q', '-m', 'Popraw ceny w koszyku');
  for (const file of changed) writeFileSync(join(path, file), 'two\n');
}

// ── the greeting ────────────────────────────────────────────────────────────────────────────────────────────────────────────
async function greeting(part) {
  const { root, expect } = part;
  const seed = seedChatApp(root, { settings: SETTINGS });
  const { dataDir, projectId } = seed;
  folder(seed.project, ['README.md', 'App.tsx', 'cart.ts', 'prices.ts'], { git: true, changed: ['App.tsx', 'cart.ts', 'prices.ts'] });
  const others = { clean: join(root, 'clean'), plain: join(root, 'plain'), empty: join(root, 'empty') };
  folder(others.clean, ['README.md', 'a.ts'], { git: true });
  folder(others.plain, ['notes.txt']);
  folder(others.empty, []);
  seedTrust(dataDir, seed.project, ...Object.values(others));
  const file = join(dataDir, 'state.json');
  const state = JSON.parse(readFileSync(file, 'utf8'));
  for (const [id, path] of Object.entries(others)) state.projects.push({ id, name: id, path, color: '#3b82f6', archive: [], activeTabId: null, tabs: [] });
  writeFileSync(file, js(state));
  // One that the user wrote in, and an empty one that another agent made.
  seedThread(dataDir, { threadId: 'mine', projectId, cwd: seed.project, items: 2, title: 'Mine' });
  seedThread(dataDir, { threadId: 'made', projectId, cwd: seed.project, items: 0, title: 'Made' });
  const threads = join(dataDir, 'chat', 'threads.json');
  const index = JSON.parse(readFileSync(threads, 'utf8'));
  Object.assign(index.threads.find(({ id }) => id === 'made'), { spawn: { byThreadId: 'mine', depth: 1, at: Date.now() } });
  writeFileSync(threads, js(index));

  const { page, ui, chat, hands, port } = await part.start(seed, { MC_DESK: '1' });
  const seen = (at = page) => at.evaluate(`${IN_PAGE}.greeting()`);
  const labels = (all) => all.rows.map(([label]) => label);
  const settled = async (at = page) => {
    await waitFor(at, `${IN_PAGE}.isSettled()`, 10000, 'the first steps');
    return seen(at);
  };
  /** The rows once what is known of the project stands under them. */
  const known = async () => {
    await settled();
    await waitFor(page, `${IN_PAGE}.greeting().rows.some(([, about]) => /README|commit|Zmienione/.test(about))`, 15000, 'a word of the project');
    return seen();
  };
  const written = () => page.evaluate(`document.querySelector(${js(tid('chat-composer'))})?.value ?? null`);
  const writtenIs = (text) => waitFor(page, `document.querySelector(${js(tid('chat-composer'))})?.value === ${js(text)}`, 5000, `"${text}" in the field`).then(() => true, () => false);
  const threadsNow = async () => (await chat.call('list')).filter(({ id }) => id !== 'mine' && id !== 'made').length;
  const said = (thread) => page.evaluate(`${IN_PAGE}.said(${js(thread)})`);

  await ui.openAgentMode();
  // The project is read as soon as it is in front; a user takes longer to make an agent than this.
  await waitFor(page, `window.mc.git.status(${js(projectId)}, {}).then(() => true)`, 20000, 'the answer of Git');
  await sleep(1000);
  // A new agent, made in the middle.
  await hands.click(tid('list-new-agent'));
  await ui.fill('agent-new-name', 'Projektant');
  await ui.fill('agent-new-purpose', 'Projektuje ekrany i ocenia ich wygląd.');
  await hands.click(tid('agent-new-create'));
  let now = await known();
  expect(now.name === 'Cześć, jestem Projektant.', 'a new agent says who it is', now.name);
  expect(js(now.rows) === js([
    [CHANGES, 'Zmienione pliki: 3, np. App.tsx, cart.ts'], [TOUR, 'W projekcie jest README.md'],
    ['Ustal ze mną, jak masz pracować', 'Zadam kilka pytań i zapamiętam odpowiedzi.'], [LOOK, 'Przeczytam projekt, zużyje to trochę limitu.'],
  ]), 'and offers four first steps, each with what it means', now.rows);
  expect(await page.evaluate(`document.activeElement?.dataset.testid`) === 'chat-composer', 'while the user can write at once');
  await ui.shot('first-steps-new');

  // With a text in the field, with Shift, by keyboard and by digit.
  await hands.key('2');
  expect(await writtenIs('2'), 'a digit in the field is a digit', await written());
  await hands.click(FIRST_ROW);
  expect(await writtenIs(`2\n\n${CHANGES}`), 'a step goes below what is written, and is not sent', await written());
  await ui.fill('chat-composer', '');
  await hands.click(tid('chat-starter-2'), { modifiers: SHIFT });
  expect(await writtenIs(SET_UP), 'a click with Shift writes the step into the field', await written());
  await ui.fill('chat-composer', '');
  expect(await threadsNow() === 0, 'nothing was sent and no chat was made by any of it');
  let steps = 0;
  for (await page.evaluate(`document.querySelector(${js(tid('chat-composer'))}).focus(), 0`); steps < 6 && !(await page.evaluate(`${IN_PAGE}.onStep()`)); steps++) await hands.key('Tab', { modifiers: SHIFT });
  expect(steps < 6, `Shift+Tab goes from the field to the steps (${steps})`);
  await hands.key('Home');
  await hands.key('ArrowDown');
  expect(await page.evaluate(`document.activeElement?.dataset.testid`) === 'chat-starter-1', 'the arrows go through them');
  await hands.key('1');
  let thread = await ui.shown();
  await ui.turns(thread, 1);
  expect(js(await said(thread)) === js([CHANGES]), 'a digit in the list sends its step, once', await said(thread));
  expect(!(await ui.has(tid('chat-welcome'))), 'and the greeting is gone');

  // A built-in agent, by mouse and with Enter.
  await ui.newFrom();
  now = await known();
  expect(now.name === 'Cześć, jestem Claude Code.' && js(labels(now)) === js([CHANGES, TOUR, LOOK]), 'a built-in agent greets with three steps', now);
  await hands.click(tid('chat-starter-1'), { times: 2 });
  thread = await ui.shown();
  await ui.turns(thread, 1);
  expect(js(await said(thread)) === js([TOUR]) && await threadsNow() === 2, 'a double click sends its step once', await said(thread));
  await ui.newFrom();
  await settled();
  await page.evaluate(`document.querySelector(${js(tid('chat-starter-2'))}).focus(), 0`);
  await hands.key('Enter');
  thread = await ui.shown();
  await ui.turns(thread, 1);
  const [asked] = await said(thread);
  expect(asked?.startsWith('Rozejrzyj się po projekcie, niczego nie zmieniaj') && await threadsNow() === 3, 'Enter sends the look around, which changes nothing', asked);

  // One with examples of its own; the first of them needs words of the user.
  const starters = ['Napisz maila o tym:', 'Sprawdź moje zmiany, zanim zrobię commit.'];
  await page.evaluate(`window.mc.catalog.save('unimux:pisarz', ${js({
    name: 'pisarz', description: 'Pisze.', instructions: 'Pisz.',
    unimux: { provider: 'claude', model: null, effort: null, permission: 'ask', skills: [], mcpServers: [], icon: 'owl', color: null, displayName: 'Pisarz', title: 'Pisze maile', starters, subagents: [], strictMcp: null, extra: {} },
  })}, null).then(() => 0)`);
  await ui.see(tid('agent-item-unimux-pisarz'), 'the agent with examples');
  await hands.click(tid('agent-item-unimux-pisarz'));
  await waitFor(page, `${IN_PAGE}.greeting().name?.includes('Pisarz')`, 10000, 'the agent with examples');
  now = await known();
  expect(js(labels(now)) === js([starters[1], starters[0]]), 'examples of its own stand alone, in the words of who wrote them, first what fits the project', labels(now));
  await hands.click(tid('chat-starter-1'));
  expect(await writtenIs(starters[0]) && await threadsNow() === 3, 'one that is not finished only goes into the field', await written());
  await ui.fill('chat-composer', '');

  // Other projects, chosen over the field.
  const goTo = async (id, name = id) => {
    await hands.click(tid('chat-project'));
    await hands.click(tid(`chat-project-${id}`));
    await waitFor(page, `document.querySelector(${js(tid('chat-project'))})?.textContent.includes(${js(name)})`, 10000, `the project ${name}`);
    await settled();
  };
  for (const [id, wanted, what] of [
    ['clean', [COMMIT, TOUR, LOOK], 'where nothing changed they are about the last commit'],
    ['plain', [TOUR, LOOK], 'a folder without Git is offered nothing of Git'],
    ['empty', [BEGIN], 'an empty folder is offered a beginning'],
  ]) {
    await ui.newFrom();
    await settled();
    await goTo(id);
    now = await seen();
    // Git may take a second in a folder that was never open; the names of the files are there at once.
    if (id === 'clean') expect(labels(now)[0] !== CHANGES, 'a project that is new here is not asked for changes first', labels(now));
    if (id === 'empty') expect(js(labels(now)) === js(wanted), 'an empty folder is known at once', labels(now));
    await waitFor(page, `window.mc.git.status(${js(id)}, {}).then(() => true)`, 20000, 'the answer of Git');
    await sleep(700);
    // This chat keeps the order it had; the one of another agent has none yet. It opens where that agent worked last.
    await ui.newFrom('chat-unimux-projektant');
    await waitFor(page, `${IN_PAGE}.greeting().name?.includes('Projektant')`, 10000, 'the new agent');
    await goTo(id);
    now = await seen();
    expect(js(labels(now).filter((label) => !label.startsWith('Ustal'))) === js(wanted), what, labels(now));
    await ui.shot(`first-steps-${id}`);
  }

  // The most rows, in a low window.
  await goTo(projectId, 'Chat check');
  await known();
  const room = await low(page, async () => {
    await ui.shot('first-steps-low');
    return page.evaluate(`(() => {
      const seen = ${IN_PAGE};
      const box = seen.blank();
      return { rows: seen.greeting().rows.length, hidden: box.scrollHeight - box.clientHeight, wide: document.documentElement.scrollWidth - innerWidth };
    })()`);
  });
  expect(room.rows === 4 && room.hidden <= 0 && room.wide <= 0, 'four steps are whole at 800 x 500', room);

  // The small chat.
  const desk = () => bridgeCall(page.evaluate, 'desk', { look: true });
  for (const end = Date.now() + 40000; !(await desk()).dock?.visible && Date.now() < end;) await sleep(200);
  await page.evaluate(`window.mc.desk.openAttention({ kind: 'newChat', agentRef: 'builtin:claude' }).then(() => 0)`);
  let found;
  for (const end = Date.now() + 15000; !found && Date.now() < end; await sleep(50)) found = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((t) => t.url.includes('desk-chat.html'));
  const small = await connectPage(port, { match: found?.id, timeoutMs: 5000 });
  const smallUi = uiOf(small);
  await smallUi.see(tid('chat-first-steps'), 'the first steps in the small chat');
  now = await seen(small);
  expect(now.name === 'Cześć, jestem Claude Code.' && js(labels(now)) === js([CHANGES, TOUR, LOOK]), 'the small chat greets with the same steps', now);
  expect(await small.evaluate(`(() => { const box = ${IN_PAGE}.blank(); return box.scrollHeight <= box.clientHeight + 1 && document.documentElement.scrollWidth <= innerWidth; })()`), 'and has room for them');
  await smallUi.shot('first-steps-small');
  const before = await threadsNow();
  await smallUi.click(tid('chat-starter-1'));
  await waitFor(small, `document.querySelector(${js(tid('chat-list'))})?.textContent.includes(${js(TOUR)})`, 15000, 'the step in the small chat');
  expect(await threadsNow() === before + 1, 'and sends a step from there');
  // Nobody greets in a chat that an agent made, here and in the main window.
  await page.evaluate(`window.mc.desk.openAttention({ kind: 'thread', threadId: 'made' }).then(() => 0)`);
  const isMade = `(() => { const { name, rows } = ${IN_PAGE}.greeting(); return name === 'Claude Code' && rows.length === 0; })()`;
  await waitFor(small, isMade, 15000, 'the chat an agent made in the small chat');
  await smallUi.click(tid('small-chat-more'));
  await smallUi.click(tid('small-chat-to-main'));
  await ui.shown('made');
  expect(await page.evaluate(isMade), 'a chat that another agent made has no greeting', await seen());

  // The switch.
  await hands.click(tid('titlebar-settings'));
  await hands.click(tidStart('settings-section-chat'));
  await hands.click(tid('settings-first-steps'));
  await hands.click(tid('settings-close'));
  await ui.newFrom();
  await ui.see(tid('chat-welcome'), 'the empty chat');
  await sleep(300);
  now = await seen();
  expect(now.name === 'Claude Code' && now.rows.length === 0, 'without "Propozycje na start" only the name is left', now);
}

// ── the questions ───────────────────────────────────────────────────────────────────────────────────────────────────────────
const ONE = { header: 'Zadanie', question: 'Które zadanie zrobić najpierw?', multiSelect: false, options: [
  { label: 'Testy koszyka (zalecane)', description: 'Brakuje dwóch przypadków, a tam ostatnio najwięcej się zmieniało' },
  { label: 'Odświeżyć README', description: 'Opis uruchamiania jest jeszcze stary' }, { label: 'Uporządkować style przycisków' },
] };
const MANY = { header: 'Dodatki', question: 'Co jeszcze dołączyć?', multiSelect: true, options: [
  { label: 'Zrzuty ekranu', description: 'Dwa rozmiary okna' }, { label: 'Opis zmian' }, { label: 'Nową gałąź', description: 'Zamiast pracy na main' },
] };
const SENTENCE = 'Przeczytałem cały koszyk i widzę dwa rozsądne sposoby, które różnią się tym, kto liczy rabaty. ';
const LONG = { header: 'Rabaty', question: `${SENTENCE.repeat(3)}Który wybrać?`, multiSelect: false,
  options: [1, 2, 3, 4].map((n) => ({ label: `Wariant ${n}: rabaty liczy serwer, a przeglądarka tylko pokazuje gotowe kwoty`, description: SENTENCE.repeat(2).trim() })) };

/** One file for both fakes: only Codex was started as `app-server`. */
function scenarios(file) {
  const end = { end: { usage: { input_tokens: 12, output_tokens: 85 } } };
  const claude = (...questions) => [
    { toolUse: { name: 'AskUserQuestion', input: { questions } } },
    { mcp: { tool: 'approval' }, branch: '/behavior', cases: {
      allow: [{ toolResult: { content: 'The user answered: $answer' } }, { text: 'Dobrze, biorę się za to.' }],
      deny: [{ toolResult: { content: '$answer', isError: true } }, { text: 'Dobrze, sam wybiorę.' }],
    } }, end];
  const codex = (...questions) => [
    { request: { method: 'item/tool/requestUserInput', params: { questions: questions.map(({ header, question, options }, i) => ({
      id: `q${i + 1}`, header, question, isOther: true, isSecret: false, options: options.map(({ label, description = '' }) => ({ label, description })),
    })) } }, branch: '/none', cases: { '*': [{ text: 'Mam: $answer.' }] } }, end];
  const turns = [
    [claude(ONE), codex(ONE, MANY)],
    [claude(ONE, MANY), [{ sleepMs: 2500 }, { text: 'Pytanie czeka na czacie.' }, end]],
    [claude(LONG), [{ text: 'Zaczynam.' }, end]],
    [claude(ONE), [{ sleepMs: 2500 }, { text: 'Jeszcze jedno.' }, end]],
  ];
  const line = (n, [other, codexSteps]) => js({ phase: 'turn', n, steps: [{ flag: 'app-server', cases: { present: codexSteps, absent: other } }] });
  const rest = [{ text: 'Gotowe.' }, end];
  writeFileSync(file, `${[...turns.map((turn, i) => line(i + 1, turn)), line('*', [rest, rest])].join('\n')}\n`);
}

async function questions(part) {
  const { root, expect } = part;
  const seed = seedChatApp(root, { settings: SETTINGS });
  folder(seed.project, ['README.md']);
  mkdirSync(join(root, 'home', '.codex'), { recursive: true });
  writeFileSync(join(root, 'home', '.codex', 'auth.json'), js({ OPENAI_API_KEY: 'fake-key' }));
  const [file, log] = [join(root, 'turns.jsonl'), join(root, 'fake.log')];
  scenarios(file);
  const env = { UNIMUX_FAKE_SCENARIO_FILE: file, UNIMUX_FAKE_LOG: log, MC_USAGE_CODEX_URL: 'http://127.0.0.1:9/usage' };
  let app = await part.start(seed, env);
  let { page, ui, hands } = app;
  /** The answers Claude got, call by call. */
  const got = () => readFileSync(log, 'utf8').split('\n').filter(Boolean).flatMap((line) => JSON.parse(line).mcp?.response?.result?.content?.[0]?.text ?? []).map((text) => JSON.parse(text));
  const card = () => page.evaluate(`${IN_PAGE}.asked()`);
  const titled = (title) => waitFor(page, `${IN_PAGE}.asked()?.title === ${js(title)}`, 20000, `the question "${title.slice(0, 40)}"`).then(() => sleep(650));
  const rowsOf = ({ options }) => [...options.map(({ label, description = '' }) => [label, description]), ['Coś innego', '']];
  const answers = () => page.evaluate(`${IN_PAGE}.answers()`);
  const press = (name) => page.evaluate(`(() => { const el = ${IN_PAGE}.button(${js(name)}); if (!el || el.disabled) throw new Error('no button ${name}'); el.click(); return true; })()`);

  await ui.openAgentMode();
  await ui.newFrom();
  await ui.say('Co dalej?');
  const claude = await ui.shown();
  await titled(ONE.question);
  let now = await card();
  expect(js(now.rows) === js(rowsOf(ONE)), 'Claude: the options with what they mean, and an answer of one\'s own', now);
  await hands.choose(0);
  await ui.turns(claude, 1);
  expect(got().at(-1)?.updatedInput?.answers?.[ONE.question] === ONE.options[0].label, 'one click is the answer', got().at(-1));

  await ui.say('Dalej');
  await titled(ONE.question);
  await page.evaluate(`${IN_PAGE}.card().focus(), 0`);
  await hands.key('2');
  expect(js((await card()).picked) === js([1]), 'a digit picks a row', await card());
  await hands.key('Enter');
  await titled(MANY.question);
  await hands.choose(0);
  await hands.choose(2);
  expect(js((await card()).picked) === js([0, 2]), 'of the second question several rows count', await card());
  await ui.shot('questions-many');
  await press('Odpowiedz');
  await ui.turns(claude, 2);
  now = got().at(-1)?.updatedInput?.answers ?? {};
  expect(now[ONE.question] === 'Odświeżyć README' && [now[MANY.question]].flat().join(', ') === 'Zrzuty ekranu, Nową gałąź', 'both questions have their answers', now);

  await ui.say('Dalej');
  await titled(LONG.question);
  const room = await low(page, async () => {
    await ui.shot('questions-long-low');
    return page.evaluate(`(() => {
      const seen = ${IN_PAGE};
      const box = seen.card().getBoundingClientRect();
      let body = seen.choices()[0];
      while (body && !/auto|scroll/.test(getComputedStyle(body).overflowY)) body = body.parentElement;
      const field = document.querySelector(${js(tid('chat-composer'))}).getBoundingClientRect();
      const skip = seen.button('Pomiń').getBoundingClientRect();
      return { answers: body.clientHeight, skip: skip.bottom <= box.bottom, field: field.top >= box.bottom && field.bottom <= innerHeight, wide: document.documentElement.scrollWidth - innerWidth };
    })()`);
  });
  expect(room.answers >= 100 && room.skip && room.field && room.wide <= 0, 'a long question at 800 x 500 leaves room for its answers, its button and the field', room);
  await ui.write('Wolę ceny w bazie');
  await hands.key('Enter');
  await ui.turns(claude, 3);
  expect(got().at(-1)?.updatedInput?.answers?.[LONG.question] === 'Wolę ceny w bazie', 'what is written in the field is the answer', got().at(-1));

  await ui.say('Dalej');
  await titled(ONE.question);
  await press('Pomiń');
  await ui.turns(claude, 4);
  expect(got().at(-1)?.behavior === 'deny', 'a question can be skipped, and the agent goes on', got().at(-1));
  const claudeAnswers = await answers();
  expect(claudeAnswers[0] === `${ONE.question} Testy koszyka (zalecane)` && claudeAnswers[2] === `${MANY.question} Zrzuty ekranu, Nową gałąź` && claudeAnswers[3]?.endsWith('Wolę ceny w bazie'), 'the chat keeps the questions with their answers', claudeAnswers);
  await ui.shot('questions-claude');

  // Codex: two questions, one left out.
  await ui.newFrom('chat-builtin-codex');
  await ui.gone(`${tid('chat-view')}[data-thread-id="${claude}"]`, 'chat of Claude');
  await ui.say('Co dalej?');
  const codex = await ui.shown();
  await titled(ONE.question);
  now = await card();
  expect(js(now.rows) === js(rowsOf(ONE)), 'Codex: the same card', now);
  await hands.choose(0);
  await press('Dalej');
  await titled(MANY.question);
  await press('Pomiń');
  await ui.turns(codex, 1);
  expect(js(await answers()) === js([`${ONE.question} Testy koszyka (zalecane)`, `${MANY.question} (pominięte)`]), 'one of two can be left out, and the chat says so', await answers());

  // `chat ask`, called the way Codex calls it: with the address and the key that unimux gave its thread.
  const given = readFileSync(log, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line).in?.params?.config).filter((config) => config?.['mcp_servers.unimux.url']).at(-1);
  const client = new Client({ name: 'verify-first-steps', version: '1' }, { capabilities: {} });
  await client.connect(new StreamableHTTPClientTransport(new URL(given['mcp_servers.unimux.url']), { requestInit: { headers: { Authorization: given['mcp_servers.unimux.http_headers.Authorization'] } } }));
  const ask = async (...all) => {
    const { content } = await client.callTool({ name: 'chat', arguments: { action: 'ask', questions: all.map(({ question, options, multiSelect, header }) => ({ text: question, options, multiSelect, header })) } });
    return JSON.parse(content[0].text);
  };
  const working = (thread, isWorking) => ui.model(thread, isWorking ? 'the turn' : 'the end of the turn', (m, on) => m.working === on, isWorking);
  await ui.say('Zapytaj');
  await working(codex, true);
  now = await ask(ONE, MANY);
  expect(now.asked === true, '`chat ask` takes options with descriptions', now);
  await titled(ONE.question);
  now = await card();
  expect(js(now.rows) === js(rowsOf(ONE)), 'and has the same card', now);
  await ui.turns(codex, 2);
  expect((await card())?.title === ONE.question, 'which stays when the turn is over');
  await hands.choose(1);
  await press('Dalej');
  await titled(MANY.question);
  await hands.choose(2);
  await press('Odpowiedz');
  await ui.turns(codex, 3);
  const sent = (await page.evaluate(`${IN_PAGE}.said(${js(codex)})`)).at(-1);
  expect(['Odświeżyć README', 'Nową gałąź'].every((label) => sent.includes(label)), 'the answers go out as a message', sent);
  await ui.say('Zapytaj');
  await working(codex, true);
  await ask(ONE);
  await ui.turns(codex, 4);
  await client.close().catch(() => undefined);

  // Another start of the app.
  await quitApp({ child: app.child, evaluate: page.evaluate });
  app = await part.start(seed, env);
  ({ page, ui, hands } = app);
  await ui.openAgentMode();
  await ui.openThread(claude);
  await waitFor(page, `${IN_PAGE}.answers().length >= 4`, 15000, 'the answers after the restart');
  expect(js(await answers()) === js(claudeAnswers), 'the answers are the same after a restart', await answers());
  await ui.openThread(codex, 'builtin-codex');
  await titled(ONE.question);
  await ui.shot('questions-restart');
  await hands.choose(0);
  await waitFor(page, `${IN_PAGE}.said(${js(codex)}).at(-1)?.includes('Testy koszyka')`, 15000, 'the answer');
  expect(true, 'a question that was open is open after it too, and takes its answer');
}

async function noProject(part) {
  const { root, expect } = part;
  const seed = seedChatApp(root, { settings: SETTINGS });
  const file = join(seed.dataDir, 'state.json');
  writeFileSync(file, js({ ...JSON.parse(readFileSync(file, 'utf8')), projects: [], activeProjectId: null }));
  const { ui } = await part.start(seed);
  await ui.see(tid('agent-no-project'), 'the question about a folder', 60000);
  expect(await ui.has(tid('agent-add-project')) && !(await ui.has(tid('chat-welcome'))), 'without a project the middle asks for a folder, and nobody greets');
}

const PARTS = { greeting, questions, noProject };
const wanted = process.argv.slice(2).filter((name) => name in PARTS);
await Promise.all((wanted.length ? wanted : Object.keys(PARTS)).map(async (name) => {
  const part = lab(name);
  try {
    await PARTS[name](part);
  } catch (error) {
    part.expect(false, `${name}: ${error.message}`);
  } finally {
    await part.end();
  }
}));
console.log(problems.length ? `FAILED: ${problems.length}` : 'all good');
process.exit(problems.length ? 1 : 0);
