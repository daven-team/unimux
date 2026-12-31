// The page of the update window (resources/update-splash) in every state, language and theme, in a browser nobody sees: a picture
// of each, and a check that all of its words fit into the window. No app, no update: the page gets made-up states.
//
//   node scripts/verify-update-page.mjs [--out <folder>] [--languages pl,de] [--scale 1.5] [--calm] [--cost] [--page <folder> --size 440x200]
//
// --out writes the pictures (without it only the check runs), --calm asks for less motion, --cost measures how much of a core the
// moving faces take, drawn without a graphics card like in the update window. --page: another version of the page, to compare.
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { browserPath } from './gen-faces.mjs';
import { connectPage, freePort, killTree, sleep, waitExit } from './tauri-app.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const option = (name) => { const at = process.argv.indexOf(`--${name}`); return at < 0 ? undefined : process.argv[at + 1]; };
const out = option('out');
const scale = Number(option('scale') ?? 1);
const languages = (option('languages') ?? 'pl,en,de,es,fr,pt').split(',');
const folder = resolve(root, option('page') ?? 'resources/update-splash');
const isCalm = process.argv.includes('--calm');
if (out) mkdirSync(out, { recursive: true });

const { runnerImport } = await import('vite');
const { translate } = (await runnerImport(join(root, 'src/shared/i18n.ts'), { configFile: false, logLevel: 'silent', root })).module;
const [, width, height] = (option('size') ? /(\d+)x(\d+)/.exec(option('size')) : /SIZE: \(f64, f64\) = \((\d+)\.0, (\d+)\.0\)/.exec(readFileSync(join(root, 'src-tauri/crates/unimux-app/src/update_window.rs'), 'utf8'))).map(Number);

const STAY = 'Nie wyłączaj komputera. unimux uruchomi się automatycznie.';
const TITLE = ['Aktualizacja do wersji {version}', { version: '1.3.1' }];
/** As update_gate.rs and update_window.rs say them: the state with the keys of its texts. */
const STATES = {
  checking: { stage: 'checking', percent: 0, title: ['Sprawdzanie aktualizacji…'], versions: '1.3.0', hint: 'Zajmie to tylko chwilę.' },
  ask: { stage: 'ask', percent: 0, message: 'Zainstalować ją teraz?', title: ['Dostępna nowa wersja {version}', { version: '1.3.1' }], hint: '„Później” uruchamia obecną wersję. Zainstalujesz ją przyciskiem na górnym pasku.', primary: 'Zainstaluj teraz', secondary: 'Później' },
  downloading: { stage: 'downloading', percent: 64, message: 'Pobieranie aktualizacji…', hint: 'Nowe części już do nas jadą.', slow: 'Łącze zwolniło. Czekamy na resztę.' },
  'downloading-slow': { stage: 'downloading', percent: 64, message: 'Pobieranie aktualizacji…', hint: 'Łącze zwolniło. Czekamy na resztę.' },
  handover: { stage: 'downloading', percent: 100, message: 'Przygotowanie aktualizacji…', hint: STAY, closable: false },
  failed: { stage: 'failed', percent: 0, message: 'Aktualizacja nie powiodła się - uruchamiam obecną wersję', hint: 'Możesz spróbować ponownie przyciskiem na górnym pasku.', closable: false },
  preparing: { stage: 'preparing', percent: 5, message: 'Przygotowanie aktualizacji…', hint: STAY },
  closing: { stage: 'closing', percent: 12, message: 'Zamykanie unimux…', hint: 'Siatki i rozmowy wrócą po starcie.' },
  'closing-long': { stage: 'closing', percent: 16, message: 'Czekam na zamknięcie unimux…', hint: STAY },
  installing: { stage: 'installing', percent: 52, message: 'Instalowanie nowej wersji…', hint: STAY },
  'installing-asks': { stage: 'installing', percent: 38, message: 'Czekam na instalator. Jeśli Windows poprosi o zgodę, potwierdź ją.', hint: STAY },
  'installing-long': { stage: 'installing', percent: 78, message: 'Instalacja trwa dłużej niż zwykle - to może jeszcze chwilę potrwać…', hint: STAY, after: 90_000 },
  background: { stage: 'installing', percent: 52, message: 'Aktualizacja trwa dalej w tle', closable: false },
  launching: { stage: 'launching', percent: 95, message: 'Uruchamianie unimux…', hint: 'Ostatnia część jest na miejscu.' },
  done: { stage: 'done', percent: 100, message: 'Gotowe - uruchamiam nową wersję', hint: 'Wszystko na miejscu. Miłej pracy!' },
  timeout: { stage: 'error', percent: 62, message: 'Aktualizacja trwa dłużej niż zwykle', detail: 'Możesz uruchomić unimux ręcznie.', before: 'installing' },
  error: { stage: 'error', percent: 40, message: 'Nie udało się zainstalować aktualizacji.', detail: 'Możesz uruchomić unimux ręcznie.', before: 'preparing' },
};
const spoken = (language, { title = TITLE, versions = '1.3.0 → 1.3.1', before, after, ...state }) => ({
  versions, ...Object.fromEntries(Object.entries(state).map(([key, value]) => [key, typeof value === 'string' && key !== 'stage' ? translate(language, value) : value])), title: translate(language, ...title),
});

