/** Which chat a window shows, and what is prepared for its composer. */
import { create } from 'zustand';
import type { DraftThread } from './composerContent';

export interface AgentUi {
  visibleThreadId: string | null;
  /** The thread that starts with the first message, while no thread is shown. */
  draft: DraftThread | null;
  /** The project whose new agent is being made in the place of the chat (`catalog/newAgentStore.ts`). */
  newAgentIn: string | null;
  /** The agent a new thread is for. */
  selectedAgentRef: string | null;
  /** A chat was opened and the right panel has not made room for it yet. */
  isChatWanted: boolean;
  /** A text prepared for the composer of `key` (a thread id or `draftKey`). */
  composerSeed: { key: string; text: string } | null;
  /** Agents the user has just removed, while their chats go to the archive: the list does not show them any more. */
  leavingAgents: readonly string[];
}

export const useAgentUi = create<AgentUi>(() => ({
  visibleThreadId: null, draft: null, newAgentIn: null, selectedAgentRef: null, isChatWanted: false, composerSeed: null, leavingAgents: [],
}));
