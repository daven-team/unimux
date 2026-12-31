/** What the threads of the user ended with, in the main chat of the same agent: a line at its time. Nothing of it is written anywhere,
 *  and the agent knows nothing of it until the user passes an answer on. */
import { useMemo } from 'react';
import { agentModeSettingsOf } from '../../../shared/chat';
import { threadResults, type ThreadResult } from '../../../shared/threadPage';
import { useStore } from '../store';
import { chatHost } from './chatHost';
import { turnStarts } from './helpers';
import { getThread, listThreads, useThreadsValue } from './threadIndex';
import type { ChatRow, ThreadModel } from './threadModel';

/** The same array while nothing about them changed. The small chat has no room for them. */
export function useThreadResults(threadId: string): readonly ThreadResult[] {
  const settings = useStore((st) => st.s.settings);
  const told = useThreadsValue(() => {
    const main = getThread(threadId);
    if (!main?.isMain || chatHost().isSmall || agentModeSettingsOf(settings).agents?.[main.agentRef]?.hidesResults) return '[]';
    return JSON.stringify(threadResults(main, listThreads({ agentRef: main.agentRef, projectId: main.projectId })));
  });
  return useMemo(() => JSON.parse(told) as ThreadResult[], [told]);
}

/** `rows` with the results before the first turn that began after them; those that came since the last one stand at the end. */
export function withResults(rows: readonly ChatRow[], m: ThreadModel, results: readonly ThreadResult[]): readonly ChatRow[] {
  if (results.length === 0) return rows;
  const starts = turnStarts(m);
  /** By the entry their row stands before; `null`: the end. */
  const before = new Map<string | null, string[]>();
  for (const { threadId, at } of results) {
    // Where it belongs was not read yet.
    if (m.hasOlder && (starts.length === 0 || starts[0].at > at)) continue;
    const key = starts.find((turn) => turn.at > at)?.key ?? null;
    before.set(key, [...before.get(key) ?? [], threadId]);
  }
  // The end is not on the screen: what is new follows once it is read.
  const last = m.hasNewer ? undefined : before.get(null);
  const rowOf = (key: string, threads: readonly string[]): ChatRow => ({ key: `results:${key}`, kind: 'results', entryIds: [], version: 0, threads });
  return [
    ...rows.flatMap((row): ChatRow[] => {
      const key = row.entryIds.find((id) => before.has(id));
      return key === undefined ? [row] : [rowOf(key, before.get(key)!), row];
    }),
    ...(last ? [rowOf('end', last)] : []),
  ];
}
