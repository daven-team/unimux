// A new theme flows out over the window from where it was chosen: the old picture stays, and the new one shows in a circle that grows,
// with a soft edge (the rules are in tokens.css). It is poured, not blown up: quick, and soft at its end.
// The browser may draw a frame with its new theme before the page hears of it. So the page never follows it by itself: the block of the
// light colours in tokens.css is switched by hand, always, and a new theme is put on only when the picture of the old one is taken.
// Never in the pages of the desktop: they are small and transparent, and change at once.
import type { ThemeName } from '../../../shared/appearance';
import { isWindowShown, onWindowShown } from '../windowShown';
import { carryThemes } from './theme';

const LIGHT = '(prefers-color-scheme: light)';
export const FLOW_MS = 450;
const POUR = 'cubic-bezier(.4, 0, .2, 1)';
/** The class under which the rules of tokens.css hold. */
const FLOWING = 'is-theme-flowing';
/** A change this soon after a press or a key comes from there. */
const FROM_MS = 1000;
/** It waits for this many calm frames in a row, but not for long: terminals draw all their letters anew. */
const CALM = 3;
const CALM_MS = 20;
const WAIT_MS = 400;
/** Both pictures take a few frames. While a window changes its size the browser may lose them, and then it draws nothing for 4 seconds. */
const PICTURES_MS = 600;
const PRESS = ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'];
const TAKES_KEYS = 'a[href], button, input, select, textarea, [tabindex], [contenteditable="true"]';

type Point = { x: number; y: number };
let last: Point & { at: number } | null = null;
let running: ViewTransition | null = null;

function middle(el: Element): Point {
  const { left, top, width, height } = el.getBoundingClientRect();
  return { x: left + width / 2, y: top + height / 2 };
}

function watchHands(): void {
  addEventListener('pointerdown', (e) => { last = { x: e.clientX, y: e.clientY, at: performance.now() }; }, true);
  addEventListener('keydown', () => {
    const el = document.activeElement;
    last = el && el !== document.body ? { ...middle(el), at: performance.now() } : null;
  }, true);
}

/** What the user touched last, else the logo: Windows changed the theme, or another window of the app. */
function from(): Point {
  if (last && performance.now() - last.at < FROM_MS) return last;
  const logo = document.querySelector('.brand-mark');
  return logo ? middle(logo) : { x: 0, y: 0 };
}

/** The mask was never seen on macOS, so there the change is made at once. */
const mayFlow = (): boolean => typeof document.startViewTransition === 'function' && window.mc.platform === 'win32' && isWindowShown()
  && !document.getElementById('opening') && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** The rules of the light theme. They are found once: a block that is switched by hand no longer says what it is for. */
const lightBlocks = (): CSSMediaRule[] => [...document.styleSheets].flatMap((sheet) => {
  try {
    return [...sheet.cssRules].filter((rule): rule is CSSMediaRule => rule instanceof CSSMediaRule && rule.media.mediaText === LIGHT);
  } catch { return []; }
});

/** The way to put a theme on the page, with the fields and scrollbars of the browser. */
function wardrobe(): (theme: ThemeName) => void {
  const blocks = lightBlocks();
  return (theme) => {
    for (const block of blocks) block.media.mediaText = theme === 'light' ? 'all' : 'not all';
    document.documentElement.style.colorScheme = theme;
  };
}

/** While its pictures cover the page the browser gives every press to the root: a hand ends the flow, and its press goes to what lies there. */
function yieldToHands(own: ViewTransition, over: AbortSignal): void {
  addEventListener('pointerdown', (press) => {
    own.skipTransition();
    if (press.button !== 0) return;
    addEventListener('click', (e) => {
      if (e.target !== document.documentElement) return;
      const hit = document.elementFromPoint(e.clientX, e.clientY);
      if (!hit) return;
      hit.closest<HTMLElement>(TAKES_KEYS)?.focus({ preventScroll: true });
      const how = { bubbles: true, cancelable: true, composed: true, detail: 1, clientX: e.clientX, clientY: e.clientY, ctrlKey: e.ctrlKey, shiftKey: e.shiftKey, altKey: e.altKey, metaKey: e.metaKey };
      // The whole of it: a menu opens when the button goes down.
      for (const type of PRESS) hit.dispatchEvent(type.startsWith('pointer') ? new PointerEvent(type, { ...how, isPrimary: true }) : new MouseEvent(type, how));
    }, { capture: true, once: true });
  }, { capture: true, once: true, signal: over });
}

/** Resolves when the page draws quickly again. */
const calm = (): Promise<void> => new Promise((done) => {
  const start = performance.now();
  let before = 0;
  let count = 0;
  const look = (now: number): void => {
    count = before && now - before < CALM_MS ? count + 1 : 0;
    before = now;
    if (count >= CALM || performance.now() - start > WAIT_MS) done(); else requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
});

async function pour({ x, y }: Point): Promise<void> {
  const root = document.documentElement;
  const edge = parseFloat(getComputedStyle(root).getPropertyValue('--flow-edge')) || 0;
  const far = Math.ceil(Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y)) + edge);
  const circle = root.animate({ '--flow-r': ['0px', `${far}px`] } as PropertyIndexedKeyframes, { duration: FLOW_MS, easing: POUR, pseudoElement: '::view-transition-new(root)', fill: 'both' });
  circle.pause();
  await calm();
  // For scripts/verify-theme.mjs.
  performance.mark('theme-flow');
  circle.play();
  await circle.finished;
  performance.mark('theme-flow-end');
}

/** `change` puts the new theme on the page: when the old picture is taken, or at once where nothing may move. */
function flowTheme(change: () => void): void {
  running?.skipTransition();
  if (!mayFlow()) { change(); return; }
  const root = document.documentElement;
  const start = from();
  let isChanged = false;
  const makeChange = (): void => {
    if (isChanged) return;
    isChanged = true;
    change();
  };
  root.classList.add(FLOWING);
  root.style.setProperty('--flow-at', `${start.x}px ${start.y}px`);
  const end = (): void => {
    makeChange();
    root.classList.remove(FLOWING);
    root.style.removeProperty('--flow-at');
  };
  let own: ViewTransition;
  try { own = document.startViewTransition(makeChange); } catch { end(); return; }
  running = own;
  const over = new AbortController();
  yieldToHands(own, over.signal);
  const unwatch = onWindowShown((isShown) => { if (!isShown) own.skipTransition(); });
  const late = setTimeout(() => {
    own.skipTransition();
    makeChange();
  }, PICTURES_MS);
  own.ready.then(() => { clearTimeout(late); return pour(start); }).then(() => own.skipTransition(), () => undefined);
  const finish = (): void => {
    over.abort();
    unwatch();
    clearTimeout(late);
    if (running === own) { running = null; end(); } else makeChange();
  };
  own.finished.then(finish, finish);
}

/** Once, at the start of a window. */
export function flowThemes(): void {
  watchHands();
  carryThemes(flowTheme, wardrobe());
}
