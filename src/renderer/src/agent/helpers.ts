/** The agents a chat started: which turn started them, and what each of them does right now. */
import { useEffect, useMemo } from 'react';
import { create } from 'zustand';
import type { ChatThread } from '../../../shared/chat';
import type { ThreadEvent } from '../../../shared/chatEvents';
import type { MessageKey } from '../../../shared/i18n';
import { wordOf } from '../../../shared/stateMarks';
import { stepLabel, type StepLabel } from '../../../shared/stepLabel';
import { agentStatus, type AgentStatus } from './agentDirectory';
import { getThread, listThreads, useThreadsValue } from './threadIndex';
import { statusWord } from './threadMarks';
import type { ChatRow, ThreadModel } from './threadModel';
import { chatWire } from './wire';

interface Helper { id: string; at: number; /** It works or waits for the user: the end of the chat shows it, whichever turn started it. */ isActive: boolean }

const isActive = (status: AgentStatus): boolean => status === 'working' || status === 'needsYou';

function helpersOf(threadId: string): Helper[] {
  return listThreads({ includeArchived: true }).flatMap((t) => (t.spawn?.byThreadId === threadId ? [{ id: t.id, at: t.spawn.at, isActive: isActive(agentStatus([t])) }] : []))
    .sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1));
}

/** The same array while nothing about them changed. */
export function useHelpers(threadId: string): readonly Helper[] {
  const told = useThreadsValue(() => JSON.stringify(helpersOf(threadId)));
  return useMemo(() => JSON.parse(told) as Helper[], [told]);
}

/** The turns that begin in what is held, with their first entries. */
function turnStarts(m: ThreadModel): { turnId: string; at: number; key: string }[] {
  const seen = new Set<string>();
  const starts: { turnId: string; at: number; key: string }[] = [];
  for (const key of m.order) {
    const entry = m.entries.get(key);
    const [turnId, at] = entry?.kind === 'user' ? [entry.turnId, entry.at] : entry?.kind === 'item' ? [entry.item.turnId, entry.item.startedAt] : [null, 0];
    if (turnId === null || seen.has(turnId)) continue;
    seen.add(turnId);
    starts.push({ turnId, at, key });
  }
  return starts;
}

/**
 * `rows` with the finished helpers of each earlier turn under its answer. `last`: those the end of the chat shows, which the last
 * turn started or which are still at work.
 */
export function withHelpers(rows: readonly ChatRow[], m: ThreadModel, helpers: readonly Helper[]): { rows: readonly ChatRow[]; last: readonly string[] } {
  if (helpers.length === 0) return { rows, last: [] };
  const starts = turnStarts(m);
  const last: string[] = [];
  /** By the entry their row stands before. */
  const before = new Map<string, { turnId: string; threads: string[] }>();
  for (const { id, at, isActive: isBusy } of helpers) {
    let turn = starts.length - 1;
    while (turn >= 0 && starts[turn].at > at) turn--;
    if (isBusy || turn >= 0 && turn === starts.length - 1) last.push(id);
    else if (turn >= 0) {
      const { key } = starts[turn + 1];
      const known = before.get(key);
      if (known) known.threads.push(id);
      else before.set(key, { turnId: starts[turn].turnId, threads: [id] });
    }
  }
  if (before.size === 0) return { rows, last };
  const all = rows.flatMap((row): ChatRow[] => {
    const own = row.entryIds.map((id) => before.get(id)).find((found) => found);
    return own ? [{ key: `helpers:${own.turnId}`, kind: 'helpers', entryIds: [], version: 0, threads: own.threads }, row] : [row];
  });
  return { rows: all, last };
}

/** The step each helper is at. */
const useSteps = create<Readonly<Record<string, StepLabel>>>(() => ({}));

function follow(threadId: string, events: readonly ThreadEvent[]): void {
  if (!getThread(threadId)?.spawn?.byThreadId) return;
  const known = useSteps.getState()[threadId];
  let step: StepLabel | undefined = known;
  for (const event of events) {
    if (event.type === 'itemStarted') step = stepLabel(event.item) ?? step;
    else if (event.type === 'turnStarted' || event.type === 'turnEnded' || event.type === 'sessionEnded') step = undefined;
  }
  if (step === known) return;
  useSteps.setState(({ [threadId]: _, ...others }) => (step ? { ...others, [threadId]: step } : others), true);
}
let isWatching = false;

/** What the helper does, in words: its step while it works, else its state. */
export function useDoing(thread: ChatThread | undefined): { status: AgentStatus; word: StepLabel } {
  const step = useSteps((all) => (thread ? all[thread.id] : undefined));
  useEffect(() => {
    if (!isWatching) chatWire().onEvents(follow);
    isWatching = true;
  }, []);
  const status = thread ? agentStatus([thread]) : 'idle';
  if (status === 'working' && step) return { status, word: step };
  const asked = status === 'needsYou' && thread?.asks ? wordOf(thread.asks.kind)?.key : undefined;
  const word: MessageKey = asked ?? (thread && statusWord(status, [thread])) ?? 'Gotowe';
  return { status, word: { key: word } };
}
