/** Where the user writes to an agent: the message with its images, the queue above it and the stop button while the agent works. */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type DragEvent, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import type { SendMode, UserInput } from '../../../shared/chat';
import type { LibraryFields } from '../../../shared/library';
import { MAX_DROP_ITEMS } from '../../../shared/pathDrop';
import type { AgentTransport } from '../../../shared/providers.gen';
import { isFileDrag, readFileDrop, type FileDrop } from '../fileDrop';
import { errorText, tr as say, useI18n } from '../i18n';
import { getLibraryChatTarget, setLibraryChatTarget } from '../library/chatTarget';
import { useAppMode } from '../shell/appModeActions';
import { fillSnippetForChat, type ChatPlace } from '../snippetSend';
import { getS, toast, useStore } from '../store';
import { Button } from '../ui/Button';
import { Chip } from '../ui/Chip';
import { cx } from '../ui/cx';
import { SegmentedControl } from '../ui/SegmentedControl';
import { Textarea } from '../ui/Textarea';
import { BUILTIN } from './agentDirectory';
import { useAgent, useAgentUi } from './agentUi';
import { chatError, chatFailure } from './chatCall';
import { failureOf } from './chatErrors';
import { ChatFailureNote } from './ChatFailureNote';
import { fileName } from './chatText';
import { changeContent, contentOf, draftKey, rememberSent, returnToContent, sentTexts, useComposerContent, type DraftThread } from './composerContent';
import { readDrop } from './composerDrop';
import { setComposerField } from './composerField';
import { agentTransportOf, attachmentsFromDrop, composerKey, pasteText, recalledText, sendModes } from './composerLogic';
import { withFolderTrust } from './folderTrust';
import { QueuePanel } from './QueuePanel';
import { revealChat } from './rightPanelActions';
import { SlashPrompts, slashPrompts } from './SlashPrompts';
import { isStarting, useThread } from './threadIndex';
import { useThreadValue } from './threadStore';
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

/** The text prepared for a composer, which gets it no more. */
function takeSeed(id: string): string | null {
  const { composerSeed } = useAgentUi.getState();
  if (composerSeed?.key !== id) return null;
  useAgentUi.setState({ composerSeed: null });
  return composerSeed.text;
}

interface MessageBoxProps {
  /** The key of its content (`composerContent.ts`). */
  id: string;
  field: Field;
  place: ChatPlace;
  transport: AgentTransport | null;
  onSend: (input: UserInput) => void;
  /** Controls next to the send button. */
  children?: ReactNode;
}

