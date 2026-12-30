// CI only (ci.yml, job "Update 1.2.8 -> this build"): the path every 1.2.8 user takes, on a throwaway Windows runner. Installs
// the published 1.2.8, starts it once, gives it the rich 1.2.8 state (test/fixtures/state-1.2.8-rich.json) and runs this run's
// installer over it with the arguments of 1.2.8's update window (`/S /UPDATE --updated /D=<dir>`). Checks: same folder, this
// build's exe in place, one entry in Apps & features, the update window's marker written, the app really starts and stays up
// without an error in crash.log, and nothing of the user's data is missing from the state.json the new version writes.
//
//   node scripts/ci-update-win.mjs <unimux-Setup-1.2.8.exe> <setup.exe of this build>
//
// It installs and uninstalls for real and replaces %APPDATA%\unimux, so it refuses to run anywhere but on a GitHub-hosted
// runner. Node built-ins and dependency-free scripts only: the job runs without `npm ci`.
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fillPlaceholders } from './restart-lib.mjs';
import { inventory, missingAfter } from './state-inventory.mjs';

const OLD_VERSION = '1.2.8';
const INSTALL_DIR = 'C:\\uxi';

/** The installer's arguments as the update window passes them (unimux-update/src/window.rs `installer_args`); `/D=` last and unquoted (NSIS). */
export function updateArgs(installDir) {
  return ['/S', '/UPDATE', '--updated', `/D=${installDir}`];
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ps = (command) => execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', command], { encoding: 'utf8' }).trim();
const sha256 = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');
const productVersion = (exe) => ps(`(Get-Item '${exe}').VersionInfo.ProductVersion`);

function runSetup(exe, args) {
  // No quoting by Node either: NSIS takes the rest of the line after /D= as the folder.
  const r = spawnSync(exe, args, { windowsVerbatimArguments: true, stdio: 'inherit', timeout: 300000 });
  assert.equal(r.status, 0, `${exe} ${args.join(' ')}: exit ${r.status} ${r.error ?? ''}`);
}

const uninstallEntries = () => {
  const text = ps(`@(Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*' -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -like 'unimux*' } | ForEach-Object { $_.DisplayName + ' | ' + $_.DisplayVersion }) -join [char]10`);
  return text ? text.split('\n') : [];
};

const running = (exe) => Number(ps(`@(Get-CimInstance Win32_Process -Filter "Name='unimux.exe'" | Where-Object { $_.ExecutablePath -eq '${exe}' }).Count`));

async function waitFor(what, test, ms = 60000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (test()) return;
    await sleep(500);
  }
  throw new Error(`timeout: ${what}`);
}

function startApp(exe) {
  const child = spawn(exe, [], { cwd: INSTALL_DIR, detached: true, stdio: 'ignore' });
  child.on('error', (error) => console.error(`${exe}: ${error.message}`));
  child.unref();
  return child;
}

/** Ends the app started here with its whole tree (WebView2, terminals) and waits until its exe is free for the installer. */
async function stopApp(child, exe) {
  spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
  await waitFor('the app stopped', () => running(exe) === 0);
  await sleep(2000);
}

/** The text of a complete state.json, or null while there is none. */
function readState(file) {
  try {
    const text = readFileSync(file, 'utf8');
    JSON.parse(text);
    return text;
  } catch {
    return null;
  }
}

