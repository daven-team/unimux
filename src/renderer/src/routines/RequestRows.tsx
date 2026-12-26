/** The field that asks an agent for an automation, and the rows of what was asked. */
import { useEffect, useRef } from 'react';
import type { MessageKey } from '../../../shared/i18n';
import { providerDisplayName } from '../../../shared/providers';
import { agentStatus } from '../agent/agentDirectory';
import { failureText } from '../agent/chatErrors';
import { fixOf } from '../agent/providerFix';
import type { Fix } from '../agent/providerNews';
import { initThreadIndex, isStarting, useIndexState, useThread } from '../agent/threadIndex';
import { StatusMark, type StatusKind } from '../components/StatusMark';
import { useI18n } from '../i18n';
import { openSettings } from '../settings/openSettings';
import { useStore } from '../store';
import { Button, IconButton, Textarea } from '../ui';
import { ExampleList } from '../ui/ExampleRow';
import { askForAutomation, dropRequest, setAskDraft, useAskDraft, useAutomationRequests, type AutomationRequest } from './automationRequests';
import { showRunThread } from './routineActions';

const EXAMPLES: readonly MessageKey[] = [
  'Codziennie rano streść wczorajsze zmiany',
  'W piątek przygotuj podsumowanie tygodnia',
  'Co godzinę sprawdź, czy testy przechodzą, i napisz, gdy coś nie działa',
];

interface AskProps {
  projectId: string;
  onSent?: () => void;
}

/** One field, its button and three examples. What is typed stays until it is sent, also when the field goes. */
export function AskForm({ projectId, onSent }: AskProps) {
  const { tr } = useI18n();
  const text = useAskDraft();
  const field = useRef<HTMLTextAreaElement>(null);
  const send = (words: string): void => {
    if (!words.trim()) return;
    void askForAutomation(words.trim(), projectId);
    setAskDraft('');
    onSent?.();
  };
  return (
    <div className="automation-ask">
      <div className="automation-ask__field">
        <Textarea
          ref={field}
          value={text}
          rows={2}
          autoGrow
          maxRows={6}
          placeholder={tr('Napisz, co i kiedy')}
          aria-label={tr('Napisz, co i kiedy')}
          testId="automation-ask"
          onChange={setAskDraft}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return;
            e.preventDefault();
            if (!e.repeat) send(text);
          }}
        />
        <Button variant="primary" size="lg" icon="send" className="automation-ask__send" disabled={!text.trim()} aria-label={tr('Poproś agenta')} title={tr('Poproś agenta')} testId="automation-ask-send" onClick={() => send(text)} />
      </div>
      <ExampleList
        examples={EXAMPLES.map((key) => tr(key))}
        ariaLabel={tr('Przykłady')}
        hints={{ send: tr('Kliknięcie wysyła. Shift+Enter wpisuje do wiadomości.'), fill: tr('Wpisuje do wiadomości.') }}
        testId="automation-examples"
        rowTestId={(i) => `automation-example-${i}`}
        onSend={send}
        onFill={(words) => { setAskDraft(words); field.current?.focus(); }}
      />
    </div>
  );
}

const FIX: Readonly<Record<Fix, MessageKey>> = { signIn: 'Zaloguj się', update: 'Zaktualizuj', install: 'Zainstaluj' };

function RequestRow({ request, onWords }: { request: AutomationRequest; onWords: (words: string) => void }) {
  const { tr } = useI18n();
  const settings = useStore((st) => st.s.settings);
  const { id, text, projectId, threadId, failure } = request;
  const thread = useThread(threadId ?? null);
  const index = useIndexState();
  // Its chat was deleted, so there is nothing left to show or to wait for.
  const isGone = threadId !== undefined && thread === undefined && index === 'read';
  useEffect(() => { if (isGone) dropRequest(id); }, [isGone, id]);
  const status = thread && !isStarting(thread) ? agentStatus([thread]) : 'working';
  const name = thread ? providerDisplayName(thread.provider, settings) : tr('Agent');
  const open = (label: MessageKey) => threadId !== undefined && <Button size="sm" testId={`automation-request-open-${id}`} onClick={() => void showRunThread(threadId)}>{tr(label)}</Button>;
  let mark: StatusKind = 'working';
  let words: string = tr('{name} układa automatyzację...', { name });
  let action = open('Otwórz czat');
  if (failure) {
    const fix = fixOf(failure.code);
    mark = 'error';
    words = tr(failureText(failure));
    action = (
      <>
        {fix && <Button size="sm" testId={`automation-request-fix-${id}`} onClick={() => openSettings('providers')}>{tr(FIX[fix])}</Button>}
        <Button size="sm" testId={`automation-request-again-${id}`} onClick={() => { dropRequest(id); void askForAutomation(text, projectId); }}>{tr('Spróbuj ponownie')}</Button>
      </>
    );
  } else if (status === 'needsYou') {
    mark = 'ask';
    words = tr('{name} czeka na Ciebie', { name });
    action = open('Odpowiedz');
  } else if (status !== 'working') {
    mark = 'idle';
    words = tr('Automatyzacja nie powstała.');
    action = open('Zobacz odpowiedź');
  }
  useEffect(() => { if (!isGone) onWords(words); }, [words, isGone, onWords]);
  if (isGone) return null;
  return (
    <li className="automation-request" tabIndex={-1} data-testid={`automation-request-${id}`} data-state={failure ? 'failed' : status}>
      <StatusMark kind={mark} />
      <span className="automation-request__text">
        <span>{words}</span>
        <span className="automation-request__words" title={text}>{text}</span>
      </span>
      {action}
      {(failure || (status !== 'working' && status !== 'needsYou')) && <IconButton icon="close" size="sm" label={tr('Zamknij')} testId={`automation-request-close-${id}`} onClick={() => dropRequest(id)} />}
    </li>
  );
}

/** `onWords` hears what a request does, each time that changes. */
export function RequestRows({ onWords }: { onWords: (words: string) => void }) {
  const { tr } = useI18n();
  const requests = useAutomationRequests();
  const hasAny = requests.length > 0;
  useEffect(() => { if (hasAny) initThreadIndex().catch(() => undefined); }, [hasAny]);
  if (!hasAny) return null;
  return <ul className="automation-requests" aria-label={tr('Prośby do agenta')}>{requests.map((request) => <RequestRow key={request.id} request={request} onWords={onWords} />)}</ul>;
}
