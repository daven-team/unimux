/** One thread model as an external store, and the hooks that read it. The dispatcher (`wire.ts`) owns and fills the stores. */
import { useSyncExternalStore } from 'react';
import { rowsOf, type ChatRow, type Entry, type ThreadModel } from './threadModel';
import { chatWire } from './wire';

export interface ThreadStore {
  /** The current model; empty until the thread was shown, and again some time after it was left. */
  get(): ThreadModel;
  subscribe(fn: () => void): () => void;
}

/** `read` picks what the component draws: it re-renders only when that value changes. */
function useStoreValue<T>(threadId: string, read: (m: ThreadModel) => T): T {
  const store = chatWire().store(threadId);
  const get = () => read(store.get());
  return useSyncExternalStore(store.subscribe, get, get);
}

const whole = (m: ThreadModel): ThreadModel => m;

export function useThreadModel(threadId: string): ThreadModel {
  return useStoreValue(threadId, whole);
}

export function useRows(threadId: string): readonly ChatRow[] {
  return useStoreValue(threadId, rowsOf);
}

export function useEntry(threadId: string, entryId: string): Entry | undefined {
  return useStoreValue(threadId, (m) => m.entries.get(entryId));
}
