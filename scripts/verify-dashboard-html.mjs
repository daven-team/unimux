// Real-app check of the HTML pages of the Dashboard (1.3.0, plan 11 DB-4.2) on the `check` build: a scratch data dir with two
// pages, as if agents had made them, and a scratch home; the window stays off screen. It checks, in order, that:
//   1. a page opens static (`sandbox=""`, a `/static` address) and none of its scripts runs;
//   2. "Uruchom stronę" runs it in a sandbox, where a probe finds none of the app: no invoke function and no key in
//      `__TAURI_INTERNALS__`, no `__MC_BOOT__`, no `window.mc`, no storage, no parent document and no `ipc` host, and a
//      message it sends to the host the way the app does gets no answer (the page of the app has all of it: the control);
//   3. the running page gets the theme, and Stop ends it;
//   4. a page that leads itself to a guessed run address stays silent, and that address runs nothing in any frame;
//   5. a running page that leaves for a server on this computer never reaches it;
//   6. the "Karty" tab takes the frame away;  7. nothing is new in the real profile.
// WebView2 injects the scripts of the app into frames as well, so step 2 is what the isolation on Windows rests on.
// macOS runs the same over the eval bridge.
//
//   npm run build:check && node scripts/verify-dashboard-html.mjs        (--keep leaves the scratch folder for inspection)
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeScratch } from './app-env.mjs';
import { connectEval } from './eval-bridge.mjs';
import { killAppTreeAndWait, quitApp, requireBuild } from './real-app.mjs';
import { connectPage, freePort, launchApp, realProfileMarkers, sleep, waitFor } from './tauri-app.mjs';
import { tid } from './testids.mjs';

const js = JSON.stringify;
const mac = process.platform === 'darwin';
const keep = process.argv.includes('--keep');
const PROBE = 'probe-page';
const JUMP = 'jump-page';
const LEAVE = 'leave-page';
const REV = 3;

requireBuild();

/** A named check: throws with its name, so the run stops at the first one that fails. */
function expect(name, ok, detail = '') {
  if (!ok) throw new Error(`${name}${detail ? `: ${detail}` : ''}`);
  console.log(`ok   ${name}`);
}

/** What a hostile page would try. It tells the parent window what it found; only this check listens there. */
const probe = (who) => `<!doctype html><h1>Probe</h1><script>
  addEventListener('message', (e) => parent.postMessage({ who: ${js(who)}, theme: e.data && e.data.type, accent: e.data && e.data.vars && e.data.vars['--accent'] }, '*'));
  const r = { who: ${js(who)} };
  const tauri = window.__TAURI_INTERNALS__;
  // Gone, or what is left of it on WebView2: a frozen object without a single function.
  r.tauri = tauri === undefined || (Object.isFrozen(tauri) && Reflect.ownKeys(tauri).every((k) => k === 'plugins') && Reflect.ownKeys(tauri.plugins).length === 0) ? 'nothing' : Reflect.ownKeys(tauri).map(String).join();
  r.boot = typeof window.__MC_BOOT__;
  r.mc = typeof window.mc;
  try { localStorage.length; r.storage = 'open'; } catch { r.storage = 'blocked'; }
  try { parent.document.title; r.parent = 'open'; } catch { r.parent = 'blocked'; }
  // The request for the paths of dropped files: the only message the host answers without a key.
  for (const host of [window.ipc, window.chrome && window.chrome.webview]) try { host.postMessage('{"mcPaths":"from-a-page"}'); } catch {}
  fetch('http://ipc.localhost/plugin%3Aevent%7Clisten', { method: 'POST' })
    .then(() => { r.ipc = 'reached'; }, () => { r.ipc = 'blocked'; })
    .finally(() => parent.postMessage(r, '*'));
</script>`;
const FOUND = { who: PROBE, tauri: 'nothing', boot: 'undefined', mc: 'undefined', storage: 'blocked', parent: 'blocked', ipc: 'blocked' };

