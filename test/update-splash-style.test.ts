import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain ESM script without types
import { countText } from '../scripts/ui-check.mjs';
// @ts-expect-error plain ESM script without types
import { TOKENS_CSS, parseTokens } from '../scripts/tokens-lib.mjs';

const dir = join(__dirname, '../resources/update-splash');
const css = readFileSync(join(dir, 'splash.css'), 'utf8');

describe('update window style', () => {
  it('loads the tokens before its own rules', () => {
    const html = readFileSync(join(dir, 'index.html'), 'utf8');
    expect(html.indexOf('href="splash-tokens.css"')).toBeGreaterThan(0);
    expect(html.indexOf('href="splash-tokens.css"')).toBeLessThan(html.indexOf('href="splash.css"'));
  });
  it('has the font at hand before the first text', () => {
    const html = readFileSync(join(dir, 'index.html'), 'utf8');
    const loaded = [...html.matchAll(/<link rel="preload" href="(fonts\/[\w-]+\.woff2)" as="font" type="font\/woff2" crossorigin \/>/g)].map((m) => m[1]);
    const used = [...readFileSync(join(__dirname, '../src/renderer/src/theme/fonts.css'), 'utf8').matchAll(/url\('\.\/(fonts\/[\w-]+\.woff2)'\)/g)].map((m) => m[1]);
    expect(loaded.sort()).toEqual(used.sort());
    expect(loaded).toHaveLength(2);
  });
  it('has no raw style values', () => {
    const c = countText('splash.css', css);
    expect([c.color, c.fontSize, c.radius, c.transition, c.shadow, c.zIndex]).toEqual([0, 0, 0, 0, 0, 0]);
    expect(css).not.toMatch(/^\s*--[a-z0-9-]+\s*:/m);
    expect(css).not.toContain('!important');
  });
  it('uses only variables the splash tokens define', () => {
    const defined = new Set([...readFileSync(join(dir, 'splash-tokens.css'), 'utf8').matchAll(/(--[a-z0-9-]+)\s*:/g)].map((m) => m[1]));
    expect([...css.matchAll(/var\((--[a-z0-9-]+)\)/g)].map((m) => m[1]).filter((n) => !defined.has(n))).toEqual([]);
  });
  it('follows the theme: both sets of colours, and controls that match them', () => {
    const tokens = readFileSync(join(dir, 'splash-tokens.css'), 'utf8');
    expect(css).toMatch(/color-scheme: light dark;/);
    for (const theme of ['dark', 'light']) expect(parseTokens(tokens, theme)['--surface-chrome'], theme).toBe(parseTokens(readFileSync(TOKENS_CSS, 'utf8'), theme)['--surface-chrome']);
    expect(css).toMatch(/\.actions \.primary \{[^}]*background-color: var\(--primary\); color: var\(--primary-text\)/);
  });
  it('moves nothing by itself and lays nothing out again while it moves', () => {
    expect(css).not.toMatch(/@keyframes|animation/);
    const moved = [...css.replace(/cubic-bezier\([^)]*\)/g, '').matchAll(/transition: ([^;]+);/g)].flatMap((m) => m[1].split(',').map((one) => one.trim().split(' ')[0]));
    expect([...new Set(moved)].sort()).toEqual(['background-color', 'color', 'none', 'opacity', 'transform', 'translate']);
  });
  it('stops everything that moves under reduced motion', () => {
    const at = css.indexOf('@media (prefers-reduced-motion: reduce)');
    const moving = [...css.slice(0, at).matchAll(/([^{}]+)\{[^{}]*transition:/g)].flatMap((m) => m[1].replace(/\/\*[^]*?\*\//g, '').split(',').map((one) => one.trim()));
    const still = /([^{}]+)\{ transition: none; \}/.exec(css.slice(css.indexOf('{', at) + 1))![1].split(',').map((one) => one.trim());
    expect(moving.length).toBeGreaterThan(5);
    expect(moving.filter((one) => !still.includes(one))).toEqual([]);
  });
});
