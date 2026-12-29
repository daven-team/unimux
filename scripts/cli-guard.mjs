// No script of the harness starts an agent CLI of the person running it. Every launch of the app goes through `guardEnv` and
// `watchPrograms` (tauri-app.mjs `launchApp`, real-app.mjs `spawnApp`), so a new script has both without doing anything:
//   - the app finds agent CLIs only in the scratch folders and in this checkout: the PATH has no folder with another one, the
//     PATH of the registry is not read, the user's PowerShell profile is not asked, and the check build takes none from an
//     install folder it knows (MC_CLI_ROOTS);
//   - CODEX_HOME and CLAUDE_CONFIG_DIR point into the scratch home. Codex asks Windows for the user's folder, not USERPROFILE:
//     without CODEX_HOME it writes to the real ~/.codex whatever the home of the app is;
//   - a real agent CLI among the processes of the app ends the app, and the script fails.
// A script that needs an installed CLI names it: `realPrograms: ['claude']`. The others stay out of reach.
// The release gates compare the real ~/.claude and ~/.codex before and after (`watchCliHomes`) and say what changed there.
import { execFileSync, spawn } from 'node:child_process';
import { lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { homedir, tmpdir, userInfo } from 'node:os';
import { basename, delimiter, dirname, extname, isAbsolute, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const WINDOWS = process.platform === 'win32';
const REGISTRY = JSON.parse(readFileSync(join(ROOT, 'src-tauri', 'crates', 'unimux-providers', 'registry.json'), 'utf8')).providers;

/** The programs of the providers unimux knows, without an extension. */
export const AGENT_PROGRAMS = REGISTRY.map((provider) => provider.binary);
// OpenCode 1 comes from another package than the one the registry names (unimux-providers custom.rs).
const NPM_PACKAGES = [...REGISTRY.map((provider) => provider.update.versionSource).filter((source) => source.startsWith('npm:')).map((source) => source.slice('npm:'.length)), 'opencode-ai'];
// gh reads the user's sign-in from the Windows Credential Manager, whatever its config folder is.
const HIDDEN = [...AGENT_PROGRAMS, ...(WINDOWS ? ['gh'] : [])];

const real = (path) => { try { return realpathSync.native(path); } catch { return path; } };
const comparable = (path) => (WINDOWS ? resolve(path).toLowerCase() : resolve(path));
/** Where a program that a check starts may lie: the scratch folders and this checkout (its build folder may be a junction). */
const ROOTS = [...new Set([tmpdir(), ROOT, join(ROOT, 'src-tauri', 'target')].flatMap((path) => [path, real(path)]))];
const isUnder = (path, roots) => roots.some((root) => `${comparable(path)}${sep}`.startsWith(`${comparable(root)}${sep}`));
/** `D:\Projekty\_tmp-<name>-<rand>`, the scratch root of the checks that need another drive than the system one (Windows). */
const scratchOnD = (path) => (WINDOWS ? /^d:\\projekty\\_tmp-[^\\]+/i.exec(resolve(path))?.[0] : undefined);
/** The path is in a scratch folder or in this checkout. */
export const isOurs = (path) => isAbsolute(path) && (isUnder(path, ROOTS) || scratchOnD(path) !== undefined);

const programName = (file) => {
  const name = basename(file).toLowerCase();
  return /\.(exe|cmd|bat|ps1)$/.test(name) ? name.slice(0, -extname(name).length) : name;
};
const programsIn = (dir) => { try { return new Set(readdirSync(dir).map(programName)); } catch { return new Set(); } };

/** The folders of `path` without those that hold an agent CLI of the user; one with a program of `keep` stays. */
export function safePath(path, keep = []) {
  return path.split(delimiter).filter(Boolean).filter((dir) => {
    if (isOurs(dir)) return true;
    const programs = programsIn(dir);
    return keep.some((name) => programs.has(name)) || !HIDDEN.some((name) => programs.has(name));
  }).join(delimiter);
}

/** Folders of package managers the app looks into, from the environment of the person running the script. */
const TOOL_FOLDERS = /^(NVM_BIN|VOLTA_HOME|BUN_INSTALL|PNPM_HOME|npm_config_prefix)$/i;
const CLI_PATH = /^UNIMUX_.+_PATH$/i;

/**
 * The environment to start the app with, made from the one a script put together: its home must be a scratch folder. A key set
 * to null is taken out; CLAUDE_CONFIG_DIR: null is for a script whose app has to use ~/.claude and ~/.claude.json of its home.
 */
export function guardEnv(env, { realPrograms = [] } = {}) {
  const home = env[WINDOWS ? 'USERPROFILE' : 'HOME'];
  if (!home || !isOurs(home)) throw new Error('the app under test needs a scratch home (scratchHome of app-env.mjs)');
  const out = { CLAUDE_CONFIG_DIR: join(home, '.claude'), ...env };
  for (const [key, value] of Object.entries(out)) {
    const foreign = typeof value === 'string' && !isOurs(value);
    if (value === null || value === undefined) delete out[key];
    else if (key.toUpperCase() === 'PATH') out[key] = safePath(value, realPrograms);
    else if (foreign && (TOOL_FOLDERS.test(key) || CLI_PATH.test(key))) delete out[key];
  }
  if (out.CLAUDE_CONFIG_DIR && !isOurs(out.CLAUDE_CONFIG_DIR)) throw new Error('CLAUDE_CONFIG_DIR is not a scratch folder');
  if (!out.CODEX_HOME || !isOurs(out.CODEX_HOME)) out.CODEX_HOME = join(home, '.codex');
  const dirs = Object.keys(out).filter((key) => key.toUpperCase() === 'PATH').flatMap((key) => out[key].split(delimiter));
  const onD = [home, ...dirs, ...Object.keys(out).filter((key) => CLI_PATH.test(key)).map((key) => out[key])].map(scratchOnD).filter(Boolean);
  const kept = dirs.filter((dir) => !isOurs(dir) && realPrograms.some((name) => programsIn(dir).has(name)));
  out.MC_CLI_NO_REGISTRY = '1';
  // 1.2.8 takes `none` for the name of a script that is not there: it asks PowerShell too, but without the user's profile.
  if (!out.MC_CLI_PROBE_PROFILE || !isOurs(out.MC_CLI_PROBE_PROFILE)) out.MC_CLI_PROBE_PROFILE = 'none';
  // Alerts play in the page, wherever its window is: nobody at this computer hears a check. And the page knows that a script drives it
  // (`navigator.webdriver`): it opens nothing by itself over what the script wants to see (components/news/newsSeen.ts).
  const pageArgs = out.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS ?? '';
  if (WINDOWS) out.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = [pageArgs, ...['--mute-audio', '--enable-automation'].filter((arg) => !pageArgs.includes(arg))].join(' ').trim();
  out.MC_CLI_ROOTS = [...new Set([...ROOTS, ...onD, ...kept])].join(delimiter);
  return out;
}

const names = (list) => list.map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
/** The start of an absolute path in a command line; the path has no other drive in it, so it does not begin in an earlier one. */
const PATH_START = WINDOWS ? `[a-z]:[\\\\/][^"'<>|*?:\\r\\n]*?` : `/[^"'\\s:]*?`;
/** `C:\...\codex.cmd` or `/usr/local/bin/codex`: a script that an interpreter runs. */
const SCRIPT_PATH = new RegExp(`${PATH_START}(?<=[\\\\/])(${names(AGENT_PROGRAMS)})(?:\\.(?:exe|cmd|bat|ps1|m?js))${WINDOWS ? '' : '?'}(?=["'\\s]|$)`, 'gi');
/** `C:\...\node_modules\@openai\codex\`: what the shim of an npm package runs. */
const PACKAGE_PATH = new RegExp(`(${PATH_START})(?<=[\\\\/])node_modules[\\\\/](${names(NPM_PACKAGES).replaceAll('/', '[\\\\/]')})[\\\\/]`, 'gi');
const INTERPRETERS = new Set(['node', 'bun', 'cmd', 'powershell', 'pwsh', 'sh', 'bash', 'zsh', 'python', 'python3']);

/** The agent CLI of the user that this process is, or null. `file`: its program, `command`: its command line. */
export function realAgent({ name, file, command = '' }) {
  const program = programName(name);
  if (AGENT_PROGRAMS.includes(program)) return file && isOurs(file) ? null : program;
  if (!INTERPRETERS.has(program)) return null;
  for (const [path, agent] of command.matchAll(SCRIPT_PATH)) if (!isOurs(path)) return agent.toLowerCase();
  for (const [, dir, npmPackage] of command.matchAll(PACKAGE_PATH)) if (!isOurs(dir)) return npmPackage.toLowerCase().replaceAll('\\', '/');
  return null;
}

const FIELD = '\u0001';
const LIST = `Get-CimInstance Win32_Process | ForEach-Object { @($_.ProcessId, $_.ParentProcessId, $_.WorkingSetSize, $_.CreationDate.Ticks, $_.Name, $_.ExecutablePath, ($_.CommandLine -replace '\\s+', ' ')) -join [char]1 }`;
const parse = (text) => text.split(/\r?\n/).filter(Boolean).map((line) => {
  const [pid, ppid, workingSet, created, name, file, command] = line.split(FIELD);
  return { pid: Number(pid), ppid: Number(ppid), workingSet: Number(workingSet), created: BigInt(created || 0), name: name ?? '', file: file ?? '', command: command ?? '' };
});

function listProcesses() {
  if (!WINDOWS) {
    return execFileSync('ps', ['-axo', 'pid=,ppid=,rss=,command='], { encoding: 'utf8', maxBuffer: 32 << 20 }).split('\n').filter(Boolean).map((line) => {
      const [, pid, ppid, rss, command] = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/.exec(line) ?? [];
      const file = (command ?? '').split(' ')[0];
      return { pid: Number(pid), ppid: Number(ppid), workingSet: Number(rss) * 1024, created: 0n, name: basename(file), file, command: command ?? '' };
    });
  }
  return parse(execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `[Console]::OutputEncoding = [Text.Encoding]::UTF8; ${LIST}`], { encoding: 'utf8', windowsHide: true, maxBuffer: 32 << 20 }));
}

