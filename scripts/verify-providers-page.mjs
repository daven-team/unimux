// Real-app check of Settings > Dostawcy (1.3.0, plan 04): the provider list, the enable switch and the detail page with a
// plain variable, a secret and the diagnostics. The secret must reach neither state.json, the vault file as plain text nor
// the copied diagnostics. Gemini is a fake script in the scratch folder; no vendor CLI is installed or needed.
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
const PROVIDERS = 15;

const dataDir = mkdtempSync(join(tmpdir(), 'unimux-providers-data-'));
const scratch = mkdtempSync(join(tmpdir(), 'unimux-providers-'));
const shots = mkdtempSync(join(tmpdir(), 'unimux-providers-shots-'));
const stateFile = join(dataDir, 'state.json');
const vaultFile = join(dataDir, 'providers', 'vault.json');

let step = 'start';
let child;
let page;

/** A `gemini` that only answers with a version. */
function fakeGemini() {
  const win = process.platform === 'win32';
  const file = join(scratch, win ? 'gemini.cmd' : 'gemini');
  writeFileSync(file, win ? '@echo 0.9.1\r\n' : '#!/bin/sh\necho 0.9.1\n');
  if (!win) chmodSync(file, 0o755);
  return file;
}

function seedState() {
  const project = join(scratch, 'project');
  mkdirSync(project);
  const id = '11111111-1111-4111-8111-111111111111';
  writeFileSync(stateFile, js({
    version: 1, settings: { language: 'pl' }, activeProjectId: id,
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
  child = launchApp({ dataDir, scratch, port, offscreen: true, extraEnv: { MC_FEATURES: 'providers=on', UNIMUX_GEMINI_PATH: fakeGemini() } });
  page = await connectPage(port, { timeoutMs: 60000 });

  step = 'provider list';
  await present('titlebar-settings');
  await press('titlebar-settings');
  await present('settings-section-providers');
  await press('settings-section-providers');
  await present('provider-row-claude');
  await present('provider-row-gemini');
  const rows = await page.evaluate(`${all(tidStart('provider-row-'))}.length`);
  check(rows === PROVIDERS, `${rows} provider rows, expected ${PROVIDERS}`);

  step = 'enable gemini';
  await press('provider-enable-gemini');
  await waitFor(page, `(() => { const row = document.querySelector(${js(tid('provider-row-gemini'))}); return !!row && !row.textContent.includes('Wyłączony'); })()`, 30000, 'the gemini status');
  await eventually(() => {
    const state = savedState();
    return state.settings.providers?.gemini?.enabled === true && state.profiles?.some((p) => p.cli === 'gemini');
  }, 'gemini turned on with a cell profile in state.json');
  const listShot = await screenshot('providers-page.png');

  step = 'gemini detail page';
  await press('provider-open-gemini');
  await present('provider-detail-gemini');
  await press('provider-env-add');
  await enter('provider-env-name', 'GEMINI_LOG', false);
  await enter('provider-env-value', '1');
  await eventually(() => savedState().settings.providers.gemini.env?.some((e) => e.name === 'GEMINI_LOG' && e.value === '1'), 'GEMINI_LOG in state.json');

  step = 'secret';
  await press('provider-env-add');
  await enter('provider-env-name', 'GEMINI_API_KEY', false);
  await press('provider-env-secret');
  await enter('provider-env-value', SECRET);
  await waitFor(page, `(() => { const el = ${all(tid('provider-env-value'))}.at(-1); return !!el && el.placeholder === 'ustawiono' && el.value === ''; })()`, 20000, 'the secret marked as set');
  await eventually(() => existsSync(vaultFile) && readFileSync(vaultFile, 'utf8').includes('GEMINI_API_KEY'), 'the vault file');
  check(!readFileSync(vaultFile, 'utf8').includes(SECRET), 'vault.json holds the plain secret');
  // The state file is saved a moment after an edit: a leak would show up by now.
  await sleep(1500);
  const text = readFileSync(stateFile, 'utf8');
  check(text.includes('GEMINI_LOG'), 'state.json lost GEMINI_LOG');
  check(!text.includes(SECRET), 'state.json holds the plain secret');

  step = 'diagnostics';
  await page.evaluate(`window.mc.clipboardWrite(''), true`);
  await press('provider-diagnostics');
  // Offscreen the app's clipboard is a scratch file, never the user's clipboard.
  const copied = await waitFor(page, 'window.mc.clipboardRead()', 15000, 'the copied diagnostics');
  check(copied.includes('GEMINI_LOG=1') && copied.includes('GEMINI_API_KEY'), 'the diagnostics miss the variables');
  check(!copied.includes(SECRET), 'the diagnostics hold the secret');
  const detailShot = await screenshot('provider-detail.png');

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
