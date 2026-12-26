/** The requests of a group that go on and that no line of this conversation tells of: they stand at its end, so nobody loses the way to them. */
import { useContext } from 'react';
import { looseRequests } from '../threadModel';
import { useThreadValue } from '../threadStore';
import { RoutedRequests, RowThread } from './threadContext';

const NONE: readonly string[] = [];

/** Their ids with a comma between; empty for none. */
export function useLooseRequests(threadId: string): string {
  const open = useContext(RoutedRequests)?.open ?? NONE;
  return useThreadValue(threadId, (m) => looseRequests(m, open));
}

export function LooseRequests({ threadId }: { threadId: string }) {
  const routed = useContext(RoutedRequests);
  const ids = useLooseRequests(threadId);
  if (!routed || !ids) return null;
  return (
    <div className="chat-loose" data-testid="chat-loose-requests">
      <RowThread value={threadId}><routed.Rows ids={ids.split(',')} isLoose /></RowThread>
    </div>
  );
}
