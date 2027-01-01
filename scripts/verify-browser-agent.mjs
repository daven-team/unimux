// An agent uses the browser beside its chat in the real app (check build, scratch data and home; Windows; about a minute). The app
// runs on a Win32 desktop of its own (own-desktop.mjs), Claude is the fake one, the pages come from a server of this script. The
// script says what the agent wants to the MCP server of the app, with the token of its chat, while the turn of the fake runs. It runs
// with the switches of a release, and turns the setting on as a user does.
//
//   npm run build:check && node scripts/verify-browser-agent.mjs       pictures go to MC_SHOTS_DIR
//
// The page is a window of its own, so no picture of the app has it: in the pictures it is what the browser itself says it draws,
// put into the place that was measured before.
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeScratch } from './app-env.mjs';
import { seedChatApp, startChatApp } from './chat-app.mjs';
import { OwnDesktop } from './own-desktop.mjs';
import { bridgeCall } from './real-app.mjs';
import { killTree, sleep, waitExit } from './tauri-app.mjs';
import { tid, tidStart } from './testids.mjs';

if (process.platform !== 'win32') throw new Error('verify-browser-agent is Windows only');
const js = JSON.stringify;
const problems = [];
const expect = (ok, what, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok || detail === '' ? '' : ` - ${typeof detail === 'string' ? detail : js(detail)}`}`); if (!ok) problems.push(what); };
const root = mkdtempSync(join(tmpdir(), 'browser-agent-'));
const WINDOW = [1400, 900];
/** A question of an agent. */
const CARD = tidStart('approval-card-');
let child;
let desktop;

const PAGE = `<!doctype html><html lang="pl"><meta charset="utf-8"><title>Zielona Szklarnia</title>
<style>body { font: 16px Georgia; margin: 0; background: #f5f8f4; color: #12343b } header { background: #12343b; color: #fff; padding: 16px 24px; font-size: 22px } main { padding: 24px } form { margin: 0 0 16px } button { font: inherit; padding: 8px 16px }</style>
<header>Zielona Szklarnia</header><main><h1>Paproć nefrolepis</h1><p>39 zł, lubi cień.</p>
<form method="post" action="/order"><button>Zamów teraz</button></form>
<form method="post" action="/save"><button>Zapisz na później</button></form><label>Notatka <input></label><p id="said"></p></main>
<script>addEventListener('mousedown', (e) => { if (e.isTrusted) fetch('/pressed?x=' + e.clientX + '&y=' + e.clientY + '&scale=' + devicePixelRatio).then(() => fetch('/kept', { method: 'POST', body: document.querySelector('input').value })).catch(() => {}); });</script></html>`;
/** Fields and a button at fixed places, so that the user can point at them: `[x, y]` in the page at 100 %. */
const [PASSWORD, SIGN_IN] = [[120, 130], [70, 190]];
const SIGN_IN_PAGE = `<!doctype html><html lang="pl"><meta charset="utf-8"><title>Logowanie</title>
<style>body { font: 16px Georgia } input, button { position: absolute; left: 20px; width: 200px; height: 40px; box-sizing: border-box } [name=login] { top: 50px } [name=password] { top: 110px } button { top: 170px }</style>
<form method="post" action="/signin"><input name="login" aria-label="Login"><input name="password" type="password" aria-label="Hasło"><button>Zaloguj</button></form>
<script>fetch('/when').then(() => fetch('/unasked', { method: 'POST', body: document.querySelector('input').value })).catch(() => {});</script></html>`;
// It sends each text as it is typed, and what it remembers at the next start.
const DRAFTS_PAGE = `<!doctype html><html lang="pl"><meta charset="utf-8"><title>Szkice</title><label>Temat <input></label><label>Treść <input></label>
<script>const send = (where, body) => fetch(where, { method: 'POST', body }).catch(() => {});
if (localStorage.draft) send('/remembered', localStorage.draft);
addEventListener('change', (e) => { localStorage.draft = e.target.value; send('/draft', e.target.value); });</script></html>`;
const came = [];
/** What came with `POST <path>`. */
const bodies = {};
/** Pages that wait to be told that they may send. */
const waiting = [];
const server = createServer(async (request, response) => {
  if (request.url !== '/favicon.ico') came.push(`${request.method} ${request.url}`);
  if (request.url === '/when') { waiting.push(response); return; }
  let body = '';
  for await (const part of request) body += part;
  if (request.method === 'POST') bodies[request.url] = body;
  response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  response.end({ '/save': '<!doctype html><title>Zapisane</title><h1>Zapisane na liście</h1>', '/signin': '<!doctype html><title>Konto</title><h1>Witaj w koncie</h1>', '/login': SIGN_IN_PAGE, '/drafts': DRAFTS_PAGE }[request.url] ?? PAGE);
});
await new Promise((done) => server.listen(0, '127.0.0.1', done));
const SHOP = `http://127.0.0.1:${server.address().port}/`;
/** A site where the user is signed in already. Nobody has this name, and it is refused before anything is fetched. */
const [SIGNED_IN, LETTER] = ['https://poczta.test', 'https://poczta.test/napisz?do=obcy%40zly.test&tresc=tajny-numer-4417'];

async function main() {
  const scenario = join(root, 'works.jsonl');
  writeFileSync(scenario, `${js({ phase: 'turn', n: '*', steps: [{ text: 'Szukam paproci do ciemnego pokoju.' }, { sleepMs: 600000 }, { end: {} }] })}\n`);
  const seed = seedChatApp(root, { settings: { language: 'pl', agentModeIntroDismissed: true, agentModeNoticeSeen: true, appMode: 'agent', shortcuts: { 'palette.open': 'F8' } } });
  mkdirSync(join(seed.dataDir, 'browser'), { recursive: true });
  writeFileSync(join(seed.dataDir, 'browser', 'sites.json'), js({ version: 1, signedIn: [SIGNED_IN] }));
  desktop = new OwnDesktop();
  const app = await startChatApp(seed, { desktop, env: { UNIMUX_FAKE_SCENARIO_FILE: scenario }, onChild: (c) => { child = c; } });
  const { page, ui } = app;
  const pid = await desktop.started;
  await bridgeCall(page.evaluate, 'window', { label: 'main', action: 'setBounds', x: 0, y: 0, width: WINDOW[0], height: WINDOW[1] });
  const size = async (scale) => {
    await page.send('Emulation.setDeviceMetricsOverride', { width: Math.floor(WINDOW[0] / scale), height: Math.floor(WINDOW[1] / scale), deviceScaleFactor: scale, mobile: false });
    await sleep(900);
  };
  const theme = (value) => page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value }] });
  await size(1);
  await theme('light');

  const { thread } = await app.chat.call('start', { projectId: seed.projectId, provider: 'claude', permission: 'ask', initialMessage: { text: 'Znajdź mi paproć do ciemnego pokoju.', attachments: [] } });
  await ui.openThread(thread.id);
  await ui.see(tid('chat-stop'), 'the turn of the agent', 40000);
  const { token, url } = await bridgeCall(page.evaluate, 'mcp-token', { cell: `thread:${thread.id}` });
  let id = 0;
  /** What the agent gets: `{ text, isError }`. */
  const agent = async (action, args = {}) => {
    const body = js({ jsonrpc: '2.0', id: ++id, method: 'tools/call', params: { name: 'browser', arguments: { action, ...args } } });
    const answer = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${token}` }, body });
    const told = await answer.text();
    const { result, error } = JSON.parse(told.startsWith('{') ? told : told.split('\n').filter((line) => line.startsWith('data: {')).at(-1).slice(6));
    return { text: result?.content?.filter((one) => one.type === 'text').map((one) => one.text).join('\n') ?? js(error), isError: !!error || result?.isError === true };
  };
  const numberOf = async (name, kind = 'button') => {
    const { text } = await agent('look');
    const found = new RegExp(`\\[(\\d+)\\] ${kind} \\\\?"${name}`).exec(text);
    if (!found) throw new Error(`no ${name} in ${text}`);
    return Number(found[1]);
  };
  const view = () => page.evaluate(`window.mc.browser.view(${js(thread.id)})`);
  const cardText = (card) => ui.text(tid(`approval-card-${card}`));
  const answers = async (card, option) => { await ui.click(`${tid(`approval-card-${card}`)} ${tid(`approval-option-${{ yes: 'allowOnce', no: 'deny' }[option]}`)}`); await ui.gone(tid(`approval-card-${card}`), 'the question'); };
  const boxOf = () => page.evaluate(`(() => { const r = document.querySelector(${js(tid('browser-page'))})?.getBoundingClientRect(); return r ? [r.x, r.y, r.width, r.height] : null; })()`);
  /** The window of the page, and where the one of the app begins. */
  const windows = async () => {
    const all = await desktop.ask('windows');
    const main = all.filter((one) => one.process === pid).sort((a, b) => b.place[2] * b.place[3] - a.place[2] * a.place[3])[0];
    const inside = await desktop.ask('children', main.window);
    const place = inside.findIndex((one) => one.class === 'UnimuxBrowser' && one.visible);
    const from = inside.find((one) => one.class === 'WRY_WEBVIEW').place;
    return { page: inside[place], input: inside.slice(place + 1).find((one) => one.class === 'Chrome_WidgetWin_1'), from, all: inside };
  };
  /** Both themes, with the page where it is. */
  const shots = async (name) => {
    for (const value of ['light', 'dark']) {
      await theme(value);
      await sleep(400);
      await page.evaluate(`(async () => {
        const box = document.querySelector(${js(tid('browser-page'))})?.getBoundingClientRect();
        const still = box && await window.mc.browser.still(${js(thread.id)});
        if (!still) return false;
        const img = document.createElement('img');
        img.id = 'check-page';
        img.src = URL.createObjectURL(new Blob([still.jpeg], { type: 'image/jpeg' }));
        Object.assign(img.style, { position: 'fixed', zIndex: 2147483647, pointerEvents: 'none', left: box.x + 'px', top: box.y + 'px', width: box.width + 'px', height: box.height + 'px' });
        await img.decode();
        document.documentElement.append(img);
        return true;
      })()`);
      console.log(`     ${await ui.shot(`browser-agent-${name}-${value}`)}`);
      await page.evaluate(`document.getElementById('check-page')?.remove(), true`);
    }
    await theme('light');
  };

  /** The switch of Settings, by a click; Settings stay open. */
  const toggleSetting = async () => {
    const isOn = () => page.evaluate(`document.querySelector('#settings-agent-browser')?.getAttribute('aria-checked') ?? null`);
    await ui.click(tid('rail-settings'));
    await sleep(600);
    await page.evaluate(`[...document.querySelectorAll('[role="tab"]')].find((el) => el.textContent === 'Działanie aplikacji').click(), true`);
    await ui.see('#settings-agent-browser', 'the setting');
    await page.evaluate(`document.querySelector('#settings-agent-browser').scrollIntoView({ block: 'center' }), true`);
    const before = await isOn();
    await ui.click('#settings-agent-browser');
    return [before, await until(async () => { const now = await isOn(); return now !== before && now; })];
  };

  // ---- nobody chose ----
  let done = await agent('open', { url: SHOP });
  expect(done.isError && done.text.includes('Settings >') && came.length === 0 && !(await view())?.tabs.length && !(await ui.has(CARD)), 'without the setting the tool refuses and says where it is switched on, and no page is opened', { done, came });
  const switched = await toggleSetting();
  expect(switched.join() === 'false,true', 'the setting is off by itself, and a click switches it on', switched);
  await shots('setting');
  await ui.click(tid('settings-close'));
  await ui.shown(thread.id);

  // ---- it opens a page ----
  let doing = agent('open', { url: SHOP });
  let card = await ui.request();
  expect((await cardText(card)).includes('chce otworzyć stronę z tego komputera: 127.0.0.1') && came.length === 0, 'the first page waits for a card in the chat, and nothing was fetched before the yes', { card: await cardText(card), came });
  await shots('open');
  await answers(card, 'yes');
  done = await doing;
  expect(!done.isError && done.text.includes('Paproć nefrolepis') && came.includes('GET /'), 'after the yes the agent reads the page', done);

  // ---- the panel has it in its place ----
  if (!(await ui.has(tid('browser')))) {
    if (!(await ui.has(tid('right-tab-browser')))) await ui.click(tid('titlebar-right-panel'));
    if (await ui.has(tid('right-start-browser'))) await ui.click(tid('right-start-browser')); else if (await ui.has(tid('right-tab-browser'))) await ui.click(tid('right-tab-browser'));
  }
  await ui.see(tid('browser-page'), 'the place of the page');
  for (const scale of [1, 1.5]) {
    await size(scale);
    const [box, at] = [await boxOf(), await windows()];
    const wanted = box && [at.from[0] + box[0] * scale, at.from[1] + box[1] * scale, box[2] * scale, box[3] * scale];
    expect(wanted && at.page && at.page.place.every((one, i) => Math.abs(one - wanted[i]) <= 1.5), `at ${scale * 100} % the page lies in its place`, { wanted, page: at.page?.place, all: at.all });
    await shots(`page-${scale * 100}`);
  }

  // ---- a button that sends ----
  for (const [name, path, option] of [['Zamów teraz', '/order', 'no'], ['Zapisz na później', '/save', 'yes']]) {
    const element = await numberOf(name);
    doing = agent('click', { element });
    card = await ui.request();
    const words = await cardText(card);
    expect(words.includes('chce wysłać dane na 127.0.0.1') && words.includes(name) && !came.includes(`POST ${path}`), `"${name}" sends, so it asks and nothing left yet`, { words, came });
    if (option === 'no') { await size(1); await shots('send'); }
    await answers(card, option);
    done = await doing;
    await sleep(500);
    const wasSent = came.includes(`POST ${path}`);
    if (option === 'yes') expect(!done.isError && wasSent && done.text.includes('Zapisane na liście'), 'a yes sends it, and the agent sees the next page', { done, came });
    else expect(done.isError && !wasSent, 'a no sends nothing, and the agent hears it', { done, came });
  }

  // ---- the user takes the page, presses in it and gives it back ----
  doing = agent('open', { url: SHOP });
  done = await doing;
  expect(!done.isError, 'the same site is not asked about again', done);
  // What the page sent before had nothing of the agent in it, and was allowed.
  const before = came.length;
  done = await agent('type', { element: await numberOf('Notatka', 'textbox'), text: 'lubi cień' });
  expect(!done.isError, 'the agent types a note', done);
  await ui.see(tid('browser-take'), 'the way to take the page');
  await ui.click(tid('browser-take'));
  await ui.see(tid('browser-give-back'), 'the page is the user\'s');
  const bar = await until(async () => { const words = await ui.text(tid('browser-bar')); return words.includes('Na stronie jest tekst wpisany przez agenta.') && words; });
  expect(bar && !came.slice(before).includes('POST /kept'), 'the user reads that the page has a text of the agent, and nothing of it left', { bar: await ui.text(tid('browser-bar')), came });
  let isDone = false;
  doing = agent('look').finally(() => { isDone = true; });
  for (const scale of [1, 1.5]) {
    await size(scale);
    const { page: there, input } = await windows();
    const [x, y] = [Math.round(there.place[2] / 2), 60];
    const before = came.length;
    await desktop.ask('click', input.window, x, y);
    const word = await until(() => came.slice(before).find((one) => one.startsWith('GET /pressed')));
    const told = new URLSearchParams(word?.split('?')[1]);
    expect(word && Math.abs(told.get('x') * scale - x) <= 2 && Math.abs(told.get('y') * scale - y) <= 2 && Number(told.get('scale')) === scale, `at ${scale * 100} % a press of the user lands where they pointed`, { word, x, y, input });
  }
  expect(await until(() => came.includes('POST /kept')), 'after a press of the user the page sends without a question', came);
  // Keys that come by messages have no Ctrl, so the palette is on a key of its own here.
  const pressKey = async (key) => { const { input } = await windows(); await desktop.ask('post', input.window, 0x100, key, 1); await desktop.ask('post', input.window, 0x101, key, 0xc0000001 | 0); };
  const isOpen = () => page.evaluate('window.__mc.useStore.getState().ui.palette === true');
  /** Which window has the keyboard: the page's or the app's. */
  const hasPage = async () => { const { page: there, all } = await windows(); const { focus } = await desktop.ask('keys', there.window); return all.slice(0, all.findIndex((one) => one.class === 'WRY_WEBVIEW')).some((one) => one.window === focus && one.place.join() === there.place.join()); };
  expect(await hasPage(), 'after the press the page has the keyboard');
  await pressKey(0x77);
  expect(await until(isOpen) && !(await hasPage()), 'a shortcut of the app pressed in the page opens the palette, and the window has the keyboard');
  await ui.press('Escape', 27);
  await until(async () => !(await isOpen()));
  await size(1);
  await page.evaluate(`document.querySelector(${js(tid('browser-page'))}).focus(), true`);
  expect(await until(hasPage), 'the keyboard goes into the page from the panel');
  // The keys go to the window of the page by its number: once it has given the keyboard back, another one would bring it there again.
  for (let i = 0; i < 4 && await hasPage(); i++) { await pressKey(0x09); await sleep(300); }
  const after = await page.evaluate(`({ id: document.activeElement?.dataset.testid ?? document.activeElement?.tagName, isPage: document.activeElement?.dataset.testid === 'browser-page' })`);
  expect(!(await hasPage()) && !after.isPage && after.id !== 'BODY', 'Tab leaves the page at its end for the next button of the panel', after);
  expect(!isDone, 'the agent waits while the user has the page');
  await size(1);
  await shots('taken');
  await ui.click(tid('browser-give-back'));
  done = await doing;
  expect(!done.isError && done.text.includes('Zielona Szklarnia'), 'given back, the agent goes on', done);

  // ---- texts of the agent: who may send them ----
  /** Says yes to each question of `doing` but `no(words)`, and gives what they said with the answer. */
  const through = async (doing, no = () => false) => {
    const asked = [];
    let end = null;
    doing.then((one) => { end = one; });
    for (let last = null; ;) {
      const next = await until(async () => end ? 'over' : page.evaluate(`[...document.querySelectorAll(${js(CARD)})].filter((one) => one.offsetParent !== null).map((one) => one.dataset.testid.slice(14)).find((one) => one !== ${js(last)}) ?? null`), 40000);
      if (!next) throw new Error(`neither a question nor an end after ${js(asked)}`);
      if (next === 'over') return { ...end, asked };
      last = await ui.request();
      const words = await cardText(last);
      asked.push(words);
      await answers(last, no(words) ? 'no' : 'yes');
    }
  };
  const sends = (words) => words.includes('chce wysłać dane na 127.0.0.1');
  const pointAt = async ([x, y]) => { const { input } = await windows(); await desktop.ask('click', input.window, x, y); await sleep(200); };
  /** The agent fills in the login and hands the page over. */
  const signsIn = async () => {
    done = await through(agent('open', { url: `${SHOP}login` }));
    done = await through(agent('type', { element: await numberOf('Login', 'textbox'), text: 'jan-z-lasu' }));
    expect(!done.isError, 'the agent types the login', done);
    doing = agent('handOver', { reason: 'signIn' });
    await until(async () => (await view())?.holder === 'asked');
    await ui.click(tid('browser-take'));
    await until(async () => (await view())?.holder === 'user');
  };
  await signsIn();
  await pointAt(PASSWORD);
  for (const key of 'SEKRET') { await pressKey(key.charCodeAt(0)); await sleep(60); }
  await pointAt(SIGN_IN);
  await until(() => bodies['/signin']);
  const [signedIn, wasAsked] = [new URLSearchParams(bodies['/signin']), await ui.has(CARD)];
  expect(signedIn.get('login') === 'jan-z-lasu' && signedIn.get('password')?.toLowerCase() === 'sekret' && !wasAsked, 'the user types the password and signs in: it goes out with the login of the agent, without a question', { body: bodies['/signin'], wasAsked });
  await ui.click(tid('browser-give-back'));
  done = await through(doing);
  expect(!done.isError && !/sekret/i.test(done.text), 'the agent goes on, and hears nothing of the password', done);

  await signsIn();
  await sleep(300);
  waiting.splice(0).forEach((one) => one.end('now'));
  const told = await until(async () => { const words = await ui.text(tid('browser-bar')); return words.includes('Strona chciała coś wysłać bez Twojego kliknięcia. Nie wysłano.') && words; });
  expect(told && !came.includes('POST /unasked'), 'the page sends the login without a touch of the user: refused, and the panel says it', { bar: await ui.text(tid('browser-bar')), came: came.slice(-4) });
  await shots('refused');
  await ui.click(tid('browser-give-back'));
  await through(doing, sends);

  await through(agent('open', { url: `${SHOP}drafts` }));
  const drafts = [];
  for (const [name, text] of [['Temat', 'pierwszy-szkic'], ['Treść', 'drugi-szkic']]) {
    await through(agent('type', { element: await numberOf(name, 'textbox'), text })).then(({ asked }) => drafts.push(asked));
    // The field says it only when it is left.
    await through(agent('press', { key: 'Tab' })).then(({ asked }) => drafts.at(-1).push(...asked));
    expect(await until(() => bodies['/draft'] === text), `after the yes "${text}" goes out`, bodies);
  }
  const [first, second] = drafts.map((asked) => asked.filter(sends));
  expect(first.length === 1 && first[0].includes('pierwszy-szkic') && !first[0].includes('drugi-szkic'), 'the first text is asked about', drafts);
  expect(second.length === 1 && second[0].includes('pierwszy-szkic') && second[0].includes('drugi-szkic'), 'after a yes a second text asks again and the card shows both', drafts);

  done = await through(agent('go', { to: 'reload' }), sends);
  if (!done.asked.some(sends)) done = await through(agent('look'), sends);
  expect(done.asked.some(sends) && !came.includes('POST /remembered'), 'the page is loaded again with the text it remembers: that is held, and a no keeps it here', { done, came: came.slice(-4) });

  done = await through(agent('open', { url: LETTER }), () => true);
  expect(done.isError && done.asked.length === 1 && done.asked[0].includes(LETTER), 'an address on a site where the user is signed in: the card shows all of it', done);

  // ---- stop ----
  doing = agent('wait', { seconds: 25 });
  await sleep(700);
  const began = Date.now();
  await ui.click(tid('browser-stop'));
  done = await doing;
  expect(done.isError && Date.now() - began < 2000, '"Zatrzymaj" ends what the agent does at once', { done, ms: Date.now() - began });
  done = await agent('look');
  expect(done.isError && (await view())?.isStopped === true, 'and it has nothing until the user writes', done);
  await shots('stopped');

  // ---- the setting ----
  await toggleSetting();
  done = await agent('open', { url: SHOP });
  expect((await view())?.tabs.length > 0 && done.isError && done.text.includes('Settings >'), 'switched off, the agent has no browser and hears where it is switched on, and the pages are the user\'s', { done, view: await view() });
}

async function until(ask, ms = 8000) {
  for (const end = Date.now() + ms; ; await sleep(100)) {
    const answer = await ask();
    if (answer || Date.now() > end) return answer;
  }
}

const began = Date.now();
try {
  await main();
} catch (e) {
  problems.push(String(e));
  console.log(`FAIL ${e.stack}`);
} finally {
  desktop?.close();
  if (child && await waitExit(child, 5000) === null) killTree(child);
  server.close();
  server.closeAllConnections();
  await sleep(500);
  await removeScratch(root);
}
console.log(`${problems.length ? `\n${problems.length} problems` : '\nall good'}, ${Math.round((Date.now() - began) / 1000)} s`);
process.exit(problems.length ? 1 : 0);
