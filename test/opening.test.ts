// @vitest-environment jsdom
// The start screen (1.3.0): the logo alone until the app is there, then the app is uncovered. The bridge puts it up
// (bridge/opening.ts), the app takes it away (shell/opening.ts), and nothing keeps it on the screen.
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount } from './helpers/dom';

const renderer = resolve(__dirname, '../src/renderer');
const html = readFileSync(join(renderer, 'index.html'), 'utf8');
const APP = `<div class="app"><header class="titlebar"><span class="brand-mark"><img></span></header><aside class="sidebar"></aside>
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
  it('has the logo in the first frame, alone, and says so that the window comes up', async () => {
    await start();
    expect([screen()!.style.display, onLogo.mock.calls.length]).toEqual(['grid', 1]);
    expect(screen()!.textContent!.trim()).toBe('');
    expect(screen()!.querySelectorAll('img')).toHaveLength(1);
  });

  it('stays long enough to be seen, then the logo lands in the title bar and the app comes in around it', async () => {
    const { min, app } = await start();
    appears(app);
    await tick(min - 100);
    expect([screen()!.style.pointerEvents, moved('.main').length]).toEqual(['', 0]);
    await tick(120);
    expect(screen()!.style.pointerEvents).toBe('none');
    const [glide] = moved('#opening > div');
    expect(String(glide.frames[1].transform).replace(/\d+\.\d+/, (n) => Number(n).toFixed(3))).toBe('translate(-390px, -390px) scale(0.167)');
    const parts = ['.titlebar', '.sidebar', '.tool-strip', '.statusbar', '.main'].map((part) => moved(part)[0].options);
    expect(Math.max(...parts.map((o) => Number(o.delay) + Number(o.duration)))).toBe(glide.options.duration);
    expect(Math.max(...parts.map((o) => Number(o.delay)))).toBe(parts.at(-1)!.delay);
    // What moves costs no layout.
    for (const move of moves) for (const frame of move.frames) expect(Object.keys(frame).filter((key) => !['opacity', 'transform', 'offset'].includes(key))).toEqual([]);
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
    moved('#opening > div')[0].finish();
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
      expect(moves).toHaveLength(calm ? 0 : 1);
      appears(app, markup);
      await tick(min + 20);
      const [fade] = moved('#opening');
      expect([moved('.app *').length, moved('#opening > div').length, fade.frames.at(-1)]).toEqual([0, 0, { opacity: 0 }]);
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
    expect(moved('#opening > div')).toEqual([]);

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

describe('the page of the start screen', () => {
  it('carries the logo inside it, on the colour of the window', () => {
    const logo = /<div id="opening"[\s\S]*?src="data:image\/webp;base64,([^"]+)"/.exec(html)![1];
    expect(Buffer.from(logo, 'base64').equals(readFileSync(resolve(__dirname, '../resources/icon-256.webp')))).toBe(true);
    // The page is drawn once its styles are there, so the token follows the theme from the first frame on.
    expect(/<div id="opening"[^>]*>/.exec(html)![0]).toContain('background: var(--surface-chrome)');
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
