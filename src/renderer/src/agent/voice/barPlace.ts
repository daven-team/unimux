/** Where the bar of a conversation stands: over the message field of its chat while that chat is on the screen, else at the bottom of
 *  the window. It is one element that goes from place to place, so nothing in it begins again, and what has the focus keeps it. */
import { create } from 'zustand';

/** `isInChat`: over the message field. */
export const useBarPlace = create<{ isInChat: boolean }>(() => ({ isInChat: false }));

let box: HTMLElement | null = null;
let inChat: HTMLElement | null = null;
let atBottom: HTMLElement | null = null;
let isOnTheWay = false;

/** The element the bar is drawn into. */
export function barBox(): HTMLElement {
  if (!box) {
    box = document.createElement('div');
    box.className = 'voice-box';
  }
  return box;
}

/** What the browser takes from an element on its way (the focus, the pointer) is no act of the user. */
export const isBarMoving = (): boolean => isOnTheWay;

type Place = HTMLElement & { moveBefore?(node: Node, before: Node | null): void };

function settle(): void {
  const to: Place | null = inChat ?? atBottom;
  const bar = barBox();
  if (to && bar.parentElement !== to) {
    const { activeElement } = document;
    isOnTheWay = true;
    try {
      // Not in WebKit, and only from one place on the page to another.
      if (to.moveBefore && bar.isConnected && to.isConnected) to.moveBefore(bar, null);
      else to.append(bar);
      if (activeElement instanceof HTMLElement && bar.contains(activeElement) && document.activeElement !== activeElement) activeElement.focus({ preventScroll: true });
    } finally {
      isOnTheWay = false;
    }
  }
  useBarPlace.setState({ isInChat: inChat !== null });
}

/** Refs of the two places. React lets go of an element before it takes it off the page, so the bar has left it by then. */
export function takeInChat(el: HTMLElement | null): void {
  inChat = el;
  settle();
}
export function takeAtBottom(el: HTMLElement | null): void {
  atBottom = el;
  settle();
}
