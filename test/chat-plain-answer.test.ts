// @vitest-environment jsdom
// The words of an answer without the signs of Markdown, for a quote of it.
import { beforeAll, describe, expect, it } from 'vitest';
import { partsOf, withQuotes } from '../src/renderer/src/agent/quotes';

let plainAnswer: (markdown: string) => string;
beforeAll(async () => {
  Object.assign(window, { mc: { platform: 'win32', on: () => () => undefined } });
  // A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
  ({ plainAnswer } = await import(/* @vite-ignore */ `${'../src/renderer/src/'}agent/plainAnswer`));
});

describe('an answer in plain words', () => {
  it('has the words of a formatted line, with the signs that belong to them', () => {
    expect(plainAnswer('## Plan\n\nFirst I **check** the *file* `src/__init__.py`,\nthen ~~all~~ `a*b*c` &amp; 1 < 2.')).toBe('Plan\n\nFirst I check the file src/__init__.py, then all a*b*c & 1 < 2.');
    expect(plainAnswer('one  \ntwo<br>three')).toBe('one\ntwo\nthree');
    expect(plainAnswer('nothing to change')).toBe('nothing to change');
  });

  it('has the names of links and pictures', () => {
    expect(plainAnswer('See [the docs](https://example.com), [a file](C:\\my dir\\a.ts) and ![a chart](out/chart.png).')).toBe('See the docs, a file and a chart.');
  });

  it('keeps lists, also one in another', () => {
    expect(plainAnswer('I do:\n- read **all**\n  1. top\n  2. end\n- split')).toBe('I do:\n\n\u2022 read all\n  1. top\n  2. end\n\u2022 split');
    expect(plainAnswer('3. three\n\n4. four\n\n   more')).toBe('3. three\n4. four\n   more');
    expect(plainAnswer('- [x] done\n- [ ] open')).toBe('\u2022 [x] done\n\u2022 [ ] open');
  });

  it('keeps the lines of code and the rows of a table', () => {
    expect(plainAnswer('Run:\n```sh\nif a; then\n  b **c**\nfi\n```')).toBe('Run:\n\nif a; then\n  b **c**\nfi');
    expect(plainAnswer('| a | b |\n|---|---|\n| `1` | **2** |')).toBe('a | b\n1 | 2');
  });

  it('has a quote in it as a quote, but no other line that begins with its sign', () => {
    const quoted = (markdown: string) => partsOf(partsOf(withQuotes([plainAnswer(markdown)], ''))[0].text);
    expect(quoted('You said:\n\n> use **this**\n\nDone.')).toEqual([{ isQuote: false, text: 'You said:' }, { isQuote: true, text: 'use this' }, { isQuote: false, text: 'Done.' }]);
    expect(quoted('It says:\n```\n> npm test\n```')).toEqual([{ isQuote: false, text: 'It says:\n\n > npm test' }]);
  });
});
