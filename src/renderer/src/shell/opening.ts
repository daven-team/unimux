// The end of the start screen (1.3.0, bridge/opening.ts): the app is there, so the logo glides into its place at the left end of
// the title bar while the app comes in around it, the edges first and the middle last. Only transform and opacity move, so nothing
// is laid out again and the compositor carries it while the terminals start.
import { isWindowShown, onWindowShown } from '../windowShown';

/** The logo is no flash: it stays this long after its first frame, also when the app is faster. */
export const LOGO_MIN_MS = 600;
export const UNCOVER_MS = 600;
/** A part of the app whose code is still on its way holds the logo no longer than this. */
export const CONTENT_WAIT_MS = 1500;
const FADE_MS = 200;
const FRAME_WAIT_MS = 250;
/** The logo starts gently and lands softly; the parts of the app only land. */
const GLIDE = 'cubic-bezier(.6, 0, .15, 1)';
const LAND = 'cubic-bezier(.2, .8, .2, 1)';

/** Where the logo lands: the title bar, or the card of the language screen. */
export const LANDINGS = '.brand-mark img, .language-card img';
/** What comes in, from where, and from when to when. */
export const PARTS: readonly { parts: string; from?: string; delay: number; duration: number }[] = [
  { parts: '.titlebar', from: 'translateY(-12px)', delay: 80, duration: 360 },
  { parts: '.sidebar', from: 'translateX(-24px)', delay: 140, duration: 360 },
  { parts: '.tool-strip, .right-panel-place', from: 'translateX(24px)', delay: 140, duration: 360 },
  { parts: '.statusbar', from: 'translateY(12px)', delay: 200, duration: 340 },
  { parts: '.main, .language-setup', delay: 260, duration: 340 },
];

let isUncovering = false;
let tellDone!: () => void;
const done = new Promise<void>((resolve) => { tellDone = resolve; });
let loading = 0;

/** A screen that loads on demand is on the page and still empty (LazyScreen); returns what to call when it is there or failed. */
export function contentLoads(): () => void {
  loading++;
  return () => { loading--; };
}

/** When the start screen is gone, or there was none and the app is drawn: what opens by itself comes after it. */
export const openingDone = (): Promise<void> => done;

/** Without a start screen the window waits for the app: it comes up once this is drawn, never empty. */
function tellDrawn(): void {
  let isTold = false;
  const tell = () => {
    if (isTold) return;
    isTold = true;
    window.mc.startupMark?.('app-drawn');
    tellDone();
  };
  requestAnimationFrame(() => requestAnimationFrame(tell));
  // A window that draws no frames before it is on the screen.
  setTimeout(tell, FRAME_WAIT_MS);
}

/** The app is on the page (or what stands in for it): the start screen goes, if there is one, once the screens in it are there. */
export function uncoverApp(): void {
  const opening = window.__MC_OPENING__;
  if (isUncovering) return;
  if (!opening) { tellDrawn(); return; }
  // The app was faster than the first frame: no logo.
  if (opening.since === undefined) { opening.end(); tellDrawn(); return; }
  isUncovering = true;
  performance.mark('opening-ready');
  const waitsUntil = performance.now() + CONTENT_WAIT_MS;
  let moves: Animation[] = [];
  let isOver = false;
  const finish = () => {
    if (isOver) return;
    isOver = true;
    unwatch();
    opening.end();
    for (const move of moves) move.cancel();
    performance.mark('opening-end');
    tellDone();
  };
  // Nothing of it is left for later: a window that goes away comes back with the app.
  const unwatch = onWindowShown((shown) => { if (!shown) finish(); });
  if (!isWindowShown()) { finish(); return; }
  const start = () => {
    // Hidden in the meantime, or it took longer than the start screen may stay.
    if (isOver || window.__MC_OPENING__ !== opening) { finish(); return; }
    if (loading > 0 && performance.now() < waitsUntil) { requestAnimationFrame(start); return; }
    performance.mark('opening-uncover');
    const { done, all } = uncover(document.getElementById('opening')!);
    moves = all;
    done.finished.then(finish, finish);
  };
  setTimeout(() => requestAnimationFrame(start), Math.max(0, opening.since + LOGO_MIN_MS - performance.now()));
}

function uncover(screen: HTMLElement): { done: Animation; all: Animation[] } {
  // The app has the pointer from the first moment.
  screen.style.pointerEvents = 'none';
  const logo = screen.firstElementChild as HTMLElement;
  const landing = document.querySelector<HTMLElement>(LANDINGS);
  const to = landing?.getBoundingClientRect();
  if (!landing || !to?.width || matchMedia('(prefers-reduced-motion: reduce)').matches) {
    const done = screen.animate([{ opacity: 1 }, { opacity: 0 }], { duration: FADE_MS, fill: 'forwards' });
    return { done, all: [done] };
  }
  const from = logo.getBoundingClientRect();
  const done = logo.animate(
    [{ transform: 'none' }, { transform: `translate(${to.left - from.left}px, ${to.top - from.top}px) scale(${to.width / from.width})` }],
    { duration: UNCOVER_MS, easing: GLIDE, fill: 'forwards' },
  );
  const all = [
    done,
    // The logo is not there twice: the one of the app shows when this one has landed on it.
    landing.animate([{ opacity: 0 }, { opacity: 0 }], { duration: UNCOVER_MS, fill: 'forwards' }),
  ];
  // The cursor stops blinking, from wherever it is.
  const cover = logo.querySelector('img + div')?.animate([{ opacity: 0 }], { duration: 120, fill: 'forwards' });
  if (cover) all.push(cover);
  for (const { parts, from: transform, delay, duration } of PARTS) {
    const start = transform ? { opacity: 0, transform } : { opacity: 0 };
    const end = transform ? { opacity: 1, transform: 'none' } : { opacity: 1 };
    for (const part of document.querySelectorAll(parts)) all.push(part.animate([start, end], { delay, duration, easing: LAND, fill: 'backwards' }));
  }
  // The parts are invisible from here on, so what covered them can go: the window has the same colour.
  screen.style.background = 'none';
  return { done, all };
}
