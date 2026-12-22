import { describe, expect, it, vi } from 'vitest';
import { chartSource, createBlockRenderer, createBlockSplitter, splitMarkdownBlocks } from '../src/renderer/src/agent/markdownBlocks';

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
  it('never answers the html of another block with the same hash', () => {
    const r = createBlockRenderer((raw) => raw);
    const block = { hash: '00000001', open: false, chart: false };
    expect([r.html({ ...block, raw: 'a' }, false), r.html({ ...block, raw: 'b' }, false)]).toEqual(['a', 'b']);
  });
});

describe('the splitter of a growing text', () => {
  const text = '# Title\r\n\r\nPara\n===\nmore\n#x\n\n1. one\n\n2. two\n   - deep\n\n   text\n\n- [ ] task\n\n-\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n'
    + '    indented\n\n    more\n\n```ts\nconst a = 1;\n\n# no title\n```\n\n> quote\nlazy\n\n> next\n\n<div>\n\nhtml</div>\n\n[a]: https://x.y\n[t][a]\n---\n***\nEnd';

  it('answers the same blocks as a split of the whole text, for every length', () => {
    const split = createBlockSplitter();
    for (let end = 0; end <= text.length; end++) {
      const part = text.slice(0, end);
      expect(split(part, false), JSON.stringify(part)).toEqual(splitMarkdownBlocks(part, false));
    }
    expect(split(text, true)).toEqual(splitMarkdownBlocks(text, true));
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
