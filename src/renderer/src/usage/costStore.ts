// The cost of each shown conversation (`ledger:costs`), for the cell header and the team panel. In the main bundle: no chart
// code and no timers here. A cost is read when a cell shows it and again when `ledger:changed` lists its session.
import { useEffect } from 'react';
import { create } from 'zustand';
import type { SessionCost } from '../../../shared/usageLedger';

/** A session read less than this ago is not read again for one more cell or panel that shows it. */
const FRESH_MS = 2000;

const useCostStore = create<{ costs: Record<string, SessionCost> }>(() => ({ costs: {} }));

/** The last read of each session: when it was asked for, and its number (an older answer that comes late is dropped). */
const reads = new Map<string, { at: number; read: number }>();
let lastRead = 0;
/** The sessions asked for in this microtask. */
let pending: Set<string> | null = null;
let listening = false;

async function readCosts(sessionIds: string[]): Promise<void> {
  const read = ++lastRead;
  const at = Date.now();
  for (const id of sessionIds) reads.set(id, { at, read });
  const isLast = (id: string) => reads.get(id)?.read === read;
  try {
    const answer = await window.mc.ledger.costs({ sessionIds });
    useCostStore.setState((st) => {
      const costs = { ...st.costs };
      for (const id of sessionIds.filter(isLast)) {
        // A session without records is not in the answer.
        if (answer[id]) costs[id] = answer[id]; else delete costs[id];
      }
      return { costs };
    });
  } catch {
    // The last known cost stays; the session is still held, and the next time it is shown it is read again.
    for (const id of sessionIds.filter(isLast)) reads.set(id, { at: 0, read });
  }
}

function request(sessionIds: string[]): void {
  if (!sessionIds.length) return;
  if (!pending) {
    pending = new Set();
    queueMicrotask(() => {
      const ids = [...pending!];
      pending = null;
      void readCosts(ids);
    });
  }
  for (const id of sessionIds) pending.add(id);
}

/** Reads the costs of these sessions; everything asked for in the same microtask goes in one call. */
export function loadCosts(sessionIds: string[]): void {
  if (!listening) {
    listening = true;
    // A change is newer than any read, however fresh. One without any id (a reset) means that everything changed.
    window.mc.on('ledger:changed', ({ sessionIds, threadIds }) => {
      const all = !sessionIds.length && !threadIds.length;
      request(all ? [...reads.keys()] : sessionIds.filter((id) => reads.has(id)));
    });
  }
  const now = Date.now();
  request(sessionIds.filter((id) => now - (reads.get(id)?.at ?? 0) >= FRESH_MS));
}

/** The cost of a conversation, read when it is first shown; `undefined` until then and while it has no records. */
export function useSessionCost(sessionId: string | undefined): SessionCost | undefined {
  useEffect(() => { if (sessionId) loadCosts([sessionId]); }, [sessionId]);
  return useCostStore((st) => (sessionId ? st.costs[sessionId] : undefined));
}
