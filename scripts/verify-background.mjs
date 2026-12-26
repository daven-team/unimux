// The app without its window in the real app (Windows, check build, offscreen, scratch data and home): the icon, the computer
// that stays awake and the start with the system are recorded, never done.
//   A. The window goes to the background and comes back; the icon, its menu and what a hidden page costs.
//   B. The browser process ends: the page is built again, hidden as it was, and a terminal still answers.
//   C. A start with --background after an update: no window, the record of the update gone, no terminal yet; then it is opened.
//
//   npm run build:check && node scripts/verify-background.mjs
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { noPrograms, removeScratch } from './app-env.mjs';
import { appVersion, bridgeCall } from './real-app.mjs';
import { connectPage, freePort, killTree, launchApp, sleep, waitExit, waitFor } from './tauri-app.mjs';

if (process.platform !== 'win32') throw new Error('verify-background is Windows only');
const js = JSON.stringify;
const CPU_SECONDS = 20;
const CPU_LIMIT = 0.5;
let failed = false;
const check = (name, ok, detail = '') => { failed ||= !ok; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` - ${detail}` : ''}`); };

/** Asks until `ready(answer)` is true; the last answer either way. A page that is away does not answer. */
async function until(ask, ready, timeoutMs = 20000) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const answer = await ask().catch(() => null);
    if ((answer !== null && ready(answer)) || Date.now() > end) return answer;
    await sleep(150);
  }
}

const scratch = mkdtempSync(join(tmpdir(), 'unimux-background-'));
const dataDir = join(scratch, 'data');
mkdirSync(dataDir, { recursive: true });
const gate = join(dataDir, 'update-gate.json');
const put = (name, value) => writeFileSync(join(dataDir, name), js(value));

let child = null;
class App {
  static async start(args = []) {
    const app = new App();
    app.port = await freePort();
    child = launchApp({ dataDir, scratch, port: app.port, args, extraEnv: noPrograms() });
    app.child = child;
    await app.connect();
    return app;
  }
  async connect() {
    this.page?.close();
    this.page = await connectPage(this.port, { timeoutMs: 45000 });
    await waitFor(this.page, 'window.__mc?.useStore?.getState?.().ready === true', 45000, 'the page');
  }
  ask(op, args) { return bridgeCall(this.page.evaluate, op, args); }
  background(args) { return this.ask('background', args); }
  look(ready, timeoutMs) { return until(() => this.background(), ready, timeoutMs); }
  shown() { return this.page.evaluate('window.mc.windowControls.isShown()'); }
  async quit() {
    await this.background({ choose: 'tray-quit' }).catch(() => undefined);
    return waitExit(this.child, 25000);
  }
}

/** Processor time of the app and of every process below it, in seconds. */
function processorTime(pid) {
  const script = `$all = Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, KernelModeTime, UserModeTime
