// @vitest-environment jsdom
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import views from './fixtures/desk-views.json';
import { faceBody } from '../src/shared/agentFaces';
import { FACE_EYES } from '../src/shared/faceEyes.gen';
import type { DeskDock, DeskPost, DockWord, IslandView, IslandWord } from '../src/shared/desk';

const root = join(__dirname, '..');
const read = (path: string) => readFileSync(join(root, path), 'utf8');

describe('the pages of the dock and the island', () => {
  let post: (data: unknown) => void;
  let said: unknown[];
  let decoding: ((isBroken?: boolean) => void)[];

  /** Opens a page with its own HTML and the host of WebView2. */
  async function open(page: 'dock' | 'island') {
    vi.resetModules();
    // Without what the page before listens to.
    document.documentElement.replaceWith(document.documentElement.cloneNode(true));
    document.querySelectorAll('.sizes').forEach((one) => one.remove());
    document.body.innerHTML = /<body>([^]*)<\/body>/.exec(read(`src/renderer/desk-${page}.html`))![1].replace(/<script[^]*?<\/script>/, '');
    said = [];
    const heard: ((event: { data: unknown }) => void)[] = [];
    post = (data) => heard.forEach((hear) => hear({ data }));
    vi.stubGlobal('chrome', { webview: { postMessage: (word: unknown) => said.push(word), addEventListener: (_: string, hear: (event: { data: unknown }) => void) => heard.push(hear) } });
    vi.stubGlobal('requestAnimationFrame', (draw: () => void) => draw());
    Element.prototype.setPointerCapture = () => undefined;
    // jsdom draws no pictures. Every one that is asked for waits here until a test says it is there.
    decoding = [];
    HTMLImageElement.prototype.decode = function decode() { return new Promise((done, failed) => decoding.push((isBroken) => (isBroken ? failed(new Error('broken')) : done()))); };
    const entry = `../src/renderer/src/desk/${page}.ts`;
    await import(/* @vite-ignore */ entry);
    return document;
  }
  const box = { x: 0, y: 0, width: 0, height: 0 };
  const dock = (view: unknown): DeskPost<DeskDock> => ({ event: 'desk:dock', view: view as DeskDock, path: 'M0 0H56V200Z', box });
  const island = (view: unknown): DeskPost<IslandView> => ({ event: 'desk:island', view: view as IslandView, path: 'M0 0H120V32Z', box });
  const outline = () => document.querySelector('#shape path')!;
  const isGrowing = () => document.body.classList.contains('is-growing');
  const click = (node: Element | null | undefined) => (node as HTMLElement).click();
  /** jsdom lays nothing out: the sizes that what matches a selector would have. */
  const sized = (sizes: Record<string, [number, number]>) => {
    const style = document.createElement('style');
    style.className = 'sizes';
    style.textContent = Object.entries(sizes).map(([of, [width, height]]) => `${of} { width: ${width}px; height: ${height}px; }`).join('\n');
    document.head.append(style);
  };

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
    expect(seats.map((seat) => seat.querySelector('.face img')?.getAttribute('src'))).toEqual(views.dock.agents.seats.map((seat) => `./${faceBody(seat as DeskDock['seats'][number])}`));
    expect(seats[2].querySelector('.count')?.textContent).toBe('2');
    said = [];
    click(seats[1]);
    click(page.querySelector('[aria-label="Nowy czat"]'));
    expect(said).toEqual([{ what: 'open', key: '2' }, { what: 'new' }] satisfies DockWord[]);
  });

  const wide = { x: 20, y: 8, width: 400, height: 230 };
  const by = (page: Document, id: string) => [...page.querySelectorAll(`[data-testid="${id}"]`)];
  const answers = (page: Document, kind: string) => by(page, 'desk-answer').filter((node) => (node as HTMLElement).dataset.kind === kind);

  const at = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
  const pointer = (type: string, node: Element, x: number, y: number, button = 0) =>
    node.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button }));

  it('shows the mark of the provider beside the face of a built-in agent, and the line after those that are pinned', async () => {
    const page = await open('dock');
    post(dock(views.dock.agents));
    expect([...page.querySelectorAll('.seat')].map((seat) => seat.querySelector('.provider > img')?.getAttribute('src'))).toEqual(['./provider-claude.svg', './provider-codex.svg', undefined]);
    expect([...page.querySelector('#view')!.children].map((node) => node.className)).toEqual(['grip', 'seat', 'line', 'seat', 'seat', 'tool terminals', 'tool new', 'tool menu']);
    // A provider without a picture of ours has none.
    page.querySelector('.provider > img')!.dispatchEvent(new Event('error'));
    expect(page.querySelectorAll('.provider')).toHaveLength(1);
    expect(page.querySelector('.seat .provider > img')?.getAttribute('src')).toBe('./provider-codex.svg');
    // In the light theme the same mark in its other colour.
    const light = page.querySelector('.seat .provider > source')!;
    expect([light.getAttribute('media'), light.getAttribute('srcset')]).toEqual(['(prefers-color-scheme: light)', './provider-codex-light.svg']);
  });

  it('keeps the element of a face through every view, so its name and its click stay', async () => {
    await open('dock');
    const { agents } = views.dock;
    post(dock(agents));
    const before = [...document.querySelectorAll('.seat')];
    post(dock({ ...agents, seats: [agents.seats[2], { ...agents.seats[0], state: 'done', count: 4, label: 'Gotowe' }] }));
    const after = [...document.querySelectorAll<HTMLElement>('.seat')];
    expect([after[0] === before[2], after[1] === before[0], after[1].getAttribute('aria-label')]).toEqual([true, true, 'Gotowe']);
    expect(after[1].querySelector('.count')?.textContent).toBe('4');
  });

  it.each(['dock', 'island'] as const)('%s: a face stays the same element and does the new thing at once', async (page) => {
    const [seat] = views.dock.agents.seats;
    await open(page);
    const shows = (mood: string, v: number) => post(page === 'dock'
      ? dock({ ...views.dock.agents, seats: [{ ...seat, mood, label: mood }] })
      : island({ ...views.island.rest, v, faces: [{ face: seat.face, color: seat.color, mood }], title: mood }));
    shows('working', 100);
    const parts = () => ['.face', '.face img', '.face path'].map((selector) => document.querySelector(selector)!);
    const before = parts();
    const outline = () => document.querySelector('.face path')!.getAttribute('d');
    expect(outline()).toBe(FACE_EYES[seat.face as 'cat'].looks.open[1]);
    shows('waiting', 101);
    expect([parts().every((part, i) => part === before[i]), outline(), decoding.length]).toEqual([true, FACE_EYES[seat.face as 'cat'].looks.wide[1], 0]);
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
    expect([said, at('desk-more')!.getAttribute('aria-label'), at('desk-more')!.textContent]).toEqual([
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
    expect([...page.querySelectorAll<HTMLElement>('[data-peeking]')].map((node) => node.getAttribute('aria-label'))).toEqual(['Recenzent czeka na Ciebie, +1']);
    said = [];
    click(page.querySelector('[data-peeking]'));
    expect(said).toEqual([{ what: 'open', key: '2' }] satisfies DockWord[]);
    post(dock(views.dock.peekTerminals));
    expect([mode(), ...[...page.querySelectorAll<HTMLElement>('[data-peeking]')].map((node) => node.dataset.testid)]).toEqual(['peek', 'desk-terminals']);
    // At the left edge it goes to the left.
    post(dock({ ...views.dock.peek, edge: 'left', leaving: true }));
    expect(panel.style.transform).toBe('translateX(-56px)');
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
    expect([page.querySelector<HTMLElement>('#view')!.hidden, note.textContent, at('desk-hide')]).toEqual([true, 'Dok jest wyłączony. Włączysz go w menu Widok.', null]);
    post(dock(views.dock.agents));
    expect([page.querySelector<HTMLElement>('#view')!.hidden, note.hidden]).toEqual([false, true]);
  });

  const joined = { ...dock(views.dock.open), path: 'M0 9H440', strip: { top: 160, height: 248 } };

  /** What the compositor would do: every animation, and its end when the test says so. */
  function moving() {
    const all: { node: Element; frames: Keyframe[]; options: KeyframeAnimationOptions; progress: number; onfinish: (() => void) | null; cancel: () => void }[] = [];
    Element.prototype.animate = function animate(this: Element, frames: Keyframe[], options: KeyframeAnimationOptions) {
      const one = { node: this, frames, options, progress: 0, onfinish: null, cancel: vi.fn(), effect: { getComputedTiming: () => ({ progress: one.progress }) } };
      all.push(one);
      return one;
    } as never;
    return all;
  }
  afterEach(() => { delete (Element.prototype as Partial<Element>).animate; });

  it('grows the panel of a chat out from behind the dock and takes it back, and moves nothing else', async () => {
    const page = await open('dock');
    const all = moving();
    const side = page.querySelector<HTMLElement>('#side')!;
    const picture = () => side.querySelector('path')!.getAttribute('d');
    const frames = () => all.at(-1)!.frames.map(({ transform }) => transform);
    post(dock(views.dock.agents));
    expect([isGrowing(), side.hidden, all.length]).toEqual([false, true, 0]);
    post(joined);
    expect([isGrowing(), outline().getAttribute('d'), picture(), side.hidden]).toEqual([true, 'M0 9H440', 'M0 9H440', false]);
    expect([frames(), all.at(-1)!.options.duration]).toEqual([['translateX(380px)', 'none'], 160]);
    // Another shape on the way is there at once, in both pictures.
    post({ ...joined, path: 'M0 8H440' });
    expect([all.length, picture(), outline().getAttribute('d')]).toEqual([1, 'M0 8H440', 'M0 8H440']);
    all.at(-1)!.onfinish!();
    expect([isGrowing(), side.hidden]).toEqual([false, true]);
    post(dock(views.dock.agents));
    expect([isGrowing(), outline().getAttribute('d'), picture(), frames()]).toEqual([true, 'M0 0H56V200Z', 'M0 8H440', ['none', 'translateX(380px)']]);
    // Opened again on the way: the end of the first one says nothing any more.
    const back = all.at(-1)!;
    post({ ...joined, view: { ...joined.view!, edge: 'left' } });
    back.onfinish!();
    expect([isGrowing(), frames()]).toEqual([true, ['translateX(-380px)', 'none']]);
    expect(page.querySelectorAll('[data-open]')).toHaveLength(1);
  });

  it('has its whole shape at once for whoever wants no motion', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => undefined }));
    const page = await open('dock');
    const all = moving();
    post(dock(views.dock.agents));
    post(joined);
    expect([all.length, isGrowing(), page.querySelector<HTMLElement>('#side')!.hidden]).toEqual([0, false, true]);
  });

  describe('the name of what the pointer rests on', () => {
    const over = (node: Element | null) => node!.dispatchEvent(new MouseEvent('pointerover', { bubbles: true }));
    const tip = () => document.querySelector<HTMLElement>('#tip')!;
    const words = () => said.filter((word) => (word as DockWord).what === 'tip');
    beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] }); });
    afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });
    const place = () => vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function rect(this: Element) {
      return (this.id === 'tip' ? new DOMRect(0, 0, 120.4, 26) : new DOMRect(384, 40, 56, 48)) as never;
    });

    it('comes after a moment on the inner side of the dock, and never as a tooltip of the system', async () => {
      vi.stubGlobal('DOMRect', class { right: number; constructor(public left: number, public top: number, public width: number, public height: number) { this.right = left + width; } });
      const page = await open('dock');
      place();
      Object.defineProperty(document.documentElement, 'clientHeight', { configurable: true, value: 400 });
      post(dock(views.dock.agents));
      const [first, second] = page.querySelectorAll('.seat');
      over(first);
      vi.advanceTimersByTime(349);
      expect([tip().hidden, words()]).toEqual([true, []]);
      vi.advanceTimersByTime(1);
      expect([tip().hidden, tip().textContent, tip().style.left, tip().style.top]).toEqual([false, 'Claude Code, pracuje', '255px', '51px']);
      expect(words()).toEqual([{ what: 'tip', box: [255, 51, 121, 26] }] satisfies DockWord[]);
      // The next one at once; a view that says something else changes it where it stands.
      over(second);
      expect([tip().textContent, words().length]).toEqual(['Codex, czeka na zgodę', 3]);
      const { agents } = views.dock;
      post(dock({ ...agents, seats: agents.seats.map((seat, n) => (n === 1 ? { ...seat, label: 'Codex, pracuje' } : seat)) }));
      expect(tip().textContent).toBe('Codex, pracuje');
      page.querySelector('#view')!.dispatchEvent(new MouseEvent('pointerleave'));
      expect([tip().hidden, words().at(-1)]).toEqual([true, { what: 'tip' }]);
      expect(page.querySelectorAll('[title]')).toHaveLength(0);
      // At the left edge it stands at the right.
      vi.advanceTimersByTime(5_000);
      post(dock({ ...agents, edge: 'left' }));
      over(first);
      vi.advanceTimersByTime(350);
      expect(tip().style.left).toBe('448px');
      Reflect.deleteProperty(document.documentElement, 'clientHeight');
    });

    it('goes with a click, a menu and a face that goes, and stays away from the panel of a chat', async () => {
      const page = await open('dock');
      post(dock(views.dock.agents));
      const rest = (node: Element | null) => { over(page.querySelector('.line')); over(node); vi.advanceTimersByTime(5_000); };
      for (const event of ['pointerdown', 'contextmenu']) {
        rest(page.querySelector('.seat'));
        expect(tip().hidden).toBe(false);
        page.querySelector('.seat')!.dispatchEvent(new MouseEvent(event, { bubbles: true, button: 2 }));
        expect(tip().hidden, event).toBe(true);
      }
      rest(page.querySelectorAll('.seat')[2]);
      post(dock({ ...views.dock.agents, seats: views.dock.agents.seats.slice(0, 1) }));
      expect(tip().hidden).toBe(true);
      post(joined);
      rest(page.querySelector('.seat'));
      expect(tip().hidden).toBe(true);
    });
  });

  it('lights the one face whose chat is open, or the plus', async () => {
    const page = await open('dock');
    post(joined);
    const lit = () => [...page.querySelectorAll<HTMLElement>('[data-open]')].map((node) => node.dataset.key ?? node.dataset.testid);
    expect(lit()).toEqual(['2']);
    post(dock({ ...views.dock.open, open: '1' }));
    expect(lit()).toEqual(['1']);
    post(dock({ ...views.dock.open, open: 'new' }));
    expect(lit()).toEqual(['desk-new']);
    // The name says what the face is for, not that it is open.
    expect(page.querySelector('.seat')!.getAttribute('aria-label')).toBe(views.dock.open.seats[0].label);
    post(dock(views.dock.agents));
    expect(lit()).toEqual([]);
  });

  it('lies where Rust has it in a window with room for a chat', async () => {
    const page = await open('dock');
    const [view, note] = ['view', 'note'].map((id) => page.getElementById(id)!);
    post(joined);
    expect([view.style.top, view.style.height, note.style.top]).toEqual(['160px', '248px', '284px']);
  });

  /** Where the shape of the island begins, how wide and how high it is. */
  const sizeOf = (page: Document) => {
    const { style } = page.getElementById('shape')!;
    return [style.left, style.getPropertyValue('--w'), style.getPropertyValue('--h')];
  };

  it('grows and shrinks by moving its boxes, from where one sees it now', async () => {
    const page = await open('island');
    const all = moving();
    sized({ '.pill': [80, 28], '.card': [400, 172] });
    const boxOf = (width: number, height: number) => ({ x: 220 - width / 2, y: 0, width, height });
    post({ ...island(views.island.rest), box: boxOf(80, 28) });
    expect([sizeOf(page), all.length]).toEqual([['180px', '80px', '28px'], 0]);
    post({ ...island(views.island.agents), box: boxOf(400, 172) });
    const shape = () => all.filter(({ frames }) => 'transform' in frames[0]);
    const parts = ['shape', 'end', 'view'].map((id) => page.getElementById(id));
    expect(shape().map(({ node }) => node)).toEqual(parts);
    expect(shape().map(({ frames }) => frames[0].transform)).toEqual(['translate(160px, -144px)', 'translateX(-320px)', 'translate(160px, 144px)']);
    // Halfway its page says how high the card is: it goes on from there.
    shape().forEach((one) => { one.progress = 0.5; });
    post({ ...island(views.island.agents), box: boxOf(400, 300) });
    expect(shape().slice(3).map(({ frames }) => frames[0].transform)).toEqual(['translate(80px, -200px)', 'translateX(-160px)', 'translate(80px, 200px)']);
    expect(shape().slice(0, 3).every(({ cancel }) => vi.mocked(cancel).mock.calls.length === 1)).toBe(true);
    // The old words go while the new ones come, and nobody can click them.
    expect(page.querySelectorAll('.ghost[aria-hidden]')).toHaveLength(1);
    all.find(({ options }) => options.fill === 'forwards')!.onfinish!();
    expect(page.querySelectorAll('.ghost')).toHaveLength(0);
    // The same size and the same name: only a sign is another one, and nothing moves.
    const before = all.length;
    post({ ...island({ ...views.island.agents, v: 60 }), box: boxOf(400, 300) });
    expect(all).toHaveLength(before);
    // Only what the compositor does alone, once.
    for (const { frames, options } of all) {
      expect(frames.flatMap(Object.keys).filter((key) => key !== 'transform' && key !== 'opacity')).toEqual([]);
      expect([options.iterations, Number(options.duration) <= 200]).toEqual([undefined, true]);
    }
  });

  it('is only the shape while a chat lies on the island, and says that this is on the screen', async () => {
    const page = await open('island');
    post(island(views.island.ask));
    said = [];
    post({ ...island(views.island.chat), box: { x: 20, y: 0, width: 400, height: 560 } });
    expect([page.querySelector('#view')!.childElementCount, ...sizeOf(page)]).toEqual([0, '20px', '400px', '560px']);
    expect(said).toEqual([{ what: 'drawn', v: 11 }] satisfies IslandWord[]);
    post(island({ ...views.island.rest, v: 12 }));
    expect(by(page, 'desk-pill')).toHaveLength(1);
    expect(document.body.className).not.toContain('has-chat');
  });

  it('has who uses a program and the way to stop it above the chat, and asks for no size', async () => {
    const page = await open('island');
    post(island(views.island.rest));
    said = [];
    post({ ...island({ ...views.island.control, chat: true, v: 13 }), box: { x: 20, y: 0, width: 400, height: 560 } });
    expect([document.body.className, at('control-pill')!.textContent]).toEqual(['has-chat', 'Claude używa: Notatnik']);
    expect(sizeOf(page)).toEqual(['20px', '400px', '560px']);
    click(at('control-stop'));
    expect(said).toEqual([{ what: 'drawn', v: 13 }, { what: 'stop' }] satisfies IslandWord[]);
    vi.restoreAllMocks();
  });

  it('lights the face of the open chat more than the one under the pointer', () => {
    const css = read('src/renderer/src/desk/dock.css');
    const ground = (selector: string) => css.split('}').find((rule) => rule.split('{')[0].split(',').some((one) => one.trim().endsWith(selector)))?.match(/background: var\((.*?)\)/)?.[1];
    expect([ground('.seat:hover .picture::before'), ground('.seat[data-open] .picture::before')]).toEqual(['--surface-hover', '--surface-active']);
    // Of two rules that fit the later one counts: the open face stays lit under the pointer.
    expect(css.indexOf('.seat[data-open] .picture')).toBeGreaterThan(css.indexOf('.seat:hover .picture'));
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
    expect(read('src/renderer/src/desk/island.css')).toContain(`.has-chat #view > * { width: 400px; max-width: none; height: ${size('HEAD')}px; }`);
  });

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

  it('says which agent uses which program, with a button and the key that stop it', async () => {
    const page = await open('island');
    post({ ...island(views.island.control), box: wide });
    const [pill, stop] = [at('control-pill')!, at('control-stop')!];
    expect([pill.textContent, stop.textContent]).toEqual(['Claude używa: Notatnik', 'ZatrzymajCtrl+Alt+Esc']);
    expect(stop.getAttribute('aria-label')).toBe('Zatrzymaj (Ctrl+Alt+Esc)');
    // One is not inside the other, and nothing here allows anything.
    expect(pill.contains(stop)).toBe(false);
    expect(answers(page, 'allow')).toEqual([]);
    said = [];
    click(stop);
    expect(said).toEqual([{ what: 'stop' }] satisfies IslandWord[]);
    // While it asks there is only the way to the question.
    post({ ...island({ ...views.island.control, v: 9, title: 'Claude pyta o zgodę', stop: undefined }), box: wide });
    expect([at('control-pill')!.textContent, at('control-stop')]).toEqual(['Claude pyta o zgodę', null]);
    said = [];
    click(at('control-pill'));
    expect(said).toEqual([{ what: 'open' }] satisfies IslandWord[]);
  });

  it('gives the end of a limit the room its date needs, and leaves other lines short', async () => {
    await open('island');
    const line = (kind: string, word: string, v: number) => post(island({ ...views.island.asks, kind, state: kind, word, v }));
    line('limit', 'Limit do 30 września, 23:00', 21);
    expect(at('desk-pill')!.className).toContain('is-notice');
    line('failed', 'Coś poszło nie tak', 22);
    expect(at('desk-pill')!.className).not.toContain('is-notice');
  });

  it('does not say that a card is on the screen while a part of it is cut off', async () => {
    await open('island');
    sized({ '.card': [399.4, 259.1] });
    said = [];
    post({ ...island(views.island.ask), box: wide });
    expect(said).toEqual([{ what: 'size', v: 3, width: 400, height: 260 }] satisfies IslandWord[]);
    said = [];
    post({ ...island(views.island.ask), box: { ...wide, height: 260 } });
    expect(said).toEqual([{ what: 'drawn', v: 3 }] satisfies IslandWord[]);
  });

  it('asks for the size a pill has, and not for the one it has while it is on its way in', async () => {
    await open('island');
    // All of the page is drawn at 94 % then.
    const drawn = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({ width: 233.5, height: 30.1 } as DOMRect);
    sized({ '.pill': [248.375, 32] });
    said = [];
    post({ ...island(views.island.asks), box: { x: 100, y: 8, width: 234, height: 32 } });
    expect(said).toEqual([{ what: 'size', v: 3, width: 249, height: 32 }] satisfies IslandWord[]);
    said = [];
    post({ ...island(views.island.asks), box: { x: 95, y: 8, width: 250, height: 32 } });
    expect(said).toEqual([{ what: 'size', v: 3, width: 249, height: 32 }, { what: 'drawn', v: 3 }] satisfies IslandWord[]);
    drawn.mockRestore();
  });

  it('comes only once it has its own shape, and all the same when nobody gives it one', async () => {
    vi.useFakeTimers();
    try {
      await open('island');
      sized({ '.pill': [248.375, 32] });
      const isAway = () => document.body.classList.contains('is-away');
      const comes = (width: number) => post({ ...island(views.island.asks), box: { x: 0, y: 8, width, height: 32 } });
      for (const other of [80, 330]) {
        comes(other);
        expect(isAway(), `${other}`).toBe(true);
        comes(250);
        expect(isAway()).toBe(false);
        // Another shape while it is there sends it nowhere.
        comes(other);
        expect(isAway()).toBe(false);
        post({ event: 'desk:leave' });
      }
      comes(330);
      vi.advanceTimersByTime(119);
      expect(isAway()).toBe(true);
      vi.advanceTimersByTime(1);
      expect(isAway()).toBe(false);
      // Sent away while it waits, it stays away.
      post({ event: 'desk:leave' });
      comes(330);
      post({ event: 'desk:leave' });
      vi.advanceTimersByTime(1000);
      expect(isAway()).toBe(true);
    } finally {
      vi.useRealTimers();
    }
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

  it('says the news in one line: who, what and how many more', async () => {
    const page = await open('island');
    post(island(views.island.asks));
    const pill = by(page, 'desk-pill')[0];
    expect([pill.getAttribute('aria-label'), pill.textContent]).toEqual(['Codex, Czeka na zgodę, i jeszcze 2', 'CodexCzeka na zgodę+2']);
    expect(pill.lastElementChild!.textContent).toBe('+2');
    // The sign beside the face is the mark: there is no second one. What has no face has it alone.
    expect([pill.querySelectorAll('.sign').length, pill.querySelector('.mark')]).toEqual([1, null]);
    post(island({ ...views.island.asks, v: 20, faces: [] }));
    expect(by(page, 'desk-pill')[0].querySelectorAll('.mark')).toHaveLength(1);
  });

  it('has a sign of its own beside every face of the small pill, and never on one', async () => {
    const page = await open('island');
    for (const view of [views.island.working, views.island.waits, views.island.one]) {
      post(island(view));
      const who = [...page.querySelectorAll('.who')];
      expect(who.map((one) => [...one.children].map((part) => part.classList[0]))).toEqual(view.faces.map(() => ['face', 'sign']));
      expect([page.querySelectorAll('.logo').length, by(page, 'desk-pill')[0].getAttribute('aria-label')]).toEqual([view.title ? 0 : 1, view.label]);
      expect(by(page, 'desk-pill')[0].textContent).toBe(view.title || `+${view.more}`);
    }
    const css = read('src/renderer/src/desk/surface.css');
    // The outline of the dock is painted by its own rule: the signs of the island lie inside of a shape too.
    expect(page.querySelector('#shape .sign path')!.matches(/([^\n{}]*#shape path) \{ fill/.exec(css)![1])).toBe(false);
    expect(css).toMatch(/\.sign \{ flex: none; display: block; width: 16px; height: 16px;/);
  });

  it.each(['dock', 'island'] as const)('%s: comes with its first view, goes with the word of Rust, and comes the same way again', async (page) => {
    await open(page);
    const { classList } = document.body;
    const next = () => post(page === 'dock' ? dock(views.dock.agents) : island(views.island.rest));
    expect(classList.contains('is-away')).toBe(true);
    next();
    expect([classList.contains('is-away'), classList.contains('is-new')]).toEqual([false, false]);
    post({ event: 'desk:leave' });
    expect(classList.contains('is-away')).toBe(true);
    next();
    expect(classList.contains('is-away')).toBe(false);
  });

  it('tells the faces that are there at once whether they may move', async () => {
    const setMoving = vi.fn();
    vi.doMock('../src/renderer/src/agent/faceMoves', async (real) => {
      const all = await real<typeof import('../src/renderer/src/agent/faceMoves')>();
      return { ...all, makeFace: (how: Parameters<typeof all.makeFace>[0]) => ({ ...all.makeFace(how), setMoving }) };
    });
    const page = await open('dock');
    vi.doUnmock('../src/renderer/src/agent/faceMoves');
    const first = () => page.querySelector('.seat .face');
    post(dock(views.dock.agents));
    const before = first();
    post(dock(views.dock.agents));
    expect(first()).toBe(before);
    post({ ...dock(views.dock.agents), movingFaces: false });
    expect(first()).toBe(before);
    expect(setMoving.mock.calls).toEqual(views.dock.agents.seats.map(() => [false]));
    post({ ...dock(views.dock.agents), movingFaces: false });
    expect(setMoving).toHaveBeenCalledTimes(views.dock.agents.seats.length);
  });

  it('has one way in and out of 180 ms, and none for whoever wants no motion', () => {
    const [surface, own] = ['surface', 'island'].map((file) => read(`src/renderer/src/desk/${file}.css`));
    expect(surface).toContain('body { transition: opacity 180ms var(--ease-standard), transform 180ms var(--ease-standard); }');
    expect(own).toContain('body.is-away { transform: translateY(-12px); }');
    expect(surface).toContain('@media (prefers-reduced-motion: reduce) { body { transition: none; } }');
    expect(own.slice(own.lastIndexOf('prefers-reduced-motion'))).toContain('body.is-away { transform: none; }');
  });

  it('says in a row what its sign means', async () => {
    const page = await open('island');
    post(island(views.island.agents));
    expect(by(page, 'desk-row').map((node) => [node.getAttribute('aria-label'), node.querySelectorAll('.sign').length])).toEqual([
      ['Claude Code: Eksport raportu, Czyta pliki', 1], ['Codex: Limit do 18:30', 1],
    ]);
  });

  it('opens the agent whose row is clicked', async () => {
    const page = await open('island');
    post(island(views.island.agents));
    said = [];
    click(by(page, 'desk-row')[1]);
    expect(said).toEqual([{ what: 'open', row: 1 }] satisfies IslandWord[]);
    expect(page.querySelector('.rest')?.textContent).toBe('i jeszcze 3');
  });

  it('stops the agent of a row with a button beside it, never inside it', async () => {
    const page = await open('island');
    post(island(views.island.agents));
    const [stop, ...others] = by(page, 'desk-halt');
    expect([stop.getAttribute('aria-label'), others.length, stop.parentElement!.closest('button')]).toEqual(['Zatrzymaj: Claude Code', 0, null]);
    said = [];
    click(stop);
    expect(said).toEqual([{ what: 'halt', row: 0 }] satisfies IslandWord[]);
  });

  it('has the last chats, the limits, what is planned and the way on when nobody works', async () => {
    const page = await open('island');
    post(island(views.island.quiet));
    expect(by(page, 'desk-row').map((node) => node.getAttribute('aria-label'))).toEqual(['Recenzent: Koszyk liczy już rabaty., Nieprzeczytane: 2', 'Claude Code: Raport jest w folderze.']);
    expect(page.querySelector('.row .count')?.textContent).toBe('2');
    expect([...page.querySelectorAll('.fact')].map((node) => node.textContent)).toEqual(['Limit Claude Code86%, do 18:30', 'ZaplanowanePrzegląd zmian, jutro 09:00']);
    said = [];
    by(page, 'desk-tool').forEach(click);
    expect(said).toEqual([{ what: 'open', row: 2 }, { what: 'open', row: 3 }] satisfies IslandWord[]);
    post(island(views.island.unread));
    expect([by(page, 'desk-pill')[0].getAttribute('aria-label'), page.querySelector('.pill .count')?.textContent]).toEqual(['Nieprzeczytane: 3', '3']);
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
    expect([...page.querySelectorAll('#view img')].map((image) => image.getAttribute('src')).filter((src) => !src?.startsWith('./faces/'))).toEqual([]);
    expect(page.querySelector('.title')?.textContent).toBe(text);
    post(island(views.island.rest));
    expect(page.querySelectorAll('#view img:not(.face img)')).toHaveLength(1);
  });

  it('stands still: nothing on the desktop turns, fades or repeats', () => {
    for (const file of readdirSync(join(root, 'src/renderer/src/desk'))) {
      expect(read(`src/renderer/src/desk/${file}`), file).not.toMatch(/@keyframes|animation\s*:|setInterval|iterations|transition:[^;]*(\bd\b|clip-path)/);
    }
  });
});
