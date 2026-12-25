/** The messages the agent gets later, above the composer: until it is ready or done, or until the user sends them. The service owns the queue; this shows and edits it. */
import { Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Attachment } from '../../../shared/chat';
import type { QueuedMessage } from '../../../shared/chatEvents';
import { errorText, tr as say, useI18n } from '../i18n';
import { getS, toast } from '../store';
import { Button } from '../ui/Button';
import { IconButton } from '../ui/IconButton';
import { Textarea } from '../ui/Textarea';
import { chatError, chatFailure } from './chatCall';
import { fileName } from './chatText';
import { changeContent, returnToContent } from './composerContent';
import { agentTransportOf, dropText, editQueued, moveQueued, removeQueued } from './composerLogic';
import { composerField } from './composerField';
import { UnseenPictures } from './ComposerPictures';
import { ComposerQuotes, QueuedText } from './ComposerQuotes';
import { withFolderTrust } from './folderTrust';
import { queueWait } from './nextStep';
import { editedText, editOf, keepQueueEdit, quotesOfEdit, setQueueEdit, useQueueEdit, withoutQuote, type QueueEdit } from './queueEdit';
import { getThread, isStarting, useThread } from './threadIndex';
import { useThreadValue } from './threadStore';
import { chatWire } from './wire';

/** Tells the user when the service refused a change of the queue; whether it took it. */
async function saveQueue(threadId: string, items: QueuedMessage[]): Promise<boolean> {
  const error = await chatError(() => window.mc.chat.setQueue(threadId, items));
  if (error !== null) toast(say('Nie udało się zmienić kolejki: {error}', { error: errorText(error) }), 'error');
  return error === null;
}

/** Between two turns the queue rests for a moment: that is no wait. */
const WAIT_SHOWN_MS = 400;

/** Why the messages wait for the user, once they do. */
function useQueueWait(threadId: string): ReturnType<typeof queueWait> {
  const now = useThreadValue(threadId, queueWait);
  const isOnItsWay = isStarting(useThread(threadId));
  const [shown, show] = useState<typeof now>(null);
  useEffect(() => {
    const timer = setTimeout(() => show(now), WAIT_SHOWN_MS);
    return () => clearTimeout(timer);
  }, [now]);
  return isOnItsWay || now === null ? null : shown;
}

/** What becomes of the messages: they wait for the user, for the start of the agent or for the end of its turn. It promises nothing
 *  as soon as one of them needs the user. */
function useQueueTitle(threadId: string, count: number): string {
  const { tr } = useI18n();
  const isStart = isStarting(useThread(threadId));
  const now = useThreadValue(threadId, (m) => (m.queue.some(({ parked, unseen }) => parked || unseen?.length) ? 'user' : m.starting || isStart && !m.working ? 'start' : m.working ? 'turn' : 'user'));
  const [shown, show] = useState(now);
  useEffect(() => {
    if (now !== 'user') return show(now);
    const timer = setTimeout(() => show(now), WAIT_SHOWN_MS);
    return () => clearTimeout(timer);
  }, [now]);
  if (shown === 'user') return tr('Czeka na wysłanie ({count})', { count });
  if (shown === 'start') return count === 1 ? tr('Wyśle się, gdy agent będzie gotowy') : tr('Wyślą się, gdy agent będzie gotowy ({count})', { count });
  return count === 1 ? tr('Wyśle się, gdy agent skończy') : tr('Wyślą się po kolei, gdy agent skończy ({count})', { count });
}

