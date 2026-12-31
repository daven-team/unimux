// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatMedia } from '../src/shared/chatMedia';
import { mount, type Mounted } from './helpers/dom';

const confirmTerminalLink = vi.fn();
const openLocalFile = vi.fn();
vi.mock('../src/renderer/src/terminalLinks', () => ({ confirmTerminalLink }));
vi.mock('../src/renderer/src/files', () => ({ openLocalFile, openFile: vi.fn() }));

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const src = '../src/renderer/src/';
let AssistantMarkdown: any; let h: any; let RowThread: any; let MediaViewerHost: any; let ConfirmHost: any; let toastRows: any;
let mounted: Mounted | null = null;
let show: (isIntersecting: boolean) => void = () => {};
const clipboardWrite = vi.fn();
const resolveLink = vi.fn();
const openMedia = vi.fn(async () => ({ ok: true, isCopy: false, revealed: false }));
const revealPath = vi.fn();
const readMedia = vi.fn();
const openExternal = vi.fn();
const mc = { platform: 'win32', openExternal, on: () => () => {}, clipboardWrite, revealPath, chat: { resolveLink, media: { open: openMedia, read: readMedia, removed: async () => ({ ok: true, removed: {} }) } } };

beforeAll(async () => {
  Object.assign(window, { mc });
  vi.stubGlobal('IntersectionObserver', class {
    constructor(cb: (entries: { isIntersecting: boolean }[]) => void) { show = (isIntersecting) => cb([{ isIntersecting }]); }
    observe() {} disconnect() {}
  });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  ({ AssistantMarkdown } = await import(/* @vite-ignore */ `${src}agent/AssistantMarkdown`));
  h = (await import('react')).createElement;
  ({ RowThread } = await import(/* @vite-ignore */ `${src}agent/cards/threadContext`));
  ({ MediaViewerHost } = await import(/* @vite-ignore */ `${src}agent/MediaViewer`));
  ({ ConfirmHost } = await import(/* @vite-ignore */ `${src}ui/ConfirmDialog`));
  ({ toastRows } = await import(/* @vite-ignore */ `${src}ui/Toast`));
  await import(/* @vite-ignore */ `${src}agent/mainHost`);
});
beforeEach(() => { vi.clearAllMocks(); mc.platform = 'win32'; });
afterEach(async () => { await mounted?.unmount(); mounted = null; });

const el = (text: string, streaming = false, media: ChatMedia[] = [], threadId = 't1') =>
  h(RowThread, { value: threadId }, h(AssistantMarkdown, { text, streaming, media }), h(MediaViewerHost), h(ConfirmHost));
const root = () => mounted!.container.querySelector('.chat-markdown') as HTMLElement;
const click = (node: Element, type = 'click', button = 0): boolean => {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, button });
  node.dispatchEvent(event);
  return event.defaultPrevented;
};

