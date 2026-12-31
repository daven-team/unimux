/** Opens the chat of an agent with a text ready in its composer; the user reads it and sends it. */
import type { ChatThread } from '../../../shared/chat';
import { mainChatIn } from '../../../shared/chatList';
import { switchProject } from '../actions';
import { setAppMode } from '../shell/appModeActions';
import { getS } from '../store';
import { openDraft, openThread, useAgentUi } from './agentUi';
import { draftKey } from './composerContent';
import { initThreadIndex, listThreads } from './threadIndex';

export type AgentDraftTarget = { threadId: string } | { agentRef: string; projectId: string };

export interface OpenDraftDeps {
  setAppMode(mode: 'agent'): void;
  /** Every thread of the app, archived ones too. */
  ensureIndex(): Promise<readonly ChatThread[]>;
  hasProject(id: string): boolean;
  activeProjectId(): string | null;
  switchProject(id: string): void;
  openThread(id: string): void;
  openDraft(agentRef: string, projectId: string): void;
  /** Leaves a text for the composer of `key` (a thread id or `draftKey`). */
  seed(key: string, text: string): void;
}

export function createOpenAgentDraft(deps: OpenDraftDeps): (target: AgentDraftTarget, text: string) => Promise<void> {
  return async (target, text) => {
    const threads = await deps.ensureIndex();
    const isThread = 'threadId' in target;
    const thread = isThread ? threads.find((t) => t.id === target.threadId) : mainChatIn(target.agentRef, target.projectId, threads);
    // Before anything moves: a refused request leaves the user where they are.
    if (isThread && !thread) throw new Error('unknown thread');
    const projectId = thread?.projectId ?? (target as { projectId: string }).projectId;
    // The threads of a removed project stay in the index.
    if (!deps.hasProject(projectId)) throw new Error('unknown project');
    deps.setAppMode('agent');
    if (projectId !== deps.activeProjectId()) deps.switchProject(projectId);
    if (thread) {
      deps.openThread(thread.id);
      deps.seed(thread.id, text);
    } else if (!isThread) {
      deps.openDraft(target.agentRef, projectId);
      deps.seed(draftKey(target), text);
    }
  };
}

/**
 * Shows a thread, or the main chat of an agent in a project (an empty one when it has none), with `text` in the composer. It
 * never sends. Rejects when the thread or the project is gone.
 */
export const openAgentDraft = createOpenAgentDraft({
  setAppMode,
  ensureIndex: async () => {
    await initThreadIndex();
    return listThreads({ includeArchived: true });
  },
  hasProject: (id) => getS().projects.some((p) => p.id === id),
  activeProjectId: () => getS().activeProjectId,
  switchProject,
  openThread,
  openDraft,
  seed: (key, text) => useAgentUi.setState({ composerSeed: { key, text } }),
});
