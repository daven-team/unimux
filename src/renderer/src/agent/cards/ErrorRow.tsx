import { errorText, tr as say, useI18n } from '../../i18n';
import { toast } from '../../store';
import { Button } from '../../ui/Button';
import { Callout } from '../../ui/Callout';
import { failText } from '../chatText';
import { PROCESS_GONE } from '../threadModel';
import type { TurnEndEntry } from './TurnFooter';

async function copyDiagnostics(threadId: string): Promise<void> {
  try {
    window.mc.clipboardWrite(await window.mc.chat.diagnostics(threadId));
    toast(say('Skopiowano diagnostykę'));
  } catch (error) {
    toast(errorText(error instanceof Error ? error.message : String(error)), 'error');
  }
}

export function ErrorRow({ entry: { status, turnId }, threadId }: { entry: TurnEndEntry; threadId: string }) {
  const { tr } = useI18n();
  if (status.status !== 'failed') return null;
  return (
    <Callout
      tone="danger" title={tr(failText(status.kind))}
      actions={<Button size="sm" icon="copy" testId={`chat-diagnostics-${turnId}`} onClick={() => void copyDiagnostics(threadId)}>{tr('Kopiuj diagnostykę')}</Button>}
    >
      {status.message ? <div className="chat-error__message">{status.message === PROCESS_GONE ? tr('Następna wiadomość wznowi rozmowę.') : status.message}</div> : null}
    </Callout>
  );
}
