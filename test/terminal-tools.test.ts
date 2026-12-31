// @vitest-environment jsdom
// The text of the terminals: plain addresses, the search in all of them, the commands of a shell (its prompt marks).
import { Terminal } from '@xterm/xterm';
import { describe, expect, it } from 'vitest';
import { CommandMarks } from '../src/renderer/src/terminals/commandMarks';
import { linksAt, recentLinks } from '../src/renderer/src/terminals/terminalAddresses';
import { parseShellMark } from '../src/shared/shellIntegration';
import { hitExcerpt, searchLines, terminalLines } from '../src/shared/terminalSearch';
import { webLinks } from '../src/shared/webLinks';

const write = (term: Terminal, text: string) => new Promise<void>((done) => term.write(text, done));
const terminal = (cols = 40, rows = 5) => new Terminal({ cols, rows, allowProposedApi: true, scrollback: 200 });

describe('addresses in plain text', () => {
  const urls = (text: string) => webLinks(text).map((link) => link.url);
  it('leaves out what belongs to the sentence', () => {
    expect(urls('See https://a.example/x. (http://b.example/y_(z)), "https://c.example?q=1"!')).toEqual(['https://a.example/x', 'http://b.example/y_(z)', 'https://c.example?q=1']);
    expect(urls('│ https://a.example/x│ https:// file:///c:/x')).toEqual(['https://a.example/x']);
    expect(webLinks('go https://a.example')).toEqual([{ url: 'https://a.example', from: 3, to: 20 }]);
  });

  it('finds one that wraps on each of its rows, behind wide characters too', async () => {
    const term = terminal(20);
    await write(term, '日本 https://a.example/long/way/home end\r\nnext');
    const link = { url: 'https://a.example/long/way/home', range: { start: { x: 6, y: 1 }, end: { x: 16, y: 2 } } };
    expect(linksAt(term, 1)).toEqual([link]);
    expect(linksAt(term, 2)).toEqual([link]);
    expect(linksAt(term, 3)).toEqual([]);
  });

  it('lists each once, the newest first', async () => {
    const term = terminal();
    await write(term, 'https://a.example\r\nhttps://b.example\r\nhttps://a.example\r\n');
    expect(recentLinks(term)).toEqual(['https://a.example', 'https://b.example']);
  });
});

describe('search in all terminals', () => {
  const lines = terminalLines([{ text: 'npm ERR! co', wrapped: false }, { text: 'de 1', wrapped: true }, { text: 'ok', wrapped: false }, { text: 'NPM err! again', wrapped: false }]);
  it('gives the newest lines first, a wrapped one whole, and counts all', () => {
    expect(searchLines(lines, 'err!', 1)).toEqual({ hits: [{ text: 'NPM err! again', row: 3, from: 4, to: 8 }], count: 2 });
    expect(searchLines(lines, 'code', 5).hits).toEqual([{ text: 'npm ERR! code 1', row: 0, from: 9, to: 13 }]);
    expect(searchLines(lines, '', 5)).toEqual({ hits: [], count: 0 });
  });
  it('shows the words of a long line', () => {
    const text = `${'a'.repeat(100)}HIT${'b'.repeat(400)}`;
    const shown = hitExcerpt({ text, from: 100, to: 103 });
    expect([shown.before, shown.match, shown.after.length]).toEqual([`…${'a'.repeat(40)}`, 'HIT', 198]);
  });
});

describe('the commands of a shell', () => {
  const setUp = (term: Terminal) => {
    const marks = new CommandMarks(term);
    term.parser.registerOscHandler(133, (payload) => { const mark = parseShellMark(payload); if (mark) marks.mark(mark.kind); return true; });
    return marks;
  };
  const prompt = '\x1b]133;D;0\x07\x1b]133;A\x07$ \x1b]133;B\x07';
  const run = (command: string, output: string) => `${command}\r\n\x1b]133;C\x07${output}`;

  it('copies what the last one printed, also without its start mark and its last line end', async () => {
    const term = terminal();
    const marks = setUp(term);
    expect(marks.lastOutput()).toBeNull();
    await write(term, prompt + run('one', '1\r\n') + prompt + run('two', 'a\r\n\r\nb\r\n') + prompt);
    expect(marks.lastOutput()).toBe('a\n\nb');
    await write(term, run('three', 'no end') + prompt);
    expect(marks.lastOutput()).toMatch(/^no end/);
    // cmd.exe: no C.
    await write(term, `dir\r\nfile\r\n${prompt}`);
    expect(marks.lastOutput()).toBe('file');
    // An empty line printed nothing.
    await write(term, `\r\n${prompt}`);
    expect(marks.lastOutput()).toBe('file');
  });

  it('goes from prompt to prompt and back to the end', async () => {
    const term = terminal();
    const marks = setUp(term);
    expect(marks.jump(-1)).toBe(false);
    const long = Array.from({ length: 10 }, (_, i) => `${i}\r\n`).join('');
    await write(term, prompt + run('one', long) + prompt + run('two', long) + prompt);
    const top = () => term.buffer.active.viewportY;
    expect(top()).toBe(18);
    const seen = [-1, -1, -1, 1, 1].map((dir) => { marks.jump(dir as -1 | 1); return top(); });
    expect(seen).toEqual([11, 0, 0, 11, 18]);
  });
});
