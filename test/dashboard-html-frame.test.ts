// @vitest-environment jsdom
// The frame of an HTML page (1.3.0, plan 11): static until the user runs the page, never the app's origin, and no way back.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Page } from '../src/shared/dashboard';
import { translate } from '../src/shared/i18n';
import { mount, type Mounted } from './helpers/dom';

const en = (key: string): string => translate('en', key as never);
const pageUrl = vi.fn();
const base = '../src/renderer/src/';
let frame: any; let react: any; let server: any;
beforeAll(async () => {
  vi.stubGlobal('mc', { platform: 'win32', dashboard: { pageUrl }, on: () => () => undefined });
  document.documentElement.lang = 'en';
  // A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
  frame = await import(/* @vite-ignore */ `${base}dashboard/HtmlPageFrame`);
  react = await import('react');
  server = await import('react-dom/server');
}, 60000);

const html = (node: any): string => server.renderToStaticMarkup(node);
const pageOf = (rev: number): Page => ({ id: 'p', ownerKind: 'agent', ownerId: 'a', title: 'Report', kind: 'html', content: '<b>raw</b>', rev, updatedAt: 1 });
const view = (rev = 1) => react.createElement(frame.HtmlPageFrame, { page: pageOf(rev) });
const find = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const iframe = () => document.querySelector('iframe');
const click = (id: string) => act(async () => { find(id)!.click(); });

let mounted: Mounted | null = null;
beforeEach(() => {
  pageUrl.mockReset();
  let nonce = 0;
  pageUrl.mockImplementation(async (id: string, run: boolean) => `http://unimux-page.localhost/${id}/1/${run ? `run-${++nonce}` : 'static'}`);
});
afterEach(async () => { await mounted?.unmount(); mounted = null; });

describe('the frame of an HTML page', () => {
  it('never grants allow-same-origin', () => {
    expect(frame.pageFrameSandbox(false)).toBe('');
    expect(frame.pageFrameSandbox(true)).toBe('allow-scripts');
    const m = html(react.createElement(frame.HtmlPageFrameView, { url: 'http://unimux-page.localhost/p/1/static', run: false, onRun: () => undefined, onStop: () => undefined }));
    expect(m).toContain('sandbox=""');
    expect(m).toContain('referrerPolicy="no-referrer"');
    expect(m).not.toContain('allow-same-origin');
    expect(m).toContain(en('Uruchom stronę'));
  });

  it('has no message listener anywhere in the dashboard code', () => {
    for (const f of readdirSync('src/renderer/src/dashboard')) {
      expect(readFileSync(join('src/renderer/src/dashboard', f), 'utf8'), f).not.toMatch(/addEventListener\(\s*['"]message['"]|onmessage/i);
    }
  });

  it('is static until the user runs it, and static again after Stop', async () => {
    mounted = await mount(view());
    expect(pageUrl.mock.calls).toEqual([['p', false]]);
    const first = iframe()!;
    expect([first.getAttribute('sandbox'), first.src]).toEqual(['', 'http://unimux-page.localhost/p/1/static']);
    expect(document.body.textContent).toContain(en('Ta strona jest statyczna. Skrypty są wyłączone.'));
    expect(first.title).toBe('Report');

    await click('dashboard-page-run');
    const running = iframe()!;
    // The sandbox of a loaded document cannot change: another frame, not another attribute.
    expect(running).not.toBe(first);
    expect([running.getAttribute('sandbox'), running.src]).toEqual(['allow-scripts', 'http://unimux-page.localhost/p/1/run-1']);
    expect(document.body.textContent).toContain(en('Strona działa w piaskownicy bez dostępu do unimux.'));

    await click('dashboard-page-stop');
    expect([iframe()!.getAttribute('sandbox'), iframe()!.src]).toEqual(['', 'http://unimux-page.localhost/p/1/static']);
  });

  it('takes a running page away at once, before the static address is known', async () => {
    mounted = await mount(view());
    await click('dashboard-page-run');
    pageUrl.mockImplementation(() => new Promise(() => undefined));
    await click('dashboard-page-stop');
    expect(iframe()).toBeNull();
  });

  it('resets to static with a new revision', async () => {
    mounted = await mount(view(1));
    await click('dashboard-page-run');
    await mounted.rerender(view(2));
    expect(iframe()!.getAttribute('sandbox')).toBe('');
    expect(find('dashboard-page-run')).not.toBeNull();
  });

  it('sends the theme to a running page only', async () => {
    document.documentElement.style.setProperty('--accent', '#123456');
    mounted = await mount(view());
    const load = async () => {
      const post = vi.spyOn(iframe()!.contentWindow!, 'postMessage');
      await act(async () => { iframe()!.dispatchEvent(new Event('load')); });
      return post.mock.calls as unknown[][];
    };
    expect(await load()).toEqual([]);
    await click('dashboard-page-run');
    const [[message, origin], ...more] = await load();
    expect(more).toEqual([]);
    expect(origin).toBe('*');
    expect(Object.keys(message as object).sort()).toEqual(['type', 'vars']);
    const { type, vars } = message as { type: string; vars: Record<string, string> };
    expect(type).toBe('unimux-theme');
    expect(vars['--accent']).toBe('#123456');
    expect(Object.keys(vars)).toHaveLength(23);
  });

  it('tells a running page of another theme, and a static one nothing', async () => {
    let isLight = false;
    const listeners = new Set<() => void>();
    vi.stubGlobal('matchMedia', () => ({ get matches() { return isLight; }, addEventListener: (_: string, l: () => void) => listeners.add(l), removeEventListener: (_: string, l: () => void) => listeners.delete(l) }));
    const turn = (light: boolean) => {
      const post = vi.spyOn(iframe()!.contentWindow!, 'postMessage');
      isLight = light;
      document.documentElement.style.setProperty('--accent', light ? '#abcdef' : '#123456');
      for (const l of [...listeners]) l();
      return post.mock.calls.map(([message]) => (message as { vars: Record<string, string> }).vars);
    };
    mounted = await mount(view());
    expect(turn(true)).toEqual([]);
    await click('dashboard-page-run');
    expect(turn(false).map((vars) => [vars['color-scheme'], vars['--accent']])).toEqual([['dark', '#123456']]);
    await click('dashboard-page-stop');
    expect(turn(true)).toEqual([]);
  });

  it('says so when HTML pages are off, and offers another try after an error', async () => {
    pageUrl.mockResolvedValueOnce(null);
    mounted = await mount(view(1));
    expect(iframe()).toBeNull();
    expect(document.body.textContent).toBe(en('Ta wersja unimux nie pokazuje stron HTML.'));
    pageUrl.mockRejectedValueOnce(new Error('closing'));
    await mounted.rerender(view(2));
    expect(document.body.textContent).toContain(en('Nie udało się wczytać tego widoku.'));
    await click('dashboard-page-retry');
    expect(iframe()).not.toBeNull();
  });
});
