// Starts the packaged Windows app the way the Start menu, a shortcut or the installer does: no console to attach to and no
// standard handles. 0.9.3 and 0.9.4 crashed in exactly this case (the Pty Host launch got a null stdout handle, exit code
// 0x80000003), while every check started from a terminal passed. The app runs in a scratch profile and is stopped afterwards.
// Default: the check build (npm run build:check) with MC_DATA_DIR and MC_OFFSCREEN, so nothing reaches the real profile
// and no window shows; a release unimux.exe ignores both, so it is only run with --ci (the CI machine of U4).
//
// --install [setup.exe] (CI only, PLAN U4): installs the release installer silently into a scratch folder
// (`/S /D=<dir>`; default release/unimux-Setup-*.exe), checks the installed files and starts the INSTALLED unimux.exe. A release
// exe uses the machine's real roaming profile, so this mode refuses to run outside GitHub Actions.
// It also checks the call the 1.1.x update window ends with (`ELECTRON_RUN_AS_NODE=1 unimux.exe -e <script>`, PLAN U3): it
// exits 0 without a window and removes `<data>/update/runtime` only, never a folder a crafted script names.
//
// --exercise (check build only): while the app runs like that, a Claude, a Codex and an ACP agent (the fake providers) each
// answer a message, none of the processes the app started may show a window, and the helper modes of the exe (`--notify`,
// `--run`, `--mcp-stdio-bridge`) start without a console and standard handles too.
// Usage: node scripts/smoke-start.mjs [exe] [--ci] [--exercise] | node scripts/smoke-start.mjs --install [setup.exe] --ci
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { scrubAppEnv } from './app-env.mjs';
import { seedState, seedTrust } from './chat-seed.mjs';
import { checkPrograms, guardEnv, watchPrograms } from './cli-guard.mjs';
import { fakeProvidersDir } from './fake-providers.mjs';
import { appBinary } from './real-app.mjs';
import { connectPage, freePort, waitFor } from './tauri-app.mjs';

if (process.platform !== 'win32') {
  console.log('Start without a console: Windows only, skipped');
  process.exit(0);
}

const args = process.argv.slice(2);
const ci = args.includes('--ci');
const installAt = args.indexOf('--install');
const install = installAt >= 0;
const exercise = args.includes('--exercise');
const onCiMachine = process.env.GITHUB_ACTIONS === 'true';
if (install && !(ci && onCiMachine)) throw new Error('--install runs a real installer and starts a release build on the real profile: --ci and GitHub Actions only');
const scratch = mkdtempSync(join(tmpdir(), 'unimux-start-'));

/** Installs the release setup silently into the scratch folder and returns the installed exe. */
function installRelease() {
  const given = args[installAt + 1] && !args[installAt + 1].startsWith('--') ? resolve(args[installAt + 1]) : undefined;
  const found = given ? [given] : readdirSync('release').filter((n) => /^unimux-Setup-\d+\.\d+\.\d+\.exe$/.test(n)).map((n) => resolve('release', n));
  if (found.length !== 1 || !existsSync(found[0])) throw new Error(`Expected one release installer, found: ${found.join(', ') || 'none'}`);
  const dir = join(scratch, 'installed');
  // NSIS takes /D= last and unquoted, so the folder must not contain spaces.
  if (/\s/.test(dir)) throw new Error(`The install folder must not contain spaces: ${dir}`);
  const result = spawnSync(found[0], ['/S', `/D=${dir}`], { stdio: 'inherit', windowsHide: true, windowsVerbatimArguments: true, timeout: 300_000 });
  if (result.status !== 0) throw new Error(`The installer failed: exit ${result.status ?? result.error?.message}`);
  // The pty runtime travels as bundle resources (tauri.windows.conf.json): without them no terminal starts.
  for (const file of ['unimux.exe', 'unimux-voice.exe', 'resources/conpty/x64/conpty.dll', 'resources/conpty/x64/OpenConsole.exe']) {
    if (!existsSync(join(dir, file))) throw new Error(`The installer did not write ${file}`);
  }
  // It does what it is for only with models, but whether its library works on this Windows is seen without them.
  const voice = spawnSync(join(dir, 'unimux-voice.exe'), ['--check'], { encoding: 'utf8', windowsHide: true, timeout: 60_000 });
  if (voice.status !== 0) throw new Error(`The installed unimux-voice.exe does not work: exit ${voice.status ?? voice.error?.message}`);
  console.log(`Installed ${found[0]} into ${dir}`);
  return join(dir, 'unimux.exe');
}

