// Real-app check of Settings > Dostawcy (1.3.0): the provider list, "Użyj" for a program that is on the disk, and the page of
// a provider with its API key, a plain variable, a secret one and the diagnostics, then "Nie używaj". The secrets must reach
// neither state.json, the vault file as plain text nor the copied diagnostics. Then Qwen Code is installed from its page (MC_INSTALL_COMMAND_OVERRIDE: a copy of a fake script), gets
// an update offered (MC_PROVIDER_VERSIONS_FILE) and opens its sign-in terminal, which is cancelled. Gemini and Qwen Code are
// fake scripts in the scratch folder; no vendor CLI is installed or needed.
// Run: npm run build:check && node scripts/verify-providers-page.mjs
// The two screenshots stay in a temp folder of their own (their paths are printed); everything else is removed.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeScratch } from './app-env.mjs';
import { connectPage, freePort, killTree, launchApp, sleep, waitExit, waitFor } from './tauri-app.mjs';
import { tid, tidStart } from './testids.mjs';

const js = JSON.stringify;
const SECRET = 'verify-secret-value';
const API_KEY = 'verify-api-key-value';
const PROVIDERS = 15;
/** What the fake Qwen Code prints when it starts without arguments, as its sign-in does; then it waits. */
const SIGN_IN_PROMPT = 'fake qwen sign-in';

const dataDir = mkdtempSync(join(tmpdir(), 'unimux-providers-data-'));
const scratch = mkdtempSync(join(tmpdir(), 'unimux-providers-'));
const shots = mkdtempSync(join(tmpdir(), 'unimux-providers-shots-'));
const WIN = process.platform === 'win32';
const stateFile = join(dataDir, 'state.json');
const versionsFile = join(scratch, 'versions.json');
/** Where the fake install puts Qwen Code (UNIMUX_QWEN_PATH: a real one on PATH is never used). */
const qwenFile = join(scratch, 'bin', WIN ? 'qwen.cmd' : 'qwen');
const vaultFile = join(dataDir, 'providers', 'vault.json');

let step = 'start';
let child;
let page;

/** A `gemini` that only answers with a version. */
function fakeGemini() {
  const file = join(scratch, WIN ? 'gemini.cmd' : 'gemini');
  writeFileSync(file, WIN ? '@echo 0.9.1\r\n' : '#!/bin/sh\necho 0.9.1\n');
  if (!WIN) chmodSync(file, 0o755);
  return file;
}

/** The install command of the check: it copies a fake `qwen` to its place. */
function fakeQwenInstall() {
  mkdirSync(join(scratch, 'bin'));
  const file = join(scratch, WIN ? 'qwen-package.cmd' : 'qwen-package');
  writeFileSync(file, WIN
    ? `@if "%~1"=="--version" (echo 0.1.0) else (echo ${SIGN_IN_PROMPT}& pause >nul)\r\n`
    : `#!/bin/sh\nif [ "$1" = "--version" ]; then echo 0.1.0; else echo "${SIGN_IN_PROMPT}"; read -r _; fi\n`);
  if (!WIN) chmodSync(file, 0o755);
  return WIN ? `Copy-Item -Force -LiteralPath '${file}' -Destination '${qwenFile}'` : `cp -p '${file}' '${qwenFile}'`;
}

function seedState() {
  const project = join(scratch, 'project');
  mkdirSync(project);
  const id = '11111111-1111-4111-8111-111111111111';
  writeFileSync(stateFile, js({
    version: 1, settings: { language: 'pl', agentModeIntroDismissed: true, shell: WIN ? 'powershell' : 'zsh' }, activeProjectId: id,
    projects: [{ id, name: 'providers-check', path: project, color: '#3b82f6', tabs: [], archive: [], activeTabId: null }],
  }));
}

const all = (selector) => `[...document.querySelectorAll(${js(selector)})]`;
const present = (id) => waitFor(page, `!!document.querySelector(${js(tid(id))})`, 30000, id);
/** Clicks the last element with the test id. */
const press = (id) => page.evaluate(`(() => { const el = ${all(tid(id))}.at(-1); if (!el) throw new Error(${js(`not found: ${id}`)}); el.click(); return true; })()`);
/** Types into the last field with the test id (a React input) and leaves it. */
const enter = (id, value, leave = true) => page.evaluate(`(() => {
  const el = ${all(tid(id))}.at(-1);
  if (!el) throw new Error(${js(`not found: ${id}`)});
  el.focus();
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${js(value)});
  el.dispatchEvent(new Event('input', { bubbles: true }));
  if (${leave}) el.blur();
  return true;
})()`);

/** Picks an entry from the "..." of the page. */
async function pick(id) {
  await press('provider-more');
  await present(id);
  await press(id);
}

/** An expression: the detail page of `id` shows one of the texts. */
const detailSays = (id, ...texts) => `${js(texts)}.some((text) => document.querySelector(${js(tid(`provider-detail-${id}`))})?.textContent.includes(text))`;