describe('assistant Markdown', () => {
  it('leaves the done blocks alone while the last one streams', async () => {
    mounted = await mount(el('First **done**.\n\nSec', true));
    const first = root().children[0].firstElementChild;
    await mounted.rerender(el('First **done**.\n\nSecond grows', true));
    expect(root().children[0].firstElementChild).toBe(first);
    expect(root().children[1].innerHTML.trim()).toBe('<p>Second grows</p>');
    await mounted.rerender(el('First **done**.\n\nSecond grows.', false));
    expect(root().textContent).toContain('Second grows.');
    expect(root().children[0].firstElementChild).toBe(first);
  });

  it('knows an address that stands further down, also while the message comes', async () => {
    const text = 'See [the docs][1], [Shop] and ![ref][2].\n\nOther [1].\n\n```\n[1]\n```\n\nLast words.\n\n[1]: https://example.com\n[2]: shot.png\n[shop]: https://shop.example "A title"\n[1]: https://second.example';
    mounted = await mount(el('See [the docs][1], [Shop] and ![ref][2].\n\nOther', true));
    expect(root().textContent).toContain('See [the docs][1]');
    await mounted.rerender(el(text, true));
    const links = () => [...root().querySelectorAll('a')].map((a) => [a.textContent, a.getAttribute('href')]);
    const all = [['the docs', 'https://example.com'], ['Shop', 'https://shop.example'], ['1', 'https://example.com']];
    expect(links()).toEqual(all);
    await mounted.rerender(el(text, false));
    expect(links()).toEqual(all);
    expect(root().children[0].textContent!.trim()).toBe('See the docs, Shop and ref.');
    expect(root().querySelector('img')).toBeNull();
    expect(root().querySelector('pre')!.textContent!.trim()).toBe('[1]');
    expect(root().textContent).not.toContain('example.com');
  });

  it('colours done code once the message was in view, and copies it', async () => {
    const code = '```ts\nconst a = 1;\n```';
    mounted = await mount(el(`Text\n\n${code}`, true));
    await act(async () => show(false));
    expect(root().querySelector('.code-hl')).toBeNull();
    await act(async () => show(true));
    await act(async () => { await import(/* @vite-ignore */ `${src}codeHighlight`); });
    expect(root().querySelector('.code-hl')).toBeNull(); // still streams
    await mounted.rerender(el(`Text\n\n${code}`, false));
    expect(root().querySelector('.code-hl .tok-keyword')?.textContent).toBe('const');
    click(root().querySelector('.md-code-copy')!);
    expect(clipboardWrite).toHaveBeenCalledWith('const a = 1;');

    // Every word in a colour is an element: a very long block has none.
    const long = `\`\`\`ts\n${'const a = 1;\n'.repeat(3000)}\`\`\``;
    await mounted.rerender(el(`${code}\n\n${long}`, false));
    expect(root().querySelectorAll('.md-code')).toHaveLength(2);
    expect(root().querySelectorAll('.md-code')[0].querySelector('.tok-keyword')).not.toBeNull();
    expect(root().querySelectorAll('.md-code')[1].querySelector('.tok-keyword')).toBeNull();
  });

  it('draws a chart in place of its source once the block is done', async () => {
    const chart = '```chart\ntype: bar\nday,count\nMon,1\nTue,2\n```';
    mounted = await mount(el(chart, true));
    expect(root().querySelector('pre')).not.toBeNull();
    await act(async () => { await import(/* @vite-ignore */ `${src}ui/charts/ChartBlock`); });
    await mounted.rerender(el(`${chart}\n\nMore`, true));
    await vi.waitFor(() => expect(root().querySelector('.chat-markdown__chart svg')).not.toBeNull());
    expect(root().querySelector('pre')).toBeNull();
    expect(root().querySelector('.ui-chart-error')).toBeNull();
  });

  it('asks before an external link and leaves other addresses alone', async () => {
    mounted = await mount(el('[web](https://example.com/a) [mail](mailto:a@b.c) [host](//evil/x) [place](#top) <a href="#chat-found-7">made up</a>'));
    const [web, ...ignored] = root().querySelectorAll('a');
    expect(click(web)).toBe(true);
    expect(click(web, 'auxclick', 1)).toBe(true);
    expect(confirmTerminalLink.mock.calls).toEqual([['https://example.com/a'], ['https://example.com/a']]);
    click(web, 'auxclick', 2);
    expect(ignored).toHaveLength(4);
    for (const link of ignored) expect(click(link)).toBe(true);
    expect(confirmTerminalLink).toHaveBeenCalledTimes(2);
    expect(resolveLink).not.toHaveBeenCalled();
  });

  it('opens a link at once only when its words are its whole address', async () => {
    const hidden = ['https://github.com/evil?token=1', 'http://localhost:9000/delete-all?confirm=1', 'https://readme.md/'];
    mounted = await mount(el(`<https://github.com/a> [github.com](${hidden[0]}) [documentation](${hidden[1]}) [README.md](${hidden[2]})`));
    root().querySelectorAll('a').forEach((link) => click(link));
    expect(openExternal.mock.calls).toEqual([['https://github.com/a']]);
    expect(confirmTerminalLink.mock.calls).toEqual(hidden.map((address) => [address]));
  });

  it('keeps remote images and scripts out', async () => {
    mounted = await mount(el('![shot](https://example.com/x.png)\n\n<img src=x onerror=alert(1)><script>1</script>'));
    expect(root().querySelector('img, script')).toBeNull();
    expect(root().querySelector('a')?.textContent).toBe('shot (example.com)');
  });
});

