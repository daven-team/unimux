import { marked } from 'marked';
import { describe, expect, it, vi } from 'vitest';
import { chartSource, createBlockRenderer, createBlockSplitter, splitMarkdownBlocks } from '../src/renderer/src/agent/markdownBlocks';
import { closeEmphasis } from '../src/renderer/src/agent/openEmphasis';
import { cpuTimer } from './helpers/cpu';

describe('markdown blocks', () => {
  it('marks only the trailing block of a streaming message open', () => {
    expect(splitMarkdownBlocks('# Title\n\nFirst para.\n\nSecond', false).map((b) => b.open)).toEqual([false, false, true]);
    expect(splitMarkdownBlocks('# Title\n\nFirst para.\n\nSecond', true).some((b) => b.open)).toBe(false);
  });
  it('keeps the hash of a done block while the text grows after it', () => {
    const a = splitMarkdownBlocks('Para one.\n\nPara tw', false);
    const b = splitMarkdownBlocks('Para one.\n\nPara two is longer', false);
    expect(b[0].hash).toBe(a[0].hash);
    expect(b[1].hash).not.toBe(a[1].hash);
  });
  it('finds chart fences', () => {
    expect(splitMarkdownBlocks('```chart\ntype: bar\na,b\n1,2\n```', true)[0].chart).toBe(true);
    expect(splitMarkdownBlocks('```ts\nchart\n```', true)[0].chart).toBe(false);
    expect(chartSource('```chart\ntype: bar\na,b\n1,2\n```\n')).toBe('type: bar\na,b\n1,2');
  });
  it('reuses the html of done blocks while a 1 MB message streams', () => {
    const render = vi.fn((raw: string) => `<p>${raw.length}</p>`);
    const r = createBlockRenderer(render);
    const body = Array.from({ length: 2000 }, (_, i) => `Paragraph ${i} ${'x'.repeat(480)}`).join('\n\n');
    for (const step of [body, `${body}\n\nTail`, `${body}\n\nTail grows`]) {
      for (const block of splitMarkdownBlocks(step, false)) r.html(block, false);
    }
    expect(render.mock.calls.length).toBe(2000 + 3); // every done block once, the open tail once per step
  });
  it('keeps plain and highlighted html apart and drops the least used block first', () => {
    const render = vi.fn((raw: string, highlighted: boolean) => `${raw}${highlighted}`);
    const r = createBlockRenderer(render, 2);
    const [a, b] = splitMarkdownBlocks('a\n\nb', true);
    expect([r.html(a, false), r.html(a, true), r.html(a, false)]).toEqual(['afalse', 'atrue', 'afalse']);
    r.html(b, false); // over the limit: the highlighted a goes
    expect(r.size()).toBe(2);
    r.html(a, false);
    expect(render).toHaveBeenCalledTimes(3);
    r.html(a, true);
    expect(render).toHaveBeenCalledTimes(4);
  });
  it('cuts a huge table, list and paragraph into blocks that are the same text together', () => {
    const rows = Array.from({ length: 700 }, (_, i) => `| ${i} | b |`);
    const table = splitMarkdownBlocks(`| h | i |\n|---|---|\n${rows.join('\n')}\n\nEnd`, true);
    expect(table.map(({ part }) => part)).toEqual(['first', 'next', 'next', undefined]);
    expect(table.slice(0, 3).flatMap(({ raw }) => raw.split('\n').slice(2))).toEqual(rows);
    expect(table.slice(0, 3).every(({ raw }) => raw.startsWith('| h | i |\n|---|---|\n'))).toBe(true);

    // Every item with the number 1, as Markdown allows.
    const list = splitMarkdownBlocks(Array.from({ length: 650 }, () => '1. item').join('\n'), true);
    expect(list.map(({ raw }) => /^\d+/.exec(raw)![0])).toEqual(['1', '301', '601']);
    expect(marked.parse(list[1].raw)).toContain('<ol start="301">');

    const words = 'Some words of it. '.repeat(3000);
    const paragraph = splitMarkdownBlocks(words, true);
    expect(paragraph.length).toBeGreaterThan(4);
    expect(paragraph.map(({ raw }) => raw).join('')).toBe(words);
    expect(paragraph.slice(0, -1).every(({ raw }) => raw.endsWith('it. '))).toBe(true);
    expect(splitMarkdownBlocks(`| h |\n|---|\n${'| a |\n'.repeat(300)}`, true)[0].part).toBeUndefined();
  });
  it('draws only the end again of a huge table that streams', () => {
    const split = createBlockSplitter();
    const head = `| h | i |\n|---|---|\n${Array.from({ length: 700 }, (_, i) => `| ${i} | b |\n`).join('')}`;
    const render = vi.fn((raw: string) => raw);
    const r = createBlockRenderer(render);
    for (const block of split(head, false)) r.html(block, false);
    for (const block of split(`${head}| a | b |\n`, false)) r.html(block, false);
    expect(render).toHaveBeenCalledTimes(3 + 1);
  });
  it('holds quotes in each other without an end', () => {
    const text = `Before\n\n${'> '.repeat(20_000)}deep`;
    expect(splitMarkdownBlocks(text, true).map(({ raw }) => raw).join('')).toBe(text);
  });
  it('never answers the html of another block with the same hash', () => {
    const r = createBlockRenderer((raw) => raw);
    const block = { hash: '00000001', open: false, chart: false };
    expect([r.html({ ...block, raw: 'a' }, false), r.html({ ...block, raw: 'b' }, false)]).toEqual(['a', 'b']);
  });
});