function check(ok, message) {
  if (!ok) throw new Error(message);
}

/** Waits until `read` answers something truthy (the app saves state.json a moment after an edit). */
async function eventually(read, label, ms = 15000) {
  const deadline = Date.now() + ms;
  for (;;) {
    let value;
    try { value = read(); } catch { /* the file is being replaced */ }
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await sleep(200);
  }
}
const savedState = () => JSON.parse(readFileSync(stateFile, 'utf8'));

async function screenshot(name) {
  await page.evaluate('new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))');
  const { data } = await page.send('Page.captureScreenshot', { format: 'png' });
  const file = join(shots, name);
  writeFileSync(file, Buffer.from(data, 'base64'));
  return file;
}

async function run() {
  seedState();
  const port = await freePort();
  child = launchApp({
    dataDir, scratch, port, offscreen: true,
    extraEnv: {
      UNIMUX_GEMINI_PATH: fakeGemini(),
      UNIMUX_QWEN_PATH: qwenFile,
      MC_INSTALL_COMMAND_OVERRIDE: fakeQwenInstall(),
      // Not there until the update step: no newer version is known before it, and no registry is asked.
      MC_PROVIDER_VERSIONS_FILE: versionsFile,
    },
  });
  page = await connectPage(port, { timeoutMs: 60000 });
  // An off-screen window never has the focus, and without it leaving a field sends no blur, which is what saves it.
  await page.send('Emulation.setFocusEmulationEnabled', { enabled: true });

  step = 'provider list';
  await present('titlebar-settings');
  await press('titlebar-settings');
  await present('settings-section-providers');
  await press('settings-section-providers');
  await present('provider-row-claude');
  await present('provider-row-gemini');
  const rows = await page.evaluate(`${all(tidStart('provider-row-'))}.length`);
  check(rows === PROVIDERS, `${rows} provider rows, expected ${PROVIDERS}`);

  step = 'use gemini';
  await present('provider-use-gemini');
  await press('provider-use-gemini');
  await waitFor(page, `!!document.querySelector(${js(tid('provider-row-gemini'))}) && !document.querySelector(${js(tid('provider-use-gemini'))})`, 30000, 'gemini among the providers in use');
  await eventually(() => {
    const state = savedState();
    return state.settings.providers?.gemini?.enabled === true && state.profiles?.some((p) => p.cli === 'gemini');
  }, 'gemini turned on with a cell profile in state.json');
  const listShot = await screenshot('providers-page.png');

  step = 'gemini detail page';
  await press('provider-open-gemini');
  await present('provider-detail-gemini');
  await press('provider-advanced');
  await present('provider-env-add');
  await press('provider-env-add');
  await enter('provider-env-name', 'GEMINI_LOG', false);
  await enter('provider-env-value', '1');
  await eventually(() => savedState().settings.providers.gemini.env?.some((e) => e.name === 'GEMINI_LOG' && e.value === '1'), 'GEMINI_LOG in state.json');

  step = 'API key';
  await press('provider-api-key-add');
  await present('provider-api-key');
  await enter('provider-api-key', API_KEY, false);
  await press('provider-api-key-save');
  await present('provider-api-key-remove');
  await waitFor(page, detailSays('gemini', 'Klucz działa zamiast konta'), 15000, 'the words of the saved key');
  await eventually(() => existsSync(vaultFile) && readFileSync(vaultFile, 'utf8').includes('GEMINI_API_KEY'), 'the key in the vault file');

  step = 'secret';
  await press('provider-env-add');
  await enter('provider-env-name', 'GEMINI_TOKEN', false);
  await press('provider-env-secret');
  await enter('provider-env-value', SECRET);
  await waitFor(page, `(() => { const el = ${all(tid('provider-env-value'))}.at(-1); return !!el && el.placeholder === 'ustawiono' && el.value === ''; })()`, 20000, 'the secret marked as set');
  await eventually(() => existsSync(vaultFile) && readFileSync(vaultFile, 'utf8').includes('GEMINI_TOKEN'), 'the vault file');
  const vault = readFileSync(vaultFile, 'utf8');
  check(!vault.includes(SECRET) && !vault.includes(API_KEY), 'vault.json holds a plain secret');
  // The state file is saved a moment after an edit: a leak would show up by now.
  await sleep(1500);
  const text = readFileSync(stateFile, 'utf8');
  check(text.includes('GEMINI_LOG'), 'state.json lost GEMINI_LOG');
  check(!text.includes(SECRET) && !text.includes(API_KEY), 'state.json holds a plain secret');
  check(!(await page.evaluate('document.documentElement.innerHTML')).includes(API_KEY), 'the page shows the key again');

  step = 'diagnostics';
  await page.evaluate(`window.mc.clipboardWrite(''), true`);
  await pick('provider-diagnostics');
  // Offscreen the app's clipboard is a scratch file, never the user's clipboard.
  const copied = await waitFor(page, 'window.mc.clipboardRead()', 15000, 'the copied diagnostics');
  check(copied.includes('GEMINI_LOG=1') && copied.includes('GEMINI_TOKEN'), 'the diagnostics miss the variables');
  check(!copied.includes(SECRET) && !copied.includes(API_KEY), 'the diagnostics hold a secret');
  const detailShot = await screenshot('provider-detail.png');

  step = 'remove the API key';
  await press('provider-api-key-remove');
  await present('confirm-ok');
  await press('confirm-ok');
  await present('provider-api-key-add');
  await eventually(() => !readFileSync(vaultFile, 'utf8').includes('GEMINI_API_KEY'), 'the key gone from the vault file');

  step = 'stop using gemini';
  await pick('provider-off-gemini');
  await present('provider-use-gemini');
  await eventually(() => {
    const state = savedState();
    const gemini = state.settings.providers.gemini;
    return gemini.enabled === false && gemini.env?.length > 0 && state.profiles.some((p) => p.cli === 'gemini');
  }, 'gemini turned off with its settings and its profile kept');

  step = 'install qwen';
  await press('provider-back');
  await present('provider-open-qwen');
  await press('provider-open-qwen');
  await present('provider-install-qwen');
  check(!(await page.evaluate(`!!document.querySelector(${js(`${tid('provider-account')}, ${tid('provider-model')}`)})`)), 'an account or a model for a program that is not installed');
  // The install turns it on: nobody has to look for a switch first.
  await press('provider-install-qwen');
  await eventually(() => savedState().settings.providers?.qwen?.enabled === true, 'qwen turned on in state.json');
  const installButton = `document.querySelector(${js(tid('dialog-install-install'))})`;
  await waitFor(page, `${installButton}?.disabled === false`, 30000, 'the install methods');
  await press('dialog-install-install');
  await waitFor(page, `!${installButton} && !document.querySelector(${js(tid('dialog-install-stop'))}) && !!document.querySelector(${js(tid('dialog-install-cancel'))})`, 60000, 'the end of the install');
  // Only a failed install offers the instructions.
  const failure = await page.evaluate(`document.querySelector(${js(tid('dialog-install-instructions'))}) ? document.querySelector(${js(tid('dialog-install'))}).textContent : null`);
  check(failure === null, `the install failed: ${failure}`);
  check(existsSync(qwenFile), 'the install command did not run');
  await press('dialog-install-cancel');
  await waitFor(page, detailSays('qwen', '0.1.0'), 30000, 'qwen installed');
  check(!(await page.evaluate(`!!document.querySelector(${js(tid('provider-update-qwen'))})`)), 'an update is offered although no newer version is known');

  step = 'the newest qwen';
  writeFileSync(versionsFile, js({ qwen: '0.1.0' }));
  await press('provider-check');
  await waitFor(page, detailSays('qwen', 'To najnowsza wersja'), 30000, 'the answer of the check');

  step = 'update for qwen';
  writeFileSync(versionsFile, js({ qwen: '9.9.9' }));
  await press('provider-check');
  await waitFor(page, detailSays('qwen', 'Zaktualizuj do 9.9.9'), 30000, 'the update of qwen');
  await present('provider-update-qwen');

  step = 'sign in to qwen';
  await press('provider-signin-qwen');
  await present('dialog-provider-signin');
  await present('provider-signin-terminal');
  // The sign-in terminals are named auth:<provider>:<session>; this one runs the fake and waits.
  const pty = await waitFor(page, `[...window.__mc.terminals.entries.keys()].find((id) => id.startsWith('auth:qwen:'))`, 15000, 'the sign-in terminal');
  await waitFor(page, `(() => {
    const buffer = window.__mc.terminals.xterm(${js(pty)})?.buffer.active;
    for (let y = 0; y < (buffer?.length ?? 0); y++) if (buffer.getLine(y)?.translateToString(true).includes(${js(SIGN_IN_PROMPT)})) return true;
    return false;
  })()`, 30000, 'the prompt of the fake sign-in');
  const phase = await page.evaluate(`document.querySelector(${js(tid('provider-signin-status'))}).dataset.phase`);
  check(phase === 'running', `the sign-in is ${phase}, expected running`);
  await press('provider-signin-cancel');
  await waitFor(page, `!document.querySelector(${js(tid('dialog-provider-signin'))}) && !window.__mc.terminals.has(${js(pty)})`, 15000, 'the cancelled sign-in gone');
  await waitFor(page, detailSays('qwen', 'Zaktualizuj do 9.9.9'), 15000, 'qwen back to its status');

  console.log(listShot);
  console.log(detailShot);
}

try {
  await run();
  console.log('providers page: ok');
} catch (error) {
  console.error(`providers page: failed at "${step}": ${error.message}`);
  process.exitCode = 1;
} finally {
  page?.close();
  killTree(child);
  if (child) await waitExit(child, 10000);
  removeScratch(dataDir);
  removeScratch(scratch);
}