const executable = install ? installRelease() : resolve(args.find((a) => !a.startsWith('--')) ?? appBinary());
if (!existsSync(executable)) throw new Error(`Packaged app not found: ${executable}`);
const checkBuild = /[\\/]target[\\/]check[\\/]/i.test(executable);
if (!checkBuild && !(ci && onCiMachine)) throw new Error(`${executable} is not the check build: a release build ignores MC_DATA_DIR and would start on the real profile (use --ci on a CI machine)`);
if (exercise && !checkBuild) throw new Error('--exercise needs the check build: a release build has no DevTools port and no fake providers');
const home = join(scratch, 'home');
for (const dir of ['AppData/Roaming', 'AppData/Local']) mkdirSync(join(home, dir), { recursive: true });
// The Tauri app's roaming folder (FOLDERID_RoamingAppData) follows the USERPROFILE given below, so even a release exe
// stays in the scratch home.
const profile = join(home, 'AppData', 'Roaming', 'unimux');
mkdirSync(profile, { recursive: true });

/**
 * The 1.1.x update window's last call: `<appExe> -e <script>` with ELECTRON_RUN_AS_NODE=1. The app must exit 0 within the
 * one-liner's 3 s delay plus its retries, without a window (no startup.log) and must remove nothing but the runtime folder.
 */
function checkLegacyEvalCall() {
  const updateDir = join(profile, 'update');
  const runtime = join(updateDir, 'runtime');
  const decoy = join(updateDir, 'keep-me');
  for (const dir of [runtime, decoy]) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'file.txt'), 'x');
  }
  const script = (dir) => `setTimeout(()=>{try{require('fs').rmSync(${JSON.stringify(dir)},{recursive:true,force:true,maxRetries:10,retryDelay:500})}catch{}},3000)`;
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1', APPDATA: join(home, 'AppData', 'Roaming'), LOCALAPPDATA: join(home, 'AppData', 'Local'), USERPROFILE: home };
  if (checkBuild) env.MC_DATA_DIR = profile;
  const call = (dir) => {
    const started = Date.now();
    const result = spawnSync(executable, ['-e', script(dir)], { env, cwd: tmpdir(), stdio: 'ignore', windowsHide: true, timeout: 30_000 });
    if (result.error || result.status !== 0) throw new Error(`-e call: exit ${result.status ?? result.error?.message}`);
    return Date.now() - started;
  };
  const crafted = call(decoy);
  if (!existsSync(join(decoy, 'file.txt'))) throw new Error('-e call removed a folder that is not <data>/update/runtime');
  const real = call(runtime);
  if (existsSync(runtime)) throw new Error('-e call did not remove <data>/update/runtime');
  if (!existsSync(join(decoy, 'file.txt'))) throw new Error('-e call removed more than <data>/update/runtime');
  if (existsSync(join(profile, 'startup.log'))) throw new Error('-e call started the app (startup.log written)');
  rmSync(updateDir, { recursive: true, force: true });
  console.log(`-e call OK: exit 0 after ${real} ms (crafted script ${crafted} ms), only update/runtime removed, no app start`);
}
// Startup marks that say the start is done: the app and its page loaded.
const readyMarks = ['app-ready', 'page-loaded'];
const startupLog = join(profile, 'startup.log');
const pidFile = join(scratch, 'app.pid');

