// A whole state.json of 1.2.8 on this version: the check build starts on it, saves it, quits and starts again, and everything
// in it has to be there every time (scripts/state-inventory.mjs) with the values it had (scripts/state-compare.mjs).
//
//   npm run build:check && node scripts/verify-real-data-upgrade.mjs --state <copy of a state.json> [--shot[=<file.png>]]
//   node scripts/verify-real-data-upgrade.mjs          the 1.2.8 seed of the tests and an invented worst case
//
// The file is only read, and it may be someone's own: the app never gets it as it is. scripts/state-rewrite.mjs turns it into
// a state whose folders, files and servers do not exist outside a scratch folder and in which nothing starts by itself, and
// the app does not start when anything else is left in it. No program is on the PATH, requests leave through a closed proxy,
// and while the app runs it may have no cell, no SSH session and no process but its own.
//
// Printed: numbers, and for a problem the list and the id of the entry. Never a name, a path, a host or a text. The scratch
// folder is deleted at the end whatever happens. --shot writes a picture of the window: it shows the names in the state.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { noPrograms, removeScratch } from './app-env.mjs';
import { ensureShots, killAppTreeAndWait, processTree, quitApp, requireBuild, ROOT } from './real-app.mjs';
import { fillPlaceholders } from './restart-lib.mjs';
import { changedAfter } from './state-compare.mjs';
import { inventory, missingAfter } from './state-inventory.mjs';
import { CLOSED_PORT, leftovers, LOOPBACK, rewriteState } from './state-rewrite.mjs';
import { worstCaseState } from './state-worst-case.mjs';
import { appBinary, connectPage, freePort, launchApp, realProfileMarkers, sleep, waitFor } from './tauri-app.mjs';
import { tid } from './testids.mjs';
import { settledState } from './verify-restart-existing-data.mjs';

/** A failure whose text is written here, so it holds nothing of the state. */
class Problem extends Error {}
const fail = (message) => { throw new Problem(message); };

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const LISTS_OF_KEYS = ['settings', 'settingsKeys', 'topLevelKeys', 'state'];
/** `"<list>: <id>"` as it may be printed: an id that is no UUID can be a word of the user, so only its hash is shown. */
function shown(entry) {
  const at = entry.indexOf(': ');
  const [name, id] = [entry.slice(0, at), entry.slice(at + 2)];
  const plain = UUID.test(id) || id === 'order' || / of \d+ left$/.test(id) || (LISTS_OF_KEYS.includes(name) && /^[a-z][a-z.]{0,40}$/i.test(id));
  return `${name}: ${plain ? id : `#${createHash('sha256').update(id).digest('hex').slice(0, 8)}`}`;
}
const some = (entries) => `${entries.slice(0, 40).map(shown).join(', ')}${entries.length > 40 ? ` and ${entries.length - 40} more` : ''}`;

/** What may be printed of any error: the text of our own ones, else only its kind and where it happened. */
function safeMessage(error) {
  if (error instanceof Problem || /^(timed out waiting for|no app page on|no check build|DevTools connection closed)/.test(error?.message ?? '')) return error.message;
  const at = [...String(error?.stack ?? '').matchAll(/([\w-]+\.mjs:\d+):\d+/g)].map((m) => m[1]);
  return `${error?.name ?? 'Error'} at ${at.slice(0, 4).join(' < ') || 'an unknown place'} (its text may hold data of the state)`;
}

/** Nothing may answer where every server of the rewritten state is. */
const portClosed = () => new Promise((done) => {
  const socket = connect({ host: LOOPBACK, port: CLOSED_PORT, timeout: 3000 });
  const end = (closed) => { socket.destroy(); done(closed); };
  socket.once('connect', () => end(false)).once('error', () => end(true)).once('timeout', () => end(true));
});

function readState(file) {
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch (error) { return fail(`the state file cannot be read (${error.code ?? 'no valid JSON'})`); }
}

/** The state to read; never the file a unimux of this user is working with. */
function stateFrom(file) {
  if (!existsSync(file)) fail('there is no file at --state');
  const real = join(process.env.APPDATA ?? join(homedir(), 'Library', 'Application Support'), 'unimux');
  const path = realpathSync(file).toLowerCase();
  if (existsSync(real) && path.startsWith(realpathSync(real).toLowerCase() + sep)) fail('--state is in the data folder of unimux itself: copy the file somewhere else first');
  return readState(file);
}

