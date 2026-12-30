/** The right panel where there is no room for it beside the chat: it lies over the chat and gives way to it. */
import { useEffect, useLayoutEffect } from 'react';
import { isGroupChat } from '../../../shared/conductor';
import { isTypingInRight, revealWork, setChatOpen, useRightPanel } from '../shell/rightPanelStore';
import { useAgentUi, useIsChatInFront } from './agentUi';
import { useAllChannels } from './channelIndex';
import { focusComposer } from './focusComposer';
import { useThread } from './threadIndex';

/** Tells the frame that a chat is open, and whether it is that of a group, and makes room for one that was opened, but never takes away the field the user is typing in. */
export function useChatInFrame(isOpen: boolean): void {
  // Before the paint: the tabs of the panel are those of the chat at once.
  const threadId = useAgentUi((ui) => ui.visibleThreadId);
  useLayoutEffect(() => {
    setChatOpen(isOpen, isOpen ? threadId : null);
    return () => setChatOpen(false);
  }, [isOpen, threadId]);
  const thread = useThread(threadId);
  const isOfGroup = useAllChannels(isOpen).some((channel) => thread && isGroupChat(thread, channel));
  useLayoutEffect(() => {
    useRightPanel.setState({ isGroupChat: isOfGroup });
    return () => useRightPanel.setState({ isGroupChat: false });
  }, [isOfGroup]);
  const isChatWanted = useAgentUi((ui) => ui.isChatWanted);
  const isInFront = useIsChatInFront();
  // Behind another screen nothing covers the chat yet, so this waits until it is back in front.
  useEffect(() => {
    if (!isChatWanted || !isInFront) return;
    useAgentUi.setState({ isChatWanted: false });
    if (!isTypingInRight()) revealWork(focusComposer);
  }, [isChatWanted, isInFront]);
}