// CreateProcess with STARTF_USESTDHANDLES and null handles, DETACHED_PROCESS so the app cannot borrow the console
// of this script, which would hand the app valid handles again. The app's profile follows APPDATA, its home USERPROFILE.
// With -ExeArgs the exe is one of its helper modes: it has to end by itself, and the exit code is all that is printed.
const launcher = join(scratch, 'launch.ps1');
writeFileSync(launcher, `
param([string]$Exe, [string]$HomeDir, [string]$StartupLog, [string]$PidFile, [string]$Ready1, [string]$Ready2, [string]$DataDir = '', [int]$TimeoutSeconds = 90, [int]$AliveSeconds = 8, [int]$DebugPort = 0, [string]$FakeProviders = '', [string]$ExeArgs = '')
$ErrorActionPreference = 'Stop'
Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class NoConsoleLaunch {
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
  public struct STARTUPINFO { public int cb; public string lpReserved; public string lpDesktop; public string lpTitle; public int dwX; public int dwY; public int dwXSize; public int dwYSize; public int dwXCountChars; public int dwYCountChars; public int dwFillAttribute; public int dwFlags; public short wShowWindow; public short cbReserved2; public IntPtr lpReserved2; public IntPtr hStdInput; public IntPtr hStdOutput; public IntPtr hStdError; }
  [StructLayout(LayoutKind.Sequential)]
  public struct PROCESS_INFORMATION { public IntPtr hProcess; public IntPtr hThread; public int dwProcessId; public int dwThreadId; }
  [DllImport("kernel32.dll", SetLastError=true, CharSet=CharSet.Unicode)]
  public static extern bool CreateProcess(string app, string cmd, IntPtr pa, IntPtr ta, bool inherit, uint flags, IntPtr env, string cwd, ref STARTUPINFO si, out PROCESS_INFORMATION pi);
  [DllImport("kernel32.dll")] public static extern bool GetExitCodeProcess(IntPtr h, out uint code);
  [DllImport("kernel32.dll")] public static extern uint WaitForSingleObject(IntPtr h, uint ms);
}
"@
$env:APPDATA = Join-Path $HomeDir 'AppData\\Roaming'
$env:LOCALAPPDATA = Join-Path $HomeDir 'AppData\\Local'
$env:USERPROFILE = $HomeDir
# The Tauri check build: the scratch data dir and an off-screen window (a release build ignores both, see --ci).
if ($DataDir) { $env:MC_DATA_DIR = $DataDir; $env:MC_OFFSCREEN = '1' }
if ($DebugPort) { $env:MC_DEBUG_PORT = $DebugPort }
if ($FakeProviders) { $env:MC_FAKE_PROVIDERS = $FakeProviders }
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
$si = New-Object NoConsoleLaunch+STARTUPINFO
$si.cb = [Runtime.InteropServices.Marshal]::SizeOf($si); $si.dwFlags = 0x100
$pi = New-Object NoConsoleLaunch+PROCESS_INFORMATION
# DETACHED_PROCESS: no console for the app either.
if (-not [NoConsoleLaunch]::CreateProcess($Exe, ('"' + $Exe + '" ' + $ExeArgs).TrimEnd(), [IntPtr]::Zero, [IntPtr]::Zero, $false, 0x00000008, [IntPtr]::Zero, (Split-Path $Exe), [ref]$si, [ref]$pi)) {
  Write-Output ('CreateProcess failed: ' + [Runtime.InteropServices.Marshal]::GetLastWin32Error()); exit 2
}
$appPid = $pi.dwProcessId
# For the Node side: it stops the app if this script itself is cut off by its timeout.
Set-Content -Path $PidFile -Value $appPid
$exited = { [NoConsoleLaunch]::WaitForSingleObject($pi.hProcess, 0) -eq 0 }
$exitText = { $c = [uint32]0; [NoConsoleLaunch]::GetExitCodeProcess($pi.hProcess, [ref]$c) | Out-Null; '0x{0:X}' -f $c }
if ($ExeArgs) {
  if ([NoConsoleLaunch]::WaitForSingleObject($pi.hProcess, $TimeoutSeconds * 1000) -ne 0) { Write-Output ('did not end within ' + $TimeoutSeconds + ' s'); taskkill /PID $appPid /T /F | Out-Null; exit 1 }
  Write-Output (& $exitText); exit 0
}
$deadline = (Get-Date).AddSeconds($TimeoutSeconds)
$ready = $false
while ((Get-Date) -lt $deadline) {
  if (& $exited) { Write-Output ('The app exited during start, exit code ' + (& $exitText)); exit 1 }
  if ((Test-Path $StartupLog) -and ((Get-Content $StartupLog -Raw) -match $Ready1 -and (Get-Content $StartupLog -Raw) -match $Ready2)) { $ready = $true; break }
  Start-Sleep -Milliseconds 250
}
if (-not $ready) { Write-Output 'The app did not finish its start in time'; taskkill /PID $appPid /T /F | Out-Null; exit 1 }
# 0.9.4 died about two seconds after the window: the app has to stay up a while after the terminal process started.
[NoConsoleLaunch]::WaitForSingleObject($pi.hProcess, $AliveSeconds * 1000) | Out-Null
if (& $exited) { Write-Output ('The app exited after its start, exit code ' + (& $exitText)); exit 1 }
Write-Output ('Started without a console and still running after ' + $AliveSeconds + ' s: ' + ((Get-Content $StartupLog | Select-Object -Last 1)))
taskkill /PID $appPid /T /F | Out-Null
[NoConsoleLaunch]::WaitForSingleObject($pi.hProcess, 10000) | Out-Null
exit 0
`);