/** `roots` and what they started. A process older than its "parent" only has the id of one that ended: not in the tree. */
export function treeOf(rows, roots) {
  const tree = [...roots];
  for (let i = 0; i < tree.length; i++) for (const row of rows) if (row.ppid === tree[i].pid && row.pid !== row.ppid && row.created >= tree[i].created && !tree.includes(row)) tree.push(row);
  return tree;
}

/**
 * The process tree of a process this script started (Windows): [{pid, ppid, name, workingSet, file, command}], the root first:
 * unimux.exe, its msedgewebview2.exe processes and the shells of the cells. Never print `command`: it may hold a token.
 */
export const processTree = (pid) => {
  if (!WINDOWS) return [];
  const rows = listProcesses();
  return treeOf(rows, rows.filter((row) => row.pid === pid));
};

const apps = new Map();
let watcher = null;
let watching = true;
/** For measurements: the processes are looked at only when the app is about to end, not every two seconds. */
export function watchOnlyAtTheEnd() { watching = false; }

function endApp(pid) {
  try {
    if (WINDOWS) execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    else process.kill(pid, 'SIGKILL');
  } catch { /* already gone */ }
}

/** Looks at the processes of every app that runs; ends the app and the script when one is a real agent CLI. */
function check(rows) {
  for (const [pid, app] of apps) {
    // A process whose parent ended is still ours: known by its id and start time.
    const tree = treeOf(rows, rows.filter((row) => row.pid === pid || app.seen.get(row.pid) === row.created));
    app.seen = new Map(tree.map((row) => [row.pid, row.created]));
    const found = [...new Set(tree.map((row) => realAgent(row)).filter((name) => name && !app.realPrograms.includes(name)))];
    if (!found.length) continue;
    endApp(pid);
    for (const row of tree) if (realAgent(row)) endApp(row.pid); // one whose parent had ended
    console.error(`\nFAIL the app under test started an agent CLI of this computer: ${found.join(', ')}. Every script has to use stand-ins (scripts/cli-guard.mjs).`);
    process.exit(1);
  }
}

