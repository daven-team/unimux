import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadInOrder } from './helpers/load';

/** What stands between the brackets of every `Promise.all(...)`. */
function atOnce(text: string): string[] {
  return [...text.matchAll(/Promise\.all(?:Settled)?\(/g)].map(({ index, 0: call }) => {
    const start = index + call.length;
    let depth = 1;
    let end = start;
    for (; end < text.length && depth > 0; end++) depth += text[end] === '(' ? 1 : text[end] === ')' ? -1 : 0;
    return text.slice(start, end - 1);
  });
}
/** A load of a module the runner knows by its path only: `import(... )`, or the `load` the tests wrap it in. */
const loads = (part: string) => /\bimport\(|\bload\b/.test(part);

describe('modules of the renderer in tests', () => {
  it('are never asked for at once', () => {
    const own = __filename.replace(/^.*[\\/]/, '');
    const wrong = readdirSync(__dirname).filter((file) => file.endsWith('.test.ts') && file !== own)
      .filter((file) => atOnce(readFileSync(join(__dirname, file), 'utf8')).some(loads));
    expect(wrong, 'use loadInOrder of test/helpers/load.ts').toEqual([]);
  });

  it('the guard sees the forms the tests used', () => {
    const seen = ['await Promise.all(paths.map((p) => import(/* @vite-ignore */ p)));', "await Promise.all([load('a'), load('b')]);", "await Promise.all(['a'].map(load));"];
    expect(seen.map((text) => atOnce(text).some(loads))).toEqual([true, true, true]);
    expect(atOnce('Promise.all([first(), second()]); load(1)').some(loads)).toBe(false);
  });

  it('come one after another, in the order they are named', async () => {
    const said: string[] = [];
    const load = async (path: string) => { said.push(`${path} asked`); await Promise.resolve(); said.push(`${path} there`); return path; };
    expect(await loadInOrder(load, ['a', 'b'])).toEqual(['a', 'b']);
    expect(said).toEqual(['a asked', 'a there', 'b asked', 'b there']);
  });
});
