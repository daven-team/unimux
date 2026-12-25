/** Where the user writes to an agent: the message with its pictures, the queue above it and the stop button while the agent works. */
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import type { SendMode, UserInput } from '../../../shared/chat';
import type { AdapterCaps } from '../../../shared/chatEvents';
import { MAX_DROP_ITEMS } from '../../../shared/pathDrop';
import { displayCombo, parseDefault } from '../../../shared/shortcuts';
import { isFileDrag, readFileDrop, type FileDrop } from '../fileDrop';
import { showTerminalTabs } from '../files';
import { errorText, tr as say, useI18n } from '../i18n';
import { getLibraryChatTarget, setLibraryChatTarget } from '../library/chatTarget';
import { useAppMode } from '../shell/appModeActions';
import { fillSnippetForChat, type ChatPlace } from '../snippetSend';
import { getS, toast, useStore } from '../store';
import { Button } from '../ui/Button';
import { openMenuAt } from '../ui/ContextMenu';
import { cx } from '../ui/cx';
import { IconButton } from '../ui/IconButton';
import { Textarea } from '../ui/Textarea';
import { useAgent, useAgentUi } from './agentUi';
import { chatError, chatFailure } from './chatCall';
import { failureOf } from './chatErrors';
import { ChatFailureNote } from './ChatFailureNote';
import { addForLater, appendToComposer, changeContent, contentOf, draftKey, isAdding, isEmptyContent, rememberSent, removeQuote, returnToContent, sendWhenAdded, sentTexts, takeLater, useComposerContent, whileReading, type ComposerMessage, type DraftThread } from './composerContent';
import { flushComposerDrafts } from './composerDrafts';
import { readDrop } from './composerDrop';
import { setComposerField } from './composerField';
import { agentTransportOf, composerKey, dropText, isPasted, pasteText, recalledText, seesPictures, splitDrop, startsWithMention, type DroppedFile } from './composerLogic';
import { addPasted, addPictureFile, dropPictures, pictureError } from './pictureCopy';
import { PictureList, UnseenPictures } from './ComposerPictures';
import { ComposerQuotes } from './ComposerQuotes';
import { isNotNow, withFirstSteps } from './firstSend';
import { forgetStop, forgetStopAtRest, noteStop, useIsStopping } from './stopping';
import { QueuePanel } from './QueuePanel';
import { sameQuotes, splitQuotes, withQuotes } from './quotes';
import { revealChat } from './rightPanelActions';
import { enterChoice, SlashPrompts, slashPrompts, slashSkills, useSlashSkills, type SlashChoice } from './SlashPrompts';
import { isStarting, useThread } from './threadIndex';
import { heldMessage } from './threadModel';
import { useThreadValue } from './threadStore';
import { chatWire } from './wire';
import './composer.css';

type Field = RefObject<HTMLTextAreaElement | null>;

/** Writes `inserted` over the text from `start` to `end`; the caret goes behind it. */
function writeText(id: string, field: Field, start: number, end: number, inserted: string): void {
  const { text, caret } = pasteText(contentOf(id).text, start, end, inserted);
  flushSync(() => changeContent(id, { text }));
  field.current?.focus();
  field.current?.setSelectionRange(caret, caret);
}

/** Puts a text where the caret is; at the end when another thread is on the screen by now. */
function insertAtCaret(id: string, field: Field, inserted: string): void {
  const { length } = contentOf(id).text;
  writeText(id, field, field.current?.selectionStart ?? length, field.current?.selectionEnd ?? length, inserted);
}

/** Like `insertAtCaret`, but a message that is on its way stays as it is: the text waits for what becomes of it. */
function insertText(id: string, field: Field, text: string): void {
  const { starting, due } = contentOf(id);
  if (starting || due) addForLater(id, text);
  else insertAtCaret(id, field, text);
}

/** The text prepared for a composer and what waits there for later; the composer gets them no more. */
function takeSeed(id: string): string {
  const { composerSeed } = useAgentUi.getState();
  const isMine = composerSeed?.key === id;
  if (isMine) useAgentUi.setState({ composerSeed: null });
  return [isMine ? composerSeed.text : '', takeLater(id)].filter(Boolean).join('\n');
}

