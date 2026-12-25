import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain ESM script without types
import { TOKENS_CSS, parseTokens, resolveToken } from '../scripts/tokens-lib.mjs';

/**
 * No coloured stripe along the side of a card: a state or a colour is shown by a dot, an icon or the text. A quote is
 * the one thing that keeps its plain line, without a box around it.
 */
const SHEETS = ['src/renderer/src', 'resources/update-splash'];
/** The app's own pages, those of the desktop (`desk-*.html`) with them, and the update window's. */
const PAGES = ['src/renderer', 'resources/update-splash'];
/** Where a style may stand in code: components, texts and pages made for agents. */
const SCRIPTS = ['src/renderer/src', 'src/shared', 'resources/update-splash'];
/** Handles that are dragged and the line where a dragged thing lands. */
const LINES = /resize|divider|\[data-drop\]|\.drop-/;
/** The mark of the open tile in the rail: navigation at the edge of the window, no card. */
const RAIL = /^\.rail-tile\.on::before$/;
/** The caret of the code editor is the left border of its element. */
const CARET = /'\.cm-cursor[^{]*\{[^}]*\}/g;
const QUOTE = /blockquote|quote/;
const SIDE = '(?:left|right|inline-start|inline-end|inline)';

const tokens: Record<string, string> = parseTokens(readFileSync(TOKENS_CSS, 'utf8'));
/** Tokens by their value: a stripe of `var(--space-1)` is as wide as one of 2px. */
const plain = (css: string) => css.replace(/var\(\s*(--[\w-]+)\s*(?:,[^()]*)?\)/g, (whole, name: string) => (name in tokens ? resolveToken(tokens, name) : whole));

function files(dir: string, ext: RegExp): string[] {
  return existsSync(dir) ? readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((f) => ext.test(f)).map((f) => join(dir, f)) : [];
}

