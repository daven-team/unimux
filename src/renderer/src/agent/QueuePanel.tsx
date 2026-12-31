/** The messages the agent gets later, above the composer: until it is ready or done, or until the user sends them. The service owns the queue; this shows and edits it. */
import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import type { Attachment } from '../../../shared/chat';
import type { QueuedMessage } from '../../../shared/chatEvents';
import { machineTextOf } from '../../../shared/machineText';
import { errorText, tr as say, useI18n } from '../i18n';
import { getS, toast } from '../store';
import { Button } from '../ui/Button';
import { openMenu } from '../ui/ContextMenu';
import { cx } from '../ui/cx';
import { IconButton } from '../ui/IconButton';
import { Textarea } from '../ui/Textarea';
import { chatError, chatFailure } from './chatCall';
import { chatHost } from './chatHost';
import { fileName } from './chatText';
import { changeContent, returnToContent, useComposerContent } from './composerContent';
import { agentTransportOf, dropText, editQueued, moveQueued, moveQueuedTo, removeQueued } from './composerLogic';
import { composerField } from './composerField';
import { UnseenPictures } from './ComposerPictures';
import { ComposerQuotes, QueuedText } from './ComposerQuotes';
import { doInNewThread } from './inNewThread';
import { useMachineLine } from './machineLine';
import { queueWait } from './nextStep';
import { editedText, editOf, keepQueueEdit, quotesOfEdit, setQueueEdit, useQueueEdit, withoutQuote, type QueueEdit } from './queueEdit';
import { useShownCard } from './questionAnswer';
import { getThread, isStarting, useThread } from './threadIndex';
import { usePendingApprovals, useThreadValue } from './threadStore';
import { isSending, modText, useSendKey } from './sendKey';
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
  const thread = useThread(threadId);
  const isArmed = thread?.resumeAt !== undefined;
  const now = useThreadValue(threadId, (m) => queueWait(m, isArmed));
  const isOnItsWay = isStarting(thread);
  const [shown, show] = useState<typeof now>(null);
  useEffect(() => {
    const timer = setTimeout(() => show(now), WAIT_SHOWN_MS);
    return () => clearTimeout(timer);
  }, [now]);
  return isOnItsWay || now === null || thread?.waitsForPlace ? null : shown;
}

/** What becomes of the messages: they wait for the user, for the start of the agent or for the end of its turn. It promises nothing
 *  as soon as one of them needs the user. */
function useQueueTitle(threadId: string, count: number): string {
  const { tr } = useI18n();
  const thread = useThread(threadId);
  const isStart = isStarting(thread);
  const isArmed = thread?.resumeAt !== undefined;
  const now = useThreadValue(threadId, (m) => (m.queue.some(({ parked, unseen }) => parked || unseen?.length) ? 'user' : m.starting || isStart && !m.working ? 'start' : m.working ? 'turn' : isArmed ? 'armed' : 'user'));
  const [shown, show] = useState(now);
  useEffect(() => {
    if (now !== 'user') return show(now);
    const timer = setTimeout(() => show(now), WAIT_SHOWN_MS);
    return () => clearTimeout(timer);
  }, [now]);
  if (thread?.waitsForPlace) return tr('Czeka na wolne miejsce');
  if (shown === 'user') return tr('Czeka na wysłanie ({count})', { count });
  if (shown === 'armed') return count === 1 ? tr('Wyśle się, gdy agent ruszy') : tr('Wyślą się, gdy agent ruszy ({count})', { count });
  if (shown === 'start') return count === 1 ? tr('Wyśle się, gdy agent będzie gotowy') : tr('Wyślą się, gdy agent będzie gotowy ({count})', { count });
  return count === 1 ? tr('Wyśle się, gdy agent skończy') : tr('Wyślą się po kolei, gdy agent skończy ({count})', { count });
}

/** In the small window the messages are one line that leads to where they are changed. */
function QueueLine({ threadId, open }: { threadId: string; open: () => void }) {
  const { tr } = useI18n();
  const count = useThreadValue(threadId, (m) => m.queue.length);
  const { leaving } = useComposerContent(threadId);
  if (count === 0) return null;
  return <Button variant="ghost" size="sm" iconRight="chevron-right" loading={leaving !== undefined} className="chat-queue-line" testId="chat-queue-line" onClick={open}>{tr('W kolejce: {count}', { count })}</Button>;
}

export function QueuePanel({ threadId }: { threadId: string }) {
  const { toMain } = chatHost();
  return toMain ? <QueueLine threadId={threadId} open={() => toMain(threadId).onClick()} /> : <Queue threadId={threadId} />;
}