/** What the user sent to a thread, the newest last: in this run, and before it as far as the thread is loaded. */
function allSent(threadId: string): readonly string[] {
  const { order, entries } = chatWire().store(threadId).get();
  const now = sentTexts(threadId);
  const before = order.flatMap((key) => {
    const entry = entries.get(key);
    return entry?.kind === 'user' && !entry.isAutomatic && entry.text.trim() ? [entry.text] : [];
  });
  return [...new Set([...before, ...now].map(sameQuotes).reverse())].reverse();
}

interface MessageBoxProps {
  /** The key of its content (`composerContent.ts`). */
  id: string;
  field: Field;
  place: ChatPlace;
  /** The thread it writes to; a draft has none yet. */
  threadId: string | null;
  provider: string | null;
  /** What the session of the thread said. */
  caps?: AdapterCaps | null;
  /** Its members get what begins with their names. */
  isInChannel?: boolean;
  /** The agent works and takes messages meanwhile: the user may also let one wait until it is done. */
  canWait?: boolean;
  /** `queue`: the message waits until the agent is done, when it works. */
  onSend: (input: UserInput, mode: SendMode) => void;
  /** Controls next to the send button. */
  children?: ReactNode;
}

function MessageBox({ id, field, place, threadId, provider, caps = null, isInChannel = false, canWait = false, onSend, children }: MessageBoxProps) {
  const { tr } = useI18n();
  const content = useComposerContent(id);
  const { text, attachments, quotes = [], starting = false, due = false, adding = 0, later } = content;
  const waits = isAdding(content);
  const transport = provider === null ? null : agentTransportOf(provider);
  const sees = seesPictures(transport, caps);
  const isForMembers = (now: ComposerMessage) => isInChannel && startsWithMention(now.text);
  const unseenOf = (now: ComposerMessage) => (sees === false && !isForMembers(now) ? now.attachments.filter(isPasted) : []);
  const unseen = unseenOf(content);
  const box = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const quotesId = useId();
  const [isDropTarget, setIsDropTarget] = useState(false);
  const [slash, setSlash] = useState(false);
  const isSlash = slash && text.startsWith('/');
  const skills = useSlashSkills(place.projectId, isSlash);
  const choices = isSlash ? [...slashPrompts(place.projectId, text.slice(1)), ...slashSkills(skills, provider ?? '', text.slice(1))] : [];
  const picked = enterChoice(choices, text.slice(1));
  const isLocked = starting || due;

  const fieldRef = useCallback((el: HTMLTextAreaElement | null) => {
    field.current = el;
    setComposerField(el);
  }, [field]);
  // A text that was left here is continued at its end.
  useLayoutEffect(() => field.current?.setSelectionRange(text.length, text.length), []);
  // A text prepared for this composer takes the place of what was in it; the user sends it. A message that starts a thread stays whole.
  const seed = useAgentUi(({ composerSeed }) => (composerSeed?.key === id ? composerSeed.text : null));
  useLayoutEffect(() => {
    if (seed === null || isLocked) return;
    // The caret waits for the render that puts the text in the field.
    if (text !== seed) return changeContent(id, { text: seed });
    setSlash(false);
    useAgentUi.setState({ composerSeed: null });
    field.current?.focus();
    field.current?.setSelectionRange(seed.length, seed.length);
  }, [id, field, seed, isLocked, text]);
  // What came while the message was on its way stands behind it once the message stays here after all.
  useLayoutEffect(() => {
    if (later && !isLocked && seed === null) appendToComposer(id, takeLater(id));
  }, [id, seed, isLocked, later]);

  const isEmpty = unseen.length > 0 || !text.trim() && attachments.length === 0 && !waits;
  const laterKey = displayCombo(parseDefault('Mod+Enter', window.mc.platform)!, window.mc.platform);

  function send(mode: SendMode = 'steer'): void {
    // What was pasted a moment ago is there before the next render.
    const now = contentOf(id);
    if (now.starting || now.due || unseenOf(now).length > 0) return;
    if (isAdding(now)) return sendWhenAdded(id, () => latestSend.current(mode));
    if (!now.text.trim() && now.attachments.length === 0) return;
    setSlash(false);
    onSend({ text: withQuotes(now.quotes, now.text.trim()), attachments: [...now.attachments] }, mode);
    field.current?.focus();
  }

  const latestSend = useRef(send);
  latestSend.current = send;

  /** Adds something to the message; `work` answers whether all of it is there. A message that is short of something waits for the user. */
  const add = (work: () => Promise<boolean>): Promise<void> => whileReading(id, async () => {
    if (!await work()) changeContent(id, { due: false });
  });

  async function pick(prompt: SlashChoice): Promise<void> {
    setSlash(false);
    if (prompt.kind === 'skill') return writeText(id, field, 0, text.length, say('Użyj umiejętności „{name}”: ', { name: prompt.name }));
    const snippet = getS().snippets.find((s) => s.id === prompt.id);
    if (!snippet) return;
    const filled = await fillSnippetForChat(snippet, undefined, place);
    if (filled === null) field.current?.focus();
    // In place of the "/" and what was typed after it to find the prompt.
    else if (contentOf(id).text === text) writeText(id, field, 0, text.length, filled);
    else insertAtCaret(id, field, filled);
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>): void {
    // WebKit ends a composition with a keydown that only the key code tells apart.
    const isComposing = e.nativeEvent.isComposing || e.keyCode === 229;
    if (isComposing || isLocked || e.altKey || (e.ctrlKey || e.metaKey) && e.key !== 'Enter') return;
    const isEnter = e.key === 'Enter' && !e.shiftKey;
    if (isEnter) e.preventDefault();
    if (choices.length > 0) {
      if (isEnter && picked) return void pick(picked);
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const found = menu.current?.querySelectorAll<HTMLElement>('[role="menuitem"]');
        found?.[e.key === 'ArrowDown' ? 0 : found.length - 1]?.focus();
        return;
      }
    }
    // One held to clear the text does not take the quote too.
    if (e.key === 'Backspace' && !e.repeat && text === '' && quotes.length > 0) return removeQuote(id, quotes.length - 1);
    const history = threadId === null ? sentTexts(id) : allSent(threadId);
    const isMod = window.mc.platform === 'darwin' ? e.metaKey : e.ctrlKey;
    switch (composerKey({ key: e.key, shiftKey: e.shiftKey, isComposing, isMod }, { text, quotes, history, attachments, isAdding: isAdding(contentOf(id)) })) {
      case 'send':
        send();
        break;
      case 'sendLater':
        send('queue');
        break;
      case 'recall': {
        e.preventDefault();
        const back = splitQuotes(recalledText(history, text, quotes)!);
        changeContent(id, { quotes: back.quotes });
        writeText(id, field, 0, text.length, back.text);
        break;
      }
      case 'slash':
        setSlash(true);
        break;
    }
  }

  /** Pictures go with the message, the paths of all other files into its text. */
  async function addFiles(files: readonly DroppedFile[]): Promise<number> {
    const { pictures, others } = splitDrop(files, sees);
    const { attachments: had } = contentOf(id);
    const refused = await Promise.all(pictures.map(async (file) => {
      if (had.some((a) => a.path === file.abs)) return null;
      // What is no picture inside, or too large for one, the agent may still read as a file.
      return addPictureFile(id, file.abs).then(() => null, () => file);
    }));
    const { text: inserted, skipped } = dropText(files.filter((file) => others.includes(file) || refused.includes(file)), {
      transport, cwd: place.cwd, platform: window.mc.platform, shell: getS().settings.shell,
    });
    // An "@" in the middle of a word names no file.
    const { text: written } = contentOf(id);
    const before = written.slice(0, field.current?.selectionStart ?? written.length);
    if (inserted) insertAtCaret(id, field, /\S$/.test(before) ? ` ${inserted}` : inserted);
    else field.current?.focus();
    return skipped;
  }

  const addDrop = (drop: FileDrop): Promise<void> => add(async () => {
    const dropped = await readDrop(drop, place);
    if (!dropped) {
      toast(say('Nie udało się dodać ścieżki.'), 'error');
      return false;
    }
    if (dropped.cut) toast(say('Dodano pierwsze {count} ścieżek', { count: MAX_DROP_ITEMS }));
    const skipped = dropped.rejected + await addFiles(dropped.files);
    if (skipped > 0) toast(say('Pominięto elementy, których nie można dodać: {count}', { count: skipped }), 'error');
    return skipped === 0;
  });

  async function choose(): Promise<void> {
    const abs = await window.mc.openFileDialog();
    if (abs === null) return field.current?.focus();
    await add(async () => {
      const isThere = await addFiles([{ kind: 'file', abs, size: null }]) === 0;
      if (!isThere) toast(say('Nie udało się dodać ścieżki.'), 'error');
      return isThere;
    });
  }

  function onPaste(e: ClipboardEvent): void {
    const files = [...e.clipboardData.files];
    const pasted = e.clipboardData.getData('text/plain').trim();
    // A program that copies a text with a picture of it means the text. The name of a copied file is no text.
    if (isLocked || files.length === 0 || pasted !== '' && !files.some(({ name }) => name === pasted)) return;
    e.preventDefault();
    // An SVG is a text, which the agent reads.
    const isPicture = ({ type }: File): boolean => type.startsWith('image/') && type !== 'image/svg+xml';
    for (const file of files.filter(isPicture)) {
      void add(() => addPasted(id, file).then(() => true, (error: unknown) => {
        toast(pictureError(error), 'error');
        return false;
      }));
    }
    const others = files.filter((file) => !isPicture(file));
    if (others.length > 0) void addDrop({ source: 'os', files: others, isPaste: true });
  }

  const onDragOver = (e: DragEvent) => {
    if (isLocked || !isFileDrag(e.dataTransfer)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    setIsDropTarget(true);
  };
  const onDragLeave = (e: DragEvent) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setIsDropTarget(false);
  };
  const onDrop = (e: DragEvent) => {
    setIsDropTarget(false);
    if (!isFileDrag(e.dataTransfer)) return;
    e.preventDefault();
    const drop = isLocked ? null : readFileDrop(e.dataTransfer);
    if (drop) void addDrop(drop);
  };

  return (
    <div ref={box} className={cx('chat-composer', isDropTarget && 'is-drop-target')} onDragOver={onDragOver} onDragLeave={onDragLeave} onDrop={onDrop}>
      <ComposerQuotes
        id={quotesId}
        quotes={quotes}
        isLocked={isLocked}
        onRemove={(index) => {
          removeQuote(id, index);
          field.current?.focus();
        }}
        testId="chat-composer-quotes"
      />
      <Textarea
        ref={fieldRef}
        className="chat-composer__field"
        value={text}
        rows={1}
        maxRows={10}
        autoGrow
        readOnly={isLocked}
        placeholder={tr('Napisz wiadomość')}
        aria-label={tr('Napisz wiadomość')}
        aria-describedby={quotes.length > 0 ? quotesId : undefined}
        testId="chat-composer"
        onChange={(next) => {
          changeContent(id, { text: next });
          if (!next.startsWith('/')) setSlash(false);
        }}
        onKeyDown={onKeyDown}
        onPaste={onPaste}
      />
      <PictureList
        attachments={attachments}
        adding={adding}
        threadId={threadId}
        onRemove={(gone) => {
          if (isLocked) return;
          changeContent(id, { attachments: attachments.filter((a) => a !== gone) });
          dropPictures([gone]);
          field.current?.focus();
        }}
      />
      {unseen.length > 0 && (
        <UnseenPictures
          unseen={unseen}
          threadId={threadId}
          place={threadId === null ? { project: place.projectId } : { thread: threadId }}
          onChoose={(gone, paths) => {
            const now = contentOf(id);
            const { text: named } = dropText(paths.map((abs) => ({ kind: 'file', abs })), {
              transport, cwd: place.cwd, platform: window.mc.platform, shell: getS().settings.shell,
            });
            changeContent(id, { text: [now.text.trimEnd(), named].filter(Boolean).join(' '), attachments: now.attachments.filter((a) => !gone.includes(a)) });
            dropPictures(gone);
            field.current?.focus();
          }}
        />
      )}
      {sees === null && !isForMembers(content) && attachments.length > 0 && <div className="chat-composer__hint">{tr('Ten agent dostanie obraz, jeśli umie odczytywać obrazy.')}</div>}
      <div className="chat-composer__bar">
        <div className="chat-composer__files">
          <IconButton icon="plus" label={tr('Dodaj obraz lub plik')} disabled={isLocked} testId="chat-add-file" onClick={() => void choose()} />
        </div>
        {children}
        <Button
          variant="primary"
          icon="send"
          aria-label={tr('Wyślij wiadomość')}
          title={canWait ? tr('Wyślij wiadomość. {key} wyśle ją, gdy agent skończy.', { key: laterKey }) : tr('Wyślij wiadomość')}
          loading={isLocked}
          disabled={isEmpty}
          testId="chat-send"
          onClick={() => send()}
        />
        {canWait && (
          <IconButton
            icon="chevron-down"
            label={tr('Kiedy wysłać')}
            aria-haspopup="menu"
            testId="chat-send-menu"
            onClick={(e) => openMenuAt(e.currentTarget, [
              { id: 'later', label: tr('Wyślij, gdy agent skończy'), shortcut: laterKey, disabled: isEmpty || isLocked, testId: 'chat-send-later', onSelect: () => latestSend.current('queue') },
            ])}
          />
        )}
      </div>
      {choices.length > 0 && box.current && (
        <SlashPrompts
          ref={menu}
          choices={choices}
          picked={picked}
          anchor={box.current}
          onPick={(prompt) => void pick(prompt)}
          onClose={() => {
            setSlash(false);
            if (menu.current?.contains(document.activeElement)) field.current?.focus();
          }}
          onType={() => field.current?.focus()}
        />
      )}
    </div>
  );
}

