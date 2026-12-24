// The request of the user about one card or page, opened from the menu of the card or the head of the page.
import { useEffect, useRef, useState } from 'react';
import { ASK_AGENT_MAX, type Card, type Page } from '../../../shared/dashboard';
import { useI18n } from '../i18n';
import { Button } from '../ui/Button';
import { Field } from '../ui/Field';
import { Popover } from '../ui/Popover';
import { Textarea } from '../ui/Textarea';
import { toast } from '../ui/Toast';
import { askAgent, isPage } from './askAgent';

export function AskAgentPopover({ item, anchor, onClose }: { item: Card | Page; anchor: HTMLElement; onClose: () => void }) {
  const { tr } = useI18n();
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  // A frame later: the popover is hidden while it measures its first place, and a hidden field takes no focus.
  useEffect(() => {
    const frame = requestAnimationFrame(() => field.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, []);

  const cancel = () => {
    anchor.focus();
    onClose();
  };
  const send = async () => {
    if (sending || !text.trim()) return;
    setSending(true);
    try {
      await askAgent(item, text);
      onClose();
    } catch {
      // The popover stays open with the text.
      toast({ tone: 'danger', text: tr('Nie udało się przekazać prośby agentowi.') });
      setSending(false);
    }
  };

  return (
    <Popover open anchor={anchor} onClose={cancel} placement="bottom-end" ariaLabel={tr(isPage(item) ? 'Poproś agenta o zmianę strony' : 'Poproś agenta o zmianę')} testId="dashboard-ask" className="dash-ask">
      <Field label={tr('Co zmienić?')} hint={tr('Prośba pojawi się u agenta gotowa do wysłania.')}>
        <Textarea
          ref={field}
          value={text}
          onChange={setText}
          autoGrow
          maxLength={ASK_AGENT_MAX}
          testId="dashboard-ask-text"
          onKeyDown={(e) => {
            if (e.key !== 'Enter' || !(e.ctrlKey || e.metaKey) || e.nativeEvent.isComposing) return;
            e.preventDefault();
            void send();
          }}
        />
      </Field>
      <div className="dash-ask-foot">
        <Button variant="primary" size="sm" icon="send" loading={sending} disabled={!text.trim()} testId="dashboard-ask-send" onClick={() => { void send(); }}>{tr('Wyślij prośbę')}</Button>
      </div>
    </Popover>
  );
}
