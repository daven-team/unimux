// What stays free of a chat while its browser lies over it: the message field and the questions of the agent. They are not moved
// nor drawn twice; the panel ends where they begin, and follows them as they grow.
import { useLayoutEffect, type RefObject } from 'react';
import { useFrame, useRightPanel } from './rightPanelStore';

/** What stands in the column of a chat: the conversation has no box of its own (agent/chatView.css), its parts count. */
export const partsOf = (view: Element): Element[] =>
  [...view.children].flatMap((child) => (child.matches('.chat-conversation') ? [...child.children] : [child]));

const FOOT = '.chat-dock, .chat-pending';

/** From the bottom of the body of the window to the top of the foot. */
export function footHeightOf(view: Element): number {
  const tops = partsOf(view).filter((part) => part.matches(FOOT)).map((part) => part.getBoundingClientRect()).filter(({ height }) => height > 0).map(({ top }) => top);
  const bottom = (view.closest('.app-body') ?? view).getBoundingClientRect().bottom;
  return tops.length === 0 ? 0 : Math.max(0, Math.round(bottom - Math.min(...tops)));
}

/** Tells the panel where the foot of this chat begins, for as long as the browser lies over it. */
export function useChatFoot(view: RefObject<HTMLElement | null>): void {
  const isOver = useFrame((frame) => frame.foot);
  useLayoutEffect(() => {
    const el = view.current;
    if (!el || !isOver) return undefined;
    const measure = (): void => {
      const footHeight = footHeightOf(el);
      if (useRightPanel.getState().footHeight !== footHeight) useRightPanel.setState({ footHeight });
    };
    const resized = new ResizeObserver(measure);
    const watch = (): void => {
      resized.disconnect();
      for (const one of [el, ...partsOf(el)]) resized.observe(one);
      for (const one of [el, ...el.querySelectorAll(':scope > .chat-conversation')]) changed.observe(one, { childList: true });
      measure();
    };
    const changed = new MutationObserver(watch);
    watch();
    return () => { resized.disconnect(); changed.disconnect(); };
  }, [view, isOver]);
}
