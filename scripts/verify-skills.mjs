// Real-app check of the skills page (1.3.0, AD-2.3) on the `check` build with Agent mode switched on: a scratch data dir and
// home, one project in a folder with a space and Polish letters, Claude and Codex turned on with a stand-in `codex` that only
// answers `--version` (the newest one the skill folders are known for); the window stays off screen, no model runs.
// Checks, in order (the first failure ends the run and names itself):
//   1. "New skill" writes <project>/.claude/skills/deploy/SKILL.md and its copy where Codex reads skills;
//   2. a copy edited on disk shows in the row, and "Keep" keeps it, also after the skill is saved again;
//   3. "Disable" moves the folder to .unimux-disabled-skills and "Enable" moves it back;
//   4. "Delete" asks first, then removes the folder; the kept copy stays;
//   5. a skill of the user is copied into the project under a name of its own;
//   6. Settings lists the skills;  7. nothing new in the real profile.
// Screenshots: skills-editor.png, skills-page.png, skills-settings.png.
//
//   npm run build:check && node scripts/verify-skills.mjs        (--keep leaves the scratch dir for inspection)
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cutPath, removeScratch } from './app-env.mjs';
import { ensureShots, killAppTreeAndWait, quitApp, requireBuild } from './real-app.mjs';
import { connectPage, freePort, launchApp, realProfileMarkers, sleep, waitFor } from './tauri-app.mjs';
import { tid } from './testids.mjs';

const js = JSON.stringify;
const keep = process.argv.includes('--keep');
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

requireBuild();

