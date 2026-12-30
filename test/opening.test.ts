// @vitest-environment jsdom
// The start screen (1.3.0): the logo with its name and four faces until the app is there, then the app is uncovered. The bridge puts
// it up (bridge/opening.ts, openingPlay.ts), the app takes it away (shell/opening.ts), and nothing keeps it on the screen.
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FACE_COLORS, FACE_IDS, faceBody } from '../src/shared/agentFaces';
import { EYE_SPOTS } from '../src/shared/facePictures.gen';
import { guests, keepGuests } from '../src/renderer/src/bridge/openingFaces';
import { mount } from './helpers/dom';

const renderer = resolve(__dirname, '../src/renderer');
const html = readFileSync(join(renderer, 'index.html'), 'utf8');
const APP = `<div class="app"><header class="titlebar"><span class="brand-mark"><img></span></header><aside class="sidebar"><div class="rail"></div><div class="side-panel"></div></aside>
  <div class="main"></div><div class="tool-strip"></div><footer class="statusbar"></footer></div>`;

interface Move { el: Element; frames: Keyframe[]; options: KeyframeAnimationOptions; finish(): void; cancel: ReturnType<typeof vi.fn> }
let moves: Move[] = [];
let isCalm = false;
let hear: ((shown: boolean) => void) | undefined;
const onLogo = vi.fn();
const startupMark = vi.fn();
const opening = () => (window as { __MC_OPENING__?: { end(): void } }).__MC_OPENING__;
const screen = () => document.getElementById('opening');
const moved = (selector: string) => moves.filter((m) => m.el.matches(selector));
/** The box of the logo; what stands around it is before it. */
const LOGO = '#opening > div:last-child';
const faces = () => [...document.querySelectorAll<HTMLImageElement>('#opening > div:first-child img')];
const addresses = () => faces().map((image) => image.getAttribute('src'));
const press = (type = 'keydown') => window.dispatchEvent(new Event(type));
const tick = (ms: number) => vi.advanceTimersByTimeAsync(ms);

