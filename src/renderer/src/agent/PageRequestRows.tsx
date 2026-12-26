/** The rows of what the user asked an agent for on a page: who works on it, what it waits for and what came of it. */
import { useCallback, useEffect, useRef } from 'react';
import { lineOf, workingHelpers } from '../../../shared/chatList';
import type { MessageKey } from '../../../shared/i18n';
import { limitTimeText } from '../../../shared/limitReset';
import { providerDisplayName } from '../../../shared/providers';
import { markOf, type AppState } from '../../../shared/stateMarks';
import { StatusMark, type StatusKind } from '../components/StatusMark';
import { useI18n } from '../i18n';
import { showRunThread } from '../routines/routineActions';
import { openSettings } from '../settings/openSettings';
import { useStore } from '../store';
import { Button } from '../ui/Button';
import { IconButton } from '../ui/IconButton';
import { failureText } from './chatErrors';
import type { PageRequest, PageRequests } from './pageRequests';
import { fixOf } from './providerFix';
import type { Fix } from './providerNews';
import { initThreadIndex, listThreads, useIndexState, useThread, useThreadsValue } from './threadIndex';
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
  /** A selector of what a request made, while it is on the page: the keyboard goes there from its row. */
  placeOf?: (request: PageRequest) => string | null;
  /** Hears what a request does, each time that changes, from the moment it is known who works on it. */
  onWords: (words: string) => void;
}

/** `isOver`: the user may take the row away. */
type View = { state: AppState | 'made'; mark: StatusKind; words: string; isOver: boolean };

/** Takes the keyboard on from a row that goes: to what came of it, else to the next row, else to the field or the first button. */
function moveOn(row: HTMLElement, place: string | null): void {
  const page = row.closest('.ui-page');
  const next = row.nextElementSibling ?? row.previousElementSibling;
  // Once everything of this change is drawn.
  queueMicrotask(() => {
    if (!page?.isConnected || document.activeElement !== document.body) return;
    const find = (selector: string | null) => (selector === null ? null : page.querySelector<HTMLElement>(selector));
    const target = find(place) ?? (next instanceof HTMLElement && next.isConnected ? next : null) ?? find('.ask-form textarea') ?? find('.ui-page__end button');
    if (!target) return;
    if (target.tabIndex < 0) target.tabIndex = -1;
    target.focus();
  });
}

function RequestRow({ request, requests, name: page, texts, madeOf, placeOf, onWords }: RowsProps & { request: PageRequest }) {
  const { tr, language } = useI18n();
  const settings = useStore((st) => st.s.settings);
  const { id, text, projectId, threadId, failure } = request;
  const thread = useThread(threadId ?? null);
  const index = useIndexState();
  const helpers = useThreadsValue(() => (threadId === undefined ? 0 : workingHelpers(threadId, listThreads())));
  const made = threadId === undefined ? null : madeOf?.(threadId) ?? null;
  // Once is enough: the user may go to another tab, or take it away, while the agent still works.
  const isSeen = request.isSeen === true || (made !== null && !made.open);
  useEffect(() => { if (isSeen && !request.isSeen) requests.change(id, { isSeen: true }); }, [isSeen, request.isSeen, id, requests]);

  // What the list of the chats says of it. A failure stays here also after the chat was read.
  const failed = thread?.unseenFailure ?? (thread?.status === 'error' ? thread.failure ?? 'provider' : undefined);
  const line = thread ? lineOf({ ...thread, unseenFailure: failed }, { helpers, timeOf: (at) => limitTimeText(at, Date.now(), language) }) : null;
  const state = thread ? line?.state ?? 'rest' : 'working';
  const isAsking = state === 'question' || state === 'permission';
  const isDeleted = threadId !== undefined && thread === undefined && index === 'read';
  // What it made was in view and the agent needs nothing more, or its chat was deleted.
  const isSettled = isDeleted || (isSeen && !isAsking && state !== 'missed' && state !== 'working');
  useEffect(() => { if (isSettled) requests.drop(id); }, [isSettled, id, requests]);

  const name = thread ? providerDisplayName(thread.provider, settings) : tr('Agent');
  const view = ((): View | null => {
    if (failure) return { state: 'failed', mark: 'error', words: tr(failureText(failure)), isOver: true };
    if (isAsking) return { state, mark: 'ask', words: tr('{name} czeka na Ciebie', { name }), isOver: false };
    if (made && state !== 'missed') return { state: 'made', mark: 'done', words: tr('Gotowe: {name}', { name: made.title }), isOver: state !== 'working' };
    if (isSeen && state !== 'missed') return null;
    if (state === 'working') return { state, mark: 'working', words: tr(texts.working, { name }), isOver: false };
    if (line && 'key' in line && state !== 'rest' && state !== 'done') return { state, mark: markOf(state, 'cell') ?? 'idle', words: tr(line.key, line.params), isOver: true };
    return { state: 'rest', mark: 'idle', words: tr(texts.nothing), isOver: true };
  })();
  const words = !isDeleted && (thread || failure || made) ? view?.words : undefined;
  useEffect(() => { if (words !== undefined) onWords(words); }, [words, onWords]);

  // ---- the keyboard ----

  const place = useRef<string | null>(null);
  place.current = placeOf?.(request) ?? null;
  const row = useRef<HTMLLIElement>(null);
  const keepsKeyboard = useCallback((el: HTMLLIElement) => {
    row.current = el;
    // Called before the row is taken away.
    return () => { if (el.contains(document.activeElement)) moveOn(el, place.current); };
  }, []);
  // The field or the button that sent it went with it.
  useEffect(() => { if (document.activeElement === document.body) row.current?.focus({ preventScroll: true }); }, []);

  if (!view || isSettled || (view.state === 'made' && isSeen)) return null;

  const testId = (part: string) => `${page}-request-${part}-${id}`;
  const fix = failure ? fixOf(failure.code) : null;
  const chatLabel: MessageKey = isAsking ? 'Odpowiedz' : view.state === 'rest' ? 'Zobacz odpowiedź' : 'Otwórz czat';
  return (
    <li ref={keepsKeyboard} className="page-request" tabIndex={-1} data-testid={`${page}-request-${id}`} data-state={view.state}>
      <StatusMark kind={view.mark} />
      <span className="page-request__text">
        <span>{view.words}</span>
        <span className="page-request__words" title={text}>{text}</span>
      </span>
      {fix && <Button size="sm" testId={testId('fix')} onClick={() => openSettings('providers')}>{tr(FIX[fix])}</Button>}
      {failure && <Button size="sm" testId={testId('again')} onClick={() => { requests.drop(id); void requests.ask(text, projectId); }}>{tr('Spróbuj ponownie')}</Button>}
      {view.state === 'made' ? <Button size="sm" testId={testId('show')} onClick={made?.open}>{tr('Pokaż')}</Button>
        : threadId !== undefined && <Button size="sm" testId={testId('open')} onClick={() => void showRunThread(threadId)}>{tr(chatLabel)}</Button>}
      {view.isOver && <IconButton icon="close" size="sm" label={tr('Zamknij')} testId={testId('close')} onClick={() => requests.drop(id)} />}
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
