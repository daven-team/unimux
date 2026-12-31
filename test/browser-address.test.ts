// The address field of the browser beside a chat: what opens, what is searched for and what does neither.
import { describe, expect, it } from 'vitest';
import { outsideAddress, readAddress, shownAddress, siteOf } from '../src/shared/browserAddress';
import { defaultState, normalizeState } from '../src/shared/state';

const at = (text: string) => { const read = readAddress(text, 'duckduckgo'); return 'url' in read ? read.url : read.problem; };
const found = (words: string) => `https://duckduckgo.com/?q=${encodeURIComponent(words)}`;

describe('readAddress', () => {
  it('opens what is an address', () => {
    expect(at(' https://example.com/a b')).toBe(found('https://example.com/a b'));
    expect(at('  https://example.com/a?b=c#d ')).toBe('https://example.com/a?b=c#d');
    expect(at('HTTP://example.com')).toBe('http://example.com/');
    expect(at('wp.pl')).toBe('https://wp.pl/');
    expect(at('www.example.co.uk/path?q=1')).toBe('https://www.example.co.uk/path?q=1');
    expect(at('example.com:8443/x')).toBe('https://example.com:8443/x');
    expect(at('żółw.pl')).toBe('https://xn--w-uga1v8h.pl/');
  });

  it('opens a page of this computer without encryption, which it has not', () => {
    expect(at('localhost:3000')).toBe('http://localhost:3000/');
    expect(at('127.0.0.1:5173/app')).toBe('http://127.0.0.1:5173/app');
    expect(at('[::1]:80')).toBe('http://[::1]/');
    expect(at('192.168.1.1')).toBe('https://192.168.1.1/');
  });

  it('searches for words, for names of files and for what a leading ? says', () => {
    for (const words of ['pogoda warszawa', 'react', 'node.js', 'package.json', '3.14', '1.2.3', 'c++: jak zacząć', 'a@b.pl', 'wp.pl opinie', '?wp.pl', 'a..b', '-x.pl']) {
      expect(at(words), words).toBe(found(words.replace(/^\?/, '')));
    }
  });

  it('never opens another scheme, nor asks an engine what stands behind it', () => {
    for (const text of ['file:///C:/a.txt', 'javascript:alert(1)', 'data:text/html,<b>a</b>', 'mailto:a@b.pl', 'edge://settings', 'tauri://localhost', 'about:blank', 'view-source:https://a.pl']) expect(at(text), text).toBe('scheme');
  });

  it('asks the engine that is set, or none', () => {
    expect(readAddress('a b', 'google')).toEqual({ url: 'https://www.google.com/search?q=a%20b', isSearch: true });
    expect(readAddress('a&b=c', 'bing')).toEqual({ url: 'https://www.bing.com/search?q=a%26b%3Dc', isSearch: true });
    expect(readAddress('a b', 'off')).toEqual({ problem: 'words' });
    expect(readAddress('wp.pl', 'off')).toEqual({ url: 'https://wp.pl/', isSearch: false });
    expect(at('  ')).toBe('empty');
    expect(at('?')).toBe('empty');
  });
});

it('shows an address short, but never hides that it is not encrypted nor what a name in other letters is', () => {
  expect(shownAddress('https://example.com/')).toBe('example.com');
  expect(shownAddress('https://example.com/a/')).toBe('example.com/a/');
  expect(shownAddress('http://example.com/')).toBe('http://example.com/');
  expect(shownAddress('https://xn--w-uga1v8h.pl/')).toBe('xn--w-uga1v8h.pl');
  expect(shownAddress('about:blank')).toBe('');
  expect(siteOf('https://www.example.com:8080/a')).toBe('example.com:8080');
  expect(siteOf('x')).toBe('');
});

it('gives only pages of the web to the browser of the user', () => {
  expect(outsideAddress('https://a.pl/')).toBe('https://a.pl/');
  for (const url of [undefined, 'about:blank', 'file:///C:/a', 'ms-settings:x']) expect(outsideAddress(url)).toBeNull();
});

it('keeps the engine only when it is one it knows, and DuckDuckGo by leaving it out', () => {
  const read = (browserSearch: unknown) => normalizeState({ ...defaultState(), settings: { ...defaultState().settings, browserSearch } })!.settings.browserSearch;
  expect(['google', 'bing', 'off', 'duckduckgo', 'x', 1, undefined].map(read)).toEqual(['google', 'bing', 'off', undefined, undefined, undefined, undefined]);
});
