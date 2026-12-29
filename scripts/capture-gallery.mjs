// Screenshots of the component gallery (1.3.0, spec 5.1.4): starts the check build on a scratch data dir and home, opens
// `index.html?gallery=1` over CDP and writes one PNG per gallery section and scale, for review (never committed).
//
//   npm run build:check && node scripts/capture-gallery.mjs [--scale=1,1.5] [--theme light|dark] [--out <dir>] [--keep]
//
// Output: <out>/<scale>x/<sectionId>.png, default out <shots>/gallery, with --theme gallery-<theme> (scripts/real-app.mjs ensureShots()). --keep leaves the
// scratch dir. Never touches the real profile; ends only the processes it started.
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { removeScratch } from './app-env.mjs';
import { ensureShots } from './real-app.mjs';
import { connectPage, freePort, killTree, launchApp, sleep, waitExit, waitFor } from './tauri-app.mjs';
import { showTheme, themeArg } from './tokens-lib.mjs';

const WIDTH = 1280;
const HEIGHT = 900;
const GALLERY = '[data-testid="ui-gallery"]';

/** `--scale=1,1.5`, `--theme light` (or dark; without it the theme of Windows) and `--out <dir>` (or `--out=<dir>`). */
export function parseArgs(argv) {
  let scales = [1, 1.5];
  let out = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--scale=')) scales = arg.slice('--scale='.length).split(',').map((s) => Number(s.trim())).filter((n) => Number.isFinite(n) && n > 0);
    else if (arg === '--out') out = argv[++i] ?? null;
    else if (arg.startsWith('--out=')) out = arg.slice('--out='.length);
  }
  if (!scales.length) throw new Error('capture-gallery: --scale needs at least one positive number');
  return { scales, out, theme: themeArg(argv), keep: argv.includes('--keep') };
}

/** The folder name of a scale: `1x`, `1.5x`. */
export const scaleDir = (scale) => `${scale}x`;

async function capture({ scales, out, theme, keep }) {
  const outDir = resolve(out ?? join(ensureShots(), theme ? `gallery-${theme}` : 'gallery'));
  const scratch = mkdtempSync(join(tmpdir(), 'unimux-gallery-'));
  const dataDir = join(scratch, 'data');
  mkdirSync(dataDir, { recursive: true });
  const port = await freePort();
  const child = launchApp({ dataDir, scratch, port });
  let page;
  try {
    page = await connectPage(port, { timeoutMs: 60000 });
    await showTheme(page, theme);
    const origin = new URL(page.target.url).origin;
    await page.send('Page.navigate', { url: `${origin}/index.html?gallery=1` });
    await waitFor(page, `!!document.querySelector(${JSON.stringify(GALLERY)}) && document.readyState === 'complete'`, 60000, 'the gallery');
    // The caption strip (window buttons) floats over every window; it is not part of any section.
    await page.evaluate(`(() => { const s = document.createElement('style'); s.textContent = '.mc-caption, .mc-caption-tip { display: none; }'; document.head.appendChild(s); return document.fonts.ready.then(() => true); })()`);
    const ids = await page.evaluate(`[...document.querySelectorAll('[data-gallery-section]')].map((s) => s.getAttribute('data-gallery-section'))`);
    if (!ids.length) throw new Error('the gallery has no sections');
    for (const scale of scales) {
      const dir = join(outDir, scaleDir(scale));
      mkdirSync(dir, { recursive: true });
      for (const id of ids) {
        const sel = JSON.stringify(`[data-gallery-section="${id}"]`);
        // A viewport tall enough for the whole section, so the clip never leaves the visible area of the scroll container.
        await page.send('Emulation.setDeviceMetricsOverride', { width: WIDTH, height: HEIGHT, deviceScaleFactor: scale, mobile: false });
        const height = await page.evaluate(`Math.ceil(document.querySelector(${sel}).getBoundingClientRect().height)`);
        await page.send('Emulation.setDeviceMetricsOverride', { width: WIDTH, height: Math.max(HEIGHT, height + 80), deviceScaleFactor: scale, mobile: false });
        const rect = await page.evaluate(`new Promise((res) => {
          const el = document.querySelector(${sel});
          el.scrollIntoView({ block: 'start' });
          requestAnimationFrame(() => requestAnimationFrame(() => { const r = el.getBoundingClientRect(); res({ x: r.x, y: r.y, width: r.width, height: r.height }); }));
        })`);
        await sleep(100);
        const shot = await page.send('Page.captureScreenshot', { format: 'png', clip: { ...rect, scale: 1 } });
        writeFileSync(join(dir, `${id}.png`), Buffer.from(shot.data, 'base64'));
      }
    }
    await page.send('Emulation.clearDeviceMetricsOverride');
    console.log(`captured ${ids.length} sections at ${scales.length} scales`);
    console.log(`gallery shots: ${outDir}`);
  } finally {
    page?.close();
    killTree(child);
    await waitExit(child, 10000);
    if (!keep) removeScratch(scratch);
  }
}

if (process.argv[1] && process.argv[1].endsWith('capture-gallery.mjs')) {
  capture(parseArgs(process.argv.slice(2))).catch((error) => {
    console.error(`capture-gallery: ${error.message}`);
    process.exit(1);
  });
}
