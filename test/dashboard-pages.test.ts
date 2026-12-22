// @vitest-environment jsdom
// The pages of the Dashboard (1.3.0, plan 11): the Markdown agents write, sanitized, with charts drawn and pictures of the
// web kept out, and the tabs that show them.
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyDashboard, type Dashboard, type Page } from '../src/shared/dashboard';
import { translate } from '../src/shared/i18n';
import { axeViolations, mount, type Mounted } from './helpers/dom';

vi.mock('../src/renderer/src/terminals/TerminalManager', () => ({
  terminals: new Proxy({}, { get: () => () => ({ cols: 80, rows: 24 }) }),
}));
const opened = vi.fn();
vi.mock('../src/renderer/src/terminalLinks', () => ({ confirmTerminalLink: opened }));

const en = (key: string, params?: Record<string, string>): string => translate('en', key as never, params);
const clipboardWrite = vi.fn();
const mc: Record<string, unknown> = {
  platform: 'win32',
  chat: { list: async () => [] },
  clipboardWrite,
  applyStateEdit: () => new Promise(() => undefined),
  loadSnapshot: () => new Promise(() => undefined),
  on: () => () => undefined,
};

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const base = '../src/renderer/src/';
let view: any; let page: any; let markdown: any; let react: any; let server: any;
beforeAll(async () => {
  vi.stubGlobal('mc', mc);
  document.documentElement.lang = 'en';
  const load = (path: string) => import(/* @vite-ignore */ base + path);
  [view, page, markdown] = await Promise.all([load('dashboard/DashboardView'), load('dashboard/pageMarkdown'), load('components/MarkdownPreview')]);
  react = await import('react');
  server = await import('react-dom/server');
}, 60000);

const h = (type: unknown, props: object) => react.createElement(type, props);
const chart = (value: number) => `\`\`\`chart\ntype: bar\nday,n\nmon,${value}\n\`\`\``;
const pageOf = (id: string, more: Partial<Page> = {}): Page => ({
  id, ownerKind: 'agent', ownerId: 'builtin:claude', title: id.toUpperCase(), kind: 'markdown', content: `# Text of ${id}`, rev: 1, updatedAt: 1, ...more,
});
const withPages = (...pages: Page[]): Dashboard => ({ ...emptyDashboard(), revision: 1, pages });
const body = (dashboard: Dashboard) => h(view.DashboardBody, { dashboard });
const find = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const tabs = () => [...document.querySelectorAll<HTMLElement>('[role="tab"]')];
const selected = () => tabs().filter((tab) => tab.getAttribute('aria-selected') === 'true').map((tab) => tab.dataset.testid);
/** Clicks like a mouse button would; answers whether the window was kept from following the link. */
const press = async (el: Element, button = 0): Promise<boolean> => {
  const event = new MouseEvent(button ? 'auxclick' : 'click', { bubbles: true, cancelable: true, button });
  await act(async () => { el.dispatchEvent(event); });
  return event.defaultPrevented;
};

let mounted: Mounted | null = null;
beforeEach(() => { opened.mockReset(); clipboardWrite.mockReset(); });
afterEach(async () => { await mounted?.unmount(); mounted = null; });

describe('renderPageMarkdown', () => {
  it('strips scripts and javascript: links, marks remote images and extracts chart blocks', () => {
    const { html, charts } = page.renderPageMarkdown('# T\n<script>alert(1)</script>\n[x](javascript:alert(1))\n![logo](https://example.com/a.png)\n```chart\ntype: bar\nday,n\nmon,3\n```');
    expect(html).not.toContain('<script');
    expect(html).not.toContain('javascript:');
    expect(html).toContain('dash-image-blocked');
    expect(html).not.toContain('<img');
    expect(html).toContain('data-chart="0"');
    expect(charts).toEqual(['type: bar\nday,n\nmon,3\n']);
  });
  it('numbers the charts in order and leaves other code blocks with their copy button', () => {
    const { html, charts } = page.renderPageMarkdown(`${chart(1)}\n\n\`\`\`ts\nlet a;\n\`\`\`\n\n${chart(2)}`);
    expect(charts).toEqual(['type: bar\nday,n\nmon,1\n', 'type: bar\nday,n\nmon,2\n']);
    const root = document.createElement('div');
    root.innerHTML = html;
    expect([...root.children].map((el) => el.className)).toEqual(['dash-chart-slot', 'md-code', 'dash-chart-slot']);
    expect(root.querySelectorAll('.md-code-copy')).toHaveLength(1);
  });
  it('says what a blocked picture is, and offers to open only one with an address', () => {
    const root = document.createElement('div');
    root.innerHTML = page.renderPageMarkdown('![Module map](https://example.com/a.png)\n\nsee ![local](map.png)').html;
    const [remote, local] = root.querySelectorAll('.dash-image-blocked');
    expect(remote.getAttribute('href')).toBe('https://example.com/a.png');
    expect(remote.textContent).toBe(en('Obraz: {alt} (kliknij, aby otworzyć w przeglądarce)', { alt: 'Module map' }));
    expect(local.tagName).toBe('EM');
    expect(local.textContent).toBe(en('Obraz: {alt}', { alt: 'local' }));
  });
  it('keeps what the page wrote from passing for a chart slot or a blocked picture', () => {
    const { html, charts } = page.renderPageMarkdown('<div class="dash-chart-slot" data-chart="0">a</div><p class="dash-image-blocked" data-blocked-image="1">b</p>');
    expect(charts).toEqual([]);
    expect(html).not.toMatch(/dash-|data-/);
  });
  it('leaves the pictures of every other preview unmarked', () => {
    expect(markdown.renderMarkdown('![logo](https://example.com/a.png)')).toBe('<p><a href="https://example.com/a.png">logo</a></p>\n');
  });
});

