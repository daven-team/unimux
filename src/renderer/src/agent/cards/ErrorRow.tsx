/** Why a turn failed: one sentence, and what the user can do about it while the turn is the last one. */
import type { FailKind } from '../../../../shared/chatEvents';
import type { MessageKey } from '../../../../shared/i18n';
import { providerDisplayName, type ProviderId } from '../../../../shared/providers';
import { errorText, tr as say, useI18n } from '../../i18n';
import { toast, useStore } from '../../store';
import { Problem } from '../../ui/Problem';
import type { Action } from '../../ui/types';
import { fixOf, useProviderFix } from '../providerFix';
import { useThread } from '../threadIndex';
import { PROCESS_GONE } from '../threadModel';
import { LimitRow } from './LimitRow';
import type { TurnEndEntry } from './StoppedRow';
import { useGoOn } from './useGoOn';

async function copyDiagnostics(threadId: string): Promise<void> {
  try {
    window.mc.clipboardWrite(await window.mc.chat.diagnostics(threadId));
    toast(say('Skopiowano diagnostykę'));
  } catch (error) {
    toast(errorText(error instanceof Error ? error.message : String(error)), 'error');
  }
}

/** The failures that only another try helps against; a kind of a newer version reads as one of the provider. */
const sentenceOf = (kind: FailKind): MessageKey => (kind === 'process-exited' ? '{provider} przerwał pracę.' : '{provider} nie odpowiedział.');

export function ErrorRow({ entry: { status, turnId, usage }, threadId }: { entry: TurnEndEntry; threadId: string }) {
  const { tr } = useI18n();
  const thread = useThread(threadId);
  const settings = useStore((st) => st.s.settings);
  const provider: ProviderId | undefined = thread?.provider;
  const kind = status.status === 'failed' ? status.kind : 'provider';
  const goOn = useGoOn(threadId, turnId);
  const fix = useProviderFix(fixOf(kind), provider, goOn.run);
  if (status.status !== 'failed') return null;
  const { step, isSending, run } = goOn;
  const again: Action = { label: tr(kind === 'process-exited' ? 'Kontynuuj' : 'Spróbuj ponownie'), loading: isSending, testId: `chat-next-${turnId}`, onClick: run };
  const raw = status.message === PROCESS_GONE ? null : status.message;
  const isLast = step !== null;
  const common = { raw, onCopyDiagnostics: () => void copyDiagnostics(threadId), announce: isLast, testId: `chat-error-${turnId}` };
  if (kind === 'limit' && provider) return <LimitRow {...common} threadId={threadId} provider={provider} turnId={turnId} model={thread?.model ?? usage?.model ?? null} again={isLast ? again : undefined} />;
  if (fix) {
    const second = fix.isTried ? again : undefined;
    return <Problem {...common} action={isLast ? fix.action : undefined} second={isLast ? second : undefined}>{fix.text}</Problem>;
  }
  return <Problem {...common} action={isLast ? again : undefined}>{tr(sentenceOf(kind), { provider: provider ? providerDisplayName(provider, settings) : tr('Agent') })}</Problem>;
}