const SNAPSHOT = 'window.mc.loadSnapshot().then((snapshot) => snapshot.state)';
const RENDERER = 'window.__mc.useStore.getState().s';
/** Turns the sidebar over and back through the state's own way of saving. */
const TWO_EDITS = `(async () => {
  for (let i = 0; i < 2; i++) {
    const { state } = await window.mc.loadSnapshot();
    await window.mc.applyStateEdit({ id: crypto.randomUUID(), base: state, next: { ...state, sidebarCollapsed: !state.sidebarCollapsed } });
    const now = (await window.mc.loadSnapshot()).state.sidebarCollapsed;
    if (now === state.sidebarCollapsed) return false;
  }
  return true;
})()`;

/** Nothing of the state runs: no cell has a terminal, no SSH session is open, the app has no process that is not its own. */
async function nothingRuns({ child, page }, when) {
  const cells = await page.evaluate('window.mc.aliveCells().then((ids) => ids.length)');
  if (cells) fail(`${when}: ${cells} cells run`);
  const sessions = await page.evaluate("window.mc.ssh.sessions().then(({ sessions, prompts }) => sessions.filter((s) => s.phase !== 'idle').length + prompts.length)");
  if (sessions) fail(`${when}: ${sessions} SSH sessions are not idle`);
  const own = new Set([basename(appBinary()).toLowerCase(), 'msedgewebview2.exe']);
  const others = [...new Set(processTree(child.pid).map((p) => p.name).filter((name) => !own.has(name.toLowerCase())))];
  if (others.length) fail(`${when}: the app started ${others.join(', ')}`);
}

/** Ends the app that runs and deletes the scratch folder: also after Ctrl+C. */
let cleanUp = async () => undefined;
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(signal, () => { void cleanUp().finally(() => process.exit(130)); });

