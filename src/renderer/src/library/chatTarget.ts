// Where "Wyślij do czatu" puts a Library item: the composer of the agent chat in view. The composer registers itself while it
// shows a thread or a new chat (and clears the target when it goes away); the Library only reads it.
import { useSyncExternalStore } from 'react';

export interface LibraryChatTarget {
  /** The thread; for a new chat the key of its draft. */
  threadId: string;
  /** The thread's title or the name of the agent, for labels and hints. */
  title: string;
  /** Puts the text into the composer; `send` sends it right away (a prompt marked "Wyślij od razu"). */
  insert(text: string, opts: { send: boolean }): void;
}

let target: LibraryChatTarget | null = null;
const listeners = new Set<() => void>();

export function setLibraryChatTarget(t: LibraryChatTarget | null): void {
  if (t === target) return;
  target = t;
  for (const listener of listeners) listener();
}

export const getLibraryChatTarget = (): LibraryChatTarget | null => target;

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** The current target for a component (the editor's "Wyślij do czatu" button). */
export function useLibraryChatTarget(): LibraryChatTarget | null {
  return useSyncExternalStore(subscribe, getLibraryChatTarget, getLibraryChatTarget);
}
