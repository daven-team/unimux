// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount, type Mounted } from './helpers/dom';

const confirmTerminalLink = vi.fn();
const openLocalFile = vi.fn();
vi.mock('../src/renderer/src/terminalLinks', () => ({ confirmTerminalLink }));
vi.mock('../src/renderer/src/files', () => ({ openLocalFile, openFile: vi.fn() }));

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const src = '../src/renderer/src/';
let AssistantMarkdown: any; let h: any;
let mounted: Mounted | null = null;
let show: (isIntersecting: boolean) => void = () => {};
const clipboardWrite = vi.fn();
const mc = { platform: 'win32', clipboardWrite };

beforeAll(async () => {
  Object.assign(window, { mc });
  vi.stubGlobal('IntersectionObserver', class {
    constructor(cb: (entries: { isIntersecting: boolean }[]) => void) { show = (isIntersecting) => cb([{ isIntersecting }]); }
    observe() {} disconnect() {}
  });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  ({ AssistantMarkdown } = await import(/* @vite-ignore */ `${src}agent/AssistantMarkdown`));
  h = (await import('react')).createElement;
});
beforeEach(() => { vi.clearAllMocks(); mc.platform = 'win32'; });
afterEach(async () => { await mounted?.unmount(); mounted = null; });

const el = (text: string, streaming = false, cwd = 'C:\\work\\app') => h(AssistantMarkdown, { text, streaming, cwd });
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

  it('asks before an external link and opens only files under the folder of the thread', async () => {
    mounted = await mount(el('[web](https://example.com/a) [file](src/a%20b.ts:12) [dots](./x/../y.md#top) [out](../secret.txt) [enc](x/%2e%2e/%2e%2e/secret) [abs](/etc/passwd) [mail](mailto:a@b.c) [host](//evil/x)'));
    const [web, file, dots, ...ignored] = root().querySelectorAll('a');
    expect(click(web)).toBe(true);
    expect(click(web, 'auxclick', 1)).toBe(true);
    expect(confirmTerminalLink.mock.calls).toEqual([['https://example.com/a'], ['https://example.com/a']]);
    click(web, 'auxclick', 2);
    expect(confirmTerminalLink).toHaveBeenCalledTimes(2);
    click(file);
    click(dots);
    expect(openLocalFile.mock.calls).toEqual([['C:\\work\\app\\src\\a b.ts'], ['C:\\work\\app\\y.md']]);
    expect(ignored).toHaveLength(5);
    for (const link of ignored) expect(click(link)).toBe(true);
    expect(openLocalFile).toHaveBeenCalledTimes(2);
    expect(confirmTerminalLink).toHaveBeenCalledTimes(2);
    mc.platform = 'darwin';
    await mounted.rerender(el('[file](src/a.ts)', false, '/Users/me/app/'));
    click(root().querySelector('a')!);
    expect(openLocalFile).toHaveBeenLastCalledWith('/Users/me/app/src/a.ts');
  });

  it('keeps remote images and scripts out', async () => {
    mounted = await mount(el('![shot](https://example.com/x.png)\n\n<img src=x onerror=alert(1)><script>1</script>'));
    expect(root().querySelector('img, script')).toBeNull();
    expect(root().querySelector('a')?.textContent).toBe('shot');
  });
});
