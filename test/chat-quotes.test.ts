import { describe, expect, it } from 'vitest';
import { recalledText } from '../src/renderer/src/agent/composerLogic';
import { isLongQuote, ownWords, partsOf, plainQuote, sameQuotes, splitQuotes, withQuotes } from '../src/renderer/src/agent/quotes';
import { estimateRowHeight } from '../src/renderer/src/agent/rowHeights';

/** The parts as "q:" and "t:" texts. */
const parts = (text: string) => partsOf(text).map((part) => `${part.isQuote ? 'q' : 't'}:${part.text}`);

describe('quotes in a message', () => {
  it('are blocks without signs and without the empty lines around them', () => {
    expect(parts('> Hej! W czym mogę pomóc?\n\nHej hej')).toEqual(['q:Hej! W czym mogę pomóc?', 't:Hej hej']);
    expect(parts('> a\r\n>\r\n> b\r\n\r\n  words\r\n\r\nmore')).toEqual(['q:a\n\nb', 't:  words\n\nmore']);
    // Two quotes, and the answers to late questions.
    expect(parts('> one\n\n> two\n\n\nwords')).toEqual(['q:one', 'q:two', 't:words']);
    expect(parts('> Which\n> one?\nx, y\n\n> And?\nz')).toEqual(['q:Which\none?', 't:x, y', 'q:And?', 't:z']);
    expect(parts('> \n> a\n>\n')).toEqual(['q:a']);
  });

  it('are only lines that begin with "> " or are ">" next to such a line', () => {
    for (const text of [
      'a > b', '>= 5\nis wrong', '>x', '>>> print(1)\n>> y', '>>>>>>> main', ' > in', 'a\n\n b\r\n', '>', '>\n>\n', '',
      '<div\n  a="b"\n>\n  text\n</div>',
      '```\n> npm test\n```', '~~~sh\n> a\n```\n> b\n~~~', '````\n```\n> a\n````\nx', 'Look:\n```diff\n> added\n',
    ]) expect(partsOf(text), text).toEqual([{ isQuote: false, text }]);
    expect(parts('```\n> a\n```\n> b\nc')).toEqual(['t:```\n> a\n```', 'q:b', 't:c']);
    // What is written in one line is no fence.
    expect(parts('```a``` is it\n> b')).toEqual(['t:```a``` is it', 'q:b']);
    expect(parts('> ```\n> code\n> ```\nwhy?')).toEqual(['q:```\ncode\n```', 't:why?']);
  });

  it('may stand in a text with very many lines', () => {
    const log = `<a\n>\n${'x\n'.repeat(300_000)}`;
    expect(partsOf(log)).toEqual([{ isQuote: false, text: log }]);
  });

  it('go into the text above the words and come out of it again', () => {
    const text = withQuotes(['one\n\ntwo', 'three'], 'words\n> inner\nx');
    expect(text).toBe('> one\n>\n> two\n\n> three\n\nwords\n> inner\nx');
    expect(splitQuotes(text)).toEqual({ quotes: ['one\n\ntwo', 'three'], text: 'words\n> inner\nx', head: '> one\n>\n> two\n\n> three\n\n' });
    expect(withQuotes([], ' as it is')).toBe(' as it is');
    expect(splitQuotes('  a\n> b')).toEqual({ quotes: [], text: '  a\n> b', head: '' });
    expect(splitQuotes('> a\r\n\r\n  b\r\nc')).toEqual({ quotes: ['a'], text: '  b\r\nc', head: '> a\r\n\r\n' });
    // Nothing below it: it stays a text, which can be sent; with a picture it can be a quote.
    expect(splitQuotes('> a\n\n> b')).toMatchObject({ quotes: ['a'], text: '> b' });
    expect(splitQuotes('> a\n\n> b', true)).toMatchObject({ quotes: ['a', 'b'], text: '' });
  });

  it('are left out when the message is quoted again, and have no signs in a line', () => {
    expect(ownWords('> a\n\nb\n\n> c\nd')).toBe('b\n\nd');
    expect(ownWords('> a\n> > b')).toBe('a\nb');
    expect(ownWords('plain > text')).toBe('plain > text');
    expect(plainQuote('a\n> b\n> > c')).toBe('a\nb\nc');
    expect(() => plainQuote('> '.repeat(100_000) + 'x')).not.toThrow();
  });

  it('come back with Up, one message after another', () => {
    const history = ['first', '> Which?\nsqlite', '> q\n\nlast'].map(sameQuotes);
    expect(recalledText(history, '')).toBe('> q\n\nlast');
    expect(recalledText(history, 'last', ['q'])).toBe('> Which?\n\nsqlite');
    expect(recalledText(history, 'sqlite', ['Which?'])).toBe('first');
    // A quote that was just chosen is not written over.
    expect(recalledText(history, '', ['q'])).toBeNull();
  });

  it('are counted in the height of a row before it is drawn', () => {
    const height = (quotes?: string[], width = 800) => estimateRowHeight({ kind: 'user', quotes }, width);
    expect(height(['short'])).toBeGreaterThan(height() + 18);
    expect(height(['a', 'b'])).toBeGreaterThan(height(['a']));
    expect(height(['x'.repeat(200)], 400)).toBeGreaterThan(height(['x'.repeat(200)]));
    // A long one is folded.
    expect(isLongQuote('a\nb\nc') || !isLongQuote('a\nb\nc\nd') || !isLongQuote('x'.repeat(301))).toBe(false);
    expect(height(['line\n'.repeat(500)])).toBe(height(['x'.repeat(301)], 300));
  });
});
