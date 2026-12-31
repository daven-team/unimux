// @vitest-environment jsdom
// The pages of the Dashboard (1.3.0, plan 11): the Markdown agents write, sanitized, with charts drawn and pictures of the
// web kept out, and the tabs that show them.
import { readFileSync } from 'node:fs';
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyDashboard, userChangeToChange, type Dashboard, type Page } from '../src/shared/dashboard';
import { translate } from '../src/shared/i18n';
import { axeViolations, mount, type Mounted } from './helpers/dom';
import { loadInOrder } from './helpers/load';

vi.mock('../src/renderer/src/terminals/TerminalManager', () => ({
  terminals: new Proxy({}, { get: () => () => ({ cols: 80, rows: 24 }) }),
}));
const opened = vi.fn();
vi.mock('../src/renderer/src/terminalLinks', () => ({ confirmTerminalLink: opened }));

const en = (key: string, params?: Record<string, string>): string => translate('en', key as never, params);
const clipboardWrite = vi.fn();
const userChange = vi.fn(async () => ({ ok: true, dashboard: emptyDashboard() }));
const mc: Record<string, unknown> = {
  platform: 'win32',
  chat: { list: async () => [] },
  clipboardWrite,
  // As with the `htmlPages` switch off: no HTML page has an address.
  dashboard: { pageUrl: async () => null, userChange },
  applyStateEdit: () => new Promise(() => undefined),
  loadSnapshot: () => new Promise(() => undefined),
  on: () => () => undefined,
};

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const base = '../src/renderer/src/';
let view: any; let page: any; let markdown: any; let react: any;
beforeAll(async () => {
  vi.stubGlobal('mc', mc);
  document.documentElement.lang = 'en';
  const load = (path: string) => import(/* @vite-ignore */ base + path);
  [view, page, markdown] = await loadInOrder(load, ['dashboard/DashboardView', 'dashboard/pageMarkdown', 'components/MarkdownPreview']);
  react = await import('react');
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
  it('names a blocked picture without a description by its file, in the language of the app', () => {
    const labels = (text: string) => {
      const root = document.createElement('div');
      root.innerHTML = page.renderPageMarkdown(text).html;
      return [...root.querySelectorAll('.dash-image-blocked')].map((el) => el.textContent);
    };
    const link = (alt: string) => en('Obraz: {alt} (kliknij, aby otworzyć w przeglądarce)', { alt });
    expect(labels('![](https://example.com/a.png)')).toEqual([link('a.png')]);
    expect(labels('![](https://example.com/x/module%20map.png?v=2#top) ![](https://example.com/)')).toEqual([link('module map.png'), link('example.com')]);
    expect(labels('![](img/map.png) ![](data:image/png;base64,AAAA)')).toEqual([en('Obraz: {alt}', { alt: 'map.png' }), en('Obraz')]);
    expect(markdown.renderMarkdown('![](https://example.com/a.png)')).toContain('>Image</a>');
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
    expect(find('dashboard-open-folder')).not.toBeNull();
    await press(find('dashboard-tab-p1')!);
    expect(find('dashboard-page-p1')).not.toBeNull();
    expect(find('dashboard-open-folder')).toBeNull();
  });
  it('stays where the user is when another page becomes the main one, and shows the cards when the page is removed', async () => {
    mounted = await mount(body(withPages(pageOf('p1', { main: true }), pageOf('p2'))));
    await mounted.rerender(body(withPages(pageOf('p1'), pageOf('p2', { main: true }))));
    expect(selected()).toEqual(['dashboard-tab-p1']);
    await mounted.rerender(body(withPages(pageOf('p2', { main: true }))));
    expect(selected()).toEqual(['dashboard-tab-cards']);
  });
});

