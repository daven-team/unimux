/** What the user asked an agent to put on the Dashboard: each request is one thin row until its card or page is there. */
import type { Dashboard } from '../../../shared/dashboard';
import { pageRequests } from '../agent/pageRequests';
import { tr } from '../i18n';

/** The words of the user come first: the chat is named after them. */
export const dashboardRequests = pageRequests((text) => `${text}\n\n${tr('Dodaj to na pulpit unimux jako kartę albo stronę.')}`);

/** The tab with the cards; every page has a tab of its own. */
export const CARDS_TAB = 'cards';

/** What a chat has put on the Dashboard and the tab it is on, first what is on the tab `shown`. */
export function madeBy({ cards, pages }: Dashboard, threadId: string, shown: string): { id: string; title: string; tab: string } | null {
  const made = [...cards.map((card) => ({ ...card, tab: CARDS_TAB })), ...pages.map((page) => ({ ...page, tab: page.id }))]
    .filter(({ ownerKind, ownerId }) => ownerKind === 'thread' && ownerId === threadId);
  return made.find(({ tab }) => tab === shown) ?? made[0] ?? null;
}
