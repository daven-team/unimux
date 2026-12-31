// What the downgrade checks share (verify-downgrade.mjs, downgrade-130.mjs): a scratch folder that this version and an older one
// open in turn, the guards around them, and what goes wrong in each phase.
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { noPrograms, removeScratch } from './app-env.mjs';
import { ensureShots, killAppTreeAndWait, processTree, quitApp } from './real-app.mjs';
import { CLOSED_PORT, LOOPBACK } from './state-rewrite.mjs';
import { sha256, sleep } from './tauri-app.mjs';
import { settledState } from './verify-restart-existing-data.mjs';

const js = JSON.stringify;
export const some = (list) => `${list.slice(0, 20).join(', ')}${list.length > 20 ? ` and ${list.length - 20} more` : ''}`;
/** The processes the app may have. */
const PROCESSES = ['unimux.exe', 'msedgewebview2.exe', 'cmd.exe', 'conhost.exe', 'openconsole.exe'];

/** Every file of a folder by its path with `/`, as a hash, but for those that one of `own` names. */
export function filesOf(dir, own) {
  const files = readdirSync(dir, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile());
  const hashes = files.map((entry) => join(entry.parentPath, entry.name)).map((file) => [relative(dir, file).replaceAll('\\', '/'), file])
    .filter(([name]) => !own.some((one) => one.test(name)));
  return new Map(hashes.map(([name, file]) => [name, sha256(readFileSync(file))]));
}

export const SNAPSHOT = 'window.mc.loadSnapshot().then((snapshot) => snapshot.state)';
/** Saves `next`, an expression over the saved state `base`, the way the app saves its own edits. */
export const editState = (page, next) => page.evaluate(`(async () => {
  const base = (await window.mc.loadSnapshot()).state;
  await window.mc.applyStateEdit({ id: crypto.randomUUID(), base, next: ${next} });
  return true;
})()`);

export class DowngradeCheck {
  root = realpathSync.native(mkdtempSync(join(tmpdir(), 'unimux-downgrade-')));
  dataDir = join(this.root, 'data');
  stateFile = join(this.dataDir, 'state.json');
  child = null;
  page = null;
  logRead = 0;
  processes = new Set();
  problems = { A: [], B: [], C: [] };
  /** Before the phase in what is printed. */
  name = '';
  /** The older version runs the fake Claude as well. */
  oldHasChats = false;

  /** `stores`: what each store holds, as the app tells it: [name, expression of a number or a text]. */
  constructor(old, stores) { this.old = old; this.what = stores; }

  fail(phase, text) { this.problems[phase].push(text); console.log(`FAIL ${this.name}${phase}: ${text}`); }
  expect(phase, ok, text) { if (!ok) this.fail(phase, text); }

  saved() { return JSON.parse(readFileSync(this.stateFile, 'utf8')); }

  /** No program of the user, no request to the outside. */
  env() {
    const closed = `http://${LOOPBACK}:${CLOSED_PORT}`;
    const own = 'localhost,127.0.0.1,tauri.localhost';
    const proxy = ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY'].flatMap((key) => [[key, closed], [key.toLowerCase(), closed]]);
    return { ...noPrograms(), ...Object.fromEntries(proxy), NO_PROXY: own, no_proxy: own };
  }

  /** Keeps the names of the processes the app has now. */
  look() { for (const { name } of processTree(this.child.pid)) this.processes.add(name.toLowerCase()); }

  /** The app quits by itself, it started no program it should not have, and it wrote no error into its log (`<ISO> <level> <text>`). */
  async quit(phase) {
    this.look();
    await settledState(this.stateFile);
    this.look();
    const others = [...this.processes].filter((name) => !PROCESSES.includes(name) && !((phase !== 'B' || this.oldHasChats) && name === 'fake-claude.exe'));
    this.expect(phase, others.length === 0, `the app started ${others.join(', ')}`);
    this.processes.clear();
    const { child, page } = this;
    const from = Date.now();
    const exited = await quitApp({ child, evaluate: page.evaluate, ms: 40000 });
    if (Date.now() - from > 8000) console.log(`     ${this.name}${phase}: the app took ${Math.round((Date.now() - from) / 1000)} s to quit`);
    page.close();
    this.child = null;
    this.expect(phase, exited, 'the app did not quit by itself');
    const log = join(this.dataDir, 'crash.log');
    const all = existsSync(log) ? readFileSync(log, 'utf8').split('\n') : [];
    const errors = all.slice(this.logRead > all.length ? 0 : this.logRead).filter((line) => /^\S+ (error|fatal) /.test(line));
    this.logRead = Math.max(0, all.length - 1);
    this.expect(phase, errors.length === 0, `crash.log has ${errors.length} errors: ${errors.slice(0, 3).join(' | ').slice(0, 600)}`);
  }

  async shot(name) {
    await sleep(1500);
    const { data } = await this.page.send('Page.captureScreenshot', { format: 'png' });
    const file = join(ensureShots(), name);
    writeFileSync(file, Buffer.from(data, 'base64'));
    console.log(`     ${file}`);
  }

  async stores() {
    const held = {};
    for (const [name, expression] of this.what) held[name] = await this.page.evaluate(`Promise.resolve(${expression}).catch((e) => 'cannot be read: ' + (e?.message ?? e))`);
    return held;
  }

  async end({ keep }) {
    if (this.child) await killAppTreeAndWait(this.child).catch(() => undefined);
    if (keep) console.log(`kept: ${this.root}`);
    else removeScratch(this.root);
  }
}
