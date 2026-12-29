import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain ESM script without types
import { checkBudget, checkRules, countRules, countText, deadClasses, scanRenderer, scanRules } from '../scripts/ui-check.mjs';

const budget = JSON.parse(readFileSync(join(__dirname, '../scripts/ui-check-budget.json'), 'utf8'));

describe('ui-check counting', () => {
  it.each([
    ['a.css', '.x { color: #fff; background: rgba(0,0,0,.5); border-color: var(--border-subtle); }', 'color', 2],
    ['a.css', '/* #fff */ .x { color: white; fill: currentColor; }', 'color', 1],
    ['a.tsx', "const s = { color: '#e8916b' }; // #123456", 'color', 1],
    ['a.css', '.x { font-size: 12px } .y { font-size: var(--text-sm) }', 'fontSize', 1],
    ['a.tsx', '<div style={{ fontSize: 11 }} />', 'fontSize', 1],
    ['a.css', '.x { border-radius: 6px } .y { border-radius: 50% } .z { border-radius: 0 }', 'radius', 1],
    ['a.css', '.x { transition: background .12s } .y { transition: background var(--dur-fast) var(--ease-standard) }', 'transition', 1],
    ['a.css', '.x { box-shadow: 0 1px 2px #000 } .y { box-shadow: var(--shadow-popover) } .z { box-shadow: none }', 'shadow', 1],
    ['a.css', '.x { z-index: 50 } .y { z-index: var(--z-dialog) } .z { z-index: 1 }', 'zIndex', 1],
    ['a.tsx', '<div className="overlay"><div className="modal wide">', 'modalMarkup', 2],
    ['components/A.tsx', '<div role="dialog"><ul role="listbox">', 'roleOutsideUi', 2],
    ['ui/Menu.tsx', '<div role="menu">', 'roleOutsideUi', 0],
    ['components/A.tsx', '<button className="btn" onClick={() => go()}>x</button><button>y</button>', 'nativeButton', 1],
    ['ui/Button.tsx', '<button className="ui-button">', 'nativeButton', 0],
  ])('%s: %s counts %s = %i', (file, text, counter, n) => {
    expect(countText(file, text)[counter]).toBe(n);
  });
});

describe('ui-check rules', () => {
  it.each([
    ['a.css', '.head .ui-button { padding: 0; } .head > .ui-button.is-on:hover, .x { color: red; }', 'uiOverride', 2],
    ['a.css', '.ui-button .name { color: red; } .x:has(.ui-button) { height: 0; } .y .ui-button { margin: 0; flex: none; }', 'uiOverride', 0],
    ['a.css', '@media (max-width: 9em) { .x .ui-input { font-size: var(--text-sm); height: 0; } }', 'uiOverride', 1],
    ['ui/A.css', '.ui-a .ui-button { padding: 0; }', 'uiOverride', 0],
    ['a.css', '.x { background: var(--accent-soft); } .x.is-drop-into, .w.is-over { background: var(--accent-soft); } .y { color: var(--accent-soft); }', 'accentFill', 1],
    ['a.tsx', "const s = { backgroundColor: 'var(--accent-soft)' };", 'accentFill', 1],
    ['a.css', '.x { border: 1px solid var(--a); } .y { border-top: 1px solid var(--a); } .z { border: 2px solid var(--a); border-width: 1px; }', 'ownLine', 2],
    ['ui/A.css', '.ui-a { border: 1px solid var(--a); }', 'ownLine', 0],
    ['a.css', '.x:hover { background: var(--surface-hover); } .y { background: var(--surface-hover); } .z:hover { color: var(--a); }', 'ownRow', 1],
    ['a.css', '.x { background: var(--surface-card); border-radius: var(--radius-lg); } .y { background: var(--surface-card); border: 1px solid var(--a); }', 'cardNoEdge', 1],
    ['ui/A.css', '.ui-a { background: var(--surface-card); }', 'cardNoEdge', 1],
    ['a.css', '.x { color: white; background: rgba(255, 255, 255, .1); fill: #000; } .white { color: var(--white); }', 'themeOnly', 3],
    ['a.tsx', "const s = { color: '#ffffff', background: 'rgba(0, 0, 0, .5)', name: 'white' };", 'themeOnly', 2],
    ['a.css', '.x { color: #fffa00; background: rgba(255, 200, 0, .1); }', 'themeOnly', 0],
  ])('%s: %s counts %s = %i', (file, text, counter, n) => {
    expect(countRules(file, text)[counter]).toBe(n);
  });
  it('every renderer file stays within its budget, and a new one starts at zero', () => {
    expect(checkRules(scanRules(), budget).over).toEqual([]);
    expect(checkRules({ 'new.css': { ownLine: 1 } }, budget).over).toEqual([{ file: 'new.css', counter: 'ownLine', count: 1, budget: 0 }]);
  });
  it('the budget names only files that are there', () => {
    for (const file of [...Object.keys(budget.rules), ...budget.migrated]) expect(existsSync(join(__dirname, '../src/renderer/src', file)), file).toBe(true);
  });
});