const NOWHERE: ChatPlace = { projectId: '', cwd: '' };

/** Makes a composer the place the Library sends to while Agent mode is shown; `take` gets the text and whether it goes out at once. */
function useLibraryTarget(id: string, title: string, field: Field, take: (text: string, now: boolean) => void): void {
  const latestTake = useRef(take);
  latestTake.current = take;
  // Agent mode stays mounted while the grid is shown.
  const isShown = useAppMode() === 'agent';
  useEffect(() => {
    if (!isShown) return;
    const target = {
      threadId: id,
      title,
      insert(text: string, { send: now }: { send: boolean }) {
        // A page or the panel with the Library may be over this chat: the user sees where the text went.
        showTerminalTabs();
        latestTake.current(text, now);
        revealChat(() => field.current?.focus());
      },
    };
    setLibraryChatTarget(target);
    return () => {
      if (getLibraryChatTarget() === target) setLibraryChatTarget(null);
    };
  }, [isShown, id, title, field]);
}

/** Says that the agent cannot read a message yet: once there is one. */
function HeldHint({ threadId }: { threadId: string }) {
  const { tr } = useI18n();
  const held = useThreadValue(threadId, heldMessage);
  const isWriting = useComposerContent(threadId).text.trim() !== '';
  const hint = held === 'sent' || held === 'open' && isWriting ? tr('Agent przeczyta wiadomość, gdy odpowiesz na prośbę powyżej.') : undefined;
  // A low window cuts it to one line.
  return (
    <div className={hint ? 'chat-composer__hint' : 'sr-only'} role="status" title={hint} data-testid="chat-held">
      {hint}
    </div>
  );
}