async function main(oldSetup, newSetup) {
  // The version this run's installer carries. A rehearsal before the release commit still has the old number, so the exe is
  // also compared with the old one byte for byte.
  const newVersion = JSON.parse(readFileSync(new URL('../src-tauri/crates/unimux-app/tauri.conf.json', import.meta.url), 'utf8')).version;
  const exe = join(INSTALL_DIR, 'unimux.exe');
  const dataDir = join(process.env.APPDATA, 'unimux');
  const stateFile = join(dataDir, 'state.json');
  const marker = join(dataDir, 'update', 'installer-done');
  const crashLog = join(dataDir, 'crash.log');

  console.log(`=== the published ${OLD_VERSION} in ${INSTALL_DIR}`);
  rmSync(dataDir, { recursive: true, force: true });
  runSetup(oldSetup, ['/S', `/D=${INSTALL_DIR}`]);
  await waitFor(`${OLD_VERSION} installed`, () => existsSync(exe));
  assert.ok(productVersion(exe).startsWith(OLD_VERSION), `${OLD_VERSION} is installed: ${productVersion(exe)}`);
  const oldExe = sha256(exe);
  const old = startApp(exe);
  try {
    // Not state.json: 1.2.8 writes that with the first change of the user only.
    const log = join(dataDir, 'startup.log');
    await waitFor(`${OLD_VERSION} has its window`, () => existsSync(log) && readFileSync(log, 'utf8').includes('window-created='), 90000);
  } finally {
    await stopApp(old, exe);
  }
  console.log('apps & features before:', uninstallEntries());

  // The user's data: the rich 1.2.8 state with real folders for its projects. What the first start left behind (its log, a
  // marker) must not count for the new version.
  const work = mkdtempSync(join(tmpdir(), 'unimux-update-'));
  const paths = { PROJECT_A: join(work, 'project-a'), PROJECT_B: join(work, 'project-b'), DATA: dataDir };
  mkdirSync(join(paths.PROJECT_A, 'src'), { recursive: true });
  mkdirSync(paths.PROJECT_B, { recursive: true });
  const seedText = fillPlaceholders(readFileSync(new URL('../test/fixtures/state-1.2.8-rich.json', import.meta.url), 'utf8'), paths);
  writeFileSync(stateFile, seedText);
  rmSync(crashLog, { force: true });
  rmSync(join(dataDir, 'update'), { recursive: true, force: true });

  console.log(`\n=== update to this build (${newVersion}): ${updateArgs(INSTALL_DIR).join(' ')}`);
  runSetup(newSetup, updateArgs(INSTALL_DIR));
  assert.ok(existsSync(exe), `unimux.exe is still in ${INSTALL_DIR}`);
  assert.ok(!existsSync(join(process.env.LOCALAPPDATA, 'unimux', 'unimux.exe')), 'no second copy in the default folder');
  const version = productVersion(exe);
  assert.ok(version.startsWith(newVersion), `installed version: ${version} (expected ${newVersion})`);
  assert.notEqual(sha256(exe), oldExe, 'the exe was replaced');
  const entries = uninstallEntries();
  console.log('apps & features after:', entries);
  assert.equal(entries.length, 1, `one entry in Apps & features: ${entries.join('; ')}`);
  assert.ok(entries[0].endsWith(`| ${newVersion}`), `Apps & features shows ${newVersion}: ${entries[0]}`);
  await waitFor('the marker for the update window', () => existsSync(marker));
  assert.equal(readFileSync(marker, 'utf8').trim(), newVersion, 'the marker names the new version');
  assert.equal(readFileSync(stateFile, 'utf8'), seedText, 'the installer leaves state.json alone');

  // The update window starts the new app once the files are in place.
  const app = startApp(exe);
  try {
    // Only a file the new version wrote itself proves anything: until then it is still the seed.
    await waitFor('the new version wrote state.json', () => ![null, seedText].includes(readState(stateFile)), 90000);
    await sleep(15000);
    assert.ok(running(exe) > 0, 'the app still runs 15 s after its start');
    assert.equal(app.exitCode, null, 'the started process is the one that runs');
    // crash.log is the app's rolling log: info and warn lines are normal on a first start (`<ISO> <level> <text>`).
    const errors = existsSync(crashLog) ? readFileSync(crashLog, 'utf8').split('\n').filter((l) => /^\S+ (error|fatal) /.test(l)) : [];
    assert.deepEqual(errors, [], 'no error in crash.log');
    const before = inventory(JSON.parse(seedText));
    const missing = missingAfter(before, inventory(JSON.parse(readState(stateFile) ?? 'null')), { snippetIdsMayChange: true });
    assert.deepEqual(missing, [], 'nothing of the user is missing after the update');
    console.log(`started, still running, nothing missing: ${before.projects.length} projects, ${before.tabs.length} grids, ${before.cells.length} cells, ${before.notes.length} notes, ${before.snippetCount} snippets`);
  } catch (error) {
    if (existsSync(crashLog)) console.error(`crash.log:\n${readFileSync(crashLog, 'utf8').split('\n').slice(-40).join('\n')}`);
    throw error;
  } finally {
    await stopApp(app, exe);
  }

  runSetup(join(INSTALL_DIR, 'uninstall.exe'), ['/S']);
  await waitFor('uninstalled', () => uninstallEntries().length === 0, 120000);
  console.log(`\nUpdate ${OLD_VERSION} -> ${newVersion}: passed`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (process.env.GITHUB_ACTIONS !== 'true' || process.env.RUNNER_ENVIRONMENT !== 'github-hosted' || process.platform !== 'win32') {
    console.error('ci-update-win: only on a GitHub-hosted Windows runner (it runs real installers)');
    process.exit(2);
  }
  const [oldSetup, newSetup] = process.argv.slice(2).map((p) => resolve(p));
  assert.ok(oldSetup && existsSync(oldSetup), `the ${OLD_VERSION} installer`);
  assert.ok(newSetup && existsSync(newSetup), 'the installer of this build');
  await main(oldSetup, newSetup);
}
