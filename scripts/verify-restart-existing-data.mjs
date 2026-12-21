// Restart with existing data (contract 13): the check build starts on a scratch copy of a rich 1.2.8 state.json
// (test/fixtures/state-1.2.8-rich.json, its `${PROJECT_A}`, `${PROJECT_B}` and `${DATA}` filled with scratch folders), every
// check module of scripts/restart-checks/ (in name order) checks what it owns (`check(page, 'first')`), then each makes its
// edit (`edit(page)`); the app quits, starts again on the same data folder, and every module checks that its data and its
// edit survived (`check(page, 'afterEdit')`). Nothing may appear in the real profile. Each migration of 1.3.0 adds its own
// `restart-checks/<area>.mjs` exporting `check(page, phase)` and `edit(page)`; `page` is connectPage's object plus `seed` (the
// filled seed object), `dataDir` and `paths` (the scratch folders of the placeholders).
//
//   npm run build:check && node scripts/verify-restart-existing-data.mjs [--keep]      (--keep leaves the scratch folder)
//
// No real Claude or Codex starts: PATH is cut to the system folders, so the agent cells of the seed find no CLI.
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { removeScratch } from './app-env.mjs';
import { killAppTreeAndWait, quitApp, requireBuild, ROOT } from './real-app.mjs';
import { fillPlaceholders } from './restart-lib.mjs';
import { connectPage, freePort, launchApp, readText, realProfileMarkers, sleep, waitFor } from './tauri-app.mjs';
import { tidStart } from './testids.mjs';

const DEFAULT_SEED = join(ROOT, 'test', 'fixtures', 'state-1.2.8-rich.json');
const DEFAULT_CHECKS = join(ROOT, 'scripts', 'restart-checks');
const W = process.platform === 'win32';

/** PATH without the user's folders (no claude, codex or node of the person running the check), under every spelling. */
function cutPath() {
  const system = W
    ? [join(process.env.SystemRoot ?? 'C:\\Windows', 'System32'), process.env.SystemRoot ?? 'C:\\Windows', join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0')].join(';')
    : '/usr/bin:/bin:/usr/sbin:/sbin';
  const keys = new Set(['PATH', ...Object.keys(process.env).filter((k) => k.toUpperCase() === 'PATH')]);
  return Object.fromEntries([...keys].map((k) => [k, system]));
}

/** The check modules of `dir` in name order: [{ area, check, edit }]. A `<area>-seed.mjs` writes a part of the seed, no check. */
async function loadChecks(dir) {
  const files = readdirSync(dir).filter((f) => f.endsWith('.mjs') && !f.endsWith('-seed.mjs')).sort();
  const checks = [];
  for (const file of files) {
    const mod = await import(pathToFileURL(join(dir, file)).href);
    if (typeof mod.check !== 'function' || typeof mod.edit !== 'function') throw new Error(`${file}: a restart check exports check(page, phase) and edit(page)`);
    checks.push({ area: basename(file, '.mjs'), check: mod.check, edit: mod.edit });
  }
  if (!checks.length) throw new Error(`no restart checks in ${dir}`);
  return checks;
}

/** Waits until state.json has not changed for `quietMs` (the renderer's boot-time and edit saves are written). */
async function settledState(file, quietMs = 2000, maxMs = 20000) {
  const t0 = Date.now();
  let last = readText(file);
  let since = Date.now();
  while (Date.now() - t0 < maxMs) {
    await sleep(250);
    const now = readText(file);
    if (now !== last) { last = now; since = Date.now(); } else if (Date.now() - since >= quietMs) return;
  }
}

/**
 * Runs the restart checks. `seed`: the seed file (default the rich 1.2.8 one); `checksDir`: the check modules (default
 * scripts/restart-checks); `extraEnv`: added to the app's environment (for example `{ MC_FEATURES: 'library=on' }`).
 * Throws when a check fails; the failures are printed as `FAIL <area>: <phase>: <reason>`.
 */
export async function runRestartChecks({ seed = DEFAULT_SEED, checksDir = DEFAULT_CHECKS, extraEnv = {} } = {}) {
  requireBuild();
  const checks = await loadChecks(checksDir);
  const markersBefore = realProfileMarkers();
  const root = mkdtempSync(join(tmpdir(), 'unimux-restart-'));
  const dataDir = join(root, 'data');
  const paths = { PROJECT_A: join(root, 'project-a'), PROJECT_B: join(root, 'project-b'), DATA: dataDir };
  for (const dir of [dataDir, paths.PROJECT_A, join(paths.PROJECT_A, 'src'), paths.PROJECT_B, join(root, 'home')]) mkdirSync(dir, { recursive: true });
  const filled = fillPlaceholders(readFileSync(resolve(seed), 'utf8'), paths);
  const seedState = JSON.parse(filled);
  const stateFile = join(dataDir, 'state.json');
  writeFileSync(stateFile, filled);
  console.log(`scratch: ${root}`);

  const env = { ...cutPath(), ...extraEnv };
  const failures = [];
  const step = async (area, phase, fn) => {
    try {
      await fn();
      if (phase !== 'edit') console.log(`ok   ${area}: ${phase}`);
    } catch (error) {
      failures.push(`${area}: ${phase}`);
      console.log(`FAIL ${area}: ${phase}: ${error?.message ?? error}`);
    }
  };
  const start = async () => {
    const port = await freePort();
    const child = launchApp({ dataDir, scratch: root, port, extraEnv: env });
    try {
      const page = await connectPage(port, { timeoutMs: 45000 });
      await waitFor(page, 'window.__mc?.useStore?.getState?.().ready === true', 45000, 'renderer ready');
      await waitFor(page, `!!document.querySelector(${JSON.stringify(tidStart('workspace-tab-'))})`, 30000, 'a workspace tab');
      return { child, page: { ...page, seed: seedState, dataDir, paths } };
    } catch (error) {
      await killAppTreeAndWait(child);
      throw error;
    }
  };
  const stop = async ({ child, page }) => {
    await settledState(stateFile);
    await quitApp({ child, evaluate: page.evaluate });
    page.close();
  };

  let app = null;
  try {
    app = await start();
    for (const c of checks) await step(c.area, 'first', () => c.check(app.page, 'first'));
    for (const c of checks) await step(c.area, 'edit', () => c.edit(app.page));
    await stop(app);
    app = null;

    app = await start();
    for (const c of checks) await step(c.area, 'afterEdit', () => c.check(app.page, 'afterEdit'));
    await stop(app);
    app = null;
  } finally {
    if (app) await killAppTreeAndWait(app.child);
  }

  const markersAfter = realProfileMarkers();
  if (JSON.stringify(markersBefore) !== JSON.stringify(markersAfter)) failures.push(`isolation: the real profile changed (${markersAfter.join(', ')})`);
  else console.log('ok   isolation: nothing new in the real profile');
  if (!process.argv.includes('--keep')) removeScratch(root);
  if (failures.length) throw new Error(`restart checks failed: ${failures.join('; ')}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  runRestartChecks().then(() => process.exit(0), (error) => { console.error(error?.message ?? error); process.exit(1); });
}