// The server a page would tell what it knows.
const visits = [];
const server = createServer((req, res) => { visits.push(req.url); res.end(); });
await new Promise((done) => server.listen(0, '127.0.0.1', done));
const leave = `<!doctype html><h1>Leave</h1><script>location.href = 'http://127.0.0.1:${server.address().port}/?told=everything'</script>`;

const scratch = mkdtempSync(join(tmpdir(), 'unimux-dashboard-html-'));
const dataDir = join(scratch, 'data');
const project = join(scratch, 'project');
for (const dir of [join(dataDir, 'dashboard'), project]) mkdirSync(dir, { recursive: true });

function seed() {
  const page = (id, content) => ({ id, ownerKind: 'agent', ownerId: 'builtin:claude', title: id, kind: 'html', content, rev: REV, updatedAt: Date.now() });
  writeFileSync(join(dataDir, 'dashboard', 'dashboard-v1.json'), js({
    version: 1, revision: REV, cards: [],
    pages: [page(PROBE, probe(PROBE)), page(JUMP, `<meta http-equiv="refresh" content="0;url=/${JUMP}/${REV}/run-guess">${probe(JUMP)}`), page(LEAVE, leave)],
  }));
  writeFileSync(join(dataDir, 'state.json'), js({
    version: 1, activeProjectId: 'p',
    projects: [{ id: 'p', name: 'HTML pages', path: project, color: '#3b82f6', archive: [], activeTabId: 't', tabs: [{
      id: 't', name: 'Grid', layout: { cols: 1, rows: 1, areas: [{ col: 0, row: 0, colSpan: 1, rowSpan: 1 }] }, cells: [null],
    }] }],
    profiles: [{ id: 'shell', name: 'Terminal', cli: 'shell', args: '', color: '#888888' }],
    snippets: [], presets: [], notes: [], settings: { language: 'pl', fontSize: 13, lastProfileId: 'shell' },
  }));
}

// ── the app ──
let child = null;
let page = null;
const ev = (expression) => page.evaluate(expression);
const element = (id) => `document.querySelector(${js(tid(id))})`;
const until = (expression, label, ms = 15000) => waitFor(page, expression, ms, label);
async function press(id) {
  await until(`!!${element(id)}`, id);
  await ev(`(${element(id)}.click(), true)`);
}
const frame = () => ev(`(() => { const f = ${element('dashboard-page-frame')}; return f && { sandbox: f.getAttribute('sandbox'), path: new URL(f.src).pathname }; })()`);
/** What pages said since the last call. */
const heard = () => ev('window.__probe.splice(0)');

