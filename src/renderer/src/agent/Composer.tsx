/** Where the user writes to an agent: one field with its pictures, a plus for what else goes in and one button that sends or stops. */
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import type { SendMode, UserInput } from '../../../shared/chat';
import type { AdapterCaps } from '../../../shared/chatEvents';
import { agentName, isGroupChat } from '../../../shared/conductor';
import { canAskAside, canCompact } from '../../../shared/contextUse';
import type { MessageKey } from '../../../shared/i18n';
import { capItems, MAX_DROP_ITEMS } from '../../../shared/pathDrop';
import { isFileDrag, readFileDrop, type FileDrop } from '../droppedFiles';
import { errorText, tr as say, useI18n } from '../i18n';
import { getLibraryChatTarget, setLibraryChatTarget } from '../library/chatTarget';
import { useChannel, useMemberName } from '../routines/memberNames';
import { fillSnippetForChat, type ChatPlace } from '../snippetSend';
import { getS, toast, useStore } from '../store';
import { Button } from '../ui/Button';
import { openMenuAt } from '../ui/ContextMenu';
import { cx } from '../ui/cx';
import { IconButton } from '../ui/IconButton';
import { Textarea } from '../ui/Textarea';
import { chatError } from './chatCall';
import { failureOf } from './chatErrors';
import { chatHost } from './chatHost';
import { useAgentUi } from './chatUi';
import { ChatFailureNote } from './ChatFailureNote';
import { appendToComposer, changeContent, contentOf, draftKey, isAdding, isEmptyContent, rememberSent, removeQuote, returnToContent, sendWhenAdded, sentTexts, takeLater, useComposerContent, whileReading, type ComposerMessage, type DraftThread } from './composerContent';
import { flushComposerDrafts } from './composerDrafts';
import { readDrop } from './composerDrop';
import { plusItems } from './composer/plusMenu';
import { setComposerField } from './composerField';
import { insertAtCaret, insertText, isBehindWord, writeText } from './composerInsert';
import { agentTransportOf, composerKey, dropText, isPasted, recalledText, seesPictures, splitDrop, startsWithMention, type DroppedFile } from './composerLogic';
import { addPasted, addPictureFile, dropPictures, pictureError } from './pictureCopy';
import { compactChat } from './context/compactChat';
import { ContextRing } from './context/ContextRing';
import { visibleText } from '../dashboard/scriptText';
import { PictureList, UnseenPictures } from './ComposerPictures';
import { ComposerQuotes } from './ComposerQuotes';
import { isNotNow } from './firstSendCards';
import { startNewChat } from './newChat';
import { isJustSent, noteBegun, noteSend, sendToThread } from './sendMessage';
import { forgetStop, forgetStopAtRest, noteStop, useIsStopping } from './stopping';
import { HelperStrip } from './HelperStrip';
import { QueuePanel } from './QueuePanel';
import { fieldCard, isConsent, takeText, useCardOfField, writesFor, writing, type FieldCard } from './questionAnswer';
import { sameQuotes, splitQuotes, withQuotes } from './quotes';
import { enterChoice, SlashPrompts, slashPrompts, slashSkills, useSlashSkills, type SlashChoice } from './SlashPrompts';
import { shownTitle } from './machineLine';
import { getThread, isStarting, useThread } from './threadIndex';
import { hasAnswered, heldMessage } from './threadModel';
import { useThreadValue } from './threadStore';
import { modText, sendKeyText, useSendKey } from './sendKey';
import { typedCommand, type TypedCommand } from './typedCommands';
import { useAgent } from './useAgent';
import { cancelDictation, finishDictation, useVoice } from './voice/start';
import { stepDictation } from './voice/liveText';
import { VoiceButtons } from './voice/VoiceButtons';
import { VoiceNote } from './voice/VoiceNote';
import { chatWire } from './wire';
import './composer.css';

type Field = RefObject<HTMLTextAreaElement | null>;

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