const TYPES = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.woff2': 'font/woff2', '.webp': 'image/webp' };
/** Every file where the app has it. */
function fileOf(path) {
  const face = /^\/desk\/faces\/\w+\/([\w-]+\.webp)$/.exec(path)?.[1];
  if (face) return join(root, 'resources/faces', face);
  const own = path.replace(/^\/update-splash\//, '');
  return join(/^fonts/.test(own) ? join(root, 'src/renderer/src/theme') : folder, own);
}
const server = createServer((request, response) => {
  const file = fileOf(new URL(request.url, 'http://x').pathname);
  if (!existsSync(file)) { response.writeHead(404).end(); return; }
  response.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'text/plain' }).end(readFileSync(file));
});
await new Promise((done) => { server.listen(0, '127.0.0.1', done); });

const BRIDGE = (language) => `window.updateSplash = { init: () => Promise.resolve(${JSON.stringify({ title: '', hint: '', fromVersion: '1.3.0', version: '1.3.1', open: translate(language, 'Uruchom unimux'), close: translate(language, 'Zamknij') })}), onState: (cb) => { window.show = cb; }, close() {}, open() {} };`;
/** What sticks out of the window or lies over something else. */
const MISFITS = `(() => {
  const seen = ['versions', 'title', 'status', 'hint', 'close', 'open', 'dismiss'].map((id) => document.getElementById(id)).filter((el) => el.textContent.trim() || el.id === 'dismiss').map((el) => ({ id: el.id, box: el.getBoundingClientRect(), own: el.parentElement.getBoundingClientRect() })).filter(({ box, own }) => Math.min(box.width, box.height, own.width, own.height) > 1);
  const found = seen.filter(({ box }) => box.left < 16 || box.right > innerWidth - 8 || box.top < 4 || box.bottom > innerHeight - 16).map(({ id }) => id + ' is out of the window');
  for (const [i, one] of seen.entries()) for (const other of seen.slice(i + 1)) if (one.box.left < other.box.right && other.box.left < one.box.right && one.box.top < other.box.bottom && other.box.top < one.box.bottom) found.push(one.id + ' lies over ' + other.id);
  return found;
})()`;

