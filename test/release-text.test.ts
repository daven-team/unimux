import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
// @ts-expect-error plain ESM script without types
import { checksDashes, nameHash, protectedNamesFile, readProtectedNames, scanText } from '../scripts/check-release-text.mjs';
// @ts-expect-error plain ESM script without types
import { NOTES_LANGUAGES, notesProblems, translationProblems } from '../scripts/release-lib.mjs';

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

  it('takes a short title after the version', () => {
    const titled = (line: string) => notesProblems(`${line}\n\n- **A.** b\n\nValidated with tests.\n`, '1.3.0');
    expect(titled('# unimux 1.3.0 - A chat with your agents')).toEqual([]);
    for (const line of ['# unimux 1.3.0 - ', '# unimux 1.3.0 A chat', '# unimux 1.3.01', '# unimux 1.3.1 - A chat']) expect(titled(line), line).toHaveLength(1);
  });

  it('keeps the points short and few from 1.3.0 on', () => {
    const with_ = (points: string[], version = '1.3.0') => notesProblems(`# unimux ${version}\n\n${points.join('\n')}\n\nValidated with tests.\n`, version);
    // The marks of bold words do not count, a second line does.
    expect(with_([`- **${'a'.repeat(100)}.** ${'b'.repeat(138)}`])).toEqual([]);
    expect(with_([`- **${'a'.repeat(100)}.** ${'b'.repeat(130)}`, '  and ten more'])).toHaveLength(1);
    expect(with_([`- ${'b'.repeat(241)}`], '2.0.0')).toHaveLength(1);
    expect(with_([`- ${'b'.repeat(900)}`], '1.2.8')).toEqual([]);
    expect(with_(Array(45).fill('- b'))).toEqual([]);
    expect(with_(Array(46).fill('- b'))).toHaveLength(1);
  });

  it('a translation says as much as the English notes', () => {
    const english = '# unimux 1.3.0 - Title\n\n## New\n\n- a\n- b\n\n## Fixed\n\n- c\n\nValidated with tests.\n';
    const wrong = (text: string) => translationProblems(english, text, '1.3.0').length;
    expect(wrong(english.replace('Title', 'Tytuł').replace('New', 'Nowe'))).toBe(0);
    expect(wrong(english.replace(' - Title', ''))).toBe(1);
    expect(wrong(english.replace('- b\n', ''))).toBe(1);
    expect(wrong(english.replace('- b\n', '').replace('- c', '- b\n- c'))).toBe(2);
    expect(wrong(english.replace('\n## Fixed\n', ''))).toBe(1);
  });
});

describe('the notes in docs/releases', () => {
  const text = (name: string) => readFileSync(join('docs/releases', name), 'utf8');
  const versions = readdirSync('docs/releases').map((name) => /^(\d+\.\d+\.\d+)\.md$/.exec(name)?.[1]).filter((version) => version !== undefined);
  // The tag of a release is checked for it too, but by then it is out and stays.
  it.each(versions.filter((version) => { const [major, minor] = version.split('.').map(Number); return major > 1 || (major === 1 && minor >= 3); }))('%s can be released', (version) => {
    expect(notesProblems(text(`${version}.md`), version)).toEqual([]);
    for (const name of NOTES_LANGUAGES.map((language: string) => `${version}.${language}.md`)) {
      if (existsSync(join('docs/releases', name))) expect([name, translationProblems(text(`${version}.md`), text(name), version)]).toEqual([name, []]);
    }
  });
});
