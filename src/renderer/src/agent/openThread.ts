/** Opens the chat of an agent with a text ready in its composer; the user reads it and sends it. */
import type { ChatThread } from '../../../shared/chat';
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
  activeProjectId(): string | null;
  switchProject(id: string): void;
  openThread(id: string): void;
  openDraft(agentRef: string, projectId: string): void;
  /** Leaves a text for the composer of `key` (a thread id or `draftKey`). */
  seed(key: string, text: string): void;
}

/** The thread of an agent in a project that changed last. */
export function pickThreadForAgent(threads: readonly ChatThread[], agentRef: string, projectId: string): ChatThread | null {
  return threads
    .filter((t) => !t.archived && t.agentRef === agentRef && t.projectId === projectId)
    .reduce<ChatThread | null>((newest, t) => (newest && newest.updatedAt >= t.updatedAt ? newest : t), null);
}

export function createOpenAgentDraft(deps: OpenDraftDeps): (target: AgentDraftTarget, text: string) => Promise<void> {
  return async (target, text) => {
    const threads = await deps.ensureIndex();
    const isThread = 'threadId' in target;
    const thread = isThread ? threads.find((t) => t.id === target.threadId) : pickThreadForAgent(threads, target.agentRef, target.projectId);
    // Before anything moves: a refused request leaves the user where they are.
    if (isThread && !thread) throw new Error('unknown thread');
    const projectId = thread?.projectId ?? (target as { projectId: string }).projectId;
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

const open = createOpenAgentDraft({
  setAppMode,
  ensureIndex: async () => {
    await initThreadIndex();
    return listThreads({ includeArchived: true });
  },
  activeProjectId: () => getS().activeProjectId,
  switchProject,
  openThread,
  openDraft,
  seed: (key, text) => useAgentUi.setState({ composerSeed: { key, text } }),
});

/**
 * Shows a thread, or the newest one of an agent in a project (a draft when it has none), with `text` in the composer. It
 * never sends. Rejects when the thread or the project is gone.
 */
export async function openAgentDraft(target: AgentDraftTarget, text: string): Promise<void> {
  if ('projectId' in target && !getS().projects.some((p) => p.id === target.projectId)) throw new Error('unknown project');
  return open(target, text);
}
