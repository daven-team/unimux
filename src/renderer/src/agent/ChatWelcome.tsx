/** An empty chat: the agent says who it is and offers first steps to choose from. Then the first message with what the user is asked before it goes out. */
import { useEffect, useId, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { firstStepsOf } from '../../../shared/chat';
import { firstSteps, preparedSteps, type Example, type ProjectFacts } from '../../../shared/firstSteps';
import type { MessageKey } from '../../../shared/i18n';
import { providerDisplayName, providerSignInMethods, type ProviderId } from '../../../shared/providers';
import { useI18n } from '../i18n';
import { getLibraryChatTarget } from '../library/chatTarget';
import { useStore } from '../store';
import { Button } from '../ui/Button';
import { Chip } from '../ui/Chip';
import { ChoiceList } from '../ui/ChoiceList';
import { cx } from '../ui/cx';
import { isUnfinishedExample, withStarter } from '../ui/ExampleList';
import { AgentAvatar } from './AgentAvatar';
import { moodOf, type AgentSummary } from './agentDirectory';
import { MAX_STARTERS } from './agentFace';
import { useAgentUi } from './chatUi';
import { chatHost } from './chatHost';
import { fileName } from './chatText';
import { UserText } from './cards/UserText';
import { TWICE_MS } from './cards/RequestCard';
import { contentOf, isEmptyContent, useComposerContent, type ComposerMessage } from './composerContent';
import { composerField } from './composerField';
import { useFirstSendCards, type FirstSendCard } from './firstSendCards';
import { FolderTrustQuestion } from './FolderTrustQuestion';
import { hasUnimuxTools } from './headerLogic';
import { useProviderView } from './providerReady';
import { useAgent } from './useAgent';
import { useVoice } from './voice/voiceState';
import './cards/cards.css';
import './cards/requests.css';
import '../ui/ScrollEdges.css';

/** What the user can ask an agent first; `isOwn`: the agent brought it. An own agent without examples of its own also offers to be set up in a talk, where it has the tools for it. */
function examplesOf({ builtin, starters = [], scope, provider }: AgentSummary, order: ProjectFacts | null, tr: (key: MessageKey) => string): { examples: Example[]; isOwn: boolean } {
  if (!builtin && starters.length > 0) return { examples: starters.slice(0, MAX_STARTERS).map((text) => ({ text })), isOwn: true };
  const canChangeItself = !builtin && scope !== undefined && scope !== 'project' && hasUnimuxTools(provider);
  const examples = [...preparedSteps(order).map((key) => ({ text: tr(key) })), ...(canChangeItself ? [{
    text: tr('Zapytaj mnie, jak masz pracować, i zapisz to w swoich instrukcjach'),
    label: tr('Ustal ze mną, jak masz pracować'),
    about: tr('Zadam kilka pytań i zapamiętam odpowiedzi.'),
  }] : [])];
  return { examples, isOwn: false };
}

export interface ChatWelcomeProps {
  agentRef: string;
  provider?: ProviderId;
  /** The composer a first message goes to: a thread id or `draftKey`. */
  composerKey: string;
  projectId: string;
  /** Another agent, an automation or a group made the chat: the user did not come here to begin something. */
  isMade?: boolean;
}

/** Before anything is written: the message would have to wait for the sign-in. */
function SignInLine({ provider }: { provider: ProviderId }) {
  const { tr } = useI18n();
  const settings = useStore((st) => st.s.settings);
  const methods = providerSignInMethods(provider, settings.customProviders);
  if (useProviderView(provider)?.signedIn !== false || methods.length === 0) return null;
  return (
    <div className="chat-welcome__sign-in" data-testid="chat-sign-in-line">
      <span>{tr('Zaloguj się do {provider}, żeby zacząć.', { provider: providerDisplayName(provider, settings) })}</span>
      <Button size="sm" testId="chat-welcome-sign-in" onClick={(e) => chatHost().fixProvider(e.currentTarget, 'signIn', provider, () => {})}>{tr('Zaloguj się')}</Button>
    </div>
  );
}

/** The rows wait this long for what is known of the project: then their order stands. */
const ORDER_MS = 150;

interface Known {
  /** What was known when the rows came up, and what is known now. */
  order: ProjectFacts | null;
  now: ProjectFacts | null;
}
const NOTHING_KNOWN: Known = { order: null, now: null };

/** By chat: what came too late to decide the order of its rows, and what decided it. They keep it until something else is known: who comes back finds the same number at the same step. */
const cameLate = new Map<string, Known>();

/** What is known of the project; null for the moment in which it may still decide the order. The small chat asks nobody. */
function useKnown(projectId: string, key: string): Known | null {
  const [known, setKnown] = useState<Known | null>(() => {
    const { readFacts, lastFacts } = chatHost();
    if (!readFacts) return NOTHING_KNOWN;
    const now = lastFacts?.(projectId) ?? null;
    const late = cameLate.get(key);
    return now && (late?.now === now ? late : { order: now, now });
  });
  const isKnown = useRef(known !== null);
  useEffect(() => {
    const { readFacts, readFiles } = chatHost();
    if (!readFacts) return undefined;
    let isGone = false;
    let isLate = false;
    let files: ProjectFacts | null = null;
    if (!isKnown.current) void readFiles?.(projectId).then((read) => { files = isLate ? files : read; }, () => undefined);
    const timer = setTimeout(() => {
      isLate = !isKnown.current;
      setKnown((before) => before ?? { order: files, now: null });
    }, ORDER_MS);
    void readFacts(projectId).then((now) => {
      if (isLate && now) cameLate.set(key, { order: files, now });
      if (isGone) return;
      clearTimeout(timer);
      setKnown((before) => ({ order: before ? before.order : now ?? files, now }));
    });
    return () => {
      isGone = true;
      clearTimeout(timer);
    };
  }, [projectId, key]);
  return known;
}

interface FirstStepsProps {
  agent: AgentSummary;
  projectId: string;
  composerKey: string;
}

/** The agent begins: what it could do first, as answers to choose from. Nothing starts, and nothing is used, before one is picked. */
function FirstSteps({ agent, projectId, composerKey: key }: FirstStepsProps) {
  const { tr } = useI18n();
  const titleId = useId();
  const known = useKnown(projectId, key);
  const { starting = false, due = false } = useComposerContent(key);
  const { examples, isOwn } = examplesOf(agent, known?.order ?? null, tr);
  const steps = firstSteps(examples, known?.now ?? null, known?.order ?? null, tr, { isOwn });
  const isDictated = useVoice((voice) => voice.dictation === key);
  // What is written or spoken already is not sent along unseen, and not left behind: the sentence goes below it.
  const fillsOnly = isDictated || !isEmptyContent(key);
  const fills = (text: string): boolean => fillsOnly || isUnfinishedExample(text);
  const textOf = (id: string): string => steps.find((step) => step.id === id)!.text;
  const fill = (text: string): void => useAgentUi.setState({ composerSeed: { key, text: withStarter(contentOf(key).text, text, steps.map((step) => step.text)) } });
  const pick = (id: string): void => {
    const text = textOf(id);
    const target = getLibraryChatTarget();
    if (target?.threadId === key && isEmptyContent(key) && !fills(text)) target.insert(text, { send: true });
    else fill(text);
  };
  return (
    <div className={cx('ui-card chat-first-steps', !known && 'is-waiting')} data-testid="chat-first-steps">
      <div id={titleId} className="chat-first-steps__title">{tr('Od czego zaczynamy?')}</div>
      <ChoiceList
        mode="act" ariaLabel={tr('Od czego zaczynamy?')} arrives={known !== null} disabled={starting || due}
        options={steps.map(({ id, label, about, hasFact, text }, i) => ({
          id, testId: `chat-starter-${i}`, label, about, keepsRoom: hasFact, icon: fills(text) ? 'edit' : 'send',
          hint: tr(fills(text) ? 'Wpisuje do wiadomości.' : 'Kliknięcie wysyła. Shift+Enter wpisuje do wiadomości.'),
        }))}
        onPick={pick} onOther={(id) => fill(textOf(id))}
      />
    </div>
  );
}

export function ChatWelcome({ agentRef, provider, composerKey, projectId, isMade = false }: ChatWelcomeProps) {
  const { tr } = useI18n();
  const agent = useAgent(agentRef, provider);
  const isWanted = useStore((st) => firstStepsOf(st.s.settings));
  // An agent that cannot work, or that nobody read yet, offers nothing.
  const greets = isWanted && !isMade && !agent.broken && (agent.builtin || !agent.gone && !agent.unknown);
  return (
    <div className="chat-welcome" data-testid="chat-welcome">
      <AgentAvatar agent={agent} mood={moodOf([], agent)} size="start" isLive />
      <h3 className="chat-welcome__name">{greets ? tr('Cześć, jestem {name}.', { name: agent.name }) : agent.name}</h3>
      {!agent.builtin && agent.job && <p className="chat-welcome__job">{agent.job}</p>}
      {greets && <FirstSteps agent={agent} projectId={projectId} composerKey={composerKey} />}
      {!chatHost().isSmall && <SignInLine provider={provider ?? agent.provider} />}
    </div>
  );
}

/** The message as it will stand in the chat. Its pictures are not in a thread yet, so they are names. */
function WaitingMessage({ id, message: { text, attachments } }: { id: string; message: ComposerMessage }) {
  return (
    <div className="chat-user" data-testid="chat-first-message">
      {text && <UserText id={`${id}/first`} text={text} />}
      {attachments.length > 0 && (
        <div className="chat-user__files">
          {attachments.map(({ kind, path, media }, i) => <Chip key={i} icon={kind === 'image' ? 'capture' : 'file'} title={path}>{media?.name ?? fileName(path)}</Chip>)}
        </div>
      )}
    </div>
  );
}

function BeforeFirstAnswer({ name, card: { folder, hasNotice, answer } }: { name: string; card: FirstSendCard }) {
  const { tr } = useI18n();
  const bodyId = useId();
  const ref = useRef<HTMLDivElement>(null);
  const since = useRef(performance.now());
  useEffect(() => ref.current?.focus(), []);
  // The second click of a double click on an example, or a second Enter, was not meant for this card.
  const isJustUp = (): boolean => performance.now() - since.current < TWICE_MS;
  const onClickCapture = (e: MouseEvent): void => { if (isJustUp()) e.stopPropagation(); };
  const finish = (isYes: boolean): void => {
    const { activeElement } = document;
    const isHere = activeElement === document.body || ref.current?.contains(activeElement) === true;
    answer(isYes);
    // Back to writing, once the card is gone and a message that was refused stands in the field again.
    if (isHere) requestAnimationFrame(() => {
      const field = composerField();
      if (!field || document.activeElement !== document.body) return;
      field.focus();
      field.setSelectionRange(field.value.length, field.value.length);
    });
  };
  const onKeyDown = (e: KeyboardEvent): void => {
    if (e.key !== 'Escape' || e.nativeEvent.isComposing) return;
    e.preventDefault();
    e.stopPropagation();
    if (!e.repeat && !isJustUp()) finish(false);
  };
  const title = tr('Zanim {name} zacznie', { name });
  return (
    <div className="chat-pending__stack">
      <div className="chat-pending__card">
        <div ref={ref} className="chat-request" role="group" aria-label={title} aria-describedby={bodyId} tabIndex={-1} data-testid="first-send-card" onKeyDown={onKeyDown} onClickCapture={onClickCapture}>
          <div className="chat-request__title">{title}</div>
          <div id={bodyId} className="chat-request__body ui-scroll-edges">
            {folder && <FolderTrustQuestion folder={folder} />}
            {hasNotice && <div className="chat-first__notice" data-testid="first-send-notice">{tr('unimux używa Twojego konta Claude. Warunki Anthropic nie mówią o tym jasno.')}</div>}
          </div>
          <div className="chat-request__options chat-first__options">
            {folder && <Button testId="first-send-later" onClick={() => finish(false)}>{tr('Nie teraz')}</Button>}
            <Button variant="primary" testId="first-send-ok" onClick={() => finish(true)}>{tr(folder ? 'Ufam temu folderowi' : 'Rozumiem')}</Button>
          </div>
        </div>
      </div>
    </div>
  );
}

/** What a message waits for, in the place of a request of the agent; nothing while nothing is asked. `hasMessage`: with the message over it, below those of the chat. */
export function FirstSendRequest({ agentRef, provider, composerKey, hasMessage = false }: Pick<ChatWelcomeProps, 'agentRef' | 'provider' | 'composerKey'> & { hasMessage?: boolean }) {
  const { name } = useAgent(agentRef, provider);
  const card = useFirstSendCards((cards) => cards[composerKey]);
  const { sending, starting } = useComposerContent(composerKey);
  const message = hasMessage && (card || starting) ? sending : undefined;
  if (!card && !message) return null;
  return (
    <div className="chat-pending">
      {message && <div className="chat-first__row"><WaitingMessage id={composerKey} message={message} /></div>}
      {card && <BeforeFirstAnswer name={name} card={card} />}
    </div>
  );
}

/** A chat without messages: who it is with, and from the moment the first message is sent the message. */
export function ChatStart(props: ChatWelcomeProps) {
  const { sending } = useComposerContent(props.composerKey);
  if (!sending) return <div className="chat-view__blank ui-scroll-edges" data-testid="chat-blank"><ChatWelcome {...props} /></div>;
  return (
    <>
      <div className="chat-first"><div className="chat-first__row"><WaitingMessage id={props.composerKey} message={sending} /></div></div>
      <FirstSendRequest {...props} />
    </>
  );
}
