/** What the usage ledger knows about a thread or an agent, for as long as something shows it. */
import { useEffect, useState } from 'react';
import type { SessionCost } from '../../../shared/usageLedger';
import { todayCost } from './costText';
import { getThread, useThreads } from './threadIndex';

/**
 * The answer of `read`, read again after each change of the ledger that `concerns` it; `null` until the first one. `key` says
 * what is read (`null`: nothing): only a new key takes the functions of a later render.
 */
function useLedger<T>(key: string | null, read: () => Promise<T>, concerns: (threadId: string) => boolean): T | null {
  const [known, setKnown] = useState<{ key: string; value: T } | null>(null);
  useEffect(() => {
    if (key === null) return;
    let last = 0;
    const load = () => {
      const mine = ++last;
      read().then((value) => { if (mine === last) setKnown({ key, value }); }, () => undefined);
    };
    load();
    const off = window.mc.on('ledger:changed', ({ sessionIds, threadIds }) => {
      const isReset = sessionIds.length === 0 && threadIds.length === 0;
      if (isReset || threadIds.some(concerns)) load();
    });
    return () => {
      last = -1;
      off();
    };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return known?.key === key ? known.value : null;
}

/** `null` until it is read, and for a thread without records. */
export function useThreadCost(threadId: string): SessionCost | null {
  const costs = useLedger(threadId, () => window.mc.ledger.costs({ threadIds: [threadId] }), (id) => id === threadId);
  return costs?.[threadId] ?? null;
}

const startOfDay = (): number => new Date().setHours(0, 0, 0, 0);

/** The start of the current day; a new one comes just after midnight. */
export function useDay(): number {
  const [day, setDay] = useState(startOfDay);
  useEffect(() => {
    const midnight = new Date(day);
    midnight.setDate(midnight.getDate() + 1);
    const timer = setTimeout(() => setDay(startOfDay()), midnight.getTime() - Date.now() + 1000);
    return () => clearTimeout(timer);
  }, [day]);
  return day;
}

/** What the threads of an agent cost today, in every project; `null` when it is not known. */
export function useTodayCost(agentRef: string): number | null {
  const day = useDay();
  // Only threads name an agent in the ledger.
  const hasThreads = useThreads({ agentRef, includeArchived: true }).length > 0;
  const report = useLedger(
    hasThreads ? `${agentRef} ${day}` : null,
    () => window.mc.ledger.report({ days: 7, agentRef }),
    (id) => getThread(id)?.agentRef === agentRef,
  );
  return report && todayCost(report);
}
