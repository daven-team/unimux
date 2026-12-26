/** The rows of what was asked for on the Dashboard. It brings a part of the chat along, so it loads with the first request. */
import { useCallback } from 'react';
import type { Dashboard } from '../../../shared/dashboard';
import { PageRequestRows, type Made } from '../agent/PageRequestRows';
import type { PageRequest } from '../agent/pageRequests';
import { CARDS_TAB, dashboardRequests, madeBy } from './dashboardRequests';

const TEXTS = { working: '{name} pracuje nad tym...', nothing: 'Agent odpowiedział, ale nic nie dodał.' } as const;

/** `tab`: the open one. `onWords` hears what a request does, each time that changes. */
export default function RequestRows({ dashboard, tab, onTab, onWords }: { dashboard: Dashboard; tab: string; onTab: (tab: string) => void; onWords: (words: string) => void }) {
  const madeOf = useCallback((threadId: string): Made | null => {
    const made = madeBy(dashboard, threadId, tab);
    return made && { title: made.title, open: made.tab === tab ? undefined : () => onTab(made.tab) };
  }, [dashboard, tab, onTab]);
  /** The new card, or the tab of the page that is open. */
  const placeOf = ({ threadId }: PageRequest): string | null => {
    const made = threadId === undefined ? null : madeBy(dashboard, threadId, tab);
    if (made?.tab !== tab) return null;
    return tab === CARDS_TAB ? `[data-testid="dashboard-card-${made.id}"]` : `[data-testid="dashboard-tab-${made.id}"]`;
  };
  return <PageRequestRows requests={dashboardRequests} name="dashboard" texts={TEXTS} madeOf={madeOf} placeOf={placeOf} onWords={onWords} />;
}
