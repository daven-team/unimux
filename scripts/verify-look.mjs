// Palette check over CDP (1.3.0 spec 5.1): every colour a surface paints must be a design token of
// src/renderer/src/theme/tokens.css. Starts the check build on a scratch data dir and home (one project on a scratch git repo
// with a 2x2 grid of shell cells, scripts/look-surfaces.mjs seedState; a stand-in Claude from lookEnv for the start card),
// opens each surface of SURFACES, reads the computed
// `color` (of elements that paint text), `background-color`, the `border-*-color` of sides wider than 0, `outline-color` when
// the outline is drawn, and SVG `fill`/`stroke` of every visible element under the surface root, and compares them with the
// token palette. Skipped: the terminal canvas (`.xterm-screen`), the surface's `allow` selectors and the global ones below
// (vendor marks, brand colours of theme/brandColors.ts, colours the user picked), each with its descendants. The face of an
// agent may also paint the shades that facePalette makes of a face token (shared/agentFaces.ts), and nothing else. A surface in
// another window of the app (a detached window) returns the page of that window from `open` and is read and shot there.
//
//   npm run build:check && node scripts/verify-look.mjs [--only id,id] [--theme light|dark] [--features <MC_FEATURES value>] [--keep]
//
// Prints `look: <n> surfaces ok`, or every offender as `<surface> <selector> <colour>` (colour as `r,g,b,a`) and exits 1.
// The palette is the one of the theme the surface is shown in: --theme chooses it, without it the app has the theme of Windows.
// Screenshots: <shots>/look/<id>.png (look-<theme> with --theme), <id>-failed.png of one that did not open (scripts/real-app.mjs ensureShots()). --keep leaves the scratch dir. Never touches the
// real profile; ends only the processes it started.
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TOKENS_CSS, parseTokens, resolveToken, showTheme, themeArg, themeOf } from './tokens-lib.mjs';

/** Elements under these (and the elements themselves) may paint any colour: vendor marks, brand colours, user colours. */
export const GLOBAL_ALLOW = Object.freeze(['.provider-icon', '[data-brand-color]', '[data-user-color]']);
/** Never read: the terminal's own drawing surface (ANSI colours of the terminal theme). */
export const SKIP = Object.freeze(['.xterm-screen']);
/** The face of an agent (agent/Face.tsx) and the dots its colour is chosen by. */
export const FACE = '.agent-face, .face-picker__dot';

const clampByte = (n) => Math.min(255, Math.max(0, Math.round(n)));

/** A channel of `rgb()`: a number (0-255) or a percentage. */
const byteOf = (s) => (s.endsWith('%') ? clampByte((parseFloat(s) / 100) * 255) : clampByte(parseFloat(s)));
/** An alpha value: a number (0-1) or a percentage; absent is 1. */
const alphaOf = (s) => (s === undefined ? 1 : s.endsWith('%') ? parseFloat(s) / 100 : parseFloat(s));

/** `[r, g, b, a]` of a colour literal (hex, rgb()/rgba() in comma or space syntax, color(srgb ...)), or null. */
function parseColour(value) {
  const v = value.trim().toLowerCase();
  const hex = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(v);
  if (hex) {
    let h = hex[1];
    if (h.length <= 4) h = [...h].map((c) => c + c).join('');
    const n = (i) => parseInt(h.slice(i, i + 2), 16);
    return [n(0), n(2), n(4), h.length === 8 ? n(6) / 255 : 1];
  }
  const rgb = /^rgba?\(([^)]*)\)$/.exec(v);
  if (rgb) {
    const parts = rgb[1].includes(',') ? rgb[1].split(',').map((p) => p.trim()) : rgb[1].replace('/', ' ').trim().split(/\s+/);
    if (parts.length < 3 || parts.length > 4 || parts.some((p) => !/^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?%?$/.test(p))) return null;
    return [byteOf(parts[0]), byteOf(parts[1]), byteOf(parts[2]), alphaOf(parts[3])];
  }
  const srgb = /^color\(srgb\s+([^)]*)\)$/.exec(v);
  if (srgb) {
    const parts = srgb[1].replace('/', ' ').trim().split(/\s+/);
    if (parts.length < 3 || parts.length > 4 || parts.some((p) => Number.isNaN(parseFloat(p)))) return null;
    const ch = (s) => clampByte((s.endsWith('%') ? parseFloat(s) / 100 : parseFloat(s)) * 255);
    return [ch(parts[0]), ch(parts[1]), ch(parts[2]), alphaOf(parts[3])];
  }
  if (v === 'black') return [0, 0, 0, 1];
  if (v === 'white') return [255, 255, 255, 1];
  return null;
}

