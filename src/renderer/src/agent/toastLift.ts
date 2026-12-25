/** Toasts stand at the bottom right of the window (ui/Toast.css), where a chat has the button that sends. While the user sees a
 *  chat they stand above its composer, and above the request over that one: its answers must stay free too. */
import { useLayoutEffect, type RefObject } from 'react';
import { useFrame } from '../shell/rightPanelStore';
import { useIsChatSeen } from './agentUi';

/** A composer in the middle of a chat that has not begun leaves room for the toasts under it. */
const ROOM = 160;

/** What stands in the column of the chat: the conversation has no box of its own (chatView.css), its parts count. */
const partsOf = (view: Element): Element[] =>
  [...view.children].flatMap((child) => (child.matches('.chat-conversation') ? [...child.children] : [child]));

/** `view`: the chat, with the composer and the requests in it. */
export function useToastLift(view: RefObject<HTMLElement | null>): void {
  const isSeen = useIsChatSeen();
  const isCovered = useFrame((frame) => frame.over);
  useLayoutEffect(() => {
    const el = view.current;
    if (!el || !isSeen || isCovered) return undefined;
    const { style } = document.documentElement;
    const measure = (): void => {
      const boxes = partsOf(el).filter((part) => part.matches('.chat-dock, .chat-pending'))
        .map((part) => part.getBoundingClientRect()).filter(({ height }) => height > 0);
      const isLow = boxes.some(({ bottom }) => window.innerHeight - bottom < ROOM);
      const lift = isLow ? `${Math.round(window.innerHeight - Math.min(...boxes.map(({ top }) => top)))}px` : '0px';
      if (style.getPropertyValue('--toast-lift') !== lift) style.setProperty('--toast-lift', lift);
    };
    // Whatever moves the composer changes the size of the chat or of something in it.
    const resized = new ResizeObserver(measure);
    const watch = (): void => {
      resized.disconnect();
      for (const one of [el, ...partsOf(el)]) resized.observe(one);
      for (const one of [el, ...el.querySelectorAll(':scope > .chat-conversation')]) changed.observe(one, { childList: true });
      measure();
    };
    const changed = new MutationObserver(watch);
    watch();
    return () => {
      resized.disconnect();
      changed.disconnect();
      style.removeProperty('--toast-lift');
    };
  }, [view, isSeen, isCovered]);
}