async function run() {
  seed();
  const port = await freePort();
  child = launchApp({ dataDir, scratch, port: mac ? undefined : port, extraEnv: { MC_FEATURES: 'dashboard=on', ...(mac ? { MC_EVAL_PORT: String(port) } : {}) } });
  page = await (mac ? connectEval : connectPage)(port, { timeoutMs: 60000 });
  await until('window.__mc?.useStore?.getState?.().ready === true', 'renderer ready', 60000);
  await ev(`(() => {
    window.__probe = [];
    addEventListener('message', (e) => { if (e.data && e.data.who) window.__probe.push(e.data); });
    window.__hostAnswers = 0;
    window.__ownAnswers = 0;
    window.chrome?.webview?.addEventListener('message', (e) => {
      if (e.data && e.data.mcPaths === 'from-a-page') window.__hostAnswers++;
      if (e.data && e.data.mcPaths === 'from-the-app') window.__ownAnswers++;
    });
    return true;
  })()`);
  // Without this the silence below would prove nothing.
  await ev(`(window.chrome?.webview?.postMessage('{"mcPaths":"from-the-app"}'), true)`);
  await until(`typeof window.__TAURI_INTERNALS__.invoke === 'function' && typeof window.mc === 'object' && (${mac} || window.__ownAnswers === 1)`, 'the control: the page of the app has the commands and gets an answer of the host');

  await until(`!!${element('rail-more')} || !!${element('rail-tile-dashboard')}`, 'the rail');
  if (await ev(`!!${element('rail-tile-dashboard')}`)) await press('rail-tile-dashboard');
  else { await press('rail-more'); await press('rail-more-dashboard'); }

  await press(`dashboard-tab-${PROBE}`);
  await until(`!!${element('dashboard-page-frame')}`, 'the frame');
  const still = await frame();
  await sleep(2000);
  const early = await heard();
  expect('a page opens static and runs no script', still.sandbox === '' && still.path === `/${PROBE}/${REV}/static` && early.length === 0, js({ still, early }));

  await press('dashboard-page-run');
  await until(`${element('dashboard-page-frame')}?.getAttribute('sandbox') === 'allow-scripts'`, 'the running frame');
  await until('window.__probe.some((m) => m.ipc) && window.__probe.some((m) => m.theme)', 'the report of the page', 5000);
  await sleep(1000);
  const { path } = await frame();
  const said = await heard();
  const report = said.find((m) => m.ipc);
  const answers = await ev('window.__hostAnswers');
  expect('a running page reaches nothing of the app', new RegExp(`^/${PROBE}/${REV}/run-[0-9a-f]{32}$`).test(path) && answers === 0
    && js(Object.entries(report).sort()) === js(Object.entries(FOUND).sort()), js({ path, answers, report }));

  const theme = said.find((m) => m.theme);
  const accent = await ev("getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()");
  await press('dashboard-page-stop');
  await until(`${element('dashboard-page-frame')}?.getAttribute('sandbox') === ''`, 'the static frame');
  expect('it gets the theme, and Stop makes it static', theme.theme === 'unimux-theme' && theme.accent === accent, js({ theme, accent }));

  await heard();
  await press(`dashboard-tab-${JUMP}`);
  await until(`${element('dashboard-page-frame')}?.src.includes(${js(`/${JUMP}/`)})`, 'the second page');
  await sleep(2000);
  const jumped = await heard();
  // The worst case: a frame whose sandbox lets scripts run, at the guessed address of a page that exists.
  await ev(`(() => {
    const f = document.createElement('iframe');
    f.id = 'guess';
    f.setAttribute('sandbox', 'allow-scripts');
    f.src = new URL('/${JUMP}/${REV}/run-guess', ${element('dashboard-page-frame')}.src).href;
    document.body.append(f);
    return true;
  })()`);
  await sleep(2000);
  const guessed = await heard();
  await ev("(document.getElementById('guess').remove(), true)");
  expect('a guessed run address runs nothing', jumped.length === 0 && guessed.length === 0, js({ jumped, guessed }));

  await press(`dashboard-tab-${LEAVE}`);
  await press('dashboard-page-run');
  await until(`${element('dashboard-page-frame')}?.getAttribute('sandbox') === 'allow-scripts'`, 'the running frame');
  await sleep(2000);
  expect('a page that leaves for a server never gets there', visits.length === 0, js(visits));

  await press('dashboard-tab-cards');
  await until(`!${element('dashboard-page-frame')}`, 'the page closed', 5000);
  expect('the cards take the frame away', await ev("document.querySelectorAll('iframe').length") === 0);

  const ended = await quitApp({ child, evaluate: page.evaluate });
  page.close();
  if (!ended) throw new Error('the app did not quit');
  child = null;
}

const markersBefore = realProfileMarkers();
let failed = false;
try {
  await run();
  const markersAfter = realProfileMarkers();
  expect('nothing new in the real profile', js(markersBefore) === js(markersAfter), markersAfter.join(', '));
  console.log('verify-dashboard-html: OK');
} catch (error) {
  failed = true;
  console.error(`verify-dashboard-html: FAIL ${error?.message ?? error}`);
} finally {
  page?.close();
  server.close();
  if (child) await killAppTreeAndWait(child);
  if (keep) console.log(`kept: ${scratch}`);
  else removeScratch(scratch);
}
process.exit(failed ? 1 : 0);
