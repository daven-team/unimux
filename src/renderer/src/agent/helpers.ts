/** The agents a chat started: which turn started them, and what each of them does right now. */
import { useEffect, useMemo } from 'react';
import { create } from 'zustand';
import type { ChatThread } from '../../../shared/chat';
import type { ThreadEvent } from '../../../shared/chatEvents';
import type { MessageKey } from '../../../shared/i18n';
import { wordOf } from '../../../shared/stateMarks';
import { stepLabel, type StepLabel } from '../../../shared/stepLabel';
import { agentStatus, type AgentStatus } from './agentDirectory';
import { listThreads, useThreadsValue } from './threadIndex';
import { statusWord } from './threadMarks';
import { userWroteAt, type ChatRow, type ThreadModel } from './threadModel';
import { useSettled } from './useSettled';
import { chatWire } from './wire';

interface Helper {
  id: string;
  at: number;
  /** It works or waits for the user: the end of the chat shows it, whichever turn started it. */
  isActive: boolean;
  /** When it stopped with something the user did not see yet: an answer, a failure. The end of the chat shows it until they write. */
  newsAt?: number;
}

const isActive = (status: AgentStatus): boolean => status === 'working' || status === 'needsYou';
const hasNews = (t: ChatThread): boolean => t.unread > 0 || t.unseenFailure !== undefined || t.standstill === 'cut-off' || t.standstill === 'limit';

function helperOf(t: ChatThread, at: number): Helper {
  const isBusy = isActive(agentStatus([t]));
  return { id: t.id, at, isActive: isBusy, ...(!isBusy && hasNews(t) && { newsAt: t.updatedAt }) };
}

function helpersOf(threadId: string): Helper[] {
  return listThreads({ includeArchived: true }).flatMap((t) => (t.spawn?.byThreadId === threadId ? [helperOf(t, t.spawn.at)] : []))
    .sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1));
}

/** The same array while nothing about them changed. */
export function useHelpers(threadId: string): readonly Helper[] {
  const told = useThreadsValue(() => JSON.stringify(helpersOf(threadId)));
  return useMemo(() => JSON.parse(told) as Helper[], [told]);
}

/** The turns that begin in what is held, with their first entries. */
export function turnStarts(m: ThreadModel): { turnId: string; at: number; key: string }[] {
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
 * turn started, which are still at work or which ended since the user wrote.
 */
export function withHelpers(rows: readonly ChatRow[], m: ThreadModel, helpers: readonly Helper[]): { rows: readonly ChatRow[]; last: readonly string[] } {
  if (helpers.length === 0) return { rows, last: [] };
  // One that the chat started and wrote to again has its place already.
  const own = new Set(helpers.map(({ id }) => id));
  rows = rows.filter((row) => row.kind !== 'helpers' || !row.threads?.some((id) => own.has(id)));
  const starts = turnStarts(m);
  // Of a long turn only the end may be held: what it started came before that.
  if (m.hasOlder && starts.length > 0 && starts[0].key !== `${starts[0].turnId}:0`) starts[0].at = -Infinity;
  const wroteAt = userWroteAt(m);
  const last: string[] = [];
  /** By the entry their row stands before. */
  const before = new Map<string, { turnId: string; threads: string[] }>();
  for (const { id, at, isActive: isBusy, newsAt = -1 } of helpers) {
    let turn = starts.length - 1;
    while (turn >= 0 && starts[turn].at > at) turn--;
    if (isBusy || newsAt >= wroteAt || turn >= 0 && turn === starts.length - 1) last.push(id);
    else if (turn >= 0) {
      const { key } = starts[turn + 1];
      const known = before.get(key);
      if (known) known.threads.push(id);
      else before.set(key, { turnId: starts[turn].turnId, threads: [id] });
    }
  }
  if (before.size === 0) return { rows, last };
  const all = rows.flatMap((row): ChatRow[] => {
    const started = row.entryIds.map((id) => before.get(id)).find((found) => found);
    return started ? [{ key: `helpers:${started.turnId}`, kind: 'helpers', entryIds: [], version: 0, threads: started.threads }, row] : [row];
  });
  return { rows: all, last };
}

/** The step each thread that works is at. */
const useSteps = create<Readonly<Record<string, StepLabel>>>(() => ({}));

function follow(threadId: string, events: readonly ThreadEvent[]): void {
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

/** The state of a helper, in a word. */
export function helperWord(thread: ChatThread, status: AgentStatus = agentStatus([thread])): MessageKey {
  const asked = status === 'needsYou' && thread.asks ? wordOf(thread.asks.kind)?.key : undefined;
  // Also with something unread: what it had written until then is no answer.
  if (status === 'idle' && thread.stopped) return 'Zatrzymano';
  return asked ?? statusWord(status, [thread]) ?? 'Gotowe';
}

/** What the helper does, in words: its step while it works, which stands for a moment, else its state. */
export function useDoing(thread: ChatThread | undefined): { status: AgentStatus; word: StepLabel } {
  const step = useSteps((all) => (thread ? all[thread.id] : undefined));
  useEffect(() => {
    if (!isWatching) chatWire().onEvents(follow);
    isWatching = true;
  }, []);
  const status = thread ? agentStatus([thread]) : 'idle';
  const word: StepLabel = { key: thread ? helperWord(thread, status) : 'Gotowe' };
  const now = JSON.stringify(status === 'working' && step ? step : word);
  const settled = useSettled<StepLabel>(now, now);
  // Its state is told at once.
  return { status, word: status === 'working' ? settled : word };
}
