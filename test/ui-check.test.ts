import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain ESM script without types
import { checkBudget, countText, scanRenderer } from '../scripts/ui-check.mjs';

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
