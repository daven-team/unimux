import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * No coloured stripe along the side of a card: a state or a colour is shown by a dot, an icon or the text. A quote is
 * the one thing that keeps its plain line, without a box around it.
 */
const ROOTS = ['src/renderer/src', 'resources/update-splash'];
/** Handles that are dragged and the line where a dragged thing lands. */
const LINES = /resize|divider|\[data-drop\]|\.drop-/;
const QUOTE = /blockquote|quote/;

function sheets(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.css')).map((f) => join(dir, f));
}

function rules(css: string): { selector: string; body: string }[] {
  const plain = css.replace(/\/\*[\s\S]*?\*\//g, '');
  return [...plain.matchAll(/([^{};]+)\{([^{}]*)\}/g)].map((m) => ({ selector: m[1]!.trim(), body: m[2]! }));
}

function stripe(selector: string, body: string): boolean {
  const px = (prop: string) => Number(new RegExp(`(?:^|;)\\s*${prop}:\\s*(\\d+(?:\\.\\d+)?)px`).exec(body)?.[1] ?? NaN);
  const side = /border-(?:left|right|inline-start|inline-end):\s*(\d+(?:\.\d+)?)px\s+(?:solid|double)/.exec(body);
  if (side && Number(side[1]) >= 2) return !QUOTE.test(selector) || /background(?:-color)?:(?!\s*(?:transparent|none))/.test(body);
  if (/border-(?:left|right|inline-start|inline-end)-color:/.test(body)) return !QUOTE.test(selector);
  if (/inset\s+-?[2-9]px\s+0(?:px)?\s+0/.test(body)) return true;
  const bar = /position:\s*absolute/.test(body) && /(?:^|;)\s*top:/.test(body) && /(?:^|;)\s*bottom:/.test(body) && /background/.test(body);
  return bar && px('width') >= 2 && px('width') <= 6 && !LINES.test(selector);
}

describe('cards have no coloured side stripe', () => {
  it('knows the pattern', () => {
    expect(stripe('.card', 'border: 1px solid var(--a); border-left: 3px solid var(--b);')).toBe(true);
    expect(stripe('.card::before', "content: ''; position: absolute; top: 0; bottom: 0; left: 0; width: 3px; background: red;")).toBe(true);
    expect(stripe('.card', 'box-shadow: inset 3px 0 0 var(--b);')).toBe(true);
    expect(stripe('blockquote', 'border-left: 2px solid var(--b); background: var(--c);')).toBe(true);
    expect(stripe('blockquote', 'border-left: 2px solid var(--b);')).toBe(false);
    expect(stripe('.panel', 'border-left: 1px solid var(--b);')).toBe(false);
  });

  it('finds none in the app', () => {
    const found = ROOTS.flatMap(sheets).flatMap((file) => {
      const all = rules(readFileSync(file, 'utf8'));
      // A round element (a spinner) colours its sides, also in a second rule of the same selector.
      const round = new Set(all.filter((r) => /border-radius:\s*50%/.test(r.body)).map((r) => r.selector));
      return all.filter((r) => !round.has(r.selector) && stripe(r.selector, r.body)).map((r) => `${file}: ${r.selector}`);
    });
    expect(found).toEqual([]);
  });
});