const profile = mkdtempSync(join(tmpdir(), 'unimux-update-page-'));
const port = await freePort();
const child = spawn(browserPath(), ['--headless=new', '--disable-gpu', `--user-data-dir=${profile}`, `--remote-debugging-port=${port}`, '--no-first-run', '--no-default-browser-check', 'about:blank'], { stdio: 'ignore', windowsHide: true });
const problems = [];
let page;
try {
  let target;
  for (let i = 0; i < 100 && !target; i++) {
    await sleep(100);
    target = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json()).then((all) => all.find((t) => t.type === 'page')).catch(() => undefined);
  }
  page = await connectPage(port, { match: target?.id });
  page.onEvent(({ method, params }) => { if (method === 'Runtime.exceptionThrown') problems.push(`the page fails: ${params.exceptionDetails.exception?.description}`); });
  await page.send('Runtime.enable');
  await page.send('Page.enable');
  await page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: scale, mobile: false });
  const open = async (language, theme, state) => {
    await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }, { name: 'prefers-reduced-motion', value: isCalm ? 'reduce' : 'no-preference' }] });
    const { identifier } = await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `${BRIDGE(language)} const real = performance.now.bind(performance); performance.now = () => real() + (window.later ?? 0);` });
    await page.send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/update-splash/index.html` });
    for (let i = 0; i < 100 && !await page.evaluate(`document.readyState === 'complete' && !!window.show && document.getElementById('close').textContent !== ''`); i++) await sleep(20);
    await page.send('Page.removeScriptToEvaluateOnNewDocument', { identifier });
    if (state.before) await page.evaluate(`show(${JSON.stringify(spoken(language, STATES[state.before]))})`);
    await page.evaluate(`show(${JSON.stringify(spoken(language, state))}); window.later = ${state.after ?? 0}; document.fonts.ready.then(() => 0)`);
  };
  if (process.argv.includes('--cost')) {
    const { webSocketDebuggerUrl } = await fetch(`http://127.0.0.1:${port}/json/version`).then((r) => r.json());
    const browser = new WebSocket(webSocketDebuggerUrl);
    await new Promise((done) => { browser.onopen = done; });
    // The page and the process that draws; the rest is the browser looking after itself.
    const cpu = () => new Promise((done) => {
      browser.onmessage = ({ data }) => done(JSON.parse(data).result.processInfo.filter(({ type }) => type === 'renderer' || type === 'GPU'));
      browser.send(JSON.stringify({ id: 1, method: 'SystemInfo.getProcessInfo' }));
    });
    await sleep(6000);
    for (const name of ['installing', 'checking', 'timeout']) {
      await open('pl', 'dark', STATES[name]);
      // Those that come to rest have done so by then.
      await sleep(name === 'installing' ? 1500 : 19_000);
      const [before, from] = [await cpu(), performance.now()];
      await sleep(10_000);
      // Only what was there all the time: the page before leaves a process that ends a little later.
      const spent = (await cpu()).reduce((sum, { id, cpuTime }) => sum + cpuTime - (before.find((one) => one.id === id)?.cpuTime ?? cpuTime), 0);
      console.log(`${name}: ${(spent / (performance.now() - from) * 100_000).toFixed(1)} % of a core`);
    }
    browser.close();
  } else {
    for (const language of languages) for (const theme of out ? ['dark', 'light'] : ['dark']) for (const [name, state] of Object.entries(STATES)) {
      await open(language, theme, state);
      if (out) await sleep(state.after ? 2600 : 1100);
      problems.push(...(await page.evaluate(MISFITS)).map((what) => `${language} ${name}: ${what}`));
      if (!out) continue;
      const { data } = await page.send('Page.captureScreenshot', { format: 'png' });
      writeFileSync(join(out, `${[name, theme, language !== 'pl' && language, isCalm && 'calm', scale !== 1 && `${scale * 100}`].filter(Boolean).join('-')}.png`), Buffer.from(data, 'base64'));
    }
  }
} finally {
  // Edge starts itself anew and leaves the process that was started, so it is asked to go.
  if (page) await page.send('Browser.close').catch(() => undefined);
  else killTree(child);
  await waitExit(child, 5000);
  server.close();
  rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
for (const problem of problems) console.error(`FAIL ${problem}`);
console.log(problems.length === 0 ? `ok: ${Object.keys(STATES).length} states in ${languages.length} languages at ${width}x${height}` : `${problems.length} problems`);
process.exitCode = problems.length === 0 ? 0 : 1;
