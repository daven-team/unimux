/** The chats whose agent is stopping, from the click on stop to the end of its turn, also while another chat is shown. The composer
 *  and the live line say it. */
import { create } from 'zustand';
import type { ChatThread } from '../../../shared/chat';
import { newestEnd } from './nextStep';
import { whenThread } from './threadIndex';
import { useThreadValue } from './threadStore';

/** `after`: the end of the last turn as the user pressed stop. Until another one comes, the agent is stopping. */
interface Stop {
  after: string | null;
}

const useStops = create<Readonly<Record<string, Stop>>>(() => ({}));

export const noteStop = (threadId: string, after: string | null): void => useStops.setState({ [threadId]: { after } });

export function forgetStop(threadId: string): void {
  useStops.setState(({ [threadId]: _, ...others }) => others, true);
}

export function useIsStopping(threadId: string): boolean {
  const stop = useStops((all) => all[threadId]);
  const lastEnd = useThreadValue(threadId, newestEnd);
  return stop !== undefined && stop.after === lastEnd;
}

const isAtRest = (thread: ChatThread | undefined): boolean => !thread || thread.status === 'idle' || thread.status === 'stopped' || thread.status === 'error';

/** Forgets the stop of a chat that is no longer shown once it is over: a start that was stopped leaves no end of a turn. */
export function forgetStopAtRest(threadId: string): void {
  const stop = useStops.getState()[threadId];
  if (!stop) return;
  void whenThread(threadId, isAtRest).then(() => {
    if (useStops.getState()[threadId] === stop) forgetStop(threadId);
  });
}
