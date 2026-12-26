/** The field of a page that asks an agent to fill it, with examples to click. */
import { useRef } from 'react';
import type { MessageKey } from '../../../shared/i18n';
import { useI18n } from '../i18n';
import { Button } from '../ui/Button';
import { ExampleList } from '../ui/ExampleRow';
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
  testIds: { field: string; send: string; examples: string; example: (index: number) => string };
  onSent?: () => void;
}

/** One field, its button and the examples. What is typed stays until it is sent, also when the field goes. */
export function AskForm({ requests, projectId, label, placeholder = label, examples, testIds, onSent }: AskFormProps) {
  const { tr } = useI18n();
  const text = requests.useDraft();
  const field = useRef<HTMLTextAreaElement>(null);
  const send = (words: string): void => {
    if (!words.trim()) return;
    void requests.ask(words.trim(), projectId);
    requests.setDraft('');
    onSent?.();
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
          testId={testIds.field}
          onChange={requests.setDraft}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return;
            e.preventDefault();
            if (!e.repeat) send(text);
          }}
        />
        <Button variant="primary" size="lg" icon="send" className="ask-form__send" disabled={!text.trim()} aria-label={tr('Poproś agenta')} title={tr('Poproś agenta')} testId={testIds.send} onClick={() => send(text)} />
      </div>
      <ExampleList
        examples={examples.map((key) => tr(key))}
        ariaLabel={tr('Przykłady')}
        hints={{ send: tr('Kliknięcie wysyła. Shift+Enter wpisuje do wiadomości.'), fill: tr('Wpisuje do wiadomości.') }}
        testId={testIds.examples}
        rowTestId={testIds.example}
        onSend={send}
        onFill={(words) => { requests.setDraft(words); field.current?.focus(); }}
      />
    </div>
  );
}
