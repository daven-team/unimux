/** The chats whose agent is stopping, from the click on stop to the end of its turn, also while another chat is shown. The composer
 *  and the live line say it. */
import { create } from 'zustand';
import type { ChatThread } from '../../../shared/chat';
import type { ThreadEvent } from '../../../shared/chatEvents';
import { whenThread } from './threadIndex';
import { openTurnOf } from './threadModel';
import { useThreadValue } from './threadStore';
import { chatWire } from './wire';

interface Stop {
  /** The turn that stops; `null` while there is only a start. */
  turn: string | null;
  /** The turn has ended, which the model shows with the next frame. */
  isOver: boolean;
}

const useStops = create<Readonly<Record<string, Stop>>>(() => ({}));

export function forgetStop(threadId: string): void {
  useStops.setState(({ [threadId]: _, ...others }) => others, true);
}

/** Hears of the end also for a chat that is not shown. What the model has loaded does not tell: a long turn leaves no older end in it. */
function follow(threadId: string, events: readonly ThreadEvent[]): void {
  const stop = useStops.getState()[threadId];
  if (!stop || stop.isOver) return;
  let { turn } = stop;
  for (const event of events) {
    // The stop came as the turn began.
    if (event.type === 'turnStarted') turn ??= event.turnId;
    // The message of a start is back in the queue. That of a turn has gone out.
    else if (event.type === 'starting' && !event.message && turn === null) return forgetStop(threadId);
    else if (event.type === 'turnEnded' || event.type === 'sessionEnded') {
      useStops.setState({ [threadId]: { turn, isOver: true } });
      return;
    }
  }
  if (turn !== stop.turn) useStops.setState({ [threadId]: { turn, isOver: false } });
}
let watching = false;

export function noteStop(threadId: string): void {
  if (!watching) chatWire().onEvents(follow);
  watching = true;
  useStops.setState({ [threadId]: { turn: openTurnOf(chatWire().store(threadId).get()), isOver: false } });
}

export function useIsStopping(threadId: string): boolean {
  const stop = useStops((all) => all[threadId]);
  const openTurn = useThreadValue(threadId, openTurnOf);
  return stop !== undefined && (!stop.isOver || (openTurn !== null && openTurn === stop.turn));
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