describe('links to files in an answer', () => {
  const follow = async (text: string, target: object) => {
    resolveLink.mockResolvedValue({ ok: true, target });
    mounted = await mount(el(text));
    await act(async () => { click(root().querySelector('a')!); });
  };

  it('hand the address on as it is written, also a path of Windows', async () => {
    resolveLink.mockResolvedValue({ ok: true, target: { kind: 'inside', path: 'C:\\p\\x' } });
    const text = '[a](C:\\Projekty\\_x\\a_b.ts:12) [**b**](docs\\my report.md) [c](file:///C:/a%20b.txt) [d](src/a%20b.ts:12) [e](main.rs:7) [f](/Users/me/a b.txt) [g](./x/../y.md#top) [h](docs/my report.md) [i](my report.pdf#top)';
    mounted = await mount(el(text));
    const links = [...root().querySelectorAll('a')];
    expect(links[1].innerHTML).toBe('<strong>b</strong>');
    await act(async () => { for (const link of links) click(link); });
    expect(resolveLink.mock.calls).toEqual(['C:\\Projekty\\_x\\a_b.ts:12', 'docs\\my report.md', 'file:///C:/a%20b.txt', 'src/a%20b.ts:12', 'main.rs:7', '/Users/me/a b.txt', './x/../y.md#top', 'docs/my report.md', 'my report.pdf#top'].map((address) => ['t1', address]));
    expect(openLocalFile).toHaveBeenCalledTimes(9);
    expect(openLocalFile).toHaveBeenCalledWith('C:\\p\\x');
  });

  it('leave the title of a link out of its address', async () => {
    resolveLink.mockResolvedValue({ ok: true, target: { kind: 'inside', path: 'C:\\p\\x' } });
    mounted = await mount(el('[a](docs/x.md (Title)) [b](docs/x.md "the \\"new\\" one") [c](docs/my report (1).pdf)'));
    await act(async () => { for (const link of root().querySelectorAll('a')) click(link); });
    expect(resolveLink.mock.calls).toEqual(['docs/x.md', 'docs/x.md', 'docs/my report (1).pdf'].map((address) => ['t1', address]));
  });

  it('are not made of words in brackets', async () => {
    mounted = await mount(el('Take item[i](the first one) or [this](x: a b.c)'));
    expect(root().querySelector('a')).toBeNull();
  });

  it('only show a file outside the project in its folder, after a question', async () => {
    await follow('[a](C:\\other\\a.txt)', { kind: 'outside', path: 'C:\\other\\a.txt' });
    const confirm = () => document.querySelector<HTMLElement>('[data-testid="dialog-confirm"]');
    expect(confirm()!.textContent).toContain('C:\\other\\a.txt');
    await act(async () => { click(document.querySelector('[data-testid="confirm-cancel"]')!); });
    expect(revealPath).not.toHaveBeenCalled();
    await act(async () => { click(root().querySelector('a')!); });
    await act(async () => { click(document.querySelector('[data-testid="confirm-ok"]')!); });
    expect(revealPath).toHaveBeenCalledWith('C:\\other\\a.txt');
    expect([confirm(), openLocalFile.mock.calls]).toEqual([null, []]);
  });

  it('say why there is nothing to open', async () => {
    await follow('[a](\\\\host.invalid\\s\\a.txt)', { kind: 'refused', reason: 'network' });
    expect(toastRows().at(-1).text).toContain('another computer');
    expect(openLocalFile).not.toHaveBeenCalled();
  });
});