/** The check of `watchPrograms`, now: before an app is ended. Gives the ids of the processes of `pid` when it is watched. */
export function checkPrograms(pid) {
  if (apps.size) check(listProcesses());
  return [...(apps.get(pid)?.seen.keys() ?? [])];
}

function startWatcher() {
  if (watcher || !watching) return;
  if (!WINDOWS) {
    const timer = setInterval(() => checkPrograms(), 2000);
    timer.unref();
    watcher = { kill: () => clearInterval(timer) };
    return;
  }
  const loop = `[Console]::OutputEncoding = [Text.Encoding]::UTF8; while (Get-Process -Id ${process.pid} -ErrorAction SilentlyContinue) { ${LIST}; '--'; Start-Sleep -Milliseconds 2000 }`;
  watcher = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', loop], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
  let text = '';
  watcher.stdout.setEncoding('utf8');
  watcher.stdout.on('data', (chunk) => {
    text += chunk;
    const end = text.search(/^--\r?\n/m);
    if (end < 0) return;
    const rows = parse(text.slice(0, end));
    text = text.slice(end).replace(/^--\r?\n/, '');
    check(rows);
  });
  // The script may end while the watcher runs; `exit` below ends it.
  watcher.unref();
  watcher.stdout.unref?.();
}

/** Watches the processes of `child`, an app this script started. */
export function watchPrograms(child, { realPrograms = [] } = {}) {
  if (!child.pid) return;
  apps.set(child.pid, { realPrograms, seen: new Map() });
  child.once('exit', () => {
    apps.delete(child.pid);
    if (!apps.size) { watcher?.kill(); watcher = null; }
  });
  startWatcher();
}
process.on('exit', () => watcher?.kill());