function rules(css: string): { selector: string; body: string }[] {
  const bare = css.replace(/\/\*[\s\S]*?\*\//g, '');
  return [...bare.matchAll(/([^{};]+)\{([^{}]*)\}/g)].map((m) => ({ selector: m[1]!.trim(), body: m[2]! }));
}

function stripe(selector: string, raw: string): boolean {
  const body = plain(raw);
  const px = (prop: string) => Number(new RegExp(`(?:^|;)\\s*${prop}:\\s*(\\d+(?:\\.\\d+)?)px`).exec(body)?.[1] ?? NaN);
  const isPlainQuote = QUOTE.test(selector) && !/background(?:-color)?:(?!\s*(?:transparent|none))/.test(body);
  const side = new RegExp(`border-${SIDE}(?:-width)?:\\s*(\\d+(?:\\.\\d+)?)px`).exec(body);
  if (side && Number(side[1]) >= 2) return !isPlainQuote;
  if (new RegExp(`border-${SIDE}-color:`).test(body)) return !isPlainQuote;
  if (/inset\s+-?[2-9](?:\.\d+)?px\s+0(?:px)?\s+0/.test(body)) return true;
  if (/linear-gradient\(\s*(?:90deg|270deg|to (?:left|right)),[^,]*?\s[2-9]px\s*,/.test(body.replace(/\([^()]*\)/g, (inner) => inner.replace(/,/g, ' ')))) return true;
  const isTall = (/(?:^|;)\s*top:/.test(body) && /(?:^|;)\s*bottom:/.test(body)) || /(?:^|;)\s*(?:inset|inset-block):/.test(body) || /(?:^|;)\s*height:\s*100%/.test(body);
  const bar = /position:\s*absolute/.test(body) && isTall && /background/.test(body);
  const width = Number.isNaN(px('width')) ? px('inline-size') : px('width');
  return bar && width >= 2 && width <= 6 && !LINES.test(selector) && !RAIL.test(selector);
}

/** The stripes written in code: React styles, `element.style`, and CSS inside a string or a `style` attribute. */
function inlineStripes(text: string): string[] {
  const found: string[] = [];
  const isWide = (value: string) => {
    const width = /(\d+(?:\.\d+)?)px|^\s*['"`]?(\d+(?:\.\d+)?)\b/.exec(plain(value));
    // A width that is only known while the app runs counts as one.
    return width ? Number(width[1] ?? width[2]) >= 2 : /\$\{/.test(value);
  };
  for (const m of text.matchAll(/\bborder(?:Left|Right|InlineStart|InlineEnd|Inline)(Width|Color)?\s*[:=]\s*([^;\n}]*)/g)) {
    if (m[1] === 'Color' || isWide(m[2]!)) found.push(m[0]);
  }
  for (const m of text.matchAll(new RegExp(`border-${SIDE}(-width|-color)?\\s*:\\s*([^;"'\`\\n}]*)`, 'g'))) {
    if (m[1] === '-color' || isWide(m[2]!)) found.push(m[0]);
  }
  for (const m of text.matchAll(/inset\s+-?[2-9](?:\.\d+)?px\s+0(?:px)?\s+0[^;\n]*/g)) found.push(m[0]);
  return found;
}

describe('cards have no coloured side stripe', () => {
  it('knows the pattern', () => {
    expect(stripe('.card', 'border: 1px solid var(--a); border-left: 3px solid var(--b);')).toBe(true);
    expect(stripe('.toast', 'border: 1px solid var(--a); border-left: var(--space-1) solid var(--b);')).toBe(true);
    expect(stripe('.card', 'border-inline-start-width: 3px;')).toBe(true);
    expect(stripe('.card::before', "content: ''; position: absolute; top: 0; bottom: 0; left: 0; width: 3px; background: red;")).toBe(true);
    expect(stripe('.row::before', "content: ''; position: absolute; inset: 0 auto 0 0; width: var(--tab-indicator); background: red;")).toBe(true);
    expect(stripe('.card', 'box-shadow: inset 3px 0 0 var(--b);')).toBe(true);
    expect(stripe('.card', 'background: linear-gradient(90deg, rgba(1, 2, 3, .5) 3px, transparent 3px);')).toBe(true);
    expect(stripe('blockquote', 'border-left: 2px solid var(--b); background: var(--c);')).toBe(true);
    expect(stripe('.chat blockquote', 'border-left-color: var(--b); background: var(--c);')).toBe(true);
    expect(stripe('blockquote', 'border-left: 2px solid var(--b);')).toBe(false);
    expect(stripe('.panel', 'border-left: 1px solid var(--b);')).toBe(false);
  });

  it('knows the pattern in code', () => {
    const count = (text: string) => inlineStripes(text).length;
    expect(count("style={{ borderLeft: '3px solid red' }}")).toBe(1);
    expect(count('style={{ borderLeft: `3px solid ${color}` }}')).toBe(1);
    expect(count('style={{ borderInlineStart: `${width}px solid red` }}')).toBe(1);
    expect(count("style={{ borderLeft: 'var(--space-1) solid var(--accent)' }}")).toBe(1);
    expect(count('style={{ borderLeftWidth: 4 }}')).toBe(1);
    expect(count("style={{ borderLeftColor: color }}")).toBe(1);
    expect(count("box.style.borderLeft = '4px solid red';")).toBe(1);
    expect(count("style={{ boxShadow: 'inset 3px 0 0 red' }}")).toBe(1);
    expect(count('<div style="border-left: 4px solid red">')).toBe(1);
    expect(count("style={{ borderLeft: '1px solid var(--border-subtle)', borderLeftWidth: 0 }}")).toBe(0);
    expect(count("style={{ boxShadow: 'inset 0 0 0 2px red' }}")).toBe(0);
  });

  it('finds none in the style sheets', () => {
    const sheets = SHEETS.flatMap((dir) => files(dir, /\.css$/)).map((file) => ({ file, css: readFileSync(file, 'utf8') }));
    const inPages = PAGES.flatMap((dir) => files(dir, /\.html$/)).flatMap((file) => [...readFileSync(file, 'utf8').matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map((m) => ({ file, css: m[1]! })));
    const found = [...sheets, ...inPages].flatMap(({ file, css }) => {
      const all = rules(css);
      // A round element (a spinner) colours its sides, also in a second rule of the same selector.
      const round = new Set(all.filter((r) => /border-radius:\s*50%/.test(r.body)).map((r) => r.selector));
      return all.filter((r) => !round.has(r.selector) && stripe(r.selector, r.body)).map((r) => `${file}: ${r.selector}`);
    });
    expect(found).toEqual([]);
  });

  it('finds none in code and pages', () => {
    const all = new Set([...SCRIPTS.flatMap((dir) => files(dir, /\.(?:tsx?|js)$/)), ...PAGES.flatMap((dir) => files(dir, /\.html$/))]);
    expect(all.size).toBeGreaterThan(300);
    expect([...all].flatMap((file) => inlineStripes(readFileSync(file, 'utf8').replace(CARET, '')).map((what) => `${file}: ${what}`))).toEqual([]);
  });
});
