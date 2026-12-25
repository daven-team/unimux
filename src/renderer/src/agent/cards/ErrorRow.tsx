import type { ProviderId } from '../../../../shared/providers';
import { errorText, tr as say, useI18n } from '../../i18n';
import { openModelPicker } from '../../models/ModelPicker';
import { useProviderLimits } from '../../shell/extraLimits';
import { toast } from '../../store';
import { Button } from '../../ui/Button';
import { Callout } from '../../ui/Callout';
import { useUsage } from '../../usage';
import { useWaitClock } from '../../waiting';
import { failText } from '../chatText';
import { accountWindows, limitResetText } from '../nextStep';
import { useThread } from '../threadIndex';
import { PROCESS_GONE } from '../threadModel';
import { NextStepButton, useNextStep } from './NextStepButton';
import { SignInButton } from './SignInButton';
import type { TurnEndEntry } from './TurnFooter';

async function copyDiagnostics(threadId: string): Promise<void> {
  try {
    window.mc.clipboardWrite(await window.mc.chat.diagnostics(threadId));
    toast(say('Skopiowano diagnostykę'));
  } catch (error) {
    toast(errorText(error instanceof Error ? error.message : String(error)), 'error');
  }
}

/** From what the chats of this run reported and from the account: a session knows only the windows it heard of. */
function ResetTime({ provider, model }: { provider: ProviderId; model: string | null }) {
  const { tr, language } = useI18n();
  const now = useWaitClock(true);
  const windows = [...useProviderLimits()[provider] ?? [], ...accountWindows(useUsage(), provider)];
  const time = limitResetText(windows, now, language, model);
  return time && <div data-testid="chat-limit-reset">{tr('Limit odnowi się: {time}', { time })}</div>;
}

export function ErrorRow({ entry: { status, turnId, usage }, threadId }: { entry: TurnEndEntry; threadId: string }) {
  const { tr } = useI18n();
  const thread = useThread(threadId);
  const provider = thread?.provider;
  const step = useNextStep(threadId, turnId);
  if (status.status !== 'failed') return null;
  const isGone = status.kind === 'process-exited';
  return (
    <Callout
      tone="danger" title={tr(failText(status.kind))}
      actions={(
        <>
          {step && status.kind === 'auth' && provider && <SignInButton provider={provider} />}
          {step && (status as { modelRefused?: boolean }).modelRefused === true && <Button size="sm" testId={`chat-other-model-${turnId}`} onClick={() => openModelPicker(threadId)}>{tr('Wybierz inny model')}</Button>}
          {step && <NextStepButton threadId={threadId} turnId={turnId} step={step} />}
          <Button size="sm" variant="ghost" icon="copy" testId={`chat-diagnostics-${turnId}`} onClick={() => void copyDiagnostics(threadId)}>{tr('Kopiuj diagnostykę')}</Button>
        </>
      )}
    >
      {isGone && <div>{tr('Następna wiadomość wznowi rozmowę.')}</div>}
      {status.message && status.message !== PROCESS_GONE ? <div className={isGone ? 'chat-error__detail' : 'chat-error__message'}>{status.message}</div> : null}
      {step && status.kind === 'limit' && provider && <ResetTime provider={provider} model={thread.model ?? usage?.model ?? null} />}
    </Callout>
  );
}
