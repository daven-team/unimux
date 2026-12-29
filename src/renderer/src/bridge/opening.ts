// The start screen (1.3.0), from the page's side before the app: the logo of index.html in the middle of the window with its name
// and four faces (openingPlay.ts), until shell/opening.ts uncovers the app. It is part of the bridge script, which runs in <head>
// while the app itself still loads, so the logo is on the screen in the first frame, and it goes away also when the app never comes.
import { PLAY_MS, playOpening } from './openingPlay';
import type { BootInfo } from './transport';

export interface Opening {
  /** Since when the logo is on the screen (performance.now()); not yet drawn without it. */
  since?: number;
  /** Somebody pressed a key or a button: no more waiting. */
  isHurried?: boolean;
  /** Called when that happens. */
  onHurry?: () => void;
  /** What stands around the logo goes; returns its moves. Without it the logo is alone. */
  leave?: () => Animation[];
  /** Takes the start screen away, at any moment and as often as you like. Before the logo is drawn, it never is. */
  end(): void;
}

declare global {
  interface Window {
    /** The start screen, from before its logo is drawn until it goes. */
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
  let limit: ReturnType<typeof setTimeout> | undefined;
  const ears = new AbortController();
  const opening: Opening = {
    end() {
      clearTimeout(limit);
      ears.abort();
      document.getElementById('opening')?.remove();
      delete window.__MC_OPENING__;
    },
  };
  window.__MC_OPENING__ = opening;
  for (const type of ['pointerdown', 'keydown']) {
    window.addEventListener(type, () => {
      opening.isHurried = true;
      opening.onHurry?.();
    }, { capture: true, signal: ears.signal });
  }
  const draw = () => {
    // Drawn already, or the app was faster than the logo: nothing may cover it now.
    if (opening.since !== undefined || window.__MC_OPENING__ !== opening) return;
    const screen = document.getElementById('opening');
    // The page is not read that far yet.
    if (!screen) { requestAnimationFrame(draw); return; }
    screen.style.display = 'grid';
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
      const logo = screen.firstElementChild as HTMLElement;
      opening.leave = playOpening(logo);
      logo.querySelector('img + div')?.animate(BLINK, { delay: PLAY_MS, duration: 560, direction: 'alternate', iterations: Infinity });
    }
    limit = setTimeout(opening.end, OPENING_LIMIT_MS);
    opening.since = performance.now();
    performance.mark('opening-logo');
    onLogo();
  };
  requestAnimationFrame(draw);
  setTimeout(draw, FRAME_WAIT_MS);
}