// The process tree of the app, four times: a line "<sample> <name> <main window>" for each process.
const SAMPLES = 4;
const sampler = join(scratch, 'sample.ps1');
writeFileSync(sampler, `
param([int]$AppPid)
foreach ($sample in 1..${SAMPLES}) {
  $all = @(Get-CimInstance Win32_Process)
  $tree = @($all | Where-Object { $_.ProcessId -eq $AppPid })
  for ($i = 0; $i -lt $tree.Count; $i++) {
    # A process older than its "parent" only has the id of one that ended.
    foreach ($p in $all) { if ($p.ParentProcessId -eq $tree[$i].ProcessId -and $p.CreationDate -ge $tree[$i].CreationDate -and $tree -notcontains $p) { $tree += $p } }
  }
  foreach ($p in $tree) {
    $window = (Get-Process -Id $p.ProcessId -ErrorAction SilentlyContinue).MainWindowHandle
    Write-Output ('{0} {1} {2}' -f $sample, $p.Name, [long]$window)
  }
  Start-Sleep -Milliseconds 500
}
`);

/** Runs a PowerShell script; `onChild` gets its process. Resolves to { status, stdout, stderr } when it ended. */
function powershell(file, params, { env, timeout, onChild = () => {} } = {}) {
  const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file, ...params], { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, timeout });
  onChild(child);
  const out = { stdout: '', stderr: '' };
  for (const name of ['stdout', 'stderr']) child[name].setEncoding('utf8').on('data', (text) => { out[name] += text; });
  return new Promise((done, fail) => {
    child.on('error', fail);
    child.on('close', (status, signal) => {
      if (signal) out.stderr += `${file} was stopped after ${timeout} ms\n`;
      done({ status: status ?? 1, ...out });
    });
  });
}

const appEnv = guardEnv({ ...scrubAppEnv({ ...process.env }), USERPROFILE: home, ...(exercise ? { HOME: home, CLAUDE_CONFIG_DIR: null, MC_TEST_TOASTS: '1' } : {}) });
/** The parameters of every start; `pid`: the file that gets the process id. */
const launchParams = (pid) => ['-Exe', executable, '-HomeDir', home, '-StartupLog', startupLog, '-PidFile', pid, '-Ready1', readyMarks[0], '-Ready2', readyMarks[1], ...(checkBuild ? ['-DataDir', profile] : [])];

const js = JSON.stringify;
/** Each provider with the program that stands in for it. */
const FAKES = { claude: 'fake-claude.exe', codex: 'fake-codex-app-server.exe', opencode: 'fake-acp.exe' };
const say = (line) => console.log(`exercise: ${line}`);

/** The app with a project the user trusts; returns what the launcher needs and the id of the project. */
async function prepareExercise() {
  const project = join(scratch, 'project');
  mkdirSync(project);
  const { projectId } = seedState(profile, { projectPath: project, settings: { providers: { opencode: { enabled: true } } } });
  seedTrust(profile, project);
  const port = await freePort();
  return { projectId, port, params: ['-AliveSeconds', '90', '-DebugPort', String(port), '-FakeProviders', await fakeProvidersDir()] };
}

/** One turn of every provider at the same time, with the windows of the processes looked at meanwhile. */
async function exerciseTurns(page, projectId) {
  const chat = async (method, ...params) => {
    const answer = await page.evaluate(`window.mc.chat.${method}(...${js(params)})`);
    if (!answer?.ok) throw new Error(`chat.${method}: ${js(answer)}`);
    return answer;
  };
  const threads = {};
  for (const provider of Object.keys(FAKES)) threads[provider] = (await chat('start', { projectId, provider, permission: 'ask' })).thread.id;

  const samples = powershell(sampler, ['-AppPid', readFileSync(pidFile, 'utf8').trim()], { timeout: 60_000 });
  // A sampler that cannot start must not end the script while the turns are waited for; it is awaited below.
  samples.catch(() => {});
  // Four seconds of text, so the processes are there while the samples are taken.
  await Promise.all(Object.values(threads).map((id) => chat('send', id, { text: '/scenario slow-stream', attachments: [] }, 'queue')));
  for (const [provider, id] of Object.entries(threads)) {
    const turn = await waitFor(page, `window.mc.chat.read(${js(id)}).then((a) => a.page.events.map((e) => e.event).find((e) => e.type === 'turnEnded'))`, 30_000, `the end of the ${provider} turn`);
    if (turn.status.status !== 'completed') throw new Error(`the ${provider} turn ended as ${js(turn.status)}`);
    say(`${provider} turn completed in ${turn.durationMs} ms`);
  }

  const { status, stdout, stderr } = await samples;
  if (status !== 0) throw new Error(`the process tree could not be read: ${stderr}`);
  const rows = stdout.split(/\r?\n/).filter(Boolean).map((line) => /^(\d+) (.+) (-?\d+)$/.exec(line).slice(1));
  const taken = new Set(rows.map(([sample]) => sample)).size;
  const unseen = Object.values(FAKES).filter((fake) => !rows.some(([, name]) => name.toLowerCase() === fake));
  if (taken !== SAMPLES || unseen.length) throw new Error(`the ${taken} samples say nothing about the windows of ${unseen.join(', ') || 'the whole run'}`);
  const shown = new Set(rows.filter(([, name, window]) => window !== '0' && !/^(unimux|msedgewebview2)\.exe$/i.test(name)).map(([, name]) => name));
  if (shown.size) throw new Error(`a window in the app's process tree: ${[...shown].join(', ')}`);
  say(`no console window in the app's process tree (${SAMPLES} samples)`);
}

