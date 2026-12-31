import { describe, expect, it } from 'vitest';
import { pathMentions } from '../src/shared/filePaths';

const seen = (text: string) => pathMentions(text).map((m) => [m.text, text.slice(m.from, m.to)]);
const texts = (text: string) => pathMentions(text).map((m) => m.text);

describe('files named in a terminal', () => {
  it('are found with their line', () => {
    expect(seen('  at run (src/a.ts:42:7)')).toEqual([['src/a.ts:42', 'src/a.ts:42:7']]);
    expect(seen('src/a.ts(42,7): error TS2304')).toEqual([['src/a.ts:42', 'src/a.ts(42,7)']]);
    expect(seen('src/a.ts:42:const x = 1;')).toEqual([['src/a.ts:42', 'src/a.ts:42']]);
    expect(seen('  File "C:\\my app\\x.py", line 3, in main')).toEqual([['C:\\my app\\x.py:3', 'C:\\my app\\x.py']]);
    expect(seen('--> crates\\x\\src\\lib.rs:9:1')).toEqual([['crates\\x\\src\\lib.rs:9', 'crates\\x\\src\\lib.rs:9:1']]);
    expect(texts('C:\\work\\a.ts:5 and /home/me/b.py')).toEqual(['C:\\work\\a.ts:5', '/home/me/b.py']);
  });

  it('are found in a sentence, a box and an option', () => {
    expect(texts('See README.md, src/b.ts. (and docs/x.md)')).toEqual(['README.md', 'src/b.ts', 'docs/x.md']);
    expect(texts('\u2502 src/a.ts \u2502 @src/b.ts --config=vite.config.ts')).toEqual(['src/a.ts', 'src/b.ts', 'vite.config.ts']);
    expect(texts('Update(src/pages/[id].tsx)')).toEqual(['src/pages/[id].tsx']);
  });

  it('leaves out addresses, other computers and plain words', () => {
    expect(texts('https://example.com/a.ts file:///C:/a.ts \\\\host\\share\\a.ts //host/share/a.ts')).toEqual([]);
    expect(texts('Done in 3.5 s, 12:30, ok... 1.3.1 -- ::')).toEqual([]);
  });

  it('stays quick on a long line without a place to stop', () => {
    const start = performance.now();
    pathMentions('a('.repeat(20_000));
    pathMentions(`${'a/'.repeat(20_000)}:`);
    expect(performance.now() - start).toBeLessThan(500);
  });
});
