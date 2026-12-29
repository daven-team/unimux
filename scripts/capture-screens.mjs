// Screenshots of every screen of the app (scripts/screens/tour.mjs) on the demo workspace (scripts/demo-workspace.mjs), at
// each scale: the before and after screenshots of 1.3.0. Never uses an installed app's data or AI models.
//
//   npm run build:check && node scripts/capture-screens.mjs [--label <name>] [--out <dir>] [--only a,b] [--scales 1,1.5] [--lang <app language>] [--theme light|dark] [--size 1600x1000]
//
// Defaults: label `run` (`run-<theme>` with --theme, else the app has the theme of Windows), out `<SHOTS>/screens`, scales `1,1.5`, lang `pl`, size `1600x1000` (CSS pixels at scale 1; the window
// itself is at least 800x500). Writes `<out>/<label>/<scale*100>/<name>.png` and
// `<out>/<label>/manifest.json` = { label, commit, scales, theme, screens: [{ name, mode, files, error? }] } (files relative to
// `<out>/<label>`). A screen that needs a development feature switch runs with MC_FEATURES (its `feature`); a `fresh` screen
// runs on a second app over an empty data dir, the Agent mode screens on one with seeded threads. Exit code 1 when any screen has an error, 2 on bad arguments.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { CELL, createDemoWorkspace, launchDemoApp, resetView, STORE } from './demo-workspace.mjs';
import { ROOT, SHOTS, requireBuild } from './real-app.mjs';
import { resetAgentView } from './screens/agent-demo.mjs';
import { SCREENS } from './screens/tour.mjs';
import { themeArg } from './tokens-lib.mjs';

const argv = process.argv.slice(2);
const flag = (name, fallback) => { const i = argv.indexOf(name); return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : fallback; };
const usage = (message) => { console.error(`${message}\nusage: node scripts/capture-screens.mjs [--label <name>] [--out <dir>] [--only a,b] [--scales 1,1.5] [--lang <app language>] [--theme light|dark] [--size 1600x1000]`); process.exit(2); };

let theme = null;
try { theme = themeArg(argv); } catch (error) { usage(error.message); }
const label = flag('--label', theme ? `run-${theme}` : 'run');
const out = resolve(flag('--out', join(SHOTS, 'screens')));
const lang = flag('--lang', 'pl');
const scales = flag('--scales', '1,1.5').split(',').map((s) => Number(s.trim()));
const LANGUAGES = ['pl', 'en', 'de', 'es', 'fr', 'pt'];
const size = /^(\d+)x(\d+)$/.exec(flag('--size', '1600x1000'));
const only = flag('--only', null)?.split(',').map((s) => s.trim()).filter(Boolean) ?? null;
if (!/^[\w.-]+$/.test(label)) usage(`Bad --label: ${label}`);
if (!LANGUAGES.includes(lang)) usage(`Bad --lang: ${lang} (${LANGUAGES.join(', ')})`);
if (!size) usage(`Bad --size: ${flag('--size')}`);
if (!scales.length || scales.some((s) => !Number.isFinite(s) || s <= 0)) usage(`Bad --scales: ${flag('--scales')}`);
const unknown = (only ?? []).filter((name) => !SCREENS.some((s) => s.name === name));
if (unknown.length) usage(`Unknown screen in --only: ${unknown.join(', ')} (screens: ${SCREENS.map((s) => s.name).join(', ')})`);
const screens = SCREENS.filter((s) => !only || only.includes(s.name));