describe('the splitter of a growing text', () => {
  const text = '# Title\r\n\r\nPara\n===\nmore\n#x\n\n1. one\n\n2. two\n   - deep\n\n   text\n\n- [ ] task\n\n-\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n'
    + '    indented\n\n    more\n\n```ts\nconst a = 1;\n\n# no title\n```\n\n> quote\nlazy\n\n> next\n\n<div>\n\nhtml</div>\n\n[a]: https://x.y\n[t][a]\n---\n***\n[one][b] and\n\n[two][a]\n\n[b]: https://z.y\n\n- [c]: https://c.y\n- [three][c]\n\n[four][c] [five][d]\n\n> [d]: https://d.y\n\nEnd';

  it('answers the same blocks as a split of the whole text, for every length', () => {
    const split = createBlockSplitter();
    for (let end = 0; end <= text.length; end++) {
      const part = text.slice(0, end);
      expect(split(part, false), JSON.stringify(part)).toEqual(splitMarkdownBlocks(part, false));
    }
    expect(split(text, true)).toEqual(splitMarkdownBlocks(text, true));
  });
  it('gives a block the definitions it names, quickly also among thousands', () => {
    const refs = (text: string) => splitMarkdownBlocks(text, true).map((b) => b.refs);
    expect(refs('[![a][Two  words]][1] [none]\n\nplain\n\n~~~\n[1]\n\n')).toEqual([undefined, undefined, undefined]);
    expect(refs('[![a][Two  words]][1] [none]\n\nplain\n\n[1]: x.md\n[two words]: a.png\n\n~~~\n[1]\n\n'))
      .toEqual(['[two words]: a.png\n[1]: x.md', undefined, undefined, undefined, undefined]);
    const many = `${Array.from({ length: 3000 }, (_, i) => `[${i}]: a${i}.md\n`).join('')}\n${'word [7]\n\n'.repeat(3000)}${'['.repeat(20_000)}`;
    const cpuUsed = cpuTimer();
    const blocks = splitMarkdownBlocks(many, true);
    expect(blocks.filter((b) => b.refs === '[7]: a7.md')).toHaveLength(3000);
    expect(cpuUsed()).toBeLessThan(2000);
  });
  it.each([
    ['a list', 'See [a][1] and [b][Two].\n\nSources:\n\n- [1]: https://a.example\n- [two]: https://b.example "B"'],
    ['a numbered list', 'See [a][1] and [b][2].\n\n1. [1]: https://a.example\n2. [2]: https://b.example\n\nAgain [1].'],
    ['a list in a list', 'See [a][1].\n\n- Sources\n\n  - [1]: https://a.example\n\n  Text [1].'],
    ['a quote', 'See [a][1].\n\n> [1]: https://a.example\n\nLast [1].'],
    ['a list in a quote', 'See [a][1].\n\n> - [1]: https://a.example\n> - more [1]'],
    ['a list after another definition of the label', '[1]: https://first.example\n\n- [1]: https://second.example\n- see [a][1]\n\nLast [1].'],
  ])('draws the links whose definitions stand in %s as in the whole text', (_, text) => {
    const page = (html: string) => html.replace(/>\s+</g, '><').trim();
    const html = createBlockRenderer((raw) => marked.parse(raw) as string);
    const drawn = splitMarkdownBlocks(text, true).map((b) => html.html(b, false)).join('');
    expect(page(drawn)).toBe(page(marked.parse(text) as string));
    expect(drawn).toContain('<a href=');
  });
  it('keeps the done blocks as they are and starts over with another text', () => {
    const split = createBlockSplitter();
    const before = split('a\n\nb\n\nc\n\nd', false);
    const after = split('a\n\nb\n\nc\n\nd and\n\ne', false);
    expect(after[0]).toBe(before[0]);
    expect(after[1]).toBe(before[1]);
    expect(split('b\n\nc\n\nd', false).map((b) => b.raw)).toEqual(['b', 'c', 'd']);
  });
});

