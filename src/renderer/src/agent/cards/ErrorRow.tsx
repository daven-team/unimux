/** Why a turn failed: one sentence, and what the user can do about it while the turn is the last one. */
import type { FailKind } from '../../../../shared/chatEvents';
import type { MessageKey } from '../../../../shared/i18n';
import { providerDisplayName, type ProviderId } from '../../../../shared/providers';
import { errorText, tr as say, useI18n } from '../../i18n';
import { openModelPicker } from '../../models/ModelPicker';
import { toast, useStore } from '../../store';
import { Problem } from '../../ui/Problem';
import type { Action } from '../../ui/types';
import { fixOf, toldText, useProviderFix } from '../providerFix';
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

export function ErrorRow({ entry: { status, turnId, usage, at }, threadId }: { entry: TurnEndEntry; threadId: string }) {
  const { tr } = useI18n();
  const thread = useThread(threadId);
  const settings = useStore((st) => st.s.settings);
  const provider: ProviderId | undefined = thread?.provider;
  const kind = status.status === 'failed' ? status.kind : 'provider';
  const { step, isSending, run } = useGoOn(threadId, turnId);
  const again: Action = { label: tr(kind === 'process-exited' ? 'Kontynuuj' : 'Spróbuj ponownie'), loading: isSending, testId: `chat-next-${turnId}`, onClick: run };
  const raw = status.status !== 'failed' || status.message === PROCESS_GONE ? null : status.message;
  const isLast = step !== null;
  const fixes = fixOf(kind);
  const fix = useProviderFix(isLast ? fixes : null, provider, { failedAt: at, onSignedIn: run, again });
  if (status.status !== 'failed') return null;
  const common = { raw, onCopyDiagnostics: () => void copyDiagnostics(threadId), announce: isLast, testId: `chat-error-${turnId}` };
  if (kind === 'limit' && provider) return <LimitRow {...common} threadId={threadId} provider={provider} model={thread?.model ?? usage?.model ?? null} again={isLast ? again : undefined} />;
  if (fix) return <Problem {...common} action={fix.action} second={fix.second}>{fix.text}</Problem>;
  if (fixes && provider) return <Problem {...common}>{toldText(fixes, provider, settings, tr)}</Problem>;
  if (isLast && (status as { modelRefused?: boolean }).modelRefused === true) {
    const other: Action = { label: tr('Wybierz inny model'), testId: `chat-other-model-${turnId}`, onClick: () => openModelPicker(threadId) };
    return <Problem {...common} action={other} second={again}>{tr(sentenceOf(kind), { provider: provider ? providerDisplayName(provider, settings) : tr('Agent') })}</Problem>;
  }
  return <Problem {...common} action={isLast ? again : undefined}>{tr(sentenceOf(kind), { provider: provider ? providerDisplayName(provider, settings) : tr('Agent') })}</Problem>;
}