describe('pictures in an answer', () => {
  const picture = (id: string, raw: string, more: Partial<ChatMedia> = {}): ChatMedia =>
    ({ id, name: `${id}.png`, mime: 'image/png', size: 1, sha256: '', kind: 'image', origin: 'answer', width: 800, height: 600, src: raw, ...more });
  const span = '![The page](C:\\Projekty\\_x\\my shot.png)';

  it('reads a text like the service does', async () => {
    const { pictureSpans } = await import(/* @vite-ignore */ `${src}agent/markdownMedia`);
    const cases = JSON.parse(readFileSync(join(__dirname, 'fixtures/chat-markdown-media.json'), 'utf8'));
    for (const { name, text, pictures } of cases) expect(pictureSpans(text), name).toEqual(pictures);
  });

  it('are drawn once the message is whole, in their box, and open large', async () => {
    mounted = await mount(el(`Look:\n\n${span}\n\nDone`, true));
    expect(root().querySelector('img')).toBeNull();
    expect(root().querySelector('.chat-md-wait')!.textContent).toBe('The page');
    await mounted.rerender(el(`Look:\n\n${span}\n\nDone`, false, [picture('m1', span)]));
    const image = root().querySelector('img')!;
    expect([image.getAttribute('src'), image.width, image.height]).toEqual(['http://unimux-media.localhost/t1/m1', 480, 360]);
    const button = root().querySelector('button')!;
    expect(button.getAttribute('aria-label')).toBe('The page');
    await act(async () => { click(image); });
    expect(document.querySelector('[data-testid="chat-viewer-title"]')!.textContent).toBe('m1.png');
  });

  it('are those of their own message, also with the same text in two threads', async () => {
    mounted = await mount(el(span, false, [picture('m1', span)]));
    expect(root().querySelector('img')!.getAttribute('src')).toContain('/t1/m1');
    await mounted.unmount();
    mounted = await mount(el(span, false, [picture('m2', span)], 't2'));
    expect(root().querySelector('img')!.getAttribute('src')).toContain('/t2/m2');
  });

  it('that were not kept leave their name, which still leads to the file', async () => {
    resolveLink.mockResolvedValue({ ok: true, target: { kind: 'refused', reason: 'notFound' } });
    mounted = await mount(el('![](out/gone.png) <img src="#chat-found-0">'));
    expect(root().querySelector('img')).toBeNull();
    expect(root().textContent).toContain('gone.png could not be shown here');
    await act(async () => { click(root().querySelector('a')!); });
    expect(resolveLink).toHaveBeenCalledWith('t1', 'out/gone.png');
  });

  it('in a link lead where it leads, and a vector picture is a file', async () => {
    const small = '![s](s.png)';
    mounted = await mount(el(`[${small}](https://example.com) ![plan](plan.svg)`, false, [picture('m1', small), picture('m2', '![plan](plan.svg)', { kind: 'file' })]));
    click(root().querySelector('img')!);
    expect(confirmTerminalLink).toHaveBeenCalledWith('https://example.com/');
    expect(root().querySelector('button')).toBeNull();
    await act(async () => { click([...root().querySelectorAll('a')].at(-1)!); });
    expect(openMedia).toHaveBeenCalledWith('t1', 'm2');
  });

  it('are read at once from a line full of open brackets', async () => {
    const { pictureSpans } = await import(/* @vite-ignore */ `${src}agent/markdownMedia`);
    expect(pictureSpans(`${'['.repeat(5000)} ![a](a.png)`)).toEqual([['![a](a.png)', 'a.png']]);
    expect(pictureSpans(`![${'a'.repeat(5000)}](a.png)`)).toEqual([]);
  });

  it('say so when the copy is gone or cannot be drawn', async () => {
    readMedia.mockResolvedValue({ ok: true, data: new Uint8Array([1]) });
    mounted = await mount(el(span, false, [picture('m1', span)]));
    await act(async () => { root().querySelector('img')!.dispatchEvent(new Event('error')); });
    expect(root().textContent).toContain('The page: This picture could not be shown.');
    await mounted.unmount();
    readMedia.mockResolvedValue({ ok: false, code: 'refused', key: 'Tego pliku już nie ma.' });
    mounted = await mount(el(span, false, [picture('m1', span)]));
    await act(async () => { root().querySelector('img')!.dispatchEvent(new Event('error')); });
    expect(root().textContent).toContain('The page: This file is no longer there.');
  });

  it('do not change how a note or a file is drawn', async () => {
    const { renderMarkdown } = await import(/* @vite-ignore */ `${src}components/MarkdownPreview`);
    expect(renderMarkdown('![a](b.png) [x](C:\\a\\b.txt)')).toBe('<p><em>a</em> <a>x</a></p>\n');
  });

  it('draws a very long message in portions, but one that came on screen whole', async () => {
    const text = Array.from({ length: 2000 }, (_, i) => `Paragraph ${i}`).join('\n\n');
    const paragraphs = () => [...mounted!.container.querySelectorAll('p')].map((p) => p.textContent);
    const more = () => mounted!.container.querySelector<HTMLElement>('[data-testid="chat-more"]');
    mounted = await mount(h(AssistantMarkdown, { text, streaming: false }));
    expect(paragraphs()).toHaveLength(600);
    await act(async () => more()!.click());
    expect(paragraphs()).toHaveLength(1200);
    for (let i = 0; i < 2; i++) await act(async () => more()?.click());
    expect(paragraphs()).toHaveLength(2000);
    expect(more()).toBeNull();
    await mounted.unmount();

    // The chat opens while the message still comes: its end is there, and stays when the message is over.
    mounted = await mount(h(AssistantMarkdown, { text, streaming: true }));
    expect([paragraphs().length, paragraphs().at(-1)]).toEqual([600, 'Paragraph 1999']);
    await act(async () => more()!.click());
    expect(paragraphs()).toHaveLength(1200);
    await mounted.unmount();

    mounted = await mount(h(AssistantMarkdown, { text: 'Paragraph 0', streaming: true }));
    await mounted.rerender(h(AssistantMarkdown, { text, streaming: false }));
    expect(paragraphs()).toHaveLength(2000);
  });
});