describe('page tabs', () => {
  it('lists page tabs after Karty with the main page selected first', async () => {
    mounted = await mount(body(withPages(pageOf('p1'), pageOf('p2', { main: true }))));
    expect(tabs().map((tab) => tab.textContent)).toEqual([en('Karty'), 'P1', 'P2']);
    expect(selected()).toEqual(['dashboard-tab-p2']);
    expect(find('dashboard-page-p2')!.textContent).toContain('Text of p2');
    expect(find('dashboard-page-p1')).toBeNull();
    expect(await axeViolations(mounted.container)).toEqual([]);
  });
  it('opens the cards without a main page, and switches', async () => {
    mounted = await mount(body(withPages(pageOf('p1'))));
    expect(selected()).toEqual(['dashboard-tab-cards']);
    expect(find('dashboard-example-1')).not.toBeNull();
    await press(find('dashboard-tab-p1')!);
    expect(find('dashboard-page-p1')).not.toBeNull();
    expect(find('dashboard-example-1')).toBeNull();
  });
  it('stays where the user is when another page becomes the main one, and shows the cards when the page is removed', async () => {
    mounted = await mount(body(withPages(pageOf('p1', { main: true }), pageOf('p2'))));
    await mounted.rerender(body(withPages(pageOf('p1'), pageOf('p2', { main: true }))));
    expect(selected()).toEqual(['dashboard-tab-p1']);
    await mounted.rerender(body(withPages(pageOf('p2', { main: true }))));
    expect(selected()).toEqual(['dashboard-tab-cards']);
  });
});

describe('PageView', () => {
  it('names the owner and says that an HTML page is not shown', async () => {
    const m: string = server.renderToStaticMarkup(h(view.PageView, { page: pageOf('p1', { kind: 'html', content: '<b>raw</b>' }) }));
    expect(m).toContain('data-testid="dashboard-page-p1"');
    expect(m).toContain(en('Strona od {owner}', { owner: 'Claude Code' }));
    expect(m).toContain(en('Ta wersja unimux nie pokazuje stron HTML.'));
    expect(m).not.toContain('raw');
  });
  it('draws the charts and follows a new revision', async () => {
    mounted = await mount(h(view.PageView, { page: pageOf('p1', { content: chart(3) }) }));
    expect(mounted.container.querySelectorAll('.dash-chart-slot .ui-chart')).toHaveLength(1);
    const next = `# Two\n\n${chart(4)}\n\n${chart(5)}\n\n\`\`\`chart\ntype: none\n\`\`\``;
    await mounted.rerender(h(view.PageView, { page: pageOf('p1', { content: next, rev: 2 }) }));
    expect(mounted.container.querySelectorAll('.dash-chart-slot .ui-chart')).toHaveLength(2);
    expect(mounted.container.querySelectorAll('.dash-chart-slot .ui-chart-error')).toHaveLength(1);
    await mounted.rerender(h(view.PageView, { page: pageOf('p1', { content: 'no charts', rev: 3 }) }));
    expect(mounted.container.querySelector('.dash-chart-slot, .ui-chart')).toBeNull();
  });
  it('asks before links and pictures open, scrolls to anchors and follows nothing else', async () => {
    const content = '# Far away\n\n[docs](https://example.com/a) ![logo](https://example.com/a.png) [jump](#far-away) [file](notes.md) [mail](mailto:a@b.c)';
    mounted = await mount(h(view.PageView, { page: pageOf('p1', { content }) }));
    const [docs, logo, jump, file, mail] = mounted.container.querySelectorAll('a');
    const scrolled = vi.fn();
    mounted.container.querySelector('h1[id]')!.scrollIntoView = scrolled;
    expect(await press(docs)).toBe(true);
    expect(await press(logo, 1)).toBe(true);
    expect(opened.mock.calls).toEqual([['https://example.com/a'], ['https://example.com/a.png']]);
    expect(await press(jump)).toBe(true);
    expect(scrolled).toHaveBeenCalledTimes(1);
    expect(await press(file)).toBe(true);
    expect(await press(mail)).toBe(true);
    expect(opened).toHaveBeenCalledTimes(2);
  });
  it('copies a code block', async () => {
    mounted = await mount(h(view.PageView, { page: pageOf('p1', { content: '```sh\nnpm test\n```' }) }));
    await press(mounted.container.querySelector('.md-code-copy')!);
    expect(clipboardWrite).toHaveBeenCalledWith('npm test');
  });
});