/**
 * A computed CSS colour as `r,g,b,a` (alpha rounded to 2 decimals): `rgb(23, 24, 27)` gives `23,24,27,1`. `transparent`,
 * alpha 0, `none` and `url(...)` paints give null. A value in no known colour syntax comes back as it is (trimmed), so it
 * never matches the palette and is reported.
 */
export function colourKey(css) {
  if (typeof css !== 'string') return null;
  const v = css.trim();
  if (!v || /^(transparent|none)$/i.test(v) || /^url\(/i.test(v)) return null;
  const c = parseColour(v);
  if (!c) return v;
  const alpha = Math.min(1, Math.max(0, Number(c[3].toFixed(2))));
  if (alpha === 0) return null;
  return `${c[0]},${c[1]},${c[2]},${alpha}`;
}

const COLOUR_LITERAL = /#[0-9a-f]{3,8}\b|rgba?\([^)]*\)|color\(srgb[^)]*\)/gi;

/** Every colour of the tokens (`--name` to value), colours inside composite values such as shadows included, as `r,g,b,a`. */
export function paletteOf(tokens) {
  const palette = new Set();
  for (const name of Object.keys(tokens)) {
    let value;
    try { value = resolveToken(tokens, name); } catch { value = String(tokens[name]); }
    for (const m of value.matchAll(COLOUR_LITERAL)) {
      if (!parseColour(m[0])) continue;
      const key = colourKey(m[0]);
      if (key) palette.add(key);
    }
  }
  return palette;
}

/** The tints of the faces (`FACE_COLORS`) as `r,g,b,a`, which the dots of the picker paint, and `EYE_COLOR`; the body of a face is a picture. */
export const facesOf = (colours) => new Set(colours.map(colourKey));

/**
 * Runs in the page: `{ selector, prop, value, isFace }` for every colour a visible element under `rootSelector` paints, elements
 * matching `skipSelector` (and their descendants) left out; `isFace`: it is in one matching `faceSelector`. Serialized with
 * toString(), so it uses nothing from this module.
 */
export function collectColours(rootSelector, skipSelector, faceSelector) {
  const root = document.querySelector(rootSelector);
  if (!root) return [{ selector: rootSelector, prop: 'root', value: 'missing' }];
  const SHAPES = new Set(['path', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'rect', 'text', 'tspan', 'use']);
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    const sized = el instanceof SVGElement ? r.width > 0 || r.height > 0 : r.width > 0 && r.height > 0;
    if (!sized) return false;
    if (typeof el.checkVisibility === 'function') return el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true, opacityProperty: true, visibilityProperty: true });
    return getComputedStyle(el).visibility !== 'hidden';
  };
  const paintsText = (el) => {
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) return true;
    for (const c of el.childNodes) if (c.nodeType === 3 && c.textContent.trim()) return true;
    return false;
  };
  const name = (el) => {
    const parts = [];
    for (let n = el; n && parts.length < 4; n = n.parentElement) {
      const testId = n.getAttribute('data-testid');
      if (testId) { parts.unshift(`[data-testid="${testId}"]`); break; }
      let part = n.tagName.toLowerCase();
      if (n.id) { parts.unshift(`${part}#${n.id}`); break; }
      const classes = [...n.classList].slice(0, 2);
      if (classes.length) part += `.${classes.join('.')}`;
      const parent = n.parentElement;
      if (parent) {
        const same = [...parent.children].filter((c) => c.tagName === n.tagName);
        if (same.length > 1) part += `:nth-of-type(${same.indexOf(n) + 1})`;
      }
      parts.unshift(part);
      if (n === root) break;
    }
    return parts.join('>');
  };
  const out = [];
  for (const el of [root, ...root.querySelectorAll('*')]) {
    if (skipSelector && el.closest(skipSelector)) continue;
    if (!visible(el)) continue;
    const cs = getComputedStyle(el);
    const selector = name(el);
    const isFace = !!faceSelector && el.closest(faceSelector) !== null;
    const add = (prop, value) => out.push({ selector, prop, value, isFace });
    if (paintsText(el)) add('color', cs.color);
    add('background-color', cs.backgroundColor);
    for (const side of ['top', 'right', 'bottom', 'left']) {
      const style = cs.getPropertyValue(`border-${side}-style`);
      if (parseFloat(cs.getPropertyValue(`border-${side}-width`)) > 0 && style !== 'none' && style !== 'hidden') add(`border-${side}-color`, cs.getPropertyValue(`border-${side}-color`));
    }
    if (cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) > 0) add('outline-color', cs.outlineColor);
    if (el instanceof SVGElement && SHAPES.has(el.tagName.toLowerCase())) {
      // A straight line has no inside: its fill (black unless set) never paints.
      if (el.tagName.toLowerCase() !== 'line' && cs.fill && cs.fill !== 'none') add('fill', cs.fill);
      if (cs.stroke && cs.stroke !== 'none' && parseFloat(cs.strokeWidth) > 0) add('stroke', cs.stroke);
    }
  }
  return out;
}

