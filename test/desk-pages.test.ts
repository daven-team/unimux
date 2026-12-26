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
    Element.prototype.setPointerCapture = () => undefined;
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

  const at = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
  const pointer = (type: string, node: Element, x: number, y: number, button = 0) =>
    node.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button }));

  it('shows the mark of the provider beside the face of a built-in agent, and the line after those that are pinned', async () => {
    const page = await open('dock');
    post(dock(views.dock.agents));
    expect([...page.querySelectorAll('.seat')].map((seat) => seat.querySelector('.provider')?.getAttribute('src'))).toEqual(['./provider-claude.svg', './provider-codex.svg', undefined]);
    expect([...page.querySelector('#view')!.children].map((node) => node.className)).toEqual(['grip', 'seat', 'line', 'seat', 'seat', 'tool terminals', 'tool new', 'tool menu']);
    // A provider without a picture of ours has none.
    page.querySelector('.provider')!.dispatchEvent(new Event('error'));
    expect(page.querySelector('.seat .provider')?.getAttribute('src')).toBe('./provider-codex.svg');
  });

  it('keeps the element of a face through every view, so its tooltip and its click stay', async () => {
    await open('dock');
    const { agents } = views.dock;
    post(dock(agents));
    const before = [...document.querySelectorAll('.seat')];
    post(dock({ ...agents, seats: [agents.seats[2], { ...agents.seats[0], state: 'done', count: 4, label: 'Gotowe' }] }));
    const after = [...document.querySelectorAll<HTMLElement>('.seat')];
    expect([after[0] === before[2], after[1] === before[0], after[1].title]).toEqual([true, true, 'Gotowe']);
    expect(after[1].querySelector('.count')?.textContent).toBe('4');
  });

  it('asks for a menu with the right button on a face or beside it, and with the three points', async () => {
    const page = await open('dock');
    post(dock({ ...views.dock.agents, more: 3, labels: { ...views.dock.agents.labels, more: 'Anna, Ola, Piotr' } }));
    said = [];
    pointer('contextmenu', page.querySelectorAll('.seat')[1], 0, 0, 2);
    pointer('contextmenu', at('desk-new')!, 0, 0, 2);
    click(at('desk-menu'));
    click(at('desk-more'));
    click(at('desk-terminals'));
    expect([said, at('desk-more')!.title, at('desk-more')!.textContent]).toEqual([
      [{ what: 'menu', key: '2' }, { what: 'menu' }, { what: 'menu' }, { what: 'more' }, { what: 'terminals' }] satisfies DockWord[], 'Anna, Ola, Piotr', '+3',
    ]);
  });

  const three = { ...views.dock.agents, seats: views.dock.agents.seats.map((seat) => ({ ...seat, pinned: true })) };
  const order = () => [...document.querySelectorAll<HTMLElement>('.seat')].map((seat) => seat.dataset.key);

  it('takes a pinned face to another place, and that is no click', async () => {
    const page = await open('dock');
    post(dock(three));
    said = [];
    const first = page.querySelector('.seat')!;
    pointer('pointerdown', first, 20, 20);
    pointer('pointermove', first, 20, 22);
    expect(document.body.className).not.toContain('is-pulled');
    pointer('pointermove', first, 20, 110);
    expect([...page.querySelectorAll<HTMLElement>('.seat')].map((seat) => seat.style.transform)).toEqual(['translateY(90px)', 'translateY(-48px)', 'translateY(-48px)']);
    // Nothing changes in the hand of the user.
    post(dock({ ...three, seats: three.seats.slice(0, 1) }));
    expect(order()).toHaveLength(3);
    pointer('pointerup', first, 20, 110);
    click(first);
    expect([order(), said]).toEqual([['2', '3', '1'], [{ what: 'move', key: '1', to: 2 }] satisfies DockWord[]]);
    expect([...page.querySelectorAll<HTMLElement>('.seat')].every((seat) => seat.style.transform === '')).toBe(true);
    pointer('pointerdown', first, 20, 20);
    pointer('pointerup', first, 20, 20);
    click(first);
    expect(said.at(-1)).toEqual({ what: 'open', key: '1' });
  });

  it('is pulled by its free part, and a visitor has no place to change', async () => {
    const page = await open('dock');
    post(dock(views.dock.agents));
    said = [];
    const visitor = page.querySelectorAll('.seat')[1];
    pointer('pointerdown', visitor, 20, 60);
    pointer('pointermove', visitor, 20, 160);
    pointer('pointerup', visitor, 20, 160);
    expect(said).toEqual([]);
    const view = page.querySelector('#view')!;
    pointer('pointerdown', view, 20, 5);
    pointer('pointermove', view, 20, 15);
    pointer('pointermove', view, 20, 25);
    pointer('pointerup', view, 20, 25);
    expect(said).toEqual([{ what: 'drag' }] satisfies DockWord[]);
  });

  it('goes behind the edge, looks out with one face and comes back', async () => {
    const page = await open('dock');
    const panel = page.querySelector<HTMLElement>('#panel')!;
    const mode = () => document.body.dataset.mode;
    post(dock(views.dock.agents));
    expect([mode(), panel.style.transform]).toEqual(['out', '']);
    post(dock({ ...views.dock.agents, tucked: true, leaving: true }));
    expect([mode(), panel.style.transform]).toEqual(['leaving', 'translateX(56px)']);
    post(dock({ ...views.dock.agents, tucked: true }));
    expect([mode(), panel.style.transform]).toEqual(['handle', '']);
    post(dock(views.dock.peek));
    expect([mode(), panel.style.transform]).toEqual(['peek', '']);
    expect([...page.querySelectorAll<HTMLElement>('[data-peeking]')].map((node) => node.title)).toEqual(['Recenzent czeka na Ciebie, +1']);
    said = [];
    click(page.querySelector('[data-peeking]'));
    expect(said).toEqual([{ what: 'open', key: '2' }] satisfies DockWord[]);
    post(dock(views.dock.peekTerminals));
    expect([mode(), ...[...page.querySelectorAll<HTMLElement>('[data-peeking]')].map((node) => node.dataset.testid)]).toEqual(['peek', 'desk-terminals']);
    // At the left edge it goes to the left, and to a face only so far that the face looks out.
    post(dock({ ...views.dock.peek, edge: 'left', leaving: true }));
    expect(panel.style.transform).toBe('translateX(-24px)');
    post(dock(views.dock.agents));
    expect([mode(), panel.style.transform, page.querySelector('[data-peeking]')]).toEqual(['out', '', null]);
  });

  it('says the first time that it is there, and once where to find it after it was hidden', async () => {
    const page = await open('dock');
    const note = page.querySelector<HTMLElement>('#note')!;
    post(dock(views.dock.first));
    expect([note.hidden, note.querySelector('p')!.textContent]).toEqual([false, 'Twoi agenci są też tutaj']);
    said = [];
    click(at('desk-hide'));
    expect(said).toEqual([{ what: 'hide' }] satisfies DockWord[]);
    post(dock(views.dock.hidden));
    expect([page.querySelector<HTMLElement>('#view')!.hidden, note.textContent, at('desk-hide')]).toEqual([true, 'Dok jest ukryty. Pokażesz go w menu Widok.', null]);
    post(dock(views.dock.agents));
    expect([page.querySelector<HTMLElement>('#view')!.hidden, note.hidden]).toEqual([false, true]);
  });

  it('has the sizes Rust cuts the window by', () => {
    const rust = read('src-tauri/crates/unimux-app/src/desk/life.rs');
    const size = (name: string) => Number(new RegExp(`const ${name}: f64 = ([\\d.]+);`).exec(rust)?.[1]);
    const css = read('src/renderer/src/desk/dock.css');
    const script = read('src/renderer/src/desk/dock.ts');
    const inScript = (name: string) => Number(new RegExp(`const ${name} = (\\d+);`).exec(script)?.[1]);
    expect(inScript('SEAT_PX')).toBe(size('SEAT'));
    expect(inScript('WIDTH_PX')).toBe(size('DOCK_WIDTH'));
    expect(inScript('WIDTH_PX') - inScript('PEEK_AWAY_PX')).toBe(size('PEEK'));
    expect(css).toContain(`height: 100%; padding: ${size('DOCK_EAR') + size('DOCK_PAD')}px 0;`);
    expect(css).toContain(`.line { height: ${size('LINE')}px; }`);
    const [, width, height] = /const NOTE: \(f64, f64\) = \(([\d.]+), ([\d.]+)\);/.exec(rust)!;
    expect(css).toContain(`width: ${Number(width)}px; height: ${Number(height)}px;`);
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
