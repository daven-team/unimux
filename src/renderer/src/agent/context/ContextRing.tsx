/** How full the conversation is: a small ring in the composer, and behind it a card with the numbers and the two ways to get room. */
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { ContextUse } from '../../../../shared/chatEvents';
import { canCompact, usedPercent } from '../../../../shared/contextUse';
import { useI18n } from '../../i18n';
import { Icon } from '../../ui/Icon';
import { IconButton } from '../../ui/IconButton';
import { ItemButton } from '../../ui/Item';
import { Meter } from '../../ui/Meter';
import { focusableIn } from '../../ui/layers';
import { Popover } from '../../ui/Popover';
import { UsedRing } from '../../ui/Ring';
import { agentTransportOf } from '../composerLogic';
import { composerFieldOf } from '../composerField';
import { askNewChat, newChatLabel } from '../newChat';
import { isStarting, useThread } from '../threadIndex';
import { hasAnswered } from '../threadModel';
import { useThreadValue } from '../threadStore';
import { compactChat } from './compactChat';
import { shortTokens } from './tokens';
import './context.css';

/** From here on it is nearly full, where nobody knows when the agent makes room by itself. */
const NEARLY_FULL = 90;

/** What the session said last, else what the list of the chats kept of an earlier one. */
function useContextUse(threadId: string): ContextUse | null {
  const kept = useThread(threadId)?.context;
  const told = useThreadValue(threadId, (m) => m.context);
  return (told === undefined ? kept : told) ?? null;
}

/** `threadId`: null in an empty chat, which has nothing to show. */
export function ContextRing({ id, threadId }: { id: string; threadId: string | null }) {
  return threadId === null ? null : <RingOf key={threadId} id={id} threadId={threadId} />;
}

function RingOf({ id, threadId }: { id: string; threadId: string }) {
  const { tr } = useI18n();
  const context = useContextUse(threadId);
  const button = useRef<HTMLButtonElement>(null);
  const [isOpen, setIsOpen] = useState(false);
  // A window of nothing is no answer.
  if (!context || !(context.window > 0)) return null;
  const n = usedPercent(context);
  return (
    <>
      <IconButton
        ref={button}
        icon={<UsedRing used={n} tone={context.compactAt === undefined && n >= NEARLY_FULL ? 'warning' : 'neutral'} />}
        label={tr('Kontekst, zapełniono {n}%', { n })}
        pressed={isOpen || undefined}
        aria-haspopup="dialog"
        aria-expanded={isOpen}
        className="chat-ring"
        testId="chat-context"
        onClick={() => setIsOpen(!isOpen)}
      />
      {isOpen && <ContextCard id={id} threadId={threadId} context={context} anchor={button.current} onClose={() => setIsOpen(false)} />}
    </>
  );
}

interface CardProps {
  id: string;
  threadId: string;
  context: ContextUse;
  anchor: HTMLElement | null;
  onClose: () => void;
}

function ContextCard({ id, threadId, context, anchor, onClose }: CardProps) {
  const { tr, language } = useI18n();
  const box = useRef<HTMLDivElement>(null);
  const thread = useThread(threadId);
  const caps = useThreadValue(threadId, (m) => m.caps);
  const isAnswered = useThreadValue(threadId, hasAnswered);
  const isWorking = useThreadValue(threadId, (m) => m.working || m.starting !== null) || isStarting(thread);
  // A frame later: the card is hidden while it is measured, and what is hidden takes no focus.
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      if (box.current) (focusableIn(box.current)[0] ?? box.current).focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, []);

  function close(): void {
    // A row that cannot be used any more has lost it to the page.
    if (document.activeElement === document.body || box.current?.contains(document.activeElement)) anchor?.focus({ preventScroll: true });
    onClose();
  }

  /** The arrows go round the rows. Tab leaves the card, which stands at the end of the page: back to the ring it belongs to. */
  function onKeyDown(e: KeyboardEvent): void {
    const rows = focusableIn(box.current!);
    const at = rows.indexOf(document.activeElement as HTMLElement);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (rows.length > 0) rows[e.key === 'ArrowDown' ? (at + 1) % rows.length : (at > 0 ? at : rows.length) - 1].focus();
    } else if (e.key === 'Tab' && rows[at + (e.shiftKey ? -1 : 1)] === undefined) {
      e.preventDefault();
      close();
    }
  }

  function compact(): void {
    onClose();
    composerFieldOf(id)?.focus();
    void compactChat(threadId);
  }

  function begin(): void {
    // The question gives the focus back to what had it.
    close();
    void askNewChat(threadId);
  }

  const percent = usedPercent(context);
  const { used, window, compactAt } = context;
  const point = compactAt === undefined ? undefined : usedPercent({ used: compactAt, window });
  // In a group the agent is one of several: it has no chat of its own to begin, and the group goes on.
  const isGroup = thread === undefined || thread.channelId !== undefined;
  const canMakeRoom = !isGroup && !thread.archived && canCompact(agentTransportOf(thread.provider), caps);
  return (
    <Popover open anchor={anchor} placement="top-end" ariaLabel={tr('Kontekst')} className="chat-context" testId="chat-context-card" onClose={close}>
      <div ref={box} tabIndex={-1} onKeyDown={onKeyDown}>
        <div className="chat-context__head">
          <strong>{tr('Kontekst')}</strong>
          <span>{tr('Zapełniono {n}%', { n: percent })}</span>
        </div>
        <Meter value={percent} pace={point} tone={point === undefined && percent >= NEARLY_FULL ? 'warning' : 'neutral'} label={tr('Kontekst')} />
        <p>{tr('{used} z {window} tokenów', { used: shortTokens(used, language), window: shortTokens(window, language) })}</p>
        {point !== undefined && <p>{tr('Kontekst jest kompaktowany automatycznie przy {n}%.', { n: point })}</p>}
        {!isGroup && (
          <>
            <div className="ui-popover__line" />
            {canMakeRoom && (
              <ItemButton
                density="line" iconRight={null} media={<Icon name="compact" size={16} />} title={tr('Kompaktuj')} testId="chat-context-compact"
                disabled={isWorking || !isAnswered} onClick={compact}
              />
            )}
            <ItemButton density="line" iconRight={null} media={<Icon name="chat-plus" size={16} />} title={newChatLabel(thread)} testId="chat-context-new" onClick={begin} />
          </>
        )}
      </div>
    </Popover>
  );
}
