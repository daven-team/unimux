// @vitest-environment jsdom
// Words of hundreds of letters (longWords.ts): the browser gets help with them, the text stays as it is.
import { describe, expect, it } from 'vitest';

const src = '../src/renderer/src/';
const { renderMarkdown } = await import(/* @vite-ignore */ `${src}components/markdown`) as { renderMarkdown(text: string): string };
const { hasLongWord, longWords, wordParts } = await import(/* @vite-ignore */ `${src}ui/longWords`) as {
  hasLongWord(text: string): boolean; longWords(text: string): [number, number][]; wordParts(text: string): { text: string; isLong: boolean }[];
};

describe('long words', () => {
  it('finds every word of 200 letters or more, wherever it stands', () => {
    for (const before of ['', 'a ', `${'b'.repeat(199)} `, 'c '.repeat(77)]) {
      for (const size of [199, 200, 201, 399, 1000]) {
        const text = `${before}${'A'.repeat(size)} end ${'x'.repeat(450)}`;
        const words = [...text.matchAll(/\S+/g)].filter(([word]) => word.length >= 200).map((m) => [m.index, m.index + m[0].length]);
        expect(longWords(text)).toEqual(words);
        expect(wordParts(text).map((part) => part.text).join('')).toBe(text);
      }
    }
    expect(hasLongWord('some words of a text '.repeat(1000))).toBe(false);
  });

  it('leaves the scripts alone that write without spaces', () => {
    expect(hasLongWord('\u0E2A\u0E27\u0E31\u0E2A'.repeat(200))).toBe(false);
    expect(hasLongWord('\u6F22\u5B57'.repeat(400))).toBe(false);
  });

  it('marks them in Markdown, also in code, and changes no letter', () => {
    const word = 'A'.repeat(5000);
    const box = document.createElement('div');
    box.innerHTML = renderMarkdown(`Look: ${word} and \`${word}\``);
    expect(box.querySelectorAll('.long-word')).toHaveLength(2);
    expect(box.textContent).toContain(`Look: ${word} and ${word}`);
    expect(renderMarkdown('Look: a word')).not.toContain('long-word');
  });

  it('shows a text the parser cannot hold as it was written', () => {
    const text = `${'> '.repeat(20_000)}deep <b>`;
    const box = document.createElement('div');
    box.innerHTML = renderMarkdown(text);
    expect(box.textContent).toBe(text);
  });
});