/** Where the installed Claude Code and Codex of the user keep their data: in the home folder, in the one the system names, and where the environment says. */
export function realCliHomes(env = process.env, homes = [homedir(), userInfo().homedir]) {
  const paths = [...homes.flatMap((home) => ['.claude', '.claude.json', '.codex'].map((name) => join(home, name))), env.CLAUDE_CONFIG_DIR, env.CODEX_HOME];
  return [...new Map(paths.filter(Boolean).map((path) => [comparable(path), resolve(path)])).values()];
}

/** Every path in `root` with its time and size. Reads names and times only, never what is in a file, and follows no link. */
function listHome(root) {
  const seen = new Map();
  const add = (path) => {
    let info;
    try { info = lstatSync(path); } catch { return; }
    seen.set(path, `${info.mtimeMs} ${info.isDirectory() ? '' : info.size}`);
    if (!info.isDirectory()) return;
    let names = [];
    try { names = readdirSync(path); } catch { /* removed meanwhile */ }
    for (const name of names) add(join(path, name));
  };
  add(root);
  return seen;
}

/**
 * Looks at the real homes now; the function it returns looks again and gives the lines to print. It cannot tell who wrote: an
 * agent the user runs beside the script writes there too, so a change is a warning with the names, not a failure.
 */
export function watchCliHomes(roots = realCliHomes()) {
  const before = roots.map(listHome);
  return () => {
    let changed = false;
    const lines = roots.flatMap((root, i) => {
      const now = listHome(root);
      const changes = [...new Set([...before[i].keys(), ...now.keys()])].filter((path) => before[i].get(path) !== now.get(path));
      // A folder counts only when nothing in it explains its new time.
      const inside = new Set(changes.map(dirname));
      const told = changes.filter((path) => !inside.has(path)).sort();
      if (!told.length) return [`The real ${root} did not change.`];
      changed = true;
      const what = (path) => (!before[i].has(path) ? 'new' : now.has(path) ? 'changed' : 'gone');
      const more = told.length > 20 ? [`  and ${told.length - 20} more`] : [];
      return [`WARNING: ${told.length} change(s) in the real ${root} while this script ran:`, ...told.slice(0, 20).map((path) => `  ${what(path)} ${path}`), ...more];
    });
    if (changed) lines.push('Close the agents you run yourself and run the script again: what still changes then comes most likely from a CLI this script started.');
    return lines;
  };
}