/** Runs the check on one state. `shot`: where the picture goes, if anywhere. */
async function verify(name, source, { shot } = {}) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'unimux-real-data-')));
  let app = null;
  cleanUp = async () => {
    if (app) await killAppTreeAndWait(app.child).catch(() => undefined);
    app = null;
    removeScratch(root);
  };
  try {
    const { state, dirs, files, counts } = rewriteState(source, { root });
    const left = leftovers(state, { root });
    if (left.length) fail(`not started, the rewritten state still names something real in: ${left.join(', ')}`);
    if (!(await portClosed())) fail(`not started, something listens on port ${CLOSED_PORT} of this computer`);
    const input = inventory(state);
    // The rewrite itself must not lose anything either (only the marks of what starts by itself go).
    const lost = missingAfter(inventory(source), input).filter((entry) => entry !== 'settingsKeys: routinesEnabled');
    if (lost.length) fail(`the rewrite lost ${some(lost)}`);
    console.log(`${name}: ${Object.entries(input).map(([key, value]) => `${Array.isArray(value) ? value.length : value} ${key}`).join(', ')}`);
    console.log(`${name}: rewritten: ${Object.entries(counts).map(([key, n]) => `${n} ${key}`).join(', ')}`);

    const dataDir = join(root, 'data');
    for (const dir of [dataDir, ...dirs]) mkdirSync(dir, { recursive: true });
    for (const file of files) { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, ''); }
    const stateFile = join(dataDir, 'state.json');
    const written = JSON.stringify(state, null, 2);
    writeFileSync(stateFile, written);

    const closed = `http://${LOOPBACK}:${CLOSED_PORT}`;
    const proxy = Object.fromEntries(['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY'].flatMap((key) => [[key, closed], [key.toLowerCase(), closed]]));
    const extraEnv = { ...noPrograms(), ...proxy, NO_PROXY: 'localhost,127.0.0.1,tauri.localhost', no_proxy: 'localhost,127.0.0.1,tauri.localhost' };
    const whole = (now, when) => {
      const missing = missingAfter(input, inventory(now), { snippetIdsMayChange: true });
      if (missing.length) fail(`${when}: missing: ${some(missing)}`);
      const changed = changedAfter(state, now);
      if (changed.length) fail(`${when}: different: ${some(changed)}`);
    };
    const start = async (when) => {
      const port = await freePort();
      app = { child: launchApp({ dataDir, scratch: root, port, extraEnv }) };
      app.page = await connectPage(port, { timeoutMs: 60000 });
      const { page } = app;
      await waitFor(page, 'window.__mc?.useStore?.getState?.().ready === true', 60000, 'the main window');
      const away = new Set((state.detachedWindows ?? []).map((w) => w.target?.tabId));
      const grid = (state.projects ?? []).find((p) => p?.id === state.activeProjectId)?.tabs?.find((t) => t && !away.has(t.id));
      if (grid && state.settings?.appMode !== 'agent') await waitFor(page, `!!document.querySelector(${JSON.stringify(tid(`workspace-tab-${grid.id}`))})`, 30000, 'a grid of the active project');
      whole(await page.evaluate(SNAPSHOT), when);
      whole(await page.evaluate(RENDERER), `${when}, in the window`);
      await nothingRuns(app, when);
    };
    const quit = async (when) => {
      // What starts late (the background loader, a detached window) has started by now.
      await sleep(4000);
      await nothingRuns(app, when);
      await settledState(stateFile);
      const { child, page } = app;
      const exited = await quitApp({ child, evaluate: page.evaluate });
      page.close();
      app = null;
      if (!exited) fail(`${when}: the app did not quit by itself`);
      // crash.log is the app's rolling log: info and warn lines are normal (`<ISO> <level> <text>`).
      const log = join(dataDir, 'crash.log');
      const errors = existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter((l) => /^\S+ (error|fatal) /.test(l)) : [];
      const at = [...new Set(errors.flatMap((l) => [...l.matchAll(/([\w-]+\.(?:rs|tsx?|js):\d+)/g)].map((m) => m[1])))];
      if (errors.length) fail(`${when}: ${errors.length} errors in crash.log${at.length ? ` (${at.slice(0, 5).join(', ')})` : ''}`);
      const text = readFileSync(stateFile, 'utf8');
      if (text === written) fail(`${when}: the app did not save the state`);
      const saved = JSON.parse(text);
      whole(saved, when);
      return saved;
    };

    await start('after the first start');
    if (shot) {
      await sleep(2000);
      const { data } = await app.page.send('Page.captureScreenshot', { format: 'png' });
      mkdirSync(dirname(shot), { recursive: true });
      writeFileSync(shot, Buffer.from(data, 'base64'));
      console.log(`${name}: the window is in ${shot}`);
    }
    if (!(await app.page.evaluate(TWO_EDITS))) fail('an edit of the state was not taken');
    const first = await quit('after the save');
    await start('after the restart');
    const second = await quit('after the second run');
    // The new ids of the first start are the ids from then on.
    const again = missingAfter(inventory(first), inventory(second));
    if (again.length) fail(`the second start changed ids again: ${some(again)}`);
    console.log(`${name}: nothing missing after start, save and restart`);
  } finally {
    await cleanUp();
  }
}

async function main() {
  const args = process.argv.slice(2);
  const value = (flag) => { const i = args.findIndex((a) => a === flag || a.startsWith(`${flag}=`)); return i < 0 ? null : args[i].includes('=') ? args[i].slice(flag.length + 1) : args[i + 1] ?? ''; };
  const file = value('--state');
  const shotArg = args.find((a) => a === '--shot' || a.startsWith('--shot='));
  const shot = shotArg ? (shotArg.includes('=') ? resolve(shotArg.slice('--shot='.length)) : join(ensureShots(), '130-real-data.png')) : null;
  requireBuild();
  const before = realProfileMarkers();
  if (file !== null) await verify('real data', stateFrom(resolve(file)), { shot });
  else {
    const seed = readFileSync(join(ROOT, 'test', 'fixtures', 'state-1.2.8-rich.json'), 'utf8');
    await verify('seed', JSON.parse(fillPlaceholders(seed, { PROJECT_A: 'C:\\work\\shop', PROJECT_B: 'C:\\work\\api', DATA: 'C:\\work\\data' })));
    await verify('worst case', worstCaseState(), { shot });
  }
  if (JSON.stringify(before) !== JSON.stringify(realProfileMarkers())) fail('isolation: the files of the real profile that only this version writes changed');
  console.log('ok: nothing new in the real profile');
}

main().then(() => process.exit(0), (error) => { console.error(`FAIL ${safeMessage(error)}`); process.exit(1); });
