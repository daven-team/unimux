// Toasts stand at the bottom right, where a form, a table and a dialog have the buttons a person needs. The row that holds them
// says so with `data-keeps-clear`, and while a toast shows, the toasts end above the highest one they would cover.
import { useLayoutEffect, type RefObject } from 'react';

/** A row that ends higher than this over the edge of the window leaves room for the toasts under it. */
const ROOM = 160;
/** What stands under the toasts may change while one shows: a dialog opens, a panel closes. */
const LOOK_MS = 200;
const CONTROLS = 'button, input, select, textarea, a[href]';

const isShown = (el: Element): boolean => el.checkVisibility?.({ visibilityProperty: true }) !== false && !el.closest('[inert]');

/** How far above the bottom edge a column that begins at `left` has to end (px). */
export function liftOver(left: number): number {
  let lift = 0;
  for (const foot of document.querySelectorAll('[data-keeps-clear]')) {
    const { top, bottom, right, height } = foot.getBoundingClientRect();
    if (height === 0 || right <= left || top >= window.innerHeight || window.innerHeight - bottom >= ROOM) continue;
    if (foot.querySelector(CONTROLS) && isShown(foot)) lift = Math.max(lift, window.innerHeight - top);
  }
  return Math.round(lift);
}

/** `isHeld`: the user is reading one, which must not move from under the pointer. */
export function useClearOfFeet(column: RefObject<HTMLElement | null>, rows: readonly unknown[], isHeld: () => boolean): void {
  useLayoutEffect(() => {
    const el = column.current;
    if (!el || rows.length === 0) return undefined;
    const place = (): void => {
      if (!isHeld()) el.style.setProperty('--toast-foot', `${liftOver(el.getBoundingClientRect().left)}px`);
    };
    place();
    const timer = setInterval(place, LOOK_MS);
    window.addEventListener('resize', place);
    return () => { clearInterval(timer); window.removeEventListener('resize', place); };
  });
}
