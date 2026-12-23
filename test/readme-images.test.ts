import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = join(__dirname, '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');
const order = JSON.parse(read('scripts/capture-readme.mjs').match(/const ORDER = (\[[^\]]*\]);/)![1].replace(/'/g, '"')) as string[];
const NEW = ['agent-chat', 'threads', 'agent-editor', 'providers', 'limits', 'usage', 'dashboard', 'library', 'workflows'];

describe('README screenshots', () => {
  it('captures the 1.3.0 screens and no longer the replaced ones', () => {
    for (const n of NEW) expect(order).toContain(n);
    for (const n of ['accounts', 'notes', 'snippets']) expect(order).not.toContain(n);
  });
  it('shows every captured image in both READMEs and describes it', () => {
    for (const n of order) {
      expect(existsSync(join(root, 'docs/screenshots', `${n}.png`)), n).toBe(true);
      for (const f of ['README.md', 'README.pl.md']) expect(read(f), `${f} ${n}`).toContain(`docs/screenshots/${n}.png`);
      expect(read('docs/screenshots/README.md')).toContain(`\`${n}.png\``);
    }
    expect(readdirSync(join(root, 'docs/screenshots')).filter((f) => f.endsWith('.png') && !order.includes(f.replace('.png', '')))).toEqual([]);
  });
});