function MessageBox({ id, field, place, transport, onSend, children }: MessageBoxProps) {
  const { tr } = useI18n();
  const { text, attachments, starting = false } = useComposerContent(id);
  const box = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [isDropTarget, setIsDropTarget] = useState(false);
  const [slash, setSlash] = useState(false);
  const prompts = slash && text.startsWith('/') ? slashPrompts(place.projectId, text.slice(1)) : [];

  const fieldRef = useCallback((el: HTMLTextAreaElement | null) => {
    field.current = el;
    setComposerField(el);
  }, [field]);
  // A text that was left here is continued at its end.
  useLayoutEffect(() => field.current?.setSelectionRange(text.length, text.length), []);
  // A text prepared for this composer takes the place of what was in it; the user sends it. A message that starts a thread stays whole.
  const seed = useAgentUi(({ composerSeed }) => (composerSeed?.key === id ? composerSeed.text : null));
  useLayoutEffect(() => {
    if (seed === null || starting) return;
    // The caret waits for the render that puts the text in the field.
    if (text !== seed) return changeContent(id, { text: seed });
    setSlash(false);
    useAgentUi.setState({ composerSeed: null });
    field.current?.focus();
    field.current?.setSelectionRange(seed.length, seed.length);
  }, [id, field, seed, starting, text]);

  function send(): void {
    if (starting || !text.trim() && attachments.length === 0) return;
    setSlash(false);
    onSend({ text: text.trim(), attachments: [...attachments] });
    field.current?.focus();
  }

  async function pick(prompt: LibraryFields): Promise<void> {
    setSlash(false);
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
    if (isComposing || starting || e.altKey || (e.ctrlKey || e.metaKey) && e.key !== 'Enter') return;
    const isEnter = e.key === 'Enter' && !e.shiftKey;
    if (isEnter) e.preventDefault();
    if (prompts.length > 0) {
      if (isEnter) return void pick(prompts[0]);
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const found = menu.current?.querySelectorAll<HTMLElement>('[role="menuitem"]');
        found?.[e.key === 'ArrowDown' ? 0 : found.length - 1]?.focus();
        return;
      }
    }
    const history = sentTexts(id);
    switch (composerKey({ key: e.key, shiftKey: e.shiftKey, isComposing }, { text, history, attachments })) {
      case 'send':
        send();
        break;
      case 'recall':
        e.preventDefault();
        writeText(id, field, 0, text.length, recalledText(history, text)!);
        break;
      case 'slash':
        setSlash(true);
        break;
    }
  }

  async function addDrop(drop: FileDrop): Promise<void> {
    const dropped = await readDrop(drop, place);
    if (!dropped) return toast(say('Nie udało się dodać ścieżki.'), 'error');
    const added = attachmentsFromDrop(dropped.files, { transport, cwd: place.cwd, platform: window.mc.platform, shell: getS().settings.shell });
    const skipped = dropped.rejected + added.skipped;
    if (dropped.cut) toast(say('Dodano pierwsze {count} ścieżek', { count: MAX_DROP_ITEMS }));
    if (skipped > 0) toast(say('Pominięto elementy, których nie można dodać: {count}', { count: skipped }), 'error');
    if (added.tooLarge > 0) toast(say('Obraz większy niż 5 MB pominięto: {count}', { count: added.tooLarge }), 'error');
    const { attachments: had, text: written } = contentOf(id);
    const images = added.attachments.filter(({ path }) => !had.some((a) => a.path === path));
    if (images.length > 0) changeContent(id, { attachments: [...had, ...images] });
    // An "@" in the middle of a word names no file.
    const before = written.slice(0, field.current?.selectionStart ?? written.length);
    if (added.text) insertAtCaret(id, field, /\S$/.test(before) ? ` ${added.text}` : added.text);
    else field.current?.focus();
  }

  const onDragOver = (e: DragEvent) => {
    if (starting || !isFileDrag(e.dataTransfer)) return;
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
    const drop = starting ? null : readFileDrop(e.dataTransfer);
    if (drop) void addDrop(drop);
  };

  return (
    <div ref={box} className={cx('chat-composer', isDropTarget && 'is-drop-target')} onDragOver={onDragOver} onDragLeave={onDragLeave} onDrop={onDrop}>
      <Textarea
        ref={fieldRef}
        className="chat-composer__field"
        value={text}
        rows={1}
        maxRows={10}
        autoGrow
        readOnly={starting}
        placeholder={tr('Napisz wiadomość')}
        aria-label={tr('Napisz wiadomość')}
        testId="chat-composer"
        onChange={(next) => {
          changeContent(id, { text: next });
          if (!next.startsWith('/')) setSlash(false);
        }}
        onKeyDown={onKeyDown}
      />
      <div className="chat-composer__bar">
        <div className="chat-composer__files">
          {attachments.map(({ path }, i) => (
            <Chip
              key={path}
              icon="capture"
              title={path}
              testId={`chat-attach-${i}`}
              onRemove={() => {
                if (!starting) changeContent(id, { attachments: attachments.filter((a) => a.path !== path) });
                field.current?.focus();
              }}
            >
              {fileName(path)}
            </Chip>
          ))}
        </div>
        {children}
        <Button
          variant="primary"
          icon="send"
          aria-label={tr('Wyślij wiadomość')}
          title={tr('Wyślij wiadomość')}
          loading={starting}
          disabled={!text.trim() && attachments.length === 0}
          testId="chat-send"
          onClick={send}
        />
      </div>
      {prompts.length > 0 && box.current && (
        <SlashPrompts
          ref={menu}
          prompts={prompts}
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

function ThreadComposer({ threadId }: { threadId: string }) {
  const { tr } = useI18n();
  const field = useRef<HTMLTextAreaElement>(null);
  const thread = useThread(threadId);
  const working = useThreadValue(threadId, (m) => m.working);
  const waits = useThreadValue(threadId, (m) => m.starting !== null);
  const canStop = working || waits || isStarting(thread);
  const caps = useThreadValue(threadId, (m) => m.caps);
  const [chosen, setChosen] = useState<SendMode>('queue');
  const modes = sendModes(caps, working);
  const mode = modes.includes(chosen) ? chosen : 'queue';

  async function send(input: UserInput): Promise<void> {
    rememberSent(threadId, input.text);
    changeContent(threadId, { failure: undefined });
    const failure = await chatFailure(() => withFolderTrust(() => window.mc.chat.send(threadId, input, mode)));
    if (failure === null) return;
    returnToContent(threadId, input);
    changeContent(threadId, { failure });
  }

  async function stop(): Promise<void> {
    const error = await chatError(() => window.mc.chat.interrupt(threadId));
    if (error !== null) toast(say('Nie udało się zatrzymać agenta: {error}', { error: errorText(error) }), 'error');
  }

  const latestSend = useRef(send);
  latestSend.current = send;
  // Agent mode stays mounted while the grid is shown.
  const isShown = useAppMode() === 'agent';
  const title = thread?.title ?? '';
  useEffect(() => {
    if (!isShown) return;
    const target = {
      threadId,
      title,
      insert(text: string, { send: now }: { send: boolean }) {
        if (now) void latestSend.current({ text, attachments: [] });
        else insertAtCaret(threadId, field, text);
        // The Library may be in the panel over this chat: the user sees where the text went.
        revealChat(() => field.current?.focus());
      },
    };
    setLibraryChatTarget(target);
    return () => {
      if (getLibraryChatTarget() === target) setLibraryChatTarget(null);
    };
  }, [isShown, threadId, title]);

  return (
    <div className="chat-dock">
      <ChatFailureNote id={threadId} provider={thread?.provider} />
      <QueuePanel threadId={threadId} />
      <MessageBox
        id={threadId}
        field={field}
        place={thread ?? NOWHERE}
        transport={thread ? agentTransportOf(thread.provider) : null}
        onSend={(input) => {
          changeContent(threadId, { text: '', attachments: [] });
          void send(input);
        }}
      >
        {working && (
          <SegmentedControl
            size="sm"
            ariaLabel={tr('Wiadomość podczas pracy agenta')}
            value={mode}
            options={modes.map((value) => ({ value, label: tr(value === 'queue' ? 'Kolejka' : 'Pokieruj') }))}
            onChange={setChosen}
            testId="chat-mode-toggle"
          />
        )}
        {canStop && (
          <Button variant="danger" icon="stop" aria-label={tr('Zatrzymaj')} title={tr('Zatrzymaj')} testId="chat-stop" onClick={() => void stop()} />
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
  const { provider } = useAgent(agentRef);
  const field = useRef<HTMLTextAreaElement>(null);
  const cwd = useStore((st) => st.s.projects.find((p) => p.id === projectId)?.path ?? '');

  async function start(input: UserInput): Promise<void> {
    const sent = contentOf(id);
    changeContent(id, { starting: true, failure: undefined });
    let isTaken = false;
    // What the composer of the draft holds after that is for the next thread.
    const onOpen = (threadId: string): void => {
      if (isTaken) return;
      isTaken = true;
      rememberSent(threadId, input.text);
      // The message of an earlier start that was refused meanwhile stands above this one.
      const { text, attachments } = contentOf(id);
      changeContent(id, {
        text: text.slice(0, text.length - sent.text.length).trimEnd(),
        attachments: attachments.slice(0, attachments.length - sent.attachments.length),
        starting: false,
      });
      // A text prepared for the draft meanwhile goes to the thread it became.
      const seed = takeSeed(id);
      if (seed !== null) useAgentUi.setState({ composerSeed: { key: threadId, text: seed } });
    };
    try {
      onOpen(await onFirstSend(input, onOpen));
    } catch (e) {
      if (isTaken) {
        returnToContent(id, input);
        changeContent(id, { failure: failureOf(e) });
        return;
      }
      // Below the message that did not go out, not in its place.
      const text = [contentOf(id).text, takeSeed(id)].filter(Boolean).join('\n');
      changeContent(id, { text, starting: false, failure: failureOf(e) });
    }
  }

  return (
    <div className="chat-dock">
      <ChatFailureNote id={id} provider={provider} />
      <MessageBox
        id={id}
        field={field}
        place={{ projectId, cwd }}
        transport={agentRef.startsWith(BUILTIN) ? agentTransportOf(agentRef.slice(BUILTIN.length)) : null}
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
