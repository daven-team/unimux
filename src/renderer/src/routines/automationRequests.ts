/** What the user asked an agent to set up on the page of the automations: each request is one thin row until its automation is there. */
import type { AutomationMade } from '../../../shared/routines';
import { pageRequests, type PageRequests } from '../agent/pageRequests';
import { tr } from '../i18n';

/** The automation of a chat may be there before the page knows the chat. */
const madeBy = new Map<string, string>();
let isFollowing = false;

/** Said out loud, so that the agent makes it here and neither does the work at once nor uses a clock of its own. */
const promptOf = (text: string): string => tr('Zrób automatyzację w unimux: {text}', { text });
const requests = pageRequests(promptOf, (threadId) => madeBy.get(threadId));

function follow(): void {
  if (isFollowing) return;
  isFollowing = true;
  window.mc.on('routines:changed', (made?: AutomationMade) => {
    if (!made) return;
    madeBy.set(made.threadId, made.id);
    for (const { id, threadId } of requests.getAll()) if (threadId === made.threadId) requests.change(id, { madeId: made.id });
  });
}

export const automationRequests: PageRequests = {
  ...requests,
  ask: (text, projectId) => {
    follow();
    return requests.ask(text, projectId);
  },
};

export const { useAll: useAutomationRequests, useDraft: useAskDraft, setDraft: setAskDraft } = requests;

/** Takes away the requests whose automation, made by their own chat, is in the list. */
export function settleRequests(ids: readonly string[]): void {
  const all = requests.getAll();
  const open = all.filter(({ madeId }) => madeId === undefined || !ids.includes(madeId));
  if (open.length < all.length) requests.setAll(open);
}
