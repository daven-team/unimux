/** What the user asked an agent to set up on the page of the automations: each request is one thin row until its automation is there. */
import { create } from 'zustand';
import { failureOf, type ChatFailure } from '../agent/chatErrors';
import { tr } from '../i18n';

export interface AutomationRequest {
  id: number;
  text: string;
  projectId: string;
  /** The automations there were when it was sent. */
  known: ReadonlySet<string>;
  /** Absent until the agent began. */
  threadId?: string;
  /** Nothing started. */
  failure?: ChatFailure;
}

const useRequests = create<{ all: readonly AutomationRequest[] }>(() => ({ all: [] }));
let lastId = 0;

export const useAutomationRequests = (): readonly AutomationRequest[] => useRequests((s) => s.all);
export const dropRequest = (id: number): void => useRequests.setState(({ all }) => ({ all: all.filter((request) => request.id !== id) }));
const change = (id: number, part: Partial<AutomationRequest>): void =>
  useRequests.setState(({ all }) => ({ all: all.map((request) => (request.id === id ? { ...request, ...part } : request)) }));

/** Sends the words of the user to an agent in the background; they stay on the page. */
export async function askForAutomation(text: string, projectId: string, known: readonly string[]): Promise<void> {
  const id = ++lastId;
  useRequests.setState(({ all }) => ({ all: [...all, { id, text, projectId, known: new Set(known) }] }));
  try {
    const { startRequest } = await import('../agent/startRequest');
    // Said out loud, so that the agent makes it here and neither does the work at once nor uses a clock of its own.
    change(id, await startRequest(tr('Zrób automatyzację w unimux: {text}', { text }), { projectId }));
  } catch (e) {
    change(id, { failure: failureOf(e) });
  }
}

/** Takes away the requests whose automation is there: each new one answers one request, the older request first. */
export function settleRequests(ids: readonly string[]): void {
  const { all } = useRequests.getState();
  const claimed = new Set<string>();
  const open = all.filter((request) => {
    const made = ids.find((id) => !request.known.has(id) && !claimed.has(id));
    if (made !== undefined) claimed.add(made);
    return made === undefined;
  });
  if (open.length < all.length) useRequests.setState({ all: open.map((request) => ({ ...request, known: new Set([...request.known, ...claimed]) })) });
}
