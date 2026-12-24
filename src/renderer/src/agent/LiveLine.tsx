/** The last line of the chat while a turn runs: what the agent does now and for how long. */
import { useEffect, useMemo, useReducer, useRef, useState } from 'react';
import type { MessageParams, MessageKey } from '../../../shared/i18n';
import { useI18n } from '../i18n';
import { Icon } from '../ui/Icon';
import { Spinner } from '../ui/Spinner';
import { useSeenThreadId } from './agentUi';
import { formatDuration } from './chatText';
import { liveState, type Live as Work } from './liveState';
import { useStopping } from './stopping';
import { useThreadValue } from './threadStore';

/** What lasts shorter is not worth a line, */
const STAND_MS = 700;
/** but with one short step after another the line still goes on. */
const LONGEST_STAND_MS = 2100;
/** The clock starts here. */
const CLOCK_FROM_MS = 5000;

/** Once the user pressed stop, whatever still goes on is about to end. */
type Live = Work | { kind: 'stopping'; since: null };
const STOPPING = JSON.stringify({ kind: 'stopping', since: null } satisfies Live);

type Say = (key: MessageKey, params?: MessageParams) => string;

function textOf(live: Live, tr: Say): string {
  switch (live.kind) {
    case 'stopping': return tr('Zatrzymuje się');
    case 'waiting': return tr('Czeka na Ciebie');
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
  if (live.kind === 'waiting') return null;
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

function Line({ threadId }: { threadId: string }) {
  const { tr } = useI18n();
  const isStopping = useStopping((st) => st.threadId === threadId);
  const work = useThreadValue(threadId, (m) => JSON.stringify(liveState(m)));
  const live = useSettled(isStopping ? STOPPING : work);
  const isSeen = useSeenThreadId() === threadId;
  // A screen reader hears of another kind of work, not of every step; of the stop it hears from the composer, at once.
  const said = useRef<{ kind: string; text: string } | null>(null);
  const text = live && textOf(live, tr);
  if (live && live.kind !== 'stopping' && said.current?.kind !== live.kind) said.current = { kind: live.kind, text: text! };
  return (
    <div className="chat-live" aria-live="off" data-testid="chat-live">
      {live && (
        <>
          {live.kind === 'waiting' ? <Icon name="bell" size={12} /> : <Spinner size={12} />}
          <span className="chat-live__text" title={text!} data-testid="chat-live-text">{text}</span>
          <Clock key={live.kind} live={live} isSeen={isSeen} />
        </>
      )}
      <span className="sr-only" role="status" aria-live="polite">{said.current?.text}</span>
    </div>
  );
}

export function LiveLine({ threadId }: { threadId: string }) {
  const isWorking = useThreadValue(threadId, (m) => m.working && !m.hasNewer);
  return isWorking ? <Line threadId={threadId} /> : null;
}
