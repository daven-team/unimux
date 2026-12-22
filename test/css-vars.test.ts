import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = join(__dirname, '../src/renderer/src');
const files = (dir: string): string[] => readdirSync(dir).flatMap((n) => { const p = join(dir, n); return statSync(p).isDirectory() ? files(p) : [p]; });
const all = files(root).filter((f) => /\.(css|tsx?)$/.test(f));
const cache = new Map<string, string>();
const text = (f: string) => {
  let t = cache.get(f);
  if (t === undefined) cache.set(f, t = readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, ''));
  return t;
};
const LEGACY = ['--bg', '--bg-1', '--bg-2', '--bg-3', '--bg-hover', '--border', '--border-2', '--text', '--text-2', '--muted', '--working', '--waiting', '--error',
  '--st-working', '--st-done', '--st-ask', '--st-error', '--st-exited', '--st-idle', '--btn-radius', '--btn-bg', '--btn-bg-hover', '--btn-fg', '--btn-primary-bg',
  '--btn-primary-bg-hover', '--btn-primary-fg', '--btn-ghost-hover', '--selection-bg', '--card-bg', '--card-border', '--card-radius', '--grid-bg', '--radius', '--radius-md',
  '--mono', '--warn', '--cell-head', '--git-action', '--git-action-hover', '--git-action-text', '--git-pill', '--git-pill-text', '--git-row-text', '--git-row-hover-text',
  '--git-head-text', '--git-field', '--git-field-border', '--git-field-focus', '--git-field-focus-border', '--git-placeholder'];

describe('CSS variables', () => {
  it('every var() used in the renderer is defined', () => {
    const defined = new Set<string>();
    for (const f of all) for (const m of text(f).matchAll(/(--[a-z0-9-]+)\s*:/gi)) defined.add(m[1]);
    for (const f of all.filter((x) => /\.tsx?$/.test(x))) for (const m of text(f).matchAll(/['"`](--[a-z0-9-]+)['"`]/gi)) defined.add(m[1]);
    const missing = all.flatMap((f) => [...text(f).matchAll(/var\((--[a-z0-9-]+)\s*\)/gi)].map((m) => m[1]).filter((n) => !defined.has(n)).map((n) => `${relative(root, f)} ${n}`));
    expect(missing).toEqual([]);
  });
  it('defines 1.2.8 variables only in legacy.css, and only as tokens', () => {
    const offenders = all.filter((f) => !f.endsWith('legacy.css')).flatMap((f) => LEGACY.filter((n) => new RegExp(`(^|[\\s;{])${n}\\s*:`).test(text(f))).map((n) => `${relative(root, f)} ${n}`));
    expect(offenders).toEqual([]);
    const legacy = text(join(root, 'theme/legacy.css'));
    for (const n of LEGACY) expect(legacy, n).toMatch(new RegExp(`${n}\\s*:\\s*var\\(--[a-z0-9-]+\\)\\s*;`));
  });
  it('never uses the focus ring as a colour', () => {
    const bad = all.filter((f) => f.endsWith('.css')).filter((f) => /(solid|color:|color-mix\([^)]*)\s*var\(--focus-ring\)/.test(text(f)));
    expect(bad.map((f) => relative(root, f))).toEqual([]);
  });
});