function Queue({ threadId }: { threadId: string }) {
  const { tr } = useI18n();
  const sendKey = useSendKey();
  const lineOf = useMachineLine(useThread(threadId));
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
  // In a group the agent answers to the others.
  const canMoveOut = useThread(threadId)?.channelId === undefined;
  const title = useQueueTitle(threadId, items.length);
  const isCardUp = usePendingApprovals(threadId).length > 0;
  /** The user opened the one line that stands for the messages while a card waits. */
  const [isOpened, setOpened] = useState(false);
  const isLine = isCardUp && !isOpened && editing === null;
  const panel = useRef<HTMLElement>(null);
  const line = useRef<HTMLButtonElement>(null);
  /** The focus was in the panel that was folded. */
  const hadFocus = useRef(false);
  function fold(): void {
    hadFocus.current = isCardUp && panel.current?.contains(document.activeElement) === true;
    setOpened(false);
  }
  // Another card needs the height again; what is edited stays open.
  const shownCard = useShownCard(threadId);
  useEffect(() => { if (!isCardUp || editing === null) fold(); }, [isCardUp, shownCard]);
  useLayoutEffect(() => {
    if (isLine && hadFocus.current) line.current?.focus();
    hadFocus.current = false;
  }, [isLine]);
  const editHint = useId();
  const list = useRef<HTMLOListElement>(null);
  /** The message whose row gets the focus back: moving it in the document takes it away. */
  const focused = useRef<string | null>(null);
  const [drag, setDrag] = useState<{ id: string; over: number } | null>(null);
  /** The drop may come before the state of the drag is drawn. */
  const dragged = useRef<string | null>(null);
  const [place, setPlace] = useState('');
  /** What is edited, and what stood behind it, waits even when nothing else keeps the queue. */
  const reason = editing && !isWorking && wait === 'Kolejka czeka na Ciebie' ? 'Kolejka czeka, aż skończysz edycję' : wait;
  const next = items.find(({ unseen, parked }) => !unseen?.length && (parked || !isWorking));
  /** The changes go to the service one after another: a message is let go only with its new text. */
  const calls = useRef<Promise<unknown>>(Promise.resolve());
  const latest = useRef({ queue, items, editing });
  latest.current = { queue, items, editing };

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

  useLayoutEffect(() => {
    if (focused.current === null) return;
    const row = [...list.current?.querySelectorAll<HTMLElement>('[data-row]') ?? []].find(({ dataset }) => dataset.row === focused.current);
    focused.current = null;
    row?.focus();
  }, [items, isLine, editedId]);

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
    const failure = await chatFailure(() => chatHost().withFolderTrust(() => window.mc.chat.sendQueued(threadId, item.id)));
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

  function endEdit(): void {
    focused.current = editing?.item.id ?? null;
    setEditing(null);
  }

  function saveEdit(): void {
    if (!editing) return;
    const { item, words } = editing;
    if (!words.trim() && item.attachments.length === 0) return;
    const text = editedText(editing);
    endEdit();
    if (text !== item.text) void change(editQueued(items, item.id, text));
  }

  function move(id: string, dir: -1 | 1): void {
    const next = moveQueued(items, id, dir);
    const at = next.findIndex((m) => m.id === id);
    if (items[at]?.id === id) return;
    focused.current = id;
    setPlace(tr('{n} z {total}', { n: at + 1, total: next.length }));
    void change(next);
  }

  function remove(id: string): void {
    const at = items.findIndex((m) => m.id === id);
    // The row goes with the focus in it.
    focused.current = (items[at + 1] ?? items[at - 1])?.id ?? null;
    if (focused.current === null) composerField()?.focus();
    void change(removeQueued(items, id));
  }

  /** Held meanwhile, so that it does not go out here too; a refused start leaves it where it was. */
  async function moveOut(item: QueuedMessage): Promise<void> {
    await window.mc.chat.holdQueued(threadId, item.id).catch(() => undefined);
    const isGone = await doInNewThread(threadId, item);
    const now = latest.current.items;
    if (isGone && now.some(({ id }) => id === item.id)) await change(removeQueued(now, item.id));
    // One that is edited meanwhile holds the queue itself.
    if (latest.current.editing === null) await window.mc.chat.holdQueued(threadId, null).catch(() => undefined);
  }

  function onRowKey(e: KeyboardEvent, id: string): void {
    if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    e.preventDefault();
    e.stopPropagation();
    move(id, e.key === 'ArrowUp' ? -1 : 1);
  }

  function openRow(e: { clientX: number; clientY: number; currentTarget: HTMLElement; preventDefault: () => void }, item: QueuedMessage, isSendable: boolean, isMachine: boolean): void {
    e.preventDefault();
    const { id } = item;
    const at = items.indexOf(item);
    // A menu opened with a key has no place of its own.
    const { left, bottom } = e.currentTarget.getBoundingClientRect();
    const [x, y] = e.clientX === 0 && e.clientY === 0 ? [left, bottom] : [e.clientX, e.clientY];
    openMenu(x, y, [
      ...(isSendable ? [{ id: 'send', label: tr('Wyślij teraz'), onSelect: () => void sendNow(item) }] : []),
      ...(canMoveOut && !isMachine && !item.unseen?.length ? [{ id: 'thread', label: tr('Zrób w nowym wątku'), testId: `chat-queue-thread-${id}`, onSelect: () => void moveOut(item) }] : []),
      ...(isMachine ? [] : [{ id: 'edit', label: tr('Edytuj'), onSelect: () => setEditing(editOf(item)) }]),
      { id: 'up', label: tr('Przesuń wyżej'), shortcut: modText('Alt+Up'), disabled: at === 0, testId: `chat-queue-up-${id}`, onSelect: () => move(id, -1) },
      { id: 'down', label: tr('Przesuń niżej'), shortcut: modText('Alt+Down'), disabled: at === items.length - 1, testId: `chat-queue-down-${id}`, onSelect: () => move(id, 1) },
      { separator: true },
      { id: 'remove', label: tr('Usuń'), danger: true, onSelect: () => remove(id) },
    ]);
  }

  if (items.length === 0) return null;
  if (isLine) {
    return (
      <Button
        ref={line} variant="ghost" size="sm" iconRight="chevron-down" className="chat-queue-line" aria-expanded={false} testId="chat-queue-line"
        onClick={() => {
          focused.current = items[0].id;
          setOpened(true);
        }}
      >
        {tr('Czekające wiadomości: {count}', { count: items.length })}
      </Button>
    );
  }
  return (
    <section ref={panel} className="chat-queue" aria-label={title} data-testid="chat-queue">
      <div className="chat-queue__head">
        {/* One line: why they wait says more than that they do. */}
        {!(next && reason) && <div className="chat-queue__title">{title}</div>}
        <div className="chat-queue__wait" role="status" title={next && reason ? tr(reason) : undefined} data-testid="chat-queue-wait">{next && reason && tr(reason)}</div>
        <span className="sr-only" role="status">{place}</span>
        {next && !editing && wait && (
          <Button
            size="sm" testId="chat-queue-resume"
            onClick={() => {
              // The button goes with the turn that begins.
              composerField()?.focus();
              void sendNow(next);
            }}
          >
            {tr('Wznów')}
          </Button>
        )}
        {isCardUp && !editing && <IconButton icon="chevron-down" size="sm" className="chat-queue__fold" aria-expanded label={tr('Zwiń')} testId="chat-queue-fold" onClick={fold} />}
        <span id={editHint} hidden>{tr('Edytuj')}</span>
      </div>
      <ol ref={list} className="chat-queue__list" onDragOver={(e) => { if (dragged.current) e.preventDefault(); }}>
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
                      if (e.key === 'Escape') endEdit();
                      else if (e.key === 'Enter' && isSending(e, sendKey)) saveEdit();
                      else return;
                      e.preventDefault();
                      e.stopPropagation();
                    }}
                  />
                </div>
                <IconButton icon="check" size="sm" label={tr('Zapisz')} onClick={saveEdit} />
                <IconButton icon="close" size="sm" label={tr('Anuluj')} onClick={endEdit} />
              </li>
            );
          }
          const unseen = attachments.filter(({ media }) => media && item.unseen?.includes(media.id));
          const isSendable = canSend && unseen.length === 0;
          // Nobody edits what unimux wrote: it is a line that says what it means.
          const isMachine = machineTextOf(text) !== null;
          return (
            <Fragment key={id}>
              <li
                className={cx('ui-row chat-queue__item', drag?.id === id && 'is-dragged', drag !== null && drag.over === i && drag.id !== id && 'is-over')}
                data-testid={`chat-queue-item-${id}`}
                draggable
                onContextMenu={(e) => openRow(e, item, isSendable, isMachine)}
                onDragStart={(e) => {
                  e.dataTransfer.effectAllowed = 'move';
                  e.dataTransfer.setData('text/plain', text);
                  dragged.current = id;
                  setDrag({ id, over: i });
                }}
                onDragOver={() => { if (drag && drag.over !== i) setDrag({ ...drag, over: i }); }}
                onDrop={(e) => {
                  if (!dragged.current) return;
                  e.preventDefault();
                  if (dragged.current !== id) void change(moveQueuedTo(items, dragged.current, i));
                  dragged.current = null;
                  setDrag(null);
                }}
                onDragEnd={() => {
                  dragged.current = null;
                  setDrag(null);
                }}
              >
                <Button
                  variant="ghost" className="chat-queue__row" data-row={id}
                  aria-keyshortcuts={items.length > 1 ? 'Alt+ArrowUp Alt+ArrowDown' : undefined} onKeyDown={(e) => onRowKey(e, id)}
                  {...(isMachine
                    ? { 'aria-haspopup': 'menu' as const, testId: `chat-queue-row-${id}`, onClick: (e: MouseEvent<HTMLButtonElement>) => openRow(e, item, isSendable, isMachine) }
                    : { 'aria-describedby': editHint, testId: `chat-queue-edit-${id}`, onClick: () => setEditing(editOf(item)) })}
                >
                  {isMachine ? <div className="chat-queue__text">{lineOf(text)}</div> : <QueuedText text={text} files={attachments.map(({ path, media }) => media?.name ?? fileName(path))} />}
                </Button>
                <span className="chat-queue__actions">
                  {isSendable && <IconButton icon="arrow-up" size="sm" label={tr('Wyślij teraz')} testId={`chat-queue-send-${id}`} onClick={() => void sendNow(item)} />}
                  <IconButton icon="trash" size="sm" label={tr('Usuń')} testId={`chat-queue-remove-${id}`} onClick={() => remove(id)} />
                </span>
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
