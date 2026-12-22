import { useI18n } from '../../i18n';
import { Tooltip } from '../../ui/Tooltip';
import { formatDuration, formatTokens } from '../chatText';
import { turnCostText } from '../costText';
import type { Entry } from '../threadModel';

export type TurnEndEntry = Extract<Entry, { kind: 'turnEnd' }>;

export function TurnFooter({ entry: { turnId, status, durationMs, usage } }: { entry: TurnEndEntry }) {
  const { tr, language } = useI18n();
  const tokens = usage && formatTokens(usage.tokens, language);
  const cost = turnCostText(usage, language);
  return (
    <div className="chat-footer">
      {status.status === 'interrupted' && <span>{tr('Przerwano')}</span>}
      <span>{formatDuration(durationMs)}</span>
      {tokens && <span>{tokens}</span>}
      {usage?.model && <span>{usage.model}</span>}
      {cost && <Tooltip content={tr(cost.source)}><span data-testid={`chat-turn-cost-${turnId}`}>{cost.text}</span></Tooltip>}
    </div>
  );
}