describe('removing a page', () => {
  it('asks first, then the user removes the page of an owner that is gone', async () => {
    const gone = pageOf('p1', { main: true, ownerKind: 'cell', ownerId: 'closed' });
    const { ConfirmHost } = await import(/* @vite-ignore */ `${base}ui/ConfirmDialog`);
    mounted = await mount(h('div', { children: [h(view.DashboardBody, { key: 'body', dashboard: withPages(gone) }), h(ConfirmHost, { key: 'confirm' })] }));
    await press(find('dashboard-page-remove')!);
    expect(document.querySelector('[role="alertdialog"], [role="dialog"]')!.textContent).toContain(en('Usunąć stronę „{title}”?', { title: 'P1' }));
    expect(userChange).not.toHaveBeenCalled();
    await press([...document.querySelectorAll('[role="alertdialog"] button, [role="dialog"] button')].find((b) => b.textContent === en('Usuń stronę'))!);
    expect(userChange.mock.calls).toEqual([[{ kind: 'pageRemove', id: 'p1' }]]);
    expect(userChangeToChange({ kind: 'pageRemove', id: 'p1' })).toEqual({ kind: 'pageRemove', id: 'p1' });
  });
  it('is not offered while the dashboard is read-only', async () => {
    mounted = await mount(body({ ...withPages(pageOf('p1', { main: true })), readOnly: true }));
    expect(find('dashboard-page-p1')).not.toBeNull();
    expect(find('dashboard-page-remove')).toBeNull();
  });
});

describe('PageView', () => {
  it('names the owner and says that an HTML page is not shown', async () => {
    mounted = await mount(h(view.PageView, { page: pageOf('p1', { kind: 'html', content: '<b>raw</b>' }) }));
    const m = mounted.container.innerHTML;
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
  it('gives a chart the look it has on a card, whichever stylesheet loads last', async () => {
    const css = (path: string) => readFileSync(`src/renderer/src/${path}`, 'utf8');
    const sheets = ['components/markdown.css', 'ui/charts/charts.css', 'dashboard/dashboard.css'].map(css);
    const parts = ['.ui-chart-legend', '.ui-chart-legend-item', '.ui-chart-table', '.ui-chart-table thead th', '.ui-chart-table tbody th', '.ui-chart-table td',
      '.ui-chart-table tbody tr:nth-child(even)', '.ui-chart-error code'];
    const props = ['display', 'width', 'margin-top', 'margin-bottom', 'padding-top', 'padding-left', 'border-top-width', 'border-top-style', 'background-color',
      'font-size', 'font-weight', 'text-align', 'color'];
    const looks = (root: Element) => parts.map((part) => {
      const style = getComputedStyle(root.querySelector(part)!);
      return [part, ...props.map((prop) => `${prop}: ${style.getPropertyValue(prop)}`)];
    });
    const { ChartBlock } = await import(/* @vite-ignore */ `${base}ui/charts`);
    const sources = ['type: bar\nday,a,b\nmon,1,2\ntue,3,4', 'type: none'];
    const content = `${sources.map((source) => `\`\`\`chart\n${source}\n\`\`\``).join('\n\n')}\n\n- own item`;
    mounted = await mount(h('div', { children: [
      h('div', { key: 'card', id: 'on-card', children: sources.map((source) => h(ChartBlock, { key: source, source })) }),
      h('div', { key: 'page', id: 'on-page', children: h(view.PageView, { page: pageOf('p1', { content }) }) }),
    ] }));
    for (const toggle of mounted.container.querySelectorAll('.ui-chart-data-toggle')) await press(toggle);
    const style = document.head.appendChild(document.createElement('style'));
    try {
      for (const order of [sheets, [...sheets].reverse()]) {
        style.textContent = order.join('\n');
        expect(looks(document.querySelector('#on-page')!)).toEqual(looks(document.querySelector('#on-card')!));
        // The text of the page keeps the look of a preview.
        expect(getComputedStyle(document.querySelector('#on-page article > ul > li')!).marginTop).not.toBe('0px');
      }
    } finally { style.remove(); }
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
