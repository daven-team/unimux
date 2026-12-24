/** The messages that wait for the end of the turn, above the composer. The service owns the queue; this shows and edits it. */
import { Fragment, useEffect, useState } from 'react';
import type { Attachment } from '../../../shared/chat';
import type { QueuedMessage } from '../../../shared/chatEvents';
import { errorText, tr as say, useI18n } from '../i18n';
import { getS, toast } from '../store';
import { IconButton } from '../ui/IconButton';
import { Textarea } from '../ui/Textarea';
import { chatError, chatFailure } from './chatCall';
import { fileName } from './chatText';
import { changeContent, returnToContent } from './composerContent';
import { agentTransportOf, dropText, editQueued, isPasted, moveQueued, removeQueued } from './composerLogic';
import { UnseenPictures } from './ComposerPictures';
import { withFolderTrust } from './folderTrust';
import { getThread } from './threadIndex';
import { useThreadValue } from './threadStore';

/** Tells the user when the service refused a change of the queue; whether it took it. */
async function saveQueue(threadId: string, items: QueuedMessage[]): Promise<boolean> {
  const error = await chatError(() => window.mc.chat.setQueue(threadId, items));
  if (error !== null) toast(say('Nie udało się zmienić kolejki: {error}', { error: errorText(error) }), 'error');
  return error === null;
}

export function QueuePanel({ threadId }: { threadId: string }) {
  const { tr } = useI18n();
  const queue = useThreadValue(threadId, (m) => m.queue);
  // At rest the message starts the next turn, which every provider can. While a turn runs it has to go into that one.
  const canSend = useThreadValue(threadId, (m) => !m.working || m.caps?.steer === true);
  /** A message with a pasted picture waits then until the user says what to do with it. */
  const isBlind = useThreadValue(threadId, (m) => m.caps?.images === false);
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
    // The service takes it out of the queue itself: it knows who queued it, and it never goes out twice.
    const failure = await chatFailure(() => withFolderTrust(() => window.mc.chat.sendQueued(threadId, item.id)));
    changeContent(threadId, { failure: failure ?? undefined });
  }

  /** The message without the pictures `gone`; an agent finds those that were saved by their `paths`. */
  function withoutPictures(item: QueuedMessage, gone: readonly Attachment[], paths: string[]): void {
    const thread = getThread(threadId);
    const { text: named } = dropText(paths.map((abs) => ({ kind: 'file', abs })), {
      transport: agentTransportOf(thread?.provider ?? ''), cwd: thread?.cwd ?? '', platform: window.mc.platform, shell: getS().settings.shell,
    });
    const text = [item.text.trimEnd(), named.trimEnd()].filter(Boolean).join(' ');
    const attachments = item.attachments.filter((a) => !gone.includes(a));
    // Nothing is left of a message that was only a picture.
    if (!text && attachments.length === 0) void change(removeQueued(items, item.id));
    else void change(items.map((m) => (m.id === item.id ? { ...m, text, attachments } : m)));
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
          const shown = [text, ...attachments.map(({ path, media }) => media?.name ?? fileName(path))].filter(Boolean).join(' · ');
          return (
            <Fragment key={id}>
              <li className="chat-queue__item" data-testid={`chat-queue-item-${id}`}>
                <span className="chat-queue__text" title={shown}>{shown}</span>
                {canSend && !(isBlind && attachments.some(isPasted)) && <IconButton icon="send" size="sm" label={tr('Wyślij teraz')} testId={`chat-queue-send-${id}`} onClick={() => void sendNow(item)} />}
                <IconButton icon="move-up" size="sm" label={tr('Przesuń wyżej')} disabled={i === 0} testId={`chat-queue-up-${id}`} onClick={() => void change(moveQueued(items, id, -1))} />
                <IconButton icon="move-down" size="sm" label={tr('Przesuń niżej')} disabled={i === items.length - 1} testId={`chat-queue-down-${id}`} onClick={() => void change(moveQueued(items, id, 1))} />
                <IconButton icon="edit" size="sm" label={tr('Edytuj')} testId={`chat-queue-edit-${id}`} onClick={() => setEditing({ item, text })} />
                <IconButton icon="trash" size="sm" label={tr('Usuń z kolejki')} testId={`chat-queue-remove-${id}`} onClick={() => void change(removeQueued(items, id))} />
              </li>
              {isBlind && attachments.some(isPasted) && (
                <li className="chat-queue__held">
                  <UnseenPictures attachments={attachments} threadId={threadId} place={{ thread: threadId }} onChoose={(gone, paths) => withoutPictures(item, gone, paths)} />
                </li>
              )}
            </Fragment>
          );
        })}
      </ol>
    </section>
  );
}
