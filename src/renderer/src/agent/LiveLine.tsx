/** The last line of the chat while a turn runs: the face of the agent, what it does now and for how long. The steps are behind it. */
import { memo, useEffect, useId, useReducer, useRef } from 'react';
import type { ChatThread } from '../../../shared/chat';
import type { MessageParams, MessageKey } from '../../../shared/i18n';
import { wordOf } from '../../../shared/stateMarks';
import { useI18n } from '../i18n';
import { Button } from '../ui/Button';
import { AgentAvatar } from './AgentAvatar';
import { moodOf } from './agentDirectory';
import { chatHost } from './chatHost';
import { formatDuration } from './chatText';
import { liveState, type Live as Work } from './liveState';
import { useIsStopping } from './stopping';
import { isStarting, useThread } from './threadIndex';
import { useThreadValue } from './threadStore';
import { setTurnOpen } from './turnFolds';
import { useAgent } from './useAgent';
import { useSettled } from './useSettled';

/** The clock starts here. */
const CLOCK_FROM_MS = 5000;

/** Once the user pressed stop, whatever still goes on is about to end. */
type Live = Work | { kind: 'stopping' | 'starting'; since: null };
const STOPPING = JSON.stringify({ kind: 'stopping', since: null } satisfies Live);
const STARTING = JSON.stringify({ kind: 'starting', since: null } satisfies Live);

type Say = (key: MessageKey, params?: MessageParams) => string;

function textOf(live: Live, tr: Say): string {
  switch (live.kind) {
    case 'stopping': return tr('Zatrzymuje się');
    case 'starting': return tr('Budzi się');
    case 'waiting': return tr(wordOf(live.for)!.key);
    case 'retry':
      return live.max === null
        ? tr('Zapytanie się nie udało, próbuje ponownie ({attempt})', { attempt: live.attempt })
        : tr('Zapytanie się nie udało, próbuje ponownie ({attempt} z {max})', { attempt: live.attempt, max: live.max });
    case 'compacting': return tr('Skraca rozmowę, żeby zmieściła się w modelu');
    case 'step': return 'text' in live.label ? live.label.text : tr(live.label.key, live.label.params);
    case 'plan': return tr('Krok planu: {text}', { text: live.text });
    case 'writing': return tr('Pisze odpowiedź');
    case 'thinking': return tr('Myśli');
  }
}

/** Whether the agent is at work by itself: not while it waits for the user or for the next try, which has a clock. */
const goesOn = ({ kind }: Live): boolean => kind !== 'waiting' && kind !== 'retry';

/** The time since the start, or until the next try. Its timer runs only while somebody can see it. */
function Clock({ live, isSeen }: { live: Live; isSeen: boolean }) {
  const { tr } = useI18n();
  const [, tick] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    if (!isSeen) return undefined;
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [isSeen]);
  if (live.kind === 'waiting' || live.kind === 'starting') return null;
  const now = Date.now();
  const left = live.kind === 'retry' && live.nextAt !== null ? live.nextAt - now : 0;
  const passed = live.since === null ? 0 : now - live.since;
  if (left < 1000 && passed < CLOCK_FROM_MS) return null;
  return (
    <span data-testid="chat-live-clock">
      {left >= 1000 ? tr('za {time}', { time: formatDuration(left) }) : formatDuration(Math.floor(passed / 1000) * 1000)}
    </span>
  );
}

interface LineProps {
  threadId: string;
  /** The turn that runs, once it has steps to show. */
  turnId: string | null;
  isOpen: boolean;
}

/** The one face of the window that moves. */
function Face({ thread, isWaiting }: { thread: ChatThread; isWaiting: boolean }) {
  const agent = useAgent(thread.agentRef, thread.provider);
  return <AgentAvatar agent={agent} size="live" isLive mood={moodOf([thread], agent, isWaiting ? 'needsYou' : 'working')} />;
}

function Line({ threadId, turnId, isOpen, isWorking }: LineProps & { isWorking: boolean }) {
  const { tr } = useI18n();
  const id = useId();
  const thread = useThread(threadId);
  const isStopping = useIsStopping(threadId);
  const work = useThreadValue(threadId, (m) => JSON.stringify(liveState(m)));
  const live = useSettled<Live | null>(isStopping ? STOPPING : isWorking ? work : STARTING, 'null');
  const isSeen = chatHost().useSeenThreadId() === threadId;
  // A screen reader hears of another kind of work, not of every step; of the stop it hears from the composer, at once.
  const said = useRef<{ kind: string; text: string } | null>(null);
  const text = live && textOf(live, tr);
  if (live && live.kind !== 'stopping' && said.current?.kind !== live.kind) said.current = { kind: live.kind, text: text! };
  // What was told is not left there to be read as what goes on now.
  else if (said.current && said.current.text !== text) said.current.text = '';
  const words = live && (
    <>
      <span id={`${id}-text`} className="chat-live__text" data-testid="chat-live-text">{text}</span>
      {goesOn(live) && <span className="chat-live__dots" aria-hidden="true" data-testid="chat-live-dots"><i /><i /><i /></span>}
      <span id={`${id}-clock`} className="chat-live__clock"><Clock key={live.kind} live={live} isSeen={isSeen} /></span>
    </>
  );
  return (
    <div className="chat-live" aria-live="off" data-testid="chat-live">
      {thread && <Face thread={thread} isWaiting={live?.kind === 'waiting'} />}
      {turnId === null ? <span className="chat-live__words">{words}</span> : (
        // The list keeps its end in sight by the class (`onClickCapture`). The clock is no part of the name, which would change with
        // every second under the focus.
        <Button
          className="chat-live__toggle" variant="ghost" size="md" iconRight={isOpen ? 'chevron-down' : 'chevron-right'} aria-expanded={isOpen}
          aria-labelledby={`${id}-text ${id}-steps`} aria-describedby={live ? `${id}-clock` : undefined} title={tr(isOpen ? 'Ukryj kroki' : 'Pokaż kroki')} testId="chat-live-toggle" onClick={() => setTurnOpen(turnId, !isOpen)}
        >
          <span className="chat-live__words">{words}</span>
          <span id={`${id}-steps`} className="sr-only">{tr('Kroki')}</span>
        </Button>
      )}
      <span className="sr-only" role="status" aria-live="polite">{said.current?.text}</span>
    </div>
  );
}

/** Also while the session starts: the agent wakes up. */
export const LiveLine = memo(function LiveLine(props: LineProps) {
  const isWorking = useThreadValue(props.threadId, (m) => m.working && !m.hasNewer);
  const starts = isStarting(useThread(props.threadId));
  return isWorking || starts ? <Line {...props} isWorking={isWorking} /> : null;
});
