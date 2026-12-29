// @vitest-environment jsdom
// The theme that flows (theme/flow.ts): the old look is held until its picture is taken, everybody hears of the change once and then,
// it starts where the user touched the app, and where nothing may move the change is made at once.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { reachableFrom } from './helpers/modules';

const LIGHT = '(prefers-color-scheme: light)';
const root = document.documentElement;
let isLight = false;
let isCalm = false;
let shown: (isShown: boolean) => void = () => undefined;
const queries = new Set<() => void>();
vi.stubGlobal('matchMedia', (query: string) => ({
  get matches() { return query.includes('scheme') ? isLight : isCalm; },
  addEventListener: (_: string, l: () => void) => { if (query.includes('scheme')) queries.add(l); },
  removeEventListener: (_: string, l: () => void) => queries.delete(l),
}));
const mc = { platform: 'win32', on: (channel: string, cb: (value: never) => void) => { if (channel === 'window:shown') shown = cb as never; return () => undefined; } };
vi.stubGlobal('mc', mc);

function later() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  return { promise: new Promise<void>((yes, no) => { resolve = yes; reject = no; }), resolve: () => resolve(), reject: (error: Error) => reject(error) };
}
/** A view transition whose steps the test takes itself. */
interface Fake { callback(): void; ready(): void; finish(): void; refuse(): void; isSkipped: boolean }
let flows: Fake[] = [];
function startViewTransition(callback: () => void): ViewTransition {
  const ready = later();
  const finished = later();
  ready.promise.catch(() => undefined);
  const fake: Fake = {
    callback, isSkipped: false, ready: () => ready.resolve(), finish: () => finished.resolve(),
    refuse: () => { ready.reject(new Error('refused')); finished.reject(new Error('refused')); },
  };
  flows.push(fake);
  return { ready: ready.promise, finished: finished.promise, updateCallbackDone: Promise.resolve(), skipTransition: () => { fake.isSkipped = true; } } as unknown as ViewTransition;
}

const { flowThemes, FLOW_MS } = await import('../src/renderer/src/theme/flow');
const { currentTheme, onThemeChange } = await import('../src/renderer/src/theme/theme');
flowThemes();

const sheet = document.head.appendChild(document.createElement('style'));
sheet.textContent = `:root { --flow-edge: 32px; } @media ${LIGHT} { :root { --x: 1; } } @media (max-width: 10px) { :root { --x: 2; } }`;
const medias = () => [...sheet.sheet!.cssRules].flatMap((rule) => ('media' in rule ? [(rule as CSSMediaRule).media.mediaText] : []));
const settle = () => new Promise((done) => setTimeout(done, 0));
const turn = (light: boolean) => { isLight = light; for (const l of [...queries]) l(); };
const at = (el: Element, left: number, top: number, width: number, height: number) => { el.getBoundingClientRect = () => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top }) as DOMRect; return el; };
const press = (init: MouseEventInit = {}, target: EventTarget = document.body) => target.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, ...init }));

let heard: string[] = [];
let stop: () => void;
const animate = vi.fn();
beforeEach(() => {
  isLight = false;
  isCalm = false;
  flows = [];
  heard = [];
  document.body.innerHTML = '';
  document.startViewTransition = startViewTransition as never;
  animate.mockReset().mockImplementation(() => ({ pause() {}, play() {}, finished: Promise.resolve() }));
  root.animate = animate;
  stop = onThemeChange(() => heard.push(currentTheme()));
});
afterEach(async () => {
  for (const flow of flows) { flow.callback(); flow.finish(); }
  await settle();
  stop();
});

