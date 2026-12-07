// Compile check of src-tauri/resources/installer-hooks.nsh (PLAN U3) without building the app: a small script that includes
// the hooks next to the Tauri NSIS template's own helpers (of the newest tauri-bundler in the cargo registry: the macro-only
// files of nsis\includes since tauri-bundler 2.11 / CLI 2.13, nsis\utils.nsh before) and the NSIS toolset the Tauri CLI
// uses, compiled with makensis into a temp folder. The result is never run (it would install over the real app); only the
// compiler's verdict counts.
//
// Toolset, in the CLI's own order: NSIS_PATH, a makensis.exe on PATH, then the toolset CLI 2.13 and later download
// (%LOCALAPPDATA%\tauri\NSIS-3.13, with the nsis_tauri_utils plugin in %LOCALAPPDATA%\tauri\NSIS-plugins\
// nsis_tauri_utils-<version>), then the one older CLIs downloaded (%LOCALAPPDATA%\tauri\NSIS, with the plugin in
// Plugins\x86-unicode\additional).
//
//   node scripts/check-installer-hooks.mjs
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const hooks = join(root, 'src-tauri', 'resources', 'installer-hooks.nsh');

function fail(message) {
  console.error(`check-installer-hooks: ${message}`);
  process.exit(1);
}

/** Compares dotted versions numerically (2.11.0 is newer than 2.9.0); a non-numeric suffix of a part is ignored. */
function compareVersions(a, b) {
  const pa = a.split('.').map((x) => parseInt(x, 10) || 0);
  const pb = b.split('.').map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d;
  }
  return 0;
}