// The newest row of the table of the Codex skill folders.
const layouts = readFileSync(join(root, 'src-tauri/crates/unimux-catalog/src/codex_skills.rs'), 'utf8');
const newest = [...layouts.matchAll(/min_version: "([\d.]+)",\s+user_dir: "[^"]+",\s+project_rel: "([^"]+)"/g)].at(-1);
if (!newest) throw new Error('FAIL no Codex skill layout in codex_skills.rs');
const [, codexVersion, codexFolder] = newest;

const scratch = mkdtempSync(join(tmpdir(), 'unimux-skills-'));
const dataDir = join(scratch, 'data');
const project = join(scratch, 'zażółć projekt');
const bin = join(scratch, 'bin');
for (const dir of [dataDir, project, bin]) mkdirSync(dir, { recursive: true });
writeFileSync(join(dataDir, 'state.json'), js({
  version: 1, activeProjectId: 'p',
  projects: [{ id: 'p', name: 'Skills', path: project, color: '#3b82f6', archive: [], activeTabId: null, tabs: [] }],
  profiles: [{ id: 'shell', name: 'Terminal', cli: 'shell', args: '', color: '#888888' }],
  snippets: [], presets: [],
  settings: {
    language: 'en', agentModeIntroDismissed: true, fontSize: 13, lastProfileId: 'shell', backgroundLoad: 'off', confirmCloseWorking: false, appMode: 'agent',
    providers: { claude: { enabled: true }, codex: { enabled: true } },
  },
}));
if (process.platform === 'win32') writeFileSync(join(bin, 'codex.cmd'), `@echo off\r\necho codex-cli ${codexVersion}\r\n`);
else {
  writeFileSync(join(bin, 'codex'), `#!/bin/sh\necho "codex-cli ${codexVersion}"\n`);
  chmodSync(join(bin, 'codex'), 0o755);
}
const PATHS = Object.fromEntries(Object.entries(cutPath()).map(([key, value]) => [key, `${bin}${delimiter}${value}`]));

const SOURCE = join(project, '.claude', 'skills', 'deploy');
const DISABLED = join(project, '.claude', '.unimux-disabled-skills', 'deploy');
const COPY = join(project, ...codexFolder.split('/'), 'deploy', 'SKILL.md');
const FOR_ME = join(scratch, 'home', '.claude', 'skills', 'lint', 'SKILL.md');
const ROW = 'project-p-deploy';

const markersBefore = realProfileMarkers();
const shots = ensureShots();
let child = null;
let page = null;

const ok = (name) => console.log(`ok   ${name}`);
function assert(cond, name, detail = '') {
  if (!cond) throw new Error(`FAIL ${name}${detail ? `: ${detail}` : ''}`);
  ok(name);
}
const read = (file) => (existsSync(file) ? readFileSync(file, 'utf8') : '');
const isShown = (testId) => `!!document.querySelector(${js(tid(testId))})`;
const until = (expression, label, ms = 15000) => waitFor(page, expression, ms, label);
const click = async (testId) => {
  await until(isShown(testId), testId);
  await page.evaluate(`(document.querySelector(${js(tid(testId))}).click(), true)`);
};
/** Sets a React text field's value as typing would (the native setter, then an input event). */
const fill = async (testId, value) => {
  await until(isShown(testId), testId);
  await page.evaluate(`(() => {
    const el = document.querySelector(${js(tid(testId))});
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${js(value)});
    el.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
};
/** Types at the end of the text of the open skill. */
const write = async (text) => {
  const field = `${tid('skill-editor')} .cm-content`;
  await until(`!!document.querySelector(${js(field)})`, 'the text of the skill');
  await page.evaluate(`(() => {
    const el = document.querySelector(${js(field)});
    el.focus();
    getSelection().selectAllChildren(el);
    getSelection().collapseToEnd();
    return true;
  })()`);
  await sleep(100);
  await page.send('Input.insertText', { text });
};
const save = async () => {
  await click('skill-editor-save');
  await until(`!(${isShown('skill-editor')})`, 'the editor to close');
};
const has = (testId, text) => `!!document.querySelector(${js(tid(testId))})?.textContent.includes(${js(text)})`;
/** An item of the menu of a row. */
const choose = async (row, item) => {
  await click(`skill-menu-${row}`);
  await click(`skill-menu-${item}`);
};
const shot = async (name) => {
  await sleep(300);
  const { data } = await page.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(shots, `${name}.png`), Buffer.from(data, 'base64'));
};

let failed = false;
try {
  const port = await freePort();
  child = launchApp({ dataDir, scratch, port, extraEnv: { ...PATHS, MC_TRASH_DIR: join(scratch, 'trash'), PSExecutionPolicyPreference: 'Bypass', MC_FEATURES: 'agentMode=on' } });
  page = await connectPage(port, { timeoutMs: 60000 });
  await page.send('Page.enable').catch(() => undefined);
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1400, height: 900, deviceScaleFactor: 1, mobile: false });
  await until(isShown('rail-more'), 'the rail', 60000);

  // 1. A new skill and its copy.
  await click('rail-more');
  await click('rail-more-skills');
  await until(isShown('skills-page'), 'the skills page');
  await click('skill-new');
  await fill('skill-editor-name', 'deploy');
  await click('skill-editor-scope-project');
  await fill('skill-editor-text', 'Use when: a release goes out.\n\nRun the deploy script.');
  await shot('skills-editor');
  await save();
  const first = read(join(SOURCE, 'SKILL.md'));
  assert(first === '---\nname: deploy\ndescription: "Use when: a release goes out."\n---\n\nUse when: a release goes out.\n\nRun the deploy script.\n', 'a new skill is written to the project', first);
  assert(read(COPY) === first, 'Codex gets a copy where it reads skills', COPY);
  await until(isShown(`skill-row-${ROW}`), 'the row of the skill');
  await click(`skill-row-${ROW}`);
  await until(`${has('skill-editor-readers', 'Claude')} && ${has('skill-editor-readers', 'Codex')}`, 'the readers of the skill');
  ok('the editor says who reads the skill');
  await click('skill-editor-cancel');

  // 2. A copy edited outside.
  const edited = `${first}Only on Fridays.\n`;
  writeFileSync(COPY, edited);
  await sleep(2100); // The folders are looked at again at most every 2 s.
  await page.evaluate(`window.mc.skills.list('p').then(() => true)`);
  await until(has(`skill-row-${ROW}`, 'Someone changed the copy for Codex.'), 'the changed copy in the row');
  ok('a copy edited on disk shows in the row');
  await shot('skills-page');
  await click(`skill-look-${ROW}`);
  await click(`skill-copy-keep-${ROW}-codex`);
  await until(`!(${isShown('skill-look')}) && !(${isShown(`skill-look-${ROW}`)})`, 'the row without a question');
  assert(read(COPY) === edited, '"Keep" leaves the copy as it is');
  await click(`skill-row-${ROW}`);
  await until(isShown(`skill-copy-replace-${ROW}`), 'the kept copy in the editor');
  await write('Tell the team.');
  await save();
  assert(read(join(SOURCE, 'SKILL.md')).includes('Tell the team.') && read(COPY) === edited, 'a later save leaves the kept copy alone');

  // 3. Off and on.
  await choose(ROW, 'enabled');
  await until(has(`skill-row-${ROW}`, 'disabled'), 'the disabled skill');
  assert(existsSync(join(DISABLED, 'SKILL.md')) && !existsSync(SOURCE), '"Disable" moves the folder to .unimux-disabled-skills');
  await choose(ROW, 'enabled');
  await until(`!(${has(`skill-row-${ROW}`, 'disabled')})`, 'the enabled skill');
  assert(existsSync(join(SOURCE, 'SKILL.md')) && !existsSync(DISABLED), '"Enable" moves it back');

  // 4. Removing.
  await choose(ROW, 'remove');
  await until(isShown('confirm-ok'), 'the question before a delete');
  assert(existsSync(SOURCE), '"Delete" asks first');
  await click('confirm-ok');
  await until(`!(${isShown(`skill-row-${ROW}`)})`, 'the deleted skill to leave the list');
  assert(!existsSync(SOURCE), 'a deleted skill has no folder');
  assert(read(COPY) === edited, 'the kept copy stays');

  // 5. A skill of the user in the project.
  await click('skill-new');
  await fill('skill-editor-name', 'lint');
  await fill('skill-editor-text', 'Runs the linter.');
  await save();
  assert(read(FOR_ME).startsWith('---\nname: lint\n'), 'a skill of the user is written to the Claude folder');
  await choose('user-lint', 'override');
  await until(isShown('skill-editor'), 'the copy in the editor');
  const own = await page.evaluate(`window.mc.skills.list('p').then((skills) => skills.find((s) => s.scope === 'project')?.name ?? '')`);
  assert(own.startsWith('lint-') && existsSync(join(project, '.claude', 'skills', own, 'SKILL.md')), 'the project gets a copy with a name of its own', own);
  await until(has('skill-editor', own), 'the name of the copy in the editor');
  await click('skill-editor-cancel');

  // 6. Settings.
  await click('titlebar-settings');
  await click('settings-section-advanced');
  await until(`!!document.querySelector('[data-settings-row="advanced.skills"] button')`, 'the skills in Settings');
  await page.evaluate(`(document.querySelector('[data-settings-row="advanced.skills"] button').click(), true)`);
  await until(isShown('skills-page'), 'the page of the skills');
  ok('Settings leads to the skills');
  await shot('skills-settings');

  await quitApp({ child, evaluate: page.evaluate });
  assert(js(realProfileMarkers()) === js(markersBefore), 'nothing new in the real profile');
  console.log('verify-skills: all checks passed');
} catch (error) {
  failed = true;
  console.error(error instanceof Error ? error.message : String(error));
} finally {
  try { page?.close(); } catch { /* already closed */ }
  if (child) await killAppTreeAndWait(child);
  if (!keep) removeScratch(scratch);
  else console.log(`scratch kept: ${scratch}`);
}
process.exit(failed ? 1 : 0);
