/** The hooks that read a thread model from its external store (`ThreadStore`). The dispatcher (`wire.ts`) owns and fills the stores. */
import { useMemo, useSyncExternalStore } from 'react';
import type { ApprovalRequest } from '../../../shared/chatEvents';
import type { AgentDraftTarget } from './openThread';
import { pendingApprovalKeys, rowsOf, type ChatRow, type Entry, type ThreadModel } from './threadModel';
import { chatWire } from './wire';

/** `read` picks what the component draws, as the same value while it did not change: only a new one renders again. */
export function useThreadValue<T>(threadId: string, read: (m: ThreadModel) => T): T {
  const store = chatWire().store(threadId);
  const get = () => read(store.get());
  return useSyncExternalStore(store.subscribe, get, get);
}

const whole = (m: ThreadModel): ThreadModel => m;

export function useThreadModel(threadId: string): ThreadModel {
  return useThreadValue(threadId, whole);
}

export function useRows(threadId: string): readonly ChatRow[] {
  return useThreadValue(threadId, rowsOf);
}

export function useEntry(threadId: string, entryId: string): Entry | undefined {
  return useThreadValue(threadId, (m) => m.entries.get(entryId));
}

/** The approvals and questions of the thread that wait for the user. */
export function usePendingApprovals(threadId: string): readonly ApprovalRequest[] {
  // A string stays the same while other rows stream, and a request never changes.
  const keys = useThreadValue(threadId, (m) => JSON.stringify(pendingApprovalKeys(m)));
  return useMemo(() => {
    const { entries } = chatWire().store(threadId).get();
    return (JSON.parse(keys) as string[]).flatMap((key) => {
      const entry = entries.get(key);
      return entry?.kind === 'approval' ? [entry.request] : [];
    });
  }, [threadId, keys]);
}

/** `openAgentDraft` of `openThread.ts`, for the rest of the app; loaded on demand, as it needs the whole app around the chat. */
export async function openAgentDraft(target: AgentDraftTarget, text: string): Promise<void> {
  return (await import('./openThread')).openAgentDraft(target, text);
}
