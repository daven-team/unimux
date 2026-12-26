/** What the user asked an agent to set up on the page of the automations: each request is one thin row until its automation is there. */
import { create } from 'zustand';
import type { AutomationMade } from '../../../shared/routines';
import { failureOf, type ChatFailure } from '../agent/chatErrors';
import { tr } from '../i18n';

export interface AutomationRequest {
  id: number;
  text: string;
  projectId: string;
  /** Absent until the agent began. */
  threadId?: string;
  /** The automation that its chat made. */
  madeId?: string;
  /** Nothing started. */
  failure?: ChatFailure;
}

/** `draft`: what is typed and not sent. It outlives the field, which goes with its page or its dialog. */
const useRequests = create<{ all: readonly AutomationRequest[]; draft: string }>(() => ({ all: [], draft: '' }));
let lastId = 0;

export const useAutomationRequests = (): readonly AutomationRequest[] => useRequests((s) => s.all);
export const useAskDraft = (): string => useRequests((s) => s.draft);
export const setAskDraft = (draft: string): void => useRequests.setState({ draft });
export const dropRequest = (id: number): void => useRequests.setState(({ all }) => ({ all: all.filter((request) => request.id !== id) }));
const change = (id: number, part: Partial<AutomationRequest>): void =>
  useRequests.setState(({ all }) => ({ all: all.map((request) => (request.id === id ? { ...request, ...part } : request)) }));

/** The automation of a chat may be there before the page knows the chat. */
const madeBy = new Map<string, string>();
let isFollowing = false;

function follow(): void {
  if (isFollowing) return;
  isFollowing = true;
  window.mc.on('routines:changed', (made?: AutomationMade) => {
    if (!made) return;
    madeBy.set(made.threadId, made.id);
    for (const { id, threadId } of useRequests.getState().all) if (threadId === made.threadId) change(id, { madeId: made.id });
  });
}

/** Sends the words of the user to an agent in the background; they stay on the page. */
export async function askForAutomation(text: string, projectId: string): Promise<void> {
  follow();
  const id = ++lastId;
  useRequests.setState(({ all }) => ({ all: [...all, { id, text, projectId }] }));
  try {
    const { startRequest } = await import('../agent/startRequest');
    // Said out loud, so that the agent makes it here and neither does the work at once nor uses a clock of its own.
    const { threadId } = await startRequest(tr('Zrób automatyzację w unimux: {text}', { text }), { projectId });
    change(id, { threadId, madeId: madeBy.get(threadId) });
  } catch (e) {
    change(id, { failure: failureOf(e) });
  }
}

/** Takes away the requests whose automation, made by their own chat, is in the list. */
export function settleRequests(ids: readonly string[]): void {
  const { all } = useRequests.getState();
  const open = all.filter(({ madeId }) => madeId === undefined || !ids.includes(madeId));
  if (open.length < all.length) useRequests.setState({ all: open });
}