describe('a new theme', () => {
  it('is held back until the picture of the old one is taken, and then heard of once', async () => {
    turn(true);
    expect([heard, currentTheme(), medias(), root.style.colorScheme]).toEqual([[], 'dark', ['not all', '(max-width: 10px)'], 'dark']);
    expect(root.classList.contains('is-theme-flowing')).toBe(true);
    flows[0].callback();
    expect([heard, currentTheme(), medias(), root.style.colorScheme]).toEqual([['light'], 'light', [LIGHT, '(max-width: 10px)'], '']);
    flows[0].finish();
    await settle();
    expect([heard, root.className, root.style.cssText]).toEqual([['light'], '', '']);
  });

  it('holds the light colours when it goes to dark', async () => {
    stop();
    isLight = true;
    stop = onThemeChange(() => heard.push(currentTheme()));
    turn(false);
    expect([medias()[0], root.style.colorScheme, currentTheme()]).toEqual(['all', 'light', 'light']);
    flows[0].callback();
    expect([medias()[0], heard]).toEqual([LIGHT, ['dark']]);
  });

  it('grows over the whole window and ends the transition itself', async () => {
    press({ clientX: 100, clientY: 50 });
    turn(true);
    flows[0].callback();
    flows[0].ready();
    await vi.waitFor(() => expect(flows[0].isSkipped).toBe(true));
    const [frames, options] = animate.mock.calls[0];
    const far = Math.ceil(Math.hypot(innerWidth - 100, innerHeight - 50) + 32);
    expect(frames).toEqual({ '--flow-r': ['0px', `${far}px`] });
    expect(options).toMatchObject({ duration: FLOW_MS, pseudoElement: '::view-transition-new(root)' });
  });

  it('is there with the colours in order also when the browser refuses the transition', async () => {
    turn(true);
    flows[0].refuse();
    await settle();
    expect([heard, medias()[0], root.className]).toEqual([['light'], LIGHT, '']);
    turn(false);
    flows[1].callback();
    expect(heard).toEqual(['light', 'dark']);
    document.startViewTransition = () => { throw new Error('not now'); };
    turn(true);
    expect([heard, medias()[0], root.className]).toEqual([['light', 'dark', 'light'], LIGHT, '']);
  });

  it('ends the one before it, and the last one wins', async () => {
    turn(true);
    flows[0].callback();
    turn(false);
    expect([flows[0].isSkipped, medias()[0], currentTheme()]).toEqual([true, 'all', 'light']);
    // The end of the first one takes nothing from the second.
    flows[0].finish();
    await settle();
    expect([root.classList.contains('is-theme-flowing'), medias()[0]]).toEqual([true, 'all']);
    flows[1].callback();
    flows[1].finish();
    await settle();
    expect([heard, currentTheme(), medias()[0], root.className]).toEqual([['light', 'dark'], 'dark', LIGHT, '']);
  });

  it('there and back before the picture is no change', async () => {
    turn(true);
    turn(false);
    flows[0].callback();
    expect([flows.length, heard, currentTheme(), medias()[0]]).toEqual([1, [], 'dark', LIGHT]);
  });
});

describe('it starts', () => {
  const start = () => { turn(!isLight); return root.style.getPropertyValue('--flow-at'); };
  const logo = () => { const mark = at(document.createElement('span'), 8, 8, 20, 20); mark.className = 'brand-mark'; document.body.append(mark); };

  it('at the pointer', () => {
    logo();
    press({ clientX: 300, clientY: 200 });
    expect(start()).toBe('300px 200px');
  });

  it('in the middle of what has the focus, with a key', () => {
    logo();
    const button = document.body.appendChild(at(document.createElement('button'), 100, 40, 60, 20) as HTMLElement);
    button.focus();
    button.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(start()).toBe('130px 50px');
  });

  it('at the logo when nobody touched the app for a second, and in the corner of a window without one', () => {
    logo();
    press({ clientX: 300, clientY: 200 });
    const now = performance.now();
    vi.spyOn(performance, 'now').mockReturnValue(now + 1100);
    expect(start()).toBe('18px 18px');
    flows[0].callback();
    document.body.innerHTML = '';
    expect(start()).toBe('0px 0px');
    vi.mocked(performance.now).mockRestore();
  });
});

describe('nothing flows, and the change is made at once', () => {
  const isAtOnce = () => { turn(true); expect([flows.length, heard, medias()[0], root.className]).toEqual([0, ['light'], LIGHT, '']); };

  it('with reduced motion', () => { isCalm = true; isAtOnce(); });
  it('under the start screen', () => { document.body.innerHTML = '<div id="opening"></div>'; isAtOnce(); });
  it('in a browser without view transitions', () => { (document as { startViewTransition?: unknown }).startViewTransition = undefined; isAtOnce(); });
  it('on macOS', () => { mc.platform = 'darwin'; try { isAtOnce(); } finally { mc.platform = 'win32'; } });
  it('in a hidden window', () => { shown(false); try { isAtOnce(); } finally { shown(true); } });

  it('a window that goes away ends it', () => {
    turn(true);
    shown(false);
    expect(flows[0].isSkipped).toBe(true);
    shown(true);
  });

  it('the pages of the desktop do not load it', () => {
    for (const page of ['chat.tsx', 'dock.ts', 'island.ts']) expect([...reachableFrom(`src/renderer/src/desk/${page}`).modules.keys()].filter((path) => path.endsWith('theme/flow.ts')), page).toEqual([]);
  });
});

describe('a press while it flows', () => {
  it('ends it and reaches what lies under it, once', async () => {
    const button = document.body.appendChild(document.createElement('button'));
    const got: string[] = [];
    for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) button.addEventListener(type, () => got.push(type));
    document.elementFromPoint = () => button;
    turn(true);
    flows[0].callback();
    // The browser gives it to the root while the pictures cover the page.
    press({ clientX: 5, clientY: 6 }, root);
    expect(flows[0].isSkipped).toBe(true);
    root.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 5, clientY: 6 }));
    expect([got, document.activeElement]).toEqual([['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'], button]);
    root.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(got).toHaveLength(5);
  });

  it('after it a press is a press of the browser alone', async () => {
    turn(true);
    flows[0].callback();
    flows[0].finish();
    await settle();
    const under = vi.fn();
    document.elementFromPoint = under;
    press({}, root);
    root.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(under).not.toHaveBeenCalled();
  });
});