/** A helper mode of the exe with null handles: any exit code of its own is fine, an exception code is a crash. */
async function exerciseHelper(name, exeArgs) {
  // One token with a colon: PowerShell takes a value that begins with a dash for a parameter.
  const { status, stdout, stderr } = await powershell(launcher, [...launchParams(join(scratch, 'helper.pid')), '-TimeoutSeconds', '20', `-ExeArgs:${exeArgs}`], { env: appEnv, timeout: 60_000 });
  const code = stdout.trim();
  if (status !== 0 || !/^0x[0-9A-F]+$/.test(code)) throw new Error(`${name}: ${code || stderr}`);
  if (Number(code) >= 0x80000000) throw new Error(`${name} crashed: ${code}`);
  say(`${name} exited ${code} (not a crash)`);
}

async function runExercise({ projectId, port }) {
  const page = await connectPage(port, { timeoutMs: 90_000 });
  try {
    await waitFor(page, 'window.__mc?.useStore?.getState?.().ready === true', 60_000, 'the page of the app');
    await exerciseTurns(page, projectId);
  } finally {
    page.close();
  }
  await exerciseHelper('--notify without a running wait', '--notify 00000000-0000-4000-8000-000000000000');
  await exerciseHelper('--run of an unknown automation', '--run 00000000-0000-4000-8000-000000000000');
  await exerciseHelper('--mcp-stdio-bridge with null handles', `--mcp-stdio-bridge "${join(scratch, 'missing.json')}"`);
  checkPrograms();
}

/** The start with the exercise in the middle: the launcher keeps the app for 90 s and must not end before it is done. */
async function launchAndExercise() {
  const prepared = await prepareExercise();
  let child;
  let done = false;
  const launch = powershell(launcher, [...launchParams(pidFile), ...prepared.params], { env: appEnv, timeout: 240_000, onChild: (c) => { child = c; watchPrograms(c); } });
  const ended = launch.then((result) => {
    if (!done) throw new Error(`the app ended before the exercise was done: ${result.stdout.trim() || result.stderr.trim()}`);
  });
  try {
    await Promise.race([runExercise(prepared), ended]);
    done = true;
  } catch (error) {
    // The launcher waits out its 90 s otherwise.
    done = true;
    if (child.exitCode === null) spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    const result = await launch;
    return { ...result, status: 1, stderr: `${result.stderr}exercise: ${error.message}\n` };
  }
  return launch;
}

let status = 1;
try {
  checkLegacyEvalCall();
  const result = exercise ? await launchAndExercise() : await powershell(launcher, launchParams(pidFile), { env: appEnv, timeout: 180_000 });
  process.stdout.write(result.stdout ?? '');
  process.stderr.write(result.stderr ?? '');
  status = result.status ?? 1;
  if (status !== 0) {
    // A fresh profile also checks for updates: on a build older than the latest release the app may update and quit.
    for (const name of ['crash.log', 'updater.log']) {
      const file = join(profile, name);
      if (existsSync(file)) process.stderr.write(`${name}:\n${readFileSync(file, 'utf8').split('\n').slice(-30).join('\n')}\n`);
    }
  }
} finally {
  // The launcher stops the app itself; this covers a launcher cut off by the timeout.
  if (existsSync(pidFile)) spawnSync('taskkill', ['/PID', readFileSync(pidFile, 'utf8').trim(), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
  try { rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 }); }
  catch (error) { console.warn(`Scratch profile not removed: ${error.message}`); }
}
if (status !== 0) {
  console.error('Start without a console FAILED');
  process.exit(1);
}
console.log('Start without a console OK');