/** The report lines `<surface> <selector> <colour>` of the collected entries whose colour is not in the palette (in a face: nor in `faces`), unique. */
export function offendersOf(surfaceId, entries, palette, faces = new Set()) {
  const lines = new Set();
  for (const { selector, value, isFace } of entries) {
    const key = colourKey(value);
    if (key !== null && !palette.has(key) && !(isFace && faces.has(key))) lines.add(`${surfaceId} ${selector} ${key}`);
  }
  return [...lines];
}

/** `--only a,b`, `--theme light|dark`, `--features <value>` (or `=value`), `--keep`. */
export function parseArgs(argv) {
  let only = null;
  let features = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--only') only = argv[++i] ?? '';
    else if (arg.startsWith('--only=')) only = arg.slice('--only='.length);
    else if (arg === '--features') features = argv[++i] ?? '';
    else if (arg.startsWith('--features=')) features = arg.slice('--features='.length);
  }
  const ids = only === null ? null : only.split(',').map((s) => s.trim()).filter(Boolean);
  if (ids && !ids.length) throw new Error('--only needs at least one surface id');
  return { only: ids, theme: themeArg(argv), features: features || null, keep: argv.includes('--keep') };
}

/** The surfaces to run, in SURFACES order; unknown ids are an error. */
export function pickSurfaces(surfaces, only) {
  if (!only) return surfaces;
  const unknown = only.filter((id) => !surfaces.some((s) => s.id === id));
  if (unknown.length) throw new Error(`unknown surface ${unknown.join(', ')} (known: ${surfaces.map((s) => s.id).join(', ')})`);
  return surfaces.filter((s) => only.includes(s.id));
}

