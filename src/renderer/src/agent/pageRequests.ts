/** What the user asks an agent for on a page that agents fill: each request is one thin row until what it asked for is there. */
import { create } from 'zustand';
import { failureOf, type ChatFailure } from './chatErrors';

export interface PageRequest {
  id: number;
  text: string;
  projectId: string;
  /** Absent until the agent began. */
  threadId?: string;
  /** What its chat made, on a page that hears so from an event. */
  madeId?: string;
  /** What it made was in view: the user may go to another tab or page while the agent still works. */
  isSeen?: true;
  /** Nothing started. */
  failure?: ChatFailure;
}

/**
 * The requests of one page. `promptOf`: what the agent reads for the words of the user. `madeOf`: what a chat has made before
 * the page knew that chat.
 */
export function pageRequests(promptOf: (text: string) => string, madeOf?: (threadId: string) => string | undefined) {
  /** `draft`: what is typed and not sent. It outlives the field, which goes with its page or its dialog. */
  const useStore = create<{ all: readonly PageRequest[]; draft: string }>(() => ({ all: [], draft: '' }));
  const getAll = (): readonly PageRequest[] => useStore.getState().all;
  const setAll = (all: readonly PageRequest[]): void => useStore.setState({ all });
  const change = (id: number, part: Partial<PageRequest>): void => setAll(getAll().map((request) => (request.id === id ? { ...request, ...part } : request)));
  let lastId = 0;
  return {
    useAll: () => useStore((s) => s.all),
    useDraft: () => useStore((s) => s.draft),
    setDraft: (draft: string): void => useStore.setState({ draft }),
    getAll,
    setAll,
    change,
    drop: (id: number): void => setAll(getAll().filter((request) => request.id !== id)),
    /** Sends the words of the user to an agent in the background; they stay on the page. */
    async ask(text: string, projectId: string): Promise<void> {
      // Two quick presses are one request.
      if (getAll().some((r) => r.text === text && r.projectId === projectId && r.threadId === undefined && !r.failure)) return;
      const id = ++lastId;
      setAll([...getAll(), { id, text, projectId }]);
      try {
        const { startRequest } = await import('./startRequest');
        const { threadId } = await startRequest(promptOf(text), { projectId });
        change(id, { threadId, madeId: madeOf?.(threadId) });
      } catch (e) {
        change(id, { failure: failureOf(e) });
      }
    },
  };
}

export type PageRequests = ReturnType<typeof pageRequests>;