if (process.platform !== 'win32') fail('Windows only (makensis from the Tauri NSIS toolset)');
const tauriDir = join(process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local'), 'tauri');
/** The x86-unicode folders of the nsis_tauri_utils plugins the CLI caches, newest version first. */
function cachedPluginDirs() {
  const base = join(tauriDir, 'NSIS-plugins');
  const prefix = 'nsis_tauri_utils-';
  if (!existsSync(base)) return [];
  return readdirSync(base)
    .filter((d) => d.startsWith(prefix))
    .sort((a, b) => compareVersions(b.slice(prefix.length), a.slice(prefix.length)))
    .map((d) => join(base, d, 'Plugins', 'x86-unicode'));
}
/** The folder of the first makensis.exe on PATH, if any. */
function makensisOnPath() {
  const found = spawnSync('where.exe', ['makensis.exe'], { encoding: 'utf8', windowsHide: true });
  const first = found.status === 0 ? found.stdout.split(/\r?\n/)[0].trim() : '';
  return first ? dirname(first) : null;
}
const systemNsis = process.env.NSIS_PATH || makensisOnPath();
const toolsets = [
  ...(systemNsis ? [{ nsis: systemNsis, plugins: cachedPluginDirs() }] : []),
  { nsis: join(tauriDir, 'NSIS-3.13'), plugins: cachedPluginDirs() },
  { nsis: join(tauriDir, 'NSIS'), plugins: [join(tauriDir, 'NSIS', 'Plugins', 'x86-unicode', 'additional')] },
];
const toolset = toolsets.find((t) => existsSync(join(t.nsis, 'makensis.exe')));
if (!toolset) fail(`no makensis.exe in ${toolsets.map((t) => t.nsis).join(', ')} (run a Tauri NSIS build once)`);
const makensis = join(toolset.nsis, 'makensis.exe');
const pluginDir = toolset.plugins.find((d) => existsSync(join(d, 'nsis_tauri_utils.dll')));
if (!pluginDir) fail(`nsis_tauri_utils.dll is missing for ${makensis} (run a Tauri NSIS build once)`);
console.log(`check-installer-hooks: ${makensis}, plugins from ${pluginDir}`);

const registry = join(process.env.CARGO_HOME ?? join(homedir(), '.cargo'), 'registry', 'src');
const bundlers = existsSync(registry)
  ? readdirSync(registry).flatMap((index) => readdirSync(join(registry, index)).filter((d) => d.startsWith('tauri-bundler-')).map((d) => join(registry, index, d)))
  : [];
const bundlerVersion = (dir) => dir.slice(dir.lastIndexOf('tauri-bundler-') + 'tauri-bundler-'.length);
const bundler = bundlers.sort((a, b) => compareVersions(bundlerVersion(a), bundlerVersion(b))).at(-1);
if (!bundler) fail('tauri-bundler is not in the cargo registry (cargo fetch first)');
const nsisTemplate = join(bundler, 'src', 'bundle', 'windows', 'nsis');
// tauri-bundler 2.11 split utils.nsh into nsis\includes. Its utils.nsh still includes all of them, shortcuts.nsh too, whose
// functions read the template's variables, so only the macro-only files installer.nsi includes are taken here, and the
// variables they declare for the template's own code are set once in the section below: makensis /WX then only reports the
// hooks' own unreferenced variables (warning 6001).
const includesDir = join(nsisTemplate, 'includes');
const splitLayout = existsSync(join(includesDir, 'utils.nsh'));
const helperFiles = splitLayout ? ['console.nsh', 'context.nsh', 'dpi.nsh', 'process.nsh', 'shell.nsh'] : [];
const helpers = splitLayout
  ? [`!addincludedir "${includesDir}"`, ...helperFiles.map((f) => `!include "${f}"`)]
  : [`!include "${join(nsisTemplate, 'utils.nsh')}"`];
const helperVars = helperFiles.flatMap((f) =>
  [...readFileSync(join(includesDir, f), 'utf8').matchAll(/^Var\s+(?:\/GLOBAL\s+)?(\w+)/gm)].map((m) => m[1]),
);

const work = mkdtempSync(join(tmpdir(), 'unimux-hooks-'));
try {
  const script = [
    'Unicode true',
    `!addplugindir "${pluginDir}"`,
    '!include FileFunc.nsh',
    '!include x64.nsh',
    '!include WordFunc.nsh',
    '!include LogicLib.nsh',
    '!include "Win\\COM.nsh"',
    '!include "Win\\Propkey.nsh"',
    '!include "Win\\RestartManager.nsh"',
    '!define MANUFACTURER "ajzak, azozowsky"',
    '!define PRODUCTNAME "unimux"',
    '!define VERSION "1.2.0"',
    '!define MAINBINARYNAME "unimux"',
    '!define BUNDLEID "com.unimux.app"',
    '!define INSTALLMODE "currentUser"',
    '!define ARCH "x64"',
    '!define STARTMENUFOLDER ""',
    '!define MANUKEY "Software\\${MANUFACTURER}"',
    '!define MANUPRODUCTKEY "${MANUKEY}\\${PRODUCTNAME}"',
    'Var UpdateMode',
    ...helpers,
    `!include "${hooks}"`,
    `OutFile "${join(work, 'hooks-check.exe')}"`,
    'RequestExecutionLevel user',
    'InstallDir "$LOCALAPPDATA\\unimux-hooks-check"',
    'Section Install',
    '  SetOutPath $INSTDIR',
    ...helperVars.map((v) => `  StrCpy $${v} ""`),
    '  !insertmacro NSIS_HOOK_PREINSTALL',
    '  !insertmacro NSIS_HOOK_POSTINSTALL',
    '  WriteUninstaller "$INSTDIR\\uninstall.exe"',
    'SectionEnd',
    'Section Uninstall',
    '  !insertmacro NSIS_HOOK_POSTUNINSTALL',
    'SectionEnd',
    '',
  ].join('\r\n');
  const nsi = join(work, 'hooks-check.nsi');
  writeFileSync(nsi, script);
  const result = spawnSync(makensis, ['/V2', '/WX', nsi], { encoding: 'utf8', windowsHide: true });
  process.stdout.write(result.stdout ?? '');
  process.stderr.write(result.stderr ?? '');
  if (result.status !== 0) fail(`makensis exited with ${result.status}`);
  console.log('check-installer-hooks: the hooks compile (makensis /WX, no warnings)');
} finally {
  rmSync(work, { recursive: true, force: true });
}
