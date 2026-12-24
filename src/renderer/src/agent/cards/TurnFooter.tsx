import { useI18n } from '../../i18n';
import { Callout } from '../../ui/Callout';
import { Tooltip } from '../../ui/Tooltip';
import { formatDuration, formatTokens } from '../chatText';
import { turnCostText } from '../costText';
import type { Entry } from '../threadModel';
import { NextStepButton, useNextStep } from './NextStepButton';
import { useRowThread } from './threadContext';

export type TurnEndEntry = Extract<Entry, { kind: 'turnEnd' }>;

/** What the user can do after a turn that was stopped, while it is the last one. */
function AfterStop({ turnId, isCutOff = false }: { turnId: string; isCutOff?: boolean }) {
  const { tr } = useI18n();
  const threadId = useRowThread();
  const step = useNextStep(threadId, turnId);
  if (!step) return null;
  const button = <NextStepButton threadId={threadId} turnId={turnId} step={step} isQuiet={!isCutOff} />;
  return isCutOff ? <Callout className="chat-footer__cut" tone="info" title={tr('Praca została przerwana, gdy unimux się zamknął')} testId="chat-cut-off" actions={button} /> : button;
}

export function TurnFooter({ entry: { turnId, status, durationMs, usage, isCutOff }, hasWork = false }: { entry: TurnEndEntry; /** The row of its steps says how long it took. */ hasWork?: boolean }) {
  const { tr, language } = useI18n();
  const tokens = usage && formatTokens(usage.tokens, language);
  const cost = turnCostText(usage, language);
  const hasTime = !hasWork || !(tokens || usage?.model || cost);
  return (
    <div className="chat-footer">
      {status.status === 'interrupted' && <span>{tr('Przerwano')}</span>}
      {hasTime && <span>{formatDuration(durationMs)}</span>}
      {tokens && <span>{tokens}</span>}
      {usage?.model && <span>{usage.model}</span>}
      {cost && <Tooltip content={tr(cost.source)}><span data-testid={`chat-turn-cost-${turnId}`}>{cost.text}</span></Tooltip>}
      {status.status === 'interrupted' && <AfterStop turnId={turnId} isCutOff={isCutOff} />}
    </div>
  );
}
