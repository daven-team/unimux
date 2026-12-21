// Reads the design tokens of src/renderer/src/theme/tokens.css for tests and scripts.
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const TOKENS_CSS = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'renderer', 'src', 'theme', 'tokens.css');

/** The `--name: value;` declarations inside `:root { }` blocks, comments stripped, keyed by `--name`. */
export function parseTokens(css) {
  const map = {};
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, '');
  for (const block of clean.matchAll(/:root\s*\{([^}]*)\}/g)) {
    for (const decl of block[1].matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) map[decl[1]] = decl[2].trim();
  }
  return map;
}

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
