/** The right panel where there is no room for it beside the chat: it lies over the chat and gives way to it. */
import { useEffect, useLayoutEffect } from 'react';
import { isTypingInRight, revealWork, setChatOpen } from '../shell/rightPanelStore';
import { useAgentUi, useIsChatInFront } from './agentUi';
import { focusComposer } from './focusComposer';

/** Tells the frame that a chat is open, and makes room for one that was opened, but never takes away the field the user is typing in. */
export function useChatInFrame(isOpen: boolean): void {
  // Before the paint: the tabs of the panel are those of the chat at once.
  const threadId = useAgentUi((ui) => ui.visibleThreadId);
  useLayoutEffect(() => {
    setChatOpen(isOpen, isOpen ? threadId : null);
    return () => setChatOpen(false);
  }, [isOpen, threadId]);
  const isChatWanted = useAgentUi((ui) => ui.isChatWanted);
  const isInFront = useIsChatInFront();
  // Behind another screen nothing covers the chat yet, so this waits until it is back in front.
  useEffect(() => {
    if (!isChatWanted || !isInFront) return;
    useAgentUi.setState({ isChatWanted: false });
    if (!isTypingInRight()) revealWork(focusComposer);
  }, [isChatWanted, isInFront]);
}
