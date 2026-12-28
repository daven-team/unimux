// test/testid-selectors.test.ts
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { classSelectorsIn, renderedTestIds, scriptFiles, testIdsIn, tid, tidStart } from '../scripts/testids.mjs';

const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true })
  .flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : /\.(tsx|ts)$/.test(e.name) ? [join(dir, e.name)] : []));

describe('testid helpers', () => {
  it('builds attribute selectors', () => {
    expect(tid('rail-tile-files')).toBe('[data-testid="rail-tile-files"]');
    expect(tidStart('dialog-')).toBe('[data-testid^="dialog-"]');
  });
  it('finds class selectors only in selector sinks', () => {
    const src = "document.querySelector('.overlay .modal'); app.click('.btn.primary'); join(home, '.claude');"
      + " app.click('[data-testid=\"x\"]'); el.querySelector('.xterm-screen canvas'); name.endsWith('.json');"
      + " q.querySelectorAll(`.cell[data-id=\"${id}\"] .cm-content`)";
    expect(classSelectorsIn(src)).toEqual(['.overlay .modal', '.btn.primary', '.cell[data-id="${id}"] .cm-content']);
  });
  it('reads the test ids a script uses', () => {
    const src = "tid('toast'); tid(`cell-head-${id}`); tidStart('dialog-'); q('[data-testid=\"confirm-ok\"]')";
    expect(testIdsIn(src)).toEqual({ exact: ['confirm-ok', 'toast'], prefixes: ['cell-head-', 'dialog-'] });
  });
  it('reads rendered ids and id prefixes', () => {
    const r = renderedTestIds(['test/fixtures/testids-sample.tsx']);
    expect([...r.exact].sort()).toEqual(['after-brace', 'chain-a', 'chain-c', 'confirm-ok', 'fallback', 'menu-item-own', 'or-default', 'page-pause-all', 'page-paused', 'page-resume', 'toast']);
    expect([...r.prefixes].sort()).toEqual(['brace-{\'', 'cell-head-', 'chain-b-', 'menu-dyn-', 'nested-', 'quote-', 'rail-tile-']);
  });
});

describe('a 1.2.8 build under test (MC_APP_DOM=1.2.8)', () => {
  // What perf-baseline.mjs runs on it. usage-rings-lib.mjs is not in the list: bench-jank.mjs folds the limits panel there.
  const measuring = ['perf-idle', 'perf-grid', 'perf-latency', 'bench-jank', 'measure-startup', 'ssh-ui-lib', 'real-app', 'real-app-baseline', 'tauri-app'].map((name) => `scripts/${name}.mjs`);
  afterEach(() => vi.unstubAllEnvs());
  it('selects by the classes 1.2.8 rendered', () => {
    vi.stubEnv('MC_APP_DOM', '1.2.8');
    expect(tid('workspace-tab-a16')).toBe('.tab.grid-tab[data-workspace-id="grid:a16"]');
    expect(tid('workspace-tabs')).toBe('.app .workspace-tabs');
    expect(`${tidStart('cell-')}[data-cell-id] .xterm`).toBe('.cell[data-cell-id] .xterm');
    expect(tid('right-tab-git')).toBe('#git-view');
    expect(tid('usage-ring-claude')).toBe('[data-testid="usage-ring-claude"]');
  });
  it('knows every test id the measuring scripts use', () => {
    vi.stubEnv('MC_APP_DOM', '1.2.8');
    const unknown = measuring.flatMap((f) => {
      // `connected` and `connectWithPassword` of ssh-ui-lib.mjs are not used by a measurement.
      const source = readFileSync(f, 'utf8').split('export async function connected(')[0];
      // An id written out in full, without tid(), never matches there.
      const literal = source.includes('[data-testid') ? [`${f}: a literal [data-testid]`] : [];
      const used = testIdsIn(source);
      // `workspace-tab-<id>` is an exact id with a variable end.
      return [...literal, ...used.exact.map(tid), ...used.prefixes.map(tidStart)].filter((s) => /data-testid/.test(s)).map((s) => `${f}: ${s}`);
    });
    expect(unknown).toEqual([]);
  });
});

describe('scripts select by data-testid', () => {
  const baseline: Record<string, number> = JSON.parse(readFileSync('test/fixtures/class-selectors-baseline.json', 'utf8'));
  it('the class selector baseline is exact (lower it with node scripts/testids.mjs --baseline)', () => {
    const now = Object.fromEntries(scriptFiles().map((f) => [f, classSelectorsIn(readFileSync(f, 'utf8')).length] as const).filter(([, n]) => n > 0));
    expect(now).toEqual(baseline);
  });
  it('every testid a script uses is rendered somewhere in src/renderer', () => {
    const rendered = renderedTestIds(walk('src/renderer/src'));
    const known = (id: string) => rendered.exact.has(id) || [...rendered.prefixes].some((p) => id.startsWith(p));
    const knownPrefix = (p: string) => known(p) || [...rendered.exact, ...rendered.prefixes].some((r) => r.startsWith(p));
    const missing = scriptFiles().flatMap((f) => {
      const used = testIdsIn(readFileSync(f, 'utf8'));
      return [...used.exact.filter((id) => !known(id)), ...used.prefixes.filter((p) => !knownPrefix(p))].map((id) => `${f}: ${id}`);
    });
    expect(missing).toEqual([]);
  });
});
