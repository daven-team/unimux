// The end of the start screen (1.3.0, bridge/opening.ts): the app is there, so the logo glides into its place at the left end of
// the title bar while the app comes in around it, the edges first and the middle last. Only transform and opacity move, so nothing
// is laid out again and the compositor carries it while the terminals start.
import type { Opening } from '../bridge/opening';
import { isWindowShown, onWindowShown } from '../windowShown';

/** Everybody on the start screen is there after so long (bridge/openingPlay.ts); it stays till then, also when the app is faster. */
export const LOGO_MIN_MS = 800;
/** Where the logo is alone and still, it is no flash either. */
export const LOGO_CALM_MS = 300;
export const UNCOVER_MS = 460;
/** Somebody has something to do: the app is there at once. */
export const HURRY_MS = 100;
/** A part of the app whose code is still on its way holds the logo no longer than this. */
export const CONTENT_WAIT_MS = 1500;
const FADE_MS = 200;
const FRAME_WAIT_MS = 250;
/** The logo starts gently and lands softly; the parts of the app only land. */
const GLIDE = 'cubic-bezier(.6, 0, .15, 1)';
const LAND = 'cubic-bezier(.2, .8, .2, 1)';

/** Where the logo lands: the title bar, or the card of the language screen. */
export const LANDINGS = '.brand-mark img, .language-card img';
/** What comes in, from where, and from when to when: the frame from its edges, then the sheet in it, which is one page. */
export const PARTS: readonly { parts: string; from?: string; delay: number; duration: number }[] = [
  { parts: '.titlebar', from: 'translateY(-12px)', delay: 60, duration: 300 },
  { parts: '.rail', from: 'translateX(-24px)', delay: 90, duration: 320 },
  { parts: '.tool-strip', from: 'translateX(24px)', delay: 90, duration: 320 },
  { parts: '.statusbar', from: 'translateY(12px)', delay: 130, duration: 300 },
  { parts: '.side-panel, .main, .right-panel-place, .language-setup', delay: 120, duration: 340 },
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
  let isDue = false;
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
    const { done, all } = uncover(document.getElementById('opening')!, opening);
    moves = all;
    done.finished.then(finish, finish);
  };
  const begin = () => {
    if (isDue) return;
    isDue = true;
    requestAnimationFrame(start);
  };
  // A hand is worth more than the play: before the app comes in it comes at once, and on its way in it is all there.
  opening.onHurry = () => (moves.length > 0 ? finish() : begin());
  const stays = opening.leave ? LOGO_MIN_MS : LOGO_CALM_MS;
  setTimeout(begin, opening.isHurried ? 0 : Math.max(0, opening.since + stays - performance.now()));
}

function uncover(screen: HTMLElement, { isHurried, leave }: Opening): { done: Animation; all: Animation[] } {
  // The app has the pointer from the first moment.
  screen.style.pointerEvents = 'none';
  // What it had around it stands before it.
  const logo = screen.lastElementChild as HTMLElement;
  const landing = document.querySelector<HTMLElement>(LANDINGS);
  const to = landing?.getBoundingClientRect();
  if (isHurried || !leave || !landing || !to?.width || matchMedia('(prefers-reduced-motion: reduce)').matches) {
    const done = screen.animate([{ opacity: 1 }, { opacity: 0 }], { duration: isHurried ? HURRY_MS : FADE_MS, fill: 'forwards' });
    return { done, all: [done] };
  }
  const from = logo.getBoundingClientRect();
  const done = logo.animate(
    [{ transform: 'none' }, { transform: `translate(${to.left - from.left}px, ${to.top - from.top}px) scale(${to.width / from.width})` }],
    { duration: UNCOVER_MS, easing: GLIDE, fill: 'forwards' },
  );
  const all = [
    done,
    ...leave(),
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