const isAnswered = (threadId: string): boolean => hasAnswered(chatWire().store(threadId).get());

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
  /** The chat of a group or of one of its members. */
  isGroup?: boolean;
  /** Its members get what begins with their names. */
  isInChannel?: boolean;
  /** What the empty field asks for; also its name. */
  placeholder: string;
  /** The agent works and takes messages meanwhile: the user may also let one wait until it is done. */
  canWait?: boolean;
  /** The agent works: how it is stopped. */
  stop?: { isStopping: boolean; run: () => void };
  /** What the text in the field is for, when it is no message. */
  card?: FieldCard | null;
  /** `queue`: the message waits until the agent is done, when it works. */
  onSend: (input: UserInput, mode: SendMode) => void;
}

/** What the button that sends does, in words. */
const SEND: Record<FieldCard['kind'], MessageKey> = { question: 'Odpowiedz', permission: 'Odmów i wyślij' };

function MessageBox({ id, field, place, threadId, provider, caps = null, isGroup = false, isInChannel = false, placeholder, canWait = false, stop, card = null, onSend }: MessageBoxProps) {
  const { tr } = useI18n();
  const content = useComposerContent(id);
  const { text, attachments, quotes = [], starting = false, due = false, adding = 0, later, goes = false } = content;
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
  /** The list of prompts and skills was opened from the menu of the plus. */
  const [isListed, setIsListed] = useState(false);
  const skills = useSlashSkills(place.projectId, isSlash || isListed);
  const query = isSlash ? text.slice(1) : '';
  const choices = isSlash || isListed ? [...slashPrompts(place.projectId, query), ...slashSkills(skills ?? [], provider ?? '', query)] : [];
  const picked = enterChoice(choices, text.slice(1));
  const isLocked = starting || due;
  const { isSmall } = chatHost();
  const sendKey = useSendKey();
  const isDictated = useVoice((voice) => voice.dictation === id);

  const fieldRef = useCallback((el: HTMLTextAreaElement | null) => {
    field.current = el;
    setComposerField(el, id);
  }, [field, id]);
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
  const laterKey = modText(sendKey === 'modEnter' ? 'Mod+Shift+Enter' : 'Mod+Enter');
  /** Nothing that could be sent, so the one button stops the agent. */
  const isStopMain = stop !== undefined && !isLocked && !isDictated && !text.trim() && attachments.length === 0 && !waits;

  /** The command that stands alone in the field, when this chat can do it; else the agent gets the text. */
  function commandOf(now: ComposerMessage): TypedCommand | null {
    if (threadId === null || isGroup || now.attachments.length > 0 || (now.quotes ?? []).length > 0) return null;
    const command = typedCommand(now.text);
    if (command?.kind === 'compact') return canCompact(transport, caps) ? command : null;
    if (command?.kind === 'aside') return chatHost().openAside && canAskAside(transport, caps) ? command : null;
    return command;
  }

  function run(command: TypedCommand, chat: string): void {
    if (command.kind !== 'new' && getThread(chat)?.archived) return toast(say('Ten czat jest w archiwum. Najpierw go przywróć.'));
    if (command.kind === 'aside' && !isAnswered(chat)) return toast(say('Najpierw poczekaj na pierwszą odpowiedź agenta.'));
    setSlash(false);
    changeContent(id, { text: '' });
    if (command.kind === 'aside') chatHost().openAside?.(chat, command.question || undefined);
    else if (command.kind === 'new') void startNewChat(chat);
    else void compactChat(chat);
  }

  function send(mode: SendMode = 'steer'): void {
    if (useVoice.getState().dictation === id) return void finishDictation(id, 'send');
    // What was pasted a moment ago is there before the next render.
    const now = contentOf(id);
    if (now.starting || now.due || unseenOf(now).length > 0) return;
    if (isAdding(now)) return sendWhenAdded(id, () => latestSend.current(mode));
    if (!now.text.trim() && now.attachments.length === 0) return;
    const command = commandOf(now);
    if (command && threadId !== null) return run(command, threadId);
    setSlash(false);
    setIsListed(false);
    noteSend();
    onSend({ text: withQuotes(now.quotes, now.text.trim()), attachments: [...now.attachments] }, mode);
    field.current?.focus();
  }

  const latestSend = useRef(send);
  latestSend.current = send;
  useEffect(() => {
    if (!goes || isLocked) return;
    changeContent(id, { goes: undefined });
    latestSend.current();
  }, [id, goes, isLocked]);

  /** Adds something to the message; `work` answers whether all of it is there. A message that is short of something waits for the user. */
  const add = (work: () => Promise<boolean>): Promise<void> => whileReading(id, async () => {
    if (!await work()) changeContent(id, { due: false });
  });

  async function pick(prompt: SlashChoice): Promise<void> {
    setSlash(false);
    setIsListed(false);
    // In place of the "/" and what was typed after it to find the prompt; one from the menu of the plus goes where the caret is.
    const put = (inserted: string) => (!isListed && contentOf(id).text === text ? writeText(id, 0, text.length, inserted) : insertAtCaret(id, inserted));
    if (prompt.kind === 'skill') return put(say('Użyj umiejętności „{name}”: ', { name: prompt.name }));
    const snippet = getS().snippets.find((s) => s.id === prompt.id);
    if (!snippet) return;
    const filled = await fillSnippetForChat(snippet, undefined, place);
    if (filled === null) field.current?.focus();
    else put(filled);
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>): void {
    // WebKit ends a composition with a keydown that only the key code tells apart.
    const isComposing = e.nativeEvent.isComposing || e.keyCode === 229;
    const isStep = (e.ctrlKey || e.metaKey) && !e.altKey && !isComposing && !isLocked && !isDictated;
    const isRedo = e.key.toLowerCase() === 'y' || e.shiftKey;
    if (isStep && ['z', 'y'].includes(e.key.toLowerCase()) && stepDictation(id, isRedo)) return e.preventDefault();
    if (isComposing || isLocked || e.altKey || (e.ctrlKey || e.metaKey) && e.key !== 'Enter') return;
    if (choices.length > 0) {
      if (e.key === 'Enter' && !e.shiftKey && picked && !commandOf(contentOf(id))) {
        e.preventDefault();
        return void pick(picked);
      }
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
    // What was dictated is no text yet, so an empty field goes out too, like one that waits for its pictures.
    const does = composerKey({ key: e.key, shiftKey: e.shiftKey, isComposing, isMod }, { text, quotes, history, attachments, isAdding: isDictated || isAdding(contentOf(id)) }, sendKey);
    if (e.key === 'Enter' && does !== 'newline') e.preventDefault();
    switch (does) {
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
        writeText(id, 0, text.length, back.text);
        break;
      }
      case 'slash':
        setSlash(!isSmall);
        break;
    }
  }

  /** Pictures go with the message, the paths of all other files into its text. `card`: what the user wrote for when they came. */
  async function addFiles(files: readonly DroppedFile[], card: string | null): Promise<number> {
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
    if (inserted) writing(card, () => insertAtCaret(id, isBehindWord(id) ? ` ${inserted}` : inserted));
    else field.current?.focus();
    return skipped;
  }

  const addDrop = (drop: FileDrop): Promise<void> => add(async () => {
    const card = writesFor(id);
    const dropped = await readDrop(drop, place);
    if (!dropped) {
      toast(say('Nie udało się dodać ścieżki.'), 'error');
      return false;
    }
    if (dropped.cut) toast(say('Dodano pierwsze {count} ścieżek', { count: MAX_DROP_ITEMS }));
    const skipped = dropped.rejected + await addFiles(dropped.files, card);
    if (skipped > 0) toast(say('Pominięto elementy, których nie można dodać: {count}', { count: skipped }), 'error');
    return skipped === 0;
  });

  async function choose(): Promise<void> {
    const card = writesFor(id);
    const { items, cut } = capItems(await window.mc.openFilesDialog());
    if (items.length === 0) return field.current?.focus();
    if (cut) toast(say('Dodano pierwsze {count} ścieżek', { count: MAX_DROP_ITEMS }));
    await add(async () => {
      const isThere = await addFiles(items.map((abs) => ({ kind: 'file', abs, size: null })), card) === 0;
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

  /** Stops the agent, unless the click is the second one of two on the button that sent: this one came in its place. */
  function onStop(): void {
    if (!isJustSent()) stop?.run();
  }

  function openPlus(at: HTMLElement): void {
    const talk = box.current?.querySelector<HTMLButtonElement>('.voice-talk');
    const isFolded = talk != null && !talk.disabled && getComputedStyle(talk).display === 'none';
    const isTalking = useVoice.getState().talk === id;
    openMenuAt(at, plusItems({
      id, threadId, isGroup, sees, laterKey,
      canAside: canAskAside(transport, caps) && !(threadId !== null && getThread(threadId)?.archived),
      isAnswered: threadId !== null && isAnswered(threadId),
      canWait: canWait && !isEmpty && !isDictated,
      talk: isFolded ? { isOn: isTalking, run: () => (isTalking ? chatHost().endTalk?.() : chatHost().startTalk?.(id)) } : undefined,
      addFiles: () => void choose(),
      listSkills: () => setIsListed(true),
      sendLater: () => latestSend.current('queue'),
    }));
  }

  /** Drops what was dictated, wherever in the composer the focus is. */
  function onEscape(e: KeyboardEvent): void {
    if (e.key !== 'Escape' || !isDictated || e.nativeEvent.isComposing) return;
    e.preventDefault();
    e.stopPropagation();
    cancelDictation(id);
    field.current?.focus();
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

  const sendName = tr(card ? SEND[card.kind] : 'Wyślij wiadomość');
  const stopName = stop?.isStopping ? tr('Zatrzymuje się') : tr('Zatrzymaj');
  return (
    <div ref={box} className={cx('chat-composer', isDropTarget && 'is-drop-target')} onKeyDown={onEscape} onDragOver={onDragOver} onDragLeave={onDragLeave} onDrop={onDrop}>
      <div className="chat-composer__held">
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
      </div>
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
      <div className="chat-composer__row">
        <IconButton icon="plus" label={tr('Dodaj')} aria-haspopup="menu" disabled={isLocked} testId="chat-add" onClick={(e) => openPlus(e.currentTarget)} />
        <div className="chat-composer__text">
          <Textarea
            ref={fieldRef}
            className="chat-composer__field"
            bare
            value={text}
            rows={1}
            maxRows={10}
            autoGrow
            readOnly={isLocked}
            placeholder={placeholder}
            aria-label={placeholder}
            aria-describedby={quotes.length > 0 ? quotesId : undefined}
            testId="chat-composer"
            onChange={(next) => {
              writing(writesFor(id), () => changeContent(id, { text: next }));
              setIsListed(false);
              if (!next.startsWith('/')) setSlash(false);
            }}
            onKeyDown={onKeyDown}
            onPaste={onPaste}
          />
        </div>
        <span className="sr-only" role="status">{stop?.isStopping && tr('Zatrzymuje się')}</span>
        {/* What comes and goes stands here, before the four buttons at the end: ring, conversation, microphone and send never move. */}
        {stop && !isStopMain && (
          <Button
            key="quiet" variant="ghost" round icon="stop" aria-label={stopName} title={stopName} loading={stop.isStopping} testId="chat-stop" onClick={onStop}
          />
        )}
        <VoiceButtons id={id}>
          <ContextRing id={id} threadId={threadId} />
        </VoiceButtons>
        {stop && isStopMain ? (
          <Button
            key="stop" variant="secondary" round icon="stop" aria-label={stopName} title={stopName} loading={stop.isStopping} testId="chat-stop" onClick={onStop}
          />
        ) : (
          <Button
            key="send" variant="primary" round icon="arrow-up" aria-label={sendName} title={`${sendName} (${sendKeyText(sendKey)})`}
            loading={isLocked} disabled={isEmpty && !isDictated} testId="chat-send" onClick={() => send()}
          />
        )}
      </div>
      {(isListed ? skills !== null || choices.length > 0 : choices.length > 0) && box.current && (
        <SlashPrompts
          ref={menu}
          choices={choices}
          picked={isListed ? null : picked}
          anchor={box.current}
          onPick={(prompt) => void pick(prompt)}
          onClose={() => {
            setSlash(false);
            setIsListed(false);
            if (menu.current?.contains(document.activeElement)) field.current?.focus();
          }}
          onType={isListed ? undefined : () => field.current?.focus()}
        />
      )}
    </div>
  );
}

const NOWHERE: ChatPlace = { projectId: '', cwd: '' };

/** Makes a composer the place the Library sends to while its chat may be written into; `take` gets the text and whether it goes out at once. */
function useLibraryTarget(id: string, title: string, field: Field, take: (text: string, now: boolean) => void): void {
  const latestTake = useRef(take);
  latestTake.current = take;
  // Agent mode stays mounted while the grid is shown.
  const isShown = chatHost().useIsTarget();
  useEffect(() => {
    if (!isShown) return;
    const target = {
      threadId: id,
      title,
      insert(text: string, { send: now }: { send: boolean }) {
        chatHost().bringForward(() => latestTake.current(text, now), () => field.current?.focus());
      },
    };
    setLibraryChatTarget(target);
    return () => {
      if (getLibraryChatTarget() === target) setLibraryChatTarget(null);
    };
  }, [isShown, id, title, field]);
}

/** Words never allow anything: a yes stays in the field, and the line above it names the button to press. */
const isYesTo = (card: FieldCard, text: string): boolean => card.kind === 'permission' && card.allow !== null && isConsent(text);

/** One line above the field: that its text refuses, or how to agree when it says yes, or that the agent cannot read a message yet, once there is one. */
function HeldHint({ threadId, card }: { threadId: string; card: FieldCard | null }) {
  const { tr } = useI18n();
  const held = useThreadValue(threadId, heldMessage);
  const { text, attachments } = useComposerContent(threadId);
  const isWriting = text.trim() !== '';
  const isHeld = held === 'sent' || held === 'open' && (isWriting || attachments.length > 0) && !card;
  let hint: string | undefined;
  if (card?.kind === 'permission' && isWriting) hint = isYesTo(card, text) ? tr('Żeby się zgodzić, kliknij {button}', { button: card.allow! }) : tr('Wyślesz to jako odmowę');
  else if (isHeld) hint = tr('Agent przeczyta wiadomość, gdy odpowiesz na prośbę powyżej.');
  // A low window cuts it to one line.
  return (
    <div className={hint ? 'chat-composer__hint' : 'sr-only'} role="status" title={hint} data-testid="chat-held">
      {hint}
    </div>
  );
}

/** What the field of a chat is for now. */
function usePlaceholder(name: string, card: FieldCard | null): string {
  const { tr } = useI18n();
  if (card) return tr(card.kind === 'question' ? 'Wpisz odpowiedź' : 'Napisz, co zrobić inaczej');
  return name ? tr('Napisz do: {name}', { name: visibleText(name) }) : tr('Napisz wiadomość');
}

/** The field of a group: what begins with the name of a member goes to that one. In the chat of a member every message is for the member. */
function GroupBox({ channelId, agentRef, card = null, ...props }: MessageBoxProps & { channelId: string; agentRef: string }) {
  const { tr } = useI18n();
  const channel = useChannel(channelId);
  const isOfMember = channel !== null && !isGroupChat({ agentRef, channelId }, channel);
  const ref = channel?.memberAgentRefs[0];
  const nameOf = useMemberName();
  // Only a name in one word can be told apart from the message behind it.
  const shown = ref === undefined ? '' : nameOf(ref);
  const name = ref !== undefined && /\s/.test(shown) ? agentName(ref) : shown;
  return <MessageBox {...props} card={card} isGroup isInChannel={!isOfMember} placeholder={card || !name || isOfMember ? props.placeholder : tr('Napisz do grupy lub @{name}', { name: visibleText(name) })} />;
}

function ThreadComposer({ threadId }: { threadId: string }) {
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

  const { name } = useAgent(thread?.agentRef ?? '', thread?.provider);
  const card = useCardOfField(threadId);
  const placeholder = usePlaceholder(thread ? name : '', card);

  /** The text answers the card above the field. Once it could not take the text along, the text follows as a message. */
  async function answer(input: UserInput): Promise<void> {
    rememberSent(threadId, input.text);
    changeContent(threadId, { failure: undefined, sending: input });
    flushComposerDrafts();
    const card = writesFor(threadId);
    const taken = await takeText(threadId, input.text);
    if (taken === 'next') return void await sendToThread(threadId, input);
    changeContent(threadId, { sending: undefined });
    if (taken === 'failed') writing(card, () => returnToContent(threadId, input));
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

  useLibraryTarget(threadId, shownTitle(thread ?? ''), field, (text, now) => {
    const { starting, due } = contentOf(threadId);
    if (now && !starting && !due) void sendToThread(threadId, { text, attachments: [] });
    else insertText(threadId, text);
  });

  const box: MessageBoxProps = {
    id: threadId, field, threadId, caps, placeholder, card,
    place: thread ?? NOWHERE,
    provider: thread?.provider ?? null,
    canWait: canStop && !isStopping && caps?.steer === true,
    stop: canStop ? { isStopping, run: () => void stop() } : undefined,
    onSend(input, mode) {
      const taker = mode === 'steer' ? fieldCard(threadId) : null;
      if (taker && isYesTo(taker, input.text)) return;
      changeContent(threadId, { text: '', attachments: [], quotes: undefined });
      void (taker ? answer(input) : sendToThread(threadId, input, mode));
    },
  };
  const { Project } = chatHost();
  return (
    <div className="chat-dock">
      <ChatFailureNote id={threadId} provider={thread?.provider} />
      <HelperStrip threadId={threadId} />
      <QueuePanel threadId={threadId} />
      <HeldHint threadId={threadId} card={card} />
      {Project && <Project threadId={threadId} />}
      <VoiceNote id={threadId} />
      {thread?.channelId === undefined ? <MessageBox {...box} /> : <GroupBox {...box} channelId={thread.channelId} agentRef={thread.agentRef} />}
    </div>
  );
}

type DraftComposerProps = Pick<ComposerProps, 'onFirstSend' | 'onPage'> & { draft: DraftThread };

function DraftComposer({ draft, onFirstSend, onPage }: DraftComposerProps) {
  const id = draftKey(draft);
  const { agentRef, projectId } = draft;
  const { provider: own, name } = useAgent(agentRef);
  const provider = draft.provider ?? own;
  const field = useRef<HTMLTextAreaElement>(null);
  const cwd = useStore((st) => st.s.projects.find((p) => p.id === projectId)?.path ?? '');
  const asked = usePlaceholder(name, null);
  const placeholder = onPage?.placeholder ?? asked;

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
      noteBegun(id, threadId);
      changeContent(id, { sending: undefined, starting: false });
      // A text prepared for the draft meanwhile goes to the thread it became.
      const seed = takeSeed(id);
      if (seed) appendToComposer(threadId, seed);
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
      noteBegun(id, null);
    }
  }

  useLibraryTarget(id, name, field, (text, now) => {
    if (now && isEmptyContent(id)) {
      void start({ text, attachments: [] });
      return;
    }
    insertText(id, text);
    if (now) noteBegun(id, null);
  });

  const { Project } = chatHost();
  return (
    <div className="chat-dock">
      <ChatFailureNote id={id} provider={provider} />
      {onPage ? onPage.chips : Project && <Project draft={draft} />}
      <VoiceNote id={id} />
      <MessageBox
        id={id}
        field={field}
        place={{ projectId, cwd }}
        threadId={null}
        provider={provider}
        placeholder={placeholder}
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
  /** The field on the page of all threads: what it asks for, and in the place of the project whom and where it goes to. */
  onPage?: { placeholder: string; chips: ReactNode };
}

export function Composer({ threadId, draft, onFirstSend, onPage }: ComposerProps) {
  if (threadId !== null) return <ThreadComposer key={threadId} threadId={threadId} />;
  return draft && <DraftComposer key={draftKey(draft)} draft={draft} onFirstSend={onFirstSend} onPage={onPage} />;
}
