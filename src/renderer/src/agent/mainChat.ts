/** The main chat of an agent: the one its row opens. All the others are threads. */
import type { ChatThread } from '../../../shared/chat';
import { mainChatIn, mainChatOf } from '../../../shared/chatList';
import { getS } from '../store';
import { findAgent } from './agentDirectory';
import type { DraftThread } from './composerContent';
import { listThreads, useThreadsValue } from './threadIndex';

/** The main chat of an agent, or null while it has none. */
export const mainOf = (agentRef: string): ChatThread | null => mainChatOf(agentRef, listThreads({ agentRef }), getS().activeProjectId, findAgent(agentRef)?.homeProject);

type Place = Pick<DraftThread, 'agentRef' | 'projectId'>;
export const mainIn = ({ agentRef, projectId }: Place): ChatThread | null => mainChatIn(agentRef, projectId, listThreads({ agentRef }));

/** Whether an empty chat becomes the main chat of its agent with the first message: it does while there is none in its project. */
export const isMainDraft = (draft: Place): boolean => mainIn(draft) === null;
export const useIsMainDraft = (draft: Place): boolean => useThreadsValue(() => isMainDraft(draft));
