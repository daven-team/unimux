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

const lengths = (value: string) => [...value.matchAll(/(?<![\w#.-])-?\d+(?:\.\d+)?(?=px\b|(?![\w.%]))/g)].map((m) => Number(m[0]));
const isStripeWide = (px: number | undefined) => px !== undefined && Math.abs(px) >= 2;
/** Width, style and colour of a border in any order. */
const isWideBorder = (value: string) => /\b(?:medium|thick)\b/.test(value) || lengths(value.replace(/\([^()]*\)/g, '')).some(isStripeWide);

/** `border-width` with a side that is wider than the top. */
function sideWidths(value: string): boolean {
  const [top, right = top, bottom = top, left = right] = lengths(value);
  return [left, right].some((side) => isStripeWide(side) && side! > Math.min(top!, bottom!));
}

/** A shadow drawn inside at the left or right edge, sharp and as high as the box; `inset` may stand at either end. */
function insetSide(value: string): boolean {
  return value.replace(/\([^()]*\)/g, '').split(',').some((one) => {
    const [x, y = 0, blur = 0, spread = 0] = lengths(one);
    return /\binset\b/.test(one) && isStripeWide(x) && Math.abs(x!) < 10 && y === 0 && blur === 0 && spread === 0;
  });
}

/** Something 2 to 6 px wide, filled, and longer than a dot, wherever it stands: a child of a card is a stripe as well. */
const isBar = (width: number, height: number) => width >= 2 && width <= 6 && !(height <= width * 2);

function stripe(selector: string, raw: string): boolean {
  const body = plain(raw);
  const all = (prop: string) => [...body.matchAll(new RegExp(`(?:^|;)\\s*${prop}:\\s*([^;]*)`, 'g'))].map((m) => m[1]!);
  const px = (...props: string[]) => Number(/^(\d+(?:\.\d+)?)px/.exec(props.flatMap(all)[0] ?? '')?.[1] ?? NaN);
  const isFilled = all('background(?:-color)?').some((value) => !/^(?:transparent|none|0)\b/.test(value));
  if (all(`border-${SIDE}(?:-width)?`).some(isWideBorder) || all(`border-${SIDE}-color`).length || all('border-width').some(sideWidths)) return !(QUOTE.test(selector) && !isFilled);
  if (all('box-shadow').some(insetSide)) return true;
  if (/linear-gradient\(\s*(?:90deg|270deg|to (?:left|right)),[^,]*?\s[2-9]px\s*,/.test(body.replace(/\([^()]*\)/g, (inner) => inner.replace(/,/g, ' ')))) return true;
  return isFilled && isBar(px('width', 'inline-size'), px('height', 'block-size')) && !LINES.test(selector) && !RAIL.test(selector);
}

/** The stripes written in code: React styles, `element.style`, SVG, and CSS inside a string or a `style` attribute. */
function inlineStripes(text: string): string[] {
  const found: string[] = [];
  // A width that is only known while the app runs counts as one.
  const isWide = (value: string) => isWideBorder(plain(value)) || (/\$\{/.test(value) && !lengths(plain(value)).length);
  /** `borderLeft: x`, `.borderLeft = x`, `'border-left': x`, `border-left: x` and `setProperty('border-left', x)`, with the value up to its end. */
  const values = (camel: string, kebab: string) => [...text.matchAll(new RegExp(`(?:\\b${camel}|(?<![\\w-])${kebab})['"]?\\s*[:=,]\\s*(\`[^\`\\n]*|'[^'\\n]*|"[^"\\n]*|[^;,"'\`\\n}]*)`, 'g'))];
  const sides = '(?:Left|Right|InlineStart|InlineEnd|Inline)';
  for (const m of values(`border${sides}(?:Width)?`, `border-${SIDE}(?:-width)?`)) if (isWide(m[1]!)) found.push(m[0]);
  for (const m of values(`border${sides}Color`, `border-${SIDE}-color`)) found.push(m[0]);
  for (const m of values('borderWidth', 'border-width')) if (sideWidths(plain(m[1]!))) found.push(m[0]);
  for (const m of text.matchAll(/(?:boxShadow|box-shadow)['"]?\s*[:=,]\s*([^;\n}]*)/g)) if (insetSide(plain(m[1]!))) found.push(m[0]);
  const size = (style: string, name: string) => Number(new RegExp(`(?<![\\w-])${name}['"]?\\s*[:=]\\s*[{'"\`]*(\\d+(?:\\.\\d+)?)(?:px)?(?![\\w.%])`).exec(plain(style))?.[1] ?? NaN);
  for (const [style] of text.matchAll(/\{[^{}]*\}|style="[^"]*"/g)) {
    if (/(?<![\w-])background(?:Color|-color)?\b(?!['"]?\s*[:=]\s*['"]?(?:transparent|none))/.test(style) && isBar(size(style, 'width'), size(style, 'height'))) found.push(style);
  }
  for (const [rect] of text.matchAll(/<rect\b[^>]*>/g)) if (/\bheight=["'{`]*100%/.test(rect) && isBar(size(rect, 'width'), NaN)) found.push(rect);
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
    expect(stripe('.card', 'border-left: solid 3px red;')).toBe(true);
    expect(stripe('.card', 'border-width: 1px 1px 1px 3px;')).toBe(true);
    expect(stripe('.card', 'box-shadow: inset 3px 0 red;')).toBe(true);
    expect(stripe('.card', 'box-shadow: 0 1px 2px rgba(0, 0, 0, .2), 3px 0 0 red inset;')).toBe(true);
    expect(stripe('.card::before', "content: ''; position: absolute; top: 8px; height: 20px; width: 3px; background: red;")).toBe(true);
    // The colour of a grid in the list of Ctrl+Tab, as it was: a child in the row, not placed at all.
    expect(stripe('.tabsw-chip', 'flex: none; width: var(--space-1); height: var(--icon-lg); border-radius: var(--radius-pill); background: var(--tabsw-color, transparent);')).toBe(true);
    expect(stripe('.dot', 'width: 6px; height: 6px; background: red;')).toBe(false);
    expect(stripe('.box', 'border-width: 2px;')).toBe(false);
    expect(stripe('.input', 'box-shadow: inset 0 0 0 2px red;')).toBe(false);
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
    expect(count("style={{ 'border-left': '3px solid red' }}")).toBe(1);
    expect(count("style={{ borderLeft: 'solid 3px red' }}")).toBe(1);
    expect(count("style={{ borderWidth: '1px 1px 1px 3px' }}")).toBe(1);
    expect(count("style={{ boxShadow: '3px 0 0 red inset' }}")).toBe(1);
    expect(count("box.style.setProperty('border-left', '4px solid red');")).toBe(1);
    expect(count("style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: 3, background: color }}")).toBe(1);
    expect(count("style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: 3, background }}")).toBe(1);
    expect(count('<span style="display: inline-block; width: 4px; height: 100%; background-color: red"></span>')).toBe(1);
    expect(count('<rect x="0" y="0" width="3" height="100%" fill="red" />')).toBe(1);
    expect(count('<rect width={3} height="100%" />')).toBe(1);
    expect(count("style={{ width: 6, height: 6, background: 'red' }}")).toBe(0);
    expect(count('style={{ borderWidth: 2 }}')).toBe(0);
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