describe('closeEmphasis', () => {
  it.each([
    ['a **bold', 'a **bold**'],
    ['a **bold wor ', 'a **bold wor** '],
    ['a **bold*', 'a **bold**'],
    ['a **', 'a'],
    ['an *it', 'an *it*'],
    ['an _it', 'an _it_'],
    ['a **b _c', 'a **b _c_**'],
    ['***both', '***both***'],
    ['***both*', '***both***'],
    ['a ~~gone', 'a ~~gone~~'],
    ['a ~~gone~', 'a ~~gone~~'],
    ['**one** and **two', '**one** and **two**'],
    ['**see `a*b` and `c', '**see `a*b` and `c**'],
    ['**[text](http://a.b/c_d) x', '**[text](http://a.b/c_d) x**'],
    ['**http://a.b/_c', '**http://a.b/_c**'],
    ['- **a** b\n- **c', '- **a** b\n- **c**'],
    ['| a | **b', '| a | **b**'],
    ['# Title\n**x', '# Title\n**x**'],
    ['two\n**lines\nof it', 'two\n**lines\nof it**'],
  ])('closes what is open in %j', (raw, closed) => expect(closeEmphasis(raw)).toBe(closed));

  it.each([
    'plain', '**done** text', '2 * 3 * 4', '2*3', 'a snake_case_name', 'https://a.b/_c_*', '~5 min', '* item\n* next', '***', '\\*not', 'a footnote*',
    '```ts\nconst a = **b', '- x\n  ```\n  a **b', '    a **b', '`a **b', '- **open item\n- next',
  ])('leaves %j as it is', (raw) => expect(closeEmphasis(raw)).toBe(raw));

  // Just under the limit the whole text is scanned, far over it none of it is.
  it.each([9_000, 100_000])('is done quickly with a hostile text of %i characters', (length) => {
    const filled = (part: string) => part.repeat(Math.ceil(length / part.length)).slice(0, length);
    // Runs of backticks that all differ in length, so none closes another.
    let ticks = '';
    for (let n = 1; ticks.length < length; n++) ticks += `${'`'.repeat(n)} `;
    const texts = [filled('h'), filled(']'), filled(']('), filled('https://'), filled('*a _b ~~c '), filled('a**b '), filled('`'), filled('` `` '), ticks, filled('* '), filled(' '), filled('*'), filled('- *a\n')];
    for (const text of texts) {
      const cpuUsed = cpuTimer();
      closeEmphasis(`**x ${text}y`);
      expect(cpuUsed(), JSON.stringify(text.slice(0, 12))).toBeLessThan(200);
    }
  });

  it('leaves a text that is too long as it is, but not a short one after a long block', () => {
    expect(closeEmphasis(`**${'a '.repeat(6_000)}`)).toBe(`**${'a '.repeat(6_000)}`);
    expect(closeEmphasis(`${'- item\n'.repeat(6_000)}- **b`)).toBe(`${'- item\n'.repeat(6_000)}- **b**`);
  });

  it('shows no mark at any point of a streaming text, in its live tail only', () => {
    const text = 'Some **bold words** and *slanted ones*, ~~gone~~ and ***both***.';
    const html = createBlockRenderer((raw) => marked.parse(raw) as string);
    for (let i = 1; i <= text.length; i++) {
      const [block] = splitMarkdownBlocks(text.slice(0, i), false);
      expect(html.html(block, false)).not.toMatch(/[*~]/);
    }
    expect(html.html(splitMarkdownBlocks('a **b', true)[0], false)).toContain('**b');
    expect(html.html(splitMarkdownBlocks('a **b\n\nc', false)[0], false)).toContain('**b');
  });
});
