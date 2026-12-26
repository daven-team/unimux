/** An empty chat: whose it is and up to three examples to send. Then the first message with what the user is asked before it goes out. */
import { useEffect, useId, useRef, type KeyboardEvent, type MouseEvent } from 'react';
import type { MessageKey } from '../../../shared/i18n';
import { providerDisplayName, providerSignInMethods, type ProviderId } from '../../../shared/providers';
import { useI18n } from '../i18n';
import { getLibraryChatTarget } from '../library/chatTarget';
import { useStore } from '../store';
import { Button } from '../ui/Button';
import { Chip } from '../ui/Chip';
import { ExampleList } from '../ui/ExampleRow';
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
import './cards/cards.css';
import './cards/requests.css';

const BUILTIN_EXAMPLES: readonly MessageKey[] = ['Oprowadź mnie po tym projekcie', 'Sprawdź moje zmiany i wskaż błędy', 'Zaproponuj, co poprawić najpierw'];
const OWN_EXAMPLE: MessageKey = 'Zapytaj mnie, jak masz pracować, i zapisz to w swoich instrukcjach';

/** What the user can ask an agent first; an own agent without examples offers to be set up in a talk, where it has the tools for it. */
export function examplesOf({ builtin, starters = [], scope, provider, broken, gone, unknown }: AgentSummary, tr: (key: MessageKey) => string): string[] {
  if (builtin) return BUILTIN_EXAMPLES.map((key) => tr(key));
  if (starters.length > 0) return starters.slice(0, MAX_STARTERS);
  const canChangeItself = scope !== undefined && scope !== 'project' && !broken && !gone && !unknown && hasUnimuxTools(provider);
  return canChangeItself ? [tr(OWN_EXAMPLE)] : [];
}

/** The message with the example: below what the user wrote, in place of another example. */
export function withStarter(text: string, starter: string, starters: readonly string[]): string {
  const written = text.trimEnd();
  // Only what this put there: the sentence of the user may end like an example.
  const before = starters.filter((other) => written === other || written.endsWith(`\n\n${other}`)).sort((a, b) => b.length - a.length)[0];
  const own = (before ? written.slice(0, -before.length) : written).trimEnd();
  return own ? `${own}\n\n${starter}` : starter;
}

export interface ChatWelcomeProps {
  agentRef: string;
  provider?: ProviderId;
  /** The composer a first message goes to: a thread id or `draftKey`. */
  composerKey: string;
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

export function ChatWelcome({ agentRef, provider, composerKey: key }: ChatWelcomeProps) {
  const { tr } = useI18n();
  const agent = useAgent(agentRef, provider);
  const { starting = false, due = false } = useComposerContent(key);
  const examples = examplesOf(agent, tr);
  const fill = (text: string): void => useAgentUi.setState({ composerSeed: { key, text: withStarter(contentOf(key).text, text, examples) } });
  const send = (text: string): void => {
    const target = getLibraryChatTarget();
    if (target?.threadId === key && isEmptyContent(key)) target.insert(text, { send: true });
    else fill(text);
  };
  return (
    <div className="chat-welcome" data-testid="chat-welcome">
      <AgentAvatar agent={agent} mood={moodOf([], agent)} size="start" />
      <h3 className="chat-welcome__name">{agent.name}</h3>
      {!agent.builtin && agent.job && <p className="chat-welcome__job">{agent.job}</p>}
      <ExampleList
        className="chat-welcome__examples"
        examples={examples}
        ariaLabel={tr('Przykłady')}
        hints={{ send: tr('Kliknięcie wysyła. Shift+Enter wpisuje do wiadomości.'), fill: tr('Wpisuje do wiadomości.') }}
        // What is written already is not sent along unseen: the example goes below it.
        fillsOnly={!isEmptyContent(key)}
        disabled={starting || due || agent.broken === true}
        rowTestId={(i) => `chat-starter-${i}`}
        onSend={send}
        onFill={fill}
      />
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
          <div id={bodyId} className="chat-request__body">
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
export function FirstSendRequest({ agentRef, provider, composerKey, hasMessage = false }: ChatWelcomeProps & { hasMessage?: boolean }) {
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
  if (!sending) return <div className="chat-view__blank"><ChatWelcome {...props} /></div>;
  return (
    <>
      <div className="chat-first"><div className="chat-first__row"><WaitingMessage id={props.composerKey} message={sending} /></div></div>
      <FirstSendRequest {...props} />
    </>
  );
}
