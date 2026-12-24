// A pane beside the main content (the details of SSH, the panel of a chat). Where there is no room for both, a container query
// of its stylesheet lays the pane over the content and hides what is under it with `visibility`: the content keeps its size
// and its scroll position, and the keyboard and screen readers do not get lost in it.
import { useEffect, type RefObject } from 'react';

/** On the button that closes the pane. */
export const PANE_CLOSE = { 'data-pane-close': '' };

/** Whether the pane lies over the content before it. */
export function isCovering(pane: Element | null): boolean {
  const content = pane?.previousElementSibling;
  return !!content && getComputedStyle(content).visibility === 'hidden';
}

/** When a pane that covers its content opens or shows another item (`shown`), a focus left under it goes to its close button. */
export function useCoveringPane(pane: RefObject<HTMLElement | null>, shown: string | null): void {
  useEffect(() => {
    const active = document.activeElement;
    if (shown === null || !isCovering(pane.current)) return;
    if (active && active !== document.body && !pane.current!.previousElementSibling!.contains(active)) return;
    pane.current!.querySelector<HTMLElement>('[data-pane-close]')?.focus();
  }, [pane, shown]);
}
