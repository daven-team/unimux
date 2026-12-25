/** The last line of the chat while a turn runs: the face of the agent, what it does now and for how long. The steps are behind it. */
import { memo, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import type { ChatThread } from '../../../shared/chat';
import type { MessageParams, MessageKey } from '../../../shared/i18n';
import { wordOf } from '../../../shared/stateMarks';
import { useI18n } from '../i18n';
import { Button } from '../ui/Button';
import { AgentAvatar } from './AgentAvatar';
import { moodOf } from './agentDirectory';
import { useAgent, useSeenThreadId } from './agentUi';
import { formatDuration } from './chatText';
import { liveState, type Live as Work } from './liveState';
import { useIsStopping } from './stopping';
import { isStarting, useThread } from './threadIndex';
import { useThreadValue } from './threadStore';
import { setTurnOpen } from './turnFolds';

/** What lasts shorter is not worth a line, */
const STAND_MS = 700;
/** but with one short step after another the line still goes on. */
const LONGEST_STAND_MS = 2100;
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

/** `now` once it stood for a moment; what was shown stays until then. */
function useSettled(now: string): Live | null {
  const [shown, show] = useState('null');
  /** Since when something else goes on; 0: nothing else does. */
  const since = useRef(0);
  useEffect(() => {
    const isShown = now === shown;
    if (isShown && since.current === 0) return undefined;
    since.current ||= Date.now();
    const timer = setTimeout(() => {
      since.current = 0;
      show(now);
      // Back between two short steps for an instant is not back.
    }, isShown ? STAND_MS : Math.min(STAND_MS, Math.max(0, since.current + LONGEST_STAND_MS - Date.now())));
    return () => clearTimeout(timer);
  }, [now, shown]);
  return useMemo(() => JSON.parse(shown) as Live | null, [shown]);
}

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
    <span className="chat-live__clock" data-testid="chat-live-clock">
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
  return <AgentAvatar agent={agent} size="live" mood={moodOf([thread], agent, isWaiting ? 'needsYou' : 'working')} />;
}

function Line({ threadId, turnId, isOpen, isWorking }: LineProps & { isWorking: boolean }) {
  const { tr } = useI18n();
  const thread = useThread(threadId);
  const isStopping = useIsStopping(threadId);
  const work = useThreadValue(threadId, (m) => JSON.stringify(liveState(m)));
  const live = useSettled(isStopping ? STOPPING : isWorking ? work : STARTING);
  const isSeen = useSeenThreadId() === threadId;
  // A screen reader hears of another kind of work, not of every step; of the stop it hears from the composer, at once.
  const said = useRef<{ kind: string; text: string } | null>(null);
  const text = live && textOf(live, tr);
  if (live && live.kind !== 'stopping' && said.current?.kind !== live.kind) said.current = { kind: live.kind, text: text! };
  const words = live && (
    <>
      <span className="chat-live__text" data-testid="chat-live-text">{text}</span>
      <Clock key={live.kind} live={live} isSeen={isSeen} />
    </>
  );
  const label = tr(isOpen ? 'Ukryj kroki' : 'Pokaż kroki');
  return (
    <div className="chat-live" aria-live="off" data-testid="chat-live">
      {thread && <Face thread={thread} isWaiting={live?.kind === 'waiting'} />}
      {turnId === null ? <span className="chat-live__words">{words}</span> : (
        // The list keeps its end in sight by the class (`onClickCapture`).
        <Button
          className="chat-live__toggle" variant="ghost" size="md" iconRight={isOpen ? 'chevron-down' : 'chevron-right'} aria-expanded={isOpen}
          aria-label={label} title={label} testId="chat-live-toggle" onClick={() => setTurnOpen(turnId, !isOpen)}
        >
          <span className="chat-live__words">{words}</span>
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
