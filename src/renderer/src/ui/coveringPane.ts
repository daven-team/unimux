// A pane beside the main content (the details of SSH, the panel of a chat). Where there is no room for both, a container query
// of its stylesheet lays the pane over the content and hides what is under it with `visibility`: the content keeps its size
// and its scroll position, and the keyboard and screen readers do not get lost in it.
import { useEffect, useRef, type RefObject } from 'react';

/** On the button that closes the pane. */
export const PANE_CLOSE = { 'data-pane-close': '' };

/** Whether the pane lies over the content before it. */
export function isCovering(pane: Element | null): boolean {
  const content = pane?.previousElementSibling;
  return !!content && getComputedStyle(content).visibility === 'hidden';
}

/** Moves a focus that is under the pane, or that was lost with what it hid, to the close button. */
function takeFocus(pane: HTMLElement): void {
  const active = document.activeElement;
  if (active && active !== document.body && !pane.previousElementSibling!.contains(active)) return;
  pane.querySelector<HTMLElement>('[data-pane-close]')?.focus();
}

/** Looks after the focus when the pane begins to cover its content: it opens, shows another item (`shown`), or the room for
 *  both is gone while it is open. `onCover` hears when that begins and ends. */
export function useCoveringPane(pane: RefObject<HTMLElement | null>, shown: string | null, onCover?: (isCovered: boolean) => void): void {
  const report = useRef(onCover);
  report.current = onCover;
  useEffect(() => {
    const el = pane.current;
    if (shown === null || !el) return;
    let isCovered = false;
    const look = (): void => {
      if (isCovering(el) === isCovered) return;
      isCovered = !isCovered;
      report.current?.(isCovered);
      if (isCovered) takeFocus(el);
    };
    look();
    // A view that went to the background has no width: it comes back as it was.
    const observer = new ResizeObserver(([entry]) => { if (entry.contentRect.width > 0) look(); });
    observer.observe(el.parentElement!);
    return () => {
      observer.disconnect();
      if (isCovered) report.current?.(false);
    };
  }, [pane, shown]);
}
