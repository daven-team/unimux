// The start screen (1.3.0), from the page's side before the app: the logo of index.html alone in the middle of the window until
// shell/opening.ts uncovers the app. It is part of the bridge script, which runs in <head> while the app itself still loads, so
// the logo is on the screen in the first frame, and it goes away also when the app never comes.
import type { BootInfo } from './transport';

export interface Opening {
  /** Since when the logo is on the screen (performance.now()). */
  readonly since: number;
  /** Takes the start screen away, at any moment and as often as you like. */
  end(): void;
}

declare global {
  interface Window {
    /** The start screen that is up; there is none before it and after it. */
    __MC_OPENING__?: Opening;
  }
}

/** The last resort: whatever happened to the app, the logo does not stay longer than this. */
export const OPENING_LIMIT_MS = 10_000;
/** A window that draws no frames before it is on the screen gets its logo without waiting for one. */
const FRAME_WAIT_MS = 250;

/** The cursor in the logo blinks like one that waits for you. The box over it only fades, so it goes on while the app loads. */
const BLINK: Keyframe[] = [{ opacity: 0 }, { opacity: 0, offset: .35 }, { opacity: 1, offset: .65 }, { opacity: 1 }];

/** `onLogo`: the logo is drawn, so the window can come up. A page that loads again has the app back at once, without it. */
export function startOpening(boot: BootInfo, onLogo: () => void): void {
  const [navigation] = performance.getEntriesByType('navigation') as PerformanceNavigationTiming[];
  if (!boot.opening || navigation?.type === 'reload' || location.search !== '') {
    document.addEventListener('DOMContentLoaded', () => document.getElementById('opening')?.remove(), { once: true });
    return;
  }
  const draw = () => {
    if (window.__MC_OPENING__) return;
    const screen = document.getElementById('opening');
    // The page is not read that far yet.
    if (!screen) { requestAnimationFrame(draw); return; }
    screen.style.display = 'grid';
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
      screen.querySelector('img + div')?.animate(BLINK, { duration: 560, direction: 'alternate', iterations: Infinity });
    }
    const end = () => {
      clearTimeout(limit);
      screen.remove();
      delete window.__MC_OPENING__;
    };
    const limit = setTimeout(end, OPENING_LIMIT_MS);
    window.__MC_OPENING__ = { since: performance.now(), end };
    performance.mark('opening-logo');
    onLogo();
  };
  requestAnimationFrame(draw);
  setTimeout(draw, FRAME_WAIT_MS);
}