// The renderer is not part of the node tsconfig: loaded through a variable, so tsc does not follow the import.
const base = '../src/renderer/src/';
/** A page that starts, up to the moment its logo is drawn; `coverApp` is what the app calls when it is there. */
async function start(boot: object = { opening: true, shown: true }) {
  vi.resetModules();
  const parsed = new DOMParser().parseFromString(html, 'text/html');
  parsed.querySelectorAll('script').forEach((script) => script.remove());
  document.body.innerHTML = parsed.body.innerHTML;
  vi.stubGlobal('__MC_BOOT__', boot);
  const { startOpening, OPENING_LIMIT_MS } = await import(/* @vite-ignore */ `${base}bridge/opening`);
  startOpening(boot, onLogo);
  document.dispatchEvent(new Event('DOMContentLoaded'));
  await tick(20);
  const app = await import(/* @vite-ignore */ `${base}shell/opening`);
  return { limit: OPENING_LIMIT_MS as number, min: app.LOGO_MIN_MS as number, app };
}
/** The app is on the page and says so. */
function appears(app: { uncoverApp(): void }, markup = APP) {
  document.getElementById('root')!.innerHTML = markup;
  app.uncoverApp();
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame', 'performance'] });
  localStorage.clear();
  moves = []; isCalm = false; hear = undefined; onLogo.mockClear(); startupMark.mockClear();
  vi.stubGlobal('matchMedia', () => ({ matches: isCalm }));
  vi.stubGlobal('mc', { startupMark, on: (_: string, cb: (shown: boolean) => void) => { hear = cb; return () => undefined; } });
  Element.prototype.getBoundingClientRect = function box() {
    const [x, width] = this.closest('#opening') ? [400, 120] : [10, 20];
    return { left: x, top: x, width, height: width } as DOMRect;
  };
  Element.prototype.animate = function animate(frames, options) {
    let finish!: () => void;
    const finished = new Promise<void>((done) => { finish = done; });
    const move = { el: this, frames: frames as Keyframe[], options: options as KeyframeAnimationOptions, finish, cancel: vi.fn() };
    moves.push(move);
    return { finished, cancel: move.cancel } as unknown as Animation;
  };
});
afterEach(() => { opening()?.end(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('the start screen', () => {
  it('has the logo in the first frame, with its name and four faces around it, and says so that the window comes up', async () => {
    await start();
    expect([screen()!.style.display, onLogo.mock.calls.length]).toEqual(['grid', 1]);
    expect(screen()!.textContent!.trim()).toBe('unimux');
    expect(addresses()).toEqual([['hedgehog', 9], ['owl', 4], ['cat', 2], ['sprout', 6]].map(([face, tint]) => `/desk/${faceBody({ face: face as 'cat', color: FACE_COLORS[Number(tint) - 1] })}`));
    // Everybody is there when the logo may go, and only then it blinks like one that waits.
    moves = [];
    const { min } = await start();
    const once = moves.filter((m) => m.options.iterations === undefined);
    expect(Math.max(...once.map((m) => Number(m.options.delay ?? 0) + Number(m.options.duration)))).toBeLessThanOrEqual(min);
    expect(moved(`${LOGO} img + div`)[0].options.delay).toBe(min);
  });

  it('has the faces of the agents that were used last, and its own for the seats that are left', async () => {
    localStorage.setItem('opening.faces', '[["bear", 3], ["cat", 7]]');
    await start();
    expect(addresses().map((src) => src!.split('/').at(-1))).toEqual(['bear-3.webp', 'cat-7.webp', 'hedgehog-9.webp', 'owl-4.webp']);
  });

  it('shows no eyes before their body, and no seat whose body does not come', async () => {
    await start();
    const seats = faces().map((image) => image.closest<HTMLElement>('[style*="visibility"]')!);
    expect(seats.map((seat) => seat.style.visibility)).toEqual(['hidden', 'hidden', 'hidden', 'hidden']);
    faces()[0].dispatchEvent(new Event('load'));
    faces()[1].dispatchEvent(new Event('error'));
    expect([seats[0].style.visibility, seats[1].isConnected, faces().length]).toEqual(['', false, 3]);
  });

  it.each(['keydown', 'pointerdown'])('does not keep a hand waiting (%s): the app comes at once, however early that was', async (type) => {
    const { min, app } = await start();
    press(type);
    await tick(100);
    expect(screen()).not.toBeNull();
    appears(app);
    await tick(20);
    const [fade] = moved('#opening');
    expect([fade.options.duration, fade.frames.at(-1), moved('.app *').length, screen()!.style.pointerEvents]).toEqual([app.HURRY_MS, { opacity: 0 }, 0, 'none']);
    fade.finish();
    await tick(min);
    expect([screen(), opening(), moved('#opening').length]).toEqual([null, undefined, 1]);

    // The app is there and the play goes on: a hand ends that too.
    const second = await start();
    moves = [];
    appears(second.app);
    await tick(100);
    expect(moved('#opening')).toEqual([]);
    press(type);
    await tick(20);
    expect(moved('#opening')).toHaveLength(1);
  });

  it('ends with the first press while the app comes in, and hears nothing after it', async () => {
    const { min, app } = await start();
    appears(app);
    await tick(min + 20);
    const heard = vi.fn();
    document.querySelector('.main')!.addEventListener('pointerdown', heard);
    document.querySelector('.main')!.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect([screen(), opening(), heard.mock.calls.length]).toEqual([null, undefined, 1]);
    expect(moved('.app *').every((move) => move.cancel.mock.calls.length === 1)).toBe(true);
    const count = moves.length;
    press();
    await tick(min);
    expect(moves).toHaveLength(count);
  });

  it('stays long enough to be seen, then the logo lands in the title bar and the app comes in around it', async () => {
    const { min, app } = await start();
    appears(app);
    await tick(min - 100);
    expect([screen()!.style.pointerEvents, moved('.main').length]).toEqual(['', 0]);
    await tick(120);
    expect(screen()!.style.pointerEvents).toBe('none');
    const [glide] = moved(LOGO);
    expect(String(glide.frames[1].transform).replace(/\d+\.\d+/, (n) => Number(n).toFixed(3))).toBe('translate(-390px, -390px) scale(0.167)');
    const parts = ['.titlebar', '.rail', '.tool-strip', '.statusbar', '.side-panel', '.main'].map((part) => moved(part)[0].options);
    expect(Math.max(...parts.map((o) => Number(o.delay) + Number(o.duration)))).toBe(glide.options.duration);
    // The page in the middle is the last to be all there.
    expect(parts.at(-1)).toMatchObject({ delay: parts.at(-2)!.delay, duration: parts.at(-2)!.duration });
    // What moves costs no layout.
    for (const move of moves) for (const frame of move.frames) expect(Object.keys(frame).filter((key) => !['opacity', 'transform', 'offset', 'easing'].includes(key))).toEqual([]);
    expect(moved('.main')[0].frames.some((frame) => 'transform' in frame)).toBe(false);
    glide.finish();
    await tick(0);
    expect([screen(), opening()]).toEqual([null, undefined]);
    expect(moved('.app *').every((move) => move.cancel.mock.calls.length === 1)).toBe(true);
  });

  it('says when it is over, also when its window hid or it was gone before the app came', async () => {
    const isDone = async (app: any) => { let is = false; void app.openingDone().then(() => { is = true; }); await tick(0); return is; };
    const first = await start();
    appears(first.app);
    await tick(first.min + 20);
    expect(await isDone(first.app)).toBe(false);
    moved(LOGO)[0].finish();
    await tick(0);
    expect(await isDone(first.app)).toBe(true);

    const hidden = await start();
    appears(hidden.app);
    hear!(false);
    expect(await isDone(hidden.app)).toBe(true);

    const late = await start();
    await tick(late.limit);
    expect(await isDone(late.app)).toBe(false);
    appears(late.app);
    await tick(300);
    expect(await isDone(late.app)).toBe(true);

    const none = await start({ opening: false, shown: true });
    expect(await isDone(none.app)).toBe(false);
    appears(none.app);
    await tick(300);
    expect(await isDone(none.app)).toBe(true);
  });

  it('does not wait when the app took longer than the logo has to stay', async () => {
    const { min, app } = await start();
    await tick(min * 2);
    appears(app);
    await tick(20);
    expect(moved('.main')).toHaveLength(1);
  });

  it('only fades for who wants less motion, and where the logo has no place to land', async () => {
    for (const [calm, markup] of [[true, APP], [false, '<div class="app window-failed"></div>']] as const) {
      moves = []; isCalm = calm;
      const { min, app } = await start();
      expect([moves.length > 0, screen()!.textContent!.trim()]).toEqual(calm ? [false, ''] : [true, 'unimux']);
      appears(app, markup);
      await tick((calm ? app.LOGO_CALM_MS : min) + 20);
      const [fade] = moved('#opening');
      expect([moved('.app *').length, moved(LOGO).filter((move) => String(move.frames[1]?.transform).startsWith('translate')).length, fade.frames.at(-1)]).toEqual([0, 0, { opacity: 0 }]);
      fade.finish();
      await tick(0);
      expect(screen()).toBeNull();
    }
  });

  it('goes at once with its window and leaves nothing for later, before the app is there and in the middle of it', async () => {
    const early = await start();
    early.app.uncoverApp();
    hear!(false);
    expect(screen()).toBeNull();
    hear!(true);
    await tick(early.min * 2);
    expect(moved(LOGO)).toEqual([]);

    const late = await start();
    appears(late.app);
    await tick(late.min + 20);
    hear!(false);
    expect(screen()).toBeNull();
    expect(moved('.main')[0].cancel).toHaveBeenCalled();
  });

  it('is not put over an app that was there before the first frame', async () => {
    vi.stubGlobal('requestAnimationFrame', () => 0);
    const { app, limit } = await start();
    await tick(180);
    expect(onLogo).not.toHaveBeenCalled();
    appears(app);
    await tick(limit);
    expect([screen(), opening(), onLogo.mock.calls.length, moves.length]).toEqual([null, undefined, 0, 0]);

    // The same window with an app that takes longer: it has its logo without a frame.
    await start();
    await tick(300);
    expect([screen()!.style.display, onLogo.mock.calls.length]).toEqual(['grid', 1]);
  });

  it('waits for a screen of the app that still loads, also when it fails, and not for ever', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    for (const how of ['comes', 'fails', 'hangs'] as const) {
      moves = [];
      const { min, app } = await start();
      let settle!: { comes(module: object): void; fails(error: Error): void };
      const load = () => new Promise<object>((comes, fails) => { settle = { comes, fails }; });
      const { LazyScreen } = await import(/* @vite-ignore */ `${base}components/LazyScreen`);
      document.getElementById('root')!.innerHTML = APP;
      const page = await mount(createElement(LazyScreen, { load }));
      app.uncoverApp();
      await tick(min + 200);
      expect(moved('.main'), how).toEqual([]);
      if (how === 'comes') settle.comes({ default: () => createElement('p', null, 'chat') });
      if (how === 'fails') settle.fails(new Error('no chunk'));
      await page.rerender(createElement(LazyScreen, { load }));
      // React shows what comes soon after a placeholder a moment later.
      await tick(how === 'hangs' ? app.CONTENT_WAIT_MS : 400);
      expect(moved('.main'), how).toHaveLength(1);
      expect(page.container.textContent !== '', how).toBe(how !== 'hangs');
      opening()!.end();
      await page.unmount();
    }
  });

  it('never stays when the app does not come', async () => {
    const { limit, app } = await start();
    await tick(limit);
    expect(screen()).toBeNull();
    appears(app);
    await tick(limit);
    expect(moved('.main')).toEqual([]);
  });

  it('is only for a start of the main window that the user sees', async () => {
    await start({ opening: false, shown: false });
    expect([screen(), onLogo.mock.calls.length, opening()]).toEqual([null, 0, undefined]);
    history.replaceState(null, '', '?gallery=1');
    await start();
    history.replaceState(null, '', '/');
    expect(screen()).toBeNull();
    vi.spyOn(performance, 'getEntriesByType').mockReturnValue([{ type: 'reload' } as unknown as PerformanceEntry]);
    await start();
    expect(screen()).toBeNull();
  });
});

describe('a start without the start screen', () => {
  it('brings the window up once the app is drawn, not before', async () => {
    const { app } = await start({ opening: false, shown: true });
    await tick(1000);
    expect(startupMark, 'there is nothing to see yet').not.toHaveBeenCalled();
    appears(app);
    expect(startupMark).not.toHaveBeenCalled();
    await tick(40);
    expect(startupMark.mock.calls).toEqual([['app-drawn']]);
    await tick(1000);
    expect(startupMark).toHaveBeenCalledTimes(1);
  });

  it('brings it up also where a hidden window draws no frames', async () => {
    vi.stubGlobal('requestAnimationFrame', () => 0);
    const { app } = await start({ opening: false, shown: true });
    appears(app, '<div class="app window-failed"></div>');
    await tick(300);
    expect(startupMark.mock.calls).toEqual([['app-drawn']]);
  });

  it('is what an app gets that was faster than the logo, and no other', async () => {
    const slow = await start();
    appears(slow.app);
    await tick(slow.min + 400);
    expect(startupMark, 'the logo brought it up').not.toHaveBeenCalled();
    opening()?.end();
    vi.stubGlobal('requestAnimationFrame', () => 0);
    const fast = await start();
    appears(fast.app);
    await tick(300);
    expect([startupMark.mock.calls, onLogo.mock.calls.length]).toEqual([[['app-drawn']], 1]);
  });
});

describe('whose faces they are', () => {
  it('takes only faces and tints there are, at most four, and nobody twice', () => {
    for (const broken of ['no json', '{}', 'null', '[1, null, "cat", ["cat"], ["nobody", 1], ["toString", 1], ["cat", 0], ["cat", 11], ["cat", "2"]]']) {
      localStorage.setItem('opening.faces', broken);
      expect(guests().map(([face]) => face), broken).toEqual(['hedgehog', 'owl', 'cat', 'sprout']);
    }
    keepGuests([['bear', 1], ['bear', 2], ['cat', 1], ['owl', 1], ['sprout', 1]]);
    expect(guests()).toEqual([['bear', 1], ['bear', 2], ['cat', 1], ['owl', 1]]);
    expect(Object.keys(EYE_SPOTS)).toEqual([...FACE_IDS]);
  });

  it('writes them down only when they are others, and goes on without a storage', () => {
    const set = vi.spyOn(Storage.prototype, 'setItem');
    keepGuests([['bear', 1]]);
    keepGuests([['bear', 1]]);
    expect(set).toHaveBeenCalledTimes(1);
    set.mockImplementation(() => { throw new Error('full'); });
    const get = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('denied'); });
    expect(() => keepGuests([['owl', 1]])).not.toThrow();
    expect(guests()).toHaveLength(4);
    set.mockRestore();
    get.mockRestore();
  });
});