function ThreadComposer({ threadId }: { threadId: string }) {
  const { tr } = useI18n();
  const field = useRef<HTMLTextAreaElement>(null);
  const thread = useThread(threadId);
  const working = useThreadValue(threadId, (m) => m.working);
  const waits = useThreadValue(threadId, (m) => m.starting !== null);
  const canStop = working || waits || isStarting(thread);
  const caps = useThreadValue(threadId, (m) => m.caps);
  const isStopping = useIsStopping(threadId) && canStop;
  // Until its model is read, a chat that is shown again says nothing.
  const isOver = useThreadValue(threadId, (m) => m.version > 0) && !canStop;
  useEffect(() => {
    if (isOver) forgetStop(threadId);
  }, [threadId, isOver]);
  useEffect(() => () => forgetStopAtRest(threadId), [threadId]);

  async function send(input: UserInput, mode: SendMode = 'steer'): Promise<void> {
    rememberSent(threadId, input.text);
    changeContent(threadId, { failure: undefined, sending: input });
    flushComposerDrafts();
    const failure = await chatFailure(() => withFirstSteps({ key: threadId, provider: thread?.provider ?? '', place: { threadId } }, () => window.mc.chat.send(threadId, input, mode)));
    changeContent(threadId, { sending: undefined });
    if (failure === null) return;
    returnToContent(threadId, input);
    changeContent(threadId, { failure: isNotNow(failure) ? undefined : failure });
  }

  async function stop(): Promise<void> {
    noteStop(threadId);
    // What the user wants instead comes next.
    field.current?.focus();
    const error = await chatError(() => window.mc.chat.interrupt(threadId));
    if (error === null) return;
    forgetStop(threadId);
    toast(say('Nie udało się zatrzymać agenta: {error}', { error: errorText(error) }), 'error');
  }

  useLibraryTarget(threadId, thread?.title ?? '', field, (text, now) => {
    const { starting, due } = contentOf(threadId);
    if (now && !starting && !due) void send({ text, attachments: [] });
    else insertText(threadId, field, text);
  });

  return (
    <div className="chat-dock">
      <ChatFailureNote id={threadId} provider={thread?.provider} />
      <QueuePanel threadId={threadId} />
      <HeldHint threadId={threadId} />
      <MessageBox
        id={threadId}
        field={field}
        place={thread ?? NOWHERE}
        threadId={threadId}
        provider={thread?.provider ?? null}
        caps={caps}
        isInChannel={thread?.channelId !== undefined}
        canWait={canStop && !isStopping && caps?.steer === true}
        onSend={(input, mode) => {
          changeContent(threadId, { text: '', attachments: [], quotes: undefined });
          void send(input, mode);
        }}
      >
        <span className="sr-only" role="status">{isStopping && tr('Zatrzymuje się')}</span>
        {canStop && (
          <Button variant="danger" icon="stop" aria-label={isStopping ? undefined : tr('Zatrzymaj')} title={isStopping ? undefined : tr('Zatrzymaj')} loading={isStopping} testId="chat-stop" onClick={() => void stop()}>
            {isStopping && tr('Zatrzymuje się')}
          </Button>
        )}
      </MessageBox>
    </div>
  );
}

