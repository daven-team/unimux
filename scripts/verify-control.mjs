// An agent uses a program of the computer in the real app (check build, scratch data and home; Windows; about a minute). The app
// and the program it uses, the one of the checks of `unimux-control`, run on a Win32 desktop of their own (own-desktop.mjs), and
// the control sees no other program (MC_CONTROL_ONLY). Claude is the fake one: the script says what the agent wants to the MCP
// server of the app, with the token of its chat, while the turn of the fake runs. The build switch is on only here.
//
//   npm run build:check && npm run cargo -- test -p unimux-control --test desktop --no-run --manifest-path src-tauri/Cargo.toml
//   node scripts/verify-control.mjs [the program of the checks]       pictures go to MC_SHOTS_DIR
import { copyFileSync, globSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeScratch } from './app-env.mjs';
import { seedChatApp, startChatApp } from './chat-app.mjs';
import { OwnDesktop } from './own-desktop.mjs';
import { bridgeCall } from './real-app.mjs';
import { killTree, sleep, waitExit } from './tauri-app.mjs';
import { tid } from './testids.mjs';

if (process.platform !== 'win32') throw new Error('verify-control is Windows only');
const target = process.env.CARGO_TARGET_DIR ?? join(import.meta.dirname, '../src-tauri/target');
const newest = () => globSync(join(target, 'debug/deps/desktop-*.exe')).sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];
const program = process.argv[2] ?? newest();
if (!program) throw new Error('verify-control needs the program of the checks (see the top of the file)');
const js = JSON.stringify;
const problems = [];
const expect = (ok, what, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok || detail === '' ? '' : ` - ${typeof detail === 'string' ? detail : js(detail)}`}`); if (!ok) problems.push(what); };
const root = mkdtempSync(join(tmpdir(), 'control-'));
const [used, log] = [join(root, 'Okienko.exe'), join(root, 'used.log')];
const SIZES = [[1400, 900], [800, 500]];
const TITLE = 'Agenci mogą używać programów na tym komputerze';
let child;
let desktop;

const said = () => readFileSync(log, 'utf8').split('\n');
/** What was done to the program so far: its button "Zapisz" was pressed, or its field "Imię" written. */
const happened = () => said().filter((line) => line === 'pressed 101' || line === 'set 103');

async function main() {
  copyFileSync(program, used);
  writeFileSync(log, '');
  const scenario = join(root, 'works.jsonl');
  writeFileSync(scenario, `${js({ phase: 'turn', n: '*', steps: [{ text: 'Zajmę się tym oknem.' }, { sleepMs: 600000 }, { end: {} }] })}\n`);
  const seed = seedChatApp(root, { settings: { language: 'pl', agentModeIntroDismissed: true, agentModeNoticeSeen: true, appMode: 'agent' } });
  desktop = new OwnDesktop();
  // Off the screen even there: a run like this never takes the stop key of the computer.
  const env = { UNIMUX_FAKE_SCENARIO_FILE: scenario, MC_FEATURES: 'agentMode=on,computerControl=on', MC_CONTROL_ONLY: used, MC_OFFSCREEN: '1', MC_DESK: '1' };
  const { page, ui, chat } = await startChatApp(seed, { desktop, env, onChild: (c) => { child = c; } });
  await desktop.started;
  await desktop.ask(`run ${used}|${log}`);
  await until(() => said().includes('ready'));
  const size = async ([width, height]) => { await page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false }); await sleep(500); };
  const theme = async (value) => { await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value }] }); await sleep(300); };
  /** Both themes and both sizes; `look` is measured at each of them. */
  const shots = async (name, look = () => null) => {
    for (const to of SIZES) {
      await size(to);
      await look(to);
      for (const value of ['light', 'dark']) { await theme(value); console.log(`     ${await ui.shot(`control-${name}-${to[0]}-${value}`)}`); }
    }
    await theme('light');
    await size(SIZES[0]);
  };
  await size(SIZES[0]);
  await theme('light');

  const { thread } = await chat.call('start', { projectId: seed.projectId, provider: 'claude', permission: 'ask', initialMessage: { text: 'Zapisz mi to w Okienku.', attachments: [] } });
  await ui.openThread(thread.id);
  await ui.see(tid('chat-stop'), 'the turn of the agent', 40000);
  const { token, url } = await bridgeCall(page.evaluate, 'mcp-token', { cell: `thread:${thread.id}` });
  let id = 0;
  /** What the agent gets: `{ text, isError, pictures }`. */
  const agent = async (action, args = {}) => {
    const body = js({ jsonrpc: '2.0', id: ++id, method: 'tools/call', params: { name: 'unimux_more', arguments: { action: 'call', name: 'computer', arguments: { action, ...args } } } });
    const answer = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${token}` }, body });
    const told = await answer.text();
    const { result, error } = JSON.parse(told.startsWith('{') ? told : told.split('\n').filter((line) => line.startsWith('data: {')).at(-1).slice(6));
    const content = result?.content ?? [];
    return { text: content.filter((one) => one.type === 'text').map((one) => one.text).join('\n') || js(error), pictures: content.filter((one) => one.type === 'image').length, isError: !!error || result?.isError === true };
  };
  /** The question of `doing`; what the agent was told when there is none. */
  const question = (doing) => Promise.race([ui.request(), doing.then((done) => { throw new Error(`nothing was asked: ${js(done)}`); })]);
  const cardText = (card) => ui.text(tid(`approval-card-${card}`));
  const answers = async (card, option) => { await ui.click(`${tid(`approval-card-${card}`)} ${tid(`approval-option-${option}`)}`); await ui.gone(tid(`approval-card-${card}`), 'the question'); };
  const writes = async (text) => { await ui.say(text); await ui.see(tid('chat-stop'), 'the next turn', 40000); await sleep(500); };

  // ---- off until the user switches it on ----
  let done = await agent('look', { program: 'Okienko' });
  expect(done.isError && !(await ui.has('[data-testid^="approval-card-"]')), 'without the setting nothing is asked and nothing is read', done);
  await ui.click(tid('rail-settings'));
  await sleep(600);
  await page.evaluate(`[...document.querySelectorAll('[role="tab"]')].find((el) => el.textContent === 'Działanie aplikacji').click(), true`);
  await ui.see('#settings-control', 'the setting');
  expect(await page.evaluate(`document.querySelector('#settings-control').getAttribute('aria-checked') === 'false' && document.querySelector('[data-settings-row="behaviour.control"]').textContent.startsWith(${js(TITLE)})`), 'the setting is off and says what it is');
  await shots('setting', () => page.evaluate(`document.querySelector('#settings-control').scrollIntoView({ block: 'center' }), true`));
  await ui.click('#settings-control');
  await sleep(600);
  await ui.click(tid('settings-close'));
  await ui.gone('#settings-control', 'the settings');
  await ui.openThread(thread.id);

  // ---- to look ----
  let doing = agent('look', { program: 'Okienko' });
  let card = await question(doing);
  expect((await cardText(card)).includes('chce zobaczyć okna programu „Okienko”') && !(await ui.has(tid('request-picture'))), 'to look is a question of its own, without a picture', await cardText(card));
  await shots('look');
  await answers(card, 'allowOnce');
  const seen = await doing;
  expect(!seen.isError && seen.pictures === 0, 'after the yes the agent reads the window as text', seen);
  const windowOf = ({ text }) => Number(/Window (\d+) /.exec(text)?.[1]);
  const numberOf = (words, from = seen) => { const found = new RegExp(`\\[(\\d+)\\] ${words}`).exec(from.text.replaceAll('\\"', '"')); if (!found) throw new Error(`no ${words} in ${from.text}`); return Number(found[1]); };
  const [save, name] = [numberOf('button "Zapisz"'), numberOf('field "Imię:"')];

  // ---- one yes, one press ----
  const before = happened().length;
  const inCard = async ([width, height]) => {
    const at = await page.evaluate(`(() => {
      const card = document.querySelector(${js(tid(`approval-card-${card}`))}), img = card.querySelector(${js(tid('request-picture'))});
      const of = (el) => { const r = el.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom]; };
      const front = (el) => { const [l, t, r, b] = of(el); return el.contains(document.elementFromPoint((l + r) / 2, (t + b) / 2)); };
      return { img: img && { place: of(img), shown: img.clientWidth / img.clientHeight, real: img.naturalWidth / img.naturalHeight, alt: img.alt }, card: of(card), buttons: [...card.querySelectorAll('[data-testid^="approval-option-"]')].filter(front).map(of) };
    })()`);
    const isIn = ([left, top, right, bottom]) => left >= 0 && top >= 0 && right <= width && bottom <= height;
    expect(at.img?.alt.includes('Okienko') && at.img.place[2] <= at.card[2] && Math.abs(at.img.shown - at.img.real) < 0.05 && at.buttons.length === 2 && at.buttons.every(isIn), `at ${width} px the picture keeps its shape in the card, and both buttons are on the screen`, at);
  };
  doing = agent('click', { window: windowOf(seen), element: save });
  card = await question(doing);
  expect((await cardText(card)).includes('chce nacisnąć „Zapisz” w programie „Okienko”') && happened().length === before, 'a press shows what it is about, and nothing happened yet', await cardText(card));
  await shots('click', inCard);
  // Where the words end the picture begins, and the user can see all of it.
  await shots('click-end', () => page.evaluate(`document.querySelector(${js(tid('request-picture'))}).scrollIntoView({ block: 'end' }), true`));
  await answers(card, 'allowOnce');
  done = await doing;
  await until(() => happened().length > before);
  expect(!done.isError && happened().length === before + 1, 'a yes presses it once', { done, all: happened() });

  // ---- a line that opens is not one that is chosen ----
  const window = (await desktop.ask('windows')).find((one) => one.class === 'UnimuxControlTest').window;
  /** Something changes in the program (the numbers are those of tests/desktop/program.rs). */
  const changes = (what) => desktop.ask('post', window, 0x8000, what, 0);
  const [FILE, PAINT] = [30, 29];
  await changes(FILE);
  let now;
  for (const [words, title, told, name] of [['item "Pozycja 3"', 'chce wybrać „Pozycja 3” w programie „Okienko”', 'Chose item', 'choose'], ['item "umowa.pdf"', 'chce otworzyć „umowa.pdf” w programie „Okienko”', 'Opened item', 'open']]) {
    now = await agent('look', { window: windowOf(seen) });
    doing = agent('click', { window: windowOf(seen), element: numberOf(words, now) });
    card = await question(doing);
    expect((await cardText(card)).includes(title), `the title says what a press on a line comes to (${name})`, await cardText(card));
    await shots(name, inCard);
    await answers(card, 'allowOnce');
    done = await doing;
    expect(!done.isError && done.text.includes(told), 'and so does the answer', done);
  }

  // ---- what changed after the question makes the yes void ----
  const once = happened().length;
  doing = agent('click', { window: windowOf(seen), element: save });
  card = await question(doing);
  await changes(PAINT);
  await answers(card, 'allowOnce');
  card = await question(doing);
  expect((await cardText(card)).includes('Okno się zmieniło, dlatego pytam jeszcze raz.') && happened().length === once, 'a window that changed is asked about again, and says why', await cardText(card));
  await shots('again', inCard);
  await answers(card, 'allowOnce');
  done = await doing;
  await until(() => happened().length > once);
  expect(!done.isError && happened().length === once + 1, 'the second yes presses it once', { done, all: happened() });

  // ---- the next one asks again; a no does nothing ----
  const count = happened().length;
  doing = agent('type', { window: windowOf(seen), element: name, text: 'Jan Kowalski, ul. Długa 5, zażółć gęślą jaźń' });
  card = await question(doing);
  expect((await cardText(card)).includes('Tekst do wpisania: Jan Kowalski, ul. Długa 5, zażółć gęślą jaźń'), 'the whole text is in the question, under words of the user', await cardText(card));
  await shots('type', inCard);
  await answers(card, 'deny');
  done = await doing;
  await sleep(500);
  expect(done.isError && happened().length === count, 'a no writes nothing, and the agent hears it', { done, all: happened() });
  doing = agent('click', { window: windowOf(seen), element: save });
  card = await question(doing);
  expect(happened().length === count, 'the same button is asked about again');

  // ---- a stop while the question is open ----
  await ui.click(tid('chat-stop'));
  done = await doing;
  await ui.gone(tid(`approval-card-${card}`), 'the question');
  await sleep(500);
  expect(done.isError && happened().length === count, 'a stop takes the question away and nothing is pressed', { done, all: happened() });
  expect((await agent('click', { window: windowOf(seen), element: save })).isError && !(await ui.has('[data-testid^="approval-card-"]')), 'and the agent has nothing after its turn');

  // ---- a new message begins anew: also looking is asked about again ----
  await writes('Spróbuj jeszcze raz.');
  doing = agent('look', { program: 'Okienko' });
  card = await question(doing);
  expect((await cardText(card)).includes('chce zobaczyć okna programu'), 'the next turn has to ask to look again', await cardText(card));
  await answers(card, 'allowOnce');
  done = await doing;
  doing = agent('click', { window: windowOf(done), element: Number(/\[(\d+)\] button "Zapisz"/.exec(done.text.replaceAll('\\"', '"'))?.[1]) });
  card = await question(doing);
  // ---- the setting goes off while the question is open ----
  await page.evaluate(`window.__mc.useStore.getState().update((s) => ({ ...s, settings: { ...s.settings, computerUse: undefined } })), true`);
  done = await Promise.race([doing, sleep(8000).then(() => null)]);
  expect(done?.isError && happened().length === count, 'switched off, the open question goes and nothing is pressed', { done, all: happened() });
  await ui.gone(tid(`approval-card-${card}`), 'the question');
  await shots('over');

  // ---- no picture and no text stays ----
  const kept = Buffer.from(filesOf(join(seed.dataDir, 'chat')).join('\n'), 'latin1').toString('utf8');
  // The numbers of windows and elements, the program and the kind of the step may stay, what the window says may not.
  expect(kept.includes('chce nacisnąć') && !/umowa\.pdf” w programie|chce (nacisnąć|otworzyć|wybrać) „(Zapisz|umowa|Pozycja)|Okno do sprawdzania”/.test(kept), 'no question in the log has the words of the window');
  const file = readFileSync(join(seed.dataDir, 'chat', 'threads.json'), 'utf8');
  expect(!/data:image|\/9j\//.test(file) && !filesOf(seed.dataDir).some((one) => /\/9j\/4AAQ/.test(one)), 'no picture of the program is on the disk');
}

/** The text of every file of the data below 5 MB. */
function filesOf(dir) {
  const { readdirSync, statSync } = process.getBuiltinModule('node:fs');
  return readdirSync(dir, { recursive: true }).map((one) => join(dir, one)).filter((one) => { try { const s = statSync(one); return s.isFile() && s.size < 5e6 && !/EBWebView/.test(one); } catch { return false; } })
    .map((one) => { try { return readFileSync(one, 'latin1'); } catch { return ''; } });
}

async function until(ready, ms = 8000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) { const value = await ready(); if (value) return value; }
  return null;
}

try {
  await main();
} catch (error) {
  problems.push(String(error?.stack ?? error));
} finally {
  desktop?.close();
  if (child && await waitExit(child, 5000) === null) killTree(child);
  await sleep(500);
  await removeScratch(root);
}
if (problems.length) { console.error(`verify-control: FAILED\n${problems.join('\n')}`); process.exit(1); }
console.log('verify-control: ok');
