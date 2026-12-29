/** A question about a chat that leaves nothing in it: the questions and the answers, and one field. Closed, all of it is forgotten. */
import { useContext, useId, useLayoutEffect, useRef, type KeyboardEvent } from 'react';
import { MAX_ASIDE } from '../../../../shared/contextUse';
import { errorText, useI18n } from '../../i18n';
import { DetailContext } from '../../shell/detailContext';
import { Button } from '../../ui/Button';
import { Problem } from '../../ui/Problem';
import { Skeleton } from '../../ui/Skeleton';
import { Textarea } from '../../ui/Textarea';
import { AssistantMarkdown } from '../AssistantMarkdown';
import { RowThread } from '../cards/threadContext';
import { failureText } from '../chatErrors';
import { isSending, sendKeyText, useSendKey } from '../sendKey';
import { askAgain, askTyped, isAsking, isTooLong, stopAside, typeAside, useAside, type AsidePair } from './asideStore';
import '../cards/cards.css';
import '../composer.css';
import '../pictures.css';
import './aside.css';

/** These say nothing about why; the words of the service, when there are any, wait behind "Szczegóły". */
const SAYS_NOTHING: ReadonlySet<string> = new Set(['failed', 'refused', 'processExited', 'busy']);

/** Between the head and the question that was scrolled to. */
const ROOM_ABOVE = 8;

function Answer({ threadId, pair }: { threadId: string; pair: AsidePair }) {
  const { tr } = useI18n();
  switch (pair.state) {
    case 'answered': return <AssistantMarkdown text={pair.answer} streaming={false} />;
    case 'stopped': return <p className="chat-aside__note">{tr('Zatrzymano')}</p>;
    case 'failed': {
      const { failure } = pair;
      const isPlain = failure.key === undefined && SAYS_NOTHING.has(failure.code);
      return (
        <Problem action={{ label: tr('Spróbuj ponownie'), testId: 'chat-aside-again', onClick: () => askAgain(threadId, pair) }} raw={isPlain && failure.message ? errorText(failure.message) : null} testId="chat-aside-problem">
          {tr(isPlain ? 'Nie udało się odpowiedzieć na to pytanie.' : failureText(failure))}
        </Problem>
      );
    }
    default: return <Skeleton lines={3} testId="chat-aside-wait" />;
  }
}

export default function AsidePanel() {
  const detail = useContext(DetailContext);
  return detail && <AsideOf threadId={detail.id} />;
}

function AsideOf({ threadId }: { threadId: string }) {
  const { tr } = useI18n();
  const aside = useAside(threadId);
  const { pairs, text } = aside;
  const sendKey = useSendKey();
  const talk = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const hintId = useId();
  /** The question that was scrolled to, and where that was. */
  const followed = useRef({ id: 0, top: 0 });
  const last = pairs.at(-1);
  // The panel gave the focus to its own button when this took long to load. In the chat, or in another field, it stays.
  useLayoutEffect(() => {
    if (document.activeElement?.closest('.right-panel__head')) field.current?.focus({ preventScroll: true });
  }, []);
  // A new question, and the beginning of its answer unless the user reads elsewhere by then: the rest is read by scrolling down.
  useLayoutEffect(() => {
    const box = talk.current!;
    if (!last || followed.current.id === last.id && Math.abs(box.scrollTop - followed.current.top) > 1) return;
    box.scrollTop = (box.lastElementChild as HTMLElement).offsetTop - box.offsetTop - ROOM_ABOVE;
    // Not further than the talk goes, so it is read back.
    followed.current = { id: last.id, top: box.scrollTop };
  }, [last?.id, last?.state]); // eslint-disable-line react-hooks/exhaustive-deps

  const isRunning = isAsking(aside);
  const isLong = isTooLong(text);
  function ask(): void {
    askTyped(threadId);
    field.current?.focus();
  }
  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>): void {
    // WebKit ends a composition with a keydown that only the key code tells apart.
    if (e.key !== 'Enter' || e.nativeEvent.isComposing || e.keyCode === 229 || e.altKey || !isSending(e, sendKey)) return;
    e.preventDefault();
    if (!e.repeat) ask();
  }

  const name = tr('Zadaj pytanie');
  const stopName = tr('Zatrzymaj odpowiedź');
  return (
    <RowThread.Provider value={threadId}>
      <div className="chat-aside" data-testid="chat-aside">
        <div ref={talk} className="chat-aside__talk ui-scroll-edges" role="log" aria-label={tr('Pytanie poboczne')} aria-busy={isRunning} tabIndex={pairs.length > 0 ? 0 : undefined}>
          <p className="chat-aside__note">{tr('Zapytaj o ten czat. Nic stąd do niego nie trafia.')}</p>
          {pairs.map((pair) => (
            <div key={pair.id} className="chat-aside__pair">
              <div className="chat-user"><div className="chat-user__text">{pair.question}</div></div>
              <Answer threadId={threadId} pair={pair} />
            </div>
          ))}
        </div>
        <div className="chat-aside__foot">
          {isLong && <div id={hintId} className="chat-composer__hint" role="alert">{tr('Pytanie może mieć najwyżej {count} znaków.', { count: MAX_ASIDE })}</div>}
          <div className="chat-composer">
            <div className="chat-composer__row">
              <div className="chat-composer__text">
                <Textarea
                  ref={field} className="chat-composer__field" bare autoGrow rows={1} maxRows={8} value={text} placeholder={name} aria-label={name}
                  aria-describedby={isLong ? hintId : undefined} data-first-focus="" testId="chat-aside-field"
                  onChange={(next) => typeAside(threadId, next)} onKeyDown={onKeyDown}
                />
              </div>
              {isRunning ? (
                <Button key="stop" variant="secondary" round icon="stop" aria-label={stopName} title={stopName} loading={last?.state === 'stopping'} testId="chat-aside-stop" onClick={() => { stopAside(threadId); field.current?.focus(); }} />
              ) : (
                <Button key="send" variant="primary" round icon="arrow-up" aria-label={name} title={`${name} (${sendKeyText(sendKey)})`} disabled={!text.trim() || isLong} testId="chat-aside-send" onClick={ask} />
              )}
            </div>
          </div>
        </div>
      </div>
    </RowThread.Provider>
  );
}
