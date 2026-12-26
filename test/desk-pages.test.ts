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

  const wide = { x: 20, y: 8, width: 400, height: 230 };
  const by = (page: Document, id: string) => [...page.querySelectorAll(`[data-testid="${id}"]`)];
  const answers = (page: Document, kind: string) => by(page, 'desk-answer').filter((node) => (node as HTMLElement).dataset.kind === kind);

  it('draws one request with its answers, tells the size it needs and when it is on the screen', async () => {
    const page = await open('island');
    said = [];
    post({ ...island(views.island.ask), box: wide });
    expect(page.querySelector('.text')?.textContent).toBe('npm run build');
    expect([...page.querySelectorAll('.lead, .note')].map((node) => node.textContent)).toEqual(['Chce uruchomić polecenie', 'Buduje sklep']);
    expect(said).toEqual([{ what: 'size', v: 3, width: 0, height: 0 }, { what: 'drawn', v: 3 }] satisfies IslandWord[]);
    said = [];
    click(answers(page, 'allow')[0]);
    click(page.querySelector('.more'));
    expect(said).toEqual([{ what: 'click', ticket: 't1', n: 2 }, { what: 'menu' }] satisfies IslandWord[]);
  });

  it('does not say that a card is on the screen while a part of it is cut off', async () => {
    await open('island');
    const size = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({ width: 400, height: 260 } as DOMRect);
    said = [];
    post({ ...island(views.island.ask), box: wide });
    expect(said).toEqual([{ what: 'size', v: 3, width: 400, height: 260 }] satisfies IslandWord[]);
    said = [];
    post({ ...island(views.island.ask), box: { ...wide, height: 260 } });
    expect(said).toEqual([{ what: 'drawn', v: 3 }] satisfies IslandWord[]);
    size.mockRestore();
  });

  it('keeps what lies under the pointer when only the outline changes', async () => {
    const page = await open('island');
    post(island(views.island.ask));
    const before = by(page, 'desk-card')[0];
    post({ ...island(views.island.ask), box: wide });
    expect(by(page, 'desk-card')[0]).toBe(before);
    post(island(views.island.question));
    expect(by(page, 'desk-card')[0]).not.toBe(before);
  });

  it('has the choices of a question as rows with what they mean', async () => {
    const page = await open('island');
    post(island(views.island.question));
    expect(answers(page, 'choice').map((node) => node.getAttribute('aria-label'))).toEqual(['CSV: Jeden plik, otworzy go każdy arkusz', 'XLSX']);
    said = [];
    click(answers(page, 'choice')[1]);
    expect(said).toEqual([{ what: 'click', ticket: 't3', n: 1 }] satisfies IslandWord[]);
  });

  it('takes no answer to a request that is settled, and still opens it', async () => {
    const page = await open('island');
    const { card } = views.island.ask;
    post(island({ ...views.island.ask, card: { ...card, state: 'done', says: 'Już odpowiedziano' } }));
    said = [];
    answers(page, 'allow').concat(answers(page, 'deny')).forEach(click);
    expect(said).toEqual([]);
    expect(page.querySelector('.says')?.textContent).toBe('Już odpowiedziano');
    click(answers(page, 'show')[0]);
    expect(said).toEqual([{ what: 'click', ticket: 't1', n: 1 }] satisfies IslandWord[]);
  });

  it('says the news in one line: who, what and how many', async () => {
    const page = await open('island');
    post(island(views.island.asks));
    const pill = by(page, 'desk-pill')[0];
    expect(pill.getAttribute('aria-label')).toBe('Codex, Czeka na zgodę, 1 z 2');
    expect(pill.querySelector('.mark')).not.toBeNull();
    post(island(views.island.ready));
    expect(page.querySelector('.count')?.textContent).toBe('1');
    post(island(views.island.working));
    expect(by(page, 'desk-pill')[0].getAttribute('aria-label')).toBe('Pracuje');
    expect(by(page, 'desk-pill')[0].textContent).toBe('+2');
  });

  it('opens the agent whose row is clicked', async () => {
    const page = await open('island');
    post(island(views.island.agents));
    said = [];
    click(by(page, 'desk-row')[1]);
    expect(said).toEqual([{ what: 'open', row: 1 }] satisfies IslandWord[]);
    expect(page.querySelector('.rest')?.textContent).toBe('i jeszcze 3');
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
