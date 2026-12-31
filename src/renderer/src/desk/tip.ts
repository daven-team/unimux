/**
 * The name of what the pointer rests on, beside the dock and never on it. The window is cut to the dock, so Rust hears where the
 * line lies and leaves it in the window.
 */
import type { DockWord } from '../../../shared/desk';
import { run } from './reveal';
import { say } from './surface';

const RESTS_MS = 350;
/** The next one comes at once for so long. */
const WARM_MS = 400;
/** Between the line and the dock, and the ends of the window. */
const GAP_PX = 8;
const END_PX = 2;
/** Until the window has room for it. */
const ROOM_MS = 50;

const tell = (word: DockWord): void => say(word);

/** `mayShow`: whether there is room beside the dock now. */
export function tips(tip: HTMLElement, root: HTMLElement, mayShow: () => boolean): { hide(): void; follow(): void } {
  let owner: HTMLElement | null = null;
  let timer: number | undefined;
  let goneAt = -Infinity;

  const hide = (): void => {
    window.clearTimeout(timer);
    owner = null;
    if (tip.hidden) return;
    tip.hidden = true;
    goneAt = performance.now();
    tell({ what: 'tip' });
  };
  const show = (): void => {
    const text = owner?.getAttribute('aria-label');
    if (!owner?.isConnected || !text || !mayShow()) return;
    tip.textContent = text;
    tip.hidden = false;
    const [at, size] = [owner.getBoundingClientRect(), tip.getBoundingClientRect()];
    const [width, height] = [Math.ceil(size.width), Math.ceil(size.height)];
    const isLeft = document.body.classList.contains('is-left');
    const x = isLeft ? at.right + GAP_PX : at.left - GAP_PX - width;
    const last = Math.max(END_PX, document.documentElement.clientHeight - height - END_PX);
    const y = Math.min(last, Math.max(END_PX, at.top + (at.height - height) / 2));
    const [left, top] = [Math.round(x), Math.round(y)];
    tip.style.left = `${left}px`;
    tip.style.top = `${top}px`;
    tell({ what: 'tip', box: [left, top, width, height] });
    run(tip, [{ opacity: 0 }, { opacity: 1 }], { duration: 100, delay: ROOM_MS, fill: 'backwards' });
  };

  root.addEventListener('pointerover', ({ target }) => {
    const over = (target as Element).closest<HTMLElement>('button');
    if (over === owner) return;
    hide();
    owner = over;
    if (!over) return;
    if (performance.now() - goneAt < WARM_MS) show();
    else timer = window.setTimeout(show, RESTS_MS);
  });
  for (const event of ['pointerleave', 'pointerdown', 'contextmenu'] as const) root.addEventListener(event, hide);
  return {
    hide,
    /** After every view: it says what is true now, or goes with the face it was for. */
    follow: () => {
      if (tip.hidden) return;
      if (!owner?.isConnected || !mayShow()) hide();
      else if (tip.textContent !== owner.getAttribute('aria-label')) show();
    },
  };
}