describe('the page of the start screen', () => {
  it('carries the logo inside it, on the colour of the window', () => {
    const logo = /<div id="opening"[\s\S]*?src="data:image\/webp;base64,([^"]+)"/.exec(html)![1];
    expect(Buffer.from(logo, 'base64').equals(readFileSync(resolve(__dirname, '../resources/icon-256.webp')))).toBe(true);
    // The page is drawn once its styles are there, so the token follows the theme from the first frame on.
    expect(/<div id="opening"[^>]*>/.exec(html)![0]).toContain('background: var(--surface-chrome)');
  });

  // This script runs before the app: the table of all eyes and the rest of the faces stay out of it.
  it('brings only what it needs of the faces', () => {
    const imports = ['opening', 'openingPlay', 'openingFaces'].flatMap((name) => [...readFileSync(join(renderer, `src/bridge/${name}.ts`), 'utf8').matchAll(/^import (?!type )[^;]*from '([^']+)'/gm)].map(([, from]) => from));
    expect([...new Set(imports)].sort()).toEqual(['../../../shared/facePictures.gen', './openingFaces', './openingPlay']);
  });

  // Tauri gives a style element a nonce and puts it into the policy: 'unsafe-inline' no longer counts, and xterm and CodeMirror
  // lose their styles.
  it('has no style element and no inline script', () => {
    expect(html).not.toMatch(/<style|<script(?![^>]*\ssrc=)/);
  });

  it('moves parts that the app really has', async () => {
    const { PARTS, LANDINGS } = await import(/* @vite-ignore */ `${base}shell/opening`);
    const sources = readdirSync(join(renderer, 'src'), { recursive: true }).map(String).filter((file) => file.endsWith('.tsx'))
      .map((file) => readFileSync(join(renderer, 'src', file), 'utf8')).join('\n');
    const classes = [...PARTS.map((part: { parts: string }) => part.parts), LANDINGS].join(' ').match(/\.[a-z-]+/g) as string[];
    expect(classes.length).toBeGreaterThan(8);
    for (const name of classes) expect(sources, name).toMatch(new RegExp(`class(Name)?=[^>]*['"\`]${name.slice(1)}[ '"\`]`));
  });
});
