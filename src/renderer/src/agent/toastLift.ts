/** Toasts stand at the bottom right of the window (ui/Toast.css), where a chat has the button that sends. While the user sees a
 *  chat they stand above its composer, and above the request over that one: its answers must stay free too. */
import { useLayoutEffect, type RefObject } from 'react';
import { useAgentUi, useIsChatSeen } from './agentUi';

/** A composer in the middle of a chat that has not begun leaves room for the toasts under it. */
const ROOM = 160;

/** `view`: the chat, with the composer and the requests among its children. */
export function useToastLift(view: RefObject<HTMLElement | null>): void {
  const isSeen = useIsChatSeen();
  const isCovered = useAgentUi((ui) => ui.isChatCovered);
  useLayoutEffect(() => {
    const el = view.current;
    if (!el || !isSeen || isCovered) return undefined;
    const { style } = document.documentElement;
    const measure = (): void => {
      const boxes = [...el.children].filter((child) => child.matches('.chat-dock, .chat-pending'))
        .map((child) => child.getBoundingClientRect()).filter(({ height }) => height > 0);
      const isLow = boxes.some(({ bottom }) => window.innerHeight - bottom < ROOM);
      const lift = isLow ? `${Math.round(window.innerHeight - Math.min(...boxes.map(({ top }) => top)))}px` : '0px';
      if (style.getPropertyValue('--toast-lift') !== lift) style.setProperty('--toast-lift', lift);
    };
    // Whatever moves the composer changes the size of the chat or of something in it.
    const resized = new ResizeObserver(measure);
    const watch = (): void => {
      resized.disconnect();
      for (const one of [el, ...el.children]) resized.observe(one);
      measure();
    };
    const changed = new MutationObserver(watch);
    changed.observe(el, { childList: true });
    watch();
    return () => {
      resized.disconnect();
      changed.disconnect();
      style.removeProperty('--toast-lift');
    };
  }, [view, isSeen, isCovered]);
}
