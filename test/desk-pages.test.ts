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
    // Without what the page before listens to.
    document.documentElement.replaceWith(document.documentElement.cloneNode(true));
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

  it('has the menu where the card was: under its head, with the button that opened it', async () => {
    const page = await open('island');
    post(island(views.island.menu));
    const card = by(page, 'desk-card')[0];
    expect(card.querySelector('.title')?.textContent).toBe('Codex');
    expect(by(page, 'desk-more')).toHaveLength(1);
    expect(by(page, 'desk-row')).toHaveLength(2);
    // Without a name there is no head to keep.
    post(island({ ...views.island.menu, v: 10, title: '', menu: undefined }));
    expect(by(page, 'desk-more')).toHaveLength(0);
  });

  it('can be hidden from a pill that has no card', async () => {
    const page = await open('island');
    post(island(views.island.touched));
    said = [];
    click(by(page, 'desk-more')[0]);
    click(by(page, 'desk-pill')[0]);
    expect(said).toEqual([{ what: 'menu' }, { what: 'open' }] satisfies IslandWord[]);
  });

  it('says in which language it speaks', async () => {
    const page = await open('island');
    post(island({ ...views.island.rest, lang: 'fr' }));
    expect(page.documentElement.lang).toBe('fr');
  });

  it('tells a pointer that moves from one it appeared under', async () => {
    const clock = vi.spyOn(performance, 'now').mockReturnValue(10_000);
    const page = await open('island');
    const mouse = (type: string, screenX: number) => page.documentElement.dispatchEvent(new MouseEvent(type, { screenX }));
    post(island(views.island.rest));
    said = [];
    mouse('mouseenter', 5);
    mouse('mousemove', 5);
    expect(said).toEqual([{ what: 'hover', on: true }] satisfies IslandWord[]);
    mouse('mousemove', 6);
    mouse('mousemove', 7);
    expect(said.splice(0)).toEqual([{ what: 'hover', on: true }, { what: 'hover', on: true, moved: true }] satisfies IslandWord[]);
    // Another view: it has to move once more.
    post(island(views.island.ask));
    said = [];
    mouse('mousemove', 7);
    expect(said).toEqual([]);
    mouse('mousemove', 8);
    mouse('mouseleave', 9);
    expect(said.splice(0)).toEqual([{ what: 'hover', on: true, moved: true }, { what: 'hover', on: false }] satisfies IslandWord[]);
    // Nothing changed for a while, so it came by itself.
    clock.mockReturnValue(11_000);
    mouse('mouseenter', 5);
    expect(said).toEqual([{ what: 'hover', on: true, moved: true }] satisfies IslandWord[]);
    clock.mockRestore();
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