export function QueuePanel({ threadId }: { threadId: string }) {
  const { tr } = useI18n();
  const queue = useThreadValue(threadId, (m) => m.queue);
  // At rest the message starts the next turn, which every provider can. While a turn runs it has to go into that one.
  const isWorking = useThreadValue(threadId, (m) => m.working);
  const canSend = useThreadValue(threadId, (m) => !m.working || m.caps?.steer === true);
  /** A change made here, shown until the service reports the queue it left. */
  const [changed, setChanged] = useState<{ of: typeof queue; items: QueuedMessage[] } | null>(null);
  const editing = useQueueEdit(threadId);
  const setEditing = (edit: QueueEdit | null) => setQueueEdit(threadId, edit);
  const editField = useRef<HTMLTextAreaElement>(null);
  const items = changed?.of === queue ? changed.items : queue;
  const wait = useQueueWait(threadId);
  const title = useQueueTitle(threadId, items.length);
  /** What is edited, and what stood behind it, waits even when nothing else keeps the queue. */
  const reason = editing && !isWorking && wait === 'Kolejka czeka na Ciebie' ? 'Kolejka czeka, aż skończysz edycję' : wait;
  const next = items.find(({ unseen, parked }) => !unseen?.length && (parked || !isWorking));
  /** The changes go to the service one after another: a message is let go only with its new text. */
  const calls = useRef<Promise<unknown>>(Promise.resolve());
  const latest = useRef({ queue, items });
  latest.current = { queue, items };

  // A chat that is shown again has no queue until its model is read.
  const isRead = useThreadValue(threadId, (m) => m.version > 0);
  const isEditShown = editing !== null && items.some(({ id }) => id === editing.item.id);
  const isEditedGone = isRead && editing !== null && !isEditShown;
  useEffect(() => {
    if (!editing || !isEditedGone) return;
    // The message went out as it was: the new text is not lost.
    if (editedText(editing) !== editing.item.text) returnToContent(threadId, { text: editedText(editing), attachments: [] });
    setQueueEdit(threadId, null);
  }, [threadId, editing, isEditedGone]);

  const editedId = editing?.item.id;
  // The text is continued at its end, also when the field comes back with a queue that is read again.
  useLayoutEffect(() => editField.current?.setSelectionRange(editField.current.value.length, editField.current.value.length), [editedId, isEditShown]);
  useEffect(() => {
    if (editedId === undefined) return undefined;
    // It is not sent while it is open here; when the service did not hear that, it goes out as it was.
    const hold = (id: string | null) => { calls.current = calls.current.then(() => window.mc.chat.holdQueued(threadId, id)).catch(() => {}); };
    hold(editedId);
    // The user goes to another chat: a new text waits for them with its message.
    return () => { if (!keepQueueEdit(threadId, editedId)) hold(null); };
  }, [threadId, editedId]);

  async function change(next: QueuedMessage[]): Promise<boolean> {
    setChanged({ of: latest.current.queue, items: next });
    const saving = calls.current.then(() => saveQueue(threadId, next));
    calls.current = saving;
    const saved = await saving;
    if (!saved) setChanged(null);
    return saved;
  }

  async function sendNow(item: QueuedMessage): Promise<void> {
    // The service takes it out of the queue itself: it knows who queued it, and it never goes out twice.
    const failure = await chatFailure(() => withFolderTrust(() => window.mc.chat.sendQueued(threadId, item.id)));
    changeContent(threadId, { failure: failure ?? undefined });
  }

  /** The message `id` without the pictures `gone`; an agent finds those that were saved by their `paths`. */
  function withoutPictures(id: string, gone: readonly Attachment[], paths: string[]): void {
    // Saving takes a while: the queue is another one by now, and the user may have gone to another thread.
    const { queue: now } = chatWire().store(threadId).get();
    const all = latest.current.queue === now ? latest.current.items : now;
    const item = all.find((m) => m.id === id);
    if (!item) return;
    const thread = getThread(threadId);
    const { text: named } = dropText(paths.map((abs) => ({ kind: 'file', abs })), {
      transport: agentTransportOf(thread?.provider ?? ''), cwd: thread?.cwd ?? '', platform: window.mc.platform, shell: getS().settings.shell,
    });
    const was = editOf(item);
    const text = editedText({ ...was, words: [was.words.trimEnd(), named.trimEnd()].filter(Boolean).join(' ') });
    const attachments = item.attachments.filter(({ media }) => !gone.some((a) => a.media?.id === media?.id));
    // Nothing is left of a message that was only a picture.
    if (!text && attachments.length === 0) void change(removeQueued(all, id));
    else void change(all.map((m) => (m.id === id ? { ...m, text, attachments } : m)));
  }

  function saveEdit(): void {
    if (!editing) return;
    const { item, words } = editing;
    if (!words.trim() && item.attachments.length === 0) return;
    const text = editedText(editing);
    setEditing(null);
    if (text !== item.text) void change(editQueued(items, item.id, text));
  }

  if (items.length === 0) return null;
  return (
    <section className="chat-queue" aria-label={title} data-testid="chat-queue">
      <div className="chat-queue__head">
        <div className="chat-queue__title">{title}</div>
        <div className="chat-queue__wait" role="status" data-testid="chat-queue-wait">{next && reason && tr(reason)}</div>
        {next && !editing && wait && (
          <Button
            size="sm" icon="play" testId="chat-queue-resume"
            onClick={() => {
              // The button goes with the turn that begins.
              composerField()?.focus();
              void sendNow(next);
            }}
          >
            {tr('Wznów')}
          </Button>
        )}
      </div>
      <ol className="chat-queue__list">
        {items.map((item, i) => {
          const { id, text, attachments } = item;
          if (editing?.item.id === id) {
            return (
              <li key={id} className="chat-queue__item" data-testid={`chat-queue-item-${id}`}>
                <div className="chat-queue__edit">
                  <ComposerQuotes
                    id={`chat-queue-quotes-${id}`}
                    quotes={quotesOfEdit(editing)}
                    onRemove={(index) => {
                      setEditing(withoutQuote(editing, index));
                      editField.current?.focus();
                    }}
                  />
                  <Textarea
                    ref={editField}
                    className="chat-queue__field"
                    aria-label={tr('Edytuj')}
                    autoFocus
                    autoGrow
                    rows={1}
                    value={editing.words}
                    data-ui-own-escape=""
                    onChange={(words) => setEditing({ ...editing, words })}
                    onKeyDown={(e) => {
                      if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                      if (e.key === 'Escape') setEditing(null);
                      else if (e.key === 'Enter' && !e.shiftKey) saveEdit();
                      else return;
                      e.preventDefault();
                      e.stopPropagation();
                    }}
                  />
                </div>
                <IconButton icon="check" size="sm" label={tr('Zapisz')} onClick={saveEdit} />
                <IconButton icon="close" size="sm" label={tr('Anuluj')} onClick={() => setEditing(null)} />
              </li>
            );
          }
          const unseen = attachments.filter(({ media }) => media && item.unseen?.includes(media.id));
          return (
            <Fragment key={id}>
              <li className="chat-queue__item" data-testid={`chat-queue-item-${id}`}>
                <QueuedText text={text} files={attachments.map(({ path, media }) => media?.name ?? fileName(path))} />
                {canSend && unseen.length === 0 && <IconButton icon="send" size="sm" label={tr('Wyślij teraz')} testId={`chat-queue-send-${id}`} onClick={() => void sendNow(item)} />}
                <IconButton icon="move-up" size="sm" label={tr('Przesuń wyżej')} disabled={i === 0} testId={`chat-queue-up-${id}`} onClick={() => void change(moveQueued(items, id, -1))} />
                <IconButton icon="move-down" size="sm" label={tr('Przesuń niżej')} disabled={i === items.length - 1} testId={`chat-queue-down-${id}`} onClick={() => void change(moveQueued(items, id, 1))} />
                <IconButton icon="edit" size="sm" label={tr('Edytuj')} testId={`chat-queue-edit-${id}`} onClick={() => setEditing(editOf(item))} />
                <IconButton icon="trash" size="sm" label={tr('Usuń wiadomość')} testId={`chat-queue-remove-${id}`} onClick={() => void change(removeQueued(items, id))} />
              </li>
              {unseen.length > 0 && (
                <li className="chat-queue__held">
                  <UnseenPictures unseen={unseen} threadId={threadId} place={{ thread: threadId }} onChoose={(gone, paths) => withoutPictures(id, gone, paths)} />
                </li>
              )}
            </Fragment>
          );
        })}
      </ol>
    </section>
  );
}
