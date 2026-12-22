import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const src = join(__dirname, '../src/renderer/src');
const OLD = ['components/Select.tsx', 'components/Spinner.tsx', 'components/ContextMenu.tsx', 'components/TooltipHost.tsx', 'components/icons.tsx', 'components/menuIcons.tsx', 'components/notesIcons.tsx', 'components/detachIcons.tsx', 'components/ssh/sshIcons.tsx', 'ui/icons/legacyNames.ts'];
const walk = (d: string): string[] => readdirSync(d).flatMap((n) => { const p = join(d, n); return statSync(p).isDirectory() ? walk(p) : [p]; });
const rel = (f: string) => f.slice(src.length + 1).replace(/\\/g, '/');

describe('one home for primitives', () => {
  it('removed the 1.2.8 component paths', () => {
    expect(OLD.filter((f) => existsSync(join(src, f)))).toEqual([]);
  });
  it('nothing imports them', () => {
    // Inside ui/ the bare names are the primitives themselves (./Select), so only a path through components/ counts there.
    const names = '(ssh/)?(Select|Spinner|ContextMenu|TooltipHost|icons|menuIcons|notesIcons|detachIcons|sshIcons)';
    const old = (inUi: boolean) => new RegExp(`(from |import\\()'[./]*(components/)${inUi ? '' : '?'}${names}'`);
    const bad = walk(src).filter((f) => /\.tsx?$/.test(f)).filter((f) => old(rel(f).startsWith('ui/')).test(readFileSync(f, 'utf8'))).map(rel);
    expect(bad).toEqual([]);
  });
});