async function screenshot(page, root, file) {
  const rect = await page.evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(root)});
    if (!el) return null;
    const r = el.getBoundingClientRect();
    const x = Math.max(0, r.left), y = Math.max(0, r.top);
    const width = Math.min(window.innerWidth, r.right) - x, height = Math.min(window.innerHeight, r.bottom) - y;
    return width > 0 && height > 0 ? { x, y, width, height } : null;
  })()`);
  const shot = await page.send('Page.captureScreenshot', { format: 'png', ...(rect ? { clip: { ...rect, scale: 1 } } : {}) });
  writeFileSync(file, Buffer.from(shot.data, 'base64'));
}

async function run({ only, theme, features, keep }) {
  const { runnerImport } = await import('vite');
  const { SURFACES, initProjectRepo, lookEnv, seedState } = await import('./look-surfaces.mjs');
  const { ensureShots } = await import('./real-app.mjs');
  const { removeScratch } = await import('./app-env.mjs');
  const { connectPage, freePort, killTree, launchApp, sleep, waitExit } = await import('./tauri-app.mjs');
  const surfaces = pickSurfaces(SURFACES, only);
  const css = readFileSync(TOKENS_CSS, 'utf8');
  const palettes = { dark: paletteOf(parseTokens(css, 'dark')), light: paletteOf(parseTokens(css, 'light')) };
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const load = async (file) => (await runnerImport(join(root, file), { configFile: false, logLevel: 'silent', root })).module;
  const { FACE_COLORS } = await load('src/shared/agentFaces.ts');
  const { EYE_COLOR } = await load('src/shared/facePictures.gen.ts');
  const faces = facesOf([...FACE_COLORS, EYE_COLOR]);
  const shots = join(ensureShots(), theme ? `look-${theme}` : 'look');
  mkdirSync(shots, { recursive: true });

  const scratch = mkdtempSync(join(tmpdir(), 'unimux-look-'));
  const dataDir = join(scratch, 'data');
  mkdirSync(dataDir, { recursive: true });
  const port = await freePort();
  const ctx = { dataDir, scratch, project: join(scratch, 'project'), port };
  initProjectRepo(ctx);
  writeFileSync(join(dataDir, 'state.json'), JSON.stringify(seedState(ctx), null, 2));

  const child = launchApp({ dataDir, scratch, port, extraEnv: { ...lookEnv(ctx), ...(features ? { MC_FEATURES: features } : {}) } });
  let page;
  const offenders = [];
  try {
    page = await connectPage(port, { timeoutMs: 60000 });
    await showTheme(page, theme);
    for (const surface of surfaces) {
      let shown = page;
      try {
        shown = await surface.open(page, ctx) ?? page;
        // A window of its own is a page of its own. The colours are read once nothing fades to them any more.
        if (shown !== page && theme) {
          await showTheme(shown, theme);
          await sleep(300);
        }
        const skip = [...SKIP, ...GLOBAL_ALLOW, ...(surface.allow ?? [])].join(',');
        const entries = await shown.evaluate(`(${collectColours.toString()})(${JSON.stringify(surface.root)}, ${JSON.stringify(skip)}, ${JSON.stringify(FACE)})`);
        offenders.push(...offendersOf(surface.id, entries, palettes[await themeOf(shown)], faces));
        if (surface.check) for (const line of await surface.check(shown)) offenders.push(`${surface.id} ${line}`);
        await screenshot(shown, surface.root, join(shots, `${surface.id}.png`));
      } catch (error) {
        offenders.push(`${surface.id} failed: ${error.message}`);
        await screenshot(shown, 'body', join(shots, `${surface.id}-failed.png`)).catch(() => undefined);
      }
      if (surface.close) {
        try { await surface.close(page, ctx, shown); } catch (error) { offenders.push(`${surface.id} failed to close: ${error.message}`); }
      }
      if (shown !== page) shown.close();
    }
  } finally {
    page?.close();
    killTree(child);
    await waitExit(child, 10000);
    if (!keep) removeScratch(scratch);
  }
  if (offenders.length) {
    for (const line of offenders) console.log(line);
    console.log(`look: ${offenders.length} offenders in ${new Set(offenders.map((l) => l.split(' ')[0])).size} of ${surfaces.length} surfaces`);
    return 1;
  }
  console.log(`look: ${surfaces.length} surfaces ok`);
  console.log(`look shots: ${shots}`);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  run(parseArgs(process.argv.slice(2))).then((code) => { process.exitCode = code; }, (error) => {
    console.error(`verify-look: ${error.message}`);
    process.exitCode = 1;
  });
}
