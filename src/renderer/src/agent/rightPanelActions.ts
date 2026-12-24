/** Closing the panel beside the chat, which in a narrow view lies over the chat (ui/coveringPane.ts). */
import { useAgentUi } from './agentUi';

/** Closes the panel; `then` moves the focus in the next frame, when the chat is no longer under it. */
export function closePanel(then: () => void): void {
  useAgentUi.setState({ rightPanel: null });
  requestAnimationFrame(then);
}

/** Closes a panel that hides the chat, after something was put in the chat; beside the chat it stays. */
export function revealChat(then: () => void): void {
  if (useAgentUi.getState().isChatCovered) closePanel(then);
}
