/** The faces and names of agents that are in no list: of other projects, and of all of them while Agent mode was not opened. */
import { useEffect } from 'react';
import type { ChatThread } from '../../../shared/chat';
import { rememberLooks, useAgentDirectory } from '../agent/agentDirectory';
import { catalogAgents } from './agentFeed';
import { listsFor, readLists } from './useAgentNames';

// Only the look of them is kept, which neither the providers nor the settings change.
const readLooks = (wanted: string): Promise<void> =>
  readLists(wanted).then((lists) => rememberLooks(catalogAgents(lists.flatMap((list) => list ?? []), [], 'ask')));

/** Reads the names and faces of these agents once, outside React. */
export async function readAgentLooks(refs: readonly string[]): Promise<void> {
  const wanted = listsFor(refs);
  if (wanted) await readLooks(wanted);
}

/** Reads the files of the agents of `threads` that the list does not have. Nothing is read when it has all of them. */
export function useAgentLooks(threads: readonly Pick<ChatThread, 'agentRef'>[]): void {
  const listed = useAgentDirectory();
  const wanted = listsFor([...new Set(threads.map((t) => t.agentRef))].filter((ref) => !listed.some((a) => a.agentRef === ref)));
  useEffect(() => {
    if (!wanted) return;
    const refresh = () => void readLooks(wanted);
    refresh();
    return window.mc.on('catalog:changed', refresh);
  }, [wanted]);
}
