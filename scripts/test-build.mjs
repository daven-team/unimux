// The test build that the user clicks through by hand before a release: the check build of this checkout on a copy of their
// own saved state, next to the unimux they work with. Windows only.
//
//   node scripts/test-build.mjs [--root D:\Projekty\_unimux-test-130] [--no-build] [--fresh]
//
// It builds (`npm run build:check:voice`, not with --no-build), copies the state once (`<root>\data` stays as the user left it;
// --fresh throws it away and copies again) and writes `<root>\start-unimux-1.3.0-test.cmd`. It starts nothing itself.
//
// Unlike the checks, the app the user starts then has their real folders, CLIs and sign-ins. So the copy keeps every name,
// path and text, and only what would act by itself at a start is off: every switch that scripts/state-rewrite.mjs always
// sets or removes, and the detached tabs that would connect to a server. Nothing is paused: what the user makes there works
// at once, and old tasks and messages count as delivered. The data folder of unimux is only read, and from it
// only state.json: no accounts, no vault, no tokens.
import { execSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { ruleOf } from './state-rewrite.mjs';
import { stateType } from './state-types.mjs';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_ROOT = 'D:\\Projekty\\_unimux-test-130';
const START_FILE = 'start-unimux-1.3.0-test.cmd';

/** The only files of the data folder that are copied. */
export const ALLOWED_COPY = Object.freeze(['state.json']);

/** `path` is `folder` or inside it (upper and lower case are the same). */
function isWithin(path, folder) {
  const way = win32.relative(folder, path);
  return way !== '..' && !way.startsWith('..\\') && !win32.isAbsolute(way);
}

/** Throws when the test folder is, or is inside, the data folder of unimux or the repository. */
export function assertSafeTestRoot(realDataDir, testRoot, repoRoot) {
  if (isWithin(testRoot, realDataDir)) throw new Error(`the test folder is in the data folder of unimux itself: ${testRoot}`);
  if (isWithin(testRoot, repoRoot)) throw new Error(`the test folder is in the repository: ${testRoot}`);
}

/** What goes where; `present`: the names in the data folder. */
export function copyPlan(realDataDir, testRoot, present) {
  return ALLOWED_COPY.filter((name) => present.includes(name)).map((name) => ({ from: win32.join(realDataDir, name), to: win32.join(testRoot, 'data', name) }));
}

/**
 * The file the user opens. Switches of the check build (MC_*) that whoever opens it may have do not reach the app, and
 * without the data folder of the copy nothing starts: the app would take the real one.
 */
export function startScript(root, exe) {
  const text = (path) => path.replaceAll('%', '%%');
  return [
    '@echo off',
    'chcp 65001 >nul',
    'for /f "delims==" %%v in (\'set MC_ 2^>nul\') do set "%%v="',
    `set "MC_DATA_DIR=${text(win32.join(root, 'data'))}"`,
    'if not defined MC_DATA_DIR exit /b 1',
    `start "" "${text(exe)}"`,
    '',
  ].join('\r\n');
}

// ── the copy that does nothing by itself ─────────────────────────────────────

const cell = (field) => `projects[].tabs[].cells[].${field}`;
const closedCell = (field) => `projects[].archive[].cells[].${field}`;
const DETACHED = 'detachedWindows[]';
/** Detached tabs whose window connects to a server or a database as soon as it opens. */
const CONNECTS = new Set(['remote', 'db', 'redis']);

/**
 * What the copy does not take from scripts/state-rewrite.mjs, which pauses everything: with that, nothing new could be tried
 * either. So there is no pause here, and what was left to deliver counts as delivered instead.
 */
export const NOT_PAUSED = Object.freeze(['automation.paused', 'settings.dashboardScriptsPaused']);
const DELIVERIES = Object.freeze(['automation.tasks[].delivery', 'automation.messages[].delivery']);

/** [places, what the user is told when one of them was changed]. Without a text: part of another line, or of a closed grid. */
const OFF = [
  [[cell('heldBack')], (n) => `Komórki w siatkach (${n}): żaden agent ani terminal nie startuje sam i żadna rozmowa się nie wznawia. Włączenie: „Uruchom ponownie” na komórce, w komórce SSH „Połącz”. Zamknięta siatka otwarta na nowo startuje swoje komórki od razu.`],
  [[cell('promptQueue.paused')], (n) => `Kolejki promptów (${n}): wstrzymane. Włączenie: „Wznów kolejkę” w komórce.`],
  [DELIVERIES, (n) => `Stare zadania i wiadomości agentów (${n}): zostają na liście, ale nikt ich już nie dostanie sam. Nowe działają od razu.`],
  [['settings.sshRestoreSessions'], () => 'Przywracanie sesji SSH przy starcie: wyłączone. Włączenie: Ustawienia > Terminal i SSH > „Przywracaj połączenia SSH”.'],
  [['sshHosts[].reconnectOnStart'], (n) => `Hosty SSH (${n}): nie łączą się same przy starcie. Włączenie: edycja hosta > „Łącz ponownie po uruchomieniu aplikacji”.`],
  [[DETACHED], (n) => `Osobne okna z plikiem z serwera albo z tabelą bazy (${n}): usunięte z kopii, bo łączyłyby się od razu. Otwórz je na nowo z panelu „SFTP” albo „Bazy danych”.`],
  [['settings.accountSwitch.enabled', 'settings.accountSwitch.codex'], () => 'Switcher kont: wyłączony. Włączenie: Ustawienia > Dostawcy i konta > „Przełączaj konta, gdy skończy się limit”.'],
  [[cell('accountGroup'), closedCell('accountGroup'), 'settings.agentMode.agents{}.accountGroup', 'settings.accountSwitch.group.*'], (n) => `Grupy kont (${n}): zostały na liście, ale nic z nich nie korzysta. Włączenie: Ustawienia > Dostawcy i konta > „Używaj”.`],
  [['settings.accountSwitch.sessions'], () => 'Otwarte rozmowy po zmianie konta: znowu pytają. Zmiana: Ustawienia > Dostawcy i konta > „Otwarte rozmowy Claude po zmianie konta”.'],
  [['settings.resumeAfterLoginChange'], () => 'Wznawianie sesji po zmianie konta: wyłączone. Włączenie: Ustawienia > Dostawcy i konta > „Po zmianie konta wznawiaj sesje wstrzymane przez Claude Code”.'],
  [['settings.agentMode.agents{}.onLimit'], (n) => `Agenci, którzy po limicie wracają do pracy sami (${n}): w kopii najpierw zapytają. Włączenie: panel agenta > „Przy limicie”.`],
  [['settings.routinesEnabled'], () => 'Automatyzacje: jeszcze nie działają same. Włącza je zapisanie pierwszej z porą albo „Wznów” na ich stronie.'],
  [['settings.mcpServers[].enabled'], (n) => `Własne narzędzia (${n}): wyłączone. Włączenie: Ustawienia > Zaawansowane > „Własne narzędzia”.`],
  [['settings.backgroundLoad'], () => 'Wczytywanie siatek w tle: tylko widoczna siatka. Zmiana: Ustawienia > Zaawansowane > Inne zmienione ustawienia > „Wczytywanie sesji w tle po uruchomieniu”.'],
  [['settings.updateMode'], () => 'Pytanie o aktualizację przy starcie: wyłączone.'],
  [[cell('ssh.resume'), closedCell('ssh.resume'), closedCell('heldBack'), closedCell('promptQueue.paused')], null],
];
export const HELD_PLACES = OFF.flatMap(([places]) => places);

/** One line for everything that was changed; `off`: how often per place (holdBack). */
export function offLines(off) {
  return OFF.flatMap(([places, text]) => {
    const n = places.reduce((sum, place) => sum + (off.get(place) ?? 0), 0);
    return n && text ? [text(n)] : [];
  });
}

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * The state as it is, without anything that starts, connects or runs by itself: only the places whose rule in
 * scripts/state-rewrite.mjs is a fixed value or a removal change, but for NOT_PAUSED. The state passed in is not changed.
 */
export function holdBack(state) {
  const off = new Map();
  const note = (place) => { off.set(place, (off.get(place) ?? 0) + 1); };
  const walk = (value, type, place) => {
    if (Array.isArray(value)) return type.items ? value.map((item) => walk(item, type.items, `${place}[]`)) : value;
    if (!isRecord(value)) return value;
    const placeOf = (key) => (place ? `${place}.${key}` : key);
    const out = {};
    for (const [key, field] of Object.entries(value)) {
      const known = Object.hasOwn(type.fields ?? {}, key) ? type.fields[key] : null;
      if (known && ruleOf(placeOf(key)) === 'unset') { if (field) note(placeOf(key)); continue; }
      const next = known ?? type.values;
      out[key] = next ? walk(field, next, known ? placeOf(key) : `${place}{}`) : field;
    }
    // Also a switch that the file does not have: its default may be on.
    for (const key of Object.keys(type.fields ?? {})) {
      const rule = ruleOf(placeOf(key));
      if (!isRecord(rule) || out[key] === rule.set || NOT_PAUSED.includes(placeOf(key))) continue;
      note(placeOf(key));
      out[key] = rule.set;
    }
    return out;
  };
  const next = walk(state, stateType(), '');
  if (isRecord(next.automation)) next.automation.paused = false;
  if (isRecord(next.settings)) delete next.settings.dashboardScriptsPaused;
  for (const [i, list] of ['tasks', 'messages'].entries()) {
    if (!Array.isArray(next.automation?.[list])) continue;
    next.automation[list] = next.automation[list].map((item) => {
      if (item?.delivery !== 'pending') return item;
      note(DELIVERIES[i]);
      const { deliveryError: _gone, ...rest } = item;
      return { ...rest, delivery: 'native' };
    });
  }
  if (Array.isArray(next.detachedWindows)) {
    next.detachedWindows = next.detachedWindows.filter((w) => {
      const connects = CONNECTS.has(w?.target?.reopen?.kind);
      if (connects) note(DETACHED);
      return !connects;
    });
  }
  return { state: next, off };
}

/** What is said when the data of the last time stays: this script does not change it, so it may still be paused. */
export function keptLines(json) {
  let state = null;
  try { state = JSON.parse(json); } catch { /* The app says so itself. */ }
  const isPaused = state?.automation?.paused === true || state?.settings?.dashboardScriptsPaused === true;
  return [
    'Dane testowe z poprzedniego razu zostały i nic w nich nie zmieniono. Nowa kopia: --fresh albo inny --root.',
    ...(isPaused ? ['Automatyzacje są w nich wstrzymane. Włączenie: „Wznów” na stronie „Automatyzacje” albo „Pulpit”.'] : []),
  ];
}

// ── the script ───────────────────────────────────────────────────────────────

/** `path` with every link in it followed, also when its end does not exist yet. */
function realOf(path) {
  if (existsSync(path)) return realpathSync.native(path);
  const parent = win32.dirname(path);
  return parent === path ? path : win32.join(realOf(parent), win32.basename(path));
}

function main() {
  const { values } = parseArgs({ options: { root: { type: 'string', default: DEFAULT_ROOT }, 'no-build': { type: 'boolean' }, fresh: { type: 'boolean' } } });
  if (process.platform !== 'win32' || !process.env.APPDATA) throw new Error('the test build is for Windows');
  const root = win32.resolve(values.root);
  const realDataDir = win32.join(process.env.APPDATA, 'unimux');
  const data = win32.join(root, 'data');
  const start = win32.join(root, START_FILE);
  assertSafeTestRoot(realDataDir, root, REPO);
  assertSafeTestRoot(realOf(realDataDir), realOf(data), realOf(REPO));
  // The start file is written before the data: a data folder without it is someone else's.
  if (existsSync(data) && !existsSync(start)) throw new Error(`${data} was not made by this script: choose another --root`);

  if (!values['no-build']) execSync('npm run build:check:voice', { cwd: REPO, stdio: 'inherit' });
  const exe = win32.join(REPO, 'src-tauri', 'target', 'check', 'release', 'unimux.exe');
  if (!existsSync(exe)) throw new Error('no check build found: run this without --no-build');

  const kept = !values.fresh && existsSync(win32.join(data, 'state.json'));
  const copies = kept ? [] : copyPlan(realDataDir, root, existsSync(realDataDir) ? readdirSync(realDataDir) : []).map(({ from, to }) => ({ to, ...holdBack(JSON.parse(readFileSync(from, 'utf8'))) }));

  if (values.fresh && existsSync(data)) {
    // In one step, and only when nothing has a file of it open.
    const old = `${data}-old-${Date.now()}`;
    try { renameSync(data, old); } catch (error) { throw new Error(`close the test build first, its data folder is in use (${error.code})`); }
    rmSync(old, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
  mkdirSync(root, { recursive: true });
  writeFileSync(start, startScript(root, exe));
  mkdirSync(data, { recursive: true });
  for (const { to, state } of copies) {
    writeFileSync(`${to}.new`, JSON.stringify(state, null, 2));
    renameSync(`${to}.new`, to);
  }

  if (kept) for (const line of keptLines(readFileSync(win32.join(data, 'state.json'), 'utf8'))) console.log(line);
  else if (!copies.length) console.log('Nie ma zapisanego stanu unimux do skopiowania: wersja testowa wystartuje pusta.');
  else {
    console.log('\nKopia Twojego stanu jest gotowa. Projekty, siatki, notatki, snippety, hosty i bazy są na miejscu. Wyłączone na start:');
    for (const line of offLines(copies[0].off)) console.log(`- ${line}`);
    console.log('Nie skopiowano: zapisanych kont, haseł i kluczy SSH, haseł baz. Wersja testowa zapyta o nie, gdy będą potrzebne.');
  }
  console.log('Uwaga: foldery projektów, repozytoria, serwery i logowania CLI są prawdziwe, więc to, co w niej uruchomisz lub usuniesz, dzieje się naprawdę.');
  console.log('Nie wznawiaj w niej rozmowy, która jest otwarta w Twoim zwykłym unimux.\n');
  console.log(`Test build ready: ${start}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main(); } catch (error) { console.error(`FAIL ${error.message}`); process.exit(1); }
}
