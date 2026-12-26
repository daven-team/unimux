/** The rows of what the user asked an agent for on a page: who works on it, what it waits for and what came of it. */
import { useEffect, useRef } from 'react';
import { failText } from '../../../shared/chatList';
import type { MessageKey } from '../../../shared/i18n';
import { providerDisplayName } from '../../../shared/providers';
import { StatusMark, type StatusKind } from '../components/StatusMark';
import { useI18n } from '../i18n';
import { showRunThread } from '../routines/routineActions';
import { openSettings } from '../settings/openSettings';
import { useStore } from '../store';
import { Button } from '../ui/Button';
import { IconButton } from '../ui/IconButton';
import { agentStatus, type AgentStatus } from './agentDirectory';
import { failureText } from './chatErrors';
import type { PageRequest, PageRequests } from './pageRequests';
import { fixOf } from './providerFix';
import type { Fix } from './providerNews';
import { initThreadIndex, isStarting, useIndexState, useThread } from './threadIndex';
import './pageRequests.css';

const FIX: Readonly<Record<Fix, MessageKey>> = { signIn: 'Zaloguj się', update: 'Zaktualizuj', install: 'Zainstaluj' };

/** What a request made. Without `open` it is in view, so its row is not needed. */
export interface Made {
  title: string;
  open?: () => void;
}

interface RowsProps {
  requests: PageRequests;
  /** The test ids begin with it: `<name>-request-<id>`. */
  name: string;
  texts: {
    /** With `{name}` of the agent. */
    working: MessageKey;
    /** The agent is done and made nothing. */
    nothing: MessageKey;
  };
  /** What the chat of a request has made, on a page that looks for it. The page drops the requests of the others itself. */
  madeOf?: (threadId: string) => Made | null;
  /** Hears what a request does, each time that changes. */
  onWords: (words: string) => void;
}

/** `isOver`: the user may take the row away. */
type View = { state: AgentStatus | 'failed' | 'made'; mark: StatusKind; words: string; isOver: boolean };

function RequestRow({ request, requests, name: page, texts, madeOf, onWords }: RowsProps & { request: PageRequest }) {
  const { tr } = useI18n();
  const settings = useStore((st) => st.s.settings);
  const { id, text, projectId, threadId, failure } = request;
  const thread = useThread(threadId ?? null);
  const index = useIndexState();
  const row = useRef<HTMLLIElement>(null);
  const made = threadId === undefined ? null : madeOf?.(threadId) ?? null;
  const status = thread && !isStarting(thread) ? agentStatus([thread]) : 'working';
  const isBusy = status === 'working' || status === 'needsYou';
  // Once is enough: the user may go back to another tab while the agent still works.
  const wasInView = useRef(false);
  if (made && !made.open) wasInView.current = true;
  const isInView = made !== null && wasInView.current;
  const isDeleted = threadId !== undefined && thread === undefined && index === 'read';
  // What it made was in view and the agent needs nothing more, or its chat was deleted.
  const isSettled = isDeleted || (isInView && !isBusy);
  useEffect(() => { if (isSettled) requests.drop(id); }, [isSettled, id, requests]);
  // The field or the button that sent it went with it.
  useEffect(() => { if (document.activeElement === document.body) row.current?.focus({ preventScroll: true }); }, []);

  const name = thread ? providerDisplayName(thread.provider, settings) : tr('Agent');
  const view = ((): View => {
    if (failure) return { state: 'failed', mark: 'error', words: tr(failureText(failure)), isOver: true };
    if (status === 'needsYou') return { state: status, mark: 'ask', words: tr('{name} czeka na Ciebie', { name }), isOver: false };
    if (made) return { state: 'made', mark: 'done', words: tr('Gotowe: {name}', { name: made.title }), isOver: true };
    if (status === 'working') return { state: status, mark: 'working', words: tr(texts.working, { name }), isOver: false };
    if (status === 'error') return { state: status, mark: 'error', words: tr(failText(thread?.unseenFailure ?? thread?.failure ?? 'provider')), isOver: true };
    if (status === 'limit') return { state: status, mark: 'limit', words: tr(failText('limit')), isOver: true };
    if (status === 'cutOff') return { state: status, mark: 'ask', words: tr('Przerwane'), isOver: true };
    return { state: status, mark: 'idle', words: tr(texts.nothing), isOver: true };
  })();
  const { state, mark, words, isOver } = view;
  useEffect(() => { if (!isDeleted) onWords(words); }, [words, isDeleted, onWords]);
  if (isSettled || (state === 'made' && isInView)) return null;

  const testId = (part: string) => `${page}-request-${part}-${id}`;
  const fix = failure ? fixOf(failure.code) : null;
  const chatLabel: MessageKey = state === 'needsYou' ? 'Odpowiedz' : state === 'idle' ? 'Zobacz odpowiedź' : 'Otwórz czat';
  return (
    <li ref={row} className="page-request" tabIndex={-1} data-testid={`${page}-request-${id}`} data-state={state}>
      <StatusMark kind={mark} />
      <span className="page-request__text">
        <span>{words}</span>
        <span className="page-request__words" title={text}>{text}</span>
      </span>
      {fix && <Button size="sm" testId={testId('fix')} onClick={() => openSettings('providers')}>{tr(FIX[fix])}</Button>}
      {failure && <Button size="sm" testId={testId('again')} onClick={() => { requests.drop(id); void requests.ask(text, projectId); }}>{tr('Spróbuj ponownie')}</Button>}
      {state === 'made' ? <Button size="sm" testId={testId('show')} onClick={() => { requests.drop(id); made?.open?.(); }}>{tr('Pokaż')}</Button>
        : threadId !== undefined && <Button size="sm" testId={testId('open')} onClick={() => void showRunThread(threadId)}>{tr(chatLabel)}</Button>}
      {isOver && <IconButton icon="close" size="sm" label={tr('Zamknij')} testId={testId('close')} onClick={() => requests.drop(id)} />}
    </li>
  );
}

export function PageRequestRows({ requests, ...props }: RowsProps) {
  const { tr } = useI18n();
  const all = requests.useAll();
  const hasAny = all.length > 0;
  useEffect(() => { if (hasAny) initThreadIndex().catch(() => undefined); }, [hasAny]);
  if (!hasAny) return null;
  return <ul className="page-requests" aria-label={tr('Prośby do agenta')}>{all.map((request) => <RequestRow key={request.id} request={request} requests={requests} {...props} />)}</ul>;
}
