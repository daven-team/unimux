// Reads the design tokens of src/renderer/src/theme/tokens.css for tests and scripts.
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const TOKENS_CSS = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'renderer', 'src', 'theme', 'tokens.css');

export const THEMES = Object.freeze(['dark', 'light']);

const LIGHT_BLOCK = /@media\s*\(\s*prefers-color-scheme:\s*light\s*\)\s*\{((?:\s*:root\s*\{[^}]*\})*)\s*\}/g;

/** The `--name: value;` declarations inside `:root { }` blocks, keyed by `--name`. */
function declarations(css) {
  const map = {};
  for (const block of css.matchAll(/:root\s*\{([^}]*)\}/g)) {
    for (const decl of block[1].matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) map[decl[1]] = decl[2].trim();
  }
  return map;
}

/** The structure and the dark colours (`base`), and what the light block changes (`light`), of a tokens.css text; comments stripped. */
export function tokenBlocks(css) {
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const light = [...clean.matchAll(LIGHT_BLOCK)].map((block) => block[1]).join('\n');
  return { base: declarations(clean.replace(LIGHT_BLOCK, '')), light: declarations(light) };
}

/** Every token of a theme (`dark` or `light`), keyed by `--name`. */
export function parseTokens(css, theme = 'dark') {
  if (!THEMES.includes(theme)) throw new Error(`unknown theme ${theme} (${THEMES.join(', ')})`);
  const { base, light } = tokenBlocks(css);
  return theme === 'light' ? { ...base, ...light } : base;
}

/** The theme named by `--theme dark` or `--theme=dark` in the arguments of a script, else null: the one the window has. */
export function themeArg(argv) {
  const at = argv.findIndex((arg) => arg === '--theme' || arg.startsWith('--theme='));
  if (at < 0) return null;
  const theme = argv[at] === '--theme' ? argv[at + 1] : argv[at].slice('--theme='.length);
  if (!THEMES.includes(theme)) throw new Error(`--theme needs ${THEMES.join(' or ')}`);
  return theme;
}

/** Makes a page over CDP show `theme` (null leaves it as it is), as if the window had it. */
export async function showTheme(page, theme) {
  if (theme) await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] });
}

/** The theme a page over CDP shows. */
export const themeOf = async (page) => ((await page.evaluate("matchMedia('(prefers-color-scheme: light)').matches")) ? 'light' : 'dark');

/** The value of a token with every `var(--x)` inside it replaced by the value it points at. */
export function resolveToken(map, name, seen = new Set()) {
  if (!(name in map)) throw new Error(`unknown token ${name}`);
  if (seen.has(name)) throw new Error(`token cycle at ${name}`);
  const next = new Set(seen).add(name);
  return map[name].replace(/var\(\s*(--[\w-]+)\s*\)/g, (_, ref) => resolveToken(map, ref, next));
}

function luminance(hex) {
  const m = /^#([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) throw new Error(`not a #rrggbb colour: ${hex}`);
  const channel = (i) => {
    const c = parseInt(m[1].slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(0) + 0.7152 * channel(2) + 0.0722 * channel(4);
}

/** WCAG contrast ratio of two `#rrggbb` colours (1 to 21). */
export function contrastRatio(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** The `#rrggbb` that `rgba()` or `#rrggbb` gives over an opaque `#rrggbb`. */
export function blend(colour, under) {
  const m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+))?\s*\)$/.exec(colour.trim());
  if (!m) { luminance(colour); return colour.trim(); }
  const alpha = m[4] === undefined ? 1 : Number(m[4]);
  const mixed = [1, 2, 3].map((i) => Math.round(Number(m[i]) * alpha + parseInt(under.trim().slice(2 * i - 1, 2 * i + 1), 16) * (1 - alpha)));
  return `#${mixed.map((part) => part.toString(16).padStart(2, '0')).join('')}`;
}

/** What a person with full protanopia, deuteranopia or tritanopia sees of linear light (Machado, Oliveira and Fernandes 2009). */
const COLOUR_BLIND = {
  protan: [[0.152286, 1.052583, -0.204868], [0.114503, 0.786281, 0.099216], [-0.003882, -0.048116, 1.051998]],
  deutan: [[0.367322, 0.860646, -0.227968], [0.280085, 0.672501, 0.047413], [-0.011820, 0.042940, 0.968881]],
  tritan: [[1.255528, -0.076749, -0.178779], [-0.078411, 0.930809, 0.147602], [0.004733, 0.691367, 0.303900]],
};

function oklab(hex, eye) {
  const light = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  const [r, g, b] = eye ? COLOUR_BLIND[eye].map((row) => Math.min(1, Math.max(0, row.reduce((sum, part, i) => sum + part * light[i], 0)))) : light;
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s, 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s];
}

/** How far apart two `#rrggbb` colours look (OKLab, 100 from black to white), for `eye` `protan`, `deutan` or `tritan` as that person sees them. */
export function colourDistance(a, b, eye) {
  const [x, y] = [oklab(a, eye), oklab(b, eye)];
  return 100 * Math.hypot(...x.map((part, i) => part - y[i]));
}
