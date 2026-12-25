/** The right panel where there is no room for it beside the chat: it lies over the chat and gives way to it. */
import { useEffect, useLayoutEffect } from 'react';
import { frameNow, hideRight, isTypingInRight, setChatOpen } from '../shell/rightPanelStore';
import { useAgentUi, useIsChatInFront } from './agentUi';
import { focusComposer } from './focusComposer';

/** Puts a panel away that hides the chat, after something was put in the chat; beside the chat it stays. `then` moves the focus once the chat is no longer under it. */
export function revealChat(then: () => void): void {
  if (!frameNow().over) return;
  hideRight();
  requestAnimationFrame(then);
}

/** Tells the frame that a chat is open, and makes room for one that was opened, but never takes away the field the user is typing in. */
export function useChatInFrame(isOpen: boolean): void {
  // Before the paint: the tabs of the panel are those of the chat at once.
  useLayoutEffect(() => {
    setChatOpen(isOpen);
    return () => setChatOpen(false);
  }, [isOpen]);
  const isChatWanted = useAgentUi((ui) => ui.isChatWanted);
  const isInFront = useIsChatInFront();
  // Behind another screen nothing covers the chat yet, so this waits until it is back in front.
  useEffect(() => {
    if (!isChatWanted || !isInFront) return;
    useAgentUi.setState({ isChatWanted: false });
    if (!isTypingInRight()) revealChat(focusComposer);
  }, [isChatWanted, isInFront]);
}
