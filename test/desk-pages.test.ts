// @vitest-environment jsdom
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import views from './fixtures/desk-views.json';
import type { DeskDock, DeskPost, DockWord, IslandView, IslandWord } from '../src/shared/desk';

const root = join(__dirname, '..');
const read = (path: string) => readFileSync(join(root, path), 'utf8');

describe('the pages of the dock and the island', () => {
  let post: (data: unknown) => void;
  let said: unknown[];

  /** Opens a page with its own HTML and the host of WebView2. */
  async function open(page: 'dock' | 'island') {
    vi.resetModules();
    document.body.innerHTML = /<body>([^]*)<\/body>/.exec(read(`src/renderer/desk-${page}.html`))![1].replace(/<script[^]*?<\/script>/, '');
    said = [];
    const heard: ((event: { data: unknown }) => void)[] = [];
    post = (data) => heard.forEach((hear) => hear({ data }));
    vi.stubGlobal('chrome', { webview: { postMessage: (word: unknown) => said.push(word), addEventListener: (_: string, hear: (event: { data: unknown }) => void) => heard.push(hear) } });
    vi.stubGlobal('requestAnimationFrame', (draw: () => void) => draw());
    const entry = `../src/renderer/src/desk/${page}.ts`;
    await import(/* @vite-ignore */ entry);
    return document;
  }
  const box = { x: 0, y: 0, width: 0, height: 0 };
  const dock = (view: unknown): DeskPost<DeskDock> => ({ event: 'desk:dock', view: view as DeskDock, path: 'M0 0H56V200Z', box });
  const island = (view: unknown): DeskPost<IslandView> => ({ event: 'desk:island', view: view as IslandView, path: 'M0 0H120V32Z', box });
  const click = (node: Element | null | undefined) => (node as HTMLElement).click();

  beforeEach(() => vi.unstubAllGlobals());

  it('says it is ready before it is shown anything, and draws the outline Rust cut the window to', async () => {
    const page = await open('dock');
    expect(said).toEqual([{ what: 'ready' }] satisfies DockWord[]);
    post(dock(views.dock.agents));
    expect(page.querySelector('#shape path')?.getAttribute('d')).toBe('M0 0H56V200Z');
  });

  it('shows a face, its name and its state for every seat, and says which one was clicked', async () => {
    const page = await open('dock');
    post(dock(views.dock.agents));
    const seats = [...page.querySelectorAll('.seat')];
    expect(seats.map((seat) => seat.getAttribute('aria-label'))).toEqual(views.dock.agents.seats.map((seat) => seat.label));
    expect(seats.every((seat) => seat.querySelector('.face svg'))).toBe(true);
    expect(seats[2].querySelector('.count')?.textContent).toBe('2');
    said = [];
    click(seats[1]);
    click(page.querySelector('[aria-label="Nowy czat"]'));
    expect(said).toEqual([{ what: 'open', key: '2' }, { what: 'new' }] satisfies DockWord[]);
  });

  it('draws one request with its answers, tells the size it needs and when it is on the screen', async () => {
    const page = await open('island');
    said = [];
    post({ ...island(views.island.ask), box: { ...box, width: 1 } });
    expect(page.querySelector('.text')?.textContent).toBe('npm run build');
    expect(said).toEqual([{ what: 'size', v: 3, width: 0, height: 0 }, { what: 'drawn', v: 3 }] satisfies IslandWord[]);
    said = [];
    click([...page.querySelectorAll('.answer')].find((node) => node.textContent === 'Zezwól'));
    click(page.querySelector('.row'));
    expect(said).toEqual([{ what: 'click', ticket: 't1', n: 1 }, { what: 'open', row: 0 }] satisfies IslandWord[]);
  });

  it('takes no click on a request that is being answered', async () => {
    const page = await open('island');
    post(island(views.island.cut));
    said = [];
    click(page.querySelector('.answer'));
    expect(said).toEqual([]);
  });

  it('never reads the text of an agent as HTML', async () => {
    const page = await open('island');
    const text = '<img src=x onerror=alert(1)>';
    post(island({ ...views.island.ask, title: text, card: { ...views.island.ask.card, text }, rows: [{ row: 0, title: text, line: text }] }));
    expect(page.querySelector('#view img')).toBeNull();
    expect(page.querySelector('.title')?.textContent).toBe(text);
    post(island(views.island.rest));
    expect(page.querySelectorAll('#view img')).toHaveLength(1);
  });

  it('stands still: nothing on the desktop turns, fades or repeats', () => {
    for (const file of readdirSync(join(root, 'src/renderer/src/desk'))) {
      expect(read(`src/renderer/src/desk/${file}`), file).not.toMatch(/@keyframes|animation\s*:|setInterval|\.animate\(/);
    }
  });
});