$ids = @(${Number(pid)}); do { $n = $ids.Count; $ids = @($ids + ($all | Where-Object { $ids -contains $_.ParentProcessId } | ForEach-Object { $_.ProcessId }) | Select-Object -Unique) } while ($ids.Count -gt $n)
($all | Where-Object { $ids -contains $_.ProcessId } | ForEach-Object { $_.KernelModeTime + $_.UserModeTime } | Measure-Object -Sum).Sum`;
  return Number(execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', windowsHide: true })) / 1e7;
}

/** The browser process of the app this script started: the one WebView2 child of it that is no helper of another. */
function browserPid(pid) {
  const script = `(Get-CimInstance Win32_Process -Filter "ParentProcessId = ${Number(pid)} AND Name = 'msedgewebview2.exe'" | Where-Object { $_.CommandLine -notmatch '--type=' }).ProcessId`;
  return Number(execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', windowsHide: true }).trim());
}

async function hidesAndShows() {
  const app = await App.start();
  let now = await app.background();
  check('the window is open and unimux is allowed to stay: the icon is there', !now.isAway && now.icon?.entries[0]?.id === 'tray-open', js(now));
  check('nobody works: the computer may sleep', now.awake === null);
  await app.ask('close');
  now = await app.look((n) => n.isAway && !n.isShown);
  check('closing the window puts unimux in the background', now?.isAway && !now.isShown && app.child.exitCode === null, js(now));
  check('the page knows', await until(() => app.shown(), (shown) => shown === false) === false);
  check('at most six entries, and the last one ends unimux', now.icon.entries.filter((e) => e.id).length <= 6 && now.icon.entries.at(-1).id === 'tray-quit', js(now.icon));
  const told = await until(() => app.ask('toasts'), (list) => list.length > 0);
  await app.background({ choose: 'tray-open' });
  now = await app.look((n) => !n.isAway && n.isShown);
  check('the icon opens the window', now && !now.isAway && now.isShown);
  check('the page knows again', await until(() => app.shown(), (shown) => shown === true) === true);
  await app.ask('close');
  await app.look((n) => n.isAway);
  check('it says once where it went', told?.length === 1 && (await app.ask('toasts')).length === 1, js(told));

  // Without a place for the icon there is another way back.
  await app.background({ choose: 'tray-open' });
  await app.look((n) => n.isShown);
  await app.background({ place: false });
  await app.ask('close');
  now = await app.look((n) => !n.isShown);
  check('without a place for the icon the window is minimized', now && !now.isAway && !now.isShown, js(now));
  await app.background({ place: true });
  await app.background({ choose: 'tray-open' });
  await app.look((n) => n.isShown);

  await app.page.evaluate(`(() => { const s = document.createElement('div'); s.className = 'spinner'; s.style.cssText = 'position:fixed;inset:0;width:20px;height:20px;animation:background-turn 1s linear infinite';
    const css = new CSSStyleSheet(); css.replaceSync('@keyframes background-turn { to { transform: rotate(1turn); } }'); document.adoptedStyleSheets = [...document.adoptedStyleSheets, css]; document.body.append(s); })()`);
  await app.ask('close');
  await app.look((n) => n.isAway);
  await sleep(5000); // what hiding itself costs is no part of the number
  const before = processorTime(app.child.pid);
  await sleep(CPU_SECONDS * 1000);
  const used = processorTime(app.child.pid) - before;
  check(`a hidden page with a spinner costs under ${CPU_LIMIT} s of processor time in ${CPU_SECONDS} s`, used < CPU_LIMIT, `${used.toFixed(2)} s`);
  return app;
}

async function comesBackAfterTheBrowser(app) {
  await app.background({ choose: 'tray-open' });
  await app.look((n) => n.isShown);
  const size = async () => (await app.ask('pty', { action: 'replay', id: 'cell-1' })).bytes;
  check('the terminal runs', await until(size, (bytes) => bytes > 0) > 0);
  for (const isAway of [false, true]) {
    if (isAway) {
      await app.ask('close');
      await app.look((n) => n.isAway);
    }
    const pid = browserPid(app.child.pid);
    process.kill(pid);
    await until(async () => browserPid(app.child.pid), (next) => next > 0 && next !== pid, 30000);
    await app.connect();
    const now = await app.look((n) => n.isAway === isAway && n.isShown !== isAway);
    check(`the browser process ended: the page is back, ${isAway ? 'still in the background' : 'on the screen'}`, now?.isAway === isAway && now.isShown !== isAway && app.child.exitCode === null, js(now));
    const had = await size();
    await app.ask('pty', { action: 'write', id: 'cell-1', data: 'echo back\r' });
    check('the terminal still answers', await until(size, (bytes) => bytes > had) > had);
  }
  await app.ask('pty', { action: 'killAll' });
  check('the icon ends unimux', await app.quit() === 0);
}

async function startsHidden() {
  put('update-gate.json', { version: appVersion(), at: Date.now() - 1000 });
  const app = await App.start(['--background']);
  let now = await app.look((n) => n.isAway && n.icon);
  check('a start with the system has its icon and no window', now?.isAway && !now.isShown && !!now.icon, js(now));
  check('the page starts as one that nobody sees', await app.shown() === false);
  check('the record of the update is gone', await until(async () => existsSync(gate), (exists) => !exists) === false);
  const stats = await app.ask('pty', { action: 'stats' });
  check('no terminal starts yet', js(stats).includes('"cell-1"') === false, js(stats).slice(0, 200));
  await app.background({ choose: 'tray-open' });
  now = await app.look((n) => n.isShown);
  check('the icon opens the window', now && !now.isAway && now.isShown);
  check('the icon ends unimux without a question', await app.quit() === 0);
}

try {
  put('state.json', {
    version: 1, activeProjectId: 'p', settings: { language: 'en', confirmCloseWorking: true },
    projects: [{ id: 'p', name: 'background', path: scratch, color: '#3b82f6', archive: [], activeTabId: 't', tabs: [{ id: 't', name: 'Main', cells: [{ id: 'cell-1', profileId: 'shell' }] }] }],
  });
  put('desk.json', { version: 1, background: true });
  await comesBackAfterTheBrowser(await hidesAndShows());
  await startsHidden();
} catch (error) {
  failed = true;
  console.log(`ERROR ${error.stack ?? error}`);
} finally {
  killTree(child);
  await sleep(500);
  removeScratch(scratch);
}
console.log(failed ? 'FAILED' : 'OK');
process.exit(failed ? 1 : 0);