interface DraftComposerProps {
  draft: DraftThread;
  onFirstSend: ComposerProps['onFirstSend'];
}

function DraftComposer({ draft, onFirstSend }: DraftComposerProps) {
  const id = draftKey(draft);
  const { agentRef, projectId } = draft;
  const { provider: own, name } = useAgent(agentRef);
  const provider = draft.provider ?? own;
  const field = useRef<HTMLTextAreaElement>(null);
  const cwd = useStore((st) => st.s.projects.find((p) => p.id === projectId)?.path ?? '');

  async function start(input: UserInput): Promise<void> {
    // It stands in the chat from now on, not in the field.
    changeContent(id, { text: '', attachments: [], quotes: undefined, sending: input, starting: true, failure: undefined });
    flushComposerDrafts();
    let isTaken = false;
    // What the composer of the draft holds after that is for the next thread.
    const onOpen = (threadId: string): void => {
      if (isTaken) return;
      isTaken = true;
      rememberSent(threadId, input.text);
      changeContent(id, { sending: undefined, starting: false });
      // A text prepared for the draft meanwhile goes to the thread it became.
      const seed = takeSeed(id);
      if (seed) useAgentUi.setState({ composerSeed: { key: threadId, text: seed } });
    };
    try {
      onOpen(await onFirstSend(input, onOpen));
    } catch (e) {
      if (isTaken) {
        returnToContent(id, input);
        changeContent(id, { failure: failureOf(e) });
        return;
      }
      changeContent(id, { sending: undefined });
      returnToContent(id, input);
      // Below the message that did not go out, not in its place.
      const text = [contentOf(id).text, takeSeed(id)].filter(Boolean).join('\n');
      const failure = failureOf(e);
      changeContent(id, { text, starting: false, failure: isNotNow(failure) ? undefined : failure });
    }
  }

  useLibraryTarget(id, name, field, (text, now) => {
    if (now && isEmptyContent(id)) {
      void start({ text, attachments: [] });
    } else insertText(id, field, text);
  });

  return (
    <div className="chat-dock">
      <ChatFailureNote id={id} provider={provider} />
      <MessageBox
        id={id}
        field={field}
        place={{ projectId, cwd }}
        threadId={null}
        provider={provider}
        onSend={(input) => void start(input)}
      />
    </div>
  );
}

export interface ComposerProps {
  threadId: string | null;
  /** The thread to start while there is no `threadId`. */
  draft: DraftThread | null;
  /** Starts the thread of `draft` with its first message and gives its id; a rejection keeps the message in the composer.
   *  `onOpen` hears earlier when the thread is on the screen before its start is through. */
  onFirstSend: (input: UserInput, onOpen: (threadId: string) => void) => Promise<string>;
}

export function Composer({ threadId, draft, onFirstSend }: ComposerProps) {
  if (threadId !== null) return <ThreadComposer key={threadId} threadId={threadId} />;
  return draft && <DraftComposer key={draftKey(draft)} draft={draft} onFirstSend={onFirstSend} />;
}
