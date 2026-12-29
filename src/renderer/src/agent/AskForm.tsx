/** The field of a page that asks an agent to fill it, with examples to click. */
import { useRef } from 'react';
import type { MessageKey } from '../../../shared/i18n';
import { useI18n } from '../i18n';
import { Button } from '../ui/Button';
import { ExampleList, withStarter } from '../ui/ExampleList';
import { Textarea } from '../ui/Textarea';
import type { PageRequests } from './pageRequests';
import './pageRequests.css';

interface AskFormProps {
  requests: PageRequests;
  projectId: string;
  /** What the field is called. */
  label: MessageKey;
  placeholder?: MessageKey;
  examples: readonly MessageKey[];
  /** Of the field; the others are of its button, the list of examples and each of them. */
  testId: string;
  sendTestId: string;
  examplesTestId: string;
  exampleTestId: (index: number) => string;
  onSent?: () => void;
}

/** One field, its button and the examples. What is typed stays until it is sent, also when the field goes: then an example goes below it. */
export function AskForm({ requests, projectId, label, placeholder = label, examples, testId, sendTestId, examplesTestId, exampleTestId, onSent }: AskFormProps) {
  const { tr } = useI18n();
  const text = requests.useDraft();
  const field = useRef<HTMLTextAreaElement>(null);
  const isEmpty = !text.trim();
  const shown = examples.map((key) => tr(key));
  const ask = (words: string): void => {
    void requests.ask(words.trim(), projectId);
    onSent?.();
  };
  const send = (): void => {
    if (isEmpty) return;
    ask(text);
    requests.setDraft('');
  };
  return (
    <div className="ask-form">
      <div className="ask-form__field">
        <Textarea
          ref={field}
          value={text}
          rows={2}
          autoGrow
          maxRows={6}
          placeholder={tr(placeholder)}
          aria-label={tr(label)}
          testId={testId}
          onChange={requests.setDraft}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return;
            e.preventDefault();
            if (!e.repeat) send();
          }}
        />
        <Button variant="primary" size="lg" icon="send" className="ask-form__send" disabled={isEmpty} aria-label={tr('Poproś agenta')} title={tr('Poproś agenta')} testId={sendTestId} onClick={send} />
      </div>
      <ExampleList
        examples={shown}
        ariaLabel={tr('Przykłady')}
        hints={{ send: tr('Kliknięcie wysyła. Shift+Enter wpisuje do wiadomości.'), fill: tr('Wpisuje do wiadomości.') }}
        testId={examplesTestId}
        rowTestId={exampleTestId}
        fillsOnly={!isEmpty}
        onSend={ask}
        onFill={(words) => { requests.setDraft(withStarter(text, words, shown)); field.current?.focus(); }}
      />
    </div>
  );
}