describe('ui-check budget', () => {
  const scan = scanRenderer();
  it('every renderer file stays within its budget (missing files start at zero)', () => {
    expect(checkBudget(scan, budget).over).toEqual([]);
  });
  it('migrated files are at zero except their allow entries', () => {
    const left = budget.migrated.flatMap((f: string) => Object.entries(scan[f] ?? {}).filter(([c, n]) => (n as number) > (budget.allow.find((a: any) => a.file === f && a.counter === c)?.max ?? 0)).map(([c, n]) => `${f} ${c}=${n}`));
    expect(left).toEqual([]);
  });
  it('allow entries carry a reason', () => {
    for (const a of budget.allow) expect(a.reason.length, `${a.file} ${a.counter}`).toBeGreaterThan(10);
  });
  it('every animated ui file honours reduced motion and the hidden window', () => {
    const dir = join(__dirname, '../src/renderer/src/ui');
    const css = (existsSync(dir) ? readdirSync(dir, { recursive: true }).map(String) : []).filter((f) => f.endsWith('.css')).map((f) => [f, readFileSync(join(dir, f), 'utf8')] as const);
    for (const [f, text] of css) {
      if (/transition\s*:|animation\s*:/.test(text)) expect(text, f).toMatch(/prefers-reduced-motion:\s*reduce/);
      if (/animation\s*:/.test(text)) expect(text, f).toMatch(/data-window-shown=['"]?false/);
    }
  });
});

describe('dead classes', () => {
  const fixture = (files: Record<string, string>, dynamic: { class: string; reason: string }[] = []): string[] => {
    const root = mkdtempSync(join(tmpdir(), 'unimux-dead-css-'));
    try {
      for (const [name, body] of Object.entries(files)) {
        mkdirSync(join(root, name, '..'), { recursive: true });
        writeFileSync(join(root, name), body);
      }
      return deadClasses(root, dynamic);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  };
  it('reports a class no script names, and only in selectors', () => {
    expect(fixture({
      'a.css': "/* .noted */ .used { background: url('a.shape.png'); } @media (max-width: 9em) { .gone > .kept:is(.lost) { width: .5em; } }",
      'a.tsx': "const x = cx('used', on ? 'kept' : ''); // 'gone'",
    })).toEqual(['a.css .gone', 'a.css .lost']);
  });
  it('leaves the classes of xterm, CodeMirror and the highlighter alone', () => {
    expect(fixture({ 'a.css': '.xterm .xterm-viewport, .cm-line, .tok-keyword {}', 'a.ts': '' })).toEqual([]);
  });
  it('takes a listed class, and a listed prefix only while a script still builds names from it', () => {
    const css = { 'a.css': '.lib-made, .tone--ok {}' };
    const dynamic = [{ class: 'lib-made', reason: 'set by the library' }, { class: 'tone--*', reason: 'the tone prop' }];
    expect(fixture({ ...css, 'a.tsx': 'const x = `tone tone--${tone}`;' }, dynamic)).toEqual([]);
    expect(fixture({ ...css, 'a.tsx': "const x = 'tone';" }, dynamic)).toEqual(['a.css .tone--ok']);
  });
});

describe('release targets', () => {
  it('is enforced for 1.3.0', () => { expect(budget.release.enforced).toBe(true); });
  it('keeps colour literals under 40, all justified', () => {
    const total = Object.values(scanRenderer() as Record<string, { color: number }>).reduce((n, c) => n + c.color, 0);
    expect(total).toBeLessThan(budget.release.colorTotalBelow);
    const allowed = budget.allow.filter((a: any) => a.counter === 'color').reduce((n: number, a: any) => n + a.max, 0);
    expect(total).toBeLessThanOrEqual(allowed);
  });
  it('every renderer file is migrated or clean', () => {
    const scan = scanRenderer() as Record<string, Record<string, number>>;
    const dirty = Object.entries(scan).filter(([f, c]) => !budget.migrated.includes(f) && Object.values(c).some((n) => n > 0)).map(([f]) => f);
    expect(dirty).toEqual([]);
  });
  it('has no dead classes', () => { expect(deadClasses()).toEqual([]); });
  it('dynamic classes carry a reason and still name a class', () => {
    const css = readdirSync(join(__dirname, '../src/renderer/src'), { recursive: true }).map(String).filter((f) => f.endsWith('.css'))
      .map((f) => readFileSync(join(__dirname, '../src/renderer/src', f), 'utf8')).join('\n');
    for (const d of budget.dynamicClasses) {
      expect(d.reason.length, d.class).toBeGreaterThan(10);
      expect(css, d.class).toContain(`.${d.class.replace(/\*$/, '')}`);
    }
  });
});
