import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
// @ts-expect-error plain ESM script without types
import { checksDashes, nameHash, protectedNamesFile, readProtectedNames, scanText } from '../scripts/check-release-text.mjs';
// @ts-expect-error plain ESM script without types
import { notesProblems } from '../scripts/release-lib.mjs';

const hash = (s: string) => createHash('sha256').update(s).digest('hex');
const dir = mkdtempSync(join(tmpdir(), 'unimux-release-text-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const script = resolve('scripts/check-release-text.mjs');
const run = (args: string[], names: string, input = '') => {
  const r = spawnSync(process.execPath, [script, ...args], { input, encoding: 'utf8', env: { ...process.env, UNIMUX_PROTECTED_NAMES: names } });
  return { code: r.status, out: r.stdout + r.stderr };
};

describe('shipped text', () => {
  it('finds em and en dashes with their line', () => {
    expect(scanText('a\nb \u2014 c\nd \u2013 e', 'x.md')).toEqual([
      { source: 'x.md', line: 2, kind: 'em-dash', excerpt: 'b \u2014 c' },
      { source: 'x.md', line: 3, kind: 'en-dash', excerpt: 'd \u2013 e' },
    ]);
  });

  it('finds a protected name by its hash in any case and inside paths', () => {
    const found = scanText('ok\nsee C:/Temp/Zebra-research/src', 'y.md', { nameHashes: [hash('zebra')] });
    expect(found).toEqual([{ source: 'y.md', line: 2, kind: 'forbidden-name', excerpt: 'see C:/Temp/Zebra-research/src' }]);
    expect(scanText('see C:/Temp/Zebra-research/src', 'y.md')).toEqual([]);
  });

  it('finds a name of several words however it is joined, and a name inside an identifier', () => {
    const lines = (text: string, name: string) => scanText(text, 'z.ts', { nameHashes: [nameHash(name)] }).map((f: { line: number }) => f.line);
    expect(nameHash('Zebra-Box')).toBe(hash('zebrabox'));
    expect(lines('zebra-box\nZebra Box\nzebra_box\nZebraBox\nzebrabox\nzebra\nbox of a zebra', 'zebra-box')).toEqual([1, 2, 3, 4, 5]);
    expect(lines('newZebraClient()\nZEBRA_HOME\nzebras', 'zebra')).toEqual([1, 2]);
  });

  it('reads protected names from a local file, one per line, and none when there is no file', () => {
    const file = join(dir, 'names.txt');
    writeFileSync(file, 'Zebra\r\n\r\n zebra-box \n');
    expect(readProtectedNames(file)).toEqual(['Zebra', 'zebra-box']);
    expect(readProtectedNames(join(dir, 'missing.txt'))).toBeNull();
    expect(protectedNamesFile({ UNIMUX_PROTECTED_NAMES: file })).toBe(file);
    expect(protectedNamesFile({}).replace(/\\/g, '/')).toMatch(/\/\.superpowers\/protected-names\.txt$/);
  });

  it('the command exits 1 on a finding and says when it has no protected names', () => {
    const names = join(dir, 'cli-names.txt');
    writeFileSync(names, 'zebra\n');
    expect(run(['--stdin'], names, 'feat: a zebra\n')).toMatchObject({ code: 1, out: expect.stringContaining('stdin:1: forbidden-name') });
    expect(run(['--stdin'], names, 'feat: a horse\n')).toEqual({ code: 0, out: '0 findings\n' });
    const without = run(['--stdin'], join(dir, 'missing.txt'), 'feat: a zebra\n');
    expect(without.code).toBe(0);
    expect(without.out).toMatch(/^no protected names file .*\n0 findings\n$/);
    expect(run(['--stdin'], join(dir, 'missing.txt'), 'a \u2014 b\n').code).toBe(1);
    expect(run([], names).code).toBe(1);
    expect(run(['--trakced'], names).code).toBe(1);
  });

  it('checks dashes in docs, sources, scripts and top-level tests only', () => {
    for (const file of ['README.md', 'docs/a/b.md', 'src/shared/x.ts', 'scripts/a/b.mjs', 'src-tauri/crates/unimux-app/src/a/b.rs', 'test/a.test.ts']) expect(checksDashes(file), file).toBe(true);
    for (const file of ['test/fixtures/a.ts', 'test/golden/a.json', 'src-tauri/crates/unimux-app/tests/a.rs', 'package-lock.json']) expect(checksDashes(file), file).toBe(false);
  });

  it('the protected names file is never tracked', () => {
    expect(execFileSync('git', ['ls-files', '.superpowers'], { encoding: 'utf8' })).toBe('');
  });

  it('checks release notes the changelog can render', () => {
    const good = '# unimux 1.3.0\n\nIntro.\n\n- **A.** b\n\nValidated with tests.\n';
    expect(notesProblems(good, '1.3.0')).toEqual([]);
    expect(notesProblems(good.replace(/\n/g, '\r\n'), '1.3.0')).toEqual([]);
    expect(notesProblems(good.replace('1.3.0', '1.3.1'), '1.3.0')).toHaveLength(1);
    expect(notesProblems('# unimux 1.3.0\n\nNo bullets.\n', '1.3.0').length).toBeGreaterThanOrEqual(2);
    expect(notesProblems(`${good}\n- see [docs](https://x)\n`, '1.3.0')).toHaveLength(1);
    expect(notesProblems(`${good}\n![shot](a.png)\n`, '1.3.0')).toHaveLength(1);
    expect(notesProblems(`${good}\n| a | b |\n|---|---|\n`, '1.3.0')).toHaveLength(1);
    expect(notesProblems(`${good}\n- the \`[a](b)\` form\n`, '1.3.0')).toEqual([]);
  });
});
