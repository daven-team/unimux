/** The messages that wait for the end of the turn, above the composer. The service owns the queue; this shows and edits it. */
import { useEffect, useState } from 'react';
import type { QueuedMessage } from '../../../shared/chatEvents';
import { errorText, tr as say, useI18n } from '../i18n';
import { toast } from '../store';
import { IconButton } from '../ui/IconButton';
import { Textarea } from '../ui/Textarea';
import { chatError, chatFailure } from './chatCall';
import { fileName } from './chatText';
import { changeContent, returnToContent } from './composerContent';
import { editQueued, moveQueued, removeQueued } from './composerLogic';
import { useThreadValue } from './threadStore';
import { chatWire } from './wire';

/** Tells the user when the service refused a change of the queue; whether it took it. */
async function saveQueue(threadId: string, items: QueuedMessage[]): Promise<boolean> {
  const error = await chatError(() => window.mc.chat.setQueue(threadId, items));
  if (error !== null) toast(say('Nie udało się zmienić kolejki: {error}', { error: errorText(error) }), 'error');
  return error === null;
}

export function QueuePanel({ threadId }: { threadId: string }) {
  const { tr } = useI18n();
  const queue = useThreadValue(threadId, (m) => m.queue);
  const working = useThreadValue(threadId, (m) => m.working);
  const canSteer = useThreadValue(threadId, (m) => m.caps?.steer === true);
  /** A change made here, shown until the service reports the queue it left. */
  const [changed, setChanged] = useState<{ of: typeof queue; items: QueuedMessage[] } | null>(null);
  const [editing, setEditing] = useState<{ item: QueuedMessage; text: string } | null>(null);
  const items = changed?.of === queue ? changed.items : queue;

  const isEditedGone = editing !== null && !items.some(({ id }) => id === editing.item.id);
  useEffect(() => {
    if (!editing || !isEditedGone) return;
    // The message went out as it was: the new text is not lost.
    if (editing.text !== editing.item.text) returnToContent(threadId, { text: editing.text, attachments: [] });
    setEditing(null);
  }, [threadId, editing, isEditedGone]);

  async function change(next: QueuedMessage[]): Promise<boolean> {
    setChanged({ of: queue, items: next });
    const saved = await saveQueue(threadId, next);
    if (!saved) setChanged(null);
    return saved;
  }

  async function sendNow(item: QueuedMessage): Promise<void> {
    const others = removeQueued(items, item.id);
    // An idle thread puts a sent message behind the queue and starts with the head (a failed start leaves such a queue):
    // `item` becomes the head and the last message is the one sent.
    const order = working ? [...others, item] : [item, ...others];
    const sent = order.pop()!;
    // Out of the queue first: it must not go out twice.
    if (!await change(order)) return;
    const failure = await chatFailure(() => window.mc.chat.send(threadId, { text: sent.text, attachments: sent.attachments }, working ? 'steer' : 'queue'));
    changeContent(threadId, { failure: failure ?? undefined });
    if (failure === null) return;
    // Others may have joined the queue meanwhile.
    const now = removeQueued(chatWire().store(threadId).get().queue, sent.id);
    await change(sent === item ? [sent, ...now] : [...now, sent]);
  }

  function saveEdit(): void {
    if (!editing) return;
    const { item, text } = editing;
    if (!text.trim() && item.attachments.length === 0) return;
    setEditing(null);
    if (text !== item.text) void change(editQueued(items, item.id, text));
  }

  if (items.length === 0) return null;
  const title = tr('W kolejce ({count})', { count: items.length });
  return (
    <section className="chat-queue" aria-label={title} data-testid="chat-queue">
      <div className="chat-queue__title">{title}</div>
      <ol className="chat-queue__list">
        {items.map((item, i) => {
          const { id, text, attachments } = item;
          if (editing?.item.id === id) {
            return (
              <li key={id} className="chat-queue__item" data-testid={`chat-queue-item-${id}`}>
                <Textarea
                  className="chat-queue__field"
                  aria-label={tr('Edytuj')}
                  autoFocus
                  autoGrow
                  rows={1}
                  value={editing.text}
                  data-ui-own-escape=""
                  onChange={(next) => setEditing({ item, text: next })}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                    if (e.key === 'Escape') setEditing(null);
                    else if (e.key === 'Enter' && !e.shiftKey) saveEdit();
                    else return;
                    e.preventDefault();
                    e.stopPropagation();
                  }}
                />
                <IconButton icon="check" size="sm" label={tr('Zapisz')} onClick={saveEdit} />
                <IconButton icon="close" size="sm" label={tr('Anuluj')} onClick={() => setEditing(null)} />
              </li>
            );
          }
          const shown = [text, ...attachments.map(({ path }) => fileName(path))].filter(Boolean).join(' · ');
          return (
            <li key={id} className="chat-queue__item" data-testid={`chat-queue-item-${id}`}>
              <span className="chat-queue__text" title={shown}>{shown}</span>
              {canSteer && <IconButton icon="send" size="sm" label={tr('Wyślij teraz')} testId={`chat-queue-send-${id}`} onClick={() => void sendNow(item)} />}
              <IconButton icon="move-up" size="sm" label={tr('Przesuń wyżej')} disabled={i === 0} testId={`chat-queue-up-${id}`} onClick={() => void change(moveQueued(items, id, -1))} />
              <IconButton icon="move-down" size="sm" label={tr('Przesuń niżej')} disabled={i === items.length - 1} testId={`chat-queue-down-${id}`} onClick={() => void change(moveQueued(items, id, 1))} />
              <IconButton icon="edit" size="sm" label={tr('Edytuj')} testId={`chat-queue-edit-${id}`} onClick={() => setEditing({ item, text })} />
              <IconButton icon="trash" size="sm" label={tr('Usuń z kolejki')} testId={`chat-queue-remove-${id}`} onClick={() => void change(removeQueued(items, id))} />
            </li>
          );
        })}
      </ol>
    </section>
  );
}