requireBuild();
const labelDir = join(out, label);
mkdirSync(labelDir, { recursive: true });
let commit = null;
try { commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8', windowsHide: true }).trim(); } catch { /* not a checkout */ }
const results = new Map(screens.map((s) => [s.name, { name: s.name, mode: s.mode, files: [], errors: [] }]));
const shotFile = (scale, name) => `${Math.round(scale * 100)}/${name}.png`;

/** The app the screens of `group` run on: the demo workspace or (fresh) an empty data dir, with their feature switches. */
async function launch(ws, group) {
  const features = [...new Set(group.map((s) => s.feature).filter(Boolean))];
  const extraEnv = {};
  if (features.length) extraEnv.MC_FEATURES = features.map((f) => `${f}=on`).join(',');
  if (group[0].prepare) Object.assign(extraEnv, await group[0].prepare(ws));
  if (group[0].fresh) extraEnv.MC_DATA_DIR = mkdtempSync(join(ws.root, 'fresh-'));
  const app = await launchDemoApp(ws, { extraEnv, theme });
  try {
    if (group[0].mode === 'agent') await app.until(`!!window.__mc && ${STORE}.ready === true`, 'the app', 60000);
    else if (!group[0].fresh) await app.until(`!!window.mc && !!window.__mc && document.querySelectorAll(${JSON.stringify(CELL)}).length === 5`, 'the Agents grid', 60000);
  } catch (error) {
    // A slow start must not leave the off-screen app (and its WebView2 tree) running after the script.
    await app.quit().catch(() => undefined);
    throw error;
  }
  return app;
}

/** Runs the screens of one app launch at every scale. */
async function runGroup(ws, group) {
  let app = await launch(ws, group);
  try {
    for (const scale of scales) {
      for (const screen of group) {
        const result = results.get(screen.name);
        try {
          // launch() quits the app it started when it throws; the exited one needs no quit.
          if (app.exited()) { app = await launch(ws, group); }
          await app.setScale(scale, { width: Number(size[1]), height: Number(size[2]) });
          if (screen.mode === 'agent') await resetAgentView(app);
          else if (!screen.fresh) await resetView(app);
          const page = (await screen.open(app)) ?? app;
          await page.screenshot(join(labelDir, shotFile(scale, screen.name)));
          result.files.push(shotFile(scale, screen.name));
          console.log(`Captured ${label}/${shotFile(scale, screen.name)}`);
        } catch (error) {
          result.errors.push(`${Math.round(scale * 100)}%: ${String(error?.message ?? error).split('\n')[0]}`);
          console.error(`FAIL ${screen.name} at ${scale}: ${error?.message ?? error}`);
          await app.screenshot(join(labelDir, 'failures', shotFile(scale, screen.name))).catch(() => undefined);
        } finally {
          await screen.close?.(app).catch((error) => console.error(`close of ${screen.name}: ${error?.message ?? error}`));
        }
      }
    }
    if (app.exceptions.length) console.warn(`Renderer exceptions: ${app.exceptions.join('; ')}`);
  } finally {
    await app.quit();
  }
}

const ws = await createDemoWorkspace({ language: lang });
try {
  // One launch per kind of screen: the demo workspace (by feature switches) and the fresh first start.
  const groups = new Map();
  for (const screen of screens) {
    const key = `${screen.fresh ? 'fresh' : screen.mode}:${screen.feature ?? ''}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(screen);
  }
  for (const group of groups.values()) {
    try { await runGroup(ws, group); } catch (error) {
      for (const screen of group) if (!results.get(screen.name).files.length) results.get(screen.name).errors.push(`launch: ${String(error?.message ?? error).split('\n')[0]}`);
      console.error(error);
    }
  }
} finally {
  await ws.stop();
}

const manifest = {
  label, commit, scales, theme,
  screens: [...results.values()].map(({ name, mode, files, errors }) => ({ name, mode, files, ...(errors.length ? { error: errors.join('; ') } : {}) })),
};
writeFileSync(join(labelDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
const failed = manifest.screens.filter((s) => s.error);
console.log(`${manifest.screens.length - failed.length} of ${manifest.screens.length} screens at ${scales.join(', ')}: ${labelDir}`);
if (failed.length) { console.error(`Screens with errors: ${failed.map((s) => s.name).join(', ')}`); process.exitCode = 1; }
try { rmSync(ws.root, { recursive: true, force: true }); } catch { /* a process still holds a file: the OS temp folder clears it */ }
